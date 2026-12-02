import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, "..");
const SKILL_NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const REPO_SLUG = "jongio/skills";
const PLUGIN_SPEC = "jongio-skills@jongio-skills";
export const GLOBAL_RULE_SOURCE_RELATIVE = join(
  "com.github.copilot",
  "rules",
  "public-repo-confidentiality.mdc",
);
export const GLOBAL_RULE_START_MARKER =
  "<!-- jongio-skills:public-repo-confidentiality:start -->";
export const GLOBAL_RULE_END_MARKER =
  "<!-- jongio-skills:public-repo-confidentiality:end -->";

const GLOBAL_RULE_PLATFORM_FILES = Object.freeze({
  claude: [".claude", "CLAUDE.md"],
  codex: [".codex", "AGENTS.md"],
  gemini: [".gemini", "GEMINI.md"],
});

export const PLATFORM_TARGETS = Object.freeze([
  {
    id: "copilot",
    cli: "copilot",
    label: "GitHub Copilot CLI",
    commands: (repoSlug) => [
      ["copilot", ["plugin", "marketplace", "add", repoSlug]],
      ["copilot", ["plugin", "install", PLUGIN_SPEC]],
    ],
  },
  {
    id: "claude",
    cli: "claude",
    label: "Claude Code",
    commands: (repoSlug) => [
      ["claude", ["plugin", "marketplace", "add", repoSlug]],
      ["claude", ["plugin", "install", PLUGIN_SPEC]],
    ],
  },
  {
    id: "codex",
    cli: "codex",
    label: "Codex CLI",
    commands: (repoSlug) => [
      ["codex", ["plugin", "marketplace", "add", repoSlug]],
      ["codex", ["plugin", "add", "jongio-skills"]],
    ],
  },
  {
    id: "gemini",
    cli: "gemini",
    label: "Gemini CLI",
    commands: (repoSlug) => [
      ["gemini", ["extensions", "install", `https://github.com/${repoSlug}`, "--consent"]],
    ],
  },
]);

const SUPPORTED_PLATFORMS = new Set(PLATFORM_TARGETS.map((target) => target.id));

const DIRECT_SHARED_AGENTS_CONSUMERS = Object.freeze([
  [".codex"],
  [".cline"],
  [".amp"],
  [".config", "amp"],
  [".pi"],
]);

const OTHER_CONSUMER_SKILL_DIRS = Object.freeze([
  [".codex", "skills"],
  [".cursor", "skills"],
  [".codeium", "windsurf", "skills"],
  [".cline", "skills"],
  [".roo", "skills"],
  [".config", "goose", "skills"],
  [".config", "opencode", "skills"],
]);

function atomicWriteText(filePath, content) {
  mkdirSync(dirname(filePath), { recursive: true });
  let existingMode = null;
  try {
    const stat = lstatSync(filePath);
    if (stat.isFile()) existingMode = stat.mode & 0o777;
  } catch {
    // Target file does not exist yet
  }
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  if (existingMode !== null && process.platform !== "win32") {
    // Create the temp file owner-only before writing content, then restore the
    // destination's exact permissions prior to atomic rename.
    writeFileSync(tmpPath, content, { encoding: "utf8", mode: 0o600 });
    chmodSync(tmpPath, existingMode);
  } else {
    writeFileSync(tmpPath, content, "utf8");
  }
  try {
    renameSync(tmpPath, filePath);
  } catch (error) {
    if (error?.code === "EPERM" || error?.code === "EACCES") {
      writeFileSync(filePath, content, "utf8");
      return;
    }
    throw error;
  } finally {
    rmSync(tmpPath, { force: true });
  }
}

export function discoverCanonicalSkills(repoRoot = REPO_ROOT) {
  const skillsRoot = join(resolve(repoRoot), "skills");
  if (!existsSync(skillsRoot)) return [];
  return readdirSync(skillsRoot, { withFileTypes: true })
    .filter(
      (entry) =>
        entry.isDirectory() &&
        SKILL_NAME_RE.test(entry.name) &&
        existsSync(join(skillsRoot, entry.name, "SKILL.md")),
    )
    .map((entry) => entry.name)
    .sort();
}

function splitListValues(raw, flagName) {
  const items = String(raw ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
  if (items.length === 0) {
    throw new Error(`Missing value for ${flagName}`);
  }
  return items;
}

export function parseInstallPluginArgs(argv = []) {
  const options = {
    cleanOnly: false,
    cleanShared: false,
    dryRun: false,
    help: false,
    installGlobalRules: false,
    json: false,
    platforms: [],
    removeGlobalRules: false,
  };

  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === "--help" || arg === "-h") {
      options.help = true;
    } else if (arg === "--clean-only") {
      options.cleanOnly = true;
    } else if (arg === "--clean-shared") {
      options.cleanShared = true;
    } else if (arg === "--dry-run") {
      options.dryRun = true;
    } else if (arg === "--install-global-rules") {
      options.installGlobalRules = true;
    } else if (arg === "--remove-global-rules") {
      options.removeGlobalRules = true;
    } else if (arg === "--json") {
      options.json = true;
    } else if (
      arg === "--platform" ||
      arg.startsWith("--platform=") ||
      arg === "--agent" ||
      arg.startsWith("--agent=")
    ) {
      const flag = arg.startsWith("--platform") ? "--platform" : "--agent";
      const value = arg.includes("=") ? arg.slice(arg.indexOf("=") + 1) : argv[++index];
      for (const platform of splitListValues(value, flag)) {
        if (!SUPPORTED_PLATFORMS.has(platform)) {
          throw new Error(
            `Unsupported platform: ${platform}. Supported: ${[...SUPPORTED_PLATFORMS].join(", ")}`,
          );
        }
        if (!options.platforms.includes(platform)) options.platforms.push(platform);
      }
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }

  if (options.installGlobalRules && options.removeGlobalRules) {
    throw new Error("Cannot combine --install-global-rules and --remove-global-rules.");
  }

  return options;
}

export function detectAvailableClis(candidates = PLATFORM_TARGETS.map((target) => target.cli)) {
  const detected = new Set();
  const locator = process.platform === "win32" ? "where.exe" : "which";
  for (const cli of candidates) {
    const res = spawnSync(locator, [cli], { stdio: "ignore", windowsHide: true });
    if (res.status === 0) {
      detected.add(cli);
    }
  }
  return detected;
}

function defaultCommandRunner(cmd, args) {
  const result = spawnSync(cmd, args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
    shell: process.platform === "win32",
  });
  return {
    status: result.status ?? 1,
    stdout: (result.stdout ?? "").trim(),
    stderr: (result.stderr ?? "").trim(),
  };
}

function normalizeLf(text) {
  return String(text ?? "").replaceAll("\r\n", "\n").trim();
}

function isExactRepoSourceUrl(sourceUrl, repoSlug) {
  if (typeof sourceUrl !== "string") return false;
  const normalized = sourceUrl
    .trim()
    .replace(/\/+$/, "")
    .replace(/\.git$/i, "")
    .toLowerCase();
  const expectedSlug = repoSlug.toLowerCase();
  return (
    normalized === `https://github.com/${expectedSlug}` ||
    normalized === `ssh://git@github.com/${expectedSlug}` ||
    normalized === `git@github.com:${expectedSlug}`
  );
}

function resolvesToExactSharedSkill(candidateDir, agentsSkillsDir, skillName) {
  const sharedSkillPath = join(agentsSkillsDir, skillName);
  try {
    return realpathSync(candidateDir) === realpathSync(sharedSkillPath);
  } catch {
    return resolve(candidateDir) === resolve(sharedSkillPath);
  }
}

function isLeafSymlink(candidatePath) {
  try {
    return lstatSync(candidatePath).isSymbolicLink();
  } catch {
    return false;
  }
}

export function loadCanonicalGlobalRuleBlock(repoRoot = REPO_ROOT) {
  const rulePath = join(resolve(repoRoot), GLOBAL_RULE_SOURCE_RELATIVE);
  if (!existsSync(rulePath)) {
    throw new Error(`Canonical global rule file not found: ${rulePath}`);
  }
  const raw = readFileSync(rulePath, "utf8").replaceAll("\r\n", "\n");
  const stripped = raw.replace(/^---\n[\s\S]*?\n---\n*/, "").trim();
  if (!stripped) {
    throw new Error(`Canonical global rule file is empty: ${rulePath}`);
  }
  return `${GLOBAL_RULE_START_MARKER}\n${stripped}\n${GLOBAL_RULE_END_MARKER}`;
}

function findManagedRuleSpan(content, targetPath) {
  const startIndex = content.indexOf(GLOBAL_RULE_START_MARKER);
  const endIndex = content.indexOf(GLOBAL_RULE_END_MARKER);
  if (startIndex === -1 && endIndex === -1) return null;
  const duplicateStart =
    startIndex !== -1 &&
    content.indexOf(GLOBAL_RULE_START_MARKER, startIndex + GLOBAL_RULE_START_MARKER.length) !== -1;
  const duplicateEnd =
    endIndex !== -1 &&
    content.indexOf(GLOBAL_RULE_END_MARKER, endIndex + GLOBAL_RULE_END_MARKER.length) !== -1;
  if (
    startIndex === -1 ||
    endIndex === -1 ||
    duplicateStart ||
    duplicateEnd ||
    startIndex > endIndex
  ) {
    throw new Error(
      `Malformed jongio-skills global rule markers in ${targetPath}; refusing to modify file.`,
    );
  }
  return { startIndex, endIndex };
}

function assertSafeGlobalRulePath(targetPath) {
  if (isLeafSymlink(targetPath)) {
    throw new Error(`Refusing to modify symlinked global instruction file: ${targetPath}`);
  }
  if (isLeafSymlink(dirname(targetPath))) {
    throw new Error(
      `Refusing to modify global instruction file inside symlinked directory: ${targetPath}`,
    );
  }
}

function planManagedRuleFile(targetPath, mode, managedBlock) {
  assertSafeGlobalRulePath(targetPath);
  const exists = existsSync(targetPath);

  if (!exists) {
    return mode === "install"
      ? { path: targetPath, action: "create", nextContent: `${managedBlock}\n` }
      : null;
  }

  const existing = readFileSync(targetPath, "utf8");
  const eol = existing.includes("\r\n") ? "\r\n" : "\n";
  const span = findManagedRuleSpan(existing, targetPath);

  if (mode === "remove") {
    if (!span) return null;
    const before = existing.slice(0, span.startIndex);
    const after = existing.slice(span.endIndex + GLOBAL_RULE_END_MARKER.length);
    if (before.trim() === "" && after.trim() === "") {
      return { path: targetPath, action: "delete", nextContent: null };
    }
    let nextContent;
    if (before.trim() === "") {
      nextContent = after.replace(/^(?:\r?\n)+/, "");
    } else if (after.trim() === "") {
      nextContent = `${before.replace(/(?:\r?\n)+$/, "")}${eol}`;
    } else {
      nextContent = `${before.replace(/(?:\r?\n)+$/, "")}${eol}${eol}${after.replace(/^(?:\r?\n)+/, "")}`;
    }
    return { path: targetPath, action: "remove", nextContent };
  }

  const blockWithEol = eol === "\r\n" ? managedBlock.replaceAll("\n", "\r\n") : managedBlock;
  if (!span) {
    const trimmedEnd = existing.replace(/(?:\r?\n)+$/, "");
    const nextContent =
      trimmedEnd.length === 0
        ? `${blockWithEol}${eol}`
        : `${trimmedEnd}${eol}${eol}${blockWithEol}${eol}`;
    return { path: targetPath, action: "update", nextContent };
  }

  const nextContent =
    existing.slice(0, span.startIndex) +
    blockWithEol +
    existing.slice(span.endIndex + GLOBAL_RULE_END_MARKER.length);
  return {
    path: targetPath,
    action: nextContent === existing ? "unchanged" : "update",
    nextContent,
  };
}

function resolveGlobalRuleTargets(resolvedHome, platformFilter, detectedClis, mode) {
  const targets = [];
  if (!platformFilter) {
    targets.push(join(resolvedHome, ".agents", "AGENTS.md"));
  }
  for (const [platform, segments] of Object.entries(GLOBAL_RULE_PLATFORM_FILES)) {
    if (platformFilter && !platformFilter.has(platform)) continue;
    if (mode === "install" && !platformFilter && !detectedClis.has(platform)) continue;
    targets.push(join(resolvedHome, ...segments));
  }
  return targets;
}

function hasPositiveJongioProvenance({
  kind,
  candidateDir,
  agentsSkillsDir,
  skillName,
  resolvedRepoRoot,
  canonicalSet,
  lockOwnedNames,
  foreignOwnedNames,
}) {
  const pointsToSharedSkill =
    kind === "agents" || resolvesToExactSharedSkill(candidateDir, agentsSkillsDir, skillName);

  // .agents/.skill-lock.json ownership (both foreign and jongio/skills) applies only
  // to ~/.agents/skills/<skillName> and candidates that resolve to that exact path.
  if (pointsToSharedSkill) {
    if (foreignOwnedNames.has(skillName)) return false;
    if (lockOwnedNames.has(skillName)) return true;
  }

  if (!canonicalSet.has(skillName)) return false;

  const candidateSkillMd = join(candidateDir, "SKILL.md");
  const canonicalSkillMd = join(resolvedRepoRoot, "skills", skillName, "SKILL.md");
  if (!existsSync(candidateSkillMd) || !existsSync(canonicalSkillMd)) return false;

  try {
    const candidateContent = normalizeLf(readFileSync(candidateSkillMd, "utf8"));
    const canonicalContent = normalizeLf(readFileSync(canonicalSkillMd, "utf8"));
    return candidateContent === canonicalContent;
  } catch {
    return false;
  }
}

function isSharedAgentSkillReferencedElsewhere(
  agentSkillPath,
  resolvedHome,
  resolvedCopilotHome,
  activeCleanupPlatforms,
  cleanShared,
) {
  if (cleanShared) return false;

  // Preserve ~/.agents/skills entries when an unmigrated direct shared-root consumer
  // (such as Codex IDE/CLI, Copilot, Cline, Amp, or Pi) is present on the machine.
  if (!activeCleanupPlatforms.has("copilot") && existsSync(resolvedCopilotHome)) {
    return true;
  }
  for (const segments of DIRECT_SHARED_AGENTS_CONSUMERS) {
    if (existsSync(join(resolvedHome, ...segments))) {
      return true;
    }
  }

  let targetRealPath;
  try {
    targetRealPath = realpathSync(agentSkillPath);
  } catch {
    return false;
  }

  const consumerRoots = [...OTHER_CONSUMER_SKILL_DIRS.map((segments) => join(resolvedHome, ...segments))];
  if (!activeCleanupPlatforms.has("claude")) {
    consumerRoots.push(join(resolvedHome, ".claude", "skills"));
  }
  if (!activeCleanupPlatforms.has("copilot")) {
    consumerRoots.push(join(resolvedCopilotHome, "skills"));
  }
  if (!activeCleanupPlatforms.has("gemini")) {
    consumerRoots.push(join(resolvedHome, ".gemini", "skills"));
  }

  const skillName = dirname(agentSkillPath) ? agentSkillPath.slice(dirname(agentSkillPath).length + 1) : "";
  for (const root of consumerRoots) {
    const candidate = join(root, skillName);
    try {
      if (realpathSync(candidate) === targetRealPath) {
        return true;
      }
    } catch {
      // Ignore missing or broken links
    }
  }
  return false;
}

function buildInstallPlan(options = {}) {
  const {
    repoRoot = REPO_ROOT,
    repoSlug = REPO_SLUG,
    platforms = null,
    cleanOnly = false,
    cleanShared = false,
    installGlobalRules = false,
    removeGlobalRules = false,
    availableClis = null,
  } = options;

  if (installGlobalRules && removeGlobalRules) {
    throw new Error("Cannot combine --install-global-rules and --remove-global-rules.");
  }

  const explicitHome = options.home !== undefined;
  const resolvedHome = resolve(options.home ?? homedir());
  const resolvedCopilotHome = resolve(
    options.copilotHome ??
      (explicitHome
        ? join(resolvedHome, ".copilot")
        : process.env.COPILOT_HOME || join(resolvedHome, ".copilot")),
  );
  const resolvedRepoRoot = resolve(repoRoot);
  const canonicalSkills = discoverCanonicalSkills(resolvedRepoRoot);
  const canonicalSet = new Set(canonicalSkills);
  const platformFilter = platforms && platforms.length > 0 ? new Set(platforms) : null;
  const detectedClis = availableClis ?? detectAvailableClis();

  // 1. Plan native plugin installs for each detected & selected platform CLI first
  const pluginActions = [];
  if (!cleanOnly && !removeGlobalRules) {
    for (const target of PLATFORM_TARGETS) {
      if (platformFilter && !platformFilter.has(target.id)) continue;
      if (!detectedClis.has(target.cli)) continue;
      pluginActions.push({
        platform: target.id,
        label: target.label,
        commands: target.commands(repoSlug),
      });
    }
  }

  // Only clean raw skill folders for platforms that are actively being migrated (or selected in --clean-only)
  const activeCleanupPlatforms = cleanOnly
    ? platformFilter ?? new Set(SUPPORTED_PLATFORMS)
    : removeGlobalRules
      ? new Set()
      : new Set(pluginActions.map((action) => action.platform));

  const lockPath = join(resolvedHome, ".agents", ".skill-lock.json");
  const lockOwnedNames = new Set();
  const foreignOwnedNames = new Set();
  if (existsSync(lockPath)) {
    try {
      const parsed = JSON.parse(readFileSync(lockPath, "utf8"));
      if (parsed && typeof parsed.skills === "object" && parsed.skills !== null) {
        for (const [key, entry] of Object.entries(parsed.skills)) {
          const sourceMatches = entry?.source === repoSlug;
          const urlMatches = isExactRepoSourceUrl(entry?.sourceUrl, repoSlug);
          const hasExplicitDifferentSource =
            (typeof entry?.source === "string" && entry.source !== repoSlug) ||
            (typeof entry?.sourceUrl === "string" && !urlMatches);
          if (hasExplicitDifferentSource) {
            foreignOwnedNames.add(key);
          } else if (sourceMatches || urlMatches) {
            lockOwnedNames.add(key);
          }
        }
      }
    } catch {
      // Unreadable lockfile does not grant deletion provenance
    }
  }

  const cleanupPaths = [];
  const preservedAgentSkills = new Set();

  // Platform-specific raw skill roots. Because the Codex IDE extension supports
  // standalone skills only (not plugins), ~/.codex/skills is only cleaned when
  // explicit --clean-only or --clean-shared consent is given.
  const scopedRoots = [];
  if (activeCleanupPlatforms.has("copilot")) {
    scopedRoots.push({ kind: "copilot", path: join(resolvedCopilotHome, "skills") });
  }
  if (activeCleanupPlatforms.has("claude")) {
    scopedRoots.push({ kind: "claude", path: join(resolvedHome, ".claude", "skills") });
  }
  if (activeCleanupPlatforms.has("codex") && (cleanOnly || cleanShared)) {
    scopedRoots.push({ kind: "codex", path: join(resolvedHome, ".codex", "skills") });
  }
  if (activeCleanupPlatforms.has("copilot") || (activeCleanupPlatforms.has("codex") && (cleanOnly || cleanShared))) {
    scopedRoots.push({ kind: "agents", path: join(resolvedHome, ".agents", "skills") });
  }

  let realRepoRoot = resolvedRepoRoot;
  try {
    realRepoRoot = realpathSync(resolvedRepoRoot);
  } catch {
    // Keep resolved path fallback
  }

  const agentsSkillsDir = join(resolvedHome, ".agents", "skills");
  for (const { kind, path: rawRoot } of scopedRoots) {
    if (!existsSync(rawRoot)) continue;
    // Never descend into a symlinked/junctioned skill root to delete non-symlink subdirectories,
    // which could otherwise delete directories inside a linked repository checkout.
    if (isLeafSymlink(rawRoot)) continue;
    for (const entry of readdirSync(rawRoot, { withFileTypes: true })) {
      const candidatePath = join(rawRoot, entry.name);
      if (!isLeafSymlink(candidatePath)) {
        try {
          const candidateReal = realpathSync(candidatePath);
          if (candidateReal === realRepoRoot || candidateReal.startsWith(`${realRepoRoot}${sep}`)) {
            continue;
          }
        } catch {
          continue;
        }
      }
      if (
        !hasPositiveJongioProvenance({
          kind,
          candidateDir: candidatePath,
          agentsSkillsDir,
          skillName: entry.name,
          resolvedRepoRoot,
          canonicalSet,
          lockOwnedNames,
          foreignOwnedNames,
        })
      ) {
        continue;
      }
      const mutatesSharedDirectory =
        kind === "agents" ||
        (resolvesToExactSharedSkill(candidatePath, agentsSkillsDir, entry.name) &&
          !isLeafSymlink(candidatePath));
      if (
        mutatesSharedDirectory &&
        isSharedAgentSkillReferencedElsewhere(
          join(agentsSkillsDir, entry.name),
          resolvedHome,
          resolvedCopilotHome,
          activeCleanupPlatforms,
          cleanOnly || cleanShared,
        )
      ) {
        preservedAgentSkills.add(entry.name);
        continue;
      }
      if (!cleanupPaths.includes(candidatePath)) {
        cleanupPaths.push(candidatePath);
      }
    }
  }

  // Only prune lockfile entries when .agents/skills is in scope, not a symlinked root,
  // and the shared skill directory is either scheduled for removal or already absent.
  const cleanupPathSet = new Set(cleanupPaths);
  const lockPrunedKeys =
    (activeCleanupPlatforms.has("copilot") || activeCleanupPlatforms.has("codex")) &&
    !isLeafSymlink(agentsSkillsDir)
      ? [...lockOwnedNames].filter((key) => {
          if (preservedAgentSkills.has(key)) return false;
          const sharedSkillPath = join(agentsSkillsDir, key);
          return cleanupPathSet.has(sharedSkillPath) || !existsSync(sharedSkillPath);
        })
      : [];

  // Also check for a stale _direct/skills copy of jongio-skills in Copilot CLI when copilot is in scope
  if (activeCleanupPlatforms.has("copilot")) {
    const staleDirectPlugin = join(resolvedCopilotHome, "installed-plugins", "_direct", "skills");
    const staleDirectManifest = join(staleDirectPlugin, "plugin.json");
    if (existsSync(staleDirectManifest)) {
      try {
        const manifest = JSON.parse(readFileSync(staleDirectManifest, "utf8"));
        if (manifest?.name === "jongio-skills") {
          cleanupPaths.push(staleDirectPlugin);
        }
      } catch {
        // Ignore unreadable manifest
      }
    }
  }

  let globalRuleContext = null;
  const globalRuleOps = [];
  if (installGlobalRules || removeGlobalRules) {
    const mode = removeGlobalRules ? "remove" : "install";
    const managedBlock =
      mode === "install" ? loadCanonicalGlobalRuleBlock(resolvedRepoRoot) : null;
    const targets = resolveGlobalRuleTargets(resolvedHome, platformFilter, detectedClis, mode);
    globalRuleContext = { mode, managedBlock, targets };
    for (const targetPath of targets) {
      const op = planManagedRuleFile(targetPath, mode, managedBlock);
      if (op) globalRuleOps.push(op);
    }
  }

  const globalRuleActions = globalRuleOps.map(({ path, action }) => ({ path, action }));

  return {
    plan: {
      home: resolvedHome,
      copilotHome: resolvedCopilotHome,
      repoRoot: resolvedRepoRoot,
      repoSlug,
      cleanOnly,
      installGlobalRules,
      removeGlobalRules,
      cleanupPaths,
      lockPath: lockPrunedKeys.length > 0 ? lockPath : null,
      lockPrunedKeys,
      pluginActions,
      globalRuleActions,
    },
    globalRuleContext,
  };
}

export function planPluginInstall(options = {}) {
  return buildInstallPlan(options).plan;
}

export function applyPluginInstall({
  dryRun = false,
  commandRunner = defaultCommandRunner,
  ...planOptions
} = {}) {
  const { plan, globalRuleContext } = buildInstallPlan(planOptions);
  if (dryRun) {
    return {
      dryRun: true,
      ...plan,
      commandResults: [],
    };
  }

  if (
    !plan.cleanOnly &&
    !plan.removeGlobalRules &&
    !(plan.installGlobalRules && plan.globalRuleActions.length > 0) &&
    plan.pluginActions.length === 0
  ) {
    throw new Error(
      "No target platform CLIs detected or selected; install copilot, claude, codex, or gemini CLI first, or pass --clean-only to remove conflicting raw skills.",
    );
  }

  // Run native plugin installations FIRST so a failed install never leaves existing skills deleted
  const commandResults = [];
  for (const action of plan.pluginActions) {
    for (const [cmd, args] of action.commands) {
      const res = commandRunner(cmd, args);
      commandResults.push({
        platform: action.platform,
        command: [cmd, ...args].join(" "),
        status: res.status,
        stdout: res.stdout,
        stderr: res.stderr,
      });
      if (res.status !== 0) {
        throw new Error(
          `Plugin command failed for ${action.platform} (${cmd} ${args.join(" ")}): ${res.stderr || res.stdout || `exit code ${res.status}`}`,
        );
      }
    }
  }

  // Only clean conflicting raw skill paths and lock entries after native plugin installs succeed
  for (const targetPath of plan.cleanupPaths) {
    rmSync(targetPath, { recursive: true, force: true });
  }

  if (plan.lockPath && plan.lockPrunedKeys.length > 0 && existsSync(plan.lockPath)) {
    try {
      const parsed = JSON.parse(readFileSync(plan.lockPath, "utf8"));
      if (parsed && typeof parsed.skills === "object" && parsed.skills !== null) {
        for (const key of plan.lockPrunedKeys) {
          delete parsed.skills[key];
        }
        atomicWriteText(plan.lockPath, `${JSON.stringify(parsed, null, 2)}\n`);
      }
    } catch {
      // Best-effort lockfile cleanup
    }
  }

  // Re-plan each managed global instruction file from live disk immediately before
  // writing or deleting so edits made while plugin commands ran are never overwritten.
  let finalGlobalRuleActions = plan.globalRuleActions;
  if (globalRuleContext) {
    finalGlobalRuleActions = [];
    for (const targetPath of globalRuleContext.targets) {
      const op = planManagedRuleFile(
        targetPath,
        globalRuleContext.mode,
        globalRuleContext.managedBlock,
      );
      if (!op) continue;
      finalGlobalRuleActions.push({ path: op.path, action: op.action });
      if (op.action === "unchanged") continue;
      if (op.action === "delete") {
        rmSync(op.path, { force: true });
      } else {
        atomicWriteText(op.path, op.nextContent);
      }
    }
  }

  return {
    dryRun: false,
    ...plan,
    globalRuleActions: finalGlobalRuleActions,
    commandResults,
  };
}

function formatSummary(result) {
  const modeLabel = result.dryRun ? "[DRY RUN] " : "";
  const lines = [`${modeLabel}jongio/skills plugin installer`];

  if (result.pluginActions.length > 0) {
    lines.push("\nPlatform plugin installs:");
    for (const action of result.pluginActions) {
      lines.push(`  - ${action.label}: ${action.commands.map(([c, a]) => `${c} ${a.join(" ")}`).join(" && ")}`);
    }
  } else if (!result.removeGlobalRules) {
    lines.push("\nNo target platform CLIs selected or detected.");
  }

  if (result.cleanupPaths.length > 0) {
    lines.push(`\nRemoved conflicting raw skill paths (${result.cleanupPaths.length}):`);
    for (const item of result.cleanupPaths) lines.push(`  - ${item}`);
  } else if (!result.removeGlobalRules) {
    lines.push(
      "\nNo conflicting raw skill paths in ~/.agents/skills, ~/.copilot/skills, ~/.claude/skills, or ~/.codex/skills.",
    );
  }

  if (result.installGlobalRules || result.removeGlobalRules) {
    if (result.globalRuleActions.length > 0) {
      lines.push(`\nGlobal confidentiality rule updates (${result.globalRuleActions.length}):`);
      for (const item of result.globalRuleActions) {
        lines.push(`  - [${item.action}] ${item.path}`);
      }
    } else if (result.installGlobalRules) {
      lines.push(
        "\nNo external global instruction files targeted (Copilot loads the plugin rule natively from com.github.copilot/rules/).",
      );
    } else {
      lines.push("\nNo managed global confidentiality rule blocks found.");
    }
  }

  return lines.join("\n");
}

async function main() {
  const parsed = parseInstallPluginArgs(process.argv.slice(2));
  if (parsed.help) {
    console.log(
      [
        "Usage: node scripts/install-plugin.mjs [options]",
        "",
        "Installs the jongio-skills plugin across detected coding agent CLIs (copilot, claude, codex, gemini)",
        "and cleans conflicting raw global skill copies (~/.agents/skills, ~/.copilot/skills, ~/.claude/skills, ~/.codex/skills).",
        "",
        "Options:",
        "  --platform <id[,...]>  Target specific platform CLI(s): copilot, claude, codex, gemini (alias: --agent)",
        "  --clean-only           Only remove conflicting raw global skill copies",
        "  --clean-shared         Allow removing shared ~/.agents/skills entries even if unmigrated consumers exist",
        "  --install-global-rules Opt in to appending/updating the marked public-repo confidentiality rule in",
        "                         ~/.agents/AGENTS.md and targeted non-Copilot global instruction files",
        "                         (Copilot loads the rule automatically from com.github.copilot/rules/)",
        "  --remove-global-rules  Remove only the marked public-repo confidentiality block from global instruction files",
        "  --dry-run              Preview planned cleanup, rule updates, and native CLI plugin commands without executing",
        "  --json                 Emit machine-readable JSON output",
        "  -h, --help             Show this help message",
      ].join("\n"),
    );
    return;
  }

  const result = applyPluginInstall({
    dryRun: parsed.dryRun,
    cleanOnly: parsed.cleanOnly,
    cleanShared: parsed.cleanShared,
    installGlobalRules: parsed.installGlobalRules,
    removeGlobalRules: parsed.removeGlobalRules,
    platforms: parsed.platforms.length > 0 ? parsed.platforms : null,
  });

  if (parsed.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(formatSummary(result));
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(`[install-plugin] ${error.message}`);
    process.exitCode = 1;
  });
}

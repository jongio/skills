import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import {
  applyPluginInstall,
  discoverCanonicalSkills,
  GLOBAL_RULE_END_MARKER,
  GLOBAL_RULE_START_MARKER,
  GLOBAL_RULES,
  loadCanonicalGlobalRuleBlock,
  loadCanonicalGlobalRuleBlocks,
  parseInstallPluginArgs,
  PLATFORM_TARGETS,
} from "../scripts/install-plugin.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function withTempHome(fn) {
  const raw = mkdtempSync(path.join(tmpdir(), "install-plugin-test-"));
  const home = realpathSync.native ? realpathSync.native(raw) : realpathSync(raw);
  const hadCopilotHome = Object.prototype.hasOwnProperty.call(process.env, "COPILOT_HOME");
  const prevCopilotHome = process.env.COPILOT_HOME;
  process.env.COPILOT_HOME = path.join(home, ".copilot");
  try {
    return fn(home);
  } finally {
    if (hadCopilotHome) {
      process.env.COPILOT_HOME = prevCopilotHome;
    } else {
      delete process.env.COPILOT_HOME;
    }
    rmSync(home, { recursive: true, force: true });
  }
}

test("discoverCanonicalSkills lists all canonical repo skills including pr and go", () => {
  const skills = discoverCanonicalSkills(REPO_ROOT);
  assert.ok(skills.includes("pr"), "must include pr");
  assert.ok(skills.includes("go"), "must include go");
  assert.ok(skills.includes("eli5"), "must include eli5");
  assert.ok(skills.length >= 21, `expected at least 21 skills, got ${skills.length}`);
});

test("parseInstallPluginArgs parses flags and repeatable platforms", () => {
  const parsed = parseInstallPluginArgs([
    "--dry-run",
    "--platform",
    "copilot,claude,codex",
    "--agent=gemini",
    "--json",
  ]);
  assert.equal(parsed.dryRun, true);
  assert.equal(parsed.json, true);
  assert.deepEqual(parsed.platforms, ["copilot", "claude", "codex", "gemini"]);
});

test("parseInstallPluginArgs rejects unknown flags and unsupported platforms", () => {
  assert.throws(() => parseInstallPluginArgs(["--bogus"]), /Unknown option/);
  assert.throws(() => parseInstallPluginArgs(["--platform", "unknown-cli"]), /Unsupported platform/);
});

test("applyPluginInstall verifies provenance, runs native plugin CLIs first, and removes conflicting raw skill copies", () => {
  withTempHome((home) => {
    const agentsPr = path.join(home, ".agents", "skills", "pr");
    const agentsUnrelated = path.join(home, ".agents", "skills", "microsoft-foundry");
    const copilotGo = path.join(home, ".copilot", "skills", "go");
    const copilotUnrelated = path.join(home, ".copilot", "skills", "azd-app");
    const claudeEli5 = path.join(home, ".claude", "skills", "eli5");
    const claudeHandwrittenPr = path.join(home, ".claude", "skills", "pr");
    const claudeUnrelated = path.join(home, ".claude", "skills", "playwright-cli");
    const staleDirect = path.join(home, ".copilot", "installed-plugins", "_direct", "skills");

    for (const dir of [
      agentsPr,
      agentsUnrelated,
      copilotGo,
      copilotUnrelated,
      claudeEli5,
      claudeHandwrittenPr,
      claudeUnrelated,
      staleDirect,
    ]) {
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        path.join(dir, "SKILL.md"),
        "---\nname: custom\n---\nHand-authored skill mentioning https://github.com/jongio/skills.\n",
      );
    }
    // Give copilotGo and claudeEli5 real jongio/skills provenance via canonical SKILL.md content
    writeFileSync(
      path.join(copilotGo, "SKILL.md"),
      readFileSync(path.join(REPO_ROOT, "skills", "go", "SKILL.md"), "utf8"),
    );
    writeFileSync(
      path.join(claudeEli5, "SKILL.md"),
      readFileSync(path.join(REPO_ROOT, "skills", "eli5", "SKILL.md"), "utf8"),
    );
    writeFileSync(path.join(staleDirect, "plugin.json"), JSON.stringify({ name: "jongio-skills", version: "2.0.0" }));

    const lockPath = path.join(home, ".agents", ".skill-lock.json");
    writeFileSync(
      lockPath,
      JSON.stringify(
        {
          version: 3,
          skills: {
            pr: { source: "jongio/skills", sourceType: "github" },
            "custom-jongio": { source: "jongio/skills", sourceType: "github" },
            "microsoft-foundry": { source: "microsoft/azure-skills", sourceType: "github" },
          },
        },
        null,
        2,
      ),
    );

    const calls = [];
    const mockRunner = (cmd, args) => {
      // Verify cleanup has not occurred yet while plugin commands are running
      assert.equal(existsSync(agentsPr), true, "cleanup must be deferred until native plugin commands succeed");
      calls.push([cmd, ...args]);
      return { status: 0, stdout: "ok", stderr: "" };
    };

    const dryResult = applyPluginInstall({
      home,
      repoRoot: REPO_ROOT,
      availableClis: new Set(["copilot", "claude", "codex", "gemini"]),
      dryRun: true,
      commandRunner: mockRunner,
    });

    assert.equal(dryResult.dryRun, true);
    assert.equal(calls.length, 0, "dry-run must not execute CLI commands");
    assert.equal(existsSync(agentsPr), true, "dry-run must not delete files");

    applyPluginInstall({
      home,
      repoRoot: REPO_ROOT,
      availableClis: new Set(["copilot", "claude", "codex", "gemini"]),
      dryRun: false,
      commandRunner: mockRunner,
    });

    // Provenance-verified jongio/skills removed from raw personal folders
    assert.equal(existsSync(agentsPr), false, "~/.agents/skills/pr must be removed");
    assert.equal(existsSync(copilotGo), false, "~/.copilot/skills/go must be removed");
    assert.equal(existsSync(claudeEli5), false, "~/.claude/skills/eli5 must be removed");
    assert.equal(existsSync(staleDirect), false, "stale _direct/skills plugin copy must be removed");

    // Hand-written skill with colliding directory name (even if it mentions jongio/skills) preserved
    assert.equal(existsSync(claudeHandwrittenPr), true, "unverified ~/.claude/skills/pr must be preserved");

    // Unrelated user skills preserved
    assert.equal(existsSync(agentsUnrelated), true, "unrelated ~/.agents/skills/microsoft-foundry must be preserved");
    assert.equal(existsSync(copilotUnrelated), true, "unrelated ~/.copilot/skills/azd-app must be preserved");
    assert.equal(existsSync(claudeUnrelated), true, "unrelated ~/.claude/skills/playwright-cli must be preserved");

    // Lockfile cleaned of jongio/skills entries while keeping microsoft-foundry
    const updatedLock = JSON.parse(readFileSync(lockPath, "utf8"));
    assert.equal(Object.hasOwn(updatedLock.skills, "pr"), false);
    assert.equal(Object.hasOwn(updatedLock.skills, "custom-jongio"), false);
    assert.equal(Object.hasOwn(updatedLock.skills, "microsoft-foundry"), true);

    // Native plugin CLIs invoked for copilot, claude, codex, and gemini (with --consent)
    assert.deepEqual(calls, [
      ["copilot", "plugin", "marketplace", "add", "jongio/skills"],
      ["copilot", "plugin", "install", "jongio-skills@jongio-skills"],
      ["claude", "plugin", "marketplace", "add", "jongio/skills"],
      ["claude", "plugin", "install", "jongio-skills@jongio-skills"],
      ["codex", "plugin", "marketplace", "add", "jongio/skills"],
      ["codex", "plugin", "add", "jongio-skills"],
      ["gemini", "extensions", "install", "https://github.com/jongio/skills", "--consent"],
    ]);
  });
});

test("platform-scoped install only cleans targeted platforms and preserves skills on failure or when no CLI is available", () => {
  withTempHome((home) => {
    const copilotGo = path.join(home, ".copilot", "skills", "go");
    const claudeEli5 = path.join(home, ".claude", "skills", "eli5");
    mkdirSync(copilotGo, { recursive: true });
    mkdirSync(claudeEli5, { recursive: true });
    writeFileSync(
      path.join(copilotGo, "SKILL.md"),
      readFileSync(path.join(REPO_ROOT, "skills", "go", "SKILL.md"), "utf8"),
    );
    writeFileSync(
      path.join(claudeEli5, "SKILL.md"),
      readFileSync(path.join(REPO_ROOT, "skills", "eli5", "SKILL.md"), "utf8"),
    );

    // 1. No CLI detected without --clean-only refuses to delete skills
    assert.throws(
      () =>
        applyPluginInstall({
          home,
          repoRoot: REPO_ROOT,
          availableClis: new Set(),
        }),
      /No target platform CLIs detected/,
    );
    assert.equal(existsSync(copilotGo), true);
    assert.equal(existsSync(claudeEli5), true);

    // 2. Failed CLI install leaves existing skills untouched
    assert.throws(
      () =>
        applyPluginInstall({
          home,
          repoRoot: REPO_ROOT,
          platforms: ["copilot"],
          availableClis: new Set(["copilot", "claude"]),
          commandRunner: () => ({ status: 1, stdout: "", stderr: "network error" }),
        }),
      /Plugin command failed/,
    );
    assert.equal(existsSync(copilotGo), true, "failed install must not delete copilot skills");

    // 3. Targeting only --platform copilot cleans copilot but leaves claude untouched
    applyPluginInstall({
      home,
      repoRoot: REPO_ROOT,
      platforms: ["copilot"],
      availableClis: new Set(["copilot", "claude"]),
      commandRunner: () => ({ status: 0, stdout: "ok", stderr: "" }),
    });
    assert.equal(existsSync(copilotGo), false, "migrated copilot skill must be cleaned");
    assert.equal(existsSync(claudeEli5), true, "untargeted claude skill must be preserved");
  });
});

test("cleanOnly mode removes conflicting raw skills without running plugin commands, and preserves foreign-owned lockfile skills", () => {
  withTempHome((home) => {
    const agentsPr = path.join(home, ".agents", "skills", "pr");
    const foreignGo = path.join(home, ".agents", "skills", "go");
    const prefixCollidingRetro = path.join(home, ".agents", "skills", "retro");
    mkdirSync(agentsPr, { recursive: true });
    mkdirSync(foreignGo, { recursive: true });
    mkdirSync(prefixCollidingRetro, { recursive: true });
    writeFileSync(path.join(agentsPr, "SKILL.md"), "---\nname: pr\n---\n");
    writeFileSync(
      path.join(foreignGo, "SKILL.md"),
      readFileSync(path.join(REPO_ROOT, "skills", "go", "SKILL.md"), "utf8"),
    );
    writeFileSync(path.join(prefixCollidingRetro, "SKILL.md"), "---\nname: retro\n---\n");
    writeFileSync(
      path.join(home, ".agents", ".skill-lock.json"),
      JSON.stringify({
        version: 3,
        skills: {
          pr: { source: "jongio/skills", sourceUrl: "https://github.com/jongio/skills.git" },
          go: { source: "other-owner/other-repo", sourceType: "github" },
          retro: { source: "jongio/skills-extra", sourceUrl: "https://github.com/jongio/skills-extra.git" },
        },
      }),
    );

    const calls = [];
    const result = applyPluginInstall({
      home,
      repoRoot: REPO_ROOT,
      cleanOnly: true,
      availableClis: new Set(["copilot", "claude"]),
      commandRunner: (cmd, args) => {
        calls.push([cmd, ...args]);
        return { status: 0, stdout: "", stderr: "" };
      },
    });

    assert.equal(existsSync(agentsPr), false, "jongio/skills pr must be removed");
    assert.equal(existsSync(foreignGo), true, "foreign-owned go skill must be preserved");
    assert.equal(existsSync(prefixCollidingRetro), true, "prefix-colliding jongio/skills-extra skill must be preserved");
    assert.equal(calls.length, 0, "cleanOnly must not invoke plugin CLIs");
    assert.equal(result.pluginActions.length, 0);
  });
});

test("preserves ~/.agents/skills and ~/.codex/skills when Codex IDE or unmigrated Copilot is present unless cleanShared is enabled", () => {
  withTempHome((home) => {
    const agentsPr = path.join(home, ".agents", "skills", "pr");
    const foreignAgentsGo = path.join(home, ".agents", "skills", "go");
    const independentCopilotGo = path.join(home, ".copilot", "skills", "go");
    const codexRetro = path.join(home, ".codex", "skills", "retro");
    mkdirSync(agentsPr, { recursive: true });
    mkdirSync(foreignAgentsGo, { recursive: true });
    mkdirSync(independentCopilotGo, { recursive: true });
    mkdirSync(codexRetro, { recursive: true });
    writeFileSync(
      path.join(agentsPr, "SKILL.md"),
      readFileSync(path.join(REPO_ROOT, "skills", "pr", "SKILL.md"), "utf8"),
    );
    writeFileSync(path.join(foreignAgentsGo, "SKILL.md"), "---\nname: go\n---\nForeign go skill.\n");
    writeFileSync(
      path.join(independentCopilotGo, "SKILL.md"),
      readFileSync(path.join(REPO_ROOT, "skills", "go", "SKILL.md"), "utf8"),
    );
    writeFileSync(
      path.join(codexRetro, "SKILL.md"),
      readFileSync(path.join(REPO_ROOT, "skills", "retro", "SKILL.md"), "utf8"),
    );
    writeFileSync(
      path.join(home, ".agents", ".skill-lock.json"),
      JSON.stringify({
        version: 3,
        skills: {
          go: { source: "other-owner/other-repo", sourceType: "github" },
        },
      }),
    );

    // 1. Copilot + Codex CLI install preserves ~/.codex/skills and ~/.agents/skills for Codex IDE unless cleanShared is set
    applyPluginInstall({
      home,
      repoRoot: REPO_ROOT,
      platforms: ["copilot", "codex"],
      availableClis: new Set(["copilot", "codex"]),
      commandRunner: () => ({ status: 0, stdout: "ok", stderr: "" }),
    });
    assert.equal(existsSync(agentsPr), true, "shared ~/.agents/skills/pr must be preserved when ~/.codex exists");
    assert.equal(existsSync(codexRetro), true, "~/.codex/skills/retro must be preserved for Codex IDE without cleanShared");
    assert.equal(existsSync(foreignAgentsGo), true, "foreign ~/.agents/skills/go must be preserved");
    assert.equal(
      existsSync(independentCopilotGo),
      false,
      "independent canonical ~/.copilot/skills/go must be cleaned even when ~/.agents/skills/go is foreign-owned",
    );

    // 2. Remove .codex so only ~/.copilot exists; a codex-only cleanShared=false run must still preserve ~/.agents/skills for unmigrated Copilot
    rmSync(path.join(home, ".codex"), { recursive: true, force: true });
    applyPluginInstall({
      home,
      repoRoot: REPO_ROOT,
      platforms: ["codex"],
      availableClis: new Set(["copilot", "codex"]),
      commandRunner: () => ({ status: 0, stdout: "ok", stderr: "" }),
    });
    assert.equal(
      existsSync(agentsPr),
      true,
      "shared ~/.agents/skills/pr must be preserved during codex-only migration when ~/.copilot exists without .codex/.cline",
    );

    // 3. Re-create ~/.codex/skills/retro and verify cleanShared: true cleans both ~/.agents/skills/pr and ~/.codex/skills/retro
    mkdirSync(codexRetro, { recursive: true });
    writeFileSync(
      path.join(codexRetro, "SKILL.md"),
      readFileSync(path.join(REPO_ROOT, "skills", "retro", "SKILL.md"), "utf8"),
    );
    applyPluginInstall({
      home,
      repoRoot: REPO_ROOT,
      platforms: ["copilot", "codex"],
      cleanShared: true,
      availableClis: new Set(["copilot", "codex"]),
      commandRunner: () => ({ status: 0, stdout: "ok", stderr: "" }),
    });
    assert.equal(existsSync(agentsPr), false, "cleanShared: true removes ~/.agents/skills/pr");
    assert.equal(existsSync(codexRetro), false, "cleanShared: true removes ~/.codex/skills/retro");
    assert.equal(existsSync(foreignAgentsGo), true, "foreign ~/.agents/skills/go remains preserved");
  });
});

test("wrapper scripts exist and forward to scripts/install-plugin.mjs", () => {
  const ps1 = readFileSync(path.join(REPO_ROOT, "install.ps1"), "utf8");
  const sh = readFileSync(path.join(REPO_ROOT, "install.sh"), "utf8");
  assert.match(ps1, /install-plugin\.mjs/);
  assert.match(ps1, /\$InstallGlobalRules/);
  assert.match(ps1, /--install-global-rules/);
  assert.match(ps1, /\$RemoveGlobalRules/);
  assert.match(ps1, /--remove-global-rules/);
  assert.match(sh, /install-plugin\.mjs/);
  assert.equal(PLATFORM_TARGETS.length, 4);
});

test("parseInstallPluginArgs supports global rule flags and rejects combining install and remove", () => {
  const installParsed = parseInstallPluginArgs(["--install-global-rules", "--platform", "claude"]);
  assert.equal(installParsed.installGlobalRules, true);
  assert.equal(installParsed.removeGlobalRules, false);

  const removeParsed = parseInstallPluginArgs(["--remove-global-rules"]);
  assert.equal(removeParsed.installGlobalRules, false);
  assert.equal(removeParsed.removeGlobalRules, true);

  assert.throws(
    () => parseInstallPluginArgs(["--install-global-rules", "--remove-global-rules"]),
    /Cannot combine --install-global-rules and --remove-global-rules/,
  );
});

test("global confidentiality rules are opt-in, append without overwriting, update idempotently, and remove cleanly", () => {
  withTempHome((home) => {
    const agentsMd = path.join(home, ".agents", "AGENTS.md");
    const claudeMd = path.join(home, ".claude", "CLAUDE.md");
    const codexMd = path.join(home, ".codex", "AGENTS.md");
    const geminiMd = path.join(home, ".gemini", "GEMINI.md");
    const copilotMd = path.join(home, ".copilot", "copilot-instructions.md");

    mkdirSync(path.dirname(claudeMd), { recursive: true });
    mkdirSync(path.dirname(copilotMd), { recursive: true });
    writeFileSync(claudeMd, "# Personal Claude rules\n\nKeep answers short.\n", "utf8");
    writeFileSync(copilotMd, "# Personal Copilot instructions\n", "utf8");

    const okRunner = () => ({ status: 0, stdout: "ok", stderr: "" });
    const summarizeGlobalRuleActions = (result) =>
      result.globalRuleActions.map(({ path: p, action }) => [
        path.relative(home, p).replaceAll("\\", "/"),
        action,
      ]);

    // 1. Default install must never touch personal global instruction files
    applyPluginInstall({
      home,
      repoRoot: REPO_ROOT,
      availableClis: new Set(["copilot", "claude", "codex", "gemini"]),
      commandRunner: okRunner,
    });
    assert.equal(existsSync(agentsMd), false, "default install must not create ~/.agents/AGENTS.md");
    assert.equal(existsSync(codexMd), false, "default install must not create ~/.codex/AGENTS.md");
    assert.equal(existsSync(geminiMd), false, "default install must not create ~/.gemini/GEMINI.md");
    assert.equal(
      readFileSync(claudeMd, "utf8"),
      "# Personal Claude rules\n\nKeep answers short.\n",
      "default install must leave ~/.claude/CLAUDE.md untouched",
    );

    // 2. Dry run previews updates without writing
    const dry = applyPluginInstall({
      home,
      repoRoot: REPO_ROOT,
      installGlobalRules: true,
      dryRun: true,
      availableClis: new Set(["copilot", "claude", "codex", "gemini"]),
      commandRunner: okRunner,
    });
    assert.equal(dry.globalRuleActions.length, 4);
    assert.equal(existsSync(agentsMd), false, "dry run must not create ~/.agents/AGENTS.md");

    // 3. Opt-in install creates missing files and appends to existing files without overwriting
    const installed = applyPluginInstall({
      home,
      repoRoot: REPO_ROOT,
      installGlobalRules: true,
      availableClis: new Set(["copilot", "claude", "codex", "gemini"]),
      commandRunner: okRunner,
    });
    const canonicalBlocks = loadCanonicalGlobalRuleBlocks(REPO_ROOT)
      .map((rule) => rule.block)
      .join("\n\n");
    const confidentialityBlock = loadCanonicalGlobalRuleBlock(
      REPO_ROOT,
      "public-repo-confidentiality",
    );
    const noNegParallelismBlock = loadCanonicalGlobalRuleBlock(
      REPO_ROOT,
      "no-negative-parallelism",
    );
    const autonomousStandardsBlock = loadCanonicalGlobalRuleBlock(
      REPO_ROOT,
      "autonomous-standards",
    );
    assert.deepEqual(summarizeGlobalRuleActions(installed), [
      [".agents/AGENTS.md", "create"],
      [".claude/CLAUDE.md", "update"],
      [".codex/AGENTS.md", "create"],
      [".gemini/GEMINI.md", "create"],
    ]);
    assert.equal(readFileSync(agentsMd, "utf8"), `${canonicalBlocks}\n`);
    assert.equal(
      readFileSync(claudeMd, "utf8"),
      `# Personal Claude rules\n\nKeep answers short.\n\n${canonicalBlocks}\n`,
    );
    assert.equal(readFileSync(codexMd, "utf8"), `${canonicalBlocks}\n`);
    assert.equal(readFileSync(geminiMd, "utf8"), `${canonicalBlocks}\n`);
    assert.equal(
      readFileSync(copilotMd, "utf8"),
      "# Personal Copilot instructions\n",
      "Copilot loads the plugin .mdc rules natively and must not be duplicated into copilot-instructions.md",
    );

    // 4. Re-running is idempotent, upgrades legacy single-rule files in place, and preserves surrounding user content
    writeFileSync(
      claudeMd,
      `# Before\n\n${GLOBAL_RULE_START_MARKER}\nold block\n${GLOBAL_RULE_END_MARKER}\n\n# After\n`,
      "utf8",
    );
    const second = applyPluginInstall({
      home,
      repoRoot: REPO_ROOT,
      installGlobalRules: true,
      availableClis: new Set(["copilot", "claude", "codex", "gemini"]),
      commandRunner: okRunner,
    });
    assert.deepEqual(summarizeGlobalRuleActions(second), [
      [".agents/AGENTS.md", "unchanged"],
      [".claude/CLAUDE.md", "update"],
      [".codex/AGENTS.md", "unchanged"],
      [".gemini/GEMINI.md", "unchanged"],
    ]);
    assert.equal(
      readFileSync(claudeMd, "utf8"),
      `# Before\n\n${confidentialityBlock}\n\n# After\n\n${noNegParallelismBlock}\n\n${autonomousStandardsBlock}\n`,
    );

    // Re-running again after upgrading is completely idempotent
    const third = applyPluginInstall({
      home,
      repoRoot: REPO_ROOT,
      installGlobalRules: true,
      availableClis: new Set(["copilot", "claude", "codex", "gemini"]),
      commandRunner: okRunner,
    });
    assert.deepEqual(summarizeGlobalRuleActions(third), [
      [".agents/AGENTS.md", "unchanged"],
      [".claude/CLAUDE.md", "unchanged"],
      [".codex/AGENTS.md", "unchanged"],
      [".gemini/GEMINI.md", "unchanged"],
    ]);

    // 5. Remove strips only the managed block, preserves surrounding text, and deletes empty managed-only files
    const calls = [];
    const removed = applyPluginInstall({
      home,
      repoRoot: REPO_ROOT,
      removeGlobalRules: true,
      availableClis: new Set(),
      commandRunner: (cmd, args) => {
        calls.push([cmd, ...args]);
        return { status: 0, stdout: "", stderr: "" };
      },
    });
    assert.equal(calls.length, 0, "removeGlobalRules must not run plugin CLI installs");
    assert.deepEqual(summarizeGlobalRuleActions(removed), [
      [".agents/AGENTS.md", "delete"],
      [".claude/CLAUDE.md", "remove"],
      [".codex/AGENTS.md", "delete"],
      [".gemini/GEMINI.md", "delete"],
    ]);
    assert.equal(existsSync(agentsMd), false, "managed-only ~/.agents/AGENTS.md is removed cleanly");
    assert.equal(existsSync(codexMd), false, "managed-only ~/.codex/AGENTS.md is removed cleanly");
    assert.equal(existsSync(geminiMd), false, "managed-only ~/.gemini/GEMINI.md is removed cleanly");
    assert.equal(
      readFileSync(claudeMd, "utf8"),
      "# Before\n\n# After\n",
      "user content before and after the managed blocks is preserved",
    );

    // Legacy single-rule removal strips only the present block cleanly
    writeFileSync(
      claudeMd,
      `# Before\n\n${confidentialityBlock}\n\n# After\n`,
      "utf8",
    );
    const legacyRemoved = applyPluginInstall({
      home,
      repoRoot: REPO_ROOT,
      platforms: ["claude"],
      removeGlobalRules: true,
      availableClis: new Set(),
      commandRunner: okRunner,
    });
    assert.deepEqual(summarizeGlobalRuleActions(legacyRemoved), [
      [".claude/CLAUDE.md", "remove"],
    ]);
    assert.equal(readFileSync(claudeMd, "utf8"), "# Before\n\n# After\n");

    // Installing into an existing whitespace-only file writes clean blocks without leading blank lines
    writeFileSync(claudeMd, "   \n\n", "utf8");
    const fromEmpty = applyPluginInstall({
      home,
      repoRoot: REPO_ROOT,
      platforms: ["claude"],
      installGlobalRules: true,
      availableClis: new Set(),
      commandRunner: okRunner,
    });
    assert.deepEqual(summarizeGlobalRuleActions(fromEmpty), [
      [".claude/CLAUDE.md", "update"],
    ]);
    assert.equal(readFileSync(claudeMd, "utf8"), `${canonicalBlocks}\n`);

    // Removing when no managed blocks exist is a no-op
    writeFileSync(claudeMd, "# Unmanaged file\n", "utf8");
    const unmanagedRemoved = applyPluginInstall({
      home,
      repoRoot: REPO_ROOT,
      platforms: ["claude"],
      removeGlobalRules: true,
      availableClis: new Set(),
      commandRunner: okRunner,
    });
    assert.deepEqual(summarizeGlobalRuleActions(unmanagedRemoved), []);
    assert.equal(readFileSync(claudeMd, "utf8"), "# Unmanaged file\n");
  });
});

test("global confidentiality rule installer fails closed on malformed markers and symlinked parent directories", () => {
  withTempHome((home) => {
    const claudeMd = path.join(home, ".claude", "CLAUDE.md");
    mkdirSync(path.dirname(claudeMd), { recursive: true });
    const secondRule = GLOBAL_RULES[1];
    const malformedFixtures = [
      `# Keep me\n${GLOBAL_RULE_START_MARKER}\nmissing end marker\n`,
      `# Keep me\n${GLOBAL_RULE_END_MARKER}\n${GLOBAL_RULE_START_MARKER}\n`,
      `# Keep me\n${GLOBAL_RULE_START_MARKER}\nfirst\n${GLOBAL_RULE_START_MARKER}\n${GLOBAL_RULE_END_MARKER}\n`,
      `# Keep me\n${GLOBAL_RULE_START_MARKER}\nfirst\n${GLOBAL_RULE_END_MARKER}\n${GLOBAL_RULE_END_MARKER}\n`,
      `# Keep me\n${secondRule.startMarker}\nmissing end marker for second rule\n`,
      `# Keep me\n${GLOBAL_RULE_START_MARKER}\nouter\n${secondRule.startMarker}\noverlapping\n${GLOBAL_RULE_END_MARKER}\n${secondRule.endMarker}\n`,
    ];
    for (const corrupt of malformedFixtures) {
      writeFileSync(claudeMd, corrupt, "utf8");
      for (const modeOptions of [{ installGlobalRules: true }, { removeGlobalRules: true }]) {
        assert.throws(
          () =>
            applyPluginInstall({
              home,
              repoRoot: REPO_ROOT,
              platforms: ["claude"],
              ...modeOptions,
              availableClis: new Set(["claude"]),
              commandRunner: () => ({ status: 0, stdout: "", stderr: "" }),
            }),
          /Malformed jongio-skills global rule markers/,
        );
        assert.equal(
          readFileSync(claudeMd, "utf8"),
          corrupt,
          "file with malformed markers must not be modified",
        );
      }
    }

    // Preserve CRLF line endings across append, idempotent update, and remove
    const crlfBlocks = loadCanonicalGlobalRuleBlocks(REPO_ROOT)
      .map((rule) => rule.block)
      .join("\n\n")
      .replaceAll("\n", "\r\n");
    writeFileSync(claudeMd, "# Windows file\r\n\r\nKeep CRLF.\r\n", "utf8");
    const claudeScopedInstall = applyPluginInstall({
      home,
      repoRoot: REPO_ROOT,
      platforms: ["claude"],
      installGlobalRules: true,
      availableClis: new Set(),
      commandRunner: () => ({ status: 0, stdout: "", stderr: "" }),
    });
    assert.deepEqual(
      claudeScopedInstall.globalRuleActions.map(({ path: p, action }) => [
        path.relative(home, p).replaceAll("\\", "/"),
        action,
      ]),
      [[".claude/CLAUDE.md", "update"]],
      "platform-scoped installGlobalRules targets only that platform and works without a CLI in PATH",
    );
    assert.equal(
      existsSync(path.join(home, ".agents", "AGENTS.md")),
      false,
      "platform-scoped installGlobalRules must not write shared ~/.agents/AGENTS.md",
    );
    assert.equal(
      readFileSync(claudeMd, "utf8"),
      `# Windows file\r\n\r\nKeep CRLF.\r\n\r\n${crlfBlocks}\r\n`,
    );
    applyPluginInstall({
      home,
      repoRoot: REPO_ROOT,
      platforms: ["claude"],
      removeGlobalRules: true,
      availableClis: new Set(),
      commandRunner: () => ({ status: 0, stdout: "", stderr: "" }),
    });
    assert.equal(readFileSync(claudeMd, "utf8"), "# Windows file\r\n\r\nKeep CRLF.\r\n");

    // Standalone installGlobalRules without any CLI in PATH writes shared ~/.agents/AGENTS.md
    const standalone = applyPluginInstall({
      home,
      repoRoot: REPO_ROOT,
      installGlobalRules: true,
      availableClis: new Set(),
      commandRunner: () => ({ status: 0, stdout: "", stderr: "" }),
    });
    assert.deepEqual(
      standalone.globalRuleActions.map(({ path: p, action }) => [
        path.relative(home, p).replaceAll("\\", "/"),
        action,
      ]),
      [[".agents/AGENTS.md", "create"]],
    );
    assert.equal(existsSync(path.join(home, ".agents", "AGENTS.md")), true);

    // Copilot-only installGlobalRules writes no dotfiles (Copilot loads com.github.copilot/rules/ natively)
    const copilotOnly = applyPluginInstall({
      home,
      repoRoot: REPO_ROOT,
      platforms: ["copilot"],
      installGlobalRules: true,
      availableClis: new Set(["copilot"]),
      commandRunner: () => ({ status: 0, stdout: "ok", stderr: "" }),
    });
    assert.deepEqual(copilotOnly.globalRuleActions, []);

    // Symlinked/junctioned parent directory must also fail closed
    const outsideDir = path.join(home, "outside-target");
    const linkedAgentsDir = path.join(home, ".agents");
    mkdirSync(outsideDir, { recursive: true });
    rmSync(linkedAgentsDir, { recursive: true, force: true });
    symlinkSync(outsideDir, linkedAgentsDir, process.platform === "win32" ? "junction" : "dir");
    assert.throws(
      () =>
        applyPluginInstall({
          home,
          repoRoot: REPO_ROOT,
          installGlobalRules: true,
          availableClis: new Set(),
          commandRunner: () => ({ status: 0, stdout: "", stderr: "" }),
        }),
      /Refusing to modify global instruction file inside symlinked directory/,
    );
    assert.equal(existsSync(path.join(outsideDir, "AGENTS.md")), false);
  });
});

test("global confidentiality rule installer re-reads live edits made during CLI install and preserves restrictive permissions", () => {
  withTempHome((home) => {
    const claudeMd = path.join(home, ".claude", "CLAUDE.md");
    mkdirSync(path.dirname(claudeMd), { recursive: true });
    writeFileSync(claudeMd, "# Original Claude rules\n", "utf8");
    if (process.platform !== "win32") {
      chmodSync(claudeMd, 0o600);
    }

    const canonicalBlocks = loadCanonicalGlobalRuleBlocks(REPO_ROOT)
      .map((rule) => rule.block)
      .join("\n\n");
    const result = applyPluginInstall({
      home,
      repoRoot: REPO_ROOT,
      platforms: ["claude"],
      installGlobalRules: true,
      availableClis: new Set(["claude"]),
      commandRunner: (_cmd, args) => {
        if (args[1] === "install") {
          writeFileSync(
            claudeMd,
            "# Original Claude rules\n\nAdded while CLI ran.\n",
            "utf8",
          );
        }
        return { status: 0, stdout: "ok", stderr: "" };
      },
    });

    assert.deepEqual(
      result.globalRuleActions.map(({ path: p, action }) => [
        path.relative(home, p).replaceAll("\\", "/"),
        action,
      ]),
      [[".claude/CLAUDE.md", "update"]],
    );
    assert.equal(
      readFileSync(claudeMd, "utf8"),
      `# Original Claude rules\n\nAdded while CLI ran.\n\n${canonicalBlocks}\n`,
      "edits written during plugin CLI execution must be preserved",
    );
    if (process.platform !== "win32") {
      assert.equal(
        statSync(claudeMd).mode & 0o777,
        0o600,
        "restrictive 0600 permissions must be preserved on install update",
      );
    }

    applyPluginInstall({
      home,
      repoRoot: REPO_ROOT,
      platforms: ["claude"],
      removeGlobalRules: true,
      availableClis: new Set(),
      commandRunner: () => ({ status: 0, stdout: "", stderr: "" }),
    });
    assert.equal(
      readFileSync(claudeMd, "utf8"),
      "# Original Claude rules\n\nAdded while CLI ran.\n",
    );
    if (process.platform !== "win32") {
      assert.equal(
        statSync(claudeMd).mode & 0o777,
        0o600,
        "restrictive 0600 permissions must be preserved on remove update",
      );
    }
  });
});

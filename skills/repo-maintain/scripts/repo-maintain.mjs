#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, extname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { Script, createContext } from "node:vm";

export const DEFAULT_CONFIG = Object.freeze({
  branch: "repo-maintain/automated",
  escalationLabel: "needs-maintainer-review",
  cooldownDays: 7,
  coverageThreshold: 80,
  autoMerge: true,
  copilotReview: false,
  trustedAuthors: [],
  repos: [],
});

export const DIMENSION_MAX = Object.freeze({
  ci: 20,
  coverage: 20,
  deps: 15,
  secops: 15,
  docs: 10,
  skillsEvals: 10,
  backlog: 10,
});

const STEALTH_PATTERNS = [
  { id: "cwe-id", regex: /\bCWE-\d+\b/i },
  { id: "cve-id", regex: /\bCVE-\d{4}-\d{4,}\b/i },
  { id: "ghsa-id", regex: /\bGHSA-[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4}\b/i },
  { id: "cvss-score", regex: /\bCVSS\b/i },
  { id: "zero-day", regex: /\b(?:0-day|zero-day)\b/i },
  { id: "framework-label", regex: /\b(?:OWASP|STRIDE)\b/i },
  { id: "exploit-term", regex: /\b(?:exploit(?:able|ation|s)?|vulnerabilit(?:y|ies)|vulnerable|attack vector|payload)\b/i },
  { id: "vuln-class", regex: /\b(?:command injection|path traversal|sql injection|sqli|xss|ssrf|rce)\b/i },
];

const GITHUB_LOGIN_RE = /^[A-Za-z0-9_](?:[A-Za-z0-9_-]{0,37}[A-Za-z0-9_])?$/;
const SAFE_BRANCH_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$/;

function normalizeValidLogin(raw) {
  if (typeof raw !== "string") return null;
  const candidate = raw.trim().replace(/^@/, "");
  return GITHUB_LOGIN_RE.test(candidate) ? candidate : null;
}

function normalizeSafeBranch(raw) {
  if (typeof raw !== "string") return DEFAULT_CONFIG.branch;
  const candidate = raw.trim();
  if (
    !SAFE_BRANCH_RE.test(candidate) ||
    candidate.includes("..") ||
    candidate.includes("//") ||
    candidate.endsWith("/") ||
    candidate.endsWith(".lock")
  ) {
    return DEFAULT_CONFIG.branch;
  }
  return candidate;
}

export function parseCodeownersMaintainer(content) {
  if (typeof content !== "string" || !content.trim()) return null;
  let globalOwner = null;
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, "").trim();
    if (!line) continue;
    const parts = line.split(/\s+/);
    if (parts[0] !== "*" || parts.length < 2) continue;
    const handles = parts
      .slice(1)
      .filter((token) => token.startsWith("@") && !token.includes("/"))
      .map((token) => token.slice(1));
    if (handles.length > 0) {
      globalOwner = handles[0];
    }
  }
  return globalOwner;
}

export function resolveConfig({
  cwd = process.cwd(),
  policyPath = null,
  cliFlags = {},
  repoOwner = null,
  authUser = null,
  visibility = "PUBLIC",
} = {}) {
  const candidates = policyPath
    ? [resolve(cwd, policyPath)]
    : [
        join(cwd, ".github", "repo-maintain.json"),
        join(cwd, ".github", "maintain.json"),
        join(cwd, ".maintain.json"),
      ];

  let fileConfig = {};
  let configSource = null;
  if (policyPath) {
    const explicitPath = resolve(cwd, policyPath);
    if (!existsSync(explicitPath)) {
      throw new Error(`Explicit policy file not found: ${policyPath}`);
    }
    fileConfig = JSON.parse(readFileSync(explicitPath, "utf8"));
    configSource = explicitPath;
  } else {
    for (const candidate of candidates) {
      if (existsSync(candidate)) {
        fileConfig = JSON.parse(readFileSync(candidate, "utf8"));
        configSource = candidate;
        break;
      }
    }
  }

  let codeownersMaintainer = null;
  for (const coPath of [join(cwd, ".github", "CODEOWNERS"), join(cwd, "CODEOWNERS")]) {
    if (existsSync(coPath)) {
      codeownersMaintainer = parseCodeownersMaintainer(readFileSync(coPath, "utf8"));
      if (codeownersMaintainer) break;
    }
  }

  const merged = {
    ...DEFAULT_CONFIG,
    ...fileConfig,
    ...Object.fromEntries(Object.entries(cliFlags).filter(([, v]) => v !== undefined)),
  };
  merged.branch = normalizeSafeBranch(merged.branch);
  const rawCooldown = merged.cooldownDays;
  const parsedCooldown =
    typeof rawCooldown === "number"
      ? rawCooldown
      : typeof rawCooldown === "string" && rawCooldown.trim() !== ""
        ? Number(rawCooldown)
        : NaN;
  merged.cooldownDays =
    Number.isFinite(parsedCooldown) && parsedCooldown >= 0
      ? parsedCooldown
      : DEFAULT_CONFIG.cooldownDays;

  const candidatesOrder = [
    ["cli", cliFlags.maintainer],
    ["policy-file", fileConfig.maintainer],
    ["codeowners", codeownersMaintainer],
    ["repo-owner", repoOwner],
    ["auth-user", authUser],
  ];
  let maintainer = null;
  let maintainerSource = null;
  for (const [source, rawCandidate] of candidatesOrder) {
    const valid = normalizeValidLogin(rawCandidate);
    if (valid) {
      maintainer = valid;
      maintainerSource = source;
      break;
    }
  }

  if (typeof merged.autoMerge !== "boolean") {
    throw new Error(`Invalid boolean setting for autoMerge: ${String(merged.autoMerge)}`);
  }
  if (typeof merged.copilotReview !== "boolean") {
    throw new Error(`Invalid boolean setting for copilotReview: ${String(merged.copilotReview)}`);
  }
  if (typeof visibility !== "string" || !visibility.trim()) {
    visibility = "PUBLIC";
  }
  const normalizedVisibility = visibility.trim().toUpperCase();
  const stealthMode = normalizedVisibility !== "PRIVATE";

  return {
    ...merged,
    autoMerge: merged.autoMerge,
    copilotReview: merged.copilotReview,
    maintainer,
    maintainerSource,
    configSource,
    visibility: normalizedVisibility,
    stealthMode,
    prDeliveryArgs: [
      `--merge=${merged.autoMerge ? "auto" : "approval"}`,
      ...(merged.copilotReview ? [] : ["--no-copilot"]),
    ],
  };
}

export function sanitizeRepoKey(repo) {
  const cleaned = String(repo || "unknown__repo")
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, "__");
  if (!cleaned || /^\.+$/.test(cleaned)) {
    return "unknown__repo";
  }
  return cleaned;
}

export function getReceiptPath(stateDir, repo) {
  const baseDir = stateDir || join(homedir(), ".copilot", "repo-maintain");
  return join(baseDir, `${sanitizeRepoKey(repo)}.json`);
}

export function readReceipt(stateDir, repo) {
  const path = getReceiptPath(stateDir, repo);
  if (!existsSync(path)) return null;
  return JSON.parse(readFileSync(path, "utf8"));
}

export const REQUIRED_CORE_PHASES = Object.freeze([
  "governance",
  "deps",
  "secops",
  "refactor",
  "coverage",
  "docs",
]);

export function writeReceipt(stateDir, repo, receipt = {}) {
  const path = getReceiptPath(stateDir, repo);
  const dir = dirname(path);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  const phasesRun = Array.isArray(receipt.phasesRun) ? receipt.phasesRun : [];
  const hasFailedPhases =
    receipt.incomplete === true ||
    (receipt.failedPhases !== undefined &&
      (!Array.isArray(receipt.failedPhases) || receipt.failedPhases.length > 0));
  const requiredPhases =
    receipt.skillsEvalsApplicable === false
      ? REQUIRED_CORE_PHASES
      : [...REQUIRED_CORE_PHASES, "skills", "evals"];
  const coversAllPhases =
    !hasFailedPhases &&
    Array.isArray(receipt.phasesRun) &&
    requiredPhases.every((phase) => phasesRun.includes(phase));
  const explicitCompleteMarker =
    receipt.partialRun === undefined || receipt.partialRun === false;
  const payload = {
    ...receipt,
    repo,
    phasesRun,
    partialRun: !explicitCompleteMarker || !coversAllPhases,
    timestamp: receipt.timestamp || new Date().toISOString(),
  };
  writeFileSync(path, `${JSON.stringify(payload, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  chmodSync(path, 0o600);
  return payload;
}

export function evaluateSkipGate({
  receipt = null,
  headSha = null,
  newAdvisories = null,
  failingCiRuns = null,
  untriagedItems = null,
  force = false,
  stages = [],
  stagesSpecified = false,
} = {}) {
  if (force) {
    return { skip: false, reason: "forced run requested (--force)" };
  }
  if (stagesSpecified || (Array.isArray(stages) && stages.length > 0)) {
    return {
      skip: false,
      reason: `explicit stages requested (${Array.isArray(stages) ? stages.join(",") : ""})`,
    };
  }
  if (!receipt || typeof receipt !== "object" || !receipt.lastMaintainSha) {
    return { skip: false, reason: "no prior maintenance receipt found" };
  }
  const parsedTimestamp =
    typeof receipt.timestamp === "string" && receipt.timestamp.trim() !== ""
      ? Date.parse(receipt.timestamp)
      : NaN;
  if (!Number.isFinite(parsedTimestamp) || parsedTimestamp > Date.now()) {
    return {
      skip: false,
      reason: "prior maintenance receipt has a missing, malformed, or future timestamp",
    };
  }
  const invalidOrNonEmptyFailedPhases =
    receipt.failedPhases !== undefined &&
    (!Array.isArray(receipt.failedPhases) || receipt.failedPhases.length > 0);
  if (receipt.incomplete || invalidOrNonEmptyFailedPhases) {
    return {
      skip: false,
      reason: `prior maintenance receipt has unresolved failed phases (${Array.isArray(receipt.failedPhases) ? receipt.failedPhases.join(",") : "incomplete"})`,
    };
  }
  const requiredPhases =
    receipt.skillsEvalsApplicable === false
      ? REQUIRED_CORE_PHASES
      : [...REQUIRED_CORE_PHASES, "skills", "evals"];
  const coversAllPhases =
    (receipt.partialRun === undefined || receipt.partialRun === false) &&
    Array.isArray(receipt.phasesRun) &&
    requiredPhases.every((phase) => receipt.phasesRun.includes(phase));
  if (!coversAllPhases) {
    return {
      skip: false,
      reason: "prior maintenance receipt only covered a partial stage subset",
    };
  }
  if (!headSha || receipt.lastMaintainSha !== headSha) {
    return {
      skip: false,
      reason: `default branch HEAD changed (${receipt.lastMaintainSha} -> ${headSha || "unknown"})`,
    };
  }
  const parseNonNegativeCount = (val) => {
    if (typeof val === "number") {
      return Number.isInteger(val) && val >= 0 ? val : null;
    }
    if (typeof val === "string" && val.trim() !== "") {
      const parsed = Number(val);
      return Number.isInteger(parsed) && parsed >= 0 ? parsed : null;
    }
    return null;
  };
  const advisoriesCount = parseNonNegativeCount(newAdvisories);
  const failingCiCount = parseNonNegativeCount(failingCiRuns);
  const untriagedCount = parseNonNegativeCount(untriagedItems);
  if (advisoriesCount === null || failingCiCount === null || untriagedCount === null) {
    return { skip: false, reason: "unverified or invalid observation counts" };
  }
  if (advisoriesCount > 0) {
    return { skip: false, reason: `${advisoriesCount} new security advisor${advisoriesCount === 1 ? "y" : "ies"} detected` };
  }
  if (failingCiCount > 0) {
    return { skip: false, reason: `${failingCiCount} failing default-branch CI run(s) detected` };
  }
  if (untriagedCount > 0) {
    return { skip: false, reason: `${untriagedCount} untriaged inbound issue(s)/PR(s) detected` };
  }
  return {
    skip: true,
    reason: "fast no-op: HEAD unchanged and healthy",
  };
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

export function scoreToGrade(score) {
  if (score >= 97) return "A+";
  if (score >= 90) return "A";
  if (score >= 80) return "B";
  if (score >= 70) return "C";
  if (score >= 60) return "D";
  return "F";
}

export function computeHealthScore(findings = {}) {
  const ci = findings.ci ?? {};
  const ciDeductions =
    (ci.defaultBranchFailing ? 10 : 0) +
    Math.min(8, (Number(ci.unpinnedActions) || 0) * 4) +
    (ci.missingLeastPrivilegePermissions ? 4 : 0) +
    (ci.missingConcurrencyOrCache ? 3 : 0) +
    (ci.scriptInjectionSinks ? 5 : 0) +
    (ci.missingNamingHygieneCiGate ? 3 : 0);
  const ciScore = clamp(
    typeof ci.score === "number" ? ci.score : DIMENSION_MAX.ci - ciDeductions,
    0,
    DIMENSION_MAX.ci,
  );

  const cov = findings.coverage ?? {};
  const covDeductions =
    (cov.overallBelowThreshold ? 8 : 0) +
    (cov.diffBelowThreshold ? 8 : 0) +
    Math.min(8, (Number(cov.untestedEntrypoints) || 0) * 4) +
    Math.min(8, (Number(cov.branchLineGapModules) || 0) * 4) +
    (cov.runtimeConsoleErrors ? 5 : 0);
  const covScore = clamp(
    typeof cov.score === "number" ? cov.score : DIMENSION_MAX.coverage - covDeductions,
    0,
    DIMENSION_MAX.coverage,
  );

  const deps = findings.deps ?? {};
  const depsDeductions =
    (deps.unpatchedKev ? 15 : 0) +
    Math.min(12, (Number(deps.unpatchedCriticalHigh) || 0) * 8) +
    (deps.copyleftConflict ? 10 : 0) +
    Math.min(6, (Number(deps.stalledCompanionPrs) || 0) * 3) +
    (deps.cooldownViolation ? 4 : 0);
  const depsScore = clamp(
    typeof deps.score === "number" ? deps.score : DIMENSION_MAX.deps - depsDeductions,
    0,
    DIMENSION_MAX.deps,
  );

  const sec = findings.secops ?? {};
  const secDeductions =
    (sec.leakedSecrets ? 15 : 0) +
    (Number(sec.highConfidenceFindings) || 0) * 8 +
    (sec.repoSecuritySettingsDisabled ? 4 : 0) +
    (sec.stealthViolation ? 15 : 0);
  const secScore = clamp(
    typeof sec.score === "number" ? sec.score : DIMENSION_MAX.secops - secDeductions,
    0,
    DIMENSION_MAX.secops,
  );

  const docs = findings.docs ?? {};
  const docsDeductions =
    Math.min(9, (Number(docs.brokenLinks) || 0) * 3) +
    Math.min(9, (Number(docs.staleFlags) || 0) * 3) +
    (docs.missingGovernanceFiles ? 4 : 0) +
    Math.min(6, (Number(docs.namingViolations) || 0) * 2);
  const docsScore = clamp(
    typeof docs.score === "number" ? docs.score : DIMENSION_MAX.docs - docsDeductions,
    0,
    DIMENSION_MAX.docs,
  );

  const se = findings.skillsEvals ?? {};
  const seApplicable = se.applicable !== false;
  const seDeductions = seApplicable
    ? (se.skillLintFailed ? 5 : 0) +
      (se.evalLintFailed ? 5 : 0) +
      (se.nonDecisiveWeights ? 3 : 0) +
      (se.unsafeCiEvalWorkflow ? 3 : 0)
    : 0;
  const seScore = clamp(
    typeof se.score === "number" ? se.score : DIMENSION_MAX.skillsEvals - seDeductions,
    0,
    DIMENSION_MAX.skillsEvals,
  );

  const bg = findings.backlog ?? {};
  const bgDeductions =
    Math.min(6, (Number(bg.unrespondedOver24h) || 0) * 3) +
    Math.min(6, (Number(bg.untriagedExternalPrs) || 0) * 2) +
    Math.min(4, (Number(bg.staleBallInMaintainerCourt) || 0) * 2);
  const bgScore = clamp(
    typeof bg.score === "number" ? bg.score : DIMENSION_MAX.backlog - bgDeductions,
    0,
    DIMENSION_MAX.backlog,
  );

  const dimensions = {
    ci: ciScore,
    coverage: covScore,
    deps: depsScore,
    secops: secScore,
    docs: docsScore,
    skillsEvals: seScore,
    backlog: bgScore,
  };

  const total = Object.values(dimensions).reduce((sum, n) => sum + n, 0);
  const grade = scoreToGrade(total);

  return {
    score: total,
    maxScore: 100,
    grade,
    dimensions,
    skillsEvalsApplicable: seApplicable,
  };
}

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function checkStealthViolations(
  text,
  { visibility = "PUBLIC", privateRepos = [], fleetMode = false, requireNonEmpty = false } = {},
) {
  const normalizedVisibility = String(visibility || "PUBLIC").toUpperCase();
  const stealthMode = normalizedVisibility !== "PRIVATE";
  if (typeof text !== "string" || (requireNonEmpty && !text.trim())) {
    return {
      ok: false,
      stealthMode,
      violations: ["missing-input: non-empty string --text is required"],
    };
  }
  if (!stealthMode) {
    return { ok: true, stealthMode: false, violations: [] };
  }

  const violations = [];
  if (
    fleetMode &&
    (!Array.isArray(privateRepos) || privateRepos.filter((r) => String(r || "").trim()).length === 0)
  ) {
    violations.push("missing-private-repos: fleet mode requires a non-empty --private-repos inventory");
  }
  for (const { id, regex } of STEALTH_PATTERNS) {
    if (regex.test(text)) {
      violations.push(`${id}: [redacted]`);
    }
  }
  for (const privRepo of Array.isArray(privateRepos) ? privateRepos : []) {
    const raw = String(privRepo || "")
      .trim()
      .replace(/\.git$/i, "");
    if (!raw) continue;
    const bareName = raw.includes("/") ? raw.split("/").pop() : raw;
    const candidates = [raw, bareName].filter(Boolean);
    const leaked = candidates.some((candidate) => {
      const pattern = new RegExp(
        `(?<![a-z0-9_-])${escapeRegex(candidate)}(?=(?:\\.git\\b|[^a-z0-9_-]|$))`,
        "i",
      );
      return pattern.test(text);
    });
    if (leaked) {
      violations.push("private-repo-leak: [redacted]");
    }
  }

  return {
    ok: violations.length === 0,
    stealthMode: true,
    violations,
  };
}

const MECHANICAL_COMPANION_KINDS = new Set([
  "required-azd-version",
  "go-toolchain-govulncheck",
  "codeql-action-lockstep-sha",
]);

const PERMISSIVE_SPDX_TOKEN =
  /^(?:MIT|Apache-2\.0|BSD-2-Clause|BSD-3-Clause|ISC|0BSD|Unlicense|CC0-1\.0|BlueOak-1\.0\.0)$/i;
const COPYLEFT_SPDX_TOKEN =
  /^(?:GPL-(?:2\.0|3\.0)(?:-(?:only|or-later))?|LGPL-(?:2\.1|3\.0)(?:-(?:only|or-later))?|AGPL-3\.0(?:-(?:only|or-later))?|SSPL-1\.0|EUPL-1\.2)$/i;
const MAX_SPDX_LENGTH = 512;
const MAX_SPDX_TOKENS = 128;
const MAX_SPDX_DEPTH = 16;

export function evaluateSpdxExpression(expression) {
  if (
    typeof expression !== "string" ||
    !expression.trim() ||
    expression.length > MAX_SPDX_LENGTH
  ) {
    return { valid: false, canBePermissive: false, hasCopyleft: false };
  }
  const tokens = [];
  const tokenRegex = /\s*(\(|\)|\bAND\b|\bOR\b|\bWITH\b|[A-Za-z0-9._+-]+)\s*/gy;
  let lastIndex = 0;
  let match;
  while ((match = tokenRegex.exec(expression)) !== null) {
    if (match.index !== lastIndex) {
      return { valid: false, canBePermissive: false, hasCopyleft: false };
    }
    tokens.push(match[1]);
    if (tokens.length > MAX_SPDX_TOKENS) {
      return { valid: false, canBePermissive: false, hasCopyleft: false };
    }
    lastIndex = tokenRegex.lastIndex;
  }
  if (lastIndex !== expression.length || tokens.length === 0) {
    return { valid: false, canBePermissive: false, hasCopyleft: false };
  }
  if (tokens.some((t) => /^WITH$/i.test(t))) {
    return { valid: false, canBePermissive: false, hasCopyleft: false };
  }

  let pos = 0;
  let hasCopyleft = false;

  function parseOr(depth) {
    if (depth > MAX_SPDX_DEPTH) return null;
    let left = parseAnd(depth);
    if (!left) return null;
    while (pos < tokens.length && /^OR$/i.test(tokens[pos])) {
      pos += 1;
      const right = parseAnd(depth);
      if (!right) return null;
      left = { canBePermissive: left.canBePermissive || right.canBePermissive };
    }
    return left;
  }

  function parseAnd(depth) {
    let left = parsePrimary(depth);
    if (!left) return null;
    while (pos < tokens.length && /^AND$/i.test(tokens[pos])) {
      pos += 1;
      const right = parsePrimary(depth);
      if (!right) return null;
      left = { canBePermissive: left.canBePermissive && right.canBePermissive };
    }
    return left;
  }

  function parsePrimary(depth) {
    if (pos >= tokens.length || depth > MAX_SPDX_DEPTH) return null;
    const tok = tokens[pos];
    if (tok === "(") {
      pos += 1;
      const inner = parseOr(depth + 1);
      if (!inner || pos >= tokens.length || tokens[pos] !== ")") return null;
      pos += 1;
      return inner;
    }
    if (tok === ")" || /^(?:AND|OR|WITH)$/i.test(tok)) return null;
    pos += 1;
    if (PERMISSIVE_SPDX_TOKEN.test(tok)) {
      return { canBePermissive: true };
    }
    if (COPYLEFT_SPDX_TOKEN.test(tok)) {
      hasCopyleft = true;
      return { canBePermissive: false };
    }
    return null;
  }

  const ast = parseOr(0);
  if (!ast || pos !== tokens.length) {
    return { valid: false, canBePermissive: false, hasCopyleft: false };
  }
  return { valid: true, canBePermissive: ast.canBePermissive, hasCopyleft };
}

export function classifyDependencyPr({
  companionSyncKind = null,
  semverBump = null,
  breakingChange = false,
  license = null,
  repoLicense = null,
  releaseAgeDays = null,
  cooldownDays = 7,
  isKevActiveExploit = false,
  hasOlderPatchedVersion = null,
} = {}) {
  const validSemver =
    typeof semverBump === "string" && /^(?:patch|minor|major)$/i.test(semverBump.trim());
  const validLicense = typeof license === "string" && license.trim().length > 0;
  const validRepoLicense = typeof repoLicense === "string" && repoLicense.trim().length > 0;
  const parsedAge =
    typeof releaseAgeDays === "number" ||
    (typeof releaseAgeDays === "string" && releaseAgeDays.trim() !== "")
      ? Number(releaseAgeDays)
      : NaN;
  const validAge = Number.isFinite(parsedAge) && parsedAge >= 0;
  const parsedCooldown =
    typeof cooldownDays === "number" ||
    (typeof cooldownDays === "string" && cooldownDays.trim() !== "")
      ? Number(cooldownDays)
      : NaN;
  const validCooldown = Number.isFinite(parsedCooldown) && parsedCooldown >= 0;

  if (!validSemver || !validLicense || !validRepoLicense || !validAge || !validCooldown) {
    return {
      action: "escalate-needs-attention",
      reason:
        "missing or unverified dependency metadata (semverBump, license, repoLicense, releaseAgeDays, and cooldownDays are required)",
    };
  }

  const repoSpdx = evaluateSpdxExpression(repoLicense);
  if (!repoSpdx.valid) {
    return {
      action: "escalate-needs-attention",
      reason: `unrecognized or unsupported repository SPDX expression (${repoLicense}) requires maintainer review`,
    };
  }

  const depSpdx = evaluateSpdxExpression(license);
  if (!depSpdx.valid) {
    return {
      action: "escalate-needs-attention",
      reason: `unrecognized or unverified dependency SPDX expression (${license}) requires maintainer review`,
    };
  }

  if (!repoSpdx.canBePermissive) {
    return {
      action: "escalate-needs-attention",
      reason: `non-permissive repository license (${repoLicense}) requires maintainer review before automatic dependency merge`,
    };
  }

  if (!depSpdx.canBePermissive) {
    return {
      action: "escalate-needs-attention",
      reason: `incompatible copyleft license (${license}) in ${repoLicense} repository`,
    };
  }

  if (breakingChange !== false || semverBump.trim().toLowerCase() === "major") {
    return {
      action: "escalate-needs-attention",
      reason: "semver-major or breaking dependency update requires maintainer decision",
    };
  }

  const cooldownPassed =
    parsedAge >= parsedCooldown ||
    (isKevActiveExploit === true && hasOlderPatchedVersion === false);
  if (!cooldownPassed) {
    return {
      action: "hold-cooldown",
      reason: `release age (${parsedAge}d) is below cooldownDays (${parsedCooldown}d) without KEV bypass`,
    };
  }

  if (companionSyncKind) {
    if (MECHANICAL_COMPANION_KINDS.has(companionSyncKind)) {
      return {
        action: "auto-companion-sync",
        reason: `mechanical companion sync (${companionSyncKind}) eligible for zero-touch pr --merge=auto --no-copilot`,
      };
    }
    return {
      action: "escalate-needs-attention",
      reason: `non-mechanical companion failure (${companionSyncKind}) requires maintainer review`,
    };
  }

  return {
    action: "auto-merge-ready",
    reason: "vetted update passes cooldown and license gates",
  };
}

const NAMING_MAX_RULES = 200;
const NAMING_MAX_PATTERN_LENGTH = 256;
const NAMING_MAX_FINDINGS = 500;
const NAMING_MAX_FILE_BYTES = 2 * 1024 * 1024;
const NAMING_GIT_MAX_BUFFER = 64 * 1024 * 1024;
const NAMING_REGEX_TIMEOUT_MS = 250;
const NAMING_REGEX_LINE_SCRIPT = new Script(`
  (() => {
    const hits = [];
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (!line) continue;
      let allowed = false;
      for (let k = 0; k < allowlist.length; k += 1) {
        if (line.includes(allowlist[k]) || rel.includes(allowlist[k])) {
          allowed = true;
          break;
        }
      }
      if (allowed) continue;
      matcher.lastIndex = 0;
      let m;
      while ((m = matcher.exec(line)) !== null) {
        hits.push({ line: i + 1, matched: m[0] });
        if (hits.length >= maxHits) return hits;
        if (m[0].length === 0) matcher.lastIndex += 1;
      }
    }
    return hits;
  })();
`);
const NAMING_REGEX_PATH_SCRIPT = new Script(`
  (() => {
    matcher.lastIndex = 0;
    const m = matcher.exec(rel);
    return m ? m[0] : null;
  })();
`);
const NAMING_ALLOWED_CONFIG_KEYS = new Set([
  "bannedTerms",
  "legacyTerms",
  "brandGuard",
  "parityRules",
  "excludePaths",
  "checkCommand",
  "baseline",
]);
const NAMING_BINARY_EXTENSIONS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".ico",
  ".bmp",
  ".pdf",
  ".zip",
  ".gz",
  ".tar",
  ".tgz",
  ".7z",
  ".wasm",
  ".woff",
  ".woff2",
  ".ttf",
  ".otf",
  ".eot",
  ".mp3",
  ".mp4",
  ".mov",
  ".avi",
  ".exe",
  ".dll",
  ".so",
  ".dylib",
  ".pyc",
  ".class",
  ".o",
  ".a",
]);
const WALK_SKIP_DIRS = new Set([".git", "node_modules", ".venv", "dist", "build"]);

function toPosixRelPath(relPath) {
  return String(relPath || "")
    .replace(/\\/g, "/")
    .replace(/^\.\/+/, "")
    .replace(/^\/+/, "");
}

function isInsideRoot(canonicalRoot, candidateRealPath) {
  const normRoot = process.platform === "win32" ? canonicalRoot.toLowerCase() : canonicalRoot;
  const normCandidate =
    process.platform === "win32" ? candidateRealPath.toLowerCase() : candidateRealPath;
  return normCandidate === normRoot || normCandidate.startsWith(`${normRoot}${sep}`);
}

export function parseGlobClass(body) {
  let negated = false;
  let idx = 0;
  if (body[0] === "!" || body[0] === "^") {
    negated = true;
    idx = 1;
  }
  const chars = new Set();
  const ranges = [];
  while (idx < body.length) {
    let ch = body[idx];
    if (ch === "\\" && idx + 1 < body.length) {
      idx += 1;
      ch = body[idx];
    }
    if (idx + 2 < body.length && body[idx + 1] === "-") {
      let endCh = body[idx + 2];
      idx += 3;
      if (endCh === "\\" && idx < body.length) {
        endCh = body[idx];
        idx += 1;
      }
      ranges.push([ch.charCodeAt(0), endCh.charCodeAt(0)]);
    } else {
      chars.add(ch);
      idx += 1;
    }
  }
  return { negated, chars, ranges };
}

function matchesGlobClass(ch, cls) {
  if (ch === "/") return false;
  let hit = cls.chars.has(ch);
  if (!hit) {
    const code = ch.charCodeAt(0);
    for (const [lo, hi] of cls.ranges) {
      if (code >= lo && code <= hi) {
        hit = true;
        break;
      }
    }
  }
  return cls.negated ? !hit : hit;
}

function compileGlobMatcher(globPattern) {
  if (typeof globPattern !== "string" || !globPattern.trim()) {
    throw new Error("Glob pattern must be a non-empty string");
  }
  const normalized = toPosixRelPath(globPattern.trim());
  const tokens = [];
  for (let i = 0; i < normalized.length; i += 1) {
    const ch = normalized[i];
    if (ch === "*") {
      if (normalized[i + 1] === "*") {
        if (normalized[i + 2] === "/") {
          tokens.push({ kind: "globstar-slash" });
          i += 2;
        } else {
          tokens.push({ kind: "globstar" });
          i += 1;
        }
      } else {
        tokens.push({ kind: "star" });
      }
    } else if (ch === "?") {
      tokens.push({ kind: "qmark" });
    } else if (ch === "[") {
      let end = i + 1;
      if (end < normalized.length && (normalized[end] === "!" || normalized[end] === "^")) end += 1;
      if (end < normalized.length && normalized[end] === "]") end += 1;
      while (end < normalized.length && normalized[end] !== "]") {
        if (normalized[end] === "\\") end += 1;
        end += 1;
      }
      if (end < normalized.length && normalized[end] === "]") {
        tokens.push({ kind: "class", cls: parseGlobClass(normalized.slice(i + 1, end)) });
        i = end;
      } else {
        tokens.push({ kind: "lit", ch: "[" });
      }
    } else {
      tokens.push({ kind: "lit", ch });
    }
  }

  const n = tokens.length;
  const expandEpsilon = (states) => {
    for (let s = 0; s < n; s += 1) {
      if (!states[s]) continue;
      const k = tokens[s].kind;
      if (k === "star" || k === "globstar" || k === "globstar-slash") {
        states[s + 1] = 1;
      }
    }
  };

  return {
    test(input) {
      let cur = new Uint8Array(n + 1);
      let loop = new Uint8Array(n + 1);
      let next = new Uint8Array(n + 1);
      let nextLoop = new Uint8Array(n + 1);
      cur[0] = 1;
      expandEpsilon(cur);

      for (let ci = 0; ci < input.length; ci += 1) {
        const ch = input[ci];
        next.fill(0);
        nextLoop.fill(0);
        let any = false;
        for (let s = 0; s < n; s += 1) {
          const tok = tokens[s];
          if (tok.kind === "globstar-slash") {
            if (cur[s] || loop[s]) {
              nextLoop[s] = 1;
              any = true;
              if (ch === "/") next[s + 1] = 1;
            }
            continue;
          }
          if (!cur[s]) continue;
          if (tok.kind === "globstar") {
            next[s] = 1;
            any = true;
          } else if (tok.kind === "star") {
            if (ch !== "/") {
              next[s] = 1;
              any = true;
            }
          } else if (tok.kind === "qmark") {
            if (ch !== "/") {
              next[s + 1] = 1;
              any = true;
            }
          } else if (tok.kind === "class") {
            if (matchesGlobClass(ch, tok.cls)) {
              next[s + 1] = 1;
              any = true;
            }
          } else if (tok.ch === ch) {
            next[s + 1] = 1;
            any = true;
          }
        }
        if (!any) return false;
        expandEpsilon(next);
        const tmpCur = cur;
        cur = next;
        next = tmpCur;
        const tmpLoop = loop;
        loop = nextLoop;
        nextLoop = tmpLoop;
      }
      return cur[n] === 1;
    },
  };
}

function compilePathMatchers(patterns, fieldName) {
  if (patterns === undefined) return [];
  if (!Array.isArray(patterns)) {
    throw new Error(`Invalid ${fieldName}: expected an array of glob strings`);
  }
  return patterns.map((p) => compileGlobMatcher(p));
}

function matchesAnyPath(posixPath, matchers) {
  return matchers.some((re) => re.test(posixPath));
}

function readRegexQuantifier(pattern, pos) {
  if (pos >= pattern.length) return null;
  const ch = pattern[pos];
  let isUnbounded = false;
  let minCount = 0;
  let maxCount = 0;
  let endPos = pos;

  if (ch === "*") {
    isUnbounded = true;
    minCount = 0;
    maxCount = Infinity;
    endPos = pos + 1;
  } else if (ch === "+") {
    isUnbounded = true;
    minCount = 1;
    maxCount = Infinity;
    endPos = pos + 1;
  } else if (ch === "?") {
    isUnbounded = false;
    minCount = 0;
    maxCount = 1;
    endPos = pos + 1;
  } else if (ch === "{") {
    const match = /^\{(\d+)(?:,(\d*))?\}/.exec(pattern.slice(pos));
    if (!match) return null;
    minCount = Number(match[1]);
    if (match[2] === undefined) {
      maxCount = minCount;
      isUnbounded = false;
    } else if (match[2] === "") {
      maxCount = Infinity;
      isUnbounded = true;
    } else {
      maxCount = Number(match[2]);
      isUnbounded = false;
    }
    endPos = pos + match[0].length;
  } else {
    return null;
  }

  if (endPos < pattern.length && pattern[endPos] === "?") {
    endPos += 1;
  }
  return { isUnbounded, minCount, maxCount, endPos };
}

function atomMatchesChar(atomRaw, ch, flags) {
  try {
    const re = new RegExp(`^(?:${atomRaw})$`, flags.replace("g", ""));
    return re.test(ch);
  } catch {
    return true;
  }
}

function validateSafeRegex(rawPattern, flags) {
  if (/\\(?:[1-9]|k<)/.test(rawPattern)) {
    throw new Error(`Unsafe regex backreference rejected in naming rule: ${rawPattern}`);
  }

  const stack = [{ hasQuantifier: false, hasAlternation: false, branches: [[]] }];
  let i = 0;

  while (i < rawPattern.length) {
    const ch = rawPattern[i];
    const top = stack[stack.length - 1];
    const branch = top.branches[top.branches.length - 1];

    if (ch === "|") {
      top.hasAlternation = true;
      top.branches.push([]);
      i += 1;
      continue;
    }

    if (ch === "(") {
      let nextPos = i + 1;
      if (rawPattern[nextPos] === "?") {
        const tag = rawPattern.slice(nextPos, nextPos + 3);
        if (
          tag.startsWith("?=") ||
          tag.startsWith("?!") ||
          tag.startsWith("?<=") ||
          tag.startsWith("?<!")
        ) {
          throw new Error(`Unsafe regex lookaround rejected in naming rule: ${rawPattern}`);
        }
        if (rawPattern[nextPos + 1] === ":") {
          nextPos += 2;
        }
      }
      stack.push({ hasQuantifier: false, hasAlternation: false, branches: [[]], startPos: i });
      i = nextPos;
      continue;
    }

    if (ch === ")") {
      if (stack.length === 1) {
        i += 1;
        continue;
      }
      const closed = stack.pop();
      const groupRaw = rawPattern.slice(closed.startPos, i + 1);
      i += 1;
      const quant = readRegexQuantifier(rawPattern, i);
      if (quant) {
        if (quant.maxCount > 1 && (closed.hasQuantifier || closed.hasAlternation)) {
          throw new Error(
            `Unsafe nested quantifier or repeated alternation rejected in naming rule: ${rawPattern}`,
          );
        }
        i = quant.endPos;
        if (readRegexQuantifier(rawPattern, i)) {
          throw new Error(`Unsafe chained quantifier rejected in naming rule: ${rawPattern}`);
        }
      }
      const parent = stack[stack.length - 1];
      if (closed.hasQuantifier || quant) parent.hasQuantifier = true;
      if (closed.hasAlternation) parent.hasAlternation = true;
      for (const closedBranch of closed.branches) {
        validateSafeRegexBranch(closedBranch, rawPattern, flags);
      }
      parent.branches[parent.branches.length - 1].push({
        atomRaw: groupRaw,
        literalChar: null,
        quant,
      });
      continue;
    }

    let atomRaw;
    let literalChar = null;

    if (ch === "[") {
      let end = i + 1;
      if (end < rawPattern.length && rawPattern[end] === "^") end += 1;
      if (end < rawPattern.length && rawPattern[end] === "]") end += 1;
      while (end < rawPattern.length && rawPattern[end] !== "]") {
        if (rawPattern[end] === "\\") end += 1;
        end += 1;
      }
      atomRaw = rawPattern.slice(i, end + 1);
      i = end + 1;
    } else if (ch === "\\") {
      const next = rawPattern[i + 1] || "";
      if (next === "x" && /^[0-9A-Fa-f]{2}/.test(rawPattern.slice(i + 2))) {
        atomRaw = rawPattern.slice(i, i + 4);
        literalChar = String.fromCharCode(parseInt(rawPattern.slice(i + 2, i + 4), 16));
        i += 4;
      } else if (next === "u" && rawPattern[i + 2] === "{") {
        const closeBrace = rawPattern.indexOf("}", i + 3);
        if (closeBrace !== -1) {
          atomRaw = rawPattern.slice(i, closeBrace + 1);
          const cp = parseInt(rawPattern.slice(i + 3, closeBrace), 16);
          if (Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff) {
            literalChar = String.fromCodePoint(cp);
          }
          i = closeBrace + 1;
        } else {
          atomRaw = rawPattern.slice(i, i + 2);
          i += 2;
        }
      } else if (next === "u" && /^[0-9A-Fa-f]{4}/.test(rawPattern.slice(i + 2))) {
        atomRaw = rawPattern.slice(i, i + 6);
        literalChar = String.fromCharCode(parseInt(rawPattern.slice(i + 2, i + 6), 16));
        i += 6;
      } else if ((next === "p" || next === "P") && rawPattern[i + 2] === "{") {
        const closeBrace = rawPattern.indexOf("}", i + 3);
        if (closeBrace !== -1) {
          atomRaw = rawPattern.slice(i, closeBrace + 1);
          i = closeBrace + 1;
        } else {
          atomRaw = rawPattern.slice(i, i + 2);
          i += 2;
        }
      } else if (next === "c" && i + 2 < rawPattern.length) {
        atomRaw = rawPattern.slice(i, i + 3);
        i += 3;
      } else {
        atomRaw = rawPattern.slice(i, i + 2);
        if (!"dDwWsSbB0123456789pPuxck".includes(next) && next) {
          literalChar = next;
        }
        i += 2;
      }
    } else if (ch === "^" || ch === "$") {
      i += 1;
      continue;
    } else {
      atomRaw = ch;
      if (ch !== ".") {
        literalChar = ch;
      }
      i += 1;
    }

    const quant = readRegexQuantifier(rawPattern, i);
    if (quant) {
      top.hasQuantifier = true;
      i = quant.endPos;
      if (readRegexQuantifier(rawPattern, i)) {
        throw new Error(`Unsafe chained quantifier rejected in naming rule: ${rawPattern}`);
      }
    }
    branch.push({ atomRaw, literalChar, quant });
  }

  for (const rootBranch of stack[0].branches) {
    validateSafeRegexBranch(rootBranch, rawPattern, flags);
  }
}

function validateSafeRegexBranch(atoms, rawPattern, flags) {
  let prevMulti = null;
  let requiredSeparators = [];

  for (const item of atoms) {
    const isVariableMulti = Boolean(
      item.quant && item.quant.maxCount > 1 && item.quant.maxCount > item.quant.minCount,
    );
    if (isVariableMulti) {
      if (prevMulti) {
        const hasDisjointSeparator = requiredSeparators.some(
          (sepChar) => !atomMatchesChar(prevMulti.atomRaw, sepChar, flags),
        );
        if (!hasDisjointSeparator) {
          throw new Error(
            `Unsafe adjacent or overlapping quantifiers rejected in naming rule: ${rawPattern}`,
          );
        }
      }
      prevMulti = item;
      requiredSeparators = [];
    } else if (prevMulti) {
      const isRequired = !item.quant || item.quant.minCount >= 1;
      if (isRequired && item.literalChar !== null) {
        requiredSeparators.push(item.literalChar);
      }
    }
  }
}

function compileNamingMatcher(rawPattern, { regex = false, caseSensitive = false, wholeWord = false } = {}) {
  if (typeof rawPattern !== "string" || !rawPattern.trim()) {
    throw new Error("Naming rule pattern/term must be a non-empty string");
  }
  if (rawPattern.length > NAMING_MAX_PATTERN_LENGTH) {
    throw new Error(
      `Naming rule pattern exceeds maximum length (${NAMING_MAX_PATTERN_LENGTH} characters)`,
    );
  }
  const flags = caseSensitive ? "g" : "gi";
  if (regex) {
    validateSafeRegex(rawPattern, flags);
    const body = wholeWord
      ? `(?<![A-Za-z0-9_])(?:${rawPattern})(?![A-Za-z0-9_])`
      : rawPattern;
    try {
      return new RegExp(body, flags);
    } catch (err) {
      throw new Error(`Invalid regex in naming rule "${rawPattern}": ${err.message}`);
    }
  }
  const escaped = escapeRegex(rawPattern);
  const body = wholeWord ? `(?<![A-Za-z0-9_])${escaped}(?![A-Za-z0-9_])` : escaped;
  return new RegExp(body, flags);
}

function normalizeStringArray(value, fieldName) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string" || !item.trim())) {
    throw new Error(`Invalid ${fieldName}: expected an array of non-empty strings`);
  }
  return value.map((item) => item.trim());
}

function isNamingWordChar(ch) {
  if (!ch) return false;
  const code = ch.charCodeAt(0);
  return (
    (code >= 48 && code <= 57) ||
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    code === 95
  );
}

const HAS_NON_ASCII_RE = /[^\x00-\x7F]/;

function findLiteralMatches(text, rule, limit = Infinity) {
  const hits = [];
  if (!rule.caseSensitive) {
    if (HAS_NON_ASCII_RE.test(rule.pattern) || HAS_NON_ASCII_RE.test(text)) {
      // Use compiled RegExp consistently for non-ASCII text/patterns so Unicode case folding never varies with surrounding text
      rule.matcher.lastIndex = 0;
      let m;
      while ((m = rule.matcher.exec(text)) !== null) {
        hits.push(m[0]);
        if (hits.length >= limit) break;
        if (m[0].length === 0) rule.matcher.lastIndex += 1;
      }
      return hits;
    }
    const lower = text.toLowerCase();
    const needle = rule.needle;
    let pos = 0;
    while (pos <= lower.length - needle.length) {
      const idx = lower.indexOf(needle, pos);
      if (idx === -1) break;
      if (
        !rule.wholeWord ||
        (!isNamingWordChar(text[idx - 1]) && !isNamingWordChar(text[idx + needle.length]))
      ) {
        hits.push(text.slice(idx, idx + needle.length));
        if (hits.length >= limit) break;
        pos = idx + Math.max(1, needle.length);
      } else {
        pos = idx + 1;
      }
    }
    return hits;
  }

  const needle = rule.needle;
  let pos = 0;
  while (pos <= text.length - needle.length) {
    const idx = text.indexOf(needle, pos);
    if (idx === -1) break;
    if (
      !rule.wholeWord ||
      (!isNamingWordChar(text[idx - 1]) && !isNamingWordChar(text[idx + needle.length]))
    ) {
      hits.push(text.slice(idx, idx + needle.length));
      if (hits.length >= limit) break;
      pos = idx + Math.max(1, needle.length);
    } else {
      pos = idx + 1;
    }
  }
  return hits;
}

function normalizeTermRule(rawRule, index, category) {
  const obj = typeof rawRule === "string" ? { pattern: rawRule } : rawRule;
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
    throw new Error(`Invalid rule at ${category}[${index}]: expected string or object`);
  }
  const rawPattern = obj.pattern ?? obj.term ?? obj.brand;
  const regex = obj.regex === true;
  const caseSensitive = obj.caseSensitive === true;
  const wholeWord = obj.wholeWord === true;
  const matcher = compileNamingMatcher(rawPattern, { regex, caseSensitive, wholeWord });
  return {
    id:
      typeof obj.id === "string" && obj.id.trim()
        ? obj.id.trim()
        : `${category}-${index + 1}`,
    category,
    rawPattern,
    isRegex: regex,
    caseSensitive,
    wholeWord,
    needle: caseSensitive ? rawPattern : rawPattern.toLowerCase(),
    matcher,
    matchPaths: obj.matchPaths === true,
    replacement:
      typeof obj.replacement === "string" && obj.replacement.trim()
        ? obj.replacement.trim()
        : null,
    message:
      typeof obj.message === "string" && obj.message.trim()
        ? obj.message.trim()
        : typeof obj.reason === "string" && obj.reason.trim()
          ? obj.reason.trim()
          : null,
    excludeMatchers: compilePathMatchers(obj.excludePaths, `${category}[${index}].excludePaths`),
    allowedMatchers: compilePathMatchers(obj.allowedPaths, `${category}[${index}].allowedPaths`),
    allowlist: normalizeStringArray(obj.allowlist, `${category}[${index}].allowlist`),
  };
}

function normalizeBrandGuardRules(rawBrandGuard) {
  if (rawBrandGuard === undefined) return [];
  const entries = Array.isArray(rawBrandGuard) ? rawBrandGuard : [rawBrandGuard];
  const rules = [];
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw new Error(`Invalid brandGuard entry at index ${i}: expected object`);
    }
    if (Array.isArray(entry.patterns)) {
      if (entry.patterns.length === 0) {
        throw new Error(`Invalid brandGuard[${i}].patterns: must not be empty`);
      }
      for (let j = 0; j < entry.patterns.length; j += 1) {
        const subId =
          typeof entry.id === "string" && entry.id.trim()
            ? `${entry.id.trim()}-${j + 1}`
            : `brandGuard-${i + 1}-${j + 1}`;
        rules.push(
          normalizeTermRule({ ...entry, id: subId, pattern: entry.patterns[j] }, rules.length, "brandGuard"),
        );
      }
    } else {
      rules.push(normalizeTermRule(entry, rules.length, "brandGuard"));
    }
  }
  return rules;
}

function normalizeParityRules(rawParityRules) {
  if (rawParityRules === undefined) return [];
  if (!Array.isArray(rawParityRules)) {
    throw new Error("Invalid parityRules: expected an array");
  }
  return rawParityRules.map((rule, index) => {
    if (!rule || typeof rule !== "object" || Array.isArray(rule)) {
      throw new Error(`Invalid parityRules[${index}]: expected an object`);
    }
    if (!Array.isArray(rule.directories) || rule.directories.length < 2) {
      throw new Error(
        `Invalid parityRules[${index}].directories: expected at least 2 directory paths`,
      );
    }
    const directories = rule.directories.map((dir) => {
      if (typeof dir !== "string" || !dir.trim()) {
        throw new Error(`Invalid directory entry in parityRules[${index}]`);
      }
      const normalized = toPosixRelPath(dir.trim()).replace(/\/+$/, "");
      if (!normalized || normalized.split("/").includes("..")) {
        throw new Error(`Unsafe directory path in parityRules[${index}]: ${dir}`);
      }
      return normalized;
    });
    return {
      id:
        typeof rule.id === "string" && rule.id.trim()
          ? rule.id.trim()
          : `parity-${index + 1}`,
      directories,
      stripExtensions: rule.stripExtensions !== false,
      stripSuffixes: normalizeStringArray(rule.stripSuffixes, `parityRules[${index}].stripSuffixes`),
      caseInsensitive: rule.caseInsensitive !== false,
      excludeMatchers: compilePathMatchers(rule.excludePaths, `parityRules[${index}].excludePaths`),
    };
  });
}

export function resolveNamingHygieneConfig({ cwd = process.cwd(), policyPath = null } = {}) {
  const unwrapStandalone = (obj) => {
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
      throw new Error("Invalid naming-hygiene policy file: expected a JSON object");
    }
    if (Object.prototype.hasOwnProperty.call(obj, "namingHygiene")) {
      return obj.namingHygiene;
    }
    return obj;
  };

  if (policyPath) {
    const explicitPath = resolve(cwd, policyPath);
    if (!existsSync(explicitPath)) {
      throw new Error(`Explicit policy file not found: ${policyPath}`);
    }
    const parsed = JSON.parse(readFileSync(explicitPath, "utf8"));
    return {
      configured: true,
      configSource: explicitPath,
      namingHygiene: unwrapStandalone(parsed),
    };
  }

  const maintainCandidates = [
    join(cwd, ".github", "repo-maintain.json"),
    join(cwd, ".github", "maintain.json"),
    join(cwd, ".maintain.json"),
  ];
  for (const candidate of maintainCandidates) {
    if (existsSync(candidate)) {
      const parsed = JSON.parse(readFileSync(candidate, "utf8"));
      if (parsed && typeof parsed === "object" && parsed.namingHygiene !== undefined) {
        return { configured: true, configSource: candidate, namingHygiene: parsed.namingHygiene };
      }
      break;
    }
  }

  const standalonePath = join(cwd, ".github", "naming-hygiene.json");
  if (existsSync(standalonePath)) {
    const parsed = JSON.parse(readFileSync(standalonePath, "utf8"));
    return {
      configured: true,
      configSource: standalonePath,
      namingHygiene: unwrapStandalone(parsed),
    };
  }

  return { configured: false, configSource: null, namingHygiene: null };
}

function normalizeBaselineEntries(rawBaseline) {
  if (rawBaseline === undefined) return [];
  if (!Array.isArray(rawBaseline)) {
    throw new Error("Invalid baseline: expected an array of deferred finding entries");
  }
  return rawBaseline.map((entry, idx) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw new Error(`Invalid baseline[${idx}]: expected an object`);
    }
    if (typeof entry.file !== "string" || !entry.file.trim()) {
      throw new Error(`Invalid baseline[${idx}].file: expected a non-empty relative path`);
    }
    if (typeof entry.ruleId !== "string" || !entry.ruleId.trim()) {
      throw new Error(`Invalid baseline[${idx}].ruleId: expected a non-empty rule id`);
    }
    let count = 1;
    if (entry.count !== undefined) {
      if (!Number.isInteger(entry.count) || entry.count < 1) {
        throw new Error(`Invalid baseline[${idx}].count: expected a positive integer`);
      }
      count = entry.count;
    }
    let line = null;
    if (entry.line !== undefined) {
      if (!Number.isInteger(entry.line) || entry.line < 0) {
        throw new Error(`Invalid baseline[${idx}].line: expected a non-negative integer`);
      }
      line = entry.line;
    }
    return {
      file: toPosixRelPath(entry.file.trim()),
      ruleId: entry.ruleId.trim(),
      matched:
        typeof entry.matched === "string" && entry.matched.trim() ? entry.matched.trim() : null,
      line,
      count,
      issue: typeof entry.issue === "string" && entry.issue.trim() ? entry.issue.trim() : null,
      reason: typeof entry.reason === "string" && entry.reason.trim() ? entry.reason.trim() : null,
    };
  });
}

function normalizeNamingHygieneConfig(rawConfig) {
  if (!rawConfig || typeof rawConfig !== "object" || Array.isArray(rawConfig)) {
    throw new Error("Invalid namingHygiene configuration: expected a JSON object");
  }
  for (const key of Object.keys(rawConfig)) {
    if (!NAMING_ALLOWED_CONFIG_KEYS.has(key)) {
      throw new Error(`Invalid namingHygiene configuration: unrecognized key "${key}"`);
    }
  }
  const globalExcludeMatchers = compilePathMatchers(rawConfig.excludePaths, "excludePaths");
  if (rawConfig.bannedTerms !== undefined && !Array.isArray(rawConfig.bannedTerms)) {
    throw new Error("Invalid bannedTerms: expected an array");
  }
  if (rawConfig.legacyTerms !== undefined && !Array.isArray(rawConfig.legacyTerms)) {
    throw new Error("Invalid legacyTerms: expected an array");
  }
  const rawTerms = [
    ...(rawConfig.bannedTerms || []),
    ...(rawConfig.legacyTerms || []),
  ];
  const bannedTerms = rawTerms.map((rule, idx) => normalizeTermRule(rule, idx, "bannedTerms"));
  const brandGuard = normalizeBrandGuardRules(rawConfig.brandGuard);
  const parityRules = normalizeParityRules(rawConfig.parityRules);
  const baseline = normalizeBaselineEntries(rawConfig.baseline);
  const totalRules = bannedTerms.length + brandGuard.length + parityRules.length;
  if (totalRules > NAMING_MAX_RULES) {
    throw new Error(`Naming hygiene rules exceed maximum limit (${NAMING_MAX_RULES})`);
  }
  const checkCommand =
    typeof rawConfig.checkCommand === "string" && rawConfig.checkCommand.trim()
      ? rawConfig.checkCommand.trim()
      : null;
  if (totalRules === 0) {
    throw new Error(
      "Invalid namingHygiene configuration: define at least one rule in bannedTerms, legacyTerms, brandGuard, or parityRules",
    );
  }
  return {
    globalExcludeMatchers,
    bannedTerms,
    brandGuard,
    parityRules,
    baseline,
    checkCommand,
  };
}

function parseGitignoreFile(ignorePath, baseRelDir = "") {
  if (!existsSync(ignorePath)) return [];
  const lines = readFileSync(ignorePath, "utf8").split(/\r?\n/);
  const rules = [];
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const negated = line.startsWith("!");
    const body = (negated ? line.slice(1) : line).trim();
    if (!body) continue;
    const dirOnly = body.endsWith("/");
    const anchored = body.startsWith("/");
    const trimmed = body.replace(/^\/+/, "").replace(/\/+$/, "");
    if (!trimmed) continue;
    const hasSlash = trimmed.includes("/");
    const prefix = baseRelDir ? `${baseRelDir}/` : "";
    const dirPatterns =
      anchored || hasSlash
        ? [`${prefix}${trimmed}`]
        : [`${prefix}${trimmed}`, `${prefix}**/${trimmed}`];
    const descendantPatterns = dirPatterns.map((p) => `${p}/**`);
    const compileList = (list) => {
      const compiled = [];
      for (const pat of list) {
        try {
          compiled.push(compileGlobMatcher(pat));
        } catch {
          // Skip invalid glob line in fallback .gitignore parser
        }
      }
      return compiled;
    };
    const dirMatchers = compileList(dirPatterns);
    const descendantMatchers = compileList(descendantPatterns);
    if (dirMatchers.length > 0 || descendantMatchers.length > 0) {
      rules.push({ negated, dirOnly, dirMatchers, descendantMatchers });
    }
  }
  return rules;
}

function isIgnoredByFallbackRules(relPath, isDir, rules) {
  let ignored = false;
  for (const rule of rules) {
    const matched = rule.dirOnly
      ? (isDir && rule.dirMatchers.some((re) => re.test(relPath))) ||
        rule.descendantMatchers.some((re) => re.test(relPath))
      : rule.dirMatchers.some((re) => re.test(relPath)) ||
        rule.descendantMatchers.some((re) => re.test(relPath));
    if (matched) {
      ignored = !rule.negated;
    }
  }
  return ignored;
}

function hasGitMarker(canonicalRoot) {
  let current = canonicalRoot;
  while (true) {
    if (existsSync(join(current, ".git"))) return true;
    const parent = dirname(current);
    if (parent === current) return false;
    current = parent;
  }
}

function discoverAuditFiles(canonicalRoot) {
  let rawPaths = null;
  if (hasGitMarker(canonicalRoot)) {
    const inside = execFileSync("git", ["rev-parse", "--is-inside-work-tree"], {
      cwd: canonicalRoot,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
    if (inside !== "true") {
      throw new Error("Git worktree detected (.git marker present) but git rev-parse failed");
    }
    const buf = execFileSync(
      "git",
      ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
      {
        cwd: canonicalRoot,
        encoding: "buffer",
        maxBuffer: NAMING_GIT_MAX_BUFFER,
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    rawPaths = buf
      .toString("utf8")
      .split("\0")
      .filter(Boolean)
      .map((p) => toPosixRelPath(p));
  }

  let skippedFiles = 0;
  const files = [];

  if (rawPaths === null) {
    const walk = (dirPath, inheritedRules) => {
      const relDir = dirPath === canonicalRoot ? "" : toPosixRelPath(relative(canonicalRoot, dirPath));
      const localRules = parseGitignoreFile(join(dirPath, ".gitignore"), relDir);
      const activeRules = localRules.length > 0 ? [...inheritedRules, ...localRules] : inheritedRules;
      for (const entry of readdirSync(dirPath, { withFileTypes: true })) {
        const abs = join(dirPath, entry.name);
        const rel = toPosixRelPath(relative(canonicalRoot, abs));
        if (entry.isSymbolicLink()) {
          skippedFiles += 1;
          continue;
        }
        if (entry.isDirectory()) {
          if (WALK_SKIP_DIRS.has(entry.name) || isIgnoredByFallbackRules(rel, true, activeRules)) {
            continue;
          }
          walk(abs, activeRules);
        } else if (entry.isFile()) {
          if (isIgnoredByFallbackRules(rel, false, activeRules)) continue;
          const real = realpathSync(abs);
          if (!isInsideRoot(canonicalRoot, real)) {
            skippedFiles += 1;
            continue;
          }
          files.push({ rel, abs });
        }
      }
    };
    walk(canonicalRoot, []);
  } else {
    for (const rel of rawPaths) {
      const abs = resolve(canonicalRoot, rel);
      if (!existsSync(abs)) continue;
      const st = lstatSync(abs);
      if (st.isSymbolicLink() || !st.isFile()) {
        skippedFiles += 1;
        continue;
      }
      const real = realpathSync(abs);
      if (!isInsideRoot(canonicalRoot, real)) {
        skippedFiles += 1;
        continue;
      }
      files.push({ rel, abs });
    }
  }

  files.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
  return { files, skippedFiles };
}

function isLikelyBinaryBuffer(buf, relPath) {
  if (NAMING_BINARY_EXTENSIONS.has(extname(relPath).toLowerCase())) {
    return true;
  }
  const sampleLen = Math.min(buf.length, 8192);
  for (let i = 0; i < sampleLen; i += 1) {
    if (buf[i] === 0) return true;
  }
  return false;
}

function stripYamlComment(line) {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
    } else if (ch === '"' && !inSingle && line[i - 1] !== "\\") {
      inDouble = !inDouble;
    } else if (ch === "#" && !inSingle && !inDouble && (i === 0 || /\s/.test(line[i - 1]))) {
      return line.slice(0, i);
    }
  }
  return line;
}

function extractInlinePrEvents(inline) {
  const events = new Set();
  const trimmed = inline.trim();
  if (/^(?:pull_request|pull_request_target|merge_group)$/.test(trimmed)) {
    events.add(trimmed);
    return events;
  }
  if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
    let depth = 0;
    let token = "";
    for (let i = 1; i < trimmed.length - 1; i += 1) {
      const ch = trimmed[i];
      if (ch === "[" || ch === "{") depth += 1;
      else if (ch === "]" || ch === "}") depth -= 1;
      if (ch === "," && depth === 0) {
        const item = stripMatchingQuotes(token);
        if (/^(?:pull_request|pull_request_target|merge_group)$/.test(item)) events.add(item);
        token = "";
      } else {
        token += ch;
      }
    }
    const item = stripMatchingQuotes(token);
    if (/^(?:pull_request|pull_request_target|merge_group)$/.test(item)) events.add(item);
    return events;
  }
  if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
    let depth = 0;
    let seg = "";
    const checkKey = (rawSeg) => {
      const colonIdx = rawSeg.indexOf(":");
      if (colonIdx === -1) return;
      const key = stripMatchingQuotes(rawSeg.slice(0, colonIdx));
      if (/^(?:pull_request|pull_request_target|merge_group)$/.test(key)) events.add(key);
    };
    for (let i = 1; i < trimmed.length - 1; i += 1) {
      const ch = trimmed[i];
      if (ch === "{" || ch === "[") depth += 1;
      else if (ch === "}" || ch === "]") depth -= 1;
      if (ch === "," && depth === 0) {
        checkKey(seg);
        seg = "";
      } else {
        seg += ch;
      }
    }
    checkKey(seg);
  }
  return events;
}

function workflowPrTriggerEvents(lines) {
  const events = new Set();
  for (let i = 0; i < lines.length; i += 1) {
    const raw = stripYamlComment(lines[i]);
    if (!raw.trim()) continue;
    const onMatch = /^(?:on|"on"|'on')\s*:(.*)$/.exec(raw);
    if (!onMatch) continue;
    const inline = onMatch[1].trim();
    if (inline) {
      for (const ev of extractInlinePrEvents(inline)) events.add(ev);
      continue;
    }
    let childIndent = -1;
    for (let j = i + 1; j < lines.length; j += 1) {
      const sub = stripYamlComment(lines[j]);
      if (!sub.trim()) continue;
      const subIndent = sub.length - sub.trimStart().length;
      if (subIndent === 0) break;
      if (childIndent === -1) childIndent = subIndent;
      if (subIndent !== childIndent) continue;
      const m = /^(?:-\s+)?(pull_request|pull_request_target|merge_group)\b/.exec(sub.trim());
      if (m) events.add(m[1]);
    }
  }
  return events;
}

function stripMatchingQuotes(value) {
  const trimmed = value.trim();
  if (
    trimmed.length >= 2 &&
    ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function unwrapGhExpression(value) {
  let normalized = stripMatchingQuotes(value);
  const expr = /^\$\{\{\s*([\s\S]*?)\s*\}\}$/.exec(normalized);
  if (expr) normalized = expr[1].trim();
  return normalized;
}

function intersectPrConditionEvents(value, allowedEvents) {
  if (allowedEvents.size === 0) return new Set();
  const expr = unwrapGhExpression(value);
  if (!expr) return new Set();
  if (/^(?:true|always\(\)|success\(\))$/i.test(expr)) return new Set(allowedEvents);
  if (/^(?:!github\.event\.repository\.fork|github\.event\.repository\.fork\s*==\s*false)$/i.test(expr)) {
    return new Set(allowedEvents);
  }
  if (/^github\.event_name\s*!=\s*['"](?:push|schedule|workflow_dispatch)['"]$/i.test(expr)) {
    return new Set(allowedEvents);
  }
  if (!expr.includes("&&") && !/[()]/.test(expr)) {
    const matched = new Set();
    for (const branch of expr.split(/\s*\|\|\s*/)) {
      const m = /^github\.event_name\s*==\s*['"](pull_request|pull_request_target|merge_group)['"]$/i.exec(
        branch.trim(),
      );
      if (m) {
        const ev = m[1].toLowerCase();
        if (allowedEvents.has(ev)) matched.add(ev);
      }
    }
    return matched;
  }
  return new Set();
}

function stripShellComment(line) {
  let inSingle = false;
  let inDouble = false;
  let escaped = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (!inSingle && ch === "\\") {
      escaped = true;
      continue;
    }
    if (!inDouble && ch === "'") {
      inSingle = !inSingle;
      continue;
    }
    if (!inSingle && ch === '"') {
      inDouble = !inDouble;
      continue;
    }
    if (!inSingle && !inDouble && ch === "#" && (i === 0 || /\s/.test(line[i - 1]))) {
      return line.slice(0, i);
    }
  }
  return line;
}

function joinShellLogicalLines(rawLines) {
  const logical = [];
  let buffer = "";
  for (const rawLine of rawLines) {
    const stripped = stripShellComment(rawLine).trim();
    if (!stripped) {
      if (buffer && !/(?:\\|\|\||&&|\|)$/.test(buffer)) {
        logical.push(buffer);
        buffer = "";
      }
      continue;
    }
    if (buffer) {
      buffer = buffer.endsWith("\\")
        ? `${buffer.slice(0, -1).trimEnd()} ${stripped}`
        : `${buffer} ${stripped}`;
    } else {
      buffer = stripped;
    }
    if (!/(?:\\|\|\||&&|\|)$/.test(buffer)) {
      logical.push(buffer);
      buffer = "";
    }
  }
  if (buffer) logical.push(buffer);
  return logical;
}

function splitUnquotedShell(line, delimiters) {
  const parts = [];
  let current = "";
  let inSingle = false;
  let inDouble = false;
  let escaped = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (escaped) {
      current += ch;
      escaped = false;
      continue;
    }
    if (!inSingle && ch === "\\") {
      current += ch;
      escaped = true;
      continue;
    }
    if (!inDouble && ch === "'") {
      inSingle = !inSingle;
      current += ch;
      continue;
    }
    if (!inSingle && ch === '"') {
      inDouble = !inDouble;
      current += ch;
      continue;
    }
    if (!inSingle && !inDouble) {
      const matched = delimiters.find((d) => line.startsWith(d, i));
      if (matched) {
        parts.push(current);
        current = "";
        i += matched.length - 1;
        continue;
      }
    }
    current += ch;
  }
  parts.push(current);
  return parts;
}

function tokenizeShellCommand(cmd) {
  const tokens = [];
  let current = "";
  let inSingle = false;
  let inDouble = false;
  let escaped = false;
  let hasToken = false;

  for (let i = 0; i < cmd.length; i += 1) {
    const ch = cmd[i];
    if (escaped) {
      current += ch;
      escaped = false;
      hasToken = true;
      continue;
    }
    if (!inSingle && ch === "\\") {
      escaped = true;
      hasToken = true;
      continue;
    }
    if (!inDouble && ch === "'") {
      inSingle = !inSingle;
      hasToken = true;
      continue;
    }
    if (!inSingle && ch === '"') {
      inDouble = !inDouble;
      hasToken = true;
      continue;
    }
    if (!inSingle && !inDouble && /\s/.test(ch)) {
      if (hasToken) {
        tokens.push(current);
        current = "";
        hasToken = false;
      }
      continue;
    }
    current += ch;
    hasToken = true;
  }
  if (hasToken) tokens.push(current);
  return tokens;
}

function isBundledNamingAuditInvocation(tokens) {
  let idx = 0;
  while (idx < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[idx])) {
    idx += 1;
  }
  if (idx >= tokens.length) return false;
  const first = tokens[idx].replace(/\\/g, "/");
  let argStart = -1;
  if (/(?:^|\/)repo-maintain\.mjs$/i.test(first)) {
    if (tokens[idx + 1] !== "naming-audit") return false;
    argStart = idx + 2;
  } else if (/(?:^|\/)(?:node|bun|deno)(?:\.exe)?$/i.test(first)) {
    let scriptIdx = idx + 1;
    while (scriptIdx < tokens.length && tokens[scriptIdx].startsWith("-")) {
      scriptIdx += 1;
    }
    const script = (tokens[scriptIdx] || "").replace(/\\/g, "/");
    if (!/(?:^|\/)repo-maintain\.mjs$/i.test(script)) return false;
    if (tokens[scriptIdx + 1] !== "naming-audit") return false;
    argStart = scriptIdx + 2;
  } else {
    return false;
  }

  let requireConfigEnabled = false;
  let hasExplicitPolicy = false;
  for (let i = argStart; i < tokens.length; i += 1) {
    const tok = tokens[i];
    if (tok === "--require-config") {
      const next = tokens[i + 1];
      if (next && !next.startsWith("-") && /^(?:true|false|1|0)$/i.test(next)) {
        requireConfigEnabled = /^(?:true|1)$/i.test(next);
        i += 1;
      } else {
        requireConfigEnabled = true;
      }
    } else if (tok.startsWith("--require-config=")) {
      const val = tok.slice("--require-config=".length);
      requireConfigEnabled = /^(?:true|1)$/i.test(val);
    } else if (tok === "--policy" && tokens[i + 1] && !tokens[i + 1].startsWith("-")) {
      hasExplicitPolicy = true;
      i += 1;
    } else if (tok.startsWith("--policy=") && tok.slice("--policy=".length).trim()) {
      hasExplicitPolicy = true;
    }
  }
  return requireConfigEnabled || hasExplicitPolicy;
}

function isConfiguredCheckCommandInvocation(tokens, checkTokens) {
  if (!checkTokens || checkTokens.length === 0) return false;
  let idx = 0;
  while (idx < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[idx])) {
    idx += 1;
  }
  if (tokens.length - idx < checkTokens.length) return false;
  for (let i = 0; i < checkTokens.length; i += 1) {
    if (tokens[idx + i] !== checkTokens[i]) return false;
  }
  return true;
}

function isContinueOnErrorDisabled(value) {
  return /^false$/i.test(unwrapGhExpression(value));
}

const SHELL_CONTROL_FLOW_KEYWORDS = new Set([
  "if",
  "then",
  "elif",
  "else",
  "fi",
  "for",
  "while",
  "until",
  "do",
  "done",
  "case",
  "esac",
  "function",
  "{",
  "}",
  "(",
]);

function workflowHasEnforcedNamingStep(lines, checkCommand, prEvents) {
  const checkTokens = checkCommand ? tokenizeShellCommand(checkCommand) : null;
  const runBlockHasEnforcedCommand = (rawBlockLines) => {
    const logicalLines = joinShellLogicalLines(rawBlockLines);
    // Fail closed if the run block uses shell control-flow constructs, functions, or disables errexit
    for (const logicalLine of logicalLines) {
      for (const stmt of splitUnquotedShell(logicalLine, [";"])) {
        for (const segment of splitUnquotedShell(stmt, ["&&", "||"])) {
          const tokens = tokenizeShellCommand(segment.trim());
          if (tokens.length === 0) continue;
          if (
            SHELL_CONTROL_FLOW_KEYWORDS.has(tokens[0]) ||
            /^[A-Za-z_][A-Za-z0-9_]*\(\)$/.test(tokens[0]) ||
            tokens[1] === "()"
          ) {
            return false;
          }
          if (
            tokens[0] === "set" &&
            (tokens.some((t) => /^\+[A-Za-z]*e/.test(t)) ||
              tokens.some((t, idx) => t === "+o" && tokens[idx + 1] === "errexit"))
          ) {
            return false;
          }
        }
      }
    }
    for (const logicalLine of logicalLines) {
      for (const stmt of splitUnquotedShell(logicalLine, [";"])) {
        for (const segment of splitUnquotedShell(stmt, ["&&"])) {
          const trimmed = segment.trim();
          if (!trimmed) continue;
          if (/^false(?:\s|$)/.test(trimmed)) break;
          if (/^!\s/.test(trimmed)) continue;
          const orParts = splitUnquotedShell(trimmed, ["||"]);
          if (
            orParts.length > 1 &&
            orParts
              .slice(1)
              .some((fallback) => /^(?:true|:|echo\b|printf\b|exit\s+0\b)/.test(fallback.trim()))
          ) {
            continue;
          }
          const primary = orParts[0].trim();
          if (!primary || /^(?:echo|printf)\b/.test(primary)) continue;
          if (splitUnquotedShell(primary, ["|"]).length > 1) continue;
          const tokens = tokenizeShellCommand(primary);
          if (isBundledNamingAuditInvocation(tokens)) return true;
          if (isConfiguredCheckCommandInvocation(tokens, checkTokens)) return true;
        }
      }
    }
    return false;
  };

  let inJobs = false;
  let jobsIndent = -1;
  let jobIndent = -1;
  let currentJobDisabled = false;
  let currentJobEvents = new Set(prEvents);
  let currentJobHasEnforcedStep = false;
  let inSteps = false;
  let stepsIndent = -1;
  let stepIndent = -1;
  let currentStepDisabled = false;
  let currentStepRunBlocks = [];

  const flushStep = () => {
    if (!currentStepDisabled && currentStepRunBlocks.some(runBlockHasEnforcedCommand)) {
      currentJobHasEnforcedStep = true;
    }
    currentStepDisabled = false;
    currentStepRunBlocks = [];
  };

  const flushJob = () => {
    flushStep();
    const passed = !currentJobDisabled && currentJobHasEnforcedStep;
    currentJobDisabled = false;
    currentJobEvents = new Set(prEvents);
    currentJobHasEnforcedStep = false;
    inSteps = false;
    stepsIndent = -1;
    stepIndent = -1;
    return passed;
  };

  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i];
    const noComment = stripYamlComment(raw);
    if (!noComment.trim()) continue;
    const indent = noComment.length - noComment.trimStart().length;
    const trimmed = noComment.trim();

    if (/^jobs\s*:/.test(trimmed) && indent === 0) {
      if (flushJob()) return true;
      inJobs = true;
      jobsIndent = indent;
      jobIndent = -1;
      continue;
    }

    if (inJobs && indent <= jobsIndent && !trimmed.startsWith("-")) {
      if (flushJob()) return true;
      inJobs = false;
      continue;
    }

    if (!inJobs) continue;

    if (!inSteps && (jobIndent === -1 || indent === jobIndent) && /^[A-Za-z0-9_-]+\s*:/.test(trimmed)) {
      if (flushJob()) return true;
      jobIndent = indent;
      continue;
    }

    if (inSteps && indent <= stepsIndent && !trimmed.startsWith("-")) {
      flushStep();
      inSteps = false;
      if (indent === jobIndent && /^[A-Za-z0-9_-]+\s*:/.test(trimmed)) {
        if (flushJob()) return true;
        continue;
      }
    }

    if (!inSteps) {
      const jobContinueOnError = /^continue-on-error\s*:\s*(.*)$/.exec(trimmed);
      if (jobContinueOnError) {
        if (!isContinueOnErrorDisabled(jobContinueOnError[1])) {
          currentJobDisabled = true;
        }
        continue;
      }
      const jobIf = /^if\s*:\s*(.*)$/.exec(trimmed);
      if (jobIf) {
        currentJobEvents = intersectPrConditionEvents(jobIf[1], currentJobEvents);
        if (currentJobEvents.size === 0) currentJobDisabled = true;
        continue;
      }
      if (/^steps\s*:/.test(trimmed)) {
        flushStep();
        inSteps = true;
        stepsIndent = indent;
        stepIndent = -1;
      }
      continue;
    }

    if (trimmed.startsWith("- ") && (stepIndent === -1 || indent === stepIndent)) {
      flushStep();
      stepIndent = indent;
    }

    const stepContinueOnError = /^(?:-\s+)?continue-on-error\s*:\s*(.*)$/.exec(trimmed);
    if (stepContinueOnError) {
      if (!isContinueOnErrorDisabled(stepContinueOnError[1])) {
        currentStepDisabled = true;
      }
      continue;
    }
    const stepIf = /^(?:-\s+)?if\s*:\s*(.*)$/.exec(trimmed);
    if (stepIf) {
      if (intersectPrConditionEvents(stepIf[1], currentJobEvents).size === 0) {
        currentStepDisabled = true;
      }
      continue;
    }

    const runMatch = /^(?:-\s+)?run\s*:\s*(.*)$/.exec(trimmed);
    if (!runMatch) continue;
    const runValue = runMatch[1].trim();
    if (/^[|>][+-]?\d*$/.test(runValue)) {
      const runKeyIndent = indent + (trimmed.startsWith("- ") ? 2 : 0);
      const blockLines = [];
      for (let j = i + 1; j < lines.length; j += 1) {
        const blockLine = lines[j];
        if (!blockLine.trim()) continue;
        const blockIndent = blockLine.length - blockLine.trimStart().length;
        if (blockIndent <= runKeyIndent) break;
        blockLines.push(blockLine.trim());
        i = j;
      }
      currentStepRunBlocks.push(runValue.startsWith(">") ? [blockLines.join(" ")] : blockLines);
    } else if (runValue) {
      currentStepRunBlocks.push([stripMatchingQuotes(runValue)]);
    }
  }

  return flushJob();
}

export function detectNamingCiGate(cwd, checkCommand = null) {
  const workflowsDir = join(cwd, ".github", "workflows");
  if (!existsSync(workflowsDir)) return false;
  let entries;
  try {
    entries = readdirSync(workflowsDir, { withFileTypes: true });
  } catch {
    return false;
  }
  for (const entry of entries) {
    if (!entry.isFile() || !/\.(?:ya?ml)$/i.test(entry.name)) continue;
    const lines = readFileSync(join(workflowsDir, entry.name), "utf8").split(/\r?\n/);
    const prEvents = workflowPrTriggerEvents(lines);
    if (prEvents.size > 0 && workflowHasEnforcedNamingStep(lines, checkCommand, prEvents)) {
      return true;
    }
  }
  return false;
}

export function runNamingAudit({
  cwd = process.cwd(),
  policyPath = null,
  requireConfig = false,
} = {}) {
  const canonicalRoot = realpathSync(resolve(cwd));
  let resolved;
  try {
    resolved = resolveNamingHygieneConfig({ cwd: canonicalRoot, policyPath });
  } catch (err) {
    return {
      ok: false,
      configured: false,
      configSource: null,
      scannedFiles: 0,
      skippedFiles: 0,
      violationCount: 0,
      baselinedCount: 0,
      truncated: false,
      ciGateConfigured: false,
      findings: [],
      baselinedFindings: [],
      error: err.message,
    };
  }

  if (!resolved.configured) {
    if (requireConfig) {
      return {
        ok: false,
        configured: false,
        configSource: resolved.configSource,
        scannedFiles: 0,
        skippedFiles: 0,
        violationCount: 0,
        baselinedCount: 0,
        truncated: false,
        ciGateConfigured: false,
        findings: [],
        baselinedFindings: [],
        error: "naming-hygiene configuration is required (--require-config) but none was found",
      };
    }
    return {
      ok: true,
      configured: false,
      configSource: null,
      scannedFiles: 0,
      skippedFiles: 0,
      violationCount: 0,
      baselinedCount: 0,
      truncated: false,
      ciGateConfigured: false,
      findings: [],
      baselinedFindings: [],
    };
  }

  let normalized;
  try {
    normalized = normalizeNamingHygieneConfig(resolved.namingHygiene);
  } catch (err) {
    return {
      ok: false,
      configured: true,
      configSource: resolved.configSource,
      scannedFiles: 0,
      skippedFiles: 0,
      violationCount: 0,
      baselinedCount: 0,
      truncated: false,
      ciGateConfigured: false,
      findings: [],
      baselinedFindings: [],
      error: err.message,
    };
  }

  const configRelPath = resolved.configSource
    ? toPosixRelPath(relative(canonicalRoot, realpathSync(resolved.configSource)))
    : null;
  let discovery;
  try {
    discovery = discoverAuditFiles(canonicalRoot);
  } catch (err) {
    return {
      ok: false,
      configured: true,
      configSource: resolved.configSource,
      scannedFiles: 0,
      skippedFiles: 0,
      violationCount: 0,
      baselinedCount: 0,
      truncated: false,
      ciGateConfigured: false,
      findings: [],
      baselinedFindings: [],
      error: `Failed to discover repository files: ${err.message}`,
    };
  }
  const { files, skippedFiles: discoverySkipped } = discovery;
  let skippedFiles = discoverySkipped;
  let scannedFiles = 0;
  let truncated = false;
  const findings = [];
  const baselinedFindings = [];
  let baselinedCount = 0;
  const baselineLedger = normalized.baseline.map((entry) => ({
    ...entry,
    remaining: entry.count,
  }));
  const regexVmContext = createContext({
    lines: [],
    matcher: null,
    allowlist: [],
    rel: "",
    maxHits: NAMING_MAX_FINDINGS,
  });

  const consumeBaseline = (finding) => {
    for (const entry of baselineLedger) {
      if (entry.remaining <= 0) continue;
      if (
        entry.file === finding.file &&
        entry.ruleId === finding.ruleId &&
        (!entry.matched || entry.matched === finding.matched) &&
        (entry.line === null || entry.line === finding.line)
      ) {
        entry.remaining -= 1;
        return true;
      }
    }
    return false;
  };

  const pushFinding = (finding) => {
    if (consumeBaseline(finding)) {
      baselinedCount += 1;
      if (baselinedFindings.length < NAMING_MAX_FINDINGS) {
        baselinedFindings.push(finding);
      }
      return true;
    }
    if (findings.length >= NAMING_MAX_FINDINGS) {
      truncated = true;
      return false;
    }
    findings.push(finding);
    return true;
  };

  const failRegexTimeout = (rule, rel) => ({
    ok: false,
    configured: true,
    configSource: resolved.configSource,
    scannedFiles,
    skippedFiles,
    violationCount: findings.length,
    baselinedCount,
    truncated,
    ciGateConfigured: false,
    findings,
    baselinedFindings,
    error: `Naming rule "${rule.id}" timed out (>${NAMING_REGEX_TIMEOUT_MS}ms) while scanning ${rel}`,
  });

  for (const { rel, abs } of files) {
    if (configRelPath && rel === configRelPath) continue;
    if (matchesAnyPath(rel, normalized.globalExcludeMatchers)) continue;

    // Optional filename/path matching for bannedTerms rules with matchPaths: true
    for (const rule of normalized.bannedTerms) {
      if (!rule.matchPaths) continue;
      if (matchesAnyPath(rel, rule.excludeMatchers)) continue;
      if (rule.allowlist.some((token) => rel.includes(token))) continue;
      let matchedText = null;
      if (rule.isRegex) {
        try {
          regexVmContext.matcher = rule.matcher;
          regexVmContext.rel = rel;
          matchedText = NAMING_REGEX_PATH_SCRIPT.runInContext(regexVmContext, {
            timeout: NAMING_REGEX_TIMEOUT_MS,
          });
        } catch {
          return failRegexTimeout(rule, rel);
        }
      } else {
        matchedText = findLiteralMatches(rel, rule, 1)[0] ?? null;
      }
      if (matchedText) {
        pushFinding({
          file: rel,
          line: 0,
          category: "bannedTerms",
          ruleId: rule.id,
          matched: matchedText,
          replacement: rule.replacement,
          message:
            rule.message ||
            (rule.replacement
              ? `Deprecated term "${matchedText}" in file path; use "${rule.replacement}"`
              : `Deprecated term "${matchedText}" in file path`),
        });
      }
    }

    const st = lstatSync(abs);
    if (st.size > NAMING_MAX_FILE_BYTES) {
      skippedFiles += 1;
      continue;
    }
    const buf = readFileSync(abs);
    if (isLikelyBinaryBuffer(buf, rel)) {
      skippedFiles += 1;
      continue;
    }

    scannedFiles += 1;
    const applicableBanned = normalized.bannedTerms.filter(
      (rule) => !matchesAnyPath(rel, rule.excludeMatchers),
    );
    const applicableBrand = normalized.brandGuard.filter(
      (rule) =>
        !matchesAnyPath(rel, rule.excludeMatchers) &&
        !matchesAnyPath(rel, rule.allowedMatchers),
    );
    const applicableRules = [...applicableBanned, ...applicableBrand];
    if (applicableRules.length === 0) continue;

    const lines = buf.toString("utf8").split(/\r?\n/);
    const literalRules = applicableRules.filter((rule) => !rule.isRegex);
    const regexRules = applicableRules.filter((rule) => rule.isRegex);

    const recordRuleHit = (rule, lineNumber, matchedText) => {
      const defaultMsg =
        rule.category === "brandGuard"
          ? rule.replacement
            ? `Hardcoded brand "${matchedText}" outside allowed paths; use "${rule.replacement}"`
            : `Hardcoded brand "${matchedText}" outside allowed paths`
          : rule.replacement
            ? `Deprecated term "${matchedText}" found; use "${rule.replacement}"`
            : `Deprecated term "${matchedText}" found`;
      pushFinding({
        file: rel,
        line: lineNumber,
        category: rule.category,
        ruleId: rule.id,
        matched: matchedText,
        replacement: rule.replacement,
        message: rule.message || defaultMsg,
      });
    };

    const remainingBaselineCount = () =>
      baselineLedger.reduce((sum, entry) => sum + entry.remaining, 0);

    if (literalRules.length > 0) {
      for (let lineIdx = 0; lineIdx < lines.length; lineIdx += 1) {
        if (truncated) break;
        const line = lines[lineIdx];
        if (!line) continue;
        for (const rule of literalRules) {
          if (truncated) break;
          if (rule.allowlist.some((token) => line.includes(token) || rel.includes(token))) {
            continue;
          }
          const maxLineHits = NAMING_MAX_FINDINGS - findings.length + remainingBaselineCount() + 1;
          const matches = findLiteralMatches(line, rule, maxLineHits);
          for (const matchedText of matches) {
            if (truncated) break;
            recordRuleHit(rule, lineIdx + 1, matchedText);
          }
        }
      }
    }

    for (const rule of regexRules) {
      if (truncated) break;
      let hits;
      try {
        regexVmContext.lines = lines;
        regexVmContext.matcher = rule.matcher;
        regexVmContext.allowlist = rule.allowlist;
        regexVmContext.rel = rel;
        regexVmContext.maxHits =
          NAMING_MAX_FINDINGS - findings.length + remainingBaselineCount() + 1;
        hits = NAMING_REGEX_LINE_SCRIPT.runInContext(regexVmContext, {
          timeout: NAMING_REGEX_TIMEOUT_MS,
        });
      } catch {
        return failRegexTimeout(rule, rel);
      }
      for (const hit of hits) {
        if (truncated) break;
        recordRuleHit(rule, hit.line, hit.matched);
      }
    }
  }

  for (const rule of normalized.parityRules) {
    if (truncated) break;
    const existingDirs = [];
    for (const dir of rule.directories) {
      const absDir = resolve(canonicalRoot, dir);
      if (!existsSync(absDir)) {
        pushFinding({
          file: dir,
          line: 0,
          category: "parityRules",
          ruleId: rule.id,
          matched: dir,
          replacement: null,
          message: `Configured parity directory not found: ${dir}`,
        });
        continue;
      }
      const st = lstatSync(absDir);
      if (st.isSymbolicLink() || !st.isDirectory() || !isInsideRoot(canonicalRoot, realpathSync(absDir))) {
        pushFinding({
          file: dir,
          line: 0,
          category: "parityRules",
          ruleId: rule.id,
          matched: dir,
          replacement: null,
          message: `Configured parity directory is invalid or outside repository root: ${dir}`,
        });
        continue;
      }
      existingDirs.push(dir);
    }
    if (existingDirs.length < 2) continue;

    const stemsByDir = new Map(existingDirs.map((dir) => [dir, new Set()]));
    const allStems = new Set();

    for (const { rel } of files) {
      if (matchesAnyPath(rel, normalized.globalExcludeMatchers)) continue;
      if (matchesAnyPath(rel, rule.excludeMatchers)) continue;
      for (const dir of existingDirs) {
        const prefix = `${dir}/`;
        if (!rel.startsWith(prefix)) continue;
        const inner = rel.slice(prefix.length);
        const dirPart = inner.includes("/") ? inner.slice(0, inner.lastIndexOf("/") + 1) : "";
        let stem = basename(inner);
        if (rule.stripExtensions) {
          const ext = extname(stem);
          if (ext) stem = stem.slice(0, -ext.length);
        }
        for (const suffix of rule.stripSuffixes) {
          if (
            rule.caseInsensitive
              ? stem.toLowerCase().endsWith(suffix.toLowerCase())
              : stem.endsWith(suffix)
          ) {
            stem = stem.slice(0, -suffix.length);
            break;
          }
        }
        const rawKey = `${dirPart}${stem}`;
        const key = rule.caseInsensitive ? rawKey.toLowerCase() : rawKey;
        stemsByDir.get(dir).add(key);
        allStems.add(key);
      }
    }

    for (const stem of [...allStems].sort()) {
      const presentDirs = existingDirs.filter((dir) => stemsByDir.get(dir).has(stem));
      const missingDirs = existingDirs.filter((dir) => !stemsByDir.get(dir).has(stem));
      for (const missingDir of missingDirs) {
        pushFinding({
          file: missingDir,
          line: 0,
          category: "parityRules",
          ruleId: rule.id,
          matched: stem,
          replacement: `Add matching entry for "${stem}" in ${missingDir}`,
          message: `Naming parity drift: "${stem}" exists in ${presentDirs.join(", ")} but is missing in ${missingDir}`,
        });
      }
    }
  }

  return {
    ok: findings.length === 0,
    configured: true,
    configSource: resolved.configSource,
    scannedFiles,
    skippedFiles,
    violationCount: findings.length,
    baselinedCount,
    truncated,
    ciGateConfigured: detectNamingCiGate(canonicalRoot, normalized.checkCommand),
    findings,
    baselinedFindings,
  };
}

const BOOLEAN_FLAGS = new Set(["force", "fleet", "require-config"]);

function parseStrictBooleanFlag(name, rawValue) {
  if (rawValue === undefined) return undefined;
  if (typeof rawValue === "boolean") return rawValue;
  if (rawValue === "true") return true;
  if (rawValue === "false") return false;
  throw new Error(`Invalid boolean value for --${name}: ${String(rawValue)}`);
}

function parseStrictNumberFlag(name, rawValue) {
  if (rawValue === undefined) return undefined;
  if (typeof rawValue === "number" && Number.isFinite(rawValue) && rawValue >= 0) {
    return rawValue;
  }
  if (typeof rawValue === "string" && rawValue.trim() !== "") {
    const parsed = Number(rawValue);
    if (Number.isFinite(parsed) && parsed >= 0) {
      return parsed;
    }
  }
  throw new Error(`Invalid numeric value for --${name}: ${String(rawValue)}`);
}

function parseStrictStringFlag(name, rawValue, { required = false } = {}) {
  if (rawValue === undefined) {
    if (required) {
      throw new Error(`Missing required flag --${name}`);
    }
    return undefined;
  }
  if (typeof rawValue !== "string" || !rawValue.trim()) {
    throw new Error(`Invalid or empty string value for --${name}`);
  }
  return rawValue.trim();
}

function isNextTokenValue(key, nextToken) {
  if (!nextToken.startsWith("--")) return true;
  if (key === "text" && /^---/.test(nextToken)) return true;
  return false;
}

function parseCliArgs(argv) {
  const flags = {};
  const positionals = [];
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token.startsWith("--")) {
      const eqIdx = token.indexOf("=");
      if (eqIdx !== -1) {
        flags[token.slice(2, eqIdx)] = token.slice(eqIdx + 1);
      } else {
        const key = token.slice(2);
        if (BOOLEAN_FLAGS.has(key)) {
          flags[key] = true;
        } else if (i + 1 < argv.length && isNextTokenValue(key, argv[i + 1])) {
          flags[key] = argv[i + 1];
          i += 1;
        } else {
          flags[key] = null;
        }
      }
    } else {
      positionals.push(token);
    }
  }
  return { command: positionals[0] || "help", positionals: positionals.slice(1), flags };
}

export function runCli(argv = process.argv.slice(2)) {
  const { command, flags } = parseCliArgs(argv);
  if (command === "resolve-config") {
    if (
      flags.policy !== undefined &&
      (typeof flags.policy !== "string" || !flags.policy.trim())
    ) {
      throw new Error(`Explicit policy file not found: ${String(flags.policy)}`);
    }
    const cwd = parseStrictStringFlag("cwd", flags.cwd) || process.cwd();
    const repoOwner = parseStrictStringFlag("repo-owner", flags["repo-owner"]) || null;
    const authUser = parseStrictStringFlag("auth-user", flags["auth-user"]) || null;
    const visibility = parseStrictStringFlag("visibility", flags.visibility) || "PUBLIC";
    const maintainer = parseStrictStringFlag("maintainer", flags.maintainer);
    const escalationLabel = parseStrictStringFlag("escalation-label", flags["escalation-label"]);
    const reposStr = parseStrictStringFlag("repos", flags.repos);
    return resolveConfig({
      cwd,
      policyPath: flags.policy || null,
      repoOwner,
      authUser,
      visibility,
      cliFlags: {
        maintainer,
        escalationLabel,
        cooldownDays: parseStrictNumberFlag("cooldown-days", flags["cooldown-days"]),
        coverageThreshold: parseStrictNumberFlag(
          "coverage-threshold",
          flags["coverage-threshold"],
        ),
        autoMerge: parseStrictBooleanFlag("auto-merge", flags["auto-merge"]),
        copilotReview: parseStrictBooleanFlag("copilot-review", flags["copilot-review"]),
        repos: reposStr ? reposStr.split(",").filter(Boolean) : undefined,
      },
    });
  }
  if (command === "skip-check") {
    const stateDir = parseStrictStringFlag("state-dir", flags["state-dir"]);
    const repo = parseStrictStringFlag("repo", flags.repo);
    const headSha = parseStrictStringFlag("head-sha", flags["head-sha"]) || null;
    const receipt = repo ? readReceipt(stateDir, repo) : null;
    const stagesSpecified = flags.stages !== undefined;
    const parsedStages =
      typeof flags.stages === "string" ? flags.stages.split(",").filter(Boolean) : [];
    return evaluateSkipGate({
      receipt,
      headSha,
      newAdvisories: flags["new-advisories"],
      failingCiRuns: flags["failing-ci"],
      untriagedItems: flags["untriaged"],
      force: Boolean(flags.force),
      stages: parsedStages,
      stagesSpecified,
    });
  }
  if (command === "write-receipt") {
    const stateDir = parseStrictStringFlag("state-dir", flags["state-dir"]);
    const jsonRaw = parseStrictStringFlag("json", flags.json, { required: true });
    const input = JSON.parse(jsonRaw);
    const repo =
      parseStrictStringFlag("repo", flags.repo) ||
      (typeof input.repo === "string" && input.repo.trim() ? input.repo.trim() : null);
    if (!repo) {
      throw new Error("Missing or empty --repo for write-receipt");
    }
    return writeReceipt(stateDir, repo, input);
  }
  if (command === "score") {
    const jsonRaw = parseStrictStringFlag("json", flags.json);
    const input = jsonRaw ? JSON.parse(jsonRaw) : {};
    return computeHealthScore(input);
  }
  if (command === "stealth-check") {
    const normalizedVisibility = String(flags.visibility || "PUBLIC").toUpperCase();
    const stealthMode = normalizedVisibility !== "PRIVATE";
    if (flags.text !== undefined && typeof flags.text !== "string") {
      return {
        ok: false,
        stealthMode,
        violations: ["missing-input: non-empty string --text is required"],
      };
    }
    if (flags["private-repos-file"] !== undefined) {
      if (
        typeof flags["private-repos-file"] !== "string" ||
        !flags["private-repos-file"].trim() ||
        !existsSync(flags["private-repos-file"])
      ) {
        return {
          ok: false,
          stealthMode,
          violations: ["missing-private-repos-file: specified --private-repos-file does not exist"],
        };
      }
    }
    if (flags["text-file"] !== undefined) {
      if (
        typeof flags["text-file"] !== "string" ||
        !flags["text-file"].trim() ||
        !existsSync(flags["text-file"])
      ) {
        return {
          ok: false,
          stealthMode,
          violations: ["missing-text-file: specified --text-file does not exist"],
        };
      }
    }
    const fileInventory = flags["private-repos-file"]
      ? readFileSync(String(flags["private-repos-file"]), "utf8")
          .split(/\r?\n|,/)
          .map((s) => s.trim())
          .filter(Boolean)
      : [];
    const argInventory = flags["private-repos"]
      ? String(flags["private-repos"]).split(",").filter(Boolean)
      : [];
    const privateRepos = fileInventory.length > 0 ? fileInventory : argInventory;
    const textInput = flags["text-file"]
      ? readFileSync(String(flags["text-file"]), "utf8")
      : flags.text;
    return checkStealthViolations(textInput, {
      visibility: flags.visibility || "PUBLIC",
      privateRepos,
      fleetMode: Boolean(flags.fleet),
      requireNonEmpty: true,
    });
  }
  if (command === "classify-dep-pr") {
    const input = flags.json ? JSON.parse(String(flags.json)) : {};
    return classifyDependencyPr(input);
  }
  if (command === "naming-audit") {
    if (
      flags.policy !== undefined &&
      (typeof flags.policy !== "string" || !flags.policy.trim())
    ) {
      throw new Error(`Explicit policy file not found: ${String(flags.policy)}`);
    }
    const cwd = parseStrictStringFlag("cwd", flags.cwd) || process.cwd();
    const requireConfig =
      parseStrictBooleanFlag("require-config", flags["require-config"]) ?? false;
    return runNamingAudit({
      cwd,
      policyPath: flags.policy || null,
      requireConfig,
    });
  }
  return {
    commands: [
      "resolve-config",
      "skip-check",
      "write-receipt",
      "score",
      "stealth-check",
      "classify-dep-pr",
      "naming-audit",
    ],
  };
}

const isMain =
  process.argv[1] && resolve(fileURLToPath(import.meta.url)) === resolve(process.argv[1]);
if (isMain) {
  const result = runCli(process.argv.slice(2));
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  if (result && result.ok === false) {
    process.exitCode = 1;
  }
}

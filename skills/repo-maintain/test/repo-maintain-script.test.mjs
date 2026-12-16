import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import {
  REQUIRED_CORE_PHASES,
  checkStealthViolations,
  classifyDependencyPr,
  computeHealthScore,
  detectNamingCiGate,
  evaluateSkipGate,
  evaluateSpdxExpression,
  parseCodeownersMaintainer,
  readReceipt,
  resolveConfig,
  resolveNamingHygieneConfig,
  runCli,
  runNamingAudit,
  sanitizeRepoKey,
  scoreToGrade,
  writeReceipt,
} from "../scripts/repo-maintain.mjs";

const SCRIPT_PATH = fileURLToPath(new URL("../scripts/repo-maintain.mjs", import.meta.url));

test("parseCodeownersMaintainer extracts global * owner and ignores team slugs and comments", () => {
  const content = [
    "# Global owners",
    "* @example-org/core-team @maintainer-alpha # trailing comment",
    "docs/* @docs-owner",
  ].join("\n");
  assert.equal(parseCodeownersMaintainer(content), "maintainer-alpha");
  assert.equal(parseCodeownersMaintainer("docs/* @docs-owner\n"), null);
});

test("resolveConfig enforces exact maintainer precedence and fail-closed Stealth Public Mode", () => {
  const tempRoot = mkdtempSync(join(tmpdir(), "repo-maintain-cfg-"));
  try {
    mkdirSync(join(tempRoot, ".github"), { recursive: true });
    writeFileSync(join(tempRoot, ".github", "CODEOWNERS"), "* @codeowner-user\n", "utf8");

    // 1. CODEOWNERS beats repoOwner and authUser when no policy file exists
    const fromCodeowners = resolveConfig({
      cwd: tempRoot,
      repoOwner: "repo-owner-user",
      authUser: "auth-fallback-user",
      visibility: "PUBLIC",
    });
    assert.equal(fromCodeowners.maintainer, "codeowner-user");
    assert.equal(fromCodeowners.maintainerSource, "codeowners");
    assert.equal(fromCodeowners.stealthMode, true);
    assert.deepEqual(fromCodeowners.prDeliveryArgs, ["--merge=auto", "--no-copilot"]);

    // 2. .github/repo-maintain.json beats CODEOWNERS
    writeFileSync(
      join(tempRoot, ".github", "repo-maintain.json"),
      JSON.stringify({
        maintainer: "policy-maintainer",
        cooldownDays: 14,
        coverageThreshold: 85,
        autoMerge: false,
        copilotReview: true,
      }),
      "utf8",
    );
    const fromPolicy = resolveConfig({
      cwd: tempRoot,
      repoOwner: "repo-owner-user",
      visibility: "PRIVATE",
    });
    assert.equal(fromPolicy.maintainer, "policy-maintainer");
    assert.equal(fromPolicy.maintainerSource, "policy-file");
    assert.equal(fromPolicy.cooldownDays, 14);
    assert.equal(fromPolicy.coverageThreshold, 85);
    assert.equal(fromPolicy.stealthMode, false);
    assert.deepEqual(fromPolicy.prDeliveryArgs, ["--merge=approval"]);

    // 3. CLI flag beats policy file, and unknown visibility fails closed to stealthMode: true
    const fromCli = resolveConfig({
      cwd: tempRoot,
      cliFlags: { maintainer: "@cli-override" },
      visibility: "",
    });
    assert.equal(fromCli.maintainer, "cli-override");
    assert.equal(fromCli.maintainerSource, "cli");
    assert.equal(fromCli.stealthMode, true);

    // 4. repoOwner and authUser fallbacks when no policy file or CODEOWNERS exist
    const emptyRoot = mkdtempSync(join(tmpdir(), "repo-maintain-empty-"));
    try {
      const fromRepoOwner = resolveConfig({
        cwd: emptyRoot,
        repoOwner: "@owner-login",
        authUser: "@auth-login",
      });
      assert.equal(fromRepoOwner.maintainer, "owner-login");
      assert.equal(fromRepoOwner.maintainerSource, "repo-owner");

      const fromAuthUser = resolveConfig({
        cwd: emptyRoot,
        authUser: "@auth-login",
      });
      assert.equal(fromAuthUser.maintainer, "auth-login");
      assert.equal(fromAuthUser.maintainerSource, "auth-user");

      assert.throws(
        () => resolveConfig({ cwd: emptyRoot, policyPath: "missing-policy.json" }),
        /Explicit policy file not found/,
      );
      writeFileSync(
        join(emptyRoot, ".maintain.json"),
        JSON.stringify({ copilotReview: "true" }),
        "utf8",
      );
      assert.throws(
        () => resolveConfig({ cwd: emptyRoot }),
        /Invalid boolean setting for copilotReview/,
      );
    } finally {
      rmSync(emptyRoot, { recursive: true, force: true });
    }
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test("evaluateSkipGate and receipt persistence enforce all 5 Phase 0 fast no-op conditions", () => {
  const tempState = mkdtempSync(join(tmpdir(), "repo-maintain-state-"));
  try {
    const repo = "example-org/payments-api";
    const sha = "a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2";
    assert.equal(readReceipt(tempState, repo), null);
    assert.deepEqual(evaluateSkipGate({ receipt: null, headSha: sha }), {
      skip: false,
      reason: "no prior maintenance receipt found",
    });

    // Omitting phasesRun in writeReceipt marks partialRun: true and cannot fast no-op
    const partialSaved = writeReceipt(tempState, repo, {
      defaultBranch: "main",
      lastMaintainSha: sha,
      healthScore: 96,
      grade: "A",
    });
    assert.equal(partialSaved.partialRun, true);
    assert.equal(
      evaluateSkipGate({
        receipt: readReceipt(tempState, repo),
        headSha: sha,
        newAdvisories: 0,
        failingCiRuns: 0,
        untriagedItems: 0,
      }).skip,
      false,
    );

    const fullPhases = [...REQUIRED_CORE_PHASES, "skills", "evals"];
    const saved = writeReceipt(tempState, repo, {
      defaultBranch: "main",
      lastMaintainSha: sha,
      phasesRun: fullPhases,
      healthScore: 96,
      grade: "A",
    });
    assert.equal(saved.lastMaintainSha, sha);
    assert.equal(saved.partialRun, false);

    const loaded = readReceipt(tempState, repo);
    assert.deepEqual(
      evaluateSkipGate({
        receipt: loaded,
        headSha: sha,
        newAdvisories: 0,
        failingCiRuns: 0,
        untriagedItems: 0,
      }),
      { skip: true, reason: "fast no-op: HEAD unchanged and healthy" },
    );

    // Receipt without phasesRun array is rejected
    const { phasesRun: _omittedPhases, ...receiptWithoutPhases } = loaded;
    assert.equal(
      evaluateSkipGate({
        receipt: receiptWithoutPhases,
        headSha: sha,
        newAdvisories: 0,
        failingCiRuns: 0,
        untriagedItems: 0,
      }).skip,
      false,
    );

    // Omitted observation counts fail closed (skip: false)
    assert.equal(
      evaluateSkipGate({ receipt: loaded, headSha: sha }).skip,
      false,
    );
    assert.equal(
      evaluateSkipGate({
        receipt: loaded,
        headSha: "deadbeef",
        newAdvisories: 0,
        failingCiRuns: 0,
        untriagedItems: 0,
      }).skip,
      false,
    );
    assert.equal(
      evaluateSkipGate({
        receipt: loaded,
        headSha: sha,
        newAdvisories: 1,
        failingCiRuns: 0,
        untriagedItems: 0,
      }).skip,
      false,
    );
    assert.equal(
      evaluateSkipGate({
        receipt: loaded,
        headSha: sha,
        newAdvisories: 0,
        failingCiRuns: 1,
        untriagedItems: 0,
      }).skip,
      false,
    );
    assert.equal(
      evaluateSkipGate({
        receipt: loaded,
        headSha: sha,
        newAdvisories: 0,
        failingCiRuns: 0,
        untriagedItems: 2,
      }).skip,
      false,
    );
    assert.equal(
      evaluateSkipGate({
        receipt: loaded,
        headSha: sha,
        newAdvisories: 0,
        failingCiRuns: 0,
        untriagedItems: 0,
        force: true,
      }).skip,
      false,
    );
    assert.equal(
      evaluateSkipGate({
        receipt: loaded,
        headSha: sha,
        newAdvisories: 0,
        failingCiRuns: 0,
        untriagedItems: 0,
        stages: ["deps", "secops"],
      }).skip,
      false,
    );
    assert.equal(
      evaluateSkipGate({
        receipt: { ...loaded, failedPhases: ["refactor"] },
        headSha: sha,
        newAdvisories: 0,
        failingCiRuns: 0,
        untriagedItems: 0,
      }).skip,
      false,
    );
    assert.equal(
      evaluateSkipGate({
        receipt: { ...loaded, partialRun: "true" },
        headSha: sha,
        newAdvisories: 0,
        failingCiRuns: 0,
        untriagedItems: 0,
      }).skip,
      false,
    );
    const stringPartialSaved = writeReceipt(tempState, repo, {
      defaultBranch: "main",
      lastMaintainSha: sha,
      phasesRun: fullPhases,
      partialRun: "true",
      healthScore: 96,
      grade: "A",
    });
    assert.equal(stringPartialSaved.partialRun, true);
    assert.equal(
      evaluateSkipGate({
        receipt: { ...loaded, failedPhases: "secops" },
        headSha: sha,
        newAdvisories: 0,
        failingCiRuns: 0,
        untriagedItems: 0,
      }).skip,
      false,
    );
    assert.equal(
      evaluateSkipGate({
        receipt: { ...loaded, timestamp: "invalid-date" },
        headSha: sha,
        newAdvisories: 0,
        failingCiRuns: 0,
        untriagedItems: 0,
      }).skip,
      false,
    );
    assert.equal(
      evaluateSkipGate({
        receipt: { ...loaded, phasesRun: ["docs"] },
        headSha: sha,
        newAdvisories: 0,
        failingCiRuns: 0,
        untriagedItems: 0,
      }).skip,
      false,
    );
    assert.equal(
      evaluateSkipGate({
        receipt: loaded,
        headSha: sha,
        newAdvisories: -1,
        failingCiRuns: 0,
        untriagedItems: 0,
      }).skip,
      false,
    );
  } finally {
    rmSync(tempState, { recursive: true, force: true });
  }
});

test("computeHealthScore calculates deterministic Before/After scores and clamps dimensions", () => {
  // Matches the phase-isolation-and-health-score eval fixture
  const before = computeHealthScore({
    ci: { unpinnedActions: 1, missingLeastPrivilegePermissions: true },
    coverage: { diffBelowThreshold: true },
    deps: { unpatchedCriticalHigh: 1 },
    secops: {},
    docs: { brokenLinks: 1 },
    skillsEvals: { applicable: false },
    backlog: { unrespondedOver24h: 1 },
  });
  assert.equal(before.score, 70);
  assert.equal(before.grade, "C");
  assert.deepEqual(before.dimensions, {
    ci: 12,
    coverage: 12,
    deps: 7,
    secops: 15,
    docs: 7,
    skillsEvals: 10,
    backlog: 7,
  });

  const after = computeHealthScore({
    ci: {},
    coverage: {},
    deps: {},
    secops: {},
    docs: {},
    skillsEvals: { applicable: false },
    backlog: { unrespondedOver24h: 1 },
  });
  assert.equal(after.score, 97);
  assert.equal(after.grade, "A+");

  // Extreme deductions clamp at 0 per dimension, and skillsEvals deductions apply when applicable
  const degraded = computeHealthScore({
    ci: { defaultBranchFailing: true, unpinnedActions: 5, scriptInjectionSinks: true, missingConcurrencyOrCache: true },
    coverage: { overallBelowThreshold: true, untestedEntrypoints: 2, branchLineGapModules: 2, runtimeConsoleErrors: true },
    deps: { unpatchedKev: true, copyleftConflict: true, stalledCompanionPrs: 2, cooldownViolation: true },
    secops: { leakedSecrets: true, highConfidenceFindings: 3, repoSecuritySettingsDisabled: true, stealthViolation: true },
    docs: { brokenLinks: 2, staleFlags: 2, missingGovernanceFiles: true },
    skillsEvals: { applicable: true, skillLintFailed: true, evalLintFailed: true, nonDecisiveWeights: true, unsafeCiEvalWorkflow: true },
    backlog: { unrespondedOver24h: 2, untriagedExternalPrs: 2, staleBallInMaintainerCourt: 2 },
  });
  assert.equal(degraded.dimensions.ci, 0);
  assert.equal(degraded.dimensions.coverage, 0);
  assert.equal(degraded.dimensions.deps, 0);
  assert.equal(degraded.dimensions.secops, 0);
  assert.equal(degraded.dimensions.docs, 0);
  assert.equal(degraded.dimensions.skillsEvals, 0);
  assert.equal(degraded.dimensions.backlog, 0);
  assert.equal(scoreToGrade(59), "F");
  assert.equal(scoreToGrade(60), "D");
  assert.equal(scoreToGrade(70), "C");
  assert.equal(scoreToGrade(80), "B");
  assert.equal(scoreToGrade(90), "A");
  assert.equal(scoreToGrade(97), "A+");
});

test("checkStealthViolations blocks CWE/CVE/exploit terms and private fleet repo names on public repos without echoing matched text", () => {
  const badCommit = checkStealthViolations(
    "fix(secops): patch CWE-22 path traversal vulnerability from sample-team/internal-ledger",
    { visibility: "PUBLIC", privateRepos: ["sample-team/internal-ledger"] },
  );
  assert.equal(badCommit.ok, false);
  assert.equal(badCommit.stealthMode, true);
  assert.ok(badCommit.violations.includes("cwe-id: [redacted]"));
  assert.ok(badCommit.violations.includes("vuln-class: [redacted]"));
  assert.ok(badCommit.violations.includes("private-repo-leak: [redacted]"));
  assert.doesNotMatch(JSON.stringify(badCommit), /CWE-22|internal-ledger/i);

  // Bare private repository name leak is also caught (including trailing sentence period and .git URLs)
  const bareNameLeak = checkStealthViolations(
    "Port validation logic from internal-ledger.",
    { visibility: "PUBLIC", privateRepos: ["sample-team/internal-ledger"] },
  );
  assert.equal(bareNameLeak.ok, false);
  assert.ok(bareNameLeak.violations.includes("private-repo-leak: [redacted]"));

  const gitUrlLeak = checkStealthViolations(
    "Mirrored from https://github.com/sample-team/internal-ledger.git for testing",
    { visibility: "PUBLIC", privateRepos: ["sample-team/internal-ledger"] },
  );
  assert.equal(gitUrlLeak.ok, false);
  assert.ok(gitUrlLeak.violations.includes("private-repo-leak: [redacted]"));

  // Fleet mode requires a non-empty privateRepos inventory
  const missingFleetInventory = checkStealthViolations(
    "fix(repo-maintain): harden input validation and configuration defaults",
    { visibility: "PUBLIC", fleetMode: true, privateRepos: [] },
  );
  assert.equal(missingFleetInventory.ok, false);
  assert.ok(missingFleetInventory.violations.some((v) => v.includes("missing-private-repos")));

  const neutralCommit = checkStealthViolations(
    "fix(repo-maintain): harden input validation and configuration defaults",
    { visibility: "PUBLIC", fleetMode: true, privateRepos: ["sample-team/internal-ledger"] },
  );
  assert.deepEqual(neutralCommit, {
    ok: true,
    stealthMode: true,
    violations: [],
  });

  const privateCommit = checkStealthViolations(
    "fix(secops): remediate CWE-22 in internal handler",
    { visibility: "PRIVATE" },
  );
  assert.equal(privateCommit.ok, true);
  assert.equal(privateCommit.stealthMode, false);
});

test("classifyDependencyPr distinguishes companion syncs, cooldown holds, KEV bypasses, and license/major/missing-metadata escalations", () => {
  // Missing metadata fails closed to escalate-needs-attention
  assert.equal(classifyDependencyPr({}).action, "escalate-needs-attention");
  assert.equal(
    classifyDependencyPr({ semverBump: "patch", license: "MIT", repoLicense: "MIT" }).action,
    "escalate-needs-attention",
  );

  assert.equal(
    classifyDependencyPr({
      companionSyncKind: "required-azd-version",
      semverBump: "minor",
      license: "MIT",
      repoLicense: "MIT",
      releaseAgeDays: 12,
    }).action,
    "auto-companion-sync",
  );

  assert.equal(
    classifyDependencyPr({
      semverBump: "major",
      license: "MIT",
      repoLicense: "MIT",
      releaseAgeDays: 14,
    }).action,
    "escalate-needs-attention",
  );

  assert.equal(
    classifyDependencyPr({
      semverBump: "minor",
      license: "AGPL-3.0-only",
      repoLicense: "MIT OR Apache-2.0",
      releaseAgeDays: 14,
    }).action,
    "escalate-needs-attention",
  );
  assert.equal(
    classifyDependencyPr({
      semverBump: "patch",
      license: "MIT AND GPL-3.0-only",
      repoLicense: "MIT",
      releaseAgeDays: 14,
    }).action,
    "escalate-needs-attention",
  );
  assert.equal(
    classifyDependencyPr({
      semverBump: "patch",
      license: "UNLICENSED",
      repoLicense: "MIT",
      releaseAgeDays: 14,
    }).action,
    "escalate-needs-attention",
  );
  assert.equal(
    classifyDependencyPr({
      semverBump: "patch",
      license: "MIT WITH Classpath-exception-2.0",
      repoLicense: "MIT",
      releaseAgeDays: 14,
    }).action,
    "escalate-needs-attention",
  );
  assert.equal(
    classifyDependencyPr({
      semverBump: "patch",
      license: "(MIT OR GPL-3.0-only) AND ISC",
      repoLicense: "MIT OR Apache-2.0",
      releaseAgeDays: 14,
    }).action,
    "auto-merge-ready",
  );
  assert.deepEqual(evaluateSpdxExpression("(MIT OR GPL-3.0-only) AND ISC"), {
    valid: true,
    canBePermissive: true,
    hasCopyleft: true,
  });
  assert.equal(
    classifyDependencyPr({
      semverBump: "patch",
      license: "Apache-2.0",
      repoLicense: "GPL-2.0-only",
      releaseAgeDays: 14,
    }).action,
    "escalate-needs-attention",
  );
  assert.equal(
    classifyDependencyPr({
      semverBump: "patch",
      license: "GPL-99.0-only",
      repoLicense: "MIT",
      releaseAgeDays: 14,
    }).action,
    "escalate-needs-attention",
  );
  assert.equal(
    classifyDependencyPr({
      semverBump: "patch",
      license: "MIT OR GPL-2.1-only",
      repoLicense: "MIT",
      releaseAgeDays: 14,
    }).action,
    "escalate-needs-attention",
  );
  assert.equal(
    evaluateSpdxExpression(`${"(".repeat(25)}MIT${")".repeat(25)}`).valid,
    false,
  );
  assert.equal(
    classifyDependencyPr({
      semverBump: "patch",
      license: "MIT",
      repoLicense: "Custom-Proprietary-1.0",
      releaseAgeDays: 14,
    }).action,
    "escalate-needs-attention",
  );

  assert.equal(
    classifyDependencyPr({
      semverBump: "patch",
      license: "MIT",
      repoLicense: "MIT",
      releaseAgeDays: 2,
      cooldownDays: 7,
      isKevActiveExploit: false,
    }).action,
    "hold-cooldown",
  );

  // Omitted hasOlderPatchedVersion or string "false" isKevActiveExploit cannot bypass cooldown
  assert.equal(
    classifyDependencyPr({
      semverBump: "patch",
      license: "MIT",
      repoLicense: "MIT",
      releaseAgeDays: 1,
      cooldownDays: 7,
      isKevActiveExploit: true,
    }).action,
    "hold-cooldown",
  );
  assert.equal(
    classifyDependencyPr({
      semverBump: "patch",
      license: "MIT",
      repoLicense: "MIT",
      releaseAgeDays: 1,
      cooldownDays: 7,
      isKevActiveExploit: "false",
      hasOlderPatchedVersion: false,
    }).action,
    "hold-cooldown",
  );

  assert.equal(
    classifyDependencyPr({
      semverBump: "patch",
      license: "MIT",
      repoLicense: "MIT",
      releaseAgeDays: 1,
      cooldownDays: 7,
      isKevActiveExploit: true,
      hasOlderPatchedVersion: false,
    }).action,
    "auto-merge-ready",
  );
  assert.equal(
    classifyDependencyPr({
      companionSyncKind: "custom-breaking-hook",
      semverBump: "patch",
      license: "MIT",
      repoLicense: "MIT",
      releaseAgeDays: 10,
    }).action,
    "escalate-needs-attention",
  );
});

test("runCli exposes deterministic JSON subcommands", () => {
  const scoreRes = runCli(["score", "--json", JSON.stringify({ backlog: { unrespondedOver24h: 1 } })]);
  assert.equal(scoreRes.score, 97);
  assert.equal(scoreRes.grade, "A+");

  const stealthRes = runCli([
    "stealth-check",
    "--visibility=PUBLIC",
    "--private-repos=sample-team/internal-ledger",
    "--text",
    "fix(repo-maintain): harden input validation and configuration defaults",
  ]);
  assert.equal(stealthRes.ok, true);

  const stealthDashBody = runCli([
    "stealth-check",
    "--visibility=PUBLIC",
    "--text",
    "---\ntitle: CWE-79 exploit\n---",
  ]);
  assert.equal(stealthDashBody.ok, false);
  assert.ok(stealthDashBody.violations.includes("cwe-id: [redacted]"));

  // Missing flag value before --fleet does not consume --fleet
  const stealthMissingVisibilityVal = runCli([
    "stealth-check",
    "--visibility",
    "--fleet",
    "--text",
    "fix(repo-maintain): harden input validation and configuration defaults",
  ]);
  assert.equal(stealthMissingVisibilityVal.ok, false);
  assert.ok(
    stealthMissingVisibilityVal.violations.some((v) => v.includes("missing-private-repos")),
  );

  // Empty --stages= still counts as an explicit stage flag and does not fast no-op
  const emptyStagesSkip = runCli(["skip-check", "--stages="]);
  assert.equal(emptyStagesSkip.skip, false);

  assert.throws(
    () => runCli(["resolve-config", "--auto-merge="]),
    /Invalid boolean value/,
  );
  assert.throws(
    () => runCli(["resolve-config", "--cooldown-days", "--coverage-threshold"]),
    /Invalid numeric value/,
  );
  assert.throws(
    () => runCli(["resolve-config", "--policy"]),
    /Explicit policy file not found/,
  );
  assert.throws(
    () => runCli(["write-receipt", "--state-dir", "/tmp", "--json", "--repo", "example-org/one"]),
    /Invalid or empty string value for --json/,
  );
  assert.throws(
    () => runCli(["write-receipt", "--state-dir", "--json", "{}", "--repo", "example-org/one"]),
    /Invalid or empty string value for --state-dir/,
  );
  const stealthTextConsumingFlag = runCli([
    "stealth-check",
    "--text",
    "--fleet",
    "--text",
    "fix(repo-maintain): harden input validation and configuration defaults",
  ]);
  assert.equal(stealthTextConsumingFlag.ok, false);
  assert.ok(
    stealthTextConsumingFlag.violations.some((v) => v.includes("missing-private-repos")),
  );

  const cfgRes = runCli([
    "resolve-config",
    "--maintainer",
    "cli-maint",
    "--visibility",
    "PRIVATE",
    "--cooldown-days",
    "10",
    "--coverage-threshold",
    "85",
    "--auto-merge",
    "false",
    "--copilot-review",
    "true",
    "--repos",
    "example-org/one,example-org/two",
  ]);
  assert.equal(cfgRes.maintainer, "cli-maint");
  assert.equal(cfgRes.stealthMode, false);
  assert.equal(cfgRes.cooldownDays, 10);
  assert.equal(cfgRes.coverageThreshold, 85);
  assert.equal(cfgRes.autoMerge, false);
  assert.equal(cfgRes.copilotReview, true);
  assert.deepEqual(cfgRes.repos, ["example-org/one", "example-org/two"]);

  const tempState = mkdtempSync(join(tmpdir(), "repo-maintain-cli-"));
  try {
    const written = runCli([
      "write-receipt",
      "--state-dir",
      tempState,
      "--repo",
      "example-org/one",
      "--json",
      JSON.stringify({
        lastMaintainSha: "1234567890abcdef1234567890abcdef12345678",
        phasesRun: [...REQUIRED_CORE_PHASES, "skills", "evals"],
        healthScore: 98,
      }),
    ]);
    assert.equal(written.healthScore, 98);
    assert.equal(written.partialRun, false);
    const checkedMissingObs = runCli([
      "skip-check",
      "--state-dir",
      tempState,
      "--repo",
      "example-org/one",
      "--head-sha",
      "1234567890abcdef1234567890abcdef12345678",
    ]);
    assert.equal(checkedMissingObs.skip, false);
    const checked = runCli([
      "skip-check",
      "--state-dir",
      tempState,
      "--repo",
      "example-org/one",
      "--head-sha",
      "1234567890abcdef1234567890abcdef12345678",
      "--new-advisories",
      "0",
      "--failing-ci",
      "0",
      "--untriaged",
      "0",
    ]);
    assert.equal(checked.skip, true);

    const textFile = join(tempState, "draft.txt");
    const privFile = join(tempState, "priv.txt");
    writeFileSync(textFile, "Ported from internal-ledger.", "utf8");
    writeFileSync(privFile, "sample-team/internal-ledger\n", "utf8");
    const fileStealth = runCli([
      "stealth-check",
      "--visibility=PUBLIC",
      "--fleet",
      `--text-file=${textFile}`,
      `--private-repos-file=${privFile}`,
    ]);
    assert.equal(fileStealth.ok, false);
    assert.ok(fileStealth.violations.includes("private-repo-leak: [redacted]"));

    const missingTextFile = runCli([
      "stealth-check",
      "--visibility=PUBLIC",
      `--text-file=${join(tempState, "does-not-exist.txt")}`,
    ]);
    assert.equal(missingTextFile.ok, false);
    assert.ok(missingTextFile.violations.some((v) => v.includes("missing-text-file")));

    const missingPrivFile = runCli([
      "stealth-check",
      "--visibility=PUBLIC",
      `--text-file=${textFile}`,
      `--private-repos-file=${join(tempState, "missing-priv.txt")}`,
    ]);
    assert.equal(missingPrivFile.ok, false);
    assert.ok(missingPrivFile.violations.some((v) => v.includes("missing-private-repos-file")));
  } finally {
    rmSync(tempState, { recursive: true, force: true });
  }

  const skipRes = runCli(["skip-check", "--force"]);
  assert.equal(skipRes.skip, false);

  const depRes = runCli([
    "classify-dep-pr",
    "--json",
    JSON.stringify({
      companionSyncKind: "codeql-action-lockstep-sha",
      semverBump: "patch",
      license: "MIT",
      repoLicense: "MIT",
      releaseAgeDays: 10,
    }),
  ]);
  assert.equal(depRes.action, "auto-companion-sync");

  const helpRes = runCli(["help"]);
  assert.ok(Array.isArray(helpRes.commands));
});

test("resolveConfig and sanitizeRepoKey normalize untrusted policy values safely", () => {
  assert.equal(sanitizeRepoKey(".."), "unknown__repo");
  assert.equal(sanitizeRepoKey("."), "unknown__repo");
  assert.equal(sanitizeRepoKey("example-org/repo"), "example-org__repo");

  const tempRoot = mkdtempSync(join(tmpdir(), "repo-maintain-bounds-"));
  try {
    mkdirSync(join(tempRoot, ".github"), { recursive: true });
    writeFileSync(
      join(tempRoot, ".github", "repo-maintain.json"),
      JSON.stringify({
        maintainer: "--bad-flag",
        branch: "--upload-pack=bad",
        cooldownDays: -5,
      }),
      "utf8",
    );
    const resolved = resolveConfig({
      cwd: tempRoot,
      repoOwner: "valid-owner",
      visibility: "PUBLIC",
    });
    assert.equal(resolved.maintainer, "valid-owner");
    assert.equal(resolved.maintainerSource, "repo-owner");
    assert.equal(resolved.branch, "repo-maintain/automated");
    assert.equal(resolved.cooldownDays, 7);

    for (const invalidCooldown of [null, false, "", "   "]) {
      writeFileSync(
        join(tempRoot, ".github", "repo-maintain.json"),
        JSON.stringify({ cooldownDays: invalidCooldown }),
        "utf8",
      );
      assert.equal(resolveConfig({ cwd: tempRoot }).cooldownDays, 7);
    }
    writeFileSync(
      join(tempRoot, ".github", "repo-maintain.json"),
      JSON.stringify({ cooldownDays: 0, maintainer: "maintainer_example" }),
      "utf8",
    );
    const emuResolved = resolveConfig({ cwd: tempRoot, repoOwner: "fallback-owner" });
    assert.equal(emuResolved.cooldownDays, 0);
    assert.equal(emuResolved.maintainer, "maintainer_example");
    assert.equal(emuResolved.maintainerSource, "policy-file");
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test("computeHealthScore applies optional naming-hygiene CI gate and violation deductions without affecting defaults", () => {
  const clean = computeHealthScore({});
  assert.equal(clean.score, 100);

  const withNamingDebt = computeHealthScore({
    ci: { missingNamingHygieneCiGate: true },
    docs: { namingViolations: 4 },
  });
  assert.equal(withNamingDebt.dimensions.ci, 17);
  assert.equal(withNamingDebt.dimensions.docs, 4);
  assert.equal(withNamingDebt.score, 91);
});

test("runNamingAudit checks bannedTerms/legacyTerms, brandGuard, parityRules, exclusions, allowlists, and binaries", () => {
  const tempRoot = realpathSync.native(mkdtempSync(join(tmpdir(), "repo-maintain-naming-")));
  try {
    mkdirSync(join(tempRoot, ".github", "workflows"), { recursive: true });
    mkdirSync(join(tempRoot, "src", "shared"), { recursive: true });
    mkdirSync(join(tempRoot, "config", "brand"), { recursive: true });
    mkdirSync(join(tempRoot, "docs", "archive"), { recursive: true });
    mkdirSync(join(tempRoot, "clients", "ios", "screens"), { recursive: true });
    mkdirSync(join(tempRoot, "clients", "android", "screens"), { recursive: true });

    writeFileSync(
      join(tempRoot, ".github", "repo-maintain.json"),
      JSON.stringify({
        namingHygiene: {
          excludePaths: ["docs/archive/**"],
          bannedTerms: [
            {
              id: "legacy-term",
              pattern: "legacy_term",
              replacement: "canonical_term",
              wholeWord: true,
              excludePaths: ["src/migrations/**"],
              allowlist: ["legacy_term_migration_ok"],
            },
            {
              id: "legacy-route-regex",
              pattern: "/api/v0/[a-z]+",
              regex: true,
              caseSensitive: true,
              replacement: "/api/v2/<resource>",
            },
          ],
          legacyTerms: [
            {
              id: "old-flag",
              term: "OLD_ENV_FLAG",
              caseSensitive: true,
              matchPaths: true,
              replacement: "CANONICAL_ENV_FLAG",
            },
          ],
          brandGuard: {
            id: "sample-brand",
            patterns: ["SampleBrand", "com.sample.brand"],
            allowedPaths: ["config/brand/**", "README.md"],
            replacement: "config.brandName",
          },
          parityRules: [
            {
              id: "client-screens",
              directories: ["clients/ios/screens", "clients/android/screens"],
              stripExtensions: true,
              stripSuffixes: ["View", "Screen"],
              caseInsensitive: true,
            },
          ],
        },
      }),
      "utf8",
    );

    // Allowed and excluded files should not trigger findings
    writeFileSync(join(tempRoot, "config", "brand", "theme.json"), '{"name":"SampleBrand"}\n', "utf8");
    writeFileSync(join(tempRoot, "README.md"), "# SampleBrand\n", "utf8");
    writeFileSync(join(tempRoot, "docs", "archive", "old.md"), "legacy_term and SampleBrand\n", "utf8");
    writeFileSync(
      join(tempRoot, "src", "clean.js"),
      [
        "const canonical_term = 1;",
        "const legacy_term_extended = 2;",
        "// legacy_term_migration_ok: legacy_term note",
        "const lower = 'old_env_flag';",
      ].join("\n"),
      "utf8",
    );
    // Binary file containing matching ASCII bytes after a NUL byte must be skipped
    writeFileSync(
      join(tempRoot, "src", "asset.bin"),
      Buffer.concat([Buffer.from([0x00, 0x01, 0x02]), Buffer.from("legacy_term SampleBrand")]),
    );
    // Matching parity pair passes
    writeFileSync(join(tempRoot, "clients", "ios", "screens", "HomeView.swift"), "// ok\n", "utf8");
    writeFileSync(join(tempRoot, "clients", "android", "screens", "HomeScreen.kt"), "// ok\n", "utf8");

    const cleanAudit = runNamingAudit({ cwd: tempRoot });
    assert.equal(cleanAudit.ok, true);
    assert.equal(cleanAudit.configured, true);
    assert.equal(cleanAudit.violationCount, 0);
    assert.equal(cleanAudit.ciGateConfigured, false);
    assert.ok(cleanAudit.skippedFiles >= 1, "binary file should be counted as skipped");

    // Add a workflow gate triggered on pull_request and verify ciGateConfigured flips to true
    writeFileSync(
      join(tempRoot, ".github", "workflows", "ci.yml"),
      [
        "on: [push, pull_request]",
        "jobs:",
        "  lint:",
        "    steps:",
        "      - run: node scripts/repo-maintain.mjs naming-audit --require-config",
      ].join("\n") + "\n",
      "utf8",
    );

    // Introduce concrete violations across all three rule categories
    writeFileSync(
      join(tempRoot, "src", "shared", "api.js"),
      [
        "const x = legacy_term;",
        "const url = '/api/v0/orders';",
        "const env = process.env.OLD_ENV_FLAG;",
        "const brand = 'SampleBrand';",
      ].join("\n"),
      "utf8",
    );
    writeFileSync(
      join(tempRoot, "clients", "ios", "screens", "CheckoutView.swift"),
      "// missing on android\n",
      "utf8",
    );

    const dirtyAudit = runNamingAudit({ cwd: tempRoot });
    assert.equal(dirtyAudit.ok, false);
    assert.equal(dirtyAudit.ciGateConfigured, true);
    assert.equal(dirtyAudit.violationCount, 5);
    assert.ok(
      dirtyAudit.findings.some(
        (f) =>
          f.file === "src/shared/api.js" &&
          f.line === 1 &&
          f.category === "bannedTerms" &&
          f.ruleId === "legacy-term" &&
          f.replacement === "canonical_term",
      ),
    );
    assert.ok(
      dirtyAudit.findings.some(
        (f) => f.file === "src/shared/api.js" && f.line === 2 && f.ruleId === "legacy-route-regex",
      ),
    );
    assert.ok(
      dirtyAudit.findings.some(
        (f) => f.file === "src/shared/api.js" && f.line === 3 && f.ruleId === "old-flag",
      ),
    );
    assert.ok(
      dirtyAudit.findings.some(
        (f) =>
          f.file === "src/shared/api.js" &&
          f.line === 4 &&
          f.category === "brandGuard" &&
          f.matched === "SampleBrand" &&
          f.replacement === "config.brandName",
      ),
    );
    assert.ok(
      dirtyAudit.findings.some(
        (f) =>
          f.category === "parityRules" &&
          f.file === "clients/android/screens" &&
          f.matched === "checkout",
      ),
    );
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test("naming-audit config resolution, fail-closed guards, .gitignore handling, and CLI exit codes", () => {
  const tempRoot = realpathSync.native(mkdtempSync(join(tmpdir(), "repo-maintain-naming-cli-")));
  try {
    // 1. Unconfigured repo passes by default, fails closed with --require-config
    const unconfigured = runNamingAudit({ cwd: tempRoot });
    assert.equal(unconfigured.ok, true);
    assert.equal(unconfigured.configured, false);

    const requiredMissing = runCli(["naming-audit", "--cwd", tempRoot, "--require-config"]);
    assert.equal(requiredMissing.ok, false);
    assert.match(requiredMissing.error, /--require-config/);

    const procMissing = spawnSync(
      process.execPath,
      [SCRIPT_PATH, "naming-audit", "--cwd", tempRoot, "--require-config"],
      { encoding: "utf8" },
    );
    assert.equal(procMissing.status, 1);

    // 2. Standalone .github/naming-hygiene.json + git repo honoring .gitignore
    execFileSync("git", ["init", "-q"], { cwd: tempRoot });
    mkdirSync(join(tempRoot, ".github"), { recursive: true });
    mkdirSync(join(tempRoot, "ignored-dir"), { recursive: true });
    writeFileSync(join(tempRoot, ".gitignore"), "ignored-dir/\n", "utf8");
    writeFileSync(join(tempRoot, "ignored-dir", "temp.txt"), "legacy_term\n", "utf8");
    writeFileSync(
      join(tempRoot, ".github", "naming-hygiene.json"),
      JSON.stringify({
        bannedTerms: [{ id: "no-legacy", pattern: "legacy_term", replacement: "canonical_term" }],
      }),
      "utf8",
    );
    writeFileSync(join(tempRoot, "app.js"), "export const name = 'canonical_term';\n", "utf8");
    execFileSync("git", ["add", ".gitignore", ".github/naming-hygiene.json", "app.js"], {
      cwd: tempRoot,
    });

    const resolvedStandalone = resolveNamingHygieneConfig({ cwd: tempRoot });
    assert.equal(resolvedStandalone.configured, true);
    assert.match(resolvedStandalone.configSource, /naming-hygiene\.json$/);

    const procPass = spawnSync(
      process.execPath,
      [SCRIPT_PATH, "naming-audit", "--cwd", tempRoot, "--require-config"],
      { encoding: "utf8" },
    );
    assert.equal(procPass.status, 0, procPass.stderr || procPass.stdout);
    assert.equal(JSON.parse(procPass.stdout).ok, true);

    // Introduce violation and verify non-zero CLI exit code
    writeFileSync(join(tempRoot, "app.js"), "export const name = 'legacy_term';\n", "utf8");
    const procFail = spawnSync(
      process.execPath,
      [SCRIPT_PATH, "naming-audit", "--cwd", tempRoot],
      { encoding: "utf8" },
    );
    assert.equal(procFail.status, 1);
    const parsedFail = JSON.parse(procFail.stdout);
    assert.equal(parsedFail.ok, false);
    assert.equal(parsedFail.violationCount, 1);

    // 3. Unsafe regex patterns and invalid explicit --policy fail closed
    for (const unsafePattern of [
      "(a+)+$",
      "((a+))+b",
      "a+a+b",
      "a+\\x61+b",
      "a+\\u0061+b",
      ".*_.*b",
      "\\w+\\w+b",
      "(a|aa)+",
      "(foo)\\1",
      "(?=a+)b",
    ]) {
      const badPolicy = join(tempRoot, "bad-policy.json");
      writeFileSync(
        badPolicy,
        JSON.stringify({ bannedTerms: [{ pattern: unsafePattern, regex: true }] }),
        "utf8",
      );
      const badRes = runNamingAudit({ cwd: tempRoot, policyPath: badPolicy });
      assert.equal(badRes.ok, false, `expected ${unsafePattern} to fail closed`);
      assert.match(badRes.error, /Unsafe/);
    }

    const missingExplicit = runNamingAudit({ cwd: tempRoot, policyPath: "nope.json" });
    assert.equal(missingExplicit.ok, false);
    assert.match(missingExplicit.error, /Explicit policy file not found/);
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test("naming-audit covers matchPaths, brandGuard array form, missing parity directories, fallback .gitignore, and invalid schemas", () => {
  const tempRoot = realpathSync.native(mkdtempSync(join(tmpdir(), "repo-maintain-naming-edge-")));
  try {
    mkdirSync(join(tempRoot, ".github"), { recursive: true });
    mkdirSync(join(tempRoot, "ignored_cache"), { recursive: true });
    mkdirSync(join(tempRoot, "src"), { recursive: true });
    writeFileSync(join(tempRoot, ".gitignore"), "# comment\nignored_cache/\n*.tmp\n", "utf8");
    writeFileSync(join(tempRoot, "ignored_cache", "skip.js"), "legacy_path SampleBrand\n", "utf8");
    writeFileSync(join(tempRoot, "src", "scratch.tmp"), "legacy_path\n", "utf8");
    writeFileSync(join(tempRoot, "src", "legacy_path_helper.js"), "export const ok = true;\n", "utf8");
    writeFileSync(join(tempRoot, "src", "ui.js"), "export const title = 'SampleBrand';\n", "utf8");

    writeFileSync(
      join(tempRoot, ".github", "naming-hygiene.json"),
      JSON.stringify({
        bannedTerms: [
          {
            id: "path-check",
            pattern: "legacy_path",
            matchPaths: true,
            replacement: "canonical_path",
          },
        ],
        brandGuard: [
          {
            id: "brand-array-rule",
            brand: "SampleBrand",
            allowedPaths: ["config/**"],
            replacement: "config.brandName",
          },
        ],
        parityRules: [
          {
            id: "missing-peer-dir",
            directories: ["clients/ios", "clients/android"],
          },
        ],
      }),
      "utf8",
    );

    const res = runNamingAudit({ cwd: tempRoot });
    assert.equal(res.ok, false);
    assert.ok(
      res.findings.some(
        (f) => f.category === "bannedTerms" && f.file === "src/legacy_path_helper.js" && f.line === 0,
      ),
    );
    assert.ok(
      res.findings.some(
        (f) => f.category === "brandGuard" && f.file === "src/ui.js" && f.ruleId === "brand-array-rule",
      ),
    );
    assert.equal(
      res.findings.filter((f) => f.category === "parityRules").length,
      2,
      "both missing parity directories should be reported",
    );
    assert.ok(
      !res.findings.some((f) => f.file.startsWith("ignored_cache") || f.file.endsWith(".tmp")),
      "non-git fallback walker must honor .gitignore entries",
    );

    // Invalid config schemas (including empty, checkCommand-only, or unrecognized keys) fail closed
    for (const invalidConfig of [
      {},
      { checkCommand: "node scripts/check-naming.mjs" },
      { banned_terms: ["legacy"] },
      { bannedTerms: "not-an-array" },
      { legacyTerms: 123 },
      { parityRules: [{ directories: ["only-one"] }] },
      { parityRules: [{ directories: ["../escape", "src"] }] },
      { brandGuard: [{ patterns: [] }] },
      { bannedTerms: ["x"], baseline: "not-an-array" },
      { bannedTerms: ["x"], baseline: [{ file: "a.js", ruleId: "r", count: 0 }] },
    ]) {
      const p = join(tempRoot, "invalid.json");
      writeFileSync(p, JSON.stringify(invalidConfig), "utf8");
      const bad = runNamingAudit({ cwd: tempRoot, policyPath: p });
      assert.equal(bad.ok, false);
      assert.ok(bad.error, "invalid config must report an error");
    }
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test("naming-audit unwraps wrapped standalone config, enforces regex wholeWord, scans long lines, supports baselines, validates CI gates, and parses strict booleans", () => {
  const tempRoot = realpathSync.native(mkdtempSync(join(tmpdir(), "repo-maintain-naming-hardening-")));
  try {
    // --require-config=false parses as boolean false, invalid value throws
    const falseFlag = runCli(["naming-audit", "--cwd", tempRoot, "--require-config=false"]);
    assert.equal(falseFlag.ok, true);
    assert.equal(falseFlag.configured, false);
    assert.throws(
      () => runCli(["naming-audit", "--cwd", tempRoot, "--require-config=invalid"]),
      /Invalid boolean value/,
    );

    mkdirSync(join(tempRoot, ".github", "workflows"), { recursive: true });
    mkdirSync(join(tempRoot, "src", "sub"), { recursive: true });
    mkdirSync(join(tempRoot, "cache"), { recursive: true });

    // Wrapped standalone .github/naming-hygiene.json with regex+wholeWord, linear multi-quantifier regex, and baseline
    writeFileSync(
      join(tempRoot, ".github", "naming-hygiene.json"),
      JSON.stringify({
        namingHygiene: {
          bannedTerms: [
            {
              id: "regex-word",
              pattern: "old_(?:foo|bar)",
              regex: true,
              wholeWord: true,
              replacement: "new_item",
            },
            {
              id: "disjoint-quant",
              pattern: "old_[a-z]+_v[0-9]+",
              regex: true,
              replacement: "canonical_v2",
            },
            {
              id: "long-line-term",
              pattern: "hidden_legacy_token",
              replacement: "canonical_token",
            },
          ],
          baseline: [
            {
              file: "src/deferred.js",
              ruleId: "regex-word",
              matched: "old_foo",
              issue: "#42",
              reason: "Tracked Level 3 migration",
            },
          ],
        },
      }),
      "utf8",
    );

    // Fallback .gitignore: bare dir pattern, negation, dir-only rule, nested .gitignore
    writeFileSync(join(tempRoot, ".gitignore"), "cache\n*.tmp\n!keep.tmp\nbuild/\n", "utf8");
    writeFileSync(join(tempRoot, "src", "sub", ".gitignore"), "nested-skip.js\n", "utf8");
    writeFileSync(join(tempRoot, "cache", "skip.js"), "old_foo\n", "utf8");
    writeFileSync(join(tempRoot, "drop.tmp"), "old_foo\n", "utf8");
    writeFileSync(join(tempRoot, "keep.tmp"), "export const v = old_bar;\n", "utf8");
    writeFileSync(join(tempRoot, "src", "build"), "export const hit = old_alpha_v1;\n", "utf8");
    writeFileSync(join(tempRoot, "src", "sub", "nested-skip.js"), "old_foo\n", "utf8");

    // Baselined deferred Level 3 finding + non-matching partial identifier for wholeWord regex
    writeFileSync(
      join(tempRoot, "src", "deferred.js"),
      "const a = old_foo; const ok1 = my_old_foo; const ok2 = old_foobar;\n",
      "utf8",
    );
    // 20,000-char line containing a banned term must still be caught
    writeFileSync(
      join(tempRoot, "src", "minified.js"),
      `${"x".repeat(15000)} hidden_legacy_token ${"y".repeat(5000)}\n`,
      "utf8",
    );

    // Negative CI workflow cases must all return ciGateConfigured: false
    const wfPath = join(tempRoot, ".github", "workflows", "ci.yml");
    for (const nonGateYaml of [
      "on: pull_request\njobs:\n  lint:\n    steps:\n      - run: echo ok # naming-audit\n",
      "on: push\njobs:\n  lint:\n    steps:\n      - run: node scripts/repo-maintain.mjs naming-audit --require-config\n",
      "on: pull_request\njobs:\n  lint:\n    steps:\n      - continue-on-error: true\n        run: node scripts/repo-maintain.mjs naming-audit --require-config\n",
      "on: pull_request\njobs:\n  lint:\n    steps:\n      - run: node scripts/repo-maintain.mjs naming-audit || true\n",
      "on: pull_request\njobs:\n  lint:\n    steps:\n      - run: node scripts/repo-maintain.mjs naming-audit || :\n",
      "on: pull_request\njobs:\n  lint:\n    continue-on-error: true\n    steps:\n      - run: node scripts/repo-maintain.mjs naming-audit --require-config\n",
      "on: pull_request\njobs:\n  lint:\n    steps:\n      - run: node scripts/repo-maintain.mjs naming-audit --require-config\n    continue-on-error: true\n",
      "on: pull_request\njobs:\n  lint:\n    if: false\n    steps:\n      - run: node scripts/repo-maintain.mjs naming-audit --require-config\n",
      "on: pull_request\njobs:\n  lint:\n    steps:\n      - run: node scripts/repo-maintain.mjs naming-audit --require-config\n    if: false\n",
      "on: pull_request\njobs:\n  lint:\n    steps:\n      - if: ${{ false }}\n        run: node scripts/repo-maintain.mjs naming-audit --require-config\n",
      "on: pull_request\njobs:\n  lint:\n    steps:\n      - run: echo naming-audit\n",
      "on: [push, pull_request]\njobs:\n  lint:\n    if: github.event_name == 'push'\n    steps:\n      - run: node scripts/repo-maintain.mjs naming-audit --require-config\n",
      "on: [push, pull_request]\njobs:\n  lint:\n    steps:\n      - if: github.event_name == 'push'\n        run: node scripts/repo-maintain.mjs naming-audit --require-config\n",
      "on: pull_request\njobs:\n  lint:\n    steps:\n      - run: node scripts/report.mjs --output naming-audit.json\n",
      "on: pull_request\njobs:\n  lint:\n    steps:\n      - run: |\n          node --version # naming-audit\n",
      "on: pull_request\njobs:\n  lint:\n    steps:\n      - run: node scripts/repo-maintain.mjs naming-audit\n",
      "on: pull_request\njobs:\n  lint:\n    steps:\n      - run: node scripts/repo-maintain.mjs naming-audit --require-config=false\n",
      "on: pull_request\njobs:\n  lint:\n    steps:\n      - run: |\n          node scripts/repo-maintain.mjs naming-audit --require-config ||\n            true\n",
      "on: pull_request\njobs:\n  lint:\n    steps:\n      - run: >\n          node scripts/repo-maintain.mjs naming-audit --require-config\n          || true\n",
      "on: pull_request\njobs:\n  lint:\n    steps:\n      - run: false && node scripts/repo-maintain.mjs naming-audit --require-config\n",
      "on: pull_request\njobs:\n  lint:\n    steps:\n      - run: node scripts/repo-maintain.mjs naming-audit --require-config | true\n",
      "on: pull_request\njobs:\n  lint:\n    if: github.event_name == 'merge_group'\n    steps:\n      - run: node scripts/repo-maintain.mjs naming-audit --require-config\n",
      "on:\n  workflow_dispatch:\n    inputs:\n      pull_request:\n        type: string\njobs:\n  lint:\n    steps:\n      - run: node scripts/repo-maintain.mjs naming-audit --require-config\n",
      "on: pull_request\njobs:\n  lint:\n    steps:\n      - run: |\n          if false; then\n            node scripts/repo-maintain.mjs naming-audit --require-config\n          fi\n",
      "on: pull_request\njobs:\n  lint:\n    continue-on-error: ${{ true }}\n    steps:\n      - run: node scripts/repo-maintain.mjs naming-audit --require-config\n",
      "on: pull_request\njobs:\n  lint:\n    steps:\n      - continue-on-error: ${{ true }}\n        run: node scripts/repo-maintain.mjs naming-audit --require-config\n",
      "on: {workflow_dispatch: {inputs: {pull_request: {type: string}}}}\njobs:\n  lint:\n    steps:\n      - run: node scripts/repo-maintain.mjs naming-audit --require-config\n",
      "on: pull_request\njobs:\n  lint:\n    steps:\n      - run: |\n          set +o errexit\n          node scripts/repo-maintain.mjs naming-audit --require-config\n          true\n",
      "on: pull_request\njobs:\n  lint:\n    steps:\n      - run: |\n          check() (\n            node scripts/repo-maintain.mjs naming-audit --require-config\n          )\n",
    ]) {
      writeFileSync(wfPath, nonGateYaml, "utf8");
      assert.equal(detectNamingCiGate(tempRoot), false, `should reject non-gate workflow:\n${nonGateYaml}`);
    }

    // PR-scoped condition, explicit --policy, and configured checkCommand are accepted
    writeFileSync(
      wfPath,
      [
        "on: [push, pull_request]",
        "jobs:",
        "  lint:",
        "    if: github.event_name == 'pull_request'",
        "    steps:",
        "      - run: node scripts/repo-maintain.mjs naming-audit --policy .github/naming-hygiene.json",
      ].join("\n") + "\n",
      "utf8",
    );
    assert.equal(detectNamingCiGate(tempRoot), true);

    writeFileSync(
      wfPath,
      "on: pull_request\njobs:\n  lint:\n    steps:\n      - run: node scripts/check-naming.mjs\n",
      "utf8",
    );
    assert.equal(detectNamingCiGate(tempRoot, "node scripts/check-naming.mjs"), true);
    assert.equal(detectNamingCiGate(tempRoot, "node scripts/other.mjs"), false);

    // Real block-style pull_request workflow with multi-line run step returns true
    writeFileSync(
      wfPath,
      [
        "on:",
        "  pull_request:",
        "    branches: [main]",
        "jobs:",
        "  lint:",
        "    steps:",
        "      - name: Naming hygiene",
        "        run: |",
        "          node scripts/repo-maintain.mjs naming-audit --require-config",
      ].join("\n") + "\n",
      "utf8",
    );
    assert.equal(detectNamingCiGate(tempRoot), true);

    const audit = runNamingAudit({ cwd: tempRoot, requireConfig: true });
    assert.equal(audit.ok, false);
    assert.equal(audit.baselinedCount, 1);
    assert.equal(audit.violationCount, 3);
    assert.ok(audit.findings.some((f) => f.file === "keep.tmp" && f.ruleId === "regex-word"));
    assert.ok(audit.findings.some((f) => f.file === "src/build" && f.ruleId === "disjoint-quant"));
    assert.ok(audit.findings.some((f) => f.file === "src/minified.js" && f.ruleId === "long-line-term"));
    assert.ok(!audit.findings.some((f) => f.file === "src/deferred.js"), "baselined entry should not fail");
    assert.ok(!audit.findings.some((f) => f.file.startsWith("cache/") || f.file === "drop.tmp" || f.file.endsWith("nested-skip.js")));

    // Clearing the 3 active violations leaves only the baselined Level 3 item -> passes with ok: true
    rmSync(join(tempRoot, "keep.tmp"));
    rmSync(join(tempRoot, "src", "build"));
    rmSync(join(tempRoot, "src", "minified.js"));
    const cleanWithBaseline = runNamingAudit({ cwd: tempRoot, requireConfig: true });
    assert.equal(cleanWithBaseline.ok, true);
    assert.equal(cleanWithBaseline.violationCount, 0);
    assert.equal(cleanWithBaseline.baselinedCount, 1);

    // Adding a second occurrence in the same baselined file (same line OR second line, count: 1) must fail
    writeFileSync(
      join(tempRoot, "src", "deferred.js"),
      "const a = old_foo; const b = old_foo;\n",
      "utf8",
    );
    const driftSameLine = runNamingAudit({ cwd: tempRoot, requireConfig: true });
    assert.equal(driftSameLine.ok, false);
    assert.equal(driftSameLine.baselinedCount, 1);
    assert.equal(driftSameLine.violationCount, 1);
    assert.equal(driftSameLine.findings[0].line, 1);

    // High baseline count (> 500 cap) still catches occurrence count+1 without silent truncation,
    // Unicode length-changing lowercase (U+0130) preserves whole-word literal offsets, and
    // wildcard-heavy exclude globs run in linear time without backtracking
    const multiRoot = realpathSync.native(mkdtempSync(join(tmpdir(), "repo-maintain-multi-edge-")));
    try {
      mkdirSync(join(multiRoot, ".github"), { recursive: true });
      mkdirSync(join(multiRoot, "config", "nested"), { recursive: true });
      writeFileSync(
        join(multiRoot, ".github", "naming-hygiene.json"),
        JSON.stringify({
          excludePaths: ["*a*a*a*a*a*a*a*a*a*a*a*b", "**/exempt.js"],
          bannedTerms: [
            { id: "many-re", pattern: "old_tok", regex: true },
            { id: "uni-lit", pattern: "legacy_word", wholeWord: true },
          ],
          brandGuard: [
            {
              id: "brand-globstar",
              pattern: "SampleBrand",
              allowedPaths: ["config/**/brand.js"],
            },
          ],
          baseline: [{ file: "bulk.txt", ruleId: "many-re", count: 550 }],
        }),
        "utf8",
      );
      writeFileSync(join(multiRoot, "bulk.txt"), `${Array(551).fill("old_tok").join(" ")}\n`, "utf8");
      writeFileSync(join(multiRoot, "unicode.txt"), "\u0130stanbul legacy_word ok\n", "utf8");
      writeFileSync(join(multiRoot, `${"a".repeat(32)}c.txt`), "ok\n", "utf8");
      // **/ must only match at start or after '/', never mid-filename
      writeFileSync(join(multiRoot, "config", "brand.js"), "SampleBrand\n", "utf8");
      writeFileSync(join(multiRoot, "config", "nested", "brand.js"), "SampleBrand\n", "utf8");
      writeFileSync(join(multiRoot, "config", "otherbrand.js"), "SampleBrand\n", "utf8");
      writeFileSync(join(multiRoot, "exempt.js"), "legacy_word\n", "utf8");
      writeFileSync(join(multiRoot, "notexempt.js"), "legacy_word\n", "utf8");
      const multiRes = runNamingAudit({ cwd: multiRoot, requireConfig: true });
      assert.equal(multiRes.ok, false);
      assert.equal(multiRes.baselinedCount, 550);
      assert.ok(multiRes.findings.some((f) => f.file === "bulk.txt" && f.ruleId === "many-re"));
      assert.ok(multiRes.findings.some((f) => f.file === "unicode.txt" && f.ruleId === "uni-lit"));
      assert.ok(
        multiRes.findings.some((f) => f.file === "config/otherbrand.js" && f.ruleId === "brand-globstar"),
        "config/**/brand.js must not allowlist config/otherbrand.js",
      );
      assert.ok(
        !multiRes.findings.some((f) => f.file === "config/brand.js" || f.file === "config/nested/brand.js"),
        "config/**/brand.js must allowlist exact 0- and multi-segment matches",
      );
      assert.ok(
        multiRes.findings.some((f) => f.file === "notexempt.js" && f.ruleId === "uni-lit"),
        "**/exempt.js must not exclude notexempt.js",
      );
      assert.ok(
        !multiRes.findings.some((f) => f.file === "exempt.js"),
        "**/exempt.js must exclude root exempt.js",
      );
    } finally {
      rmSync(multiRoot, { recursive: true, force: true });
    }

    // Bracket globs in fallback .gitignore (e.g. gen-[0-9].js and [!a]*.bak)
    writeFileSync(join(tempRoot, ".gitignore"), "gen-[0-9].js\n[!k]*.bak\n", "utf8");
    writeFileSync(join(tempRoot, "gen-3.js"), "old_bar\n", "utf8");
    writeFileSync(join(tempRoot, "z.bak"), "old_bar\n", "utf8");
    writeFileSync(join(tempRoot, "k.bak"), "old_bar\n", "utf8");
    const bracketRes = runNamingAudit({ cwd: tempRoot, requireConfig: true });
    assert.ok(!bracketRes.findings.some((f) => f.file === "gen-3.js" || f.file === "z.bak"));
    assert.ok(bracketRes.findings.some((f) => f.file === "k.bak"));

    // Broken .git marker must fail closed instead of silently falling back to non-git walk
    const brokenGitRoot = realpathSync.native(mkdtempSync(join(tmpdir(), "repo-maintain-broken-git-")));
    try {
      mkdirSync(join(brokenGitRoot, ".github"), { recursive: true });
      writeFileSync(join(brokenGitRoot, ".git"), "gitdir: /nonexistent/broken/gitdir\n", "utf8");
      writeFileSync(
        join(brokenGitRoot, ".github", "naming-hygiene.json"),
        JSON.stringify({ bannedTerms: ["legacy_term"] }),
        "utf8",
      );
      const brokenRes = runNamingAudit({ cwd: brokenGitRoot });
      assert.equal(brokenRes.ok, false);
      assert.match(brokenRes.error, /Failed to discover repository files/);
    } finally {
      rmSync(brokenGitRoot, { recursive: true, force: true });
    }

    // Quadratic regex against a huge single-line file fails closed via bounded timeout
    const timeoutRoot = realpathSync.native(mkdtempSync(join(tmpdir(), "repo-maintain-regex-timeout-")));
    try {
      mkdirSync(join(timeoutRoot, ".github"), { recursive: true });
      writeFileSync(
        join(timeoutRoot, ".github", "naming-hygiene.json"),
        JSON.stringify({ bannedTerms: [{ id: "quad-re", pattern: "a+b", regex: true }] }),
        "utf8",
      );
      writeFileSync(join(timeoutRoot, "big.txt"), `${"a".repeat(1500000)}\n`, "utf8");
      const timeoutRes = runNamingAudit({ cwd: timeoutRoot });
      assert.equal(timeoutRes.ok, false);
      assert.match(timeoutRes.error, /timed out/);
    } finally {
      rmSync(timeoutRoot, { recursive: true, force: true });
    }

    // Adjacent fixed-width regex repetitions, Unicode case-insensitive literals, and nested parity directory casing
    const extraRoot = realpathSync.native(mkdtempSync(join(tmpdir(), "repo-maintain-review-fixes-")));
    try {
      mkdirSync(join(extraRoot, ".github"), { recursive: true });
      mkdirSync(join(extraRoot, "ios", "Auth"), { recursive: true });
      mkdirSync(join(extraRoot, "android", "auth"), { recursive: true });
      writeFileSync(
        join(extraRoot, ".github", "naming-hygiene.json"),
        JSON.stringify({
          bannedTerms: [
            { id: "fixed-width-re", pattern: "OLD_[A-Z]{2}[0-9]{4}", regex: true },
            { id: "greek-lit", pattern: "\u03bf\u03c3" },
          ],
          parityRules: [
            {
              id: "nested-case-parity",
              directories: ["ios", "android"],
              stripExtensions: true,
              caseInsensitive: true,
            },
          ],
        }),
        "utf8",
      );
      writeFileSync(join(extraRoot, "codes.txt"), "const code = 'OLD_AB1234';\n", "utf8");
      writeFileSync(join(extraRoot, "greek.txt"), "\u039f\u03a3\n", "utf8");
      writeFileSync(join(extraRoot, "ios", "Auth", "Login.swift"), "// ok\n", "utf8");
      writeFileSync(join(extraRoot, "android", "auth", "Login.kt"), "// ok\n", "utf8");

      const extraRes = runNamingAudit({ cwd: extraRoot, requireConfig: true });
      assert.equal(extraRes.ok, false);
      assert.equal(extraRes.error, undefined);
      assert.ok(
        extraRes.findings.some((f) => f.file === "codes.txt" && f.ruleId === "fixed-width-re"),
        "adjacent fixed-width regex repetitions must be allowed and matched",
      );
      assert.ok(
        extraRes.findings.some((f) => f.file === "greek.txt" && f.ruleId === "greek-lit"),
        "non-ASCII case-insensitive literal must match regardless of surrounding text",
      );
      assert.equal(
        extraRes.findings.filter((f) => f.category === "parityRules").length,
        0,
        "caseInsensitive parity rules must normalize nested directory casing",
      );
    } finally {
      rmSync(extraRoot, { recursive: true, force: true });
    }
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

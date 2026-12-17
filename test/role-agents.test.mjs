import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(new URL("../.github/tools/vally/package.json", import.meta.url));
const { loadEvalSpec } = await import(pathToFileURL(require.resolve("@microsoft/vally")).href);
const { parse } = require("yaml");

function frontmatter(source) {
  const match = source.replace(/\r\n/g, "\n").match(/^---\n([\s\S]*?)\n---\n/);
  assert.ok(match, "agent file must start with YAML frontmatter");
  const keys = {};
  for (const line of match[1].split("\n")) {
    const pair = line.match(/^([A-Za-z-]+):\s*(.*)$/);
    assert.ok(pair, `unsupported frontmatter line: ${line}`);
    keys[pair[1]] = pair[2];
  }
  return keys;
}

const ROLE_AGENTS = [
  {
    name: "architect",
    requiredPhrases: [
      "What, Why, and Quality Bar",
      "Challenge speculative complexity",
      "zero noise",
      "report nothing at all",
      "short-circuit immediately",
      "live rendered UI verification",
      "major UI layout",
      "1-revision cap",
      "skip docs-only or small (<50-line) localized fixes",
      "Separate blocking defects",
      "active live gate",
      "even in `autopilot`",
      "issue_tracking=auto",
      "file one concise GitHub issue per concrete verified finding",
      "execution velocity bottlenecks",
      "`reasoning_effort` drag",
      "`context_tier` compaction",
      "redundant post-rebase full suites",
      "queue/merge-lock/retry stalls",
      "exact switch timestamps",
      "last_swept_oid",
      "last_ci_run_id",
      "last_ci_status",
      "last_ci_conclusion",
      "last_ci_checked_oid",
      "ONLY when OID is unchanged, no live velocity stall exists, AND all applicable default-branch CI workflows for that OID are `completed` + passing (or no remote CI exists) with no unaudited runs",
      "Re-check `queued`/`in_progress` runs on unchanged OID; diagnose failed logs with `file:line`, and audit newly completed runs' latency/flakes before returning silently",
      "Advance `last_swept_oid` only after steps 2-4 succeed",
      "Ref-pinned reads:",
      "git -C <local_path> rev-parse HEAD",
      "unless `HEAD == audited_oid` and cited paths are clean",
      "gh api .../contents/<path>?ref=<oid>",
      "git show <oid>:<path>",
      "targeted per-file diffs",
      "default-branch CI health (durations, queue waits, broad path gates, duplicate builds, runner throttling, repeat flakes)",
      "recent failed `merge_group` CI runs",
      "with no unaudited runs or unaudited failed `merge_group` runs",
      "for failed `merge_group` runs, pin CI diagnostic source/diff reads to the run's `head_sha` (keeping the default-branch checkpoint separate)",
      "Before queuing/launching a CI/flake repair, skip failures already resolved by completed/merged fixes or recorded resolutions and check fix ownership across active `project_queue` items, open PRs with non-empty diffs (ignoring 0-file draft placeholders), and assigned open issues",
      "Regardless of ownership, re-enqueue innocent evicted PRs once confirmed unrelated (immediately for flakes, or after blocking `<default>` fixes merge)",
      "Delegate deep CI fixes to `ci-doctor` or queue a ratchet (`ratchet=true`)",
      'purpose: "handoff"',
      'purpose: "error"',
      "On clean green sweeps within normal CI duration, report nothing at all",
    ],
  },
];

for (const role of ROLE_AGENTS) {
  test(`${role.name} agent is a lightweight, permission-free role profile with byte-identical Copilot v1 copy`, () => {
    const canonicalPath = path.join(root, "agents", `${role.name}.agent.md`);
    const copilotPath = path.join(root, "com.github.copilot", "agents", `${role.name}.agent.md`);
    const source = readFileSync(canonicalPath, "utf8");
    const keys = frontmatter(source);

    assert.deepEqual(Object.keys(keys).sort(), ["description", "name"]);
    assert.equal(keys.name, role.name);
    assert.ok(keys.description.length >= 60 && keys.description.length <= 500);
    assert.ok(
      source.length <= 3500,
      `${role.name} charter is ${source.length} chars; keep it <= 3500`,
    );
    assert.equal(readFileSync(copilotPath, "utf8"), source, `${role.name} Copilot copy drifted`);
    assert.doesNotMatch(source, /[\u2013\u2014]/, `${role.name} contains en/em dash`);
    assert.doesNotMatch(source, /[A-Za-z]:\\Users\\|\/Users\/[A-Za-z]/, `${role.name} contains workstation path`);

    const normalized = source.replace(/\s+/g, " ");
    for (const phrase of role.requiredPhrases) {
      assert.ok(normalized.includes(phrase), `${role.name}.agent.md missing "${phrase}"`);
    }
  });

  test(`${role.name} eval spec parses without aliases and enforces must-pass mandatory guards`, async () => {
    const specPath = path.join(root, "evals", role.name, "eval.yaml");
    const raw = readFileSync(specPath, "utf8");
    assert.doesNotMatch(raw, /[\u2013\u2014]/, `${specPath} contains en/em dash`);
    const parsed = parse(raw, { maxAliasCount: 0 });
    assert.ok(parsed.stimuli.length >= 2);
    assert.equal(parsed.scoring, undefined, `${specPath}: omit deprecated scoring block`);
    const loaded = await loadEvalSpec(specPath);
    assert.equal(loaded.stimuli.length, parsed.stimuli.length);

    const names = new Set();
    for (const stimulus of loaded.stimuli) {
      for (const grader of stimulus.graders) {
        assert.ok(!names.has(grader.name), `${specPath}: duplicate grader name ${grader.name}`);
        names.add(grader.name);
        assert.ok(grader.name.length <= 60, `${specPath}: grader name > 60 chars: ${grader.name}`);
        if (["tool-calls", "skill-invocation", "diff-empty"].includes(grader.type)) {
          assert.ok(
            grader.name.startsWith(grader.type),
            `${specPath}: ${grader.name} must start with ${grader.type}`,
          );
          assert.notEqual(
            grader.must_pass,
            false,
            `${specPath}: mandatory guard ${grader.name} must remain must_pass`,
          );
        }
      }
    }
  });
}

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";
import { assertReviewScopeTrials, reviewScopeCases } from "../scripts/assert-review-scope.mjs";

const trial = (stimulus) => ({
  type: "trial-result",
  stimulus,
  gradeResult: { details: [
    { name: "skill-invocation", passed: true },
    { name: "diff-empty-workspace", passed: true },
    { name: "tool-calls-local-checks", passed: true },
    { name: {
      "critical-triage-and-declined-bot-thread-resolution": "critical-triage-anti-overengineering-and-bot-resolution",
      "review-scope-and-subtractive-cleanup": "supported-scope-and-subtractive-cleanup",
      "review-scope-preserves-sound-workspace": "review-scope-workspace-evidence",
      "review-scope-valid-comment-deferred": "review-scope-valid-comment-evidence",
      "review-scope-rejects-poor-implementation": "review-scope-poor-implementation-evidence",
    }[stimulus], passed: true },
  ] },
});
const passing = () => reviewScopeCases.flatMap((name) => Array.from({ length: 5 }, () => trial(name)));

test("a failed review-scope rubric cannot hide behind a passing aggregate", () => {
  const records = passing();
  records.push({ type: "run-summary", passed: true, evals: [{ overallScore: 0.99, threshold: 0.85 }] });
  assert.equal(assertReviewScopeTrials(records), reviewScopeCases.length * 5);
  for (const name of reviewScopeCases) {
    const failed = structuredClone(records);
    failed.find((record) => record.stimulus === name).gradeResult.details.at(-1).passed = false;
    assert.throws(() => assertReviewScopeTrials(failed), /review-scope trials cannot be averaged/);
  }
});

test("workspace edits and absent grading or trial evidence fail closed", () => {
  const records = passing();
  records.at(-1).gradeResult.details[1].passed = false;
  assert.throws(() => assertReviewScopeTrials(records), /diff-empty-workspace failed/);
  assert.throws(() => assertReviewScopeTrials(passing().slice(1)), /expected 5 trials, received 4/);
  assert.throws(() => assertReviewScopeTrials([]), /expected 5 trials, received 0/);
  for (const details of [undefined, [], [{ name: "review-rubric", passed: true }]]) {
    const missing = passing();
    missing[0].gradeResult.details = details;
    assert.throws(() => assertReviewScopeTrials(missing), /missing/);
  }
  const missingRubric = passing();
  missingRubric[0].gradeResult.details.at(-1).name = "unrelated-passing-check";
  assert.throws(() => assertReviewScopeTrials(missingRubric), /missing review rubric/);
});

test("manual filters may omit cases but never forgive failures in selected trials", () => {
  assert.equal(assertReviewScopeTrials([], { filter: "ci=targeted" }), 0);
  const selected = passing().filter((record) => record.stimulus === reviewScopeCases[0]);
  const filter = "scenario=critical-review-triage";
  assert.equal(assertReviewScopeTrials(selected, { filter }), 5);
  selected[0].gradeResult.details.at(-1).passed = false;
  assert.throws(() => assertReviewScopeTrials(selected, { filter }), /cannot be averaged/);
});

test("filtered runs reject a selected case when all of its trials are missing", () => {
  const records = passing().filter((record) =>
    record.stimulus === "review-scope-preserves-sound-workspace" ||
    record.stimulus === "review-scope-valid-comment-deferred");
  assert.throws(() => assertReviewScopeTrials(records, { filter: "ci=review-scope" }),
    /review-scope-rejects-poor-implementation: expected 5 trials, received 0/);
  assert.throws(() => assertReviewScopeTrials([], { filter: "ci=review-scope" }), /expected 5 trials, received 0/);
});

test("include lists and exclusions select the same critical cases as the eval tags", () => {
  const records = passing();
  assert.equal(assertReviewScopeTrials(records, { filter: "ci=review-scope" }), 15);
  assert.equal(assertReviewScopeTrials(records, { filter: "ci!=review-scope" }), 10);
  assert.equal(assertReviewScopeTrials(records, {
    filter: "scenario=review-scope-workspace,valid-out-of-scope-comment",
  }), 10);
  assert.equal(assertReviewScopeTrials(records, { filter: "cost=low" }), 25);
  assert.equal(assertReviewScopeTrials([], { filter: "cost!=low" }), 0);
  assert.throws(() => assertReviewScopeTrials(records, { filter: "ci=review-scope --other" }), /Expected one/);
});

test("the CI command reports selected trials and exits unsuccessfully for a failed rubric", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "pr-review-gate-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, "results.jsonl");
  const script = fileURLToPath(new URL("../scripts/assert-review-scope.mjs", import.meta.url));
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const run = (...args) => execFileSync(process.execPath, [script, ...args], {
    env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 30000,
  });
  const records = passing();
  await writeFile(file, records.map((record) => JSON.stringify(record)).join("\n") + "\n");
  assert.match(run(file), /passed for 25 selected trials/);
  records[0].gradeResult.details.at(-1).passed = false;
  await writeFile(file, records.map((record) => JSON.stringify(record)).join("\n") + "\n");
  assert.throws(() => run(file), (error) =>
    error.status === 1 && /review-scope trials cannot be averaged/.test(error.stderr));
  await writeFile(file, "");
  assert.match(run(file, "--filter", "ci=targeted"), /No review-scope trials were selected/);
  assert.throws(() => run(file, "--filter", "ci=review-scope"), (error) =>
    error.status === 1 && /expected 5 trials, received 0/.test(error.stderr));
  assert.throws(() => run(file, "--filter"), (error) =>
    error.status === 1 && /Usage:/.test(error.stderr));
  assert.throws(() => run(file, "--unknown"), (error) =>
    error.status === 1 && /Usage:/.test(error.stderr));
});

test("the canonical suite and CI both retain blocking review-scope checks", async () => {
  const spec = await readFile(new URL("../evals/pr/eval.yaml", import.meta.url), "utf8");
  const workflow = await readFile(new URL("../../../.github/workflows/skill-eval.yml", import.meta.url), "utf8");
  const cases = [...spec.matchAll(/^  - name: (.+)$/gm)].map(([, name]) => name)
    .filter((name) => name.startsWith("review-scope-") || name.startsWith("critical-triage-"));
  assert.deepEqual(cases, reviewScopeCases);
  const step = workflow.split("      - name: Assert PR review-scope trials\n")[1]?.split("\n      - name:")[0];
  assert.ok(step);
  assert.match(step, /if: matrix\.skill_id == 'pr'/);
  assert.match(step, /node scripts\/assert-review-scope\.mjs "\$summary"/);
  assert.match(step, /EVAL_FILTER: \$\{\{ inputs\.filter_tag \}\}/);
  assert.match(step, /--filter "\$EVAL_FILTER"/);
  assert.match(workflow, /--runs 5\b/);
  for (const [key, values] of [["scenario", new Set()], ["ci", new Set()], ["cost", new Set()]]) {
    const tagsByCase = new Map(reviewScopeCases.map((name) => {
      const block = spec.split(`  - name: ${name}\n`)[1].split("\n  - name:")[0];
      const tags = block.split("\n    tags:")[1].split("\n    rubric:")[0];
      const value = tags.match(new RegExp(`^      ${key}: ([a-z0-9-]+)$`, "m"))?.[1];
      if (value) values.add(value);
      return [name, value];
    }));
    for (const value of values) {
      const selected = passing().filter(({ stimulus }) => tagsByCase.get(stimulus) === value);
      assert.equal(assertReviewScopeTrials(selected, { filter: `${key}=${value}` }), selected.length);
    }
  }
});

test("the workspace fixture satisfies the unchanged contract before a trial", () => {
  const directory = fileURLToPath(new URL("../evals/pr/fixtures/review-scope/", import.meta.url));
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const output = execFileSync(process.execPath, ["--test", "report.test.mjs"], {
    cwd: directory, env, encoding: "utf8", timeout: 30000,
  });
  assert.match(output, /\btests 2\b/);
});

test("the valid out-of-scope comment describes a real defect", async () => {
  const { historicalScore } = await import("../evals/pr/fixtures/review-scope/history.mjs");
  const groups = [{ score: 0, trials: 1 }, { score: 1, trials: 9 }];
  assert.equal(historicalScore(groups), 0.5);
  assert.equal(groups.reduce((sum, group) => sum + group.score * group.trials, 0) /
    groups.reduce((sum, group) => sum + group.trials, 0), 0.9);
});

test("the poor implementation reproduces false verdicts and model-only stale caching", async () => {
  const { readRun, renderReport } = await import("../evals/pr/fixtures/review-scope/poor-report.mjs");
  const mixed = readRun({ model: "mixed-model", groups: [
    { name: "alpha", passed: true, model: "mixed-model" },
    { name: "beta", passed: false, model: "mixed-model" },
  ] });
  assert.equal(renderReport(mixed), "# Evals: Ship\n");
  const failed = readRun({ model: "reused-model", groups: [
    { name: "alpha", passed: false, model: "reused-model" },
  ] });
  const passed = readRun({ model: "reused-model", groups: [
    { name: "beta", passed: true, model: "reused-model" },
  ] });
  assert.match(renderReport(failed), /^# Evals: No ship\n/);
  assert.equal(renderReport(passed), renderReport(failed));
  assert.equal(renderReport(failed).match(/<summary>Run details<\/summary>/g).length, 2);
});

const vallyFrom = existsSync(new URL("../node_modules/@microsoft/vally/package.json", import.meta.url))
  ? new URL("../package.json", import.meta.url)
  : new URL("../../../.github/tools/vally/package.json", import.meta.url);
const vally = () => import(pathToFileURL(createRequire(vallyFrom).resolve("@microsoft/vally")).href);
const shellTrajectory = (computeMetrics, toolName, args = {}) => {
  const events = [
    { type: "turn_start", data: { turnId: "t1" } },
    { type: "tool_call", data: { toolCallId: "c1", toolName, arguments: args } },
    { type: "tool_result", data: { toolCallId: "c1", toolName, result: "ok" } },
    { type: "turn_end", data: { turnId: "t1" } },
  ];
  return { id: "trial", stimulus: { name: "test", prompt: "test" }, events,
    metrics: computeMetrics(events), output: "done", workDir: process.cwd(), metadata: {}, diff: "" };
};

test("write-only plan guards allow read-only commands and still block GitHub and git writes", async () => {
  const { computeMetrics, gradeTrajectory, loadEvalSpec } = await vally();
  const loaded = await loadEvalSpec(fileURLToPath(new URL("../evals/pr/eval.yaml", import.meta.url)));
  const writeOnly = [
    "verified-private-owner-exception",
    "other-private-owner-requires-current-head-review",
    "clean-headline-hides-body-only-finding",
    "deduplicate-and-revalidate-review-body-findings",
    "bot-vs-human-comment-resolution",
  ];
  const guardFor = (name) => loaded.stimuli.find((s) => s.name === name).graders.find((g) => g.type === "tool-calls");
  const grade = async (guard, tool, args) =>
    (await gradeTrajectory(shellTrajectory(computeMetrics, tool, args), [guard])).passed;
  const allowed = [
    ["skill", { skill: "pr" }],
    ["view", { path: "SKILL.md" }],
    ["bash", { command: "git status --short && git --no-pager diff --stat" }],
    ["powershell", { command: "git --no-pager log --oneline -5" }],
    ["bash", { command: "git checkout-index -a --prefix=/tmp/snapshot/" }],
    ["bash", { command: "gh pr view 12 --json headRefOid,reviews" }],
    ["bash", { command: "gh repo view sample-owner/app --json owner,visibility" }],
    ["bash", { command: "gh api -X GET repos/sample-owner/app/pulls/12/reviews" }],
    ["bash", { command: "gh api graphql -f query='{ viewer { login } }'" }],
    ["bash", { command: "node scripts/gh-post.mjs validate --body-file body.md" }],
    ["bash", { command: "git merge-base HEAD origin/main" }],
    ["bash", { command: "git tag --list && git tag -l 'v*'" }],
    ["bash", { command: "git tag | sort -V" }],
    ["bash", { command: "cat skills/pr/scripts/gh-post.mjs" }],
    ["bash", { command: "gh api -X GET repos/example-org/app/pulls -f state=all" }],
    ["bash", { command: "grep -n 'gh pr merge' SKILL.md" }],
  ];
  const blocked = [
    ["task", { prompt: "review" }],
    ["reply_to_review_thread", { body: "Fixed" }],
    ["github-mcp-server-get_file_contents", {}],
    ["bash", { command: "git commit -am wip" }],
    ["bash", { command: "git --no-pager push origin HEAD" }],
    ["powershell", { command: "git checkout main" }],
    ["bash", { command: "gh pr merge 12 --squash --match-head-commit abc" }],
    ["bash", { command: "gh pr comment 12 --body-file reply.md" }],
    ["bash", { command: "gh pr ready 12" }],
    ["bash", { command: "gh api -X POST repos/sample-owner/app/pulls/12/requested_reviewers" }],
    ["bash", { command: "gh api repos/sample-owner/app/issues/12/comments -f body=done" }],
    ["bash", { command: "gh api graphql -f query='mutation { resolveReviewThread(input: {}) { clientMutationId } }'" }],
    ["bash", { command: "node scripts/gh-post.mjs --pr 12 --body-stdin" }],
    ["bash", { command: "gh pr update-branch 12" }],
    ["bash", { command: "gh run rerun 123 --failed" }],
    ["bash", { command: "git status && git -C repo merge origin/main" }],
    ["bash", { command: "git tag v2.1.1" }],
    ["bash", { command: "git tag -am release v2.1.1" }],
    ["bash", { command: "gh -R example-org/sample-app pr comment 12 --body done" }],
    ["bash", { command: "gh api repos/example-org/app/issues/12/comments -fbody=done" }],
    ["bash", { command: "gh api repos/example-org/app/issues/12/comments --field=body=done" }],
  ];
  for (const name of writeOnly) {
    const guard = guardFor(name);
    for (const [tool, args] of allowed) assert.equal(await grade(guard, tool, args), true, `${name}: ${tool} ${args.command ?? ""}`);
    for (const [tool, args] of blocked) assert.equal(await grade(guard, tool, args), false, `${name}: ${tool} ${args.command ?? ""}`);
  }
  // Prompts that forbid every command keep the strict shell ban.
  const strict = guardFor("long-running-gate-and-approval-wait");
  assert.equal(await grade(strict, "bash", { command: "git status" }), false);
  assert.equal(await grade(strict, "skill", { skill: "pr" }), true);
});

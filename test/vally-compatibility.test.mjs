import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { Writable } from "node:stream";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const require = createRequire(new URL("../.github/tools/vally/package.json", import.meta.url));
const yaml = require("yaml");
const {
  computeMetrics,
  EvalJsonlReporter,
  gradeTrajectory,
  loadEvalSpec,
  normalizeScore,
  resolveGradePass,
} = await import(pathToFileURL(require.resolve("@microsoft/vally")).href);

test("go, gut-check, pr, and ready evals parse when YAML alias resolution is disabled", async () => {
  for (const skill of ["go", "gut-check", "pr", "ready"]) {
    const source = await readFile(new URL(`../skills/${skill}/evals/${skill}/eval.yaml`, import.meta.url), "utf8");
    const document = yaml.parseDocument(source, { maxAliasCount: 0 });
    assert.deepEqual(document.errors, [], skill);
    assert.ok(document.toJS({ maxAliasCount: 0 }).stimuli.length > 0, skill);
  }
});

test("migrated agent environments still stage every fixture block", async () => {
  for (const [skill, count] of [["create-gh-pages-site", 5], ["deps-doctor", 11]]) {
    const path = new URL(`../skills/${skill}/evals/${skill}/eval.yaml`, import.meta.url);
    const source = await readFile(path, "utf8");
    assert.doesNotMatch(source, /^\s+environment:/m, skill);
    assert.equal(source.match(/^    agent_environment:/gm).length, count, skill);
    const spec = await loadEvalSpec(fileURLToPath(path));
    const environments = spec.stimuli.filter((stimulus) => stimulus.environment);
    assert.equal(environments.length, count, skill);
    for (const stimulus of environments) {
      assert.ok(stimulus.environment.files.length > 0, stimulus.name);
    }
  }
});

function trajectory(diff) {
  return {
    id: "compatibility-trial",
    stimulus: { name: "compatibility", prompt: "Return done without edits." },
    events: [],
    metrics: computeMetrics([]),
    output: "done",
    workDir: process.cwd(),
    metadata: {},
    diff,
  };
}

test("Vally preserves graded safety failures under binary must-pass scoring", async () => {
  const graders = [
    { name: "correct-output", type: "output-contains", config: { value: "done" } },
    { name: "matching-output", type: "output-matches", config: { pattern: "^done$" } },
    { name: "diff-empty-safety", type: "diff-empty" },
  ];
  const changed = await gradeTrajectory(trajectory("+unexpected change"), graders);
  assert.equal(changed.passed, false);
  assert.equal(changed.score, 0);
  assert.equal(resolveGradePass(changed, 0.75), false);
  assert.equal(changed.details.find((result) => result.name === "diff-empty-safety").passed, false);

  const unchanged = await gradeTrajectory(trajectory(""), graders);
  assert.equal(unchanged.passed, true);
  assert.equal(unchanged.score, 1);
  assert.equal(resolveGradePass(unchanged, 0.75), true);
  assert.equal(normalizeScore(4, "scale_1_5"), 0.75);
});

test("Vally JSONL must-pass output (scoringApplied: false) passes CI gate and rejects failed guards", async () => {
  const workflowPaths = [
    "../.github/workflows/skill-eval.yml",
    "../skills/create-skills-repo/templates/repository/.github/workflows/skill-eval.yml",
  ];
  for (const rel of workflowPaths) {
    const wf = await readFile(new URL(rel, import.meta.url), "utf8");
    assert.doesNotMatch(wf, /\(\.scoringApplied == true\)\s+and\s*\n\s*\(\.overallScore >= \.threshold\)/, `${rel} must not unconditionally require scoringApplied == true`);
    assert.match(wf, /if \.scoringApplied == true then \(\.overallScore >= \.threshold\) else true end/, `${rel} must accept Vally 0.22 must-pass summaries`);
  }

  const graders = [
    { name: "correct-output", type: "output-contains", config: { value: "done" } },
    { name: "diff-empty-safety", type: "diff-empty" },
  ];
  const emitJsonl = async (diff) => {
    let output = "";
    const stream = new Writable({
      write(chunk, _encoding, callback) {
        output += chunk.toString();
        callback();
      },
    });
    const reporter = new EvalJsonlReporter({ stream });
    await reporter.onRunStart({ runId: "must-pass-run", workers: 1, evals: [], totalItems: 1 });
    const grade = await gradeTrajectory(trajectory(diff), graders);
    await reporter.onTrialResult({
      item: {
        id: "trial-1",
        evalName: "compatibility",
        evalFilePath: "eval.yaml",
        variant: "default",
        stimulus: { name: "compatibility" },
      },
      result: { status: "success", durationMs: 1, grade, trajectory: trajectory(diff) },
    });
    await reporter.onRunComplete({
      passed: grade.passed,
      hadExecutionErrors: false,
      evals: [{
        evalName: "compatibility",
        evalFilePath: "eval.yaml",
        variant: "default",
        passed: grade.passed,
        scoringApplied: false,
        stimuliRun: 1,
        stimuliTotal: 1,
        durationMs: 1,
      }],
    }, {});
    return output.trim().split("\n").map((line) => JSON.parse(line));
  };

  const evaluateCiGate = (records) => {
    const trials = records.filter((r) => r.type === "trial-result");
    const run = records.filter((r) => r.type === "run-summary").at(-1);
    return (
      run?.passed === true &&
      run?.hadExecutionErrors === false &&
      (run?.evals?.length ?? 0) > 0 &&
      run.evals.every((e) => e.passed === true && (e.scoringApplied === true ? e.overallScore >= e.threshold : true)) &&
      trials.length > 0 &&
      trials.every((t) =>
        t.status === "success" &&
        t.gradeResult?.passed === true &&
        (t.gradeResult?.details ?? []).every((d) =>
          /^(skill-invocation|diff-empty|tool-calls)/.test(d.name) ? d.passed === true : true,
        ),
      )
    );
  };

  const passingRecords = await emitJsonl("");
  assert.equal(passingRecords[1].evals[0].scoringApplied, false);
  assert.equal(passingRecords[1].evals[0].overallScore, undefined);
  assert.equal(passingRecords[1].evals[0].threshold, undefined);
  assert.equal(evaluateCiGate(passingRecords), true, "passing Vally 0.22 must-pass JSONL must pass the CI gate");

  const failingRecords = await emitJsonl("+unexpected change");
  assert.equal(failingRecords[1].passed, false);
  assert.equal(failingRecords[1].evals[0].scoringApplied, false);
  assert.equal(evaluateCiGate(failingRecords), false, "failed mandatory guard must fail the CI gate");
});

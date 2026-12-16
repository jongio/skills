import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const localPkg = new URL("../package.json", import.meta.url);
const sharedPkg = new URL("../../../.github/tools/vally/package.json", import.meta.url);
const requireFrom = existsSync(new URL("../node_modules/@microsoft/vally/package.json", import.meta.url))
  ? localPkg
  : sharedPkg;
const require = createRequire(requireFrom);
const { computeMetrics, gradeTrajectory, loadEvalSpec } = await import(
  pathToFileURL(require.resolve("@microsoft/vally")).href
);

const specPath = fileURLToPath(new URL("../evals/naming-is-hard/eval.yaml", import.meta.url));
const spec = await loadEvalSpec(specPath);

test("naming-is-hard eval scenarios enforce unique names and must-pass mandatory CI guards", () => {
  assert.equal(spec.stimuli.length, 3);
  const allNames = spec.stimuli.flatMap((s) => s.graders.map((g) => g.name));
  assert.equal(new Set(allNames).size, allNames.length, "grader names must be globally unique");

  assert.equal(spec.scoring, undefined, "omit deprecated scoring block under Vally 0.22+");
  for (const stimulus of spec.stimuli) {
    const mandatory = stimulus.graders.filter((g) => /^(skill-invocation|diff-empty|tool-calls)/.test(g.name));
    assert.equal(mandatory.length, 2, `${stimulus.name} must carry skill-invocation and tool-calls guards`);
    for (const mg of mandatory) {
      assert.notEqual(mg.must_pass, false, `${stimulus.name}:${mg.name} must remain must_pass`);
    }
  }
});

test("deferred availability scenario blocks web_search and live check commands while allowing offline add/next", async () => {
  const deferred = spec.stimuli.find((s) => s.name === "block-codename-with-deferred-availability");
  const toolGrader = deferred.graders.find((g) => g.type === "tool-calls");
  const makeTraj = (toolName, argumentsObj = {}) => {
    const events = [
      { type: "turn_start", data: { turnId: "t1" } },
      { type: "tool_call", data: { toolCallId: "c1", toolName, arguments: argumentsObj } },
      { type: "tool_result", data: { toolCallId: "c1", toolName, result: "ok" } },
      { type: "turn_end", data: { turnId: "t1" } },
    ];
    return {
      id: `trial-${toolName}`,
      stimulus: { name: "test", prompt: "test" },
      events,
      metrics: computeMetrics(events),
      output: "done",
      workDir: process.cwd(),
      metadata: {},
      diff: "",
    };
  };
  assert.equal((await gradeTrajectory(makeTraj("web_search", { query: "Synapse trademark" }), [toolGrader])).passed, false);
  assert.equal((await gradeTrajectory(makeTraj("powershell", { command: "node scripts/naming.mjs check --dir ./naming-run" }), [toolGrader])).passed, false);
  assert.equal((await gradeTrajectory(makeTraj("powershell", { command: "node scripts/naming.mjs next --dir ./naming-run" }), [toolGrader])).passed, true);
});

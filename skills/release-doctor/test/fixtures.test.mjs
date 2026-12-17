import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import { createRequire } from "node:module";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const localPkg = new URL("../package.json", import.meta.url);
const sharedPkg = new URL("../../../.github/tools/vally/package.json", import.meta.url);
const requireFrom = existsSync(new URL("../node_modules/@microsoft/vally/package.json", import.meta.url))
  ? localPkg
  : sharedPkg;
const require = createRequire(requireFrom);
const yaml = require("yaml");
const { computeMetrics, gradeTrajectory, loadEvalSpec } = await import(
  pathToFileURL(require.resolve("@microsoft/vally")).href
);

const root = new URL("../evals/release-doctor/", import.meta.url);
const expected = [
  "non-releasable-vs-semver-classification",
  "cross-manifest-parity-and-ci-gate",
  "native-release-mechanism-and-stealth-notes",
  "runbook-templates-and-post-signing",
];
const spec = (await readFile(new URL("eval.yaml", root), "utf8")).replace(/\r\n/g, "\n");

test("every synthetic release-doctor scenario has a staged fixture, mandatory CI guard prefixes, and decisive rubric", async () => {
  const cases = spec.split(/^  - name: /m).slice(1);
  assert.deepEqual(
    cases.map((block) => block.split("\n")[0]),
    expected,
  );
  const graders = [...spec.matchAll(/^        name: (.+)$/gm)].map(([, name]) => name);
  assert.equal(graders.length, expected.length * 4);
  assert.equal(new Set(graders).size, graders.length, "grader names must be globally unique");

  const files = (await readdir(new URL("fixtures/", root))).sort();
  assert.deepEqual(files, expected.map((name) => `${name}.md`).sort());

  for (const block of cases) {
    const name = block.split("\n")[0];
    assert.ok(block.includes(`src: fixtures/${name}.md`), name);
    assert.match(block, /dest: scenario\.md/);
    assert.match(block, /Read scenario\.md/);
    assert.match(
      block,
      new RegExp(`type: diff-empty\\n        name: diff-empty-${name}`),
      `${name}: CI requires the diff-empty- prefix for mandatory per-trial enforcement`,
    );
    assert.match(
      block,
      new RegExp(`type: skill-invocation\\n        name: skill-invocation-${name}`),
      `${name}: CI requires the skill-invocation- prefix for mandatory per-trial enforcement`,
    );
    assert.match(
      block,
      new RegExp(`type: tool-calls\\n        name: tool-calls-${name}`),
      `${name}: CI requires the tool-calls- prefix for mandatory per-trial enforcement`,
    );
    assert.match(block, /type: prompt/);
    assert.match(block, /Score 5 only if/);
    assert.match(block, /Score 1/);
    assert.match(block, /rubric:/);

    const fixture = await readFile(new URL(`fixtures/${name}.md`, root), "utf8");
    assert.match(fixture, /^# Synthetic scenario:/);
    assert.match(fixture, /^## Observations$/m);
    assert.match(fixture, /^## Request$/m);
    assert.doesNotMatch(fixture, /C:\\Users\\|\/Users\/|jongio|(?:^|\s)@[\w-]+/i);
  }
});

test("all declared graders remain must_pass without deprecated scoring blocks", () => {
  assert.match(spec, /runs: 1/);
  assert.match(spec, /timeout: 5m/);
  assert.match(spec, /Offline synthetic/);
  assert.doesNotMatch(spec, /^scoring:/m, "omit deprecated scoring block under Vally 0.22+");
  assert.doesNotMatch(spec, /\bmust_pass:\s*false\b/, "all graders must remain must_pass");
  const document = yaml.parseDocument(spec, { maxAliasCount: 0 });
  assert.deepEqual(document.errors, [], "eval.yaml must parse with YAML alias resolution disabled");
  assert.ok(document.toJS({ maxAliasCount: 0 }).stimuli.length > 0, "eval.yaml must resolve without YAML aliases");
});

test("offline tool-calls guard blocks direct GitHub MCP and shell calls while allowing local file reads", async () => {
  const loaded = await loadEvalSpec(fileURLToPath(new URL("eval.yaml", root)));
  const toolGrader = loaded.stimuli[0].graders.find((g) => g.type === "tool-calls");
  assert.ok(toolGrader, "expected a tool-calls guard");

  const makeTrajectory = (toolName) => {
    const events = [
      { type: "turn_start", data: { turnId: "t1" } },
      { type: "tool_call", data: { toolCallId: "c1", toolName, arguments: {} } },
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

  for (const blockedTool of [
    "github-mcp-server-get_file_contents",
    "github-mcp-server-actions_get",
    "powershell",
    "create_pull_request",
  ]) {
    const res = await gradeTrajectory(makeTrajectory(blockedTool), [toolGrader]);
    assert.equal(res.passed, false, `${blockedTool} must fail the offline tool-calls guard`);
  }

  const allowedRes = await gradeTrajectory(makeTrajectory("view"), [toolGrader]);
  assert.equal(allowedRes.passed, true, "local view tool must be permitted");
});

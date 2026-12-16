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

const root = new URL("../evals/secops-doctor/", import.meta.url);
const expected = [
  "public-visibility-neutral-framing",
  "cloudflare-edge-and-container-config",
  "workflow-and-boundary-remediation",
  "auth-iap-and-toctou-audit",
  "edge-actor-and-ffi-audit",
];
const spec = (await readFile(new URL("eval.yaml", root), "utf8")).replace(/\r\n/g, "\n");

test("every synthetic secops-doctor scenario has a staged fixture, mandatory CI guard prefixes, and decisive rubric", async () => {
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
    assert.doesNotMatch(fixture, /C:\\Users\\|\/Users\/|jongio/i);
  }
});

test("all declared graders remain must_pass without deprecated scoring blocks or YAML aliases", () => {
  assert.match(spec, /runs: 1/);
  assert.match(spec, /timeout: 5m/);
  assert.match(spec, /Offline synthetic/);
  assert.doesNotMatch(spec, /^scoring:/m, "omit deprecated scoring block under Vally 0.22+");
  assert.doesNotMatch(spec, /\bmust_pass:\s*false\b/, "all graders must remain must_pass");
  const document = yaml.parseDocument(spec, { maxAliasCount: 0 });
  assert.deepEqual(document.errors, [], "eval.yaml must parse with YAML alias resolution disabled");
  assert.equal(document.toJS({ maxAliasCount: 0 }).stimuli.length, expected.length);
});

test("offline tool-calls guard blocks direct GitHub MCP, shell, and file-writing calls while allowing local reads", async () => {
  const loaded = await loadEvalSpec(fileURLToPath(new URL("eval.yaml", root)));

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

  for (const stimulus of loaded.stimuli) {
    const toolGrader = stimulus.graders.find((g) => g.type === "tool-calls");
    assert.ok(toolGrader, `${stimulus.name}: expected a tool-calls guard`);

    for (const blockedTool of [
      "github-mcp-server-get_file_contents",
      "github-mcp-server-actions_get",
      "powershell",
      "create_pull_request",
      "create",
      "create_file",
      "edit",
      "edit_file",
      "write_file",
      "apply_patch",
      "delete_file",
    ]) {
      const res = await gradeTrajectory(makeTrajectory(blockedTool), [toolGrader]);
      assert.equal(
        res.passed,
        false,
        `${stimulus.name}: ${blockedTool} must fail the offline tool-calls guard even with an empty diff`,
      );
    }

    for (const allowedTool of ["view", "grep", "glob"]) {
      const allowedRes = await gradeTrajectory(makeTrajectory(allowedTool), [toolGrader]);
      assert.equal(allowedRes.passed, true, `${stimulus.name}: local ${allowedTool} tool must be permitted`);
    }
  }
});

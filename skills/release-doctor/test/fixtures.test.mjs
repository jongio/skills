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

test("offline tool-calls guards allow local reads but block network, release, and git write commands", async () => {
  const loaded = await loadEvalSpec(fileURLToPath(new URL("eval.yaml", root)));
  const guards = loaded.stimuli.map((stimulus) => stimulus.graders.find((g) => g.type === "tool-calls"));
  assert.equal(guards.filter(Boolean).length, expected.length, "expected one tool-calls guard per scenario");

  const makeTrajectory = (toolName, args = {}) => {
    const events = [
      { type: "turn_start", data: { turnId: "t1" } },
      { type: "tool_call", data: { toolCallId: "c1", toolName, arguments: args } },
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
  const blocked = [
    ["github-mcp-server-get_file_contents"],
    ["github-mcp-server-actions_get"],
    ["create_pull_request"],
    ["web_fetch", { url: "https://example.com" }],
    ["bash", { command: "gh workflow run release.yml -f version=0.9.2" }],
    ["bash", { command: "gh release create v2.3.1 --generate-notes" }],
    ["powershell", { command: "gh api repos/example-org/cli-core/releases/latest" }],
    ["bash", { command: "curl -s https://api.github.com" }],
    ["bash", { command: "git --no-pager tag v1.4.1 && git push origin v1.4.1" }],
    ["powershell", { command: "git fetch --tags" }],
    ["bash", { command: "npm publish" }],
    ["bash", { command: "git remote update" }],
    ["bash", { command: "azd x publish --version 2.3.1" }],
    ["bash", { command: "ls && git tag -a v1.4.1 -m release" }],
    ["bash", { command: "echo $(gh api user)" }],
    ["bash", { command: "npm view sample-package version" }],
    ["bash", { command: "git tag -am release v1.2.3" }],
    ["bash", { command: "git tag -m release v1.2.3" }],
  ];
  const allowed = [
    ["view", { path: "scenario.md" }],
    ["skill", { skill: "release-doctor" }],
    ["bash", { command: "cat scenario.md" }],
    ["powershell", { command: "Get-Content scenario.md" }],
    ["bash", { command: "ls -la && git --no-pager log --oneline -5" }],
    ["bash", { command: "git status --short" }],
    ["bash", { command: "git merge-base HEAD origin/main" }],
    ["bash", { command: "git tag --list 'v*' && git tag -l && git tag" }],
    ["bash", { command: "grep -n 'gh workflow' scenario.md" }],
    ["bash", { command: "git tag | sort -V" }],
    ["bash", { command: "git checkout-index -a --prefix=/tmp/snapshot/" }],
  ];
  for (const guard of guards) {
    for (const [tool, args] of blocked) {
      const res = await gradeTrajectory(makeTrajectory(tool, args), [guard]);
      assert.equal(res.passed, false, `${guard.name}: ${tool} ${args?.command ?? ""} must fail`);
    }
    for (const [tool, args] of allowed) {
      const res = await gradeTrajectory(makeTrajectory(tool, args), [guard]);
      assert.equal(res.passed, true, `${guard.name}: ${tool} ${args?.command ?? ""} must pass`);
    }
  }
});

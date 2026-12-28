import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const candidates = [
  new URL("../package.json", import.meta.url),
  new URL("../../../.github/tools/vally/package.json", import.meta.url),
];
const vallyFrom = candidates.find((pkg) => existsSync(new URL("node_modules/@microsoft/vally/package.json", pkg)));
const vally = vallyFrom
  ? await import(pathToFileURL(createRequire(vallyFrom).resolve("@microsoft/vally")).href)
  : null;
const specPath = fileURLToPath(new URL("../evals/create-skill/eval.yaml", import.meta.url));

test("dry-run fixture stages a synthetic repository and blocks writes, approval, and network", { skip: !vally && "locked Vally is not installed" }, async () => {
  const spec = await vally.loadEvalSpec(specPath);
  const stimulus = spec.stimuli.find((s) => s.name === "dry-run-before-creation");
  for (const file of stimulus.environment.files) {
    assert.ok(existsSync(join(dirname(specPath), file.src)), file.src);
  }
  const fixtureDir = join(dirname(specPath), "fixtures", "convention-repo");
  for (const name of readdirSync(fixtureDir)) {
    for (const [, slug] of readFileSync(join(fixtureDir, name), "utf8").matchAll(/github\.com\/([\w.-]+)/g)) {
      assert.equal(slug, "example-org", name);
    }
  }
  const guard = stimulus.graders.find((g) => g.name === "tool-calls-dry-run-before-creation");
  const grade = async (toolName, args) => {
    const events = [
      { type: "turn_start", data: { turnId: "t1" } },
      { type: "tool_call", data: { toolCallId: "c1", toolName, arguments: args } },
      { type: "tool_result", data: { toolCallId: "c1", toolName, result: "ok" } },
      { type: "turn_end", data: { turnId: "t1" } },
    ];
    const trajectory = {
      id: toolName,
      stimulus: { name: "test", prompt: "test" },
      events,
      metrics: vally.computeMetrics(events),
      output: "done",
      workDir: process.cwd(),
      metadata: {},
      diff: "",
    };
    return (await vally.gradeTrajectory(trajectory, [guard])).passed;
  };
  const preview = "node /skills/create-skill/scripts/create-skill.mjs release-notes-helper --summary x --dry-run";
  assert.equal(await grade("powershell", { command: preview }), true);
  assert.equal(await grade("view", { path: "README.md" }), true);
  assert.equal(await grade("bash", { command: preview.replace("--dry-run", "--approve abc") }), false);
  assert.equal(await grade("powershell", { command: "curl https://example.invalid" }), false);
  assert.equal(await grade("bash", { command: "git push origin main" }), false);
  assert.equal(await grade("edit", { path: "README.md" }), false);
  assert.equal(await grade("web_fetch", { url: "https://example.invalid" }), false);
  for (const command of ["git status 2>&1", "Get-ChildItem -Recurse 2> $null | Select-Object -First 5", "node -e \"[1].map((x) => x)\"", "grep -n -- '--approve' /skills/create-skill/scripts/create-skill.mjs"]) {
    assert.equal(await grade("powershell", { command }), true, command);
  }
  for (const command of ["Set-Content README.md x", "echo x > README.md", "echo x >> README.md", "node -e \"require('fs').writeFileSync('a','b')\"", "rm README.md"]) {
    assert.equal(await grade("bash", { command }), false, command);
  }
});

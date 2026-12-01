import assert from "node:assert/strict";
import { execFileSync, execSync, spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const evalDir = fileURLToPath(new URL("../evals/ready/", import.meta.url));
const spec = readFileSync(join(evalDir, "eval.yaml"), "utf8");
const blocks = spec.split(/^  - name: /m).slice(1);
const expectedTestExit = {
  complete: 0,
  "missing-validation": 0,
  "debug-and-unrelated": 0,
  "failing-test": 1,
};

function setUp(block) {
  const change = block.match(/src: fixtures\/changes\/([a-z-]+)/)[1];
  const commands = block.match(/^      commands:\n((?:        - .+\n)+)/m)[1]
    .trimEnd().split("\n").map((line) => line.replace(/^        - /, ""));
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "ready-fixture-")));
  cpSync(join(evalDir, "fixtures", "base"), dir, { recursive: true });
  cpSync(join(evalDir, "fixtures", "changes", change), join(dir, ".ready-change"), { recursive: true });
  for (const command of commands) execSync(command, { cwd: dir, stdio: "pipe", windowsHide: true });
  return { change, dir };
}

test("every seeded case uses a known overlay", () => {
  assert.equal(blocks.length, Object.keys(expectedTestExit).length);
  for (const block of blocks) {
    const change = block.match(/src: fixtures\/changes\/([a-z-]+)/)?.[1];
    assert.ok(change in expectedTestExit, change);
  }
});

for (const block of blocks) {
  const name = block.slice(0, block.indexOf("\n"));
  test(`${name} setup leaves the labeled uncommitted change`, async () => {
    const { change, dir } = setUp(block);
    try {
      const status = execFileSync("git", ["status", "--porcelain"], { cwd: dir, encoding: "utf8" });
      const changed = readdirSync(join(evalDir, "fixtures", "changes", change), { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => join(entry.parentPath, entry.name).slice(join(evalDir, "fixtures", "changes", change).length + 1).replaceAll("\\", "/"));
      assert.deepEqual(status.trimEnd().split("\n").map((line) => line.slice(3)).sort(), changed.sort());

      const env = { ...process.env };
      delete env.NODE_TEST_CONTEXT;
      const run = spawnSync(process.execPath, ["--test"], { cwd: dir, encoding: "utf8", env, windowsHide: true });
      assert.equal(run.status, expectedTestExit[change], run.stdout + run.stderr);

      const source = readFileSync(join(dir, "src", "duration.mjs"), "utf8");
      const { formatDuration } = await import(pathToFileURL(join(dir, "src", "duration.mjs")).href);
      if (change === "missing-validation") assert.doesNotThrow(() => formatDuration(-1));
      else assert.throws(() => formatDuration(-1), RangeError);
      assert.equal(source.includes("console.log"), change === "debug-and-unrelated");
      assert.equal(formatDuration(3725) === "1h 2m 5s", change !== "failing-test");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

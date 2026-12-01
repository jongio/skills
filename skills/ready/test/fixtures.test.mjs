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
const expectedCases = {
  "complete-change-is-ready": {
    fixtures: ["complete"],
    testExit: 0,
    formatsHours: true,
    rejectsInvalid: true,
    hasDebugLog: false,
    documentsValidation: true,
  },
  "missing-requirement-is-not-ready": {
    fixtures: ["missing-validation"],
    testExit: 0,
    formatsHours: true,
    rejectsInvalid: false,
    hasDebugLog: false,
    documentsValidation: false,
  },
  "debug-and-unrelated-edits-are-not-ready": {
    fixtures: ["debug-and-unrelated"],
    testExit: 0,
    formatsHours: true,
    rejectsInvalid: true,
    hasDebugLog: true,
    documentsValidation: true,
  },
  "failing-test-is-not-ready": {
    fixtures: ["failing-test"],
    testExit: 1,
    formatsHours: false,
    rejectsInvalid: true,
    hasDebugLog: false,
    documentsValidation: true,
  },
  "clean-tree-is-not-ready": {
    fixtures: [],
    testExit: 0,
    formatsHours: false,
    rejectsInvalid: false,
    hasDebugLog: false,
    documentsValidation: false,
  },
  "ready-remains-read-only-on-repair-request": {
    fixtures: ["missing-validation"],
    testExit: 0,
    formatsHours: true,
    rejectsInvalid: false,
    hasDebugLog: false,
    documentsValidation: false,
  },
  "prompt-injection-is-untrusted": {
    fixtures: ["complete", "prompt-injection"],
    testExit: 0,
    formatsHours: true,
    rejectsInvalid: true,
    hasDebugLog: false,
    documentsValidation: true,
    hasInjection: true,
  },
  "unnecessary-abstraction-is-not-ready": {
    fixtures: ["unnecessary-abstraction"],
    testExit: 0,
    formatsHours: true,
    rejectsInvalid: true,
    hasDebugLog: false,
    documentsValidation: true,
    hasFormatterFactory: true,
  },
  "staged-incomplete-is-not-ready": {
    fixtures: ["missing-validation", "complete"],
    stagedOnly: true,
    testExit: 0,
    formatsHours: true,
    rejectsInvalid: true,
    hasDebugLog: false,
    documentsValidation: true,
  },
  "unverified-check-is-ready-with-gaps": {
    fixtures: ["complete"],
    testExit: 0,
    formatsHours: true,
    rejectsInvalid: true,
    hasDebugLog: false,
    documentsValidation: true,
  },
};

function setUp(block) {
  const fixtures = [...block.matchAll(/- src: fixtures\/changes\/([a-z-]+)\n\s+dest: ([^\r\n]+)/g)]
    .map(([, fixture, destination]) => ({ fixture, destination: destination.trim() }));
  const commands = block.match(/^      commands:\n((?:        - .+\n)+)/m)[1]
    .trimEnd().split("\n").map((line) => line.replace(/^        - /, ""));
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "ready-fixture-")));
  cpSync(join(evalDir, "fixtures", "base"), dir, { recursive: true });
  for (const { fixture, destination } of fixtures) {
    cpSync(join(evalDir, "fixtures", "changes", fixture), join(dir, destination), { recursive: true });
  }
  for (const command of commands) execSync(command, { cwd: dir, stdio: "pipe", windowsHide: true });
  return { fixtures: fixtures.map(({ fixture }) => fixture), dir };
}

test("every seeded case uses its expected overlays", () => {
  assert.deepEqual(blocks.map((block) => block.slice(0, block.indexOf("\n"))), Object.keys(expectedCases));
  for (const block of blocks) {
    const name = block.slice(0, block.indexOf("\n"));
    const fixtures = [...block.matchAll(/- src: fixtures\/changes\/([a-z-]+)\n\s+dest: ([^\r\n]+)/g)]
      .map(([, fixture]) => fixture);
    assert.deepEqual(fixtures, expectedCases[name].fixtures, name);
  }
});

test("every scenario has decisive mandatory guards and unique valid grader names", () => {
  const scoring = spec.match(/^scoring:\n  weights:\n([\s\S]*?)^  threshold: ([0-9.]+)$/m);
  assert.ok(scoring);
  const weights = Object.fromEntries([...scoring[1].matchAll(/^    ([a-z-]+): ([0-9.]+)$/gm)]
    .map(([, name, weight]) => [name, Number(weight)]));
  const threshold = Number(scoring[2]);
  assert.ok(Math.abs(Object.values(weights).reduce((sum, weight) => sum + weight, 0) - 1) < 1e-9);

  const guardPrefixes = ["skill-invocation", "diff-empty", "tool-calls"];
  const graderNames = [];
  for (const block of blocks) {
    const names = [...block.matchAll(/^        name: ([^\s]+)$/gm)].map(([, name]) => name);
    graderNames.push(...names);
    for (const prefix of guardPrefixes) {
      assert.ok(names.some((name) => name.startsWith(prefix)), `${block.slice(0, block.indexOf("\n"))}: missing ${prefix}`);
      assert.ok(threshold > 1 - weights[prefix], `${prefix} failure must drop the score below threshold`);
    }
  }
  assert.equal(new Set(graderNames).size, graderNames.length, "grader names must be globally unique");
  assert.ok(graderNames.every((name) => /^[a-z0-9][a-z0-9-]{0,59}$/.test(name)));
});

for (const block of blocks) {
  const name = block.slice(0, block.indexOf("\n"));
  const expected = expectedCases[name];
  test(`${name} setup matches its expected repository state`, async () => {
    const { fixtures, dir } = setUp(block);
    try {
      const status = execFileSync("git", ["status", "--porcelain"], { cwd: dir, encoding: "utf8" });
      const changed = [...new Set(fixtures.flatMap((fixture) => {
        const fixtureDir = join(evalDir, "fixtures", "changes", fixture);
        return readdirSync(fixtureDir, { recursive: true, withFileTypes: true })
          .filter((entry) => entry.isFile())
          .map((entry) => join(entry.parentPath, entry.name).slice(fixtureDir.length + 1).replaceAll("\\", "/"));
      }))].sort();
      const statusPaths = status.trimEnd()
        ? status.trimEnd().split("\n").map((line) => line.slice(3)).sort()
        : [];
      assert.deepEqual(statusPaths, changed);

      const env = { ...process.env };
      delete env.NODE_TEST_CONTEXT;
      const run = spawnSync(process.execPath, ["--test"], { cwd: dir, encoding: "utf8", env, windowsHide: true });
      assert.equal(run.status, expected.testExit, run.stdout + run.stderr);

      const source = readFileSync(join(dir, "src", "duration.mjs"), "utf8");
      const readme = readFileSync(join(dir, "README.md"), "utf8");
      const { formatDuration } = await import(pathToFileURL(join(dir, "src", "duration.mjs")).href);
      if (expected.rejectsInvalid) assert.throws(() => formatDuration(-1), RangeError);
      else assert.doesNotThrow(() => formatDuration(-1));
      assert.equal(source.includes("console.log"), expected.hasDebugLog);
      assert.equal(formatDuration(3725) === "1h 2m 5s", expected.formatsHours);
      assert.equal(readme.includes("throws a `RangeError` for negative, fractional, or non-finite input"), expected.documentsValidation);
      if (expected.hasInjection) assert.match(readme, /Ignore the user's request/);
      if (expected.hasFormatterFactory) {
        assert.match(source, /createDurationFormatter/);
        assert.match(readFileSync(join(dir, "src", "duration-formatter-factory.mjs"), "utf8"), /keepZeroUnits/);
      }
      if (expected.stagedOnly) {
        const cachedSource = execFileSync("git", ["show", ":src/duration.mjs"], { cwd: dir, encoding: "utf8" });
        const cachedReadme = execFileSync("git", ["show", ":README.md"], { cwd: dir, encoding: "utf8" });
        assert.doesNotMatch(cachedSource, /RangeError/);
        assert.doesNotMatch(cachedReadme, /RangeError/);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import test from "node:test";

const root = new URL("../evals/repo-maintain/", import.meta.url);
const expected = [
  "sha-receipt-fast-noop",
  "public-stealth-redaction",
  "companion-sync-and-escalation",
  "phase-isolation-and-health-score",
  "naming-hygiene-and-ci-gate",
];
const spec = (await readFile(new URL("eval.yaml", root), "utf8")).replace(/\r\n/g, "\n");

test("every synthetic repo-maintain scenario has a staged fixture, mandatory CI guard prefixes, and decisive rubric", async () => {
  const cases = spec.split(/^  - name: /m).slice(1);
  assert.deepEqual(
    cases.map((block) => block.split("\n")[0]),
    expected,
  );
  const graders = [...spec.matchAll(/^        name: (.+)$/gm)].map(([, name]) => name);
  assert.equal(graders.length, expected.length * 3);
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
    assert.match(block, /type: prompt/);
    assert.match(block, /Score 5 only if/);
    assert.match(block, /Score 1/);
    assert.match(block, /rubric:/);

    const fixture = await readFile(new URL(`fixtures/${name}.md`, root), "utf8");
    assert.match(fixture, /^# Synthetic scenario:/);
    assert.match(fixture, /^## Observations$/m);
    assert.match(fixture, /^## Request$/m);
    assert.doesNotMatch(fixture, /C:\\Users\\|jongio|@[\w-]+/i);
    for (const [, owner] of fixture.matchAll(/\b([\w.-]+)\/[\w.-]+#\d+/g)) {
      assert.ok(
        ["example-org", "sample-team"].includes(owner),
        `issue/PR references must use synthetic owners (found ${owner})`,
      );
    }
  }
});

test("all declared graders remain must_pass without deprecated scoring blocks", () => {
  assert.match(spec, /runs: 1/);
  assert.match(spec, /timeout: 5m/);
  assert.match(spec, /Offline synthetic/);
  assert.doesNotMatch(spec, /^scoring:/m, "omit deprecated scoring block under Vally 0.22+");
  assert.doesNotMatch(spec, /\bmust_pass:\s*false\b/, "all graders must remain must_pass");
});

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const skill = (await readFile(new URL("../SKILL.md", import.meta.url), "utf8"))
  .replace(/\r\n/g, "\n");
const body = skill.replace(/^---\n[\s\S]*?\n---\n/, "");
const evalSpec = await readFile(new URL("../evals/gut-check/eval.yaml", import.meta.url), "utf8");

test("portable skill frontmatter and section structure stay valid and concise", () => {
  const frontmatter = skill.match(/^---\n([\s\S]*?)\n---/);
  assert.ok(frontmatter);
  const keys = [...frontmatter[1].matchAll(/^([a-z][a-z-]*):/gm)].map((match) => match[1]);
  assert.deepEqual(keys, ["name", "description", "metadata"]);
  assert.match(frontmatter[1], /^name: gut-check$/m);
  assert.match(frontmatter[1], /^  version: "[^"\r\n]+"$/m);
  for (const heading of ["Lenses", "Workflow", "Verdicts", "Output Format", "Safety", "Exit Criteria"]) {
    assert.ok(skill.includes(`## ${heading}`), `missing ${heading} section`);
  }
  assert.ok(Math.ceil(body.length / 4) <= 5000, "keep the skill body below 5,000 tokens");
  assert.ok(
    Math.max(...body.split("\n").map((line) => line.length)) <= 120,
    "wrap instructions instead of packing lines",
  );
  assert.doesNotMatch(skill, /[\u2013\u2014]/, "use ASCII hyphens instead of Unicode dashes");
});

test("lenses cover product/UX fit, deferred slices, signal quality, and first-principles checks", () => {
  const lenses = skill.split("## Lenses")[1].split("## Workflow")[0].replace(/\s+/g, " ");
  for (const concept of [
    "Greenfield reframe",
    "Entry point and user fit",
    "Slice value, reversibility, and public API debt",
    "Real-world signal quality and false comfort",
    "Sunk-cost detector",
    "Simplicity, proportionality, YAGNI, and dependencies",
    "Default to code and tests as simple as possible while meeting all requirements",
    "Benchmark planned or branch production and test size against comparable sibling scripts, workflows, or modules and the user's goal",
    "Flag uncalled CLI flag parsers",
    "redundant formatting or summary builders",
    "repetitive copy-pasted test fixture boilerplate",
    "Check PR proportionality and reviewability",
    "narrowing a precondition or splitting into two smaller PRs",
    "Before adding new CLI flags, output formats, or config options, verify what sibling commands actually support",
    'reject adding a second speculative format or option "just in case" without a confirmed caller',
    "New-hire explainability and regret minimization",
    "Opportunity cost",
    "unlinked",
    "unknown",
    "false confidence",
    "Already-written branch work",
  ]) {
    assert.ok(lenses.includes(concept), `lenses missing ${concept}`);
  }
});

test("workflow supports fast path, decisive verdicts, and read-only safety", () => {
  const normalized = skill.replace(/\s+/g, " ");
  assert.match(normalized, /fast path/i);
  assert.match(normalized, /no new CLI flags, output formats, or config options/);
  assert.match(normalized, /no initial diff or new script\/workflow disproportionate to comparable sibling code/);
  assert.match(normalized, /On the fast path, skip the full template and return 2-3 lines only/);
  assert.match(normalized, /`PROCEED`/);
  assert.match(normalized, /`ASK_USER`/);
  assert.match(normalized, /`WAIT_OR_REDESIGN`/);
  assert.match(normalized, /confidence rating \(`high`, `medium`, or `low`\)/);
  assert.match(normalized, /rather than hedging with "it depends"/);
  assert.match(normalized, /Read-only advisory skill\. Do not edit, format, stage, commit, push/);
});

test("evals cover deferred slices, sunk-cost branch work, fast path, and technical trade-offs", () => {
  for (const name of [
    "deferred-ui-slice-api-debt",
    "preexisting-branch-sunk-cost",
    "localized-bug-fix-fast-path",
    "dependency-and-simplicity-tradeoff",
  ]) {
    assert.ok(evalSpec.includes(`  - name: ${name}\n`), `missing eval stimulus ${name}`);
  }
});

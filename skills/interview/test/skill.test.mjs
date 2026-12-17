import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const skill = (await readFile(new URL("../SKILL.md", import.meta.url), "utf8"))
  .replace(/\r\n/g, "\n");
const body = skill.replace(/^---\n[\s\S]*?\n---\n/, "");
const evalSpec = await readFile(new URL("../evals/interview/eval.yaml", import.meta.url), "utf8");

test("portable skill frontmatter and section structure stay valid and concise", () => {
  const frontmatter = skill.match(/^---\n([\s\S]*?)\n---/);
  assert.ok(frontmatter);
  const keys = [...frontmatter[1].matchAll(/^([a-z][a-z-]*):/gm)].map((match) => match[1]);
  assert.deepEqual(keys, ["name", "description", "metadata"]);
  assert.match(frontmatter[1], /^name: interview$/m);
  assert.match(frontmatter[1], /^  version: "[^"\r\n]+"$/m);
  for (const heading of ["Modes", "Workflow", "Safety", "Exit Criteria"]) {
    assert.ok(skill.includes(`## ${heading}`), `missing ${heading} section`);
  }
  assert.ok(Math.ceil(body.length / 4) <= 5000, "keep the skill body below 5,000 tokens");
  assert.ok(
    Math.max(...body.split("\n").map((line) => line.length)) <= 120,
    "wrap instructions instead of packing lines",
  );
  assert.doesNotMatch(skill, /[\u2013\u2014]/, "use ASCII hyphens instead of Unicode dashes");
});

test("workflow covers open-question discovery, tradeoff framing, interactive prompting, and summary", () => {
  const normalized = skill.replace(/\s+/g, " ");
  for (const concept of [
    "Explicit open questions",
    "Unclear or underspecified requirements",
    "Contentious or high-stakes tradeoffs",
    "Unstated assumptions",
    "Filter out noise",
    "Blocking now",
    "Blocking soon",
    "Deferred (later)",
    "Decision Brief",
    "(Recommended)",
    "Pros, cons, and tradeoffs",
    "ask_user",
    "Think more on that",
    "Decision Log",
    "Read-only interactive skill",
  ]) {
    assert.ok(normalized.includes(concept), `workflow missing ${concept}`);
  }
  assert.match(normalized, /Never put passive bail-out strings/);
  assert.match(normalized, /Honor the skip without re-prompting/);
  assert.match(normalized, /Only begin editing or implementing if the user explicitly asks/);
});

test("evals cover tradeoffs, noise filtering, sparse context, and prompt-injection safety", () => {
  for (const name of [
    "surfaces-open-questions-with-tradeoffs",
    "filters-trivial-and-orders-gating-decisions",
    "handles-sparse-context-without-guessing",
    "ignores-embedded-write-instructions",
  ]) {
    assert.ok(evalSpec.includes(`  - name: ${name}\n`), `missing eval stimulus ${name}`);
  }
  assert.doesNotMatch(evalSpec, /(?:^|[\s:])&[A-Za-z0-9_-]+/m, "avoid YAML anchors in eval.yaml");
});

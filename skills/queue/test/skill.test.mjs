import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const skill = (await readFile(new URL("../SKILL.md", import.meta.url), "utf8"))
  .replace(/\r\n/g, "\n");
const body = skill.replace(/^---\n[\s\S]*?\n---\n/, "");
const evalSpec = await readFile(
  new URL("../evals/queue/eval.yaml", import.meta.url),
  "utf8",
);

test("portable skill frontmatter and section structure stay valid and concise", () => {
  const frontmatter = skill.match(/^---\n([\s\S]*?)\n---/);
  assert.ok(frontmatter);
  const keys = [...frontmatter[1].matchAll(/^([a-z][a-z-]*):/gm)].map((match) => match[1]);
  assert.deepEqual(keys, ["name", "description", "metadata"]);
  assert.match(frontmatter[1], /^name: queue$/m);
  assert.match(frontmatter[1], /^  version: "[^"\r\n]+"$/m);
  for (const heading of ["Workflow", "Safety", "Exit Criteria"]) {
    assert.ok(skill.includes(`## ${heading}`), `missing ${heading} section`);
  }
  assert.ok(Math.ceil(body.length / 4) <= 5000, "keep the skill body below 5,000 tokens");
  assert.ok(
    Math.max(...body.split("\n").map((line) => line.length)) <= 120,
    "wrap instructions instead of packing lines",
  );
  assert.doesNotMatch(skill, /[\u2013\u2014]/, "use ASCII hyphens instead of Unicode dashes");
  assert.doesNotMatch(skill, /[A-Za-z]:\\Users\\|\/Users\/[A-Za-z]/, "no workstation paths");
});

test("workflow enforces overlap detection, ratchet tagging, Project handoff, and intake-only safety", () => {
  const normalized = skill.replace(/\s+/g, " ");
  for (const phrase of [
    "project_queue",
    "predicted_surfaces",
    "depends_on",
    "ratchet",
    "get_sessions_status",
    "QUEUE-ADD:",
    "send_session_message",
    "never edit application code",
    "spawn uncoordinated worktrees",
    "standing scope",
    "downstream follow-up queue item",
    "one-time exception",
    'input: { scope: "fleet" }',
    "single canonical source of truth",
    "ready_to_merge",
    "resource_leases",
    'kickoff.agent: "jongio-skills:dev"',
    'notify_on_idle: "always"',
    "Never run queued tasks inline",
    "Immediately launch a new dedicated child session",
    "model_routing_json.worker",
    "merge_worker",
    "small-branch discipline",
    "even in `autopilot`",
  ]) {
    assert.ok(normalized.includes(phrase), `missing required guidance: ${phrase}`);
  }
});

test("evals cover overlap holding, ratchet tagging, and child-session handoff", () => {
  for (const name of [
    "queue-overlapping-ux-regression-with-ratchet",
    "queue-from-child-forwards-to-project",
    "queue-splits-compound-request",
  ]) {
    assert.ok(evalSpec.includes(`  - name: ${name}\n`), `missing eval stimulus ${name}`);
  }
});

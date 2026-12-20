import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import test from "node:test";

const skill = (await readFile(new URL("../SKILL.md", import.meta.url), "utf8")).replace(/\r\n/g, "\n");
const body = skill.replace(/^---\n[\s\S]*?\n---\n/, "");
const flat = skill.replace(/\s+/g, " ");
const evalSpec = await readFile(new URL("../evals/queue/eval.yaml", import.meta.url), "utf8");

test("portable skill frontmatter and section structure stay valid and small", () => {
  const frontmatter = skill.match(/^---\n([\s\S]*?)\n---/);
  assert.ok(frontmatter);
  const keys = [...frontmatter[1].matchAll(/^([a-z][a-z-]*):/gm)].map((match) => match[1]);
  assert.deepEqual(keys, ["name", "description", "metadata"]);
  assert.match(frontmatter[1], /^name: queue$/m);
  assert.match(frontmatter[1], /^  version: "[^"\r\n]+"$/m);
  for (const heading of ["Workflow", "Workers", "Coordinator", "Safety", "Exit Criteria"]) {
    assert.ok(skill.includes(`## ${heading}`), `missing ${heading} section`);
  }
  assert.ok(body.trim().split("\n").length <= 70, "keep the queue skill near 60 lines");
  assert.ok(Math.max(...body.split("\n").map((line) => line.length)) <= 120, "wrap long lines");
  assert.doesNotMatch(skill, /[\u2013\u2014]/, "use ASCII hyphens instead of Unicode dashes");
  assert.doesNotMatch(skill, /[A-Za-z]:\\Users\\|\/Users\/[A-Za-z]/, "no workstation paths");
  assert.equal(existsSync(new URL("../references/coordination.md", import.meta.url)), false);
});

test("intake is spawn plus one list row and a one-sentence reply", () => {
  for (const phrase of [
    "`/queue` is `/spawn` plus a list",
    "do these steps and nothing else",
    "the user's words verbatim",
    "Build, test, fix, and merge it yourself",
    'workspace_type: "worktree"',
    "`create_session`",
    "Record one line",
    "project_queue",
    "project-state.json",
    "Reply in one sentence",
    "QUEUE-ADD:",
  ]) {
    assert.ok(flat.includes(phrase), `missing intake contract: ${phrase}`);
  }
});

test("workers own the merge and the coordinator stays out of the way", () => {
  assert.match(flat, /rebase on the default branch, run the repo's required checks, and merge when clean/);
  assert.match(flat, /Use no READY handoff, merge lock, coordinator `merge-tree` check, hold, or clearance request/);
  assert.match(flat, /Stay silent after each kickoff/);
  assert.match(flat, /when two workers edit the same files: tell one to go first/);
  assert.match(flat, /the item is heavy and `max_heavy_workers` \(default 2\).*unresolved launches including \[Triage\]/);
  assert.match(flat, /`\/queue status` \(optional, on request only\)/);
  for (const removed of [/release_freeze/, /velocity/i, /archive gate/i, /ready_to_merge/, /single-writer/]) {
    assert.doesNotMatch(skill, removed, `default path must not include ${removed}`);
  }
});

test("prerequisite waits require a verified pause and re-admission of the existing worker", () => {
  assert.match(flat, /Only for explicitly blocking requests from verified owned workers/);
  assert.match(flat, /verified pause.*`queued`.*retain.*owner/i);
  assert.match(flat, /prerequisite succeeds.*both limits.*`in_progress`.*resume.*never respawn/i);
});

test("completion triggers safe archival without idle subscriptions", async () => {
  assert.match(flat, /verified `done` or `cancelled`.*`archive_session`.*same turn/);
  const rules = (await readFile(new URL("../references/archive.md", import.meta.url), "utf8")).replace(/\s+/g, " ");
  assert.match(rules, /Never archive main or coordinator sessions.*empty or entirely terminal/);
  assert.match(rules, /owned.*idle.*code.*started for a specific queue item and still coordinates/);
  assert.match(rules, /untracked.*zero unpushed.*live dependencies.*preview/);
  assert.match(rules, /record.*reason.*next natural reconciliation.*never poll/i);
});

test("safety keeps intake read-only and merges behind required checks", () => {
  assert.match(flat, /During intake, never edit application code, build, commit, push, or merge/);
  assert.match(flat, /never merge with failing required checks or unresolved required reviews/);
  assert.match(flat, /When `merge_policy=ask`, ask the user once before merging/);
  assert.match(flat, /Never spawn grandchild sessions/);
});

test("evals cover spawn intake, child forwarding, overlap, and status", () => {
  const names = [...evalSpec.matchAll(/^  - name: (\S+)$/gm)].map((match) => match[1]);
  for (const name of [
    "queue-spawns-worker-and-replies-once",
    "queue-from-child-forwards-to-project",
    "queue-overlap-tells-one-to-go-first",
    "queue-status-reads-list",
  ]) {
    assert.ok(names.includes(name), `missing eval ${name}`);
  }
});

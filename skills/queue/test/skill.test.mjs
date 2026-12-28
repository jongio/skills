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
  assert.match(flat, /when two workers edit the same files: tell one to go first/i);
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
  assert.match(flat, /prior owner IDs in `description`/);
  assert.match(flat, /completion, worker stop, release or natural wake.*references\/archive\.md.*all live owned children/);
  assert.match(rules, /`get_sessions_status`.*queue history.*prior owners.*each worker independently.*`get_session`/);
  assert.match(rules, /Retain detached, foreign or uncertain sessions/);
  assert.match(rules, /busy.*retain.*worker ID.*reason.*Preserve kickoff, replacement owner and status.*Retry all checks/i);
  assert.match(rules, /untracked.*zero unpushed.*live dependencies.*preview/);
  assert.match(rules, /record.*reason.*next natural reconciliation.*never poll/i);
  assert.match(flat, /Dedupe `QUEUE-ADD:` by repo\/scope; return row ID/);
  assert.match(rules, /confirmed ID or the open issue link in the owning repo.*send receipt is insufficient/i);
  assert.match(rules, /Auto-file only with authorized `issue_tracking=auto`.*through `pr`'s Filing issues.*verify placement even on reuse.*`Later` only for unscheduled work.*Pending placement blocks cleanup/);
  assert.match(rules, /tracking fails, retain the worker with owner and retry action.*If all checks pass, call `archive_session`/);
  assert.match(rules, /every live child.*not only active rows.*retained `done` rows/);
  assert.match(rules, /worker's own turns since kickoff.*direct user request after kickoff sets its current scope.*retain until.*verified delivered/);
  assert.match(rules, /history is unreadable or incomplete.*any turn.*unresolved choice or feedback.*plain text followed by a completion/);
  assert.match(rules, /Verify every deliverable.*session files.*outside the worktree.*Retain if delivery is unverified/);
  assert.match(rules, /Immediately before `archive_session`.*`worker_archive`, live eligibility and the latest worker turn.*Retain if disabled, changed since verification or uncertain/);
  assert.match(rules, /Only an issue this worker had to resolve must be closed; verified filing-only deliverables and parent trackers.*never block/);
  assert.doesNotMatch(rules, /linked issue closed and no open PR/);
});

test("safety keeps intake read-only and merges behind required checks", () => {
  assert.match(flat, /During intake, never edit application code, build, commit, push, or merge/);
  assert.match(flat, /never merge with failing required checks or unresolved required reviews/);
  assert.match(flat, /When `merge_policy=ask`, ask the user once before merging/);
  assert.match(flat, /Never spawn grandchild sessions/);
  assert.match(flat, /File through `pr`\. Release-aware: item's release; `Later` only for unscheduled work/);
});

test("coordinator keeps release records current for read-only consumers", async () => {
  const releases = (await readFile(new URL("../references/releases.md", import.meta.url), "utf8")).replace(/\s+/g, " ");
  assert.match(flat, /Keep \[release records\]\(references\/releases\.md\) current;/);
  assert.match(flat, /`heavy`, and `release_id` when it ships in a release/);
  assert.match(flat, /for a release-only update, just update them, reply once and refill/);
  assert.match(flat, /On each wake or heartbeat, run the \[release reconcile\]\(references\/releases\.md#reconcile-on-wake\)/);
  for (const phrase of [
    "CREATE TABLE IF NOT EXISTS project_releases",
    "status TEXT NOT NULL DEFAULT 'planned'",
    "Only when `project_queue` exists and `PRAGMA table_info(project_queue)` has no `release_id` row, run",
    "`ALTER TABLE project_queue ADD COLUMN release_id TEXT DEFAULT ''`",
    "`planned`, `in_progress`, `testing`, `shipping`, `released`, or `cancelled`",
    "set `released` and record `shipped_at`",
    "For an existing `id`, keep its status and other lifecycle fields",
    "`project_releases` array in `<git-common-dir>/project-state.json`",
    "never delete release rows",
    "once its work is merged and verified on its channel",
    "Name the superseding release in `summary`",
    "move each of its `queued`, `in_progress`, or `blocked` items to the next active release",
    "Close an item only on verified completion",
    "when a later shipped release replaces an older unfinished one",
    "no `updated_at` change in 6 or more hours",
    "older than a release that is already `released`",
  ]) {
    assert.ok(releases.includes(phrase), `missing release lifecycle: ${phrase}`);
  }
  assert.doesNotMatch(releases, /[\u2013\u2014]/);
});

test("release progress and wakes roll authorized work forward without turning status into dispatch", async () => {
  const releases = (await readFile(new URL("../references/releases.md", import.meta.url), "utf8")).replace(/\s+/g, " ");
  assert.match(flat, /release progress or wake, reconcile verified outcomes, then \[refill\]\(references\/priority\.md#refill\)/);
  assert.match(flat, /\[rolling window\]\(references\/releases\.md#rolling-window\)/);
  assert.match(flat, /`\/queue status`[^.]+\. No writes\./);
  assert.match(releases, /As soon as the candidate's delivery inputs are isolated.*actively start or resume.*verification, authentication or review waits, and shipping/);
  assert.match(releases, /frozen main tip, contend for an occupied device.*Continue safe preparation in the worker's own worktree/);
  assert.match(releases, /On verified release or cancellation, advance to the next confirmed candidate and repeat at the same refill/);
  assert.match(releases, /while `sample-a` ships, start `sample-b`; when `sample-b` .* ships, start eligible `sample-c`/);
  assert.match(releases, /leave planning-only rows, `Later` issues, unapproved scope, and releases beyond the window untouched/);
  assert.match(releases, /A reservation, planning note, or issue assignment alone does not advance it/);
});

test("coordinator-managed priority puts active build work first without new authority", async () => {
  const priority = (await readFile(new URL("../references/priority.md", import.meta.url), "utf8")).replace(/\s+/g, " ");
  assert.match(flat, /\[`priority`\]\(references\/priority\.md\)/);
  assert.match(priority, /try the delivery candidate and its actual prerequisites first, then authorized work in its isolated immediate successor, then ordinary independent work/);
  for (const phrase of [
    "It never grants authority: merge, push, release, and hold rules stay exactly as they are",
    "`ALTER TABLE project_queue ADD COLUMN priority INTEGER DEFAULT 1`",
    "a row without `priority` counts as `1`",
    "Actual blockers inherit build priority",
    "Released, cancelled, or planned releases give no boost",
    "Never move an item into a release to raise its priority",
    "without `project_releases` rows every item uses its stored value, so the queue stays FIFO",
    "use lowest effective priority, then oldest enqueue time (FIFO",
    "Count reservations, unresolved launches and owned `blocked` rows",
    "requeue only with proof it did not occur",
    "A request to pause is not released capacity",
    "If none can yield safely, the build item waits",
    "Never start a new worker for it",
  ]) {
    assert.ok(priority.includes(phrase), `missing priority rule: ${phrase}`);
  }
  assert.doesNotMatch(priority, /[\u2013\u2014]/);
});

test("evals cover spawn intake, child forwarding, overlap, and status", () => {
  const names = [...evalSpec.matchAll(/^  - name: (\S+)$/gm)].map((match) => match[1]);
  for (const name of [
    "queue-spawns-worker-and-replies-once",
    "queue-from-child-forwards-to-project",
    "queue-overlap-tells-one-to-go-first",
    "queue-status-reads-list",
    "queue-tracks-release-progress",
    "queue-prioritizes-active-build-work",
    "queue-rolls-authorized-releases-during-shipping",
    "queue-reconciles-stale-superseded-release",
  ]) {
    assert.ok(names.includes(name), `missing eval ${name}`);
  }
});

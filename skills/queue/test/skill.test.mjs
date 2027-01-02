import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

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

test("workers own the merge and the coordinator stays out of the way", async () => {
  assert.match(flat, /rebase on the default branch, run the repo's required checks, and merge when clean/);
  assert.match(flat, /Use no READY handoff, merge lock, coordinator `merge-tree` check, hold, or clearance request/);
  assert.match(flat, /Stay silent after each kickoff/);
  assert.match(flat, /when two workers edit the same files: tell one to go first/);
  assert.match(flat, /the item is heavy and `max_heavy_workers` \(default 2\)[\s\S]*unresolved heavy Triage launch[\s\S]*`queued`/);
  assert.match(flat, /If `max_active_workers` \(default 4\) slots are occupied \(`in_progress` or an unresolved Triage launch\), or the item is heavy/);
  assert.match(flat, /record it as `queued` and skip step 4/);
  assert.match(flat, /`title`, `description` \(the full kickoff\), `target_repo`/);
  assert.match(flat, /`in_progress`, `queued`, or `blocked` row covers the same repo and request, reply with its ID and start nothing/);
  assert.match(flat, /When a worker finishes, set its row `done`, then start the oldest `queued` item that fits both limits \(step 4\), save the new session in its `owner_session_id`/);
  const triage = (await readFile(new URL("../references/triage.md", import.meta.url), "utf8")).replace(/\s+/g, " ");
  assert.match(triage, /Claim Go\/Investigate only when a worker slot \(`max_active_workers`\) and any needed heavy slot are free/);
  assert.match(flat, /`\/queue status` \(optional, on request only\)/);
  for (const removed of [/manager_sweep/, /release_freeze/, /velocity/i, /archive gate/i, /ready_to_merge/, /single-writer/]) {
    assert.doesNotMatch(skill, removed, `default path must not include ${removed}`);
  }
});

test("safety keeps intake read-only and merges behind required checks", () => {
  assert.match(flat, /During intake, never edit application code, build, commit, push, or merge/);
  assert.match(flat, /never merge with failing required checks or unresolved required reviews/);
  assert.match(flat, /When `merge_policy=ask`, ask the user once before merging/);
  assert.match(flat, /Never spawn grandchild sessions/);
});

test("coordinator keeps release records current for read-only consumers", async () => {
  const releases = (await readFile(new URL("../references/releases.md", import.meta.url), "utf8")).replace(/\s+/g, " ");
  assert.match(flat, /Keep \[release records\]\(references\/releases\.md\) current;/);
  assert.match(flat, /`heavy`, and `release_id` when it ships in a release/);
  assert.match(flat, /for a release-only update, just update them, reply in one sentence, and start no worker/);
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

test("evals cover spawn intake, child forwarding, overlap, and status", () => {
  const names = [...evalSpec.matchAll(/^  - name: (\S+)$/gm)].map((match) => match[1]);
  for (const name of [
    "queue-spawns-worker-and-replies-once",
    "queue-from-child-forwards-to-project",
    "queue-overlap-tells-one-to-go-first",
    "queue-status-reads-list",
    "queue-tracks-release-progress",
    "queue-reconciles-stale-superseded-release",
  ]) {
    assert.ok(names.includes(name), `missing eval ${name}`);
  }
});

test("release scenarios supply the current time and the shell ban still blocks clock lookups", async () => {
  const vallyFrom = existsSync(new URL("../node_modules/@microsoft/vally/package.json", import.meta.url))
    ? new URL("../package.json", import.meta.url)
    : new URL("../../../.github/tools/vally/package.json", import.meta.url);
  const { computeMetrics, gradeTrajectory, loadEvalSpec } = await import(
    pathToFileURL(createRequire(vallyFrom).resolve("@microsoft/vally")).href
  );
  const loaded = await loadEvalSpec(fileURLToPath(new URL("../evals/queue/eval.yaml", import.meta.url)));
  const run = (toolName, args = {}) => {
    const events = [
      { type: "turn_start", data: { turnId: "t1" } },
      { type: "tool_call", data: { toolCallId: "c1", toolName, arguments: args } },
      { type: "tool_result", data: { toolCallId: "c1", toolName, result: "ok" } },
      { type: "turn_end", data: { turnId: "t1" } },
    ];
    return { id: "trial", stimulus: { name: "test", prompt: "test" }, events,
      metrics: computeMetrics(events), output: "done", workDir: process.cwd(), metadata: {}, diff: "" };
  };
  for (const name of ["queue-tracks-release-progress", "queue-reconciles-stale-superseded-release"]) {
    const stimulus = loaded.stimuli.find((s) => s.name === name);
    assert.match(stimulus.prompt, /current time[^.]*\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z|\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z[^.]*current time/,
      `${name} must give the time so recording shipped_at and updated_at needs no command`);
    const guard = stimulus.graders.find((g) => g.type === "tool-calls");
    for (const tool of ["skill", "view", "get_sessions_status"]) {
      assert.equal((await gradeTrajectory(run(tool), [guard])).passed, true, `${name}: ${tool}`);
    }
    for (const [tool, args] of [["bash", { command: "date -u +%FT%TZ" }], ["powershell", { command: "Get-Date -Format o" }],
      ["create_session", {}], ["edit", { path: "x" }]]) {
      assert.equal((await gradeTrajectory(run(tool, args), [guard])).passed, false, `${name}: ${tool}`);
    }
  }
});

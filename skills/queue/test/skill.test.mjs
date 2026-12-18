import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const skill = (await readFile(new URL("../SKILL.md", import.meta.url), "utf8"))
  .replace(/\r\n/g, "\n");
const body = skill.replace(/^---\n[\s\S]*?\n---\n/, "");
const coordination = (
  await readFile(new URL("../references/coordination.md", import.meta.url), "utf8")
).replace(/\r\n/g, "\n");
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
    "repos_json",
    "code_root",
    "worktree_root",
    "after `queue` finishes intake, hand off serialized single-slot items directly to `go` in their isolated worktree",
    "Never run queued tasks inline in a multi-session coordinator",
    "instead of spawning wrapper subagents",
    "issue_tracking",
    "issue_ref",
    "pr_copilot_review",
    "pr_reviewers_json",
    "deduplicate and reuse any matching issue",
    "project-state.json",
    "predicted_surfaces",
    "depends_on",
    "ratchet",
    "get_sessions_status",
    "QUEUE-ADD:",
    "send_session_message",
    "never edit application code",
    "spawn uncoordinated worktrees",
    "standing scope",
    'input: { scope: "fleet" }',
    "ready_to_merge",
    'kickoff.agent',
    '"jongio-skills:dev"',
    'worker_agent',
    'omits `kickoff.agent`',
    'notify_on_idle: "always"',
    "Never run queued tasks inline",
    "model_routing_json.worker",
    "reuse that same worker session",
    "Small-branch, goal-dedup & audit-reuse discipline",
    "check active sessions and `project_queue` by topic/goal to avoid duplicates",
    "superseded release queue items",
    "Blocking defects vs. pre-existing hardening",
    "Release-freeze discipline",
    "release_freeze",
    "URL-aware confidentiality checks",
    "hash-verified local `.tools/` caches",
    "reuse the active audit session",
    "Cross-repo discovery & automatic routing",
    "avoiding duplicate launches",
    "verify the integrated cross-repo outcome",
    "git -C <worktree> status --porcelain",
    "git -C <worktree> diff --name-only origin/<default>...HEAD",
    "Shared root-cause clustering & mid-flight overlap consolidation:",
    "hold downstream symptom bugs behind the active root-cause owner",
    "without waiting for the user to prompt",
    "assign one canonical owner per shared file",
    "Bias toward parallel execution",
    "explicit file-exclusion boundaries",
    "assertively drive the backlog down to zero",
    "oldest-first FIFO",
    "resume parked `owner_session_id`",
    "check host CPU/RAM/disk health",
    "accepted_unverified_ui_platforms_json",
    "drop the faulty branch back to its worker",
    "answer_session_input",
    "in each field's `title`",
    "even in `autopilot`",
    "git worktree prune",
    '--reason "not planned"',
    "including research, architecture, audit, and triage sessions",
    "never calls `relay_session_input` or bubbles a child session's `ask_user` up to the main coordinator",
    "each child asks the user directly in its own session so the main session never hangs waiting",
    "Never call `create_session` to spawn an uncoordinated grandchild worktree",
    "Always launch queued repository tasks (including research, architecture, audits, investigations, and triage) in a writable isolated `worktree`",
    'call `create_session` with `workspace_type: "worktree"`',
    "so new worktrees start from the latest `origin/<default>`",
    "Never halt non-overlapping worktree launches during a freeze",
    "Prefix active-release session names:",
    "rename_session(force: true)",
    "release_orchestration=auto",
    "include it in the current release or wait until after the release",
    "preserve any verified `issue_ref` already supplied by an incoming `QUEUE-ADD:` or `architect` sweep message",
    "delivery-mode drift",
    "post_rebase_checks",
    "touched-path",
    "failing closed to full suites for overlapping files, schemas, manifests/lockfiles, shared contracts, or unverified disjointness",
    "updating `project_config` atomically with matching millisecond UTC `updated_at`/`changed_at` and a `velocity_tuning_history_json` `{changed_at,key,before,after,reason}` record",
    "Flag recurring queue/merge-lock serialization, broad `predicted_surfaces`, or spinning retry/polling loops to the coordinator's velocity audit",
    "exact UTC switch timestamp in `project_config`",
  ]) {
    assert.ok(normalized.includes(phrase), `missing required guidance: ${phrase}`);
  }
});

test("merge approval stays with the authorized executor across handoffs", () => {
  const rules = coordination.replace(/\s+/g, " ");
  assert.match(rules, /pre-merge handoff returns control .*explicit hold stops/);
  assert.match(rules, /authorized executor .*ask once .*card answer.*same session/);
  assert.match(rules, /batching rule per executor; never pool approvals across sessions/);
  assert.match(rules, /`relay_user_message` only for eligible direct user messages.*grant no permission/);
  assert.match(rules, /selected Q-IDs, repos, PRs or branches, exact heads, target, strategy and approved actions/);
  assert.match(rules, /Hold on conflicting, changed or unverifiable scope/);
  assert.match(rules, /`local-main`.*base OID and `local_push_policy`.*separate push approval/);
});

test("a relayed go cannot release a deferred batch or expand a one-item exception", () => {
  const intake = body.split("2. **Check overlap")[0].replace(/\s+/g, " ");
  assert.match(intake, /explicit deferrals and manual-only scope in `project_queue.description`/);
  assert.match(intake, /before intake dispatch, retry, resume, dependency promotion and scheduled launches/);
  const rules = coordination.replace(/\s+/g, " ");
  assert.match(rules, /generic `go` or broader sender guidance cannot lift a hold/);
  assert.match(rules, /`Q-01` alone leaves `Q-02` held/);
  assert.match(rules, /unrelated `Q-03` remains eligible/);
});

test("evals cover overlap holding, ratchet tagging, child-session handoff, cross-repo routing, and release-hold/audit lifecycle", () => {
  for (const name of [
    "queue-overlapping-ux-regression-with-ratchet",
    "queue-from-child-forwards-to-project",
    "queue-splits-compound-request",
    "queue-cross-repo-initial-intake",
    "queue-cross-repo-midtask-discovery",
    "queue-consolidates-shared-root-cause-overlap",
    "queue-release-hold-and-audit-disposition",
    "queue-tiered-effort-branch-split-and-resource-locks",
  ]) {
    assert.ok(evalSpec.includes(`  - name: ${name}\n`), `missing eval stimulus ${name}`);
  }
});

test("workflow covers done straggler archiving, research/audit retention, release-hold auto-drain, and stale manual queued items", async () => {
  const normalized = skill.replace(/\s+/g, " ");
  const normalizedCoord = coordination.replace(/\s+/g, " ");

  assert.ok(
    Math.max(...coordination.split("\n").map((line) => line.length)) <= 120,
    "wrap coordination.md lines to <= 120 chars",
  );
  assert.doesNotMatch(coordination, /[\u2013\u2014]/, "use ASCII hyphens in coordination.md");
  assert.doesNotMatch(
    coordination,
    /[A-Za-z]:\\Users\\|\/Users\/[A-Za-z]/,
    "no workstation paths in coordination.md",
  );

  const root = new URL("../", import.meta.url);
  for (const [docPath, text] of [
    ["../SKILL.md", skill],
    ["../references/coordination.md", coordination],
  ]) {
    for (const [, target] of text.matchAll(/\[[^\]]+\]\(([^)]+)\)/g)) {
      if (/^(?:https?:|#)/.test(target)) continue;
      const url = new URL(target.split("#")[0], new URL(docPath, import.meta.url));
      assert.ok(url.href.startsWith(root.href), `Link escapes skill: ${target}`);
      await readFile(url);
    }
  }

  for (const phrase of [
    "[coordination reference](references/coordination.md)",
    "checking `target_repo` in `issue_tracking_repos_json` first, then falling back to global `issue_tracking`",
    "reconcile unarchived `done`/`cancelled` children under the strict 3-part archive gate (`archive_session`)",
    "never auto-archiving research, review, doc-analysis, planning, or audit sessions",
    'Never report "ready to archive" on research, review, doc-analysis, planning, or audit handoffs',
    "flag stale manual-only `queued` items in `manager_sweep`",
  ]) {
    assert.ok(normalized.includes(phrase), `SKILL.md missing queue lifecycle contract: ${phrase}`);
  }

  for (const phrase of [
    "active_release_scope",
    "excluding `ready_to_merge`/`done` rows and branches whose exact `HEAD` already matches a merged PR",
    "Explicit release-hold linkage & auto-drain:",
    "even when `release_freeze` is `off`",
    "explicit release-hold linkage (or `depends_on` on the release-cut item)",
    "preserve those hold edges during promotion, auto-drain it once the linked release-cut item reaches terminal `done`/`cancelled` (and any `active_release_scope` clears)",
    "report held `ready_to_merge` items plus blocked downstream counts in sweeps when non-zero",
    "Outside `/queue` intake (on completion wakeups and `manager_sweep`), reconcile all unarchived coordinated children (from `list_sessions_and_chats`/`get_sessions_status`) whose `project_queue` row is `done` or `cancelled` (excluding scheduled automation and research/review/doc-analysis/planning/audit sessions) instead of excluding `done` rows from sweep checks",
    "Verify the 3-part archive gate",
    "verified-merged PR/code worktree",
    "unused zero-turn duplicate stub",
    "Never auto-archive research, review, doc-analysis, planning, or audit sessions",
    "even after `ask_user`, filing a tracking issue, or zero Git edits",
    "Never mark an audit/planning row `done` while actionable findings await `ask_user` or same-worktree fixes remain unmerged",
    "once dispositioned with no unmerged work, mark `done`/`cancelled` and keep the session unarchived",
    'Child sessions must never report "ready to archive" on research, review, doc-analysis, planning, or audit handoffs',
    "Flag stale `queued` items requiring manual/human action (such as physical-device checks) in `manager_sweep` so they do not sit silently unlaunched",
  ]) {
    assert.ok(normalizedCoord.includes(phrase), `coordination.md missing queue lifecycle contract: ${phrase}`);
  }
  assert.doesNotMatch(
    normalized,
    /zero-edit dispositioned/i,
    "queue SKILL.md must not allow auto-archiving zero-edit dispositioned sessions",
  );
  assert.doesNotMatch(
    normalizedCoord,
    /zero-edit dispositioned/i,
    "queue coordination.md must not allow auto-archiving zero-edit dispositioned sessions",
  );
});

test("unavailable models gate worker retries without replaying completed operations", () => {
  const rules = coordination.replace(/\s+/g, " ");
  for (const rule of [
    "inspect `last_error` and interruption",
    "Never retry or re-prompt on an unchanged failure",
    "Reconcile completed operations without replay; hold unknown outcomes",
    "Drain independent work first, then batch unresolved decisions in one `ask_user`",
    "Exclude only that owner from pre-spawn adoption",
    "require fresh worker progress after the change; message acceptance alone does not prove recovery",
    "verify the exact head, current approval and per-repo single-writer lock",
    "In `pr` mode recheck live PR and Merge Queue state",
    "in `local-main` recheck the base OID, required checks and push policy",
  ]) {
    assert.ok(rules.includes(rule), `Missing worker recovery rule: ${rule}`);
  }
});

test("workflow reconciles live GitHub PR state for idle PR-mode workers on wakeups and manager_sweep", () => {
  const normalized = skill.replace(/\s+/g, " ");
  const normalizedCoord = coordination.replace(/\s+/g, " ");

  assert.ok(
    normalized.includes(
      "reconcile live GitHub PR and Merge Queue state read-only (`gh pr view` + paginated GraphQL) before waking workers or advancing to merge per [coordination reference](references/coordination.md)",
    ),
    "SKILL.md missing live PR reconciliation pointer",
  );

  for (const phrase of [
    "idle `in_progress` and `ready_to_merge` PR-mode workers on completion wakeups and `manager_sweep`",
    "inspect live GitHub PR state read-only via `gh pr view --json` (`state`, `isDraft`, `reviewDecision`, `reviewRequests`, `statusCheckRollup`, `mergeStateStatus`, `headRefOid`) plus paginated `gh api graphql` / `--paginate` reads for `reviews` (including bodies and commit OIDs), PR conversation `comments`, and unresolved `reviewThreads`",
    "Wake the worker via `send_session_message` if CI is still running without an external gate, CI failed, new review/conversation comments or threads appeared, or merge conflicts arose",
    "Verify current-head completion for every expected reviewer (empty `reviewRequests` and matching submitted reviews on `headRefOid`, not `reviewDecision` alone), zero unresolved threads or undispositioned feedback, and fresh readiness on `headRefOid`",
    "Only when all clear, `isDraft` is `false`, and no active release-hold blocks it, advance to the merge gate (`ask_user` under `merge_policy=ask` or single-writer merge lock under `merge_policy=auto`)",
    "On `MERGED` or `CLOSED`, verify clean `git status` and `HEAD == headRefOid` before reconciling `done` or `cancelled` and archiving under the 3-part gate (if unpushed local commits diverge, keep non-terminal and confirm via `ask_user`)",
    "confirmed `cancelled` closed PR matching exact `HEAD` OID with zero unpushed local commits",
    "Stay silent on clean external waits",
  ]) {
    assert.ok(normalizedCoord.includes(phrase), `coordination.md missing queue live PR reconciliation contract: ${phrase}`);
  }
});

test("heavy retries wait for command exit and confirmed host pressure", () => {
  const rules = coordination.replace(/\s+/g, " ");
  assert.match(rules, /same host time out together.*CPU, memory and disk load.*individual failures/);
  assert.match(rules, /`is_running=false` does not prove command exit.*terminal shell result for the original command or verify its process tree exited/);
  assert.ok(rules.includes("Reattach to live commands and let them finish"));
  assert.ok(rules.includes("each live or uncertain run as a host lock holder, even without a prior token"));
  assert.ok(rules.includes("Hold each run until exit regardless of queue status"));
  assert.match(rules, /If exit is unknown.*report command exit or make a bounded follow-up check even with sweeps off/);
  assert.ok(rules.includes("release only the temporary retry lock promptly on confirmed exit"));
  assert.ok(rules.includes("only after confirming the retry never started; hold if uncertain"));
  assert.ok(rules.includes("Defer daemon shutdown, archiving and worktree removal while any affected check is live or its status is unknown"));
  assert.match(rules, /While pressure persists.*all holders clear.*`project_queue\.resource_locks` before dispatching one affected heavy retry at a time.*independent lightweight work moving/);
});

test("tiered effort escalation, branch-size splitting, shared-resource locks, touched-path default, and WSL gating", async () => {
  const normalized = skill.replace(/\s+/g, " ");
  const readme = (await readFile(new URL("../README.md", import.meta.url), "utf8"))
    .replace(/\r\n/g, "\n")
    .replace(/\s+/g, " ");

  for (const phrase of [
    "Intake branch-size split:",
    "split items spanning >2 modules or >15-20 predicted files into smaller sequential `depends_on` waves before spawning",
    "`resource_locks`",
    "explicit shared-resource serialization locks (`resource_locks`, e.g., emulators, simulators, heavy WSL builds)",
    "do not thrash the same device or VM",
    "gate launch and resumed post-rebase verification directly on active holders of a colliding lock token (kept separate from `depends_on` so ordinary locks release once the holder reaches `ready_to_merge`, `done`, or `cancelled`, reacquire before resumed checks, and never deadlock with release holds)",
    "survive queue status changes until confirmed exit or confirmed non-start",
    "never add cyclic edges",
    "WSL `/tmp` free space and VM memory headroom when applicable before launching heavy workers",
    "`medium` `reasoning_effort` default when supported",
    "Automatically escalate to `model_routing_json.worker_high`",
    "auth/security fixes, billing/entitlements, database/schema migrations, breaking cross-repo protocol cutovers, or retries after a failed `medium` run",
    "record the chosen `reasoning_effort` per queued task in `project_queue.reasoning_effort`",
    "check `PRAGMA table_info(project_queue)` and `ALTER TABLE project_queue ADD COLUMN` for missing columns, preserving existing rows",
    "`post_rebase_checks` (`touched-path` default on verified disjoint rebases, failing closed to full suites for overlapping files, schemas, manifests/lockfiles, shared contracts, or unverified disjointness; or `full`)",
  ]) {
    assert.ok(normalized.includes(phrase), `SKILL.md missing tiered-effort/split/lock contract: ${phrase}`);
  }

  for (const phrase of [
    "splitting items spanning >2 modules or >15-20 predicted files into sequential `depends_on` waves",
    "explicit shared-resource serialization locks",
    "`worker_high` (`high`)",
    "WSL `/tmp` + VM memory headroom",
  ]) {
    assert.ok(readme.includes(phrase), `README.md missing tiered-effort/split/lock note: ${phrase}`);
  }
});

test("workflow enforces idempotent pre-spawn deduplication and immediate owner_session_id persistence", async () => {
  const normalized = skill.replace(/\s+/g, " ");
  const normalizedCoord = coordination.replace(/\s+/g, " ");
  const readme = (await readFile(new URL("../README.md", import.meta.url), "utf8"))
    .replace(/\r\n/g, "\n")
    .replace(/\s+/g, " ");

  for (const phrase of [
    "Follow the idempotent pre-spawn dedup guard in [coordination reference](references/coordination.md)",
    "persist `project_queue` rows before `create_session`",
    "adopt any live child matching the Project-scoped `Q-ID`",
    "stamp `Q-ID` in child metadata",
    "persist `owner_session_id` immediately",
  ]) {
    assert.ok(normalized.includes(phrase), `SKILL.md missing pre-spawn dedup pointer: ${phrase}`);
  }

  for (const phrase of [
    "Idempotent pre-spawn dedup:",
    "Persist `project_queue` rows before `create_session`",
    "Immediately before each `create_session`, check live `list_sessions_and_chats` / `get_sessions_status` for an active/idle child matching this Project-scoped `Q-ID` (authoritative; allow non-empty `issue_ref`/`request_token` fallback only after confirming the same logical item and rejecting conflicting or terminal queue owners) and adopt its `owner_session_id` instead of spawning a duplicate",
    "Stamp the Project-scoped `Q-ID` in discoverable child metadata at creation (e.g., `create_session` `name`) and persist `owner_session_id` into `project_queue` immediately after each spawn (reconciling orphaned zero-turn duplicates on sweep)",
  ]) {
    assert.ok(normalizedCoord.includes(phrase), `coordination.md missing pre-spawn dedup contract: ${phrase}`);
  }

  for (const phrase of [
    "persisting rows before `create_session`",
    "authoritative Project-scoped `Q-ID` match - allowing non-empty `issue_ref`/`request_token` fallback only for the same logical item while rejecting conflicting or terminal owners - to adopt `owner_session_id` instead of spawning duplicates",
    "stamping the Project-scoped `Q-ID` in discoverable child metadata at creation",
    "saving `owner_session_id` immediately after each spawn",
  ]) {
    assert.ok(readme.includes(phrase), `README.md missing pre-spawn dedup note: ${phrase}`);
  }
});

test("coordinator pr-mode merge-lock instructions forbid --delete-branch", () => {
  const normalized = skill.replace(/\s+/g, " ");
  const normalizedCoord = coordination.replace(/\s+/g, " ");

  assert.ok(
    normalized.includes(
      "in `pr` mode follow the `--match-head-commit` merge-lock rule without `--delete-branch` in [coordination reference](references/coordination.md)",
    ),
    "SKILL.md missing pr-mode merge-lock --delete-branch pointer",
  );
  assert.doesNotMatch(
    normalized,
    /gh pr merge [^\n`]*--delete-branch/,
    "SKILL.md must not show gh pr merge with --delete-branch",
  );

  for (const phrase of [
    "In `pr` mode, coordinator merge-lock messages must run `gh pr merge <number> -R <owner/repo> --<strategy> --match-head-commit <full-head-OID>` without `--delete-branch`",
    "leaving guarded post-merge remote ref cleanup to `pr` stage 7 and worktree cleanup to `archive_session`",
  ]) {
    assert.ok(
      normalizedCoord.includes(phrase),
      `coordination.md missing pr-mode merge-lock --delete-branch guard: ${phrase}`,
    );
  }
  assert.doesNotMatch(
    normalizedCoord,
    /gh pr merge [^\n`]*--delete-branch/,
    "coordination.md must not show gh pr merge with --delete-branch",
  );
});

test("workflow reconciles GitHub Merge Queue state and eviction recovery", async () => {
  const normalized = skill.replace(/\s+/g, " ");
  const normalizedCoord = coordination.replace(/\s+/g, " ");
  const readme = (await readFile(new URL("../README.md", import.meta.url), "utf8"))
    .replace(/\r\n/g, "\n")
    .replace(/\s+/g, " ");

  assert.ok(
    normalized.includes(
      "reconcile live GitHub PR and Merge Queue state read-only (`gh pr view` + paginated GraphQL)",
    ),
    "SKILL.md missing Merge Queue pointer",
  );

  for (const phrase of [
    "atomic `state`/`headRefOid`/`mergeQueueEntry`/`isInMergeQueue`",
    "GitHub Merge Queue reconciliation:",
    "Check membership before wake/merge and every PR drain (including intake), staying silent while active/`OPEN` (no wake/prompt/re-enqueue/archive",
    "Verify the base branch's configured queue merge method matches the authorized strategy (hold if mismatch or unverified)",
    "Confirm prior admission (`mergeQueueEntry`) or `MERGED` before enqueueing the next approved PR",
    "Hold manual removals until explicitly released",
    "Wake the worker via `send_session_message` on confirmed eviction (`mergeQueueEntry: null` after admission; diagnose removal with `DIRTY`/`CONFLICTING` or failed queue checks)",
    "Reconcile `done` + `pr` stage 7 expected-OID remote branch cleanup + 3-part archive only on `state: MERGED`",
  ]) {
    assert.ok(
      normalizedCoord.includes(phrase),
      `coordination.md missing Merge Queue contract: ${phrase}`,
    );
  }

  assert.ok(
    readme.includes("Merge Queue `mergeQueueEntry`/`isInMergeQueue` and eviction recovery"),
    "README.md missing Merge Queue reconciliation note",
  );
});

test("workflow reuses healthy legacy/pre-Project sessions or emits manual-archive checklist", async () => {
  const normalized = skill.replace(/\s+/g, " ");
  const readme = (await readFile(new URL("../README.md", import.meta.url), "utf8"))
    .replace(/\r\n/g, "\n")
    .replace(/\s+/g, " ");

  for (const phrase of [
    "Legacy/pre-Project session migration:",
    "Because `archive_session` can only archive coordinator-created children",
    "when migrating or re-queuing unfinished work from non-child/pre-Project sessions",
    "reuse an existing healthy live session in place via `send_session_message` when its checkout, branch, and scope are safe to continue",
    "whenever a fresh coordinated worktree must be spawned instead, output a concise manual-archive checklist listing the superseded legacy session names/links so the user can archive them in one pass",
  ]) {
    assert.ok(
      normalized.includes(phrase),
      `SKILL.md missing legacy session migration contract: ${phrase}`,
    );
  }

  for (const phrase of [
    "migrating or re-queuing unfinished work from non-child/pre-Project sessions",
    "reusing healthy live sessions in place via `send_session_message` when safe or emitting a concise manual-archive checklist of superseded legacy session names/links whenever a fresh coordinated worktree is spawned",
  ]) {
    assert.ok(
      readme.includes(phrase),
      `README.md missing legacy session migration note: ${phrase}`,
    );
  }
});

test("workflow batches multiple ready_to_merge PRs into one ask_user merge card under default merge_policy=ask", async () => {
  const normalized = skill.replace(/\s+/g, " ");
  const normalizedCoord = coordination.replace(/\s+/g, " ");
  const readme = (await readFile(new URL("../README.md", import.meta.url), "utf8"))
    .replace(/\r\n/g, "\n")
    .replace(/\s+/g, " ");

  for (const phrase of [
    "under default `merge_policy=ask`, batch multiple green, reviewed/approved, merge-ready PRs in the same sweep or completion wakeup into one structured `ask_user` merge card per sweep - multi-select or approve-all with `Q-ID`, PR link, CI/review status, and merge order",
    "execute approved merges serially under the per-repo single-writer merge lock or enqueue in order under GitHub Merge Queue with exact-head pinning and re-verify/rebase when `<default>` advances",
  ]) {
    assert.ok(
      normalized.includes(phrase),
      `SKILL.md missing batched ready-PR merge contract: ${phrase}`,
    );
  }

  for (const phrase of [
    "Batched ready-PR merge approval (`merge_policy=ask`):",
    "Keep `merge_policy=ask` as the default",
    "When multiple `ready_to_merge` PRs are green, reviewed/approved (per current-head expected review and feedback disposition rules), and merge-ready in the same sweep or completion wakeup, batch them into one structured `ask_user` merge card per sweep instead of prompting one PR at a time (multi-select or approve-all with a concise per-PR summary showing `Q-ID`, PR link, CI/review status, and merge order)",
    "After user confirmation, execute approved merges serially under the per-repo single-writer merge lock (or enqueue them in order when GitHub Merge Queue serializes merges), preserving exact-head pinning (`--match-head-commit <full-head-OID>`) and re-verifying/rebasing subsequent branches when `<default>` (`main`) advances",
  ]) {
    assert.ok(
      normalizedCoord.includes(phrase),
      `coordination.md missing batched ready-PR merge contract: ${phrase}`,
    );
  }

  assert.ok(
    readme.includes(
      "batched ready-PR merge approval (one structured `ask_user` merge card per sweep under default `merge_policy=ask` with serial single-writer execution or ordered Merge Queue admission)",
    ),
    "README.md missing batched ready-PR merge approval note",
  );
});

test("scopes notify_on_idle to one-shot workers, omits on all scheduled children, and stays silent on no-op notices", async () => {
  const normalized = skill.replace(/\s+/g, " ");
  const normalizedCoord = coordination.replace(/\s+/g, " ");
  const readme = (await readFile(new URL("../README.md", import.meta.url), "utf8"))
    .replace(/\r\n/g, "\n")
    .replace(/\s+/g, " ");

  for (const phrase of [
    '`notify_on_idle: "always"` strictly on bounded one-shot workers (omit `notify_on_idle` on all scheduled/recurring child sessions created with `schedule` or owning a `save_session_automation`, not just `architect` and `manager_sweep`, and require them to report actionable findings, `QUEUE-ADD:`, or errors explicitly via `send_session_message`)',
    "Silent no-op notifications:",
    'Stay silent (emit no noisy acknowledgment turn such as `"Noted."`, `"archived"`, `"waiting"`, or `"awaiting your confirmation"`) on `"was archived"`, no-op `"finished processing"` / idle notifications, and `"Child session needs your input."` notifications whenever no queue transition, merge action, or user prompt is needed.',
    'On a `"Child session needs your input."` notification, inspect whether the child prompt is an internal operational routing question the coordinator can resolve via `answer_session_input`; if it is a user-facing `ask_user` prompt (which the child already displays directly in its own session), stay completely silent unless an independent sweep action or queue transition is also occurring.',
  ]) {
    assert.ok(
      normalized.includes(phrase),
      `SKILL.md missing notify_on_idle / silent no-op contract: ${phrase}`,
    );
  }

  for (const phrase of [
    'Scope `notify_on_idle: "always"` strictly to bounded one-shot workers; omit `notify_on_idle` on all scheduled/recurring child sessions (anything created with `schedule` or owning a `save_session_automation`, not just `architect` and `manager_sweep`) and require them to report actionable findings, `QUEUE-ADD:`, or errors explicitly via `send_session_message`.',
    'Stay silent (emit no noisy acknowledgment turn such as `"Noted."`, `"archived"`, `"waiting"`, or `"awaiting your confirmation"`) on `"was archived"`, no-op `"finished processing"` / idle notifications, and `"Child session needs your input."` notifications whenever no queue transition, merge action, or user prompt is needed.',
    'On a `"Child session needs your input."` notification, inspect whether the child prompt is an internal operational routing question the coordinator can resolve via `answer_session_input`; if it is a user-facing `ask_user` prompt (which the child already displays directly in its own session), stay completely silent unless an independent sweep action or queue transition is also occurring.',
  ]) {
    assert.ok(
      normalizedCoord.includes(phrase),
      `coordination.md missing notify_on_idle / silent no-op contract: ${phrase}`,
    );
  }

  for (const phrase of [
    'scoping `notify_on_idle: "always"` strictly to bounded one-shot workers while omitting `notify_on_idle` on all scheduled/recurring child sessions (which report actionable findings, `QUEUE-ADD:`, or errors via `send_session_message`)',
    'keeping coordinators silent on `"was archived"`, no-op `"finished processing"` / idle notifications, and user-facing `"Child session needs your input."` notifications when no internal `answer_session_input` routing, queue transition, merge action, or independent sweep action is needed',
  ]) {
    assert.ok(
      readme.includes(phrase),
      `README.md missing notify_on_idle / silent no-op note: ${phrase}`,
    );
  }
});

test("workflow surfaces batched once-per-(pr, headRefOid) approval-blocker ask_user checkpoints and stays silent once acknowledged", async () => {
  const normalized = skill.replace(/\s+/g, " ");
  const normalizedCoord = coordination.replace(/\s+/g, " ");
  const readme = (await readFile(new URL("../README.md", import.meta.url), "utf8"))
    .replace(/\r\n/g, "\n")
    .replace(/\s+/g, " ");

  for (const phrase of [
    "`approval_prompted_head_oid`",
    "surfacing a single batched once-per-`(pr, headRefOid)` `ask_user` approval-blocker card (persisted in `project_queue.approval_prompted_head_oid`) for otherwise merge-ready PRs blocked only on human reviewer or external maintainer workflow approval and staying silent on that same head once acknowledged",
  ]) {
    assert.ok(
      normalized.includes(phrase),
      `SKILL.md missing approval-blocker checkpoint contract: ${phrase}`,
    );
  }

  for (const phrase of [
    "Batched once-per-`(pr, headRefOid)` approval-blocker checkpoint:",
    "Across both idle and active `in_progress`/`ready_to_merge` PR-mode workers (read-only, without interrupting active watchers)",
    "CI green or `action_required` with completed clean Copilot review",
    "blocked ONLY on pending human reviewer approval (`reviewDecision: REVIEW_REQUIRED` or pending human `reviewRequests`) or an external maintainer workflow gate (`action_required`)",
    "project_queue.approval_prompted_head_oid",
    "PRAGMA table_info(project_queue)",
    "ALTER TABLE project_queue ADD COLUMN",
    "preserving the canonical 2-table schema",
    "surface a single batched `ask_user` card listing each item's `Q-ID`, PR link, short head SHA, CI/Copilot status, and exact missing approval",
    "`Keep waiting silently on this head until approved or changed`",
    "`Re-request / ping reviewer(s)`",
    "`Handle manually`",
    "Persist `<pr_number>:<headRefOid>` in `project_queue.approval_prompted_head_oid` once prompted/acknowledged so subsequent sweeps stay silent on that same `(pr, headRefOid)` until approval arrives (triggering merge / Merge Queue), new feedback or CI failure appears, or a new `headRefOid` is pushed",
  ]) {
    assert.ok(
      normalizedCoord.includes(phrase),
      `coordination.md missing approval-blocker checkpoint contract: ${phrase}`,
    );
  }

  assert.ok(
    readme.includes(
      "batched once-per-`(pr, headRefOid)` approval-blocker `ask_user` checkpoints (persisted in `project_queue.approval_prompted_head_oid` so subsequent sweeps stay silent on the same head once acknowledged)",
    ),
    "README.md missing approval-blocker checkpoint note",
  );
});

test("queued repository tasks default to writable isolated worktrees and forbid default read-only or chat-only spawns", () => {
  const normalized = skill.replace(/\s+/g, " ");
  for (const phrase of [
    'Always launch queued repository tasks (including research, architecture, audits, investigations, and triage) in a writable isolated `worktree` (`workspace_type: "worktree"`, never `session_kind: "chat"`, never read-only or no-edit kickoffs by default)',
    "confirm tradeoffs via `ask_user` and implement directly in the same worktree",
    "reserve read-only / no-edit restrictions strictly for explicit user read-only requests",
    'call `create_session` with `workspace_type: "worktree"` (never `branch` or `session_kind: "chat"`, and never mark the kickoff read-only or no-edit unless the user explicitly requested read-only mode)',
  ]) {
    assert.ok(
      normalized.includes(phrase),
      `SKILL.md missing writable-worktree default ratchet: ${phrase}`,
    );
  }
  assert.doesNotMatch(skill, /read-only-first gate/i);
  assert.doesNotMatch(skill, /read-only\s+(triage|research)/i);
});

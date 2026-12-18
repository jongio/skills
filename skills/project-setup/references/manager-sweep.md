# Canonical `manager_sweep` Checklist

Run this read-only-first checklist on every scheduled `manager_sweep` and
reconcile the relevant gates on every child completion wakeup. Stay silent on
clean no-op sweeps when all four checks find nothing actionable, and stay
silent (emit no noisy acknowledgment turn such as `"Noted."`, `"archived"`,
`"waiting"`, or `"awaiting your confirmation"`) on `"was archived"`, no-op
`"finished processing"` / idle notifications, and `"Child session needs your
input."` notifications whenever no queue transition, merge action, or user
prompt is needed. On a `"Child session needs your input."` notification,
inspect whether the child prompt is an internal operational routing question
the coordinator can resolve via `answer_session_input`; if it is a user-facing
`ask_user` prompt (which the child already displays directly in its own
session), stay completely silent unless an independent sweep action or queue
transition is also occurring. Scope `notify_on_idle: "always"` strictly to
bounded one-shot workers;
omit `notify_on_idle` on all scheduled/recurring child sessions (anything
created with `schedule` or owning a `save_session_automation`, not just
`architect` and `manager_sweep`) and require them to report actionable
findings, `QUEUE-ADD:`, or errors explicitly via `send_session_message`.

**User scope comes first.** Read deferrals, manual-only scope and exceptions
in `project_queue.description` for matching goals across repos before intake
dispatch, retry, resume, dependency promotion and scheduled launches. Check
renamed or split work too. A generic `go`, sender guidance, cleared dependencies
or worker recovery cannot lift a hold. Hold ambiguous matches for scoped
`ask_user` confirmation. Release only the work the user explicitly authorizes;
record that exception, preserve existing edits and keep unrelated work moving.

## Worker inventory

On primary wakeups and scheduled sweeps, skip excluded scopes entirely. Before
inspecting workers, confirm scope and holds from the primary's canonical queue.
An observer without access needs an explicitly handed-off minimal current snapshot
(primary and automation session IDs, scope, holds, owners, status, last evidence and blockers); otherwise
report the gap to the primary once and stop. Never read another session's SQLite,
create a shadow queue or infer permission from a snapshot.

Run this inventory before status filters. Combine `list_sessions_and_chats` and
`get_sessions_status` by session ID. Match `creator_session_id` or
`coordinating_creator_session_id` to the primary, then join both ways with
`owner_session_id`. Flag missing or conflicting owners and unqueued task workers,
including renamed workers. Exclude registered automation sessions by stable ID
from unqueued alerts. Never adopt same-repo peers or infer ownership from names.

For each permitted blocked or idle worktree, even with no PR or a cached count
of zero, run `git --no-optional-locks -C <worktree> status --porcelain --untracked-files=all`.
Compare staged, unstaged and untracked paths, actual `HEAD` and live PR state
against the last report. A diff alone misses untracked files. If unavailable,
mark evidence unknown. On the same `HEAD`, detect edits at the same path and status
by comparing compact local content fingerprints of permitted changed files (index
and worktree, including untracked files). Treat unavailable fingerprints as unknown;
never transmit file contents.

Observers remain read-only. Even with no inventory drift, finish all applicable
read-only checks below, including stale manual-only items without workers.
Send new or changed drift and actionable findings once to the primary via
`send_session_message` with the item or worker, evidence and next blocker.
Keep unchanged waits silent. Stop before any mutation.
The primary records changes and preserves holds and all recovery, approval and archive gates.

## Merge approval

A handoff returns control to the coordinator. An explicit hold blocks even
`merge_policy=auto` until released. Choose the authorized executor first:
only that session may ask via `ask_user` and act on its answer. Ask once,
including when only the worker can execute. Agent messages and relays grant
no permission; use `relay_user_message` only for verified direct user messages
with a source ID.

Before each merge or retry under the per-repo single-writer lock, refresh
readiness, approval and all gates. Bind approval to selected Q-IDs, repos,
PRs or branches, exact heads, target, strategy and actions. Hold changed,
conflicting or unverifiable scope for user confirmation. Recheck live CI,
reviews and Merge Queue in `pr`; in `local-main` verify base OID, required
checks and `local_push_policy` (`ask` requires separate push consent).

## Worker recovery

Before waking, retrying or handing off on any sweep or event, check
`get_session.last_error` and interruption. Group only confirmed unavailable
models by model and cause; interruption alone is inconclusive. Check worktree,
queue and remote state. Never replay completed work; hold unknown outcomes
and respect active Merge Queue waits.

Record owner, error and decision in Project state. Do not retry or re-prompt
unchanged failures. Drain independent work, then batch Q-ID, worker, model and
impact in one `ask_user`: switch the existing worker manually, authorize
replacement or hold. Spawn defaults do not change existing workers.
Preserve edits, state and schedules. Before replacement, stop the old writer,
prevent queued messages or schedules from restarting it, and mark only that
owner superseded and excluded from adoption. Require fresh worker progress
after the switch or replacement before retrying; message acceptance is insufficient.

## 1. Overlap and Execution Velocity Checks

- Inspect active child worktrees read-only (`git -C <worktree> status
  --porcelain --untracked-files=all` and `git -C <worktree> diff --name-only
  origin/<default>...HEAD`, or `<default>...HEAD` in local-only repos; use
  `get_changes_overview` or child reports for remote sessions) against
  `project_queue.predicted_surfaces` and root-cause reports.
- Consolidate concrete file, contract, or shared-outage collisions proactively:
  assign one canonical owner per shared file or deploy fix, steer overlapping
  siblings via `send_session_message`, and update `project_queue.depends_on`.
- Run the [velocity audit](velocity-audit.md). Apply evidence-backed
  reversible tuning and report it; keep healthy sweeps silent.

## 2. `ready_to_merge` Drain and Release-Hold Verification

- **Live GitHub PR state reconciliation (PR mode):** For idle `in_progress` and
  `ready_to_merge` workers when `delivery_mode=pr`, inspect live PR state
  read-only via `gh pr view --json` (`state`, `isDraft`, `reviewDecision`,
  `reviewRequests`, `statusCheckRollup`, `mergeStateStatus`, `headRefOid`) plus
  paginated `gh api graphql` / `--paginate` reads for `reviews` (including
  review bodies and commit OIDs), PR conversation `comments`, and unresolved
  `reviewThreads` (reading `state`, `headRefOid`, and Merge Queue
  `mergeQueueEntry` and `isInMergeQueue` in the same GraphQL response so a
  mid-sweep merge cannot be mistaken for an open eviction):
  - **GitHub Merge Queue reconciliation:** Evaluate live queue membership
    before every PR drain (including intake) and before the generic wake and
    merge rules below, skipping active entries. When a PR has an active
    `mergeQueueEntry` (`isInMergeQueue: true`) while `state` remains `OPEN`,
    treat it as enqueued and stay silent even if a check fails while GitHub is
    still processing the entry: do not wake the worker, emit duplicate
    `ask_user` merge prompts, re-enqueue via `gh pr merge`, mark `done`, delete
    remote branches, or archive the session prematurely. When `manager_sweep` is
    `off`, keep the worker or a quiet follow-up owner tracking admitted PRs
    until they reach `MERGED`, `CLOSED`, or removal so recovery and dependent
    work do not stall. Before admitting a PR to a Merge Queue, verify the base
    branch's configured queue merge method matches the authorized strategy and
    hold the PR if it differs or cannot be verified. When GitHub Merge Queue
    serializes merges on `<default>`, allow multiple approved PRs to be
    enqueued in order after confirming the preceding PR has an active
    `mergeQueueEntry` or has already reached `MERGED` (no need to wait for an
    active entry to merge). Once an admitted PR is no longer queued
    (`mergeQueueEntry: null` / `isInMergeQueue: false` while still `OPEN` after
    admission), inspect the latest removal event/reason (using
    `DIRTY`/`CONFLICTING` or failed queue checks to diagnose the confirmed
    removal, not as proof of eviction while still queued): hold manually
    removed PRs until explicitly released, and on a confirmed eviction wake the
    worker via `send_session_message` to rebase or fix the failing checks and
    require fresh readiness before re-enqueueing (except innocent PRs confirmed
    unrelated to a `merge_group` flake/failure, handled below). Reconcile `done`, atomic
    expected-OID remote branch cleanup (delegated to `pr` stage 7 to honor any
    keep-branch choice when not auto-deleted by GitHub), and the 3-part archive
    gate ONLY after `state: MERGED`.
  - **`merge_group` CI monitoring and fix-ownership deduplication:** Inspect
    recent failed `merge_group` workflow runs alongside default-branch (`push`)
    CI runs during scheduled sweeps, pinning CI diagnostic source/diff reads for
    failed `merge_group` runs to the failed run's `head_sha` (keeping the
    default-branch sweep checkpoint separate). Before queuing or launching any
    CI/flake repair, skip historical failures already resolved by completed or
    merged fixes or recorded resolutions, and check whether anyone is already
    working on the failure across active `project_queue` items, open PRs with
    actual non-empty diffs (ignoring 0-file draft placeholders), and assigned
    open issues. If unowned, queue/launch a `ratchet=true` fix. Regardless of
    ownership, re-enqueue innocent evicted PRs once confirmed unrelated to their
    diff and safe to queue (immediately for transient flakes, or after the
    blocking `<default>` fix merges for deterministic failures).
  - For non-queued `OPEN` PRs: Wake the worker via `send_session_message` if CI
    is still running without an external gate, if CI failed, if new review
    comments, review-body findings, PR conversation comments, or unresolved
    `reviewThreads` appeared, or if merge conflicts arose (`mergeStateStatus`
    conflicting/dirty).
  - Verify current-head completion for every expected reviewer (empty
    `reviewRequests` and matching submitted reviews on `headRefOid`, not
    aggregate `reviewDecision` alone), zero unresolved `reviewThreads` or
    undispositioned review/conversation feedback, and a fresh readiness check
    on `headRefOid`. Only when checks, expected current-head reviews,
    approvals, feedback disposition, and fresh readiness are clear, `isDraft`
    is `false`, and no active release-hold linkage blocks it, advance to the
    merge gate (`ask_user` under `merge_policy=ask` or per-repo single-writer
    merge lock under `merge_policy=auto`).
  - **Merge card (`merge_policy=ask`, default):** On sweep or completion,
    batch eligible `ready_to_merge` PRs in one `ask_user` per executor
    (multi-select or approve-all: Q-ID, PR link, CI/review status, merge order).
    Run approved merges serially under the per-repo lock or enqueue in order.
    Pin `--match-head-commit <full-head-OID>` and re-verify/rebase remaining
    branches when `<default>` advances.
  - When `state` is `MERGED` or `CLOSED`, check `git status` and compare local
    `HEAD` against the PR's `headRefOid` before marking the row terminal: only
    when `git status` is clean and `HEAD` matches `headRefOid` (zero unpushed
    local commits), reconcile `project_queue` to `done` (`MERGED`) or
    `cancelled` (`CLOSED`) and run the 3-part archive gate below to call
    `archive_session`; if unpushed local commits diverge from `headRefOid`,
    keep the row non-terminal and confirm via `ask_user` before marking
    terminal or archiving.
- **Approval blockers:** Check idle and active `in_progress`/`ready_to_merge`
  PRs read-only without interrupting watchers. Workers notify the coordinator
  via `send_session_message` once per PR/head even with `manager_sweep=off`.
  Verify live state: non-draft, non-queued `OPEN`, expected bot/Copilot reviews
  clean on this head, no conflicts or outstanding feedback/threads, CI green
  except for a maintainer gate. Only human approval (`REVIEW_REQUIRED` or
  human `reviewRequests`) or workflow `action_required` may remain.
  Check `project_queue.approval_prompted_head_oid` (apply the skill's missing
  column migration first). For unmatched `<pr_number>:<headRefOid>` keys,
  the coordinator batches one `ask_user`: Q-ID, PR link, short SHA, CI/Copilot
  status and missing reviewer or gate. Offer silent wait, ping or manual
  handling. Save each key when prompted; stay silent on unchanged waits.
  Reconcile approvals, feedback, failures or new heads normally. This card
  never authorizes a merge.
- Drain eligible `ready_to_merge` branches through the per-repo single-writer
  merge lock (in `pr` mode, coordinator merge-lock messages must run
  `gh pr merge <number> -R <owner/repo> --<strategy> --match-head-commit <full-head-OID>`
  without `--delete-branch`, leaving guarded post-merge remote ref cleanup to
  `pr` stage 7 and worktree cleanup to `archive_session`), promote unblocked
  `blocked` rows to `queued` (preserving active
  release-hold `depends_on` edges), resume unblocked `owner_session_id`
  workers, and launch ready FIFO `queued` items up to `max_parallel_workers`.
  Before calling `create_session` for any ready `queued` row, verify the row is
  persisted in `project_queue`, check live `list_sessions_and_chats` /
  `get_sessions_status` for an active/idle child matching this Project-scoped
  `Q-ID` (authoritative; allow non-empty `issue_ref`/`request_token` fallback
  only after confirming the same logical item and rejecting conflicting or
  terminal queue owners) and adopt its `owner_session_id` instead of spawning a
  duplicate, stamp the Project-scoped `Q-ID` in discoverable child metadata at
  creation (e.g., `create_session` `name`), and persist `owner_session_id` into
  `project_queue` immediately after each spawn (reconciling orphaned zero-turn
  duplicates under the 3-part archive gate below).
- When a `ready_to_merge` branch is deferred past an active release scope
  (even when `release_freeze` is `off` or `release_orchestration` is `manual`),
  require explicit release-hold linkage (a recorded release-hold marker or
  `depends_on` on the release-cut item) so deferred branches never sit silently
  unlinked.
- Auto-drain release-held `ready_to_merge` branches only after the linked
  release-cut item reaches terminal `done`/`cancelled` (and, when
  `active_release_scope` is set, after that scope also clears).
- Whenever held `ready_to_merge` items or blocked downstream queue counts are
  non-zero, report both counts explicitly in the sweep update.

## 3. `done`/`cancelled` Straggler Cleanup and Research/Audit Retention

- First inspect open audit/planning sessions whose actionable findings have all
  been dispositioned (follow-ups queued in `project_queue`, tracking issue
  filed, implemented, or declined): if approved fixes are being implemented in
  the same worktree, keep the row non-terminal (`in_progress`/`ready_to_merge`)
  until normal delivery checks pass. Otherwise, once zero actionable findings
  await `ask_user` and no same-worktree implementation commits/PR remain
  unmerged, mark the `project_queue` row `done` (or `cancelled` if declined)
  while keeping the session open and unarchived until the user explicitly asks
  to archive it.
- Inspect all unarchived coordinated children from `list_sessions_and_chats`
  and `get_sessions_status` whose `project_queue` row is `done` or `cancelled`,
  excluding scheduled automation sessions (such as `manager_sweep` or
  `architect_automation`) and excluding research, review, doc-analysis,
  planning, and audit sessions.
- Keep the unhanded-off-commit check (`git -C <worktree> rev-list --count
  <base>..HEAD`) scoped to idle `in_progress` worktrees (excluding
  `ready_to_merge`/`done` rows and branches whose exact `HEAD` already matches
  a merged PR), and run this separate straggler reconciliation pass so `done`
  and `cancelled` code/PR rows are never excluded from archive cleanup.
- Before archiving each eligible straggler (even when already marked `done` or
  `cancelled`), let `<base>` be `origin/<default>` when an `origin` remote
  exists (or local `<default>` in local-only repos), stop worktree-local
  background build daemons before archiving, and verify the 3-part archive
  gate:
  1. `get_session` confirms `idle` (never archive a `busy` child on an interim
     `handoff`).
  2. Clean `git status` plus one of: a verified-merged PR/code worktree
     (`git rev-list --count <base>..HEAD == 0` and
     `git merge-base --is-ancestor`, or a merged PR matching the child's exact
     `HEAD` OID), a confirmed `cancelled` closed PR whose `headRefOid` matches
     the child's exact `HEAD` OID with zero unpushed local commits, or an
     unused zero-turn duplicate stub.
  3. Zero open work or undispositioned findings remain, and zero pending
     inputs/questions or attached automations exist.
- Call `archive_session` immediately once all three checks pass (or remove
  verified merged worktrees, run `git worktree prune`, and delete merged local
  branches when `archive_session` is unavailable).
- **Research/review/doc-analysis/planning/audit retention rule:** Never
  auto-archive research, review, doc-analysis, planning, or audit sessions
  automatically (even after the user responds to `ask_user`, files a tracking
  issue, or the worktree has zero Git edits) - keep them open until the user
  explicitly asks to archive them. Keep an audit or planning row non-terminal
  (do not mark it `done`) while any actionable finding still awaits user
  disposition via `ask_user` (including partial dispositions) or while approved
  same-worktree fixes have an unmerged implementation PR or commits. Once all
  actionable findings are dispositioned and no same-worktree implementation
  work remains unmerged, mark the row `done` (or `cancelled` if declined) and
  leave the session unarchived. Child sessions must never report "ready to
  archive" on research, review, doc-analysis, planning, or audit handoffs.
- **Legacy/pre-Project session migration:** Because `archive_session` can only
  archive coordinator-created children, when migrating or re-queuing unfinished
  work from non-child/pre-Project sessions, reuse an existing healthy live
  session in place via `send_session_message` when its checkout, branch, and
  scope are safe to continue; whenever a fresh coordinated worktree must be
  spawned instead, output a concise manual-archive checklist listing the
  superseded legacy session names/links so the user can archive them in one
  pass.

## 4. Stale Manual-Only `queued` Items

- Check `queued` rows that have sat unlaunched across sweeps because they
  require manual or human action (such as physical-device verification,
  hardware-in-the-loop checks, external approvals, or manual account setup).
- Flag stale manual-only `queued` items in the sweep update with their queue
  ID, required human action, and age so they never sit silently unlaunched.

## 5. Architect Automation Sweep Contract

- Compare the selected target ref's OID against the last successfully swept
  target ref OID, refresh live `push` + failed `merge_group` CI runs, and
  persist (`last_ci_run_id`, `last_ci_status`, `last_ci_conclusion`,
  `last_ci_checked_oid`).
- Short-circuit silently when unchanged unless a live velocity stall exists or
  any applicable remote default-branch CI workflow is not `completed` + passing
  or unaudited or unaudited failed `merge_group` runs exist, re-checking
  `queued`/`in_progress` on unchanged OID, diagnosing failed logs with
  `file:line`, and auditing newly completed runs' latency/flakes before
  returning silently.
- Without `git fetch` in read-only multi-repo sessions, check
  `origin/<default>` via `gh api`/`git ls-remote`, compare
  `git -C <local_path> rev-parse HEAD` to `audited_oid`, and read at
  `audited_oid` (`gh api .../contents/<path>?ref=<oid>` or
  `git show <oid>:<path>`) unless `HEAD == audited_oid` and cited paths are
  clean; for failed `merge_group` runs, pin CI diagnostic source/diff reads to
  the run's `head_sha`, keeping the default-branch checkpoint separate.
- Recommend `context_tier: "long_context"` when supported and targeted per-file
  diffs over full raw patches for long-lived multi-repo sessions. Report
  `issue_ref` via `send_session_message` with `purpose: "handoff"`
  (findings/backlog) or `purpose: "error"` (broken sweeps/blockers), staying
  silent when clean.

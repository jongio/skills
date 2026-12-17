# Canonical `manager_sweep` Checklist

Run this read-only-first checklist on every scheduled `manager_sweep` and
reconcile the relevant gates on every child completion wakeup. Stay silent on
clean no-op sweeps when all four checks find nothing actionable.

## 1. Overlap and Execution Velocity Checks

- Inspect active child worktrees read-only (`git -C <worktree> status
  --porcelain --untracked-files=all` and `git -C <worktree> diff --name-only
  origin/<default>...HEAD`, or `<default>...HEAD` in local-only repos; use
  `get_changes_overview` or child reports for remote sessions) against
  `project_queue.predicted_surfaces` and root-cause reports.
- Consolidate concrete file, contract, or shared-outage collisions proactively:
  assign one canonical owner per shared file or deploy fix, steer overlapping
  siblings via `send_session_message`, and update `project_queue.depends_on`.
- Run the [velocity audit](velocity-audit.md) checks for `reasoning_effort`
  drag, `context_tier` compaction pressure, redundant post-rebase full suites,
  and queue/merge-lock/retry stalls; propose tuning via `ask_user` without
  mutating `project_config` silently.

## 2. `ready_to_merge` Drain and Release-Hold Verification

- **Live GitHub PR state reconciliation (PR mode):** For idle `in_progress` and
  `ready_to_merge` workers when `delivery_mode=pr`, inspect live PR state
  read-only via `gh pr view --json` (`state`, `isDraft`, `reviewDecision`,
  `reviewRequests`, `statusCheckRollup`, `mergeStateStatus`, `headRefOid`) plus
  paginated `gh api graphql` / `--paginate` reads for `reviews` (including
  review bodies and commit OIDs), PR conversation `comments`, and unresolved
  `reviewThreads`:
  - Wake the worker via `send_session_message` if CI is still running without
    an external gate, if CI failed, if new review comments, review-body
    findings, PR conversation comments, or unresolved `reviewThreads` appeared,
    or if merge conflicts arose (`mergeStateStatus` conflicting/dirty).
  - Verify current-head completion for every expected reviewer (empty
    `reviewRequests` and matching submitted reviews on `headRefOid`, not
    aggregate `reviewDecision` alone), zero unresolved `reviewThreads` or
    undispositioned review/conversation feedback, and a fresh readiness check
    on `headRefOid`. Only when checks, expected current-head reviews,
    approvals, feedback disposition, and fresh readiness are clear, `isDraft`
    is `false`, and no active release-hold linkage blocks it, advance to the
    merge gate (`ask_user` under `merge_policy=ask` or per-repo single-writer
    merge lock under `merge_policy=auto`).
  - When `state` is `MERGED` or `CLOSED`, check `git status` and compare local
    `HEAD` against the PR's `headRefOid` before marking the row terminal: only
    when `git status` is clean and `HEAD` matches `headRefOid` (zero unpushed
    local commits), reconcile `project_queue` to `done` (`MERGED`) or
    `cancelled` (`CLOSED`) and run the 3-part archive gate below to call
    `archive_session`; if unpushed local commits diverge from `headRefOid`,
    keep the row non-terminal and confirm via `ask_user` before marking
    terminal or archiving.
  - Stay silent when an idle PR worker is legitimately waiting on an external
    maintainer workflow approval or review with no new failures, review-body or
    conversation comments, unresolved threads, conflicts, or state changes.
- Drain eligible `ready_to_merge` branches through the per-repo single-writer
  merge lock, promote unblocked `blocked` rows to `queued` (preserving active
  release-hold `depends_on` edges), resume unblocked `owner_session_id`
  workers, and launch ready FIFO `queued` items up to `max_parallel_workers`.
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

## 3. `done`/`cancelled` Straggler Cleanup and Post-Disposition Audit Archiving

- First inspect open audit/planning sessions whose actionable findings have all
  been dispositioned; only after the full 3-part archive gate passes (`idle`,
  clean `git status`, zero unmerged commits, zero open work/undispositioned
  findings, and zero pending inputs/automations), mark the row `done` (or
  `cancelled` if declined) so it enters straggler cleanup below.
- Inspect all unarchived coordinated children from `list_sessions_and_chats`
  and `get_sessions_status` whose `project_queue` row is `done` or `cancelled`,
  excluding scheduled automation sessions (such as `manager_sweep` or
  `architect_automation`).
- Keep the unhanded-off-commit check scoped to `in_progress` worktrees, and
  run this separate straggler reconciliation pass so `done` and `cancelled`
  rows are never excluded from archive cleanup.
- Before archiving each straggler (even when already marked `done` or
  `cancelled`), let `<base>` be `origin/<default>` when an `origin` remote
  exists (or local `<default>` in local-only repos) and verify the 3-part
  archive gate:
  1. `get_session` confirms `idle` (never archive a `busy` child).
  2. Clean `git status` plus either (`git rev-list --count <base>..HEAD == 0`
     and `git merge-base --is-ancestor`), a merged PR matching the child's
     exact `HEAD` OID, a confirmed `cancelled` closed PR whose `headRefOid`
     matches the child's exact `HEAD` OID with zero unpushed local commits, or
     a zero-edit dispositioned audit/planning session with
     `git rev-list --count <base>..HEAD == 0`.
  3. Zero open work or undispositioned findings remain, and zero pending
     inputs/questions or attached automations exist.
- Call `archive_session` immediately once all three checks pass (or remove
  verified merged worktrees, run `git worktree prune`, and delete merged local
  branches when `archive_session` is unavailable).
- **Audit/planning disposition rule:** Keep an audit or planning row open (do
  not mark it `done`) while any actionable finding still awaits user
  disposition via `ask_user` (including partial dispositions). Once all
  actionable findings are dispositioned (follow-ups queued in `project_queue`,
  implemented, or declined) and the full 3-part archive gate passes (`idle`,
  clean `git status`, zero unmerged commits, zero open work/undispositioned
  findings, zero pending inputs/automations), mark the row `done` (or
  `cancelled` if declined) and call `archive_session` immediately, enforcing
  cleanup on the next `manager_sweep`.

## 4. Stale Manual-Only `queued` Items

- Check `queued` rows that have sat unlaunched across sweeps because they
  require manual or human action (such as physical-device verification,
  hardware-in-the-loop checks, external approvals, or manual account setup).
- Flag stale manual-only `queued` items in the sweep update with their queue
  ID, required human action, and age so they never sit silently unlaunched.

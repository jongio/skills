# Queue Coordination Reference

Self-contained operational checklists for coordinator wakeups, `manager_sweep`
draining, PR and Merge Queue reconciliation, idempotent spawning, release holds,
and child archiving. Scope `notify_on_idle: "always"` strictly to bounded
one-shot workers; omit `notify_on_idle` on all scheduled/recurring child
sessions (anything created with `schedule` or owning a
`save_session_automation`, not just `architect` and `manager_sweep`) and
require them to report actionable findings, `QUEUE-ADD:`, or errors explicitly
via `send_session_message`. Stay silent (emit no noisy acknowledgment turn such
as `"Noted."`, `"archived"`, `"waiting"`, or `"awaiting your confirmation"`) on
`"was archived"`, no-op `"finished processing"` / idle notifications, and
`"Child session needs your input."` notifications whenever no queue transition,
merge action, or user prompt is needed. On a `"Child session needs your input."`
notification, inspect whether the child prompt is an internal operational
routing question the coordinator can resolve via `answer_session_input`; if it
is a user-facing `ask_user` prompt (which the child already displays directly
in its own session), stay completely silent unless an independent sweep action
or queue transition is also occurring.

## User scope

Before dispatch, retry, resume, dependency promotion or a scheduled launch,
read the user's deferrals, manual-only instructions and exceptions in
`project_queue.description`. Match the work by goal and affected scope across
repos, including renamed, split or requeued tasks. Carry the original scope
forward without overwriting existing notes or edits. A generic `go` or broader
sender guidance cannot lift a hold. Use the user's actual words in a relay.

Keep held work out of automatic drains even when dependencies clear or a
worker recovers. Hold ambiguous matches for scoped `ask_user` confirmation.
Record only the user's specific exception and recheck normal readiness gates.
For example, if the user deferred `Q-01` and `Q-02`, authorizing `Q-01` alone
leaves `Q-02` held; unrelated `Q-03` remains eligible.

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

## 1. Live GitHub PR and Merge Queue Reconciliation (PR Mode)

- Inspect idle non-archived `in_progress` worktrees (excluding
  `ready_to_merge`/`done` rows and branches whose exact `HEAD` already matches
  a merged PR) for unhanded-off commits or delivery-mode drift (such as open
  PRs in `local-main`) and recover errored/drifted workers.
- For idle `in_progress` and `ready_to_merge` PR-mode workers on completion
  wakeups and `manager_sweep`, inspect live GitHub PR state read-only via
  `gh pr view --json` (`state`, `isDraft`, `reviewDecision`, `reviewRequests`,
  `statusCheckRollup`, `mergeStateStatus`, `headRefOid`) plus paginated
  `gh api graphql` / `--paginate` reads for `reviews` (including bodies and
  commit OIDs), PR conversation `comments`, and unresolved `reviewThreads`,
  reading atomic `state`/`headRefOid`/`mergeQueueEntry`/`isInMergeQueue` in the
  same GraphQL response.
- **GitHub Merge Queue reconciliation:** Check membership before wake/merge and
  every PR drain (including intake), staying silent while active/`OPEN` (no
  wake/prompt/re-enqueue/archive, even if a check fails while GitHub is still
  processing the entry). Verify the base branch's configured queue merge method
  matches the authorized strategy (hold if mismatch or unverified). Confirm
  prior admission (`mergeQueueEntry`) or `MERGED` before enqueueing the next
  approved PR. Hold manual removals until explicitly released. Wake the worker
  via `send_session_message` on confirmed eviction (`mergeQueueEntry: null`
  after admission; diagnose removal with `DIRTY`/`CONFLICTING` or failed queue
  checks) to rebase/fix and require fresh readiness before re-enqueueing.
  Reconcile `done` + `pr` stage 7 expected-OID remote branch cleanup + 3-part
  archive only on `state: MERGED`.
- **Non-queued `OPEN` PRs:** Wake the worker via `send_session_message` if CI
  is still running without an external gate, CI failed, new review/conversation
  comments or threads appeared, or merge conflicts arose. Verify current-head
  completion for every expected reviewer (empty `reviewRequests` and matching
  submitted reviews on `headRefOid`, not `reviewDecision` alone), zero
  unresolved threads or undispositioned feedback, and fresh readiness on
  `headRefOid`. Only when all clear, `isDraft` is `false`, and no active
  release-hold blocks it, advance to the merge gate (`ask_user` under
  `merge_policy=ask` or single-writer merge lock under `merge_policy=auto`).
- **Merge card (`merge_policy=ask`, default):** On sweep or completion,
  batch eligible `ready_to_merge` PRs in one `ask_user` per executor
  (multi-select or approve-all: Q-ID, PR link, CI/review status, merge order).
  Run approved merges serially under the per-repo lock or enqueue in order.
  Pin `--match-head-commit <full-head-OID>` and re-verify/rebase remaining
  branches when `<default>` advances.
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
- **`pr`-mode merge-lock rule:** In `pr` mode, coordinator merge-lock messages
  must run
  `gh pr merge <number> -R <owner/repo> --<strategy> --match-head-commit <full-head-OID>`
  without `--delete-branch`, leaving guarded post-merge remote ref cleanup to
  `pr` stage 7 and worktree cleanup to `archive_session`.
- **`MERGED` / `CLOSED` reconciliation:** On `MERGED` or `CLOSED`, verify clean
  `git status` and `HEAD == headRefOid` before reconciling `done` or
  `cancelled` and archiving under the 3-part gate (if unpushed local commits
  diverge, keep non-terminal and confirm via `ask_user`).

## 2. Idempotent Pre-Spawn Deduplication

- **Idempotent pre-spawn dedup:** Persist `project_queue` rows before
  `create_session`.
- Immediately before each `create_session`, check live
  `list_sessions_and_chats` / `get_sessions_status` for an active/idle child
  matching this Project-scoped `Q-ID` (authoritative; allow non-empty
  `issue_ref`/`request_token` fallback only after confirming the same logical
  item and rejecting conflicting or terminal queue owners) and adopt its
  `owner_session_id` instead of spawning a duplicate.
- Stamp the Project-scoped `Q-ID` in discoverable child metadata at creation
  (e.g., `create_session` `name`) and persist `owner_session_id` into
  `project_queue` immediately after each spawn (reconciling orphaned zero-turn
  duplicates on sweep).

## 3. 3-Part Archive Gate, Straggler Cleanup, and Audit Retention

- Outside `/queue` intake (on completion wakeups and `manager_sweep`),
  reconcile all unarchived coordinated children (from
  `list_sessions_and_chats`/`get_sessions_status`) whose `project_queue` row is
  `done` or `cancelled` (excluding scheduled automation and
  research/review/doc-analysis/planning/audit sessions) instead of excluding
  `done` rows from sweep checks.
- Verify the 3-part archive gate before calling `archive_session`:
  1. `idle` (`get_session` confirms `idle`, never `busy`),
  2. clean `git status` + verified-merged PR/code worktree
     (`origin/<default>..HEAD == 0` or local `<default>..HEAD == 0` / merged
     exact-HEAD PR), confirmed `cancelled` closed PR matching exact `HEAD` OID
     with zero unpushed local commits, or unused zero-turn duplicate stub,
  3. zero open work/findings and zero pending inputs/automations.
- Call `archive_session` immediately once all three checks pass (or remove
  verified merged worktrees, run `git worktree prune`, and delete merged local
  branches when `archive_session` is unavailable).
- **Never auto-archive research, review, doc-analysis, planning, or audit
  sessions** (even after `ask_user`, filing a tracking issue, or zero Git
  edits) - keep them open until the user explicitly asks. Never mark an
  audit/planning row `done` while actionable findings await `ask_user` or
  same-worktree fixes remain unmerged; once dispositioned with no unmerged
  work, mark `done`/`cancelled` and keep the session unarchived. Child sessions
  must never report "ready to archive" on research, review, doc-analysis,
  planning, or audit handoffs.
- **Legacy/pre-Project session migration:** Because `archive_session` can only
  archive coordinator-created children, when migrating or re-queuing unfinished
  work from non-child/pre-Project sessions, reuse an existing healthy live
  session in place via `send_session_message` when its checkout, branch, and
  scope are safe to continue; whenever a fresh coordinated worktree must be
  spawned instead, output a concise manual-archive checklist listing the
  superseded legacy session names/links so the user can archive them in one
  pass.

## 4. Release-Hold Linkage, Auto-Drain, and Stale Manual Items

- **Explicit release-hold linkage & auto-drain:** When a `ready_to_merge`
  branch is deferred past an active release scope (even when `release_freeze`
  is `off`), require explicit release-hold linkage (or `depends_on` on the
  release-cut item), preserve those hold edges during promotion, auto-drain it
  once the linked release-cut item reaches terminal `done`/`cancelled` (and any
  `active_release_scope` clears), and report held `ready_to_merge` items plus
  blocked downstream counts in sweeps when non-zero.
- When opt-in `release_orchestration=auto` is set, audit
  merged-since-last-release and active/queued sessions, confirm risky scope via
  `ask_user`, save `active_release_scope`, drain included sessions, and clear
  `release_freeze` and `active_release_scope` on ship.
- Flag stale `queued` items requiring manual/human action (such as
  physical-device checks) in `manager_sweep` so they do not sit silently
  unlaunched.

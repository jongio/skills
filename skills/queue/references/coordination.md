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

## Heavy local checks

When heavy checks across worktrees on the same host time out together, inspect
CPU, memory and disk load and isolate individual failures before attributing
timeouts to contention. Before retrying or freeing capacity, verify each run:
agent idle or `is_running=false` does not prove command exit. Use the owning
worker's terminal shell result for the original command or verify its process
tree exited. Check process identity and log progress; a timeout or quiet log
cannot prove exit. Reattach to live commands and let them finish.

Scheduled sweeps report runs and retry candidates to the primary coordinator.
Only the primary records each live or uncertain run as a host lock holder,
even without a prior token. Hold each run until exit regardless of queue status.
If exit is unknown, require the worker to report command exit or make a bounded
follow-up check even with sweeps off. Flag unresolved holds; release only the
temporary retry lock promptly on confirmed exit. If dispatch fails, release the
reservation only after confirming the retry never started; hold if uncertain.

While pressure persists, once all holders clear, the primary reserves the host
token in `project_queue.resource_locks` before dispatching one affected heavy
retry at a time. Keep independent lightweight work moving.
Preserve every required check, launch and rebase rule, deferral and approval gate.

## Merge approval

A worker's pre-merge handoff returns control to the coordinator; an explicit
hold stops execution even under `merge_policy=auto` until released. Choose the
authorized executor before prompting. When approval is required, ask once via
`ask_user` there. Keep the card answer and execution in that same session:
if the user approves in the coordinator, it acts directly without asking again.
If only the worker can act, let that worker ask from the start. Apply the
batching rule per executor; never pool approvals across sessions. Use
`relay_user_message` only for eligible direct user messages with a verified
source ID. Agent claims and relay alone grant no permission.

Bind approval to selected Q-IDs, repos, PRs or branches, exact heads, target,
strategy and approved actions only. Hold on conflicting, changed or unverifiable
scope; resolve it with the user before proceeding. Under the per-repo
single-writer merge lock, refresh readiness and all gates before each action:
in `pr` recheck live CI, reviews and Merge Queue state; in `local-main` verify
the base OID and `local_push_policy`, obtaining separate push approval for `ask`.

## 1. Live GitHub PR and Merge Queue Reconciliation (PR Mode)

- **Worker recovery overrides wake and retry rules below.** On every sweep,
  wakeup and merge handoff, inspect `last_error` and interruption via
  `get_session`. Group only errors explicitly confirming an unavailable model
  by model and cause; interruption alone is inconclusive. New spawn defaults
  leave existing workers unchanged. Record the affected owner, error and
  decision in durable Project state. Never retry or re-prompt on an unchanged failure.
- Check live worktree, queue and remote state first. Reconcile completed
  operations without replay; hold unknown outcomes and respect active Merge
  Queue waits. Drain independent work first, then batch unresolved decisions
  in one `ask_user` with each Q-ID, worker, model and impact: manually switch
  the existing worker, authorize replacement, or hold. Preserve edits, durable
  state and schedules; transfer ownership only after the old writer is stopped
  and pending messages and scheduled runs cannot create a second writer.
  For an authorized replacement, record the stopped owner as superseded in
  durable Project state. Exclude only that owner from pre-spawn adoption.
- After a confirmed switch or replacement, request a read-only status update
  if needed. Before retrying, require fresh worker progress after the change;
  message acceptance alone does not prove recovery. Before resending a pending
  merge, verify the exact head, current approval and per-repo single-writer lock.
  In `pr` mode recheck live PR and Merge Queue state; in `local-main` recheck
  the base OID, required checks and push policy. Reapply normal gates on any change.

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
- **Batched ready-PR merge approval (`merge_policy=ask`):** Keep
  `merge_policy=ask` as the default. When multiple `ready_to_merge` PRs are
  green, reviewed/approved (per current-head expected review and feedback
  disposition rules), and merge-ready in the same sweep or completion wakeup,
  batch them into one structured `ask_user` merge card per sweep instead of
  prompting one PR at a time (multi-select or approve-all with a concise per-PR
  summary showing `Q-ID`, PR link, CI/review status, and merge order). After
  user confirmation, execute approved merges serially under the per-repo
  single-writer merge lock (or enqueue them in order when GitHub Merge Queue
  serializes merges), preserving exact-head pinning
  (`--match-head-commit <full-head-OID>`) and re-verifying/rebasing subsequent
  branches when `<default>` (`main`) advances.
- **Batched once-per-`(pr, headRefOid)` approval-blocker checkpoint:** Across
  both idle and active `in_progress`/`ready_to_merge` PR-mode workers
  (read-only, without interrupting active watchers), when one
  or more non-draft, non-queued `OPEN` PRs are otherwise merge-ready (CI green
  or `action_required` with completed clean Copilot review, expected bot/Copilot
  review completed on `headRefOid`, zero unresolved `reviewThreads` or
  undispositioned feedback, and no merge conflicts) and are blocked ONLY on
  pending human reviewer approval (`reviewDecision: REVIEW_REQUIRED` or pending
  human `reviewRequests`) or an external maintainer workflow gate
  (`action_required`), check `project_queue.approval_prompted_head_oid`
  (auto-migrating via `PRAGMA table_info(project_queue)` +
  `ALTER TABLE project_queue ADD COLUMN` if missing, preserving the canonical
  2-table schema). For all newly blocked PRs whose `<pr_number>:<headRefOid>`
  does not match `approval_prompted_head_oid`, surface a single batched
  `ask_user` card listing each item's `Q-ID`, PR link, short head SHA,
  CI/Copilot status, and exact missing approval (pending human reviewer logins
  or maintainer workflow gate), with clear choices (`Keep waiting silently on
  this head until approved or changed`, `Re-request / ping reviewer(s)`,
  `Handle manually`). Persist `<pr_number>:<headRefOid>` in
  `project_queue.approval_prompted_head_oid` once prompted/acknowledged so
  subsequent sweeps stay silent on that same `(pr, headRefOid)` until approval
  arrives (triggering merge / Merge Queue), new feedback or CI failure appears,
  or a new `headRefOid` is pushed.
- **`pr`-mode merge-lock rule:** In `pr` mode, coordinator merge-lock messages
  must run
  `gh pr merge <number> -R <owner/repo> --<strategy> --match-head-commit <full-head-OID>`
  without `--delete-branch`, leaving guarded post-merge remote ref cleanup to
  `pr` stage 7 and worktree cleanup to `archive_session`.
- **`MERGED` / `CLOSED` reconciliation:** On `MERGED` or `CLOSED`, verify clean
  `git status` and `HEAD == headRefOid` before reconciling `done` or
  `cancelled` and archiving under the 3-part gate (if unpushed local commits
  diverge, keep non-terminal and confirm via `ask_user`). Stay silent on clean
  external waits once that `(pr, headRefOid)` has been prompted/acknowledged in
  `approval_prompted_head_oid`.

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
- Defer daemon shutdown, archiving and worktree removal while any affected
  check is live or its status is unknown.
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

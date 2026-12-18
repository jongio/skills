# queue

Fast one-turn intake skill that drops bugs, features, UX catches, and
regression ratchets into a Copilot App Persistent Project's coordinated work
queue instead of spawning isolated, colliding sessions.

## What it does

- Normalizes any note into a structured queue item (`id`, `title`, `kind`,
  `priority`, `target_repo`, `predicted_surfaces`, `resource_locks`,
  `reasoning_effort`, `depends_on`, `ratchet`, and optional `issue_ref` when
  `issue_tracking=auto`), splitting items spanning >2 modules or >15-20
  predicted files into sequential `depends_on` waves before spawning.
- Checks live active sessions (`get_sessions_status`), queued items, explicit
  shared-resource serialization locks (emulators, simulators, heavy WSL
  builds), and active child worktree diffs so overlapping file edits, shared
  device/VM contention, and shared backend/outage root causes chain cleanly or
  consolidate proactively without user prompting.
- Dispatches routine workers at `medium` `reasoning_effort` (when supported),
  escalating automatically to `worker_high` (`high`) for auth/security,
  billing/entitlements, database/schema migrations, breaking cross-repo
  protocol cutovers, or retries after a failed `medium` run, while recording
  `reasoning_effort` per queued task and checking WSL `/tmp` + VM memory
  headroom under `max_parallel_workers: auto`.
- Persists directly into Project SQLite `project_queue` from a coordinator
  session (persisting rows before `create_session`, checking live
  `list_sessions_and_chats`/`get_sessions_status` for an authoritative
  Project-scoped `Q-ID` match - allowing non-empty `issue_ref`/`request_token`
  fallback only for the same logical item while rejecting conflicting or
  terminal owners - to adopt `owner_session_id` instead of spawning duplicates,
  stamping the Project-scoped `Q-ID` in discoverable child metadata at
  creation, saving `owner_session_id` immediately after each spawn, and when
  migrating or re-queuing unfinished work from non-child/pre-Project sessions,
  reusing healthy live sessions in place via `send_session_message` when safe or
  emitting a concise manual-archive checklist of superseded legacy session
  names/links whenever a fresh coordinated worktree is spawned), forwards a
  `QUEUE-ADD:` handoff via `send_session_message` from a child session, or falls
  back cleanly on plain CLI hosts, carrying `post_rebase_checks`, live GitHub PR state reconciliation (including Merge
  Queue `mergeQueueEntry`/`isInMergeQueue` and eviction recovery) for idle
  PR-mode workers, per-executor batched ready-PR merge approval (one structured `ask_user`
  merge card per sweep under default `merge_policy=ask` with serial single-writer
  execution or ordered Merge Queue admission), batched once-per-`(pr, headRefOid)`
  approval-blocker `ask_user` checkpoints (persisted in
  `project_queue.approval_prompted_head_oid` so subsequent sweeps stay silent on
  the same head once acknowledged), explicit release-hold linkage and
  auto-drain for deferred
  `ready_to_merge` branches, `done`/`cancelled` code/PR straggler archiving
  (keeping research/review/doc-analysis/planning/audit sessions open until the
  user asks), stale manual-only `queued` flagging, scoping `notify_on_idle:
  "always"` strictly to bounded one-shot workers while omitting `notify_on_idle`
  on all scheduled/recurring child sessions (which report actionable findings,
  `QUEUE-ADD:`, or errors via `send_session_message`), keeping coordinators
  silent on `"was archived"`, no-op `"finished processing"` / idle
  notifications, and user-facing `"Child session needs your input."`
  notifications when no internal `answer_session_input` routing, queue
  transition, merge action, or independent sweep action is needed, and velocity
  bottleneck flags to the coordinator.
- Stays strictly intake-only: never edits application code or spawns
  uncoordinated worktrees.

## Use it

```text
/queue fix disabled button contrast on light theme
/queue move quick-start entry to the primary navigation screen
```

## Development

```sh
npm test
npm run eval:lint
```

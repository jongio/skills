# Compaction Recovery and Coordinator Work Scheduling

Treat durable database state (`session.db` or `<git-common-dir>/project-state.json`)
as authoritative. Never rely on the active model remembering table layouts,
lock holders, or prior user decisions across compactions, restarts, model
changes, or coordinator handoffs.

## Single-Shot Deterministic Recovery

After compaction, restart, model change (pinned or Auto/Fusion), or handoff:

1. Call `get_sessions_status` (and `list_sessions_and_chats` when session names
   or repo slugs are omitted from status) to obtain the live child snapshot.
2. Run ONE deterministic recovery call (replacing ad-hoc `PRAGMA` and multi-query
   state reconstruction):
   ```sh
   node <project-setup-dir>/scripts/project-state.mjs recover \
     --db <session.db> --sessions-file <live-status.json> \
     [--catalog-file <catalog.json>] --format=compact
   ```
   (Use `--json <git-common-dir>/project-state.json` on repository-rooted or
   non-SQLite hosts; pass `--dry-run` for a strictly read-only preview.)
3. `recover` atomically:
   - Validates and upgrades the schema to v2 transactionally.
   - Restores `project_config` and `repo_standards_digest` (so detached
     coordinators without auto-loaded repo `AGENTS.md` keep repo rules).
   - Reconciles `project_locks` against live sessions and releases stale locks
     (expired, missing/archived/errored/idle holder, or already-completed item).
   - Reconciles `project_queue.owner_session_id` against live children,
     identifying completed handoffs, errored workers, and orphaned tasks.
   - Prevents duplicate worker spawns and duplicate audit sessions by checking
     both `owner_session_id` and active session repo + topic overlap.
   - Reconciles `project_decisions` against live `awaiting_input`, retiring
     stale `request_id`s and surfacing non-expired confirmed decisions.
   - Emits a compact action plan without injecting full schemas, session
     histories, or repository documents into the prompt.

## Pre-Idle / Pre-`ask_user` Work Scheduling Order

Because an open `ask_user` blocks child notifications until answered, ALWAYS
execute independent actions in this exact order before opening a blocking
prompt or going idle:

1. **Process completed child results** (`process_completed`): verify handoffs,
   archive verified-merged idle worktrees, and recover errored workers.
2. **Drain eligible merges** (`drain_merges`): enforce single-writer locks per
   repo via `project_locks` (`merge:<repo>`), run read-only `git merge-tree`,
   honor `release_freeze` (hold non-`P0` behind active `P0` release items),
   and reuse the existing worker for single-branch merges under
   `merge_policy=auto`.
3. **Unblock satisfied dependencies** (`unblock_dependencies`): promote
   `blocked` items whose `depends_on` are all `done`/`cancelled` to `queued`.
4. **Resume eligible idle workers** (`resume_idle_workers`): wake existing
   idle `owner_session_id` sessions rather than spawning replacements.
5. **Dispatch independent ready work** (`dispatch_ready`): launch non-overlapping
   `queued` items by priority (`P0` -> `P1` -> `P2`), then oldest-first FIFO,
   up to `max_parallel_workers`, skipping surface collisions and active-topic
   duplicates.
6. **Surface genuine pending user decisions** (`pending_user_decisions`):
   relay live child `awaiting_input` (preserving exact `request_id`) or open
   one batched, self-contained `ask_user` form for coordinator-owned decisions.

A blocked queue item must never stall unrelated ready work.

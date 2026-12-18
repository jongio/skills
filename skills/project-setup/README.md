# project-setup

Interactive, idempotent setup for coordinated Copilot App Persistent Projects
and local multi-session workspaces.

## What it does

- Detects attached repositories, default branches, `AGENTS.md`, linked design
  or architecture docs, preflight/audit scripts, and CI workflows without
  hardcoding any stack.
- Configures `delivery_mode`: **`pr`** (default for team and org work) or
  **`local-main`** (for early-stage personal projects that still enforce
  isolated worktrees, `ready == READY`, Completion Challenge, and
  `git merge-tree` while merging directly into the local default branch), plus
  independent **`issue_tracking`** (`off` default or `auto` to deduplicate,
  create, link, and reconcile GitHub issues in each item's `target_repo`).
- Prompts explicitly for structured `model_routing_json` entries: chosen
  `model`, supported `reasoning_effort` levels from the live spawn schema
  (defaulting `worker.reasoning_effort` to `medium` when supported while
  keeping `coordinator` and `architect` at `high`, plus optional `worker_high`
  at `high` for escalated high-risk tasks, populating all 4 roles by default
  with unsupported fields dropped independently), and context window
  (`context_tier`: `default` vs. `long_context`, when supported). Passes
  `model_routing_json.architect` on `architect_automation` spawns and checks
  `architect_session_id` for drift on re-runs/audits (proposing backfill or
  re-spawn via `ask_user`).
- Defaults `post_rebase_checks` to `touched-path` (failing closed to `full` on
  overlapping files, schemas, manifests/lockfiles, shared contracts, or
  unverified disjointness), gates `max_parallel_workers: auto` on host
  CPU/RAM/disk plus WSL `/tmp` free space and VM memory headroom when
  applicable, and tracks `reasoning_effort` and `resource_locks` on
  `project_queue`.
- Optionally wires a timed coordinator sweep (default `off`, relying on
  `notify_on_idle: "always"` event wakeups strictly on bounded one-shot
  workers while omitting `notify_on_idle` on all scheduled/recurring child
  sessions created with `schedule` or owning a `save_session_automation`,
  which report actionable findings, `QUEUE-ADD:`, or errors explicitly via
  `send_session_message`, and keeping coordinators silent on `"was archived"`,
  no-op `"finished processing"` / idle notifications, and user-facing
  `"Child session needs your input."` notifications when no internal
  `answer_session_input` routing, queue transition, merge action, or
  independent sweep action is needed; opt-in 15-45m runs the
  canonical
  [manager-sweep.md](references/manager-sweep.md) checklist covering
  overlap/velocity checks, live GitHub PR state reconciliation (including Merge
  Queue `mergeQueueEntry`/`isInMergeQueue` and eviction recovery, failed
  `merge_group` CI monitoring alongside default-branch `push` runs, and
  fix-ownership deduplication across active `project_queue` items, non-empty
  open PRs ignoring 0-file draft placeholders, and assigned open issues before
  queuing `ratchet=true` fixes and re-enqueueing innocent evicted PRs) for idle
  PR-mode workers, `ready_to_merge` drain per authorized executor (batching multiple merge-ready PRs
  into one structured `ask_user` merge card per sweep under default
  `merge_policy=ask` and executing approved merges serially under the per-repo
  single-writer merge lock or in order under GitHub Merge Queue, plus surfacing
  a batched once-per-`(pr, headRefOid)` `ask_user` approval-blocker card
  persisted in `project_queue.approval_prompted_head_oid` for otherwise
  merge-ready PRs blocked only on human reviewer or external maintainer workflow
  approval while staying silent on that same head once acknowledged) and
  release-hold verification
  with held/blocked counts, `done`/`cancelled` unarchived code/PR straggler
  cleanup while keeping research/review/doc-analysis/planning/audit sessions
  open until the user asks, and flagging stale manual-only `queued` items
  out-of-band via `execution: "coordinator_subagent"` on Persistent Projects or
  a dedicated child session without `notify_on_idle`, never `inline: true` on
  the main coordinator chat) and a dedicated `architect` automation child
  (`off`, `1h` hourly, `daily`, or `weekly`, recommending `context_tier:
  "long_context"` when supported and targeted per-file diffs for long-lived
  multi-repo sessions) via `save_session_automation`, tracking default-branch
  CI completion state (`last_ci_run_id`, `last_ci_status`,
  `last_ci_conclusion`, `last_ci_checked_oid`), ref-pinned reads at
  `audited_oid`, explicit `purpose: "handoff"` / `"error"` reporting, and
  refreshing saved automation prompts on `/project-setup` re-runs via persisted
  automation IDs.
- Supports read-only execution velocity and bottleneck audits
  ([velocity-audit.md](references/velocity-audit.md)) covering
  `reasoning_effort` turn drag, `context_tier` compaction pressure and
  pre-compaction context bloat / cache-hit decay in long-lived non-code or
  scheduled sessions (proposing fresh-session rotation via `ask_user` while
  preserving durable state), `post_rebase_checks` (`full` vs. `touched-path` on
  disjoint rebases), queue/merge-lock/retry stalls, and default-branch CI
  latency, over-triggering, and repeat job flakes (delegating deep fixes to
  `ci-doctor` or queueing ratchets), proposing concrete tuning via `ask_user`
  and recording exact UTC switch timestamps in `velocity_tuning_history_json` +
  `project_config.updated_at` for measurable before/after comparison.
- Initializes session SQLite `project_config` and `project_queue` tables (or
  untracked `<git-common-dir>/project-state.json` on hosts without SQLite)
  without modifying tracked repository files unless explicitly approved, and
  enforces idempotent pre-spawn deduplication (persist `project_queue` rows
  before `create_session`, check live `list_sessions_and_chats` /
  `get_sessions_status` for an authoritative Project-scoped `Q-ID` match -
  allowing non-empty `issue_ref`/`request_token` fallback only for the same
  logical item while rejecting conflicting or terminal owners - to adopt
  `owner_session_id` instead of duplicating, stamp the Project-scoped `Q-ID` in
  discoverable child metadata at creation, persist `owner_session_id`
  immediately after each spawn, and when migrating or re-queuing unfinished work
  from non-child/pre-Project sessions, reuse healthy live sessions in place via
  `send_session_message` when safe or output a concise manual-archive checklist
  of superseded legacy session names/links whenever a fresh coordinated worktree
  is spawned).

## Use it

```text
/project-setup
```

Run `/project-setup` directly in a Persistent Project primary or local
multi-session workspace to initialize or update `project_config` without
touching existing `project_queue` entries.

## Development

```sh
npm test
npm run eval:lint
```

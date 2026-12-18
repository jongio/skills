# Execution Velocity and Bottleneck Audit

Run this read-only audit during scheduled `manager_sweep` or `architect` sweeps
and on-demand velocity checks ("why are workers slow", "run a velocity audit").
Stay silent when active sessions are healthy and no material bottleneck exists.

## Context at setup

For new recurring non-code workers that can resume from durable SQLite or file
checkpoints, recommend explicit `context_tier: "default"` when supported.
Omitting `context_tier` can inherit the creator's tier. For coordinators and
architects, even when scheduled, recommend `long_context` when supported.
Honor explicit overrides and leave existing sessions, config, and schedules
unchanged.

## Signals to Inspect

Use existing host inspection tools (`get_sessions_status`, `session_store_sql`
timing and usage views when available, `project_queue` timestamps, and git/CI
observations). Rely on observed signals rather than heavy runtime parsers or
brittle state machines:

1. **Reasoning-effort drag and spinning turns:** Routine implementation, triage,
   or docs workers burning long per-turn durations or spinning through repeated
   turns while `model_routing_json` configures higher `reasoning_effort` than
   the task needs (for example `high` where `medium` suffices). Also verify
   whether live `architect_session_id` matches `model_routing_json.architect`
   and propose backfill or re-spawn via `ask_user` if drifted.
2. **Context-window (`context_tier`) pressure:** Repeated compactions,
   checkpoints, or degraded turn latency showing `default` vs. `long_context`
   sizing does not fit the active workload. Also audit long-lived non-code or
   scheduled sessions (especially on `long_context`) for pre-compaction bloat
   before the first compaction: look for growing input volume, a falling prompt
   cache-hit ratio, and rising per-turn latency relative to the session's baseline.
3. **Redundant post-rebase verification:** Rebased branches re-running slow
   full test/build suites when `<default>` advanced only on disjoint files.
   Fast touched-path verification (`post_rebase_checks: "touched-path"`)
   suffices on verified disjoint rebases, while overlapping files, shared
   contracts, schemas, any manifest or lockfile (root or nested), or any rebase
   where disjointness cannot be established still require the full suite and
   all mandatory test, size, and provenance gates.
4. **Queue, merge-lock, and retry/polling bottlenecks:** Broad
   `predicted_surfaces`, speculative same-repo `depends_on` holds, slow
   single-writer merge-lock waits, or tight retry/polling loops inflating
   wall-clock lead time. For simultaneous heavy check timeouts on the same host,
   compare CPU, memory and disk load with each run's logs to isolate individual
   failures. Flag contention only with supporting load evidence. Agent idle alone
   cannot confirm command exit; report uncertain runs to the coordinator.
5. **Default-branch CI latency, over-triggering, and repeat flakes:** Recent
   default-branch CI run durations, queue wait spikes, overly broad path gates,
   duplicate build passes, runner resource throttling, and repeat job flakes.
   Delegate deep CI diagnosis or workflow hardening to `ci-doctor` or queue a
   concrete optimization/ratchet item (`ratchet=true`), staying silent when CI
   is green and within normal duration.

## Recommendations via `ask_user`

Never mutate `model_routing_json`, `post_rebase_checks`, or concurrency
defaults silently. When evidence confirms a material slowdown, present concrete
tuning choices via a self-contained `ask_user` card (`<repo/project>: <tuning
decision>` in `title`, observed evidence and impact in `description`, options
and durable recommendation in `message`):

- **Tier `reasoning_effort` by workload:** Default routine worker
  `reasoning_effort` to `medium` when supported while keeping `high` for
  `coordinator`, `architect`, and optional `worker_high` risk-based
  escalations; record `project_queue.reasoning_effort` per task for clean
  before/after cohort audits.
- **Right-size `context_tier`:** Switch between `default` and `long_context`
  when compaction frequency or long-context latency hurts throughput; recommend
  `context_tier: "long_context"` (when supported) and targeted per-file diffs
  over dumping full raw patches for long-lived multi-repo `architect_automation`
  sessions. When a long-lived non-code or scheduled session shows pre-compaction
  bloat with sustained slowdowns, recommend rotating to a fresh session via
  `ask_user` while preserving durable state (`project_config`, `project_queue`,
  Project Memory, and persisted automation IDs).
- **Tune `post_rebase_checks`:** Use `touched-path` (default) over `full` for
  non-overlapping rebases, keeping full runs whenever shared contracts,
  manifests, or overlapping files moved on `<default>`.
- **Harden default-branch CI latency and flakes:** Delegate deep CI diagnosis
  and workflow hardening to `ci-doctor` or queue concrete path-gate, duplicate
  build, throttling, or repeat-flake ratchets (`ratchet=true`) instead of
  tolerating chronic default-branch CI drag.
- **Unstick queue and spin bottlenecks:** Split or re-scope spinning tasks,
  tighten `predicted_surfaces` to concrete files, clear speculative holds, or
  replace tight polling loops with event-driven wakeups.

## Measurable Switches (`project_config`)

Keep tuning state on the canonical `project_config` table (avoid ad-hoc side
tables). Whenever an approved tuning change is applied (`model_routing_json`,
`post_rebase_checks`, `max_parallel_workers`, or sweep settings):

1. Write the updated key and its `velocity_tuning_history_json` record together
   in one atomic update (one SQLite transaction, or one atomic write to
   `project-state.json`) using a millisecond-precision RFC 3339 UTC timestamp
   (`YYYY-MM-DDTHH:MM:SS.sssZ`) for both `updated_at` and `changed_at`.
2. Append a compact record to `velocity_tuning_history_json` in
   `project_config` (JSON array capped to recent entries):
   `{"changed_at":"<UTC>","key":"<config_key>","before":<old>,"after":<new>,"reason":"<evidence>"}`.
3. Evaluate before/after velocity by bounding each cohort between adjacent
   changes to the same setting (`changed_at < created_at <= next_changed_at`,
   or present when no later switch exists), verifying effective spawn settings
   match `after` for every included session, and excluding in-flight sessions
   that inherited previous settings.

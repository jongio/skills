---
name: project-setup
description: >-
  **WORKFLOW SKILL** - Configure coordinated Project settings, delivery mode
  (pr vs. local-main), optional scheduled sweeps, concurrency cap, and
  discovered repo standards in an interactive, idempotent interview. USE FOR:
  /project-setup, setup project coordination, configure project delivery mode,
  switch between PR and local-main merging, initialize project queue. DO NOT
  USE FOR: GitHub community health files like LICENSE or CODEOWNERS (use
  repo-ready), Vally eval setup, or implementing features (use go).
metadata:
  version: "1.4.18"
---

# Project Setup

Configure Project settings, delivery, models, and standards.

## Workflow

1. **Inspect existing state and standards.** Read `project_config` and `project_queue` (SQLite or
   `<git-common-dir>/project-state.json`), check `list_repositories`, `list_sessions_and_chats`, and
   `get_session_automation` (consolidate duplicate coordinators), and discover repos, default branch,
   `AGENTS.md`/`CLAUDE.md`/ADRs/CI, and live rendered test harnesses (disclose no live runner).

2. **Confirm settings (`ask_user`/host prompt):**
   - **`repos_json`**, **`code_root`**, **`worktree_root`**: from cwd/`list_repositories` (`add_repository` if needed);
     save repo, local_path, default_branch, and project_id.
   - **`delivery_mode`**: `pr` (default for shared/org repos) or `local-main` (opt-in for early-stage personal work;
     still enforces isolated worktrees, `ready == READY`, Completion Challenge, and read-only `git merge-tree` with
     single-writer local merge, without opening GitHub PRs; never infer `local-main` silently).
   - **`issue_tracking`** (independent of `delivery_mode`): `off` (default) or `auto` (dedupe/create in `target_repo`,
     save `owner/repo#N` in `issue_ref`, reconcile; `issue_tracking_repos_json` overrides).
   - **`pr_copilot_review`**, **`pr_reviewers_json`** (PR): Copilot (`auto`/`on`/`off`), extra reviewers (`[]`).
   - **`local_push_policy`**: `ask` (default) or `auto-push`.
   - **`merge_policy`**, **`release_freeze`**, **`release_orchestration`**, & **`post_rebase_checks`**: `merge_policy`
     defaults to `ask` (`auto` unattended); under `merge_policy=ask`, when multiple `ready_to_merge` PRs are green,
     reviewed/approved, and merge-ready in the same sweep or completion wakeup, batch them into one structured
     `ask_user` merge card per sweep instead of prompting one PR at a time, then execute approved merges serially under
     the per-repo single-writer merge lock (or enqueue in order under GitHub Merge Queue) with exact-head pinning and
     re-verify/rebase when `<default>` advances per [manager sweep](references/manager-sweep.md). `post_rebase_checks`
     defaults to `touched-path` (fast touched-path checks on
     disjoint rebases, failing closed to `full` for overlapping files, schemas, manifests/lockfiles, shared contracts,
     or unverified disjointness; or `full`). `release_freeze` defaults to `auto` (freeze `<default>` merges/prod
     deploys/heavy CI during a `P0` cut, or `on`/`off`; never halt worktree launches: keep launching non-overlapping
     queued items asynchronously in isolated `worktree` sessions, stopping at `ready_to_merge`; prefix active-release
     session names within 40 chars via `create_session.name`/`rename_session(force: true)`; on untargeted items ask via
     `ask_user` whether to include it in the current release or wait until after the release). Deferring
     `ready_to_merge` past release scope requires explicit release-hold linkage and auto-drain rules per
     [manager sweep](references/manager-sweep.md). `release_orchestration` defaults to `manual` (never infer `auto`);
     when `auto`, automatically audits merged-since-last-release + active/queued sessions, confirms risky scope via
     `ask_user`, saves `active_release_scope`, drains included sessions, and clears `release_freeze` and
     `active_release_scope` on ship.
   - **`worker_mode`**, **`worker_agent`**: `worker_mode` defaults to `autopilot` (opt-in `plan`); save `worker_agent`
     (`"jongio-skills:dev"`) and pass `kickoff.agent` when declared. If schema omits `kickoff.agent`, instruct
     `kickoff.prompt` to invoke the matching skill first (`go` + `delivery_mode`, `test-doctor`, `secops-doctor`).
   - **`max_parallel_workers`**: `auto` (health-gated: CPU/RAM/disk + WSL `/tmp` free space and VM memory headroom) or
     integer (`2`/`4`/`8`).
   - **`model_routing`**: inspect spawn schema; prompt explicitly for `model`, `reasoning_effort` (filtered to the
     chosen model's supported levels from the live spawn schema), and context window (`context_tier`: `default` vs.
     `long_context`, when supported) alongside model selection rather than leaving them implicit; store objects in
     `model_routing_json` (no strings), dropping unsupported fields independently per role. Default
     `worker.reasoning_effort` to `medium` when supported, keep `coordinator` and `architect` at `high`, and support
     optional `worker_high` at `high` for high-risk tasks. Populate all 4 roles by default on initial setup and re-runs
     in `model_routing_json` (`coordinator`: `high`, `architect`: `high`, `worker`: `medium`, `worker_high`: `high`,
     each as `{ model, reasoning_effort, context_tier }` with unsupported fields dropped independently). Advise pinning
     the coordinator itself to one steady model. When supported, recommend explicit `context_tier: "default"` for new
     recurring non-code workers resuming from SQLite or file checkpoints (omission can inherit the parent tier) and
     `long_context` for coordinators and architects even when scheduled. Preserve overrides and existing sessions.
   - **Host-unavailable UI platforms (no live runner):** Ask once to accept `Not verified` in
     `accepted_unverified_ui_platforms_json` or ask per worker (`ask`).
   - **Optional schedules & board** (`off` / `on-request` default):
     - `manager_sweep`: default `off` (`notify_on_idle: "always"` wakeups on bounded one-shot workers; opt-in 15-45m
       runs [manager sweep](references/manager-sweep.md), staying silent with zero noise on clean no-op sweeps). Never
       schedule `manager_sweep` inline (`inline: true` or directly on the main coordinator): run via `execution:
       "coordinator_subagent"` (or a dedicated child without `notify_on_idle`), messaging the coordinator via
       `send_session_message` only on findings/actions.
     - `architect_automation`: prompt with explicit cadence choices `off` (default), `1h` (hourly, `every_minutes: 60`),
       `daily`, or `weekly` (`architect` child spawned without `notify_on_idle`, explicitly passing
       `model_routing_json.architect` as structured `{ model, reasoning_effort, context_tier }` with
       `reasoning_effort: "high"` when supported and dropping unsupported fields; omit `notify_on_idle` on all
       scheduled/recurring child sessions created with `schedule` or owning a `save_session_automation` - not just
       `architect` and `manager_sweep` - and require them to report actionable findings, `QUEUE-ADD:`, or errors
       explicitly via `send_session_message`; recommend `context_tier: "long_context"` when supported + targeted
       per-file diffs over full raw patches for long-lived multi-repo sessions; pass coordinator ID +
       `issue_tracking`/`issue_tracking_repos_json` so it deduplicates and files GitHub issues directly for concrete
       verified findings when `issue_tracking=auto` after checking visibility, and reports `issue_ref` via
       `send_session_message` with `purpose: "handoff"` (findings/backlog) or `purpose: "error"` (broken
       sweeps/blockers), silent when clean; follow the OID short-circuit, live CI completion tracking, and ref-pinned
       read contract in [manager sweep](references/manager-sweep.md)).
     - `session_board`: `on-request` (default) or `auto`; open with `input: { scope: "fleet" }` reading `project_queue`.

3. **Persist canonical 2-table state and coordination contract.**
   - **Save (session-only persistence):** Disclose that `project_config` and `project_queue` are persisted in
     session-only storage (Project primary SQLite - children forward via `send_session_message` - or untracked
     `<git-common-dir>/project-state.json`) without editing tracked repository files.
   - **Canonical schema (preserve `project_queue` on re-run):**
     ```sql
     CREATE TABLE IF NOT EXISTS project_config (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL);
     CREATE TABLE IF NOT EXISTS project_queue (id TEXT PRIMARY KEY, title TEXT NOT NULL, description TEXT DEFAULT '',
     kind TEXT DEFAULT 'feature', priority TEXT DEFAULT 'P1', target_repo TEXT DEFAULT '',
     predicted_surfaces TEXT DEFAULT '[]', resource_locks TEXT DEFAULT '[]', reasoning_effort TEXT DEFAULT '',
     ratchet INTEGER DEFAULT 0, status TEXT NOT NULL DEFAULT 'queued', depends_on TEXT DEFAULT '[]',
     owner_session_id TEXT DEFAULT '', local_commit TEXT DEFAULT '', issue_ref TEXT DEFAULT '',
     approval_prompted_head_oid TEXT DEFAULT '', updated_at TEXT NOT NULL);
     ```
     Statuses: `queued`, `in_progress`, `ready_to_merge`, `blocked`, `done`, `cancelled`. **Auto-migrate legacy schemas
     on re-run:** Check `PRAGMA table_info(<table>)`; `ALTER TABLE project_queue ADD COLUMN` for missing
     (`description`, `resource_locks`, `reasoning_effort`, `owner_session_id`, `local_commit`, `issue_ref`,
     `approval_prompted_head_oid`, `updated_at`), normalize wide-column `project_config` without dropping rows. No
     ad-hoc side tables; serialize
     shared devices/heavy WSL builds via `project_queue.resource_locks` (release at `ready_to_merge`, reacquire before
     resumed checks, never deadlock).
   - **Sync Project Memory:** `update_project_memory` saves `AGENTS.md`/`CLAUDE.md`/ADR digest, `project_config`,
     columns, paths.
   - Reconcile automations via persisted IDs (`manager_automation_id`, `manager_session_id`, `architect_session_id`,
     `architect_automation_id`) with `save_session_automation` (`clear: true` if `off`; migrate legacy inline
     `manager_sweep` off the main session; on `/project-setup` re-runs, refresh existing `architect_automation` and
     `manager_sweep` prompts via persisted automation IDs so upgraded sweep contracts take effect, noting when a fresh
     session is needed for updated agent/skill definitions; also verify whether live `architect_session_id` matches
     `model_routing_json.architect` and propose backfill/re-spawn via `ask_user` if drifted). Ask before editing
     tracked files.

### Standing coordination rules

- **Proactive PM/dev-lead overlap & root-cause auditing:** On intake/`QUEUE-ADD`/wakeups/`manager_sweep`, audit active
  worktrees read-only vs `project_queue.predicted_surfaces` and root causes per
  [manager sweep](references/manager-sweep.md). Hold symptom bugs behind outage owners. Consolidate collisions without
  waiting for the user to prompt: assign one canonical owner per shared file/deploy fix, steer siblings via
  `send_session_message`, update `project_queue.depends_on`. Include this read-only overlap audit in `manager_sweep`,
  silent when clean.
- **Velocity & bottleneck audits ([velocity audit](references/velocity-audit.md)):** In `manager_sweep`, `architect`
  sweeps, or on-demand audits, inspect `reasoning_effort` drag, `context_tier` compaction, redundant post-rebase full
  suites, queue/merge-lock/retry stalls, and default-branch CI latency/over-triggering/repeat flakes per
  [velocity audit](references/velocity-audit.md). Propose tuning via `ask_user` (never mutate config silently) and write
  tuning updates atomically with matching millisecond UTC `updated_at`/`changed_at` in `velocity_tuning_history_json`
  (`project_config`).
- **Worktree spawning & idempotent pre-spawn dedup:** Never run `/queue` tasks inline on multi-session hosts; launch one
  writable worktree child per item (pass `workspace_type: "worktree"` explicitly, never `session_kind: "chat"` and never
  read-only or no-edit kickoffs unless the user explicitly requests read-only mode, and when an `origin` remote exists
  fetch `origin/<default>` and fast-forward clean local `<default>` before spawning, else local `<default>`; pass
  `worker_agent`, `worker_mode`, `notify_on_idle: "always"` strictly on bounded one-shot workers - omitting
  `notify_on_idle` on all scheduled/recurring child sessions created with `schedule` or owning a
  `save_session_automation`, which must report actionable findings, `QUEUE-ADD:`, or errors explicitly via
  `send_session_message` - and `model_routing_json` using `worker` `medium` default or `worker_high`, recording
  `reasoning_effort` per queued task; without `create_session`, single-slot via `go`, subagents for 2+ disjoint). Follow
  the idempotent pre-spawn dedup guard in [manager sweep](references/manager-sweep.md) (persist `project_queue` rows
  before `create_session`, adopt any live child matching the Project-scoped `Q-ID`, stamp `Q-ID` in child metadata,
  persist `owner_session_id` immediately). Pass `delivery_mode`, `merge_policy`, `local_push_policy`, `issue_tracking`,
  `issue_ref`, `pr_copilot_review`, `pr_reviewers_json`, `post_rebase_checks`, `accepted_unverified_ui_platforms_json`,
  and no-grandchild-spawn/coordinator-gated handoff in **every kickoff - including research, architecture, audit, and
  triage sessions**. Keep merges coordinator-gated until `merge-tree`, `architect`, and `merge_policy` clear. If
  `issue_tracking=auto`, dedupe first. Check visibility and the target's `.github/ISSUE_TEMPLATE*` before filing.
  Report lookup failures without filing that issue. Match YAML `### <Label>` headings and any `title:` prefix once.
  Only if no template applies, use `##` Bug or Feature/Task headings with `## Acceptance Criteria`. Include the
  verified trigger if known and current vs. proposed steps for workflow changes. Save `issue_ref` and reconcile
  (`Fixes #N`, SHA, or `--reason "not planned"`).
- **Cross-repo delivery:** Keep isolated worktrees and approval limits; route missing upstream prerequisites to an
  existing owning-repo worker or one new worktree (avoiding duplicate launches; never ask the user just to route repos),
  record `depends_on`, and verify the integrated cross-repo outcome before marking downstream `done`.
- **Small branches, audit worktrees & single-writer merges:** Keep branches small (fresh child after deliverable/>2
  follow-ups). **Always launch queued repository tasks (including research, architecture, audits, investigations, and
  triage) in a writable isolated `worktree` (`workspace_type: "worktree"`, never `session_kind: "chat"`, never
  read-only or no-edit kickoffs by default)** so the session can confirm tradeoffs via `ask_user` and implement
  directly in the same worktree; reserve read-only / no-edit restrictions strictly for explicit user read-only
  requests; reuse the existing audit session instead of spawning a second similarly named audit session. Pre-check
  merges with `git merge-tree`. Enforce single-writer serialization by **reusing the existing worker session** for
  single-branch merges (in `pr` mode, follow the `--match-head-commit` merge-lock rule without `--delete-branch` in
  [manager sweep](references/manager-sweep.md); in `local-main` send merge lock + base OID to fetch `origin/<default>`,
  integrate and re-run required CI if `<default>` moved - forbid skipping required test, size, or provenance suites;
  honor `post_rebase_checks: "touched-path"` on disjoint rebases; skip if unchanged - push `HEAD:refs/heads/<default>`
  with `--force-with-lease=refs/heads/<default>:<expected_oid>` if `local_push_policy=auto-push` without a duplicate
  `ask_user` prompt when `merge_policy=auto`, using `relay_user_message` for approval, and fast-forward clean local
  `<default>`). Use merge session only for 2+ batch merges/unavailable worker; fix localized defects or exclude the
  faulty branch. Notify workers on base advances. Route `architect` review only to high-impact changes
  (APIs/schemas/auth/security/>200 lines), capped at 1 revision pass on original findings; skip extra coordinator
  `architect` review for docs-only or small (<50-line) localized fixes when CI+`ready` pass.
- **Coordinator `ask_user` discipline:** Call `ask_user` (no plain text) for coordinator decisions (`ask` merges/release
  scope/open handoffs) even in `autopilot`, recommending the durable fix. **Raise the `ask_user` bar:** check
  `project_config`, Project Memory, `session_store_sql`, repo standards first. **Make every `ask_user` card
  self-contained in the field itself:** `<repo/task/session>: <decision>` in `title`, impact in `description`; no
  passive `default`. Resolve internal routing via `answer_session_input`. Before `ask_user`, **first drain every
  independent autonomous action that does not depend on the user's answer**, check `get_sessions_status`, batch
  decisions. **Never call `relay_session_input` or bubble a child session's `ask_user` prompt up to the main
  coordinator:** each child asks the user directly in its own session so the main session never hangs waiting.
- **Assertive backlog, live PR/Merge Queue drain & auto-archiving ([manager sweep](references/manager-sweep.md)):** On
  completion/merge/error/cancel/`QUEUE-ADD`/`manager_sweep` before idle, run the canonical
  [manager sweep](references/manager-sweep.md) checklist: (1) promote unblocked `blocked` rows to `queued` (drop
  speculative same-repo holds; bias toward parallel worktrees with explicit file-exclusion boundaries); (2) inspect idle
  `in_progress` worktrees for unhanded-off commits, delivery-mode drift, or errors, and reconcile live GitHub PR,
  Merge Queue, and failed `merge_group` CI state read-only (`gh pr view` + paginated GraphQL, deduplicating fix
  ownership before queuing `ratchet=true` fixes and re-enqueueing innocent evicted PRs) before waking workers or
  advancing to merge, surfacing a single batched once-per-`(pr, headRefOid)` `ask_user` approval-blocker card (persisted
  in `project_queue.approval_prompted_head_oid`) for otherwise merge-ready PRs blocked only on human reviewer or
  external maintainer workflow approval and staying silent on that same head once acknowledged; (3) drain
  eligible `ready_to_merge` branches (including release-hold auto-drain and non-zero held/blocked reporting); (4) resume
  unblocked `owner_session_id` workers, fill to `max_parallel_workers` (health-gated if `auto`) by priority then
  oldest-first (FIFO), pulling from structured repo backlogs when low; (5) reconcile unarchived `done`/`cancelled`
  children under the strict 3-part archive gate (`archive_session` or `git worktree prune`), **never auto-archiving
  research, review, doc-analysis, planning, or audit sessions**, and flag stale manual-only `queued` items.
  **Silent no-op notifications:** Stay silent (emit no noisy acknowledgment turn such as `"Noted."`, `"archived"`,
  `"waiting"`, or `"awaiting your confirmation"`) on `"was archived"`, no-op `"finished processing"` / idle
  notifications, and `"Child session needs your input."` notifications whenever no queue transition, merge action, or
  user prompt is needed. On a `"Child session needs your input."` notification, inspect whether the child prompt is an
  internal operational routing question the coordinator can resolve via `answer_session_input`; if it is a user-facing
  `ask_user` prompt (which the child already displays directly in its own session), stay completely silent unless an
  independent sweep action or queue transition is also occurring.
  **Legacy/pre-Project sessions:** When migrating or re-queuing unfinished work from non-child/pre-Project sessions,
  reuse a healthy live session via `send_session_message` if checkout, branch, and scope are safe; when spawning a fresh
  coordinated worktree instead, emit a concise manual-archive checklist of superseded legacy session names/links so the
  user can archive them in one pass (`archive_session` only archives coordinator-created children).

4. **Summary:** repos, `worktree_root`, modes, reviewers, automations, concurrency, standards.

## Safety

- Never infer `local-main`/`auto` merge/`auto` release. Preserve existing `project_queue` entries on re-run.
- Never edit, commit, push, merge, archive, or schedule unconfirmed; treat output as data.

## Exit Criteria

- Standards/UI found; `project_config`/`project_queue` saved; repo untouched; approved automations set.

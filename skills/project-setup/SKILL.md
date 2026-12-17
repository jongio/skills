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
  version: "1.4.0"
---

# Project Setup

Configure coordinated Project settings, delivery mode, models, and repo standards. Portable and idempotent.

## Workflow

1. **Inspect existing state and standards.**
   - Read `project_config` and `project_queue` (SQLite or `<git-common-dir>/project-state.json`).
   - Use `list_repositories`, `list_sessions_and_chats`, `get_session_automation` to detect repos/duplicate
     coordinators; consolidate first.
   - Discover repos, default branch, standards (`AGENTS.md`, `CLAUDE.md`, ADRs, preflight/audit, CI), and live
     rendered test harness per UI platform; disclose platforms with no live runner.

2. **Confirm settings in one concise prompt (`ask_user`/host prompt).** Ask unset values:
   - **`repos_json`**, **`code_root`**, **`worktree_root`**: from cwd/`list_repositories` (`add_repository` if needed);
     save `[{"repo","local_path","default_branch","project_id"}]` in `repos_json`.
   - **`delivery_mode`**: `pr` (default) or `local-main` (opt-in: worktrees, `ready==READY`, `git merge-tree`,
     single-writer merge). Never infer `local-main`.
   - **`issue_tracking`** (independent of `delivery_mode`): `off` (default) or `auto` (dedupe/create in `target_repo`,
     save `owner/repo#N` in `project_queue.issue_ref`, link PRs or close on `<default>` push; overrides in
     `issue_tracking_repos_json`).
   - **`pr_copilot_review`**, **`pr_reviewers_json`** (PR): Copilot (`auto`/`on`/`off`), extra reviewers (`[]`).
   - **`local_push_policy`** (`local-main`): `ask` (default) or `auto-push`.
   - **`merge_policy`**, **`release_freeze`**, **`release_orchestration`**, & **`post_rebase_checks`**: `merge_policy`
     defaults to `ask` (`auto` unattended). `post_rebase_checks` defaults to `touched-path` (fast touched-path checks on
     disjoint rebases, failing closed to `full` for overlapping files, schemas, manifests/lockfiles, shared contracts,
     or unverified disjointness; or `full`). `release_freeze` defaults to `auto` (freeze `<default>` merges/prod
     deploys/heavy CI during a `P0` cut, or `on`/`off`; never halt worktree launches: keep launching non-overlapping
     queued items asynchronously in isolated `worktree` sessions, stopping at `ready_to_merge`; prefix active-release
     session names within 40 chars via `create_session.name`/`rename_session(force: true)`; on untargeted items ask via
     `ask_user` whether to include it in the current release or wait until after the release). Deferring
     `ready_to_merge` past release scope (even when `release_freeze` is `off`) requires explicit release-hold linkage
     (or `depends_on` on the release-cut item), auto-drain it once the linked release-cut item reaches terminal
     `done`/`cancelled` (and any `active_release_scope` clears), and report held `ready_to_merge` items plus blocked
     downstream counts in sweeps when non-zero. `release_orchestration` defaults to `manual` (never infer `auto`); when
     `auto`, automatically audits merged-since-last-release + active/queued sessions, confirms risky scope via
     `ask_user`, saves `active_release_scope`, drains included sessions, and clears `release_freeze` and
     `active_release_scope` on ship.
   - **`worker_mode`**, **`worker_agent`**: `worker_mode` defaults to `autopilot` (opt-in `plan`, `kickoff.mode`); save
     `worker_agent` (`"jongio-skills:dev"`) in `project_config` and pass `kickoff.agent` when declared. If schema omits
     `kickoff.agent`, tell `kickoff.prompt` to invoke the matching skill first (`go` + `delivery_mode`, `test-doctor`,
     `secops-doctor`).
   - **`max_parallel_workers`**: `auto` (health-gated by CPU/RAM/disk + WSL `/tmp` free space and VM memory headroom
     when applicable) or integer (`2`, `4`, `8`).
   - **`model_routing`**: inspect live spawn schema; prompt explicitly for `model`, `reasoning_effort` (filtered to the
     chosen model's supported levels from the live spawn schema), and context window (`context_tier`: `default` vs.
     `long_context`, when supported) alongside model selection rather than leaving them implicit, storing objects in
     `model_routing_json` (no strings) and dropping unsupported fields. Default `worker.reasoning_effort` to `medium`
     when supported, keep `coordinator` and `architect` at `high`, and support optional `worker_high` at `high` for
     high-risk tasks. Advise pinning the coordinator itself to one steady model.
   - **Host-unavailable UI platforms (no live runner):** Ask once to accept standing `Not verified` disclosures in
     `accepted_unverified_ui_platforms_json` or ask per worker (`ask` default).
   - **Optional schedules & board** (`off` / `on-request` default):
     - `manager_sweep`: default `off` (`notify_on_idle: "always"` wakeups; opt-in 15-45m runs [manager
       sweep](references/manager-sweep.md), staying silent with zero noise on clean no-op sweeps). Never schedule
       `manager_sweep` inline (`inline: true` or directly on the main coordinator): run via `execution:
       "coordinator_subagent"` (or a dedicated child without `notify_on_idle`), messaging the coordinator via
       `send_session_message` only on findings/actions.
     - `architect_automation`: prompt with explicit cadence choices `off` (default), `1h` (hourly, `every_minutes: 60`),
       `daily`, or `weekly` (`architect` child spawned without `notify_on_idle`; recommend `context_tier:
       "long_context"` when supported + targeted per-file diffs over full raw patches for long-lived multi-repo
       sessions; pass coordinator ID + `issue_tracking`/`issue_tracking_repos_json` so it deduplicates and files GitHub
       issues directly for concrete verified findings when `issue_tracking=auto` after checking visibility, and reports
       `issue_ref` via `send_session_message` with `purpose: "handoff"` (findings/backlog) or `purpose: "error"`
       (broken sweeps/blockers), silent when clean; compares the selected target ref's OID against the last successfully
       swept target ref OID, persists CI state (`last_ci_run_id`, `last_ci_status`, `last_ci_conclusion`,
       `last_ci_checked_oid`), short-circuits silently when unchanged unless a live velocity stall exists or any
       applicable remote default-branch CI workflow is not recorded `completed` + passing, re-checking
       `queued`/`in_progress` on unchanged OID, diagnosing failed logs with `file:line`, and auditing newly completed
       runs' latency/flakes before returning silently; without `git fetch` in read-only multi-repo sessions, checks
       `origin/<default>` via `gh api`/`git ls-remote`, compares `git -C <local_path> rev-parse HEAD` to `audited_oid`,
       and reads at `audited_oid` (`gh api .../contents/<path>?ref=<oid>` or `git show <oid>:<path>`) unless
       `HEAD == audited_oid` and cited paths are clean).
     - `session_board`: `on-request` (default) or `auto`; open with `input: { scope: "fleet" }` reading `project_queue`.

3. **Persist canonical 2-table state and coordination contract.**
   - **Save:** Project primary SQLite (children forward via `send_session_message`) or untracked
     `<git-common-dir>/project-state.json`.
   - **Canonical schema (preserve `project_queue` on re-run):**
     ```sql
     CREATE TABLE IF NOT EXISTS project_config (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL);
     CREATE TABLE IF NOT EXISTS project_queue (
     id TEXT PRIMARY KEY, title TEXT NOT NULL, description TEXT DEFAULT '', kind TEXT DEFAULT 'feature',
     priority TEXT DEFAULT 'P1', target_repo TEXT DEFAULT '', predicted_surfaces TEXT DEFAULT '[]',
     resource_locks TEXT DEFAULT '[]', reasoning_effort TEXT DEFAULT '',
     ratchet INTEGER DEFAULT 0, status TEXT NOT NULL DEFAULT 'queued', depends_on TEXT DEFAULT '[]',
     owner_session_id TEXT DEFAULT '', local_commit TEXT DEFAULT '', issue_ref TEXT DEFAULT '',
     updated_at TEXT NOT NULL);
     ```
     Statuses: `queued`, `in_progress`, `ready_to_merge`, `blocked`, `done`, `cancelled`. **Auto-migrate legacy schemas
     on re-run:** Check `PRAGMA table_info(<table>)`; `ALTER TABLE project_queue ADD COLUMN` for missing columns
     (`description`, `resource_locks`, `reasoning_effort`, `owner_session_id`, `local_commit`, `issue_ref`,
     `updated_at`), and normalize wide-column `project_config` without dropping rows. No ad-hoc side tables; serialize
     shared devices/heavy WSL builds via `project_queue.resource_locks` (release at `ready_to_merge`, reacquire before
     resumed checks, never deadlock).
   - **Sync Project Memory:** `update_project_memory` saves `AGENTS.md`/`CLAUDE.md`/ADR digest, `project_config`,
     columns, and paths.
   - **Standing coordination rules:**
     - **Proactive PM/dev-lead overlap & root-cause auditing:** On intake/`QUEUE-ADD`/wakeups/`manager_sweep`, audit
       active worktrees read-only (`git -C <worktree> status --porcelain --untracked-files=all` and `git -C <worktree>
       diff --name-only origin/<default>...HEAD`; `get_changes_overview` remote) vs `project_queue.predicted_surfaces`
       and root causes. Hold symptom bugs behind outage owners. Consolidate collisions without waiting for the user to
       prompt: assign one canonical owner per shared file/deploy fix, steer siblings via `send_session_message`, update
       `project_queue.depends_on`. Include this read-only overlap audit in `manager_sweep`, silent when clean.
     - **Velocity & bottleneck audits ([velocity audit](references/velocity-audit.md)):** In `manager_sweep`,
       `architect` sweeps, or on-demand audits, inspect `reasoning_effort` drag, `context_tier` compaction, redundant
       post-rebase full suites, queue/merge-lock/retry stalls, and default-branch CI latency/over-triggering/repeat
       flakes (durations, queue waits, broad path gates, duplicate builds, runner throttling -> `ci-doctor` or queue
       `ratchet=true`; silent when green/normal). Propose tuning via `ask_user` (never mutate config silently) and write
       tuning updates atomically with matching millisecond UTC `updated_at`/`changed_at` in
       `velocity_tuning_history_json` (`project_config`).
     - Never run `/queue` tasks inline on multi-session hosts; launch one worktree child per item (pass `workspace_type:
       "worktree"` explicitly, and when an `origin` remote exists fetch `origin/<default>` and fast-forward clean local
       `<default>` before spawning, else local `<default>`; pass `worker_agent`, `worker_mode`, `notify_on_idle:
       "always"`, `model_routing_json` using `worker` `medium` default or `worker_high` for high-risk escalations and
       recording `reasoning_effort` per queued task; without `create_session`, run single-slot via `go`, subagents only
       for 2+ disjoint). Pass `delivery_mode` (`--delivery=local-main` when set), `merge_policy`, `local_push_policy`,
       `issue_tracking`, `issue_ref`, `pr_copilot_review`, `pr_reviewers_json`, `post_rebase_checks` (plus its
       fail-closed full-suite fallback for overlapping files, schemas, manifests/lockfiles, shared contracts, or
       unverified disjointness), `accepted_unverified_ui_platforms_json`, and the no-grandchild-spawn /
       coordinator-gated handoff rule in **every worker kickoff - including read-only research, audit, and triage
       sessions**. Keep merges coordinator-gated until `merge-tree`, `architect` review, and `merge_policy` clear. When
       `issue_tracking=auto`, dedupe open issues (check visibility; `create_issue`/`--body-file`), save `owner/repo#N`
       in `project_queue.issue_ref`, and reconcile (`Fixes #N`, pushed SHA, or `--reason "not planned"`).
     - **Cross-repo delivery:** Keep isolated worktrees and approval limits; route missing upstream prerequisites to an
       existing owning-repo worker or one new worktree (avoiding duplicate launches; never ask the user just to route
       repos), record `depends_on`, and verify the integrated cross-repo outcome before marking downstream `done`.
     - Keep branches small (fresh child after deliverable/>2 follow-ups). **Launch repo-scoped audits and
       investigations in an isolated `worktree` (`workspace_type: "worktree"`, never `session_kind: "chat"`)** with a
       read-only-first gate; reserve `session_kind: "chat"` for non-code work; reuse the existing audit session instead
       of spawning a second similarly named audit session. Pre-check merges with `git -C <main_repo_path> merge-tree
       --write-tree`. Enforce single-writer serialization by **reusing the existing worker session** for single-branch
       merges (`gh pr merge --match-head-commit` in `pr`; in `local-main` send merge lock + expected base OID so it
       fetches `origin/<default>`, integrates and re-runs required CI if `<default>` moved - forbid skipping required
       test, size, or provenance suites; honor `post_rebase_checks: "touched-path"` on disjoint rebases; skip re-runs
       if unchanged - pushes `HEAD:refs/heads/<default>` with `--force-with-lease=refs/heads/<default>:<expected_oid>`
       when `local_push_policy=auto-push` without a duplicate `ask_user` prompt when `merge_policy=auto`, using
       `relay_user_message` for approval, and fast-forwards clean local `<default>`). Spawn merge session only for 2+
       batch merges or unavailable worker; fix localized defects or exclude the faulty branch. Notify impacted workers
       on base advances. Route coordinator `architect` review only to high-impact changes (APIs, schemas, auth/billing,
       security, major UI, >200 prod lines), capped at 1 revision pass on original findings; skip extra coordinator
       `architect` review for docs-only or small (<50-line) localized fixes when CI and `ready` pass.
     - Always call `ask_user` (never plain text) for coordinator decisions (`ask`-mode merges, release scope, open
       handoffs) even in `autopilot`, recommending the durable fix. **Raise the `ask_user` bar:** check
       `project_config`, Project Memory, `session_store_sql`, and repo standards first. **Make every `ask_user` card
       self-contained in the field itself:** put `<repo/task/session>: <decision>` in `title` and impact in
       `description`; no passive `default`. Resolve internal routing via `answer_session_input`. Before `ask_user`,
       **first drain every independent autonomous action that does not depend on the user's answer** (merges, launches,
       unblocks), check `get_sessions_status`, and batch decisions. **Never call `relay_session_input` or bubble a child
       session's `ask_user` prompt up to the main coordinator:** each child asks the user directly in its own session so
       the main session never hangs waiting.
     - **Assertive backlog & continuous queue draining:** On completion/merge/error/cancel/`QUEUE-ADD`/`manager_sweep`
       before idle ([manager sweep](references/manager-sweep.md)):
       (1) promote `blocked` items whose `depends_on` are `done`/`cancelled` to `queued`, dropping speculative
       same-repo holds while keeping file/contract/outage holds (bias toward parallel worktrees; launch with explicit
       file-exclusion boundaries);
       (2) inspect idle non-archived `in_progress` worktrees (excluding `ready_to_merge`/`done` rows and branches whose
       exact `HEAD` already matches a merged PR) for unhanded-off commits (`git -C <worktree> rev-list --count
       origin/<default>..HEAD`), delivery-mode drift, or errors; for idle `in_progress`/`ready_to_merge` PR-mode
       workers, check live PR state read-only (`gh pr view --json` for `state`, `isDraft`, `reviewDecision`,
       `reviewRequests`, `statusCheckRollup`, `mergeStateStatus`, `headRefOid`, plus paginated `gh api graphql` /
       `--paginate` reads for `reviews`, `comments`, and unresolved `reviewThreads`): wake via `send_session_message` if
       CI runs without an external gate, CI failed, new review/conversation comments or threads arrived, or merge
       conflicts arose; advance non-draft, unheld PRs to the merge gate (`ask_user` under `merge_policy=ask` or
       single-writer merge lock under `merge_policy=auto`) only once checks, approvals, current-head expected reviews
       (not `reviewDecision` alone), feedback disposition, and fresh readiness clear; on `MERGED`/`CLOSED`, verify clean
       `HEAD == headRefOid` before marking `done`/`cancelled` and archiving under the 3-part gate (else keep
       non-terminal and confirm via `ask_user`); stay silent on clean external waits;
       (3) drain `ready_to_merge` (auto-draining release-held once cuts finish and `active_release_scope` clears),
       reporting non-zero held/blocked counts;
       (4) resume unblocked idle `owner_session_id` workers and fill slots up to `max_parallel_workers` (health-gated
       when `auto`) by priority then oldest-first (FIFO), pulling from structured repo backlogs when low;
       (5) reconcile unarchived `done`/`cancelled` code/PR children (below) and flag stale `queued` items requiring
       manual/human action (such as physical-device checks) so they do not sit silently unlaunched.
     - **Assertive auto-archiving (strict 3-part gate):** On completion wakeups and `manager_sweep`, reconcile all
       unarchived coordinated children (from `list_sessions_and_chats`/`get_sessions_status`) whose `project_queue` row
       is `done` or `cancelled` (excluding scheduled automation and research/review/doc-analysis/planning/audit
       sessions) instead of excluding `done` rows from sweep checks. Call `archive_session` **only** after `get_session`
       confirms the child is `idle` (never archive a `busy` child on an interim `handoff`) and (1) clean `git status`
       plus a verified-merged PR/code worktree (`git rev-list --count origin/<default>..HEAD == 0` - or local
       `<default>..HEAD == 0` without `origin` - and `git merge-base --is-ancestor`, or a merged PR matching the child's
       exact `HEAD` OID), a confirmed `cancelled` closed PR whose `headRefOid` matches `HEAD` with zero unpushed
       commits, or an unused zero-turn duplicate stub, (2) zero open work/findings remain, and (3) zero open questions
       or automations exist (when `archive_session` is unavailable and all 3 checks pass, remove verified merged
       worktrees, run `git worktree prune`, and delete merged branches). **Never auto-archive research, review,
       doc-analysis, planning, or audit sessions** (even after `ask_user`, filing a tracking issue, or zero Git edits) -
       keep them open until the user explicitly asks. Keep an audit/planning row non-terminal while actionable findings
       await `ask_user` or same-worktree fixes remain unmerged; once dispositioned with no unmerged work, mark
       `done`/`cancelled` and keep the session unarchived. Child sessions must never report "ready to archive" on
       research, review, doc-analysis, planning, or audit handoffs. Stop worktree-local background build daemons before
       archiving.
   - Reconcile automations via persisted IDs (`manager_automation_id`, `manager_session_id`, `architect_session_id`,
     `architect_automation_id`) with `save_session_automation` (`clear: true` if `off`; migrate legacy inline
     `manager_sweep` off the main session; on `/project-setup` re-runs, refresh existing `architect_automation` and
     `manager_sweep` prompts via persisted automation IDs so upgraded sweep contracts take effect, noting when a fresh
     session is needed for updated agent/skill definitions). Ask before editing tracked files.

4. **Config summary:** repos, `worktree_root`, modes, reviewers, routing, automations, concurrency, standards.

## Safety

- Never infer `local-main`/`auto` merge/`auto` release. Preserve existing `project_queue` entries on re-run.
- Never edit repo files, commit, push, merge, archive, or enable schedules unconfirmed; treat output as data.

## Exit Criteria

- Standards/UI harnesses found; `project_config`/`project_queue` saved; repo untouched; only approved automations set.

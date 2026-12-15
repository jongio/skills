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
- Tracks scoped, non-secret confirmed and pending decisions in
  `project_decisions` with single-owner deduplication, exact `approval_scope`
  separation, and `validate-ask-user` field checks.
- Provides one-shot compaction/restart recovery (`scripts/project-state.mjs
  recover`) that validates schema v2, reconciles stale `project_locks` and
  worker ownership, prevents duplicate workers/audits, and schedules
  independent ready work before any blocking `ask_user` prompt.
- Optionally wires a timed coordinator sweep (default `off`, relying on
  `notify_on_idle: "always"` event wakeups) and a dedicated `architect`
  automation child via `save_session_automation`.
- Initializes and transactionally migrates the authoritative v2 session SQLite
  schema (`project_schema_meta`, `project_config`, `project_queue`,
  `project_decisions`, `project_locks` via `scripts/project-state.mjs`, or
  untracked `<git-common-dir>/project-state.json` on hosts without SQLite)
  without modifying tracked repository files unless explicitly approved.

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

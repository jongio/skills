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
  `model`, supported `reasoning_effort` levels from the live spawn schema, and
  context window (`context_tier`: `default` vs. `long_context`, when supported).
- Optionally wires a timed coordinator sweep (default `off`, relying on
  `notify_on_idle: "always"` event wakeups; opt-in 15-45m to audit live child
  worktree diffs and root-cause overlaps silently alongside event-driven
  consolidation) and a dedicated `architect` automation child (`off`, `1h`
  hourly, `daily`, or `weekly`) via `save_session_automation`.
- Initializes session SQLite `project_config` and `project_queue` tables (or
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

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
  `git merge-tree` while merging directly into the local default branch).
- Optionally wires an inline Manager coordination sweep and a dedicated hourly
  `architect` automation child via `save_session_automation`.
- Initializes session SQLite `project_config` and `project_queue` tables
  without modifying tracked repository files unless explicitly approved.

## Use it

```text
/project-setup
```

`manager` automatically detects when `project_config` is missing and offers to
run `/project-setup` before starting coordinated work.

## Development

```sh
npm test
npm run eval:lint
```

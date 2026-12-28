# project-setup

Interactive, idempotent setup for coordinated Copilot App Persistent Projects
and local multi-session workspaces.

## What it does

- Defaults to an autopilot coordinator and autopilot workers. Explicit choices
  win. The host controls whether an existing session can switch modes.
- Detects attached repositories, default branches, `AGENTS.md`, linked design
  or architecture docs, preflight/audit scripts, and CI workflows without
  hardcoding any stack.
- Configures `delivery_mode`: **`pr`** (default for team and org work) or
  **`local-main`** (for early-stage personal projects that still enforce
  isolated worktrees, `ready` self-checks, required checks, and
  `git merge-tree` while merging directly into the local default branch), plus
  `merge_policy`, `issue_tracking`, PR reviewers, and worker defaults.
- Configures supported models, effort and context by role in
  `model_routing_json`, preserving overrides.
- Limits active workers (`max_active_workers`, default 4) and heavy local
  work (`max_heavy_workers`, default 2), including Triage.
- `coordinator_check` is `15m` by default: it wakes the existing coordinator whenever work is queued and skips a
  tick while the previous check runs. It uses session turns, stops when idle and stays independent of Architect
  and Triage. Explicit `off` stays off.
- Optionally schedules an `architect` child (`off`, `1h`, `daily`, or `weekly`)
  that reports findings via `send_session_message` and stays silent when clean.
  Daily is suggested; scheduling requires confirmation. Opt-in adaptive
  schedules slow down after three clean runs per interval. Fixed choices stay fixed.
- Initializes session SQLite `project_config`, a small `project_queue` list,
  and a `project_releases` record (or untracked
  `<git-common-dir>/project-state.json`) without modifying tracked repository
  files. `project_releases` gives each Project a standard, machine-readable
  release history (status, version, channel, target date, shipped time) that
  dashboards and companion apps can read without calling a skill.
- Preserves the approved release order and planning horizon. Queue starts
  authorized next-release development while the isolated candidate ships;
  tracking a release adds no execution or delivery permission.
- Optionally configures [per-issue Triage](references/triage.md). Setup
  previews recent issues before saving. Triage and its schedule default to
  off, and each repository defaults to read-only.

Day-to-day work then runs through `queue`: one worker per item that builds,
tests, fixes, and merges on its own while the coordinator stays quiet.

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
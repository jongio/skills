---
title: project-setup
tagline: "Configure coordinated Project settings, delivery mode (pr vs. local-main), worker defaults, heavy-work limit, optional architect sweeps, and discovered repo standards in an interactive, idempotent interview."
useWhen: "/project-setup, setup project coordination, configure project delivery mode, switch between PR and local-main merging, initialize project queue"
repoPath: skills/project-setup
thumb: images/thumb-project-setup.png
install:
  - label: Install for GitHub Copilot
    cmd: "npx skills add jongio/skills --skill project-setup"
---

## What it does

Configures how a Copilot App Persistent Project (or local multi-session
workspace) coordinates queued work, delivery mode, automations, and repository
standards without hardcoding any tech stack.

Supports both **`pr`** delivery mode (default for team and organization
repositories) and explicit **`local-main`** mode (for early-stage personal
projects that still enforce isolated worktrees, `ready` self-checks, required
checks, and `git merge-tree` while merging cleanly into the local default
branch).

Day-to-day work then runs through `queue`: one worker per item that builds,
tests, fixes, and merges on its own.

## Use it

```text
/project-setup
```

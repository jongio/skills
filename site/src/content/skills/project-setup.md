---
title: project-setup
tagline: "Configure coordinated Project settings, delivery mode (pr vs. local-main), optional scheduled sweeps, concurrency cap, and discovered repo standards in an interactive, idempotent interview."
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
projects that still enforce isolated worktrees, `ready == READY`, Completion
Challenges, and `git merge-tree` while merging cleanly into the local default
branch).

## Use it

```text
/project-setup
```

---
title: queue
tagline: "Quickly add a bug, feature, UX catch, or regression ratchet to a Project's coordinated work queue with overlap detection, replacing isolated manual session spawns."
useWhen: "/queue, add to project queue, queue this task, put this in the project stack, log regression to queue"
repoPath: skills/queue
thumb: images/thumb-queue.png
install:
  - label: Install for GitHub Copilot
    cmd: "npx skills add jongio/skills --skill queue"
---

## What it does

Captures bugs, features, UX tweaks, and recurring regression catches into a
coordinated Project work queue in one turn, checking live active sessions for
file overlap so parallel workers stay conflict-free.

From a coordinator session, `queue` persists directly into session SQLite
`project_queue`. From a child session, it forwards a structured `QUEUE-ADD:`
handoff to the coordinating Project primary instead of spawning an
uncoordinated worktree.

## Use it

```text
/queue fix disabled button contrast on light theme
```

---
title: queue
tagline: "Spawn one worker per task and track it in a one-line list. Workers build, test, fix, and merge on their own."
useWhen: "/queue, queue this task, add to project queue, spawn a worker for this, queue status"
repoPath: skills/queue
thumb: images/thumb-queue.png
install:
  - label: Install for GitHub Copilot
    cmd: "npx skills add jongio/skills --skill queue"
---

## What it does

`/queue` is `/spawn` plus a list. For each request it writes one standalone
kickoff, starts a worktree worker, records one line in `project_queue`, and
replies in one sentence. Workers rebase, run the repo's checks, merge when
clean, and fix their own conflicts. The coordinator stays quiet unless a worker
reports a blocker or two workers edit the same files.

From a child session, `queue` sends `QUEUE-ADD:` to the coordinator instead of
spawning.

## Use it

```text
/queue fix disabled button contrast on light theme
/queue status
```
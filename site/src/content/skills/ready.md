---
title: ready
tagline: "Check whether a change is ready to commit or submit for review, with evidence for each required check."
useWhen: "is this done, ready to commit, ready for a PR, definition of done checklist"
repoPath: skills/ready
thumb: images/thumb-ready.png
install:
  - label: Install for GitHub Copilot
    cmd: "npx skills add jongio/skills --skill ready"
---

## What it does

Check whether a change is ready to commit or submit for review, with evidence for each required check.

- Resolves the exact scope (all uncommitted work by default, or staged changes, a range, a pull request or paths) and turns the best available intent into numbered acceptance criteria.
- Reads the changed code and its consumers, runs the repository's own targeted checks, and looks for unmet criteria, unhandled failures, weakened tests, debug leftovers, unrelated edits, secrets and missing docs or versions.
- Checks production callers and 1-2 possible cuts, then answers "Is this PR the simplest version of this fix?" in the required Simplest Version report.
- Reuses passing independent-review evidence only when the goal, worktree/base, scope, and content manifest match; unless a known blocker already fails the check, it requests a fresh-context, read-only review only for uncovered or invalidated scope and confirms every finding against the code.
- Returns `READY`, `READY WITH GAPS` or `NOT READY` with evidence and the smallest fix for each blocker. It never edits, stages or commits.
- `go` and `pr` use the same checklist. Only `READY` passes. `pr` reuses matching evidence or runs `ready` before committing or submitting; merge approval is separate.

## Use it

```text
/ready
/ready staged
/ready main..
```

---
title: git-tidy
tagline: "Audit Git work and aim for a clean local default branch with zero stashes."
useWhen: "When Git work needs cleanup without risking unique changes or relying on age and names as deletion proof."
repoPath: skills/git-tidy
thumb: images/thumb-git-tidy.png
order: 10
install:
  - label: Install for GitHub Copilot
    cmd: npx skills add jongio/skills --skill git-tidy
  - label: Install from the plugin marketplace
    cmd: copilot plugin marketplace add jongio/skills && copilot plugin install git-tidy@jongio-skills
---

## What It Does

`git-tidy` automatically audits the whole repository read-only, including
isolated remote verification, stale tracking-ref planning, legacy inventory,
line-ending/mode blocker checks, and private ignored-path inspection. After
showing the full audit, it interviews you item by item on every non-clean or
non-default finding until each item is either cleaned up or accepted as okay.

It aims to leave the primary checkout clean on the verified default branch,
with that branch as the sole local branch and zero stashes. Approved removals
verify private recovery backups and revalidate exact OIDs before mutation.

The audit covers branches, linked or prewarm worktrees, stashes, remote refs,
missing or unconfigured remotes, live archive or orphan remote branches, tags,
ignored tracking, artifacts, large blobs, and maintenance. The final summary
lists cleaned-up items, accepted-as-okay items, and blockers. Live remote
branch deletion requires explicit interview approval with protection proof and
an expected-OID lease.

Use `--dry-run` for a preview, `--depth metadata` for inventory, or
`--depth review` for a bounded content review. Proof requires Node.js 22 or
newer.

## Use It

```text
git-tidy
git-tidy branches --depth proof
git-tidy worktrees --depth metadata
git-tidy stashes --depth review
git-tidy tags
git-tidy artifacts
git-tidy blobs
git-tidy maintenance
git-tidy --dry-run
```

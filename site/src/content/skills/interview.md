---
title: interview
tagline: "Surface open questions, ambiguities, and contentious tradeoffs from your session, then resolve them interactively with ranked options and pros/cons."
useWhen: "When you have open questions, unclear requirements, contentious tradeoffs, or unstated assumptions in a thread or spec and want structured options, pros/cons, and recommendations."
repoPath: skills/interview
thumb: images/thumb-interview.png
install:
  - label: Install for GitHub Copilot
    cmd: "npx skills add jongio/skills --skill interview"
  - label: Install from the plugin marketplace
    cmd: "copilot plugin install interview@jongio-skills"
---

## What it does

`interview` scans the current conversation, active plans, specs, and context to surface every
unresolved decision that actually matters, then walks you through focused interactive prompts.

- **Finds real gaps:** Surfaces explicit TBDs, underspecified edge cases, contentious tradeoffs,
  and unstated assumptions while filtering out trivial style or convention noise.
- **Frames tradeoffs upfront:** Presents a concise Decision Brief for each choice with 2-4 ranked
  options, pros/cons, impact, and a clear recommendation before prompting via `ask_user`.
- **Goes deeper on demand:** Includes a `"Think more on that"` option to expand any decision into
  a multi-factor comparison matrix before you commit.
- **Locks in decisions safely:** Produces a clean **Decision Log** of resolved choices and
  intentionally deferred items without editing files or starting implementation until you ask.

## Use it

```text
/interview
/interview auth and session expiry
/interview pre-done
```

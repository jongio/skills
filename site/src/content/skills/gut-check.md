---
title: gut-check
tagline: "Pre-code product, UX, and first-principles design check that tests entry-point fit, deferred-slice API debt, real-world signal quality, reversibility, and sunk-cost bias before coding or shipping."
useWhen: "/gut-check, gut check, design sanity check, greenfield check, first principles check, slice value check, sunk cost check, should we build this, am I overthinking this"
repoPath: skills/gut-check
thumb: images/thumb-gut-check.png
install:
  - label: Install for GitHub Copilot
    cmd: "npx skills add jongio/skills --skill gut-check"
---

## What it does

Pre-code product, UX, and first-principles design check that tests entry-point
fit, deferred-slice API debt, real-world signal quality, reversibility, and
sunk-cost bias before coding or shipping.

`gut-check` is read-only and delivers a decisive verdict (`PROCEED`,
`ASK_USER`, or `WAIT_OR_REDESIGN`) with a confidence level, a greenfield
baseline, and the reality delta. Small, localized, easily reversible internal
fixes fast-path to `PROCEED`, while reduced slices around deferred UIs or
prerequisites and pre-existing branch work with public API/CLI surface get full
scrutiny before tests or code are written.

## Use it

```text
/gut-check
/gut-check <proposal, branch, or design choice>
```

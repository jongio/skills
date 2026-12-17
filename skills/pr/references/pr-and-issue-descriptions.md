# PR and Issue Descriptions

Write reviewer-first GitHub pull request and issue descriptions that are
consistent, scannable, and proportional to the change.

## 0. Titles

Write a concise, standalone title (aim for <= 72 chars) using imperative mood
for PRs (`feat(auth): add ...`, `fix(pr): handle ...`) and a specific symptom
or outcome for issues. Never use vague titles like `Fix bug` or `Updates`.

## 1. Repository template precedence

Always inspect the target repository for existing templates before drafting:

- **PR templates:** `.github/PULL_REQUEST_TEMPLATE.md`,
  `.github/PULL_REQUEST_TEMPLATE/*.md`, `PULL_REQUEST_TEMPLATE.md`, or
  `docs/PULL_REQUEST_TEMPLATE.md`.
- **Issue templates:** `.github/ISSUE_TEMPLATE/*.yml`,
  `.github/ISSUE_TEMPLATE/*.md`, or `.github/ISSUE_TEMPLATE.md`.

When a template exists, follow it: preserve its headings, section order,
HTML comments, and checklists. For YAML issue forms, render each field as a
`### <Label>` heading followed by its answer. When no template exists in the
target repository, use the canonical default structures below.

## 2. Default PR description structure

```markdown
## Summary
1-2 plain sentences stating what this PR does.

## Why & User Impact
Explain why this change is needed now and walk through the concrete end-user
journey or scenario (**Before -> After**). For purely internal changes, state
explicitly that end-user behavior is unchanged.

## Changes
- **<Area or component>:** Concise bullet describing the behavior change.

## Verification
- Unit tests and linters passed (for example, `42/42` tests, strict lints clean).
- Optional manual or UI check summary (or tuck raw commands in `<details>`).

## Reviewer Notes
- Start in `<file>` for the core logic; call out key tradeoffs or risks.

## Related Issues
- Fixes #<number>
```

Rules for PR descriptions:

- **Use exact `##` headings in order:** `## Summary`, `## Why & User Impact`,
  `## Changes`, `## Verification`, optional `## Reviewer Notes`,
  `## Related Issues`.
- **Keep `## Summary` brief:** Lead with 1-2 direct sentences stating what this
  PR does. Move motivation and user journeys into `## Why & User Impact` and
  implementation details into `## Changes`.
- **Make `## Why & User Impact` concrete:** Describe the real user scenario or
  journey (**Before -> After**) so reviewers immediately understand why the
  change is coming in and how it affects end users.
- **Keep `## Changes` airy (1 line per bullet):** Write up to 5 short bullets
  (1-2 for small fixes, ~15-20 words each) describing high-level behavior
  changes. Do not list every touched file path inline; the Files Changed tab
  already shows them.
- **Keep `## Verification` short and honest:** Use 1-3 plain bullets
  summarizing checks actually run, any unverified gaps, and Before/After
  screenshots or recordings for UI changes. Avoid long walls of raw shell
  commands inline; when exact commands are helpful, place them in a collapsible
  `<details>` block and omit local machine paths.
- **Omit `## Reviewer Notes` on trivial PRs:** Include it when the diff is
  large or has subtle tradeoffs, breaking changes, migrations, rollback plans,
  rejected alternatives, specific feedback requests, or a non-obvious starting
  point. Every bullet must state why it is being called out and the concrete
  impact or tradeoff for the reviewer to check.
- **No cross-section repetition:** Each section must add new information; never
  restate `## Summary` inside `## Why & User Impact` or repeat `## Changes`
  inside `## Reviewer Notes`.
- **Keep `## Related Issues` accurate:** Use `Fixes #<number>` only when all
  acceptance criteria are met; otherwise use `Relates to #<number>` or `None`
  (see [issue reconciliation](issue-reconciliation.md)).
- **Exclude internal workflow noise:** Omit internal queue IDs (`Q-##`),
  session IDs, worktree chatter, and raw agent-handoff prose from public PRs.
- **Scale to the diff:** A small fix needs only a few concise lines; a large
  feature gets grouped themes and a short `## Reviewer Notes` guide.

## 3. Default Issue description structures

Pick the shape that matches the issue kind. Always include verifiable
`## Acceptance Criteria` checkboxes.

### Bug report

```markdown
## Summary
1-2 sentences describing the defect and its impact.

## Steps to Reproduce
1. <Step one>
2. <Step two>

## Expected vs. Actual
- **Expected:** <expected behavior>
- **Actual:** <observed behavior>

## Context / Evidence
- Relevant logs, error output, environment, or affected paths.

## Acceptance Criteria
- [ ] <Verifiable condition proving the bug is fixed>
```

### Feature or task

```markdown
## Problem
1-3 sentences explaining the gap, pain point, or motivation.

## Goal
1-2 sentences stating the desired outcome.

## Proposed Scope
- <Concrete deliverable or boundary>

## Acceptance Criteria
- [ ] <Verifiable condition proving the work is complete>
```

Add an optional `## Out of Scope` section when explicit exclusions prevent
scope drift.

## 4. Optional deterministic validation

When drafting a default-structure PR or issue body (in a repo without a custom
template, or one matching the default headings), validate both Markdown safety
and structure with `gh-post.mjs`:

```sh
node <skill-dir>/scripts/gh-post.mjs validate --verify-sections pr --body-file <path>
node <skill-dir>/scripts/gh-post.mjs validate --verify-sections issue --body-file <path>
```

Omit `--verify-sections` when filling a repository-specific template that uses
different headings.

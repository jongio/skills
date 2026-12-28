# Issue release assignment

This contract owns release placement for new and reused issues, including retries.
It applies to every path that creates an issue: direct filing-only requests, `pr`
follow-ups, `issue_tracking=auto` workers, and Queue workers. Callers point here;
do not restate it.

## When it applies

- The project is **release-aware** when Project state (SQLite or
  `<git-common-dir>/project-state.json`) has `project_releases` rows for the
  issue's `target_repo` (or Project-wide rows with `target_repo` `''`).
  `project-setup` owns that schema and `queue` keeps it current; read it, never
  create or migrate it here.
- Otherwise do nothing. Non-release projects and repositories without Project
  state keep filing issues exactly as before.

## Tracker

Use only the GitHub release tracker the project already has, as recorded in
`project_config` or Project Memory. If none is recorded, use the one existing
tracker you can find unambiguously:

- **GitHub Project field (preferred):** an existing single-select release field
  (for example `Release`) on the Project linked to the target repository, with
  options matching release `title` (or `version`) and a `Later` option for
  unscheduled work.
- **Milestones:** only when milestones are already configured as the release
  tracker. A milestone alone never populates the Project field.

Never create Projects, fields, options, or milestones automatically.

## Choose the release

1. **Explicit scope wins.** A release named by the user, kickoff, or queue row
   (`project_queue.release_id`, the `project_releases.id` slug) is the target.
   Stop if these disagree or the slug belongs to another repository.
2. **Unscheduled work goes to `Later`.** With no explicit release, use the
   configured `Later` option (or the configured unscheduled milestone) and keep
   `release_id` as `''`.
3. **Never expand a frozen release.** Only `planned` and `in_progress` releases
   accept new issues. If the chosen release is `testing`, `shipping`,
   `released`, or `cancelled`, or its milestone is closed, do not add to it or
   silently swap it for `Later`. This restriction applies to writes only.

## Steps

1. **Dedupe before creating.** Search the target repository for an open issue
   with the same title or queue ID, and check `project_queue.issue_ref`. Reuse a
   unique match; create at most one issue. Resolve a saved reference first.
   Stop on uncertain creation, incomplete search or conflicting matches.
2. **Create once, record immediately.** Save `owner/repo#N` in
   `project_queue.issue_ref` (when there is a row) before any release write, so a
   later failure never re-creates the issue.
3. **Resolve the mapping.** Resolve the exact issue node and one configured
   Project, single-select field and option, or one repository milestone.
   Stop on no match, more than one match, or missing access. Page through
   tracker definitions, including closed milestones, before deciding.
4. **Read first on creation, reuse and retry.** Use the same reads after
   every write. Treat errors, partial pages, hidden values and ambiguous
   identities as pending, never as absence.
   - Project: page through the issue's GraphQL `projectItems` including archived
     items. Match the exact Project ID and issue node ID. Reuse the unique
     item ID. Page through `fieldValues` and match `ProjectV2ItemFieldSingleSelectValue`
     by both `field { ... on ProjectV2SingleSelectField { id } }` and `optionId` against
     the intended field and option IDs. Membership and Status alone prove neither.
   - Milestone: read `gh issue view --json milestone` for that issue in the
     target repository. Compare milestone identity, not just title. Only an
     explicit null on a successful read means empty.
5. **Compare before writing.** An exact match needs no mutation, even if
   frozen or closed. Stop on a different value; never overwrite it. For
   missing placement, recheck authority and release eligibility before each
   write. Stop on frozen targets, closed milestones or archived items.
   - Only add absent Project membership (`gh project item-add`). Repeat step 4
     after adding, including an already-present response or timeout: automation
     may have populated the field. Require one confirmed
     item and compare again. Only set a verified empty field (`gh project
     item-edit --single-select-option-id`) on that exact item.
   - Only set a verified empty milestone (`gh issue edit --milestone`).
   - Recheck immediately before writing. Stop on changed evidence; separate
     GitHub reads and writes are not atomic. Never replay an uncertain write.
6. **Verify.** Require an exact match from step 4 after the last write.
   Tool success alone is not verification. Then save the slug in
   `project_queue.release_id` when there is a row and the target is a release
   (leave it `''` for `Later`).

## Failures

- For any unresolved placement on a confirmed issue, report **issue filed,
  release assignment pending** with the issue link, intended release and
  exact blocker. Ask for a decision on conflicting assignments or a frozen
  target that needs a write. Offer an eligible release, explicit unscheduling
  or deferral. Preserve the assignment until authorized and recheck on resume. If filing
  itself is unconfirmed, report that uncertainty without claiming success.
- On retry, re-read the issue and Project item first and finish only the
  missing step. Never re-create the issue or repeat a confirmed write.
- On public repositories, do not write private Project names, release plans, or
  private links into the issue title, body, or comments.

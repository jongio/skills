# Issue release assignment

This contract is the single owner for placing a newly created issue in a release.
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
2. **Unscheduled work goes to `Later`.** With no explicit release, use the
   configured `Later` option (or the configured unscheduled milestone) and keep
   `release_id` as `''`.
3. **Never expand a frozen release.** Only `planned` and `in_progress` releases
   accept new issues. If the chosen release is `testing`, `shipping`,
   `released`, or `cancelled`, or its milestone is closed, do not add to it or
   silently swap it for `Later`. Report the conflict and ask.

## Steps

1. **Dedupe before creating.** Search the target repository for an open issue
   with the same title or queue ID, and check `project_queue.issue_ref`. Reuse a
   match; create at most one issue.
2. **Create once, record immediately.** Save `owner/repo#N` in
   `project_queue.issue_ref` (when there is a row) before any release write, so a
   later failure never re-creates the issue.
3. **Resolve the mapping.** Map the release to exactly one existing Project
   option ID or milestone. Stop on no match, more than one match, or missing
   access.
4. **Assign.** Add the issue to the Project (`gh project item-add`, which reuses
   an existing item) and set the field (`gh project item-edit
   --single-select-option-id`), or set the milestone (`gh issue edit
   --milestone`).
5. **Read back.** Query the exact Project item with GitHub GraphQL. Page through
   `fieldValues` and match `ProjectV2ItemFieldSingleSelectValue` by both
   `field { ... on ProjectV2SingleSelectField { id } }` and `optionId` against
   the intended field and option IDs. Membership and Status alone prove neither.
   For milestones, compare `gh issue view --json milestone` with the intended milestone.
   Tool success alone is not verification. Then save the slug in
   `project_queue.release_id` when there is a row and the target is a release
   (leave it `''` for `Later`).

## Failures

- Ambiguous or unauthorized mapping, a frozen target, or a failed readback
  leaves the issue created and reports **issue filed, release assignment
  pending** with the issue link, intended release, and exact blocker.
- On retry, re-read the issue and Project item first and finish only the
  missing step. Never re-create the issue or repeat a confirmed write.
- On public repositories, do not write private Project names, release plans, or
  private links into the issue title, body, or comments.

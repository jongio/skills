# Content manifest rules

Use these rules in `ready` Step 3 to record an exact, verifiable content
manifest so downstream workflows (`pr`) can safely reuse a `READY` report only
when the reviewed content has not changed.

## Required identity fields

Record:
- goal and acceptance criteria
- worktree path, full base commit ID, and full HEAD commit ID (when available)
- exact reviewed scope
- per-path status, Git mode, entry type, and object ID for committed, index,
  and working-tree entries, including untracked files and deletions

## Reading object IDs safely (read-only)

- Read committed entries with `git ls-tree -r`.
- Read index entries with `git ls-files --stage`.
- Compute working-file IDs from raw bytes with read-only
  `git hash-object --no-filters` (never `-w`; without `--no-filters`, Git can
  run configured clean filters and hash different bytes).
- Hash a symlink's link-target text without opening its target.
- Keep working-tree IDs separate from index IDs.
- Distinguish executable and regular modes (`100644` vs `100755`); treat
  symlinks as mode `120000` link-target blobs and submodules as mode `160000`
  gitlinks identified by commit ID.
- Record the prior entry identity for deletions.

## Gaps and fallbacks

- Determine the Git mode and entry type for unstaged and untracked paths. If a
  mode or entry type cannot be confirmed, report a gap and do not reuse the
  report.
- If Git is unavailable, list the exact reviewed files and disclose that
  content identity could not be verified.
- Reuse a passing check only if its inputs still match. A command run on the
  working tree is not proof about a different staged tree.

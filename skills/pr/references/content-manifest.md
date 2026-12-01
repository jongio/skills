# Staged content verification

Use these rules in `pr` Stage 3 after staging the intended files and before
committing.

## Matching staged entries to reviewed working files

Staging can apply Git clean or end-of-line (EOL) filters, so an index blob ID
can differ from the raw working-file ID recorded during `ready`.

1. Confirm each reviewed working file's raw ID (`git hash-object --no-filters`,
   never `-w`) is unchanged from the reviewed manifest.
2. Confirm its staged index ID equals read-only `git hash-object -- <path>`
   (never `-w`).
3. An index ID that differs from its raw ID is safe only when
   `git check-attr filter ident working-tree-encoding -- <path>` reports each
   attribute as `unspecified` or `unset`, proving only line endings changed.

## When staged content differs

If any staged entry still differs or fails the attribute check, tests and
review saw different bytes than Git is about to commit:

- Rerun `ready` on the whole PR, base through the staged index, before
  committing.
- If the PR introduces or materially updates `ready` itself, rerun its Stage 2
  bootstrap checks (focused contract tests plus scoped review, security, lint,
  and build checks) on the staged content instead.

# queue

Fast one-turn intake skill that drops bugs, features, UX catches, and
regression ratchets into a Copilot App Persistent Project's coordinated work
queue instead of spawning isolated, colliding sessions.

## What it does

- Normalizes any note into a structured queue item (`id`, `title`, `kind`,
  `priority`, `target_repo`, `predicted_surfaces`, `depends_on`, `ratchet`,
  and optional `issue_ref` when `issue_tracking=auto`).
- Checks live active sessions (`get_sessions_status`), queued items, and active
  child worktree diffs so overlapping file edits and shared backend/outage root
  causes chain cleanly or consolidate proactively without user prompting.
- Persists directly into Project SQLite `project_queue` from a coordinator
  session, forwards a `QUEUE-ADD:` handoff via `send_session_message` from a
  child session, or falls back cleanly on plain CLI hosts, carrying
  `post_rebase_checks`, live GitHub PR state reconciliation for idle PR-mode
  workers, explicit release-hold linkage and auto-drain for deferred
  `ready_to_merge` branches, post-disposition audit and `done`/`cancelled`
  straggler archiving, stale manual-only `queued` flagging, and velocity
  bottleneck flags to the coordinator.
- Stays strictly intake-only: never edits application code or spawns
  uncoordinated worktrees.

## Use it

```text
/queue fix disabled button contrast on light theme
/queue move quick-start entry to the primary navigation screen
```

## Development

```sh
npm test
npm run eval:lint
```

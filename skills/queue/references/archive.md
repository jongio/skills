# Completion cleanup

Never archive main or coordinator sessions, even with an empty or entirely terminal queue.
Only consider an owned, idle code or PR worker this coordinator started for a specific queue item and still coordinates.
Keep sessions with unknown role or ownership. Never auto-archive research, reviews,
doc analysis, planning or audits. A completion message triggers verification, not permission to discard work.

1. Match the queue owner to the live session and worktree. For done, verify the intended change merged and reached
   the remote default branch, or verify a no-code outcome. For cancellation require a closed PR matching the worker
   head or a verified zero-turn stub with no work. Require any linked issue closed and no open PR.
2. Verify a clean worktree including untracked files, zero unpushed commits, no pending questions or concerns,
   no schedules, no active merge and no live dependencies (including local marketplace previews).
3. If all checks pass, call `archive_session` with the verified worker ID now. Verify success before recording it.
   If busy, blocked, uncertain or unsuccessful, retain the worker and record the reason in the queue row's
   `description` without replacing its kickoff. Retry verification on the next natural reconciliation.
   Never poll or subscribe to idle. Skip already archived workers.

# Completion cleanup

Never archive main or coordinator sessions, even with an empty or entirely terminal queue.
Only consider an owned, idle code or PR worker this coordinator started for a specific queue item and still coordinates.
Retain detached, foreign or uncertain sessions. Never auto-archive research, reviews, doc analysis, planning or audits.

1. List live children with `get_sessions_status`; match IDs and worktrees to queue history and original assignments,
   including prior owners of reassigned rows. Check each worker independently via `get_session`. Never use a
   replacement's status or delivery as proof. For done, verify this worker's change merged and reached
   the remote default branch, or verify a no-code outcome. For cancellation require a closed PR matching the worker
   head or a verified zero-turn stub with no work. Require any linked issue closed and no open PR.
2. Verify a clean worktree including untracked files, zero unpushed commits, no pending questions or concerns,
   no schedules, no active merge and no live dependencies (including local marketplace previews).
3. If all checks pass, call `archive_session` with the verified worker ID now. Verify success before recording it.
   If busy, blocked, uncertain or unsuccessful, retain and record the worker ID and concrete reason in `description`
   or project notes if unmatched. Preserve kickoff, replacement owner and status. Retry all checks on the
   next natural reconciliation. Never poll or subscribe to idle. Skip already archived workers.

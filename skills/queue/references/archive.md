# Completion cleanup

Never archive main or coordinator sessions, even with an empty or entirely terminal queue.
Skip automatic cleanup when `worker_archive` is off. If unset, use the normal checks below.
Check the [delivery rules](decisions.md#accepting-delivery) before archiving delivered work, including previously closed rows.
Only consider an owned, idle code, PR or issue-filing worker this coordinator
started for a specific queue item and still coordinates.
Retain detached, foreign or uncertain sessions. Never auto-archive research, reviews, doc analysis, planning or audits.

1. List every live child with `get_sessions_status`, not only active rows. Match IDs and worktrees to assignments
   and queue history, including prior owners and retained `done` rows. Check each worker independently via
   `get_session`; never use a replacement's status or delivery as proof. For done, verify this worker's change
   merged and reached the remote default branch, or verify a no-code outcome. For cancellation require a
   closed PR matching the worker head or a verified zero-turn stub with no work. Require no open PR.
   Only an issue this worker had to resolve must be closed;
   verified filing-only deliverables and parent trackers kept open for other work never block.
2. Verify a clean worktree including untracked files, zero unpushed commits, no pending questions or concerns,
   no schedules, no active merge and no live dependencies (including local marketplace previews).
   Read the worker's own turns since kickoff (for example `session_store_sql` turns). A direct user request after
   kickoff sets its current scope: retain until that later scope is verified delivered and recorded in the row.
   Retain when history is unreadable or incomplete, or any turn has an unresolved choice or feedback request,
   including plain text followed by a completion notice. Verify every deliverable, including session files
   and outputs outside the worktree. Retain if delivery is unverified or any output is still in use.
3. Keep unmet requirements blocked on the original task. For separate actionable work verify the matching
   `QUEUE-ADD:` row by confirmed ID or the open issue link in the owning repo. A send receipt is insufficient.
   Dedupe first. Auto-file only with authorized `issue_tracking=auto` for that repo through `pr`'s Filing issues
   contract. Verify visibility, sanitize evidence and follow templates and assignment rules. For release-aware
   work verify placement even on reuse. Use `Later` only for unscheduled work. Pending placement blocks cleanup.
   For a frozen target needing a write, follow [Needs user](decisions.md) for a placement decision.
   Respect read-only scope, audits and explicit deferrals.
   If tracking fails, retain the worker with owner and retry action.
4. Immediately before `archive_session`, re-read `worker_archive`, live eligibility and the latest worker turn.
   Retain if disabled, changed since verification or uncertain. If all checks pass, call `archive_session`
   with the verified worker ID now. Verify success before recording it.
   If busy, blocked, uncertain or unsuccessful, retain and record the worker ID and concrete reason in `description`
   or project notes if unmatched. Preserve kickoff, replacement owner and status. Retry all checks on the
   next natural reconciliation. Never poll or subscribe to idle. Skip already archived workers.

# Queue priority

Priority decides which waiting item gets the next free slot and which worker goes first on overlap. It never
grants authority: merge, push, release, and hold rules stay exactly as they are.

## Column

Only when `project_queue` exists and `PRAGMA table_info(project_queue)` has no `priority` row, run
`ALTER TABLE project_queue ADD COLUMN priority INTEGER DEFAULT 1`. In `project-state.json`, a row without
`priority` counts as `1`. Lower numbers run first.

Add missing `enqueued_at` and `completed_at` TEXT columns on upgrade. Preserve the original `enqueued_at`
for FIFO. Refresh `updated_at` on changes; set `completed_at` on verified completion and clear it on reopen.
Use UTC ISO 8601. Never invent legacy dates.

## Effective priority

Compute it when choosing work; store only what the coordinator or user set.

| Effective | When |
|---|---|
| `0` (build) | The row's `release_id` names a `project_releases` row in `in_progress`, `testing`, or `shipping`, or the row's stored `priority` is `0`. |
| Stored value | Everything else (default `1`). |

- **Actual blockers inherit build priority.** When a build-priority worker sends `QUEUE-ADD:` for a prerequisite,
  store `priority` `0` on the new row and link it to the blocked item in `description`. Use verified dependency
  links to give actual prerequisites the candidate's turn in the rolling window. Nothing else inherits it.
- **Released, cancelled, or planned releases give no boost.** Their items use their stored value. Never move an
  item into a release to raise its priority; a `testing` or `shipping` release takes no new scope.
- **No release tracking:** without `project_releases` rows every item uses its stored value, so the queue stays
  FIFO unless someone sets a priority.
- **Coordinator-managed:** `/queue priority <id> <number>` (or plain language) updates the stored value and
  replies in one sentence. Re-evaluate waiting rows when a release changes status.

## Refill

- Reconcile live owners, verified prerequisites and release progress first. Before a blocking approval prompt
  and on each available turn, fill all eligible slots. Skip held or conflicting work, pending approvals,
  unresolved launches, and waiting prerequisites. When heavy slots are full, look for eligible light work.
- Apply the [rolling window](releases.md#rolling-window): try the delivery candidate and its actual prerequisites
  first, then authorized work in its isolated immediate successor, then ordinary independent work. Leave further
  releases queued while outside their window. Within each group, use lowest effective priority, then oldest
  enqueue time (FIFO; preserve it across status changes and use original queue order for legacy rows). Apply the
  same order to same-file conflicts.
- Recount `max_active_workers` (default 4) and `max_heavy_workers` (default 2) before each launch or resume
  using [Triage capacity](triage.md#heavy-capacity). Count reservations, unresolved launches and owned `blocked`
  rows. `verifying`, `integrated` and `ready_to_merge` retain their slots like `in_progress`.
  An unblocked owner already counted against the limits reuses its slot. Only a verified release of a slot
  frees it. For Triage dispatch, use only the [claim gate](triage.md) after selection, never ordinary reservation.
- Change the selected ordinary `queued` row to `in_progress` once before launching; include its queue ID in the kickoff.
  Keep an empty owner on an uncertain launch until verified by ID, and requeue only with proof it did not occur. For an eligible
  paused worker, reserve the row with its existing owner and resume that session in place. Never duplicate it.

## Yielding heavy work

When an eligible build-priority heavy item is waiting and every heavy slot holds lower-priority work in refill order:

1. Pick only workers that can yield safely: skip any that are mid-merge, mid-push, or waiting on a user
   decision. From those, ask the last in refill order with `send_session_message` to
   yield at its next safe checkpoint: commit or stash work in its worktree, stop its own heavy processes
   cleanly, keep its session, and reply `YIELDED <id>`. If none can yield safely, the build item waits.
2. Keep counting that slot as occupied until the worker confirms. A request to pause is not released capacity.
3. On `YIELDED`, verify the requested ID, current owner and stopped work before releasing capacity. Set its row
   `queued`, preserving owner, kickoff and enqueue time. Return to [refill](#refill): recheck holds, eligibility,
   priority and both limits. Skip a now-held build; the yield reserves no slot for it.
4. Never stop sessions, kill jobs, or interrupt a worker mid-merge, mid-push, or while it waits on a user
   decision. A worker that cannot yield safely keeps the slot.

A yielded item takes its turn by the same order when a slot frees, but resumes by messaging its existing
`owner_session_id` to continue in its own worktree. Never start a new worker for it.

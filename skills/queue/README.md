# queue

`/queue` is `/spawn` plus a list. Each request starts one worker session that
owns the whole job, including the merge, and adds one line to the Project's
`project_queue` list.

## What it does

- Defaults to an autopilot coordinator and autopilot workers where supported.
  Explicit choices win. Pending decisions block only the affected work.
- Writes one standalone kickoff per item: your words verbatim, repo context, a
  goal, and "build, test, fix, and merge it yourself".
- Starts a worktree worker session, records one list row, and replies in one
  sentence.
- Workers rebase, run the repo's checks, merge when clean, and fix their own
  conflicts. There is no READY handoff, merge lock, or clearance step.
- At worker stops and natural wakes, [resolve decisions](references/decisions.md)
  with direct prompts for user actions and named retry signals for external waits.
  One standing approval per release covers its merges and deploys; only public store
  submission asks you. Failed health checks roll back automatically.
  Interrupted workers resume only after a capacity check and clearance of any holds.
  Workers reassess scope on every kickoff and resume. High-risk actions use `go` first, even without edits;
  late `go` activation is reported, not a blocker. Review, CI and rollback are the safety net.
  Research stays open until you choose implementation, questions, a detailed issue or another next step.
- At completion, release or a natural wake, the coordinator [checks live children](references/archive.md)
  against assignment history, including workers replaced on a queue item. It archives eligible workers
  and records why others must stay, such as unpushed work or a live preview. Separate follow-ups need a verified
  queue ID or owning-repository issue link before archival. An accepted message alone is insufficient.
  Cleanup files issues through `pr` and verifies release placement. Only unscheduled work goes to `Later`.
  A frozen release that needs a new assignment requires a decision before cleanup.
  Incomplete history, unanswered feedback and unverified outputs keep workers open even after a completion notice.
  The coordinator rechecks the latest turn, eligibility and `worker_archive` immediately before archiving.
- Queue ranks ordinary and Triage work by release group, then priority, then oldest eligible first
  (`max_active_workers` defaults to 4, `max_heavy_workers` to 2).
  Workers report completion or blockers directly, without idle subscriptions.
  Explicit Auto tiers travel with the model on every launch.
  Keep `enqueued_at` for FIFO, `updated_at` for changes and `completed_at` for the completion chart.
  A verified pause lets a prerequisite use the parent's slot. The same
  worker resumes after dependency success and capacity recheck.
- `/queue status` reads the list and live sessions on request.
- Keeps [release records](references/releases.md) in `project_releases`
  current (`planned` -> `in_progress` -> `testing` -> `shipping` ->
  `released`) and links queue items to the release they ship in with
  `release_id`. Internal builds close once merged and verified, superseded
  releases close with a note, unresolved items move to the next release or
  close, and each wake reconciles releases idle for 6+ hours.
- Orders eligible work by [priority](references/priority.md) and a
  [rolling release window](references/releases.md#rolling-window): the
  delivery candidate and its actual prerequisites go first; isolated
  next-release work starts in spare capacity during verification, approval
  waits, and shipping. Holds, limits, owners, and FIFO ties are preserved.
- The [15-minute check](references/check.md) is on by default whenever work is queued and wakes the same
  coordinator. A tick skips while the previous check still runs. It stops when idle and resumes for new work.
  Explicit off stays off. Each wake uses a session turn.
- `/queue status` answers in four plain lines: Shipped, Moving, Stuck, Needs you.

When Project Setup enables [per-issue Triage](references/triage.md), Queue
records decisions and claims each approved effect once. Issues default to Ask;
notify-only repos stay read-only, and auto-go requires an explicitly
pre-approved route. Deferred issues stay quiet until reopened.

## Use it

```text
/queue fix disabled button contrast on light theme
/queue status
```

## Development

```sh
npm test
npm run eval:lint
```

For a version comparison, use Copilot Evals to open the repository's
`experiments/queue-continuity.experiment.yaml` in a checkout containing
the pinned commit. Verify it with `git cat-file -e e2b4fdf462464d13366389a69cdd60dd2d9f88f8:skills/queue`.
After run approval, the native runtime prepares the ignored baseline directory
from Git. Plain Vally cannot prepare that directory. Model trials may cost credits.
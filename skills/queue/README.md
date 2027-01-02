# queue

`/queue` is `/spawn` plus a list. Each request starts one worker session that
owns the whole job, including the merge, and adds one line to the Project's
`project_queue` list.

## What it does

- Writes one standalone kickoff per item: your words verbatim, repo context, a
  goal, and "build, test, fix, and merge it yourself".
- Starts a worktree worker session, records one list row, and replies in one
  sentence.
- Workers rebase, run the repo's checks, merge when clean, and fix their own
  conflicts. There is no READY handoff, merge lock, or clearance step.
- The coordinator stays quiet. It steps in only for a reported blocker or when
  two workers edit the same files.
- Skips requests that an open item already covers and replies with its ID.
- At most `max_active_workers` (default 4) workers run at once, and heavy
  local work (native builds, emulators, VMs) is limited by
  `max_heavy_workers` (default 2). Extra items wait as `queued` and start
  when a slot frees.
- `/queue status` reads the list and live sessions on request.
- Keeps [release records](references/releases.md) in `project_releases`
  current (`planned` -> `in_progress` -> `testing` -> `shipping` ->
  `released`) and links queue items to the release they ship in with
  `release_id`. Internal builds close once merged and verified, superseded
  releases close with a note, unresolved items move to the next release or
  close, and each wake reconciles releases idle for 6+ hours.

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
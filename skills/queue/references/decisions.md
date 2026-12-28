# Decision rules

Plain rules for the coordinator and every worker kickoff, follow-up and resume.

## Before acting

- Reassess scope and risk on every kickoff, follow-up, relay and resume. Keep read-only work read-only.
- For authorized high-risk work (auth, billing, schema, release), invoke `go` before the first high-risk action,
  even a one-line edit or a no-diff action such as a release gate, watcher write or publication. Status reads and
  routine small fixes keep the direct route with the repo's checks.
- Accept clear in-scope coordinator instructions without a duplicate relay. Use the host relay for user quotes.
  Coordination grants no new permission or authority over detached sessions.
- Workers own provider setup through verification with authenticated MCP, API or CLI tools. Never request, store or
  show credentials. Open the official sign-in or consent flow and ask only for the human step.

## Releases and production

- One standing approval per release covers its merges and deploys, even as main moves. Record it on the release row.
- Only public store submission (App Store review, Play production) asks the user, once per submission.
- Scope outside the approved release or a different production target needs its own approval.
- Before a push or merge, check which CI jobs it triggers (event, branch, paths). Hold unknown production effects.
- Watch health checks after each deploy. On failure, roll back automatically, then report it.

## Accepting delivery

- Done means the change reached the remote destination. Local commits and open PRs alone are not done.
- `go` activation order is advisory. If `go` started late, the worker says so in its report; do not block delivery
  on event order. Review, CI and rollback are the safety net. Never repeat a completed external action.
- Close a fully resolved linked issue when authorized, then apply [archive checks](archive.md).

## Each stop

Check blocked, waiting and done-but-unarchived rows against live evidence and fix stale status. Resume only verified
unintended stalls in the same worker. Respect stops, pauses, holds and pending answers. Recount both limits,
including Triage, before any launch, retry or resume. Never schedule sweeps.

1. **Needs user.** Mark the row `blocked` with owner, exact action and linked issue (if any). The session holding the action
   calls `ask_user` this turn: one plain yes/no question with its effect and what waits on No. A coordinator
   receiving a worker report owns the ask unless a matching live prompt exists. Batch related decisions in one
   prompt and keep one live prompt per blocker. Never answer by proxy or default. If dismissed, stay blocked and
   ask again on the next relevant interaction, never on routine wakes. Keep other eligible work moving.
   A frozen release that needs a new issue assignment is a Needs user placement decision.
2. **External blocker.** Mark `blocked` with owner, next action and unblock signal. Recheck on that signal.
3. **Research.** Save findings and the pending choice (implement, follow-up questions, file an issue, other). Keep
   it blocked until answered; never archive it.

## Status

On request, answer in four plain lines. No SHAs unless asked.

- **Shipped:** what reached users or main.
- **Moving:** what workers are doing now.
- **Stuck:** what is blocked and on what.
- **Needs you:** the one decision waiting on the user, or `nothing`.

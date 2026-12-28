# go

Plan, test, and implement the current context, then hand verified changes to pr for delivery and merge.

## Install

```sh
npx skills add jongio/skills --skill go --skill gut-check --skill test-doctor --skill pr --skill doc-doctor --skill ready --skill create-session-board-canvas
```

Invoke `/go <context>` with an issue, conversation, code, or error. New and changed visuals appear inline in the session where supported.
Reassess direct requests, relays and resumes when scope changes. Invoke `go` before any high-risk action,
including release gates, watcher writes and publication without edits. Check the actual shell command:
a status query stays read-only. Disclose missed steps and verify outcomes without repeating the action.
`go` drives the request end to end. It treats a plan, recommendation, or
review verdict as a step to act on and asks only before irreversible, costly,
messaging, or publishing actions, or when the request is truly ambiguous.
For larger or high-risk designs it runs [`gut-check`](../gut-check/SKILL.md)
and applies its recommendation. It plans, adds regression tests with Test
Doctor, implements the change, gets an independent review, and fixes what the
review finds. Before handoff it runs [`ready`](../ready/SKILL.md) as a quick
self-check and fixes confirmed findings. Failed required tests, lint, or builds
block handoff until fixed. `pr` then owns Git, CI, reviews, and merge, and the
default merge mode still waits for your approval.
Only `pr` invokes `doc-doctor`, so calling `go` does not run it twice.
At closeout, unfinished requirements stay on the original task. Separate actionable findings get a confirmed
queue ID or owning-repository issue link. Automatic filing requires authorized `issue_tracking=auto` for that
repository. Read-only audits report findings without writes; explicit deferrals stand.
`go` runs every workflow step on every run, including an independent review, and
always calls `pr`. When publishing is not allowed or possible, `pr` stops after
its local stages and reports "not published".
At every workflow stage transition (`Worktree`, `test-doctor`, `Implementation`,
`ready`, `PR` handoff), before launching any synchronous `task`/`research`/`rubber-duck`
sub-agent or blocking `read_powershell` wait, and when acknowledging mid-run user
messages, `go` requires a 1-line user-visible status update
in `assistant.message.content` outside `<thought>` alongside the tool call (and
outputs the Step 1 plan and acceptance criteria in visible `assistant.message.content`
before invoking `test-doctor`) so sessions never stall on silent `"Working..."` turns.
During PR monitoring under `pr`, rebuild `--expected-reviewers` from live
`reviewRequests` plus prior human reviewers, relaunch `pr-watch-daemon.mjs watch`
after every feedback disposition, never stop or go idle while any requested
reviewer is still pending or any required CI check on the current head is still
`IN_PROGRESS`, `QUEUED`, or `PENDING`, and send visible progress updates with a
timestamped PR status table on watcher launch, relaunch, and every poll/wait.

When explicitly requested by the user, `go` opens or reuses the session progress
canvas (`create-session-board-canvas`): kanban, actual primary/subagent team,
canonical task percentage, blockers, and delivery status. It does not create or
open the session board by default when not requested.
One shared runtime bundle keeps session data isolated and retains goal history.
Agents report work and results; primary verifies before marking tasks done.
Missing canvas support uses a disclosed text fallback and does not block `go`.
When active, the same board continues through the `pr` handoff, including approval waits.

Scope follows affected user journeys and their shared behavior owner, not just
edited files. Test Doctor checks equivalent entry points against one intended
contract; `pr` receives that evidence and justified differences. This does not
authorize broader edits or a whole-repository audit.
Identify trust boundaries and host/native fixture prerequisites before coding.
Missing host evidence stays an explicit gap; a local smoke test cannot establish
cross-host success.

## Worktree choice

By default, `go` works in a linked worktree. It detects and reuses an existing
worktree without prompting. In the main checkout, it asks **Create worktree
(default)** or **Stay here** before tests or edits, even in merge auto mode.
Creating uses the configured external worktree root (or asks for a location);
staying applies only to this invocation. Existing edits remain protected.

## Merge choice

The default is to ask for final merge approval once the PR is ready:

```text
/go <context>
/go --merge=approval <context>
/go --merge=auto <context>
```

Use `--merge=auto` (or "auto merge") to authorize merging after all CI, review,
and feedback gates pass, without a final merge prompt. Use `--merge=approval`
(or "ask me before merging") to require that prompt. The choice is passed to
`pr` for this invocation only; standing policies and reviewer approvals do not
override the default. Conflicting choices require clarification. Auto mode
does not enable GitHub's `--auto` queue or bypass other approval boundaries.
If CI would deploy to production, approve that exact target and revision
separately before the triggering push or merge.
Without final confirmation in approval mode, delivery pauses as awaiting
merge approval, not merged.

Both modes default to **squash merge and delete the PR branch afterward**. Ask
for another strategy or to keep the branch explicitly if needed; `go` carries
those choices to `pr`. Unsafe local cleanup is reported, not forced.

## Development

```sh
npm ci --ignore-scripts
npm test
npm run eval:lint
```

Deterministic tests check portable skill shape and journey-contract instruction
wiring, not agent compliance. The existing Vally capability eval exercises the
workflow when separately authorized; the new cross-surface scenarios have not
been evaluated with an agent.

## License

MIT. See [LICENSE](LICENSE).

# create-session-board-canvas

A live session and opt-in project fleet board: current-session kanban, canonical
completion percentage, primary/subagent team, blockers, ready-next tasks, plan,
goal history, and delivery/approval status - plus viewer-gated cross-session
project rollups, an operator attention inbox, session drill-down, and conservative
recovery controls. Zero coordinator agents and zero background model tokens.
Active work shows explicitly session-owned PRs/issues, safe links, and
head-pinned CI summaries with their observation time.

## Install

```sh
npx skills add jongio/skills --skill create-session-board-canvas
```

The aggregate or individual skill plugin discovers the bundled Copilot
extension. For a plain skill-only installation, preview a thin user loader:

```text
node <installed-skill-dir>\scripts\setup.mjs --dry-run
node <installed-skill-dir>\scripts\setup.mjs --approve <displayed-hash>
```

Approve that exact preview, reload extensions, then ask:

```text
Create a canvas that shows session progress
```

One bundle supplies code/assets for all sessions. Only lightweight JSON is
stored in each session workspace at `files\session-progress\board.json`
(session-scoped storage is used when workspace support is absent). State lasts
as long as that session and survives panel reopening and extension reload.
Re-run setup after moving/reinstalling a plain skill; never overwrite an
unowned loader. No per-session runtime copies, global daemon, or remote store.
Dangling loader and ancestor symlinks are refused, including at approval
revalidation; a missing link target is not an absent, replaceable loader.

## Sources and reporting

The current session's plan and SQL `todos`/`todo_deps` remain canonical. Agents
use `session_progress`; primary verifies results before changing canonical task
status. Reports of `result_ready` do not mean accepted work. Task percentage
is done/total leaf tasks; parent milestones show subtask roll-ups without
double-counting. No-task progress is unknown, and 100% tasks does not mean merged.

**Needs attention** is reserved for operator decisions/actions. Agent blockers,
task failures, and dependency waits appear separately in **Blockers & dependencies**,
with ownership and cross-subagent links. Reports default to
`requiresOperator: false`; explicit operator requests clear when superseded.

All task titles stay visible. Expand a task for its ID, parent, and full reports;
delivery evidence, activity, and the plan stay collapsed until requested.

Successful session PR/issue controls mirror their explicitly owned targets into
Active work. Commands and tools publish ephemeral invalidations; the board
rereads the existing list tools through the native permission pipeline.
Notification text is not ownership evidence. Refresh also requests those
current tracking snapshots; denied or unsupported reads stay unverified.
CI is a verified, head-pinned snapshot published by the existing
PR workflow, with an observation time; the board does not start another poller.
Wrong-head, stale, and incomplete green snapshots are rejected. Unknown tracking
or CI is labelled unknown rather than shown as an empty verified list.

See the [reporting contract](references/reporting.md) for action fields,
ownership, sequences, assignments, relays, and delivery phases. Each new goal
gets an explicit task mapping; earlier goal history is retained.

## Supported hosts and recovery

Requires a Copilot host with canvas/extension support, plan/todo RPC readers,
and runtime-attributed tool callers. The core provider was verified against
CLI 1.0.104; command-to-board tracking sync additionally requires native tool
execution RPC support. Hosts without
those capabilities use text progress; the skill never blocks `go` merely
because the board is unavailable. Already-running or read-only agents may lack
the reporting tool: primary relays their returned reports with provenance.

Source failures/ambiguous empty reads retain the last snapshot and show stale
state. Partial reads retain missing active-goal rows with a stale warning until
the rows return or primary confirms removal; retained tasks still accept reports
that clear operator requests. Archived-goal omissions do not make the current
goal stale. Refresh or reconnect rehydrates canonical sources. Do not confirm an
empty read without independently verifying canonical task removal.
An empty current goal may adopt an empty read when only archived rows remain;
active or unmapped work still requires independent removal confirmation.

The session provider uses a local OS-owned IPC lease so duplicate loaders do
not register duplicate tools. On Windows/Linux the lease disappears with its
process. On other Unix hosts an unclean termination may leave a socket under
the system temporary directory; fail closed and restart/clean that exact stale
socket only after verifying no provider is running. It carries no session data.

No automatic PR/issue enrollment, permission escalation, task edits from the UI,
or model API calls. Default `This session` mode performs zero cross-session
scans and zero fleet polling; while a panel is open it runs a 15-second session
refresh timer and uses a short-lived off-thread `worker_threads` SQLite reader
when `session.db` is present so `project_queue` reads stay non-blocking.
The worker has separate startup and read deadlines. A failed or partial read
keeps the last snapshot marked stale.

## Opt-in Project Overview & fleet views (`Project overview` / `Projects & sessions` / `Attention inbox`)

Opening with `{ scope: "overview" }` or `{ scope: "fleet" }`, or switching tabs
in the header, activates the viewer-gated Project Overview and fleet workspace.
Each open panel keeps its own selected tab. Panels share the same refresh work.

- **Project Overview (`scope: "overview"`):** Start with the current build's status,
  summary, active work, blocker and next step when recorded. **Build order** shows
  upcoming builds for the same repository, including named releases and plans with no tasks, then history.
  Planned builds stay **Planned**; expand a build to see which tasks are blocked.
  Expand a row or **Build details** for tasks, stages and the
  [coordinator estimate](references/reporting.md#release-estimates).
  Use **Open session** on an assigned task in the current release, release details,
  queue or task cards. **Inspect** stays on the board. The overview distinguishes
  unassigned work from unavailable owners and never matches owners by task name.
  `project_queue.release_id` resolves against project-wide or matching repository
  `project_releases` records. Unresolved IDs stay unassigned. Otherwise use `target_build`;
  a null target leaves a row unassigned. Only legacy queues without release records or
  target columns use text matches. Numeric queue priorities display as P0, P1, etc.
  Deferred items stay outside progress totals. Hide completed hides finished builds, while **View deferred**
  opens the queue filtered to those tasks and their reasons. Deferred-only builds remain visible.
  Shipped means the coordinator recorded `released`, or for legacy tracks, every
  participating repository has matching published evidence in the GitHub snapshot.
  A unique `active_release_scope` match takes priority, then testing or rollout,
  then in-progress work and the first unfinished legacy queue track.
  Current work appears first, upcoming builds in ascending order, then history (newest first).
  Hide completed filters both release views. Tasks done does not imply shipped; pending reviews stay visible.
  Detailed cards include a workstream donut and stacked stage pipeline, active workers and
  capacity meter, CI and build health bar chart, release gate and latest version
  card, active in-progress releases with mapped child sessions and live task/CI
  status, attached repositories with bounded local git status
  (`core.fsmonitor=false`), cached head-verified PR CI, explicit
  operator-triggered GitHub Actions and Releases fetching (`refresh_builds`,
  zero background polling), cadences and automations (`get_session_automation` +
  scoped `list_workflows`), read-only allowlisted Project settings, and a
  7D/14D/30D velocity chart.

- **Zero-interference performance isolation:** Local `$COPILOT_HOME` reads run in
  an off-main-thread `worker_threads` worker only while a fleet tab is open and
  stop immediately when closed. Per-session `session.db` queries open with
  `readOnly: true`, `PRAGMA query_only = ON`, and a short busy timeout, closing
  handles immediately in `finally` and caching by `mtime` so active sessions and
  Windows workspace archival are never blocked. Server registry files are
  sanitized on read so tokens and ports are never retained or serialized.
- **Shared Inbox:** The dashboard counts **Waiting on you** and **To verify**
  across visible managed projects by default. Filter by coordinator, including
  its workers across repositories. The board reads saved Waiting on you
  requests from each known managed session even when its panel is closed.
  Waiting takes precedence over an earlier answer; Sent appears in **With
  Copilot**, Closed in **To verify**, and cleared requests stay hidden.
  Blocked or paused work without an operator request appears in **With Copilot**
  without raising the decision count. The source file stays read-only. Replies
  go to the owner session and dashboard actions apply to the displayed version.
  While delivery is pending, other panels cannot clear the saved request.
  A missing receipt leaves the message unconfirmed. Check the owner session;
  the board waits for matching evidence and never automatically resends it.
  Operator reports can supply [structured decisions](references/reporting.md)
  with a heading, bullets and one-click replies. Expand Details or History
  for longer context. If a fleet list is truncated, the board can recheck
  its own operator report with a targeted host lookup. Other owners still
  require their own verified identity.
  **Refresh all** updates the fleet; **Check
  status** rechecks the item's owner without sending a message. **With Copilot**
  keeps answered requests and follow-ups. A new owner response and idle status
  with no known unfinished work move the thread to **To verify**. Inspect the
  result independently, then use **Verify & clear** to recheck and remove it,
  or reopen a failed verification and reply with the correction. After a
  status outage, fresh owner evidence can return a thread to **To verify**
  without another operator reply. A manual reopen waits for follow-up. Choosing a
  preset sends it immediately and keeps a different draft for follow-up.
  Use Send or Ctrl+Enter for custom text. Follow-ups include the original
  question and a unique reply tag for the owner to echo. Older tags cannot
  verify a later reply. Running, paused or failed factories prevent verification.
  When an owner has multiple
  threads, only a matching request ID or echoed tag can identify a result.
  Unattributed messages stay in the originating session.
  The per-user `session-progress` artifact `inbox.json`
  keeps open threads across restarts. Owner replies come from bounded local
  session event tails; open the originating session for older or unavailable
  history. If shared history is unreadable, live prompts remain visible but
  require a response in the owner session. Session-only mode does no fleet discovery.
- **Operator controls:** Answer `ask_user` prompts (`choices` and freeform)
  inline via `answer_session_input`, preview `plan.md` and approve/reject
  coordinated child plans (falling back to confirmation-gated `ghapp://sessions/<id>`
  links for uncoordinated root sessions), jump to permission/MCP prompts, and
  steer or wake desktop sessions via `send_session_message` (`immediate` or
  `enqueue`). Standalone CLI sessions display copyable `copilot --resume <id>`
  commands.
- **Observational stall classification & manual recovery:** The board surfaces
  interrupted, errored, or idle-stalled sessions with a 60-second grace window
  and strict non-retryable exclusions for `401`/`403`/OAuth, repository trust,
  quota, user aborts, and active operator prompts. Recovery is strictly manual
  via explicit operator wake actions (`recover_session`), with persisted
  per-session attempt counts and bounded recovery history.

Generic canvas apps belong to `create-canvas-app`; footer management belongs to
`session-statusline`.

## Development

```text
node --test --test-concurrency=1 skills\create-session-board-canvas\test\*.test.mjs
node skills\create-canvas-app\scripts\check-kit-freshness.mjs skills\create-session-board-canvas\runtime
```

Use the repository's locked Vally toolchain for skill/eval lint. Capability evals
require separate authorization; deterministic tests do not prove agent routing.

## License

MIT. See [LICENSE](LICENSE).

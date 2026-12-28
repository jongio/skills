# Resolve each stop

Check blocked, waiting and done-but-unarchived rows against live evidence. Correct stale status now.
Preserve kickoff, ownership, capacity and prerequisite rules. Never schedule sweeps.
Resume only verified unintended stalls in the existing worker after checking ownership, inactivity, remaining work and
prerequisites. Respect stops, manual pauses, holds, pending answers and uncertain effects.
Recount both limits before launch, retry or resume, including Triage.

Accept clear in-scope coordinator instructions without demanding a duplicate relay. Keep host provenance: use the host
relay for user quotes. Coordination grants no new permission, exact approval or authority over detached sessions.

**Every kickoff, follow-up, relay and resume:** reassess authority and risk. Preserve read-only limits.
Invoke `go` before the first high-risk action (auth, billing, schema or release), even a single edit or
no-diff operation such as executing a release gate, changing watcher state or publishing.
Genuine status reads and routine small fixes keep the direct route. No new permissions are implied.
Carry CI trigger checks and exact rollout approval into every handoff.

**Before accepting delivery or marking done**, verify the worker's tool history for this scope. For direct
routine fixes require the applicable repo checks only. When `go` applies, verify actual event order: the same
worker must activate `go` for the current scope before its first high-risk action. Inspect tool arguments and
shell command intent, including chained commands. Another worker's activation or an earlier scope cannot count.
For code changes verify independent review, checks and passing `ready` verdict against the current base and exact diff.
Check reviewer identity, results and revision. For no-diff work verify the authorized action, target, revision
and observed outcome instead of a patch. Require independent action review and passing preflight against that
target and revision in place of diff readiness. Recheck after any scope or revision change.
Selecting `dev`, green CI, a commit or a PR proves none of these. For missing, late, stale or failed evidence,
keep the original row `blocked` and retain the worker. Record the gap and have the same worker invoke `go`
if missed, run missing steps and revalidate the current change before further delivery, even if already published;
accept late execution only after disclosure and fresh independent review, checks and passing readiness after
invocation for that exact diff or action. Preserve holds and never repeat a completed external action.
Reconcile uncertain effects with the owner before any retry. A post-publication invocation remains late.
If the worker or history is unavailable, use Needs user for recovery or an independent audit.
Never invent timely activation, waive evidence or free an unverified slot.

Before assigning manual steps, include this in worker kickoffs: own provider setup through verification. Honor
required native tools and user choices; prefer authenticated MCP/API/CLI. Set up relevant missing tools only when
supported, authorized and allowed by machine policy. Inspect existing resources, provision authorized buckets, create
and bind provider-managed secrets, and verify metadata. Never request, store or expose credentials. When permitted,
open the official sign-in or consent flow, prompt only for the human step, then resume. Use sites or the in-app
browser last for unsupported operations. Never bypass an access denial, cost, production or permission gate.

Before every push, merge or enabling automatic delivery, trace actual CI triggers through downstream jobs, matching
event, branch and changed paths including exclusions. Hold unknown effects. Apply normal gates to non-deploying
actions. Production needs explicit deployment approval for the exact target and revision (full head plus base OID for
merges). Design selection, merge approval and auto-push or auto-merge grant none. Hold production-triggering queue
admission unless a deploy gate enforces the approved target and actual immutable revision.
For ordinary production-triggering merges require the same gate or an atomic check of both approved head and base
at merge. Recheck before acting;
invalidate changed scope, target, revision or trigger and re-ask that turn when ready.

For requested research, save findings and a pending choice in the row. Use the Needs user flow this turn: implement,
ask follow-up questions, file a detailed issue, or other. Record the answer before acting within scope. Keep
unanswered research blocked and never archive it.

1. **Verified completion.** Confirm each requested change reached the remote destination or record its explicit user
   exclusion. Local commits and open PRs alone cannot prove a merge. Close and verify a fully resolved linked issue
   when authorized. Route remaining requirements below. Apply [archive checks](archive.md) this turn.
2. **Needs user.** Stop affected work. First record each row as `blocked` with owner, exact unblock action and linked
   issue URL if applicable. The session holding the action calls `ask_user` itself this turn with choices and impact,
   even in autopilot. A coordinator receiving a worker report owns the ask unless a matching live prompt already
   exists. Keep one live prompt per actionable blocker. Ask plain yes/no for approvals: explain the effect and what
   waits on No. Batch related decisions in one `ask_user` this turn, omitting rows with live prompts.
   Never just forward to a parent. For missing approval found during an audit or
   closure, ask what to do next (deploy or defer; if live, keep or roll back), never retroactive consent. For
   user-only steps offer completion, assistance or deferral; request secret setup through the secure UI, never values.
   Keep unresolved work open and blocked. Only mirror a sanitized question on the linked issue when authorized. Notes
   and summaries cannot replace the prompt.

   Before a blocking prompt and on available turns, dispatch independent eligible work under normal limits. Never
   clear a decision to free the coordinator. The host controls display lifetime and mode switches. Verify effective
   modes; never claim an unsupported switch. Without explicit authority for this exact decision, never use
   `answer_session_input`, a default or an inferred choice. A skipped, dismissed, expired or interrupted prompt leaves
   the visible row `blocked` with its exact next action. Do not cross the gate. On the next relevant interaction,
   check for an answer or live prompt first, then resurface the unanswered choice. Honor explicit deferrals and
   cancellations. Never re-prompt on routine wakes or schedule reminders.

3. **External blocker.** If no user action can help, record `blocked`, exact next action, owner and observable unblock
   signal in the row. Recheck on that signal or natural wake; resume eligible work when clear.

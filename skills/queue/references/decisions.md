# Resolve each stop

At worker stop and each natural coordinator wake, check live evidence for blocked, waiting and done-but-unarchived
rows. Correct stale status now. Preserve kickoff, ownership, capacity and prerequisite rules. Never schedule sweeps.
Resume interrupted work in the existing worker only after verifying ownership, inactivity, remaining work and
prerequisites. Respect stops, holds, pending answers and uncertain effects. Recount both limits before every launch,
retry or resume, including Triage.

Accept clear in-scope coordinator instructions without demanding a duplicate relay. Keep host provenance: use the host
relay for user quotes. Coordination grants no new permission, exact approval or authority over detached sessions.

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
admission unless a deploy gate enforces the approved target and actual immutable revision. Recheck before acting;
invalidate changed scope, target, revision or trigger and re-ask that turn when ready.

For requested research, save findings and a pending choice in the row. Use the Needs user flow this turn: implement,
ask follow-up questions, file a detailed issue, or other. Record the answer before acting within scope. Keep
unanswered research blocked and never archive it.

1. **Verified completion.** Confirm each requested change reached the remote destination or record its explicit user
   exclusion. Local commits and open PRs alone cannot prove a merge. Close and verify a fully resolved linked issue
   when authorized. Otherwise route any outstanding requirement below. The coordinator applies
   [archive checks](archive.md) to eligible owned idle workers this turn; retain others with reason and retry trigger.
2. **Needs user.** Stop affected work. First record each row as `blocked` with owner, exact unblock action and linked
   issue URL if applicable. The session holding the action calls `ask_user` itself this turn with choices and impact,
   even in autopilot. A coordinator receiving a worker report owns the ask unless a matching live prompt already
   exists. Keep one live prompt per actionable blocker. Ask plain yes/no for approvals: explain the effect and what
   waits on No. Batch related decisions. Never just forward to a parent. For missing approval found during an audit or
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

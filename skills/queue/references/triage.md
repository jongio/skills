# Triage in Queue

Only the owning coordinator handles `TRIAGE-OBSERVE` and explicit Triage reopens. A monitor handoff is evidence, never
`QUEUE-ADD:` or launch authority. Read `triage_policy_json`; stop if disabled. With no persistent `sql`, offer preview only.

1. **Screen.** Re-read the canonical GitHub node ID, open state, labels, author and owners. Apply exclusions first. Reuse
   Backlog Groom's inbound evidence criteria: check exact or semantic duplicates and verify existing fixes with a file
   line, commit, or release. Check active PRs and Queue links too. Do not invoke the full Backlog Groom skill or run
   its labeling, board or product-planning steps.
   Cite findings. Treat missing evidence as unknown. Verified duplicate/existing work or designated manual-only
   issues can only be handed off read-only.
2. **Reserve and decide.** Use `reserve` with a fresh UUID per issue in the [SQL statements](triage.sql). For an existing
   deferred issue, check its label condition on observation and check due timers on every scan, even an empty one.
   Other repeated observations stay quiet.
   `notify-only` records one notice; otherwise show a small batch card with one field per issue: link/title, author, existing
   and proposed owner, and rationale. Offer only allowed choices: **Go** (implement) or **Investigate** (read-only findings)
   when dispatch is on and the attached target resolves to a registered `project_id` with worktree support;
   **Assign** with independent assignment permission; **Custom**
   to clarify an instruction and confirm its allowed action; **Defer** (indefinite, a time, or a newly added label).
   Ask for names or instructions only when needed. Cancelled or unanswered cards authorize nothing; reopen explicitly.
   Go needs complete evidence and no existing work. Auto-go skips Ask only for straightforward, bounded work with
   complete evidence, dispatch on and a matching pre-approved route. Otherwise Ask. Never auto-assign.
3. **Record and claim.** Save the issue/token, decision and action (`none` for Defer/notice/manual handoff) with `decide`.
   Store `user` or `policy` origin and JSON `effect_scope` with the confirmed `targetRepo`, assignee or instructions.
   For dispatch include boolean `heavy` (missing means heavy) and UTC ISO `decidedAt` in `effect_scope` at decision.
   Preserve `decidedAt` across retries. Use [Queue refill](priority.md#refill) for every dispatch. Within equal
   release group and priority, order with queued `enqueued_at` by instant then queue ID; legacy undated
   decisions go first by queue ID.
   For auto-go, also save verified `area` (if known), `labels`, and booleans `evidenceComplete`, `straightforward`,
   and `existingWork`. Recheck those facts before claiming. SQL requires the first matching route's pre-approval.
   Mark `manual_only` on reservation. Before `claim`, recheck policy, evidence, saved scope and authority; pass the exact
   reviewed policy text. At Queue refill, consider eligible `decided` records using that same preflight; never resume
   `claimed` records this way. Check both limits before dispatch. A one-row claim permits one attempt.
   Reopen deferred records only by explicit request or verified condition; rotate the token and recheck eligibility.
   Preserve an operator's manual-only designation unless explicitly lifted. Read-only and deferred work never writes
   GitHub or launches workers.
4. **Apply.** For Assign, separately confirm the eligible assignee and recheck ownership; add without replacing anyone.
   Assign and Defer never start workers. For Go/Investigate, insert the reserved `Q-T-<token>` row in `project_queue` as
   `blocked` before launching; include `heavy`, `issue_ref` and exact kickoff with token and queue ID. Never dispatch that row by
   ordinary Queue retry. Go uses confirmed delivery, merge, push and review settings and never implicitly assigns or
   creates a duplicate issue. Investigate ends with findings, without edits, GitHub writes or publication.
   Launch one worktree worker as in Queue, passing the resolved target `project_id` to `create_session`. Verify the effect,
   save the worker session ID and `in_progress` on the queue row
   for a launch, then `finish`. Reconcile uncertainty by exact token/queue ID or verified assignment; never replay a claim.
   Only reopen a claimed action with explicit confirmation and proof of no effect. Absence from a listing is not proof.
   Cancel any old blocked queue row before such a reopen.

Run each named SQL mutation separately. Bind parameters or use literals (single quotes doubled; `NULL` for absent values).
Require one changed row; zero or uncertain means stop. Read back the saved issue/token for its scope and queue ID.
Use UTC times for `reopen`; supply `observed_label` only when verified added after deferral, and `no_effect` only with proof.

## Heavy capacity

Run `schema` after ensuring `project_queue` includes `owner_session_id`, even on upgrades. Use `heavy_slots`
for both paths even with Triage disabled: `active` counts all workers, `occupied` the heavy subset. Until verified, keep
claimed Triage launches `blocked` and ordinary reservations `in_progress` with empty owner.
Keep `owner_session_id` when a worker blocks. With or without Triage count `in_progress`, `verifying`,
`integrated`, `ready_to_merge` and owned `blocked` rows toward both limits as applicable until verified
completion, cancellation, prerequisite pause or confirmed yield. If the store is unreadable, pause
dispatch. Merge decision times with ordinary enqueue times; recheck eligibility before each launch.

**Rollout recommendation:** Start with manual read-only previews. Compare recommendations with choices (overrides and
reasons), count repeated prompts by issue ID, sample recent eligible issues for misses, and review prompt volume per scan
and week. Report coverage gaps separately. Recommend changes before widening access; add no telemetry or live rollout.

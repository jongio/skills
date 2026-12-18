# Review and monitoring

Read this guide when reviewing, requesting reviews, watching a PR, repairing
CI, or handling feedback.

## Code review

Review the changed behavior and affected callers, including CLI/function
contracts, lifecycle symmetry, and fail-closed mutations. For external effects
or single-use reservations, keep unknown outcomes unknown. When called directly
without a matching `go` review, use `code-review` or one bounded read-only
cross-model review that may not edit or run commands; your own reread does not
count. Pass an explicit architecture/ownership lens: canonical state and reader
consistency, layer boundaries, owner metadata/provenance versus hardcoded
bare-name lists, workspace safety/domain primitive reuse, cross-module or
inverted predicate duplication, active/pending experiment-arm isolation,
doc-comment or model-facing prompt sweeps for new variants, baseline
proportionality against comparable sibling implementations and the user's goal,
and simplification or deletion candidates (speculative CLI parsers, redundant
formatting or summary builders, and repetitive copy-pasted test fixture
boilerplate) so reviewers default to code and tests as simple as possible while
meeting all requirements instead of only asking for edge-case hardening.
Critically assess suggestions and verify confirmed fixes.

## Reviewer requests

Read paginated submitted review history and retain prior human reviewers across
pushes and resumptions. Exclude the PR author and bots. Copilot follows its
separate request and opt-out policy.

After each push, request eligible reviewers without waiting for CI. Skip
reviewers already pending or with a valid review on the full current head.
Recheck the head before each request and verify each request afterward. On
resume, rebuild the roster from live requests and reviews, not conversation
history. A failed or unknown request needs a live check before retrying.
Unrequestable expected reviewers are blockers; do not silently drop them.

By default, request Copilot. Skip it only when `--no-copilot`,
`copilotReview: false`, explicit user direction, or a verified authorized
private-owner exception applies. Verify owner and visibility; private
visibility alone is not enough. An exception never waives posted feedback or
required human reviews. When exempt, cancel an auto-triggered review run to
avoid billing.

Request or re-request Copilot through
`node <skill-dir>/scripts/pr-watch-daemon.mjs request-copilot --repo <owner/repo> --pr <number> --head <full-head-OID>`.
It cancels superseded branch runs and toggles existing requests.

## GitHub auto-merge guard

Never rely on GitHub auto-merge (`--auto`). Before preflight, right before
every push, whenever the watcher emits `AUTO_MERGE_ENABLED` or returns, and
with every monitoring status update (including quiet heartbeats), check
`autoMergeRequest` live (the watcher also checks `autoMergeRequest` on every
poll and reports `autoMergeEnabled` in status). If GitHub auto-merge is on
while any gate remains open, disable it with
`gh pr merge <number> -R <owner/repo> --disable-auto` and confirm
`autoMergeRequest` is empty before continuing; stop if it stays on. Anyone with
access can re-enable it at any time, so keep rechecking.

## Watch and status

Run the watcher in a bounded async shell:

```text
node <skill-dir>/scripts/pr-watch-daemon.mjs watch --repo <owner/repo> --pr <number> --head <full-head-OID> --expected-reviewers <csv> [--no-copilot] --since-comment-id <latestCommentId>
```

Rebuild `--expected-reviewers <csv>` from live `reviewRequests` (individual
human logins, including auto-assigned CODEOWNERS) plus prior human reviewers on
every watch launch and relaunch. Pending team `reviewRequests` stay tracked live
by the watcher until cleared on GitHub; when `--expected-reviewers` is omitted,
the watcher also automatically includes live pending human `reviewRequests`.
Pass `--no-copilot` whenever any Copilot exception above applies, and keep it
on every relaunch; otherwise never pass it. Always use
`pr-watch-daemon.mjs watch --expected-reviewers <csv>` rather than ad-hoc
`Start-Sleep` or `gh pr checks` polling loops or unpaginated
`reviewThreads(last: N)` queries. On chunk timeout, after handling `FEEDBACK_ACTION_NEEDED` or another
recoverable watch exit, or after every feedback disposition (including
comment-only or thread-resolution rounds after `FEEDBACK_ACTION_NEEDED`),
handle it and relaunch `pr-watch-daemon.mjs watch` with the rebuilt
`--expected-reviewers <csv>`, `--last-phase`, and the latest
`--since-comment-id` cursor (proceeding to merge only on `PR_READY_TO_MERGE`
after live recheck, and stopping on `PR_CLOSED_OR_MERGED` or unrecoverable
blockers). Never stop or claim
completion while any requested or expected reviewer is still pending (check
`pendingReviewers` and `expectedReviewers` surfaced by `FEEDBACK_ACTION_NEEDED`
and live `reviewRequests`). Never stop monitoring, send a pre-merge handoff, go
idle, or call `task_complete` while any required CI check on the current head is
still `IN_PROGRESS`, `QUEUED`, or `PENDING`: keep `pr-watch-daemon.mjs watch`
running until both CI checks and expected reviews finish on the current head,
and yield to idle only when explicitly gated on external maintainer workflow
approval, a user-confirmed draft hold, or an acknowledged standalone
approval-only wait below. Before yielding to idle on
`action_required` upstream workflows, wait for expected Copilot review on the
current head and resolve or disposition any resulting Copilot feedback (until
`pr-watch-daemon.mjs watch` emits `ACTION_REQUIRED` with completed clean
Copilot review). When running standalone (not coordinator-managed) and a
non-draft PR reaches CI green (or `action_required` with completed clean
Copilot review), expected bot/Copilot review complete on the current head, and
zero unresolved threads or undispositioned feedback while blocked ONLY on
pending human reviewer approval (`reviewDecision: REVIEW_REQUIRED` or pending
human `reviewRequests`) or an external maintainer workflow gate
(`action_required`), surface one concise `ask_user` checkpoint per `headRefOid`
naming the PR, short head SHA, CI/Copilot status, and exact pending human
reviewer(s) or maintainer gate (offering `Keep waiting silently on this head
until approved or changed`, `Re-request / ping reviewer(s)`, or `Handle
manually`) instead of silently idling or looping. Once the user acknowledges
`Keep waiting silently on this head until approved or changed`, pause visible
60s polling updates and yield on that same `headRefOid` as an explicit exception
to the pending-review continuous-wait and visible-update cadence above (without
claiming completion or relaxing any merge gate), resuming
`pr-watch-daemon.mjs watch` when the user asks to recheck or when approval
arrives, new feedback/CI failure appears, or a new `headRefOid` is pushed. When
coordinator-managed and reaching that same approval-only blocker state, send one
concise once-per-`headRefOid` approval-blocker notice to the coordinator via
`send_session_message` (`purpose: "needs_input"`) naming the PR, short head SHA,
CI/Copilot status, and exact pending reviewer(s) or maintainer gate so the
coordinator can surface its batched card even when `manager_sweep=off`. For multi-PR watches,
retain the cursor per PR. Do not use a recurring prompt schedule or tight
polling.

During long work, report stage, elapsed time, last result, and next event at
least every 60 seconds. Send a visible progress update and a timestamped PR
status table in `assistant.message.content` (outside `<thought>`) at stage
changes, before blocking waits, when launching or relaunching the watcher, and
on every monitoring poll/wait. Distinguish active checks, external CI/review
waits, and approval blockers. Wall-clock wait is not active execution; never
invent an ETA.

While actively monitoring, cap each shell wait at the smaller of the live
tool's wait limit and the time remaining until the next 60-second progress
update. `read_powershell` takes `delay` in seconds. If the delay is rejected,
retry the read with a valid delay and the same active `shellId`. Never restart
the active watcher. A rejected read is not a watcher exit or chunk timeout.

## Base and CI changes

Recheck base policy while monitoring and before merge. Do not chase base
movement. Preserve the PR head and valid evidence while checks are pending or
passing. Resolve confirmed conflicts. Before a necessary update, record the
blocker and target base OID and verify it still applies. Batch known fixes.
Rerun invalidated checks and obtain reviews on the new head. Never force-push
or bypass freshness requirements without explicit approval.

On CI failure, diagnose all affected failures before editing. Record evidence,
repair, and result. Do not guess at timeouts or fixture changes. After two
failed repair cycles for the same issue, pause until new evidence or user
direction. Missing local prerequisites are hosted-verification gaps, not
passing results.

## Review inventory and feedback

Read all submitted review bodies, PR conversation comments, inline comments,
and review threads, including outdated ones. Paginate every collection. An
unavailable or truncated collection blocks verification. Reviews API bodies
may contain feedback absent from inline comments.

Read complete raw bodies, including nested details and resolved findings.
Headlines, zero inline comments, or zero unresolved threads do not prove
feedback is clear. Re-audit paths named by a closer-look warning. Change code
only for a concrete, reproducible defect; otherwise give an evidence-based
disposition.

Before each review-driven edit, record the supported caller path, concrete
impact, how this change introduced or worsened the defect, and the smallest
fix. Missing evidence calls for inspection or a blocker, not speculative code.
Reject over-engineering and preserve the approved scope. Remove unnecessary
earlier additions before adding compensating logic. Ask before changing
supported behavior or architecture.

### Review-snowball and diff-size circuit breaker

Default to code and tests as simple as possible while meeting all requirements.
Automated reviewers optimize for theoretical edge cases in isolation and can
repeatedly flag code introduced by prior review-fix commits, while an initially
over-engineered PR can bypass growth-only multipliers (`2x` an already-bloated
baseline). Check baseline proportionality in Stage 2 (Preflight) before publication.
Record the initial PR production vs. test diff size at publication (measured
from the merge-base with the base branch); on resume, recover that original publication snapshot when available, or mark the baseline
unknown rather than substituting the earliest commit. Before every review-fix
commit, measure the cumulative production vs. test diff for the actual review
target from its merge-base with the base branch (`git diff --numstat
<merge-base>` plus in-scope untracked files for working-tree targets, or
`git diff --cached --numstat <merge-base>` with no untracked files for staged
targets). **Stop and reassess** instead of adding more compensating machinery
when any trigger fires:

- Baseline (initial or pre-publication) production or test footprint is
  disproportionate to comparable sibling code and the user's goal (for example
  a new script or workflow far larger than ~2x a comparable sibling without
  proportional requirements, uncalled CLI flag parsers, redundant builders, or
  repetitive copy-pasted test fixtures that dwarf concise equivalent coverage).
- Completed automated review-fix rounds on the same PR reach **2 rounds**,
  counted directly from GitHub PR review and commit history (automated review
  submissions followed by pushed fix commits on the PR) rather than local
  session memory so the cap survives restarts, compaction, and recovery turns,
  or new findings keep targeting defensive code added by earlier review fixes.
- A human reviewer has already `APPROVED` the PR: pause further automated bot
  review-fix loops by default. Only apply and push a fix for a clear,
  high-severity blocking bug or failing required check; otherwise escalate via
  `ask_user` instead of pushing new commits that dismiss human approval or
  restart bot review cycles.
- **Pre-push live approval check:** Right before running `git push` for any
  bot-driven fix commit, verify live human `APPROVED` reviews on GitHub (for
  example via `pr-watch-daemon.mjs once` or a live `reviews` query) so an
  approval submitted while edits were in flight is not silently dismissed. If a
  human approval appeared in the meantime, stop and escalate via `ask_user`
  unless the commit fixes a clear, high-severity blocking bug or failing
  required check. Also honor the watcher's `FEEDBACK_ACTION_NEEDED` guard
  fields (`humanApproved`, `activeHumanApprovals`, `dismissedHumanApprovals`,
  `automatedReviewFixRounds`, `reviewSnowballCapReached`,
  `pauseBotFixLoopRecommended`).
- Cumulative production diff grows past **2x the initial PR production diff**
  (when the baseline is known), or exceeds roughly 500 net production lines on
  a targeted bug fix.
- Addressing a finding requires new cross-cutting infrastructure (such as
  custom canonicalizers, snapshot/retry loops, transitive graph passes, or
  async hooks) that was not part of the original design.

When a trigger fires, re-run `gut-check` when installed (otherwise apply a
direct proportionality and split check) on the cumulative PR diff and ask the
user whether to: (1) narrow a precondition or remove the secondary feature
causing the churn (for example, splitting prevention from state migration or
auto-recovery), (2) split into smaller PRs, or (3) explicitly accept the larger
footprint. Declining speculative or out-of-scope hardening with a clear
precondition or follow-up issue is valid and preferred over growing a PR past
human-reviewable size.

Deduplicate findings by defect and evidence, retaining review IDs, links,
headings, and locations. Revalidate old findings against the current head.
Reuse dispositions when there is no new evidence; cite renewed review IDs.
Address each actionable concern, including Copilot feedback. For fixed findings,
reply with a short description and a link to the fixing commit. Group related
body-only findings in one comment that cites each review ID and, when a review
has several concerns, the exact `concern:...` token from
`unsettledConcernDetails` or the unique heading. The watcher settles a
body-only finding only from those identifiers; keep them when declining too.
For disputed findings, state the invariant and file/line evidence without
inventing a fix.

Resolve automated threads once fixed or declined with concise technical
rationale. Keep human threads open when they have questions. Replies do not
replace resolution or merge gates. Any unsettled actionable concern blocks
merge.

For PR conversation comments and inline review replies, prefer native GitHub
tools (`reply_to_review_thread`, `reply_and_resolve_review_thread`) when
available. For CLI writes, post through
`node <skill-dir>/scripts/gh-post.mjs` (`pr-comment` or `review-reply` with a
UTF-8 `--body-file <path>` - preferred on Windows PowerShell 5.1 where piped
stdin defaults to non-UTF-8 encoding - or a PowerShell single-quoted `@'...'@`
here-string piped with UTF-8 encoding to `--body-stdin`), which validates
Markdown and rejects control characters, escaped link closers, and
shell-mangled backticks before calling GitHub. Never pass Markdown inside
PowerShell double-quoted `gh ... --body "..."` or `--comment "..."` arguments
(where backtick is the escape character and `` `a `` or `` `t `` corrupts
commit links and code spans).

## Current-head gates

Every new push invalidates head-specific checks and reviews. Verify an actual
submitted, non-dismissed review from every expected reviewer on the full current
head. `COMMENTED` counts as completed, not approved. Keep approval and
`CHANGES_REQUESTED` gates separate. Green CI, mergeability, empty review
requests, or a favorable summary do not prove review completion. Never stop
monitoring, call `task_complete`, or pause with "awaiting merge approval" while
any expected reviewer is still pending in `reviewRequests` or lacks a
current-head review - even if `reviewDecision` is `APPROVED` (from a prior
commit), CI is green, Copilot has finished, and `mergeStateStatus` is `CLEAN`.
Likewise, never stop monitoring, send a pre-merge handoff, go idle, or call
`task_complete` while any required CI check on the current head is still
`IN_PROGRESS`, `QUEUED`, or `PENDING` (keep `pr-watch-daemon.mjs watch` running
until both CI checks and expected reviews finish on the current head, yielding
to idle only when explicitly gated on external maintainer workflow approval, a
user-confirmed draft hold, or an acknowledged standalone approval-only wait
above, and only after expected Copilot review completes on
the current head with all resulting Copilot feedback resolved or dispositioned).
GitHub also removes a requested reviewer from `reviewRequests` the moment they
submit a `COMMENTED` or `CHANGES_REQUESTED` review, so always re-fetch live
paginated `reviews` and `reviewThreads` immediately before prompting for merge
approval or pausing. Never fall back to ad-hoc `Start-Sleep` / `gh pr checks`
polling, unpaginated `reviewThreads(last: N)` queries, or partial polling that
omits `reviews`, `reviewThreads`, or `--expected-reviewers`.

## Safe branch cleanup

Skip this when the user chose to keep the branch. Otherwise delete the PR
branch only after GitHub confirms the merged head. Verify the head
repository, remote, branch, and expected OID. `<merged-head-OID>` is the
original PR head OID, never the squash or merge commit. Do not delete the
default or base branch, an advanced head, or a branch checked out in any
worktree.

```text
git push --force-with-lease=refs/heads/<branch>:<merged-head-OID> <verified-head-remote> :refs/heads/<branch>
git update-ref --no-deref -d refs/heads/<branch> <merged-head-OID>
```

The local ref must be non-symbolic. Verify remote and local deletion separately.
If a guard fails, do not refresh its OID or retry unconditionally.

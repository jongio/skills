# pr

A concise checklist workflow for taking changes from local commit and preflight checks through PR submission, review resolution, CI monitoring, and merge.

## Install

```sh
npx skills add jongio/skills --skill pr --skill test-doctor --skill doc-doctor --skill ready
```

Reload your agent skills, then invoke `/pr`. Before committing or submitting,
`pr` gathers applicable `doc-doctor` and `test-doctor` evidence. It reuses a
matching `READY` report from `go`, or invokes [`ready`](../ready/SKILL.md) on
the whole proposed PR. Missing required evidence blocks the commit. After a fix,
it rechecks affected evidence and verifies the staged contents match the review.
`pr` owns the documentation pass, including when called by `go`. Documentation
edits invalidate the exact-content readiness report, even when unrelated
code-review or test evidence remains reusable. A base update requires a fresh
readiness check before submission.

If a PR adds or materially changes `ready` itself, use its focused contract
tests and the normal review, security, lint, and build evidence instead of
asking the new skill to assess itself. Document this bootstrap exception.

When the user forbids pushing or opening a PR, or no writable remote exists,
`pr` still runs its local stages (inspect, preflight, and commit unless told
not to commit), then stops and reports "not published" with the reason.

## Base updates

Being behind base alone does not trigger a rebase, merge from base, or
update-branch operation, before submission, during monitoring, or before merge.
Preserve the PR head and existing CI/review evidence while checks are pending or
passing. Update only for confirmed merge conflicts or a verified enforced
up-to-date requirement blocking this PR; use rebase only when necessary to clear
that blocker. Resolve confirmed conflicts even after submission.

Unknown mergeability or unavailable policy evidence requires bounded rechecking
or a blocker report, not a speculative update. A required merge queue alone
does not justify updating the branch. Before a necessary update, record the
blocker and target base OID and recheck that the blocker still applies; batch
known fixes into the same push where practical. Repeated updates require fresh
evidence, and every changed head needs invalidated checks and expected reviews
again. Never bypass required freshness checks or force-push shared branches
without explicit confirmation.

## Merge choice

The default is to ask for final merge approval once all readiness gates pass:

```text
/pr
/pr --merge=approval
/pr --merge=auto
```

Use `--merge=auto` (or "auto merge") to authorize merging without another merge
prompt after all CI, reviews, approvals, and feedback gates pass. Use
`--merge=approval` (or "ask me before merging") to require final confirmation.
A validated `go` or `repo-maintain` handoff (`"autoMerge": true`) carries the choice; a later explicit choice
overrides it. Conflicting choices require clarification. This is invocation-only,
not a saved preference; standing policies and reviewer approvals do not override
the default.

If CI automatically publishes to production, the triggering action needs separate
deployment approval for the exact target and revision, even in auto mode.
Hold queue admission unless a gate enforces approval of the actual revision before deployment.
For a direct production-triggering merge, require that gate or an atomic match of the approved head and base.

In approval mode, the final prompt is one plain yes/no question that leads with
what merging does and what waits on "no"; the repository, full head OID, and
strategy stay as supporting context. Declined or unavailable confirmation pauses delivery as awaiting merge
approval, not merged. A changed head or strategy requires fresh confirmation.
Auto mode skips only this prompt, not publication or other approval boundaries.
It does not enable GitHub's `--auto` queue.

Both modes default to **squash merge and delete the PR branch afterward**.
Explicitly request another strategy or keeping the branch to override either
default. If squash is unavailable, the workflow asks rather than silently
switching strategies. The final prompt includes cleanup.

Merge without `--delete-branch`; cleanup is a separate step after GitHub confirms
the intended head merged. For a required merge queue, first verify its configured
strategy matches the authorized strategy. Queue admission is not a completed
merge and never permits early cleanup or bypassing review, CI, or consent gates.

Verify the head repository, remote, and branch, including fork identity. Delete
remote and local refs only with atomic expected-OID guards using the original
PR head OID, not the squash/merge commit:

```text
git push --force-with-lease=refs/heads/<branch>:<merged-head-OID> <verified-head-remote> :refs/heads/<branch>
git update-ref --no-deref -d refs/heads/<branch> <merged-head-OID>
```

The local branch must be non-symbolic and not checked out in any worktree.
Never delete a base/default branch or an advanced head, replace the expected OID
to retry a failed guard, force-delete a branch, remove a worktree, or discard local
changes. Verify local and remote deletion separately. Already-absent refs need no
deletion; blocked or unavailable safe cleanup is reported as "merged with cleanup
pending" (use `git-tidy` for worktree cleanup), not successful deletion.

## PR and issue descriptions

When publishing a PR or creating an issue, `pr` preserves any target repository
`.github/PULL_REQUEST_TEMPLATE*` or `.github/ISSUE_TEMPLATE*` first (matching
YAML form `### <Label>` headings and `title:` prefix). Explain the motivation,
include verified context, and show what users do differently. Label proposals. When
no template exists, `pr` uses the reviewer-first default structures in
[PR and issue descriptions](references/pr-and-issue-descriptions.md) (`Summary`,
`Why & User Impact`, `Changes`, `Verification`, optional `Reviewer Notes`,
`Related Issues` for PRs; Bug or Feature/Task headings with `Acceptance Criteria`
for issues). Use `gh-post.mjs validate --title '<title>' --body-file <path>`
to check Markdown and titles (72 characters maximum, no en or em dashes,
and no lone backslash on its own or after `=` that could signal a lost shell variable).

## Related issues after merge

Before merge, inventory related issues from closing links, the PR body, task/handoff,
and relevant discussion, including cross-repository issues. Compare their acceptance
criteria with delivered changes and evidence; remove misleading automatic closing
links for incomplete or reference-only work. Mere references do not authorize closure.
Persist and verify the repository-qualified inventory and scope rationale in the PR
body or a PR comment before merging, including task-only or handoff-only associations.

After GitHub confirms the intended head merged, verify fully resolved issues are
closed, closing any still open with the merged PR link and completion evidence.
Keep partially resolved issues open with an update describing completed and remaining
work and next steps. Correct an incomplete issue automatically closed by this PR;
do not reopen unrelated intentional closures without a decision.

An already-merged PR uses the same check on resume, avoiding duplicate updates.
Re-read GitHub state and comments to verify writes, including after timeouts.
Unknown scope, incomplete discovery, permissions, or failed verification are reported
as **merged with issue reconciliation pending**, independently of branch cleanup.
See the shared [issue reconciliation contract](references/issue-reconciliation.md).

### New issues in release-aware projects

When Project state tracks releases (`project_releases`), every new issue this
workflow or a Project worker files is deduped, created once, placed in the
existing GitHub release tracker (a Project single-select release field, or
milestones already used as the tracker), and verified by readback. Explicit
scope wins, unscheduled work goes to `Later`, and only `planned` or
`in_progress` releases accept new issues. Check existing placement on creation,
reuse and retry. Keep matching assignments even when frozen, and recheck after
adding a Project item so automation's choices are preserved. Conflicts and
unverified placement show **issue filed, release assignment pending** with the issue link.
Projects without release records file issues unchanged. See the
[issue release assignment contract](references/issue-release-assignment.md).

## Progress and blocked work

During long-running execution, report the current stage, elapsed time, last
meaningful result, and next event at least every 60 seconds. Emit a 1-line
user-visible status update in `assistant.message.content` outside `<thought>` at
every stage transition, immediately report the PR URL and head SHA when created or
updated, and print the timestamped status table in visible
`assistant.message.content` when launching or relaunching `watch` and in the same
response that invokes each next `read_powershell(delay: 60)` call, even when
`read_powershell` reports the command is still running (never chaining empty
`assistant.message` turns, since `<thought>` blocks are hidden from the user). Use host notifications
or scheduling instead of tight polling. Distinguish running checks from external
review/CI waits and approval/input blockers; identify the exact pending decision
and state when execution is paused. Wall-clock waiting is not active execution,
and an unknown completion time is not an ETA.

If a stage exceeds its documented runtime budget or stalls, inspect bounded
evidence and report the blocker. Do not restart expensive checks, weaken gates,
or redesign the workflow without authorization.

## Review feedback

Establish the user-approved goal, supported inputs, and architecture boundaries
before preflight. Before each review-driven edit, record in the existing finding
ledger the reachable supported input/caller path, concrete material impact, how
this PR introduces/worsens or is tightly coupled to the defect, and the smallest
fix. Missing evidence calls for bounded inspection or reporting the gap, not
speculative code; priority labels and repeated bot warnings are not proof.
Reviewer suggestions do not authorize unsupported data shapes, duplicate upstream
responsibilities, optional modes, or repeated output. Decline or defer tangential
work and ask before expanding the supported contract or architecture.

If a concern stems from an unnecessary earlier addition, remove or simplify that
addition before layering on compensating logic. Repeat the scope audit after each
review-fix batch before committing or pushing: remove unnecessary review-driven
additions and their obsolete tests, not legitimate fixes or unrelated edits.
Concrete in-scope defects, CI, final-head review, and approval gates remain binding.

The eval suite includes both plan cases and a real local workspace review where
unnecessary edits fail `diff-empty`. Skill Eval CI checks every review-scope
trial, including its semantic rubric: one failed trial blocks the PR-skill eval
job even if the suite's average score passes. Deterministic tests exercise that
gate with passing, failing, missing, and filtered trial evidence on pull requests.
Filtered runs use the actual tag expression and still require all five trials
for every selected critical case, even when a case produced no records.
Live model trials remain scheduled/manual; local gate tests are not model-run
evidence.
Separate local review flows cover a valid historical-scoring comment that must
be acknowledged and deferred outside the formatter PR, and a poor submitted
implementation that must be blocked using concrete defects and failing tests.
Deferring valid feedback is distinct from dismissing it as incorrect; keeping
scope tight is never a reason to approve bad code within that scope.

At each new pushed-head review round, inventory paginated submitted review history,
not only pending requests or required approvers. Retain all prior human reviewers
in the expected roster across pushes and resumptions, including those who
approved, commented, requested changes, or had a review dismissed. Exclude the
PR author and bots; Copilot uses its separate request path and exception policy.
Batch known fixes into one push, then request reviews right away without
waiting for CI, so reviews and CI run concurrently. CI and review merge gates
are unchanged.

Request or re-request eligible prior reviewers individually with
`gh pr edit <number> -R <owner/repo> --add-reviewer <login>`, except those already
pending or with a valid submitted review on that full head. Recheck the full head
before each request. On resume, rebuild
and deduplicate from live pending requests and full-head submitted reviews, not
conversation memory; pending requests persist across pushes. Verify requests
after writing, not every poll; never re-request pending or completed reviewers.
An unrequestable reviewer or failed request is a blocker to report, never a
reason to silently remove them from the expected roster or prevent requesting
other eligible reviewers. Recheck live state before retrying an unknown request
outcome. A new push starts a new head-specific round; completed reviews,
required approvals, and active changes-requested decisions remain separate gates.

The workflow reads full submitted review bodies and PR conversation comments,
not just inline comments and unresolved threads. Copilot can embed actionable
findings inside nested details, including "previously missed" issues in unchanged
code, even when the same review says "No open issues".

Track underlying defects, not review rounds. Heading-only advisories do not
create findings. The watcher groups exact repeated concerns from the same
reviewer across heads, retains their source review IDs, and reuses explicit
dispositions revalidated after the repeated review (including edits to the same
comment, explicitly citing each renewed review ID). An unrelated comment edit
cannot settle renewed feedback. Old dispositions cannot silence later concerns.
Different evidence or reviewers remain distinct; active
`CHANGES_REQUESTED` decisions remain blocking. Manually reconcile paraphrases
against the current code rather than assuming equivalent headlines mean the
same finding.

Watcher findings include `unsettledConcernDetails` with an `id`, display text,
full evidence, and local heading context. Cite the review ID and the exact
`concern:<id>` token to disposition prose concisely or distinguish identical
titles at different locations. Evidence or location changes produce a different
token; each renewed review still requires its own explicit reference.
Internal headings in balanced cards remain card evidence. Headings outside
cards define local context, not a shared location for the entire review.

Reply once per distinct actionable concern after critically evaluating each
reviewer and Copilot suggestion before changing code. Distinguish real defects
(concrete bugs, security boundary violations, or broken contracts in touched
code) from speculative hypotheticals for impossible or already-guarded inputs,
and reject over-engineering that adds unnecessary state machines, locks,
duplicate validation layers, wrapper helpers, config knobs, or extra
abstractions when simpler code or no change suffices. When a finding identifies
a real defect, implement the smallest, simplest fix for the underlying defect
rather than adopting an over-complicated suggested patch verbatim. When
re-auditing `Needs a closer look` or prose summary warnings, change code only if
a concrete, reproducible defect is confirmed; if current code is already sound,
record a terse evidence-backed disposition without adding speculative guards.
Update one consolidated body-finding comment with review IDs, headings (or
`concern:<id>`), and actual fixing-commit links or concise rationale instead of
posting another acknowledgment each round. Keep fixes and dispositions brief.
Optional or tangential suggestions do not authorize broader edits. When an
automated/Copilot thread is critically evaluated and declined, reply tersely
with the technical rationale (citing the invariant or `file:line`) and resolve
the automated/bot thread on GitHub rather than writing bloatware just to resolve
it; keep human threads with open questions open. Replies never replace thread
resolution, final-head review, required approvals, or merge consent.

Batch related repairs into one push and request reviews on the new head without
waiting for CI; CI still must pass before merge. Every changed head
still needs final-head reviews before merge. Diagnose failures before increasing
timeouts or relocating fixtures; local smoke tests do not establish hosted success.
After two unsuccessful repair cycles for the same failure, pause with evidence
and the missing diagnostic or decision. Preserve that attempt history across
resumptions; continue only with new evidence or user direction.

## Review and merge gates

### Bounded watch chunks

Both direct `pr` and `go`-routed PR monitoring use the same watcher. `watch`
budgets API requests and sleeps to 540 seconds by default. A shorter positive
`COPILOT_TASK_WAIT_TIMEOUT_SECONDS` reduces that budget: subtract 60 seconds
above 60, otherwise use half the host wait. `--max-wait-sec <non-negative integer>`
overrides the budget; `0` disables chunking. `once` and `request-copilot` do not
chunk. Local startup and state writes add small overhead; explicit overrides
must leave room below the host's deadline.

`WATCH_CHUNK_TIMEOUT` is a clean rotation, not readiness. Report the last status
and re-arm the same watch with the same repository, head pins, reviewer policy
and watchlist. SDK requests, credential resolution and automatic review
retries cannot start beyond the chunk deadline. Interrupted multi-PR sweeps
resume at the saved next PR. Persisted state under
`$COPILOT_HOME/pr-watch` (default `~/.copilot/pr-watch`) retains phases,
snapshots, comment cursors, ETags, retry counters and repository cooldowns.
Disjoint watchlists keep independent continuation cursors, keyed to their ordered
PRs and head pins, so another list cannot restart an interrupted target.
An active cooldown prevents API calls even in a newly launched chunk.
Cached status is reused only after verifying the current credential identity.
Changed or unavailable identities discard cached observations, not retry budgets
or an unexpired shared cooldown.
Legacy observations without their own identity receipt are also unverified until
a fresh observation is available; a newer request scope cannot relabel old status.
Cancelled SDK responses retain their observed identity for invalidation, without
an extra lookup after expiry. Same-identity chunk expiry remains resumable.
Session saves read existing state under the lock without an existence probe.
Only `ENOENT` permits new state; other read errors leave shared quota and peers intact.
An interrupted reviewer request still consumes its persisted retry attempt,
preventing uncertain submission outcomes from bypassing the retry limit.
Running watchers also reload the shared deadline before each poll, so another
PR's newly observed backoff is honored without restarting.
Rounded remaining seconds control waiting only; repeated short chunks preserve
the original absolute deadline and resume once it expires, without bypassing
legitimate unexpired quota.
Re-arming also retains each PR's ordinary next-poll time: short chunks wait
without replaying readiness events. A newly requested head and `once` still poll
fresh rather than inheriting the earlier head's interval.

Session state is scoped to the validated GitHub host. Public `github.com` keeps
the legacy repository filename; other hosts use `pr-watch/hosts/<host>/` and do
not import unqualified public-GitHub cursors or cooldowns. Malformed session
data, host mismatches, invalid cooldowns and invalid retry counters stop the
watcher rather than silently resetting its feedback/retry proof.
Multi-PR watches flush completed-prefix retry/cursor state before reporting a
later PR's API error, so a failed sibling poll cannot reset an already consumed
review attempt.

After handling comments, use `--since-comment-id <id>` for the primary PR, or
`--since-comment-id <pr>:<id>` for a specific PR in `--prs`; do not advance other
PRs' cursors. Single-item `--prs` lists honor their scoped cursor in `once` as well as `watch`,
with the scoped value taking precedence over a scalar primary-PR cursor.
Use one active watcher per PR. Writes for different PRs in a
repository are serialized and atomically merged; persistence/lock failures
stop the watcher rather than silently discarding state. A stale lock requires
inspection of its recorded process ID before manual recovery.
Transient lock-open contention is retried only within the existing acquisition
budget; permanent denial still stops with its original cause.

### Review completion

Copilot review is expected by default. Request or re-request Copilot via
`node scripts/pr-watch-daemon.mjs request-copilot --repo <owner/repo> --pr <number> --head <full-head-OID>`
so superseded `Running Copilot Code Review` runs on the PR branch are cancelled
and existing `@copilot` requests are toggled before re-requesting. During `watch`
(supporting single `--pr <number>` or multi-PR `--prs <p1[:head1],p2[:head2]>`),
even when `--expected-reviewers` is omitted the watcher automatically includes
live pending human `reviewRequests` (such as CODEOWNERS users and teams) in
status and readiness checks, surfaces remaining `pendingReviewers`,
`expectedReviewers`, `relaunchRequired`, and `remediation` on
`FEEDBACK_ACTION_NEEDED` without deferring an immediate relaunch, automatically
retries transient `Copilot encountered an error` reviews up to
`--max-copilot-retries <n>` (default `2`) per head SHA (`COPILOT_REVIEW_RETRIED`),
`action_required`-only workflow runs keep polling while expected Copilot review
is pending, emit `FEEDBACK_ACTION_NEEDED` (with `actionRequiredRuns`) when
unresolved feedback exists, and emit `ACTION_REQUIRED` with approval/rerun
commands and yield guidance once Copilot review completes cleanly, and live
stdout status emits on phase/summary transitions and 60s heartbeats. Rebuild `--expected-reviewers` from live
`reviewRequests` plus prior human reviewers on every watch launch and relaunch,
and relaunch `pr-watch-daemon.mjs watch` after every feedback disposition.
Only `--no-copilot` (or `"copilotReview": false` from `.github/repo-maintain.json` / `repo-maintain`, or explicit user instruction to skip Copilot review) or an explicit user-authorized exception for a verified private repository with the exact allowed
owner skips requesting and waiting, including already-pending requests. When `--no-copilot` is active, any auto-triggered in-flight `Copilot Code Review` workflow run is cancelled so zero Actions minutes are billed. Posted
feedback and other required reviews still apply.

Every expected reviewer must submit a non-dismissed review on the full current
head OID. `COMMENTED` completes a review but is not approval; new pushes invalidate
head-specific review and check evidence. Required approvals and unresolved change
requests remain separate gates.

PR bodies, comments, and review replies preserve the repository template and
use native GitHub tools when available or `node scripts/gh-post.mjs`
(`pr-comment`, `review-reply`, `pr-body`, `issue-comment`, `issue-close`, or
`validate`) with `--body-file <path>` or a single-quoted `@'...'@` here-string
piped to `--body-stdin`. `gh-post.mjs` rejects inline `--body`/`--comment`
flags and fails closed before calling GitHub if the Markdown contains control
characters (such as `\x07` BEL from PowerShell `` `a ``), `\`+TAB, escaped link
closers, stray backslash-wrapped code spans, or unbalanced fences/backticks.
Record exact validation commands
and results, including checks not run. A merge also requires authorization under
the selected merge mode, no merge conflicts, applicable enforced base-freshness
or merge-queue requirements, green CI,
and settled feedback. Use a literal `gh pr merge` command naming the PR, repository,
authorized strategy, and full `--match-head-commit` OID, then verify actual merged
state. GitHub auto-merge, admin, API, and wrapper bypasses are not allowed.

## Watcher transport and notifications

The PR watcher includes a self-contained, locked Octokit runtime; no end-user
dependency install is required. Polling is asynchronous and preserves ETags,
rate-limit metadata, host/account isolation, request deadlines, and exact-head
review gates. Explicit environment tokens are never replaced with a different
identity. A rejected gh-derived token is refreshed once for a safe read; writes
are not blindly replayed. `gh auth token` and the bounded `gh pr edit` Copilot
reviewer compatibility operation remain CLI calls.
Copilot review requests reject credential-scope changes during inventory,
head revalidation, or before cancellation and reviewer mutations.

For optional Copilot timeline notifications, use
`/daemon-notifications subscribe pr`, then add `--events-file "<returned-file>"`
to the normal watcher command. The bridge only logs progress/actionable events;
it never sends model prompts, starts repairs, or grants merge authorization.
Unsubscribe with `/daemon-notifications unsubscribe pr`. Watchers retain normal
stdout and host completion notifications when the bridge is absent or disabled.

## Development

```sh
npm ci --ignore-scripts
npm test
npm run eval:lint
```

Deterministic tests check portable skill shape, instruction contracts, and
registration. Synthetic capability scenarios cover owner-specific exceptions,
exact-head review completion, authorized pinned merges, documentation preflight,
progress and approval waits, related-issue reconciliation, and feedback including body-only findings; linting
them does not establish agent behavior.

## License

MIT. See [LICENSE](LICENSE).

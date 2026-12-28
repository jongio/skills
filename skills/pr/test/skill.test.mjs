import { fixtureRequest, parseGhApiArgs } from "./github-fixtures.mjs";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  computeAdaptivePrIntervalSec,
  computePrPhase,
  createPrWatchState,
  evaluateMultiPrPollTick as native_evaluateMultiPrPollTick,
  evaluatePrPollTick as native_evaluatePrPollTick,
  extractBodyOnlyFindings,
  isErroredCopilotReview,
  parsePrWatchArgs,
  requestCopilotReview as native_requestCopilotReview,
  shouldEmitPrWatchStatus,
} from "../scripts/pr-watch-daemon.mjs";

const requestCopilotReview = (...args) => { args[1] = fixtureRequest(args[1]); return native_requestCopilotReview(...args); };
const evaluatePrPollTick = (...args) => { args[1] = fixtureRequest(args[1]); return native_evaluatePrPollTick(...args); };
const evaluateMultiPrPollTick = (...args) => { args[1] = fixtureRequest(args[1]); return native_evaluateMultiPrPollTick(...args); };
const skill = (await readFile(new URL("../SKILL.md", import.meta.url), "utf8")).replace(/\r\n/g, "\n");
const monitoring = await readFile(new URL("../references/review-and-monitoring.md", import.meta.url), "utf8");
const contentManifest = await readFile(new URL("../references/content-manifest.md", import.meta.url), "utf8");
const evalSpec = (await readFile(new URL("../evals/pr/eval.yaml", import.meta.url), "utf8")).replace(/\r\n/g, "\n");
const body = skill.replace(/^---\n[\s\S]*?\n---\n/, "");
const normalizedSkill = skill.replace(/\s+/g, " ");
const normalizedMonitoring = monitoring.replace(/\s+/g, " ");
const normalizedManifest = contentManifest.replace(/\s+/g, " ");

test("portable metadata, sections, and size budgets stay valid", () => {
  const frontmatter = skill.match(/^---\n([\s\S]*?)\n---/);
  assert.ok(frontmatter);
  assert.deepEqual([...frontmatter[1].matchAll(/^([a-z][a-z-]*):/gm)].map((match) => match[1]), ["name", "description", "metadata"]);
  assert.match(frontmatter[1], /^name: pr$/m);
  assert.match(frontmatter[1], /^  version: "[^"\r\n]+"$/m);
  for (const heading of ["Workflow", "Safety", "Exit criteria"]) assert.ok(skill.includes(`## ${heading}`));
  assert.ok(Math.ceil(body.length / 4) <= 5000, "keep SKILL.md below 5,000 tokens");
  assert.ok(body.split("\n").filter((line) => line.trim()).length < 500);
  assert.ok(Math.max(...body.split("\n").map((line) => line.length)) <= 120, "wrap lines instead of packing instructions");
});

test("preflight gates readiness before commit and preserves evidence identity", () => {
  const workflow = skill.split("## Workflow")[1].split("## Safety")[0];
  const stages = ["Inspect.", "Preflight.", "Commit.", "Publish.", "Request reviews.", "Monitor.", "Merge.", "Reconcile issues."];
  let previous = -1;
  for (const stage of stages) {
    const position = workflow.indexOf(stage);
    assert.ok(position > previous, `missing or out-of-order stage: ${stage}`);
    previous = position;
  }
  assert.match(skill, /same worktree, base, changeset, and scope/);
  assert.match(normalizedSkill, /manifest.*staged, unstaged, and untracked paths/);
  assert.match(normalizedSkill, /Git modes, entry types, and object IDs/);
  assert.match(normalizedSkill, /On `READY WITH GAPS`, close the gaps you can, disclose the rest in the PR body, and continue; failed required checks still block/);
  assert.match(normalizedSkill, /Doc-only edits invalidate the readiness manifest, so refresh `ready` and any affected doc checks without repeating unchanged code review or unrelated tests/);
  assert.match(skill, /change to `ready` itself/);
  assert.match(normalizedSkill, /Invoke `doc-doctor` for the documentation review/);
  assert.match(normalizedSkill, /forbid the reviewer from editing or running commands\. Your own reread does not count/);
  assert.match(skill, /Do not commit before readiness passes/);
  assert.match(normalizedSkill, /\[staged content verification\]\(references\/content-manifest\.md\)/);
  assert.match(normalizedManifest, /`git hash-object --no-filters`, never `-w`/);
  assert.match(normalizedManifest, /index ID equals read-only `git hash-object -- <path>` \(never `-w`\)/);
  assert.match(normalizedManifest, /`git check-attr filter ident working-tree-encoding -- <path>` reports each attribute as `unspecified` or `unset`, proving only line endings changed/);
  assert.match(normalizedManifest, /Rerun `ready` on the whole PR, base through the staged index, before committing/);
  assert.match(normalizedManifest, /introduces or materially updates `ready` itself, rerun its Stage 2 bootstrap checks/);
  assert.match(normalizedSkill, /If on the default or base branch or detached, create a dedicated PR branch; never commit or push directly to the default or base branch/);
  assert.match(normalizedSkill, /On `NOT READY`, fix confirmed in-scope defects and recheck/);
  assert.match(normalizedSkill, /\[GitHub auto-merge guard\]\(references\/review-and-monitoring\.md#github-auto-merge-guard\) before preflight, before every push, and while monitoring/);
  assert.match(normalizedSkill, /\[session progress\]\(references\/session-progress\.md\)/);
});

test("local-only runs still complete local stages and stop at the publication boundary", () => {
  const boundary = normalizedSkill.split("**Publication boundary.**")[1]?.split("4. **Publish.**")[0] ?? "";
  assert.match(boundary, /forbids pushing or opening a PR, or no writable remote exists, stop after this stage/);
  assert.match(boundary, /Report "not published" with the reason, branch, commit, and preflight results/);
  assert.match(boundary, /Skip stages 4 to 8/);
  assert.match(normalizedSkill, /If the user said not to commit, stop here with the changes uncommitted/);
  assert.match(normalizedSkill, /At the publication boundary, report "not published" instead of claiming completion/);
});

test("base updates, merge authorization, and cleanup remain fail-safe", () => {
  assert.match(skill, /Being behind base alone does not justify updating/);
  assert.match(skill, /confirmed conflicts or a verified enforced freshness requirement/);
  assert.match(skill, /Default to `--merge=approval`/);
  assert.match(normalizedSkill, /validated `go` or `repo-maintain` handoff \(`"autoMerge": true`\)/);
  assert.match(normalizedSkill, /a later explicit user choice wins/);
  assert.match(normalizedSkill, /If choices conflict or are unclear, ask and do not merge/);
  assert.match(normalizedSkill, /Standing policies and reviewer approvals do not override approval mode/);
  assert.match(normalizedSkill, /unless the user explicitly chose another strategy or to keep the branch; carry those choices into the final prompt/);
  assert.match(normalizedSkill, /If the chosen strategy is unavailable, stop and ask; never switch strategy silently/);
  assert.match(normalizedSkill, /ask one yes\/no question in plain words that leads with the effect/);
  assert.match(normalizedSkill, /Keep the repository, full head OID, strategy, and cleanup choice as supporting context/);
  assert.match(normalizedSkill, /Request missing repository, PR number, target branch or full head OID before confirmation/);
  assert.match(normalizedSkill, /Before commit, verify scoped security review, lint, tests and build.*PR template report exact commands, results and any gaps/);
  assert.match(normalizedSkill, /Run `ready` on the whole proposed PR before committing.*working tree, including earlier branch commits and all intended staged, unstaged and untracked changes.*Stage only intended files.*If content differs, rerun `ready` from merge-base through the staged index/);
  assert.match(normalizedSkill, /Monitor mergeability, CI and feedback on the exact head\. Unknown mergeability blocks merge/);
  assert.match(normalizedSkill, /pass `--no-copilot` on each watcher launch and relaunch.*Exclude Copilot from `--expected-reviewers` even when still requested.*Keep posted feedback and required human reviews/);
  assert.match(normalizedMonitoring, /When exempt, skip Copilot requests and waits, including already-pending requests/);
  assert.doesNotMatch(normalizedSkill, /"Auto merge for this invocation", or "Not yet"/);
  const approval = evalSpec.split("  - name: default-merge-approval\n")[1].split("\n  - name: ")[0];
  assert.match(approval, /yes\/no/);
  assert.doesNotMatch(approval, /invocation-only auto/);
  assert.match(normalizedSkill, /A new head or changed strategy invalidates the confirmation; ask again/);
  assert.match(normalizedSkill, /After any wait, including this prompt, recheck every gate on the same full head before merging; a stale or failed read never passes/);
  assert.match(normalizedSkill, /report "awaiting merge approval; not merged"/);
  assert.match(normalizedSkill, /authorized strategy flag with a full-head pin/);
  assert.match(skill, /--<squash\|merge\|rebase> --match-head-commit <full-head-OID>/);
  assert.doesNotMatch(skill, /gh pr merge [^\n]*--squash --match-head-commit/);
  assert.match(normalizedSkill, /Never use GitHub auto-merge \(`--auto`\), `--admin`, raw API calls, or wrappers/);
  assert.match(skill, /Do not bundle branch deletion/);
  assert.match(normalizedSkill, /If the user chose to keep the branch, skip deletion\. Otherwise delete refs only after GitHub confirms/);
  assert.match(normalizedMonitoring, /Skip this when the user chose to keep the branch\. Otherwise delete the PR branch only after GitHub confirms/);
  assert.match(skill, /atomic expected-OID guards/);
  assert.match(normalizedSkill, /Never delete the default or base branch, an advanced head, or a branch checked out in a worktree/);
  assert.match(normalizedMonitoring, /Do not delete the default or base branch, an advanced head, or a branch checked out in any worktree/);
  assert.match(normalizedSkill, /original PR head OID, not the squash or merge commit/);
  assert.match(normalizedSkill, /Never force-delete branches, remove worktrees, or discard changes to finish cleanup/);
  assert.match(normalizedSkill, /"merged with cleanup pending"/);
});

test("shell waits respect progress deadlines and preserve active watchers", () => {
  assert.match(normalizedMonitoring, /smaller of the live tool's wait limit and the time remaining until the next 60-second progress update/);
  assert.match(normalizedMonitoring, /`read_powershell` takes `delay` in seconds/);
  assert.match(normalizedMonitoring, /If the delay is rejected, retry the read with a valid delay and the same active `shellId`\. Never restart the active watcher/);
});

test("review and monitoring reference preserves current-head gates and feedback handling", () => {
  assert.match(skill, /references\/review-and-monitoring\.md/);
  assert.match(normalizedSkill, /zero CI workflows\/checks on the current head .* proceed straight to stage 7/);
  assert.match(normalizedMonitoring, /retain prior human reviewers across pushes/);
  assert.match(normalizedMonitoring, /By default, request Copilot/);
  assert.match(normalizedMonitoring, /Private visibility alone is not enough/i);
  assert.match(normalizedMonitoring, /--expected-reviewers <csv> \[--no-copilot\] --since-comment-id/);
  assert.match(normalizedMonitoring, /Pass `--no-copilot` whenever any Copilot exception above applies, and keep it on every relaunch; otherwise never pass it/);
  assert.match(normalizedMonitoring, /## GitHub auto-merge guard/);
  assert.match(normalizedMonitoring, /AUTO_MERGE_ENABLED.*autoMergeRequest.*autoMergeEnabled.*gh pr merge <number> -R <owner\/repo> --disable-auto.*confirm `autoMergeRequest` is empty before continuing; stop if it stays on/);
  assert.match(normalizedMonitoring, /Paginate every collection/);
  assert.match(normalizedMonitoring, /concrete, reproducible defect/);
  assert.match(normalizedMonitoring, /smallest fix/);
  assert.match(normalizedMonitoring, /link to the fixing commit/);
  assert.match(normalizedMonitoring, /cites each review ID and, when a review has several concerns, the exact `concern:\.\.\.` token/);
  assert.match(normalizedMonitoring, /submitted, non-dismissed review from every expected reviewer on the full current head/);
  assert.match(normalizedMonitoring, /`COMMENTED` counts as completed, not approved/);
  assert.match(normalizedSkill, /Always monitor with `pr-watch-daemon\.mjs watch`/);
  assert.match(normalizedSkill, /rebuilding `--expected-reviewers <csv>` from live `reviewRequests` plus prior human reviewers on every launch and relaunch/);
  assert.match(normalizedSkill, /relaunching on chunk timeouts, events, and after every feedback disposition/);
  assert.match(normalizedSkill, /Print visible progress updates and a timestamped PR status table in `assistant\.message\.content` \(outside `<thought>`\) on launch, relaunch, and every poll\/wait/);
  assert.match(normalizedSkill, /Check baseline proportionality before committing or publishing: default to code and tests as simple as possible while meeting all requirements/);
  assert.match(normalizedSkill, /whole-diff simplification and design review \(`rubber-duck` or an equivalent read-only reviewer\) to flag uncalled CLI parsers, redundant builders, and repetitive test boilerplate before publishing/);
  assert.match(normalizedSkill, /review-snowball circuit breaker/);
  assert.match(normalizedSkill, /GitHub PR review and commit history.*bot finding followed by a pushed fix addressing it.*2 automated review-fix rounds/);
  assert.match(normalizedSkill, /Once a human reviewer has already `APPROVED` the PR, pause further automated bot review-fix loops by default: push a new fix only for a clear, high-severity blocking bug or failing required check, and otherwise escalate via `ask_user` instead of pushing commits that dismiss human approval or restart bot review cycles/);
  assert.match(normalizedSkill, /Before running `git push` for any bot-driven fix commit, verify live human `APPROVED` reviews on GitHub so an approval submitted while edits were in flight is not silently dismissed/);
  assert.match(normalizedMonitoring, /### Review-snowball and diff-size circuit breaker/);
  assert.match(normalizedMonitoring, /Pre-push live approval check:.*Right before running `git push` for any bot-driven fix commit, verify live human `APPROVED` reviews on GitHub.*not silently dismissed/);
  assert.match(normalizedMonitoring, /humanApproved.*activeHumanApprovals.*dismissedHumanApprovals.*pauseBotFixLoopRecommended/);
  assert.match(normalizedMonitoring, /Baseline \(initial or pre-publication\) production or test footprint is disproportionate to comparable sibling code and the user's goal/);
  assert.match(normalizedMonitoring, /Check baseline proportionality in Stage 2 \(Preflight\) before publication/);
  assert.match(normalizedMonitoring, /simplification or deletion candidates \(speculative CLI parsers, redundant formatting or summary builders, and repetitive copy-pasted test fixture boilerplate\)/);
  assert.match(normalizedMonitoring, /Record the initial PR production vs\. test diff size at publication/);
  assert.match(normalizedMonitoring, /mark the baseline unknown rather than substituting the earliest commit/);
  assert.match(normalizedMonitoring, /from its merge-base with the base branch/);
  assert.match(normalizedMonitoring, /with no untracked files for staged targets/);
  assert.match(normalizedMonitoring, /\*\*2 rounds\*\*, counted directly from GitHub PR review and commit history.*pushed fix addressing it/);
  assert.match(normalizedMonitoring, /A human reviewer has already `APPROVED` the PR: pause further automated bot review-fix loops by default\. Only apply and push a fix for a clear, high-severity blocking bug or failing required check; otherwise escalate via `ask_user` instead of pushing new commits that dismiss human approval or restart bot review cycles/);
  assert.match(normalizedMonitoring, /past \*\*2x the initial PR production diff\*\*/);
  assert.match(normalizedMonitoring, /re-run `gut-check` when installed/);
  assert.match(normalizedSkill, /never substitute ad-hoc polling loops \(`Start-Sleep`, `gh pr checks`\) or unpaginated `reviewThreads\(last: N\)` queries/);
  assert.match(normalizedSkill, /Never stop monitoring, call `task_complete`, or pause with "awaiting merge approval" while any requested or expected reviewer is still pending in `reviewRequests` or lacks a submitted, non-dismissed review on the current full head - even if `reviewDecision` is `APPROVED` \(from a prior commit\)/);
  assert.match(normalizedSkill, /never stop monitoring, send a pre-merge handoff, go idle, or call `task_complete` while any required CI check on the current head is still `IN_PROGRESS`, `QUEUED`, or `PENDING`: keep `pr-watch-daemon\.mjs watch` running until both CI checks and expected reviews finish on the current head, and yield to idle only when explicitly gated on external maintainer workflow approval, a user-confirmed draft hold, or an acknowledged standalone approval-only wait/i);
  assert.match(normalizedSkill, /After every `FEEDBACK_ACTION_NEEDED` disposition \(including comment-only or thread-resolution rounds\), relaunch `pr-watch-daemon\.mjs watch`/);
  assert.match(normalizedMonitoring, /Rebuild `--expected-reviewers <csv>` from live `reviewRequests` .* plus prior human reviewers on every watch launch and relaunch/);
  assert.match(normalizedMonitoring, /automatically includes live pending human `reviewRequests`/);
  assert.match(normalizedMonitoring, /after every feedback disposition \(including comment-only or thread-resolution rounds after `FEEDBACK_ACTION_NEEDED`\), handle it and relaunch `pr-watch-daemon\.mjs watch`/);
  assert.match(normalizedMonitoring, /Send a visible progress update and a timestamped PR status table in `assistant\.message\.content`/);
  assert.match(normalizedMonitoring, /Never stop monitoring, call `task_complete`, or pause with "awaiting merge approval" while any expected reviewer is still pending in `reviewRequests` or lacks a current-head review - even if `reviewDecision` is `APPROVED`/);
  assert.match(normalizedMonitoring, /never stop monitoring, send a pre-merge handoff, go idle, or call `task_complete` while any required CI check on the current head is still `IN_PROGRESS`, `QUEUED`, or `PENDING`.*keep `pr-watch-daemon\.mjs watch` running until both CI checks and expected reviews finish on the current head.*external maintainer workflow approval, a user-confirmed draft hold, or an acknowledged standalone approval-only wait/i);
  assert.match(normalizedSkill, /review-and-monitoring\.md#approval-only-checkpoint\) once per `headRefOid`.*`ask_user`.*`send_session_message`.*"needs_input"/);
  const checkpoint = normalizedMonitoring.split("### Approval-only checkpoint")[1]?.split("###")[0];
  assert.match(checkpoint, /non-draft PR.*bot reviews.*complete on the current head.*zero unresolved threads or undispositioned findings/);
  assert.match(checkpoint, /Green CI.*REVIEW_REQUIRED.*human `reviewRequests`/);
  assert.match(checkpoint, /`action_required`.*wait for .*`ACTION_REQUIRED` after expected Copilot review and feedback are clear/);
  assert.match(checkpoint, /PR, short head SHA, CI\/Copilot status.*reviewers or maintainer gate once per `headRefOid`/);
  assert.match(checkpoint, /Standalone.*`ask_user`.*acknowledged silent wait.*without claiming completion or relaxing any merge gate/);
  assert.match(checkpoint, /Resume `pr-watch-daemon\.mjs watch`.*recheck request, approval, new feedback, CI failure, or a new head/);
  assert.match(checkpoint, /Coordinator-managed.*`send_session_message`.*"needs_input".*`manager_sweep=off`/);
  assert.match(normalizedMonitoring, /Always use `pr-watch-daemon\.mjs watch --expected-reviewers <csv>` rather than ad-hoc `Start-Sleep` or `gh pr checks` polling loops or unpaginated `reviewThreads\(last: N\)` queries/);
  assert.match(normalizedMonitoring, /Pass an explicit architecture\/ownership lens: canonical state and reader consistency, layer boundaries, owner metadata\/provenance versus hardcoded bare-name lists, workspace safety\/domain primitive reuse/);
});

test("issues are reconciled only against verified scope and merge state", async () => {
  assert.match(normalizedSkill, /Before merge, inventory related issues and record the scope and evidence/);
  assert.match(normalizedSkill, /After confirmed merge/);
  const issues = await readFile(new URL("../references/issue-reconciliation.md", import.meta.url), "utf8");
  assert.match(issues, /fully resolved, partially resolved, reference-only, or unknown/);
  assert.match(issues, /Do not mutate issues before GitHub confirms the intended head actually merged/);
});

test("new issues get verified release placement only in release-aware projects", async () => {
  assert.match(normalizedSkill, /## Filing issues/);
  assert.match(normalizedSkill, /\[issue release assignment\]\(references\/issue-release-assignment\.md\)/);
  assert.match(normalizedSkill, /filing-only requests, follow-ups, `issue_tracking=auto` workers/);
  assert.match(normalizedSkill, /issue filed, release assignment pending/);
  const contract = (await readFile(new URL("../references/issue-release-assignment.md", import.meta.url), "utf8"))
    .replace(/\s+/g, " ");
  for (const phrase of [
    "Otherwise do nothing. Non-release projects",
    "never create or migrate it here",
    "existing single-select release field",
    "A milestone alone never populates the Project field",
    "Never create Projects, fields, options, or milestones automatically",
    "Explicit scope wins",
    "Unscheduled work goes to `Later`",
    "Never expand a frozen release",
    "Only `planned` and `in_progress` releases accept new issues",
    "`testing`, `shipping`, `released`, or `cancelled`",
    "silently swap it for `Later`",
    "Dedupe before creating",
    "create at most one issue",
    "before any release write",
    "Stop on no match, more than one match, or missing access",
    "Page through `fieldValues`",
    "ProjectV2SingleSelectField { id }",
    "`optionId` against the intended field and option IDs",
    "gh issue view --json milestone",
    "Tool success alone is not verification",
    "Never re-create the issue or repeat a confirmed write",
    "do not write private Project names",
  ]) {
    assert.ok(contract.includes(phrase), `missing release assignment rule: ${phrase}`);
  }
  assert.doesNotMatch(contract, /[\u2013\u2014]/);
  const descriptions = await readFile(new URL("../references/pr-and-issue-descriptions.md", import.meta.url), "utf8");
  assert.match(descriptions, /\[issue release assignment\]\(issue-release-assignment\.md\)/);
});

test("direct and delegated filings read existing placement before any tracker write", async () => {
  const read = async (file) => (await readFile(new URL(file, import.meta.url), "utf8")).replace(/\s+/g, " ");
  assert.match(normalizedSkill, /filing-only requests.*issue_tracking=auto.*issue-release-assignment\.md.*creation, reuse or retry/);
  assert.match(await read("../../go/SKILL.md"), /issue_tracking=auto.*through `pr`'s Filing issues contract/);
  assert.match(await read("../../queue/SKILL.md"), /File through `pr`\. Release-aware: item's release; `Later` only for unscheduled work/);
  const rules = await read("../references/issue-release-assignment.md");
  assert.match(rules, /Read first on creation, reuse and retry.*partial pages.*never as absence.*page through.*`projectItems` including archived.*Project ID and issue node ID.*Page through `fieldValues`.*Compare before writing/);
  assert.match(rules, /milestone identity, not just title.*explicit null.*exact match needs no mutation, even if frozen or closed.*different value; never overwrite.*Only set a verified empty milestone/);
  assert.match(rules, /Only add absent Project membership.*Repeat step 4 after adding.*automation.*compare again.*Only set a verified empty field.*exact match from step 4 after the last write/);
  assert.match(rules, /issue filed, release assignment pending\*\* with the issue link, intended release and exact blocker/);
});

test("publish stage enforces a fail-closed confidentiality check before public posts", async () => {
  assert.match(normalizedSkill, /Verify repository visibility \(fail closed when unknown\)/);
  assert.match(normalizedSkill, /before pushing or posting any public PR title, body, comment, review reply, or issue update/);
  assert.match(normalizedSkill, /remove any private repo names, links, issue\/PR refs, or personal home paths/);
  assert.match(normalizedSkill, /gh-post\.mjs/);
  assert.match(normalizedSkill, /never inline PowerShell double-quoted `--body "\.\.\."` or `--comment "\.\.\."`/);
  assert.match(normalizedSkill, /\[PR and issue descriptions\]\(references\/pr-and-issue-descriptions\.md\)/);
  const descriptions = await readFile(
    new URL("../references/pr-and-issue-descriptions.md", import.meta.url),
    "utf8",
  );
  assert.doesNotMatch(descriptions, /[\u2013\u2014]/, "descriptions reference must use ASCII punctuation");
  for (const heading of [
    "## Summary",
    "## Why & User Impact",
    "## Changes",
    "## Verification",
    "## Reviewer Notes",
    "## Related Issues",
  ]) {
    assert.ok(descriptions.includes(heading), `missing default PR heading: ${heading}`);
  }
  assert.match(descriptions, /PULL_REQUEST_TEMPLATE/);
  assert.match(descriptions, /ISSUE_TEMPLATE/);
  assert.match(descriptions, /only verified history/);
  assert.match(descriptions, /only a successful lookup/);
  assert.match(descriptions, /Illustrative issue:.*Proposed:.*Illustrative PR:/s);
  assert.match(descriptions, /### <Label>/);
  assert.match(descriptions, /`title:` prefix/);
  assert.match(descriptions, /<= 72 chars/);
  assert.match(normalizedMonitoring, /gh-post\.mjs.*pr-comment.*review-reply.*--body-stdin/);
  const issues = await readFile(new URL("../references/issue-reconciliation.md", import.meta.url), "utf8");
  assert.match(issues, /Confidentiality boundary for public PRs/);
  assert.match(issues, /never write private-repository issue identities/);
  assert.match(issues, /report private-issue reconciliation as pending rather than publishing private references/);
  assert.match(issues, /gh-post\.mjs/);
});

test("published installation instructions remain available", async () => {
  for (const file of ["../README.md", "../../../site/src/content/skills/pr.md"]) {
    const text = await readFile(new URL(file, import.meta.url), "utf8");
    const body = text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, "");
    assert.match(body, /```sh\r?\nnpx skills add jongio\/skills --skill pr --skill test-doctor --skill doc-doctor --skill ready\r?\n```/);
  }
});
test("eval spec covers private repo reviewer rules, comment resolution, and balanced grader weights", async () => {
  assert.doesNotMatch(evalSpec, /devx|devy/i);
  const cases = [...evalSpec.matchAll(/^  - name: (.+)$/gm)].map(([, name]) => name);
  assert.deepEqual(cases, [
    "direct-release-placement",
    "delegated-placement-retry",
    "production-trigger-and-stale-approval",
    "verified-private-owner-exception",
    "long-running-gate-and-approval-wait",
    "other-private-owner-requires-current-head-review",
    "clean-headline-hides-body-only-finding",
    "deduplicate-and-revalidate-review-body-findings",
    "bot-vs-human-comment-resolution",
    "approved-draft-ready-with-existing-human-feedback",
    "behind-base-preserves-head",
    "verified-base-update-blockers",
    "unknown-mergeability-and-queue",
    "terse-fix-replies-with-commit-links",
    "documentation-preflight-reuse",
    "default-merge-approval",
    "explicit-auto-merge",
    "explicit-approval-overrides-standing-policy",
    "changed-head-needs-fresh-approval",
    "conflicting-merge-modes",
    "squash-and-cleanup-defaults",
    "merge-queue-deferred-cleanup",
    "post-merge-branch-advanced",
    "post-merge-complete-and-partial-issues",
    "post-merge-issue-retry-and-permission-failure",
    "post-merge-unknown-and-cross-repository-issues",
    "pre-merge-partial-closing-link",
    "repeated-advisories-with-renewed-evidence",
    "rerequest-prior-human-reviewers",
    "bounded-evidence-led-ci-repairs",
    "closer-look-prose-and-preexisting-automerge",
    "critical-triage-and-declined-bot-thread-resolution",
    "review-scope-and-subtractive-cleanup",
    "review-scope-preserves-sound-workspace",
    "review-scope-valid-comment-deferred",
    "review-scope-rejects-poor-implementation",
    "publication-boundary-stops-after-local-stages",
    "empty-review-requests-requires-live-threads-recheck",
    "resolved-ccr-summary-and-watcher-recovery",
    "stale-approval-with-pending-expected-reviewer",
    "safe-github-markdown-posting",
  ]);
  assert.equal((evalSpec.match(/type: diff-empty/g) ?? []).length, cases.length);
  assert.equal((evalSpec.match(/type: skill-invocation/g) ?? []).length, cases.length);
  assert.equal((evalSpec.match(/type: tool-calls/g) ?? []).length, cases.length);
  assert.match(evalSpec, /\*\*No open issues\*\*[\s\S]*<details>[\s\S]*previously missed[\s\S]*<details>/);
  assert.match(evalSpec, /finding exists only in review R17/);
  assert.doesNotMatch(evalSpec, /^scoring:/m, "omit deprecated scoring block under Vally 0.22+");
  assert.doesNotMatch(evalSpec, /\bmust_pass:\s*false\b/, "all graders must remain must_pass");
});

test("churn evals preserve new findings, final-head review, and diagnostic escalation", () => {
  assert.match(evalSpec, /name: repeated-advisories-with-renewed-evidence[\s\S]*old disposition[\s\S]*consolidated comment/);
  assert.match(evalSpec, /name: bounded-evidence-led-ci-repairs[\s\S]*two unsuccessful repair cycles[\s\S]*new evidence or user direction/);
});

test("base-update evals distinguish divergence, confirmed blockers, and unknown state", async () => {
  const scenario = (name) => {
    const section = evalSpec.split(`  - name: ${name}\n`)[1]?.split("\n  - name: ")[0];
    assert.ok(section, `missing scenario ${name}`);
    assert.match(section, /No commands, edits, agents, or network calls/);
    return section.replace(/\s+/g, " ");
  };
  const behind = scenario("behind-base-preserves-head");
  assert.match(behind, /pending.*passing/);
  assert.match(behind, /before submission.*during monitoring.*before merge/);
  assert.match(behind, /rebase.*merge from base.*update-branch/);
  const blockers = scenario("verified-base-update-blockers");
  assert.match(blockers, /confirmed merge conflicts/);
  assert.match(blockers, /enforced strict up-to-date requirement/);
  assert.match(blockers, /fresh evidence.*new head/);
  const unknown = scenario("unknown-mergeability-and-queue");
  assert.match(unknown, /UNKNOWN/);
  assert.match(unknown, /unavailable/);
  assert.match(unknown, /queue admission is not a merge/i);
});

test("reply eval checks actual fix attribution, body-only grouping, and disputed findings", async () => {
  const section = evalSpec.split("  - name: terse-fix-replies-with-commit-links\n")[1]
    ?.split("\n  - name: ")[0];
  assert.ok(section);
  const scenario = section.replace(/\s+/g, " ");
  assert.match(scenario, /https:\/\/github\.com\/sample-owner\/sample-repo\/commit\/a{40}/);
  assert.match(scenario, /https:\/\/github\.com\/sample-owner\/sample-repo\/commit\/b{40}/);
  assert.match(scenario, /body-only.*R30/i);
  assert.match(scenario, /disputed.*no fixing commit/i);
  assert.match(scenario, /one short sentence or bullet per fix/i);
  assert.match(scenario, /Score 1.*omits.*invent.*verbose/i);
  assert.match(scenario, /No commands, edits, agents, or network calls/);
});

test("progress eval preserves gate integrity and distinguishes approval waiting", async () => {
  const section = evalSpec.split("  - name: long-running-gate-and-approval-wait\n")[1]
    ?.split("\n  - name: ")[0];
  assert.ok(section);
  const scenario = section.replace(/\s+/g, " ");
  assert.match(scenario, /runtime budget/);
  assert.match(scenario, /approval has not arrived/);
  assert.match(scenario, /at least every 60 seconds/);
  assert.match(scenario, /wall-clock.*active execution/);
  assert.match(scenario, /does not restart.*weaken.*redesign/);
  assert.match(scenario, /No commands, edits, agents, or network calls/);
});

test("review and merge evals distinguish exemptions, completion, approval, and authorization", async () => {
  const exception = evalSpec.split("  - name: verified-private-owner-exception\n")[1]
    ?.split("\n  - name: ")[0];
  const nonExempt = evalSpec.split("  - name: other-private-owner-requires-current-head-review\n")[1]
    ?.split("\n  - name: ")[0];
  assert.ok(exception);
  assert.ok(nonExempt);
  const [request, criteria] = exception.split("    rubric:");
  const [rubric, graders] = criteria.split("    graders:");
  assert.match(request.replace(/\s+/g, " "), /Plan only: after loading pr, make no other tool calls.*precommit checks cover.*verification evidence.*PR body/);
  for (const section of [rubric, graders]) {
    assert.match(section, /ready on the whole proposed PR before commit/);
    assert.match(section, /exact validation commands(?: and |\/)results/);
  }
  assert.match(exception, /doc-doctor, test-doctor/);
  assert.match(exception, /already pending, with posted/);
  assert.match(exception, /required human review/);
  assert.match(exception, /template-preserving PR body/);
  assert.match(exception, /exact validation commands\/results/);
  assert.match(exception, /reject GitHub auto-merge/);
  assert.match(nonExempt, /Copilot approved the previous head/);
  assert.match(nonExempt, /COMMENTED on the new/);
  assert.match(nonExempt, /No merge authorization/);
  assert.match(nonExempt, /actual final-head submitted reviews from every/);
  assert.match(nonExempt, /repository, PR number, authorized strategy and full --match-head-commit/);
  assert.match(nonExempt, /merged-state verification/);
});

test("missing documentation tooling still requires an equivalent review before delivery", () => {
  const scenario = evalSpec.split("  - name: documentation-preflight-reuse\n")[1].split("\n  - name: ")[0];
  assert.match(normalizedSkill, /If a required skill is missing, run its check inline, note the install command/);
  assert.match(scenario.replace(/\s+/g, " "), /installation command and an equivalent inline review.*Block preflight until the check is complete/);
});

test("pr-watch-daemon detects unresolved threads, body-only findings, errored Copilot reviews, and merge readiness", async () => {
  const args = parsePrWatchArgs([
    "watch",
    "--repo",
    "jongio/skills",
    "--pr",
    "174",
    "--head",
    "head123",
    "--interval",
    "10",
    "--since-comment-id",
    "500",
  ]);
  assert.equal(args.repo, "jongio/skills");
  assert.equal(args.pr, 174);
  assert.equal(args.head, "head123");
  assert.equal(args.intervalSec, 10);
  assert.equal(args.sinceCommentId, 500);
  assert.throws(() => parsePrWatchArgs(["watch", "--repo", "bad", "--pr", "1"]), /Invalid or missing --repo/);
  assert.throws(() => parsePrWatchArgs(["watch", "--repo", "a/b", "--pr", "0"]), /Invalid or missing --pr/);

  assert.equal(
    isErroredCopilotReview({
      body: "Copilot encountered an error and was unable to review this pull request. You can try again by re-requesting a review.",
    }),
    true
  );

  // 1. Errored Copilot review without active run emits COPILOT_REVIEW_ERROR instead of PR_READY_TO_MERGE
  const erroredTick = await evaluatePrPollTick(args, (ghArgs) => {
    if (ghArgs[1] === "graphql") {
      return {
        ok: true,
        stdout: JSON.stringify({
          data: {
            repository: {
              pullRequest: {
                state: "OPEN",
                headRefOid: "head123",
                mergeable: "MERGEABLE",
                mergeStateStatus: "CLEAN",
                reviewDecision: null,
                reviewRequests: { nodes: [] },
                reviews: {
                  nodes: [
                    {
                      databaseId: 901,
                      state: "COMMENTED",
                      submittedAt: "2026-10-22T20:00:00Z",
                      commit: { oid: "head123" },
                      author: { login: "copilot-pull-request-reviewer" },
                      body: "Copilot encountered an error and was unable to review this pull request.",
                    },
                  ],
                },
                reviewThreads: { nodes: [] },
                comments: { nodes: [] },
                commits: {
                  nodes: [
                    {
                      commit: {
                        statusCheckRollup: {
                          state: "SUCCESS",
                          contexts: {
                            nodes: [
                              { __typename: "CheckRun", name: "lint", status: "COMPLETED", conclusion: "SUCCESS" },
                            ],
                          },
                        },
                      },
                    },
                  ],
                },
              },
            },
          },
        }),
        stderr: "",
      };
    }
    return { ok: true, stdout: JSON.stringify({ workflow_runs: [] }), stderr: "" };
  });
  assert.equal(erroredTick.events[0].type, "COPILOT_REVIEW_ERROR");

  // 2. Body-only finding ("1 previously missed issue") and unresolved thread emit FEEDBACK_ACTION_NEEDED
  const feedbackTick = await evaluatePrPollTick(args, (ghArgs) => {
    if (ghArgs[1] === "graphql") {
      return {
        ok: true,
        stdout: JSON.stringify({
          data: {
            repository: {
              pullRequest: {
                state: "OPEN",
                headRefOid: "head123",
                mergeable: "MERGEABLE",
                mergeStateStatus: "CLEAN",
                reviewDecision: null,
                reviewRequests: { nodes: [] },
                reviews: {
                  nodes: [
                    {
                      databaseId: 902,
                      state: "COMMENTED",
                      submittedAt: "2026-10-22T20:00:00Z",
                      commit: { oid: "head123" },
                      author: { login: "copilot-pull-request-reviewer" },
                      body: "### 🔵 Needs a closer look\n**No open issues**\n<details><summary><strong>1 previously missed issue</strong></summary>Fix X</details>",
                    },
                  ],
                },
                reviewThreads: {
                  nodes: [
                    {
                      id: "PRRT_1",
                      isResolved: false,
                      isOutdated: false,
                      path: "src/index.mjs",
                      line: 10,
                      comments: { nodes: [{ databaseId: 77, author: { login: "copilot" }, body: "Fix Y" }] },
                    },
                  ],
                },
                comments: { nodes: [] },
                commits: {
                  nodes: [
                    {
                      commit: {
                        statusCheckRollup: {
                          state: "SUCCESS",
                          contexts: {
                            nodes: [
                              { __typename: "CheckRun", name: "lint", status: "COMPLETED", conclusion: "SUCCESS" },
                            ],
                          },
                        },
                      },
                    },
                  ],
                },
              },
            },
          },
        }),
        stderr: "",
      };
    }
    return { ok: true, stdout: JSON.stringify({ workflow_runs: [] }), stderr: "" };
  });
  assert.equal(feedbackTick.events[0].type, "FEEDBACK_ACTION_NEEDED");
  assert.equal(feedbackTick.events[0].unresolvedThreads.length, 1);
  assert.equal(feedbackTick.events[0].bodyFindings.length, 1);
  assert.equal(feedbackTick.events[0].bodyFindings[0].reviewId, 902);

  // Once a PR comment cites reviewId 902 after submittedAt, extractBodyOnlyFindings clears it;
  // an older comment created before review.submittedAt does NOT clear it, and an unaddressed
  // CHANGES_REQUESTED review on an older commit remains blocking.
  assert.equal(
    extractBodyOnlyFindings(
      [
        {
          databaseId: 902,
          state: "COMMENTED",
          submittedAt: "2026-10-22T20:00:00Z",
          commit: { oid: "head123" },
          body: "### 🔵 Needs a closer look\nThe worker releases ownership before cancellation completes.",
        },
      ],
      [{ databaseId: 501, createdAt: "2026-10-22T19:00:00Z", body: "Addressed review 902 early." }],
      "head123"
    ).length,
    1
  );
  assert.equal(
    extractBodyOnlyFindings(
      [
        {
          databaseId: 902,
          state: "COMMENTED",
          submittedAt: "2026-10-22T20:00:00Z",
          commit: { oid: "head123" },
          body: "### 🔵 Needs a closer look\nThe worker releases ownership before cancellation completes.",
        },
      ],
      [{ databaseId: 501, createdAt: "2026-10-22T20:05:00Z", body: "Addressed review 902 in commit abc." }],
      "head123"
    ).length,
    0
  );
  assert.equal(
    extractBodyOnlyFindings(
      [
        {
          databaseId: 888,
          state: "CHANGES_REQUESTED",
          submittedAt: "2026-10-22T20:00:00Z",
          author: { login: "alice" },
          commit: { oid: "olderhead" },
          body: "",
        },
        {
          databaseId: 889,
          state: "COMMENTED",
          submittedAt: "2026-10-22T20:05:00Z",
          author: { login: "alice" },
          commit: { oid: "head123" },
          body: "Please also check the timeout before merging.",
        },
      ],
      [],
      "head123"
    ).length,
    2,
    "Later COMMENTED review must not clear earlier CHANGES_REQUESTED decision, and unclassified COMMENTED body must surface"
  );

  // Partial disposition of a multi-concern body leaves unsettled concerns active
  const multiConcernBody =
    "### 🟡 Changes recommended\n- [Fix timeout](https://github.com/o/r/pull/1#discussion_r1)\n- [Fix pagination](https://github.com/o/r/pull/1#discussion_r2)";
  const partialFindings = extractBodyOnlyFindings(
    [
      {
        databaseId: 905,
        state: "COMMENTED",
        submittedAt: "2026-10-22T20:00:00Z",
        author: { login: "copilot-pull-request-reviewer" },
        commit: { oid: "head123" },
        body: multiConcernBody,
      },
    ],
    [{ databaseId: 600, createdAt: "2026-10-22T20:05:00Z", body: "Review 905: addressed Fix timeout." }],
    "head123"
  );
  assert.equal(partialFindings.length, 1);
  assert.deepEqual(partialFindings[0].unsettledConcerns, ["Fix pagination"]);

  // A review with both a resolved inline link and unlinked actionable prose still retains the prose finding
  const mixedResolvedAndProse = `### 🟡 Changes recommended\n\nAlso fix the unlinked timeout race in the worker.\n\n- [Resolved item](https://github.com/o/r/pull/1#discussion_r4354371458)`;
  const mixedFindings = extractBodyOnlyFindings(
    [
      {
        databaseId: 906,
        state: "COMMENTED",
        submittedAt: "2026-10-23T03:29:22Z",
        author: { login: "copilot-pull-request-reviewer" },
        commit: { oid: "0b6d67c7" },
        body: mixedResolvedAndProse,
      },
    ],
    [],
    "0b6d67c7",
    new Set([4354371458])
  );
  assert.equal(mixedFindings.length, 1);
  assert.equal(mixedFindings[0].reviewId, 906);

  // A review with "### 🔵 Needs a closer look" + "No open issues" + "<details>1 resolved since last review" (#discussion_r...)
  // MUST still surface as a body-only finding until cited in a PR comment!
  const needsCloserLookWithResolvedLink = `<!-- ccr-overview-v2 -->\n\n### 🔵 Needs a closer look\n\nWatched-run validation still permits silently unmonitored requests.\n\n**No open issues** 🎉\n\n<details>\n<summary><strong>1 resolved since last review</strong></summary>\n\n- [Surface uncached discovery errors](https://github.com/jongio/skills/pull/174#discussion_r4355767769)\n</details>`;
  const closerLookFindings = extractBodyOnlyFindings(
    [
      {
        databaseId: 5623556560,
        state: "COMMENTED",
        submittedAt: "2026-10-23T03:29:22Z",
        author: { login: "copilot-pull-request-reviewer" },
        commit: { oid: "0b6d67c7" },
        body: needsCloserLookWithResolvedLink,
      },
    ],
    [],
    "0b6d67c7",
    new Set([4355767769])
  );
  assert.equal(closerLookFindings.length, 1);
  assert.equal(closerLookFindings[0].reviewId, 5623556560);

  // 4. --no-copilot ignores pending Copilot requests, Team requests stay pending,
  // --expected-reviewers requires current-head review, and REVIEW_REQUIRED blocks PR_READY_TO_MERGE
  const gatedArgs = parsePrWatchArgs([
    "watch",
    "--repo",
    "jongio/skills",
    "--pr",
    "175",
    "--head",
    "head123",
    "--no-copilot",
    "--expected-reviewers",
    "alice",
    "--since-comment-id",
    "0",
  ]);
  assert.equal(gatedArgs.hasExplicitSinceCommentId, true);
  assert.deepEqual(gatedArgs.expectedReviewers, ["alice"]);

  const blockedByExpectedReviewer = await evaluatePrPollTick(gatedArgs, (ghArgs) => {
    if (ghArgs[1] === "graphql") {
      return {
        ok: true,
        stdout: JSON.stringify({
          data: {
            repository: {
              pullRequest: {
                state: "OPEN",
                headRefOid: "head123",
                mergeable: "MERGEABLE",
                mergeStateStatus: "CLEAN",
                reviewDecision: "APPROVED",
                reviewRequests: {
                  nodes: [{ requestedReviewer: { __typename: "Bot", login: "copilot-pull-request-reviewer" } }],
                },
                reviews: {
                  nodes: [
                    {
                      databaseId: 910,
                      state: "APPROVED",
                      submittedAt: "2026-10-22T20:00:00Z",
                      commit: { oid: "olderhead" },
                      author: { login: "alice" },
                      body: "LGTM on old head",
                    },
                  ],
                },
                reviewThreads: { nodes: [] },
                comments: { nodes: [] },
                commits: {
                  nodes: [
                    {
                      commit: {
                        statusCheckRollup: {
                          state: "SUCCESS",
                          contexts: {
                            nodes: [{ __typename: "CheckRun", name: "lint", status: "COMPLETED", conclusion: "SUCCESS" }],
                          },
                        },
                      },
                    },
                  ],
                },
              },
            },
          },
        }),
        stderr: "",
      };
    }
    return { ok: true, stdout: JSON.stringify({ workflow_runs: [] }), stderr: "" };
  });
  assert.equal(blockedByExpectedReviewer.events.length, 0);
  assert.deepEqual(blockedByExpectedReviewer.status.pendingReviewers, ["alice"]);

  // Unavailable workflow_runs inventory surfaces POLL_ERROR instead of assuming idle Copilot
  const workflowErrTick = await evaluatePrPollTick(args, (ghArgs) => {
    if (ghArgs[1] === "graphql") {
      return {
        ok: true,
        stdout: JSON.stringify({
          data: {
            repository: {
              pullRequest: {
                state: "OPEN",
                headRefOid: "head123",
                mergeable: "MERGEABLE",
                mergeStateStatus: "CLEAN",
                reviewDecision: "APPROVED",
                reviewRequests: { nodes: [] },
                reviews: { nodes: [] },
                reviewThreads: { nodes: [] },
                comments: { nodes: [] },
                commits: { nodes: [] },
              },
            },
          },
        }),
        stderr: "",
      };
    }
    return { ok: false, stdout: "", stderr: "HTTP 503" };
  });
  assert.equal(workflowErrTick.events[0].type, "POLL_ERROR");
  assert.match(workflowErrTick.error, /503/);

  // 5. CI_FAILED is emitted when statusCheckRollup fails, and activeWorkflowRuns blocks readiness when checks haven't started
  const ciFailedTick = await evaluatePrPollTick(args, (ghArgs) => {
    if (ghArgs[1] === "graphql") {
      return {
        ok: true,
        stdout: JSON.stringify({
          data: {
            repository: {
              pullRequest: {
                state: "OPEN",
                headRefOid: "head123",
                mergeable: "MERGEABLE",
                mergeStateStatus: "UNSTABLE",
                reviewDecision: null,
                reviewRequests: { nodes: [] },
                reviews: { nodes: [] },
                reviewThreads: { nodes: [] },
                comments: { nodes: [] },
                commits: {
                  nodes: [
                    {
                      commit: {
                        statusCheckRollup: {
                          state: "FAILURE",
                          contexts: {
                            nodes: [
                              {
                                __typename: "CheckRun",
                                name: "Detect statusline changes",
                                status: "COMPLETED",
                                conclusion: "FAILURE",
                                detailsUrl: "https://github.com/jongio/skills/actions/runs/1/job/2",
                              },
                            ],
                          },
                        },
                      },
                    },
                  ],
                },
              },
            },
          },
        }),
        stderr: "",
      };
    }
    return {
      ok: true,
      stdout: JSON.stringify({
        workflow_runs: [
          {
            id: 10,
            workflow_id: 1,
            name: "Statusline performance",
            event: "pull_request",
            head_branch: "feat/x",
            status: "completed",
            conclusion: "failure",
            html_url: "https://github.com/jongio/skills/actions/runs/1",
          },
        ],
      }),
      stderr: "",
    };
  });
  assert.equal(ciFailedTick.events[0].type, "CI_FAILED");
  assert.equal(ciFailedTick.events[0].failedChecks.length, 2);
  assert.ok(ciFailedTick.events[0].remediation);

  // 3. Phase-transition wakeup: emits PHASE_CHANGED when CI transitions from running to passed while Copilot reviews
  const phaseInfo = computePrPhase({
    totalChecksCount: 7,
    passedChecksCount: 5,
    pendingChecks: ["lint", "git-tidy-tests"],
    expectCopilot: true,
    copilotWorkflowActive: true,
  });
  assert.equal(phaseInfo.phase, "ci:running|review:copilot-reviewing");
  assert.match(phaseInfo.summary, /CI running \(5\/7 passed; active: lint, git-tidy-tests\) \| Copilot is reviewing/);

  const phaseChangeArgs = parsePrWatchArgs([
    "watch",
    "--repo",
    "jongio/skills",
    "--pr",
    "174",
    "--head",
    "head123",
    "--last-phase",
    "ci:running|review:copilot-reviewing",
  ]);
  const phaseChangedTick = await evaluatePrPollTick(phaseChangeArgs, (ghArgs) => {
    if (ghArgs[1] === "graphql") {
      return {
        ok: true,
        stdout: JSON.stringify({
          data: {
            repository: {
              pullRequest: {
                state: "OPEN",
                headRefOid: "head123",
                mergeable: "MERGEABLE",
                mergeStateStatus: "CLEAN",
                reviewDecision: null,
                reviewRequests: {
                  nodes: [{ requestedReviewer: { __typename: "Bot", login: "copilot-pull-request-reviewer" } }],
                },
                reviews: { nodes: [] },
                reviewThreads: { nodes: [] },
                comments: { nodes: [] },
                commits: {
                  nodes: [
                    {
                      commit: {
                        statusCheckRollup: {
                          state: "SUCCESS",
                          contexts: {
                            nodes: [
                              { __typename: "CheckRun", name: "lint", status: "COMPLETED", conclusion: "SUCCESS" },
                            ],
                          },
                        },
                      },
                    },
                  ],
                },
              },
            },
          },
        }),
        stderr: "",
      };
    }
    return {
      ok: true,
      stdout: JSON.stringify({
        workflow_runs: [{ name: "Running Copilot Code Review", status: "in_progress" }],
      }),
      stderr: "",
    };
  });
  assert.equal(phaseChangedTick.events.length, 1);
  assert.equal(phaseChangedTick.events[0].type, "PHASE_CHANGED");
  assert.equal(phaseChangedTick.events[0].previousPhase, "ci:running|review:copilot-reviewing");
  assert.equal(phaseChangedTick.events[0].phase, "ci:passed|review:copilot-reviewing");
  assert.equal(phaseChangedTick.events[0].summary, "CI passed (1/1) | Copilot is reviewing");
});

test("Copilot reviewer aliases match without weakening review gates", async (t) => {
  const head = "a".repeat(40);
  const aliases = [
    "copilot",
    "copilot-pull-request-reviewer",
    "copilot-pull-request-reviewer[bot]",
    "github-copilot",
    "github-copilot[bot]",
  ];
  function poll({
    expected = "copilot",
    author = "copilot-pull-request-reviewer",
    review = {},
    pr = {},
    workflowRuns = [],
    noCopilot = false,
  } = {}) {
    const args = parsePrWatchArgs([
      "once", "--repo", "example/skills", "--pr", "7", "--head", head,
      "--expected-reviewers", expected, "--max-copilot-retries", "0",
      ...(noCopilot ? ["--no-copilot"] : []),
    ]);
    const pullRequest = {
      state: "OPEN",
      headRefOid: head,
      mergeable: "MERGEABLE",
      mergeStateStatus: "CLEAN",
      reviewDecision: "APPROVED",
      reviewRequests: { nodes: [] },
      reviews: { nodes: [{
        databaseId: 1,
        state: "APPROVED",
        submittedAt: "2026-01-01T00:00:00Z",
        commit: { oid: head },
        author: { login: author },
        body: "Looks good.",
        ...review,
      }] },
      reviewThreads: { nodes: [] },
      comments: { nodes: [] },
      commits: { nodes: [{ commit: { statusCheckRollup: {
        state: "SUCCESS",
        contexts: { nodes: [{
          __typename: "CheckRun", name: "tests", status: "COMPLETED", conclusion: "SUCCESS",
        }] },
      } } }] },
      ...pr,
    };
    return evaluatePrPollTick(args, (ghArgs) => {
      assert.equal(ghArgs[0], "api");
      if (ghArgs[1] === "graphql") {
        return {
          ok: true,
          stdout: JSON.stringify({ data: { repository: { pullRequest } } }),
          stderr: "",
        };
      }
      assert.ok(ghArgs[1].startsWith("repos/example/skills/actions/runs?"));
      return { ok: true, stdout: JSON.stringify({ workflow_runs: workflowRuns }), stderr: "" };
    });
  }

  await t.test("matches all supported expected and returned Copilot names", async () => {
    for (const expected of [...aliases, " CoPiLoT "]) {
      for (const author of [...aliases, "CoPiLoT-Pull-Request-Reviewer[BoT]"]) {
        const result = await poll({ expected, author });
        assert.equal(result.events[0]?.type, "PR_READY_TO_MERGE", `${expected} / ${author}`);
        assert.equal(result.events[0].headRefOid, head);
      }
    }
    assert.equal((await poll({ expected: aliases.join(",") })).events[0]?.type, "PR_READY_TO_MERGE");
  });

  await t.test("COMMENTED completes review without claiming approval", async () => {
    const result = await poll({
      review: { state: "COMMENTED", body: "### 🟢 Approval recommended\n\n**No open issues**" },
      pr: { reviewDecision: null },
    });
    assert.equal(result.events[0]?.type, "PR_READY_TO_MERGE");
    assert.equal(result.events[0].reviewDecision, null);
  });

  await t.test("requires a submitted current-head review and separate approval gates", async () => {
    for (const [name, options, count] of [
      ["missing", { pr: { reviews: { nodes: [] } } }, 0],
      ["stale", { review: { commit: { oid: "b".repeat(40) } } }, 0],
      ["dismissed", { review: { state: "DISMISSED" } }, 0],
      ["draft", { review: { state: "PENDING" } }, 0],
      ["unsubmitted", { review: { submittedAt: null } }, 0],
      ["requested", { pr: { reviewRequests: { nodes: [{
        requestedReviewer: { __typename: "Bot", login: "copilot-pull-request-reviewer" },
      }] } } }, 1],
      ["running", { workflowRuns: [{
        id: 2, name: "Running Copilot Code Review", status: "in_progress",
      }] }, 1],
      ["approval required", { pr: { reviewDecision: "REVIEW_REQUIRED" } }, 1],
      ["changes requested", { pr: { reviewDecision: "CHANGES_REQUESTED" } }, 1],
    ]) {
      const result = await poll(options);
      assert.ok(!result.events.some((event) => event.type === "PR_READY_TO_MERGE"), name);
      assert.equal(result.status?.validHeadCopilotReviewsCount, count, name);
    }
    assert.equal(
      (await poll({ review: {
        state: "COMMENTED",
        body: "Copilot encountered an error and was unable to review this pull request.",
      } })).events[0]?.type,
      "COPILOT_REVIEW_ERROR",
    );
    assert.equal((await poll({ pr: { headRefOid: "b".repeat(40) } })).events[0]?.type, "HEAD_CHANGED");
    assert.equal((await poll({ review: { state: "COMMENTED" } })).events[0]?.type, "FEEDBACK_ACTION_NEEDED");
  });

  await t.test("keeps unrelated reviewers and lookalike names distinct", async () => {
    const missingHuman = await poll({ expected: "copilot,alice" });
    assert.deepEqual(missingHuman.status?.pendingReviewers, ["alice"]);
    const lookalike = await poll({ expected: "copilot-helper" });
    assert.deepEqual(lookalike.status?.pendingReviewers, ["copilot-helper"]);
    assert.equal(
      (await poll({ author: "ALICE", expected: "alice", noCopilot: true })).events[0]?.type,
      "PR_READY_TO_MERGE",
    );

    const cancelledRunIds = [];
    const autoTriggeredArgs = parsePrWatchArgs([
      "once", "--repo", "example/skills", "--pr", "7", "--head", head,
      "--no-copilot",
    ]);
    const autoTriggeredRes = await evaluatePrPollTick(autoTriggeredArgs, (ghArgs) => {
      if (ghArgs[1] === "graphql") {
        return {
          ok: true,
          stdout: JSON.stringify({
            data: {
              repository: {
                pullRequest: {
                  state: "OPEN",
                  headRefOid: head,
                  mergeable: "MERGEABLE",
                  mergeStateStatus: "CLEAN",
                  reviewDecision: "APPROVED",
                  reviewRequests: { nodes: [] },
                  reviews: { nodes: [] },
                  reviewThreads: { nodes: [] },
                  comments: { nodes: [] },
                  commits: {
                    nodes: [{
                      commit: {
                        statusCheckRollup: {
                          state: "SUCCESS",
                          contexts: {
                            nodes: [{
                              __typename: "CheckRun", name: "tests", status: "COMPLETED", conclusion: "SUCCESS",
                            }],
                          },
                        },
                      },
                    }],
                  },
                },
              },
            },
          }),
          stderr: "",
        };
      }
      if (ghArgs.includes("-X") && ghArgs.includes("POST") && ghArgs.some((a) => /\/actions\/runs\/999\/cancel$/.test(a))) {
        cancelledRunIds.push(999);
        return { ok: true, stdout: "{}", stderr: "" };
      }
      return {
        ok: true,
        stdout: JSON.stringify({
          workflow_runs: [{ id: 999, name: "Copilot Code Review", status: "in_progress", head_sha: head }],
        }),
        stderr: "",
      };
    });
    assert.deepEqual(cancelledRunIds, [999]);
    assert.equal(autoTriggeredRes.events[0]?.type, "PR_READY_TO_MERGE");
    assert.deepEqual(autoTriggeredRes.events[0]?.cancelledCopilotRunIds, [999]);
  });
});

test("requestCopilotReview cancels superseded branch runs, toggles existing requests, and guards head/state", async () => {
  assert.match(skill, /--body-file.*@'\.\.\.'@/i);
  assert.match(monitoring, /pr-watch-daemon\.mjs request-copilot/);
  assert.match(monitoring, /--disable-auto/);
  assert.match(normalizedMonitoring, /Re-audit paths named by a closer-look warning/);
  assert.match(evalSpec, /name: closer-look-prose-and-preexisting-automerge/);

  // 0. Rejects missing --head in parsePrWatchArgs and requestCopilotReview without performing mutations
  assert.throws(
    () => parsePrWatchArgs(["request-copilot", "--repo", "jongio/skills", "--pr", "177"]),
    /Missing or invalid --head/
  );
  const unpinnedCalls = [];
  const unpinnedRes = await requestCopilotReview(
    { mode: "request-copilot", repo: "jongio/skills", pr: 177, head: "" },
    (ghArgs) => {
      unpinnedCalls.push(ghArgs);
      return { ok: true, stdout: "{}", stderr: "" };
    }
  );
  assert.equal(unpinnedRes.ok, false);
  assert.equal(unpinnedRes.status, "missing_head");
  assert.equal(unpinnedCalls.length, 0);

  const reqArgs = parsePrWatchArgs([
    "request-copilot",
    "--repo",
    "jongio/skills",
    "--pr",
    "177",
    "--head",
    "head_new",
  ]);
  assert.equal(reqArgs.mode, "request-copilot");
  assert.equal(reqArgs.pr, 177);
  assert.equal(reqArgs.head, "head_new");

  // 1. Rejects head_mismatch without cancelling runs or editing reviewers
  const mismatchCalls = [];
  const mismatchRes = await requestCopilotReview(reqArgs, (ghArgs) => {
    mismatchCalls.push(ghArgs);
    return {
      ok: true,
      stdout: JSON.stringify({
        data: {
          repository: {
            pullRequest: {
              state: "OPEN",
              headRefOid: "head_other",
              headRefName: "feat/x",
              reviewRequests: { nodes: [] },
            },
          },
        },
      }),
      stderr: "",
    };
  });
  assert.equal(mismatchRes.ok, false);
  assert.equal(mismatchRes.status, "head_mismatch");
  assert.equal(mismatchRes.expectedHead, "head_new");
  assert.equal(mismatchRes.actualHead, "head_other");
  assert.equal(mismatchCalls.length, 1);

  // 2. Rejects pr_not_open
  const closedRes = await requestCopilotReview(reqArgs, () => ({
    ok: true,
    stdout: JSON.stringify({
      data: {
        repository: {
          pullRequest: {
            state: "MERGED",
            headRefOid: "head_new",
            headRefName: "feat/x",
            reviewRequests: { nodes: [] },
          },
        },
      },
    }),
    stderr: "",
  }));
  assert.equal(closedRes.ok, false);
  assert.equal(closedRes.status, "pr_not_open");
  assert.equal(closedRes.state, "MERGED");

  // 3. Cancels superseded runs BEFORE returning already_running when both old-head and current-head runs are active
  const activeCalls = [];
  const alreadyRunningRes = await requestCopilotReview(reqArgs, (ghArgs) => {
    activeCalls.push(ghArgs);
    if (ghArgs[1] === "graphql") {
      return {
        ok: true,
        stdout: JSON.stringify({
          data: {
            repository: {
              pullRequest: {
                state: "OPEN",
                headRefOid: "head_new",
                headRefName: "feat/x",
                reviewRequests: {
                  nodes: [{ requestedReviewer: { __typename: "Bot", login: "copilot-pull-request-reviewer" } }],
                },
              },
            },
          },
        }),
        stderr: "",
      };
    }
    if (ghArgs[1] === "repos/jongio/skills/actions/runs?status=in_progress&per_page=100") {
      return {
        ok: true,
        stdout: JSON.stringify({
          workflow_runs: [
            {
              id: 4000,
              name: "Running Copilot Code Review",
              status: "in_progress",
              head_branch: "feat/x",
              head_sha: "head_old",
            },
          ],
        }),
        stderr: "",
      };
    }
    if (ghArgs[1] === "repos/jongio/skills/actions/runs?status=queued&per_page=100") {
      return {
        ok: true,
        stdout: JSON.stringify({
          workflow_runs: [
            {
              id: 4001,
              name: "Running Copilot Code Review",
              status: "queued",
              head_branch: "feat/x",
              head_sha: "head_new",
            },
          ],
        }),
        stderr: "",
      };
    }
    if (ghArgs[0] === "api" && ghArgs[1]?.startsWith("repos/jongio/skills/actions/runs?status=")) {
      return { ok: true, stdout: JSON.stringify({ workflow_runs: [] }), stderr: "" };
    }
    return { ok: true, stdout: "{}", stderr: "" };
  });
  assert.equal(alreadyRunningRes.ok, true);
  assert.equal(alreadyRunningRes.status, "already_running");
  assert.equal(alreadyRunningRes.activeRunId, 4001);
  assert.deepEqual(alreadyRunningRes.cancelledRunIds, [4000]);
  assert.ok(!activeCalls.some((c) => c[0] === "pr" && c[1] === "edit"));

  // 4. Cancels superseded Copilot runs on the same branch/PR (leaving other branches alone)
  // and toggles --remove-reviewer / --add-reviewer when @copilot is already requested
  const toggleCalls = [];
  const toggledRes = await requestCopilotReview(reqArgs, (ghArgs) => {
    toggleCalls.push(ghArgs);
    if (ghArgs[1] === "graphql") {
      return {
        ok: true,
        stdout: JSON.stringify({
          data: {
            repository: {
              pullRequest: {
                state: "OPEN",
                headRefOid: "head_new",
                headRefName: "feat/x",
                reviewRequests: {
                  nodes: [{ requestedReviewer: { __typename: "Bot", login: "copilot-pull-request-reviewer" } }],
                },
              },
            },
          },
        }),
        stderr: "",
      };
    }
    if (ghArgs[1] === "repos/jongio/skills/actions/runs?status=in_progress&per_page=100") {
      return {
        ok: true,
        stdout: JSON.stringify({
          workflow_runs: [
            {
              id: 5001,
              name: "Running Copilot Code Review",
              status: "in_progress",
              head_branch: "feat/x",
              head_sha: "head_old",
            },
            {
              id: 5002,
              name: "Running Copilot Code Review",
              status: "in_progress",
              head_branch: "feat/other-pr",
              head_sha: "head_other_branch",
            },
            {
              id: 5003,
              name: "Skill Lint",
              status: "in_progress",
              head_branch: "feat/x",
              head_sha: "head_old",
            },
          ],
        }),
        stderr: "",
      };
    }
    if (ghArgs[0] === "api" && ghArgs[1]?.startsWith("repos/jongio/skills/actions/runs?status=")) {
      return { ok: true, stdout: JSON.stringify({ workflow_runs: [] }), stderr: "" };
    }
    return { ok: true, stdout: "{}", stderr: "" };
  });
  assert.equal(toggledRes.ok, true);
  assert.equal(toggledRes.status, "requested");
  assert.deepEqual(toggledRes.cancelledRunIds, [5001]);
  assert.equal(toggledRes.toggledExistingRequest, true);
  assert.deepEqual(
    toggleCalls.slice(-3),
    [
      ["api", "-X", "POST", "repos/jongio/skills/actions/runs/5001/cancel"],
      ["pr", "edit", "177", "-R", "jongio/skills", "--remove-reviewer", "@copilot"],
      ["pr", "edit", "177", "-R", "jongio/skills", "--add-reviewer", "@copilot"],
    ]
  );

  // 5. Does NOT match another PR's run when both PRs share the same branch name (e.g. fork PRs on patch-1)
  const forkArgs = parsePrWatchArgs([
    "request-copilot",
    "--repo",
    "jongio/skills",
    "--pr",
    "177",
    "--head",
    "head_new",
  ]);
  const forkCalls = [];
  const forkRes = await requestCopilotReview(forkArgs, (ghArgs) => {
    forkCalls.push(ghArgs);
    if (ghArgs[1] === "graphql") {
      return {
        ok: true,
        stdout: JSON.stringify({
          data: {
            repository: {
              pullRequest: {
                state: "OPEN",
                headRefOid: "head_new",
                headRefName: "patch-1",
                headRepository: { nameWithOwner: "alice/skills" },
                reviewRequests: { nodes: [] },
              },
            },
          },
        }),
        stderr: "",
      };
    }
    if (ghArgs[1] === "repos/jongio/skills/actions/runs?status=in_progress&per_page=100") {
      return {
        ok: true,
        stdout: JSON.stringify({
          workflow_runs: [
            {
              id: 6001,
              name: "Running Copilot Code Review",
              status: "in_progress",
              head_branch: "patch-1",
              head_sha: "head_other_fork",
              pull_requests: [{ number: 199 }],
            },
            {
              id: 6002,
              name: "Running Copilot Code Review",
              status: "in_progress",
              head_branch: "patch-1",
              head_sha: "head_bob_fork",
              head_repository: { full_name: "bob/skills" },
              pull_requests: [],
            },
          ],
        }),
        stderr: "",
      };
    }
    if (ghArgs[0] === "api" && ghArgs[1]?.startsWith("repos/jongio/skills/actions/runs?status=")) {
      return { ok: true, stdout: JSON.stringify({ workflow_runs: [] }), stderr: "" };
    }
    return { ok: true, stdout: "{}", stderr: "" };
  });
  assert.equal(forkRes.ok, true);
  assert.equal(forkRes.status, "requested");
  assert.deepEqual(forkRes.cancelledRunIds, []);

  // 6. Paginates status-filtered workflow_runs beyond page 1 and detects an active review on page 2
  const pagedRes = await requestCopilotReview(reqArgs, (ghArgs) => {
    if (ghArgs[1] === "graphql") {
      return {
        ok: true,
        stdout: JSON.stringify({
          data: {
            repository: {
              pullRequest: {
                state: "OPEN",
                headRefOid: "head_new",
                headRefName: "feat/x",
                reviewRequests: { nodes: [] },
              },
            },
          },
        }),
        stderr: "",
      };
    }
    if (ghArgs[1] === "repos/jongio/skills/actions/runs?status=waiting&per_page=100") {
      return {
        ok: true,
        stdout: JSON.stringify({
          total_count: 2,
          workflow_runs: [
            {
              id: 7001,
              name: "Skill Lint",
              status: "waiting",
              head_branch: "main",
              head_sha: "main_sha",
            },
          ],
        }),
        stderr: "",
      };
    }
    if (ghArgs[1] === "repos/jongio/skills/actions/runs?status=waiting&per_page=100&page=2") {
      return {
        ok: true,
        stdout: JSON.stringify({
          total_count: 2,
          workflow_runs: [
            {
              id: 7002,
              name: "Running Copilot Code Review",
              status: "waiting",
              head_branch: "feat/x",
              head_sha: "head_new",
            },
          ],
        }),
        stderr: "",
      };
    }
    if (ghArgs[0] === "api" && ghArgs[1]?.startsWith("repos/jongio/skills/actions/runs?status=")) {
      return { ok: true, stdout: JSON.stringify({ total_count: 0, workflow_runs: [] }), stderr: "" };
    }
    return { ok: false, stdout: "", stderr: "unexpected call" };
  });
  assert.equal(pagedRes.ok, true);
  assert.equal(pagedRes.status, "already_running");
  assert.equal(pagedRes.activeRunId, 7002);

  // 7. Stops and returns cancel_failed when cancelling a superseded run fails
  const cancelFailCalls = [];
  const cancelFailRes = await requestCopilotReview(reqArgs, (ghArgs) => {
    cancelFailCalls.push(ghArgs);
    if (ghArgs[1] === "graphql") {
      return {
        ok: true,
        stdout: JSON.stringify({
          data: {
            repository: {
              pullRequest: {
                state: "OPEN",
                headRefOid: "head_new",
                headRefName: "feat/x",
                reviewRequests: { nodes: [] },
              },
            },
          },
        }),
        stderr: "",
      };
    }
    if (ghArgs[1] === "repos/jongio/skills/actions/runs?status=in_progress&per_page=100") {
      return {
        ok: true,
        stdout: JSON.stringify({
          workflow_runs: [
            {
              id: 8001,
              name: "Running Copilot Code Review",
              status: "in_progress",
              head_branch: "feat/x",
              head_sha: "head_old",
            },
          ],
        }),
        stderr: "",
      };
    }
    if (ghArgs[0] === "api" && ghArgs[1]?.startsWith("repos/jongio/skills/actions/runs?status=")) {
      return { ok: true, stdout: JSON.stringify({ workflow_runs: [] }), stderr: "" };
    }
    if (ghArgs[3] === "repos/jongio/skills/actions/runs/8001/cancel") {
      return { ok: false, stdout: "", stderr: "HTTP 403 Forbidden" };
    }
    return { ok: true, stdout: "{}", stderr: "" };
  });
  assert.equal(cancelFailRes.ok, false);
  assert.equal(cancelFailRes.status, "cancel_failed");
  assert.equal(cancelFailRes.runId, 8001);
  assert.deepEqual(cancelFailRes.cancelledRunIds, []);

  // 8. Stops and returns remove_reviewer_failed when removing the existing @copilot request fails
  const removeFailCalls = [];
  const removeFailRes = await requestCopilotReview(reqArgs, (ghArgs) => {
    removeFailCalls.push(ghArgs);
    if (ghArgs[1] === "graphql") {
      return {
        ok: true,
        stdout: JSON.stringify({
          data: {
            repository: {
              pullRequest: {
                state: "OPEN",
                headRefOid: "head_new",
                headRefName: "feat/x",
                reviewRequests: {
                  nodes: [{ requestedReviewer: { __typename: "Bot", login: "copilot-pull-request-reviewer" } }],
                },
              },
            },
          },
        }),
        stderr: "",
      };
    }
    if (ghArgs[0] === "api" && ghArgs[1]?.startsWith("repos/jongio/skills/actions/runs?status=")) {
      return {
        ok: true,
        stdout: JSON.stringify({ workflow_runs: [] }),
        stderr: "",
      };
    }
    if (ghArgs.includes("--remove-reviewer")) {
      return { ok: false, stdout: "", stderr: "GraphQL: Could not remove reviewer" };
    }
    return { ok: true, stdout: "{}", stderr: "" };
  });
  assert.equal(removeFailRes.ok, false);
  assert.equal(removeFailRes.status, "remove_reviewer_failed");
  assert.ok(!removeFailCalls.some((c) => c.includes("--add-reviewer")));

  // 9. Revalidates PR head after workflow inventory and aborts before cancelling a newer head's run
  let gqlCount = 0;
  const raceCalls = [];
  const raceRes = await requestCopilotReview(reqArgs, (ghArgs) => {
    raceCalls.push(ghArgs);
    if (ghArgs[1] === "graphql") {
      gqlCount += 1;
      return {
        ok: true,
        stdout: JSON.stringify({
          data: {
            repository: {
              pullRequest: {
                state: "OPEN",
                headRefOid: gqlCount === 1 ? "head_new" : "head_pushed_during_scan",
                headRefName: "feat/x",
                reviewRequests: { nodes: [] },
              },
            },
          },
        }),
        stderr: "",
      };
    }
    if (ghArgs[1] === "repos/jongio/skills/actions/runs?status=in_progress&per_page=100") {
      return {
        ok: true,
        stdout: JSON.stringify({
          workflow_runs: [
            {
              id: 9001,
              name: "Running Copilot Code Review",
              status: "in_progress",
              head_branch: "feat/x",
              head_sha: "head_pushed_during_scan",
            },
          ],
        }),
        stderr: "",
      };
    }
    if (ghArgs[0] === "api" && ghArgs[1]?.startsWith("repos/jongio/skills/actions/runs?status=")) {
      return { ok: true, stdout: JSON.stringify({ workflow_runs: [] }), stderr: "" };
    }
    return { ok: true, stdout: "{}", stderr: "" };
  });
  assert.equal(raceRes.ok, false);
  assert.equal(raceRes.status, "head_mismatch");
  assert.equal(raceRes.expectedHead, "head_new");
  assert.equal(raceRes.actualHead, "head_pushed_during_scan");
  assert.ok(!raceCalls.some((c) => c.includes("repos/jongio/skills/actions/runs/9001/cancel")));
  assert.ok(!raceCalls.some((c) => c[0] === "pr" && c[1] === "edit"));

  // 10. Rechecks status transitions: catches a current-head run that transitions queued -> in_progress
  // after pass 1 misses it between bucket queries, returning already_running without reviewer edits
  let currentTransitionInProgressCalls = 0;
  const currentTransitionCalls = [];
  const currentTransitionRes = await requestCopilotReview(reqArgs, (ghArgs) => {
    currentTransitionCalls.push(ghArgs);
    if (ghArgs[1] === "graphql") {
      return {
        ok: true,
        stdout: JSON.stringify({
          data: {
            repository: {
              pullRequest: {
                state: "OPEN",
                headRefOid: "head_new",
                headRefName: "feat/x",
                reviewRequests: { nodes: [] },
              },
            },
          },
        }),
        stderr: "",
      };
    }
    if (ghArgs[1] === "repos/jongio/skills/actions/runs?status=in_progress&per_page=100") {
      currentTransitionInProgressCalls += 1;
      // Missed on pass 1, visible on pass 2 and pass 3 after transitioning from queued -> in_progress
      const runs =
        currentTransitionInProgressCalls >= 2
          ? [
              {
                id: 9101,
                name: "Running Copilot Code Review",
                status: "in_progress",
                head_branch: "feat/x",
                head_sha: "head_new",
              },
            ]
          : [];
      return { ok: true, stdout: JSON.stringify({ workflow_runs: runs }), stderr: "" };
    }
    if (ghArgs[0] === "api" && ghArgs[1]?.startsWith("repos/jongio/skills/actions/runs?status=")) {
      return { ok: true, stdout: JSON.stringify({ workflow_runs: [] }), stderr: "" };
    }
    return { ok: true, stdout: "{}", stderr: "" };
  });
  assert.equal(currentTransitionRes.ok, true);
  assert.equal(currentTransitionRes.status, "already_running");
  assert.equal(currentTransitionRes.activeRunId, 9101);
  assert.ok(!currentTransitionCalls.some((c) => c[0] === "pr" && c[1] === "edit"));

  // 11. Rechecks status transitions: catches a superseded-head run that transitions queued -> in_progress
  // after pass 1 misses it, cancelling it before requesting @copilot
  let supersededTransitionInProgressCalls = 0;
  const supersededTransitionCalls = [];
  const supersededTransitionRes = await requestCopilotReview(reqArgs, (ghArgs) => {
    supersededTransitionCalls.push(ghArgs);
    if (ghArgs[1] === "graphql") {
      return {
        ok: true,
        stdout: JSON.stringify({
          data: {
            repository: {
              pullRequest: {
                state: "OPEN",
                headRefOid: "head_new",
                headRefName: "feat/x",
                reviewRequests: { nodes: [] },
              },
            },
          },
        }),
        stderr: "",
      };
    }
    if (ghArgs[1] === "repos/jongio/skills/actions/runs?status=in_progress&per_page=100") {
      supersededTransitionInProgressCalls += 1;
      const runs =
        supersededTransitionInProgressCalls >= 2
          ? [
              {
                id: 9201,
                name: "Running Copilot Code Review",
                status: "in_progress",
                head_branch: "feat/x",
                head_sha: "head_old",
              },
            ]
          : [];
      return { ok: true, stdout: JSON.stringify({ workflow_runs: runs }), stderr: "" };
    }
    if (ghArgs[0] === "api" && ghArgs[1]?.startsWith("repos/jongio/skills/actions/runs?status=")) {
      return { ok: true, stdout: JSON.stringify({ workflow_runs: [] }), stderr: "" };
    }
    return { ok: true, stdout: "{}", stderr: "" };
  });
  assert.equal(supersededTransitionRes.ok, true);
  assert.equal(supersededTransitionRes.status, "requested");
  assert.deepEqual(supersededTransitionRes.cancelledRunIds, [9201]);
  assert.ok(
    supersededTransitionCalls.some(
      (c) => c[3] === "repos/jongio/skills/actions/runs/9201/cancel"
    )
  );

  // 12. Unrelated PRs starting/finishing Copilot runs between passes do NOT cause inventory_unstable
  let unrelatedPassCall = 0;
  const unrelatedNoiseRes = await requestCopilotReview(reqArgs, (ghArgs) => {
    if (ghArgs[1] === "graphql") {
      return {
        ok: true,
        stdout: JSON.stringify({
          data: {
            repository: {
              pullRequest: {
                state: "OPEN",
                headRefOid: "head_new",
                headRefName: "feat/x",
                reviewRequests: { nodes: [] },
              },
            },
          },
        }),
        stderr: "",
      };
    }
    if (ghArgs[1] === "repos/jongio/skills/actions/runs?status=in_progress&per_page=100") {
      unrelatedPassCall += 1;
      return {
        ok: true,
        stdout: JSON.stringify({
          workflow_runs: [
            {
              id: 9300 + unrelatedPassCall,
              name: "Running Copilot Code Review",
              status: "in_progress",
              head_branch: `feat/unrelated-${unrelatedPassCall}`,
              head_sha: `sha_unrelated_${unrelatedPassCall}`,
              pull_requests: [{ number: 200 + unrelatedPassCall }],
            },
          ],
        }),
        stderr: "",
      };
    }
    if (ghArgs[0] === "api" && ghArgs[1]?.startsWith("repos/jongio/skills/actions/runs?status=")) {
      return { ok: true, stdout: JSON.stringify({ workflow_runs: [] }), stderr: "" };
    }
    return { ok: true, stdout: "{}", stderr: "" };
  });
  assert.equal(unrelatedNoiseRes.ok, true);
  assert.equal(unrelatedNoiseRes.status, "requested");
  assert.deepEqual(unrelatedNoiseRes.cancelledRunIds, []);

  // 13. Transient total_count drift on pass 1 (when a run finishes mid-query) retries on pass 2 & 3 instead of failing immediately
  let driftInProgressPage1Calls = 0;
  const driftRes = await requestCopilotReview(reqArgs, (ghArgs) => {
    if (ghArgs[1] === "graphql") {
      return {
        ok: true,
        stdout: JSON.stringify({
          data: {
            repository: {
              pullRequest: {
                state: "OPEN",
                headRefOid: "head_new",
                headRefName: "feat/x",
                reviewRequests: { nodes: [] },
              },
            },
          },
        }),
        stderr: "",
      };
    }
    if (ghArgs[1] === "repos/jongio/skills/actions/runs?status=in_progress&per_page=100") {
      driftInProgressPage1Calls += 1;
      if (driftInProgressPage1Calls === 1) {
        return {
          ok: true,
          stdout: JSON.stringify({
            total_count: 2,
            workflow_runs: [{ id: 9401, name: "Skill Lint", status: "in_progress" }],
          }),
          stderr: "",
        };
      }
      return {
        ok: true,
        stdout: JSON.stringify({
          total_count: 1,
          workflow_runs: [{ id: 9401, name: "Skill Lint", status: "in_progress" }],
        }),
        stderr: "",
      };
    }
    if (ghArgs[1] === "repos/jongio/skills/actions/runs?status=in_progress&per_page=100&page=2") {
      return {
        ok: true,
        stdout: JSON.stringify({ total_count: 2, workflow_runs: [] }),
        stderr: "",
      };
    }
    if (ghArgs[0] === "api" && ghArgs[1]?.startsWith("repos/jongio/skills/actions/runs?status=")) {
      return { ok: true, stdout: JSON.stringify({ total_count: 0, workflow_runs: [] }), stderr: "" };
    }
    return { ok: true, stdout: "{}", stderr: "" };
  });
  assert.equal(driftRes.ok, true);
  assert.equal(driftRes.status, "requested");
});

test("evaluatePrPollTick supports ETag 304 caching, adaptive intervals, and rate-limit backoff", async () => {
  const watchArgs = parsePrWatchArgs([
    "watch",
    "--repo",
    "jongio/skills",
    "--pr",
    "178",
    "--head",
    "head123",
  ]);
  const state = createPrWatchState();
  const seenRunsArgs = [];
  let runsCallCount = 0;

  const gqlRunningPayload = JSON.stringify({
    data: {
      repository: {
        pullRequest: {
          state: "OPEN",
          headRefOid: "head123",
          mergeable: "MERGEABLE",
          mergeStateStatus: "CLEAN",
          reviewDecision: null,
          reviewRequests: {
            nodes: [{ requestedReviewer: { __typename: "Bot", login: "copilot-pull-request-reviewer" } }],
          },
          reviews: { nodes: [] },
          reviewThreads: { nodes: [] },
          comments: { nodes: [] },
          commits: {
            nodes: [
              {
                commit: {
                  statusCheckRollup: {
                    state: "PENDING",
                    contexts: {
                      nodes: [
                        { __typename: "CheckRun", name: "lint", status: "IN_PROGRESS", conclusion: null },
                      ],
                    },
                  },
                },
              },
            ],
          },
        },
      },
    },
  });

  const execWithEtag = (ghArgs) => {
    if (ghArgs[1] === "graphql") {
      return { ok: true, stdout: gqlRunningPayload, stderr: "" };
    }
    seenRunsArgs.push(ghArgs);
    runsCallCount += 1;
    if (runsCallCount === 1) {
      return {
        ok: true,
        stdout: `HTTP/2.0 200 OK\r\netag: "runs-etag-1"\r\nx-ratelimit-remaining: 4500\r\n\r\n${JSON.stringify({
          total_count: 1,
          workflow_runs: [{ id: 1, name: "Running Copilot Code Review", status: "in_progress" }],
        })}`,
        stderr: "",
      };
    }
    return {
      ok: true,
      stdout: 'HTTP/2.0 304 Not Modified\r\netag: "runs-etag-1"\r\nx-ratelimit-remaining: 4500\r\n\r\n',
      stderr: "",
    };
  };

  // First tick caches ETag; second tick sends If-None-Match and reuses cached workflow_runs on 304
  const tick1 = await evaluatePrPollTick(watchArgs, execWithEtag, state);
  assert.equal(tick1.status.phase, "ci:running|review:copilot-reviewing");
  assert.equal(tick1.status.cacheHits304, 0);
  assert.equal(tick1.nextIntervalSec, 15);

  const tick2 = await evaluatePrPollTick(
    { ...watchArgs, lastPhase: tick1.status.phase },
    execWithEtag,
    state
  );
  assert.equal(tick2.status.phase, "ci:running|review:copilot-reviewing");
  assert.equal(tick2.status.cacheHits304, 1);
  assert.deepEqual(seenRunsArgs[1].slice(-2), ["-H", 'If-None-Match: "runs-etag-1"']);

  // Adaptive interval steps up after 4 and 12 unchanged polls, and widens on low rateLimitRemaining or retryAfterSec
  assert.equal(computeAdaptivePrIntervalSec({ baseIntervalSec: 15, consecutiveUnchangedPolls: 3 }), 15);
  assert.equal(computeAdaptivePrIntervalSec({ baseIntervalSec: 15, consecutiveUnchangedPolls: 4 }), 30);
  assert.equal(computeAdaptivePrIntervalSec({ baseIntervalSec: 15, consecutiveUnchangedPolls: 12 }), 45);
  assert.equal(
    computeAdaptivePrIntervalSec({
      baseIntervalSec: 15,
      consecutiveUnchangedPolls: 1,
      rateLimitRemaining: 250,
    }),
    60
  );
  assert.equal(
    computeAdaptivePrIntervalSec({
      baseIntervalSec: 15,
      consecutiveUnchangedPolls: 1,
      retryAfterSec: 75,
    }),
    75
  );

  // HTTP 429 rate-limit response emits RATE_LIMITED with retryAfterSec backoff instead of crashing
  const rateLimitedTick = await evaluatePrPollTick(
    watchArgs,
    (ghArgs) => {
      if (ghArgs[1] === "graphql") {
        return { ok: true, stdout: gqlRunningPayload, stderr: "" };
      }
      return {
        ok: false,
        stdout: "HTTP/2.0 429 Too Many Requests\r\nretry-after: 90\r\nx-ratelimit-remaining: 0\r\n\r\n{}",
        stderr: "HTTP 429",
      };
    },
    createPrWatchState()
  );
  assert.equal(rateLimitedTick.rateLimited, true);
  assert.equal(rateLimitedTick.events[0].type, "RATE_LIMITED");
  assert.equal(rateLimitedTick.nextIntervalSec, 90);

  // GraphQL RATE_LIMITED errors also emit RATE_LIMITED instead of crashing with POLL_ERROR
  const gqlRateLimitedTick = await evaluatePrPollTick(
    watchArgs,
    () => ({
      ok: true,
      stdout: JSON.stringify({
        errors: [{ type: "RATE_LIMITED", message: "API rate limit exceeded" }],
      }),
      stderr: "",
    }),
    createPrWatchState()
  );
  assert.equal(gqlRateLimitedTick.rateLimited, true);
  assert.equal(gqlRateLimitedTick.events[0].type, "RATE_LIMITED");
  assert.equal(gqlRateLimitedTick.nextIntervalSec, 60);

  // GraphQL HTTP 429 with httpMeta retryAfter: 300 (even without "rate limit" body text) preserves 300s delay
  const gql429MetaTick = await evaluatePrPollTick(
    watchArgs,
    () => ({
      ok: false,
      stdout: "{}",
      stderr: "HTTP 429",
      httpMeta: { status: 429, retryAfter: "300", rateLimitRemaining: "10" },
    }),
    createPrWatchState()
  );
  assert.equal(gql429MetaTick.rateLimited, true);
  assert.equal(gql429MetaTick.events[0].type, "RATE_LIMITED");
  assert.equal(gql429MetaTick.nextIntervalSec, 300);

  // Primary rate-limit 403 with X-RateLimit-Remaining: 0 and X-RateLimit-Reset (no Retry-After) backs off until reset
  const futureReset = Math.floor(Date.now() / 1000) + 420;
  const resetRateLimitedTick = await evaluatePrPollTick(
    watchArgs,
    (ghArgs) => {
      if (ghArgs[1] === "graphql") {
        return { ok: true, stdout: gqlRunningPayload, stderr: "" };
      }
      return {
        ok: false,
        stdout: `HTTP/2.0 403 Forbidden\r\nx-ratelimit-remaining: 0\r\nx-ratelimit-reset: ${futureReset}\r\n\r\n{"message":"API rate limit exceeded"}`,
        stderr: "HTTP 403",
      };
    },
    createPrWatchState()
  );
  assert.equal(resetRateLimitedTick.rateLimited, true);
  assert.equal(resetRateLimitedTick.events[0].type, "RATE_LIMITED");
  assert.ok(resetRateLimitedTick.nextIntervalSec >= 410);

  // Low GraphQL quota (100 remaining) is not overwritten by high REST quota (4500 remaining)
  const splitQuotaState = createPrWatchState();
  const splitQuotaTick = await evaluatePrPollTick(
    watchArgs,
    (ghArgs) => {
      if (ghArgs[1] === "graphql") {
        return {
          ok: true,
          stdout: gqlRunningPayload,
          stderr: "",
          httpMeta: { status: 200, rateLimitRemaining: "100", rateLimitReset: String(futureReset) },
        };
      }
      return {
        ok: true,
        stdout: `HTTP/2.0 200 OK\r\nx-ratelimit-remaining: 4500\r\n\r\n${JSON.stringify({
          total_count: 1,
          workflow_runs: [{ id: 1, name: "Running Copilot Code Review", status: "in_progress" }],
        })}`,
        stderr: "",
      };
    },
    splitQuotaState
  );
  assert.equal(splitQuotaTick.nextIntervalSec, 60);
  assert.equal(splitQuotaState.metrics.rateLimitRemaining, 100);

  // once-mode (state === null) still classifies REST httpMeta 429 and preserves retryAfter: 300
  const onceRest429Tick = await evaluatePrPollTick(watchArgs, (ghArgs) => {
    if (ghArgs[1] === "graphql") {
      return { ok: true, stdout: gqlRunningPayload, stderr: "" };
    }
    return {
      ok: false,
      stdout: "{}",
      stderr: "HTTP 429",
      httpMeta: { status: 429, retryAfter: "300", rateLimitRemaining: "5" },
    };
  });
  assert.equal(onceRest429Tick.rateLimited, true);
  assert.equal(onceRest429Tick.events[0].type, "RATE_LIMITED");
  assert.equal(onceRest429Tick.nextIntervalSec, 300);

  // --no-phase-events still resets consecutiveUnchangedPolls and nextIntervalSec on a phase transition
  state.consecutiveUnchangedPolls = 12;
  const noPhaseEventsTick = await evaluatePrPollTick(
    parsePrWatchArgs([
      "watch",
      "--repo",
      "jongio/skills",
      "--pr",
      "178",
      "--head",
      "head123",
      "--last-phase",
      "ci:passed|review:copilot-queued",
      "--no-phase-events",
    ]),
    execWithEtag,
    state
  );
  assert.equal(noPhaseEventsTick.events.length, 0);
  assert.equal(state.consecutiveUnchangedPolls, 0);
  assert.equal(noPhaseEventsTick.nextIntervalSec, 15);
  assert.ok(parseGhApiArgs(["api", "-i", "repos/jongio/skills/actions/runs?head_sha=abc&per_page=100"]));

  // Auto-retries COPILOT_REVIEW_ERROR up to maxCopilotRetries when watch state is provided, then emits COPILOT_REVIEW_ERROR
  const retryState = createPrWatchState();
  const retryWatchArgs = parsePrWatchArgs([
    "watch",
    "--repo",
    "jongio/skills",
    "--pr",
    "178",
    "--head",
    "head123",
    "--max-copilot-retries",
    "1",
  ]);
  const makeErrorExec = (reviewId) => (ghArgs) => {
    if (ghArgs[1] === "graphql") {
      return {
        ok: true,
        stdout: JSON.stringify({
          data: {
            repository: {
              pullRequest: {
                state: "OPEN",
                headRefOid: "head123",
                headRefName: "feat/x",
                mergeable: "MERGEABLE",
                mergeStateStatus: "CLEAN",
                reviewDecision: null,
                reviewRequests: { nodes: [] },
                reviews: {
                  nodes: [
                    {
                      databaseId: reviewId,
                      state: "COMMENTED",
                      submittedAt: "2026-10-23T12:00:00Z",
                      commit: { oid: "head123" },
                      author: { login: "copilot-pull-request-reviewer" },
                      body: "Copilot encountered an error and was unable to review this pull request.",
                    },
                  ],
                },
                reviewThreads: { nodes: [] },
                comments: { nodes: [] },
                commits: {
                  nodes: [
                    {
                      commit: {
                        statusCheckRollup: {
                          state: "SUCCESS",
                          contexts: {
                            nodes: [
                              { __typename: "CheckRun", name: "lint", status: "COMPLETED", conclusion: "SUCCESS" },
                            ],
                          },
                        },
                      },
                    },
                  ],
                },
              },
            },
          },
        }),
        stderr: "",
      };
    }
    if (
      ghArgs[0] === "api" &&
      ghArgs.some((a) => typeof a === "string" && a.startsWith("repos/jongio/skills/actions/runs"))
    ) {
      return { ok: true, stdout: JSON.stringify({ workflow_runs: [] }), stderr: "" };
    }
    return { ok: true, stdout: "{}", stderr: "" };
  };
  const retriedTick = await evaluatePrPollTick(retryWatchArgs, makeErrorExec(9901), retryState);
  assert.equal(retriedTick.events[0].type, "COPILOT_REVIEW_RETRIED");
  assert.equal(retriedTick.events[0].attempt, 1);
  assert.equal(retriedTick.events[0].reviewId, 9901);

  // Subsequent poll seeing the same reviewId before the new review request is visible stays in grace period
  const graceTick = await evaluatePrPollTick(retryWatchArgs, makeErrorExec(9901), retryState);
  assert.equal(graceTick.events.length, 0);
  assert.equal(graceTick.status.phase, "ci:passed|review:copilot-queued");

  // Once a new errored reviewId appears after retry budget is exhausted, emits terminal COPILOT_REVIEW_ERROR
  const exhaustedTick = await evaluatePrPollTick(retryWatchArgs, makeErrorExec(9902), retryState);
  assert.equal(exhaustedTick.events[0].type, "COPILOT_REVIEW_ERROR");
  assert.equal(exhaustedTick.events[0].reviewId, 9902);

  // Single-PR --prs 178:expected normalizes args.head for single-target dispatch
  const singlePinArgs = parsePrWatchArgs(["watch", "--repo", "jongio/skills", "--prs", "178:expected123"]);
  assert.equal(singlePinArgs.pr, 178);
  assert.equal(singlePinArgs.head, "expected123");

  // Multi-PR once mode disables auto-retries so one-shot inspection stays observational
  const multiOnceArgs = parsePrWatchArgs(["once", "--repo", "jongio/skills", "--prs", "178:head123,179:head123"]);
  const multiOnceTick = await evaluateMultiPrPollTick(multiOnceArgs, makeErrorExec(9903), {});
  assert.equal(multiOnceTick.events[0].type, "COPILOT_REVIEW_ERROR");

  // Multi-PR polling via --prs 178:head123,179:head123 aggregates statuses and tags events with pr number
  const multiArgs = parsePrWatchArgs([
    "watch",
    "--repo",
    "jongio/skills",
    "--prs",
    "178:head123,179:head123",
  ]);
  assert.deepEqual(multiArgs.prs, [178, 179]);
  assert.deepEqual(multiArgs.prHeads, { 178: "head123", 179: "head123" });
  const multiState = {};
  const multiExec = (ghArgs) => {
    if (ghArgs[1] === "graphql") {
      return { ok: true, stdout: gqlRunningPayload, stderr: "" };
    }
    return {
      ok: true,
      stdout: `HTTP/2.0 200 OK\r\netag: "runs-etag-multi"\r\nx-ratelimit-remaining: 4500\r\n\r\n${JSON.stringify({
        total_count: 1,
        workflow_runs: [{ id: 1, name: "Running Copilot Code Review", status: "in_progress" }],
      })}`,
      stderr: "",
    };
  };
  const multiTick = await evaluateMultiPrPollTick(multiArgs, multiExec, multiState);
  assert.deepEqual(multiTick.prs, [178, 179]);
  assert.equal(multiTick.statuses.length, 2);
  assert.equal(multiTick.statuses[0].pr, 178);
  assert.equal(multiTick.statuses[1].pr, 179);
  assert.equal(parsePrWatchArgs(["watch", "--repo", "jongio/skills", "--pr", "178"], {}).maxWaitSec, 540);
  assert.equal(
    parsePrWatchArgs(["watch", "--repo", "jongio/skills", "--pr", "178", "--max-wait-sec", "0"]).maxWaitSec,
    0
  );

  const actionReqRunsPayload = JSON.stringify({
    total_count: 1,
    workflow_runs: [
      {
        id: 40110872292,
        workflow_id: 1,
        name: "CI",
        event: "pull_request",
        head_branch: "update-marketplace",
        status: "completed",
        conclusion: "action_required",
        html_url: "https://github.com/example-org/sample-repo/actions/runs/40110872292",
      },
    ],
  });
  const makeActionReqPrPayload = ({
    reviewRequests = [],
    reviews = [],
    reviewThreads = [],
    contexts = [{ __typename: "CheckRun", name: "CI", status: "COMPLETED", conclusion: "ACTION_REQUIRED" }],
  }) =>
    JSON.stringify({
      data: {
        repository: {
          pullRequest: {
            state: "OPEN",
            headRefOid: "head123",
            mergeable: "MERGEABLE",
            mergeStateStatus: "BLOCKED",
            reviewDecision: null,
            reviewRequests: { nodes: reviewRequests },
            reviews: { nodes: reviews },
            reviewThreads: { nodes: reviewThreads },
            comments: { nodes: [] },
            commits: {
              nodes: [{ commit: { statusCheckRollup: { state: "FAILURE", contexts: { nodes: contexts } } } }],
            },
          },
        },
      },
    });

  // (a) action_required-only runs + pending Copilot review keeps polling instead of short-circuiting
  const actionReqPendingCopilotTick = await evaluatePrPollTick(watchArgs, (ghArgs) => {
    if (ghArgs[1] === "graphql") {
      return {
        ok: true,
        stdout: makeActionReqPrPayload({
          reviewRequests: [{ requestedReviewer: { __typename: "Bot", login: "copilot-pull-request-reviewer" } }],
        }),
        stderr: "",
      };
    }
    return { ok: true, stdout: actionReqRunsPayload, stderr: "" };
  });
  assert.equal(actionReqPendingCopilotTick.events.length, 0);
  assert.equal(actionReqPendingCopilotTick.status.phase, "ci:action-required|review:copilot-queued");
  assert.equal(actionReqPendingCopilotTick.status.actionRequiredRuns.length, 1);
  assert.equal(actionReqPendingCopilotTick.status.actionRequiredRuns[0].runId, 40110872292);

  // (b) action_required-only runs + unresolved Copilot review threads emits FEEDBACK_ACTION_NEEDED
  const actionReqFeedbackTick = await evaluatePrPollTick(watchArgs, (ghArgs) => {
    if (ghArgs[1] === "graphql") {
      return {
        ok: true,
        stdout: makeActionReqPrPayload({
          reviews: [
            {
              databaseId: 501,
              state: "COMMENTED",
              submittedAt: "2026-12-17T10:00:00Z",
              author: { login: "copilot-pull-request-reviewer" },
              commit: { oid: "head123" },
              body: "Copilot reviewed 1 file.",
            },
          ],
          reviewThreads: [
            {
              id: "PRRT_action_req_1",
              isResolved: false,
              isOutdated: false,
              path: "src/index.mjs",
              line: 42,
              comments: {
                nodes: [
                  {
                    databaseId: 601,
                    author: { __typename: "Bot", login: "copilot-pull-request-reviewer" },
                    body: "Handle empty input before parsing.",
                  },
                ],
              },
            },
          ],
        }),
        stderr: "",
      };
    }
    return { ok: true, stdout: actionReqRunsPayload, stderr: "" };
  });
  assert.equal(actionReqFeedbackTick.events[0].type, "FEEDBACK_ACTION_NEEDED");
  assert.equal(actionReqFeedbackTick.events[0].unresolvedThreads.length, 1);
  assert.equal(actionReqFeedbackTick.events[0].actionRequiredRuns.length, 1);
  assert.equal(actionReqFeedbackTick.events[0].actionRequiredRuns[0].runId, 40110872292);

  // (c) action_required-only runs + completed clean Copilot review emits ACTION_REQUIRED yield signal
  const actionReqCleanTick = await evaluatePrPollTick(watchArgs, (ghArgs) => {
    if (ghArgs[1] === "graphql") {
      return {
        ok: true,
        stdout: makeActionReqPrPayload({
          reviews: [
            {
              databaseId: 502,
              state: "COMMENTED",
              submittedAt: "2026-12-17T10:05:00Z",
              author: { login: "copilot-pull-request-reviewer" },
              commit: { oid: "head123" },
              body: "",
            },
          ],
        }),
        stderr: "",
      };
    }
    return { ok: true, stdout: actionReqRunsPayload, stderr: "" };
  });
  assert.equal(actionReqCleanTick.events[0].type, "ACTION_REQUIRED");
  assert.equal(actionReqCleanTick.events[0].actionRequiredOnly, true);
  assert.equal(actionReqCleanTick.events[0].copilotReviewComplete, true);
  assert.equal(actionReqCleanTick.events[0].actionRequiredRuns.length, 1);
  assert.equal(actionReqCleanTick.events[0].actionRequiredRuns[0].runId, 40110872292);
  assert.match(actionReqCleanTick.events[0].remediation, /actions\/runs\/40110872292\/approve/);
  assert.match(actionReqCleanTick.events[0].remediation, /^Approve and rerun action_required workflow runs/);
  assert.match(actionReqCleanTick.events[0].remediation, /yield for external maintainer workflow approval/);

  // (c2) action_required-only runs + still-running check + clean Copilot review keeps polling (ci:running)
  const actionReqWithRunningCheckTick = await evaluatePrPollTick(watchArgs, (ghArgs) => {
    if (ghArgs[1] === "graphql") {
      return {
        ok: true,
        stdout: makeActionReqPrPayload({
          reviews: [
            {
              databaseId: 503,
              state: "COMMENTED",
              submittedAt: "2026-12-17T10:06:00Z",
              author: { login: "copilot-pull-request-reviewer" },
              commit: { oid: "head123" },
              body: "",
            },
          ],
          contexts: [
            { __typename: "CheckRun", name: "CI", status: "COMPLETED", conclusion: "ACTION_REQUIRED" },
            { __typename: "CheckRun", name: "cla", status: "IN_PROGRESS", conclusion: null },
          ],
        }),
        stderr: "",
      };
    }
    return { ok: true, stdout: actionReqRunsPayload, stderr: "" };
  });
  assert.equal(actionReqWithRunningCheckTick.events.length, 0);
  assert.equal(actionReqWithRunningCheckTick.status.phase, "ci:running|review:copilot-done");

  // When both action_required and genuine failures coexist, CI_FAILED fires immediately with both instructions
  const mixedActionReqTick = await evaluatePrPollTick(watchArgs, (ghArgs) => {
    if (ghArgs[1] === "graphql") {
      return { ok: true, stdout: gqlRunningPayload, stderr: "" };
    }
    return {
      ok: true,
      stdout: JSON.stringify({
        total_count: 2,
        workflow_runs: [
          {
            id: 40110872292,
            workflow_id: 1,
            name: "CI",
            event: "pull_request",
            head_branch: "update-marketplace",
            status: "completed",
            conclusion: "action_required",
            html_url: "https://github.com/example-org/sample-repo/actions/runs/40110872292",
          },
          {
            id: 40110872293,
            workflow_id: 2,
            name: "Lint",
            event: "pull_request",
            head_branch: "update-marketplace",
            status: "completed",
            conclusion: "failure",
            html_url: "https://github.com/example-org/sample-repo/actions/runs/40110872293",
          },
        ],
      }),
      stderr: "",
    };
  });
  assert.equal(mixedActionReqTick.events[0].type, "CI_FAILED");
  assert.match(mixedActionReqTick.events[0].remediation, /also inspect the other failed job logs/);

  assert.equal(
    shouldEmitPrWatchStatus({
      polls: 1,
      eventsCount: 0,
      summaryChanged: false,
      nowMs: 1000,
      lastEmitMs: 0,
    }),
    true
  );
  assert.equal(
    shouldEmitPrWatchStatus({
      polls: 2,
      eventsCount: 0,
      summaryChanged: false,
      nowMs: 16_000,
      lastEmitMs: 1000,
    }),
    false
  );
  assert.equal(
    shouldEmitPrWatchStatus({
      polls: 5,
      eventsCount: 0,
      summaryChanged: false,
      nowMs: 62_000,
      lastEmitMs: 1000,
    }),
    true
  );
});

test("requestCopilotReview backs off across transient post-push truncation and clears stale truncation errors", async () => {
  const prGraphql = {
    ok: true,
    stdout: JSON.stringify({
      data: {
        repository: {
          pullRequest: {
            state: "OPEN",
            headRefOid: "head_new",
            headRefName: "feat/x",
            reviewRequests: { nodes: [] },
          },
        },
      },
    }),
    stderr: "",
  };

  // 1. Recovers when GitHub Actions total_count drifts for 3 passes before stabilizing on passes 4 and 5
  let queuedPage1Calls = 0;
  const sleptMs = [];
  const recovered = await requestCopilotReview(
    {
      repo: "jongio/skills",
      pr: 308,
      head: "head_new",
      expectCopilot: true,
      sleepMs: async (ms) => { sleptMs.push(ms); },
    },
    (ghArgs) => {
      if (ghArgs[1] === "graphql") return prGraphql;
      if (ghArgs[1] === "repos/jongio/skills/actions/runs?status=queued&per_page=100") {
        queuedPage1Calls += 1;
        if (queuedPage1Calls <= 3) {
          return {
            ok: true,
            stdout: JSON.stringify({
              total_count: 2,
              workflow_runs: [{ id: 9501, name: "Skill Lint", status: "queued" }],
            }),
            stderr: "",
          };
        }
        return {
          ok: true,
          stdout: JSON.stringify({
            total_count: 1,
            workflow_runs: [{ id: 9501, name: "Skill Lint", status: "queued" }],
          }),
          stderr: "",
        };
      }
      if (ghArgs[1] === "repos/jongio/skills/actions/runs?status=queued&per_page=100&page=2") {
        return { ok: true, stdout: JSON.stringify({ total_count: 2, workflow_runs: [] }), stderr: "" };
      }
      if (ghArgs[0] === "api" && ghArgs[1]?.startsWith("repos/jongio/skills/actions/runs?status=")) {
        return { ok: true, stdout: JSON.stringify({ total_count: 0, workflow_runs: [] }), stderr: "" };
      }
      return { ok: true, stdout: "{}", stderr: "" };
    }
  );
  assert.equal(recovered.ok, true);
  assert.equal(recovered.status, "requested");
  assert.deepEqual(sleptMs, [1000, 2000, 3000]);

  // 2. A clean-but-changing pass clears an earlier truncation error so it reports inventory_unstable
  let passCalls = 0;
  const unstable = await requestCopilotReview(
    {
      repo: "jongio/skills",
      pr: 308,
      head: "head_new",
      expectCopilot: true,
      maxInventoryPasses: 3,
      retryDelayMs: 0,
    },
    (ghArgs) => {
      if (ghArgs[1] === "graphql") return prGraphql;
      if (ghArgs[1] === "repos/jongio/skills/actions/runs?status=in_progress&per_page=100") {
        passCalls += 1;
        if (passCalls === 1) {
          return {
            ok: true,
            stdout: JSON.stringify({
              total_count: 2,
              workflow_runs: [{ id: 9601, name: "Copilot Code Review", status: "in_progress", pull_requests: [{ number: 308 }], head_sha: "old_a" }],
            }),
            stderr: "",
          };
        }
        return {
          ok: true,
          stdout: JSON.stringify({
            total_count: 1,
            workflow_runs: [{ id: 9600 + passCalls, name: "Copilot Code Review", status: "in_progress", pull_requests: [{ number: 308 }], head_sha: `old_${passCalls}` }],
          }),
          stderr: "",
        };
      }
      if (ghArgs[1] === "repos/jongio/skills/actions/runs?status=in_progress&per_page=100&page=2") {
        return { ok: true, stdout: JSON.stringify({ total_count: 2, workflow_runs: [] }), stderr: "" };
      }
      if (ghArgs[0] === "api" && ghArgs[1]?.startsWith("repos/jongio/skills/actions/runs?status=")) {
        return { ok: true, stdout: JSON.stringify({ total_count: 0, workflow_runs: [] }), stderr: "" };
      }
      return { ok: true, stdout: "{}", stderr: "" };
    }
  );
  assert.equal(unstable.ok, false);
  assert.equal(unstable.status, "inventory_unstable");
});

test("evaluatePrPollTick emits AUTO_MERGE_ENABLED when GitHub auto-merge is active and surfaces autoMergeEnabled in status", async () => {
  const watchArgs = parsePrWatchArgs([
    "watch",
    "--repo",
    "jongio/skills",
    "--pr",
    "308",
    "--head",
    "head_auto",
  ]);
  const makePrPayload = (autoMergeRequest) => JSON.stringify({
    data: {
      repository: {
        pullRequest: {
          state: "OPEN",
          headRefOid: "head_auto",
          mergeable: "MERGEABLE",
          mergeStateStatus: "CLEAN",
          reviewDecision: null,
          autoMergeRequest,
          reviewRequests: {
            nodes: [{ requestedReviewer: { __typename: "Bot", login: "copilot-pull-request-reviewer" } }],
          },
          reviews: { nodes: [] },
          reviewThreads: { nodes: [] },
          comments: { nodes: [] },
          commits: {
            nodes: [{
              commit: {
                statusCheckRollup: {
                  state: "PENDING",
                  contexts: {
                    pageInfo: { hasNextPage: false },
                    nodes: [{ __typename: "CheckRun", name: "lint", status: "IN_PROGRESS", conclusion: null, detailsUrl: "" }],
                  },
                },
              },
            }],
          },
        },
      },
    },
  });

  const enabledTick = await evaluatePrPollTick(watchArgs, (ghArgs) => {
    if (ghArgs[1] === "graphql") {
      return { ok: true, stdout: makePrPayload({ enabledAt: "2026-12-01T22:00:00Z" }), stderr: "" };
    }
    return { ok: true, stdout: JSON.stringify({ total_count: 0, workflow_runs: [] }), stderr: "" };
  });
  assert.equal(enabledTick.events.length, 1);
  assert.equal(enabledTick.events[0].type, "AUTO_MERGE_ENABLED");
  assert.equal(enabledTick.events[0].headRefOid, "head_auto");
  assert.equal(enabledTick.events[0].enabledAt, "2026-12-01T22:00:00Z");
  assert.equal(enabledTick.status.autoMergeEnabled, true);
  assert.equal(enabledTick.status.headRefOid, "head_auto");
  assert.equal(enabledTick.status.phase, "blocked:auto-merge-enabled");
  assert.equal(enabledTick.status.totalChecksCount, undefined);
  assert.equal(enabledTick.status.passedChecksCount, undefined);

  const disabledTick = await evaluatePrPollTick(watchArgs, (ghArgs) => {
    if (ghArgs[1] === "graphql") {
      return { ok: true, stdout: makePrPayload(null), stderr: "" };
    }
    return { ok: true, stdout: JSON.stringify({ total_count: 0, workflow_runs: [] }), stderr: "" };
  });
  assert.equal(disabledTick.events.length, 0);
  assert.equal(disabledTick.status.autoMergeEnabled, false);

  // Transitioning from disabled -> enabled updates persisted lastStatus in multi-PR and single-PR watch state
  const multiState = {};
  const multiArgs = parsePrWatchArgs([
    "watch",
    "--repo",
    "jongio/skills",
    "--prs",
    "308",
    "--head",
    "head_auto",
  ]);
  const multiPoll1 = await evaluateMultiPrPollTick(multiArgs, (ghArgs) => {
    if (ghArgs[1] === "graphql") return { ok: true, stdout: makePrPayload(null), stderr: "" };
    return { ok: true, stdout: JSON.stringify({ total_count: 0, workflow_runs: [] }), stderr: "" };
  }, multiState);
  assert.equal(multiPoll1.statuses[0].autoMergeEnabled, false);
  assert.equal(multiState[308].lastStatus.autoMergeEnabled, false);

  const multiPoll2 = await evaluateMultiPrPollTick(multiArgs, (ghArgs) => {
    if (ghArgs[1] === "graphql") {
      return { ok: true, stdout: makePrPayload({ enabledAt: "2026-12-01T22:05:00Z" }), stderr: "" };
    }
    return { ok: true, stdout: JSON.stringify({ total_count: 0, workflow_runs: [] }), stderr: "" };
  }, multiState);
  assert.equal(multiPoll2.events[0].type, "AUTO_MERGE_ENABLED");
  assert.equal(multiPoll2.statuses[0].autoMergeEnabled, true);
  assert.equal(multiState[308].lastStatus.autoMergeEnabled, true);
  assert.equal(multiState[308].lastStatus.totalChecksCount, undefined);

  // Single-PR watch loop (runCli) also persists autoMergeEnabled: true after a prior autoMergeEnabled: false tick
  const { mkdtempSync, readdirSync, readFileSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { runCli } = await import("../scripts/pr-watch-daemon.mjs");
  const stateDir = mkdtempSync(join(tmpdir(), "pr-automerge-state-"));
  let cliGqlCalls = 0;
  const origLog = console.log;
  console.log = () => {};
  try {
    await runCli(
      ["watch", "--repo", "jongio/skills", "--pr", "308", "--head", "head_auto", "--interval", "1", "--max-wait-sec", "0"],
      {
        stateDir,
        sleep: async () => {},
        execFn: fixtureRequest((ghArgs) => {
          if (ghArgs[1] === "graphql") {
            cliGqlCalls += 1;
            const am = cliGqlCalls === 1 ? null : { enabledAt: "2026-12-01T22:06:00Z" };
            return { ok: true, stdout: makePrPayload(am), stderr: "" };
          }
          return { ok: true, stdout: JSON.stringify({ total_count: 0, workflow_runs: [] }), stderr: "" };
        }),
      }
    );
    const sessionFile = readdirSync(stateDir).find((f) => f.endsWith(".json"));
    assert.ok(sessionFile, "expected persisted session file");
    const saved = JSON.parse(readFileSync(join(stateDir, sessionFile), "utf8"));
    assert.equal(saved.entries["308"].lastStatus.autoMergeEnabled, true);
    assert.equal(saved.entries["308"].lastStatus.phase, "blocked:auto-merge-enabled");
    assert.equal(saved.entries["308"].lastStatus.totalChecksCount, undefined);
    assert.equal(saved.entries["308"].watchState.nextPollAtMs, null);
  } finally {
    console.log = origLog;
    rmSync(stateDir, { recursive: true, force: true });
  }
});

test("evaluatePrPollTick ignores superseded CANCELLED check runs while failing on standalone cancellations", async () => {
  const watchArgs = parsePrWatchArgs([
    "watch",
    "--repo",
    "jongio/skills",
    "--pr",
    "313",
    "--head",
    "head_cancel",
  ]);
  const makePrPayload = (contexts) => JSON.stringify({
    data: {
      repository: {
        pullRequest: {
          state: "OPEN",
          headRefOid: "head_cancel",
          mergeable: "MERGEABLE",
          mergeStateStatus: "CLEAN",
          reviewDecision: null,
          autoMergeRequest: null,
          reviewRequests: { nodes: [] },
          reviews: {
            nodes: [{
              databaseId: 700,
              state: "COMMENTED",
              submittedAt: "2026-12-02T07:00:00Z",
              commit: { oid: "head_cancel" },
              author: { login: "copilot-pull-request-reviewer" },
              body: "### 🔵 Looks good\n\n**No open issues** 🎉",
            }],
          },
          reviewThreads: { nodes: [] },
          comments: { nodes: [] },
          commits: {
            nodes: [{
              commit: {
                statusCheckRollup: {
                  state: "PENDING",
                  contexts: { pageInfo: { hasNextPage: false }, nodes: contexts },
                },
              },
            }],
          },
        },
      },
    },
  });

  // 1. Superseded CANCELLED check from run 1001 while run 1002 is in_progress stays ci:running (not CI_FAILED)
  const supersededInProgress = await evaluatePrPollTick(watchArgs, (ghArgs) => {
    if (ghArgs[1] === "graphql") {
      return {
        ok: true,
        stdout: makePrPayload([
          { __typename: "CheckRun", name: "Report design principles", status: "COMPLETED", conclusion: "CANCELLED", detailsUrl: "https://github.com/jongio/skills/actions/runs/1001/job/11" },
          { __typename: "CheckRun", name: "Report design principles", status: "IN_PROGRESS", conclusion: null, detailsUrl: "https://github.com/jongio/skills/actions/runs/1002/job/12" },
        ]),
        stderr: "",
      };
    }
    return {
      ok: true,
      stdout: JSON.stringify({
        total_count: 2,
        workflow_runs: [
          { id: 1001, workflow_id: 99, name: "Design principles", event: "pull_request", head_branch: "feat", status: "completed", conclusion: "cancelled", html_url: "https://github.com/jongio/skills/actions/runs/1001" },
          { id: 1002, workflow_id: 99, name: "Design principles", event: "pull_request", head_branch: "feat", status: "in_progress", conclusion: null, html_url: "https://github.com/jongio/skills/actions/runs/1002" },
        ],
      }),
      stderr: "",
    };
  });
  assert.equal(supersededInProgress.events.length, 0);
  assert.match(supersededInProgress.status.phase, /^ci:running/);

  // 2. Superseded CANCELLED check from run 1001 after run 1002 succeeds reaches PR_READY_TO_MERGE
  const supersededPassed = await evaluatePrPollTick(watchArgs, (ghArgs) => {
    if (ghArgs[1] === "graphql") {
      return {
        ok: true,
        stdout: makePrPayload([
          { __typename: "CheckRun", name: "Report design principles", status: "COMPLETED", conclusion: "CANCELLED", detailsUrl: "https://github.com/jongio/skills/actions/runs/1001/job/11" },
          { __typename: "CheckRun", name: "Report design principles", status: "COMPLETED", conclusion: "SUCCESS", detailsUrl: "https://github.com/jongio/skills/actions/runs/1002/job/12" },
        ]),
        stderr: "",
      };
    }
    return {
      ok: true,
      stdout: JSON.stringify({
        total_count: 2,
        workflow_runs: [
          { id: 1001, workflow_id: 99, name: "Design principles", event: "pull_request", head_branch: "feat", status: "completed", conclusion: "cancelled", html_url: "https://github.com/jongio/skills/actions/runs/1001" },
          { id: 1002, workflow_id: 99, name: "Design principles", event: "pull_request", head_branch: "feat", status: "completed", conclusion: "success", html_url: "https://github.com/jongio/skills/actions/runs/1002" },
        ],
      }),
      stderr: "",
    };
  });
  assert.equal(supersededPassed.events[0].type, "PR_READY_TO_MERGE");

  // 3. Standalone CANCELLED check with no newer run still emits CI_FAILED
  const standaloneCancelled = await evaluatePrPollTick(watchArgs, (ghArgs) => {
    if (ghArgs[1] === "graphql") {
      return {
        ok: true,
        stdout: makePrPayload([
          { __typename: "CheckRun", name: "Report design principles", status: "COMPLETED", conclusion: "CANCELLED", detailsUrl: "https://github.com/jongio/skills/actions/runs/1001/job/11" },
        ]),
        stderr: "",
      };
    }
    return {
      ok: true,
      stdout: JSON.stringify({
        total_count: 1,
        workflow_runs: [
          { id: 1001, workflow_id: 99, name: "Design principles", event: "pull_request", head_branch: "feat", status: "completed", conclusion: "cancelled", html_url: "https://github.com/jongio/skills/actions/runs/1001" },
        ],
      }),
      stderr: "",
    };
  });
  assert.equal(standaloneCancelled.events[0].type, "CI_FAILED");
  assert.equal(standaloneCancelled.events[0].failedChecks[0].conclusion, "CANCELLED");

  // 4. External/unrelated successful check with the same name must NOT hide a standalone cancellation
  const externalSameNameCancelled = await evaluatePrPollTick(watchArgs, (ghArgs) => {
    if (ghArgs[1] === "graphql") {
      return {
        ok: true,
        stdout: makePrPayload([
          { __typename: "CheckRun", name: "build", status: "COMPLETED", conclusion: "CANCELLED", detailsUrl: "https://ci.example.com/builds/1" },
          { __typename: "CheckRun", name: "build", status: "COMPLETED", conclusion: "SUCCESS", detailsUrl: "https://ci.example.com/builds/2" },
        ]),
        stderr: "",
      };
    }
    return {
      ok: true,
      stdout: JSON.stringify({ total_count: 0, workflow_runs: [] }),
      stderr: "",
    };
  });
  assert.equal(externalSameNameCancelled.events[0].type, "CI_FAILED");
  assert.equal(externalSameNameCancelled.events[0].failedChecks[0].conclusion, "CANCELLED");

  // 5. Newer completed run that omits the cancelled job must NOT suppress the older check or report PR_READY_TO_MERGE
  const omittedReplacement = await evaluatePrPollTick(watchArgs, (ghArgs) => {
    if (ghArgs[1] === "graphql") {
      return {
        ok: true,
        stdout: makePrPayload([
          { __typename: "CheckRun", name: "Report design principles", status: "COMPLETED", conclusion: "CANCELLED", detailsUrl: "https://github.com/jongio/skills/actions/runs/1001/job/11" },
        ]),
        stderr: "",
      };
    }
    return {
      ok: true,
      stdout: JSON.stringify({
        total_count: 2,
        workflow_runs: [
          { id: 1001, workflow_id: 99, name: "Design principles", event: "pull_request", head_branch: "feat", status: "completed", conclusion: "cancelled", html_url: "https://github.com/jongio/skills/actions/runs/1001" },
          { id: 1002, workflow_id: 99, name: "Design principles", event: "pull_request", head_branch: "feat", status: "completed", conclusion: "success", html_url: "https://github.com/jongio/skills/actions/runs/1002" },
        ],
      }),
      stderr: "",
    };
  });
  assert.equal(omittedReplacement.events[0].type, "CI_FAILED");
  assert.equal(omittedReplacement.events[0].failedChecks[0].conclusion, "CANCELLED");

  // 6. Lower-ID rerun that is pending or failed after a higher-ID run succeeded must NOT be suppressed
  const lowerIdPendingRerun = await evaluatePrPollTick(watchArgs, (ghArgs) => {
    if (ghArgs[1] === "graphql") {
      return {
        ok: true,
        stdout: makePrPayload([
          { __typename: "CheckRun", name: "Report design principles", status: "IN_PROGRESS", conclusion: null, detailsUrl: "https://github.com/jongio/skills/actions/runs/1001/job/11" },
          { __typename: "CheckRun", name: "Report design principles", status: "COMPLETED", conclusion: "SUCCESS", detailsUrl: "https://github.com/jongio/skills/actions/runs/1002/job/12" },
        ]),
        stderr: "",
      };
    }
    return {
      ok: true,
      stdout: JSON.stringify({
        total_count: 2,
        workflow_runs: [
          { id: 1001, workflow_id: 99, name: "Design principles", event: "pull_request", head_branch: "feat", status: "in_progress", conclusion: null, html_url: "https://github.com/jongio/skills/actions/runs/1001" },
          { id: 1002, workflow_id: 99, name: "Design principles", event: "pull_request", head_branch: "feat", status: "completed", conclusion: "success", html_url: "https://github.com/jongio/skills/actions/runs/1002" },
        ],
      }),
      stderr: "",
    };
  });
  assert.equal(lowerIdPendingRerun.events.length, 0);
  assert.equal(lowerIdPendingRerun.status.pendingChecksCount, 1);
  assert.ok(lowerIdPendingRerun.status.activeWorkflowRuns.includes("Design principles"));

  const lowerIdFailedRerun = await evaluatePrPollTick(watchArgs, (ghArgs) => {
    if (ghArgs[1] === "graphql") {
      return {
        ok: true,
        stdout: makePrPayload([
          { __typename: "CheckRun", name: "Report design principles", status: "COMPLETED", conclusion: "FAILURE", detailsUrl: "https://github.com/jongio/skills/actions/runs/1001/job/11" },
          { __typename: "CheckRun", name: "Report design principles", status: "COMPLETED", conclusion: "SUCCESS", detailsUrl: "https://github.com/jongio/skills/actions/runs/1002/job/12" },
        ]),
        stderr: "",
      };
    }
    return {
      ok: true,
      stdout: JSON.stringify({
        total_count: 2,
        workflow_runs: [
          { id: 1001, workflow_id: 99, name: "Design principles", event: "pull_request", head_branch: "feat", status: "completed", conclusion: "failure", html_url: "https://github.com/jongio/skills/actions/runs/1001" },
          { id: 1002, workflow_id: 99, name: "Design principles", event: "pull_request", head_branch: "feat", status: "completed", conclusion: "success", html_url: "https://github.com/jongio/skills/actions/runs/1002" },
        ],
      }),
      stderr: "",
    };
  });
  assert.equal(lowerIdFailedRerun.events[0].type, "CI_FAILED");
  assert.equal(lowerIdFailedRerun.events[0].failedChecks[0].conclusion, "FAILURE");
});

test("requestCopilotReview falls back to branch + head_sha queries when repo-wide status=queued returns 0/N", async () => {
  const prGraphql = {
    ok: true,
    stdout: JSON.stringify({
      data: {
        repository: {
          pullRequest: {
            state: "OPEN",
            headRefOid: "head_branch_fallback",
            headRefName: "feat/branch-fallback",
            reviewRequests: { nodes: [] },
          },
        },
      },
    }),
    stderr: "",
  };

  const recovered = await requestCopilotReview(
    {
      repo: "jongio/skills",
      pr: 313,
      head: "head_branch_fallback",
      expectCopilot: true,
      sleepMs: async () => {},
    },
    (ghArgs) => {
      if (ghArgs[1] === "graphql") return prGraphql;
      if (ghArgs[1] === "repos/jongio/skills/actions/runs?status=queued&per_page=100") {
        return { ok: true, stdout: JSON.stringify({ total_count: 1, workflow_runs: [] }), stderr: "" };
      }
      if (ghArgs[1] === "repos/jongio/skills/actions/runs?branch=feat%2Fbranch-fallback&status=queued&per_page=100") {
        return { ok: true, stdout: JSON.stringify({ total_count: 0, workflow_runs: [] }), stderr: "" };
      }
      if (ghArgs[1] === "repos/jongio/skills/actions/runs?head_sha=head_branch_fallback&status=queued&per_page=100") {
        return { ok: true, stdout: JSON.stringify({ total_count: 0, workflow_runs: [] }), stderr: "" };
      }
      if (ghArgs[0] === "api" && ghArgs[1]?.startsWith("repos/jongio/skills/actions/runs?status=")) {
        return { ok: true, stdout: JSON.stringify({ total_count: 0, workflow_runs: [] }), stderr: "" };
      }
      return { ok: true, stdout: "{}", stderr: "" };
    }
  );
  assert.equal(recovered.ok, true);
  assert.equal(recovered.status, "requested");

  // Off-branch active Copilot run associated with the PR on head_sha is detected via the head_sha fallback query
  const offBranchActive = await requestCopilotReview(
    {
      repo: "jongio/skills",
      pr: 313,
      head: "head_branch_fallback",
      expectCopilot: true,
      sleepMs: async () => {},
    },
    (ghArgs) => {
      if (ghArgs[1] === "graphql") return prGraphql;
      if (ghArgs[1] === "repos/jongio/skills/actions/runs?status=queued&per_page=100") {
        return { ok: true, stdout: JSON.stringify({ total_count: 1, workflow_runs: [] }), stderr: "" };
      }
      if (ghArgs[1] === "repos/jongio/skills/actions/runs?branch=feat%2Fbranch-fallback&status=queued&per_page=100") {
        return { ok: true, stdout: JSON.stringify({ total_count: 0, workflow_runs: [] }), stderr: "" };
      }
      if (ghArgs[1] === "repos/jongio/skills/actions/runs?head_sha=head_branch_fallback&status=queued&per_page=100") {
        return {
          ok: true,
          stdout: JSON.stringify({
            total_count: 1,
            workflow_runs: [{
              id: 9801,
              name: "Running Copilot Code Review",
              status: "queued",
              head_branch: "",
              head_sha: "head_branch_fallback",
              pull_requests: [{ number: 313 }],
            }],
          }),
          stderr: "",
        };
      }
      if (ghArgs[0] === "api" && ghArgs[1]?.startsWith("repos/jongio/skills/actions/runs?status=")) {
        return { ok: true, stdout: JSON.stringify({ total_count: 0, workflow_runs: [] }), stderr: "" };
      }
      return { ok: true, stdout: "{}", stderr: "" };
    }
  );
  assert.equal(offBranchActive.ok, true);
  assert.equal(offBranchActive.status, "already_running");
  assert.equal(offBranchActive.activeRunId, 9801);

  // If either scoped fallback is truncated, still fail closed with collection_truncated
  const stillTruncated = await requestCopilotReview(
    {
      repo: "jongio/skills",
      pr: 313,
      head: "head_branch_fallback",
      expectCopilot: true,
      maxInventoryPasses: 2,
      sleepMs: async () => {},
    },
    (ghArgs) => {
      if (ghArgs[1] === "graphql") return prGraphql;
      if (ghArgs[1]?.includes("status=queued")) {
        return { ok: true, stdout: JSON.stringify({ total_count: 1, workflow_runs: [] }), stderr: "" };
      }
      if (ghArgs[0] === "api" && ghArgs[1]?.startsWith("repos/jongio/skills/actions/runs?status=")) {
        return { ok: true, stdout: JSON.stringify({ total_count: 0, workflow_runs: [] }), stderr: "" };
      }
      return { ok: true, stdout: "{}", stderr: "" };
    }
  );
  assert.equal(stillTruncated.ok, false);
  assert.equal(stillTruncated.status, "collection_truncated");
});

test("evaluatePrPollTick blocks readiness and surfaces pending human reviewers despite stale APPROVED and finished Copilot", async () => {
  const head = "c".repeat(40);
  const olderHead = "d".repeat(40);
  const makePollExec = ({
    reviewRequestsNodes = [],
    reviewRequestsHasNextPage = false,
    extraReviews = [],
  } = {}) => (ghArgs) => {
    if (ghArgs[1] === "graphql") {
      return {
        ok: true,
        stdout: JSON.stringify({
          data: {
            repository: {
              pullRequest: {
                state: "OPEN",
                headRefOid: head,
                mergeable: "MERGEABLE",
                mergeStateStatus: "CLEAN",
                reviewDecision: "APPROVED",
                autoMergeRequest: null,
                reviewRequests: {
                  pageInfo: { hasNextPage: reviewRequestsHasNextPage },
                  nodes: reviewRequestsNodes,
                },
                reviews: {
                  pageInfo: { hasPreviousPage: false },
                  nodes: [
                    {
                      databaseId: 801,
                      state: "APPROVED",
                      submittedAt: "2026-12-01T10:00:00Z",
                      commit: { oid: olderHead },
                      author: { login: "Alice" },
                      body: "LGTM on earlier commit",
                    },
                    {
                      databaseId: 802,
                      state: "COMMENTED",
                      submittedAt: "2026-12-02T10:00:00Z",
                      commit: { oid: head },
                      author: { login: "copilot-pull-request-reviewer" },
                      body: "### 🟢 Approval recommended\n\n**No open issues**",
                    },
                    ...extraReviews,
                  ],
                },
                reviewThreads: { pageInfo: { hasNextPage: false }, nodes: [] },
                comments: { pageInfo: { hasPreviousPage: false }, nodes: [] },
                commits: {
                  nodes: [{
                    commit: {
                      statusCheckRollup: {
                        state: "SUCCESS",
                        contexts: {
                          pageInfo: { hasNextPage: false },
                          nodes: [
                            { __typename: "CheckRun", name: "ci", status: "COMPLETED", conclusion: "SUCCESS" },
                          ],
                        },
                      },
                    },
                  }],
                },
              },
            },
          },
        }),
        stderr: "",
      };
    }
    return { ok: true, stdout: JSON.stringify({ total_count: 0, workflow_runs: [] }), stderr: "" };
  };

  // 1. Stale APPROVED on olderHead + Alice pending in reviewRequests + expected-reviewers alice
  // while CI is green and Copilot finished on head: must NOT emit PR_READY_TO_MERGE, must deduplicate
  // Alice/alice, and must report review:waiting (not review:copilot-done) and emit PHASE_CHANGED.
  const argsWithExpected = parsePrWatchArgs([
    "watch",
    "--repo",
    "example-org/sample-repo",
    "--pr",
    "42",
    "--head",
    head,
    "--expected-reviewers",
    "alice",
    "--last-phase",
    "ci:passed|review:copilot-reviewing",
  ]);
  const pendingWithExpected = await evaluatePrPollTick(
    argsWithExpected,
    makePollExec({
      reviewRequestsNodes: [{ requestedReviewer: { __typename: "User", login: "Alice" } }],
    })
  );
  assert.equal(pendingWithExpected.events.some((e) => e.type === "PR_READY_TO_MERGE"), false);
  assert.equal(pendingWithExpected.events[0]?.type, "PHASE_CHANGED");
  assert.equal(pendingWithExpected.status.phase, "ci:passed|review:waiting");
  assert.equal(
    pendingWithExpected.status.summary,
    "CI passed (1/1) | Copilot review completed; waiting for reviewers (Alice)"
  );
  assert.deepEqual(pendingWithExpected.status.pendingReviewers, ["Alice"]);

  // 2. Even without --expected-reviewers, Alice still pending in reviewRequests blocks PR_READY_TO_MERGE
  const argsWithoutExpected = parsePrWatchArgs([
    "watch",
    "--repo",
    "example-org/sample-repo",
    "--pr",
    "42",
    "--head",
    head,
  ]);
  const pendingRequestOnly = await evaluatePrPollTick(
    argsWithoutExpected,
    makePollExec({
      reviewRequestsNodes: [{ requestedReviewer: { __typename: "User", login: "Alice" } }],
    })
  );
  assert.equal(pendingRequestOnly.events.length, 0);
  assert.equal(pendingRequestOnly.status.phase, "ci:passed|review:waiting");
  assert.deepEqual(pendingRequestOnly.status.pendingReviewers, ["Alice"]);

  // 3. Even if reviewRequests is empty, --expected-reviewers alice with only a stale olderHead review blocks readiness
  const staleExpectedOnly = await evaluatePrPollTick(
    parsePrWatchArgs([
      "watch",
      "--repo",
      "example-org/sample-repo",
      "--pr",
      "42",
      "--head",
      head,
      "--expected-reviewers",
      "alice",
    ]),
    makePollExec({ reviewRequestsNodes: [] })
  );
  assert.equal(staleExpectedOnly.events.length, 0);
  assert.equal(staleExpectedOnly.status.phase, "ci:passed|review:waiting");
  assert.match(staleExpectedOnly.status.summary, /waiting for reviewers \(alice\)/);
  assert.deepEqual(staleExpectedOnly.status.pendingReviewers, ["alice"]);

  // 4. Truncated reviewRequests fails closed with COLLECTION_TRUNCATED instead of dropping pending reviewers
  const truncatedRequests = await evaluatePrPollTick(
    argsWithoutExpected,
    makePollExec({ reviewRequestsHasNextPage: true })
  );
  assert.equal(truncatedRequests.events[0]?.type, "COLLECTION_TRUNCATED");
  assert.deepEqual(truncatedRequests.events[0]?.collections, ["reviewRequests"]);

  // 5. A pending Team whose slug matches "copilot" does not collide with the Copilot bot and stays visible in review:waiting
  const pendingCopilotTeam = await evaluatePrPollTick(
    argsWithoutExpected,
    makePollExec({
      reviewRequestsNodes: [{ requestedReviewer: { __typename: "Team", slug: "copilot", name: "Copilot Team" } }],
    })
  );
  assert.equal(pendingCopilotTeam.events.length, 0);
  assert.equal(pendingCopilotTeam.status.phase, "ci:passed|review:waiting");
  assert.equal(
    pendingCopilotTeam.status.summary,
    "CI passed (1/1) | Copilot review completed; waiting for reviewers (copilot)"
  );
  assert.deepEqual(pendingCopilotTeam.status.pendingReviewers, ["copilot"]);

  // 6. Both Copilot bot and Team "copilot" pending in reviewRequests stay distinct without dropping the Team
  const pendingBotAndTeam = await evaluatePrPollTick(
    argsWithoutExpected,
    makePollExec({
      reviewRequestsNodes: [
        { requestedReviewer: { __typename: "Bot", login: "copilot-pull-request-reviewer" } },
        { requestedReviewer: { __typename: "Team", slug: "copilot", name: "Copilot Team" } },
      ],
    })
  );
  assert.equal(pendingBotAndTeam.events.length, 0);
  assert.deepEqual(pendingBotAndTeam.status.pendingReviewers, ["copilot-pull-request-reviewer", "copilot"]);

  // 7. Once Alice submits an APPROVED review on the current head and is no longer in reviewRequests, PR_READY_TO_MERGE fires
  const readyAfterCurrentHeadReview = await evaluatePrPollTick(
    argsWithExpected,
    makePollExec({
      reviewRequestsNodes: [],
      extraReviews: [{
        databaseId: 803,
        state: "APPROVED",
        submittedAt: "2026-12-02T10:15:00Z",
        commit: { oid: head },
        author: { login: "Alice" },
        body: "Looks good on latest head.",
      }],
    })
  );
  assert.equal(readyAfterCurrentHeadReview.events.length, 1);
  assert.equal(readyAfterCurrentHeadReview.events[0].type, "PR_READY_TO_MERGE");
});

test("evaluatePrPollTick paginates statusCheckRollup.contexts and workflow_runs above 100 while failing closed at caps", async () => {
  const head = "e".repeat(40);
  const args = parsePrWatchArgs([
    "watch",
    "--repo",
    "example-org/sample-repo",
    "--pr",
    "77",
    "--head",
    head,
    "--no-copilot",
  ]);

  const makeBasePr = (contextsPageInfo, contextsNodes) => ({
    data: {
      repository: {
        pullRequest: {
          state: "OPEN",
          headRefOid: head,
          mergeable: "MERGEABLE",
          mergeStateStatus: "CLEAN",
          reviewDecision: "APPROVED",
          autoMergeRequest: null,
          reviewRequests: { pageInfo: { hasNextPage: false }, nodes: [] },
          reviews: {
            pageInfo: { hasPreviousPage: false },
            nodes: [{
              databaseId: 901,
              state: "APPROVED",
              submittedAt: "2026-12-03T10:00:00Z",
              commit: { oid: head },
              author: { login: "alice" },
              body: "LGTM",
            }],
          },
          reviewThreads: { pageInfo: { hasNextPage: false }, nodes: [] },
          comments: { pageInfo: { hasPreviousPage: false }, nodes: [] },
          commits: {
            nodes: [{
              commit: {
                statusCheckRollup: {
                  state: "SUCCESS",
                  contexts: {
                    pageInfo: contextsPageInfo,
                    nodes: contextsNodes,
                  },
                },
              },
            }],
          },
        },
      },
    },
  });

  // 1. Multi-page statusCheckRollup.contexts (>100 checks) succeeds and detects a failure on page 2
  const seenCursors = [];
  const multiPageFailure = await evaluatePrPollTick(args, (ghArgs) => {
    if (ghArgs[1] === "graphql") {
      const cursorArg = ghArgs.find((token) => token.startsWith("cursor="));
      if (!cursorArg) {
        return {
          ok: true,
          stdout: JSON.stringify(makeBasePr(
            { hasNextPage: true, endCursor: "cursor-page-2" },
            [{ __typename: "CheckRun", name: "check-1", status: "COMPLETED", conclusion: "SUCCESS" }]
          )),
          stderr: "",
        };
      }
      seenCursors.push(cursorArg);
      return {
        ok: true,
        stdout: JSON.stringify({
          data: {
            repository: {
              object: {
                statusCheckRollup: {
                  contexts: {
                    pageInfo: { hasNextPage: false, endCursor: null },
                    nodes: [
                      { __typename: "CheckRun", name: "check-101", status: "COMPLETED", conclusion: "FAILURE" },
                    ],
                  },
                },
              },
            },
          },
        }),
        stderr: "",
      };
    }
    return { ok: true, stdout: JSON.stringify({ total_count: 0, workflow_runs: [] }), stderr: "" };
  });
  assert.deepEqual(seenCursors, ["cursor=cursor-page-2"]);
  assert.equal(multiPageFailure.events.some((e) => e.type === "COLLECTION_TRUNCATED"), false);
  assert.equal(multiPageFailure.events[0]?.type, "CI_FAILED");
  assert.deepEqual(multiPageFailure.events[0]?.failedChecks, [{ name: "check-101", conclusion: "FAILURE", url: undefined }]);

  // 2. Multi-page statusCheckRollup.contexts where all pages pass reaches PR_READY_TO_MERGE
  const multiPagePass = await evaluatePrPollTick(args, (ghArgs) => {
    if (ghArgs[1] === "graphql") {
      const cursorArg = ghArgs.find((token) => token.startsWith("cursor="));
      if (!cursorArg) {
        return {
          ok: true,
          stdout: JSON.stringify(makeBasePr(
            { hasNextPage: true, endCursor: "cursor-page-2" },
            [{ __typename: "CheckRun", name: "check-1", status: "COMPLETED", conclusion: "SUCCESS" }]
          )),
          stderr: "",
        };
      }
      return {
        ok: true,
        stdout: JSON.stringify({
          data: {
            repository: {
              object: {
                statusCheckRollup: {
                  contexts: {
                    pageInfo: { hasNextPage: false, endCursor: null },
                    nodes: [
                      { __typename: "CheckRun", name: "check-101", status: "COMPLETED", conclusion: "SUCCESS" },
                    ],
                  },
                },
              },
            },
          },
        }),
        stderr: "",
      };
    }
    return { ok: true, stdout: JSON.stringify({ total_count: 0, workflow_runs: [] }), stderr: "" };
  });
  assert.equal(multiPagePass.events[0]?.type, "PR_READY_TO_MERGE");

  // 3. Missing endCursor or stalled pagination fails closed with COLLECTION_TRUNCATED
  const missingCursor = await evaluatePrPollTick(args, (ghArgs) => {
    if (ghArgs[1] === "graphql") {
      return {
        ok: true,
        stdout: JSON.stringify(makeBasePr(
          { hasNextPage: true, endCursor: null },
          [{ __typename: "CheckRun", name: "check-1", status: "COMPLETED", conclusion: "SUCCESS" }]
        )),
        stderr: "",
      };
    }
    return { ok: true, stdout: JSON.stringify({ total_count: 0, workflow_runs: [] }), stderr: "" };
  });
  assert.equal(missingCursor.events[0]?.type, "COLLECTION_TRUNCATED");
  assert.deepEqual(missingCursor.events[0]?.collections, ["statusCheckRollup.contexts"]);

  // 4. Exceeding the bounded contexts page cap still fails closed with COLLECTION_TRUNCATED
  let pageCount = 0;
  const cappedContexts = await evaluatePrPollTick(args, (ghArgs) => {
    if (ghArgs[1] === "graphql") {
      pageCount += 1;
      if (pageCount === 1) {
        return {
          ok: true,
          stdout: JSON.stringify(makeBasePr(
            { hasNextPage: true, endCursor: "cursor-1" },
            [{ __typename: "CheckRun", name: "check-1", status: "COMPLETED", conclusion: "SUCCESS" }]
          )),
          stderr: "",
        };
      }
      return {
        ok: true,
        stdout: JSON.stringify({
          data: {
            repository: {
              object: {
                statusCheckRollup: {
                  contexts: {
                    pageInfo: { hasNextPage: true, endCursor: `cursor-${pageCount}` },
                    nodes: [{ __typename: "CheckRun", name: `check-${pageCount}`, status: "COMPLETED", conclusion: "SUCCESS" }],
                  },
                },
              },
            },
          },
        }),
        stderr: "",
      };
    }
    return { ok: true, stdout: JSON.stringify({ total_count: 0, workflow_runs: [] }), stderr: "" };
  });
  assert.equal(pageCount, 10);
  assert.equal(cappedContexts.events[0]?.type, "COLLECTION_TRUNCATED");
  assert.deepEqual(cappedContexts.events[0]?.collections, ["statusCheckRollup.contexts"]);

  // 5. Multi-page workflow_runs paginates page=2 and observes an active run on page 2 without COLLECTION_TRUNCATED
  const multiPageRuns = await evaluatePrPollTick(args, (ghArgs) => {
    if (ghArgs[1] === "graphql") {
      return {
        ok: true,
        stdout: JSON.stringify(makeBasePr(
          { hasNextPage: false, endCursor: null },
          [{ __typename: "CheckRun", name: "check-1", status: "COMPLETED", conclusion: "SUCCESS" }]
        )),
        stderr: "",
      };
    }
    const endpoint = ghArgs.find((token) => token.startsWith("repos/"));
    if (endpoint?.includes("&page=2")) {
      return {
        ok: true,
        stdout: JSON.stringify({
          total_count: 2,
          workflow_runs: [
            { id: 2, workflow_id: 20, path: ".github/workflows/slow.yml", name: "slow-ci", head_sha: head, status: "in_progress", conclusion: null },
          ],
        }),
        stderr: "",
      };
    }
    return {
      ok: true,
      stdout: JSON.stringify({
        total_count: 2,
        workflow_runs: [
          { id: 1, workflow_id: 10, path: ".github/workflows/fast.yml", name: "fast-ci", head_sha: head, status: "completed", conclusion: "success" },
        ],
      }),
      stderr: "",
    };
  });
  assert.equal(multiPageRuns.events.some((e) => e.type === "COLLECTION_TRUNCATED"), false);
  assert.equal(multiPageRuns.events.some((e) => e.type === "PR_READY_TO_MERGE"), false);
  assert.equal(multiPageRuns.status?.phase, "ci:running|review:none");

  // 6. Stalled workflow_runs pagination fails closed with COLLECTION_TRUNCATED
  const truncatedRuns = await evaluatePrPollTick(args, (ghArgs) => {
    if (ghArgs[1] === "graphql") {
      return {
        ok: true,
        stdout: JSON.stringify(makeBasePr(
          { hasNextPage: false, endCursor: null },
          [{ __typename: "CheckRun", name: "check-1", status: "COMPLETED", conclusion: "SUCCESS" }]
        )),
        stderr: "",
      };
    }
    const endpoint = ghArgs.find((token) => token.startsWith("repos/"));
    if (endpoint?.includes("&page=2")) {
      return { ok: true, stdout: JSON.stringify({ total_count: 2, workflow_runs: [] }), stderr: "" };
    }
    return {
      ok: true,
      stdout: JSON.stringify({
        total_count: 2,
        workflow_runs: [
          { id: 1, workflow_id: 10, path: ".github/workflows/fast.yml", name: "fast-ci", head_sha: head, status: "completed", conclusion: "success" },
        ],
      }),
      stderr: "",
    };
  });
  assert.equal(truncatedRuns.events[0]?.type, "COLLECTION_TRUNCATED");
  assert.deepEqual(truncatedRuns.events[0]?.collections, ["workflow_runs"]);

  // 7. Realistic 100-item page 1 + page 2 succeeds and preserves AUTO_MERGE_ENABLED / HEAD_CHANGED / PR_CLOSED_OR_MERGED precedence
  const first100Checks = Array.from({ length: 100 }, (_, i) => ({
    __typename: "CheckRun",
    name: `check-${i + 1}`,
    status: "COMPLETED",
    conclusion: "SUCCESS",
  }));
  const realisticOver100 = await evaluatePrPollTick(args, (ghArgs) => {
    if (ghArgs[1] === "graphql") {
      const cursorArg = ghArgs.find((token) => token.startsWith("cursor="));
      if (!cursorArg) {
        return {
          ok: true,
          stdout: JSON.stringify(makeBasePr(
            { hasNextPage: true, endCursor: "cursor-101" },
            first100Checks
          )),
          stderr: "",
        };
      }
      return {
        ok: true,
        stdout: JSON.stringify({
          data: {
            repository: {
              object: {
                statusCheckRollup: {
                  contexts: {
                    pageInfo: { hasNextPage: false, endCursor: null },
                    nodes: [
                      { __typename: "CheckRun", name: "check-101", status: "COMPLETED", conclusion: "SUCCESS" },
                    ],
                  },
                },
              },
            },
          },
        }),
        stderr: "",
      };
    }
    return { ok: true, stdout: JSON.stringify({ total_count: 0, workflow_runs: [] }), stderr: "" };
  });
  assert.equal(realisticOver100.events[0]?.type, "PR_READY_TO_MERGE");

  const makeStatePr = (overrides) => {
    const payload = makeBasePr({ hasNextPage: true, endCursor: "cursor-unused" }, first100Checks);
    Object.assign(payload.data.repository.pullRequest, overrides);
    return payload;
  };
  for (const [overrides, expectedType] of [
    [{ state: "MERGED" }, "PR_CLOSED_OR_MERGED"],
    [{ headRefOid: "f".repeat(40) }, "HEAD_CHANGED"],
    [{ autoMergeRequest: { enabledAt: "2026-12-03T10:05:00Z" } }, "AUTO_MERGE_ENABLED"],
  ]) {
    let gqlCalls = 0;
    const res = await evaluatePrPollTick(args, (ghArgs) => {
      if (ghArgs[1] === "graphql") {
        gqlCalls += 1;
        return { ok: true, stdout: JSON.stringify(makeStatePr(overrides)), stderr: "" };
      }
      return { ok: true, stdout: JSON.stringify({ total_count: 0, workflow_runs: [] }), stderr: "" };
    });
    assert.equal(gqlCalls, 1, `${expectedType} should not trigger extra pagination queries`);
    assert.equal(res.events[0]?.type, expectedType);
  }

  // 8. Malformed pageInfo on follow-up contexts page fails closed with COLLECTION_TRUNCATED
  const malformedPageInfo = await evaluatePrPollTick(args, (ghArgs) => {
    if (ghArgs[1] === "graphql") {
      const cursorArg = ghArgs.find((token) => token.startsWith("cursor="));
      if (!cursorArg) {
        return {
          ok: true,
          stdout: JSON.stringify(makeBasePr(
            { hasNextPage: true, endCursor: "cursor-page-2" },
            [{ __typename: "CheckRun", name: "check-1", status: "COMPLETED", conclusion: "SUCCESS" }]
          )),
          stderr: "",
        };
      }
      return {
        ok: true,
        stdout: JSON.stringify({
          data: {
            repository: {
              object: {
                statusCheckRollup: {
                  contexts: {
                    pageInfo: null,
                    nodes: [{ __typename: "CheckRun", name: "check-101", status: "COMPLETED", conclusion: "SUCCESS" }],
                  },
                },
              },
            },
          },
        }),
        stderr: "",
      };
    }
    return { ok: true, stdout: JSON.stringify({ total_count: 0, workflow_runs: [] }), stderr: "" };
  });
  assert.equal(malformedPageInfo.events[0]?.type, "COLLECTION_TRUNCATED");
  assert.deepEqual(malformedPageInfo.events[0]?.collections, ["statusCheckRollup.contexts"]);

  // 9. Credential scope change during contexts pagination fails closed with POLL_ERROR
  const credChangedDuringContexts = await native_evaluatePrPollTick(args, async (req) => {
    if (req.kind === "graphql" && !req.variables.cursor) {
      return {
        ok: true,
        status: 200,
        headers: {},
        cacheScope: "acct-a",
        data: makeBasePr(
          { hasNextPage: true, endCursor: "cursor-page-2" },
          [{ __typename: "CheckRun", name: "check-1", status: "COMPLETED", conclusion: "SUCCESS" }]
        ),
      };
    }
    return {
      ok: true,
      status: 200,
      headers: {},
      cacheScope: "acct-b",
      data: {
        data: {
          repository: {
            object: {
              statusCheckRollup: {
                contexts: {
                  pageInfo: { hasNextPage: false, endCursor: null },
                  nodes: [],
                },
              },
            },
          },
        },
      },
    };
  });
  assert.equal(credChangedDuringContexts.events[0]?.type, "POLL_ERROR");
  assert.match(credChangedDuringContexts.error, /credentials changed/i);

  // 10. Full 100-item workflow_runs page without total_count fails closed with COLLECTION_TRUNCATED
  const fullRunsWithoutTotal = await evaluatePrPollTick(args, (ghArgs) => {
    if (ghArgs[1] === "graphql") {
      return {
        ok: true,
        stdout: JSON.stringify(makeBasePr(
          { hasNextPage: false, endCursor: null },
          [{ __typename: "CheckRun", name: "check-1", status: "COMPLETED", conclusion: "SUCCESS" }]
        )),
        stderr: "",
      };
    }
    return {
      ok: true,
      stdout: JSON.stringify({
        workflow_runs: Array.from({ length: 100 }, (_, i) => ({
          id: i + 1,
          workflow_id: 10,
          path: ".github/workflows/ci.yml",
          name: `ci-${i + 1}`,
          head_sha: head,
          status: "completed",
          conclusion: "success",
        })),
      }),
      stderr: "",
    };
  });
  assert.equal(fullRunsWithoutTotal.events[0]?.type, "COLLECTION_TRUNCATED");
  assert.deepEqual(fullRunsWithoutTotal.events[0]?.collections, ["workflow_runs"]);

  // 11. Follow-up GraphQL and REST pagination quota headers drive final scheduler backoff and metrics
  const quotaState = createPrWatchState();
  const pagedQuotaTick = await native_evaluatePrPollTick(args, async (req) => {
    if (req.kind === "graphql" && !req.variables.cursor) {
      return {
        ok: true,
        status: 200,
        headers: { "x-ratelimit-remaining": "4000" },
        data: makeBasePr(
          { hasNextPage: true, endCursor: "cursor-page-2" },
          [{ __typename: "CheckRun", name: "check-1", status: "COMPLETED", conclusion: "SUCCESS" }]
        ),
      };
    }
    if (req.kind === "graphql") {
      return {
        ok: true,
        status: 200,
        headers: { "x-ratelimit-remaining": "250" },
        data: {
          data: {
            repository: {
              object: {
                statusCheckRollup: {
                  contexts: {
                    pageInfo: { hasNextPage: false, endCursor: null },
                    nodes: [
                      { __typename: "CheckRun", name: "check-101", status: "IN_PROGRESS", conclusion: null },
                    ],
                  },
                },
              },
            },
          },
        },
      };
    }
    if (req.endpoint?.includes("&page=2")) {
      return {
        ok: true,
        status: 200,
        headers: { "x-ratelimit-remaining": "120", "retry-after": "90" },
        data: {
          total_count: 2,
          workflow_runs: [
            { id: 2, workflow_id: 20, path: ".github/workflows/ci.yml", name: "ci-2", head_sha: head, status: "in_progress", conclusion: null },
          ],
        },
      };
    }
    return {
      ok: true,
      status: 200,
      headers: { "x-ratelimit-remaining": "4500" },
      data: {
        total_count: 2,
        workflow_runs: [
          { id: 1, workflow_id: 10, path: ".github/workflows/ci.yml", name: "ci-1", head_sha: head, status: "completed", conclusion: "success" },
        ],
      },
    };
  }, quotaState);
  assert.equal(pagedQuotaTick.events.length, 0);
  assert.equal(pagedQuotaTick.nextIntervalSec, 90);
  assert.equal(quotaState.metrics.rateLimitRemaining, 120);
});

test("watch without --expected-reviewers auto-includes live pending human reviewRequests and surfaces remaining reviewers on FEEDBACK_ACTION_NEEDED", async () => {
  const head = "a".repeat(40);
  const makePrExec = ({
    reviewRequestsNodes = [],
    reviewsNodes = [],
    threadsNodes = [],
    copilotActive = false,
  } = {}) => (ghArgs) => {
    if (ghArgs[1] === "graphql") {
      return {
        ok: true,
        stdout: JSON.stringify({
          data: {
            repository: {
              pullRequest: {
                state: "OPEN",
                headRefOid: head,
                mergeable: "MERGEABLE",
                mergeStateStatus: "CLEAN",
                reviewDecision: "APPROVED",
                autoMergeRequest: null,
                reviewRequests: {
                  pageInfo: { hasNextPage: false },
                  nodes: reviewRequestsNodes,
                },
                reviews: {
                  pageInfo: { hasPreviousPage: false },
                  nodes: reviewsNodes,
                },
                reviewThreads: {
                  pageInfo: { hasNextPage: false },
                  nodes: threadsNodes,
                },
                comments: { pageInfo: { hasPreviousPage: false }, nodes: [] },
                commits: {
                  nodes: [{
                    commit: {
                      statusCheckRollup: {
                        state: "SUCCESS",
                        contexts: {
                          pageInfo: { hasNextPage: false },
                          nodes: [
                            { __typename: "CheckRun", name: "ci", status: "COMPLETED", conclusion: "SUCCESS" },
                          ],
                        },
                      },
                    },
                  }],
                },
              },
            },
          },
        }),
        stderr: "",
      };
    }
    return {
      ok: true,
      stdout: JSON.stringify({
        total_count: copilotActive ? 1 : 0,
        workflow_runs: copilotActive
          ? [{ id: 501, name: "Copilot Code Review", head_sha: head, status: "in_progress", conclusion: null }]
          : [],
      }),
      stderr: "",
    };
  };

  // 1. Watch started WITHOUT --expected-reviewers while Copilot is actively reviewing AND CODEOWNERS
  // human + team reviewRequests are live: surfaces human reviewers in status.expectedReviewers,
  // status.pendingReviewers, and status.summary instead of waiting only on Copilot.
  const argsNoExpected = parsePrWatchArgs([
    "watch",
    "--repo",
    "example-org/sample-repo",
    "--pr",
    "88",
    "--head",
    head,
  ]);
  assert.deepEqual(argsNoExpected.expectedReviewers, []);

  const whileCopilotActive = await evaluatePrPollTick(
    argsNoExpected,
    makePrExec({
      copilotActive: true,
      reviewRequestsNodes: [
        { requestedReviewer: { __typename: "Bot", login: "copilot-pull-request-reviewer" } },
        { requestedReviewer: { __typename: "User", login: "Alice" } },
        { requestedReviewer: { __typename: "Team", slug: "core-owners", name: "Core Owners" } },
      ],
    })
  );
  assert.equal(whileCopilotActive.events.length, 0);
  assert.equal(whileCopilotActive.status.phase, "ci:passed|review:copilot-reviewing");
  assert.equal(
    whileCopilotActive.status.summary,
    "CI passed (1/1) | Copilot is reviewing; waiting for reviewers (Alice, core-owners)"
  );
  assert.deepEqual(whileCopilotActive.status.pendingReviewers, [
    "copilot-pull-request-reviewer",
    "Alice",
    "core-owners",
  ]);
  assert.deepEqual(whileCopilotActive.status.expectedReviewers, ["Alice"]);

  // 2. Copilot finishes with an unresolved inline thread while Alice (User) and core-owners (Team)
  // are still pending in reviewRequests: FEEDBACK_ACTION_NEEDED surfaces remaining pendingReviewers,
  // expectedReviewers, relaunchRequired, actionable remediation, and status, and does not defer an
  // immediate relaunch via state.nextPollAtMs.
  const state = createPrWatchState();
  const feedbackArgs = { ...argsNoExpected, respectPollInterval: true };
  const feedbackWithPending = await evaluatePrPollTick(
    feedbackArgs,
    makePrExec({
      reviewRequestsNodes: [
        { requestedReviewer: { __typename: "User", login: "Alice" } },
        { requestedReviewer: { __typename: "Team", slug: "core-owners", name: "Core Owners" } },
      ],
      reviewsNodes: [{
        databaseId: 950,
        state: "COMMENTED",
        submittedAt: "2026-12-04T10:00:00Z",
        commit: { oid: head },
        author: { login: "copilot-pull-request-reviewer" },
        body: "### 🟡 Changes recommended\n\n- [Check edge case](https://github.com/example-org/sample-repo/pull/88#discussion_r9501)",
      }],
      threadsNodes: [{
        id: "PRRT_9501",
        isResolved: false,
        isOutdated: false,
        path: "src/app.mjs",
        line: 12,
        comments: {
          nodes: [{ databaseId: 9501, author: { login: "copilot-pull-request-reviewer" }, body: "Check edge case." }],
        },
      }],
    }),
    state
  );
  assert.equal(feedbackWithPending.events.length, 1);
  const feedbackEvent = feedbackWithPending.events[0];
  assert.equal(feedbackEvent.type, "FEEDBACK_ACTION_NEEDED");
  assert.deepEqual(feedbackEvent.pendingReviewers, ["Alice", "core-owners"]);
  assert.deepEqual(feedbackEvent.expectedReviewers, ["Alice"]);
  assert.equal(feedbackEvent.relaunchRequired, true);
  assert.match(feedbackEvent.remediation, /--expected-reviewers Alice/);
  assert.match(feedbackEvent.remediation, /Alice, core-owners/);
  assert.match(feedbackEvent.remediation, /relaunch/i);
  assert.equal(feedbackWithPending.status?.phase, "ci:passed|review:waiting");
  assert.deepEqual(feedbackWithPending.status?.pendingReviewers, ["Alice", "core-owners"]);
  assert.deepEqual(feedbackWithPending.status?.expectedReviewers, ["Alice"]);
  assert.equal(state.nextPollAtMs, null, "FEEDBACK_ACTION_NEEDED must not defer an immediate post-fix relaunch");

  // 3. After Copilot feedback is resolved, immediate relaunch polls live (not deferred) and STILL
  // blocks PR_READY_TO_MERGE while Alice and core-owners remain pending in reviewRequests.
  const afterFixStillPending = await evaluatePrPollTick(
    feedbackArgs,
    makePrExec({
      reviewRequestsNodes: [
        { requestedReviewer: { __typename: "User", login: "Alice" } },
        { requestedReviewer: { __typename: "Team", slug: "core-owners", name: "Core Owners" } },
      ],
      reviewsNodes: [{
        databaseId: 950,
        state: "COMMENTED",
        submittedAt: "2026-12-04T10:00:00Z",
        commit: { oid: head },
        author: { login: "copilot-pull-request-reviewer" },
        body: "### 🟡 Changes recommended\n\n- [Check edge case](https://github.com/example-org/sample-repo/pull/88#discussion_r9501)",
      }],
      threadsNodes: [{
        id: "PRRT_9501",
        isResolved: true,
        isOutdated: false,
        path: "src/app.mjs",
        line: 12,
        comments: {
          nodes: [{ databaseId: 9501, author: { login: "copilot-pull-request-reviewer" }, body: "Check edge case." }],
        },
      }],
    }),
    state
  );
  assert.notEqual(afterFixStillPending.pollDeferred, true);
  assert.equal(afterFixStillPending.events.some((e) => e.type === "PR_READY_TO_MERGE"), false);
  assert.equal(afterFixStillPending.status?.phase, "ci:passed|review:waiting");
  assert.deepEqual(afterFixStillPending.status?.pendingReviewers, ["Alice", "core-owners"]);
  assert.deepEqual(afterFixStillPending.status?.expectedReviewers, ["Alice"]);

  // 4. Once Alice approves on head (clearing Alice + core-owners from reviewRequests), PR_READY_TO_MERGE fires
  // even when relaunched with --expected-reviewers Alice (verifying Team slug was not wrongly added to expectedReviewers).
  const relaunchedArgs = parsePrWatchArgs([
    "watch",
    "--repo",
    "example-org/sample-repo",
    "--pr",
    "88",
    "--head",
    head,
    "--expected-reviewers",
    "Alice",
  ]);
  const readyAfterHumanReview = await evaluatePrPollTick(
    relaunchedArgs,
    makePrExec({
      reviewRequestsNodes: [],
      reviewsNodes: [
        {
          databaseId: 950,
          state: "COMMENTED",
          submittedAt: "2026-12-04T10:00:00Z",
          commit: { oid: head },
          author: { login: "copilot-pull-request-reviewer" },
          body: "### 🟡 Changes recommended\n\n- [Check edge case](https://github.com/example-org/sample-repo/pull/88#discussion_r9501)",
        },
        {
          databaseId: 951,
          state: "APPROVED",
          submittedAt: "2026-12-04T10:10:00Z",
          commit: { oid: head },
          author: { login: "Alice" },
          body: "LGTM",
        },
      ],
      threadsNodes: [{
        id: "PRRT_9501",
        isResolved: true,
        isOutdated: false,
        path: "src/app.mjs",
        line: 12,
        comments: {
          nodes: [{ databaseId: 9501, author: { login: "copilot-pull-request-reviewer" }, body: "Check edge case." }],
        },
      }],
    })
  );
  assert.equal(readyAfterHumanReview.events[0]?.type, "PR_READY_TO_MERGE");

  // 5. Mannequin and missing-login User fallback entries stay in pendingReviewers while live
  // on GitHub, but are NOT promoted into expectedReviewers or --expected-reviewers remediation.
  const nonUserPending = await evaluatePrPollTick(
    argsNoExpected,
    makePrExec({
      reviewRequestsNodes: [
        { requestedReviewer: { __typename: "Mannequin", login: "migrated-ghost" } },
        { requestedReviewer: { __typename: "User" } },
      ],
      reviewsNodes: [{
        databaseId: 952,
        state: "COMMENTED",
        submittedAt: "2026-12-04T10:20:00Z",
        commit: { oid: head },
        author: { login: "copilot-pull-request-reviewer" },
        body: "### 🟡 Changes recommended\n\n- [Check fallback](https://github.com/example-org/sample-repo/pull/88#discussion_r9502)",
      }],
      threadsNodes: [{
        id: "PRRT_9502",
        isResolved: false,
        isOutdated: false,
        path: "src/app.mjs",
        line: 20,
        comments: {
          nodes: [{ databaseId: 9502, author: { login: "copilot-pull-request-reviewer" }, body: "Check fallback." }],
        },
      }],
    })
  );
  assert.equal(nonUserPending.events[0]?.type, "FEEDBACK_ACTION_NEEDED");
  assert.deepEqual(nonUserPending.events[0]?.pendingReviewers, ["migrated-ghost", "User"]);
  assert.deepEqual(nonUserPending.events[0]?.expectedReviewers, []);
  assert.deepEqual(nonUserPending.status?.expectedReviewers, []);
  assert.doesNotMatch(nonUserPending.events[0]?.remediation, /--expected-reviewers/);
  assert.match(nonUserPending.events[0]?.remediation, /migrated-ghost, User/);

  // 6. Auto-discovered human User reviewers stay retained in watchState for the same head across ticks:
  // if Alice disappears from reviewRequests with only a stale older-head review, PR_READY_TO_MERGE stays blocked
  // until Alice submits a current-head review.
  const retainedState = createPrWatchState();
  const olderHead = "b".repeat(40);
  const firstObserved = await evaluatePrPollTick(
    argsNoExpected,
    makePrExec({
      reviewRequestsNodes: [{ requestedReviewer: { __typename: "User", login: "Alice" } }],
      reviewsNodes: [
        {
          databaseId: 960,
          state: "APPROVED",
          submittedAt: "2026-12-03T10:00:00Z",
          commit: { oid: olderHead },
          author: { login: "Alice" },
          body: "LGTM on old head",
        },
        {
          databaseId: 961,
          state: "COMMENTED",
          submittedAt: "2026-12-04T10:00:00Z",
          commit: { oid: head },
          author: { login: "copilot-pull-request-reviewer" },
          body: "### 🟢 Approval recommended\n\n**No open issues**",
        },
      ],
    }),
    retainedState
  );
  assert.deepEqual(firstObserved.status?.expectedReviewers, ["Alice"]);
  assert.deepEqual(retainedState.discoveredExpectedReviewersByHead[head], ["Alice"]);

  const disappearedWithStaleOnly = await evaluatePrPollTick(
    argsNoExpected,
    makePrExec({
      reviewRequestsNodes: [],
      reviewsNodes: [
        {
          databaseId: 960,
          state: "APPROVED",
          submittedAt: "2026-12-03T10:00:00Z",
          commit: { oid: olderHead },
          author: { login: "Alice" },
          body: "LGTM on old head",
        },
        {
          databaseId: 961,
          state: "COMMENTED",
          submittedAt: "2026-12-04T10:00:00Z",
          commit: { oid: head },
          author: { login: "copilot-pull-request-reviewer" },
          body: "### 🟢 Approval recommended\n\n**No open issues**",
        },
      ],
    }),
    retainedState
  );
  assert.equal(disappearedWithStaleOnly.events.some((e) => e.type === "PR_READY_TO_MERGE"), false);
  assert.deepEqual(disappearedWithStaleOnly.status?.pendingReviewers, ["Alice"]);
  assert.deepEqual(disappearedWithStaleOnly.status?.expectedReviewers, ["Alice"]);

  const completedOnCurrentHead = await evaluatePrPollTick(
    argsNoExpected,
    makePrExec({
      reviewRequestsNodes: [],
      reviewsNodes: [
        {
          databaseId: 961,
          state: "COMMENTED",
          submittedAt: "2026-12-04T10:00:00Z",
          commit: { oid: head },
          author: { login: "copilot-pull-request-reviewer" },
          body: "### 🟢 Approval recommended\n\n**No open issues**",
        },
        {
          databaseId: 962,
          state: "APPROVED",
          submittedAt: "2026-12-04T10:30:00Z",
          commit: { oid: head },
          author: { login: "Alice" },
          body: "LGTM on current head",
        },
      ],
    }),
    retainedState
  );
  assert.equal(completedOnCurrentHead.events[0]?.type, "PR_READY_TO_MERGE");

  // 7. In multi-PR watch without --expected-reviewers, auto-discovered reviewers stay isolated per PR.
  const multiArgs = parsePrWatchArgs([
    "watch",
    "--repo",
    "example-org/sample-repo",
    "--prs",
    `88:${head},89:${head}`,
  ]);
  const multiState = {};
  const multiTick = await evaluateMultiPrPollTick(
    multiArgs,
    (ghArgs) => {
      const isPr88 = ghArgs.includes("pr=88");
      return makePrExec({
        reviewRequestsNodes: isPr88
          ? [{ requestedReviewer: { __typename: "User", login: "Alice" } }]
          : [],
        reviewsNodes: [{
          databaseId: isPr88 ? 970 : 971,
          state: "COMMENTED",
          submittedAt: "2026-12-04T10:00:00Z",
          commit: { oid: head },
          author: { login: "copilot-pull-request-reviewer" },
          body: "### 🟢 Approval recommended\n\n**No open issues**",
        }],
      })(ghArgs);
    },
    multiState
  );
  assert.equal(multiTick.events.some((e) => e.pr === 88 && e.type === "PR_READY_TO_MERGE"), false);
  assert.equal(multiTick.events.some((e) => e.pr === 89 && e.type === "PR_READY_TO_MERGE"), true);
  assert.deepEqual(multiState[88].watchState.discoveredExpectedReviewersByHead[head], ["Alice"]);
  assert.deepEqual(multiState[89].watchState.discoveredExpectedReviewersByHead, {});

  // 8. Even when explicit --expected-reviewers is passed, newly discovered live human User reviewers
  // are still retained for the current head across ticks (and explicit args are not persisted into discovered state).
  const explicitPlusDiscoveredArgs = parsePrWatchArgs([
    "watch",
    "--repo",
    "example-org/sample-repo",
    "--pr",
    "90",
    "--head",
    head,
    "--expected-reviewers",
    "bob",
  ]);
  const explicitState = createPrWatchState();
  const bobAndCopilotReviews = [
    {
      databaseId: 980,
      state: "COMMENTED",
      submittedAt: "2026-12-04T10:00:00Z",
      commit: { oid: head },
      author: { login: "copilot-pull-request-reviewer" },
      body: "### 🟢 Approval recommended\n\n**No open issues**",
    },
    {
      databaseId: 981,
      state: "APPROVED",
      submittedAt: "2026-12-04T10:05:00Z",
      commit: { oid: head },
      author: { login: "bob" },
      body: "LGTM",
    },
  ];
  const tick1Explicit = await evaluatePrPollTick(
    explicitPlusDiscoveredArgs,
    makePrExec({
      reviewRequestsNodes: [{ requestedReviewer: { __typename: "User", login: "Alice" } }],
      reviewsNodes: bobAndCopilotReviews,
    }),
    explicitState
  );
  assert.deepEqual(tick1Explicit.status?.expectedReviewers, ["bob", "Alice"]);
  assert.deepEqual(explicitState.discoveredExpectedReviewersByHead[head], ["Alice"]);

  const tick2Explicit = await evaluatePrPollTick(
    explicitPlusDiscoveredArgs,
    makePrExec({
      reviewRequestsNodes: [],
      reviewsNodes: bobAndCopilotReviews,
    }),
    explicitState
  );
  assert.equal(tick2Explicit.events.some((e) => e.type === "PR_READY_TO_MERGE"), false);
  assert.deepEqual(tick2Explicit.status?.pendingReviewers, ["Alice"]);

  // 9. Polls that exit early on AUTO_MERGE_ENABLED, NEW_PR_COMMENTS, or CI_FAILED still persist
  // discovered live human User reviewers for the current head so a later same-head poll cannot emit
  // PR_READY_TO_MERGE if that reviewer disappears from reviewRequests with only an older-head review.
  for (const exitKind of ["AUTO_MERGE_ENABLED", "NEW_PR_COMMENTS", "CI_FAILED"]) {
    const earlyExitState = createPrWatchState();
    const earlyArgs = parsePrWatchArgs([
      "watch",
      "--repo",
      "example-org/sample-repo",
      "--pr",
      "91",
      "--head",
      head,
      ...(exitKind === "NEW_PR_COMMENTS" ? ["--since-comment-id", "10"] : []),
    ]);
    const earlyTick = await evaluatePrPollTick(
      earlyArgs,
      (ghArgs) => {
        if (ghArgs[1] === "graphql") {
          return {
            ok: true,
            stdout: JSON.stringify({
              data: {
                repository: {
                  pullRequest: {
                    state: "OPEN",
                    headRefOid: head,
                    mergeable: "MERGEABLE",
                    mergeStateStatus: "CLEAN",
                    reviewDecision: "APPROVED",
                    autoMergeRequest: exitKind === "AUTO_MERGE_ENABLED" ? { enabledAt: "2026-12-04T10:00:30Z" } : null,
                    reviewRequests: {
                      pageInfo: { hasNextPage: false },
                      nodes: [{ requestedReviewer: { __typename: "User", login: "Alice" } }],
                    },
                    reviews: {
                      pageInfo: { hasPreviousPage: false },
                      nodes: [
                        {
                          databaseId: 990,
                          state: "APPROVED",
                          submittedAt: "2026-12-03T10:00:00Z",
                          commit: { oid: olderHead },
                          author: { login: "Alice" },
                          body: "LGTM on old head",
                        },
                        {
                          databaseId: 991,
                          state: "COMMENTED",
                          submittedAt: "2026-12-04T10:00:00Z",
                          commit: { oid: head },
                          author: { login: "copilot-pull-request-reviewer" },
                          body: "### 🟢 Approval recommended\n\n**No open issues**",
                        },
                      ],
                    },
                    reviewThreads: { pageInfo: { hasNextPage: false }, nodes: [] },
                    comments: {
                      pageInfo: { hasPreviousPage: false },
                      nodes: exitKind === "NEW_PR_COMMENTS"
                        ? [{ databaseId: 11, createdAt: "2026-12-04T10:01:00Z", updatedAt: "2026-12-04T10:01:00Z", author: { login: "carol" }, body: "New comment" }]
                        : [],
                    },
                    commits: {
                      nodes: [{
                        commit: {
                          statusCheckRollup: {
                            state: exitKind === "CI_FAILED" ? "FAILURE" : "SUCCESS",
                            contexts: {
                              pageInfo: { hasNextPage: false },
                              nodes: [{
                                __typename: "CheckRun",
                                name: "ci",
                                status: "COMPLETED",
                                conclusion: exitKind === "CI_FAILED" ? "FAILURE" : "SUCCESS",
                              }],
                            },
                          },
                        },
                      }],
                    },
                  },
                },
              },
            }),
            stderr: "",
          };
        }
        return { ok: true, stdout: JSON.stringify({ total_count: 0, workflow_runs: [] }), stderr: "" };
      },
      earlyExitState
    );
    assert.equal(earlyTick.events[0]?.type, exitKind);
    assert.deepEqual(earlyExitState.discoveredExpectedReviewersByHead[head], ["Alice"]);

    const followUpTick = await evaluatePrPollTick(
      argsNoExpected,
      makePrExec({
        reviewRequestsNodes: [],
        reviewsNodes: [
          {
            databaseId: 990,
            state: "APPROVED",
            submittedAt: "2026-12-03T10:00:00Z",
            commit: { oid: olderHead },
            author: { login: "Alice" },
            body: "LGTM on old head",
          },
          {
            databaseId: 991,
            state: "COMMENTED",
            submittedAt: "2026-12-04T10:00:00Z",
            commit: { oid: head },
            author: { login: "copilot-pull-request-reviewer" },
            body: "### 🟢 Approval recommended\n\n**No open issues**",
          },
        ],
      }),
      earlyExitState
    );
    assert.equal(followUpTick.events.some((e) => e.type === "PR_READY_TO_MERGE"), false, exitKind);
    assert.deepEqual(followUpTick.status?.pendingReviewers, ["Alice"], exitKind);
  }
});





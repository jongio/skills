import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const skill = (await readFile(new URL("../SKILL.md", import.meta.url), "utf8"))
  .replace(/\r\n/g, "\n");
const pr = await readFile(new URL("../../pr/SKILL.md", import.meta.url), "utf8");
const evalSpec = await readFile(new URL("../evals/go/eval.yaml", import.meta.url), "utf8");
const body = skill.replace(/^---\n[\s\S]*?\n---\n/, "");

test("portable metadata and section structure stay valid and concise", () => {
  const frontmatter = skill.match(/^---\n([\s\S]*?)\n---/);
  assert.ok(frontmatter);
  assert.deepEqual(
    [...frontmatter[1].matchAll(/^([a-z][a-z-]*):/gm)].map((match) => match[1]),
    ["name", "description", "metadata"],
  );
  assert.match(frontmatter[1], /^name: go$/m);
  assert.match(frontmatter[1], /^  version: "[^"\r\n]+"$/m);
  for (const heading of ["Workflow", "Worktree", "Merge choice", "Safety", "Exit criteria"]) {
    assert.ok(skill.includes(`## ${heading}`), `missing ${heading} section`);
  }
  assert.ok(Math.ceil(body.length / 4) <= 5000, "keep the skill body below 5,000 tokens");
  assert.ok(body.split("\n").filter((line) => line.trim()).length < 500);
  assert.ok(
    Math.max(...body.split("\n").map((line) => line.length)) <= 120,
    "wrap instructions instead of packing lines",
  );
});

test("worktree selection protects existing edits and avoids unnecessary worktrees", () => {
  assert.match(skill, /git rev-parse --absolute-git-dir/);
  assert.match(skill, /git rev-parse --path-format=absolute --git-common-dir/);
  assert.match(skill, /Different paths mean this is already a worktree/);
  assert.match(skill, /fails, stop and report it/);
  assert.match(skill, /Create worktree \(default\)\*\* or \*\*Stay here/);
  assert.match(skill, /git fetch origin <default>/);
  assert.match(skill, /git merge --ff-only origin\/<default>/);
  assert.ok(
    skill.indexOf("git fetch origin <default>") <
      skill.indexOf("git rev-list --count origin/<default>..HEAD == 0"),
    "fetch origin/<default> before evaluating zero-local-commit guard",
  );
  assert.match(skill, /local-only repos/);
  assert.match(skill, /continuing an existing\s+feature branch with unmerged commits, branch from `HEAD`/);
  assert.match(skill, /Never move or discard\s+existing edits without approval/);
});

test("workflow orders planning, scoped tests, implementation, review, readiness, and handoff", () => {
  const workflow = skill.split("## Workflow")[1].split("## Session board")[0];
  const stages = ["Understand the change", "Plan and test", "Implement and verify",
    "Review", "Check readiness", "Hand off to"];
  let previous = -1;
  for (const stage of stages) {
    const position = workflow.indexOf(stage);
    assert.ok(position > previous, `workflow order missing or incorrect at ${stage}`);
    previous = position;
  }
  assert.match(workflow, /test-doctor fix/);
  assert.match(workflow, /focused regression tests/);
  assert.match(workflow, /Only `READY` passes/);
  assert.match(workflow, /introduces or materially updates `ready`/);
  assert.match(workflow, /`pr` owns/);
  assert.match(workflow, /unverified required check blocks handoff/);
  assert.match(workflow.replace(/\s+/g, " "), /branch already has an open PR with GitHub auto-merge on \(`autoMergeRequest`\), disable it \(`gh pr merge <number> -R <owner\/repo> --disable-auto`\) and confirm it is off before tests or edits; stop if it stays on/);
});

test("review covers scope, lifecycle, fail-closed effects, and targeted follow-up", () => {
  const review = skill.split("4. **Review.**")[1].split("5. **Check readiness.**")[0]
    .replace(/\s+/g, " ");
  for (const concept of [
    "scope", "regressions", "call contracts", "lifecycle", "fail-closed",
    "single-use reservations", "unknown outcomes unknown", "read-only cross-model",
    "architecture/ownership lens", "canonical state", "layer boundaries",
    "workspace safety/domain primitive reuse", "experiment-arm isolation",
    "drift from the approved entry point, UX, or public surface",
    "baseline proportionality against comparable sibling code and the user's goal",
    "simplification or deletion candidates (uncalled CLI parsers, redundant formatting or summary builders, and repetitive test fixture bloat)",
    "new source files, new public exports, or a material production diff (for example >200 net production lines)",
    "whole-diff design/architecture `rubber-duck` pass (or an equivalent read-only whole-diff design review) even when local `code-review` ran",
    "a bug-focused `code-review` or hunk-only second look cannot waive whole-PR design review",
    "fixes that change new files, public exports, or cross-module structure require a fresh whole-diff pass",
  ]) {
    assert.ok(review.includes(concept), `review is missing ${concept}`);
  }
});

test("pre-code design gate runs gut-check and conditional plan-time rubber-duck before test-doctor", () => {
  const plan = skill.split("2. **Plan and test.**")[1].split("3. **Implement and verify.**")[0]
    .replace(/\s+/g, " ");
  assert.ok(plan.indexOf("invoke `gut-check`") < plan.indexOf("Run `test-doctor fix`"));
  for (const concept of [
    "how does this surface to users?",
    "entry-point fit",
    "missing or deferred UI or upstream prerequisite",
    "real-world signal quality",
    "reversibility/public API debt",
    "the comparable sibling baseline (size, configuration style, and test shape)",
    "bundles separable concerns (such as bug prevention plus state migration or auto-recovery)",
    "expected production diff footprint (plus expected test footprint compared against comparable sibling code)",
    "Justify or trim any planned footprint that far exceeds comparable siblings",
    "Do not skip `gut-check` when commits already exist on the branch",
    "sunk-cost bias",
    "read-only cross-model plan review (such as `rubber-duck` or an equivalent read-only reviewer",
    "skip plan-time `rubber-duck` on small, localized, easily reversible internal fixes",
    "`ASK_USER` or `WAIT_OR_REDESIGN`",
    "stop for the user's decision before running `test-doctor` or editing code",
    "Outside the bootstrap and lightweight fast-path exceptions, if `gut-check` is unavailable, stop and report the install command",
    "npx skills add jongio/skills --skill gut-check",
    "Lightweight fast path for docs and small localized fixes",
    "routine `<=200`-line single-repo changes",
    "fast_path: true",
    "Blocking defects vs. pre-existing hardening",
    "introduces or materially updates `gut-check`, which exempts both invocation and the missing-skill gate",
  ]) {
    assert.ok(plan.includes(concept), `plan and test is missing ${concept}`);
  }
});

test("discovery and implementation enforce workspace reuse, layer boundaries, experiment checks, and variant sweeps", () => {
  const workflow = skill.split("## Workflow")[1].split("## Session board")[0].replace(/\s+/g, " ");
  assert.match(workflow, /search sibling workspace crates\/packages for existing safety, parsing, or domain primitives/);
  assert.match(workflow, /layer dependency direction/);
  assert.match(workflow, /experiment or feature-flag definitions/);
  assert.match(workflow, /Before adding new CLI flags, output formats, or config options, verify what sibling commands actually support and reject adding a second speculative format or option "just in case" without a confirmed caller/);
  assert.match(workflow, /Inspect comparable sibling scripts, workflows, modules, and tests to establish a baseline for expected size, configuration style/);
  assert.match(workflow, /Default to code and tests as simple as possible while meeting all requirements/);
  assert.match(workflow, /Avoid uncalled CLI flag parsers, duplicate formatting or summary builders, and repetitive copy-pasted test fixtures/);
  assert.match(workflow, /prefer extending an existing struct\/hook or adding an internal workspace dependency over parallel side tables, hardcoded name allowlists, or hand-rolled safety checks/);
  assert.match(workflow, /sweep all consumers, inline doc comments, and model-facing prompt text/);
});

test("every step runs on every run with a real review and a pr handoff", () => {
  const workflow = skill.split("## Workflow")[1].split("## Session board")[0].replace(/\s+/g, " ");
  assert.match(workflow, /Run all six steps, in order, on every run/);
  assert.match(workflow, /limits on publishing do not skip a step/);
  assert.match(workflow, /following its steps from memory does not count/);
  assert.match(workflow, /If a step cannot run or its gate fails, stop and say which step and why/);
  assert.match(workflow, /Always get an independent review/);
  assert.match(workflow, /Your own reread does not count/);
  assert.match(workflow, /forbid it from editing or running commands/);
  assert.match(workflow, /If the verdict is still not `READY`, stop and report it; do not invoke `pr`/);
  assert.match(workflow, /After `READY`, always invoke the `pr` skill, even when the user forbids pushing or no remote exists/);
  assert.match(workflow, /rebuild `--expected-reviewers` from live `reviewRequests` plus prior human reviewers/);
  assert.match(workflow, /relaunch `pr-watch-daemon\.mjs watch` after every feedback disposition/);
  assert.match(workflow, /never stop or complete while any requested reviewer is still pending/);
  assert.match(workflow, /never stop monitoring, send a pre-merge handoff, go idle, or call `task_complete` while any required CI check on the current head is still `IN_PROGRESS`, `QUEUED`, or `PENDING`: keep `pr-watch-daemon\.mjs watch` running until both CI checks and expected reviews finish on the current head, yielding to idle only when explicitly gated on external maintainer workflow approval or a user-confirmed draft hold/i);
  assert.match(workflow, /Do not change shared behavior that existing callers rely on unless the request needs it/);
  const exit = skill.split("## Exit criteria")[1].replace(/\s+/g, " ");
  assert.match(exit, /one line per workflow step with its outcome/);
  assert.match(exit, /report "not published" with the reason/);
  assert.match(skill, /Never finish with unanswered questions/i);
  assert.match(skill, /Reserve `ask_user` strictly for real product, UX, scope, or destructive/);
  assert.match(skill, /reuse previously approved non-secret paths or settings/);
  assert.match(skill, /in every field's `title`/);
  assert.match(skill, /even in `autopilot`/);
});

test("merge choices default to approval and forward the user's authorization", () => {
  const merge = skill.split("## Merge choice")[1].split("## Workflow")[0].replace(/\s+/g, " ");
  assert.match(merge, /Default to `--merge=approval`/);
  assert.match(merge, /`--merge=auto`/);
  assert.match(merge, /If choices conflict or are unclear, ask the user before work and do not merge until they answer/);
  assert.match(merge, /Standing policies and reviewer approvals do not override approval mode/);
  assert.match(merge, /squash merge and delete the PR branch after merge unless the user explicitly asks for another strategy or to keep the branch/);
  assert.match(merge, /explicit authorization/);
});

test("session board and progress updates remain opt-in and visible", () => {
  const board = skill.split("## Session board and updates")[1].split("## Safety")[0];
  assert.match(board, /only when explicitly requested/);
  assert.match(board, /`create-session-board-canvas` after the worktree choice/);
  assert.match(board, /\[session progress\]\(references\/session-progress\.md\)/);
  assert.match(board, /visible status update/);
  assert.match(board, /before Test Doctor/i);
  assert.match(board, /visible progress updates\s+and a timestamped PR status table/);
  assert.match(board, /empty\s+`assistant\.message`/);
});

test("shell waits respect progress deadlines and preserve active commands", () => {
  const updates = skill.split("## Session board and updates")[1].split("## Safety")[0].replace(/\s+/g, " ");
  assert.match(updates, /smaller of the live tool's wait limit and the time remaining until the next 60-second progress update/);
  assert.match(updates, /`read_powershell` takes `delay` in seconds/);
  assert.match(updates, /If the delay is rejected, retry the read with a valid delay and the same active `shellId`\. Never restart the active command/);
});

test("published usage preserves the install command and workflow boundaries", async () => {
  for (const file of ["../README.md", "../../../site/src/content/skills/go.md"]) {
    const text = (await readFile(new URL(file, import.meta.url), "utf8")).replace(/\s+/g, " ");
    assert.match(text, /npx skills add jongio\/skills --skill go --skill gut-check --skill test-doctor --skill pr --skill doc-doctor --skill ready/);
    assert.match(text, /gut-check/i);
    assert.match(text, /only `READY` permits handoff/i);
    assert.match(text, /Only `pr` invokes `doc-doctor`/);
    assert.match(text, /default|By default/);
    assert.match(text, /approval/);
  }
});

test("evals retain merge-mode, design-gate, and publication-boundary coverage", () => {
  for (const name of ["default-merge-approval", "auto-merge-handoff",
    "explicit-approval-override", "conflicting-merge-modes",
    "publication-boundary-runs-full-flow", "gut-check-blocks-weak-deferred-slice",
    "missing-gut-check"]) {
    assert.ok(evalSpec.includes(`  - name: ${name}\n`), `missing eval ${name}`);
  }
  assert.match(pr, /Default to `--merge=approval`/);
});

test("go supports queue handoff on separable PRs, bounded /fleet subtasks, and explicit local-main delivery", () => {
  const workflow = skill.split("## Workflow")[1].split("## Session board")[0].replace(/\s+/g, " ");
  assert.match(workflow, /recommend adding the extra slices via `queue` for coordinated wave worktrees/);
  assert.match(workflow, /Default to conservative sequential execution; allow `\/fleet` or bounded parallel `task` subagents only for clearly independent subtasks touching disjoint files inside this worktree/);
  assert.match(workflow, /explicitly selects `--delivery=local-main` \(never inferred silently\), skip GitHub PR creation after `READY` passes/);
  assert.match(workflow, /via `send_session_message` before calling `task_complete` when session messaging is available/);
  assert.match(workflow, /otherwise return the exact-head handoff directly to the coordinating caller/);
  assert.match(workflow, /without a duplicate `ask_user` push prompt when the coordinator's lock confirms user-configured `local_push_policy=auto-push` and `merge_policy=auto`/);
  assert.match(workflow, /any confirmed `pr_copilot_review` \(`--no-copilot` when `off`\) and `pr_reviewers_json` reviewers/);
  assert.match(workflow, /any linked `issue_ref` \(`owner\/repo#N` so `pr` automatically links `Fixes #N` or `Relates to`/);
});

test("go includes pre-staging and pre-rebase CRLF hygiene guidance", () => {
  const implement = skill.split("3. **Implement and verify.**")[1].split("4. **Review.**")[0]
    .replace(/\s+/g, " ");
  assert.match(implement, /Before staging, committing, or rebasing, run `git diff --ignore-cr-at-eol --stat`/);
  assert.match(implement, /restore any untouched CRLF-only files/);
});

test("go reports Simplest Version after implementation and hands it to ready", () => {
  const gate = skill.split("3. **Implement and verify.**")[1].split("4. **Review.**")[0]
    .split("**Simplest Version gate (mandatory before `ready`):**")[1]?.replace(/\s+/g, " ");
  assert.ok(gate, "missing mandatory gate in the implementation step");
  const readiness = skill.split("5. **Check readiness.**")[1].split("6. **Hand off to")[0]
    .replace(/\s+/g, " ");
  assert.match(gate, /Report:.*every newly added public export, class, type, and helper next to its production caller/);
  assert.match(gate, /Delete test-only exports and move single-consumer\/internal helpers out of public entrypoints/);
  assert.match(gate, /1-2 simplification or deletion candidates.*Trim each or briefly justify keeping it/);
  assert.match(gate, /Answer "Is this PR the simplest version of this fix\?" Yes or No\. On No, simplify and repeat/);
  assert.match(readiness, /Simplest Version gate output/);
});

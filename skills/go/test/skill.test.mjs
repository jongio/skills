import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const skill = (await readFile(new URL("../SKILL.md", import.meta.url), "utf8"))
  .replace(/\r\n/g, "\n");
const pr = await readFile(new URL("../../pr/SKILL.md", import.meta.url), "utf8");
const evalSpec = await readFile(new URL("../evals/go/eval.yaml", import.meta.url), "utf8");
const body = skill.replace(/^---\n[\s\S]*?\n---\n/, "");
const flat = skill.replace(/\s+/g, " ");
const section = (start, end) => skill.split(start)[1].split(end)[0].replace(/\s+/g, " ");

test("portable metadata and section structure stay valid and concise", () => {
  const frontmatter = skill.match(/^---\n([\s\S]*?)\n---/);
  assert.ok(frontmatter);
  assert.deepEqual(
    [...frontmatter[1].matchAll(/^([a-z][a-z-]*):/gm)].map((match) => match[1]),
    ["name", "description", "metadata"],
  );
  assert.match(frontmatter[1], /^name: go$/m);
  assert.match(frontmatter[1], /^  version: "[^"\r\n]+"$/m);
  for (const heading of ["Bias to action", "Workflow", "Worktree", "Merge choice", "Safety", "Exit criteria"]) {
    assert.ok(skill.includes(`## ${heading}`), `missing ${heading} section`);
  }
  assert.ok(Math.ceil(body.length / 4) <= 3000, "keep the skill body below 3,000 tokens");
  assert.ok(Math.max(...body.split("\n").map((line) => line.length)) <= 120, "wrap instructions");
});

test("bias to action drives work to completion and limits questions to real decisions", () => {
  const bias = section("## Bias to action", "## Worktree");
  assert.match(bias, /Act on your recommendation to finish requested work/);
  assert.match(bias, /Respect holds\. Deploy only within approved scope\. Push or merge verified work under confirmed delivery policies without asking again/);
  assert.match(bias, /Ask for missing approvals, irreversible actions, deletion, spending, messages, new public sharing, credential setup or real ambiguity/);
  assert.match(bias, /Batch questions and keep working on independent tasks/);
  assert.match(bias, /try another approach before reporting the block/);
  assert.doesNotMatch(flat, /stop and report|stop for the user's decision|Wait for the choice|stop and say which step/);
  assert.match(flat, /Use `ask_user` only for the decisions in Bias to action/);
  assert.match(flat, /Never finish with unanswered questions buried in prose or `task_complete`/);
});

test("worktree selection protects existing edits without asking", () => {
  assert.match(skill, /git rev-parse --absolute-git-dir/);
  assert.match(skill, /git rev-parse --path-format=absolute --git-common-dir/);
  assert.match(skill, /Different paths mean this is already a worktree/);
  assert.ok(
    skill.indexOf("git fetch origin <default>") < skill.indexOf("git rev-list --count origin/<default>..HEAD == 0"),
    "fetch origin/<default> before evaluating zero-local-commit guard",
  );
  assert.match(skill, /git merge --ff-only origin\/<default>/);
  assert.match(flat, /create a worktree without asking unless the user asked to stay/);
  assert.match(flat, /continuing an existing feature branch with unmerged commits, branch from `HEAD`/);
  assert.match(flat, /Never move or discard existing edits without approval/);
});

test("workflow keeps its order and treats design and readiness skills as inline self-checks", () => {
  const workflow = section("## Workflow", "## Session board");
  let previous = -1;
  for (const stage of ["Understand the change", "Plan and test", "Implement and verify",
    "Review", "Check readiness", "Hand off to `pr`"]) {
    const position = workflow.indexOf(stage);
    assert.ok(position > previous, `workflow order missing or incorrect at ${stage}`);
    previous = position;
  }
  assert.match(workflow, /they never block a direct user request/);
  assert.match(workflow, /If a named skill is missing, do the same check inline, note it, and continue/);
  assert.match(workflow, /\(including `ASK_USER`, `WAIT_OR_REDESIGN`, or "do not proceed"\), fix it or take the simpler design it recommends and continue/);
  assert.match(workflow, /run `gut-check` on the design and apply its recommendation; skip it for smaller routine fixes/);
  assert.match(workflow, /Run `test-doctor fix` on the affected scope, add focused regression tests/);
  assert.match(workflow, /Any failed required test, lint, or build check blocks handoff until fixed/);
  assert.match(workflow, /`pr` owns documentation checks, commit, publication, reviews, CI, and merge/);
  assert.match(workflow, /never stop or go idle while a requested reviewer or required CI check on the current head is pending/);
  assert.match(workflow, /disable it \(`gh pr merge <number> -R <owner\/repo> --disable-auto`\) and confirm it is off/);
  assert.match(workflow, /new issue \(including `issue_tracking=auto`\), file it through `pr`'s Filing issues contract/);
  assert.match(pr, /## Filing issues/);
});

test("review and implementation keep quality and simplicity checks", () => {
  const implement = section("3. **Implement and verify.**", "4. **Review.**");
  const review = section("4. **Review.**", "5. **Check readiness.**");
  assert.match(implement, /as simple as possible while meeting all requirements/);
  assert.match(implement, /Before staging, committing, or rebasing, run `git diff --ignore-cr-at-eol --stat`/);
  assert.match(implement, /restore any untouched CRLF-only files/);
  assert.match(implement, /sweep all consumers, doc comments, and prompt text/);
  for (const concept of ["independent read-only review", "fail-closed external effects", "layer boundaries",
    "simplification candidates", "whole-diff design pass", "Fix confirmed findings, recheck them, and continue"]) {
    assert.ok(review.includes(concept), `review is missing ${concept}`);
  }
});

test("merge choices keep approval safety and forward the user's authorization", () => {
  const merge = section("## Merge choice", "## Workflow");
  assert.match(merge, /Default to `--merge=approval`/);
  assert.match(merge, /`--merge=auto` only when explicitly requested/);
  assert.match(merge, /Standing policies and reviewer approvals do not override approval mode/);
  assert.match(merge, /squash merge and delete the PR branch after merge unless the user explicitly asks/);
  assert.match(merge, /Never merge without required checks and explicit authorization/);
  assert.match(pr, /Default to `--merge=approval`/);
});

test("low-risk steps need no approval while local-main delivery stays explicit", () => {
  assert.match(flat, /Local git setup, builds, tests, dependency or plugin installs through configured feeds, worktrees, and branches need no approval; draft PRs need none when the delivery mode already publishes PRs/);
  assert.match(flat, /explicitly selects `--delivery=local-main` \(never inferred\)/);
  assert.match(flat, /--force-with-lease=refs\/heads\/<default>:<expected_oid>/);
  assert.doesNotMatch(flat, /single-writer merge lock/);
});

test("progress updates stay visible and session board stays opt-in", () => {
  const board = section("## Session board and updates", "## Safety");
  assert.match(board, /only when explicitly requested/);
  assert.match(board, /\[session progress\]\(references\/session-progress\.md\)/);
  assert.match(board, /visible status update/);
  assert.match(board, /empty `assistant\.message`/);
  assert.match(board, /If the delay is rejected, retry the read with a valid delay and the same active `shellId`\. Never restart the active command/);
});

test("published usage preserves the install command and documents finishing behavior", async () => {
  for (const file of ["../README.md", "../../../site/src/content/skills/go.md"]) {
    const text = (await readFile(new URL(file, import.meta.url), "utf8")).replace(/\s+/g, " ");
    assert.match(text, /npx skills add jongio\/skills --skill go --skill gut-check --skill test-doctor --skill pr --skill doc-doctor --skill ready/);
    assert.match(text, /Only `pr` invokes `doc-doctor`/);
    assert.match(text, /approval/);
    assert.doesNotMatch(text, /only `READY` permits handoff/i);
  }
});

test("closeout verifies durable references and respects read-only and failed tracking", () => {
  const exit = flat.split("## Exit criteria")[1];
  assert.match(exit, /Read-only or audit-only: report findings without writes/);
  assert.match(exit, /default off.*visibility.*sanitize evidence.*templates and assignment rules/);
  assert.match(exit, /receipt alone is insufficient.*Recheck uncertain writes before retry.*retain the session with owner and retry action/);
  for (const name of ["closeout-route-actionable-work", "closeout-read-only-audit"]) {
    const scenario = evalSpec.split(`  - name: ${name}\n`)[1].split("\n  - name: ")[0];
    assert.match(scenario, /type: skill-invocation.*required: \[go\].*type: diff-empty.*type: tool-calls.*disallowed:.*archive_session/s);
  }
});

test("evals cover merge modes, design checks that continue, and the publication boundary", () => {
  for (const name of ["default-merge-approval", "auto-merge-handoff", "explicit-approval-override",
    "conflicting-merge-modes", "publication-boundary-runs-full-flow", "gut-check-redesigns-weak-deferred-slice",
    "missing-gut-check"]) {
    assert.ok(evalSpec.includes(`  - name: ${name}\n`), `missing eval ${name}`);
  }
});

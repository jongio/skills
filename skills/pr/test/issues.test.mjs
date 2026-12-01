import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const read = async (file) => (await readFile(new URL(file, import.meta.url), "utf8")).replace(/\r\n/g, "\n");
const skill = await read("../SKILL.md");
const contract = (await read("../references/issue-reconciliation.md").catch((error) => {
  if (error.code === "ENOENT") return "";
  throw error;
})).replace(/\s+/g, " ");
const evalSpec = await read("../evals/pr/eval.yaml");

test("direct PR delivery and go handoffs share pre-merge discovery and post-merge reconciliation", () => {
  const flat = skill.replace(/\s+/g, " ");
  const merge = flat.indexOf("7. **Merge.**");
  const reconcile = flat.indexOf("8. **Reconcile issues.**");
  const inventory = flat.indexOf("Before merge, inventory related issues and record the scope and evidence");
  assert.ok(merge > 0 && reconcile > merge, "reconcile issues after the merge stage");
  assert.ok(inventory > flat.indexOf("4. **Publish.**") && inventory < merge, "inventory issues before the merge stage");
  assert.match(flat, /approvals, the related-issue inventory \(stage 4\), and merge authorization/);
  assert.match(flat, /Before merge, inventory related issues and record the scope and evidence/);
  assert.match(flat, /After confirmed merge, follow \[issue reconciliation\]\(references\/issue-reconciliation\.md\)/);
  assert.match(flat, /If the PR already merged and this run has no unpublished changes, verify its merged head on GitHub, run only stage 7's guarded branch cleanup, then go to stage 8/);
  assert.match(flat, /With unpublished changes, stop and report that the PR merged before they were published/);
  assert.match(flat, /For an already-merged PR without one, rebuild it from GitHub evidence first/);
  assert.match(flat, /A missing or incomplete inventory blocks merge/);
  assert.match(flat, /"merged with issue reconciliation pending"/);
  assert.match(contract, /direct `pr`, a `go` handoff, and resuming an already-merged PR/);
});

test("issue inventory is paginated, repository-qualified, and distinguishes references from delivery scope", () => {
  assert.match(contract, /closing links.*PR body.*handoff.*conversation/);
  assert.match(contract, /Paginate.*linked issues.*comments/);
  assert.match(contract, /`owner\/repo#number`/);
  assert.match(contract, /cross-repository/);
  assert.match(contract, /acceptance criteria.*merged changes.*validation evidence/);
  assert.match(contract, /mere mention.*not.*permission to close/);
  assert.match(contract, /non-default base/);
  assert.match(contract, /Remove.*closing keywords.*partially resolved/);
  assert.match(contract, /Remove.*closing keywords.*reference-only/);
  assert.match(contract, /negated prose.*does not close #N.*GitHub's parser ignores negation/);
  assert.match(contract, /unavailable or incomplete.*not.*no related issues/);
});

test("task and handoff associations survive interruption through a verified GitHub inventory", () => {
  assert.match(contract, /Before merge, persist.*repository-qualified inventory.*scope rationale.*PR body.*PR comment/);
  assert.match(contract, /task-only.*handoff-only/);
  assert.match(contract, /read back.*persisted inventory.*pause merge/);
  assert.match(contract, /Reuse or update.*inventory.*rather than posting duplicates/);
});

test("complete issues are closed only after confirmed delivery and persisted state verification", () => {
  assert.match(contract, /Do not mutate issues before GitHub confirms.*intended head.*merged/);
  assert.match(contract, /Fully resolved.*all acceptance criteria.*evidence/);
  assert.match(contract, /already closed.*verify.*do not.*duplicate/);
  assert.match(contract, /still open.*close.*completed/);
  assert.match(contract, /`gh issue close <number> -R <owner\/repo> --reason completed/);
  assert.match(contract, /Re-read.*state.*comments.*verify.*persisted/);
});

test("partial and uncertain issues preserve outstanding work without guessing or reopening unrelated closures", () => {
  assert.match(contract, /Partially resolved.*keep.*open/);
  assert.match(contract, /merged PR link.*completed work.*remaining acceptance criteria.*next steps/);
  assert.match(contract, /Unknown.*do not close.*blocker/);
  assert.match(contract, /partially resolved, unknown, or reference-only issue.*automatically closed.*reopen.*evidence/);
  assert.match(contract, /unrelated.*closure.*do not reopen/);
  assert.match(contract, /user decision.*before.*reopening/);
});

test("retries avoid duplicate updates and failures remain visibly pending independently of cleanup", () => {
  assert.match(contract, /Before.*write.*re-read.*state.*comments/);
  assert.match(contract, /same merged PR.*remaining work.*reuse.*existing update/);
  assert.match(contract, /timeout.*re-read.*before retrying/);
  assert.match(contract, /permission.*API.*verification.*merged with issue reconciliation pending/);
  assert.match(contract, /Do not retry.*merge.*failed issue update/);
  assert.match(contract, /cleanup.*independent.*issue reconciliation/);
  assert.match(contract, /no related issues.*only.*complete inventory/);
});

test("README and catalog document verified closure, partial progress, recovery, and pending failures", async () => {
  for (const file of ["../README.md", "../../../site/src/content/skills/pr.md"]) {
    const text = (await read(file)).replace(/\s+/g, " ");
    assert.match(text, /related issues/i);
    assert.match(text, /persist.*inventory.*PR body.*PR comment/i);
    assert.match(text, /fully resolved.*closed/);
    assert.match(text, /partial.*open.*remaining work/);
    assert.match(text, /already-merged.*duplicate/);
    assert.match(text, /merged with issue reconciliation pending/);
  }
});

test("capability evals cover complete, partial, unknown, recovery, and unavailable inventory paths", () => {
  for (const name of [
    "post-merge-complete-and-partial-issues",
    "post-merge-issue-retry-and-permission-failure",
    "post-merge-unknown-and-cross-repository-issues",
    "pre-merge-partial-closing-link",
  ]) {
    const scenario = evalSpec.split(`  - name: ${name}\n`)[1]?.split("\n  - name: ")[0];
    assert.ok(scenario, `missing capability scenario: ${name}`);
    assert.match(scenario, /type: diff-empty/);
    assert.match(scenario, /type: skill-invocation/);
    assert.match(scenario, /required: \[pr\]/);
    assert.match(scenario, /Score 1/);
  }
});

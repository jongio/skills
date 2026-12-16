import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const skill = (await readFile(new URL("../SKILL.md", import.meta.url), "utf8"))
  .replace(/\r\n/g, "\n");
const body = skill.replace(/^---\n[\s\S]*?\n---\n/, "");
const evalSpec = await readFile(
  new URL("../evals/project-setup/eval.yaml", import.meta.url),
  "utf8",
);

test("portable skill frontmatter and section structure stay valid and concise", () => {
  const frontmatter = skill.match(/^---\n([\s\S]*?)\n---/);
  assert.ok(frontmatter);
  const keys = [...frontmatter[1].matchAll(/^([a-z][a-z-]*):/gm)].map((match) => match[1]);
  assert.deepEqual(keys, ["name", "description", "metadata"]);
  assert.match(frontmatter[1], /^name: project-setup$/m);
  assert.match(frontmatter[1], /^  version: "[^"\r\n]+"$/m);
  for (const heading of ["Workflow", "Safety", "Exit Criteria"]) {
    assert.ok(skill.includes(`## ${heading}`), `missing ${heading} section`);
  }
  assert.ok(Math.ceil(body.length / 4) <= 5000, "keep the skill body below 5,000 tokens");
  assert.ok(
    Math.max(...body.split("\n").map((line) => line.length)) <= 120,
    "wrap instructions instead of packing lines",
  );
  assert.doesNotMatch(skill, /[\u2013\u2014]/, "use ASCII hyphens instead of Unicode dashes");
  assert.doesNotMatch(skill, /[A-Za-z]:\\Users\\|\/Users\/[A-Za-z]/, "no workstation paths");
});

test("workflow covers delivery_mode, project_config/project_queue, automations, and safety gates", () => {
  const normalized = skill.replace(/\s+/g, " ");
  for (const phrase of [
    "repos_json",
    "code_root",
    "worktree_root",
    "list_repositories",
    "delivery_mode",
    "issue_tracking",
    "issue_tracking_repos_json",
    "issue_ref",
    "independent of `delivery_mode`",
    "pr_copilot_review",
    "pr_reviewers_json",
    "local-main",
    "local_push_policy",
    "merge_policy",
    "release_freeze",
    "worker_mode",
    "worker_agent",
    "omits `kickoff.agent`",
    "scripts/project-state.mjs",
    "references/schema-and-queries.md",
    "project_schema_meta",
    "project_decisions",
    "project_locks",
    "project_queue_context",
    "device_waitlist",
    "requested_at",
    "queued_at",
    "wide-column `project_config`",
    "PRAGMA table_info",
    "Auto-migrate legacy schemas on re-run",
    "ALTER TABLE project_queue ADD COLUMN",
    "update_project_memory",
    "pinning the coordinator itself to one steady model",
    "Raise the `ask_user` bar",
    "references/decisions-and-questions.md",
    "references/recovery-and-scheduling.md",
    "references/platform-limitations.md",
    "repo_standards_digest",
    "Low-overhead discipline:",
    "project-state.mjs recover",
    "decision-claim",
    "approval_scope",
    "preserve `request_id`",
    "ad-hoc side tables",
    "project_config",
    "project_queue",
    "project-state.json",
    "manager_sweep",
    "architect_automation",
    "max_parallel_workers",
    "model_routing_json",
    "reasoning_effort",
    "context_tier",
    "reusing the existing worker session",
    "--force-with-lease",
    "without a duplicate `ask_user` prompt",
    "relay_user_message",
    "exclude the faulty branch",
    "answer_session_input",
    "reuse the existing audit session instead of spawning a second similarly named audit session",
    "Make every `ask_user` card self-contained in the field itself:",
    "first drain every independent autonomous action that does not depend on the user's answer",
    "save_session_automation",
    "list_sessions_and_chats",
    "Never infer `local-main`",
    "Preserve existing `project_queue` entries",
    "live rendered test harness",
    "no live runner",
    "accepted_unverified_ui_platforms_json",
    'input: { scope: "fleet" }',
    'notify_on_idle: "always"',
    "zero noise",
    "Never run `/queue` tasks inline",
    "compares the selected target ref's OID against the last successfully swept target ref OID",
    "forbid skipping required test, size, or provenance suites",
    "Cross-repo delivery:",
    "avoiding duplicate launches",
    "verify the integrated cross-repo outcome",
    "Assertive backlog & continuous queue draining:",
    "bias toward parallel worktrees",
    "explicit file-exclusion boundaries",
    "oldest-first (FIFO)",
    "health-gated",
    "structured repo backlogs",
    "Assertive auto-archiving",
    "confirms the child is `idle` (never archive a `busy` child on an interim `handoff`)",
    "git rev-list --count origin/<default>..HEAD == 0",
    "git merge-base --is-ancestor",
    "merged PR matching the child's exact `HEAD` OID",
    "capped at 1 revision pass on original findings",
    "skip extra coordinator `architect` review for docs-only or small (<50-line) localized fixes",
    "Do not auto-archive read-only audit, review, planning, or research chats that returned actionable findings",
    "worktree-local background build daemons",
    "archive_session",
  ]) {
    assert.ok(normalized.includes(phrase), `missing required guidance: ${phrase}`);
  }
});

test("evals cover PR default setup, local-main personal setup, re-run preservation, and legacy schema upgrade", () => {
  for (const name of [
    "setup-org-repo-pr-mode",
    "setup-personal-local-main-mode",
    "rerun-setup-preserves-queue-and-repo",
    "upgrade-legacy-schema-safely",
    "deduplicate-decisions-and-respect-approval-scope",
    "recover-after-compaction-and-drain-ready-work",
  ]) {
    assert.ok(evalSpec.includes(`  - name: ${name}\n`), `missing eval stimulus ${name}`);
  }
});

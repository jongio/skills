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
    "wide-column `project_config`",
    "PRAGMA table_info",
    "Auto-migrate legacy schemas on re-run",
    "ALTER TABLE project_queue ADD COLUMN",
    "update_project_memory",
    "pinning the coordinator itself to one steady model",
    "Raise the `ask_user` bar:",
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
    "Proactive PM/dev-lead overlap & root-cause auditing:",
    "git -C <worktree> status --porcelain",
    "git -C <worktree> diff --name-only origin/<default>...HEAD",
    "without waiting for the user to prompt",
    "assign one canonical owner per shared file",
    "Include this read-only overlap audit in `manager_sweep`",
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
    "git worktree prune",
    '--reason "not planned"',
    "spawned without `notify_on_idle`",
    "deduplicates and files GitHub issues directly for concrete verified findings when `issue_tracking=auto`",
    "excluding `ready_to_merge`/`done` rows and branches whose exact `HEAD` already matches a merged PR",
    "including read-only research, audit, and triage sessions",
    "Never call `relay_session_input` or bubble a child session's `ask_user` prompt up to the main coordinator",
    "each child asks the user directly in its own session so the main session never hangs waiting",
    "Launch repo-scoped audits and investigations in an isolated `worktree`",
    'pass `workspace_type: "worktree"` explicitly, and when an `origin` remote exists fetch `origin/<default>` and fast-forward clean local `<default>` before spawning',
    "never halt worktree launches: keep launching non-overlapping queued items asynchronously in isolated `worktree` sessions",
    "prefix active-release session names within 40 chars",
    "rename_session(force: true)",
    "release_orchestration",
    "active_release_scope",
    "automatically audits merged-since-last-release",
    "include it in the current release or wait until after the release",
    "delivery-mode drift",
  ]) {
    assert.ok(normalized.includes(phrase), `missing required guidance: ${phrase}`);
  }
});

test("step 2 explicitly prompts for 1h architect cadence and model reasoning_effort and context_tier", () => {
  const step2Match = skill.match(/2\. \*\*Confirm settings[\s\S]*?(?=\n3\. \*\*Persist canonical)/);
  assert.ok(step2Match, "missing Step 2 confirm settings section");
  const step2 = step2Match[0].replace(/\s+/g, " ");

  const archMatch = step2.match(/`architect_automation`:[\s\S]*?(?=- `session_board`:)/);
  assert.ok(archMatch, "missing architect_automation guidance in Step 2");
  const archSection = archMatch[0];
  for (const cadence of ["`off`", "`1h`", "hourly", "`every_minutes: 60`", "`daily`", "`weekly`"]) {
    assert.ok(
      archSection.includes(cadence),
      `architect_automation in Step 2 missing cadence option: ${cadence}`,
    );
  }

  const modelMatch = step2.match(/\*\*`model_routing`\*\*[\s\S]*?(?=- \*\*Host-unavailable UI platforms)/);
  assert.ok(modelMatch, "missing model_routing guidance in Step 2");
  const modelSection = modelMatch[0];
  for (const phrase of [
    "prompt explicitly for `model`",
    "`reasoning_effort` (filtered to the chosen model's supported levels from the live spawn schema)",
    "context window (`context_tier`: `default` vs. `long_context`, when supported)",
    "alongside model selection rather than leaving them implicit",
    "model_routing_json",
  ]) {
    assert.ok(
      modelSection.includes(phrase),
      `model_routing in Step 2 missing explicit prompt requirement: ${phrase}`,
    );
  }
});

test("evals cover PR default setup, local-main personal setup, and re-run preservation", () => {
  for (const name of [
    "setup-org-repo-pr-mode",
    "setup-personal-local-main-mode",
    "rerun-setup-preserves-queue-and-repo",
  ]) {
    assert.ok(evalSpec.includes(`  - name: ${name}\n`), `missing eval stimulus ${name}`);
  }
});

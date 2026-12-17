import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const skill = (await readFile(new URL("../SKILL.md", import.meta.url), "utf8"))
  .replace(/\r\n/g, "\n");
const body = skill.replace(/^---\n[\s\S]*?\n---\n/, "");
const readme = (await readFile(new URL("../README.md", import.meta.url), "utf8"))
  .replace(/\r\n/g, "\n");
const velocityAudit = (
  await readFile(new URL("../references/velocity-audit.md", import.meta.url), "utf8")
).replace(/\r\n/g, "\n");
const managerSweep = (
  await readFile(new URL("../references/manager-sweep.md", import.meta.url), "utf8")
).replace(/\r\n/g, "\n");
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
    "Never auto-archive research, review, doc-analysis, planning, or audit sessions",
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

test("evals cover PR default setup, local-main personal setup, re-run preservation, velocity audit, and manager_sweep", () => {
  for (const name of [
    "setup-org-repo-pr-mode",
    "setup-personal-local-main-mode",
    "rerun-setup-preserves-queue-and-repo",
    "velocity-bottleneck-audit-recommendations",
    "manager-sweep-stragglers-release-hold-and-stale-manual",
    "tiered-effort-touched-path-and-wsl-health-gating",
  ]) {
    assert.ok(evalSpec.includes(`  - name: ${name}\n`), `missing eval stimulus ${name}`);
  }
});

test("manager_sweep runs out-of-band and forbids inline main-chat scheduling", () => {
  const normalizedSkill = skill.replace(/\s+/g, " ");
  const normalizedReadme = readme.replace(/\s+/g, " ");

  for (const phrase of [
    "Never schedule `manager_sweep` inline (`inline: true` or directly on the main coordinator)",
    'execution: "coordinator_subagent"',
    "dedicated child without `notify_on_idle`",
    "messaging the coordinator via `send_session_message` only on findings/actions",
    "`manager_session_id`",
    "migrate legacy inline `manager_sweep` off the main session",
  ]) {
    assert.ok(normalizedSkill.includes(phrase), `SKILL.md missing background manager_sweep contract: ${phrase}`);
  }

  for (const phrase of [
    'execution: "coordinator_subagent"',
    "dedicated child session without `notify_on_idle`",
    "never `inline: true` on the main coordinator chat",
  ]) {
    assert.ok(normalizedReadme.includes(phrase), `README.md missing background manager_sweep note: ${phrase}`);
  }

  assert.doesNotMatch(
    evalSpec,
    /inline 15-minute Manager sweep|15-minute inline Manager sweep/i,
    "eval.yaml must not request an inline Manager sweep on the main chat",
  );
  assert.match(evalSpec, /coordinator_subagent/, "eval.yaml must cover out-of-band Manager sweep execution");
});

test("execution velocity and bottleneck audit covers signals, ask_user proposals, and measurable switch timestamps", async () => {
  const normalizedSkill = skill.replace(/\s+/g, " ");
  const normalizedVelocity = velocityAudit.replace(/\s+/g, " ");

  for (const phrase of [
    "post_rebase_checks",
    "post_rebase_checks` (plus its fail-closed full-suite fallback for overlapping files, schemas, manifests/lockfiles, shared contracts, or unverified disjointness)",
    "touched-path",
    "[velocity audit](references/velocity-audit.md)",
    "Velocity & bottleneck audits",
    "short-circuits silently when unchanged unless a live velocity stall exists",
    "write tuning updates atomically with matching millisecond UTC `updated_at`/`changed_at` in `velocity_tuning_history_json` (`project_config`)",
    "never mutate config silently",
  ]) {
    assert.ok(normalizedSkill.includes(phrase), `SKILL.md missing velocity contract: ${phrase}`);
  }

  assert.ok(
    Math.max(...velocityAudit.split("\n").map((line) => line.length)) <= 120,
    "wrap velocity-audit.md lines to <= 120 chars",
  );
  assert.doesNotMatch(velocityAudit, /[\u2013\u2014]/, "use ASCII hyphens in velocity-audit.md");
  assert.doesNotMatch(
    velocityAudit,
    /[A-Za-z]:\\Users\\|\/Users\/[A-Za-z]/,
    "no workstation paths in velocity-audit.md",
  );

  for (const phrase of [
    "Reasoning-effort drag and spinning turns:",
    "Context-window (`context_tier`) pressure:",
    "Redundant post-rebase verification:",
    "Queue, merge-lock, and retry/polling bottlenecks:",
    'post_rebase_checks: "touched-path"',
    "Never mutate `model_routing_json`, `post_rebase_checks`, or concurrency defaults silently.",
    "self-contained `ask_user` card",
    "Tier `reasoning_effort` by workload:",
    "Right-size `context_tier`:",
    "Tune `post_rebase_checks`:",
    "Unstick queue and spin bottlenecks:",
    "velocity_tuning_history_json",
    "RFC 3339 UTC",
    "one atomic update",
    "changed_at < created_at <= next_changed_at",
    "root or nested",
    "disjointness cannot be established",
    "avoid ad-hoc side tables",
  ]) {
    assert.ok(
      normalizedVelocity.includes(phrase),
      `velocity-audit.md missing required guidance: ${phrase}`,
    );
  }

  assert.match(
    normalizedVelocity,
    /verified disjoint rebases, while overlapping files, shared contracts, schemas, any manifest or lockfile \(root or nested\), or any rebase where disjointness cannot be established still require the full suite/,
    "velocity-audit.md must tie touched-path mode to fail-closed full-suite fallbacks",
  );
  assert.match(
    normalizedVelocity,
    /Write the updated key and its `velocity_tuning_history_json` record together in one atomic update .* millisecond-precision RFC 3339 UTC timestamp \(`YYYY-MM-DDTHH:MM:SS\.sssZ`\) for both `updated_at` and `changed_at`/,
    "velocity-audit.md must require atomic config + history writes with matching millisecond UTC timestamps",
  );
  assert.match(
    normalizedVelocity,
    /bounding each cohort between adjacent changes to the same setting \(`changed_at < created_at <= next_changed_at`, or present when no later switch exists\), verifying effective spawn settings match `after` for every included session, and excluding in-flight sessions/,
    "velocity-audit.md must bound cohorts between adjacent switches and verify effective spawn settings for every session",
  );

  const root = new URL("../", import.meta.url);
  for (const [docPath, text] of [
    ["../SKILL.md", skill],
    ["../README.md", readme],
    ["../references/velocity-audit.md", velocityAudit],
    ["../references/manager-sweep.md", managerSweep],
  ]) {
    for (const [, target] of text.matchAll(/\[[^\]]+\]\(([^)]+)\)/g)) {
      if (/^(?:https?:|#)/.test(target)) continue;
      const url = new URL(target.split("#")[0], new URL(docPath, import.meta.url));
      assert.ok(url.href.startsWith(root.href), `Link escapes skill: ${target}`);
      await readFile(url);
    }
  }
});

test("manager_sweep checklist, done straggler archiving, post-disposition audits, and release-hold auto-drain", () => {
  const normalizedSkill = skill.replace(/\s+/g, " ");
  const normalizedSweep = managerSweep.replace(/\s+/g, " ");

  assert.ok(
    Math.max(...managerSweep.split("\n").map((line) => line.length)) <= 120,
    "wrap manager-sweep.md lines to <= 120 chars",
  );
  assert.doesNotMatch(managerSweep, /[\u2013\u2014]/, "use ASCII hyphens in manager-sweep.md");
  assert.doesNotMatch(
    managerSweep,
    /[A-Za-z]:\\Users\\|\/Users\/[A-Za-z]/,
    "no workstation paths in manager-sweep.md",
  );

  for (const phrase of [
    "[manager sweep](references/manager-sweep.md)",
    "even when `release_freeze` is `off`",
    "explicit release-hold linkage (or `depends_on` on the release-cut item)",
    "auto-drain it once the linked release-cut item reaches terminal `done`/`cancelled` (and any `active_release_scope` clears)",
    "report held `ready_to_merge` items plus blocked downstream counts in sweeps when non-zero",
    "reconcile all unarchived coordinated children (from `list_sessions_and_chats`/`get_sessions_status`) whose `project_queue` row is `done` or `cancelled` (excluding scheduled automation and research/review/doc-analysis/planning/audit sessions)",
    "instead of excluding `done` rows from sweep checks",
    "verified-merged PR/code worktree",
    "an unused zero-turn duplicate stub",
    "Never auto-archive research, review, doc-analysis, planning, or audit sessions",
    "even after `ask_user`, filing a tracking issue, or zero Git edits",
    "Keep an audit/planning row non-terminal while actionable findings await `ask_user` or same-worktree fixes remain unmerged",
    "once dispositioned with no unmerged work, mark `done`/`cancelled` and keep the session unarchived",
    'Child sessions must never report "ready to archive" on research, review, doc-analysis, planning, or audit handoffs',
    "when `archive_session` is unavailable and all 3 checks pass, remove verified merged worktrees",
    "flag stale `queued` items requiring manual/human action (such as physical-device checks) so they do not sit silently unlaunched",
    "staying silent with zero noise on clean no-op sweeps",
  ]) {
    assert.ok(normalizedSkill.includes(phrase), `SKILL.md missing lifecycle/sweep contract: ${phrase}`);
  }
  assert.doesNotMatch(
    normalizedSkill,
    /zero-edit dispositioned/i,
    "SKILL.md must not allow auto-archiving zero-edit dispositioned sessions",
  );

  for (const phrase of [
    "## 1. Overlap and Execution Velocity Checks",
    "## 2. `ready_to_merge` Drain and Release-Hold Verification",
    "## 3. `done`/`cancelled` Straggler Cleanup and Research/Audit Retention",
    "## 4. Stale Manual-Only `queued` Items",
    "[velocity audit](velocity-audit.md)",
    "`<default>...HEAD` in local-only repos",
    "mark the `project_queue` row `done` (or `cancelled` if declined) while keeping the session open and unarchived until the user explicitly asks to archive it",
    "Zero open work or undispositioned findings remain, and zero pending inputs/questions or attached automations exist.",
    "even when `release_freeze` is `off` or `release_orchestration` is `manual`",
    "preserving active release-hold `depends_on` edges",
    "explicit release-hold linkage",
    "only after the linked release-cut item reaches terminal `done`/`cancelled`",
    "blocked downstream queue counts",
    "excluding scheduled automation sessions",
    "excluding research, review, doc-analysis, planning, and audit sessions",
    "local `<default>` in local-only repos",
    "verify the 3-part archive gate",
    "a verified-merged PR/code worktree",
    "an unused zero-turn duplicate stub",
    "Never auto-archive research, review, doc-analysis, planning, or audit sessions automatically (even after the user responds to `ask_user`, files a tracking issue, or the worktree has zero Git edits) - keep them open until the user explicitly asks to archive them",
    "Keep an audit or planning row non-terminal (do not mark it `done`) while any actionable finding still awaits user disposition via `ask_user` (including partial dispositions) or while approved same-worktree fixes have an unmerged implementation PR or commits",
    "Once all actionable findings are dispositioned and no same-worktree implementation work remains unmerged, mark the row `done` (or `cancelled` if declined) and leave the session unarchived",
    'Child sessions must never report "ready to archive" on research, review, doc-analysis, planning, or audit handoffs',
    "physical-device verification",
  ]) {
    assert.ok(
      normalizedSweep.includes(phrase),
      `manager-sweep.md missing required checklist guidance: ${phrase}`,
    );
  }
  assert.doesNotMatch(
    normalizedSweep,
    /zero-edit dispositioned/i,
    "manager-sweep.md must not allow auto-archiving zero-edit dispositioned sessions",
  );
});

test("manager_sweep and SKILL.md reconcile live GitHub PR state for idle PR-mode workers", () => {
  const normalizedSkill = skill.replace(/\s+/g, " ");
  const normalizedSweep = managerSweep.replace(/\s+/g, " ");

  for (const phrase of [
    "Live GitHub PR state reconciliation (PR mode):",
    "idle `in_progress` and `ready_to_merge` workers when `delivery_mode=pr`",
    "gh pr view --json",
    "`state`, `isDraft`, `reviewDecision`, `reviewRequests`, `statusCheckRollup`, `mergeStateStatus`, `headRefOid`",
    "paginated `gh api graphql` / `--paginate` reads for `reviews`",
    "PR conversation `comments`, and unresolved `reviewThreads`",
    "Wake the worker via `send_session_message` if CI is still running without an external gate, if CI failed, if new review comments, review-body findings, PR conversation comments, or unresolved `reviewThreads` appeared, or if merge conflicts arose",
    "Verify current-head completion for every expected reviewer (empty `reviewRequests` and matching submitted reviews on `headRefOid`, not aggregate `reviewDecision` alone), zero unresolved `reviewThreads` or undispositioned review/conversation feedback, and a fresh readiness check on `headRefOid`",
    "Only when checks, expected current-head reviews, approvals, feedback disposition, and fresh readiness are clear, `isDraft` is `false`, and no active release-hold linkage blocks it, advance to the merge gate (`ask_user` under `merge_policy=ask` or per-repo single-writer merge lock under `merge_policy=auto`)",
    "When `state` is `MERGED` or `CLOSED`, check `git status` and compare local `HEAD` against the PR's `headRefOid` before marking the row terminal",
    "if unpushed local commits diverge from `headRefOid`, keep the row non-terminal and confirm via `ask_user` before marking terminal or archiving",
    "confirmed `cancelled` closed PR whose `headRefOid` matches the child's exact `HEAD` OID",
    "Stay silent when an idle PR worker is legitimately waiting on an external maintainer workflow approval or review",
  ]) {
    assert.ok(
      normalizedSweep.includes(phrase),
      `manager-sweep.md missing live PR reconciliation guidance: ${phrase}`,
    );
  }

  for (const phrase of [
    "idle `in_progress`/`ready_to_merge` PR-mode workers",
    "gh pr view --json",
    "`state`, `isDraft`, `reviewDecision`, `reviewRequests`, `statusCheckRollup`, `mergeStateStatus`, `headRefOid`",
    "paginated `gh api graphql` / `--paginate` reads for `reviews`, `comments`, and unresolved `reviewThreads`",
    "wake via `send_session_message` if CI runs without an external gate, CI failed, new review/conversation comments or threads arrived, or merge conflicts arose",
    "advance non-draft, unheld PRs to the merge gate (`ask_user` under `merge_policy=ask` or single-writer merge lock under `merge_policy=auto`) only once checks, approvals, current-head expected reviews (not `reviewDecision` alone), feedback disposition, and fresh readiness clear",
    "on `MERGED`/`CLOSED`, verify clean `HEAD == headRefOid` before marking `done`/`cancelled` and archiving under the 3-part gate (else keep non-terminal and confirm via `ask_user`)",
    "a confirmed `cancelled` closed PR whose `headRefOid` matches `HEAD` with zero unpushed commits",
    "stay silent on clean external waits",
  ]) {
    assert.ok(
      normalizedSkill.includes(phrase),
      `SKILL.md missing live PR reconciliation guidance: ${phrase}`,
    );
  }
});

test("tiered effort defaults, touched-path default, queue columns, and WSL health gating", () => {
  const normalizedSkill = skill.replace(/\s+/g, " ");
  const normalizedReadme = readme.replace(/\s+/g, " ");
  const normalizedVelocity = velocityAudit.replace(/\s+/g, " ");

  for (const phrase of [
    "Default `worker.reasoning_effort` to `medium` when supported, keep `coordinator` and `architect` at `high`, and support optional `worker_high` at `high`",
    "`post_rebase_checks` defaults to `touched-path`",
    "failing closed to `full` for overlapping files, schemas, manifests/lockfiles, shared contracts, or unverified disjointness",
    "resource_locks TEXT DEFAULT '[]'",
    "reasoning_effort TEXT DEFAULT ''",
    "`resource_locks`, `reasoning_effort`",
    "project_queue.resource_locks",
    "recording `reasoning_effort` per queued task",
    "WSL `/tmp` free space and VM memory headroom",
  ]) {
    assert.ok(
      normalizedSkill.includes(phrase),
      `SKILL.md missing tiered-effort/WSL contract: ${phrase}`,
    );
  }

  for (const phrase of [
    "defaulting `worker.reasoning_effort` to `medium`",
    "optional `worker_high`",
    "Defaults `post_rebase_checks` to `touched-path`",
    "WSL `/tmp` free space and VM memory headroom",
    "`reasoning_effort` and `resource_locks`",
  ]) {
    assert.ok(
      normalizedReadme.includes(phrase),
      `README.md missing tiered-effort/WSL note: ${phrase}`,
    );
  }

  for (const phrase of [
    "Default routine worker `reasoning_effort` to `medium`",
    "optional `worker_high`",
    "project_queue.reasoning_effort",
    "Use `touched-path` (default) over `full`",
  ]) {
    assert.ok(
      normalizedVelocity.includes(phrase),
      `velocity-audit.md missing tiered-effort/touched-path note: ${phrase}`,
    );
  }
});

test("architect CI completion tracking, CI latency/flakes, ref-pinned reads, long_context, prompt refresh, and purpose", () => {
  const normalizedSkill = skill.replace(/\s+/g, " ");
  const normalizedReadme = readme.replace(/\s+/g, " ");
  const normalizedVelocity = velocityAudit.replace(/\s+/g, " ");

  for (const phrase of [
    "last_ci_run_id",
    "last_ci_status",
    "last_ci_conclusion",
    "last_ci_checked_oid",
    "any applicable remote default-branch CI workflow is not `completed` + passing or unaudited",
    "re-checking `queued`/`in_progress` on unchanged OID, diagnosing failed logs with `file:line`, and auditing newly completed runs' latency/flakes before returning silently",
    "without `git fetch` in read-only multi-repo sessions, checks `origin/<default>` via `gh api`/`git ls-remote`, compares `git -C <local_path> rev-parse HEAD` to `audited_oid`, and reads at `audited_oid` (`gh api .../contents/<path>?ref=<oid>` or `git show <oid>:<path>`) unless `HEAD == audited_oid` and cited paths are clean",
    'context_tier: "long_context"',
    "targeted per-file diffs over full raw patches for long-lived multi-repo sessions",
    'purpose: "handoff"',
    'purpose: "error"',
    "default-branch CI latency/over-triggering/repeat flakes",
    "durations, queue waits, broad path gates, duplicate builds, runner throttling -> `ci-doctor` or queue `ratchet=true`",
    "on `/project-setup` re-runs, refresh existing `architect_automation` and `manager_sweep` prompts via persisted automation IDs so upgraded sweep contracts take effect, noting when a fresh session is needed for updated agent/skill definitions",
  ]) {
    assert.ok(
      normalizedSkill.includes(phrase),
      `SKILL.md missing architect CI/ref-pin/prompt-refresh contract: ${phrase}`,
    );
  }

  for (const phrase of [
    "Default-branch CI latency, over-triggering, and repeat flakes:",
    "queue wait spikes",
    "overly broad path gates",
    "duplicate build passes",
    "runner resource throttling",
    "repeat job flakes",
    "Delegate deep CI diagnosis or workflow hardening to `ci-doctor` or queue a concrete optimization/ratchet item (`ratchet=true`), staying silent when CI is green and within normal duration",
    'recommend `context_tier: "long_context"` (when supported) and targeted per-file diffs over dumping full raw patches for long-lived multi-repo `architect_automation` sessions',
  ]) {
    assert.ok(
      normalizedVelocity.includes(phrase),
      `velocity-audit.md missing CI latency/flake or long_context guidance: ${phrase}`,
    );
  }

  for (const phrase of [
    "last_ci_run_id",
    "ref-pinned reads at `audited_oid`",
    'purpose: "handoff"',
    "refreshing saved automation prompts on `/project-setup` re-runs",
    "default-branch CI latency, over-triggering, and repeat job flakes",
  ]) {
    assert.ok(
      normalizedReadme.includes(phrase),
      `README.md missing architect CI/ref-pin/prompt-refresh note: ${phrase}`,
    );
  }

  assert.ok(
    evalSpec.includes("  - name: architect-ci-tracking-ref-pin-and-prompt-refresh\n"),
    "eval.yaml missing architect-ci-tracking-ref-pin-and-prompt-refresh stimulus",
  );
});

test("idempotent pre-spawn dedup guard and owner_session_id persistence in SKILL.md, manager-sweep.md, and README.md", () => {
  const normalizedSkill = skill.replace(/\s+/g, " ");
  const normalizedSweep = managerSweep.replace(/\s+/g, " ");
  const normalizedReadme = readme.replace(/\s+/g, " ");

  for (const phrase of [
    "Idempotent pre-spawn dedup:",
    "persist `project_queue` rows before `create_session`",
    "immediately before each `create_session`, check live `list_sessions_and_chats` / `get_sessions_status` for an active/idle child matching this Project-scoped `Q-ID` (authoritative; allow non-empty `issue_ref`/`request_token` fallback only after confirming the same logical item and rejecting conflicting or terminal queue owners) and adopt its `owner_session_id` instead of spawning a duplicate",
    "stamp the Project-scoped `Q-ID` in discoverable child metadata at creation (e.g., `create_session` `name`) and persist `owner_session_id` into `project_queue` immediately after each spawn (reconciling orphaned zero-turn duplicates on sweep)",
  ]) {
    assert.ok(
      normalizedSkill.includes(phrase),
      `SKILL.md missing pre-spawn dedup contract: ${phrase}`,
    );
  }

  for (const phrase of [
    "verify the row is persisted in `project_queue`",
    "check live `list_sessions_and_chats` / `get_sessions_status` for an active/idle child matching this Project-scoped `Q-ID` (authoritative; allow non-empty `issue_ref`/`request_token` fallback only after confirming the same logical item and rejecting conflicting or terminal queue owners) and adopt its `owner_session_id` instead of spawning a duplicate",
    "stamp the Project-scoped `Q-ID` in discoverable child metadata at creation (e.g., `create_session` `name`)",
    "persist `owner_session_id` into `project_queue` immediately after each spawn (reconciling orphaned zero-turn duplicates under the 3-part archive gate below)",
  ]) {
    assert.ok(
      normalizedSweep.includes(phrase),
      `manager-sweep.md missing pre-spawn dedup contract: ${phrase}`,
    );
  }

  for (const phrase of [
    "idempotent pre-spawn deduplication",
    "persist `project_queue` rows before `create_session`",
    "authoritative Project-scoped `Q-ID` match - allowing non-empty `issue_ref`/`request_token` fallback only for the same logical item while rejecting conflicting or terminal owners - to adopt `owner_session_id` instead of duplicating",
    "stamp the Project-scoped `Q-ID` in discoverable child metadata at creation",
    "persist `owner_session_id` immediately after each spawn",
  ]) {
    assert.ok(
      normalizedReadme.includes(phrase),
      `README.md missing pre-spawn dedup note: ${phrase}`,
    );
  }
});

test("coordinator pr-mode merge-lock instructions forbid --delete-branch in SKILL.md and manager-sweep.md", () => {
  const normalizedSkill = skill.replace(/\s+/g, " ");
  const normalizedSweep = managerSweep.replace(/\s+/g, " ");

  for (const [label, content] of [
    ["SKILL.md", normalizedSkill],
    ["manager-sweep.md", normalizedSweep],
  ]) {
    for (const phrase of [
      "in `pr` mode, coordinator merge-lock messages must run `gh pr merge <number> -R <owner/repo> --<strategy> --match-head-commit <full-head-OID>` without `--delete-branch`",
      "leaving guarded post-merge remote ref cleanup to `pr` stage 7 and worktree cleanup to `archive_session`",
    ]) {
      assert.ok(
        content.includes(phrase),
        `${label} missing pr-mode merge-lock --delete-branch guard: ${phrase}`,
      );
    }
    assert.doesNotMatch(
      content,
      /gh pr merge [^\n`]*--delete-branch/,
      `${label} must not show gh pr merge with --delete-branch`,
    );
  }
});

test("GitHub Merge Queue reconciliation and eviction recovery in SKILL.md, manager-sweep.md, and README.md", () => {
  const normalizedSkill = skill.replace(/\s+/g, " ");
  const normalizedSweep = managerSweep.replace(/\s+/g, " ");
  const normalizedReadme = readme.replace(/\s+/g, " ");

  for (const phrase of [
    "Merge Queue `mergeQueueEntry` and `isInMergeQueue` in the same GraphQL response",
    "GitHub Merge Queue reconciliation:",
    "Evaluate live queue membership before every PR drain (including intake) and before the generic wake and merge rules below, skipping active entries",
    "active `mergeQueueEntry` (`isInMergeQueue: true`) while `state` remains `OPEN`",
    "treat it as enqueued and stay silent even if a check fails while GitHub is still processing the entry: do not wake the worker, emit duplicate `ask_user` merge prompts, re-enqueue via `gh pr merge`, mark `done`, delete remote branches, or archive the session prematurely",
    "keep the worker or a quiet follow-up owner tracking admitted PRs until they reach `MERGED`, `CLOSED`, or removal",
    "verify the base branch's configured queue merge method matches the authorized strategy and hold the PR if it differs or cannot be verified",
    "allow multiple approved PRs to be enqueued in order after confirming the preceding PR has an active `mergeQueueEntry` or has already reached `MERGED`",
    "Once an admitted PR is no longer queued (`mergeQueueEntry: null` / `isInMergeQueue: false` while still `OPEN` after admission), inspect the latest removal event/reason (using `DIRTY`/`CONFLICTING` or failed queue checks to diagnose the confirmed removal, not as proof of eviction while still queued)",
    "hold manually removed PRs until explicitly released",
    "wake the worker via `send_session_message` to rebase or fix the failing checks and require fresh readiness before re-enqueueing",
    "Reconcile `done`, atomic expected-OID remote branch cleanup (delegated to `pr` stage 7 to honor any keep-branch choice when not auto-deleted by GitHub), and the 3-part archive gate ONLY after `state: MERGED`",
  ]) {
    assert.ok(
      normalizedSweep.includes(phrase),
      `manager-sweep.md missing Merge Queue contract: ${phrase}`,
    );
  }

  for (const phrase of [
    "`mergeQueueEntry`/`isInMergeQueue`",
    "Merge Queue: check membership before wake/merge (silent while active/`OPEN`)",
    "verify queue method matches strategy (hold if mismatch/unverified)",
    "confirm prior admission/`MERGED` before next",
    "wake on confirmed eviction (`mergeQueueEntry: null` after admission; diagnose via `DIRTY`/`CONFLICTING`/failed checks)",
    "`done` + atomic expected-OID cleanup + 3-part archive only on `state: MERGED`",
  ]) {
    assert.ok(
      normalizedSkill.includes(phrase),
      `SKILL.md missing Merge Queue contract: ${phrase}`,
    );
  }

  assert.ok(
    normalizedReadme.includes("Merge Queue `mergeQueueEntry`/`isInMergeQueue` and eviction recovery"),
    "README.md missing Merge Queue reconciliation note",
  );
});

test("merge_group CI monitoring and fix-ownership deduplication in SKILL.md, manager-sweep.md, and README.md", () => {
  const normalizedSkill = skill.replace(/\s+/g, " ");
  const normalizedSweep = managerSweep.replace(/\s+/g, " ");
  const normalizedReadme = readme.replace(/\s+/g, " ");

  for (const phrase of [
    "`merge_group` CI monitoring and fix-ownership deduplication:",
    "Inspect recent failed `merge_group` workflow runs alongside default-branch (`push`) CI runs during scheduled sweeps, pinning CI diagnostic source/diff reads for failed `merge_group` runs to the failed run's `head_sha` (keeping the default-branch sweep checkpoint separate)",
    "Before queuing or launching any CI/flake repair, skip historical failures already resolved by completed or merged fixes or recorded resolutions, and check whether anyone is already working on the failure across active `project_queue` items, open PRs with actual non-empty diffs (ignoring 0-file draft placeholders), and assigned open issues",
    "If unowned, queue/launch a `ratchet=true` fix. Regardless of ownership, re-enqueue innocent evicted PRs once confirmed unrelated to their diff and safe to queue (immediately for transient flakes, or after the blocking `<default>` fix merges for deterministic failures)",
  ]) {
    assert.ok(
      normalizedSweep.includes(phrase),
      `manager-sweep.md missing merge_group/ownership dedup contract: ${phrase}`,
    );
  }

  for (const phrase of [
    "refreshes live `push` + failed `merge_group` CI runs",
    "or unaudited failed `merge_group` runs exist",
    "for failed `merge_group` runs, pin CI diagnostic source/diff reads to the run's `head_sha`, keeping the default-branch checkpoint separate",
    "inspect recent failed `merge_group` runs alongside default-branch (`push`) CI runs (pinning failed `merge_group` diagnostic reads to the run's `head_sha`), skip failures already resolved by completed/merged fixes or recorded resolutions, dedupe fix ownership across active `project_queue` items, open PRs with non-empty diffs (ignoring 0-file draft placeholders), and assigned open issues before queuing/launching a `ratchet=true` fix, and re-enqueue innocent evicted PRs once confirmed unrelated and safe (immediately for flakes, after blocking `<default>` fixes merge)",
  ]) {
    assert.ok(
      normalizedSkill.includes(phrase),
      `SKILL.md missing merge_group/ownership dedup contract: ${phrase}`,
    );
  }

  for (const phrase of [
    "failed `merge_group` CI monitoring alongside default-branch `push` runs",
    "fix-ownership deduplication across active `project_queue` items, non-empty open PRs ignoring 0-file draft placeholders, and assigned open issues before queuing `ratchet=true` fixes and re-enqueueing innocent evicted PRs",
  ]) {
    assert.ok(
      normalizedReadme.includes(phrase),
      `README.md missing merge_group/ownership dedup note: ${phrase}`,
    );
  }
});

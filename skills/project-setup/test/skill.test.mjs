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
  const normalizedSweep = managerSweep.replace(/\s+/g, " ");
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
    "forbid skipping required test, size, or provenance suites",
    "Cross-repo delivery:",
    "avoiding duplicate launches",
    "verify the integrated cross-repo outcome",
    "Proactive PM/dev-lead overlap & root-cause auditing:",
    "without waiting for the user to prompt",
    "assign one canonical owner per shared file",
    "Include this read-only overlap audit in `manager_sweep`",
    "Assertive backlog, live PR/Merge Queue drain & auto-archiving",
    "bias toward parallel worktrees",
    "explicit file-exclusion boundaries",
    "oldest-first (FIFO)",
    "health-gated",
    "structured repo backlogs",
    "capped at 1 revision pass on original findings",
    "skip extra coordinator `architect` review for docs-only or small (<50-line) localized fixes",
    "never auto-archiving research, review, doc-analysis, planning, or audit sessions",
    "archive_session",
    "git worktree prune",
    '--reason "not planned"',
    "spawned without `notify_on_idle`",
    "deduplicates and files GitHub issues directly for concrete verified findings when `issue_tracking=auto`",
    "including research, architecture, audit, and triage sessions",
    "Never call `relay_session_input` or bubble a child session's `ask_user` prompt up to the main coordinator",
    "each child asks the user directly in its own session so the main session never hangs waiting",
    "Always launch queued repository tasks (including research, architecture, audits, investigations, and triage) in a writable isolated `worktree`",
    'pass `workspace_type: "worktree"` explicitly, never `session_kind: "chat"` and never read-only or no-edit kickoffs unless the user explicitly requests read-only mode, and when an `origin` remote exists fetch `origin/<default>` and fast-forward clean local `<default>` before spawning',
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
  for (const phrase of [
    "Compare the selected target ref's OID against the last successfully swept target ref OID",
    "git -C <worktree> status --porcelain",
    "git -C <worktree> diff --name-only origin/<default>...HEAD",
    "confirms `idle` (never archive a `busy` child on an interim `handoff`)",
    "git rev-list --count <base>..HEAD == 0",
    "git merge-base --is-ancestor",
    "merged PR matching the child's exact `HEAD` OID",
    "worktree-local background build daemons",
    "excluding `ready_to_merge`/`done` rows and branches whose exact `HEAD` already matches a merged PR",
  ]) {
    assert.ok(normalizedSweep.includes(phrase), `manager-sweep.md missing moved guidance: ${phrase}`);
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
  assert.match(modelSection, /When supported, recommend explicit `context_tier: "default"` for new recurring non-code/);
  assert.match(modelSection, /workers resuming from SQLite or file checkpoints \(omission can inherit/);
  assert.match(modelSection, /`long_context` for coordinators and architects even when scheduled/);
  assert.match(modelSection, /Preserve overrides and existing sessions/);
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
  const normalizedSweep = managerSweep.replace(/\s+/g, " ");
  const normalizedVelocity = velocityAudit.replace(/\s+/g, " ");

  for (const phrase of [
    "post_rebase_checks",
    "failing closed to `full` for overlapping files, schemas, manifests/lockfiles, shared contracts, or unverified disjointness",
    "touched-path",
    "[velocity audit](references/velocity-audit.md)",
    "Velocity & bottleneck audits",
    "write tuning updates atomically with matching millisecond UTC `updated_at`/`changed_at` in `velocity_tuning_history_json` (`project_config`)",
    "never mutate config silently",
  ]) {
    assert.ok(normalizedSkill.includes(phrase), `SKILL.md missing velocity contract: ${phrase}`);
  }
  assert.ok(
    normalizedSweep.includes("Short-circuit silently when unchanged unless a live velocity stall exists"),
    "manager-sweep.md missing live velocity stall short-circuit exception",
  );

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

test("scheduled merges preserve executor authority and approval scope", () => {
  const rules = managerSweep.replace(/\s+/g, " ");
  assert.match(rules, /pre-merge handoff returns control .*explicit hold stops/);
  assert.match(rules, /authorized executor .*ask once .*card answer.*same session/);
  assert.match(rules, /batching rule per executor; never pool approvals across sessions/);
  assert.match(rules, /`relay_user_message` only for eligible direct user messages.*grant no permission/);
  assert.match(rules, /selected Q-IDs, repos, PRs or branches, exact heads, target, strategy and approved actions/);
  assert.match(rules, /Hold on conflicting, changed or unverifiable scope/);
  assert.match(rules, /`local-main`.*base OID and `local_push_policy`.*separate push approval/);
  assert.doesNotMatch(skill, /using `relay_user_message` for approval/);
});

test("scheduled recovery respects cross-repo holds even after dependencies clear", () => {
  const gate = managerSweep.split("**Worker recovery")[0].replace(/\s+/g, " ");
  assert.match(gate, /`project_queue.description` .*across repos/);
  assert.match(gate, /before intake dispatch, retry, resume, dependency promotion and scheduled launches/);
  assert.match(gate, /hold ambiguous matches for scoped `ask_user` confirmation/i);
  assert.match(gate, /Release only the work the user explicitly authorizes/);
  assert.match(gate, /keep unrelated work moving/);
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
    "explicit release-hold linkage and auto-drain rules per [manager sweep](references/manager-sweep.md)",
    "reconcile unarchived `done`/`cancelled` children under the strict 3-part archive gate (`archive_session` or `git worktree prune`)",
    "never auto-archiving research, review, doc-analysis, planning, or audit sessions",
    "flag stale manual-only `queued` items",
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

test("manager sweep distinguishes idle workers from completed checks during contention", () => {
  const rules = managerSweep.replace(/\s+/g, " ");
  assert.match(velocityAudit.replace(/\s+/g, " "), /same host.*CPU, memory and disk load.*individual failures/);
  assert.match(rules, /`is_running=false` does not prove command exit.*terminal shell result for the original command or verify its process tree exited/);
  assert.ok(rules.includes("Reattach to live commands and let them finish"));
  assert.ok(rules.includes("Scheduled sweeps report runs and retry candidates to the primary coordinator"));
  assert.ok(rules.includes("Hold each run until exit regardless of queue status"));
  assert.match(rules, /If exit is unknown.*report command exit or make a bounded follow-up check even with sweeps off/);
  assert.ok(rules.includes("release only the temporary retry lock promptly on confirmed exit"));
  assert.ok(skill.includes("Host tokens: verify exit/non-start at any status"));
  assert.ok(rules.includes("only after confirming the retry never started; hold if uncertain"));
  assert.ok(rules.includes("Defer daemon shutdown, archiving and worktree removal while any affected check is live or its status is unknown"));
  assert.match(rules, /While pressure persists.*all holders clear.*`project_queue\.resource_locks` before dispatching one affected heavy retry at a time.*independent lightweight work moving/);
});

test("manager_sweep isolates confirmed model failures and preserves a single worker", () => {
  const rules = managerSweep.replace(/\s+/g, " ");
  for (const rule of [
    "On every sweep, wakeup and merge handoff, inspect `last_error` and interruption",
    "Group only errors explicitly confirming an unavailable model",
    "New spawn defaults leave existing workers unchanged",
    "Never retry or re-prompt on an unchanged failure",
    "Reconcile completed operations without replay; hold unknown outcomes",
    "manually switch the existing worker, authorize replacement, or hold",
    "Preserve edits, durable state and schedules; transfer ownership only after the old writer is stopped",
    "pending messages and scheduled runs cannot create a second writer",
    "Exclude only that owner from pre-spawn adoption",
    "In `pr` mode recheck live PR and Merge Queue state",
    "in `local-main` recheck the base OID, required checks and push policy",
  ]) {
    assert.ok(rules.includes(rule), `Missing manager recovery rule: ${rule}`);
  }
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
    "reconcile live GitHub PR, Merge Queue, and failed `merge_group` CI state read-only (`gh pr view` + paginated GraphQL, deduplicating fix ownership before queuing `ratchet=true` fixes and re-enqueueing innocent evicted PRs) before waking workers or advancing to merge",
    "[manager sweep](references/manager-sweep.md)",
  ]) {
    assert.ok(
      normalizedSkill.includes(phrase),
      `SKILL.md missing live PR reconciliation pointer: ${phrase}`,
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
  const normalizedSweep = managerSweep.replace(/\s+/g, " ");
  const normalizedReadme = readme.replace(/\s+/g, " ");
  const normalizedVelocity = velocityAudit.replace(/\s+/g, " ");

  for (const phrase of [
    'context_tier: "long_context"',
    "targeted per-file diffs over full raw patches for long-lived multi-repo sessions",
    'purpose: "handoff"',
    'purpose: "error"',
    "default-branch CI latency/over-triggering/repeat flakes",
    "follow the OID short-circuit, live CI completion tracking, and ref-pinned read contract in [manager sweep](references/manager-sweep.md)",
    "on `/project-setup` re-runs, refresh existing `architect_automation` and `manager_sweep` prompts via persisted automation IDs so upgraded sweep contracts take effect, noting when a fresh session is needed for updated agent/skill definitions",
  ]) {
    assert.ok(
      normalizedSkill.includes(phrase),
      `SKILL.md missing architect CI/ref-pin/prompt-refresh contract: ${phrase}`,
    );
  }

  for (const phrase of [
    "last_ci_run_id",
    "last_ci_status",
    "last_ci_conclusion",
    "last_ci_checked_oid",
    "any applicable remote default-branch CI workflow is not `completed` + passing or unaudited",
    "re-checking `queued`/`in_progress` on unchanged OID, diagnosing failed logs with `file:line`, and auditing newly completed runs' latency/flakes before returning silently",
    "Without `git fetch` in read-only multi-repo sessions, check `origin/<default>` via `gh api`/`git ls-remote`, compare `git -C <local_path> rev-parse HEAD` to `audited_oid`, and read at `audited_oid` (`gh api .../contents/<path>?ref=<oid>` or `git show <oid>:<path>`) unless `HEAD == audited_oid` and cited paths are clean",
  ]) {
    assert.ok(
      normalizedSweep.includes(phrase),
      `manager-sweep.md missing architect CI/ref-pin contract: ${phrase}`,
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
    "Follow the idempotent pre-spawn dedup guard in [manager sweep](references/manager-sweep.md)",
    "persist `project_queue` rows before `create_session`",
    "adopt any live child matching the Project-scoped `Q-ID`",
    "stamp `Q-ID` in child metadata",
    "persist `owner_session_id` immediately",
  ]) {
    assert.ok(
      normalizedSkill.includes(phrase),
      `SKILL.md missing pre-spawn dedup pointer: ${phrase}`,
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

  assert.ok(
    normalizedSkill.includes(
      "in `pr` mode, follow the `--match-head-commit` merge-lock rule without `--delete-branch` in [manager sweep](references/manager-sweep.md)",
    ),
    "SKILL.md missing pr-mode merge-lock --delete-branch pointer",
  );
  assert.doesNotMatch(
    normalizedSkill,
    /gh pr merge [^\n`]*--delete-branch/,
    "SKILL.md must not show gh pr merge with --delete-branch",
  );

  for (const phrase of [
    "in `pr` mode, coordinator merge-lock messages must run `gh pr merge <number> -R <owner/repo> --<strategy> --match-head-commit <full-head-OID>` without `--delete-branch`",
    "leaving guarded post-merge remote ref cleanup to `pr` stage 7 and worktree cleanup to `archive_session`",
  ]) {
    assert.ok(
      normalizedSweep.includes(phrase),
      `manager-sweep.md missing pr-mode merge-lock --delete-branch guard: ${phrase}`,
    );
  }
  assert.doesNotMatch(
    normalizedSweep,
    /gh pr merge [^\n`]*--delete-branch/,
    "manager-sweep.md must not show gh pr merge with --delete-branch",
  );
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
    "reconcile live GitHub PR, Merge Queue, and failed `merge_group` CI state read-only (`gh pr view` + paginated GraphQL",
    "[manager sweep](references/manager-sweep.md)",
  ]) {
    assert.ok(
      normalizedSkill.includes(phrase),
      `SKILL.md missing Merge Queue pointer: ${phrase}`,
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
    "refresh live `push` + failed `merge_group` CI runs",
    "or unaudited failed `merge_group` runs exist",
    "for failed `merge_group` runs, pin CI diagnostic source/diff reads to the run's `head_sha`, keeping the default-branch checkpoint separate",
  ]) {
    assert.ok(
      normalizedSweep.includes(phrase),
      `manager-sweep.md missing architect merge_group contract: ${phrase}`,
    );
  }

  for (const phrase of [
    "failed `merge_group` CI state read-only",
    "deduplicating fix ownership before queuing `ratchet=true` fixes and re-enqueueing innocent evicted PRs",
    "[manager sweep](references/manager-sweep.md)",
  ]) {
    assert.ok(
      normalizedSkill.includes(phrase),
      `SKILL.md missing merge_group/ownership dedup pointer: ${phrase}`,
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

test("legacy/pre-Project session reuse or manual-archive checklist in SKILL.md, manager-sweep.md, and README.md", () => {
  const normalizedSkill = skill.replace(/\s+/g, " ");
  const normalizedSweep = managerSweep.replace(/\s+/g, " ");
  const normalizedReadme = readme.replace(/\s+/g, " ");

  for (const phrase of [
    "Legacy/pre-Project sessions:",
    "`archive_session` only archives coordinator-created children",
    "When migrating or re-queuing unfinished work from non-child/pre-Project sessions, reuse a healthy live session via `send_session_message` if checkout, branch, and scope are safe",
    "when spawning a fresh coordinated worktree instead, emit a concise manual-archive checklist of superseded legacy session names/links",
  ]) {
    assert.ok(
      normalizedSkill.includes(phrase),
      `SKILL.md missing legacy session migration contract: ${phrase}`,
    );
  }

  for (const phrase of [
    "Legacy/pre-Project session migration:",
    "Because `archive_session` can only archive coordinator-created children",
    "when migrating or re-queuing unfinished work from non-child/pre-Project sessions, reuse an existing healthy live session in place via `send_session_message` when its checkout, branch, and scope are safe to continue",
    "whenever a fresh coordinated worktree must be spawned instead, output a concise manual-archive checklist listing the superseded legacy session names/links so the user can archive them in one pass",
  ]) {
    assert.ok(
      normalizedSweep.includes(phrase),
      `manager-sweep.md missing legacy session migration contract: ${phrase}`,
    );
  }

  for (const phrase of [
    "migrating or re-queuing unfinished work from non-child/pre-Project sessions",
    "reuse healthy live sessions in place via `send_session_message` when safe or output a concise manual-archive checklist of superseded legacy session names/links whenever a fresh coordinated worktree is spawned",
  ]) {
    assert.ok(
      normalizedReadme.includes(phrase),
      `README.md missing legacy session migration note: ${phrase}`,
    );
  }
});

test("batched ready-PR merge approval under default merge_policy=ask in SKILL.md, manager-sweep.md, and README.md", () => {
  const normalizedSkill = skill.replace(/\s+/g, " ");
  const normalizedSweep = managerSweep.replace(/\s+/g, " ");
  const normalizedReadme = readme.replace(/\s+/g, " ");

  for (const phrase of [
    "`merge_policy` defaults to `ask` (`auto` unattended)",
    "under `merge_policy=ask`, when multiple `ready_to_merge` PRs are green, reviewed/approved, and merge-ready in the same sweep or completion wakeup, batch them into one structured `ask_user` merge card per sweep instead of prompting one PR at a time",
    "execute approved merges serially under the per-repo single-writer merge lock (or enqueue in order under GitHub Merge Queue) with exact-head pinning and re-verify/rebase when `<default>` advances",
  ]) {
    assert.ok(
      normalizedSkill.includes(phrase),
      `SKILL.md missing batched ready-PR merge contract: ${phrase}`,
    );
  }

  for (const phrase of [
    "Batched ready-PR merge approval (`merge_policy=ask`):",
    "Keep `merge_policy=ask` as the default",
    "When multiple `ready_to_merge` PRs are green, reviewed/approved (per the current-head expected review and feedback disposition rules above), and merge-ready in the same sweep or completion wakeup, batch them into one structured `ask_user` merge card per sweep instead of prompting one PR at a time (multi-select or approve-all with a concise per-PR summary showing `Q-ID`, PR link, CI/review status, and merge order)",
    "After user confirmation, execute approved merges serially under the per-repo single-writer merge lock (or enqueue them in order when GitHub Merge Queue serializes merges), preserving exact-head pinning (`--match-head-commit <full-head-OID>`) and re-verifying/rebasing subsequent branches when `<default>` (`main`) advances",
  ]) {
    assert.ok(
      normalizedSweep.includes(phrase),
      `manager-sweep.md missing batched ready-PR merge contract: ${phrase}`,
    );
  }

  assert.ok(
    normalizedReadme.includes(
      "batching multiple merge-ready PRs into one structured `ask_user` merge card per sweep under default `merge_policy=ask` and executing approved merges serially under the per-repo single-writer merge lock or in order under GitHub Merge Queue",
    ),
    "README.md missing batched ready-PR merge approval note",
  );
});

test("scopes notify_on_idle to one-shot workers, omits on all scheduled children, and stays silent on no-op notices", () => {
  const normalizedSkill = skill.replace(/\s+/g, " ");
  const normalizedSweep = managerSweep.replace(/\s+/g, " ");
  const normalizedReadme = readme.replace(/\s+/g, " ");

  for (const phrase of [
    'notify_on_idle: "always"` strictly on bounded one-shot workers',
    "omit `notify_on_idle` on all scheduled/recurring child sessions created with `schedule` or owning a `save_session_automation` - not just `architect` and `manager_sweep` - and require them to report actionable findings, `QUEUE-ADD:`, or errors explicitly via `send_session_message`",
    "Silent no-op notifications:",
    'Stay silent (emit no noisy acknowledgment turn such as `"Noted."`, `"archived"`, `"waiting"`, or `"awaiting your confirmation"`) on `"was archived"`, no-op `"finished processing"` / idle notifications, and `"Child session needs your input."` notifications whenever no queue transition, merge action, or user prompt is needed.',
    'On a `"Child session needs your input."` notification, inspect whether the child prompt is an internal operational routing question the coordinator can resolve via `answer_session_input`; if it is a user-facing `ask_user` prompt (which the child already displays directly in its own session), stay completely silent unless an independent sweep action or queue transition is also occurring.',
  ]) {
    assert.ok(
      normalizedSkill.includes(phrase),
      `SKILL.md missing notify_on_idle / silent no-op contract: ${phrase}`,
    );
  }

  for (const phrase of [
    'Scope `notify_on_idle: "always"` strictly to bounded one-shot workers; omit `notify_on_idle` on all scheduled/recurring child sessions (anything created with `schedule` or owning a `save_session_automation`, not just `architect` and `manager_sweep`) and require them to report actionable findings, `QUEUE-ADD:`, or errors explicitly via `send_session_message`.',
    'stay silent (emit no noisy acknowledgment turn such as `"Noted."`, `"archived"`, `"waiting"`, or `"awaiting your confirmation"`) on `"was archived"`, no-op `"finished processing"` / idle notifications, and `"Child session needs your input."` notifications whenever no queue transition, merge action, or user prompt is needed.',
    'On a `"Child session needs your input."` notification, inspect whether the child prompt is an internal operational routing question the coordinator can resolve via `answer_session_input`; if it is a user-facing `ask_user` prompt (which the child already displays directly in its own session), stay completely silent unless an independent sweep action or queue transition is also occurring.',
  ]) {
    assert.ok(
      normalizedSweep.includes(phrase),
      `manager-sweep.md missing notify_on_idle / silent no-op contract: ${phrase}`,
    );
  }

  for (const phrase of [
    '`notify_on_idle: "always"` event wakeups strictly on bounded one-shot workers while omitting `notify_on_idle` on all scheduled/recurring child sessions created with `schedule` or owning a `save_session_automation`, which report actionable findings, `QUEUE-ADD:`, or errors explicitly via `send_session_message`',
    'keeping coordinators silent on `"was archived"`, no-op `"finished processing"` / idle notifications, and user-facing `"Child session needs your input."` notifications when no internal `answer_session_input` routing, queue transition, merge action, or independent sweep action is needed',
  ]) {
    assert.ok(
      normalizedReadme.includes(phrase),
      `README.md missing notify_on_idle / silent no-op note: ${phrase}`,
    );
  }
});

test("ratchet: SKILL.md retains local-main framing, Completion Challenge quality gates, and session-only persistence disclosure", () => {
  const normalizedSkill = skill.replace(/\s+/g, " ");

  for (const phrase of [
    "`pr` (default for shared/org repos) or `local-main` (opt-in for early-stage personal work",
    "isolated worktrees, `ready == READY`, Completion Challenge, and read-only `git merge-tree`",
    "without opening GitHub PRs",
    "session-only persistence",
    "Disclose that `project_config` and `project_queue` are persisted in session-only storage",
    "untracked `<git-common-dir>/project-state.json`",
    "without editing tracked repository files",
  ]) {
    assert.ok(
      normalizedSkill.includes(phrase),
      `SKILL.md missing eval-required clause: ${phrase}`,
    );
  }
});

test("batched once-per-(pr, headRefOid) approval-blocker ask_user checkpoint in SKILL.md, manager-sweep.md, and README.md", () => {
  const normalizedSkill = skill.replace(/\s+/g, " ");
  const normalizedSweep = managerSweep.replace(/\s+/g, " ");
  const normalizedReadme = readme.replace(/\s+/g, " ");

  for (const phrase of [
    "approval_prompted_head_oid TEXT DEFAULT ''",
    "`approval_prompted_head_oid`",
    "surfacing a single batched once-per-`(pr, headRefOid)` `ask_user` approval-blocker card (persisted in `project_queue.approval_prompted_head_oid`) for otherwise merge-ready PRs blocked only on human reviewer or external maintainer workflow approval and staying silent on that same head once acknowledged",
  ]) {
    assert.ok(
      normalizedSkill.includes(phrase),
      `SKILL.md missing approval-blocker checkpoint contract: ${phrase}`,
    );
  }

  for (const phrase of [
    "Batched once-per-`(pr, headRefOid)` approval-blocker checkpoint:",
    "Across both idle and active `in_progress`/`ready_to_merge` PR-mode workers (read-only, without interrupting active watchers)",
    "CI green or `action_required` with completed clean Copilot review",
    "blocked ONLY on pending human reviewer approval (`reviewDecision: REVIEW_REQUIRED` or pending human `reviewRequests`) or an external maintainer workflow gate (`action_required`)",
    "project_queue.approval_prompted_head_oid",
    "PRAGMA table_info(project_queue)",
    "ALTER TABLE project_queue ADD COLUMN",
    "preserving the canonical 2-table schema",
    "surface a single batched `ask_user` card listing each item's `Q-ID`, PR link, short head SHA, CI/Copilot status, and exact missing approval",
    "`Keep waiting silently on this head until approved or changed`",
    "`Re-request / ping reviewer(s)`",
    "`Handle manually`",
    "Persist `<pr_number>:<headRefOid>` in `project_queue.approval_prompted_head_oid` once prompted/acknowledged so subsequent sweeps stay silent on that same `(pr, headRefOid)` until approval arrives (triggering merge / Merge Queue), new feedback or CI failure appears, or a new `headRefOid` is pushed",
  ]) {
    assert.ok(
      normalizedSweep.includes(phrase),
      `manager-sweep.md missing approval-blocker checkpoint contract: ${phrase}`,
    );
  }

  assert.ok(
    normalizedReadme.includes(
      "batched once-per-`(pr, headRefOid)` `ask_user` approval-blocker card persisted in `project_queue.approval_prompted_head_oid`",
    ),
    "README.md missing approval-blocker checkpoint note",
  );
});

test("queued repository tasks default to writable isolated worktrees and forbid default read-only or chat-only spawns", () => {
  const normalizedSkill = skill.replace(/\s+/g, " ");
  for (const phrase of [
    'launch one writable worktree child per item (pass `workspace_type: "worktree"` explicitly, never `session_kind: "chat"` and never read-only or no-edit kickoffs unless the user explicitly requests read-only mode',
    'Always launch queued repository tasks (including research, architecture, audits, investigations, and triage) in a writable isolated `worktree` (`workspace_type: "worktree"`, never `session_kind: "chat"`, never read-only or no-edit kickoffs by default)',
    "confirm tradeoffs via `ask_user` and implement directly in the same worktree",
    "reserve read-only / no-edit restrictions strictly for explicit user read-only requests",
  ]) {
    assert.ok(
      normalizedSkill.includes(phrase),
      `SKILL.md missing writable-worktree default ratchet: ${phrase}`,
    );
  }
  assert.doesNotMatch(skill, /read-only-first gate/i);
});

test("4-role model_routing_json defaults, architect_automation spawn wiring, and drift check", () => {
  const normalizedSkill = skill.replace(/\s+/g, " ");
  const normalizedReadme = readme.replace(/\s+/g, " ");
  const normalizedVelocity = velocityAudit.replace(/\s+/g, " ");

  for (const phrase of [
    "Populate all 4 roles by default on initial setup and re-runs in `model_routing_json` (`coordinator`: `high`, `architect`: `high`, `worker`: `medium`, `worker_high`: `high`, each as `{ model, reasoning_effort, context_tier }` with unsupported fields dropped independently)",
    'explicitly passing `model_routing_json.architect` as structured `{ model, reasoning_effort, context_tier }` with `reasoning_effort: "high"` when supported and dropping unsupported fields',
    "verify whether live `architect_session_id` matches `model_routing_json.architect` and propose backfill/re-spawn via `ask_user` if drifted",
  ]) {
    assert.ok(
      normalizedSkill.includes(phrase),
      `SKILL.md missing 4-role model_routing_json / architect spawn contract: ${phrase}`,
    );
  }

  for (const phrase of [
    "populating all 4 roles by default with unsupported fields dropped independently",
    "Passes `model_routing_json.architect` on `architect_automation` spawns",
    "checks `architect_session_id` for drift on re-runs/audits (proposing backfill or re-spawn via `ask_user`)",
  ]) {
    assert.ok(
      normalizedReadme.includes(phrase),
      `README.md missing 4-role model_routing_json / architect spawn note: ${phrase}`,
    );
  }

  assert.ok(
    normalizedVelocity.includes(
      "verify whether live `architect_session_id` matches `model_routing_json.architect` and propose backfill or re-spawn via `ask_user` if drifted",
    ),
    "velocity-audit.md missing architect_session_id drift check for audits",
  );
});

test("velocity audit distinguishes checkpoint-backed workers from scheduled leadership roles", () => {
  const guidance = velocityAudit.split("## Signals to Inspect")[0].replace(/\s+/g, " ");
  assert.match(guidance, /new recurring non-code workers .*resume from durable SQLite or file checkpoints/);
  assert.match(guidance, /checkpoints, recommend explicit `context_tier: "default"` when supported/);
  assert.match(guidance, /Omitting `context_tier` can inherit the creator's tier/);
  assert.match(guidance, /coordinators and architects, even when scheduled, recommend `long_context` when supported/);
  assert.match(guidance, /Honor explicit overrides and leave existing sessions, config, and schedules unchanged/);
});

test("pre-compaction context bloat and cache-hit decay audit in velocity-audit.md, manager-sweep.md, and README.md", () => {
  const normalizedVelocity = velocityAudit.replace(/\s+/g, " ");
  const normalizedSweep = managerSweep.replace(/\s+/g, " ");
  const normalizedReadme = readme.replace(/\s+/g, " ");

  for (const phrase of [
    "pre-compaction bloat",
    "falling prompt cache-hit ratio",
    "rising per-turn latency relative to the session's baseline",
    "recommend rotating to a fresh session via `ask_user` while preserving durable state (`project_config`, `project_queue`, Project Memory, and persisted automation IDs)",
  ]) {
    assert.ok(
      normalizedVelocity.includes(phrase),
      `velocity-audit.md missing pre-compaction bloat / cache-hit decay guidance: ${phrase}`,
    );
  }

  for (const phrase of [
    "pre-compaction context bloat and cache-hit decay in long-lived non-code/scheduled sessions (recommending fresh session rotation via `ask_user` while preserving durable state)",
  ]) {
    assert.ok(
      normalizedSweep.includes(phrase),
      `manager-sweep.md missing pre-compaction bloat reference: ${phrase}`,
    );
  }

  assert.ok(
    normalizedReadme.includes(
      "pre-compaction context bloat / cache-hit decay in long-lived non-code or scheduled sessions (proposing fresh-session rotation via `ask_user` while preserving durable state)",
    ),
    "README.md missing pre-compaction bloat note",
  );
});

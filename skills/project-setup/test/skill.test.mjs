import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import test from "node:test";

const skill = (await readFile(new URL("../SKILL.md", import.meta.url), "utf8")).replace(/\r\n/g, "\n");
const body = skill.replace(/^---\n[\s\S]*?\n---\n/, "");
const flat = skill.replace(/\s+/g, " ");
const readme = (await readFile(new URL("../README.md", import.meta.url), "utf8")).replace(/\r\n/g, "\n");
const evalSpec = await readFile(new URL("../evals/project-setup/eval.yaml", import.meta.url), "utf8");

test("portable skill frontmatter and section structure stay valid and concise", () => {
  const frontmatter = skill.match(/^---\n([\s\S]*?)\n---/);
  assert.ok(frontmatter);
  const keys = [...frontmatter[1].matchAll(/^([a-z][a-z-]*):/gm)].map((match) => match[1]);
  assert.deepEqual(keys, ["name", "description", "metadata"]);
  assert.match(frontmatter[1], /^name: project-setup$/m);
  assert.match(frontmatter[1], /^  version: "[^"\r\n]+"$/m);
  for (const heading of ["Bias to action", "Workflow", "Safety", "Exit Criteria"]) {
    assert.ok(skill.includes(`## ${heading}`), `missing ${heading} section`);
  }
  assert.ok(body.trim().split("\n").length <= 100, "keep project-setup under 100 lines");
  assert.ok(Math.max(...body.split("\n").map((line) => line.length)) <= 120, "wrap long lines");
  assert.doesNotMatch(skill, /[\u2013\u2014]/, "use ASCII hyphens instead of Unicode dashes");
  assert.doesNotMatch(skill, /[A-Za-z]:\\Users\\|\/Users\/[A-Za-z]/, "no workstation paths");
});

test("settings cover delivery, merge policy, workers, heavy-work limit, models, and optional architect", () => {
  for (const phrase of [
    "`pr` (default for shared/org repos) or `local-main`",
    "isolated worktrees, `ready` self-checks, required checks, and `git merge-tree`",
    "never infer `local-main` silently",
    "**`merge_policy`**: `ask` (default",
    "**`local_push_policy`**: `ask` (default) or `auto-push`",
    "pr_copilot_review",
    "pr_reviewers_json",
    "issue_tracking",
    "`pr`'s release-aware issue contract",
    '**`worker_agent`** (`"jongio-skills:dev"`)',
    "**`max_heavy_workers`**",
    "model_routing_json",
    "accepted_unverified_ui_platforms_json",
    "leave off until confirmed. Offer `off`, `1h` (hourly, `every_minutes: 60`), `daily`, or `weekly`",
    "without `notify_on_idle`",
    'input: { scope: "fleet" }',
  ]) {
    assert.ok(flat.includes(phrase), `missing setting: ${phrase}`);
  }
});

test("state persists session-only and preserves rows on re-run", () => {
  for (const phrase of [
    "session-only storage",
    "project-state.json",
    "CREATE TABLE IF NOT EXISTS project_config",
    "CREATE TABLE IF NOT EXISTS project_queue",
    "heavy INTEGER DEFAULT 0",
    "PRAGMA table_info(project_queue)",
    "keep legacy columns and rows",
    "owner, ID and prompt checks before retiring an authorized legacy `manager_sweep`",
    "Preserve existing `project_queue` and `project_releases` rows on re-run",
  ]) {
    assert.ok(flat.includes(phrase), `missing persistence contract: ${phrase}`);
  }
});

test("release records follow the published project_releases contract", () => {
  for (const phrase of [
    "CREATE TABLE IF NOT EXISTS project_releases (id TEXT PRIMARY KEY, title TEXT NOT NULL,",
    "target_repo TEXT DEFAULT '', version TEXT DEFAULT '', status TEXT NOT NULL DEFAULT 'planned',",
    "channel TEXT DEFAULT '', target_date TEXT DEFAULT '', shipped_at TEXT DEFAULT '', summary TEXT DEFAULT '',",
    "release_id TEXT DEFAULT ''",
    "(including `release_id` and Queue's `priority`)",
    "`planned`, `in_progress`, `testing`, `shipping`, `released`, or `cancelled`",
    "same-named top-level array of row objects (`project_config`, `project_queue`, `project_releases`)",
    "never invent dates or versions",
    "keeping approved order and horizon",
    "Plans authorize no work",
    "release progress and wakes apply Queue's decisions and rolling refill",
  ]) {
    assert.ok(flat.includes(phrase), `missing release contract: ${phrase}`);
  }
});

test("coordination follows queue's spawn model without sweep or lock machinery", () => {
  assert.match(flat, /Default coordinators to `interactive` where supported.*Honor explicit modes.*unsupported switches/);
  assert.match(flat, /`worker_mode`.*`autopilot` default/);
  assert.match(flat, /Dispatch eligible independent work before blocking prompts and on available turns/);
  assert.match(flat, /Follow `queue`: one standalone kickoff and worktree worker per item/);
  assert.match(flat, /Workers rebase, run the repo's checks, merge when clean, and fix their own conflicts/);
  assert.match(flat, /Stay silent after kickoffs/);
  assert.match(flat, /when two workers edit the same files \(higher priority goes first\)/);
  assert.match(flat, /Never call `relay_session_input` or bubble a child session's `ask_user` prompt up to the main coordinator/);
  for (const removed of [/release_freeze/, /velocity/i, /single-writer/, /ready_to_merge/, /post_rebase_checks/, /archive gate/i]) {
    assert.doesNotMatch(skill, removed, `default path must not include ${removed}`);
  }
  for (const file of ["manager-sweep.md", "velocity-audit.md"]) {
    assert.equal(existsSync(new URL(`../references/${file}`, import.meta.url)), false, `${file} removed`);
  }
});

test("README and evals describe the simplified setup", () => {
  assert.match(readme, /runs through `queue`/);
  assert.doesNotMatch(readme, /manager-sweep\.md|velocity-audit\.md/);
  const names = [...evalSpec.matchAll(/^  - name: (\S+)$/gm)].map((match) => match[1]);
  assert.deepEqual(names, [
    "interactive-coordinator-independent-work",
    "setup-org-repo-pr-mode",
    "setup-personal-local-main-mode",
    "rerun-setup-preserves-queue-and-repo",
  ]);
});

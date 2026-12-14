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
    "delivery_mode",
    "local-main",
    "local_push_policy",
    "project_config",
    "project_queue",
    "manager_sweep",
    "architect_automation",
    "max_parallel_workers",
    "save_session_automation",
    "Never infer `local-main` silently",
    "Preserve existing `project_queue` entries",
    "Ask separately before creating or modifying any tracked file inside a repository",
    "live rendered test harness",
    "ui_harnesses_json",
    "no live runner",
    "worker_mode",
    "kickoff.mode",
    'input: { scope: "fleet" }',
    "single canonical task source",
    "resource_leases",
    "project_findings",
    'notify_on_idle: "always"',
    "zero noise",
    "report nothing at all",
    "model_routing_json",
    "BASE-ADVANCED:",
    "Never run `/queue` tasks inline",
    "merge_policy",
    "never ask in plain text",
    "automatically archives that child via `archive_session`",
    "merge_worker",
    "list_sessions_and_chats",
    "compares the selected target ref's OID against the last successfully swept target ref OID",
    "forbid skipping required test, size, or provenance suites",
  ]) {
    assert.ok(normalized.includes(phrase), `missing required guidance: ${phrase}`);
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

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import {
  GLOBAL_RULES,
  loadCanonicalGlobalRuleBlock,
} from "../scripts/install-plugin.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (relativePath) => readFileSync(path.join(REPO_ROOT, relativePath), "utf8");

test("the plugin ships a concise default-on autonomous standards fallback rule", () => {
  const rule = read("com.github.copilot/rules/autonomous-standards.mdc");
  assert.match(rule, /^---\r?\ndescription: .+\r?\nalwaysApply: true\r?\n---/);
  assert.doesNotMatch(rule, /[\u2013\u2014]/, "rule must use ASCII punctuation");
  assert.doesNotMatch(rule, /[A-Za-z]:\\Users\\|\/Users\/[A-Za-z]/, "rule must not contain workstation paths");
  assert.ok(rule.length <= 1600, `keep fallback rule lightweight (got ${rule.length} chars)`);
  assert.match(rule, /# Autonomous engineering standards/);
  assert.match(rule, /kickoff\.agent:\s*"jongio-skills:dev"/);
  assert.match(rule, /notify_on_idle:\s*"always"/);
  assert.match(rule, /model_routing_json/);
  assert.match(rule, /dedicated child session per queued\s+task/i);
  assert.match(rule, /audit active child\s+diffs\/root causes/);
  assert.match(rule, /consolidate overlaps proactively/);
  assert.match(rule, /drain ready merges/);
  assert.match(rule, /merge_policy/);
  assert.match(rule, /always use `ask_user` even in `autopilot`/);
  assert.match(rule, /field\s+`title`\+`description`/);
  assert.match(rule, /stay silent on no-op sweeps\/archive\/idle\/input notices/);
  assert.match(rule, /Verify rendered UI/);
  assert.match(rule, /archive_session/);
  assert.match(rule, /only `idle`,\s+verified-merged/);
  assert.match(rule, /cancelled closed PRs \(matching head, 0 unpushed\)/);
  assert.match(rule, /zero-turn stubs/);
  assert.match(rule, /no open work\/questions\/schedules/);
  assert.match(
    rule,
    /`notify_on_idle: "always"` on one-shot workers\s+\(omit on all scheduled children;\s+`send_session_message` for\s+findings\/QUEUE-ADD\/errors\)/,
  );
  assert.match(
    rule,
    /`delivery_mode`\/handoff on\s+all kickoffs;\s+queued repo\s+tasks\/audits use writable worktrees \(never\s+chat\/read-only unless explicitly\s+requested\)/,
  );
  assert.doesNotMatch(rule, /read-only-first gate/i);
  assert.match(rule, /never call\s+`relay_session_input` or\s+bubble child\s+`ask_user` to main/);
  assert.match(rule, /link\/auto-drain release-held `ready_to_merge`\s+branches/);
  assert.match(rule, /flag stale manual-only `queued` items &\s+held\s+counts/);
  assert.match(rule, /Reconcile unarchived `done`\/`cancelled` non-scheduled\s+code\/PR stragglers on wakeups\/sweeps/);
  assert.match(rule, /never auto-archive\s+research\/review\/doc-analysis\/planning\/audit sessions/);
  assert.match(rule, /keep open;\s+children\s+never report "ready to archive"/);
  assert.doesNotMatch(rule, /dispositioned\/clean audits|archive once\s+dispositioned/i);
});

test("canonical global rule loader exposes autonomous-standards cleanly", () => {
  const entry = GLOBAL_RULES.find((rule) => rule.id === "autonomous-standards");
  assert.ok(entry, "GLOBAL_RULES must register autonomous-standards");

  const block = loadCanonicalGlobalRuleBlock(REPO_ROOT, "autonomous-standards");
  assert.ok(block.startsWith(`${entry.startMarker}\n# Autonomous engineering standards`));
  assert.ok(block.endsWith(`\n${entry.endMarker}`));
  assert.doesNotMatch(block, /alwaysApply:/);
});

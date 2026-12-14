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
  assert.ok(rule.length <= 2000, `keep fallback rule lightweight (got ${rule.length} chars)`);
  assert.match(rule, /# Autonomous engineering standards/);
  assert.match(rule, /Read repository standards first/);
  assert.match(rule, /Keep code simple and idiomatic/);
  assert.match(rule, /Propagate `dev` and worker mode on spawn/);
  assert.match(rule, /kickoff\.agent: "jongio-skills:dev"/);
  assert.match(rule, /notify_on_idle: "always"/);
  assert.match(rule, /model_routing_json/);
  assert.match(rule, /Coordinate Persistent Projects quietly/);
  assert.match(rule, /dedicated child session per queued task/);
  assert.match(rule, /BASE-ADVANCED:/);
  assert.match(rule, /resource_leases/);
  assert.match(rule, /project_findings/);
  assert.match(rule, /merge_policy/);
  assert.match(rule, /always use `ask_user`/);
  assert.match(rule, /stay silent on no-op/);
  assert.match(rule, /Verify rendered UI and disclose gaps/);
  assert.match(rule, /Preserve work and auto-archive merged children/);
  assert.match(rule, /archive_session/);
});

test("canonical global rule loader exposes autonomous-standards cleanly", () => {
  const entry = GLOBAL_RULES.find((rule) => rule.id === "autonomous-standards");
  assert.ok(entry, "GLOBAL_RULES must register autonomous-standards");

  const block = loadCanonicalGlobalRuleBlock(REPO_ROOT, "autonomous-standards");
  assert.ok(block.startsWith(`${entry.startMarker}\n# Autonomous engineering standards`));
  assert.ok(block.endsWith(`\n${entry.endMarker}`));
  assert.doesNotMatch(block, /alwaysApply:/);
});

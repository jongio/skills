import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import {
  GLOBAL_RULE_END_MARKER,
  GLOBAL_RULE_START_MARKER,
  loadCanonicalGlobalRuleBlock,
} from "../scripts/install-plugin.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (relativePath) => readFileSync(path.join(REPO_ROOT, relativePath), "utf8");

test("the plugin ships a default-on public repository confidentiality rule with a pre-publish check", () => {
  const rule = read("com.github.copilot/rules/public-repo-confidentiality.mdc");
  assert.match(rule, /^---\r?\ndescription: .+\r?\nalwaysApply: true\r?\n---/);
  assert.doesNotMatch(rule, /[\u2013\u2014]/, "rule must use ASCII punctuation");
  assert.match(rule, /# Public repository confidentiality/);
  assert.match(rule, /visibility cannot be verified \(fail closed\)/);
  assert.match(rule, /Never reference private repositories in public repositories/);
  assert.match(rule, /PR titles and descriptions, issues, issue\s+or review comments, commit messages, branch names, source code, documentation,\s+tests, and fixtures/);
  assert.match(rule, /personal home-directory paths/);
  assert.match(rule, /example-org\/sample-repo/);
  assert.match(rule, /Keep private context local/);
  assert.match(rule, /## Before posting publicly/);
  assert.match(rule, /gh pr create/);
  assert.match(rule, /gh issue comment/);
  assert.match(rule, /Verify visibility first/);
  assert.match(rule, /Inspect the exact outgoing content/);
  assert.match(rule, /Redact before publishing/);
});

test("canonical global rule loader strips frontmatter and wraps the rule body in stable markers", () => {
  const block = loadCanonicalGlobalRuleBlock(REPO_ROOT);
  assert.ok(block.startsWith(`${GLOBAL_RULE_START_MARKER}\n# Public repository confidentiality`));
  assert.ok(block.endsWith(`\n${GLOBAL_RULE_END_MARKER}`));
  assert.doesNotMatch(block, /alwaysApply:/);
});

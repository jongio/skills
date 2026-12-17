import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (relativePath) => readFileSync(path.join(REPO_ROOT, relativePath), "utf8");

test("the plugin ships a default-on safe GitHub Markdown posting rule", () => {
  const rule = read("com.github.copilot/rules/github-markdown-posting.mdc");
  assert.match(rule, /^---\r?\ndescription: .+\r?\nalwaysApply: true\r?\n---/);
  assert.doesNotMatch(rule, /[\u2013\u2014]/, "rule must use ASCII punctuation");
  assert.match(rule, /# Safe GitHub Markdown posting/);
  assert.match(rule, /Prefer native GitHub tools/);
  assert.match(rule, /Never pass Markdown inside PowerShell double quotes/);
  assert.match(rule, /gh-post\.mjs/);
  assert.match(rule, /--body-file/);
  assert.match(rule, /--body-stdin/);
  const normalizedRule = rule.replace(/\s+/g, " ");
  assert.match(normalizedRule, /Structure PR and issue descriptions for reviewers/);
  assert.match(normalizedRule, /PULL_REQUEST_TEMPLATE/);
  assert.match(normalizedRule, /ISSUE_TEMPLATE/);
  assert.match(normalizedRule, /verified, shareable history/);
  assert.match(normalizedRule, /Label proposals/);
  assert.match(normalizedRule, /Before -> After/);
  assert.match(normalizedRule, /### <Label>/);
  assert.match(normalizedRule, /`title:` prefix/);
  assert.match(normalizedRule, /ASCII `-`/);
});

test("repository ships canonical PR and issue templates", () => {
  const prTemplate = read(".github/PULL_REQUEST_TEMPLATE.md");
  assert.doesNotMatch(prTemplate, /[\u2013\u2014]/, "PR template must use ASCII punctuation");
  for (const heading of [
    "## Summary",
    "## Why & User Impact",
    "## Changes",
    "## Verification",
    "## Reviewer Notes",
    "## Related Issues",
  ]) {
    assert.ok(prTemplate.includes(heading), `PR template missing ${heading}`);
  }

  const issueConfig = read(".github/ISSUE_TEMPLATE/config.yml");
  assert.match(issueConfig, /blank_issues_enabled:\s*true/);

  for (const [file, requiredLabels] of [
    [".github/ISSUE_TEMPLATE/bug.yml", ["Summary", "Steps to Reproduce", "Expected vs. Actual", "Acceptance Criteria"]],
    [".github/ISSUE_TEMPLATE/feature.yml", ["Problem", "Goal", "Proposed Scope", "Acceptance Criteria"]],
    [".github/ISSUE_TEMPLATE/task.yml", ["Problem", "Goal", "Proposed Scope", "Acceptance Criteria"]],
  ]) {
    const content = read(file);
    assert.doesNotMatch(content, /[\u2013\u2014]/, `${file} must use ASCII punctuation`);
    for (const label of requiredLabels) {
      assert.ok(content.includes(`label: ${label}`), `${file} missing field label: ${label}`);
    }
  }
});

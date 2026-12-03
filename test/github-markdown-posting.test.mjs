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
});

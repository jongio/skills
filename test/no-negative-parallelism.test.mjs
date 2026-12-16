import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import {
  GLOBAL_RULES,
  loadCanonicalGlobalRuleBlock,
  loadCanonicalGlobalRuleBlocks,
} from "../scripts/install-plugin.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (relativePath) => readFileSync(path.join(REPO_ROOT, relativePath), "utf8");

test("the plugin ships a default-on direct writing rule that avoids negative parallelism", () => {
  const rule = read("com.github.copilot/rules/no-negative-parallelism.mdc");
  assert.match(rule, /^---\r?\ndescription: .+\r?\nalwaysApply: true\r?\n---/);
  assert.doesNotMatch(rule, /[\u2013\u2014]/, "rule must use ASCII punctuation");
  assert.match(rule, /# Direct writing \(avoid negative parallelism\)/);
  assert.match(rule, /chat replies, summaries,\s+PR titles and descriptions, review comments, issues, documentation, slides,\s+specs, and commit messages/);
  assert.match(rule, /Say what something is, does, or changed directly/);
  assert.match(rule, /Avoid rhetorical negative parallelism/);
  assert.match(rule, /Rewrite into plain statements/);
  assert.match(rule, /Allow real factual contrasts/);
  assert.match(rule, /Keep clarity and progress updates intact/);
});

test("canonical global rule loader exposes the no-negative-parallelism block cleanly", () => {
  const entry = GLOBAL_RULES.find((rule) => rule.id === "no-negative-parallelism");
  assert.ok(entry, "GLOBAL_RULES must register no-negative-parallelism");

  const block = loadCanonicalGlobalRuleBlock(REPO_ROOT, "no-negative-parallelism");
  assert.ok(
    block.startsWith(`${entry.startMarker}\n# Direct writing (avoid negative parallelism)`),
  );
  assert.ok(block.endsWith(`\n${entry.endMarker}`));
  assert.doesNotMatch(block, /alwaysApply:/);

  const allBlocks = loadCanonicalGlobalRuleBlocks(REPO_ROOT);
  assert.deepEqual(
    allBlocks.map((item) => item.id),
    ["public-repo-confidentiality", "no-negative-parallelism", "autonomous-standards"],
  );
  assert.equal(allBlocks[1].block, block);

  assert.throws(
    () => loadCanonicalGlobalRuleBlock(REPO_ROOT, "non-existent-rule"),
    /Unknown canonical global rule/,
  );

  const tempRoot = mkdtempSync(path.join(tmpdir(), "global-rule-loader-"));
  try {
    assert.throws(
      () => loadCanonicalGlobalRuleBlock(tempRoot, "no-negative-parallelism"),
      /Canonical global rule file not found/,
    );
    const ruleFile = path.join(tempRoot, entry.sourceRelative);
    mkdirSync(path.dirname(ruleFile), { recursive: true });
    writeFileSync(ruleFile, "---\ndescription: empty\nalwaysApply: true\n---\n\n", "utf8");
    assert.throws(
      () => loadCanonicalGlobalRuleBlock(tempRoot, "no-negative-parallelism"),
      /Canonical global rule file is empty/,
    );
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

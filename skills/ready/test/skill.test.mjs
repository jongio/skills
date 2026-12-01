import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const skill = await readFile(new URL("../SKILL.md", import.meta.url), "utf8");

test("portable skill frontmatter contains name, description, and version metadata", () => {
  const frontmatter = skill.match(/^---\n([\s\S]*?)\n---/);
  assert.ok(frontmatter);
  const keys = [...frontmatter[1].matchAll(/^([a-z][a-z-]*):/gm)].map((match) => match[1]);
  assert.deepEqual(keys, ["name", "description", "metadata"]);
  assert.match(frontmatter[1], /^name: ready$/m);
  assert.match(frontmatter[1], /^  version: "[^"]+"$/m);
});

test("skill includes workflow, safety, and exit criteria", () => {
  assert.match(skill, /^## Workflow$/m);
  assert.match(skill, /^## Safety$/m);
  assert.match(skill, /^## Exit Criteria$/m);
});

test("unverified evidence cannot pass the gate, including tests of a different staged tree", () => {
  assert.match(skill, /working tree is not proof about a different staged tree/);
  assert.match(skill, /READY WITH GAPS/);
  assert.match(skill, /blocks handoff/);
  assert.match(skill, /never use it for a check that could not run/);
});

test("handoff identity has enough metadata to compare a reviewed change with a PR", async () => {
  const pr = await readFile(new URL("../../pr/SKILL.md", import.meta.url), "utf8");
  assert.match(skill, /goal and criteria, worktree, full base and HEAD IDs/);
  assert.match(skill, /Git mode, entry type and object ID/);
  assert.match(skill, /100644.*100755.*120000.*160000/);
  assert.match(skill, /symlinks.*link-target blobs.*submodules.*gitlinks/i);
  assert.match(skill, /mode\/type cannot be confirmed.*report a gap and do not reuse/i);
  assert.match(pr, /same goal, worktree, base, scope and exact proposed PR contents/);
  assert.match(pr, /content manifest.*staged and unstaged layers and untracked paths.*Git mode, entry type and object ID/);
  assert.match(pr, /symlink.*submodule/i);
  assert.match(pr, /A base update or rebase invalidates the report/);
});

test("shared review covers scope, contracts and bounded independent review", () => {
  assert.match(skill, /scope.*superseded scaffolding.*dead flags\/helpers/i);
  assert.match(skill, /callers.*flags, options and preconditions.*lifecycle pairs.*fail closed/);
  assert.match(skill, /local `code-review`.*read-only `rubber-duck`.*different model family/);
  assert.match(skill, /forbid reviewer edits and command execution/);
  assert.match(skill, /Reuse an independent review only when it passed and its goal, worktree\/base, exact scope and content manifest match/i);
  assert.match(skill, /reviewer.*only for uncovered or invalidated scope/i);
  assert.match(skill, /Confirm material findings.*without repeating an independent review/);
});

test("catalog describes when matching review evidence is reused", async () => {
  const catalog = await readFile(new URL("../../../site/src/content/skills/ready.md", import.meta.url), "utf8");
  assert.match(catalog, /Reuses passing independent-review evidence only when the goal, worktree\/base, scope, and content manifest match/);
  assert.match(catalog, /requests a fresh-context, read-only review only for uncovered or invalidated scope/);
});

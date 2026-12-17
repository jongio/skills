import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const skill = await readFile(new URL("../SKILL.md", import.meta.url), "utf8");

test("portable skill frontmatter contains name, description, and version metadata", () => {
  const frontmatter = skill.match(/^---\n([\s\S]*?)\n---/);
  assert.ok(frontmatter);
  const keys = [...frontmatter[1].matchAll(/^([a-z][a-z-]*):/gm)].map((match) => match[1]);
  assert.deepEqual(keys, ["name", "description", "metadata"]);
  assert.match(frontmatter[1], /^name: release-doctor$/m);
  assert.match(frontmatter[1], /^  version: "[^"]+"$/m);
});

test("skill includes workflow, safety, and exit criteria", () => {
  assert.match(skill, /^## Workflow$/m);
  assert.match(skill, /^## Safety$/m);
  assert.match(skill, /^## Exit Criteria$/m);
});

test("release-doctor checks unreleased commits, semver classification, cross-manifest version parity, and green HEAD CI", () => {
  assert.doesNotMatch(skill, /jongio/i, "SKILL.md must not hardcode personal account names");
  assert.doesNotMatch(skill, /[\u2013\u2014]/, "SKILL.md must use ASCII punctuation");
  assert.doesNotMatch(skill, /C:\\Users\\|\/Users\//i, "SKILL.md must not leak personal workstation paths");
  assert.match(skill, /releases\/latest/);
  assert.match(skill, /compare\/\{latestTag\}\.\.\.\{defaultBranch\}/);
  assert.match(skill, /package\.json/);
  assert.match(skill, /plugin\.json/);
  assert.match(skill, /extension\.yaml/);
  assert.match(skill, /CHANGELOG\.md/);
  assert.match(skill, /check-runs/);
  assert.match(skill, /\.github\/maintain\.json/);
  assert.match(skill, /Audit release and publish scripts for pinned HTTPS endpoints, disabled credentialed redirects, and stdin\/env secret handling/);
});

test("release-doctor audits release runbooks and skills for concrete non-secret command templates", () => {
  assert.match(skill, /Concrete non-secret release command templates/i);
  assert.match(skill, /release runbooks.*release skills/i);
  assert.match(skill, /signing, packaging, and upload steps/i);
  assert.match(skill, /environment variables or placeholder paths/i);
  assert.match(skill, /prose-only instructions/i);
});

test("release-doctor verifies post-signing artifact checks target the final signed/packaged artifact", () => {
  assert.match(skill, /Post-signing artifact verification/i);
  assert.match(skill, /SDK\/target versions/);
  assert.match(skill, /symbol stripping/);
  assert.match(skill, /binary size/);
  assert.match(skill, /code signature/);
  assert.match(skill, /entitlements/);
  assert.match(skill, /final signed\/packaged artifact/i);
  assert.match(skill, /unsigned intermediate build output/i);
});

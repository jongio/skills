import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const skill = await readFile(new URL("../SKILL.md", import.meta.url), "utf8");

test("portable skill frontmatter contains name, description, and version metadata", () => {
  const frontmatter = skill.match(/^---\n([\s\S]*?)\n---/);
  assert.ok(frontmatter);
  const keys = [...frontmatter[1].matchAll(/^([a-z][a-z-]*):/gm)].map((match) => match[1]);
  assert.deepEqual(keys, ["name", "description", "metadata"]);
  assert.match(frontmatter[1], /^name: secops-doctor$/m);
  assert.match(frontmatter[1], /^  version: "[^"]+"$/m);
});

test("skill includes workflow, safety, and exit criteria", () => {
  assert.match(skill, /^## Workflow$/m);
  assert.match(skill, /^## Safety$/m);
  assert.match(skill, /^## Exit Criteria$/m);
});

test("secops-doctor enforces Public Repo Stealth Mode, OWASP/STRIDE, Cloudflare/container checks, and dynamic maintainer resolution", () => {
  assert.doesNotMatch(skill, /jongio/i, "SKILL.md must not hardcode personal account names");
  assert.doesNotMatch(skill, /[\u2013\u2014]/, "SKILL.md must use ASCII punctuation");
  assert.match(skill, /Public Repo Stealth Mode/);
  assert.match(skill, /visibility == "PUBLIC"/);
  assert.match(skill, /Never write `CWE-\*`/);
  assert.match(skill, /STRIDE/);
  assert.match(skill, /OWASP/);
  assert.match(skill, /Cloudflare/);
  assert.match(skill, /Dockerfile/);
  assert.match(skill, /\.github\/maintain\.json/);
  assert.match(skill, /\/secops-doctor audit/);
  assert.match(skill, /\/secops-doctor fix/);
  assert.match(skill, /repo-maintain/);
  assert.match(skill, /private operator conversation with zero file writes/);
  assert.match(skill, /command injection, path traversal\/symlink escape, prototype pollution, unsafe deserialization/);
  assert.match(skill, /unauthenticated CLI\/subprocess, file\/archive processing, parsers, and deserialization/);
  assert.match(skill, /Confirmed Findings \(High \/ Medium\)/);
  assert.match(skill, /Verified-Clean Surfaces/);
});

test("secops-doctor routes to three modular reference checklists covering auth/business-logic, edge/concurrency/FFI, and CI/CD/release hardening", async () => {
  const references = [
    [
      "references/auth-and-business-logic.md",
      [/BOLA \/ IDOR/, /X-Tenant-Id/, /Monotonic receipt/, /ON CONFLICT/, /TOCTOU/, /Prototype pollution/],
    ],
    [
      "references/edge-concurrency-and-ffi.md",
      [/Rate-limit key construction/, /redirect: "error"/, /DNS rebinding/, /ORDER BY \.\.\. LIMIT N/, /Read-`await`-write races/, /Native FFI memory safety/],
    ],
    [
      "references/cicd-and-release-hardening.md",
      [/40-character commit SHA/, /pull_request_target/, /Release Scripts/, /--config -/, /--mount=type=secret/],
    ],
  ];

  for (const [relativePath, patterns] of references) {
    assert.ok(skill.includes(relativePath), `SKILL.md must link ${relativePath}`);
    const content = await readFile(new URL(`../${relativePath}`, import.meta.url), "utf8");
    assert.doesNotMatch(content, /[\u2013\u2014]/, `${relativePath} must use ASCII punctuation`);
    assert.doesNotMatch(content, /C:\\Users\\|\/Users\/|jongio/i, `${relativePath} must stay generic and public-safe`);
    for (const pattern of patterns) {
      assert.match(content, pattern, `${relativePath} must cover ${pattern}`);
    }
  }
});

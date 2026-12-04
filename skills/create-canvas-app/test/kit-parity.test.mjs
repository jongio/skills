// test/kit-parity.test.mjs - verifies canonical kit/ hygiene and freshness
// across every in-repo vendored Canvas Kit consumer.

import assert from "node:assert/strict";
import { readdir, stat } from "node:fs/promises";
import { join, relative } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { KIT_VERSION } from "../kit/version.mjs";
import { VERSION_MARKER } from "../scripts/sync-kit.mjs";
import { FEATURE_MANIFEST } from "../scripts/kit-features.mjs";
import { checkOne } from "../scripts/check-kit-freshness.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const REPO_ROOT = join(ROOT, "..", "..");
const KIT = join(ROOT, "kit");

async function walk(dir) {
  const out = [];
  for (const ent of await readdir(dir, { withFileTypes: true })) {
    const abs = join(dir, ent.name);
    if (ent.isDirectory()) out.push(...(await walk(abs)));
    else out.push(abs);
  }
  return out.sort();
}

async function exists(p) {
  try { await stat(p); return true; } catch { return false; }
}

test("canonical kit/ does not contain vendored-only metadata markers", async () => {
  const kitFiles = (await walk(KIT)).map((p) => relative(KIT, p).replace(/\\/g, "/"));
  assert.ok(!kitFiles.includes(VERSION_MARKER), `kit/ must not contain ${VERSION_MARKER}`);
  assert.ok(!kitFiles.includes(FEATURE_MANIFEST), `kit/ must not contain ${FEATURE_MANIFEST}`);
  assert.ok(kitFiles.includes("version.mjs"), "kit/version.mjs must exist");
  assert.equal(typeof KIT_VERSION, "string");
  assert.ok(KIT_VERSION.length > 0, "KIT_VERSION must be a non-empty string");
});

const CONSUMERS = [
  ["reference/decision-log", join(ROOT, "reference", "decision-log", "canvas-kit")],
  ["reference/kit-demo", join(ROOT, "reference", "kit-demo", "canvas-kit")],
  ["skills/diff/runtime", join(REPO_ROOT, "skills", "diff", "runtime", "canvas-kit")],
  ["skills/create-session-board-canvas/runtime", join(REPO_ROOT, "skills", "create-session-board-canvas", "runtime", "canvas-kit")],
];

for (const [label, dir] of CONSUMERS) {
  test(`vendored consumer stays fresh against canonical kit/: ${label}`, async () => {
    if (!(await exists(dir))) {
      assert.ok(!label.startsWith("reference/"), `${label}/canvas-kit must exist`);
      return;
    }
    const { problems } = await checkOne(dir, KIT);
    assert.deepEqual(problems, [], `${label} drifted from kit/: ${problems.join("; ")}`);
  });
}

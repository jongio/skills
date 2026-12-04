// test/vendor-lucide.test.mjs - offline checks for scripts/vendor-lucide.mjs.

import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

const { generateIconData, renderVendorFile, assertSafeVersion } = await import("../scripts/vendor-lucide.mjs");

function legacyCanonicalModule(node) {
  return `const __iconNode = ${JSON.stringify(node)};\nexport { __iconNode };\nexport default {};\n`;
}
function modernCanonicalModule(name, node) {
  return `const __iconData = ${JSON.stringify({ name, size: 24, node })};\nexport { __iconData };\nexport default {};\n`;
}
function aliasModule(canon) {
  return `export { default } from './${canon}.mjs';\n`;
}

test("vendor-lucide handles both __iconNode and __iconData exports deterministically", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "vendor-lucide-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));

  await writeFile(join(dir, "circle.mjs"), legacyCanonicalModule([["circle", { cx: "12", cy: "12", r: "10", key: "k1" }]]));
  await writeFile(join(dir, "apple.mjs"), modernCanonicalModule("apple", [["path", { d: "M1 1", key: "k2" }], ["path", { d: "M2 2", key: "k3" }]]));
  await writeFile(join(dir, "circle-dot.mjs"), aliasModule("circle"));
  await writeFile(join(dir, "index.mjs"), `export { default as Circle } from './circle.mjs';\nexport { default as Apple } from './apple.mjs';\n`);
  await writeFile(join(dir, "circle.mjs.map"), `{"version":3}`);

  const data = await generateIconData(dir);

  await t.test("canonical icons are sorted lexicographically", () => {
    assert.deepEqual(Object.keys(data.icons), ["apple", "circle"]);
  });

  await t.test("the lucide `key` attr is stripped, source attr order preserved (both formats)", () => {
    assert.deepEqual(data.icons.circle, [["circle", { cx: "12", cy: "12", r: "10" }]]);
    assert.deepEqual(data.icons.apple, [["path", { d: "M1 1" }], ["path", { d: "M2 2" }]]);
  });

  await t.test("alias module maps to its canonical icon and index barrel is excluded", () => {
    assert.deepEqual(data.aliases, { "circle-dot": "circle" });
    assert.ok(!("index" in data.icons));
    assert.ok(!("index" in data.aliases));
  });

  await t.test("render is deterministic, compact, and importable", async () => {
    const a = renderVendorFile(data, "1.52.0");
    const b = renderVendorFile(data, "1.52.0");
    assert.equal(a, b);
    assert.match(a, /^\/\/ AUTO-GENERATED\. Do not edit by hand\.\n/);
    assert.match(a, /lucide-react@1\.52\.0/);
    assert.ok(!a.includes("\n  "));
    assert.ok(a.endsWith("\n"));
    const out = join(dir, "out.mjs");
    await writeFile(out, a);
    const mod = await import(pathToFileURL(out).href);
    assert.deepEqual(mod.default.circle, [["circle", { cx: "12", cy: "12", r: "10" }]]);
    assert.equal(mod.aliases["circle-dot"], "circle");
  });

  await t.test("assertSafeVersion accepts semver, rejects shell-injection input", () => {
    for (const ok of ["1.52.0", "1.0.0", "1.21.0-beta.1", "10.2.3-rc.0"]) {
      assert.doesNotThrow(() => assertSafeVersion(ok));
    }
    for (const bad of ["1.21.0 & calc", "1.21.0; rm -rf /", "$(whoami)", "1.21.0|x", "latest", "../evil", ""]) {
      assert.throws(() => assertSafeVersion(bad), /invalid lucide-react version/);
    }
  });
});

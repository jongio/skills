// test/tooling.test.mjs - exercises the kit maintenance tooling: version stamp,
// scripts/sync-kit.mjs, and scripts/check-kit-freshness.mjs.

import assert from "node:assert/strict";
import { mkdtemp, rm, readFile, writeFile, readdir, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const KIT = join(ROOT, "kit");
const SYNC = join(ROOT, "scripts", "sync-kit.mjs");
const FRESH = join(ROOT, "scripts", "check-kit-freshness.mjs");

function run(args, cwd) {
  return spawnSync(process.execPath, args, { cwd, encoding: "utf8" });
}

async function walk(dir) {
  const out = [];
  for (const ent of await readdir(dir, { withFileTypes: true })) {
    const abs = join(dir, ent.name);
    if (ent.isDirectory()) out.push(...(await walk(abs)));
    else out.push(abs);
  }
  return out.sort();
}
async function relFiles(dir) {
  return (await walk(dir)).map((p) => relative(dir, p).replace(/\\/g, "/")).sort();
}
async function exists(p) {
  try { await stat(p); return true; } catch { return false; }
}

test("kit maintenance tooling: version, manifests, sync-kit, and check-kit-freshness", async (t) => {
  const { KIT_VERSION } = await import("../kit/version.mjs");
  const { VERSION_MARKER, syncKit } = await import("../scripts/sync-kit.mjs");
  const {
    FEATURE_MANIFEST,
    assertFeatureManifest,
    assertSizeBudget,
    createFeatureManifest,
    renderFeatureManifest,
    renderIconSubset,
  } = await import("../scripts/kit-features.mjs");

  await t.test("version.mjs exports a non-empty KIT_VERSION and client.mjs re-exports it", async () => {
    assert.equal(typeof KIT_VERSION, "string");
    assert.ok(KIT_VERSION.length > 0);
    const client = await import("../kit/client.mjs");
    assert.equal(client.KIT_VERSION, KIT_VERSION);
  });

  await t.test("feature manifests are sorted, deterministic, and strict", () => {
    const manifest = createFeatureManifest({
      features: ["storage", "core", "core"],
      files: ["vendor/lucide.mjs", "core-client.mjs"],
      icons: ["plus", "circle", "plus"],
    });
    assert.deepEqual(manifest.features, ["core", "storage"]);
    assert.deepEqual(manifest.files, ["core-client.mjs", "vendor/lucide.mjs"]);
    assert.deepEqual(manifest.icons, ["circle", "plus"]);
    assert.equal(renderFeatureManifest(manifest), renderFeatureManifest(manifest));
    assert.throws(() => assertFeatureManifest({ ...manifest, extra: true }), /must contain exactly/);
    assert.throws(() => assertFeatureManifest({ ...manifest, files: ["../outside.mjs", "vendor/lucide.mjs"] }), /unsafe file path/);
  });

  await t.test("icon subsets are exact, deterministic, and preserve alias mappings", async () => {
    const source = renderIconSubset(["trash-2", "plus", "circle", "trash-2"]);
    assert.equal(source, renderIconSubset(["circle", "plus", "trash-2"]));
    const iconDir = await mkdtemp(join(tmpdir(), "ck-icons-"));
    try {
      const file = join(iconDir, "lucide.mjs");
      await writeFile(file, source, "utf8");
      const subset = await import(pathToFileURL(file).href);
      assert.deepEqual(Object.keys(subset.default), ["circle", "plus", "trash"]);
      assert.deepEqual(subset.aliases, { "trash-2": "trash" });
    } finally {
      await rm(iconDir, { recursive: true, force: true });
    }
  });

  await t.test("size budgets pass at the limit and report actual and allowed bytes on failure", () => {
    assert.doesNotThrow(() => assertSizeBudget("list", 100, 100));
    assert.throws(
      () => assertSizeBudget("list", 101, 100),
      /list template size budget exceeded: actual 101 bytes, allowed 100 bytes/
    );
  });

  const work = await mkdtemp(join(tmpdir(), "ck-tooling-"));
  t.after(() => rm(work, { recursive: true, force: true }));
  const extDir = join(work, "my-ext");

  await t.test("sync-kit CLI copies kit/ into <dir>/canvas-kit and records version", async () => {
    const out = run([SYNC, extDir], work);
    assert.equal(out.status, 0, out.stderr || out.stdout);
    const dest = join(extDir, "canvas-kit");
    const kitFiles = await relFiles(KIT);
    for (const f of kitFiles) {
      const [a, b] = await Promise.all([readFile(join(KIT, f)), readFile(join(dest, f))]);
      assert.ok(a.equals(b), `synced ${f} differs from kit/`);
    }
    const marker = JSON.parse(await readFile(join(dest, VERSION_MARKER), "utf8"));
    assert.equal(marker.version, KIT_VERSION);
    assert.ok(marker.syncedAt);
    assert.equal(await exists(join(dest, FEATURE_MANIFEST)), false);
    for (const optional of ["deeplinks.mjs", "github-store.mjs", "net.mjs"]) {
      assert.equal(await exists(join(dest, optional)), true);
    }
  });

  await t.test("check-kit-freshness passes on a freshly synced dir and parent dir", () => {
    const out = run([FRESH, extDir], work);
    assert.equal(out.status, 0, out.stderr || out.stdout);
    assert.match(out.stdout, /fresh/i);
    const parentOut = run([FRESH, work], work);
    assert.equal(parentOut.status, 0, parentOut.stderr || parentOut.stdout);
  });

  await t.test("freshness detects content drift, stale/missing/corrupt version, extra files, and missing paths", async () => {
    const f = join(extDir, "canvas-kit", "format.mjs");
    await writeFile(f, (await readFile(f, "utf8")) + "\n// drift\n", "utf8");
    let out = run([FRESH, extDir], work);
    assert.equal(out.status, 1);
    assert.match(out.stderr, /content differs/i);

    run([SYNC, extDir], work);
    const markerPath = join(extDir, "canvas-kit", VERSION_MARKER);
    const m = JSON.parse(await readFile(markerPath, "utf8"));
    m.version = "0000-00-00";
    await writeFile(markerPath, JSON.stringify(m, null, 2) + "\n", "utf8");
    out = run([FRESH, extDir], work);
    assert.equal(out.status, 1);
    assert.match(out.stderr, /version drift/i);

    run([SYNC, extDir], work);
    await rm(markerPath);
    out = run([FRESH, extDir], work);
    assert.equal(out.status, 1);
    assert.match(out.stderr, /missing .*kit-version/i);

    run([SYNC, extDir], work);
    await writeFile(markerPath, "{ not json", "utf8");
    out = run([FRESH, extDir], work);
    assert.equal(out.status, 1);
    assert.match(out.stderr, /invalid .*kit-version/i);

    run([SYNC, extDir], work);
    const stray = join(extDir, "canvas-kit", "stale.mjs");
    await writeFile(stray, "// stale\n", "utf8");
    out = run([FRESH, extDir], work);
    assert.equal(out.status, 1);
    assert.match(out.stderr, /unexpected extra file/i);
    run([SYNC, extDir], work);
    assert.equal(await exists(stray), false);
    assert.equal(run([FRESH, extDir], work).status, 0);

    assert.equal(run([FRESH, join(work, "does-not-exist")], work).status, 1);
  });

  await t.test("syncKit() returns dest + version and handles scoped sync and upgrades", async () => {
    const ext2 = join(work, "ext2");
    const res = await syncKit(ext2);
    assert.equal(res.version, KIT_VERSION);
    assert.ok(await exists(join(ext2, "canvas-kit", "server.mjs")));

    const ext3 = join(work, "ext3");
    const selection = {
      features: ["core", "icons:test"],
      files: ["core-client.mjs", "icons.mjs", "vendor/lucide.mjs", "vendor/preact-htm-standalone.mjs"],
      icons: ["circle", "plus"],
    };
    await syncKit(ext3, selection);
    const kitDir = join(ext3, "canvas-kit");
    assert.deepEqual(
      (await relFiles(kitDir)).filter((file) => file !== VERSION_MARKER && file !== FEATURE_MANIFEST),
      selection.files
    );
    const firstManifest = await readFile(join(kitDir, FEATURE_MANIFEST), "utf8");
    await writeFile(join(kitDir, "vendor", "lucide.mjs"), "// drift\n", "utf8");
    assert.equal(run([FRESH, ext3], work).status, 1);
    await syncKit(ext3);
    assert.equal(await readFile(join(kitDir, FEATURE_MANIFEST), "utf8"), firstManifest);
    assert.equal(run([FRESH, ext3], work).status, 0);

    const ext4 = join(work, "ext4");
    await syncKit(ext4, { ...selection, icons: ["circle"] });
    const manifestPath = join(ext4, "canvas-kit", FEATURE_MANIFEST);
    const stale = JSON.parse(await readFile(manifestPath, "utf8"));
    stale.kitVersion = "stale-version";
    await writeFile(manifestPath, JSON.stringify(stale, null, 2) + "\n", "utf8");
    assert.equal(run([FRESH, ext4], work).status, 1);
    await syncKit(ext4);
    const upgraded = JSON.parse(await readFile(manifestPath, "utf8"));
    assert.equal(upgraded.kitVersion, KIT_VERSION);
    assert.equal(run([FRESH, ext4], work).status, 0);
  });
});

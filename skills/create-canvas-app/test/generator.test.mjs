// test/generator.test.mjs - exercises the generator, stamped smoke tests,
// lazy extension.json + --eager / session-scoped behavior, kit API, and theme.

import assert from "node:assert/strict";
import { mkdtemp, rm, readFile, readdir, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const GEN = join(ROOT, "scripts", "new-canvas.mjs");
const FRESH = join(ROOT, "scripts", "check-kit-freshness.mjs");

function run(args, cwd) {
  return spawnSync(process.execPath, args, { cwd, encoding: "utf8" });
}
async function exists(p) {
  try { await stat(p); return true; } catch { return false; }
}
const read = (p) => readFile(p, "utf8");

async function relFiles(dir) {
  const files = [];
  async function walk(current) {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const path = join(current, entry.name);
      if (entry.isDirectory()) await walk(path);
      else files.push(path.slice(dir.length + 1).replace(/\\/g, "/"));
    }
  }
  await walk(dir);
  return files.sort();
}

async function totalBytes(dir) {
  let total = 0;
  for (const file of await relFiles(dir)) total += (await stat(join(dir, file))).size;
  return total;
}

test("kit API helpers: format.mjs, pollWhileVisible, core-client, theme.css, and host AI guards", async (t) => {
  const fmt = await import("../kit/format.mjs");
  const { pollWhileVisible } = await import("../kit/client.mjs");
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  await t.test("nid, relativeTime, compactNumber, and percent format with ASCII fallbacks", () => {
    const a = fmt.nid();
    const b = fmt.nid();
    assert.equal(typeof a, "string");
    assert.ok(a.length >= 6);
    assert.notEqual(a, b);

    const base = 1_700_000_000_000;
    assert.equal(fmt.relativeTime(base - 5_000, { now: base }), "just now");
    assert.equal(fmt.relativeTime(base - 5 * 60_000, { now: base }), "5m ago");
    assert.equal(fmt.relativeTime(base - 3 * 3_600_000, { now: base }), "3h ago");
    assert.equal(fmt.relativeTime(base - 2 * 86_400_000, { now: base }), "2d ago");
    assert.equal(fmt.relativeTime(null), "");
    assert.equal(fmt.relativeTime(undefined, { fallback: "-" }), "-");

    const compact = (n) =>
      Number(n).toLocaleString(undefined, { notation: "compact", maximumFractionDigits: 2 });
    assert.equal(fmt.compactNumber(1500), compact(1500));
    assert.equal(fmt.compactNumber(2.3e9), compact(2.3e9));
    assert.notEqual(fmt.compactNumber(1500), "1500");
    assert.equal(fmt.compactNumber(null), "-");
    assert.equal(fmt.percent(1.2345), "+1.23%");
    assert.equal(fmt.percent(-2), "-2.00%");
    assert.equal(fmt.percent(null), "-");
  });

  await t.test("pollWhileVisible handles disable, immediate, ticks, errors, and non-overlap", async () => {
    let n = 0;
    const noop = pollWhileVisible(() => n++, 0);
    assert.equal(n, 0);
    noop();

    const imm = pollWhileVisible(() => n++, 100, { immediate: true });
    assert.equal(n, 1);
    imm();

    n = 0;
    const stop1 = pollWhileVisible(() => n++, 0.03);
    await sleep(150);
    assert.ok(n >= 2);
    stop1();
    const after = n;
    await sleep(80);
    assert.equal(n, after);

    n = 0;
    const stop2 = pollWhileVisible(() => { n++; return Promise.reject(new Error("boom")); }, 0.03);
    await sleep(150);
    assert.ok(n >= 2);
    stop2();

    let started = 0;
    const stop3 = pollWhileVisible(() => { started++; return sleep(200); }, 0.03);
    await sleep(120);
    assert.equal(started, 1);
    stop3();
    await sleep(220);
  });

  await t.test("core-client stays slim while client.mjs preserves full-kit exports", async () => {
    const [client, core, icons, deeplinks] = await Promise.all([
      import("../kit/client.mjs"),
      import("../kit/core-client.mjs"),
      import("../kit/icons.mjs"),
      import("../kit/deeplinks.mjs"),
    ]);
    assert.equal(typeof client.pollWhileVisible, "function");
    assert.equal(typeof client.mountCanvas, "function");
    assert.equal(typeof client.connectCanvas, "function");
    assert.equal(core.Icon, undefined);
    assert.equal(core.buildSessionDeepLink, undefined);
    assert.equal(typeof icons.Icon, "function");
    assert.equal(deeplinks.buildSessionDeepLink({ repo: "a/b" }), "ghapp://session/new?repo=a%2Fb");
  });

  await t.test("server.mjs stays SDK-free and guards host AI until wired", async () => {
    const src = await read(join(ROOT, "kit", "server.mjs"));
    assert.ok(!/@(github|microsoft)\/copilot-sdk/.test(src));
    const { createCanvasRuntime } = await import("../kit/server.mjs");
    const rt = createCanvasRuntime({
      id: "t", displayName: "T", description: "t", assetsDir: ROOT,
      actions: {
        sum: { handler: async ({ ai }) => ({ answer: await ai("q") }) },
        act: { handler: async ({ askAgent }) => ({ r: await askAgent("p") }) },
      },
    });
    await assert.rejects(() => rt.invoke("sum", {}, {}), (e) => e.code === "ai_unavailable");
    await assert.rejects(() => rt.invoke("act", {}, {}), (e) => e.code === "agent_unavailable");
    const calls = [];
    rt.setHost({
      ai: async (qn) => { calls.push(["ai", qn]); return "ANSWER:" + qn; },
      askAgent: async (pr) => { calls.push(["askAgent", pr]); return "SENT:" + pr; },
    });
    assert.equal((await rt.invoke("sum", {}, {})).answer, "ANSWER:q");
    assert.equal((await rt.invoke("act", {}, {})).r, "SENT:p");
    assert.deepEqual(calls, [["ai", "q"], ["askAgent", "p"]]);
  });

  await t.test("theme.css includes --status-bar-color, primitives, font-smoothing, and theme-aware fallbacks", async () => {
    const css = await read(join(ROOT, "kit", "theme.css"));
    assert.match(css, /--status-bar-color:\s*var\(--ck-bg\)/);
    assert.match(css, /--background-color-segmentedControl-bg-rest/);
    assert.match(css, /--background-color-skeleton/);
    for (const cls of ["ck-spinner", "ck-skeleton", "ck-callout", "ck-error", "ck-badge-success", "ck-badge-accent", "ck-badge-muted", "ck-badge-danger", "ck-badge-attention"]) {
      assert.ok(css.includes(`.${cls}`), `missing .${cls}`);
    }
    for (const leaked of ["ck-badge-open", "ck-badge-decided", "ck-badge-parked"]) {
      assert.ok(!css.includes(`.${leaked}`), `leaked app-specific class .${leaked}`);
    }
    assert.match(css, /@media \(prefers-reduced-motion: reduce\)/);
    assert.match(css, /-webkit-font-smoothing:\s*antialiased/);
    assert.match(css, /-moz-osx-font-smoothing:\s*grayscale/);
    assert.doesNotMatch(css, /--background-color-button-default-hover,\s*#30363d/);
  });
});

test("generator stamps list, data, and ai templates with lazy extension.json and --eager/session-state support", async (t) => {
  const work = await mkdtemp(join(tmpdir(), "ck-gen-test-"));
  t.after(() => rm(work, { recursive: true, force: true }));

  const cases = [
    {
      name: "gen-list",
      template: "list",
      dir: join(work, "gen-list"),
      maxBytes: 130_000,
      icons: ["circle", "circle-check", "inbox", "layout-list", "plus", "trash-2"],
      canonicalIcons: ["circle", "circle-check", "inbox", "layout-list", "plus", "trash"],
      expectedAliases: { "trash-2": "trash" },
    },
    {
      name: "gen-feed",
      template: "data",
      dir: join(work, "gen-feed"),
      maxBytes: 145_000,
      icons: ["circle-x", "inbox", "loader-circle", "refresh-cw", "rss"],
      canonicalIcons: ["circle-x", "inbox", "loader-circle", "refresh-cw", "rss"],
      expectedAliases: {},
    },
    {
      name: "gen-ai",
      template: "ai",
      dir: join(work, "gen-ai"),
      maxBytes: 140_000,
      icons: ["circle-x", "loader-circle", "messages-square", "send", "sparkles", "trash-2", "wand-sparkles"],
      canonicalIcons: ["circle-x", "loader-circle", "messages-square", "send", "sparkles", "trash", "wand-sparkles"],
      expectedAliases: { "trash-2": "trash" },
    },
  ];

  for (const c of cases) {
    await t.test(`${c.template} template: lazy manifest, scoped kit, budget, ASCII punctuation, and smoke test`, async () => {
      const args = [GEN, c.name, "--dir", c.dir, "--title", "Gen Test"];
      if (c.template !== "list") args.push("--template", c.template);
      const gen = run(args, work);
      assert.equal(gen.status, 0, gen.stderr || gen.stdout);

      for (const f of ["extension.json", "canvas.mjs", "extension.mjs", "copilot-extension.json", "README.md", "web/app.mjs", "web/index.html", "test/smoke.test.mjs"]) {
        assert.ok(await exists(join(c.dir, f)), `missing ${f}`);
        const content = await read(join(c.dir, f));
        assert.doesNotMatch(content, /[\u2013\u2014]/, `${f} must use ASCII dashes`);
      }

      // Verify extension.json shape and parity with canvasConfig.
      const extManifest = JSON.parse(await read(join(c.dir, "extension.json")));
      assert.equal(extManifest.version, 1);
      assert.equal(extManifest.initialization, "module");
      assert.equal(extManifest.canvases.length, 1);
      assert.equal(extManifest.canvases[0].id, c.name);
      assert.equal(extManifest.canvases[0].displayName, "Gen Test");

      // Scoped kit & icon subset.
      const kitDir = join(c.dir, "canvas-kit");
      const kitManifest = JSON.parse(await read(join(kitDir, ".kit-features.json")));
      assert.deepEqual(kitManifest.icons, c.icons);
      const subset = await import(pathToFileURL(join(kitDir, "vendor", "lucide.mjs")).href);
      assert.deepEqual(Object.keys(subset.default).sort(), c.canonicalIcons);
      assert.deepEqual(subset.aliases, c.expectedAliases);

      // Size budget & freshness.
      const actual = await totalBytes(c.dir);
      assert.ok(actual <= c.maxBytes, `actual ${actual} bytes exceeds ${c.maxBytes}`);
      assert.equal(run([FRESH, c.dir], work).status, 0);

      // Modern SDK adapter in extension.mjs.
      const extSrc = await read(join(c.dir, "extension.mjs"));
      assert.match(extSrc, /@microsoft\/copilot-sdk\/extension/);
      assert.match(extSrc, /canvases:\s*\{\s*definitions:\s*\[canvas\]\s*\}/);
      assert.match(extSrc, /SIGTERM/);
      assert.match(extSrc, /ephemeralQuery/);

      // Syntax check + smoke test.
      for (const f of ["canvas.mjs", "extension.mjs", "web/app.mjs", "test/smoke.test.mjs"]) {
        const chk = run(["--check", join(c.dir, f)], c.dir);
        assert.equal(chk.status, 0, `${f}: ${chk.stderr}`);
      }
      const smoke = run(["test/smoke.test.mjs"], c.dir);
      assert.equal(smoke.status, 0, smoke.stderr || smoke.stdout);
      assert.match(smoke.stdout, /checks passed/);
    });
  }

  await t.test("--eager flag and session-state targets omit extension.json and pass smoke tests", async () => {
    const eagerDir = join(work, "gen-eager");
    assert.equal(run([GEN, "gen-eager", "--dir", eagerDir, "--eager"], work).status, 0);
    assert.equal(await exists(join(eagerDir, "extension.json")), false);
    assert.equal(run(["test/smoke.test.mjs"], eagerDir).status, 0);

    const sessionDir = join(work, "session-state", "sess-1", "extensions", "gen-sess");
    assert.equal(run([GEN, "gen-sess", "--dir", sessionDir], work).status, 0);
    assert.equal(await exists(join(sessionDir, "extension.json")), false);
    assert.equal(run(["test/smoke.test.mjs"], sessionDir).status, 0);
  });

  await t.test("hostile --title still stamps a valid, runnable canvas", async () => {
    const nastyTitle = 'Danger " ' + "`" + " " + "${x}" + " <b>tag</b>";
    const dir = join(work, "gen-nasty");
    const gen = run([GEN, "gen-nasty", "--dir", dir, "--title", nastyTitle], work);
    assert.equal(gen.status, 0, gen.stderr || gen.stdout);
    for (const f of ["canvas.mjs", "web/app.mjs"]) {
      assert.equal(run(["--check", join(dir, f)], dir).status, 0);
    }
    assert.equal(run(["test/smoke.test.mjs"], dir).status, 0);
  });
});

// test/kit-demo.test.mjs - end-to-end verification tests for the all-features
// reference/kit-demo canvas and its dormant .github/extensions/kit-demo loader.

import assert from "node:assert/strict";
import http from "node:http";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const SKILL_ROOT = fileURLToPath(new URL("..", import.meta.url));
const REPO_ROOT = join(SKILL_ROOT, "..", "..");
const DEMO_DIR = join(SKILL_ROOT, "reference", "kit-demo");
const EXT_DIR = join(REPO_ROOT, ".github", "extensions", "kit-demo");

function endpoint(panelUrl, pathname) {
  const u = new URL(pathname, panelUrl);
  u.search = new URL(panelUrl).search;
  return u;
}

async function postAction(panelUrl, actionName, input = {}) {
  const res = await fetch(endpoint(panelUrl, "/action"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ actionName, input }),
  });
  return { status: res.status, headers: res.headers, body: await res.json() };
}

async function getState(panelUrl) {
  const res = await fetch(endpoint(panelUrl, "/state"));
  return { status: res.status, headers: res.headers, body: await res.json() };
}

function openSSE(panelUrl) {
  return new Promise((resolve) => {
    const u = endpoint(panelUrl, "/events");
    const frames = [];
    let buf = "";
    const req = http.get(
      { hostname: u.hostname, port: u.port, path: `${u.pathname}${u.search}`, headers: { Accept: "text/event-stream" } },
      (res) => {
        res.setEncoding("utf8");
        res.on("data", (chunk) => {
          buf += chunk;
          let idx;
          while ((idx = buf.indexOf("\n\n")) >= 0) {
            const raw = buf.slice(0, idx);
            buf = buf.slice(idx + 2);
            const line = raw.split("\n").find((l) => l.startsWith("data:"));
            if (line) {
              try { frames.push(JSON.parse(line.slice(5).trim())); } catch {}
            }
          }
        });
        resolve({ frames, close: () => req.destroy() });
      }
    );
  });
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(predicate, { timeout = 2000, step = 10 } = {}) {
  const deadline = Date.now() + timeout;
  for (;;) {
    if (predicate()) return;
    if (Date.now() >= deadline) throw new Error("until: timed out");
    await wait(step);
  }
}

test("kit-demo manifests, icons, syntax, and ASCII hygiene are valid", async () => {
  const refManifest = await readFile(join(DEMO_DIR, "extension.json"), "utf8");
  const projManifest = await readFile(join(EXT_DIR, "extension.json"), "utf8");
  assert.equal(projManifest, refManifest, ".github/extensions/kit-demo/extension.json must match reference/kit-demo/extension.json");

  const parsed = JSON.parse(refManifest);
  assert.equal(parsed.version, 1);
  assert.equal(parsed.initialization, "module");
  assert.equal(parsed.canvases.length, 1);
  assert.equal(parsed.canvases[0].id, "kit-demo");

  for (const rel of ["canvas.mjs", "extension.mjs", "web/app.mjs"]) {
    const chk = spawnSync(process.execPath, ["--check", join(DEMO_DIR, rel)], { encoding: "utf8" });
    assert.equal(chk.status, 0, `${rel}: ${chk.stderr}`);
  }
  const loaderChk = spawnSync(process.execPath, ["--check", join(EXT_DIR, "extension.mjs")], { encoding: "utf8" });
  assert.equal(loaderChk.status, 0, loaderChk.stderr);

  // Every icon used in web/app.mjs must resolve in the scoped vendored icons.mjs.
  const { hasIcon } = await import("../reference/kit-demo/canvas-kit/icons.mjs");
  const appSrc = await readFile(join(DEMO_DIR, "web", "app.mjs"), "utf8");
  const iconRefs = [
    ...new Set([
      ...[...appSrc.matchAll(/name="([a-z0-9-]+)"/g)].map((m) => m[1]),
      ...[...appSrc.matchAll(/icon:\s*"([a-z0-9-]+)"/g)].map((m) => m[1]),
      ...[...appSrc.matchAll(/icon="([a-z0-9-]+)"/g)].map((m) => m[1]),
    ]),
  ];
  assert.ok(iconRefs.length >= 15, "expected kit-demo to use at least 15 distinct icons");
  for (const name of iconRefs) {
    assert.equal(hasIcon(name), true, `missing vendored icon in kit-demo: ${name}`);
  }
  assert.doesNotMatch(appSrc, /&(?:amp|lt|gt|quot|nbsp|#\d+);/, "htm templates must not use raw HTML entities");

  for (const file of [
    join(DEMO_DIR, "canvas.mjs"),
    join(DEMO_DIR, "extension.mjs"),
    join(DEMO_DIR, "web", "app.mjs"),
    join(DEMO_DIR, "web", "index.html"),
    join(DEMO_DIR, "README.md"),
  ]) {
    const text = await readFile(file, "utf8");
    assert.doesNotMatch(text, /[\u2013\u2014]/, `${file} must use ASCII dashes`);
  }
});

test("kit-demo runtime exercises every Canvas Kit feature over real HTTP + SSE", async (t) => {
  const prevHome = process.env.COPILOT_HOME;
  const home = await mkdtemp(join(tmpdir(), "ck-demo-home-"));
  const wsDir = await mkdtemp(join(tmpdir(), "ck-demo-ws-"));
  process.env.COPILOT_HOME = home;

  const { canvasConfig } = await import("../reference/kit-demo/canvas.mjs");
  const { createCanvasRuntime } = await import("../reference/kit-demo/canvas-kit/server.mjs");
  const runtime = createCanvasRuntime(canvasConfig);

  t.after(async () => {
    await runtime.shutdown();
    if (prevHome === undefined) delete process.env.COPILOT_HOME;
    else process.env.COPILOT_HOME = prevHome;
    await rm(home, { recursive: true, force: true });
    await rm(wsDir, { recursive: true, force: true });
  });

  const open = await runtime.openInstance({
    instanceId: "demo-1",
    input: {},
    ctx: { instanceId: "demo-1", sessionId: "sess-demo", workspacePath: wsDir },
  });
  assert.match(open.url, /^http:\/\/127\.0\.0\.1:\d+\/\?capability=[0-9a-f]{64}$/);

  await t.test("capability token and CSP headers are enforced", async () => {
    const bare = new URL("/state", open.url);
    assert.equal((await fetch(bare)).status, 403);
    const okState = await getState(open.url);
    assert.equal(okState.status, 200);
    const csp = okState.headers.get("content-security-policy");
    assert.ok(csp && csp.includes("default-src 'none'") && !csp.includes("frame-ancestors 'none'"));
  });

  await t.test("shared CRUD, tick, metrics, poll, and inputSchema/stateSchema enforcement", async () => {
    const added = await postAction(open.url, "add_item", { text: "Verify demo", severity: "attention" });
    assert.equal(added.status, 200);
    const id = added.body.result.id;
    assert.ok(id);

    assert.equal((await postAction(open.url, "toggle_item", { id })).status, 200);
    assert.equal((await postAction(open.url, "tick", { note: "test tick" })).body.result.ticks, 1);
    assert.equal((await postAction(open.url, "set_poll_seconds", { seconds: 15 })).body.result.pollSec, 15);
    assert.equal((await postAction(open.url, "set_metrics", { count: 9900, deltaPct: -3.5 })).body.result.count, 9900);

    // inputSchema rejects negative poll seconds with 400 invalid_input
    const badPoll = await postAction(open.url, "set_poll_seconds", { seconds: -5 });
    assert.equal(badPoll.status, 400);
    assert.equal(badPoll.body.code, "invalid_input");

    // stateSchema rejects invalid mutation and rolls back ticks
    const badState = await postAction(open.url, "trigger_invalid_state", {});
    assert.equal(badState.status, 500);
    assert.match(badState.body.message, /invalid state/);
    assert.equal((await getState(open.url)).body.ticks, 1);

    assert.equal((await postAction(open.url, "remove_item", { id })).body.result.removed, 1);
  });

  await t.test("SSRF guards, safeFetch block, storage tiers, and githubStore validation", async () => {
    const blocked = await postAction(open.url, "check_url_safety", { target: "http://169.254.169.254/latest/meta-data/" });
    assert.equal(blocked.body.result.allowed, false);
    const allowed = await postAction(open.url, "check_url_safety", { target: "8.8.8.8" });
    assert.equal(allowed.body.result.allowed, true);

    const blockedFetch = await postAction(open.url, "fetch_source", { url: "http://127.0.0.1:1/secret" });
    assert.equal(blockedFetch.status, 200);
    assert.equal(blockedFetch.body.result.ok, false);
    assert.match(blockedFetch.body.result.error, /Blocked/);

    // Exercise sessionStore and workspaceStore via UI POST /action (not just direct invoke)
    // to confirm openInstance session/workspace metadata is preserved for UI requests,
    // and verify scratch contents do NOT leak into shared userStore state.
    const sessSave = await postAction(open.url, "save_scratch", { tier: "session", text: "sess-secret-val" });
    assert.equal(sessSave.status, 200);
    assert.equal(sessSave.body.result.saved, "sess-secret-val");
    const wsSave = await postAction(open.url, "save_scratch", { tier: "workspace", text: "ws-secret-val" });
    assert.equal(wsSave.status, 200);
    assert.equal(wsSave.body.result.ok, true);
    assert.equal(wsSave.body.result.saved, "ws-secret-val");
    const sharedStateRaw = JSON.stringify((await getState(open.url)).body);
    assert.ok(!sharedStateRaw.includes("sess-secret-val"), "session scratch must not leak into shared userStore");
    assert.ok(!sharedStateRaw.includes("ws-secret-val"), "workspace scratch must not leak into shared userStore");

    // Distinct non-alphanumeric domains (e.g. a/b vs a?b) must not collide on disk.
    const d1 = await runtime.openInstance({ instanceId: "dom-a", input: { domain: "a/b" }, ctx: { instanceId: "dom-a", input: { domain: "a/b" } } });
    const d2 = await runtime.openInstance({ instanceId: "dom-b", input: { domain: "a?b" }, ctx: { instanceId: "dom-b", input: { domain: "a?b" } } });
    await postAction(d1.url, "tick", { note: "only-in-a" });
    assert.equal((await getState(d1.url)).body.ticks, 1);
    assert.equal((await getState(d2.url)).body.ticks, 0);

    const ghBad = await postAction(open.url, "validate_github_store", { owner: "o", repo: "r", path: "../bad.json" });
    assert.equal(ghBad.body.result.ok, false);
    const ghGood = await postAction(open.url, "validate_github_store", { owner: "example-org", repo: "sample-repo", path: "state/demo.json" });
    assert.equal(ghGood.body.result.ok, true);
  });

  await t.test("host AI degrades offline, works when wired, and blocks agent-side askAgent", async () => {
    const offlineAi = await postAction(open.url, "ask_ai", { prompt: "hi" });
    assert.equal(offlineAi.body.result.ok, false);
    assert.match(offlineAi.body.result.error, /unavailable/i);

    const sent = [];
    runtime.setHost({
      ai: async (q) => `OK:${q.slice(-4)}`,
      askAgent: async (p) => { sent.push(p); return "queued"; },
    });

    const onlineAi = await postAction(open.url, "ask_ai", { prompt: "ping" });
    assert.equal(onlineAi.body.result.ok, true);
    assert.match(onlineAi.body.result.answer, /^OK:/);

    const onlineUiAgent = await postAction(open.url, "hand_to_agent", { prompt: "check repo" });
    assert.equal(onlineUiAgent.body.result.ok, true);
    assert.deepEqual(sent, ["check repo"]);

    const agentBlocked = await runtime.invokeFromAgent("hand_to_agent", { prompt: "loop" }, { instanceId: "demo-1" });
    assert.equal(agentBlocked.ok, false);
    assert.match(agentBlocked.error, /interactive canvas UI/i);
  });

  await t.test("run_self_checks passes 6/6 and pushOnRetarget updates live SSE clients", async () => {
    const checks = await postAction(open.url, "run_self_checks", {});
    assert.equal(checks.body.result.passed, checks.body.result.total);
    assert.equal(checks.body.result.total, 6);

    const summary = await postAction(open.url, "get_summary", {});
    assert.equal(summary.body.result.selfChecksPassed, "6/6");

    const sse = await openSSE(open.url);
    try {
      await until(() => sse.frames.length >= 1);
      assert.equal(sse.frames.at(-1).domain, "default");
      await runtime.openInstance({
        instanceId: "demo-1",
        input: { domain: "second-board" },
        ctx: { instanceId: "demo-1", input: { domain: "second-board" } },
      });
      await until(() => sse.frames.at(-1)?.domain === "second-board");
      assert.equal(sse.frames.at(-1).domain, "second-board");
    } finally {
      sse.close();
    }
  });
});

// test/http.test.mjs - standalone HTTP harness for the kit runtime (no SDK, no CLI).

import assert from "node:assert/strict";
import http from "node:http";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

function get(url, path) {
  return fetch(new URL(path, url)).then(async (r) => ({ status: r.status, headers: r.headers, body: await r.json().catch(() => null) }));
}
function action(url, actionName, input) {
  return fetch(new URL("/action", url), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ actionName, input }),
  }).then(async (r) => ({ status: r.status, body: await r.json() }));
}

function openSSE(url) {
  return new Promise((resolve) => {
    const u = new URL(url);
    const frames = [];
    let buf = "";
    const req = http.get(
      { hostname: u.hostname, port: u.port, path: "/events", headers: { Accept: "text/event-stream" } },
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
    if (Date.now() >= deadline) throw new Error("until: condition not met within timeout");
    await wait(step);
  }
}

test("decision-log kit runtime over standalone HTTP", async (t) => {
  const prevHome = process.env.COPILOT_HOME;
  const home = await mkdtemp(join(tmpdir(), "ck-test-"));
  process.env.COPILOT_HOME = home;

  const { canvasConfig } = await import("../reference/decision-log/canvas.mjs");
  const { createCanvasRuntime } = await import("../reference/decision-log/canvas-kit/server.mjs");

  const runtime = createCanvasRuntime(canvasConfig);
  t.after(async () => {
    await runtime.shutdown();
    if (prevHome === undefined) delete process.env.COPILOT_HOME;
    else process.env.COPILOT_HOME = prevHome;
    await rm(home, { recursive: true, force: true });
  });

  const open = await runtime.openInstance({ instanceId: "inst-1", input: {}, ctx: { instanceId: "inst-1", input: {} } });

  await t.test("openInstance returns a loopback url + title + status", () => {
    assert.match(open.url, /^http:\/\/127\.0\.0\.1:\d+\/$/);
    assert.equal(open.title, "Decision Log");
    assert.match(open.status, /0 decisions/);
  });

  await t.test("GET /state starts empty and includes default CSP header (without blocking iframe hosts)", async () => {
    const { status, headers, body } = await get(open.url, "/state");
    assert.equal(status, 200);
    assert.deepEqual(body.decisions, []);
    const csp = headers.get("content-security-policy");
    assert.ok(csp && csp.includes("default-src 'none'") && csp.includes("script-src 'self'"), `unexpected CSP: ${csp}`);
    assert.ok(!csp.includes("frame-ancestors 'none'"), `default CSP must allow host iframe navigation: ${csp}`);
  });

  await t.test("GET / serves the canvas html shell", async () => {
    const res = await fetch(new URL("/", open.url));
    const text = await res.text();
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type"), /text\/html/);
    assert.match(text, /id="app"/);
  });

  await t.test("GET /kit/client.mjs serves the compatibility barrel and core runtime", async () => {
    const [barrel, core] = await Promise.all([
      fetch(new URL("/kit/client.mjs", open.url)),
      fetch(new URL("/kit/core-client.mjs", open.url)),
    ]);
    assert.equal(barrel.status, 200);
    assert.equal(core.status, 200);
    assert.match(barrel.headers.get("content-type"), /javascript/);
    assert.match(await barrel.text(), /export \* from "\.\/core-client\.mjs"/);
    assert.match(await core.text(), /mountCanvas/);
  });

  await t.test("GET /kit/vendor/preact-htm-standalone.mjs serves vendored preact+htm", async () => {
    const res = await fetch(new URL("/kit/vendor/preact-htm-standalone.mjs", open.url));
    assert.equal(res.status, 200);
    assert.match(await res.text(), /export\{/);
  });

  await t.test("GET /kit/icons.mjs + vendored Lucide subset serve offline", async () => {
    const icons = await fetch(new URL("/kit/icons.mjs", open.url));
    assert.equal(icons.status, 200);
    assert.match(await icons.text(), /export function Icon/);
    const data = await fetch(new URL("/kit/vendor/lucide.mjs", open.url));
    assert.equal(data.status, 200);
    const body = await data.text();
    assert.match(body, /export default/);
    for (const name of ["plus", "trash-2", "circle-check", "list-todo"]) {
      assert.ok(body.includes(`"${name}":`), `missing icon ${name}`);
    }
  });

  let newId;
  await t.test("POST /action add_decision mutates shared state and persists durably", async () => {
    const { status, body } = await action(open.url, "add_decision", { title: "Use Preact + htm", note: "no build" });
    assert.equal(status, 200);
    assert.equal(body.ok, true);
    newId = body.result.id;
    assert.ok(newId);
    const after = await get(open.url, "/state");
    assert.equal(after.body.decisions.length, 1);
    assert.equal(after.body.decisions[0].title, "Use Preact + htm");
    assert.equal(after.body.decisions[0].status, "open");
    assert.ok(after.body.decisions[0].updatedAt);

    const file = join(home, "extensions", "decision-log", "artifacts", "default.json");
    const saved = JSON.parse(await readFile(file, "utf8"));
    assert.equal(saved.decisions.length, 1);
    assert.equal(saved.decisions[0].title, "Use Preact + htm");
  });

  await t.test("SSE pushes the latest state on action", async () => {
    const sse = await openSSE(open.url);
    try {
      await until(() => sse.frames.length >= 1);
      await action(open.url, "set_status", { id: newId, status: "decided" });
      await until(() => sse.frames.at(-1)?.decisions?.[0]?.status === "decided");
      assert.equal(sse.frames.at(-1).decisions[0].status, "decided");
    } finally {
      sse.close();
    }
  });

  await t.test("set_note, list_decisions, remove_decision work", async () => {
    await action(open.url, "set_note", { id: newId, note: "vendored, offline" });
    const list = await action(open.url, "list_decisions", {});
    assert.match(list.body.result.summary, /Use Preact \+ htm/);
    assert.equal(list.body.result.count, 1);
    const rmRes = await action(open.url, "remove_decision", { id: newId });
    assert.equal(rmRes.body.result.removed, 1);
    const after = await get(open.url, "/state");
    assert.equal(after.body.decisions.length, 0);
  });

  await t.test("unknown action, schema-invalid input, handler error, and malformed JSON return structured errors", async () => {
    const unk = await action(open.url, "does_not_exist", {});
    assert.equal(unk.status, 400);
    assert.equal(unk.body.code, "unknown_action");

    const inv = await action(open.url, "set_status", { id: "x", status: "bogus" });
    assert.equal(inv.status, 400);
    assert.equal(inv.body.code, "invalid_input");

    const handlerErr = await action(open.url, "add_decision", { title: "   " });
    assert.equal(handlerErr.status, 500);
    assert.match(handlerErr.body.message, /title is required/);

    const badJson = await fetch(new URL("/action", open.url), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{ not json",
    });
    const badBody = await badJson.json();
    assert.equal(badJson.status, 500);
    assert.equal(badBody.ok, false);
    assert.ok(badBody.code);
  });

  await t.test("domains are isolated and opt-in pushOnRetarget pushes the new domain over SSE", async () => {
    const open2 = await runtime.openInstance({
      instanceId: "inst-2",
      input: { domain: "feature-x" },
      ctx: { instanceId: "inst-2", input: { domain: "feature-x" } },
    });
    await action(open2.url, "add_decision", { title: "isolated decision" });
    const a = await get(open.url, "/state");
    const b = await get(open2.url, "/state");
    assert.equal(a.body.decisions.length, 0);
    assert.equal(b.body.decisions.length, 1);
    assert.equal(b.body.decisions[0].title, "isolated decision");

    const rtPush = createCanvasRuntime({
      ...canvasConfig,
      pushOnRetarget: true,
      loadState: undefined,
      saveState: undefined,
      createInitialState: (ctx) => ({ domain: ctx?.input?.domain ?? "default", decisions: [] }),
    });
    try {
      const p1 = await rtPush.openInstance({
        instanceId: "retarget-1",
        input: { domain: "alpha" },
        ctx: { instanceId: "retarget-1", input: { domain: "alpha" } },
      });
      const sse = await openSSE(p1.url);
      try {
        await until(() => sse.frames.length >= 1);
        assert.equal(sse.frames.at(-1).domain, "alpha");
        await rtPush.openInstance({
          instanceId: "retarget-1",
          input: { domain: "beta" },
          ctx: { instanceId: "retarget-1", input: { domain: "beta" } },
        });
        await until(() => sse.frames.at(-1)?.domain === "beta");
        assert.equal(sse.frames.at(-1).domain, "beta");
      } finally {
        sse.close();
      }
    } finally {
      await rtPush.shutdown();
    }
  });

  await t.test("path traversal is rejected", async () => {
    const res = await fetch(new URL("/..%2f..%2fcanvas.mjs", open.url));
    assert.ok(res.status === 403 || res.status === 404, `expected 403/404, got ${res.status}`);
  });

  await t.test("host-model actions degrade offline and succeed when wired", async () => {
    await action(open.url, "add_decision", { title: "Adopt SSE for live state" });
    const sumOffline = await action(open.url, "summarize", {});
    assert.equal(sumOffline.status, 200);
    assert.equal(sumOffline.body.result.ok, false);
    assert.match(sumOffline.body.result.error, /unavailable/i);

    const list = await get(open.url, "/state");
    const id = list.body.decisions[0].id;
    const handOffline = await action(open.url, "hand_to_agent", { id });
    assert.equal(handOffline.body.result.ok, false);

    const sentToAgent = [];
    runtime.setHost({
      ai: async (q) => "SUMMARY of: " + q.split("Decisions:\n")[1],
      askAgent: async (p) => { sentToAgent.push(p); return "queued"; },
    });

    const sumOnline = await action(open.url, "summarize", {});
    assert.match(sumOnline.body.result.summary, /SUMMARY of:/);
    const afterSum = await get(open.url, "/state");
    assert.match(afterSum.body.summary, /Adopt SSE for live state/);
    assert.equal(afterSum.body.summaryError, null);

    const handOnline = await action(open.url, "hand_to_agent", { id });
    assert.equal(handOnline.body.result.ok, true);
    assert.equal(sentToAgent.length, 1);
    assert.match(sentToAgent[0], /Adopt SSE for live state/);
    const afterHand = await get(open.url, "/state");
    assert.ok(afterHand.body.decisions[0].handedToAgentAt);
    assert.equal(afterHand.body.agentError, null);
  });

  await t.test("default instances enforce Host, Origin, Sec-Fetch-Site, JSON Content-Type, and UI-only askAgent", async () => {
    const rawGet = (target, headers) =>
      new Promise((resolve, reject) => {
        http.get(target, { headers }, (response) => {
          const chunks = [];
          response.on("data", (chunk) => chunks.push(chunk));
          response.on("end", () =>
            resolve({
              status: response.statusCode,
              headers: response.headers,
              text: Buffer.concat(chunks).toString("utf8"),
            }),
          );
        }).on("error", reject);
      });
    const before = await get(open.url, "/state");
    const id = before.body.decisions[0].id;
    const iframeNav = await rawGet(open.url, {
      "Sec-Fetch-Site": "cross-site",
      "Sec-Fetch-Mode": "navigate",
      "Sec-Fetch-Dest": "iframe",
    });
    assert.equal(iframeNav.status, 200);
    assert.match(iframeNav.text, /<!doctype html>/i);
    assert.match(String(iframeNav.headers.vary || ""), /Sec-Fetch-Site/i);
    assert.equal((await rawGet(open.url, {
      "Sec-Fetch-Site": "cross-site",
      "Sec-Fetch-Mode": "navigate",
      "Sec-Fetch-Dest": "document",
    })).status, 200);
    assert.equal((await fetch(new URL("/action", open.url), {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "https://foreign.invalid" },
      body: JSON.stringify({ actionName: "add_decision", input: { title: "blocked" } }),
    })).status, 403);
    assert.equal((await rawGet(new URL("/state", open.url), {
      "Sec-Fetch-Site": "cross-site",
      "Sec-Fetch-Mode": "cors",
      "Sec-Fetch-Dest": "empty",
    })).status, 403);
    assert.equal((await rawGet(new URL("/state", open.url), {
      "Sec-Fetch-Site": "cross-site",
      "Sec-Fetch-Mode": "navigate",
      "Sec-Fetch-Dest": "iframe",
    })).status, 403);
    assert.equal((await rawGet(new URL("/app.mjs", open.url), {
      "Sec-Fetch-Site": "cross-site",
      "Sec-Fetch-Mode": "no-cors",
      "Sec-Fetch-Dest": "script",
    })).status, 403);
    assert.equal((await rawGet(new URL("/state", open.url), { Host: "foreign.invalid" })).status, 403);
    assert.equal((await fetch(new URL("/action", open.url), {
      method: "POST",
      headers: { "Content-Type": "text/plain" },
      body: JSON.stringify({ actionName: "add_decision", input: { title: "blocked" } }),
    })).status, 415);
    const agentAttempt = await runtime.invokeFromAgent("hand_to_agent", { id }, { instanceId: "inst-1" });
    assert.equal(agentAttempt.ok, false);
    assert.match(agentAttempt.error, /interactive canvas UI/i);
  });

  await t.test("opt-in capabilities protect private state, SSE and actions with Host/Origin checks", async () => {
    const secure = createCanvasRuntime({
      ...canvasConfig,
      requireCapability: true,
      statusLine: undefined,
      loadState: undefined,
      saveState: undefined,
      createInitialState: () => ({ secret: "session-private" }),
    });
    try {
      const panel = await secure.openInstance({ instanceId: "private", input: {}, ctx: {} });
      const endpoint = (path) => {
        const target = new URL(path, panel.url);
        target.search = new URL(panel.url).search;
        return target;
      };
      for (const path of ["/state", "/events", "/action"]) {
        const response = await fetch(new URL(path, panel.url), { method: path === "/action" ? "POST" : "GET" });
        assert.equal(response.status, 403, path);
        assert.doesNotMatch(await response.text(), /session-private/);
      }
      const state = await fetch(endpoint("/state"));
      assert.equal(state.headers.get("referrer-policy"), "no-referrer");
      assert.deepEqual(await state.json(), { secret: "session-private" });
      const malformed = endpoint("/state");
      malformed.searchParams.set("capability", "\u00e9".repeat(64));
      assert.equal((await fetch(malformed)).status, 403);
      assert.equal((await fetch(endpoint("/state"), { headers: { Origin: "https://foreign.invalid" } })).status, 403);
      const stream = await fetch(endpoint("/events"));
      assert.equal(stream.status, 200);
      await stream.body.cancel();
      const sibling = await secure.openInstance({ instanceId: "sibling", input: {}, ctx: {} });
      const foreign = new URL("/state", sibling.url);
      foreign.search = new URL(panel.url).search;
      assert.equal((await fetch(foreign)).status, 403);
      await secure.closeInstance("private");
      const reopened = await secure.openInstance({ instanceId: "private", input: {}, ctx: {} });
      assert.notEqual(new URL(reopened.url).search, new URL(panel.url).search);
    } finally { await secure.shutdown(); }
  });

  await t.test("GET /state and GET /events return clean 500 JSON when loadState fails", async () => {
    let shouldFail = false;
    const failing = createCanvasRuntime({
      ...canvasConfig,
      statusLine: undefined,
      saveState: undefined,
      loadState: async (d) => {
        if (shouldFail) throw new Error(`corrupt store for ${d}`);
        return { ok: true };
      },
    });
    try {
      const panel = await failing.openInstance({ instanceId: "f1", input: {}, ctx: {} });
      // Switch instance to an uncached domain while loadState fails.
      failing._instances.get("f1").domainId = "broken-domain";
      shouldFail = true;

      const sRes = await fetch(new URL("/state", panel.url));
      assert.equal(sRes.status, 500);
      const sBody = await sRes.json();
      assert.equal(sBody.ok, false);
      assert.equal(sBody.code, "load_failed");
      assert.equal(sBody.message, "Failed to load canvas state");

      const eRes = await fetch(new URL("/events", panel.url));
      assert.equal(eRes.status, 500);
      const eBody = await eRes.json();
      assert.equal(eBody.ok, false);
      assert.equal(eBody.code, "load_failed");
    } finally {
      await failing.shutdown();
    }
  });

  await t.test("GET /events does not leak a dead client when aborted during slow loadState", async () => {
    let releaseLoad;
    let firstLoad = true;
    const slow = createCanvasRuntime({
      ...canvasConfig,
      statusLine: undefined,
      saveState: undefined,
      loadState: async () => {
        if (firstLoad) { firstLoad = false; return { ok: true }; }
        await new Promise((r) => { releaseLoad = r; });
        return { ok: true };
      },
    });
    try {
      const panel = await slow.openInstance({ instanceId: "s1", input: {}, ctx: {} });
      slow._instances.get("s1").domainId = "slow-domain";
      const u = new URL("/events", panel.url);
      const req = http.get({ hostname: u.hostname, port: u.port, path: u.pathname });
      req.on("error", () => {});
      await until(() => typeof releaseLoad === "function");
      req.destroy();
      await wait(30);
      releaseLoad();
      await wait(30);
      assert.equal(slow._instances.get("s1").clients.size, 0, "aborted SSE request must not leak a client handle");
    } finally {
      await slow.shutdown();
    }
  });

  await t.test("CSP can be customized or disabled via config.csp, and closeInstance drains keep-alive quickly", async () => {
    const noCsp = createCanvasRuntime({
      ...canvasConfig,
      csp: false,
      statusLine: undefined,
      loadState: undefined,
      saveState: undefined,
      createInitialState: () => ({ ok: true }),
    });
    try {
      const panel = await noCsp.openInstance({ instanceId: "k1", input: {}, ctx: {} });
      const res = await fetch(new URL("/state", panel.url));
      assert.equal(res.headers.get("content-security-policy"), null);
      const start = Date.now();
      await noCsp.closeInstance("k1");
      assert.ok(Date.now() - start < 1500, "closeInstance should not stall on keep-alive connections");
    } finally {
      await noCsp.shutdown();
    }
  });
});

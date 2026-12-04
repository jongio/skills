// test/client.test.mjs - unit tests for the DOM-free canvas transport
// (connectCanvas in kit/core-client.mjs).

import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { join } from "node:path";

const KIT = join(fileURLToPath(new URL("..", import.meta.url)), "kit");
const { connectCanvas, CanvasActionError } = await import(pathToFileURL(join(KIT, "client.mjs")).href);

const flush = () => new Promise((r) => setImmediate(r));

class FakeES {
  constructor(url) {
    this.url = url;
    this.onmessage = null;
    this.onopen = null;
    this.onerror = null;
    this.closed = false;
    FakeES.last = this;
  }
  message(data) { this.onmessage?.({ data: JSON.stringify(data) }); }
  raw(data) { this.onmessage?.({ data }); }
  open() { this.onopen?.(); }
  error() { this.onerror?.(); }
  close() { this.closed = true; }
}

test("connectCanvas lifecycle: initial refresh, SSE pushes, errors, invoke, close, capability", async (t) => {
  let stateBody = { items: ["a"], v: 1 };
  let actionResponse = { ok: true, result: { done: true } };
  let lastAction = null;
  const realFetch = globalThis.fetch;

  function installFetch() {
    lastAction = null;
    globalThis.fetch = async (url, opts) => {
      const u = String(url);
      if (u.endsWith("./state") || u.endsWith("/state")) {
        return { ok: true, status: 200, json: async () => stateBody };
      }
      if (u.endsWith("./action") || u.endsWith("/action")) {
        lastAction = JSON.parse(opts.body);
        return { ok: true, status: 200, json: async () => actionResponse };
      }
      throw new Error("unexpected fetch: " + u);
    };
  }

  t.after(() => { globalThis.fetch = realFetch; });

  installFetch();
  const states = [];
  const conns = [];
  const client = connectCanvas({
    EventSourceImpl: FakeES,
    onState: (s, c) => states.push({ s, c }),
    onConnected: (c) => conns.push(c),
  });

  await t.test("initial refresh fetches /state and fires onState", async () => {
    await flush();
    assert.deepEqual(client.state, { items: ["a"], v: 1 });
    assert.deepEqual(states.at(-1).s, { items: ["a"], v: 1 });
    assert.equal(client.connected, false, "no SSE open yet");
  });

  await t.test("an SSE message updates state and marks connected", () => {
    FakeES.last.message({ items: ["a", "b"], v: 2 });
    assert.deepEqual(client.state, { items: ["a", "b"], v: 2 });
    assert.equal(client.connected, true);
    assert.deepEqual(states.at(-1).s, { items: ["a", "b"], v: 2 });
    assert.equal(states.at(-1).c, true);
  });

  await t.test("onopen/onerror flip connected and fire onConnected", () => {
    FakeES.last.error();
    assert.equal(client.connected, false);
    assert.equal(conns.at(-1), false);
    FakeES.last.open();
    assert.equal(client.connected, true);
    assert.equal(conns.at(-1), true);
  });

  await t.test("a malformed SSE frame is ignored (state unchanged, no throw)", () => {
    const before = client.state;
    FakeES.last.raw("{ not json");
    assert.equal(client.state, before);
  });

  await t.test("invoke POSTs /action with the actionName + input and returns result", async () => {
    const r = await client.invoke("do_thing", { a: 1 });
    assert.deepEqual(r, { done: true });
    assert.deepEqual(lastAction, { actionName: "do_thing", input: { a: 1 } });
  });

  await t.test("invoke defaults missing input to {}", async () => {
    actionResponse = { ok: true, result: 5 };
    await client.invoke("no_input");
    assert.deepEqual(lastAction.input, {});
  });

  await t.test("invoke rejects with CanvasActionError on { ok:false }", async () => {
    actionResponse = { ok: false, code: "invalid_input", message: "nope" };
    await assert.rejects(
      () => client.invoke("bad"),
      (e) => e instanceof CanvasActionError && e.code === "invalid_input" && /nope/.test(e.message),
    );
  });

  await t.test("invoke includes HTTP status when non-JSON error body is returned", async () => {
    globalThis.fetch = async () => ({
      ok: false,
      status: 502,
      json: async () => { throw new SyntaxError("unexpected token"); },
    });
    await assert.rejects(
      () => client.invoke("fail"),
      (e) => e instanceof CanvasActionError && /HTTP 502/.test(e.message),
    );
    installFetch();
  });

  await t.test("close() closes EventSource and ignores subsequent events", () => {
    const es = FakeES.last;
    const beforeCount = states.length;
    client.close();
    assert.equal(es.closed, true);
    assert.equal(client.connected, false);
    es.message({ items: ["ignored"] });
    assert.equal(states.length, beforeCount);
  });

  await t.test("in-flight /state fetch (initial or manual refresh) does not clobber a newer SSE frame", async () => {
    let resolveState;
    globalThis.fetch = async () => new Promise((r) => { resolveState = r; });
    const cRace = connectCanvas({ EventSourceImpl: FakeES });
    FakeES.last.message({ v: 2, source: "sse" });
    resolveState({ ok: true, status: 200, json: async () => ({ v: 1, source: "stale-initial" }) });
    await flush();
    assert.deepEqual(cRace.state, { v: 2, source: "sse" });

    // Non-initial refresh() racing with a newer SSE frame must also be dropped.
    const manualPromise = cRace.refresh();
    FakeES.last.message({ v: 3, source: "sse-newer" });
    resolveState({ ok: true, status: 200, json: async () => ({ v: 2, source: "stale-manual" }) });
    await manualPromise;
    assert.deepEqual(cRace.state, { v: 3, source: "sse-newer" });

    cRace.close();
    installFetch();
  });

  await t.test("connectCanvas without an EventSource still refreshes (no throw)", async () => {
    stateBody = { ok: true };
    const only = [];
    const c2 = connectCanvas({ EventSourceImpl: null, onState: (s) => only.push(s) });
    await flush();
    assert.deepEqual(c2.state, { ok: true });
    assert.equal(c2.connected, false);
    assert.equal(only.length, 1);
    c2.close();
  });

  await t.test("protected canvases carry the capability on state, SSE, and action requests", async () => {
    const urls = [];
    globalThis.fetch = async (url) => {
      urls.push(String(url));
      return { ok: true, status: 200, json: async () => ({ ok: true, result: "accepted" }) };
    };
    const protectedClient = connectCanvas({ EventSourceImpl: FakeES, capability: "test-capability" });
    await flush();
    assert.equal(FakeES.last.url, "./events?capability=test-capability");
    assert.equal(await protectedClient.invoke("refresh", {}), "accepted");
    assert.deepEqual(urls, ["./state?capability=test-capability", "./action?capability=test-capability"]);
    protectedClient.close();
  });
});

// test/kit-runtime.test.mjs - unit tests for the kit runtime primitives:
// validate.mjs, server.mjs, net.mjs, storage.mjs, github-store.mjs, icons.mjs.

import assert from "node:assert/strict";
import http from "node:http";
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, parse, resolve, sep } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const KIT = join(ROOT, "kit");
const imp = (file) => import(pathToFileURL(join(KIT, file)).href);

async function throwsAsync(fn, re) {
  let threw = null;
  try { await fn(); } catch (e) { threw = e; }
  assert.ok(threw, "expected the call to throw");
  if (re) assert.match(String(threw.message), re);
  return threw;
}

test("kit runtime primitives: validate, server, net, storage, github-store, icons", async (t) => {
  const { validate } = await imp("validate.mjs");
  const { createCanvasRuntime, CanvasKitError } = await imp("server.mjs");
  const { isBlockedAddress, assertPublicUrl, safeFetch } = await imp("net.mjs");
  const { userStore, sessionStore, workspaceStore } = await imp("storage.mjs");
  const { githubStore } = await imp("github-store.mjs");
  const { hasIcon, lucideSVG, Icon } = await imp("icons.mjs");

  const prevHome = process.env.COPILOT_HOME;
  const home = await mkdtemp(join(tmpdir(), "ck-storage-"));
  process.env.COPILOT_HOME = home;
  t.after(async () => {
    if (prevHome === undefined) delete process.env.COPILOT_HOME;
    else process.env.COPILOT_HOME = prevHome;
    await rm(home, { recursive: true, force: true });
  });

  await t.test("validate.mjs checks objects, types, bounds, enums, and prototype keys", () => {
    const schema = { type: "object", properties: { a: { type: "string" }, n: { type: "number" } }, required: ["a"], additionalProperties: false };
    assert.deepEqual(validate(schema, { a: "hi" }), []);
    const errs = validate(schema, { n: "not-a-number", extra: 1 });
    assert.ok(errs.some((e) => /a: required/.test(e)));
    assert.ok(errs.some((e) => /n: expected number/.test(e)));
    assert.ok(errs.some((e) => /extra: unexpected property/.test(e)));

    assert.equal(validate({ enum: ["open", "done"] }, "nope").length, 1);
    assert.deepEqual(validate({ type: "integer" }, 3), []);
    assert.equal(validate({ type: "integer" }, 3.5).length, 1);
    assert.deepEqual(validate({ type: "array", items: { type: "string" } }, ["a", "b"]), []);
    assert.equal(validate({ type: "array", items: { type: "string" } }, ["a", 2]).length, 1);
    assert.equal(validate({ type: "string", minLength: 2 }, "x").length, 1);
    assert.equal(validate({ type: "number", minimum: 0 }, -1).length, 1);
    assert.deepEqual(validate(undefined, { anything: true }), []);

    const protoSchema = { type: "object", properties: { title: { type: "string" } }, additionalProperties: false };
    for (const bad of ["toString", "constructor", "valueOf", "hasOwnProperty", "__proto__"]) {
      const pErrs = validate(protoSchema, JSON.parse(`{"title":"ok","${bad}":1}`));
      assert.ok(pErrs.some((e) => e.includes(`${bad}: unexpected property`)));
    }
    assert.ok(validate({ type: "object", required: ["toString"] }, {}).some((e) => /toString: required/.test(e)));
    assert.equal(validate({ type: "object", properties: {}, additionalProperties: { type: "number" } }, JSON.parse('{"toString":"x"}')).length, 1);
  });

  await t.test("server.mjs enforces inputSchema, stateSchema rollback (incl. in-place, throwing updater, multi-set, & concurrent async)", async () => {
    let resumeSlow;
    const saved = [];
    const rt = createCanvasRuntime({
      id: "t", displayName: "T", description: "", assetsDir: KIT,
      createInitialState: () => ({ count: 0 }),
      saveState: async (_d, st) => { saved.push(structuredClone(st)); },
      stateSchema: { type: "object", properties: { count: { type: "integer", minimum: 0 } }, required: ["count"], additionalProperties: false },
      actions: {
        set_count: {
          inputSchema: { type: "object", properties: { count: { type: "integer" } }, required: ["count"], additionalProperties: false },
          handler: ({ set, input }) => { set((s) => ({ ...s, count: input.count })); return { count: input.count }; },
        },
        set_count_inplace: {
          inputSchema: { type: "object", properties: { count: { type: "integer" } }, required: ["count"], additionalProperties: false },
          handler: ({ set, input }) => { set((s) => { s.count = input.count; return s; }); return { count: input.count }; },
        },
        mutate_state_then_set: {
          handler: ({ state, set }) => { state.count = -99; set(state); },
        },
        mutate_and_throw: {
          handler: ({ set }) => { set((s) => { s.count = -88; throw new Error("updater boom"); }); },
        },
        multi_set_then_invalid: {
          handler: ({ set }) => { set((s) => ({ ...s, count: 7 })); set((s) => ({ ...s, count: -1 })); },
        },
        slow_invalid: {
          handler: async ({ set }) => {
            await new Promise((r) => { resumeSlow = r; });
            set((s) => ({ ...s, count: -1 }));
          },
        },
      },
    });

    assert.equal((await rt.invoke("set_count", { count: 5 }, { domainId: "d" })).count, 5);
    assert.equal((await rt.getState("d")).count, 5);

    const badInput = await throwsAsync(() => rt.invoke("set_count", { count: "x" }, { domainId: "d" }), /Invalid input/);
    assert.ok(badInput instanceof CanvasKitError && badInput.code === "invalid_input");
    assert.equal((await rt.getState("d")).count, 5);

    for (const name of ["constructor", "toString", "hasOwnProperty", "__proto__"]) {
      const err = await throwsAsync(() => rt.invoke(name, {}, { domainId: "d" }));
      assert.equal(err.code, "unknown_action");
    }

    await throwsAsync(() => rt.invoke("set_count", { count: -1 }, { domainId: "d" }), /invalid state/);
    assert.equal((await rt.getState("d")).count, 5);

    await throwsAsync(() => rt.invoke("set_count_inplace", { count: -1 }, { domainId: "d" }), /invalid state/);
    assert.equal((await rt.getState("d")).count, 5);

    // Out-of-band api.state mutation and throwing updater must leave live state untouched.
    await throwsAsync(() => rt.invoke("mutate_state_then_set", {}, { domainId: "d" }), /invalid state/);
    assert.equal((await rt.getState("d")).count, 5);
    await throwsAsync(() => rt.invoke("mutate_and_throw", {}, { domainId: "d" }), /updater boom/);
    assert.equal((await rt.getState("d")).count, 5);

    // Multi-set followed by an invalid set: committed valid state is persisted so memory & disk stay aligned.
    await throwsAsync(() => rt.invoke("multi_set_then_invalid", {}, { domainId: "d" }), /invalid state/);
    assert.equal((await rt.getState("d")).count, 7);
    assert.equal(saved.at(-1).count, 7);

    // Concurrent async regression: slow_invalid awaits while set_count commits count=9.
    // When slow_invalid subsequently produces invalid state and rolls back, count=9 must survive.
    const slowPromise = rt.invoke("slow_invalid", {}, { domainId: "d" });
    await rt.invoke("set_count", { count: 9 }, { domainId: "d" });
    resumeSlow();
    await throwsAsync(() => slowPromise, /invalid state/);
    assert.equal((await rt.getState("d")).count, 9, "concurrent rollback must preserve committed state");
  });

  await t.test("net.mjs blocks loopback, metadata, private, IPv6-mapped, and 30x redirect SSRF", async () => {
    for (const ip of ["127.0.0.1", "169.254.169.254", "10.0.0.1", "192.168.1.1", "::1", "::ffff:7f00:1", "::ffff:a9fe:a9fe", "168.63.129.16", "198.18.0.1", "224.0.0.1", "febf::1", "::ffff:0:127.0.0.1", "64:ff9b::169.254.169.254", "2002:7f00:1::1", "2001:0::1", "::1%lo0"]) {
      assert.equal(isBlockedAddress(ip), true, `${ip} must be blocked`);
    }
    assert.equal(isBlockedAddress("8.8.8.8"), false);
    assert.equal(isBlockedAddress("::ffff:0808:0808"), false);
    assert.equal(isBlockedAddress("2001:db8::7f00:1"), false);

    await throwsAsync(() => assertPublicUrl("http://127.0.0.1/"), /Blocked/);
    await throwsAsync(() => assertPublicUrl("http://169.254.169.254/"), /Blocked/);
    await throwsAsync(() => assertPublicUrl("http://localhost/"), /Blocked host/);
    await throwsAsync(() => assertPublicUrl("ftp://8.8.8.8/"), /protocol/);
    await throwsAsync(() => assertPublicUrl("http://[::ffff:127.0.0.1]/"), /Blocked/);
    await assertPublicUrl("http://8.8.8.8/");
    await throwsAsync(() => safeFetch("http://127.0.0.1:1/"), /Blocked/);

    const realFetch = globalThis.fetch;
    try {
      let calls = 0;
      let sawManual = false;
      globalThis.fetch = async (_url, opts) => {
        calls++;
        if (opts?.redirect === "manual") sawManual = true;
        return new Response(null, { status: 302, headers: { location: "http://169.254.169.254/latest/meta-data/" } });
      };
      await throwsAsync(() => safeFetch("http://8.8.8.8/"), /Blocked/);
      assert.equal(sawManual, true);
      assert.equal(calls, 1);

      calls = 0;
      globalThis.fetch = async () => {
        calls++;
        if (calls === 1) return new Response(null, { status: 302, headers: { location: "http://9.9.9.9/final" } });
        return new Response("ok", { status: 200 });
      };
      const okRes = await safeFetch("http://8.8.8.8/");
      assert.equal(okRes.status, 200);
      assert.equal(calls, 2);
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  await t.test("storage.mjs serializes concurrent saves and confines paths against traversal and symlinks", async () => {
    const store = userStore("concurrency-ext", "d.json");
    await Promise.all(Array.from({ length: 12 }, (_, i) => store.save({ n: i })));
    const loaded = await store.load();
    assert.ok(loaded && typeof loaded.n === "number");
    const dir = join(home, "extensions", "concurrency-ext", "artifacts");
    assert.deepEqual((await readdir(dir)).filter((f) => f.endsWith(".tmp")), []);

    assert.match(sessionStore("sess-123", "my-ext", "d.json").file.replace(/\\/g, "/"), /session-state\/sess-123\/extensions\/my-ext\/d\.json$/);
    assert.ok(resolve(sessionStore("..", "my-ext", "d.json").file).startsWith(resolve(join(home, "session-state")) + sep));
    assert.match(sessionStore(".", "my-ext", "d.json").file.replace(/\\/g, "/"), /session-state\/default\/extensions\/my-ext\/d\.json$/);
    assert.throws(() => userStore("../ext", "d.json"), /invalid extensionName/);
    assert.throws(() => userStore("my-ext", "../outside.json"), /escapes store root/);
    assert.throws(() => workspaceStore(home, "../outside.json"), /escapes store root/);
    const fsRoot = parse(home).root;
    assert.equal(workspaceStore(fsRoot, "board.json").file, join(fsRoot, "board.json"));
    assert.throws(() => workspaceStore(fsRoot, ".."), /escapes store root/);

    const wsRoot = join(home, "ws-confined");
    const outsideDir = join(home, "outside-secret");
    await mkdir(wsRoot, { recursive: true });
    await mkdir(outsideDir, { recursive: true });
    const outsideFile = join(outsideDir, "secret.json");
    await writeFile(outsideFile, JSON.stringify({ secret: "do-not-read" }), "utf8");
    await symlink(outsideDir, join(wsRoot, "linked"), process.platform === "win32" ? "junction" : "dir");
    const escapedStore = workspaceStore(wsRoot, "linked/secret.json");
    await throwsAsync(() => escapedStore.load(null), /symlinked|escapes store root/);
    await throwsAsync(() => escapedStore.save({ overwritten: true }), /symlinked|escapes store root/);
    assert.deepEqual(JSON.parse(await readFile(outsideFile, "utf8")), { secret: "do-not-read" });
  });

  await t.test("github-store.mjs handles ETag polling, 409 retries, path encoding, https apiBase, and size caps", async () => {
    const b64 = (s) => Buffer.from(s, "utf8").toString("base64");
    const ghJson = (obj, { status = 200, etag } = {}) =>
      new Response(JSON.stringify(obj), { status, headers: etag ? { "Content-Type": "application/json", etag } : { "Content-Type": "application/json" } });
    async function withFetch(stub, fn) {
      const realFetch = globalThis.fetch;
      const prevTok = process.env.GH_TOKEN;
      process.env.GH_TOKEN = "test-token";
      globalThis.fetch = stub;
      try { return await fn(); }
      finally {
        globalThis.fetch = realFetch;
        if (prevTok === undefined) delete process.env.GH_TOKEN; else process.env.GH_TOKEN = prevTok;
      }
    }

    const calls = [];
    await withFetch(async (url, init = {}) => {
      calls.push({ url: String(url), headers: init.headers ?? {} });
      if ((init.headers ?? {})["If-None-Match"] === '"e1"') return new Response(null, { status: 304 });
      return ghJson({ content: b64(JSON.stringify({ n: 1 })), sha: "sha1" }, { etag: '"e1"' });
    }, async () => {
      const store = githubStore({ owner: "o", repo: "r", path: "state/b.json" });
      assert.deepEqual(await store.load(null), { n: 1 });
      assert.equal((await store.poll()).changed, false);
    });

    const puts = [];
    let gets = 0;
    await withFetch(async (_url, init = {}) => {
      if ((init.method ?? "GET") === "GET") { gets++; return ghJson({ content: b64(JSON.stringify({ n: gets })), sha: "sha" + gets }); }
      const body = JSON.parse(init.body);
      puts.push(body);
      if (puts.length === 1) return ghJson({ message: "conflict" }, { status: 409 });
      return ghJson({ content: { sha: "newsha" } });
    }, async () => {
      const store = githubStore({ owner: "o", repo: "r", path: "b.json" });
      await store.load(null);
      await store.save({ hello: "world" });
      assert.equal(puts.length, 2);
      assert.equal(puts[0].sha, "sha1");
      assert.equal(puts[1].sha, "sha2");
    });

    await withFetch(async () => new Response("Not Found", { status: 404 }), async () => {
      assert.equal(await githubStore({ owner: "o", repo: "r", path: "b.json" }).load(null), null);
    });

    let seen = "";
    await withFetch(async (url) => { seen = String(url); return ghJson({ content: b64("{}"), sha: "s" }); }, async () => {
      await githubStore({ owner: "o/../x", repo: "r?a=1", path: "state/b.json" }).load(null);
      assert.ok(seen.includes("/repos/o%2F..%2Fx/r%3Fa%3D1/contents/state/b.json"));
    });
    assert.throws(() => githubStore({ owner: "..", repo: "r", path: "state/b.json" }), /dot segments/);
    assert.throws(() => githubStore({ owner: "o", repo: ".", path: "state/b.json" }), /dot segments/);
    assert.throws(() => githubStore({ owner: "o", repo: "r", path: "state/../other.json" }), /dot segments/);
    assert.throws(() => githubStore({ owner: "o", repo: "r", path: "b.json", apiBase: "http://169.254.169.254" }), /https/);

    await withFetch(async () => new Response(b64("{}"), { status: 200, headers: { "Content-Type": "application/json", "Content-Length": String(64 * 1024 * 1024) } }), async () => {
      await throwsAsync(() => githubStore({ owner: "o", repo: "r", path: "b.json" }).load(null), /too large/);
    });
  });

  await t.test("icons.mjs rejects prototype keys and resolves canonical + alias names", () => {
    assert.equal(hasIcon("circle-check"), true);
    assert.equal(hasIcon("trash-2"), true);
    for (const bad of ["toString", "constructor", "hasOwnProperty", "valueOf", "__proto__", 123]) {
      assert.equal(hasIcon(bad), false);
    }
    assert.equal(lucideSVG("toString"), "");
    assert.equal(Icon({ name: "constructor" }), null);
    assert.match(lucideSVG("circle-check"), /^<svg /);
  });

  await t.test("server.mjs caps SSE subscribers and enforces stateSchema on syncState", async () => {
    const rt = createCanvasRuntime({
      id: "sse", displayName: "SSE", description: "", assetsDir: KIT,
      createInitialState: () => ({ ok: true }), actions: {},
    });
    const open = await rt.openInstance({ instanceId: "s", input: {}, ctx: { instanceId: "s", input: {} } });
    const u = new URL(open.url);
    const openStream = () => new Promise((resolve, reject) => {
      const req = http.get({ hostname: u.hostname, port: u.port, path: "/events", agent: false, headers: { Accept: "text/event-stream" } }, (res) => { res.resume(); resolve({ status: res.statusCode, req }); });
      req.on("error", reject);
    });
    const conns = [];
    try {
      for (let i = 0; i < 64; i++) conns.push(await openStream());
      assert.ok(conns.every((c) => c.status === 200));
      const over = await openStream();
      conns.push(over);
      assert.equal(over.status, 503);
    } finally {
      for (const c of conns) { try { c.req.destroy(); } catch {} }
      await rt.shutdown();
    }

    let remote = { count: 3 };
    const syncRt = createCanvasRuntime({
      id: "sync", displayName: "Sync", description: "", assetsDir: KIT,
      createInitialState: () => ({ count: 0 }),
      stateSchema: { type: "object", properties: { count: { type: "integer", minimum: 0 } }, required: ["count"], additionalProperties: false },
      syncState: async () => ({ changed: true, state: remote }),
      syncIntervalMs: 50,
      actions: {},
    });
    try {
      await syncRt.getState("d");
      await syncRt._syncDomain("d");
      assert.deepEqual(await syncRt.getState("d"), { count: 3 });
      remote = null;
      await syncRt._syncDomain("d");
      assert.deepEqual(await syncRt.getState("d"), { count: 3 });
      remote = { count: -1, bogus: true };
      await syncRt._syncDomain("d");
      assert.deepEqual(await syncRt.getState("d"), { count: 3 });
    } finally {
      await syncRt.shutdown();
    }
  });
});

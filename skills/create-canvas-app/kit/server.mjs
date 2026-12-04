// canvas-kit/server.mjs
//
// SDK-free canvas runtime. Owns the per-instance loopback HTTP servers, the
// domain-keyed shared state, durable persistence, and SSE fan-out. It does NOT
// import the Copilot SDK so it can be booted directly from a Node test harness
// or Playwright. `extension.mjs` is the only file that talks to the SDK and it
// drives this runtime through `openInstance` / `invokeFromAgent` / `closeInstance`.
//
// Design notes (grounded in the Copilot App canvas contract):
//   * The app renders the returned loopback URL in an isolated native webview
//     (no IPC bridge), so the document is same-origin to its own server and we
//     need no CORS. We still bind 127.0.0.1 only.
//   * Durable state is keyed by a *domain id* derived from the open input - NOT
//     by instanceId - so multiple panels of the same logical thing stay in sync
//     and survive panel close/reopen.
//   * Action handlers are shared: the same handler map backs both agent-invoked
//     actions and UI POST /action calls. One source of truth.

import { createServer } from "node:http";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join, normalize, extname, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { validate } from "./validate.mjs";

const KIT_DIR = fileURLToPath(new URL(".", import.meta.url));

const DEFAULT_CSP =
  "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; " +
  "img-src 'self' data:; connect-src 'self'; frame-src 'none'; base-uri 'none'; " +
  "form-action 'none'";

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff2": "font/woff2",
};

export class CanvasKitError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "CanvasKitError";
    this.code = code;
  }
}

/**
 * @param {object} config
 * @param {string} config.id
 * @param {string} config.displayName
 * @param {string} config.description
 * @param {object} [config.inputSchema]
 * @param {(input:object, ctx:object)=>string} [config.resolveDomainId]
 * @param {(ctx:object)=>any|Promise<any>} [config.createInitialState]
 * @param {(domainId:string)=>any|Promise<any>} [config.loadState]
 * @param {(domainId:string, state:any)=>void|Promise<void>} [config.saveState]
 * @param {(domainId:string)=>{changed:boolean,state?:any}|Promise<{changed:boolean,state?:any}>} [config.syncState]  optional delta-poll of a SHARED durable source (e.g. githubStore.poll); when set with syncIntervalMs, remote changes are adopted + broadcast to viewers live
 * @param {number} [config.syncIntervalMs]  poll cadence for syncState; only polled while a domain has >=1 connected viewer
 * @param {Record<string,{description?:string,inputSchema?:object,handler:Function}>} config.actions
 * @param {object} [config.stateSchema]  optional JSON-Schema-subset for the durable state; when set, a mutation that violates it is rolled back and fails (500)
 * @param {boolean} [config.requireCapability]  protect data endpoints with a per-instance capability and Host/Origin checks
 * @param {boolean} [config.pushOnRetarget]  when true, re-opening an existing instanceId on a different domainId pushes the new domain state to its SSE clients immediately
 * @param {string|false} [config.csp]  optional Content-Security-Policy header value (defaults to strict loopback CSP; pass false to omit)
 * @param {string} config.assetsDir  absolute path to the canvas web/ folder
 * @param {(ctx:object,state:any)=>string} [config.statusLine]
 */
export function createCanvasRuntime(config) {
  if (!config?.assetsDir) throw new Error("createCanvasRuntime: assetsDir is required");
  if (!config?.actions) throw new Error("createCanvasRuntime: actions is required");

  const ASSETS_DIR = normalize(config.assetsDir);
  const CSP_HEADER = config.csp === false ? null : (typeof config.csp === "string" ? config.csp : DEFAULT_CSP);
  const domains = new Map(); // domainId -> { state }
  const loading = new Map(); // domainId -> Promise<{ state }>  (in-flight cold loads)
  const instances = new Map(); // instanceId -> { server, url, domainId, clients:Set<res> }

  // Host-model capabilities, injected by extension.mjs after it joins the
  // session (see `setHost`). Kept here so server.mjs stays SDK-free: it never
  // imports the Copilot SDK, it just forwards to whatever `host` provides.
  // Null until wired (e.g. standalone HTTP tests), so the api guards below.
  let host = null;
  function setHost(h) {
    host = h ?? null;
  }

  async function getDomain(domainId, ctx) {
    const existing = domains.get(domainId);
    if (existing) return existing;
    // Memoize the in-flight cold load so concurrent first-touches of the same
    // domain share ONE record. Without this, each caller would await loadState
    // independently and publish its own { state } (last writer wins the map),
    // letting an in-flight invoke() mutate+persist an orphaned copy while the
    // map and SSE fan-out show a different winner - silent persisted-vs-shown
    // divergence of the durable shared state this kit promises to keep in sync.
    let pending = loading.get(domainId);
    if (!pending) {
      pending = (async () => {
        let state;
        if (config.loadState) state = await config.loadState(domainId);
        if (state == null) {
          state = config.createInitialState ? await config.createInitialState(ctx) : {};
        }
        const d = { state };
        domains.set(domainId, d);
        return d;
      })().finally(() => loading.delete(domainId));
      loading.set(domainId, pending);
    }
    return pending;
  }

  function broadcast(domainId) {
    const d = domains.get(domainId);
    if (!d) return;
    const payload = `data: ${JSON.stringify(d.state)}\n\n`;
    for (const inst of instances.values()) {
      if (inst.domainId !== domainId) continue;
      for (const res of inst.clients) {
        try { res.write(payload); } catch { /* dropped client */ }
      }
    }
  }

  // ---- optional shared-state sync (repo-backed multiplayer) ----------------
  // When config.syncState + config.syncIntervalMs are set, poll the durable
  // source on an interval and adopt+broadcast remote changes, so collaborators
  // editing a SHARED store (e.g. githubStore) see each other's edits live. We
  // only poll a domain while at least one SSE client is watching it - no viewers,
  // no network - so API usage stays proportional to real use. syncState returns
  // { changed:boolean, state? }; a cheap unchanged poll (ETag 304) is changed:false.
  const syncing = new Set(); // domainIds with an in-flight poll (prevents overlap)
  let syncTimer = null;

  function domainHasViewers(domainId) {
    for (const inst of instances.values()) {
      if (inst.domainId === domainId && inst.clients.size > 0) return true;
    }
    return false;
  }

  async function syncDomain(domainId) {
    if (syncing.has(domainId)) return; // last tick still in flight - skip
    syncing.add(domainId);
    try {
      const out = await config.syncState(domainId);
      // Adopt only a real, non-null remote state. A null (file deleted upstream)
      // is ignored so a transient upstream gap can't blank a live board.
      if (out?.changed && out.state != null) {
        const d = domains.get(domainId);
        if (d) {
          // Adopted remote state must clear the SAME stateSchema gate the invoke()
          // path enforces. A collaborator (or a hand-edit on github.com) can push a
          // shape that violates the schema; adopting it unvalidated would broadcast a
          // corrupt shape to every viewer AND poison the next invoke()'s rollback
          // baseline (structuredClone would snapshot the already-invalid state).
          // Reject (skip) an invalid remote instead - the next valid write reconciles.
          if (config.stateSchema && validate(config.stateSchema, out.state, "sync-remote").length) {
            return;
          }
          d.state = out.state;
          broadcast(domainId);
        }
      }
    } catch {
      // A transient network/API error must not kill the timer; retry next tick.
    } finally {
      syncing.delete(domainId);
    }
  }

  function syncTick() {
    for (const domainId of domains.keys()) {
      if (domainHasViewers(domainId)) syncDomain(domainId);
    }
  }

  // Floor the poll cadence: a mistakenly tiny interval (e.g. 1ms) would hammer the
  // durable source - for githubStore that means burning the GitHub API rate limit in
  // seconds. 2s is well below any real collaboration-latency need.
  const MIN_SYNC_INTERVAL_MS = 2000;

  function startSync() {
    if (syncTimer || typeof config.syncState !== "function") return;
    const requested = Number(config.syncIntervalMs) || 0;
    if (requested <= 0) return;
    const ms = Math.max(requested, MIN_SYNC_INTERVAL_MS);
    syncTimer = setInterval(syncTick, ms);
    syncTimer.unref?.(); // never keep the process alive just to poll
  }

  function stopSync() {
    if (syncTimer) { clearInterval(syncTimer); syncTimer = null; }
  }

  // Core action invoker - the single code path behind both agent and UI actions.
  async function invoke(actionName, input, ctx) {
    // Own-property lookup: `config.actions[actionName]` via bracket access would
    // otherwise reach inherited members (e.g. "constructor", "toString"). The
    // handler-typeof check below already rejects those, but resolving by
    // Object.hasOwn keeps the boundary explicit and consistent with validate.mjs.
    const action =
      typeof actionName === "string" && Object.hasOwn(config.actions, actionName)
        ? config.actions[actionName]
        : null;
    if (!action || typeof action.handler !== "function") {
      throw new CanvasKitError("unknown_action", `Unknown action: ${actionName}`);
    }
    // Enforce the declared inputSchema at the boundary (agent OR ui). The schema
    // is a contract authors already write; validating it here turns "declared but
    // unchecked" into a typed boundary and stops a malformed/typo'd payload from
    // reaching the handler. A shape violation is the CALLER's fault -> invalid_input
    // (HTTP 400). Business rules ("title can't be blank") still live in the handler
    // and surface as a 500, so a schema-valid-but-empty string reaches the handler.
    if (action.inputSchema) {
      const errs = validate(action.inputSchema, input ?? {}, "input");
      if (errs.length) {
        throw new CanvasKitError("invalid_input", `Invalid input for '${actionName}': ${errs.join("; ")}`);
      }
    }
    const domainId = ctx?.domainId ?? "default";
    const d = await getDomain(domainId, ctx);
    let mutated = false;
    const api = {
      // When stateSchema is configured, return a clone so in-place mutations on
      // `api.state` cannot corrupt live state before set() validates them.
      get state() { return config.stateSchema ? structuredClone(d.state) : d.state; },
      set(next) {
        // When stateSchema is configured, pass a clone to functional updaters and
        // validate BEFORE committing to d.state so a throwing or invalid updater
        // can never corrupt live state or clobber concurrent async commits.
        const current = config.stateSchema ? structuredClone(d.state) : d.state;
        const candidate = typeof next === "function" ? next(current) : next;
        if (config.stateSchema) {
          const errs = validate(config.stateSchema, candidate, "state");
          if (errs.length) {
            throw new Error(`Action '${actionName}' produced invalid state: ${errs.join("; ")}`);
          }
        }
        d.state = config.stateSchema ? structuredClone(candidate) : candidate;
        mutated = true;
      },
      input: input ?? {},
      ctx: ctx ?? {},
      // ---- host model access (wired by extension.mjs via setHost) ----------
      // ai(question) -> Promise<string>: a silent, no-tools host-model query
      // that is NOT added to the conversation history. It DOES run against the
      // ambient conversation context, so frame prompts as self-contained
      // functions ("You are X. Output ONLY ...") to avoid context bleed.
      ai: (question) => {
        if (typeof host?.ai !== "function") {
          throw new CanvasKitError(
            "ai_unavailable",
            "ai() is unavailable: the canvas runtime has no host model wired " +
              "(running standalone, or extension.mjs didn't call runtime.setHost). " +
              "Host-model calls only work when the canvas runs under the Copilot app.",
          );
        }
        return host.ai(question);
      },
      // askAgent(prompt) -> Promise<unknown>: hand a prompt to the MAIN agent in
      // the user's conversation. Visible in chat and tool-capable - use for
      // "do X in the repo" actions, NOT silent canvas text generation (use ai).
      askAgent: (prompt) => {
        if (ctx?.source === "agent") {
          throw new CanvasKitError(
            "agent_forbidden",
            "askAgent() is restricted to interactive canvas UI actions and cannot be triggered from an agent action call.",
          );
        }
        if (typeof host?.askAgent !== "function") {
          throw new CanvasKitError(
            "agent_unavailable",
            "askAgent() is unavailable: the canvas runtime has no host agent wired " +
              "(running standalone, or extension.mjs didn't call runtime.setHost).",
          );
        }
        return host.askAgent(prompt);
      },
    };
    let result;
    try {
      result = await action.handler(api);
    } finally {
      if (mutated) {
        if (config.saveState) await config.saveState(domainId, d.state);
        broadcast(domainId);
      }
    }
    return result === undefined ? { ok: true } : result;
  }

  // Resolve the domain for an agent-side call from the SDK context (which carries
  // instanceId + input). Prefer an already-open instance's domain; else derive.
  function domainFor(input, ctx) {
    const inst = ctx?.instanceId ? instances.get(ctx.instanceId) : null;
    if (inst) return inst.domainId;
    return config.resolveDomainId ? config.resolveDomainId(input ?? {}, ctx ?? {}) || "default" : "default";
  }

  async function invokeFromAgent(actionName, input, sdkCtx) {
    const domainId = domainFor(input, sdkCtx);
    return invoke(actionName, input, { ...sdkCtx, domainId, source: "agent" });
  }

  // ---- static file serving (path-traversal safe, Windows-safe) -------------
  async function serveFile(res, baseDir, relPath) {
    const base = normalize(baseDir).replace(/[\\/]+$/, "");
    const clean = normalize(relPath).replace(/^([/\\])+/, "");
    const abs = normalize(join(base, clean));
    if (abs !== base && !abs.startsWith(base + sep)) {
      res.writeHead(403).end("forbidden");
      return;
    }
    try {
      const body = await readFile(abs);
      res.writeHead(200, {
        "Content-Type": MIME[extname(abs)] ?? "application/octet-stream",
        "X-Content-Type-Options": "nosniff",
      });
      res.end(body);
    } catch {
      res.writeHead(404).end("not found");
    }
  }

  // POST /action bodies are tiny JSON envelopes; cap buffering so a hostile
  // local client can't force unbounded memory growth on the loopback runtime.
  const MAX_BODY_BYTES = 1 << 20; // 1 MiB

  // Cap concurrent SSE subscribers PER INSTANCE. A canvas panel needs only one
  // /events stream (a couple across reopens); a runaway reconnect loop or a
  // hostile local process hitting the loopback port could otherwise accumulate
  // unbounded response handles + keep-alive timers. 64 is far above any real use.
  const MAX_SSE_CLIENTS = 64;

  function readBody(req) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      let size = 0;
      let aborted = false;
      req.on("data", (c) => {
        if (aborted) return;
        size += c.length;
        if (size > MAX_BODY_BYTES) {
          aborted = true;
          reject(new CanvasKitError("payload_too_large", "Request body too large"));
          req.destroy();
          return;
        }
        chunks.push(c);
      });
      req.on("end", () => { if (!aborted) resolve(Buffer.concat(chunks).toString("utf8")); });
      req.on("error", (e) => { if (!aborted) reject(e); });
    });
  }

  function makeRequestHandler(instanceId) {
    return async (req, res) => {
      const url = new URL(req.url, "http://127.0.0.1");
      const path = url.pathname;
      const inst = instances.get(instanceId);
      const domainId = inst?.domainId ?? "default";
      const expected = inst?.url ? new URL(inst.url) : null;
      const sensitive = ["/state", "/events", "/action"].includes(path);
      const isAllowedNavigation =
        !sensitive &&
        req.method === "GET" &&
        (path === "/" || extname(path) === ".html") &&
        req.headers["sec-fetch-mode"] === "navigate" &&
        (req.headers["sec-fetch-dest"] === "iframe" || req.headers["sec-fetch-dest"] === "document");
      res.setHeader("Referrer-Policy", "no-referrer");
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Vary", "Origin, Sec-Fetch-Site, Sec-Fetch-Mode, Sec-Fetch-Dest");
      if (CSP_HEADER) {
        res.setHeader("Content-Security-Policy", CSP_HEADER);
      }
      if (sensitive) {
        res.setHeader("Cache-Control", "no-store");
      }
      if (
        (expected && req.headers.host !== expected.host) ||
        (expected && req.headers.origin && req.headers.origin !== expected.origin) ||
        (req.headers["sec-fetch-site"] === "cross-site" && !isAllowedNavigation)
      ) {
        res.writeHead(403, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: false, code: "forbidden", message: "Forbidden host or origin" }));
        return;
      }
      if (config.requireCapability) {
        const supplied = url.searchParams.get("capability") || "";
        const suppliedBytes = Buffer.from(supplied);
        const expectedBytes = Buffer.from(inst.capability);
        const tokenMatches = suppliedBytes.length === expectedBytes.length &&
          timingSafeEqual(suppliedBytes, expectedBytes);
        if (sensitive && !tokenMatches) {
          res.writeHead(403, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: false, code: "forbidden", message: "Canvas capability required" }));
          return;
        }
      }

      // GET /state - current snapshot
      if (req.method === "GET" && path === "/state") {
        try {
          const d = await getDomain(domainId);
          res.writeHead(200, { "Content-Type": MIME[".json"] });
          res.end(JSON.stringify(d.state));
        } catch {
          if (!res.headersSent && !res.destroyed) {
            res.writeHead(500, { "Content-Type": MIME[".json"] });
            res.end(JSON.stringify({ ok: false, code: "load_failed", message: "Failed to load canvas state" }));
          }
        }
        return;
      }

      // GET /events - Server-Sent Events stream of state
      if (req.method === "GET" && path === "/events") {
        // Refuse once an instance is saturated, so subscribers can't grow without
        // bound (each holds a response handle + a keep-alive interval).
        if (inst && inst.clients.size >= MAX_SSE_CLIENTS) {
          res.writeHead(503, { "Content-Type": "text/plain", "Retry-After": "5" });
          res.end("too many event subscribers");
          return;
        }
        let d;
        try {
          d = await getDomain(domainId);
        } catch {
          if (!res.headersSent && !res.destroyed) {
            res.writeHead(500, { "Content-Type": MIME[".json"] });
            res.end(JSON.stringify({ ok: false, code: "load_failed", message: "Failed to load canvas state" }));
          }
          return;
        }
        if (req.destroyed || res.destroyed || !instances.has(instanceId)) {
          return;
        }
        if (inst && inst.clients.size >= MAX_SSE_CLIENTS) {
          res.writeHead(503, { "Content-Type": "text/plain", "Retry-After": "5" });
          res.end("too many event subscribers");
          return;
        }
        res.writeHead(200, {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache",
          Connection: "keep-alive",
        });
        res.write("retry: 1000\n\n");
        res.write(`data: ${JSON.stringify(d.state)}\n\n`);
        if (inst) inst.clients.add(res);
        const ping = setInterval(() => { try { res.write(": ping\n\n"); } catch {} }, 25000);
        ping.unref?.();
        let cleaned = false;
        const cleanup = () => {
          if (cleaned) return;
          cleaned = true;
          clearInterval(ping);
          if (inst) inst.clients.delete(res);
        };
        req.on("close", cleanup);
        res.on("close", cleanup);
        return;
      }

      // POST /action - UI-invoked action (same handlers as agent)
      if (req.method === "POST" && path === "/action") {
        if (!/^application\/json\b/i.test(String(req.headers["content-type"] || ""))) {
          res.writeHead(415, { "Content-Type": MIME[".json"] });
          res.end(JSON.stringify({ ok: false, code: "unsupported_media_type", message: "Content-Type must be application/json" }));
          return;
        }
        try {
          const { actionName, input } = JSON.parse(await readBody(req) || "{}");
          const result = await invoke(actionName, input, { instanceId, domainId, source: "ui" });
          res.writeHead(200, { "Content-Type": MIME[".json"] });
          res.end(JSON.stringify({ ok: true, result }));
        } catch (e) {
          // The body-too-large guard destroys the socket, so only respond when
          // the connection is still writable (the unknown-action / handler-throw
          // paths reach here with a live socket).
          if (!res.headersSent && !res.destroyed) {
            const code = typeof e?.code === "string" && e.code ? e.code : "error";
            const message = typeof e?.message === "string" && e.message ? e.message : "Action failed";
            res.writeHead(e instanceof CanvasKitError ? 400 : 500, { "Content-Type": MIME[".json"] });
            res.end(JSON.stringify({ ok: false, code, message }));
          }
        }
        return;
      }

      // GET /favicon.ico - avoid a noisy 404 in the canvas console
      if (req.method === "GET" && path === "/favicon.ico") {
        res.writeHead(204).end();
        return;
      }

      // GET /kit/* - kit client runtime, theme, vendored preact/htm
      if (req.method === "GET" && path.startsWith("/kit/")) {
        await serveFile(res, KIT_DIR, path.slice("/kit/".length));
        return;
      }

      // GET / and everything else - canvas web assets
      if (req.method === "GET") {
        const rel = path === "/" ? "index.html" : path;
        await serveFile(res, ASSETS_DIR, rel);
        return;
      }

      res.writeHead(405).end("method not allowed");
    };
  }

  function listen(server) {
    return new Promise((resolve) => {
      server.listen(0, "127.0.0.1", () => resolve(server.address().port));
    });
  }

  /**
   * Open (or focus) a canvas instance. Idempotent per instanceId.
   * @returns {Promise<{url:string,title:string,status?:string}>}
   */
  async function openInstance({ instanceId, input, ctx }) {
    // Validate the open input against the declared inputSchema (same contract the
    // actions get). A bad open payload fails fast with invalid_input rather than
    // silently resolving the wrong domain.
    if (config.inputSchema) {
      const errs = validate(config.inputSchema, input ?? {}, "open input");
      if (errs.length) {
        throw new CanvasKitError("invalid_input", `Invalid open input: ${errs.join("; ")}`);
      }
    }
    const domainId = config.resolveDomainId
      ? config.resolveDomainId(input ?? {}, ctx ?? {}) || "default"
      : "default";
    const d = await getDomain(domainId, ctx); // warm + load durable state

    let inst = instances.get(instanceId);
    if (inst) {
      const changedDomain = inst.domainId !== domainId;
      inst.domainId = domainId; // re-target if reopened with new input
      if (changedDomain && config.pushOnRetarget && inst.clients.size > 0) {
        const payload = `data: ${JSON.stringify(d.state)}\n\n`;
        for (const res of inst.clients) {
          try { res.write(payload); } catch { /* dropped client */ }
        }
      }
    } else {
      const server = createServer();
      inst = { server, url: "", domainId, clients: new Set(), capability: config.requireCapability ? randomBytes(32).toString("hex") : null };
      instances.set(instanceId, inst);
      server.on("request", makeRequestHandler(instanceId));
      const port = await listen(server);
      inst.url = `http://127.0.0.1:${port}/`;
      if (inst.capability) inst.url += `?capability=${inst.capability}`;
    }

    return {
      url: inst.url,
      title: config.displayName,
      status: config.statusLine ? config.statusLine(ctx ?? {}, d.state) : undefined,
    };
  }

  async function closeInstance(instanceId) {
    const inst = instances.get(instanceId);
    if (!inst) return;
    instances.delete(instanceId);
    for (const res of inst.clients) { try { res.end(); } catch {} }
    inst.clients.clear();
    const closed = new Promise((r) => inst.server.close(() => r()));
    inst.server.closeIdleConnections?.();
    inst.server.closeAllConnections?.();
    await closed;
  }

  async function shutdown() {
    stopSync();
    await Promise.all([...instances.keys()].map(closeInstance));
  }

  async function getState(domainId = "default") {
    return (await getDomain(domainId)).state;
  }

  startSync(); // no-op unless config.syncState + syncIntervalMs are set

  return {
    config,
    setHost,
    openInstance,
    closeInstance,
    shutdown,
    invoke, // direct (tests)
    invokeFromAgent, // agent-side, resolves domain from ctx
    getState,
    _instances: instances,
    _syncDomain: syncDomain, // manual one-shot sync (tests)
  };
}

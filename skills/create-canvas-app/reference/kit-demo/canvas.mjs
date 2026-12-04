// canvas.mjs - Canvas Kit Demo & Verifier (SDK-free runtime definition).
// Exercises every Canvas Kit module: server.mjs (CSP, capability, stateSchema,
// inputSchema, pushOnRetarget), validate.mjs, storage.mjs (user/session/workspace),
// github-store.mjs, net.mjs (SSRF guards + safeFetch), deeplinks.mjs, format.mjs,
// version.mjs, and host AI (ctx.ai + ctx.askAgent).

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { userStore, sessionStore, workspaceStore } from "./canvas-kit/storage.mjs";
import { githubStore } from "./canvas-kit/github-store.mjs";
import { assertPublicUrl, isBlockedAddress, safeFetch } from "./canvas-kit/net.mjs";
import { nid } from "./canvas-kit/format.mjs";
import {
  APP_DEEP_LINK_SCHEME,
  isRepoFullName,
  quoteUntrusted,
  buildSessionDeepLink,
  buildNewChatDeepLink,
  buildNewAutomationDeepLink,
  hostedLauncherUrl,
} from "./canvas-kit/deeplinks.mjs";
import { validate } from "./canvas-kit/validate.mjs";
import { KIT_VERSION } from "./canvas-kit/version.mjs";

const [declaration] = JSON.parse(
  readFileSync(new URL("./extension.json", import.meta.url), "utf8")
).canvases;

const EXT_NAME = "kit-demo";
const SEVERITIES = ["success", "accent", "attention", "danger", "muted"];
const MAX_FETCH_PREVIEW_BYTES = 4096;

// Remember non-secret session/workspace metadata per open instanceId so UI
// POST /action calls resolve the same sessionStore / workspaceStore tier.
const instanceMeta = new Map();

function rememberInstanceMeta(ctx) {
  if (!ctx?.instanceId) return;
  const prev = instanceMeta.get(ctx.instanceId) ?? {};
  const sessionId = ctx.sessionId ? String(ctx.sessionId) : prev.sessionId;
  const workspacePath = typeof ctx.workspacePath === "string" && ctx.workspacePath.trim()
    ? ctx.workspacePath.trim()
    : prev.workspacePath;
  instanceMeta.set(ctx.instanceId, { sessionId, workspacePath });
}

function resolveInstanceMeta(ctx) {
  const saved = ctx?.instanceId ? instanceMeta.get(ctx.instanceId) : null;
  return {
    sessionId: ctx?.sessionId ? String(ctx.sessionId) : (saved?.sessionId || "default"),
    workspacePath:
      typeof ctx?.workspacePath === "string" && ctx.workspacePath.trim()
        ? ctx.workspacePath.trim()
        : (saved?.workspacePath || ""),
  };
}

function fileFor(domainId) {
  const raw = String(domainId || "default");
  const safe = raw.replace(/[^A-Za-z0-9._-]/g, "_") || "default";
  if (safe === raw && safe !== "." && safe !== "..") {
    return userStore(EXT_NAME, `${safe}.json`);
  }
  const suffix = createHash("sha256").update(raw).digest("hex").slice(0, 12);
  return userStore(EXT_NAME, `${safe.slice(0, 48)}-${suffix}.json`);
}

function sessionScratch(ctx, fileName = "scratch.json") {
  const { sessionId } = resolveInstanceMeta(ctx);
  return sessionStore(sessionId, EXT_NAME, fileName);
}

function workspaceScratch(ctx) {
  const { workspacePath } = resolveInstanceMeta(ctx);
  if (!workspacePath) return null;
  return workspaceStore(workspacePath, "kit-demo-scratch.json");
}

async function readBoundedPreview(res, maxBytes = MAX_FETCH_PREVIEW_BYTES) {
  if (!res.body || typeof res.body.getReader !== "function") {
    return (await res.text()).slice(0, 240);
  }
  const reader = res.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (total < maxBytes) {
      const { done, value } = await reader.read();
      if (done) break;
      const take = Math.min(value.byteLength, maxBytes - total);
      chunks.push(value.subarray(0, take));
      total += take;
      if (total >= maxBytes) break;
    }
  } finally {
    try { await reader.cancel(); } catch {}
  }
  return Buffer.concat(chunks.map((c) => Buffer.from(c))).toString("utf8").slice(0, 240);
}

const stateSchema = {
  type: "object",
  required: ["domain", "kitVersion", "ticks", "pollSec", "items", "metrics"],
  properties: {
    domain: { type: "string", minLength: 1 },
    kitVersion: { type: "string", minLength: 1 },
    ticks: { type: "integer", minimum: 0 },
    lastTickAt: { type: ["string", "null"] },
    lastTickNote: { type: "string" },
    pollSec: { type: "integer", minimum: 0, maximum: 300 },
    repo: { type: ["string", "null"] },
    metrics: {
      type: "object",
      required: ["count", "deltaPct"],
      properties: {
        count: { type: "number" },
        deltaPct: { type: "number" },
      },
      additionalProperties: false,
    },
    items: {
      type: "array",
      items: {
        type: "object",
        required: ["id", "text", "done", "severity", "createdAt"],
        properties: {
          id: { type: "string", minLength: 1 },
          text: { type: "string", minLength: 1 },
          done: { type: "boolean" },
          severity: { type: "string", enum: SEVERITIES },
          createdAt: { type: "string" },
        },
        additionalProperties: false,
      },
    },
    netCheck: { type: ["object", "null"] },
    fetchResult: { type: ["object", "null"] },
    scratch: {
      type: "object",
      properties: {
        lastSessionSaveAt: { type: ["string", "null"] },
        lastWorkspaceSaveAt: { type: ["string", "null"] },
        workspaceAvailable: { type: "boolean" },
      },
      additionalProperties: false,
    },
    githubStoreCheck: { type: ["object", "null"] },
    aiResult: { type: ["object", "null"] },
    agentResult: { type: ["object", "null"] },
    selfChecks: { type: ["object", "null"] },
  },
  additionalProperties: false,
};

const handlers = {
  add_item: ({ state, set, input }) => {
    const text = String(input.text ?? "").trim();
    if (!text) throw new Error("text is required");
    const severity = SEVERITIES.includes(input.severity) ? input.severity : "accent";
    const item = { id: nid(), text, done: false, severity, createdAt: new Date().toISOString() };
    set((cur) => ({ ...cur, items: [item, ...cur.items] }));
    return { id: item.id, count: state.items.length + 1 };
  },

  toggle_item: ({ set, input }) => {
    let found = false;
    set((cur) => ({
      ...cur,
      items: cur.items.map((item) => {
        if (item.id !== input.id) return item;
        found = true;
        return { ...item, done: !item.done };
      }),
    }));
    if (!found) throw new Error(`No item with id ${input.id}`);
    return { ok: true };
  },

  remove_item: ({ set, input }) => {
    let removed = 0;
    set((cur) => {
      const next = cur.items.filter((item) => item.id !== input.id);
      removed = cur.items.length - next.length;
      return { ...cur, items: next };
    });
    return { removed };
  },

  tick: ({ set, input }) => {
    const now = new Date().toISOString();
    const note = typeof input.note === "string" ? input.note.trim() : "";
    let nextTicks = 0;
    set((cur) => {
      nextTicks = cur.ticks + 1;
      return { ...cur, ticks: nextTicks, lastTickAt: now, lastTickNote: note };
    });
    return { ticks: nextTicks, lastTickAt: now };
  },

  set_poll_seconds: ({ set, input }) => {
    set((cur) => ({ ...cur, pollSec: input.seconds }));
    return { pollSec: input.seconds };
  },

  set_metrics: ({ set, input }) => {
    let updated;
    set((cur) => {
      updated = {
        count: typeof input.count === "number" ? input.count : cur.metrics.count,
        deltaPct: typeof input.deltaPct === "number" ? input.deltaPct : cur.metrics.deltaPct,
      };
      return { ...cur, metrics: updated };
    });
    return updated;
  },

  set_repo: ({ set, input }) => {
    const raw = String(input.repo ?? "").trim();
    if (!raw) {
      set((cur) => ({ ...cur, repo: null }));
      return { repo: null };
    }
    if (!isRepoFullName(raw)) {
      throw new Error(`Invalid repo "${raw}". Expected owner/repo.`);
    }
    set((cur) => ({ ...cur, repo: raw }));
    return { repo: raw };
  },

  check_url_safety: async ({ set, input }) => {
    const target = String(input.target ?? "").trim();
    const checkedAt = new Date().toISOString();
    let allowed = false;
    let detail = "";
    if (/^[0-9a-f:.%]+$/i.test(target) && !target.includes("://")) {
      const blocked = isBlockedAddress(target);
      allowed = !blocked;
      detail = blocked ? `IP blocked by isBlockedAddress(${target})` : `Public IP allowed (${target})`;
    } else {
      try {
        await assertPublicUrl(target);
        allowed = true;
        detail = "Public URL passed assertPublicUrl()";
      } catch (err) {
        allowed = false;
        detail = String(err?.message ?? err);
      }
    }
    const netCheck = { target, allowed, detail, checkedAt };
    set((cur) => ({ ...cur, netCheck }));
    return netCheck;
  },

  fetch_source: async ({ set, input }) => {
    const url = String(input.url ?? "").trim();
    const fetchedAt = new Date().toISOString();
    try {
      const res = await safeFetch(url, {
        timeoutMs: 8000,
        headers: { Accept: "application/json", "User-Agent": "canvas-kit-demo" },
      });
      const text = await readBoundedPreview(res);
      const fetchResult = {
        url,
        ok: res.ok,
        status: res.status,
        preview: text,
        error: res.ok ? null : `HTTP ${res.status}`,
        fetchedAt,
      };
      set((cur) => ({ ...cur, fetchResult }));
      return fetchResult;
    } catch (err) {
      const fetchResult = {
        url,
        ok: false,
        status: null,
        preview: "",
        error: String(err?.message ?? err),
        fetchedAt,
      };
      set((cur) => ({ ...cur, fetchResult }));
      return fetchResult;
    }
  },

  save_scratch: async ({ set, input, ctx }) => {
    const text = String(input.text ?? "");
    const savedAt = new Date().toISOString();
    if (input.tier === "session") {
      const store = sessionScratch(ctx, "scratch.json");
      await store.save({ text, savedAt });
      const roundTrip = await store.load(null);
      // Keep tier-scoped contents out of shared userStore; record timestamp only.
      set((cur) => ({
        ...cur,
        scratch: { ...cur.scratch, lastSessionSaveAt: savedAt },
      }));
      return { tier: "session", ok: true, saved: roundTrip?.text ?? "", savedAt };
    }
    const wsStore = workspaceScratch(ctx);
    if (!wsStore) {
      set((cur) => ({
        ...cur,
        scratch: { ...cur.scratch, workspaceAvailable: false },
      }));
      return { tier: "workspace", ok: false, error: "workspacePath is not available in this context" };
    }
    await wsStore.save({ text, savedAt });
    const roundTrip = await wsStore.load(null);
    set((cur) => ({
      ...cur,
      scratch: { ...cur.scratch, lastWorkspaceSaveAt: savedAt, workspaceAvailable: true },
    }));
    return { tier: "workspace", ok: true, saved: roundTrip?.text ?? "", savedAt };
  },

  validate_github_store: ({ set, input }) => {
    const checkedAt = new Date().toISOString();
    try {
      const opts = {
        owner: input.owner,
        repo: input.repo,
        path: input.path,
        ...(input.apiBase ? { apiBase: input.apiBase } : {}),
      };
      const store = githubStore(opts);
      const result = { ok: true, target: store.file, detail: "Configuration valid (offline check)", checkedAt };
      set((cur) => ({ ...cur, githubStoreCheck: result }));
      return result;
    } catch (err) {
      const result = { ok: false, target: "", detail: String(err?.message ?? err), checkedAt };
      set((cur) => ({ ...cur, githubStoreCheck: result }));
      return result;
    }
  },

  ask_ai: async ({ set, input, ai }) => {
    const prompt = String(input.prompt ?? "").trim();
    if (!prompt) throw new Error("prompt is required");
    const at = new Date().toISOString();
    try {
      const answer = (await ai(
        "You are verifying a Canvas Kit demo. Output ONLY one concise plain-text sentence answering: " + prompt
      )).trim();
      const aiResult = { ok: true, prompt, answer, error: null, at };
      set((cur) => ({ ...cur, aiResult }));
      return aiResult;
    } catch (err) {
      const aiResult = { ok: false, prompt, answer: "", error: String(err?.message ?? err), at };
      set((cur) => ({ ...cur, aiResult }));
      return aiResult;
    }
  },

  hand_to_agent: async ({ set, input, askAgent }) => {
    const prompt = String(input.prompt ?? "").trim();
    if (!prompt) throw new Error("prompt is required");
    const at = new Date().toISOString();
    try {
      await askAgent(prompt);
      const agentResult = { ok: true, prompt, error: null, at };
      set((cur) => ({ ...cur, agentResult }));
      return agentResult;
    } catch (err) {
      const agentResult = { ok: false, prompt, error: String(err?.message ?? err), at };
      set((cur) => ({ ...cur, agentResult }));
      return agentResult;
    }
  },

  trigger_invalid_state: ({ set }) => {
    // ticks has minimum: 0 in stateSchema - runtime must reject and preserve prior state.
    set((cur) => ({ ...cur, ticks: -1 }));
    return { ok: true };
  },

  run_self_checks: async ({ set, ctx }) => {
    const checks = [];
    const record = (id, label, ok, detail) => checks.push({ id, label, ok: Boolean(ok), detail });

    // 1. validate.mjs prototype-key guard
    const protoErrs = validate(
      { type: "object", properties: { a: { type: "string" } }, additionalProperties: false },
      JSON.parse('{"a":"ok","toString":1}')
    );
    record("validate-proto", "validate.mjs rejects prototype keys", protoErrs.length === 1, protoErrs[0] || "missed");

    // 2. net.mjs SSRF blocking
    const ssrfBlocked =
      isBlockedAddress("127.0.0.1") &&
      isBlockedAddress("169.254.169.254") &&
      isBlockedAddress("::ffff:7f00:1") &&
      !isBlockedAddress("8.8.8.8");
    record("net-ssrf", "net.mjs blocks loopback/IMDS/IPv4-mapped IPv6", ssrfBlocked, ssrfBlocked ? "blocked private, allowed 8.8.8.8" : "guard mismatch");

    // 3. deeplinks.mjs builders + injection safety + repo-free session
    const dlRepo = buildSessionDeepLink({ repo: "example-org/sample-repo", issue: 42, model: "auto", reasoningEffort: "high" });
    const dlRepoFree = buildSessionDeepLink({ prompt: `Check ${quoteUntrusted("x&mode=autopilot")}`, agent: "sample:dev" });
    const dlBadInt = buildSessionDeepLink({ repo: "example-org/sample-repo", pr: "6.602e3" });
    const dlChat = buildNewChatDeepLink({ prompt: "Hello", send: false, model: "auto" });
    const dlAuto = buildNewAutomationDeepLink({ name: "Daily", trigger: "daily", time: ["08:00", "13:00"], mode: "cloud" });
    const dlWeb = hostedLauncherUrl(dlRepo, { entryPoint: "kit_demo" });
    const dlOk = Boolean(
      APP_DEEP_LINK_SCHEME === "ghapp" &&
      dlRepo && dlRepoFree && dlBadInt === null && dlChat && dlAuto && dlWeb &&
      new URL(dlRepoFree).searchParams.get("mode") === null
    );
    record("deeplinks", "deeplinks.mjs repo, repo-free, chat, automation, & injection safety", dlOk, dlOk ? "all builders verified" : "builder check failed");

    // 4. storage.mjs sessionStore round-trip (isolated file, never overwrites user scratch)
    let storeOk = false;
    let storeDetail = "";
    try {
      const st = sessionScratch(ctx, "self-check.json");
      const token = nid();
      await st.save({ text: `verified:${token}` });
      const readBack = await st.load(null);
      storeOk = readBack?.text === `verified:${token}`;
      storeDetail = storeOk ? "atomic write + readback ok" : "mismatch";
    } catch (err) {
      storeDetail = String(err?.message ?? err);
    }
    record("storage-session", "storage.mjs sessionStore atomic round-trip", storeOk, storeDetail);

    // 5. githubStore offline validation
    let ghOk = false;
    try {
      let rejectedHttp = false;
      try { githubStore({ owner: "o", repo: "r", path: "a.json", apiBase: "http://169.254.169.254" }); }
      catch { rejectedHttp = true; }
      let rejectedDot = false;
      try { githubStore({ owner: "o", repo: "r", path: "../escape.json" }); }
      catch { rejectedDot = true; }
      const valid = githubStore({ owner: "example-org", repo: "sample-repo", path: "state/demo.json" });
      ghOk = rejectedHttp && rejectedDot && valid.file === "example-org/sample-repo:state/demo.json";
    } catch {
      ghOk = false;
    }
    record("github-store", "github-store.mjs enforces https apiBase & path confinement", ghOk, ghOk ? "rejected unsafe, accepted valid" : "validation failed");

    // 6. format.mjs nid uniqueness
    const id1 = nid();
    const id2 = nid();
    record("format-nid", "format.mjs nid() generates distinct ids", Boolean(id1 && id2 && id1 !== id2), `${id1} != ${id2}`);

    const passed = checks.filter((c) => c.ok).length;
    const report = { passed, total: checks.length, kitVersion: KIT_VERSION, checkedAt: new Date().toISOString(), checks };
    set((cur) => ({ ...cur, selfChecks: report }));
    return report;
  },

  get_summary: ({ state }) => ({
    domain: state.domain,
    kitVersion: state.kitVersion,
    ticks: state.ticks,
    pollSec: state.pollSec,
    itemCount: state.items.length,
    repo: state.repo,
    selfChecksPassed: state.selfChecks ? `${state.selfChecks.passed}/${state.selfChecks.total}` : "not run",
  }),
};

export const canvasConfig = {
  ...declaration,
  assetsDir: fileURLToPath(new URL("./web/", import.meta.url)),
  requireCapability: true,
  pushOnRetarget: true,
  stateSchema,
  resolveDomainId: (input, ctx) => {
    rememberInstanceMeta(ctx);
    return input?.domain ? String(input.domain) : "default";
  },
  createInitialState: (ctx) => ({
    domain: ctx?.input?.domain ? String(ctx.input.domain) : "default",
    kitVersion: KIT_VERSION,
    ticks: 0,
    lastTickAt: null,
    lastTickNote: "",
    pollSec: 0,
    repo: "example-org/sample-repo",
    metrics: { count: 1_420_500, deltaPct: 12.45 },
    items: [
      { id: "seed-1", text: "Verify live SSE + Preact input focus", done: false, severity: "success", createdAt: new Date().toISOString() },
      { id: "seed-2", text: "Test SSRF guard, stateSchema rollback, and deep links", done: false, severity: "accent", createdAt: new Date().toISOString() },
    ],
    netCheck: null,
    fetchResult: null,
    scratch: {
      lastSessionSaveAt: null,
      lastWorkspaceSaveAt: null,
      workspaceAvailable: Boolean(ctx?.workspacePath),
    },
    githubStoreCheck: null,
    aiResult: null,
    agentResult: null,
    selfChecks: null,
  }),
  loadState: async (domainId) => {
    const loaded = await fileFor(domainId).load(null);
    if (!loaded || typeof loaded !== "object") return null;
    if (loaded.scratch && ("session" in loaded.scratch || "workspace" in loaded.scratch)) {
      loaded.scratch = {
        lastSessionSaveAt: loaded.scratch.lastSessionSaveAt ?? null,
        lastWorkspaceSaveAt: loaded.scratch.lastWorkspaceSaveAt ?? null,
        workspaceAvailable: Boolean(loaded.scratch.workspaceAvailable),
      };
    }
    return loaded;
  },
  saveState: async (domainId, state) => fileFor(domainId).save(state),
  statusLine: (_ctx, state) => `kit ${state.kitVersion} | ${state.ticks} ticks | ${state.items.length} items`,
  actions: Object.fromEntries(
    declaration.actions.map((a) => [a.name, { ...a, handler: handlers[a.name] }])
  ),
};

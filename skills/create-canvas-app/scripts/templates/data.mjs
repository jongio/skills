// scripts/templates/data.mjs - external-data / auto-refresh canvas template.

import { CORE_KIT_FILES } from "./shared.mjs";

const INPUT_SCHEMA = {
  type: "object",
  properties: {
    domain: { type: "string", description: "Logical board to open. Omit for the default." },
  },
  additionalProperties: false,
};

const ACTIONS = [
  {
    name: "refresh",
    description: "Fetch the latest items from the source URL and update the canvas.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "set_source",
    description: "Change the upstream source URL.",
    inputSchema: {
      type: "object",
      properties: { url: { type: "string", description: "JSON endpoint returning a list." } },
      required: ["url"],
      additionalProperties: false,
    },
  },
  {
    name: "set_auto_refresh",
    description: "Set the auto-refresh interval in seconds (0 turns it off).",
    inputSchema: {
      type: "object",
      properties: { seconds: { type: "number", description: "Interval in seconds; 0 disables." } },
      required: ["seconds"],
      additionalProperties: false,
    },
  },
  {
    name: "clear",
    description: "Remove all loaded items.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "list_items",
    description: "Return a text summary of the current items (for the agent).",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
];

function canvasSource(lazy) {
  const declarationSetup = lazy
    ? `import { readFileSync } from "node:fs";

const [declaration] = JSON.parse(readFileSync(new URL("./extension.json", import.meta.url), "utf8")).canvases;`
    : `const declaration = {
  id: "{{name}}",
  displayName: {{titleJs}},
  description: {{descriptionJs}},
  inputSchema: ${JSON.stringify(INPUT_SCHEMA, null, 2).replace(/\n/g, "\n  ")},
  actions: ${JSON.stringify(ACTIONS, null, 2).replace(/\n/g, "\n  ")},
};`;

  return `// canvas.mjs - {{titleText}} canvas definition (data template; kit config; SDK-free).
//
// An EXTERNAL-DATA canvas: it fetches from the network inside an action handler,
// captures any error into shared state, and is auto-refreshed by the view. The
// agent and the user share the same state and the same handlers.
//
// Where things live:
//   * fetch() goes in the HANDLER/helper here - NEVER in the view.
//   * always use safeFetch (SSRF guard + AbortSignal.timeout).
//   * the view polls a "refresh" action on a visibility-gated timer (app.mjs).

import { fileURLToPath } from "node:url";
import { userStore } from "./canvas-kit/storage.mjs";
import { nid } from "./canvas-kit/format.mjs";
import { safeFetch } from "./canvas-kit/net.mjs";
${declarationSetup}

const EXT_NAME = "{{name}}";
const DEFAULT_SOURCE = "https://jsonplaceholder.typicode.com/posts?_limit=10";

function fileFor(domainId) {
  const safe = String(domainId).replace(/[^A-Za-z0-9._-]/g, "_") || "default";
  return userStore(EXT_NAME, \`\${safe}.json\`);
}

async function fetchItems(url) {
  const res = await safeFetch(url, {
    headers: { Accept: "application/json", "User-Agent": "copilot-canvas" },
  });
  if (!res.ok) throw new Error(\`HTTP \${res.status}\`);
  return mapItems(await res.json());
}

function mapItems(data) {
  const rows = Array.isArray(data) ? data : data?.items ?? [];
  return rows.slice(0, 50).map((row, i) => ({
    id: String(row.id ?? nid()),
    title: String(row.title ?? row.name ?? \`Item \${i + 1}\`),
    note: String(row.body ?? row.description ?? "").slice(0, 280),
  }));
}

const handlers = {
  refresh: async ({ state, set }) => {
    // Capture the input BEFORE awaiting; use a functional set() afterward so
    // we merge into the LATEST state and drop stale responses.
    const sourceUrl = state.sourceUrl;
    try {
      const items = await fetchItems(sourceUrl);
      set((current) => {
        if (current.sourceUrl !== sourceUrl) return current;
        return {
          ...current,
          items,
          error: items.length ? null : "No items returned.",
          lastRefresh: new Date().toISOString(),
        };
      });
      return { count: items.length, summary: \`Loaded \${items.length} item(s).\` };
    } catch (err) {
      const error = \`Couldn't load: \${String(err?.message ?? err)}\`;
      set((current) =>
        current.sourceUrl !== sourceUrl ? current : { ...current, error, lastRefresh: new Date().toISOString() }
      );
      return { ok: false, error };
    }
  },

  set_source: ({ state, set, input }) => {
    const url = String(input.url ?? "").trim();
    if (!url) throw new Error("url is required");
    set({ ...state, sourceUrl: url });
    return { sourceUrl: url };
  },

  set_auto_refresh: ({ state, set, input }) => {
    const seconds = Math.max(0, Number(input.seconds) || 0);
    set({ ...state, autoRefreshSec: seconds });
    return { autoRefreshSec: seconds };
  },

  clear: ({ state, set }) => {
    set({ ...state, items: [], error: null });
    return { ok: true };
  },

  list_items: ({ state }) => {
    if (!state.items.length) return { summary: "No items loaded.", count: 0 };
    const summary = state.items.map((i) => \`- \${i.title}\`).join("\\n");
    return { count: state.items.length, summary };
  },
};

export const canvasConfig = {
  ...declaration,
  assetsDir: fileURLToPath(new URL("./web/", import.meta.url)),
  resolveDomainId: (input) => (input?.domain ? String(input.domain) : "default"),
  createInitialState: () => ({
    items: [],
    error: null,
    lastRefresh: null,
    autoRefreshSec: 60,
    sourceUrl: DEFAULT_SOURCE,
  }),
  loadState: async (domainId) => fileFor(domainId).load(null),
  saveState: async (domainId, state) => fileFor(domainId).save(state),
  statusLine: (_ctx, state) => \`\${state.items.length} items\`,
  actions: Object.fromEntries(
    declaration.actions.map((a) => [a.name, { ...a, handler: handlers[a.name] }])
  ),
};
`;
}

const APP_MJS = `// web/app.mjs - Preact view for the {{titleText}} data canvas.
//
// EXTERNAL-DATA shape: items arrive over /events (SSE) like any shared state;
// the network fetch lives in the "refresh" action handler, not here. The view
// only TRIGGERS refresh - on a button and on a visibility-gated timer via the
// kit's pollWhileVisible helper, with the interval bound to durable state.

import { html, mountCanvas, useState, useEffect, useRef, pollWhileVisible, relativeTime } from "/kit/core-client.mjs";
import { Icon } from "/kit/icons.mjs";

const TITLE = {{titleJs}};

const INTERVALS = [
  { v: 0, label: "Off" },
  { v: 30, label: "30s" },
  { v: 60, label: "1m" },
  { v: 300, label: "5m" },
];

function Toolbar({ state, invoke }) {
  const [url, setUrl] = useState(state.sourceUrl ?? "");
  const [busy, setBusy] = useState(false);
  const inputRef = useRef(null);

  useEffect(() => {
    if (inputRef.current && document.activeElement === inputRef.current) return;
    setUrl(state.sourceUrl ?? "");
  }, [state.sourceUrl]);

  async function refresh() {
    if (busy) return;
    setBusy(true);
    try { await invoke("refresh"); } finally { setBusy(false); }
  }
  async function applySource() {
    const u = url.trim();
    if (!u) return;
    await invoke("set_source", { url: u });
    refresh();
  }

  return html\`
    <div class="ck-card ck-col" style="margin:12px 0 16px">
      <div class="ck-row">
        <input
          ref=\${inputRef}
          class="ck-input ck-grow"
          placeholder="Source URL..."
          value=\${url}
          onInput=\${(e) => setUrl(e.target.value)}
          onKeyDown=\${(e) => { if (e.key === "Enter") applySource(); }}
        />
        <button class="ck-btn" onClick=\${applySource}>Set</button>
      </div>
      <div class="ck-row">
        <button class="ck-btn ck-btn-primary" disabled=\${busy} onClick=\${refresh}>
          <\${Icon} name=\${busy ? "loader-circle" : "refresh-cw"} size=\${16} class=\${busy ? "ck-spinner" : ""} />
          \${busy ? "Refreshing..." : "Refresh"}
        </button>
        <span class="ck-grow"></span>
        <label class="ck-caption">Auto</label>
        <select
          class="ck-select"
          style="width:auto"
          value=\${String(state.autoRefreshSec ?? 0)}
          onChange=\${(e) => invoke("set_auto_refresh", { seconds: Number(e.target.value) })}
        >
          \${INTERVALS.map((o) => html\`<option value=\${String(o.v)}>\${o.label}</option>\`)}
        </select>
      </div>
    </div>
  \`;
}

function App({ state, invoke, connected }) {
  useEffect(() => {
    if (state && !state.lastRefresh) invoke("refresh").catch(() => {});
  }, [state?.lastRefresh]);
  useEffect(
    () => pollWhileVisible(() => invoke("refresh"), state?.autoRefreshSec || 0),
    [state?.autoRefreshSec]
  );

  if (!state) return html\`<p class="ck-muted">Loading...</p>\`;
  const items = state.items ?? [];

  return html\`
    <div>
      <div class="ck-spread" style="margin-bottom:14px">
        <div class="ck-row" style="gap:8px">
          <\${Icon} name="rss" size=\${20} />
          <h1 style="margin:0">\${TITLE}</h1>
        </div>
        <span class="ck-status">
          <span class=\${\`ck-dot \${connected ? "ck-dot-live" : "ck-dot-off"}\`}></span>
          \${connected ? "live" : "reconnecting..."}
        </span>
      </div>

      <\${Toolbar} state=\${state} invoke=\${invoke} />

      \${state.error
        ? html\`<div class="ck-callout ck-error" style="margin-bottom:12px">
            <\${Icon} name="circle-x" size=\${16} /><span>\${state.error}</span>
          </div>\`
        : null}

      <div class="ck-spread ck-caption" style="margin-bottom:8px">
        <span>\${items.length} item\${items.length === 1 ? "" : "s"}</span>
        <span>\${state.lastRefresh ? \`updated \${relativeTime(state.lastRefresh)}\` : "not loaded yet"}</span>
      </div>

      <div class="ck-col" style="gap:10px">
        \${items.length
          ? items.map((it) => html\`
              <div class="ck-card" key=\${it.id}>
                <div style="font-weight:var(--ck-fw-semibold)">\${it.title}</div>
                \${it.note ? html\`<div class="ck-muted" style="margin-top:6px">\${it.note}</div>\` : null}
              </div>\`)
          : html\`<div class="ck-empty"><\${Icon} name="inbox" size=\${20} />Nothing loaded yet. Hit Refresh.</div>\`}
      </div>
    </div>
  \`;
}

mountCanvas({ view: (model) => html\`<\${App} ...\${model} />\` });
`;

const SMOKE_BODY = `  await test("GET /state has the initial data shape", async () => {
    const s = await getState(open.url);
    assert.ok(Array.isArray(s.items));
    assert.equal(s.lastRefresh, null);
  });

  await test("set_source + set_auto_refresh mutate state", async () => {
    await post(open.url, "set_source", { url: "http://127.0.0.1:1/none" });
    await post(open.url, "set_auto_refresh", { seconds: 0 });
    const s = await getState(open.url);
    assert.equal(s.sourceUrl, "http://127.0.0.1:1/none");
    assert.equal(s.autoRefreshSec, 0);
  });

  await test("refresh records lastRefresh and captures the error (offline)", async () => {
    const { body } = await post(open.url, "refresh", {});
    assert.equal(body.ok, true);
    const s = await getState(open.url);
    assert.ok(s.lastRefresh, "lastRefresh should be set after a refresh attempt");
    assert.ok(s.error, "the failed fetch should be captured in state.error");
  });

  await test("relativeTime formats the captured lastRefresh", async () => {
    const { relativeTime } = await import("../canvas-kit/format.mjs");
    const s = await getState(open.url);
    const rel = relativeTime(s.lastRefresh);
    assert.equal(typeof rel, "string");
    assert.ok(rel.length > 0, "relativeTime should format the lastRefresh timestamp");
  });

  await test("clear empties items and error", async () => {
    await post(open.url, "clear", {});
    const s = await getState(open.url);
    assert.deepEqual(s.items, []);
    assert.equal(s.error, null);
  });`;

export const dataTemplate = {
  inputSchema: INPUT_SCHEMA,
  actions: ACTIONS,
  canvas: canvasSource,
  app: APP_MJS,
  smokeBody: SMOKE_BODY,
  maxBytes: 145_000,
  kit: {
    features: ["core", "icons:data", "network", "storage"],
    files: [...CORE_KIT_FILES, "net.mjs"],
    icons: ["circle-x", "inbox", "loader-circle", "refresh-cw", "rss"],
  },
};

// scripts/templates/ai.mjs - host-AI canvas template (ctx.ai + ctx.askAgent).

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
    name: "ask_ai",
    description: "Ask the host AI model a question silently (no tools, not added to chat history) and record the answer.",
    inputSchema: {
      type: "object",
      properties: { prompt: { type: "string", description: "What to ask the model." } },
      required: ["prompt"],
      additionalProperties: false,
    },
  },
  {
    name: "hand_to_agent",
    description: "Hand a prompt to the MAIN agent (visible in chat, tool-capable). Use for 'act in the repo' requests, not silent generation.",
    inputSchema: {
      type: "object",
      properties: { prompt: { type: "string", description: "Instruction for the main agent." } },
      required: ["prompt"],
      additionalProperties: false,
    },
  },
  {
    name: "remove_entry",
    description: "Delete an entry from the log.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string" } },
      required: ["id"],
      additionalProperties: false,
    },
  },
  {
    name: "clear",
    description: "Clear the whole log.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "list_entries",
    description: "Return a text summary of the log (for the agent).",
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

  return `// canvas.mjs - {{titleText}} canvas definition (ai template; kit config; SDK-free).
//
// A HOST-AI canvas: action handlers call the Copilot app's own model with no
// API keys and no external fetch:
//   * ctx.ai(question) -> Promise<string>  silent, no-tools model query
//   * ctx.askAgent(prompt) -> Promise<unknown>  hand a prompt to the main agent

import { fileURLToPath } from "node:url";
import { userStore } from "./canvas-kit/storage.mjs";
import { nid } from "./canvas-kit/format.mjs";
${declarationSetup}

const EXT_NAME = "{{name}}";

function fileFor(domainId) {
  const safe = String(domainId).replace(/[^A-Za-z0-9._-]/g, "_") || "default";
  return userStore(EXT_NAME, \`\${safe}.json\`);
}

const handlers = {
  ask_ai: async ({ set, input, ai }) => {
    const prompt = String(input.prompt ?? "").trim();
    if (!prompt) throw new Error("prompt is required");
    try {
      const answer = (await ai(
        \`You are a concise assistant embedded in a side-panel canvas. \` +
        \`Answer the request directly in plain text. Output ONLY the answer - \` +
        \`no preamble, no markdown headings, no surrounding quotes. Request: \${prompt}\`
      )).trim();
      const entry = { id: nid(), kind: "ai", prompt, answer, createdAt: new Date().toISOString() };
      set((current) => ({ ...current, error: null, entries: [entry, ...current.entries] }));
      return { id: entry.id, answer };
    } catch (err) {
      const error = String(err?.message ?? err);
      set((current) => ({ ...current, error }));
      return { ok: false, error };
    }
  },

  hand_to_agent: async ({ set, input, askAgent }) => {
    const prompt = String(input.prompt ?? "").trim();
    if (!prompt) throw new Error("prompt is required");
    try {
      await askAgent(prompt);
      const entry = {
        id: nid(),
        kind: "agent",
        prompt,
        answer: "Handed to the agent - watch the conversation.",
        createdAt: new Date().toISOString(),
      };
      set((current) => ({ ...current, error: null, entries: [entry, ...current.entries] }));
      return { id: entry.id, ok: true };
    } catch (err) {
      const error = String(err?.message ?? err);
      set((current) => ({ ...current, error }));
      return { ok: false, error };
    }
  },

  remove_entry: ({ state, set, input }) => {
    const entries = state.entries.filter((e) => e.id !== input.id);
    set({ ...state, entries });
    return { removed: state.entries.length - entries.length };
  },

  clear: ({ state, set }) => {
    set({ ...state, entries: [], error: null });
    return { ok: true };
  },

  list_entries: ({ state }) => {
    if (!state.entries.length) return { summary: "No entries yet.", count: 0 };
    const summary = state.entries
      .map((e) => \`- (\${e.kind}) \${e.prompt} -> \${e.answer}\`)
      .join("\\n");
    return { count: state.entries.length, summary };
  },
};

export const canvasConfig = {
  ...declaration,
  assetsDir: fileURLToPath(new URL("./web/", import.meta.url)),
  resolveDomainId: (input) => (input?.domain ? String(input.domain) : "default"),
  createInitialState: () => ({ entries: [], error: null }),
  loadState: async (domainId) => fileFor(domainId).load(null),
  saveState: async (domainId, state) => fileFor(domainId).save(state),
  statusLine: (_ctx, state) => \`\${state.entries.length} entries\`,
  actions: Object.fromEntries(
    declaration.actions.map((a) => [a.name, { ...a, handler: handlers[a.name] }])
  ),
};
`;
}

const APP_MJS = `// web/app.mjs - Preact view for the {{titleText}} ai canvas.
//
// The MODEL call never happens here - it lives in the "ask_ai" / "hand_to_agent"
// action handlers (canvas.mjs), which reach the host model. The view only
// TRIGGERS those actions and renders the shared log that arrives over /events.

import { html, mountCanvas, useState } from "/kit/core-client.mjs";
import { Icon } from "/kit/icons.mjs";

const TITLE = {{titleJs}};

function Composer({ invoke }) {
  const [prompt, setPrompt] = useState("");
  const [busy, setBusy] = useState(null); // "ai" | "agent" | null

  async function run(action) {
    const p = prompt.trim();
    if (!p || busy) return;
    setBusy(action === "ask_ai" ? "ai" : "agent");
    try {
      await invoke(action, { prompt: p });
      setPrompt("");
    } finally {
      setBusy(null);
    }
  }

  return html\`
    <div class="ck-card ck-col" style="margin:12px 0 16px">
      <textarea
        class="ck-textarea"
        placeholder="Ask the model anything..."
        value=\${prompt}
        onInput=\${(e) => setPrompt(e.target.value)}
        onKeyDown=\${(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) run("ask_ai"); }}
      ></textarea>
      <div class="ck-row">
        <button
          class="ck-btn ck-btn-primary"
          disabled=\${!prompt.trim() || !!busy}
          onClick=\${() => run("ask_ai")}
        >
          <\${Icon} name=\${busy === "ai" ? "loader-circle" : "sparkles"} size=\${16} class=\${busy === "ai" ? "ck-spinner" : ""} />
          \${busy === "ai" ? "Asking..." : "Ask AI"}
        </button>
        <button
          class="ck-btn"
          disabled=\${!prompt.trim() || !!busy}
          onClick=\${() => run("hand_to_agent")}
        >
          <\${Icon} name=\${busy === "agent" ? "loader-circle" : "send"} size=\${16} class=\${busy === "agent" ? "ck-spinner" : ""} />
          \${busy === "agent" ? "Sending..." : "Hand to agent"}
        </button>
      </div>
      <span class="ck-caption">Cmd/Ctrl + Enter asks the AI silently. "Hand to agent" drives the main chat.</span>
    </div>
  \`;
}

function Entry({ entry, invoke }) {
  const isAgent = entry.kind === "agent";
  return html\`
    <div class="ck-card ck-col" style="gap:8px">
      <div class="ck-spread">
        <span class=\${\`ck-badge \${isAgent ? "ck-badge-accent" : "ck-badge-success"}\`}>
          <\${Icon} name=\${isAgent ? "send" : "sparkles"} size=\${12} />
          \${isAgent ? "agent" : "ai"}
        </span>
        <button class="ck-btn ck-btn-sm ck-btn-danger" onClick=\${() => invoke("remove_entry", { id: entry.id })}>
          <\${Icon} name="trash-2" size=\${14} />
        </button>
      </div>
      <div style="font-weight:var(--ck-fw-semibold)">\${entry.prompt}</div>
      <div class="ck-muted" style="white-space:pre-wrap">\${entry.answer}</div>
    </div>
  \`;
}

function App({ state, invoke, connected }) {
  if (!state) return html\`<p class="ck-muted">Loading...</p>\`;
  const entries = state.entries ?? [];

  return html\`
    <div>
      <div class="ck-spread" style="margin-bottom:14px">
        <div class="ck-row" style="gap:8px">
          <\${Icon} name="wand-sparkles" size=\${20} />
          <h1 style="margin:0">\${TITLE}</h1>
        </div>
        <span class="ck-status">
          <span class=\${\`ck-dot \${connected ? "ck-dot-live" : "ck-dot-off"}\`}></span>
          \${connected ? "live" : "reconnecting..."}
        </span>
      </div>

      <\${Composer} invoke=\${invoke} />

      \${state.error
        ? html\`<div class="ck-callout ck-error" style="margin-bottom:12px">
            <\${Icon} name="circle-x" size=\${16} /><span>\${state.error}</span>
          </div>\`
        : null}

      <div class="ck-spread ck-caption" style="margin-bottom:8px">
        <span>\${entries.length} entr\${entries.length === 1 ? "y" : "ies"}</span>
        \${entries.length ? html\`<button class="ck-btn ck-btn-sm" onClick=\${() => invoke("clear")}>Clear</button>\` : null}
      </div>

      <div class="ck-col" style="gap:10px">
        \${entries.length
          ? entries.map((e) => html\`<\${Entry} key=\${e.id} entry=\${e} invoke=\${invoke} />\`)
          : html\`<div class="ck-empty"><\${Icon} name="messages-square" size=\${20} />Ask the model to get started.</div>\`}
      </div>
    </div>
  \`;
}

mountCanvas({ view: (model) => html\`<\${App} ...\${model} />\` });
`;

const SMOKE_BODY = `  await test("GET /state starts empty", async () => {
    const s = await getState(open.url);
    assert.deepEqual(s.entries, []);
    assert.equal(s.error, null);
  });

  await test("ask_ai with no host wired captures a friendly error (offline)", async () => {
    const { body } = await post(open.url, "ask_ai", { prompt: "hello" });
    assert.equal(body.ok, true);
    assert.equal(body.result.ok, false);
    assert.match(body.result.error, /unavailable/i);
    const s = await getState(open.url);
    assert.ok(s.error, "ai_unavailable should be captured into state.error");
    assert.deepEqual(s.entries, [], "no entry is recorded when the model is unavailable");
  });

  const sentToAgent = [];
  runtime.setHost({
    ai: async (q) => "ECHO:" + q,
    askAgent: async (p) => { sentToAgent.push(p); return "queued"; },
  });

  let aiId;
  await test("ask_ai records the model's answer once a host is wired", async () => {
    const { body } = await post(open.url, "ask_ai", { prompt: "ping" });
    aiId = body.result.id;
    assert.ok(aiId);
    assert.match(body.result.answer, /ECHO:/);
    const s = await getState(open.url);
    assert.equal(s.entries.length, 1);
    assert.equal(s.entries[0].kind, "ai");
    assert.equal(s.error, null, "a successful call clears the prior error");
  });

  await test("hand_to_agent forwards the prompt to the main agent", async () => {
    const { body } = await post(open.url, "hand_to_agent", { prompt: "do the thing" });
    assert.equal(body.result.ok, true);
    assert.deepEqual(sentToAgent, ["do the thing"]);
    const s = await getState(open.url);
    assert.equal(s.entries.length, 2);
    assert.equal(s.entries[0].kind, "agent");
  });

  await test("list_entries summarizes for the agent", async () => {
    const { body } = await post(open.url, "list_entries", {});
    assert.equal(body.result.count, 2);
  });

  await test("remove_entry + clear empty the log", async () => {
    await post(open.url, "remove_entry", { id: aiId });
    let s = await getState(open.url);
    assert.equal(s.entries.length, 1);
    await post(open.url, "clear", {});
    s = await getState(open.url);
    assert.deepEqual(s.entries, []);
    assert.equal(s.error, null);
  });`;

export const aiTemplate = {
  inputSchema: INPUT_SCHEMA,
  actions: ACTIONS,
  canvas: canvasSource,
  app: APP_MJS,
  smokeBody: SMOKE_BODY,
  maxBytes: 140_000,
  kit: {
    features: ["core", "host-ai", "icons:ai", "storage"],
    files: CORE_KIT_FILES,
    icons: ["circle-x", "loader-circle", "messages-square", "send", "sparkles", "trash-2", "wand-sparkles"],
  },
};

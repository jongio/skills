// scripts/templates/list.mjs - default user-entered list canvas template.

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
    name: "add_item",
    description: "Add an item to the board.",
    inputSchema: {
      type: "object",
      properties: { text: { type: "string", description: "Item text." } },
      required: ["text"],
      additionalProperties: false,
    },
  },
  {
    name: "toggle_item",
    description: "Toggle an item's done state.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string" } },
      required: ["id"],
      additionalProperties: false,
    },
  },
  {
    name: "remove_item",
    description: "Delete an item from the board.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string" } },
      required: ["id"],
      additionalProperties: false,
    },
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

  return `// canvas.mjs - {{titleText}} canvas definition (kit config; SDK-free).
//
// Shared state: the agent and the user read/write the SAME state through the
// SAME action handlers. State is durable per-user and keyed by a "domain"
// resolved from the open input (defaults to "default").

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
  add_item: ({ state, set, input }) => {
    const text = String(input.text ?? "").trim();
    if (!text) throw new Error("text is required");
    const item = { id: nid(), text, done: false, createdAt: new Date().toISOString() };
    set({ ...state, items: [item, ...state.items] });
    return { id: item.id, status: \`Added "\${item.text}"\` };
  },

  toggle_item: ({ state, set, input }) => {
    let found = false;
    const items = state.items.map((i) => {
      if (i.id !== input.id) return i;
      found = true;
      return { ...i, done: !i.done };
    });
    if (!found) throw new Error(\`No item with id \${input.id}\`);
    set({ ...state, items });
    return { ok: true };
  },

  remove_item: ({ state, set, input }) => {
    const items = state.items.filter((i) => i.id !== input.id);
    set({ ...state, items });
    return { removed: state.items.length - items.length };
  },

  list_items: ({ state }) => {
    if (!state.items.length) return { summary: "No items yet.", count: 0 };
    const summary = state.items
      .map((i) => \`- [\${i.done ? "x" : " "}] \${i.text}\`)
      .join("\\n");
    return { count: state.items.length, summary };
  },
};

export const canvasConfig = {
  ...declaration,
  assetsDir: fileURLToPath(new URL("./web/", import.meta.url)),
  resolveDomainId: (input) => (input?.domain ? String(input.domain) : "default"),
  createInitialState: () => ({ items: [] }),
  loadState: async (domainId) => fileFor(domainId).load(null),
  saveState: async (domainId, state) => fileFor(domainId).save(state),
  statusLine: (_ctx, state) => \`\${state.items.length} items\`,
  actions: Object.fromEntries(
    declaration.actions.map((a) => [a.name, { ...a, handler: handlers[a.name] }])
  ),
};
`;
}

const APP_MJS = `// web/app.mjs - Preact view for the {{titleText}} canvas.
//
// SHARED state arrives over /events (SSE); the agent mutates the same data.
// LOCAL UI state (the draft input) lives in useState. Because Preact DIFFS the
// DOM (no innerHTML repaint), live pushes never clobber what you're typing.

import { html, mountCanvas, useState } from "/kit/core-client.mjs";
import { Icon } from "/kit/icons.mjs";

const TITLE = {{titleJs}};

function NewItem({ invoke }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);

  async function add() {
    const t = text.trim();
    if (!t || busy) return;
    setBusy(true);
    try {
      await invoke("add_item", { text: t });
      setText("");
    } finally {
      setBusy(false);
    }
  }

  return html\`
    <div class="ck-card ck-row" style="margin:12px 0 16px">
      <input
        class="ck-input ck-grow"
        placeholder="Add an item..."
        value=\${text}
        onInput=\${(e) => setText(e.target.value)}
        onKeyDown=\${(e) => { if (e.key === "Enter") add(); }}
      />
      <button class="ck-btn ck-btn-primary" disabled=\${!text.trim() || busy} onClick=\${add}>
        <\${Icon} name="plus" size=\${16} />Add
      </button>
    </div>
  \`;
}

function Item({ item, invoke }) {
  return html\`
    <div class="ck-card ck-spread">
      <button class="ck-btn ck-btn-sm" onClick=\${() => invoke("toggle_item", { id: item.id })}>
        <\${Icon} name=\${item.done ? "circle-check" : "circle"} size=\${16} />
        <span style=\${item.done ? "text-decoration:line-through;opacity:.6" : ""}>\${item.text}</span>
      </button>
      <button class="ck-btn ck-btn-sm ck-btn-danger" onClick=\${() => invoke("remove_item", { id: item.id })}>
        <\${Icon} name="trash-2" size=\${14} />
      </button>
    </div>
  \`;
}

function App({ state, invoke, connected }) {
  if (!state) return html\`<p class="ck-muted">Loading...</p>\`;
  const items = state.items ?? [];

  return html\`
    <div>
      <div class="ck-spread" style="margin-bottom:14px">
        <div class="ck-row" style="gap:8px">
          <\${Icon} name="layout-list" size=\${20} />
          <h1 style="margin:0">\${TITLE}</h1>
        </div>
        <span class="ck-status">
          <span class=\${\`ck-dot \${connected ? "ck-dot-live" : "ck-dot-off"}\`}></span>
          \${connected ? "live" : "reconnecting..."}
        </span>
      </div>

      <\${NewItem} invoke=\${invoke} />

      <div class="ck-col" style="gap:10px">
        \${items.length
          ? items.map((item) => html\`<\${Item} key=\${item.id} item=\${item} invoke=\${invoke} />\`)
          : html\`<div class="ck-empty"><\${Icon} name="inbox" size=\${20} />No items yet.</div>\`}
      </div>
    </div>
  \`;
}

mountCanvas({ view: (model) => html\`<\${App} ...\${model} />\` });
`;

const SMOKE_BODY = `  await test("GET /state starts empty", async () => {
    const s = await getState(open.url);
    assert.deepEqual(s.items, []);
  });

  let id;
  await test("add_item adds an item", async () => {
    const { body } = await post(open.url, "add_item", { text: "first" });
    assert.equal(body.ok, true);
    id = body.result.id;
    assert.ok(id);
    const s = await getState(open.url);
    assert.equal(s.items.length, 1);
    assert.equal(s.items[0].text, "first");
  });

  await test("toggle_item flips done", async () => {
    await post(open.url, "toggle_item", { id });
    const s = await getState(open.url);
    assert.equal(s.items[0].done, true);
  });

  await test("list_items summarizes for the agent", async () => {
    const { body } = await post(open.url, "list_items", {});
    assert.equal(body.result.count, 1);
  });

  await test("remove_item removes it", async () => {
    const { body } = await post(open.url, "remove_item", { id });
    assert.equal(body.result.removed, 1);
    const s = await getState(open.url);
    assert.deepEqual(s.items, []);
  });`;

export const listTemplate = {
  inputSchema: INPUT_SCHEMA,
  actions: ACTIONS,
  canvas: canvasSource,
  app: APP_MJS,
  smokeBody: SMOKE_BODY,
  maxBytes: 130_000,
  kit: {
    features: ["core", "icons:list", "storage"],
    files: CORE_KIT_FILES,
    icons: ["circle", "circle-check", "inbox", "layout-list", "plus", "trash-2"],
  },
};

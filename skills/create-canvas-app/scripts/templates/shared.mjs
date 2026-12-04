// scripts/templates/shared.mjs - shared template files and helpers for new-canvas.mjs.

export const CORE_KIT_FILES = [
  "core-client.mjs",
  "format.mjs",
  "icons.mjs",
  "server.mjs",
  "storage.mjs",
  "theme.css",
  "validate.mjs",
  "vendor/lucide.mjs",
  "vendor/preact-htm-standalone.mjs",
  "version.mjs",
];

// extension.mjs is identical for every canvas - the thin SDK adapter.
export const EXTENSION_MJS = `// extension.mjs - the ONLY file that talks to the Copilot SDK.
// It adapts the SDK canvas lifecycle onto the SDK-free kit runtime so the
// runtime can also be booted and tested standalone. Keep behavior in canvas.mjs.

import { createCanvas, joinSession, CanvasError } from "@microsoft/copilot-sdk/extension";
import { canvasConfig } from "./canvas.mjs";
import { createCanvasRuntime, CanvasKitError } from "./canvas-kit/server.mjs";

const runtime = createCanvasRuntime(canvasConfig);
let session = null;
let resolveReady;
let rejectReady;
const ready = new Promise((resolve, reject) => {
  resolveReady = resolve;
  rejectReady = reject;
});

function toCanvasError(err) {
  if (err instanceof CanvasError) return err;
  if (err instanceof CanvasKitError) return new CanvasError(err.code, err.message);
  return new CanvasError("action_failed", String(err?.message ?? err));
}

function checkSession(ctx) {
  if (ctx?.sessionId && session?.sessionId && ctx.sessionId !== session.sessionId) {
    throw new CanvasError("wrong_session", "Cross-session canvas rejected");
  }
}

const canvas = createCanvas({
  id: canvasConfig.id,
  displayName: canvasConfig.displayName,
  description: canvasConfig.description,
  ...(typeof canvasConfig.icon === "string" && canvasConfig.icon ? { icon: canvasConfig.icon } : {}),
  ...(canvasConfig.inputSchema ? { inputSchema: canvasConfig.inputSchema } : {}),
  actions: Object.entries(canvasConfig.actions).map(([name, def]) => ({
    name,
    ...(def.description !== undefined ? { description: def.description } : {}),
    ...(def.inputSchema !== undefined ? { inputSchema: def.inputSchema } : {}),
    handler: async (ctx) => {
      try {
        await ready;
        checkSession(ctx);
        return await runtime.invokeFromAgent(ctx.actionName ?? name, ctx.input, ctx);
      } catch (err) {
        throw toCanvasError(err);
      }
    },
  })),
  open: async (ctx) => {
    try {
      await ready;
      checkSession(ctx);
      return await runtime.openInstance({ instanceId: ctx.instanceId, input: ctx.input, ctx });
    } catch (err) {
      throw toCanvasError(err);
    }
  },
  onClose: async (ctx) => {
    try {
      await ready;
      checkSession(ctx);
      await runtime.closeInstance(ctx.instanceId);
    } catch {
      // Fire-and-forget cleanup.
    }
  },
});

let shuttingDown = false;
async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  try { await runtime.shutdown(); } catch {}
  try { await session?.disconnect?.(); } catch {}
}
for (const sig of ["SIGTERM", "SIGINT"]) {
  process.once(sig, () => { void shutdown().finally(() => process.exit(0)); });
}

try {
  session = await joinSession({
    canvases: { definitions: [canvas] },
    ...(canvasConfig.requestedEnvironmentVariables?.length
      ? { requestedEnvironmentVariables: canvasConfig.requestedEnvironmentVariables }
      : {}),
  });

  // Give canvas action handlers access to the host's AI model via ctx.ai /
  // ctx.askAgent. This is the ONLY place the SDK is touched; keep canvas.mjs
  // SDK-free and call ctx.ai(...) / ctx.askAgent(...) from a handler.
  runtime.setHost({
    ai: async (question) => {
      const { answer } = await session.rpc.ui.ephemeralQuery({ question: String(question) });
      return answer ?? "";
    },
    askAgent: async (prompt) => session.send({ prompt: String(prompt) }),
  });
  resolveReady();
} catch (err) {
  rejectReady(err);
  throw err;
}
`;

export const INDEX_HTML = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>{{titleHtml}}</title>
    <link rel="stylesheet" href="/kit/theme.css" />
  </head>
  <body>
    <div id="app"><p class="ck-muted">Loading...</p></div>
    <script type="module" src="./app.mjs"></script>
  </body>
</html>
`;

export const COPILOT_MANIFEST = `{
  "name": "{{name}}",
  "version": 1
}
`;

export function buildExtensionManifest({ id, displayName, description, inputSchema, actions }) {
  const canvas = {
    id,
    displayName,
    description,
    ...(inputSchema ? { inputSchema } : {}),
    actions: actions.map((a) => ({
      name: a.name,
      ...(a.description !== undefined ? { description: a.description } : {}),
      ...(a.inputSchema !== undefined ? { inputSchema: a.inputSchema } : {}),
    })),
  };
  return JSON.stringify(
    {
      version: 1,
      initialization: "module",
      canvases: [canvas],
    },
    null,
    2
  ) + "\n";
}

export const README_MD = `# {{titleText}}

{{descriptionText}}

A GitHub Copilot App **canvas extension** generated with the \`create-canvas-app\`
skill ({{templateLabel}} template). The agent and the user share the same live
state through the same action handlers; the view renders with Preact + htm and a
vendored feature-scoped kit. There is no build step or \`package.json\`.

## Layout

\`\`\`
{{manifestLayoutLine}}extension.mjs   the ONLY file that imports the Copilot SDK (thin adapter)
canvas.mjs      canvas config: state load/save + action handlers (SDK-free)
canvas-kit/     feature-scoped vendored kit (do not edit)
web/index.html  shell that loads /kit/theme.css and ./app.mjs
web/app.mjs     your Preact view
test/smoke.test.mjs  boots the runtime over HTTP and exercises the actions
\`\`\`

{{templateNote}}

## Validate

\`\`\`
node test/smoke.test.mjs
\`\`\`

## Install

Copy this folder into \`.github/extensions/{{name}}\` (in-repo),
\`$COPILOT_HOME/extensions/{{name}}\` (personal), or
\`$COPILOT_HOME/session-state/<sessionId>/extensions/{{name}}\` (current session
only - pass \`--eager\` so no \`extension.json\` is written), then run
\`extensions_reload\` and open it with \`open_canvas\` (\`canvasId: "{{name}}"\`).

## Keeping the kit current

\`canvas-kit/.kit-features.json\` records the exact canonical files and icon names
selected for this template. Re-sync with the skill's \`scripts/sync-kit.mjs\`;
it preserves that selection and regenerates the exact icon subset. Gate drift in
CI with \`scripts/check-kit-freshness.mjs\`.
`;

export const TEMPLATE_NOTES = {
  list: "This is a user-entered **list** canvas: add / toggle / remove items, " +
    "persisted per user and shared live across every open panel.",
  data: "This is an **external-data** canvas: it fetches from a source URL inside " +
    "an action handler via `safeFetch` (SSRF guard + timeout), captures failures into " +
    "state, and auto-refreshes on a visibility-gated timer via the kit's " +
    "`pollWhileVisible` helper.",
  ai: "This is a **host-AI** canvas: it calls the Copilot app's own model from an " +
    "action handler with `ctx.ai(...)` (silent, no API keys, not added to chat " +
    "history) and can hand a prompt to the main agent with `ctx.askAgent(...)`. " +
    "Model errors (e.g. running outside the Copilot host) are captured into state " +
    "and surfaced in the panel.",
};

export function smokeFile(name, body) {
  return `// test/smoke.test.mjs - boots this canvas's runtime over HTTP and exercises
// its actions. Generated by create-canvas-app. Run:  node test/smoke.test.mjs
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const home = await mkdtemp(join(tmpdir(), "${name}-smoke-"));
process.env.COPILOT_HOME = home;

const { canvasConfig } = await import("../canvas.mjs");
const { createCanvasRuntime } = await import("../canvas-kit/server.mjs");
const runtime = createCanvasRuntime(canvasConfig);

let passed = 0;
async function test(label, fn) {
  try {
    await fn();
    passed++;
    console.log(\`  ok  \${label}\`);
  } catch (e) {
    console.error(\`FAIL  \${label}\\n      \${e.message}\`);
    process.exitCode = 1;
    throw e;
  }
}
const post = (url, actionName, input) =>
  fetch(new URL("/action", url), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ actionName, input }),
  }).then(async (r) => ({ status: r.status, body: await r.json() }));
const getState = (url) => fetch(new URL("/state", url)).then((r) => r.json());

try {
  const open = await runtime.openInstance({
    instanceId: "smoke",
    input: {},
    ctx: { instanceId: "smoke", input: {} },
  });
  await test("opens on a loopback url", () =>
    assert.match(open.url, /^http:\\/\\/127\\.0\\.0\\.1:\\d+\\/$/));
${body}
} finally {
  await runtime.shutdown();
  await rm(home, { recursive: true, force: true });
}

console.log(\`\\n\${passed} checks passed\`);
`;
}

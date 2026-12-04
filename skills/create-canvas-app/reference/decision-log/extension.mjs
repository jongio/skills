// extension.mjs - the ONLY file that talks to the Copilot SDK.
//
// It is deliberately thin: it adapts the SDK's canvas lifecycle
// (open / action.invoke / close) onto the SDK-free kit runtime in
// canvas-kit/server.mjs. All real behavior lives in canvas.mjs (config +
// handlers) and the kit. This separation is what lets the runtime be booted
// and tested standalone without the CLI parent process.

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
      return await runtime.openInstance({
        instanceId: ctx.instanceId,
        input: ctx.input,
        ctx,
      });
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

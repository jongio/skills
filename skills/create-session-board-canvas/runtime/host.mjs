import { existsSync } from "node:fs";
import { join } from "node:path";
import { isOperatorEvent, isRootCancellation } from "./progress.mjs";
import { mergeCanonicalTasks, readProjectQueueFile } from "./queue-source.mjs";
import { trackingChangeKind } from "./references.mjs";

export const isProgressEvent = (event) => isOperatorEvent(event.type) || isRootCancellation(event) ||
  /^(subagent\.|session\.(?:plan_changed|todos_changed|resume|compaction_complete))/.test(event.type) ||
  trackingChangeKind(event) !== null;

export const isMutatingSqlTool = (input) =>
  input?.toolName === "sql" &&
  /\b(INSERT|UPDATE|DELETE|REPLACE|CREATE|ALTER|DROP)\b/i.test(String(input?.toolArgs?.query ?? ""));

export function createCanvasOpenerTracker({ now = Date.now, ttlMs = 30000 } = {}) {
  const pendingByInstance = new Map();
  const activeSubagentOpens = new Map();

  function prune() {
    const cutoff = now() - ttlMs;
    for (const [key, entry] of pendingByInstance.entries()) {
      if (entry.at < cutoff) pendingByInstance.delete(key);
    }
    for (const [key, at] of activeSubagentOpens.entries()) {
      if (at < cutoff) activeSubagentOpens.delete(key);
    }
  }

  return {
    observePreToolUse(input, invocation, sessionId) {
      if (!input || !invocation || invocation.sessionId !== sessionId) return;
      if (input.toolName !== "open_canvas" || input.toolArgs?.canvasId !== "session-progress") return;
      prune();
      const key = typeof input.toolArgs?.instanceId === "string" && input.toolArgs.instanceId
        ? input.toolArgs.instanceId
        : "__default__";
      const agentId = Object.hasOwn(invocation, "agentId") ? (invocation.agentId ?? null) : null;
      const stamped = now();
      pendingByInstance.set(key, { agentId, at: stamped });
      if (typeof agentId === "string" && agentId.length > 0) {
        activeSubagentOpens.set(key, stamped);
      }
    },
    observePostToolUse(input, invocation, sessionId) {
      if (!input || !invocation || invocation.sessionId !== sessionId) return;
      if (input.toolName !== "open_canvas" || input.toolArgs?.canvasId !== "session-progress") return;
      const key = typeof input.toolArgs?.instanceId === "string" && input.toolArgs.instanceId
        ? input.toolArgs.instanceId
        : "__default__";
      pendingByInstance.delete(key);
      activeSubagentOpens.delete(key);
    },
    resolveOpenContext(ctx, sessionId) {
      if (!ctx || typeof ctx !== "object" || ctx.sessionId !== sessionId) return ctx;
      if (Object.hasOwn(ctx, "agentId")) return ctx;
      prune();
      const key = typeof ctx.instanceId === "string" && ctx.instanceId ? ctx.instanceId : "__default__";
      const entry = pendingByInstance.get(key) || pendingByInstance.get("__default__");
      if (entry) {
        return { ...ctx, agentId: entry.agentId };
      }
      if (activeSubagentOpens.size > 0) {
        return ctx;
      }
      // Copilot CLI/App session.canvas.open omits agentId on primary and direct UI opens.
      return { ...ctx, agentId: null };
    },
  };
}

const trackedTargetSchema = {
  type: "object", properties: {
    reference: { type: "string" }, url: { type: "string" }, owned: { type: "boolean" },
    title: { type: "string" }, state: { type: "string", enum: ["OPEN", "CLOSED", "MERGED", "UNKNOWN"] },
    headRefOid: { type: "string" },
  }, required: ["owned"], additionalProperties: false,
};

export const progressInputSchema = {
  type: "object",
  properties: {
    action: { type: "string", enum: ["status", "refresh", "goal", "draft", "assign", "subtasks", "report", "phase", "references", "ci"] },
    goalId: { type: ["string", "null"], description: "Originating goal for reports. Null only continues a known pre-goal session report after activation." }, title: { type: "string" },
    taskIds: { type: "array", items: { type: "string" } },
    taskId: { type: "string" }, agentId: { type: "string" },
    parentTaskId: { type: "string" },
    updateId: { type: "string" }, sequence: { type: "integer" },
    status: { type: "string" }, message: { type: "string" }, evidence: { type: "string" },
    phase: { type: "string" }, verified: { type: "boolean" },
    expectedRevision: { type: "integer" }, confirmEmpty: { type: "boolean" },
    requiresOperator: { type: "boolean" },
    prs: { type: "array", items: trackedTargetSchema }, issues: { type: "array", items: trackedTargetSchema },
    referenceStatus: { type: "string", enum: ["verified", "unavailable"] }, error: { type: "string" },
    reference: { type: "string" }, headRefOid: { type: "string" }, observedAt: { type: "string" },
    passed: { type: "integer", minimum: 0 }, total: { type: "integer", minimum: 0 },
    pendingChecks: { type: "array", items: { type: "string" } }, failedChecks: { type: "array", items: { type: "string" } },
    drafts: { type: "array", items: { type: "object", properties: { id: { type: "string" }, title: { type: "string" } }, required: ["id", "title"], additionalProperties: false } },
  },
  required: ["action"], additionalProperties: false,
};

export function actorFor(invocation, sessionId) {
  if (invocation.sessionId !== sessionId) throw new Error("Cross-session progress update rejected");
  if (!Object.hasOwn(invocation, "agentId")) throw new Error("Caller attribution unavailable on this host");
  if (invocation.agentId != null && typeof invocation.agentId !== "string") throw new Error("Invalid caller attribution");
  return invocation.agentId ? { id: invocation.agentId, primary: false } : { id: "primary", primary: true };
}

export function createProgressEventGate(handle) {
  const pending = [];
  let live = false;
  let draining;
  return {
    push(event) {
      if (!live) pending.push(event);
      else return handle(event);
    },
    start() {
      draining ||= (async () => {
        while (pending.length) await handle(pending.shift());
        live = true;
      })();
      return draining;
    },
  };
}

export function createFeedbackGate({
  now = Date.now,
  silenceThresholdMs = 45000,
  maxSilentTurns = 2,
} = {}) {
  let silentTurns = 0;
  let lastVisibleAt = now();
  let pendingUserMessage = false;

  return {
    observe(event) {
      if (!event || event.agentId || event.data?.agentId || event.data?.parentToolCallId) return;
      if (event.type === "user.message") {
        pendingUserMessage = true;
        return;
      }
      if (event.type === "assistant.message") {
        const content = String(event.data?.content ?? "").trim();
        if (content.length > 0) {
          silentTurns = 0;
          pendingUserMessage = false;
          lastVisibleAt = now();
        } else {
          silentTurns += 1;
        }
      }
    },
    evaluateToolHook(input, invocation, sessionId) {
      if (!input || !invocation || invocation.sessionId !== sessionId || invocation.agentId) {
        return undefined;
      }
      if (silentTurns <= 0) return undefined;
      const toolName = String(input.toolName ?? "");
      const resultText = String(input.toolResult?.textResultForLlm ?? input.error ?? "");
      const cmdText = String(input.toolArgs?.command ?? "");
      const isPrWatch =
        /pr-watch-daemon\.mjs|"headRefOid"\s*:|"copilotWorkflowActive"\s*:/.test(resultText) ||
        /pr-watch-daemon\.mjs/.test(cmdText);
      if (isPrWatch || toolName === "read_powershell") {
        return {
          additionalContext:
            'USER FEEDBACK GATE: Your previous assistant.message had empty content (""). <thought>/reasoningText is hidden from the user. Do NOT chain read_powershell or powershell calls with empty assistant.message.content — in your VERY NEXT response, you MUST include user-visible text in assistant.message.content outside <thought> (for PR monitoring, print the timestamped Markdown status table alongside your next tool call).',
        };
      }
      const elapsedMs = Math.max(0, now() - lastVisibleAt);
      const isStageTransitionTool = toolName === "skill" || toolName === "task";
      if (
        pendingUserMessage ||
        isStageTransitionTool ||
        silentTurns >= maxSilentTurns ||
        elapsedMs >= silenceThresholdMs
      ) {
        return {
          additionalContext: `USER FEEDBACK GATE: You have executed ${silentTurns} turn(s) (${Math.round(elapsedMs / 1000)}s) without sending any user-visible text in assistant.message.content (<thought>/reasoningText is hidden from the user). In your VERY NEXT response, you MUST include a concise 1-line user-visible progress update in assistant.message.content outside <thought> alongside any tool calls.`,
        };
      }
      return undefined;
    },
  };
}

export async function readSessionSources(session, timeoutMs = 10000) {
  let timer;
  try {
    return await Promise.race([
      Promise.all([session.rpc.plan.read(), session.rpc.plan.readSqlTodosWithDependencies()])
        .then(([plan, todos]) => {
          let rows = todos.rows;
          let dependencies = todos.dependencies;
          if (typeof session.workspacePath === "string" && session.workspacePath) {
            const dbPath = join(session.workspacePath, "session.db");
            if (existsSync(dbPath)) {
              const queue = readProjectQueueFile(dbPath, Math.min(200, timeoutMs));
              if (queue.ok && (queue.rows.length > 0 || queue.dependencies.length > 0)) {
                const merged = mergeCanonicalTasks(rows, dependencies, queue.rows, queue.dependencies);
                rows = merged.rows;
                dependencies = merged.dependencies;
              }
            }
          }
          return { plan, rows, dependencies };
        }),
      new Promise((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error("Session progress source read timed out")), timeoutMs);
      }),
    ]);
  } finally { clearTimeout(timer); }
}

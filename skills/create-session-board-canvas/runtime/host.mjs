import { existsSync } from "node:fs";
import { join } from "node:path";
import { isOperatorEvent, isRootCancellation } from "./progress.mjs";
import { mergeCanonicalTasks, readProjectQueueFileAsync } from "./queue-source.mjs";
import { trackingChangeKind } from "./references.mjs";

export const isProgressEvent = (event) => isOperatorEvent(event.type) || isRootCancellation(event) ||
  /^(subagent\.|session\.(?:plan_changed|todos_changed|resume|compaction_complete))/.test(event.type) ||
  trackingChangeKind(event) !== null;

export const isMutatingSqlTool = (input) =>
  input?.toolName === "sql" &&
  /\b(INSERT|UPDATE|DELETE|REPLACE|CREATE|ALTER|DROP)\b/i.test(String(input?.toolArgs?.query ?? ""));

export function createCanvasOpenerTracker({ now = Date.now, ttlMs = 30000 } = {}) {
  const UNATTRIBUTED = Symbol("unattributed");
  const MAX_TOMBSTONES = 256;
  const activeCalls = new Map();
  const restrictedTombstones = new Map();
  let tombstoneOverflowed = false;
  let seq = 0;

  const isRestrictedAgent = (agentId) =>
    agentId === UNATTRIBUTED || (typeof agentId === "string" && agentId.length > 0);

  function recordTombstone(callKey, key) {
    if (restrictedTombstones.has(callKey)) {
      restrictedTombstones.delete(callKey);
    } else if (restrictedTombstones.size >= MAX_TOMBSTONES) {
      // Fail closed permanently once unresolved restricted opens overflow the bounded tombstone table.
      tombstoneOverflowed = true;
      const oldest = restrictedTombstones.keys().next().value;
      if (oldest !== undefined) restrictedTombstones.delete(oldest);
    }
    restrictedTombstones.set(callKey, key);
  }

  function prune() {
    const cutoff = now() - ttlMs;
    for (const [callKey, entry] of activeCalls.entries()) {
      // Never expire active subagent or unattributed opens on a timer; move settled ones to a
      // non-elevating tombstone so delayed unattributed callbacks can never promote to primary.
      if (isRestrictedAgent(entry.agentId)) {
        if (entry.settledAt !== null && entry.settledAt < cutoff) {
          activeCalls.delete(callKey);
          recordTombstone(callKey, entry.key);
        }
        continue;
      }
      if (entry.at < cutoff) activeCalls.delete(callKey);
    }
  }

  function instanceKey(input) {
    return typeof input?.toolArgs?.instanceId === "string" && input.toolArgs.instanceId
      ? input.toolArgs.instanceId
      : "__default__";
  }

  function resolveHookAgentId(input, invocation, sessionId) {
    // Copilot SDK BaseHookInput supplies agentId on input (absent for root/primary hooks);
    // invocation only carries { sessionId } on real hosts (optional invocation.agentId supported for shims).
    const rawAgentId =
      (typeof input?.agentId === "string" && input.agentId) ||
      (typeof invocation?.agentId === "string" && invocation.agentId) ||
      null;
    if (rawAgentId) return rawAgentId;
    if (
      (typeof input?.parentAgentId === "string" && input.parentAgentId) ||
      (typeof input?.sessionId === "string" && input.sessionId && input.sessionId !== sessionId)
    ) {
      return UNATTRIBUTED;
    }
    if (
      (input && Object.hasOwn(input, "agentId") && input.agentId !== null && input.agentId !== undefined) ||
      (invocation && Object.hasOwn(invocation, "agentId") && invocation.agentId !== null && invocation.agentId !== undefined)
    ) {
      return UNATTRIBUTED;
    }
    return null;
  }

  return {
    observePreToolUse(input, invocation, sessionId) {
      if (!input || !invocation || invocation.sessionId !== sessionId) return;
      if (input.toolName !== "open_canvas" || input.toolArgs?.canvasId !== "session-progress") return;
      prune();
      const key = instanceKey(input);
      const agentId = resolveHookAgentId(input, invocation, sessionId);
      const toolCallId =
        (typeof input.toolCallId === "string" && input.toolCallId) ||
        (typeof invocation.toolCallId === "string" && invocation.toolCallId) ||
        null;
      const callKey = toolCallId ? `call:${toolCallId}` : `anon:${++seq}`;
      activeCalls.set(callKey, { key, agentId, at: now(), settledAt: null });
    },
    observePostToolUse(input, invocation, sessionId) {
      if (!input || !invocation || invocation.sessionId !== sessionId) return;
      if (input.toolName !== "open_canvas" || input.toolArgs?.canvasId !== "session-progress") return;
      const key = instanceKey(input);
      const toolCallId =
        (typeof input.toolCallId === "string" && input.toolCallId) ||
        (typeof invocation.toolCallId === "string" && invocation.toolCallId) ||
        null;
      if (toolCallId) {
        const callKey = `call:${toolCallId}`;
        activeCalls.delete(callKey);
        restrictedTombstones.delete(callKey);
        return;
      }
      const agentId = resolveHookAgentId(input, invocation, sessionId);
      for (const [callKey, entry] of activeCalls.entries()) {
        if (entry.key === key && entry.agentId === agentId) {
          activeCalls.delete(callKey);
          return;
        }
      }
      if (isRestrictedAgent(agentId)) {
        for (const [tCallKey, tKey] of restrictedTombstones.entries()) {
          if (tCallKey.startsWith("anon:") && tKey === key) {
            restrictedTombstones.delete(tCallKey);
            return;
          }
        }
      }
    },
    observeEvent(event) {
      if (!event || typeof event !== "object") return;
      if (isRootCancellation(event)) {
        const ts = now();
        for (const [callKey, entry] of activeCalls.entries()) {
          if (isRestrictedAgent(entry.agentId)) {
            if (entry.settledAt === null) entry.settledAt = ts;
          } else {
            activeCalls.delete(callKey);
          }
        }
        return;
      }
      if (event.type === "subagent.completed" || event.type === "subagent.failed") {
        const subId = event.agentId || event.data?.agentId;
        if (typeof subId === "string" && subId) {
          const ts = now();
          for (const entry of activeCalls.values()) {
            if (entry.agentId === subId && entry.settledAt === null) entry.settledAt = ts;
          }
        }
      }
    },
    resolveOpenContext(ctx, sessionId) {
      if (!ctx || typeof ctx !== "object" || ctx.sessionId !== sessionId) return ctx;
      if (Object.hasOwn(ctx, "agentId")) return ctx;
      prune();
      const key = typeof ctx.instanceId === "string" && ctx.instanceId ? ctx.instanceId : "__default__";
      const hasRestrictedActive = [...activeCalls.values()].some((entry) => isRestrictedAgent(entry.agentId));
      const hasRestrictedTombstone =
        tombstoneOverflowed ||
        [...restrictedTombstones.values()].some((tKey) => tKey === key || tKey === "__default__");
      const matching = [...activeCalls.values()].filter(
        (entry) => entry.key === key || entry.key === "__default__",
      );
      if (matching.length > 0) {
        const distinctAgents = new Set(matching.map((entry) => entry.agentId));
        if (distinctAgents.size > 1) {
          // Overlapping opens with conflicting caller identities fail closed.
          return ctx;
        }
        const onlyAgent = [...distinctAgents][0];
        if (onlyAgent === UNATTRIBUTED || (onlyAgent === null && (hasRestrictedActive || hasRestrictedTombstone))) {
          return ctx;
        }
        return { ...ctx, agentId: onlyAgent };
      }
      if (hasRestrictedActive || hasRestrictedTombstone) {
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
    decisions: {
      type: "array", minItems: 1, maxItems: 12,
      description: "For reports requiring the operator: one card per decision. Each choice sends its literal label.",
      items: {
        type: "object", additionalProperties: false, required: ["id", "title", "bullets", "choices"],
        properties: {
          id: { type: "string", minLength: 1, maxLength: 128 },
          title: { type: "string", minLength: 1, maxLength: 100 },
          bullets: { type: "array", minItems: 1, maxItems: 4, items: { type: "string", minLength: 1, maxLength: 160 } },
          choices: { type: "array", minItems: 1, maxItems: 6, items: { type: "string", minLength: 1, maxLength: 80 } },
          detail: { type: "string", maxLength: 2000 },
        },
      },
    },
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

export async function readSessionSources(session, timeoutMs = 10000) {
  let timer;
  try {
    return await Promise.race([
      Promise.all([session.rpc.plan.read(), session.rpc.plan.readSqlTodosWithDependencies()])
        .then(async ([plan, todos]) => {
          let rows = todos.rows;
          let dependencies = todos.dependencies;
          if (typeof session.workspacePath === "string" && session.workspacePath) {
            const dbPath = join(session.workspacePath, "session.db");
            if (existsSync(dbPath)) {
              const queueTimeoutMs = Math.min(200, Math.max(1, Math.floor(timeoutMs * 0.6)));
              const queue = await readProjectQueueFileAsync(dbPath, queueTimeoutMs);
              if (!queue.ok) {
                throw new Error(`Session project_queue read failed: ${queue.error || "unavailable"}`);
              }
              if (queue.truncated) {
                throw new Error(
                  "Session project_queue read truncated (>2000 items or >5000 dependencies); partial snapshot rejected",
                );
              }
              if (queue.hasTable || queue.rows.length > 0 || queue.dependencies.length > 0) {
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

import { closeSync, lstatSync, openSync, readdirSync, readFileSync, readSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { readProjectOwnerDb } from "./project-source.mjs";
import { mergeCanonicalTasks, readProjectQueueFromDb } from "./queue-source.mjs";

const MAX_PLAN_BYTES = 64 * 1024;
const MAX_BOARD_BYTES = 512 * 1024;
const EVENTS_TAIL_BYTES = 64 * 1024;
const SAFE_SESSION_ID = /^(?!^(?:\.{1,2}|__proto__|constructor|prototype)$)[A-Za-z0-9._-]{1,128}$/;

export function readSavedInbox(copilotHome, managedOwners, aliases = new Map()) {
  const sources = [];
  let incomplete = false;
  let remaining = 4 * 1024 * 1024;
  for (const sessionId of managedOwners) {
    if (typeof sessionId !== "string" || !SAFE_SESSION_ID.test(sessionId) || sessionId.includes("..")) continue;
    try {
      let path = resolve(copilotHome);
      const root = join(path, "session-state");
      const directoryId = safeStat(join(root, sessionId)) ? sessionId : aliases.get(sessionId) ?? sessionId;
      if (!SAFE_SESSION_ID.test(directoryId) || directoryId.includes("..")) throw new Error("Invalid owner directory");
      for (const part of ["session-state", directoryId, "extensions", "waiting-on-you", "inbox.json"]) {
        path = join(path, part);
        if (lstatSync(path).isSymbolicLink()) throw new Error("Linked inbox path");
      }
      if (directoryId !== sessionId) {
        const workspace = join(root, directoryId, "workspace.yaml");
        if (lstatSync(workspace).isSymbolicLink()) throw new Error("Linked workspace");
        const parsed = parseWorkspaceYaml(readBoundedUtf8(workspace, 16 * 1024)?.content);
        if (![parsed.id, parsed.mc_session_id].includes(sessionId)) throw new Error("Owner alias changed");
      }
      const limit = Math.min(remaining, MAX_BOARD_BYTES);
      if (lstatSync(path).size > limit) throw new Error("Oversized inbox");
      const file = readBoundedUtf8(path, limit);
      if (!file || file.size > limit) throw new Error("Unreadable or oversized inbox");
      remaining -= file.size;
      const { items } = JSON.parse(file.content);
      if (!Array.isArray(items)) throw new Error("Invalid inbox");
      sources.push({ sessionId, items });
    } catch (error) {
      if (error.code !== "ENOENT") incomplete = true;
    }
  }
  return { sources, incomplete };
}

function defaultPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === "EPERM";
  }
}

function safeStat(filePath) {
  try {
    return statSync(filePath);
  } catch {
    return null;
  }
}

function readBoundedUtf8(filePath, maxBytes, fromEnd = false) {
  const info = safeStat(filePath);
  if (!info || !info.isFile()) return null;
  const length = Math.min(info.size, maxBytes);
  if (length <= 0) return { content: "", size: info.size, mtimeMs: info.mtimeMs, offset: 0 };
  const offset = fromEnd ? Math.max(0, info.size - length) : 0;
  let fd = null;
  try {
    fd = openSync(filePath, "r");
    const buffer = Buffer.allocUnsafe(length);
    const bytesRead = readSync(fd, buffer, 0, length, offset);
    if (bytesRead !== length) return null;
    let content = buffer.subarray(0, bytesRead).toString("utf8");
    if (fromEnd && offset > 0) {
      const firstNewline = content.indexOf("\n");
      content = firstNewline >= 0 ? content.slice(firstNewline + 1) : "";
    }
    return { content, size: info.size, mtimeMs: info.mtimeMs, offset };
  } catch {
    return null;
  } finally {
    try { if (fd != null) closeSync(fd); } catch { /* ignore close race */ }
  }
}

function readUtf8Slice(filePath, startOffset, endOffset) {
  const length = Math.max(0, endOffset - startOffset);
  if (length === 0) return "";
  let fd = null;
  try {
    fd = openSync(filePath, "r");
    const buffer = Buffer.allocUnsafe(length);
    const bytesRead = readSync(fd, buffer, 0, length, startOffset);
    if (bytesRead !== length) return null;
    return buffer.subarray(0, bytesRead).toString("utf8");
  } catch {
    return null;
  } finally {
    try { if (fd != null) closeSync(fd); } catch { /* ignore close race */ }
  }
}

export function parseWorkspaceYaml(raw) {
  const out = {};
  for (const line of String(raw || "").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const colon = trimmed.indexOf(":");
    if (colon <= 0) continue;
    const key = trimmed.slice(0, colon).trim();
    let value = trimmed.slice(colon + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (value === "null" || value === "~") value = null;
    out[key] = value;
  }
  return out;
}

// Explicitly allowlist only non-sensitive metadata from $COPILOT_HOME/servers/*.json.
// Never retain or forward bearer tokens, host addresses, or loopback ports.
function sanitizeServerEntry(raw, mtimeMs) {
  if (!raw || typeof raw !== "object") return null;
  const pid = Number(raw.pid);
  if (!Number.isInteger(pid) || pid <= 0) return null;
  return {
    schemaVersion: Number.isInteger(raw.schemaVersion) ? raw.schemaVersion : 1,
    kind: raw.kind === "managed-server" ? "managed-server" : "ui-server",
    pid,
    sessionId: typeof raw.sessionId === "string" && raw.sessionId ? raw.sessionId : null,
    sessionName: typeof raw.sessionName === "string" && raw.sessionName ? raw.sessionName : null,
    cwd: typeof raw.cwd === "string" && raw.cwd ? raw.cwd : null,
    branch: typeof raw.branch === "string" && raw.branch ? raw.branch : null,
    model: typeof raw.model === "string" && raw.model ? raw.model : null,
    status: typeof raw.status === "string" ? raw.status : null,
    attentionKind: typeof raw.attentionKind === "string" ? raw.attentionKind : null,
    statusRevision: Number.isInteger(raw.statusRevision) ? raw.statusRevision : 0,
    lastTerminalEvent: typeof raw.lastTerminalEvent === "string" ? raw.lastTerminalEvent : null,
    startedAt: typeof raw.startedAt === "string" ? raw.startedAt : null,
    copilotVersion: typeof raw.copilotVersion === "string" ? raw.copilotVersion : null,
    lastSeenMs: mtimeMs,
  };
}

function readSanitizedServers(copilotHome, cache, pidAlive) {
  const serversDir = join(copilotHome, "servers");
  const dirStat = safeStat(serversDir);
  if (!dirStat || !dirStat.isDirectory()) return new Map();

  const bySessionId = new Map();
  let entries = [];
  try {
    entries = readdirSync(serversDir, { withFileTypes: true });
  } catch {
    return bySessionId;
  }

  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".json") || entry.name.includes(".tmp.")) continue;
    const fullPath = join(serversDir, entry.name);
    const info = safeStat(fullPath);
    if (!info) continue;
    const prev = cache.servers.get(fullPath);
    let sanitized = prev && prev.mtimeMs === info.mtimeMs ? prev.data : null;
    if (!sanitized) {
      try {
        const parsed = JSON.parse(readFileSync(fullPath, "utf8"));
        sanitized = sanitizeServerEntry(parsed, info.mtimeMs);
        cache.servers.set(fullPath, { mtimeMs: info.mtimeMs, data: sanitized });
      } catch {
        continue;
      }
    }
    if (sanitized && sanitized.sessionId && pidAlive(sanitized.pid)) {
      bySessionId.set(sanitized.sessionId, sanitized);
    }
  }
  return bySessionId;
}

function readJsonCacheFile(filePath, cacheSlot) {
  const info = safeStat(filePath);
  if (!info || !info.isFile()) return {};
  if (cacheSlot.mtimeMs === info.mtimeMs && cacheSlot.data) return cacheSlot.data;
  try {
    const parsed = JSON.parse(readFileSync(filePath, "utf8"));
    const safeData = parsed && typeof parsed === "object" ? parsed : {};
    cacheSlot.mtimeMs = info.mtimeMs;
    cacheSlot.data = safeData;
    return safeData;
  } catch {
    return cacheSlot.data || {};
  }
}

function probeSessionLocks(sessionDir, entries, pidAlive) {
  let pid = null;
  let alive = false;
  let hasLockFile = false;
  for (const entry of entries) {
    const match = entry.name.match(/^inuse\.(\d+)\.(lock|hold)$/);
    if (!match) continue;
    hasLockFile = true;
    const candidatePid = Number(match[1]);
    if (pidAlive(candidatePid)) {
      pid = candidatePid;
      alive = true;
      break;
    }
    pid ??= candidatePid;
  }
  return { hasLockFile, pid, alive };
}

function readSessionSqliteEphemeral(dbPath, timeoutMs) {
  let db;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true, timeout: timeoutMs });
    db.exec("PRAGMA query_only = ON;");
    const tables = new Set(
      db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((row) => String(row.name)),
    );
    const rawTodos = tables.has("todos")
      ? db.prepare("SELECT id, title, description, status, updated_at FROM todos LIMIT 2001").all().map((row) => ({
          id: String(row.id || ""),
          title: String(row.title || row.id || ""),
          description: String(row.description || ""),
          status: String(row.status || "pending"),
          updatedAt: row.updated_at ? String(row.updated_at) : null,
        })).filter((row) => row.id)
      : [];
    const rawDeps = tables.has("todo_deps")
      ? db.prepare("SELECT todo_id, depends_on FROM todo_deps LIMIT 5001").all().map((row) => ({
          todoId: String(row.todo_id || ""),
          dependsOn: String(row.depends_on || ""),
        })).filter((row) => row.todoId && row.dependsOn)
      : [];
    const baseTodos = rawTodos.length > 2000 ? rawTodos.slice(0, 2000) : rawTodos;
    const baseDeps = rawDeps.length > 5000 ? rawDeps.slice(0, 5000) : rawDeps;
    const queue = tables.has("project_queue")
      ? readProjectQueueFromDb(db, { limit: 2001, includeOwner: true })
      : { rows: [], dependencies: [], truncated: false };
    const merged = mergeCanonicalTasks(baseTodos, baseDeps, queue.rows, queue.dependencies);
    const todosTruncated = rawTodos.length > 2000 || rawDeps.length > 5000 || Boolean(queue.truncated);
    const todos = merged.rows;
    const dependencies = merged.dependencies;
    const workflows = tables.has("workflow_runs")
      ? db.prepare(`SELECT id, status FROM workflow_runs
          WHERE status IN ('running', 'paused', 'failed')
          ORDER BY status = 'running' DESC LIMIT 50`).all().map((row) => ({
          id: String(row.id || ""),
          status: String(row.status || ""),
        }))
      : [];
    const factories = tables.has("factory_runs")
      ? db.prepare(`SELECT id, status FROM factory_runs
          WHERE status IN ('running', 'active', 'paused', 'failed') LIMIT 50`).all().map((row) => ({
          id: String(row.id || ""),
          status: String(row.status || ""),
        }))
      : [];
    return { ok: true, todos, dependencies, todosTruncated, workflows, factories };
  } catch (error) {
    if (error?.code === "QUEUE_IDENTITY_ERROR") {
      return {
        ok: false,
        locked: false,
        identityError: String(error.message).slice(0, 200),
      };
    }
    return { ok: false, locked: true, error: String(error?.message || error).slice(0, 200) };
  } finally {
    try { db?.close(); } catch { /* ensure zero retained handles */ }
  }
}

function computeDbSignature(dbPath) {
  const dbStat = safeStat(dbPath);
  if (!dbStat) return null;
  const walStat = safeStat(`${dbPath}-wal`);
  // A 0-byte WAL file contains zero uncheckpointed frames (identical to an absent -wal file).
  const walPart = walStat && walStat.size > 0 ? `${walStat.mtimeMs}:${walStat.size}` : "0:0";
  return `${dbStat.mtimeMs}:${dbStat.size}:${walPart}`;
}

function createTailParserState({ truncatedStart = false } = {}) {
  return {
    truncatedStart: Boolean(truncatedStart),
    lifecycleKnown: !truncatedStart,
    activity: truncatedStart ? "unknown" : "idle",
    rootCancelled: false,
    lastError: null,
    completedTurns: 0,
    replies: [],
    lastEventAt: null,
    pendingInputs: new Map(),
    pendingPlans: new Map(),
    pendingPermissions: new Map(),
    pendingElicitations: new Map(),
    subagents: new Map(),
  };
}

function applyEventsChunk(parserState, content) {
  for (const line of String(content || "").split(/\r?\n/)) {
    if (!line.trim()) continue;
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      continue;
    }
    const type = String(event?.type || "");
    const at = typeof event?.timestamp === "string" ? event.timestamp : null;
    if (at) parserState.lastEventAt = at;
    const data = event?.data && typeof event.data === "object" ? event.data : {};
    const isChildEvent = Boolean(event.agentId || data.agentId || data.parentToolCallId);
    const reqKey = String(data.requestId || data.request_id || "").trim() || "__default__";

    if (type === "assistant.message" && !isChildEvent && at && typeof data.content === "string" && data.content.trim()) {
      parserState.replies.push({ at, text: data.content, ...(reqKey !== "__default__" ? { requestId: reqKey } : {}) });
      while (parserState.replies.length > 1 && parserState.replies.reduce((n, r) => n + r.text.length, 0) > EVENTS_TAIL_BYTES) {
        parserState.replies.shift();
      }
    } else if (type === "user.message") {
      if (!isChildEvent) {
        parserState.lifecycleKnown = true;
        parserState.rootCancelled = false;
        parserState.lastError = null;
      }
    } else if (type === "assistant.turn_start") {
      if (!isChildEvent) {
        parserState.lifecycleKnown = true;
        parserState.activity = "busy";
        parserState.rootCancelled = false;
        parserState.lastError = null;
        for (const [subId, sub] of parserState.subagents.entries()) {
          if (sub.state === "failed") parserState.subagents.delete(subId);
        }
      }
    } else if (type === "assistant.turn_end") {
      if (!isChildEvent) {
        parserState.lifecycleKnown = true;
        parserState.activity = "idle";
        parserState.completedTurns += 1;
      }
    } else if (type === "session.idle") {
      if (!isChildEvent) {
        parserState.lifecycleKnown = true;
        parserState.activity = "idle";
      }
    } else if (type === "abort" || type === "session.shutdown") {
      if (!isChildEvent) {
        parserState.lifecycleKnown = true;
        parserState.activity = "idle";
        if (type === "abort") {
          parserState.rootCancelled = true;
          parserState.lastError = null;
          for (const sub of parserState.subagents.values()) {
            if (sub.state === "failed" || sub.state === "working") {
              sub.state = "cancelled";
              sub.error = null;
            }
          }
        }
        parserState.pendingInputs.clear();
        parserState.pendingPlans.clear();
        parserState.pendingPermissions.clear();
        parserState.pendingElicitations.clear();
      }
    } else if (type === "session.error") {
      if (!isChildEvent) {
        parserState.lifecycleKnown = true;
        parserState.activity = "idle";
        parserState.lastError = {
          message: String(data.message || data.error || "Session error").slice(0, 500),
          at,
        };
      }
    } else if (type === "user_input.requested") {
      if (data.resolvedByHook) continue;
      parserState.pendingInputs.set(reqKey, {
        requestId: reqKey === "__default__" ? "" : reqKey,
        question: String(data.question || data.prompt || "Input requested").slice(0, 1000),
        choices: Array.isArray(data.choices) ? data.choices.map((c) => String(c)) : [],
        allowFreeform: data.allowFreeform !== false && data.allow_freeform !== false,
        at,
      });
    } else if (type === "user_input.completed") {
      if (reqKey === "__default__") parserState.pendingInputs.clear();
      else parserState.pendingInputs.delete(reqKey);
    } else if (type === "exit_plan_mode.requested") {
      if (data.resolvedByHook) continue;
      parserState.pendingPlans.set(reqKey, {
        requestId: reqKey === "__default__" ? "" : reqKey,
        summary: String(data.summary || "").slice(0, 2000),
        at,
      });
    } else if (type === "exit_plan_mode.completed") {
      if (reqKey === "__default__") parserState.pendingPlans.clear();
      else parserState.pendingPlans.delete(reqKey);
    } else if (type === "permission.requested") {
      if (data.resolvedByHook) continue;
      parserState.pendingPermissions.set(reqKey, {
        requestId: reqKey === "__default__" ? "" : reqKey,
        message: String(data.message || data.toolName || "Permission approval required").slice(0, 500),
        at,
      });
    } else if (type === "permission.completed") {
      if (reqKey === "__default__") parserState.pendingPermissions.clear();
      else parserState.pendingPermissions.delete(reqKey);
    } else if (type === "elicitation.requested") {
      if (data.resolvedByHook) continue;
      parserState.pendingElicitations.set(reqKey, {
        requestId: reqKey === "__default__" ? "" : reqKey,
        message: String(data.message || "MCP input required").slice(0, 500),
        at,
      });
    } else if (type === "elicitation.completed") {
      if (reqKey === "__default__") parserState.pendingElicitations.clear();
      else parserState.pendingElicitations.delete(reqKey);
    } else if (type.startsWith("subagent.")) {
      const id = String(data.agentId || event.agentId || data.name || "");
      if (id) {
        const current = parserState.subagents.get(id) || { id, name: String(data.name || id), state: "working", error: null, updatedAt: at };
        if (at) current.updatedAt = at;
        if (type === "subagent.completed") {
          current.state = data.cancelled ? "cancelled" : "completed";
          current.error = null;
        } else if (type === "subagent.failed") {
          current.state = "failed";
          current.error = String(data.error || data.message || "Subagent failed").slice(0, 300);
        } else if (type === "subagent.started") {
          current.state = "working";
          current.error = null;
        }
        parserState.subagents.set(id, current);
      }
    }
  }
}

function snapshotParserState(parserState) {
  const awaitingInputs = [...parserState.pendingInputs.values()];
  const awaitingInput = awaitingInputs[0] || null;
  const pendingPlan = [...parserState.pendingPlans.values()][0] || null;
  const pendingPermission = [...parserState.pendingPermissions.values()][0] || null;
  const pendingElicitation = [...parserState.pendingElicitations.values()][0] || null;
  const hasWaitingPrompt = Boolean(awaitingInput || pendingPlan || pendingPermission || pendingElicitation);
  const activity = hasWaitingPrompt ? "waiting" : parserState.lifecycleKnown ? parserState.activity : "unknown";

  return {
    activity,
    truncatedStart: Boolean(parserState.truncatedStart),
    lifecycleUnknown: !parserState.lifecycleKnown && !hasWaitingPrompt,
    rootCancelled: parserState.rootCancelled,
    awaitingInput,
    awaitingInputs,
    pendingPlan,
    pendingPermission,
    pendingElicitation,
    lastError: parserState.lastError,
    completedTurns: parserState.completedTurns,
    replies: [...parserState.replies],
    lastEventAt: parserState.lastEventAt,
    subagents: [...parserState.subagents.values()],
  };
}

export function createLocalFleetCache() {
  return {
    sessions: new Map(),
    servers: new Map(),
    projectOwners: new Map(),
    prCache: { mtimeMs: -1, data: {} },
    issueCache: { mtimeMs: -1, data: {} },
  };
}

function readCachedProjectOwner(sessionDir, ownerSessionId, cache, sqliteTimeoutMs) {
  const dbPath = join(sessionDir, "session.db");
  const preSignature = computeDbSignature(dbPath);
  const ownersCache = cache.projectOwners || (cache.projectOwners = new Map());
  if (!preSignature) {
    ownersCache.delete(sessionDir);
    return {
      sessionId: ownerSessionId,
      dbStatus: "missing",
      dbError: null,
      config: { hasTable: false, settings: null, configuredRepos: [], omittedKeyCount: 0, updatedAt: null },
      queue: { hasTable: false, items: [], truncated: false },
    };
  }
  const prev = ownersCache.get(sessionDir);
  if (prev && prev.dbSignature === preSignature && prev.dbStatus === "ok") {
    return {
      sessionId: ownerSessionId,
      dbStatus: "ok",
      dbError: null,
      config: prev.config,
      queue: prev.queue,
    };
  }
  const result = readProjectOwnerDb(dbPath, sqliteTimeoutMs);
  const postSignature = computeDbSignature(dbPath);
  if (result.ok) {
    const entry = {
      dbSignature: postSignature === preSignature ? postSignature : null,
      dbStatus: "ok",
      config: result.config,
      queue: result.queue,
    };
    ownersCache.set(sessionDir, entry);
    return {
      sessionId: ownerSessionId,
      dbStatus: "ok",
      dbError: null,
      config: result.config,
      queue: result.queue,
    };
  }
  if (result.identityError) {
    // Fail closed on queue identity/schema errors: invalidate cached queue so stale items never persist.
    ownersCache.set(sessionDir, {
      dbSignature: postSignature === preSignature ? postSignature : null,
      dbStatus: "error",
      config: prev?.config || result.config,
      queue: result.queue,
    });
    return {
      sessionId: ownerSessionId,
      dbStatus: "error",
      dbError: result.error || "Invalid project_queue schema or identifier",
      config: prev?.config || result.config,
      queue: result.queue,
    };
  }
  const isLocked = /busy|locked/i.test(String(result.error || ""));
  return {
    sessionId: ownerSessionId,
    dbStatus: isLocked ? "locked" : "error",
    dbError: result.error || "Could not read project database",
    config: prev?.config || result.config,
    queue: prev?.queue || result.queue,
  };
}

export function readLocalFleetSnapshot({
  copilotHome = process.env.COPILOT_HOME || join(homedir(), ".copilot"),
  maxSessions = 50,
  cache = createLocalFleetCache(),
  sqliteTimeoutMs = 50,
  pidAlive = defaultPidAlive,
  prioritySessionIds = [],
  ownerSessionId = null,
} = {}) {
  const home = resolve(copilotHome);
  const stats = {
    totalDiscoveredDirs: 0,
    inspectedSessions: 0,
    sqliteOpens: 0,
    sqliteBusySkips: 0,
    tailReads: 0,
  };

  const serversBySession = readSanitizedServers(home, cache, pidAlive);
  const prCache = readJsonCacheFile(join(home, "pr-statusline", "pr-cache.json"), cache.prCache);
  const issueCache = readJsonCacheFile(join(home, "issue-statusline", "issue-cache.json"), cache.issueCache);

  const stateRoot = join(home, "session-state");
  cache.aliases = new Map();
  const rootStat = safeStat(stateRoot);
  if (!rootStat || !rootStat.isDirectory()) {
    return { sessions: [], prCache, issueCache, stats };
  }

  let dirEntries = [];
  try {
    dirEntries = readdirSync(stateRoot, { withFileTypes: true });
  } catch {
    return { sessions: [], prCache, issueCache, stats };
  }

  const candidates = [];
  for (const entry of dirEntries) {
    if (!entry.isDirectory() || entry.name.startsWith(".") || !SAFE_SESSION_ID.test(entry.name)) continue;
    const sessionDir = join(stateRoot, entry.name);
    let subEntries = null;
    try {
      subEntries = readdirSync(sessionDir, { withFileTypes: true });
    } catch {
      continue;
    }
    const wsStat = safeStat(join(sessionDir, "workspace.yaml"));
    const eventsStat = safeStat(join(sessionDir, "events.jsonl"));
    const dbStat = safeStat(join(sessionDir, "session.db"));
    const walStat = dbStat ? safeStat(join(sessionDir, "session.db-wal")) : null;
    const dirStat = safeStat(sessionDir);
    if (!wsStat && !eventsStat && !dbStat) continue;
    const lockState = probeSessionLocks(sessionDir, subEntries, pidAlive);
    const isLive = Boolean(lockState.alive || serversBySession.has(entry.name));
    const recencyMs = Math.max(
      wsStat?.mtimeMs || 0,
      eventsStat?.mtimeMs || 0,
      dbStat?.mtimeMs || 0,
      walStat?.mtimeMs || 0,
      dirStat?.mtimeMs || 0,
    );
    candidates.push({ id: entry.name, sessionDir, subEntries, lockState, isLive, wsStat, eventsStat, recencyMs });
  }

  stats.totalDiscoveredDirs = candidates.length;
  const prioritySet = new Set(
    [
      ...(Array.isArray(prioritySessionIds) ? prioritySessionIds : []),
      ...(typeof ownerSessionId === "string" && ownerSessionId ? [ownerSessionId] : []),
    ].filter((id) => typeof id === "string" && SAFE_SESSION_ID.test(id)),
  );
  // Prioritize verified owner/priority sessions, then live sessions, then recency before applying the cap.
  candidates.sort(
    (a, b) =>
      Number(prioritySet.has(b.id)) - Number(prioritySet.has(a.id)) ||
      Number(b.isLive) - Number(a.isLive) ||
      b.recencyMs - a.recencyMs,
  );
  const selected = candidates.slice(0, Math.max(1, maxSessions));
  // Index only saved Inbox owners beyond the activity cap. The reader revalidates
  // workspace identity and path components before accepting any saved decisions.
  for (const extra of candidates.slice(selected.length)) {
    if (!extra.wsStat || !extra.subEntries.some((entry) => entry.name === "extensions" && entry.isDirectory())) continue;
    const file = join(extra.sessionDir, "workspace.yaml");
    if (!extra.subEntries.some((entry) => entry.name === "workspace.yaml" && entry.isFile())) continue;
    const workspace = parseWorkspaceYaml(readBoundedUtf8(file, 16 * 1024)?.content);
    for (const alias of new Set([workspace.id, workspace.mc_session_id])) {
      if (alias && alias !== extra.id) cache.aliases.set(alias, cache.aliases.has(alias) ? "" : extra.id);
    }
  }

  const sessions = [];
  const dirByResolvedId = new Map();
  for (const item of selected) {
    stats.inspectedSessions += 1;
    const cached = cache.sessions.get(item.id) || {};

    // 1. workspace.yaml
    let workspace = cached.workspace || {};
    if (item.wsStat && item.wsStat.mtimeMs !== cached.workspaceMtimeMs) {
      const boundedWs = readBoundedUtf8(join(item.sessionDir, "workspace.yaml"), 16 * 1024);
      if (boundedWs) {
        workspace = parseWorkspaceYaml(boundedWs.content);
        cached.workspace = workspace;
        cached.workspaceMtimeMs = boundedWs.mtimeMs;
      }
    }

    // 2. Lock / PID liveness
    const lockState = item.lockState;

    // 3. Ephemeral read-only SQLite (todos, todo_deps, workflow_runs, factory_runs)
    const dbPath = join(item.sessionDir, "session.db");
    const preSignature = computeDbSignature(dbPath);

    let todos = cached.todos || [];
    let dependencies = cached.dependencies || [];
    let todosTruncated = Boolean(cached.todosTruncated);
    let workflows = cached.workflows || [];
    let factories = cached.factories || [];

    if (preSignature && preSignature !== cached.dbSignature) {
      stats.sqliteOpens += 1;
      const dbResult = readSessionSqliteEphemeral(dbPath, sqliteTimeoutMs);
      if (dbResult.ok) {
        const postSignature = computeDbSignature(dbPath);
        todos = dbResult.todos;
        dependencies = dbResult.dependencies;
        todosTruncated = Boolean(dbResult.todosTruncated);
        workflows = dbResult.workflows;
        factories = dbResult.factories;
        cached.todos = todos;
        cached.dependencies = dependencies;
        cached.todosTruncated = todosTruncated;
        cached.workflows = workflows;
        cached.factories = factories;
        cached.dbSignature = postSignature === preSignature ? postSignature : null;
      } else if (dbResult.identityError) {
        // Namespace/schema violation is permanent until DB changes; fail closed without masking as a busy lock.
        const postSignature = computeDbSignature(dbPath);
        todos = [];
        dependencies = [];
        todosTruncated = true;
        cached.todos = todos;
        cached.dependencies = dependencies;
        cached.todosTruncated = true;
        cached.dbSignature = postSignature === preSignature ? postSignature : null;
      } else {
        stats.sqliteBusySkips += 1;
        // DB signature changed but the read failed/timed out: mark cached tasks stale/incomplete so
        // fleet progress never reports 100% completion until a fresh read succeeds.
        todosTruncated = true;
        cached.todosTruncated = true;
      }
    } else if (!preSignature) {
      todos = [];
      dependencies = [];
      todosTruncated = false;
      workflows = [];
      factories = [];
      cached.dbSignature = null;
    }

    // 4. plan.md
    const planPath = join(item.sessionDir, "plan.md");
    const planStat = safeStat(planPath);
    let plan = cached.plan || { exists: false, content: null };
    if (planStat && planStat.mtimeMs !== cached.planMtimeMs) {
      const boundedPlan = readBoundedUtf8(planPath, MAX_PLAN_BYTES);
      if (boundedPlan) {
        plan = { exists: true, content: boundedPlan.content };
        cached.plan = plan;
        cached.planMtimeMs = boundedPlan.mtimeMs;
      }
    } else if (!planStat) {
      plan = { exists: false, content: null };
      cached.planMtimeMs = null;
    }

    // 5. Optional session-progress board.json (workspaceStore location first, then sessionStore scratch fallback)
    const wsBoardPath = join(item.sessionDir, "files", "session-progress", "board.json");
    const scratchBoardPath = join(item.sessionDir, "extensions", "session-progress", "board.json");
    const wsBoardStat = safeStat(wsBoardPath);
    const scratchBoardStat = safeStat(scratchBoardPath);
    const chosenBoard = wsBoardStat && (!scratchBoardStat || wsBoardStat.mtimeMs >= scratchBoardStat.mtimeMs)
      ? { path: wsBoardPath, stat: wsBoardStat }
      : scratchBoardStat
        ? { path: scratchBoardPath, stat: scratchBoardStat }
        : null;
    const boardSig = chosenBoard ? `${chosenBoard.path}:${chosenBoard.stat.ino}:${chosenBoard.stat.mtimeMs}:${chosenBoard.stat.size}` : null;
    let board = cached.board || null;
    if (chosenBoard && boardSig !== cached.boardSig) {
      const boundedBoard = readBoundedUtf8(chosenBoard.path, MAX_BOARD_BYTES);
      if (boundedBoard && boundedBoard.size <= MAX_BOARD_BYTES) {
        try {
          const parsedBoard = JSON.parse(boundedBoard.content);
          const goals = Array.isArray(parsedBoard.goals) ? parsedBoard.goals : [];
          const activeGoalId = parsedBoard.activeGoalId || null;
          const activeGoal = activeGoalId ? goals.find((goal) => goal?.id === activeGoalId) || null : null;
          const allReports = Array.isArray(parsedBoard.reports) ? parsedBoard.reports : [];
          // Deduplicate latest report per (actorId, goalId, taskId) stream before filtering requiresOperator.
          const latestByStream = new Map();
          allReports.forEach((report, idx) => {
            if (!report || typeof report !== "object") return;
            const streamKey = JSON.stringify([report.actorId ?? "", report.goalId ?? null, report.taskId ?? null]);
            const prev = latestByStream.get(streamKey);
            const prevSeq = Number.isSafeInteger(prev?.report?.sequence) ? prev.report.sequence : -1;
            const nextSeq = Number.isSafeInteger(report.sequence) ? report.sequence : -1;
            if (!prev || nextSeq > prevSeq || (nextSeq === prevSeq && idx > prev.idx)) {
              latestByStream.set(streamKey, { report, idx });
            }
          });
          board = {
            activeGoalId,
            goals,
            hierarchy: Array.isArray(parsedBoard.hierarchy) ? parsedBoard.hierarchy : [],
            agents: Array.isArray(parsedBoard.agents) ? parsedBoard.agents : [],
            attention: Array.isArray(parsedBoard.attention) ? parsedBoard.attention.slice(0, 20) : [],
            operatorReports: [...latestByStream.values()]
              .map(({ report }) => report)
              .filter((r) => r.requiresOperator === true && r.superseded !== true)
              .slice(-20),
            reports: allReports.slice(-40),
            delivery: activeGoal?.delivery || parsedBoard.delivery || null,
            references: parsedBoard.references || null,
          };
          cached.board = board;
          cached.boardSig = boardSig;
        } catch {
          /* ignore partial write */
        }
      }
    } else if (!chosenBoard) {
      board = null;
      cached.board = null;
      cached.boardSig = null;
    }
    const boardUnavailable = cached.boardSig !== boardSig;

    // 6. Stateful incremental events.jsonl reader (bounded 64 KB initial tail, then incremental appends)
    const eventsPath = join(item.sessionDir, "events.jsonl");
    const eventsStat = item.eventsStat || safeStat(eventsPath);
    const eventsSig = eventsStat ? `${eventsStat.ino}:${eventsStat.mtimeMs}:${eventsStat.size}` : null;
    let tailState = cached.tailState || null;
    if (eventsStat && eventsSig !== cached.eventsSig) {
      stats.tailReads += 1;
      const canAppendIncrementally =
        cached.parserState && cached.eventsInode === eventsStat.ino &&
        Number.isInteger(cached.eventsReadEnd) &&
        eventsStat.isFile() && eventsStat.size > cached.eventsReadEnd &&
        eventsStat.size - cached.eventsReadEnd <= 256 * 1024;

      if (canAppendIncrementally) {
        const deltaText = readUtf8Slice(eventsPath, cached.eventsReadEnd, eventsStat.size);
        if (deltaText !== null) {
          const combined = (cached.eventsRemainder || "") + deltaText;
          const lastNl = combined.lastIndexOf("\n");
          const completeLines = lastNl >= 0 ? combined.slice(0, lastNl + 1) : "";
          cached.eventsRemainder = lastNl >= 0 ? combined.slice(lastNl + 1) : combined;
          if (completeLines) applyEventsChunk(cached.parserState, completeLines);
          cached.eventsReadEnd = eventsStat.size;
          tailState = snapshotParserState(cached.parserState);
          cached.tailState = tailState;
          cached.eventsSig = eventsSig;
        }
      } else {
        const tail = readBoundedUtf8(eventsPath, EVENTS_TAIL_BYTES, true);
        if (tail) {
          const lastNl = tail.content.lastIndexOf("\n");
          const completeLines = lastNl >= 0 ? tail.content.slice(0, lastNl + 1) : "";
          const remainder = lastNl >= 0 ? tail.content.slice(lastNl + 1) : tail.content;
          const parserState = createTailParserState({ truncatedStart: tail.offset > 0 });
          if (completeLines) applyEventsChunk(parserState, completeLines);
          cached.parserState = parserState;
          cached.eventsReadEnd = tail.size;
          cached.eventsRemainder = remainder;
          tailState = snapshotParserState(parserState);
          cached.tailState = tailState;
          cached.eventsInode = eventsStat.ino;
          cached.eventsSig = `${eventsStat.ino}:${tail.mtimeMs}:${tail.size}`;
        }
      }
    } else if (!eventsStat) {
      tailState = null;
      cached.parserState = null;
      cached.eventsReadEnd = null;
      cached.eventsRemainder = "";
      cached.eventsSig = null;
      cached.tailState = null;
    }

    if (cached.eventsSig !== eventsSig) cached.parserState = null;
    cache.sessions.set(item.id, cached);
    const rawWorkspaceId = workspace.id != null ? String(workspace.id).trim() : "";
    const sessionId = SAFE_SESSION_ID.test(rawWorkspaceId) ? rawWorkspaceId : item.id;
    const rawMcId = workspace.mc_session_id != null ? String(workspace.mc_session_id).trim() : "";
    const mcSessionId = SAFE_SESSION_ID.test(rawMcId) ? rawMcId : null;
    dirByResolvedId.set(item.id, item.sessionDir);
    for (const alias of new Set([sessionId, mcSessionId])) {
      if (alias && alias !== item.id) cache.aliases.set(alias, cache.aliases.has(alias) ? "" : item.id);
    }
    dirByResolvedId.set(sessionId, item.sessionDir);
    if (mcSessionId) dirByResolvedId.set(mcSessionId, item.sessionDir);
    sessions.push({
      id: sessionId,
      mcSessionId,
      name: workspace.name ? String(workspace.name) : null,
      cwd: workspace.cwd ? String(workspace.cwd) : null,
      gitRoot: workspace.git_root ? String(workspace.git_root) : null,
      repository: workspace.repository ? String(workspace.repository) : null,
      branch: workspace.branch ? String(workspace.branch) : null,
      clientName: workspace.client_name ? String(workspace.client_name) : null,
      createdAt: workspace.created_at ? String(workspace.created_at) : null,
      updatedAt: workspace.updated_at ? String(workspace.updated_at) : new Date(item.recencyMs).toISOString(),
      recencyMs: item.recencyMs,
      lockState,
      liveServer: serversBySession.get(sessionId) || null,
      todos,
      dependencies,
      todosTruncated,
      workflows,
      factories,
      plan,
      board,
      boardUnavailable,
      tailState,
      eventsUnavailable: !eventsStat?.isFile() || cached.eventsSig !== eventsSig || Boolean(cached.eventsRemainder),
    });
  }

  let projectOwner = null;
  if (typeof ownerSessionId === "string" && SAFE_SESSION_ID.test(ownerSessionId)) {
    const directDir = join(stateRoot, ownerSessionId);
    const directStat = safeStat(directDir);
    let resolvedDir =
      (directStat && directStat.isDirectory() ? directDir : null) ||
      dirByResolvedId.get(ownerSessionId) ||
      null;
    // If owner is aliased via workspace.yaml (id or mc_session_id) and fell outside maxSessions, resolve it directly.
    if (!resolvedDir && candidates.length > selected.length) {
      for (const extra of candidates.slice(selected.length)) {
        if (!extra.wsStat) continue;
        const boundedWs = readBoundedUtf8(join(extra.sessionDir, "workspace.yaml"), 16 * 1024);
        if (!boundedWs) continue;
        const ws = parseWorkspaceYaml(boundedWs.content);
        const wsId = ws.id != null ? String(ws.id).trim() : "";
        const wsMcId = ws.mc_session_id != null ? String(ws.mc_session_id).trim() : "";
        if (wsId === ownerSessionId || wsMcId === ownerSessionId) {
          resolvedDir = extra.sessionDir;
          break;
        }
      }
    }
    if (resolvedDir) {
      projectOwner = readCachedProjectOwner(resolvedDir, ownerSessionId, cache, sqliteTimeoutMs);
    } else {
      projectOwner = {
        sessionId: ownerSessionId,
        dbStatus: "missing",
        dbError: null,
        config: { hasTable: false, settings: null, configuredRepos: [], omittedKeyCount: 0, updatedAt: null },
        queue: { hasTable: false, items: [], truncated: false },
      };
    }
  }

  return { sessions, prCache, issueCache, projectOwner, stats };
}

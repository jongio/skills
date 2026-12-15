import { DatabaseSync } from "node:sqlite";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";

export const QUEUE_ID_PREFIX = "queue:";
export const MAX_QUEUE_DEPENDENCIES = 5000;
const MAX_CANONICAL_ID_LENGTH = 128;
const CANONICAL_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

export class QueueIdentityError extends Error {
  constructor(message) {
    super(message);
    this.name = "QueueIdentityError";
    this.code = "QUEUE_IDENTITY_ERROR";
  }
}

export function qualifyQueueId(rawId) {
  const trimmed = String(rawId ?? "").trim();
  if (!trimmed) throw new QueueIdentityError("Empty project_queue identifier");
  const qualified = `${QUEUE_ID_PREFIX}${trimmed}`;
  if (qualified.length > MAX_CANONICAL_ID_LENGTH || !CANONICAL_ID_RE.test(qualified)) {
    throw new QueueIdentityError(
      `Invalid or oversized project_queue identifier (${qualified.length} chars; max ${MAX_CANONICAL_ID_LENGTH})`,
    );
  }
  return qualified;
}

// Canonical 6-status contract shared with skills/project-setup and skills/queue.
const STATUS_MAP = Object.freeze({
  queued: "pending",
  in_progress: "in_progress",
  ready_to_merge: "ready_to_merge",
  blocked: "blocked",
  done: "done",
  cancelled: null,
});

const STAGE_LABELS = Object.freeze({
  ready_to_merge: "ready to merge",
});

function parseStringList(raw) {
  if (Array.isArray(raw)) {
    return raw.map((item) => String(item ?? "").trim()).filter(Boolean);
  }
  const text = String(raw ?? "").trim();
  if (!text || text === "[]") return [];
  if (text.startsWith("[")) {
    try {
      const parsed = JSON.parse(text);
      if (Array.isArray(parsed)) {
        return parsed.map((item) => String(item ?? "").trim()).filter(Boolean);
      }
    } catch {
      /* fall through */
    }
  }
  return [];
}

function buildQueueDescription(row) {
  const explicit = typeof row.description === "string" ? row.description.trim() : "";
  const rawStatus = String(row.status ?? "").trim().toLowerCase();
  const stageLabel = Object.hasOwn(STAGE_LABELS, rawStatus) ? STAGE_LABELS[rawStatus] : "";
  const tags = [
    stageLabel,
    row.priority ? String(row.priority).trim() : "",
    row.kind ? String(row.kind).trim() : "",
    row.target_repo ? String(row.target_repo).trim() : "",
    row.ratchet ? "ratchet" : "",
    row.issue_ref ? String(row.issue_ref).trim() : "",
    row.local_commit ? `commit ${String(row.local_commit).trim()}` : "",
  ].filter(Boolean);
  const surfaces = parseStringList(row.predicted_surfaces);
  const parts = [];
  if (explicit) parts.push(explicit);
  if (tags.length) parts.push(tags.join(" · "));
  if (surfaces.length) parts.push(`Surfaces: ${surfaces.join(", ")}`);
  return parts.join("\n");
}

export function normalizeQueueStatus(raw) {
  const key = String(raw ?? "queued").trim().toLowerCase();
  if (Object.hasOwn(STATUS_MAP, key)) return STATUS_MAP[key];
  return "unknown";
}

export function readProjectQueueFromDb(
  db,
  { limit = 2001, maxDependencies = MAX_QUEUE_DEPENDENCIES } = {},
) {
  const hasTable = Boolean(
    db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'project_queue'").get(),
  );
  if (!hasTable) {
    return { hasTable: false, rows: [], dependencies: [], truncated: false, cancelledIds: new Set() };
  }

  const cols = new Set(
    db.prepare("PRAGMA table_info(project_queue)").all().map((c) => String(c.name)),
  );
  if (!cols.has("id") || !cols.has("title")) {
    throw new QueueIdentityError("project_queue table is missing required id or title columns");
  }

  const hasDescription = cols.has("description");
  const selectCols = [
    "id",
    "title",
    "description",
    "kind",
    "priority",
    "target_repo",
    "predicted_surfaces",
    "ratchet",
    "status",
    "depends_on",
    "issue_ref",
    "local_commit",
    "updated_at",
  ].filter((name) => cols.has(name));

  const rawRows = db
    .prepare(`SELECT ${selectCols.join(", ")} FROM project_queue LIMIT ?`)
    .all(limit);
  const rowsTruncated = rawRows.length >= limit;
  const bounded = rowsTruncated ? rawRows.slice(0, limit - 1) : rawRows;

  const contextById = new Map();
  if (!hasDescription && bounded.length > 0) {
    const hasContextTable = Boolean(
      db
        .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'project_queue_context'")
        .get(),
    );
    if (hasContextTable) {
      const ctxCols = new Set(
        db.prepare("PRAGMA table_info(project_queue_context)").all().map((c) => String(c.name)),
      );
      const idCol = ["queue_id", "item_id", "queue_item_id", "id"].find((c) => ctxCols.has(c));
      const textCol = ["description", "context", "details", "body", "notes"].find((c) => ctxCols.has(c));
      if (idCol && textCol) {
        const uniqueIds = [...new Set(bounded.map((raw) => String(raw.id ?? "").trim()).filter(Boolean))];
        const CHUNK_SIZE = 500;
        for (let i = 0; i < uniqueIds.length; i += CHUNK_SIZE) {
          const chunk = uniqueIds.slice(i, i + CHUNK_SIZE);
          const placeholders = chunk.map(() => "?").join(", ");
          const ctxRows = db
            .prepare(
              `SELECT "${idCol}" AS qid, "${textCol}" AS body FROM project_queue_context WHERE "${idCol}" IN (${placeholders})`,
            )
            .all(...chunk);
          for (const ctx of ctxRows) {
            const qid = String(ctx?.qid ?? "").trim();
            const body = String(ctx?.body ?? "").trim();
            if (qid && body && !contextById.has(qid)) contextById.set(qid, body);
          }
        }
      }
    }
  }

  const cancelledIds = new Set();
  const seenIds = new Set();
  const rows = [];
  const activeDepSources = [];

  for (const raw of bounded) {
    const rawId = String(raw.id ?? "").trim();
    const id = qualifyQueueId(rawId);
    if (seenIds.has(id)) {
      throw new QueueIdentityError(`Duplicate project_queue identifier "${id}"`);
    }
    seenIds.add(id);
    const status = normalizeQueueStatus(raw.status);
    if (status === null) {
      cancelledIds.add(rawId);
      continue;
    }
    const enriched =
      !hasDescription && contextById.has(rawId)
        ? { ...raw, description: contextById.get(rawId) }
        : raw;
    rows.push({
      id,
      title: String(raw.title ?? rawId).trim() || rawId,
      description: buildQueueDescription(enriched),
      status,
      updatedAt: raw.updated_at ? String(raw.updated_at) : null,
    });
    activeDepSources.push({ rawId, id, rawDependsOn: raw.depends_on });
  }

  const depCap = Number.isInteger(maxDependencies) && maxDependencies >= 0
    ? maxDependencies
    : MAX_QUEUE_DEPENDENCIES;
  const dependencies = [];
  const seenEdges = new Set();
  let depsTruncated = false;

  outer: for (const source of activeDepSources) {
    for (const depId of parseStringList(source.rawDependsOn)) {
      if (!depId || depId === source.rawId || cancelledIds.has(depId)) continue;
      const dependsOn = qualifyQueueId(depId);
      const key = `${source.id}\0${dependsOn}`;
      if (seenEdges.has(key)) continue;
      if (dependencies.length >= depCap) {
        depsTruncated = true;
        break outer;
      }
      seenEdges.add(key);
      dependencies.push({ todoId: source.id, dependsOn });
    }
  }

  return {
    hasTable: true,
    rows,
    dependencies,
    truncated: rowsTruncated || depsTruncated,
    cancelledIds,
  };
}

export function mergeCanonicalTasks(todoRows = [], todoDeps = [], queueRows = [], queueDeps = []) {
  const rows = [];
  const seenIds = new Set();
  for (const row of Array.isArray(todoRows) ? todoRows : []) {
    if (!row || typeof row.id !== "string" || !row.id) continue;
    if (row.id.startsWith(QUEUE_ID_PREFIX)) {
      throw new QueueIdentityError(
        `Todo identifier "${row.id}" uses reserved "${QUEUE_ID_PREFIX}" namespace`,
      );
    }
    if (seenIds.has(row.id)) continue;
    seenIds.add(row.id);
    rows.push(row);
  }

  for (const row of Array.isArray(queueRows) ? queueRows : []) {
    if (!row || typeof row.id !== "string" || !row.id) continue;
    const id = row.id.startsWith(QUEUE_ID_PREFIX) ? row.id : qualifyQueueId(row.id);
    if (seenIds.has(id)) {
      throw new QueueIdentityError(`Duplicate project_queue identifier "${id}"`);
    }
    seenIds.add(id);
    rows.push(id === row.id ? row : { ...row, id });
  }

  const dependencies = [];
  const seenEdges = new Set();
  const addEdge = (todoId, dependsOn) => {
    if (!todoId || !dependsOn) return;
    const key = `${todoId}\0${dependsOn}`;
    if (seenEdges.has(key)) return;
    seenEdges.add(key);
    dependencies.push({ todoId, dependsOn });
  };

  for (const edge of Array.isArray(todoDeps) ? todoDeps : []) {
    if (!edge || typeof edge.todoId !== "string" || typeof edge.dependsOn !== "string") continue;
    if (edge.todoId.startsWith(QUEUE_ID_PREFIX) || edge.dependsOn.startsWith(QUEUE_ID_PREFIX)) {
      throw new QueueIdentityError(
        `Todo dependency uses reserved "${QUEUE_ID_PREFIX}" namespace`,
      );
    }
    addEdge(edge.todoId, edge.dependsOn);
  }
  for (const edge of Array.isArray(queueDeps) ? queueDeps : []) {
    if (!edge || typeof edge.todoId !== "string" || typeof edge.dependsOn !== "string") continue;
    const todoId = edge.todoId.startsWith(QUEUE_ID_PREFIX) ? edge.todoId : qualifyQueueId(edge.todoId);
    const dependsOn = edge.dependsOn.startsWith(QUEUE_ID_PREFIX) ? edge.dependsOn : qualifyQueueId(edge.dependsOn);
    addEdge(todoId, dependsOn);
  }
  return { rows, dependencies };
}

export function readProjectQueueFile(dbPath, timeoutMs = 50) {
  let db;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true, timeout: timeoutMs });
    db.exec("PRAGMA query_only = ON;");
    const result = readProjectQueueFromDb(db);
    return { ok: true, ...result };
  } catch (error) {
    return {
      ok: false,
      rows: [],
      dependencies: [],
      truncated: false,
      cancelledIds: new Set(),
      error: String(error?.message || error).slice(0, 200),
    };
  } finally {
    try { db?.close(); } catch { /* ensure zero retained handles */ }
  }
}

let queueWorker = null;
let queueWorkerIdleTimer = null;
let nextQueueRequestId = 1;
const pendingQueueReads = new Map();
const QUEUE_WORKER_IDLE_MS = 150;

function failQueueRead(error) {
  return {
    ok: false,
    rows: [],
    dependencies: [],
    truncated: false,
    cancelledIds: new Set(),
    error: String(error?.message || error || "project_queue worker failed").slice(0, 200),
  };
}

function scheduleQueueWorkerIdleShutdown() {
  clearTimeout(queueWorkerIdleTimer);
  queueWorkerIdleTimer = null;
  if (!queueWorker || pendingQueueReads.size > 0) return;
  const current = queueWorker;
  queueWorkerIdleTimer = setTimeout(() => {
    queueWorkerIdleTimer = null;
    if (queueWorker !== current || pendingQueueReads.size > 0) return;
    queueWorker = null;
    void current.terminate().catch(() => {});
  }, QUEUE_WORKER_IDLE_MS);
  queueWorkerIdleTimer.unref?.();
}

function cleanupQueueWorker(instance, error) {
  for (const [reqId, entry] of pendingQueueReads.entries()) {
    if (entry.instance === instance) {
      pendingQueueReads.delete(reqId);
      clearTimeout(entry.timer);
      entry.resolve(failQueueRead(error));
    }
  }
  if (queueWorker === instance) {
    queueWorker = null;
    clearTimeout(queueWorkerIdleTimer);
    queueWorkerIdleTimer = null;
  }
}

function ensureQueueWorker() {
  clearTimeout(queueWorkerIdleTimer);
  queueWorkerIdleTimer = null;
  if (queueWorker) return queueWorker;
  const instance = new Worker(new URL("./queue-source.mjs", import.meta.url), {
    workerData: { queueReadWorker: true },
  });
  instance.unref();
  instance.on("message", (msg) => {
    const entry = pendingQueueReads.get(msg?.id);
    if (!entry || entry.instance !== instance) return;
    pendingQueueReads.delete(msg.id);
    clearTimeout(entry.timer);
    entry.resolve(msg.result);
    scheduleQueueWorkerIdleShutdown();
  });
  instance.on("error", (error) => cleanupQueueWorker(instance, error));
  instance.on("exit", () => cleanupQueueWorker(instance, "project_queue worker exited"));
  queueWorker = instance;
  return instance;
}

export function readProjectQueueFileAsync(dbPath, timeoutMs = 50) {
  const safeTimeoutMs = Number.isFinite(timeoutMs) && timeoutMs > 0 ? Math.floor(timeoutMs) : 50;
  return new Promise((resolve) => {
    let instance;
    try {
      instance = ensureQueueWorker();
    } catch (error) {
      resolve(failQueueRead(error));
      return;
    }
    const id = nextQueueRequestId++;
    const timer = setTimeout(() => {
      if (!pendingQueueReads.delete(id)) return;
      resolve(failQueueRead("project_queue worker read timed out"));
      if (queueWorker === instance) {
        queueWorker = null;
        void instance.terminate().catch(() => {});
      }
    }, safeTimeoutMs + 250);
    timer.unref?.();
    pendingQueueReads.set(id, { resolve, instance, timer });
    instance.postMessage({ id, dbPath, timeoutMs: safeTimeoutMs });
  });
}

if (!isMainThread && parentPort && workerData?.queueReadWorker === true) {
  parentPort.on("message", (msg) => {
    const { id, dbPath, timeoutMs } = msg || {};
    parentPort.postMessage({ id, result: readProjectQueueFile(dbPath, timeoutMs) });
  });
}

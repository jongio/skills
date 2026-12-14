import { DatabaseSync } from "node:sqlite";

export const QUEUE_ID_PREFIX = "queue:";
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

const STATUS_MAP = Object.freeze({
  queued: "pending",
  pending: "pending",
  ready: "pending",
  in_progress: "in_progress",
  active: "in_progress",
  running: "in_progress",
  ready_to_merge: "ready_to_merge",
  ready_for_merge: "ready_to_merge",
  awaiting_merge: "ready_to_merge",
  review: "in_progress",
  in_review: "in_progress",
  blocked: "blocked",
  waiting: "blocked",
  done: "done",
  completed: "done",
  merged: "done",
  cancelled: null,
  canceled: null,
  dropped: null,
});

const STAGE_LABELS = Object.freeze({
  ready_to_merge: "ready to merge",
  ready_for_merge: "ready to merge",
  awaiting_merge: "awaiting merge",
  review: "in review",
  in_review: "in review",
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
      /* fall through to delimited split */
    }
  }
  return text.split(",").map((item) => item.trim()).filter(Boolean);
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

export function readProjectQueueFromDb(db, { limit = 2001 } = {}) {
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
    return { hasTable: true, rows: [], dependencies: [], truncated: false, cancelledIds: new Set() };
  }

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
    "local_commit",
    "updated_at",
  ].filter((name) => cols.has(name));

  const rawRows = db
    .prepare(`SELECT ${selectCols.join(", ")} FROM project_queue LIMIT ?`)
    .all(limit);
  const truncated = rawRows.length >= limit;
  const bounded = truncated ? rawRows.slice(0, limit - 1) : rawRows;

  const cancelledIds = new Set();
  const rows = [];
  const pendingDeps = [];

  for (const raw of bounded) {
    const rawId = String(raw.id ?? "").trim();
    if (!rawId) continue;
    const status = normalizeQueueStatus(raw.status);
    if (status === null) {
      cancelledIds.add(rawId);
      continue;
    }
    const id = qualifyQueueId(rawId);
    rows.push({
      id,
      title: String(raw.title ?? rawId).trim() || rawId,
      description: buildQueueDescription(raw),
      status,
      updatedAt: raw.updated_at ? String(raw.updated_at) : null,
    });
    for (const depId of parseStringList(raw.depends_on)) {
      if (depId && depId !== rawId) {
        pendingDeps.push({ rawTodoId: rawId, rawDependsOn: depId });
      }
    }
  }

  const dependencies = pendingDeps
    .filter((edge) => !cancelledIds.has(edge.rawDependsOn))
    .map((edge) => ({
      todoId: qualifyQueueId(edge.rawTodoId),
      dependsOn: qualifyQueueId(edge.rawDependsOn),
    }));
  return { hasTable: true, rows, dependencies, truncated, cancelledIds };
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
    if (seenIds.has(id)) continue;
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

import { DatabaseSync } from "node:sqlite";

const STATUS_MAP = Object.freeze({
  queued: "pending",
  pending: "pending",
  ready: "pending",
  in_progress: "in_progress",
  active: "in_progress",
  running: "in_progress",
  ready_to_merge: "in_progress",
  ready_for_merge: "in_progress",
  awaiting_merge: "in_progress",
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
  const hasTable = db
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'project_queue'")
    .get();
  if (!hasTable) {
    return { rows: [], dependencies: [], truncated: false, cancelledIds: new Set() };
  }

  const cols = new Set(
    db.prepare("PRAGMA table_info(project_queue)").all().map((c) => String(c.name)),
  );
  if (!cols.has("id") || !cols.has("title")) {
    return { rows: [], dependencies: [], truncated: false, cancelledIds: new Set() };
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
    const id = String(raw.id ?? "").trim();
    if (!id) continue;
    const status = normalizeQueueStatus(raw.status);
    if (status === null) {
      cancelledIds.add(id);
      continue;
    }
    rows.push({
      id,
      title: String(raw.title ?? id).trim() || id,
      description: buildQueueDescription(raw),
      status,
      updatedAt: raw.updated_at ? String(raw.updated_at) : null,
    });
    for (const depId of parseStringList(raw.depends_on)) {
      if (depId && depId !== id) {
        pendingDeps.push({ todoId: id, dependsOn: depId });
      }
    }
  }

  const dependencies = pendingDeps.filter((edge) => !cancelledIds.has(edge.dependsOn));
  return { rows, dependencies, truncated, cancelledIds };
}

export function mergeCanonicalTasks(todoRows = [], todoDeps = [], queueRows = [], queueDeps = []) {
  const rows = [];
  const seenIds = new Set();
  for (const row of Array.isArray(todoRows) ? todoRows : []) {
    if (!row || typeof row.id !== "string" || !row.id || seenIds.has(row.id)) continue;
    seenIds.add(row.id);
    rows.push(row);
  }
  for (const row of Array.isArray(queueRows) ? queueRows : []) {
    if (!row || typeof row.id !== "string" || !row.id || seenIds.has(row.id)) continue;
    seenIds.add(row.id);
    rows.push(row);
  }

  const dependencies = [];
  const seenEdges = new Set();
  for (const edge of [...(Array.isArray(todoDeps) ? todoDeps : []), ...(Array.isArray(queueDeps) ? queueDeps : [])]) {
    if (!edge || typeof edge.todoId !== "string" || typeof edge.dependsOn !== "string") continue;
    if (!edge.todoId || !edge.dependsOn) continue;
    const key = `${edge.todoId}\0${edge.dependsOn}`;
    if (seenEdges.has(key)) continue;
    seenEdges.add(key);
    dependencies.push({ todoId: edge.todoId, dependsOn: edge.dependsOn });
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

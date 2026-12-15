#!/usr/bin/env node
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";

export const SCHEMA_VERSION = 2;

export const VALID_QUEUE_STATUSES = Object.freeze([
  "queued",
  "in_progress",
  "ready_to_merge",
  "blocked",
  "done",
  "cancelled",
]);

export const VALID_DECISION_STATUSES = Object.freeze([
  "pending",
  "resolved",
  "superseded",
  "revoked",
]);

export const VALID_APPROVAL_SCOPES = Object.freeze([
  "task",
  "repo",
  "project",
  "release",
  "destructive",
]);

export const CANONICAL_COLUMNS = Object.freeze({
  project_schema_meta: Object.freeze([
    { name: "version", ddl: "version INTEGER PRIMARY KEY" },
    { name: "applied_at", ddl: "applied_at TEXT NOT NULL" },
    { name: "migrated_from", ddl: "migrated_from INTEGER DEFAULT 0" },
    { name: "notes", ddl: "notes TEXT DEFAULT ''" },
  ]),
  project_config: Object.freeze([
    { name: "key", ddl: "key TEXT PRIMARY KEY" },
    { name: "value", ddl: "value TEXT NOT NULL" },
    { name: "updated_at", ddl: "updated_at TEXT NOT NULL DEFAULT ''" },
  ]),
  project_queue: Object.freeze([
    { name: "id", ddl: "id TEXT PRIMARY KEY" },
    { name: "title", ddl: "title TEXT NOT NULL" },
    { name: "description", ddl: "description TEXT DEFAULT ''" },
    { name: "kind", ddl: "kind TEXT DEFAULT 'feature'" },
    { name: "priority", ddl: "priority TEXT DEFAULT 'P1'" },
    { name: "target_repo", ddl: "target_repo TEXT DEFAULT ''" },
    { name: "predicted_surfaces", ddl: "predicted_surfaces TEXT DEFAULT '[]'" },
    { name: "ratchet", ddl: "ratchet INTEGER DEFAULT 0" },
    { name: "status", ddl: "status TEXT NOT NULL DEFAULT 'queued'" },
    { name: "depends_on", ddl: "depends_on TEXT DEFAULT '[]'" },
    { name: "owner_session_id", ddl: "owner_session_id TEXT DEFAULT ''" },
    { name: "local_commit", ddl: "local_commit TEXT DEFAULT ''" },
    { name: "issue_ref", ddl: "issue_ref TEXT DEFAULT ''" },
    { name: "updated_at", ddl: "updated_at TEXT NOT NULL DEFAULT ''" },
  ]),
  project_decisions: Object.freeze([
    { name: "id", ddl: "id TEXT PRIMARY KEY" },
    { name: "queue_item_id", ddl: "queue_item_id TEXT DEFAULT ''" },
    { name: "target_repo", ddl: "target_repo TEXT DEFAULT ''" },
    { name: "scope_key", ddl: "scope_key TEXT NOT NULL DEFAULT ''" },
    { name: "approval_scope", ddl: "approval_scope TEXT NOT NULL DEFAULT 'task'" },
    { name: "owner_session_id", ddl: "owner_session_id TEXT DEFAULT ''" },
    { name: "requesting_session_id", ddl: "requesting_session_id TEXT DEFAULT ''" },
    { name: "request_id", ddl: "request_id TEXT DEFAULT ''" },
    { name: "question", ddl: "question TEXT NOT NULL DEFAULT ''" },
    { name: "decision", ddl: "decision TEXT DEFAULT ''" },
    { name: "rationale", ddl: "rationale TEXT DEFAULT ''" },
    { name: "constraints_json", ddl: "constraints_json TEXT DEFAULT '{}'" },
    { name: "expires_at", ddl: "expires_at TEXT DEFAULT ''" },
    { name: "source", ddl: "source TEXT DEFAULT 'ask_user'" },
    { name: "status", ddl: "status TEXT NOT NULL DEFAULT 'pending'" },
    { name: "superseded_by", ddl: "superseded_by TEXT DEFAULT ''" },
    { name: "created_at", ddl: "created_at TEXT NOT NULL DEFAULT ''" },
    { name: "updated_at", ddl: "updated_at TEXT NOT NULL DEFAULT ''" },
  ]),
  project_locks: Object.freeze([
    { name: "resource_key", ddl: "resource_key TEXT PRIMARY KEY" },
    { name: "lock_kind", ddl: "lock_kind TEXT NOT NULL DEFAULT 'merge'" },
    { name: "target_repo", ddl: "target_repo TEXT NOT NULL DEFAULT ''" },
    { name: "queue_item_id", ddl: "queue_item_id TEXT DEFAULT ''" },
    { name: "holder_session_id", ddl: "holder_session_id TEXT NOT NULL DEFAULT ''" },
    { name: "expected_base_oid", ddl: "expected_base_oid TEXT DEFAULT ''" },
    { name: "head_oid", ddl: "head_oid TEXT DEFAULT ''" },
    { name: "acquired_at", ddl: "acquired_at TEXT NOT NULL DEFAULT ''" },
    { name: "heartbeat_at", ddl: "heartbeat_at TEXT NOT NULL DEFAULT ''" },
    { name: "expires_at", ddl: "expires_at TEXT DEFAULT ''" },
  ]),
});

const KNOWN_NON_CANONICAL_TABLES = new Set([
  "device_waitlist",
  "project_queue_context",
]);

const BUILTIN_SQLITE_TABLES = new Set([
  "sqlite_sequence",
  "todos",
  "todo_deps",
  "session_state",
  "workflow_runs",
  "factory_runs",
]);

const SECRET_PATTERNS = Object.freeze([
  { label: "GitHub token", re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/ },
  { label: "GitHub PAT", re: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/ },
  { label: "AWS access key", re: /\bAKIA[0-9A-Z]{16}\b/ },
  { label: "API bearer key", re: /\bsk-[A-Za-z0-9_-]{20,}\b/ },
  { label: "Private key block", re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/ },
  { label: "Bearer token", re: /\bBearer\s+[A-Za-z0-9._~+/-]{20,}=*/i },
  {
    label: "Inline credential assignment",
    re: /\b(?:password|passwd|api[_-]?key|client[_-]?secret|access[_-]?token|signing[_-]?key)\s*[:=]\s*["']?[^\s"',;]{8,}/i,
  },
]);

export class ProjectStateError extends Error {
  constructor(message, code = "PROJECT_STATE_ERROR", details = null) {
    super(message);
    this.name = "ProjectStateError";
    this.code = code;
    this.details = details;
  }
}

export function assertNoSecrets(value, fieldName = "value") {
  const text = typeof value === "string" ? value : JSON.stringify(value ?? "");
  for (const { label, re } of SECRET_PATTERNS) {
    if (re.test(text)) {
      throw new ProjectStateError(
        `Refused to persist potential secret (${label}) in ${fieldName}`,
        "SECRET_REJECTED",
        { fieldName, kind: label },
      );
    }
  }
}

function nowIso(now) {
  return typeof now === "function" ? String(now()) : new Date().toISOString();
}

function quoteIdent(name) {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
    throw new ProjectStateError(`Unsafe SQL identifier: ${name}`, "UNSAFE_IDENTIFIER");
  }
  return `"${name}"`;
}

function listTables(db) {
  return new Set(
    db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
      .all()
      .map((row) => String(row.name)),
  );
}

function getTableColumns(db, tableName) {
  return db
    .prepare(`PRAGMA table_info(${quoteIdent(tableName)})`)
    .all()
    .map((row) => ({
      name: String(row.name),
      type: String(row.type ?? ""),
      notnull: Boolean(row.notnull),
      dflt_value: row.dflt_value,
      pk: Number(row.pk ?? 0),
    }));
}

function getColumnSet(db, tableName) {
  return new Set(getTableColumns(db, tableName).map((col) => col.name));
}

function stringifyConfigValue(val) {
  if (val === null || val === undefined) return "";
  if (typeof val === "string") return val;
  if (typeof val === "boolean" || typeof val === "number") return String(val);
  return JSON.stringify(val);
}

function createTableSql(tableName) {
  const cols = CANONICAL_COLUMNS[tableName].map((c) => c.ddl).join(",\n  ");
  return `CREATE TABLE IF NOT EXISTS ${quoteIdent(tableName)} (\n  ${cols}\n);`;
}

function addMissingColumns(db, tableName, actions) {
  const existing = getColumnSet(db, tableName);
  const added = [];
  for (const col of CANONICAL_COLUMNS[tableName]) {
    if (existing.has(col.name)) continue;
    if (/\bPRIMARY\s+KEY\b/i.test(col.ddl)) {
      throw new ProjectStateError(
        `Table ${tableName} is missing primary key column ${col.name} and cannot be altered in place`,
        "MISSING_PRIMARY_KEY",
        { tableName, column: col.name },
      );
    }
    db.exec(`ALTER TABLE ${quoteIdent(tableName)} ADD COLUMN ${col.ddl};`);
    added.push(col.name);
  }
  if (added.length > 0) {
    actions.push(`Added columns to ${tableName}: ${added.join(", ")}`);
  }
  return added;
}

function detectSchemaVersionFromDb(db, tables) {
  if (tables.has("project_schema_meta")) {
    const cols = getColumnSet(db, "project_schema_meta");
    if (cols.has("version")) {
      const row = db
        .prepare("SELECT MAX(version) AS max_version FROM project_schema_meta")
        .get();
      if (row && Number.isInteger(Number(row.max_version)) && Number(row.max_version) > 0) {
        return Number(row.max_version);
      }
    }
  }
  if (tables.has("project_config") || tables.has("project_queue")) {
    return 1;
  }
  return 0;
}

function inspectLegacyTables(db, tables) {
  const canonicalSet = new Set(Object.keys(CANONICAL_COLUMNS));
  const legacyTables = [];
  const warnings = [];
  for (const tableName of [...tables].sort()) {
    if (canonicalSet.has(tableName) || BUILTIN_SQLITE_TABLES.has(tableName)) continue;
    const cols = getTableColumns(db, tableName).map((c) => c.name);
    const countRow = db
      .prepare(`SELECT COUNT(*) AS cnt FROM ${quoteIdent(tableName)}`)
      .get();
    const rowCount = Number(countRow?.cnt ?? 0);
    const entry = { name: tableName, columns: cols, rowCount };
    if (tableName === "device_waitlist") {
      entry.contract =
        "Non-canonical legacy side table (preserved read-only; never add queued_at). " +
        "Serialize shared devices via project_queue + depends_on or project_locks.";
      warnings.push(
        `Legacy table device_waitlist detected (columns: ${cols.join(", ")}; rows: ${rowCount}). ` +
          "Do not query device_waitlist.queued_at; preserve rows and serialize new device waits via project_queue/project_locks.",
      );
    } else if (tableName === "project_queue_context") {
      entry.contract =
        "Legacy context side table (preserved read-only; backfilled into project_queue.description during migration).";
      warnings.push(
        `Legacy table project_queue_context detected (columns: ${cols.join(", ")}; rows: ${rowCount}). ` +
          "Canonical details belong in project_queue.description.",
      );
    } else if (KNOWN_NON_CANONICAL_TABLES.has(tableName)) {
      entry.contract = "Legacy side table preserved untouched.";
    } else {
      entry.contract = "Additional non-canonical table preserved untouched.";
    }
    legacyTables.push(entry);
  }
  return { legacyTables, warnings };
}

export function validateProjectDb(db) {
  const tables = listTables(db);
  const schemaVersion = detectSchemaVersionFromDb(db, tables);
  const missingTables = [];
  const missingColumns = {};
  const wrongShapes = [];

  for (const [tableName, expectedCols] of Object.entries(CANONICAL_COLUMNS)) {
    if (!tables.has(tableName)) {
      missingTables.push(tableName);
      continue;
    }
    const existing = getColumnSet(db, tableName);
    if (tableName === "project_config" && (!existing.has("key") || !existing.has("value"))) {
      wrongShapes.push(
        `project_config uses wide-column legacy layout (columns: ${[...existing].join(", ")}) instead of canonical (key, value, updated_at)`,
      );
      continue;
    }
    const missing = expectedCols.map((c) => c.name).filter((name) => !existing.has(name));
    if (missing.length > 0) {
      missingColumns[tableName] = missing;
    }
  }

  const { legacyTables, warnings } = inspectLegacyTables(db, tables);
  const counts = {};
  for (const tableName of Object.keys(CANONICAL_COLUMNS)) {
    if (!tables.has(tableName)) {
      counts[tableName] = 0;
      continue;
    }
    const row = db.prepare(`SELECT COUNT(*) AS cnt FROM ${quoteIdent(tableName)}`).get();
    counts[tableName] = Number(row?.cnt ?? 0);
  }

  const valid =
    schemaVersion === SCHEMA_VERSION &&
    missingTables.length === 0 &&
    Object.keys(missingColumns).length === 0 &&
    wrongShapes.length === 0;

  return {
    ok: true,
    valid,
    schemaVersion,
    expectedVersion: SCHEMA_VERSION,
    missingTables,
    missingColumns,
    wrongShapes,
    legacyTables,
    warnings,
    counts,
  };
}

function migrateWideProjectConfig(db, ts, actions) {
  const cols = getTableColumns(db, "project_config");
  const colNames = cols.map((c) => c.name);
  const existingRows = db.prepare("SELECT * FROM project_config").all();

  db.exec(`
    CREATE TABLE project_config_v2_migration (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT ''
    );
  `);

  const insert = db.prepare(
    "INSERT OR REPLACE INTO project_config_v2_migration (key, value, updated_at) VALUES (?, ?, ?)",
  );
  let pivoted = 0;
  for (const row of existingRows) {
    const rowTs =
      typeof row.updated_at === "string" && row.updated_at.trim()
        ? row.updated_at.trim()
        : ts;
    for (const colName of colNames) {
      if (colName === "id" || colName === "updated_at") continue;
      const val = row[colName];
      if (val === null || val === undefined) continue;
      const strVal = stringifyConfigValue(val);
      insert.run(colName, strVal, rowTs);
      pivoted += 1;
    }
  }

  db.exec("DROP TABLE project_config;");
  db.exec("ALTER TABLE project_config_v2_migration RENAME TO project_config;");
  actions.push(
    `Migrated wide-column project_config (${existingRows.length} row(s), ${pivoted} key-value entries preserved)`,
  );
}

function backfillQueueOwnerAliases(db, actions) {
  const cols = getColumnSet(db, "project_queue");
  for (const legacyCol of ["worker_session_id", "session_id"]) {
    if (!cols.has(legacyCol)) continue;
    const res = db
      .prepare(
        `UPDATE project_queue
         SET owner_session_id = ${quoteIdent(legacyCol)}
         WHERE (owner_session_id IS NULL OR TRIM(owner_session_id) = '')
           AND ${quoteIdent(legacyCol)} IS NOT NULL
           AND TRIM(${quoteIdent(legacyCol)}) != ''`,
      )
      .run();
    if (Number(res?.changes ?? 0) > 0) {
      actions.push(
        `Backfilled project_queue.owner_session_id from legacy ${legacyCol} (${res.changes} row(s))`,
      );
    }
  }
}

function backfillQueueContextTable(db, tables, actions) {
  if (!tables.has("project_queue_context")) return;
  const ctxCols = getColumnSet(db, "project_queue_context");
  const idCol = ["queue_id", "item_id", "queue_item_id", "id"].find((c) => ctxCols.has(c));
  const textCol = ["description", "context", "details", "body", "notes"].find((c) =>
    ctxCols.has(c),
  );
  if (!idCol || !textCol) return;

  const ctxRows = db
    .prepare(
      `SELECT ${quoteIdent(idCol)} AS qid, ${quoteIdent(textCol)} AS body
       FROM project_queue_context
       WHERE ${quoteIdent(idCol)} IS NOT NULL AND ${quoteIdent(textCol)} IS NOT NULL`,
    )
    .all();

  const update = db.prepare(
    `UPDATE project_queue
     SET description = ?
     WHERE id = ? AND (description IS NULL OR TRIM(description) = '')`,
  );
  let updated = 0;
  for (const row of ctxRows) {
    const qid = String(row.qid ?? "").trim();
    const body = String(row.body ?? "").trim();
    if (!qid || !body) continue;
    const res = update.run(body, qid);
    updated += Number(res?.changes ?? 0);
  }
  if (updated > 0) {
    actions.push(
      `Backfilled project_queue.description from project_queue_context (${updated} row(s); legacy table preserved)`,
    );
  }
}

export function migrateProjectDb(db, options = {}) {
  const ts = nowIso(options.now);
  const failStep = options._failAfterStep ?? null;
  const actions = [];
  const beforeTables = listTables(db);
  const migratedFrom = detectSchemaVersionFromDb(db, beforeTables);

  db.exec("BEGIN IMMEDIATE;");
  try {
    const tables = listTables(db);

    if (!tables.has("project_config")) {
      db.exec(createTableSql("project_config"));
      actions.push("Created table project_config");
    } else {
      const cfgCols = getColumnSet(db, "project_config");
      if (!cfgCols.has("key") || !cfgCols.has("value")) {
        migrateWideProjectConfig(db, ts, actions);
      } else {
        addMissingColumns(db, "project_config", actions);
        db.prepare(
          "UPDATE project_config SET updated_at = ? WHERE updated_at IS NULL OR TRIM(updated_at) = ''",
        ).run(ts);
      }
    }
    if (failStep === "after_project_config") {
      throw new ProjectStateError("Simulated migration interruption after project_config", "MIGRATION_INTERRUPTED");
    }

    if (!tables.has("project_queue")) {
      db.exec(createTableSql("project_queue"));
      actions.push("Created table project_queue");
    } else {
      addMissingColumns(db, "project_queue", actions);
      backfillQueueOwnerAliases(db, actions);
      backfillQueueContextTable(db, tables, actions);
      db.prepare(
        "UPDATE project_queue SET updated_at = ? WHERE updated_at IS NULL OR TRIM(updated_at) = ''",
      ).run(ts);
    }
    if (failStep === "after_project_queue") {
      throw new ProjectStateError("Simulated migration interruption after project_queue", "MIGRATION_INTERRUPTED");
    }

    if (!tables.has("project_decisions")) {
      db.exec(createTableSql("project_decisions"));
      actions.push("Created table project_decisions");
    } else {
      addMissingColumns(db, "project_decisions", actions);
    }

    if (!tables.has("project_locks")) {
      db.exec(createTableSql("project_locks"));
      actions.push("Created table project_locks");
    } else {
      addMissingColumns(db, "project_locks", actions);
    }
    if (failStep === "after_project_locks") {
      throw new ProjectStateError("Simulated migration interruption after project_locks", "MIGRATION_INTERRUPTED");
    }

    if (!tables.has("project_schema_meta")) {
      db.exec(createTableSql("project_schema_meta"));
      actions.push("Created table project_schema_meta");
    } else {
      addMissingColumns(db, "project_schema_meta", actions);
    }

    const existingMeta = db
      .prepare("SELECT version FROM project_schema_meta WHERE version = ?")
      .get(SCHEMA_VERSION);
    if (!existingMeta) {
      db.prepare(
        `INSERT INTO project_schema_meta (version, applied_at, migrated_from, notes)
         VALUES (?, ?, ?, ?)`,
      ).run(
        SCHEMA_VERSION,
        ts,
        migratedFrom,
        actions.length > 0 ? actions.join("; ") : "Verified canonical v2 schema",
      );
      actions.push(`Recorded schema version ${SCHEMA_VERSION} (migrated_from=${migratedFrom})`);
    }

    db.exec("COMMIT;");
  } catch (error) {
    try {
      db.exec("ROLLBACK;");
    } catch {
      /* ignore rollback errors if transaction already aborted */
    }
    throw new ProjectStateError(
      `Schema migration failed and rolled back cleanly: ${error?.message || error}`,
      error?.code || "MIGRATION_FAILED",
      { migratedFrom, actionsAttempted: actions },
    );
  }

  const validation = validateProjectDb(db);
  return {
    ok: true,
    schemaVersion: SCHEMA_VERSION,
    migratedFrom,
    actions,
    validation,
  };
}

// --- JSON fallback backend (for Codex / plain CLI without session SQLite) ---

function emptyJsonState(ts) {
  return {
    schema_version: SCHEMA_VERSION,
    schema_history: [
      {
        version: SCHEMA_VERSION,
        applied_at: ts,
        migrated_from: 0,
        notes: "Initialized canonical v2 JSON state",
      },
    ],
    project_config: {},
    project_queue: [],
    project_decisions: [],
    project_locks: [],
  };
}

function normalizeJsonQueueItem(raw, ts) {
  const item = raw && typeof raw === "object" ? raw : {};
  const owner =
    item.owner_session_id ?? item.worker_session_id ?? item.session_id ?? "";
  return {
    id: String(item.id ?? "").trim(),
    title: String(item.title ?? "").trim(),
    description: String(item.description ?? item.context ?? "").trim(),
    kind: String(item.kind ?? "feature"),
    priority: String(item.priority ?? "P1"),
    target_repo: String(item.target_repo ?? ""),
    predicted_surfaces: Array.isArray(item.predicted_surfaces)
      ? item.predicted_surfaces.map(String)
      : parseJsonArray(item.predicted_surfaces),
    ratchet: item.ratchet ? 1 : 0,
    status: String(item.status ?? "queued"),
    depends_on: Array.isArray(item.depends_on)
      ? item.depends_on.map(String)
      : parseJsonArray(item.depends_on),
    owner_session_id: String(owner ?? ""),
    local_commit: String(item.local_commit ?? ""),
    issue_ref: String(item.issue_ref ?? ""),
    updated_at: String(item.updated_at || ts),
  };
}

export function parseJsonArray(raw) {
  if (Array.isArray(raw)) return raw.map((v) => String(v ?? "").trim()).filter(Boolean);
  const text = String(raw ?? "").trim();
  if (!text || text === "[]") return [];
  try {
    const parsed = JSON.parse(text);
    if (Array.isArray(parsed)) {
      return parsed.map((v) => String(v ?? "").trim()).filter(Boolean);
    }
  } catch {
    /* ignore malformed */
  }
  return [];
}

function writeJsonAtomic(filePath, data, failStep = null) {
  const dir = path.dirname(filePath);
  mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  const serialized = `${JSON.stringify(data, null, 2)}\n`;
  writeFileSync(tmpPath, serialized, "utf8");
  try {
    if (failStep === "before_json_rename") {
      throw new ProjectStateError(
        "Simulated JSON migration interruption before atomic rename",
        "MIGRATION_INTERRUPTED",
      );
    }
    renameSync(tmpPath, filePath);
  } catch (error) {
    try {
      rmSync(tmpPath, { force: true });
    } catch {
      /* ignore */
    }
    throw error;
  }
}

export function validateJsonStateFile(filePath) {
  if (!existsSync(filePath)) {
    return {
      ok: true,
      valid: false,
      schemaVersion: 0,
      expectedVersion: SCHEMA_VERSION,
      missingTables: Object.keys(CANONICAL_COLUMNS),
      missingColumns: {},
      wrongShapes: [],
      legacyTables: [],
      warnings: [],
      counts: {
        project_schema_meta: 0,
        project_config: 0,
        project_queue: 0,
        project_decisions: 0,
        project_locks: 0,
      },
    };
  }
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(filePath, "utf8"));
  } catch (error) {
    throw new ProjectStateError(
      `Invalid JSON in ${filePath}: ${error.message}`,
      "INVALID_JSON_STATE",
    );
  }
  const schemaVersion = Number.isInteger(parsed?.schema_version) ? parsed.schema_version : 1;
  const missingTables = [];
  const wrongShapes = [];
  if (!parsed || typeof parsed !== "object") wrongShapes.push("Root JSON must be an object");
  if (!parsed?.project_config || typeof parsed.project_config !== "object" || Array.isArray(parsed.project_config)) {
    missingTables.push("project_config");
  }
  if (!Array.isArray(parsed?.project_queue)) missingTables.push("project_queue");
  if (!Array.isArray(parsed?.project_decisions)) missingTables.push("project_decisions");
  if (!Array.isArray(parsed?.project_locks)) missingTables.push("project_locks");
  if (!Array.isArray(parsed?.schema_history)) missingTables.push("project_schema_meta");

  const missingColumns = {};
  if (Array.isArray(parsed?.project_queue)) {
    const missingSet = new Set();
    for (const row of parsed.project_queue) {
      for (const col of CANONICAL_COLUMNS.project_queue) {
        if (!Object.hasOwn(row ?? {}, col.name)) missingSet.add(col.name);
      }
    }
    if (missingSet.size > 0) missingColumns.project_queue = [...missingSet];
  }

  const valid =
    schemaVersion === SCHEMA_VERSION &&
    missingTables.length === 0 &&
    Object.keys(missingColumns).length === 0 &&
    wrongShapes.length === 0;

  return {
    ok: true,
    valid,
    schemaVersion,
    expectedVersion: SCHEMA_VERSION,
    missingTables,
    missingColumns,
    wrongShapes,
    legacyTables: [],
    warnings: [],
    counts: {
      project_schema_meta: Array.isArray(parsed?.schema_history) ? parsed.schema_history.length : 0,
      project_config:
        parsed?.project_config && typeof parsed.project_config === "object"
          ? Object.keys(parsed.project_config).length
          : 0,
      project_queue: Array.isArray(parsed?.project_queue) ? parsed.project_queue.length : 0,
      project_decisions: Array.isArray(parsed?.project_decisions) ? parsed.project_decisions.length : 0,
      project_locks: Array.isArray(parsed?.project_locks) ? parsed.project_locks.length : 0,
    },
  };
}

export function migrateJsonStateFile(filePath, options = {}) {
  const ts = nowIso(options.now);
  const actions = [];
  let state;
  let migratedFrom = 0;

  if (!existsSync(filePath)) {
    state = emptyJsonState(ts);
    actions.push("Created canonical v2 project-state.json");
  } else {
    const raw = JSON.parse(readFileSync(filePath, "utf8"));
    if (!raw || typeof raw !== "object") {
      throw new ProjectStateError("project-state.json root must be a JSON object", "INVALID_JSON_STATE");
    }
    migratedFrom = Number.isInteger(raw.schema_version) ? raw.schema_version : 1;
    const config = {};
    if (Array.isArray(raw.project_config)) {
      for (const entry of raw.project_config) {
        if (entry?.key) {
          config[String(entry.key)] = {
            value: stringifyConfigValue(entry.value),
            updated_at: String(entry.updated_at || ts),
          };
        }
      }
      actions.push("Normalized array project_config to keyed map");
    } else if (raw.project_config && typeof raw.project_config === "object") {
      for (const [k, v] of Object.entries(raw.project_config)) {
        if (k === "id" || k === "updated_at") continue;
        if (v && typeof v === "object" && Object.hasOwn(v, "value") && Object.hasOwn(v, "updated_at")) {
          config[k] = { value: stringifyConfigValue(v.value), updated_at: String(v.updated_at || ts) };
        } else {
          config[k] = { value: stringifyConfigValue(v), updated_at: String(raw.project_config.updated_at || ts) };
        }
      }
    }

    const queue = Array.isArray(raw.project_queue)
      ? raw.project_queue.map((item) => normalizeJsonQueueItem(item, ts))
      : [];
    const decisions = Array.isArray(raw.project_decisions) ? raw.project_decisions : [];
    const locks = Array.isArray(raw.project_locks) ? raw.project_locks : [];
    const history = Array.isArray(raw.schema_history) ? [...raw.schema_history] : [];
    if (!history.some((h) => h?.version === SCHEMA_VERSION)) {
      history.push({
        version: SCHEMA_VERSION,
        applied_at: ts,
        migrated_from: migratedFrom,
        notes: "Migrated JSON state to canonical v2 schema",
      });
      actions.push(`Recorded JSON schema version ${SCHEMA_VERSION} (migrated_from=${migratedFrom})`);
    }
    state = {
      ...raw,
      schema_version: SCHEMA_VERSION,
      schema_history: history,
      project_config: config,
      project_queue: queue,
      project_decisions: decisions,
      project_locks: locks,
    };
  }

  writeJsonAtomic(filePath, state, options._failAfterStep ?? null);
  return {
    ok: true,
    schemaVersion: SCHEMA_VERSION,
    migratedFrom,
    actions,
    validation: validateJsonStateFile(filePath),
  };
}

// --- High-level config & queue operations ---

export function getConfigMap(db) {
  const rows = db.prepare("SELECT key, value, updated_at FROM project_config ORDER BY key").all();
  const out = {};
  for (const row of rows) {
    out[String(row.key)] = String(row.value);
  }
  return out;
}

export function setConfigEntries(db, entries, options = {}) {
  const ts = nowIso(options.now);
  for (const [key, val] of Object.entries(entries)) {
    const cleanKey = String(key ?? "").trim();
    if (!cleanKey) throw new ProjectStateError("Config key cannot be empty", "INVALID_CONFIG_KEY");
    const strVal = stringifyConfigValue(val);
    assertNoSecrets(strVal, `project_config.${cleanKey}`);
  }
  db.exec("BEGIN IMMEDIATE;");
  try {
    const stmt = db.prepare(
      `INSERT INTO project_config (key, value, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    );
    for (const [key, val] of Object.entries(entries)) {
      stmt.run(String(key).trim(), stringifyConfigValue(val), ts);
    }
    db.exec("COMMIT;");
  } catch (error) {
    try { db.exec("ROLLBACK;"); } catch { /* ignore */ }
    throw error;
  }
  return getConfigMap(db);
}

export function listQueueItems(db) {
  return db
    .prepare(
      `SELECT id, title, description, kind, priority, target_repo, predicted_surfaces,
              ratchet, status, depends_on, owner_session_id, local_commit, issue_ref, updated_at
       FROM project_queue
       ORDER BY
         CASE priority WHEN 'P0' THEN 0 WHEN 'P1' THEN 1 WHEN 'P2' THEN 2 ELSE 3 END,
         updated_at ASC,
         id ASC`,
    )
    .all()
    .map((row) => ({
      ...row,
      ratchet: Number(row.ratchet ?? 0),
      predicted_surfaces: parseJsonArray(row.predicted_surfaces),
      depends_on: parseJsonArray(row.depends_on),
    }));
}

export function upsertQueueItem(db, item, options = {}) {
  const ts = nowIso(options.now);
  const id = String(item?.id ?? "").trim();
  const title = String(item?.title ?? "").trim();
  if (!id || !title) {
    throw new ProjectStateError("Queue item requires non-empty id and title", "INVALID_QUEUE_ITEM");
  }
  const status = String(item.status ?? "queued").trim();
  if (!VALID_QUEUE_STATUSES.includes(status)) {
    throw new ProjectStateError(
      `Invalid queue status "${status}" (valid: ${VALID_QUEUE_STATUSES.join(", ")})`,
      "INVALID_QUEUE_STATUS",
    );
  }
  const description = String(item.description ?? "");
  assertNoSecrets(title, `project_queue.${id}.title`);
  assertNoSecrets(description, `project_queue.${id}.description`);

  const surfaces = JSON.stringify(parseJsonArray(item.predicted_surfaces));
  const deps = JSON.stringify(parseJsonArray(item.depends_on));
  db.prepare(
    `INSERT INTO project_queue (
       id, title, description, kind, priority, target_repo, predicted_surfaces,
       ratchet, status, depends_on, owner_session_id, local_commit, issue_ref, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       title = excluded.title,
       description = excluded.description,
       kind = excluded.kind,
       priority = excluded.priority,
       target_repo = excluded.target_repo,
       predicted_surfaces = excluded.predicted_surfaces,
       ratchet = excluded.ratchet,
       status = excluded.status,
       depends_on = excluded.depends_on,
       owner_session_id = excluded.owner_session_id,
       local_commit = excluded.local_commit,
       issue_ref = excluded.issue_ref,
       updated_at = excluded.updated_at`,
  ).run(
    id,
    title,
    description,
    String(item.kind ?? "feature"),
    String(item.priority ?? "P1"),
    String(item.target_repo ?? ""),
    surfaces,
    item.ratchet ? 1 : 0,
    status,
    deps,
    String(item.owner_session_id ?? ""),
    String(item.local_commit ?? ""),
    String(item.issue_ref ?? ""),
    String(item.updated_at || ts),
  );
  return listQueueItems(db).find((r) => r.id === id);
}

// --- Decision ledger & single-owner question deduplication ---

const PASSIVE_FALLBACK_DEFAULTS = new Set([
  "skip",
  "skip for now",
  "defer",
  "later",
  "ignore",
  "none",
  "n/a",
  "na",
  "pass",
  "no preference",
  "continue anyway",
  "proceed anyway",
  "proceed without",
  "leave as is",
  "do nothing",
]);

export function normalizeScopeKey(raw) {
  return String(raw ?? "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, "-")
    .replace(/[^a-z0-9._:/-]/g, "");
}

function normalizeRepo(raw) {
  return String(raw ?? "").trim().toLowerCase();
}

function validateApprovalScope(raw) {
  const scope = String(raw ?? "task").trim().toLowerCase();
  if (!VALID_APPROVAL_SCOPES.includes(scope)) {
    throw new ProjectStateError(
      `Invalid approval_scope "${scope}" (valid: ${VALID_APPROVAL_SCOPES.join(", ")})`,
      "INVALID_APPROVAL_SCOPE",
    );
  }
  return scope;
}

function isDecisionExpired(row, nowStr) {
  const exp = String(row?.expires_at ?? "").trim();
  if (!exp) return false;
  const expMs = Date.parse(exp);
  const nowMs = Date.parse(nowStr);
  if (!Number.isFinite(expMs) || !Number.isFinite(nowMs)) return false;
  return expMs <= nowMs;
}

function parseConstraints(raw) {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) return raw;
  const text = String(raw ?? "").trim();
  if (!text || text === "{}") return {};
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function constraintsMatch(storedRaw, requiredRaw) {
  const stored = parseConstraints(storedRaw);
  const required = parseConstraints(requiredRaw);
  for (const [k, v] of Object.entries(required)) {
    if (!Object.hasOwn(stored, k) || JSON.stringify(stored[k]) !== JSON.stringify(v)) {
      return false;
    }
  }
  return true;
}

function matchesDecisionScope(row, query) {
  if (normalizeScopeKey(row.scope_key) !== normalizeScopeKey(query.scope_key)) return false;
  // Exact approval_scope match prevents silently expanding narrow approval to release/destructive scopes.
  if (String(row.approval_scope || "task").toLowerCase() !== String(query.approval_scope || "task").toLowerCase()) {
    return false;
  }
  const rowRepo = normalizeRepo(row.target_repo);
  const queryRepo = normalizeRepo(query.target_repo);
  if (row.approval_scope === "project") {
    if (rowRepo && queryRepo && rowRepo !== queryRepo) return false;
  } else if (rowRepo !== queryRepo) {
    return false;
  }
  if (row.approval_scope === "task") {
    const rowItem = String(row.queue_item_id ?? "").trim();
    const queryItem = String(query.queue_item_id ?? "").trim();
    if (rowItem && queryItem && rowItem !== queryItem) return false;
  }
  if (!constraintsMatch(row.constraints_json, query.constraints)) return false;
  return true;
}

function extractLiveAwaitingInputs(sessions) {
  const out = [];
  for (const sess of Array.isArray(sessions) ? sessions : []) {
    if (!sess || typeof sess !== "object") continue;
    const sessionId = String(sess.id ?? sess.session_id ?? "").trim();
    const awaiting = sess.awaiting_input ?? sess.awaitingInput ?? null;
    if (awaiting && typeof awaiting === "object") {
      const requestId = String(awaiting.request_id ?? awaiting.requestId ?? "").trim();
      const prompt = String(awaiting.prompt ?? awaiting.question ?? awaiting.message ?? "").trim();
      out.push({ sessionId, requestId, prompt, target_repo: String(sess.repository ?? sess.target_repo ?? "").trim() });
    }
    if (Array.isArray(sess.awaiting_inputs)) {
      for (const item of sess.awaiting_inputs) {
        if (!item || typeof item !== "object") continue;
        const requestId = String(item.request_id ?? item.requestId ?? "").trim();
        const prompt = String(item.prompt ?? item.question ?? item.message ?? "").trim();
        out.push({ sessionId, requestId, prompt, target_repo: String(sess.repository ?? sess.target_repo ?? "").trim() });
      }
    }
  }
  return out;
}

export function listDecisions(db, { status = null } = {}) {
  const rows = status
    ? db
        .prepare("SELECT * FROM project_decisions WHERE status = ? ORDER BY updated_at DESC, id ASC")
        .all(String(status))
    : db
        .prepare("SELECT * FROM project_decisions ORDER BY updated_at DESC, id ASC")
        .all();
  return rows.map((row) => ({ ...row, constraints: parseConstraints(row.constraints_json) }));
}

export function checkDecisionBeforeAsking(db, query, options = {}) {
  const ts = nowIso(options.now);
  const scopeKey = normalizeScopeKey(query?.scope_key);
  if (!scopeKey) {
    throw new ProjectStateError("decision-check requires non-empty scope_key", "INVALID_SCOPE_KEY");
  }
  const approvalScope = validateApprovalScope(query?.approval_scope ?? "task");
  const normalizedQuery = {
    queue_item_id: String(query?.queue_item_id ?? "").trim(),
    target_repo: String(query?.target_repo ?? "").trim(),
    scope_key: scopeKey,
    approval_scope: approvalScope,
    config_key: String(query?.config_key ?? "").trim(),
    constraints: parseConstraints(query?.constraints ?? query?.constraints_json),
  };

  // Step 1: Existing project_config
  if (normalizedQuery.config_key) {
    const cfg = getConfigMap(db);
    if (Object.hasOwn(cfg, normalizedQuery.config_key) && cfg[normalizedQuery.config_key] !== "") {
      return {
        ok: true,
        outcome: "reuse_config",
        checkedSteps: ["project_config"],
        configKey: normalizedQuery.config_key,
        value: cfg[normalizedQuery.config_key],
      };
    }
  }

  // Step 2: Previously confirmed in-scope decisions (non-expired, non-revoked, exact approval_scope)
  const resolvedRows = listDecisions(db, { status: "resolved" });
  const expiredMatches = [];
  for (const row of resolvedRows) {
    if (!matchesDecisionScope(row, normalizedQuery)) continue;
    if (isDecisionExpired(row, ts)) {
      expiredMatches.push(row.id);
      continue;
    }
    return {
      ok: true,
      outcome: "reuse_confirmed",
      checkedSteps: ["project_config", "project_decisions:resolved"],
      decision: row,
    };
  }

  // Step 3: Existing pending questions (plus live session awaiting_input reconciliation)
  const liveInputs = extractLiveAwaitingInputs(options.sessions);
  const hasLiveSnapshot = Array.isArray(options.sessions);
  const pendingRows = listDecisions(db, { status: "pending" });
  const stalePendingIds = [];

  for (const row of pendingRows) {
    if (!matchesDecisionScope(row, normalizedQuery)) continue;
    if (hasLiveSnapshot && row.request_id) {
      const stillLive = liveInputs.some(
        (inp) =>
          inp.requestId === row.request_id &&
          (!row.requesting_session_id || !inp.sessionId || inp.sessionId === row.requesting_session_id),
      );
      if (!stillLive) {
        stalePendingIds.push(row.id);
        continue;
      }
    }
    return {
      ok: true,
      outcome: "reuse_pending",
      checkedSteps: ["project_config", "project_decisions:resolved", "project_decisions:pending"],
      decision: row,
      owner_session_id: row.owner_session_id,
      request_id: row.request_id,
    };
  }

  return {
    ok: true,
    outcome: "ask_required",
    checkedSteps: [
      "project_config",
      "project_decisions:resolved",
      "project_decisions:pending",
    ],
    remainingChecksBeforeAsk: ["session_history_or_project_memory", "repo_instructions_and_docs"],
    expiredMatches,
    stalePendingIds,
  };
}

export function claimPendingDecision(db, input, options = {}) {
  const ts = nowIso(options.now);
  const scopeKey = normalizeScopeKey(input?.scope_key);
  const question = String(input?.question ?? "").trim();
  if (!scopeKey || !question) {
    throw new ProjectStateError(
      "decision-claim requires non-empty scope_key and question",
      "INVALID_DECISION_INPUT",
    );
  }
  const approvalScope = validateApprovalScope(input?.approval_scope ?? "task");
  const constraintsObj = parseConstraints(input?.constraints ?? input?.constraints_json);
  const constraintsJson = JSON.stringify(constraintsObj);
  assertNoSecrets(question, "project_decisions.question");
  assertNoSecrets(constraintsJson, "project_decisions.constraints_json");

  db.exec("BEGIN IMMEDIATE;");
  try {
    const check = checkDecisionBeforeAsking(
      db,
      {
        queue_item_id: input.queue_item_id,
        target_repo: input.target_repo,
        scope_key: scopeKey,
        approval_scope: approvalScope,
        config_key: input.config_key,
        constraints: constraintsObj,
      },
      options,
    );

    if (check.outcome === "reuse_config") {
      db.exec("COMMIT;");
      return { ok: true, claimed: false, outcome: "already_configured", configKey: check.configKey, value: check.value };
    }
    if (check.outcome === "reuse_confirmed") {
      db.exec("COMMIT;");
      return { ok: true, claimed: false, outcome: "already_resolved", decision: check.decision };
    }
    if (check.outcome === "reuse_pending") {
      db.exec("COMMIT;");
      return {
        ok: true,
        claimed: false,
        duplicate: true,
        outcome: "duplicate_pending",
        owner_session_id: check.owner_session_id,
        request_id: check.request_id,
        decision: check.decision,
      };
    }

    // Retire stale pending rows confirmed withdrawn by live snapshot
    for (const staleId of check.stalePendingIds ?? []) {
      db.prepare(
        "UPDATE project_decisions SET status = 'revoked', rationale = 'Stale pending request withdrawn or replaced', updated_at = ? WHERE id = ?",
      ).run(ts, staleId);
    }

    const id = String(input.id ?? "").trim() || `D-${randomUUID().slice(0, 8)}`;
    const requestingSession = String(input.requesting_session_id ?? "").trim();
    const ownerSession = String(input.owner_session_id ?? "").trim() || requestingSession || "coordinator";
    const requestId = String(input.request_id ?? "").trim();

    db.prepare(
      `INSERT INTO project_decisions (
         id, queue_item_id, target_repo, scope_key, approval_scope,
         owner_session_id, requesting_session_id, request_id, question,
         decision, rationale, constraints_json, expires_at, source,
         status, superseded_by, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '', '', ?, ?, ?, 'pending', '', ?, ?)`,
    ).run(
      id,
      String(input.queue_item_id ?? "").trim(),
      String(input.target_repo ?? "").trim(),
      scopeKey,
      approvalScope,
      ownerSession,
      requestingSession,
      requestId,
      question,
      constraintsJson,
      String(input.expires_at ?? "").trim(),
      String(input.source ?? "ask_user").trim(),
      ts,
      ts,
    );

    const created = db.prepare("SELECT * FROM project_decisions WHERE id = ?").get(id);
    db.exec("COMMIT;");
    return {
      ok: true,
      claimed: true,
      duplicate: false,
      outcome: "claimed",
      decision: { ...created, constraints: parseConstraints(created.constraints_json) },
    };
  } catch (error) {
    try { db.exec("ROLLBACK;"); } catch { /* ignore */ }
    throw error;
  }
}

export function resolveDecision(db, input, options = {}) {
  const ts = nowIso(options.now);
  const id = String(input?.id ?? "").trim();
  const decisionText = String(input?.decision ?? "").trim();
  if (!id || !decisionText) {
    throw new ProjectStateError("decision-resolve requires id and decision", "INVALID_DECISION_INPUT");
  }
  const rationale = String(input?.rationale ?? "").trim();
  assertNoSecrets(decisionText, "project_decisions.decision");
  assertNoSecrets(rationale, "project_decisions.rationale");

  db.exec("BEGIN IMMEDIATE;");
  try {
    const existing = db.prepare("SELECT * FROM project_decisions WHERE id = ?").get(id);
    if (!existing) {
      throw new ProjectStateError(`Decision "${id}" not found`, "DECISION_NOT_FOUND");
    }
    if (existing.status !== "pending") {
      throw new ProjectStateError(
        `Decision "${id}" cannot be resolved from status "${existing.status}"`,
        "DECISION_NOT_PENDING",
      );
    }
    const expectedReq = String(input?.expected_request_id ?? "").trim();
    if (expectedReq && existing.request_id && existing.request_id !== expectedReq) {
      throw new ProjectStateError(
        `Stale request_id mismatch for decision "${id}" (expected "${existing.request_id}", got "${expectedReq}")`,
        "STALE_REQUEST_ID",
      );
    }

    const constraintsJson =
      input.constraints !== undefined || input.constraints_json !== undefined
        ? JSON.stringify(parseConstraints(input.constraints ?? input.constraints_json))
        : existing.constraints_json;
    assertNoSecrets(constraintsJson, "project_decisions.constraints_json");
    const expiresAt =
      input.expires_at !== undefined ? String(input.expires_at ?? "").trim() : existing.expires_at;
    const source = input.source ? String(input.source).trim() : existing.source;

    db.prepare(
      `UPDATE project_decisions
       SET decision = ?, rationale = ?, constraints_json = ?, expires_at = ?,
           source = ?, status = 'resolved', updated_at = ?
       WHERE id = ?`,
    ).run(decisionText, rationale, constraintsJson, expiresAt, source, ts, id);

    const updated = db.prepare("SELECT * FROM project_decisions WHERE id = ?").get(id);
    db.exec("COMMIT;");
    return { ok: true, decision: { ...updated, constraints: parseConstraints(updated.constraints_json) } };
  } catch (error) {
    try { db.exec("ROLLBACK;"); } catch { /* ignore */ }
    throw error;
  }
}

export function supersedeDecision(db, { id, superseded_by, rationale = "" }, options = {}) {
  const ts = nowIso(options.now);
  const cleanId = String(id ?? "").trim();
  const replacementId = String(superseded_by ?? "").trim();
  if (!cleanId || !replacementId) {
    throw new ProjectStateError(
      "decision-supersede requires id and superseded_by",
      "INVALID_DECISION_INPUT",
    );
  }
  assertNoSecrets(rationale, "project_decisions.rationale");
  const res = db
    .prepare(
      `UPDATE project_decisions
       SET status = 'superseded', superseded_by = ?,
           rationale = CASE WHEN ? != '' THEN ? ELSE rationale END,
           updated_at = ?
       WHERE id = ?`,
    )
    .run(replacementId, rationale, rationale, ts, cleanId);
  if (Number(res?.changes ?? 0) === 0) {
    throw new ProjectStateError(`Decision "${cleanId}" not found`, "DECISION_NOT_FOUND");
  }
  const updated = db.prepare("SELECT * FROM project_decisions WHERE id = ?").get(cleanId);
  return { ok: true, decision: { ...updated, constraints: parseConstraints(updated.constraints_json) } };
}

export function revokeDecision(db, { id, rationale = "" }, options = {}) {
  const ts = nowIso(options.now);
  const cleanId = String(id ?? "").trim();
  if (!cleanId) {
    throw new ProjectStateError("decision-revoke requires id", "INVALID_DECISION_INPUT");
  }
  assertNoSecrets(rationale, "project_decisions.rationale");
  const res = db
    .prepare(
      `UPDATE project_decisions
       SET status = 'revoked',
           rationale = CASE WHEN ? != '' THEN ? ELSE rationale END,
           updated_at = ?
       WHERE id = ?`,
    )
    .run(rationale, rationale, ts, cleanId);
  if (Number(res?.changes ?? 0) === 0) {
    throw new ProjectStateError(`Decision "${cleanId}" not found`, "DECISION_NOT_FOUND");
  }
  const updated = db.prepare("SELECT * FROM project_decisions WHERE id = ?").get(cleanId);
  return { ok: true, decision: { ...updated, constraints: parseConstraints(updated.constraints_json) } };
}

export function validateAskUserSchema(payload) {
  const issues = [];
  if (!payload || typeof payload !== "object") {
    return { ok: true, valid: false, issues: ["ask_user payload must be an object"] };
  }
  if (typeof payload.message === "string") {
    try {
      assertNoSecrets(payload.message, "ask_user.message");
    } catch (error) {
      issues.push(error.message);
    }
  }
  const props = payload.requestedSchema?.properties;
  if (!props || typeof props !== "object" || Object.keys(props).length === 0) {
    issues.push("requestedSchema.properties must define at least one field");
    return { ok: true, valid: false, issues };
  }

  for (const [fieldKey, field] of Object.entries(props)) {
    if (!field || typeof field !== "object") {
      issues.push(`Field "${fieldKey}" must be a JSON Schema object`);
      continue;
    }
    const title = String(field.title ?? "").trim();
    const description = String(field.description ?? "").trim();
    if (!title) {
      issues.push(`Field "${fieldKey}" is missing title`);
    } else if (!title.includes(":") || title.split(":")[0].trim().length < 2 || title.split(":").slice(1).join(":").trim().length < 4) {
      issues.push(
        `Field "${fieldKey}" title "${title}" must include provenance context (<repo/task/session>: <specific decision>)`,
      );
    }
    if (description.length < 15) {
      issues.push(
        `Field "${fieldKey}" description must be self-contained and explain decision, blocker, and impact (min 15 chars)`,
      );
    }
    const hasChoices =
      Array.isArray(field.enum) ||
      Array.isArray(field.oneOf) ||
      Array.isArray(field.anyOf) ||
      Boolean(field.items?.enum || field.items?.anyOf || field.items?.oneOf);
    if (!hasChoices && field.type === "string" && field.default !== undefined) {
      const normalizedDefault = String(field.default ?? "").trim().toLowerCase();
      if (PASSIVE_FALLBACK_DEFAULTS.has(normalizedDefault)) {
        issues.push(
          `Field "${fieldKey}" uses passive fallback default "${field.default}" on a freeform text field (UI labels default as Recommended)`,
        );
      }
    }
    try {
      assertNoSecrets(field, `ask_user.properties.${fieldKey}`);
    } catch (error) {
      issues.push(error.message);
    }
  }

  return { ok: true, valid: issues.length === 0, issues };
}

// --- CLI ---

function parseArgs(argv) {
  const command = argv[0] || "help";
  const flags = {};
  for (let i = 1; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith("--")) continue;
    const eq = token.indexOf("=");
    if (eq > 0) {
      flags[token.slice(2, eq)] = token.slice(eq + 1);
    } else {
      const key = token.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith("--")) {
        flags[key] = next;
        i += 1;
      } else {
        flags[key] = true;
      }
    }
  }
  return { command, flags };
}

function withDb(dbPath, fn, { readOnly = false } = {}) {
  if (!dbPath) throw new ProjectStateError("Missing --db <path> or --json <path>", "MISSING_STORE_PATH");
  if (!readOnly) mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
  const db = new DatabaseSync(dbPath, { readOnly });
  try {
    if (readOnly) db.exec("PRAGMA query_only = ON;");
    return fn(db);
  } finally {
    try { db.close(); } catch { /* ignore */ }
  }
}

export function runCli(argv = process.argv.slice(2)) {
  const { command, flags } = parseArgs(argv);
  if (command === "help" || flags.help) {
    return {
      ok: true,
      commands: [
        "validate",
        "migrate",
        "config-get",
        "config-set",
        "queue-list",
        "queue-upsert",
        "decision-list",
        "decision-check",
        "decision-claim",
        "decision-resolve",
        "decision-supersede",
        "decision-revoke",
        "validate-ask-user",
      ],
      usage: "node project-state.mjs <command> (--db <session.db> | --json <project-state.json>) [options]",
    };
  }

  if (command === "validate-ask-user") {
    const rawPayload = flags.payload
      ? String(flags.payload)
      : flags.file
        ? readFileSync(path.resolve(String(flags.file)), "utf8")
        : "";
    if (!rawPayload) {
      throw new ProjectStateError("validate-ask-user requires --payload '<json>' or --file <path>", "MISSING_ARGUMENT");
    }
    return validateAskUserSchema(JSON.parse(rawPayload));
  }

  if (flags.json) {
    const jsonPath = path.resolve(String(flags.json));
    if (command === "validate") return validateJsonStateFile(jsonPath);
    if (command === "migrate") return migrateJsonStateFile(jsonPath);
    if (command === "config-get") {
      const data = JSON.parse(readFileSync(jsonPath, "utf8"));
      const out = {};
      for (const [k, v] of Object.entries(data.project_config ?? {})) {
        out[k] = typeof v === "object" && v !== null && Object.hasOwn(v, "value") ? v.value : v;
      }
      return { ok: true, config: out };
    }
    if (command === "queue-list") {
      const data = JSON.parse(readFileSync(jsonPath, "utf8"));
      return { ok: true, items: Array.isArray(data.project_queue) ? data.project_queue : [] };
    }
    if (command === "decision-list") {
      const data = JSON.parse(readFileSync(jsonPath, "utf8"));
      return { ok: true, decisions: Array.isArray(data.project_decisions) ? data.project_decisions : [] };
    }
    throw new ProjectStateError(`Unsupported JSON CLI command: ${command}`, "UNSUPPORTED_COMMAND");
  }

  const dbPath = flags.db ? path.resolve(String(flags.db)) : "";
  if (command === "validate") {
    return withDb(dbPath, (db) => validateProjectDb(db), { readOnly: true });
  }
  if (command === "migrate") {
    return withDb(dbPath, (db) => migrateProjectDb(db));
  }
  if (command === "config-get") {
    return withDb(dbPath, (db) => ({ ok: true, config: getConfigMap(db) }), { readOnly: true });
  }
  if (command === "config-set") {
    if (!flags.key) throw new ProjectStateError("config-set requires --key and --value", "MISSING_ARGUMENT");
    return withDb(dbPath, (db) => {
      migrateProjectDb(db);
      return { ok: true, config: setConfigEntries(db, { [flags.key]: flags.value ?? "" }) };
    });
  }
  if (command === "queue-list") {
    return withDb(dbPath, (db) => ({ ok: true, items: listQueueItems(db) }), { readOnly: true });
  }
  if (command === "queue-upsert") {
    if (!flags.item) throw new ProjectStateError("queue-upsert requires --item '<json>'", "MISSING_ARGUMENT");
    const parsed = JSON.parse(String(flags.item));
    return withDb(dbPath, (db) => {
      migrateProjectDb(db);
      return { ok: true, item: upsertQueueItem(db, parsed) };
    });
  }
  if (command === "decision-list") {
    return withDb(
      dbPath,
      (db) => ({ ok: true, decisions: listDecisions(db, { status: flags.status || null }) }),
      { readOnly: true },
    );
  }
  if (command === "decision-check") {
    if (!flags.input) throw new ProjectStateError("decision-check requires --input '<json>'", "MISSING_ARGUMENT");
    const parsed = JSON.parse(String(flags.input));
    const sessions = flags["sessions-file"]
      ? JSON.parse(readFileSync(path.resolve(String(flags["sessions-file"])), "utf8"))
      : undefined;
    return withDb(
      dbPath,
      (db) => checkDecisionBeforeAsking(db, parsed, { sessions }),
      { readOnly: true },
    );
  }
  if (command === "decision-claim") {
    if (!flags.input) throw new ProjectStateError("decision-claim requires --input '<json>'", "MISSING_ARGUMENT");
    const parsed = JSON.parse(String(flags.input));
    const sessions = flags["sessions-file"]
      ? JSON.parse(readFileSync(path.resolve(String(flags["sessions-file"])), "utf8"))
      : undefined;
    return withDb(dbPath, (db) => {
      migrateProjectDb(db);
      return claimPendingDecision(db, parsed, { sessions });
    });
  }
  if (command === "decision-resolve") {
    if (!flags.input) throw new ProjectStateError("decision-resolve requires --input '<json>'", "MISSING_ARGUMENT");
    const parsed = JSON.parse(String(flags.input));
    return withDb(dbPath, (db) => {
      migrateProjectDb(db);
      return resolveDecision(db, parsed);
    });
  }
  if (command === "decision-supersede") {
    if (!flags.input) throw new ProjectStateError("decision-supersede requires --input '<json>'", "MISSING_ARGUMENT");
    const parsed = JSON.parse(String(flags.input));
    return withDb(dbPath, (db) => {
      migrateProjectDb(db);
      return supersedeDecision(db, parsed);
    });
  }
  if (command === "decision-revoke") {
    if (!flags.input) throw new ProjectStateError("decision-revoke requires --input '<json>'", "MISSING_ARGUMENT");
    const parsed = JSON.parse(String(flags.input));
    return withDb(dbPath, (db) => {
      migrateProjectDb(db);
      return revokeDecision(db, parsed);
    });
  }
  throw new ProjectStateError(`Unknown command: ${command}`, "UNKNOWN_COMMAND");
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const result = runCli(process.argv.slice(2));
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } catch (error) {
    const payload = {
      ok: false,
      code: error?.code || "PROJECT_STATE_ERROR",
      error: String(error?.message || error),
      details: error?.details ?? null,
    };
    process.stderr.write(`${JSON.stringify(payload, null, 2)}\n`);
    process.exitCode = 1;
  }
}

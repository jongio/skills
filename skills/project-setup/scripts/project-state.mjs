#!/usr/bin/env node
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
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
      commands: ["validate", "migrate", "config-get", "config-set", "queue-list", "queue-upsert"],
      usage: "node project-state.mjs <command> (--db <session.db> | --json <project-state.json>) [options]",
    };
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

#!/usr/bin/env node
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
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
    re: /(?:["']?(?:password|passwd|api[_-]?key|client[_-]?secret|access[_-]?token|signing[_-]?key|private[_-]?key|auth[_-]?token|bearer[_-]?token)["']?\s*[:=]\s*["']?[^\s"',;}{]{6,})/i,
  },
]);

const SENSITIVE_KEY_RE =
  /(?:^|[._-])(password|passwd|secret|api[_-]?key|access[_-]?token|client[_-]?secret|private[_-]?key|signing[_-]?key|bearer[_-]?token|auth[_-]?token|credentials?)(?:$|[._-])/i;

export class ProjectStateError extends Error {
  constructor(message, code = "PROJECT_STATE_ERROR", details = null) {
    super(message);
    this.name = "ProjectStateError";
    this.code = code;
    this.details = details;
  }
}

function inspectSecretsRecursive(value, fieldName) {
  const leafKey = String(fieldName ?? "").split(".").pop() ?? "";
  if (SENSITIVE_KEY_RE.test(leafKey)) {
    const hasNonEmpty =
      typeof value === "string"
        ? value.trim().length > 0
        : value !== null && value !== undefined && JSON.stringify(value) !== "{}" && JSON.stringify(value) !== "[]";
    if (hasNonEmpty) {
      throw new ProjectStateError(
        `Refused to persist sensitive credential key "${leafKey}" in ${fieldName}`,
        "SECRET_REJECTED",
        { fieldName, kind: "Sensitive credential key" },
      );
    }
  }
  if (typeof value === "string") {
    for (const { label, re } of SECRET_PATTERNS) {
      if (re.test(value)) {
        throw new ProjectStateError(
          `Refused to persist potential secret (${label}) in ${fieldName}`,
          "SECRET_REJECTED",
          { fieldName, kind: label },
        );
      }
    }
    const trimmed = value.trim();
    if ((trimmed.startsWith("{") && trimmed.endsWith("}")) || (trimmed.startsWith("[") && trimmed.endsWith("]"))) {
      let parsed = null;
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        parsed = null;
      }
      if (parsed && typeof parsed === "object") inspectSecretsRecursive(parsed, fieldName);
    }
    return;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      inspectSecretsRecursive(value[i], `${fieldName}[${i}]`);
    }
    return;
  }
  if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      inspectSecretsRecursive(v, `${fieldName}.${k}`);
    }
  }
}

export function assertNoSecrets(value, fieldName = "value") {
  inspectSecretsRecursive(value, fieldName);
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
    const tableCols = getTableColumns(db, tableName);
    const existing = new Set(tableCols.map((col) => col.name));
    if (tableName === "project_config" && (!existing.has("key") || !existing.has("value"))) {
      wrongShapes.push(
        `project_config uses wide-column legacy layout (columns: ${[...existing].join(", ")}) instead of canonical (key, value, updated_at)`,
      );
      continue;
    }
    const pkCol = expectedCols.find((c) => /\bPRIMARY\s+KEY\b/i.test(c.ddl));
    if (pkCol) {
      const pkCols = tableCols.filter((c) => c.pk > 0);
      const actualPk = tableCols.find((c) => c.name === pkCol.name);
      if (actualPk && (pkCols.length !== 1 || actualPk.pk !== 1)) {
        wrongShapes.push(
          `${tableName}.${pkCol.name} must be a single-column PRIMARY KEY required for canonical ON CONFLICT upserts`,
        );
      }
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
      const addedQueueCols = addMissingColumns(db, "project_queue", actions);
      // Run legacy backfills only on initial upgrade (< v2) or when adding the canonical column,
      // so verified v2 state stays authoritative after intentional clears.
      if (migratedFrom < SCHEMA_VERSION || addedQueueCols.includes("owner_session_id")) {
        backfillQueueOwnerAliases(db, actions);
      }
      if (migratedFrom < SCHEMA_VERSION || addedQueueCols.includes("description")) {
        backfillQueueContextTable(db, tables, actions);
      }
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

    const validation = validateProjectDb(db);
    if (!validation.valid) {
      throw new ProjectStateError(
        `Migrated schema failed v${SCHEMA_VERSION} validation: ${[
          ...validation.wrongShapes,
          ...validation.missingTables.map((t) => `missing table ${t}`),
          ...Object.entries(validation.missingColumns).map(([t, c]) => `${t} missing ${c.join(",")}`),
        ].join("; ")}`,
        "MIGRATION_VALIDATION_FAILED",
        validation,
      );
    }

    db.exec("COMMIT;");
    return {
      ok: true,
      schemaVersion: SCHEMA_VERSION,
      migratedFrom,
      actions,
      validation,
    };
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
  const depCheck = parseJsonArrayStrict(item.depends_on);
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
    depends_on: depCheck.ok ? depCheck.value : String(item.depends_on ?? ""),
    depends_on_malformed: !depCheck.ok,
    owner_session_id: String(owner ?? ""),
    local_commit: String(item.local_commit ?? ""),
    issue_ref: String(item.issue_ref ?? ""),
    updated_at: String(item.updated_at || ts),
  };
}

export function parseJsonArrayStrict(raw) {
  if (Array.isArray(raw)) {
    return { ok: true, value: raw.map((v) => String(v ?? "").trim()).filter(Boolean) };
  }
  const text = String(raw ?? "").trim();
  if (!text || text === "[]") return { ok: true, value: [] };
  try {
    const parsed = JSON.parse(text);
    if (Array.isArray(parsed)) {
      return { ok: true, value: parsed.map((v) => String(v ?? "").trim()).filter(Boolean) };
    }
  } catch {
    /* malformed */
  }
  return { ok: false, value: [] };
}

export function parseJsonArray(raw) {
  return parseJsonArrayStrict(raw).value;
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

function validateJsonStateObject(parsed) {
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
    const seenIds = new Set();
    for (const row of parsed.project_queue) {
      const qid = String(row?.id ?? "").trim();
      if (!qid) {
        wrongShapes.push("project_queue contains an item with an empty identifier");
      } else {
        if (seenIds.has(qid)) wrongShapes.push(`project_queue contains duplicate identifier "${qid}"`);
        seenIds.add(qid);
      }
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
  return validateJsonStateObject(parsed);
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

  const candidateValidation = validateJsonStateObject(state);
  if (!candidateValidation.valid) {
    throw new ProjectStateError(
      `Migrated JSON state failed v${SCHEMA_VERSION} validation: ${[
        ...candidateValidation.wrongShapes,
        ...candidateValidation.missingTables.map((t) => `missing ${t}`),
      ].join("; ")}`,
      "MIGRATION_VALIDATION_FAILED",
      candidateValidation,
    );
  }

  writeJsonAtomic(filePath, state, options._failAfterStep ?? null);
  return {
    ok: true,
    schemaVersion: SCHEMA_VERSION,
    migratedFrom,
    actions,
    validation: candidateValidation,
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
    .map((row) => {
      const depParsed = parseJsonArrayStrict(row.depends_on);
      return {
        ...row,
        ratchet: Number(row.ratchet ?? 0),
        predicted_surfaces: parseJsonArray(row.predicted_surfaces),
        depends_on: depParsed.value,
        depends_on_raw: depParsed.ok ? undefined : String(row.depends_on ?? ""),
        depends_on_malformed: !depParsed.ok,
      };
    });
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
  const depCheck = parseJsonArrayStrict(item.depends_on);
  if (!depCheck.ok) {
    throw new ProjectStateError(
      `Queue item "${id}" has malformed depends_on (must be a JSON array of IDs)`,
      "INVALID_DEPENDS_ON",
    );
  }
  const deps = JSON.stringify(depCheck.value);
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
  // Fail closed: an unparseable expires_at never grants reuse.
  if (!Number.isFinite(expMs) || !Number.isFinite(nowMs)) return true;
  return expMs <= nowMs;
}

function validateExpiresAt(raw) {
  const exp = String(raw ?? "").trim();
  if (!exp) return "";
  if (!Number.isFinite(Date.parse(exp))) {
    throw new ProjectStateError(
      `Invalid ISO-8601 expires_at timestamp "${exp}"`,
      "INVALID_EXPIRES_AT",
    );
  }
  return exp;
}

function parseConstraintsStrict(raw, { failClosed = false } = {}) {
  if (raw === undefined || raw === null || raw === "") return { ok: true, value: {} };
  if (typeof raw === "object" && !Array.isArray(raw)) return { ok: true, value: raw };
  const text = String(raw).trim();
  if (!text || text === "{}") return { ok: true, value: {} };
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return { ok: true, value: parsed };
    }
  } catch {
    /* handled below */
  }
  if (failClosed) return { ok: false, value: null };
  throw new ProjectStateError("constraints_json must be a valid JSON object", "INVALID_CONSTRAINTS");
}

function parseConstraints(raw) {
  const res = parseConstraintsStrict(raw, { failClosed: true });
  return res.ok ? res.value : {};
}

function canonicalizeValue(value) {
  if (Array.isArray(value)) return value.map(canonicalizeValue);
  if (value && typeof value === "object") {
    const sorted = Object.create(null);
    for (const key of Object.keys(value).sort()) {
      Object.defineProperty(sorted, key, {
        value: canonicalizeValue(value[key]),
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    return sorted;
  }
  return value;
}

function canonicalConstraintsString(raw) {
  const parsed = parseConstraintsStrict(raw, { failClosed: true });
  if (!parsed.ok) return null;
  return JSON.stringify(canonicalizeValue(parsed.value));
}

function constraintsMatch(storedRaw, requiredRaw) {
  const storedKey = canonicalConstraintsString(storedRaw);
  const requiredKey = canonicalConstraintsString(requiredRaw);
  if (storedKey === null || requiredKey === null) return false;
  return storedKey === requiredKey;
}

function matchesDecisionScope(row, query) {
  if (normalizeScopeKey(row.scope_key) !== normalizeScopeKey(query.scope_key)) return false;
  // Exact approval_scope match prevents silently expanding narrow approval to release/destructive scopes.
  const scope = String(row.approval_scope || "task").toLowerCase();
  if (scope !== String(query.approval_scope || "task").toLowerCase()) {
    return false;
  }
  const rowRepo = normalizeRepo(row.target_repo);
  const queryRepo = normalizeRepo(query.target_repo);
  if (scope === "project") {
    // Only an empty stored target_repo acts as a project-wide wildcard;
    // omitting query target_repo must never bypass a stored repo restriction.
    if (rowRepo && rowRepo !== queryRepo) return false;
  } else if (rowRepo !== queryRepo) {
    return false;
  }
  if (scope === "task") {
    const rowItem = String(row.queue_item_id ?? "").trim();
    const queryItem = String(query.queue_item_id ?? "").trim();
    // Task-scoped approvals require exact non-empty task identity on both sides.
    if (!rowItem || !queryItem || rowItem !== queryItem) return false;
  }
  if (!constraintsMatch(row.constraints_json, query.constraints)) return false;
  return true;
}

function extractSessionRepo(raw) {
  return String(
    raw?.repository ?? raw?.repo_full_name ?? raw?.project_repo ?? raw?.target_repo ?? "",
  ).trim();
}

export function normalizeSessionsInput(raw, catalog = undefined) {
  if (raw === undefined || raw === null) return undefined;
  let list;
  let embeddedCatalog = catalog;
  if (Array.isArray(raw)) {
    list = raw;
  } else if (typeof raw === "object") {
    if (raw.catalog !== undefined && embeddedCatalog === undefined) embeddedCatalog = raw.catalog;
    if (Array.isArray(raw.sessions)) {
      list = raw.sessions;
    } else if (Array.isArray(raw.project_sessions) || Array.isArray(raw.chat_sessions)) {
      list = [
        ...(Array.isArray(raw.project_sessions) ? raw.project_sessions : []),
        ...(Array.isArray(raw.chat_sessions) ? raw.chat_sessions : []),
      ];
    } else {
      throw new ProjectStateError(
        "Sessions snapshot must be an array or an object with sessions / project_sessions arrays",
        "INVALID_SESSIONS_SNAPSHOT",
      );
    }
  } else {
    throw new ProjectStateError(
      "Sessions snapshot must be an array or an object with sessions / project_sessions arrays",
      "INVALID_SESSIONS_SNAPSHOT",
    );
  }

  if (!embeddedCatalog) return list;
  const catList = Array.isArray(embeddedCatalog)
    ? embeddedCatalog
    : [
        ...(Array.isArray(embeddedCatalog.sessions) ? embeddedCatalog.sessions : []),
        ...(Array.isArray(embeddedCatalog.project_sessions) ? embeddedCatalog.project_sessions : []),
        ...(Array.isArray(embeddedCatalog.chat_sessions) ? embeddedCatalog.chat_sessions : []),
      ];
  const byId = new Map();
  for (const entry of catList) {
    if (!entry || typeof entry !== "object") continue;
    const cid = String(entry.id ?? entry.session_id ?? entry.project_session_id ?? "").trim();
    if (cid) byId.set(cid, entry);
  }
  return list.map((sess) => {
    if (!sess || typeof sess !== "object") return sess;
    const sid = String(sess.id ?? sess.session_id ?? sess.project_session_id ?? "").trim();
    const meta = sid ? byId.get(sid) : null;
    if (!meta) return sess;
    return {
      ...meta,
      ...sess,
      name: sess.name || sess.title || meta.name || meta.title || "",
      repository: extractSessionRepo(sess) || extractSessionRepo(meta),
    };
  });
}

function extractLiveAwaitingInputs(sessions) {
  const list = normalizeSessionsInput(sessions) ?? [];
  const out = [];
  for (const sess of list) {
    if (!sess || typeof sess !== "object") continue;
    const sessionId = String(sess.id ?? sess.session_id ?? sess.project_session_id ?? "").trim();
    const repo = extractSessionRepo(sess);
    const awaiting = sess.awaiting_input ?? sess.awaitingInput ?? null;
    if (awaiting && typeof awaiting === "object") {
      const requestId = String(awaiting.request_id ?? awaiting.requestId ?? "").trim();
      const prompt = String(awaiting.prompt ?? awaiting.question ?? awaiting.message ?? "").trim();
      out.push({ sessionId, requestId, prompt, target_repo: repo });
    }
    if (Array.isArray(sess.awaiting_inputs)) {
      for (const item of sess.awaiting_inputs) {
        if (!item || typeof item !== "object") continue;
        const requestId = String(item.request_id ?? item.requestId ?? "").trim();
        const prompt = String(item.prompt ?? item.question ?? item.message ?? "").trim();
        out.push({ sessionId, requestId, prompt, target_repo: repo });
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
    constraints: parseConstraintsStrict(query?.constraints ?? query?.constraints_json).value,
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
  const normalizedSessions = normalizeSessionsInput(options.sessions);
  const liveInputs = extractLiveAwaitingInputs(normalizedSessions);
  const hasLiveSnapshot = Array.isArray(normalizedSessions);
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
  const queueItemId = String(input?.queue_item_id ?? "").trim();
  if (approvalScope === "task" && !queueItemId) {
    throw new ProjectStateError(
      'Task-scoped decision-claim requires non-empty queue_item_id (or specify approval_scope: "repo"/"project"/"release"/"destructive")',
      "MISSING_TASK_ID",
    );
  }
  const constraintsObj = parseConstraintsStrict(input?.constraints ?? input?.constraints_json).value;
  const constraintsJson = JSON.stringify(canonicalizeValue(constraintsObj));
  const expiresAt = validateExpiresAt(input?.expires_at);
  assertNoSecrets(question, "project_decisions.question");
  assertNoSecrets(constraintsObj, "project_decisions.constraints_json");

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
      let existingDecision = check.decision;
      if (queueItemId && existingDecision?.id) {
        const linked = String(existingDecision.queue_item_id ?? "")
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);
        if (!linked.includes(queueItemId)) {
          linked.push(queueItemId);
          db.prepare("UPDATE project_decisions SET queue_item_id = ?, updated_at = ? WHERE id = ?").run(
            linked.join(","),
            ts,
            existingDecision.id,
          );
          const refreshed = db.prepare("SELECT * FROM project_decisions WHERE id = ?").get(existingDecision.id);
          existingDecision = { ...refreshed, constraints: parseConstraints(refreshed.constraints_json) };
        }
      }
      db.exec("COMMIT;");
      return {
        ok: true,
        claimed: false,
        duplicate: true,
        outcome: "duplicate_pending",
        owner_session_id: check.owner_session_id,
        request_id: check.request_id,
        decision: existingDecision,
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
      expiresAt,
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
    if (existing.request_id) {
      if (!expectedReq || existing.request_id !== expectedReq) {
        throw new ProjectStateError(
          `Stale or missing request_id for decision "${id}" (expected "${existing.request_id}", got "${expectedReq || "(none)"}")`,
          "STALE_REQUEST_ID",
        );
      }
      const normalizedSessions = normalizeSessionsInput(options.sessions);
      if (Array.isArray(normalizedSessions)) {
        const liveInputs = extractLiveAwaitingInputs(normalizedSessions);
        const stillLive = liveInputs.some(
          (inp) =>
            inp.requestId === existing.request_id &&
            (!existing.requesting_session_id || !inp.sessionId || inp.sessionId === existing.requesting_session_id),
        );
        if (!stillLive) {
          throw new ProjectStateError(
            `Pending request_id "${existing.request_id}" for decision "${id}" is no longer live in session snapshot`,
            "STALE_REQUEST_ID",
          );
        }
      }
    }

    // Preserve claimed constraints immutably; changing scope requires superseding/revoking the claim.
    if (input.constraints !== undefined || input.constraints_json !== undefined) {
      const requestedConstraints = parseConstraintsStrict(input.constraints ?? input.constraints_json).value;
      const requestedCanonical = JSON.stringify(canonicalizeValue(requestedConstraints));
      const existingCanonical = canonicalConstraintsString(existing.constraints_json);
      if (existingCanonical !== requestedCanonical) {
        throw new ProjectStateError(
          `Cannot alter claimed constraints on decision "${id}"; supersede or revoke the claim instead`,
          "CONSTRAINTS_IMMUTABLE",
        );
      }
    }
    const constraintsJson = existing.constraints_json;
    const expiresAt =
      input.expires_at !== undefined ? validateExpiresAt(input.expires_at) : existing.expires_at;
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

// --- Single-writer locks & deterministic compaction recovery + scheduling ---

function normalizeSessionEntry(raw) {
  if (!raw || typeof raw !== "object") return null;
  const id = String(raw.id ?? raw.session_id ?? raw.project_session_id ?? "").trim();
  if (!id) return null;
  const rawActivity =
    typeof raw.activity === "string"
      ? raw.activity
      : typeof raw.activity?.status === "string"
        ? raw.activity.status
        : typeof raw.status === "string"
          ? raw.status
          : "unknown";
  const rawNorm = rawActivity.trim().toLowerCase();
  const activity =
    rawNorm === "working" || rawNorm === "running" || rawNorm === "in_progress"
      ? "busy"
      : rawNorm;
  const awaitingInputs = extractLiveAwaitingInputs([raw]);
  const lastError = raw.last_error ?? raw.lastError ?? null;
  const archived = Boolean(
    raw.archived || raw.archived_at || raw.archivedAt || activity === "archived" || activity === "closed",
  );
  const hasPendingInput = Boolean(
    awaitingInputs.length > 0 ||
      activity === "waiting" ||
      activity === "attention" ||
      raw.awaiting_user_input ||
      raw.awaitingUserInput ||
      raw.awaiting_plan_approval ||
      raw.awaitingPlanApproval ||
      raw.pending_plan ||
      raw.pendingPlan,
  );
  return {
    id,
    name: String(raw.name ?? raw.title ?? "").trim(),
    repository: extractSessionRepo(raw),
    activity,
    archived,
    awaitingInputs,
    hasPendingInput,
    hasError: Boolean(lastError) || activity === "error" || activity === "failed",
    lastError: lastError ? String(lastError.message || lastError.type || lastError).slice(0, 160) : null,
  };
}

const AUDIT_PHASE_RE = /\b(audit|review|scan|inspect|xray|investigation|triage)\b/i;

function isAuditLikeText(text, kind = "") {
  return AUDIT_PHASE_RE.test(String(text ?? "")) || AUDIT_PHASE_RE.test(String(kind ?? ""));
}

function tokenizeTopic(text) {
  const stop = new Set([
    "the", "and", "for", "with", "from", "into", "that", "this",
    "fix", "add", "run", "check", "update", "session", "task", "item",
  ]);
  return new Set(
    String(text ?? "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .split(/\s+/)
      .filter((w) => (w.length >= 3 || /^[a-z]*\d+[a-z0-9]*$/.test(w)) && !stop.has(w)),
  );
}

function topicSimilarity(textA, textB) {
  const a = tokenizeTopic(textA);
  const b = tokenizeTopic(textB);
  if (a.size === 0 || b.size === 0) return 0;
  let shared = 0;
  for (const token of a) {
    if (b.has(token)) shared += 1;
  }
  const union = a.size + b.size - shared;
  const minSize = Math.min(a.size, b.size);
  if (shared < Math.max(2, Math.ceil(minSize * 0.6))) return 0;
  return union > 0 ? shared / union : 0;
}

function globMatchesPath(pattern, target) {
  if (pattern === target) return true;
  if (pattern.endsWith("/")) return target.startsWith(pattern);
  if (!pattern.includes("*")) return false;
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
  return new RegExp(`^${escaped}$`).test(target);
}

function surfacesCollide(surfacesA, surfacesB) {
  const listA = parseJsonArray(surfacesA).map((s) => s.replace(/\\/g, "/").toLowerCase());
  const listB = parseJsonArray(surfacesB).map((s) => s.replace(/\\/g, "/").toLowerCase());
  if (listA.length === 0 || listB.length === 0) return false;
  for (const a of listA) {
    for (const b of listB) {
      if (a === b) return true;
      if (globMatchesPath(a, b) || globMatchesPath(b, a)) return true;
      // Two globs with overlapping explicit directory prefixes
      if ((a.includes("*") || a.endsWith("/")) && (b.includes("*") || b.endsWith("/"))) {
        const dirA = a.replace(/\*.*$/, "");
        const dirB = b.replace(/\*.*$/, "");
        if (
          dirA &&
          dirB &&
          ((dirA.endsWith("/") && dirB.startsWith(dirA)) ||
            (dirB.endsWith("/") && dirA.startsWith(dirB)) ||
            dirA === dirB)
        ) {
          return true;
        }
      }
    }
  }
  return false;
}

function isLockExpired(lock, nowStr) {
  const exp = String(lock?.expires_at ?? "").trim();
  if (!exp) return false;
  const expMs = Date.parse(exp);
  const nowMs = Date.parse(nowStr);
  if (!Number.isFinite(expMs) || !Number.isFinite(nowMs)) return false;
  return expMs <= nowMs;
}

function evaluateLockStaleness(
  lock,
  sessionMap,
  hasLiveSnapshot,
  queueById,
  nowStr,
  idleGraceSeconds = 120,
) {
  const holder = hasLiveSnapshot ? sessionMap.get(lock.holder_session_id) : null;
  // Never steal a lock while live session telemetry confirms the holder is actively busy.
  if (holder && !holder.archived && holder.activity === "busy") {
    return null;
  }
  const qItem = lock.queue_item_id ? queueById.get(lock.queue_item_id) : null;
  if (qItem && (qItem.status === "done" || qItem.status === "cancelled")) {
    return `queue_item_${qItem.status}`;
  }
  if (hasLiveSnapshot) {
    if (!holder || holder.archived) return "holder_missing_or_archived";
    if (holder.hasError) return "holder_errored";
  }
  if (holder && holder.activity === "idle" && !holder.hasPendingInput) {
    const hbMs = Date.parse(String(lock.heartbeat_at || lock.acquired_at || ""));
    const nowMs = Date.parse(nowStr);
    const graceMs = Math.max(0, Number(idleGraceSeconds ?? 120)) * 1000;
    if (Number.isFinite(hbMs) && Number.isFinite(nowMs) && nowMs - hbMs < graceMs) {
      return null;
    }
    return isLockExpired(lock, nowStr) ? "expired" : "holder_idle_past_grace";
  }
  if (isLockExpired(lock, nowStr)) return "expired";
  return null;
}

export function listLocks(db) {
  return db.prepare("SELECT * FROM project_locks ORDER BY acquired_at ASC, resource_key ASC").all();
}

export function reconcileLocks(db, options = {}) {
  const ts = nowIso(options.now);
  const normalizedInput = normalizeSessionsInput(options.sessions);
  const hasLiveSnapshot = Array.isArray(normalizedInput);
  const normalizedSessions = (normalizedInput ?? []).map(normalizeSessionEntry).filter(Boolean);
  const sessionMap = new Map(normalizedSessions.map((s) => [s.id, s]));
  const idleGraceSeconds = options.idleGraceSeconds ?? 120;

  const inspect = () => {
    const queueById = new Map(listQueueItems(db).map((q) => [q.id, q]));
    const locks = listLocks(db);
    const activeLocks = [];
    const staleLocks = [];
    for (const lock of locks) {
      const reason = evaluateLockStaleness(
        lock,
        sessionMap,
        hasLiveSnapshot,
        queueById,
        ts,
        idleGraceSeconds,
      );
      if (reason) staleLocks.push({ ...lock, stale_reason: reason });
      else activeLocks.push(lock);
    }
    return { activeLocks, staleLocks };
  };

  if (!options.releaseStale) {
    const { activeLocks, staleLocks } = inspect();
    return { ok: true, activeLocks, staleLocks, released: [] };
  }

  const released = [];
  let result;
  db.exec("BEGIN IMMEDIATE;");
  try {
    result = inspect();
    const del = db.prepare(
      "DELETE FROM project_locks WHERE resource_key = ? AND holder_session_id = ? AND acquired_at = ?",
    );
    for (const stale of result.staleLocks) {
      const res = del.run(stale.resource_key, stale.holder_session_id, stale.acquired_at);
      if (Number(res?.changes ?? 0) > 0) {
        released.push({
          resource_key: stale.resource_key,
          holder_session_id: stale.holder_session_id,
          reason: stale.stale_reason,
        });
      }
    }
    db.exec("COMMIT;");
  } catch (error) {
    try { db.exec("ROLLBACK;"); } catch { /* ignore */ }
    throw error;
  }

  return { ok: true, activeLocks: result.activeLocks, staleLocks: result.staleLocks, released };
}

export function acquireLock(db, input, options = {}) {
  const ts = nowIso(options.now);
  const resourceKey = String(input?.resource_key ?? "").trim();
  const holder = String(input?.holder_session_id ?? "").trim();
  if (!resourceKey || !holder) {
    throw new ProjectStateError("lock-acquire requires resource_key and holder_session_id", "INVALID_LOCK_INPUT");
  }
  const ttlSeconds = Number(input?.ttl_seconds ?? 0);
  const expiresAt =
    input?.expires_at !== undefined
      ? validateExpiresAt(input.expires_at)
      : Number.isFinite(ttlSeconds) && ttlSeconds > 0
        ? new Date(Date.parse(ts) + ttlSeconds * 1000).toISOString()
        : "";

  const normalizedInput = normalizeSessionsInput(options.sessions);
  const hasLiveSnapshot = Array.isArray(normalizedInput);
  const sessionMap = new Map(
    (normalizedInput ?? []).map(normalizeSessionEntry).filter(Boolean).map((s) => [s.id, s]),
  );
  const idleGraceSeconds = options.idleGraceSeconds ?? 120;

  db.exec("BEGIN IMMEDIATE;");
  try {
    const queueById = new Map(listQueueItems(db).map((q) => [q.id, q]));
    const existing = db.prepare("SELECT * FROM project_locks WHERE resource_key = ?").get(resourceKey);
    let replacedStaleLock = null;
    if (existing && existing.holder_session_id !== holder) {
      const staleReason = evaluateLockStaleness(
        existing,
        sessionMap,
        hasLiveSnapshot,
        queueById,
        ts,
        idleGraceSeconds,
      );
      if (!staleReason) {
        db.exec("COMMIT;");
        return { ok: true, acquired: false, held_by: existing };
      }
      replacedStaleLock = { ...existing, stale_reason: staleReason };
      db.prepare(
        "DELETE FROM project_locks WHERE resource_key = ? AND holder_session_id = ? AND acquired_at = ?",
      ).run(resourceKey, existing.holder_session_id, existing.acquired_at);
    }

    db.prepare(
      `INSERT INTO project_locks (
         resource_key, lock_kind, target_repo, queue_item_id, holder_session_id,
         expected_base_oid, head_oid, acquired_at, heartbeat_at, expires_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(resource_key) DO UPDATE SET
         lock_kind = excluded.lock_kind,
         target_repo = excluded.target_repo,
         queue_item_id = excluded.queue_item_id,
         holder_session_id = excluded.holder_session_id,
         expected_base_oid = excluded.expected_base_oid,
         head_oid = excluded.head_oid,
         heartbeat_at = excluded.heartbeat_at,
         expires_at = excluded.expires_at`,
    ).run(
      resourceKey,
      String(input.lock_kind ?? "merge").trim(),
      String(input.target_repo ?? "").trim(),
      String(input.queue_item_id ?? "").trim(),
      holder,
      String(input.expected_base_oid ?? "").trim(),
      String(input.head_oid ?? "").trim(),
      existing && existing.holder_session_id === holder ? existing.acquired_at : ts,
      ts,
      expiresAt,
    );

    const lock = db.prepare("SELECT * FROM project_locks WHERE resource_key = ?").get(resourceKey);
    db.exec("COMMIT;");
    return { ok: true, acquired: true, lock, replacedStaleLock };
  } catch (error) {
    try { db.exec("ROLLBACK;"); } catch { /* ignore */ }
    throw error;
  }
}

export function releaseLock(db, { resource_key, holder_session_id = "", force = false }) {
  const key = String(resource_key ?? "").trim();
  const holder = String(holder_session_id ?? "").trim();
  if (!key) throw new ProjectStateError("lock-release requires resource_key", "INVALID_LOCK_INPUT");
  if (!force && !holder) {
    throw new ProjectStateError(
      "lock-release requires holder_session_id unless force=true is explicitly set",
      "MISSING_LOCK_HOLDER",
    );
  }
  db.exec("BEGIN IMMEDIATE;");
  try {
    const existing = db.prepare("SELECT * FROM project_locks WHERE resource_key = ?").get(key);
    if (!existing) {
      db.exec("COMMIT;");
      return { ok: true, released: false, reason: "not_found" };
    }
    if (!force && existing.holder_session_id !== holder) {
      db.exec("COMMIT;");
      throw new ProjectStateError(
        `Lock "${key}" is held by "${existing.holder_session_id}", not "${holder}"`,
        "LOCK_OWNER_MISMATCH",
      );
    }
    const res = force
      ? db.prepare("DELETE FROM project_locks WHERE resource_key = ?").run(key)
      : db.prepare("DELETE FROM project_locks WHERE resource_key = ? AND holder_session_id = ?").run(key, holder);
    db.exec("COMMIT;");
    return { ok: true, released: Number(res?.changes ?? 0) > 0, lock: existing };
  } catch (error) {
    try { db.exec("ROLLBACK;"); } catch { /* ignore */ }
    throw error;
  }
}

function computeRecoveryPlan(state, options = {}) {
  const ts = nowIso(options.now);
  const config = state.config ?? {};
  const queue = state.queue ?? [];
  const decisions = state.decisions ?? [];
  const activeLocks = state.activeLocks ?? [];
  const staleLocks = state.staleLocks ?? [];
  const releasedLocks = state.releasedLocks ?? [];
  const normalizedInput = normalizeSessionsInput(options.sessions);
  const hasLiveSnapshot = Array.isArray(normalizedInput);
  const liveSessions = (normalizedInput ?? []).map(normalizeSessionEntry).filter(Boolean);
  const sessionMap = new Map(liveSessions.map((s) => [s.id, s]));
  const activeLiveSessions = liveSessions.filter((s) => !s.archived);

  const queueById = new Map(queue.map((q) => [q.id, q]));
  const terminalStatuses = new Set(["done", "cancelled"]);
  const activeItems = queue.filter((q) => !terminalStatuses.has(q.status));

  // Release freeze check: active when release_freeze == 'on', or 'auto' (default) while a P0 item is active.
  // Exempt transitive prerequisites of active P0 items so P0 work never deadlocks on P1 dependencies.
  const releaseFreezeSetting = String(config.release_freeze ?? "auto").trim().toLowerCase();
  const activeP0s = activeItems.filter((q) => String(q.priority).toUpperCase() === "P0");
  const releaseFreezeActive =
    releaseFreezeSetting === "on" || (releaseFreezeSetting !== "off" && activeP0s.length > 0);
  const p0ExemptIds = new Set(activeP0s.map((q) => q.id));
  const visitStack = [...activeP0s];
  while (visitStack.length > 0) {
    const cur = visitStack.pop();
    const depCheck = cur.depends_on_malformed ? { ok: false, value: [] } : parseJsonArrayStrict(cur.depends_on);
    for (const depId of depCheck.value) {
      if (p0ExemptIds.has(depId)) continue;
      p0ExemptIds.add(depId);
      const depItem = queueById.get(depId);
      if (depItem) visitStack.push(depItem);
    }
  }

  // Reconcile confirmed and pending decisions up front so items held by pending approvals
  // are never promoted or dispatched before their decision resolves.
  const confirmedDecisions = [];
  const invalidDecisions = [];
  const pendingDecisions = [];
  const staleDecisions = [];
  const seenPendingKeys = new Set();
  const pendingDecisionQueueIds = new Set();

  const liveInputs = extractLiveAwaitingInputs(normalizedInput);
  const liveRequestIds = new Set(liveInputs.map((i) => i.requestId).filter(Boolean));

  for (const dec of decisions) {
    if (dec.status === "resolved") {
      if (!isDecisionExpired(dec, ts)) {
        const parsedConstraints = parseConstraintsStrict(dec.constraints_json, { failClosed: true });
        if (!parsedConstraints.ok) {
          invalidDecisions.push({ id: dec.id, scope_key: dec.scope_key, reason: "malformed_constraints_json" });
          continue;
        }
        confirmedDecisions.push({
          id: dec.id,
          queue_item_id: dec.queue_item_id || "",
          target_repo: dec.target_repo,
          scope_key: dec.scope_key,
          approval_scope: dec.approval_scope,
          decision: dec.decision,
          constraints: parsedConstraints.value,
          expires_at: dec.expires_at || null,
        });
      }
      continue;
    }
    if (dec.status === "pending") {
      if (hasLiveSnapshot && dec.request_id && !liveRequestIds.has(dec.request_id)) {
        staleDecisions.push({
          id: dec.id,
          scope_key: dec.scope_key,
          request_id: dec.request_id,
          reason: "request_id_not_in_live_snapshot",
        });
        continue;
      }
      const qids = String(dec.queue_item_id ?? "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      for (const qid of qids) pendingDecisionQueueIds.add(qid);
      const scope = String(dec.approval_scope || "task").toLowerCase();
      const taskPart = scope === "task" ? qids[0] ?? "" : "";
      const constraintsPart = canonicalConstraintsString(dec.constraints_json) ?? String(dec.constraints_json ?? "");
      const dedupKey = `${normalizeRepo(dec.target_repo)}|${normalizeScopeKey(dec.scope_key)}|${scope}|${taskPart}|${constraintsPart}`;
      if (seenPendingKeys.has(dedupKey)) continue;
      seenPendingKeys.add(dedupKey);
      pendingDecisions.push({
        id: dec.id,
        queue_item_id: dec.queue_item_id,
        target_repo: dec.target_repo,
        scope_key: dec.scope_key,
        approval_scope: dec.approval_scope,
        owner_session_id: dec.owner_session_id,
        requesting_session_id: dec.requesting_session_id || "",
        request_id: dec.request_id,
        question: dec.question,
        action: dec.request_id ? "relay_session_input" : "ask_user",
      });
    }
  }

  // Hold queue items owned by any live session awaiting user input or plan approval
  // (including status-only waiting/attention signals without detailed awaiting_input objects).
  const waitingSessionIds = new Set([
    ...liveInputs.map((i) => i.sessionId).filter(Boolean),
    ...activeLiveSessions.filter((s) => s.hasPendingInput).map((s) => s.id),
  ]);
  for (const item of activeItems) {
    const ownerId = String(item.owner_session_id ?? "").trim();
    if (ownerId && waitingSessionIds.has(ownerId)) {
      pendingDecisionQueueIds.add(item.id);
    }
  }
  const trackedRequestIds = new Set(pendingDecisions.map((d) => d.request_id).filter(Boolean));
  for (const inp of liveInputs) {
    if (inp.requestId && trackedRequestIds.has(inp.requestId)) continue;
    pendingDecisions.push({
      id: null,
      queue_item_id: "",
      target_repo: inp.target_repo,
      scope_key: "",
      approval_scope: "task",
      owner_session_id: inp.sessionId,
      requesting_session_id: inp.sessionId,
      request_id: inp.requestId,
      question: inp.prompt,
      action: inp.requestId ? "claim_and_relay_session_input" : "inspect_child_input",
    });
  }

  // 1. Reconcile task ownership & completed/errored/orphaned in_progress workers
  const processCompleted = [];
  const orphanedTasks = [];
  const activeSurfacesByRepo = new Map();
  const recordActiveSurface = (repo, surfaces) => {
    const key = normalizeRepo(repo);
    const list = activeSurfacesByRepo.get(key) ?? [];
    list.push(...parseJsonArray(surfaces));
    activeSurfacesByRepo.set(key, list);
  };

  let busyWorkerCount = 0;
  const countedBusyOwners = new Set();
  const reserveOwnerSlot = (ownerId) => {
    if (ownerId && !countedBusyOwners.has(ownerId)) {
      countedBusyOwners.add(ownerId);
      busyWorkerCount += 1;
    } else if (!ownerId) {
      busyWorkerCount += 1;
    }
  };
  for (const item of activeItems) {
    const ownerId = String(item.owner_session_id ?? "").trim();
    const sess = ownerId ? sessionMap.get(ownerId) : null;
    if (item.status !== "in_progress") {
      // Account for live busy owners even if their queue status has not transitioned to in_progress yet.
      if (hasLiveSnapshot && sess && !sess.archived && sess.activity === "busy") {
        reserveOwnerSlot(ownerId);
        recordActiveSurface(item.target_repo, item.predicted_surfaces);
      }
      continue;
    }
    if (!hasLiveSnapshot) {
      reserveOwnerSlot(ownerId);
      recordActiveSurface(item.target_repo, item.predicted_surfaces);
      continue;
    }
    if (!ownerId || !sess || sess.archived) {
      orphanedTasks.push({
        id: item.id,
        title: item.title,
        target_repo: item.target_repo,
        previous_owner_session_id: ownerId,
        reason: !ownerId ? "missing_owner_session_id" : "owner_missing_or_archived",
      });
      continue;
    }
    if (sess.hasError) {
      processCompleted.push({
        id: item.id,
        title: item.title,
        target_repo: item.target_repo,
        owner_session_id: ownerId,
        action: "recover_errored_worker",
        error: sess.lastError,
      });
      // Reserve slot until errored worker is confirmed completed/aborted rather than resumed.
      reserveOwnerSlot(ownerId);
      recordActiveSurface(item.target_repo, item.predicted_surfaces);
      continue;
    }
    if (sess.activity === "idle" && !sess.hasPendingInput) {
      processCompleted.push({
        id: item.id,
        title: item.title,
        target_repo: item.target_repo,
        owner_session_id: ownerId,
        action: "inspect_handoff_or_resume",
      });
      // Reserve slot until handoff completion is confirmed so resuming cannot exceed worker cap.
      reserveOwnerSlot(ownerId);
      recordActiveSurface(item.target_repo, item.predicted_surfaces);
      continue;
    }
    reserveOwnerSlot(ownerId);
    recordActiveSurface(item.target_repo, item.predicted_surfaces);
  }

  // 2. Drain eligible ready_to_merge items (single-writer per repo via project_locks)
  const lockedMergeRepos = new Set(
    activeLocks
      .filter((l) => l.lock_kind === "merge" || String(l.resource_key).startsWith("merge:"))
      .map((l) => normalizeRepo(l.target_repo || String(l.resource_key).replace(/^merge:/, ""))),
  );
  const mergePolicy = String(config.merge_policy ?? "ask").trim().toLowerCase();
  const drainMerges = [];
  const heldByReleaseFreeze = [];

  for (const item of activeItems) {
    if (item.status !== "ready_to_merge") continue;
    if (pendingDecisionQueueIds.has(item.id)) continue;
    const depCheck = item.depends_on_malformed ? { ok: false, value: [] } : parseJsonArrayStrict(item.depends_on);
    if (!depCheck.ok) continue;
    const hasUnresolvedDep = depCheck.value.some((depId) => {
      const dep = queueById.get(depId);
      return !dep || !terminalStatuses.has(dep.status);
    });
    if (hasUnresolvedDep) continue;
    const repoKey = normalizeRepo(item.target_repo);
    if (releaseFreezeActive && !p0ExemptIds.has(item.id)) {
      heldByReleaseFreeze.push({ id: item.id, title: item.title, priority: item.priority, stage: "merge" });
      continue;
    }
    if (lockedMergeRepos.has(repoKey)) continue;
    lockedMergeRepos.add(repoKey);
    drainMerges.push({
      id: item.id,
      title: item.title,
      target_repo: item.target_repo,
      owner_session_id: item.owner_session_id,
      local_commit: item.local_commit,
      lock_key: `merge:${item.target_repo}`,
      merge_policy: mergePolicy,
      action: mergePolicy === "auto" ? "grant_merge_lock" : "request_merge_approval_after_drain",
    });
  }

  // 3. Unblock blocked items whose non-empty depends_on are all done/cancelled.
  // Never auto-promote blocked items with empty depends_on (user/external blockers) or malformed JSON.
  const unblockDependencies = [];
  const malformedDependencies = [];
  const promotedIds = new Set();
  for (const item of activeItems) {
    const depCheck = item.depends_on_malformed ? { ok: false, value: [] } : parseJsonArrayStrict(item.depends_on);
    if (!depCheck.ok) {
      malformedDependencies.push({ id: item.id, title: item.title, status: item.status });
      continue;
    }
    if (item.status !== "blocked") continue;
    if (depCheck.value.length === 0) continue;
    if (pendingDecisionQueueIds.has(item.id)) continue;
    const allSatisfied = depCheck.value.every((depId) => {
      const dep = queueById.get(depId);
      return dep && terminalStatuses.has(dep.status);
    });
    if (allSatisfied) {
      unblockDependencies.push({
        id: item.id,
        title: item.title,
        target_repo: item.target_repo,
        satisfied_deps: depCheck.value,
      });
      promotedIds.add(item.id);
    }
  }

  // 4 & 5. Resume idle workers & dispatch independent ready queued work
  const maxWorkersRaw = String(config.max_parallel_workers ?? "auto").trim().toLowerCase();
  const parsedCap = Number.parseInt(maxWorkersRaw, 10);
  const workerCap =
    maxWorkersRaw === "auto" || !Number.isInteger(parsedCap) || parsedCap <= 0 ? null : parsedCap;
  let openSlots = workerCap === null ? Number.POSITIVE_INFINITY : Math.max(0, workerCap - busyWorkerCount);

  const resumeIdleWorkers = [];
  const dispatchReady = [];
  const skippedDuplicates = [];
  const heldBySurfaceOverlap = [];

  // Evaluate eligible idle-owner resumes BEFORE fresh unowned dispatches (preserving priority/FIFO within each group).
  const isEligibleIdleResume = (item) => {
    const oid = String(item.owner_session_id ?? "").trim();
    const sess = oid ? sessionMap.get(oid) : null;
    return Boolean(sess && !sess.archived && sess.activity === "idle" && !sess.hasPendingInput && !sess.hasError);
  };
  const allReady = activeItems.filter(
    (item) => item.status === "queued" || promotedIds.has(item.id),
  );
  const candidateReady = [
    ...allReady.filter(isEligibleIdleResume),
    ...allReady.filter((item) => !isEligibleIdleResume(item)),
  ];

  for (const item of candidateReady) {
    const depCheck = item.depends_on_malformed ? { ok: false, value: [] } : parseJsonArrayStrict(item.depends_on);
    if (!depCheck.ok) continue;
    // Check unresolved dependencies even on queued items
    const unresolvedDeps = depCheck.value.filter((depId) => {
      const dep = queueById.get(depId);
      return !dep || !terminalStatuses.has(dep.status);
    });
    if (unresolvedDeps.length > 0) continue;

    if (releaseFreezeActive && !p0ExemptIds.has(item.id)) {
      heldByReleaseFreeze.push({ id: item.id, title: item.title, priority: item.priority, stage: "dispatch" });
      continue;
    }

    const ownerId = String(item.owner_session_id ?? "").trim();
    const ownerSess = ownerId ? sessionMap.get(ownerId) : null;

    // Duplicate & live-owner guards: never spawn a replacement while owner is busy, waiting, or errored.
    if (ownerSess && !ownerSess.archived) {
      if (ownerSess.activity === "busy") {
        skippedDuplicates.push({
          id: item.id,
          title: item.title,
          existing_session_id: ownerSess.id,
          reason: "owner_already_busy",
        });
        continue;
      }
      if (ownerSess.hasPendingInput) {
        skippedDuplicates.push({
          id: item.id,
          title: item.title,
          existing_session_id: ownerSess.id,
          reason: "owner_awaiting_input",
        });
        continue;
      }
      if (ownerSess.hasError) {
        skippedDuplicates.push({
          id: item.id,
          title: item.title,
          existing_session_id: ownerSess.id,
          reason: "owner_errored",
        });
        continue;
      }
    }

    if (pendingDecisionQueueIds.has(item.id)) continue;

    // Surface overlap guard applies to BOTH idle-owner resumes and fresh dispatches.
    const repoSurfaces = activeSurfacesByRepo.get(normalizeRepo(item.target_repo)) ?? [];
    if (surfacesCollide(item.predicted_surfaces, repoSurfaces)) {
      heldBySurfaceOverlap.push({
        id: item.id,
        title: item.title,
        target_repo: item.target_repo,
        predicted_surfaces: item.predicted_surfaces,
      });
      continue;
    }

    // Resume eligible idle owner_session_id instead of spawning a new child
    if (ownerSess && !ownerSess.archived && ownerSess.activity === "idle") {
      if (openSlots > 0) {
        resumeIdleWorkers.push({
          id: item.id,
          title: item.title,
          target_repo: item.target_repo,
          owner_session_id: ownerSess.id,
        });
        recordActiveSurface(item.target_repo, item.predicted_surfaces);
        openSlots -= 1;
      }
      continue;
    }

    // Duplicate audit/worker guard: require compatible phase (audit vs implementation) and exact repo match when repo is set
    const itemIsAudit = isAuditLikeText(`${item.title} ${item.description}`, item.kind);
    let matchingLive = null;
    let bestScore = 0;
    for (const s of activeLiveSessions) {
      if (s.id === ownerId) continue;
      if (item.target_repo) {
        if (!s.repository || normalizeRepo(s.repository) !== normalizeRepo(item.target_repo)) continue;
      } else if (s.repository) {
        continue;
      }
      if (isAuditLikeText(s.name) !== itemIsAudit) continue;
      const score = Math.max(
        topicSimilarity(s.name, item.title),
        topicSimilarity(s.name, `${item.title} ${item.description}`),
      );
      if (score >= 0.5 && score > bestScore) {
        bestScore = score;
        matchingLive = s;
      }
    }
    if (matchingLive) {
      skippedDuplicates.push({
        id: item.id,
        title: item.title,
        existing_session_id: matchingLive.id,
        existing_session_name: matchingLive.name,
        reason: "active_session_same_topic",
      });
      continue;
    }

    if (openSlots > 0) {
      dispatchReady.push({
        id: item.id,
        title: item.title,
        priority: item.priority,
        kind: item.kind,
        target_repo: item.target_repo,
        predicted_surfaces: item.predicted_surfaces,
      });
      recordActiveSurface(item.target_repo, item.predicted_surfaces);
      openSlots -= 1;
    }
  }

  const autonomousActionsCount =
    processCompleted.length +
    drainMerges.filter((m) => m.action === "grant_merge_lock").length +
    unblockDependencies.length +
    resumeIdleWorkers.length +
    dispatchReady.length;

  return {
    ok: true,
    recovered_at: ts,
    schema_version: state.schemaVersion ?? SCHEMA_VERSION,
    config_summary: {
      delivery_mode: config.delivery_mode ?? "pr",
      merge_policy: mergePolicy,
      local_push_policy: config.local_push_policy ?? "ask",
      release_freeze: releaseFreezeSetting,
      release_freeze_active: releaseFreezeActive,
      max_parallel_workers: config.max_parallel_workers ?? "auto",
      worker_agent: config.worker_agent ?? "jongio-skills:dev",
      worker_mode: config.worker_mode ?? "autopilot",
      pr_copilot_review: config.pr_copilot_review ?? "auto",
      has_repo_standards_digest: Boolean(String(config.repo_standards_digest ?? "").trim()),
    },
    repo_standards_digest: String(config.repo_standards_digest ?? "").trim() || null,
    queue_counts: {
      total: queue.length,
      active: activeItems.length,
      in_progress: activeItems.filter((q) => q.status === "in_progress").length,
      ready_to_merge: activeItems.filter((q) => q.status === "ready_to_merge").length,
      queued: activeItems.filter((q) => q.status === "queued").length,
      blocked: activeItems.filter((q) => q.status === "blocked").length,
    },
    locks: {
      active: activeLocks.map((l) => ({
        resource_key: l.resource_key,
        holder_session_id: l.holder_session_id,
        queue_item_id: l.queue_item_id,
      })),
      stale: staleLocks.map((l) => ({
        resource_key: l.resource_key,
        holder_session_id: l.holder_session_id,
        reason: l.stale_reason,
      })),
      released: releasedLocks,
    },
    orphaned_tasks: orphanedTasks,
    malformed_dependencies: malformedDependencies,
    skipped_duplicates: skippedDuplicates,
    held_by_surface_overlap: heldBySurfaceOverlap,
    held_by_release_freeze: heldByReleaseFreeze,
    confirmed_decisions: confirmedDecisions,
    invalid_decisions: invalidDecisions,
    stale_decisions: staleDecisions,
    // Ordered pre-idle / pre-ask_user execution plan
    next_actions: {
      drain_autonomous_before_ask_user: autonomousActionsCount > 0 && pendingDecisions.length > 0,
      process_completed: processCompleted,
      drain_merges: drainMerges,
      unblock_dependencies: unblockDependencies,
      resume_idle_workers: resumeIdleWorkers,
      dispatch_ready: dispatchReady,
      pending_user_decisions: pendingDecisions,
    },
  };
}

export function recoverProjectDb(db, options = {}) {
  const apply = options.apply !== false;
  const ts = nowIso(options.now);
  let migration = null;
  const validation = validateProjectDb(db);
  if (!validation.valid) {
    if (apply) {
      migration = migrateProjectDb(db, { now: () => ts });
    } else {
      throw new ProjectStateError(
        `Project database requires schema v${SCHEMA_VERSION} migration before recovery`,
        "SCHEMA_MIGRATION_REQUIRED",
        validation,
      );
    }
  }

  const lockReport = reconcileLocks(db, {
    sessions: options.sessions,
    now: () => ts,
    releaseStale: apply,
  });

  const plan = computeRecoveryPlan(
    {
      schemaVersion: SCHEMA_VERSION,
      config: getConfigMap(db),
      queue: listQueueItems(db),
      decisions: listDecisions(db),
      activeLocks: lockReport.activeLocks,
      staleLocks: lockReport.staleLocks,
      releasedLocks: lockReport.released,
    },
    { sessions: options.sessions, now: () => ts },
  );

  // Apply safe deterministic state promotions when apply=true
  if (apply) {
    const toUnblock = plan.next_actions.unblock_dependencies;
    const toRetire = plan.stale_decisions;
    if (toUnblock.length > 0 || toRetire.length > 0) {
      db.exec("BEGIN IMMEDIATE;");
      try {
        const promote = db.prepare(
          "UPDATE project_queue SET status = 'queued', updated_at = ? WHERE id = ? AND status = 'blocked'",
        );
        for (const item of toUnblock) promote.run(ts, item.id);
        const retire = db.prepare(
          "UPDATE project_decisions SET status = 'revoked', rationale = 'Retired stale request during recovery', updated_at = ? WHERE id = ? AND status = 'pending'",
        );
        for (const stale of toRetire) retire.run(ts, stale.id);
        db.exec("COMMIT;");
      } catch (error) {
        try { db.exec("ROLLBACK;"); } catch { /* ignore */ }
        throw error;
      }
    }
  }

  return {
    ...plan,
    applied: apply,
    migrated: Boolean(migration),
    warnings: (migration?.validation ?? validation).warnings,
  };
}

export function recoverJsonStateFile(filePath, options = {}) {
  const apply = options.apply !== false;
  const ts = nowIso(options.now);
  let migrated = false;
  const validation = validateJsonStateFile(filePath);
  if (!validation.valid) {
    if (apply) {
      migrateJsonStateFile(filePath, { now: () => ts });
      migrated = true;
    } else {
      throw new ProjectStateError(
        `JSON state requires schema v${SCHEMA_VERSION} migration before recovery`,
        "SCHEMA_MIGRATION_REQUIRED",
        validation,
      );
    }
  }

  const raw = JSON.parse(readFileSync(filePath, "utf8"));
  const config = {};
  for (const [k, v] of Object.entries(raw.project_config ?? {})) {
    config[k] = typeof v === "object" && v !== null && Object.hasOwn(v, "value") ? String(v.value) : String(v);
  }
  const priorityRank = (p) => (p === "P0" ? 0 : p === "P1" ? 1 : p === "P2" ? 2 : 3);
  const queue = (raw.project_queue ?? [])
    .map((item) => normalizeJsonQueueItem(item, ts))
    .sort((a, b) => {
      const pr = priorityRank(a.priority) - priorityRank(b.priority);
      if (pr !== 0) return pr;
      const t = String(a.updated_at).localeCompare(String(b.updated_at));
      if (t !== 0) return t;
      return String(a.id).localeCompare(String(b.id));
    });
  const decisions = (Array.isArray(raw.project_decisions) ? raw.project_decisions : []).map((d) => ({
    ...d,
    constraints_json:
      typeof d?.constraints_json === "string"
        ? d.constraints_json
        : d?.constraints !== undefined
          ? JSON.stringify(d.constraints)
          : "{}",
  }));
  const allLocks = Array.isArray(raw.project_locks) ? raw.project_locks : [];

  const normalizedInput = normalizeSessionsInput(options.sessions);
  const hasLiveSnapshot = Array.isArray(normalizedInput);
  const sessionMap = new Map(
    (normalizedInput ?? []).map(normalizeSessionEntry).filter(Boolean).map((s) => [s.id, s]),
  );
  const queueById = new Map(queue.map((q) => [q.id, q]));

  const activeLocks = [];
  const staleLocks = [];
  const releasedLocks = [];
  for (const lock of allLocks) {
    const reason = evaluateLockStaleness(lock, sessionMap, hasLiveSnapshot, queueById, ts);
    if (reason) {
      staleLocks.push({ ...lock, stale_reason: reason });
      if (apply) {
        releasedLocks.push({
          resource_key: lock.resource_key,
          holder_session_id: lock.holder_session_id,
          reason,
        });
      }
    } else {
      activeLocks.push(lock);
    }
  }

  const plan = computeRecoveryPlan(
    {
      schemaVersion: SCHEMA_VERSION,
      config,
      queue,
      decisions,
      activeLocks,
      staleLocks,
      releasedLocks,
    },
    { sessions: options.sessions, now: () => ts },
  );

  if (apply) {
    const promotedSet = new Set(plan.next_actions.unblock_dependencies.map((u) => u.id));
    const staleDecSet = new Set(plan.stale_decisions.map((d) => d.id));
    if (releasedLocks.length > 0 || promotedSet.size > 0 || staleDecSet.size > 0) {
      raw.project_locks = activeLocks;
      raw.project_queue = queue.map((q) =>
        promotedSet.has(q.id) ? { ...q, status: "queued", updated_at: ts } : q,
      );
      raw.project_decisions = decisions.map((d) =>
        staleDecSet.has(d.id)
          ? { ...d, status: "revoked", rationale: "Retired stale request during recovery", updated_at: ts }
          : d,
      );
      writeJsonAtomic(filePath, raw);
    }
  }

  return { ...plan, applied: apply, migrated, warnings: validation.warnings };
}

export function formatCompactRecovery(report) {
  const lines = [
    `Project Recovery (schema v${report.schema_version}, delivery=${report.config_summary.delivery_mode}, merge=${report.config_summary.merge_policy}, workers=${report.config_summary.max_parallel_workers}, freeze=${report.config_summary.release_freeze_active ? "ACTIVE" : "off"})`,
    `Queue: ${report.queue_counts.active} active (${report.queue_counts.in_progress} in_progress, ${report.queue_counts.ready_to_merge} ready_to_merge, ${report.queue_counts.queued} queued, ${report.queue_counts.blocked} blocked)`,
  ];
  if (report.repo_standards_digest) {
    lines.push(`Repo standards: ${report.repo_standards_digest}`);
  }
  if (report.locks.released.length > 0) {
    lines.push(`Released stale locks: ${report.locks.released.map((l) => `${l.resource_key} (${l.reason})`).join(", ")}`);
  }
  if (report.orphaned_tasks.length > 0) {
    lines.push(`Orphaned tasks: ${report.orphaned_tasks.map((t) => `${t.id} (${t.reason})`).join(", ")}`);
  }
  if (report.next_actions.process_completed.length > 0) {
    lines.push(
      `Process completed: ${report.next_actions.process_completed.map((c) => `${c.id}->${c.owner_session_id} [${c.action}]`).join(", ")}`,
    );
  }
  if (report.next_actions.drain_merges.length > 0) {
    lines.push(`Drain merges: ${report.next_actions.drain_merges.map((m) => `${m.id} [${m.action}]`).join(", ")}`);
  }
  if (report.next_actions.unblock_dependencies.length > 0) {
    lines.push(`Unblocked: ${report.next_actions.unblock_dependencies.map((u) => u.id).join(", ")}`);
  }
  if (report.next_actions.resume_idle_workers.length > 0) {
    lines.push(`Resume idle: ${report.next_actions.resume_idle_workers.map((r) => `${r.id}->${r.owner_session_id}`).join(", ")}`);
  }
  if (report.next_actions.dispatch_ready.length > 0) {
    lines.push(`Dispatch ready: ${report.next_actions.dispatch_ready.map((d) => `${d.id}(${d.priority})`).join(", ")}`);
  }
  if (report.skipped_duplicates.length > 0) {
    lines.push(`Skipped duplicates: ${report.skipped_duplicates.map((d) => `${d.id}->${d.existing_session_id}`).join(", ")}`);
  }
  if (report.next_actions.pending_user_decisions.length > 0) {
    const prefix = report.next_actions.drain_autonomous_before_ask_user
      ? "Pending decisions (AFTER draining autonomous actions above)"
      : "Pending decisions";
    lines.push(
      `${prefix}: ${report.next_actions.pending_user_decisions.map((p) => {
        const parts = [p.id || "unclaimed"];
        if (p.owner_session_id) parts.push(`owner=${p.owner_session_id}`);
        if (p.requesting_session_id && p.requesting_session_id !== p.owner_session_id) {
          parts.push(`requester=${p.requesting_session_id}`);
        }
        if (p.request_id) parts.push(`req=${p.request_id}`);
        return `${parts.join(" ")} [${p.action}]`;
      }).join(", ")}`,
    );
  }
  if (report.confirmed_decisions.length > 0) {
    lines.push(
      `Confirmed decisions (${report.confirmed_decisions.length}): ${report.confirmed_decisions.map((d) => {
        const scopeParts = [d.approval_scope];
        if (d.target_repo) scopeParts.push(d.target_repo);
        if (d.queue_item_id) scopeParts.push(`item=${d.queue_item_id}`);
        const cStr = d.constraints && Object.keys(d.constraints).length > 0 ? ` constraints=${JSON.stringify(d.constraints)}` : "";
        const expStr = d.expires_at ? ` exp=${d.expires_at}` : "";
        return `${d.id}:${d.scope_key}(${scopeParts.join(",")})=${d.decision}${cStr}${expStr}`;
      }).join("; ")}`,
    );
  }
  return lines.join("\n");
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

function parseBoolFlag(val, flagName = "flag") {
  if (val === true) return true;
  if (val === false || val === undefined || val === null) return false;
  const text = String(val).trim().toLowerCase();
  if (text === "true" || text === "1" || text === "yes") return true;
  if (text === "false" || text === "0" || text === "no") return false;
  throw new ProjectStateError(
    `Invalid boolean value "${val}" for --${flagName} (expected true/false)`,
    "INVALID_BOOLEAN_FLAG",
  );
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === "EPERM";
  }
}

function withJsonFileLock(resolvedPath, fn) {
  const lockPath = `${resolvedPath}.lock`;
  mkdirSync(path.dirname(resolvedPath), { recursive: true });
  const ownerToken = randomUUID();
  let lockFd = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      lockFd = openSync(lockPath, "wx");
      writeFileSync(lockFd, JSON.stringify({ pid: process.pid, token: ownerToken, at: Date.now() }), "utf8");
      break;
    } catch (error) {
      if (error?.code !== "EEXIST" || attempt === 1) {
        throw new ProjectStateError(
          `Could not acquire JSON state lock "${lockPath}": ${error?.message || error}`,
          "JSON_LOCK_BUSY",
        );
      }
      // For readable lock metadata with a valid PID, reclaim ONLY when that PID is dead.
      // Reserve the >30s age fallback strictly for unreadable/corrupt metadata.
      let stale = false;
      try {
        const info = statSync(lockPath);
        let parsedLock = null;
        try {
          parsedLock = JSON.parse(readFileSync(lockPath, "utf8"));
        } catch {
          parsedLock = null;
        }
        if (parsedLock && Number.isInteger(parsedLock.pid)) {
          stale = !isPidAlive(parsedLock.pid);
        } else {
          stale = Date.now() - info.mtimeMs > 30000;
        }
      } catch {
        stale = false;
      }
      if (!stale) {
        throw new ProjectStateError(
          `JSON state lock "${lockPath}" is held by an active writer`,
          "JSON_LOCK_BUSY",
        );
      }
      try { rmSync(lockPath, { force: true }); } catch { /* retry */ }
    }
  }
  try {
    return fn();
  } finally {
    if (lockFd !== null) {
      try { closeSync(lockFd); } catch { /* ignore */ }
      try {
        const current = JSON.parse(readFileSync(lockPath, "utf8"));
        if (current?.token === ownerToken && current?.pid === process.pid) {
          rmSync(lockPath, { force: true });
        }
      } catch {
        /* do not unlink if another owner replaced the lock */
      }
    }
  }
}

function withJsonAsDb(jsonPath, fn, { readOnly = false } = {}) {
  if (!jsonPath) throw new ProjectStateError("Missing --json <path>", "MISSING_STORE_PATH");
  const resolved = path.resolve(jsonPath);

  const execute = () => {
    const db = new DatabaseSync(":memory:");
    try {
      const ts = new Date().toISOString();
      let raw = null;
      if (existsSync(resolved)) {
        raw = JSON.parse(readFileSync(resolved, "utf8"));
      } else if (readOnly) {
        throw new ProjectStateError(`JSON state file not found: ${resolved}`, "STORE_NOT_FOUND");
      } else {
        raw = emptyJsonState(ts);
      }

      migrateProjectDb(db, { now: () => ts });
      const insCfg = db.prepare("INSERT OR REPLACE INTO project_config (key, value, updated_at) VALUES (?, ?, ?)");
      if (Array.isArray(raw.project_config)) {
        for (const entry of raw.project_config) {
          if (entry?.key) insCfg.run(String(entry.key), stringifyConfigValue(entry.value), String(entry.updated_at || ts));
        }
      } else {
        for (const [k, v] of Object.entries(raw.project_config ?? {})) {
          if (v && typeof v === "object" && Object.hasOwn(v, "value")) {
            insCfg.run(k, stringifyConfigValue(v.value), String(v.updated_at || ts));
          } else {
            insCfg.run(k, stringifyConfigValue(v), ts);
          }
        }
      }
      const insQ = db.prepare(
        `INSERT INTO project_queue
         (id, title, description, kind, priority, target_repo, predicted_surfaces, ratchet, status, depends_on, owner_session_id, local_commit, issue_ref, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const q of Array.isArray(raw.project_queue) ? raw.project_queue : []) {
        const n = normalizeJsonQueueItem(q, ts);
        const depsRaw = n.depends_on_malformed ? String(n.depends_on) : JSON.stringify(n.depends_on);
        insQ.run(
          n.id, n.title, n.description, n.kind, n.priority, n.target_repo,
          JSON.stringify(n.predicted_surfaces), n.ratchet, n.status,
          depsRaw, n.owner_session_id, n.local_commit, n.issue_ref, n.updated_at,
        );
      }
      const insD = db.prepare(
        `INSERT OR REPLACE INTO project_decisions
         (id, queue_item_id, target_repo, scope_key, approval_scope, owner_session_id, requesting_session_id, request_id, question, decision, rationale, constraints_json, expires_at, source, status, superseded_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const d of Array.isArray(raw.project_decisions) ? raw.project_decisions : []) {
        insD.run(
          String(d.id ?? ""), String(d.queue_item_id ?? ""), String(d.target_repo ?? ""),
          String(d.scope_key ?? ""), String(d.approval_scope ?? "task"),
          String(d.owner_session_id ?? ""), String(d.requesting_session_id ?? ""),
          String(d.request_id ?? ""), String(d.question ?? ""), String(d.decision ?? ""),
          String(d.rationale ?? ""), typeof d.constraints_json === "string" ? d.constraints_json : JSON.stringify(d.constraints ?? {}),
          String(d.expires_at ?? ""), String(d.source ?? "ask_user"), String(d.status ?? "pending"),
          String(d.superseded_by ?? ""), String(d.created_at || ts), String(d.updated_at || ts),
        );
      }
      const insL = db.prepare(
        `INSERT OR REPLACE INTO project_locks
         (resource_key, lock_kind, target_repo, queue_item_id, holder_session_id, expected_base_oid, head_oid, acquired_at, heartbeat_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const l of Array.isArray(raw.project_locks) ? raw.project_locks : []) {
        insL.run(
          String(l.resource_key ?? ""), String(l.lock_kind ?? "merge"), String(l.target_repo ?? ""),
          String(l.queue_item_id ?? ""), String(l.holder_session_id ?? ""),
          String(l.expected_base_oid ?? ""), String(l.head_oid ?? ""),
          String(l.acquired_at || ts), String(l.heartbeat_at || ts), String(l.expires_at ?? ""),
        );
      }

      const result = fn(db);

      if (!readOnly) {
        const cfgOut = {};
        for (const row of db.prepare("SELECT key, value, updated_at FROM project_config ORDER BY key").all()) {
          cfgOut[String(row.key)] = { value: String(row.value), updated_at: String(row.updated_at) };
        }
        const history = Array.isArray(raw.schema_history) ? [...raw.schema_history] : [];
        if (!history.some((h) => h?.version === SCHEMA_VERSION)) {
          history.push({
            version: SCHEMA_VERSION,
            applied_at: ts,
            migrated_from: Number.isInteger(raw.schema_version) ? raw.schema_version : 1,
            notes: "Migrated JSON state to canonical v2 schema",
          });
        }
        const nextState = {
          ...raw,
          schema_version: SCHEMA_VERSION,
          schema_history: history,
          project_config: cfgOut,
          project_queue: listQueueItems(db).map(({ depends_on_malformed, depends_on_raw, ...rest }) => ({
            ...rest,
            depends_on: depends_on_malformed ? depends_on_raw : rest.depends_on,
          })),
          project_decisions: db.prepare("SELECT * FROM project_decisions ORDER BY updated_at DESC, id ASC").all(),
          project_locks: listLocks(db),
        };
        writeJsonAtomic(resolved, nextState);
      }
      return result;
    } finally {
      try { db.close(); } catch { /* ignore */ }
    }
  };

  return readOnly ? execute() : withJsonFileLock(resolved, execute);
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
        "lock-list",
        "lock-acquire",
        "lock-release",
        "lock-reconcile",
        "recover",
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

  const rawSessions = flags["sessions-file"]
    ? JSON.parse(readFileSync(path.resolve(String(flags["sessions-file"])), "utf8"))
    : flags["sessions-json"]
      ? JSON.parse(String(flags["sessions-json"]))
      : undefined;
  const rawCatalog = flags["catalog-file"]
    ? JSON.parse(readFileSync(path.resolve(String(flags["catalog-file"])), "utf8"))
    : undefined;
  const sessions = normalizeSessionsInput(rawSessions, rawCatalog);
  const dryRun = parseBoolFlag(flags["dry-run"], "dry-run");
  const releaseStale = parseBoolFlag(flags["release-stale"], "release-stale");

  if (flags.json) {
    const jsonPath = path.resolve(String(flags.json));
    if (command === "validate") return validateJsonStateFile(jsonPath);
    if (command === "migrate") return withJsonFileLock(jsonPath, () => migrateJsonStateFile(jsonPath));
    if (command === "recover") {
      const runRecover = () => {
        const report = recoverJsonStateFile(jsonPath, { sessions, apply: !dryRun });
        return flags.format === "compact" ? { ok: true, summary: formatCompactRecovery(report) } : report;
      };
      return dryRun ? runRecover() : withJsonFileLock(jsonPath, runRecover);
    }
  }

  const runStore = (fn, opts = {}) =>
    flags.json
      ? withJsonAsDb(String(flags.json), fn, opts)
      : withDb(flags.db ? path.resolve(String(flags.db)) : "", fn, opts);

  if (command === "validate") {
    return runStore((db) => validateProjectDb(db), { readOnly: true });
  }
  if (command === "migrate") {
    return runStore((db) => migrateProjectDb(db));
  }
  if (command === "recover") {
    return runStore(
      (db) => {
        const report = recoverProjectDb(db, { sessions, apply: !dryRun });
        return flags.format === "compact" ? { ok: true, summary: formatCompactRecovery(report) } : report;
      },
      { readOnly: dryRun },
    );
  }
  if (command === "config-get") {
    return runStore((db) => ({ ok: true, config: getConfigMap(db) }), { readOnly: true });
  }
  if (command === "config-set") {
    if (!flags.key) throw new ProjectStateError("config-set requires --key and --value", "MISSING_ARGUMENT");
    return runStore((db) => {
      migrateProjectDb(db);
      return { ok: true, config: setConfigEntries(db, { [flags.key]: flags.value ?? "" }) };
    });
  }
  if (command === "queue-list") {
    return runStore((db) => ({ ok: true, items: listQueueItems(db) }), { readOnly: true });
  }
  if (command === "queue-upsert") {
    if (!flags.item) throw new ProjectStateError("queue-upsert requires --item '<json>'", "MISSING_ARGUMENT");
    const parsed = JSON.parse(String(flags.item));
    return runStore((db) => {
      migrateProjectDb(db);
      return { ok: true, item: upsertQueueItem(db, parsed) };
    });
  }
  if (command === "decision-list") {
    return runStore(
      (db) => ({ ok: true, decisions: listDecisions(db, { status: flags.status || null }) }),
      { readOnly: true },
    );
  }
  if (command === "decision-check") {
    if (!flags.input) throw new ProjectStateError("decision-check requires --input '<json>'", "MISSING_ARGUMENT");
    const parsed = JSON.parse(String(flags.input));
    return runStore((db) => checkDecisionBeforeAsking(db, parsed, { sessions }), { readOnly: true });
  }
  if (command === "decision-claim") {
    if (!flags.input) throw new ProjectStateError("decision-claim requires --input '<json>'", "MISSING_ARGUMENT");
    const parsed = JSON.parse(String(flags.input));
    return runStore((db) => {
      migrateProjectDb(db);
      return claimPendingDecision(db, parsed, { sessions });
    });
  }
  if (command === "decision-resolve") {
    if (!flags.input) throw new ProjectStateError("decision-resolve requires --input '<json>'", "MISSING_ARGUMENT");
    const parsed = JSON.parse(String(flags.input));
    return runStore((db) => {
      migrateProjectDb(db);
      return resolveDecision(db, parsed, { sessions });
    });
  }
  if (command === "decision-supersede") {
    if (!flags.input) throw new ProjectStateError("decision-supersede requires --input '<json>'", "MISSING_ARGUMENT");
    const parsed = JSON.parse(String(flags.input));
    return runStore((db) => {
      migrateProjectDb(db);
      return supersedeDecision(db, parsed);
    });
  }
  if (command === "decision-revoke") {
    if (!flags.input) throw new ProjectStateError("decision-revoke requires --input '<json>'", "MISSING_ARGUMENT");
    const parsed = JSON.parse(String(flags.input));
    return runStore((db) => {
      migrateProjectDb(db);
      return revokeDecision(db, parsed);
    });
  }
  if (command === "lock-list") {
    return runStore((db) => ({ ok: true, locks: listLocks(db) }), { readOnly: true });
  }
  if (command === "lock-acquire") {
    if (!flags.input) throw new ProjectStateError("lock-acquire requires --input '<json>'", "MISSING_ARGUMENT");
    const parsed = JSON.parse(String(flags.input));
    return runStore((db) => {
      migrateProjectDb(db);
      return acquireLock(db, parsed, { sessions });
    });
  }
  if (command === "lock-release") {
    if (!flags.input) throw new ProjectStateError("lock-release requires --input '<json>'", "MISSING_ARGUMENT");
    const parsed = JSON.parse(String(flags.input));
    return runStore((db) => releaseLock(db, parsed));
  }
  if (command === "lock-reconcile") {
    return runStore(
      (db) => reconcileLocks(db, { sessions, releaseStale }),
      { readOnly: !releaseStale },
    );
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

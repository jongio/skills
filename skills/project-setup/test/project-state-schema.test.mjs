import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  SCHEMA_VERSION,
  assertNoSecrets,
  getConfigMap,
  listQueueItems,
  migrateJsonStateFile,
  migrateProjectDb,
  setConfigEntries,
  upsertQueueItem,
  validateJsonStateFile,
  validateProjectDb,
} from "../scripts/project-state.mjs";
import { readProjectQueueFromDb } from "../../create-session-board-canvas/runtime/queue-source.mjs";

const SCRIPT_PATH = fileURLToPath(new URL("../scripts/project-state.mjs", import.meta.url));
const FIXED_NOW = () => "2026-12-15T20:00:00.000Z";

function makeTempDir(t, prefix = "project-state-schema-") {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function seedLegacyRcaDb(db) {
  db.exec(`
    -- Legacy wide-column project_config (lacks key/value columns; caused project_config.key error)
    CREATE TABLE project_config (
      id INTEGER PRIMARY KEY,
      delivery_mode TEXT,
      merge_policy TEXT,
      max_parallel_workers TEXT,
      worker_agent TEXT,
      updated_at TEXT
    );
    INSERT INTO project_config (id, delivery_mode, merge_policy, max_parallel_workers, worker_agent, updated_at)
    VALUES (1, 'local-main', 'auto', '4', 'jongio-skills:dev', '2026-12-10T10:00:00.000Z');

    -- Legacy project_queue missing description, owner_session_id, local_commit, issue_ref, updated_at
    -- and using legacy worker_session_id alias
    CREATE TABLE project_queue (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      kind TEXT DEFAULT 'feature',
      priority TEXT DEFAULT 'P1',
      target_repo TEXT DEFAULT '',
      predicted_surfaces TEXT DEFAULT '[]',
      ratchet INTEGER DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'queued',
      depends_on TEXT DEFAULT '[]',
      worker_session_id TEXT DEFAULT ''
    );
    INSERT INTO project_queue (id, title, kind, priority, target_repo, predicted_surfaces, status, depends_on, worker_session_id)
    VALUES
      ('Q-01', 'Fix header contrast', 'ux', 'P0', 'example-org/sample-web', '["src/Header.tsx"]', 'in_progress', '[]', 'sess-worker-1'),
      ('Q-02', 'Wire billing webhook', 'feature', 'P1', 'example-org/sample-api', '["src/billing.ts"]', 'blocked', '["Q-01"]', '');

    -- Legacy project_queue_context side table holding item descriptions
    CREATE TABLE project_queue_context (
      queue_id TEXT PRIMARY KEY,
      context TEXT NOT NULL
    );
    INSERT INTO project_queue_context (queue_id, context)
    VALUES ('Q-01', 'Ensure WCAG AA contrast on light theme header buttons.');

    -- Legacy ad-hoc device_waitlist with requested_at (NOT queued_at)
    CREATE TABLE device_waitlist (
      id INTEGER PRIMARY KEY,
      device TEXT NOT NULL,
      session_id TEXT NOT NULL,
      requested_at TEXT NOT NULL
    );
    INSERT INTO device_waitlist (id, device, session_id, requested_at)
    VALUES (1, 'sample-device-a', 'sess-worker-1', '2026-12-15T18:00:00.000Z');
  `);
}

test("fresh database migrates cleanly to canonical v2 schema and validates with zero errors", () => {
  const db = new DatabaseSync(":memory:");
  try {
    const before = validateProjectDb(db);
    assert.equal(before.valid, false);
    assert.equal(before.schemaVersion, 0);
    assert.equal(before.missingTables.length, 5);

    const res = migrateProjectDb(db, { now: FIXED_NOW });
    assert.equal(res.ok, true);
    assert.equal(res.schemaVersion, SCHEMA_VERSION);
    assert.equal(res.migratedFrom, 0);
    assert.equal(res.validation.valid, true);
    assert.deepEqual(res.validation.missingTables, []);
    assert.deepEqual(res.validation.missingColumns, {});
    assert.deepEqual(res.validation.wrongShapes, []);
  } finally {
    db.close();
  }
});

test("legacy RCA database migrates wide-column config, missing columns, context backfill, and preserves device_waitlist", () => {
  const db = new DatabaseSync(":memory:");
  try {
    seedLegacyRcaDb(db);

    // Validation catches every observed RCA mismatch before migration
    const before = validateProjectDb(db);
    assert.equal(before.valid, false);
    assert.equal(before.schemaVersion, 1);
    assert.equal(before.wrongShapes.length, 1);
    assert.match(before.wrongShapes[0], /wide-column legacy layout/);
    assert.ok(before.missingColumns.project_queue.includes("description"));
    assert.ok(before.missingColumns.project_queue.includes("owner_session_id"));
    assert.ok(before.warnings.some((w) => w.includes("device_waitlist") && w.includes("requested_at")));

    // Migrate transactionally
    const migrated = migrateProjectDb(db, { now: FIXED_NOW });
    assert.equal(migrated.validation.valid, true);
    assert.equal(migrated.schemaVersion, SCHEMA_VERSION);
    assert.equal(migrated.migratedFrom, 1);

    // 1. project_config.key works and preserved all wide-column settings
    const cfg = getConfigMap(db);
    assert.equal(cfg.delivery_mode, "local-main");
    assert.equal(cfg.merge_policy, "auto");
    assert.equal(cfg.max_parallel_workers, "4");
    assert.equal(cfg.worker_agent, "jongio-skills:dev");
    assert.equal(Object.hasOwn(cfg, "id"), false);

    // 2. project_queue.description backfilled from project_queue_context and owner_session_id from worker_session_id
    const items = listQueueItems(db);
    assert.equal(items.length, 2);
    const q1 = items.find((i) => i.id === "Q-01");
    const q2 = items.find((i) => i.id === "Q-02");
    assert.equal(q1.description, "Ensure WCAG AA contrast on light theme header buttons.");
    assert.equal(q1.owner_session_id, "sess-worker-1");
    assert.deepEqual(q2.depends_on, ["Q-01"]);

    // Legacy project_queue_context preserved intact
    const ctxCount = db.prepare("SELECT COUNT(*) AS cnt FROM project_queue_context").get().cnt;
    assert.equal(ctxCount, 1);

    // 3. device_waitlist preserved intact WITHOUT blindly adding queued_at
    const waitlistCols = db.prepare("PRAGMA table_info(device_waitlist)").all().map((c) => c.name);
    assert.ok(waitlistCols.includes("requested_at"));
    assert.equal(waitlistCols.includes("queued_at"), false, "must not blindly add queued_at to device_waitlist");
    const waitlistRows = db.prepare("SELECT COUNT(*) AS cnt FROM device_waitlist").get().cnt;
    assert.equal(waitlistRows, 1);
  } finally {
    db.close();
  }
});

test("repeated /project-setup migrations are idempotent and preserve queue, config, decisions, locks, and history", () => {
  const db = new DatabaseSync(":memory:");
  try {
    migrateProjectDb(db, { now: FIXED_NOW });
    setConfigEntries(db, { delivery_mode: "pr", merge_policy: "ask" }, { now: FIXED_NOW });
    upsertQueueItem(
      db,
      {
        id: "Q-10",
        title: "Add regression ratchet",
        description: "Verify ASCII punctuation in CI",
        priority: "P1",
        target_repo: "example-org/sample-app",
        status: "in_progress",
        owner_session_id: "sess-10",
      },
      { now: FIXED_NOW },
    );
    db.prepare(
      `INSERT INTO project_decisions (id, queue_item_id, target_repo, scope_key, approval_scope, question, decision, status, created_at, updated_at)
       VALUES ('D-01', 'Q-10', 'example-org/sample-app', 'ci:ratchet', 'repo', 'Enable ratchet in CI?', 'yes', 'resolved', ?, ?)`,
    ).run(FIXED_NOW(), FIXED_NOW());
    db.prepare(
      `INSERT INTO project_locks (resource_key, lock_kind, target_repo, queue_item_id, holder_session_id, acquired_at, heartbeat_at)
       VALUES ('merge:example-org/sample-app', 'merge', 'example-org/sample-app', 'Q-10', 'sess-10', ?, ?)`,
    ).run(FIXED_NOW(), FIXED_NOW());

    // Re-run migration multiple times and update one config key
    const second = migrateProjectDb(db, { now: FIXED_NOW });
    const third = migrateProjectDb(db, { now: FIXED_NOW });
    setConfigEntries(db, { delivery_mode: "local-main" }, { now: FIXED_NOW });

    assert.equal(second.validation.valid, true);
    assert.equal(third.validation.valid, true);
    assert.deepEqual(third.actions, []);
    assert.equal(getConfigMap(db).delivery_mode, "local-main");
    assert.equal(getConfigMap(db).merge_policy, "ask");
    assert.equal(listQueueItems(db).length, 1);
    assert.equal(listQueueItems(db)[0].owner_session_id, "sess-10");
    assert.equal(db.prepare("SELECT COUNT(*) AS cnt FROM project_decisions").get().cnt, 1);
    assert.equal(db.prepare("SELECT COUNT(*) AS cnt FROM project_locks").get().cnt, 1);
    assert.equal(db.prepare("SELECT COUNT(*) AS cnt FROM project_schema_meta").get().cnt, 1);
  } finally {
    db.close();
  }
});

test("interrupted migration rolls back transaction cleanly with explicit failure reporting and retries safely", () => {
  const db = new DatabaseSync(":memory:");
  try {
    seedLegacyRcaDb(db);

    assert.throws(
      () => migrateProjectDb(db, { now: FIXED_NOW, _failAfterStep: "after_project_queue" }),
      (err) => {
        assert.equal(err.code, "MIGRATION_INTERRUPTED");
        assert.match(err.message, /rolled back cleanly/);
        return true;
      },
    );

    // Pre-migration wide-column project_config and missing columns must remain untouched after rollback
    const afterRollback = validateProjectDb(db);
    assert.equal(afterRollback.valid, false);
    assert.equal(afterRollback.wrongShapes.length, 1);
    assert.ok(afterRollback.missingColumns.project_queue.includes("description"));
    assert.ok(afterRollback.missingTables.includes("project_decisions"));

    // Retry succeeds cleanly with zero lost data
    const recovered = migrateProjectDb(db, { now: FIXED_NOW });
    assert.equal(recovered.validation.valid, true);
    assert.equal(getConfigMap(db).delivery_mode, "local-main");
    assert.equal(listQueueItems(db).length, 2);
  } finally {
    db.close();
  }
});

test("secret guard blocks persisting tokens or credentials in config or queue", () => {
  assert.throws(
    () => assertNoSecrets("ghp_1234567890abcdefghij1234567890", "project_config.token"),
    (err) => err.code === "SECRET_REJECTED",
  );
  assert.throws(
    () => assertNoSecrets("password=superSecretValue99", "project_decisions.rationale"),
    (err) => err.code === "SECRET_REJECTED",
  );
  // Sensitive config key names and JSON-quoted credential keys fail closed
  assert.throws(
    () => assertNoSecrets("plain-value-without-prefix", "project_config.password"),
    (err) => err.code === "SECRET_REJECTED",
  );
  assert.throws(
    () => assertNoSecrets('{"api_key":"my-secret-value"}', "project_config.extra"),
    (err) => err.code === "SECRET_REJECTED",
  );
  // Normal non-secret paths and repo slugs pass cleanly
  assert.doesNotThrow(() =>
    assertNoSecrets("example-org/sample-repo delivery_mode=pr", "project_config.summary"),
  );
});

test("validateProjectDb rejects legacy tables missing required PRIMARY KEY constraints", () => {
  const db = new DatabaseSync(":memory:");
  try {
    migrateProjectDb(db, { now: FIXED_NOW });
    db.exec(`
      DROP TABLE project_config;
      CREATE TABLE project_config (key TEXT, value TEXT NOT NULL, updated_at TEXT NOT NULL);
    `);
    const v = validateProjectDb(db);
    assert.equal(v.valid, false);
    assert.ok(v.wrongShapes.some((s) => s.includes("PRIMARY KEY")));
  } finally {
    db.close();
  }
});

test("JSON project-state.json backend supports legacy migration, atomic rollback, and CLI parity", (t) => {
  const dir = makeTempDir(t);
  const jsonPath = path.join(dir, "project-state.json");
  const legacyPayload = {
    project_config: { delivery_mode: "pr", max_parallel_workers: "auto" },
    project_queue: [
      { id: "Q-01", title: "Repository-rooted task", worker_session_id: "thread-1", status: "in_progress" },
    ],
  };
  writeFileSync(jsonPath, JSON.stringify(legacyPayload, null, 2), "utf8");

  const before = validateJsonStateFile(jsonPath);
  assert.equal(before.valid, false);
  assert.ok(before.missingTables.includes("project_decisions"));
  assert.ok(before.missingColumns.project_queue.includes("owner_session_id"));

  // Interrupted JSON write preserves original file untouched
  assert.throws(
    () => migrateJsonStateFile(jsonPath, { now: FIXED_NOW, _failAfterStep: "before_json_rename" }),
    (err) => err.code === "MIGRATION_INTERRUPTED",
  );
  assert.equal(JSON.parse(readFileSync(jsonPath, "utf8")).schema_version, undefined);

  // Real migration succeeds and preserves all entries
  const migrated = migrateJsonStateFile(jsonPath, { now: FIXED_NOW });
  assert.equal(migrated.validation.valid, true);
  const saved = JSON.parse(readFileSync(jsonPath, "utf8"));
  assert.equal(saved.schema_version, SCHEMA_VERSION);
  assert.equal(saved.project_config.delivery_mode.value, "pr");
  assert.equal(saved.project_queue[0].owner_session_id, "thread-1");
  assert.equal(saved.project_queue[0].description, "");

  // CLI smoke check on SQLite DB
  const dbPath = path.join(dir, "session.db");
  const cliMigrate = spawnSync(process.execPath, [SCRIPT_PATH, "migrate", "--db", dbPath], {
    encoding: "utf8",
  });
  assert.equal(cliMigrate.status, 0, cliMigrate.stderr);
  assert.equal(JSON.parse(cliMigrate.stdout).validation.valid, true);

  const cliSet = spawnSync(
    process.execPath,
    [SCRIPT_PATH, "config-set", "--db", dbPath, "--key", "delivery_mode", "--value", "pr"],
    { encoding: "utf8" },
  );
  assert.equal(cliSet.status, 0, cliSet.stderr);
  assert.equal(JSON.parse(cliSet.stdout).config.delivery_mode, "pr");

  // --dry-run=true opens read-only (does not create a missing DB) and --format=compact omits full report
  const missingDb = path.join(dir, "never-created.db");
  const dryMissing = spawnSync(
    process.execPath,
    [SCRIPT_PATH, "recover", "--db", missingDb, "--dry-run=true"],
    { encoding: "utf8" },
  );
  assert.notEqual(dryMissing.status, 0);
  const compactOut = spawnSync(
    process.execPath,
    [SCRIPT_PATH, "recover", "--db", dbPath, "--dry-run=true", "--format=compact"],
    { encoding: "utf8" },
  );
  assert.equal(compactOut.status, 0, compactOut.stderr);
  const compactParsed = JSON.parse(compactOut.stdout);
  assert.equal(typeof compactParsed.summary, "string");
  assert.equal(Object.hasOwn(compactParsed, "report"), false);

  // JSON CLI mutation parity (config-set)
  const jsonSet = spawnSync(
    process.execPath,
    [SCRIPT_PATH, "config-set", "--json", jsonPath, "--key", "merge_policy", "--value", "auto"],
    { encoding: "utf8" },
  );
  assert.equal(jsonSet.status, 0, jsonSet.stderr);
  assert.equal(JSON.parse(jsonSet.stdout).config.merge_policy, "auto");
});

test("Session Board queue-source reads unmigrated legacy DB with project_queue_context fallback", () => {
  const db = new DatabaseSync(":memory:");
  try {
    seedLegacyRcaDb(db);
    const result = readProjectQueueFromDb(db);
    assert.equal(result.hasTable, true);
    assert.equal(result.rows.length, 2);
    const q1 = result.rows.find((r) => r.id === "queue:Q-01");
    assert.ok(q1);
    assert.match(q1.description, /Ensure WCAG AA contrast on light theme header buttons/);
  } finally {
    db.close();
  }
});

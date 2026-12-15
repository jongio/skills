# Project Database Schema v2 and Canonical Queries

This file is the authoritative schema and query contract shared by
`project-setup`, `queue`, coordinators, and the Session Board reader. Treat
durable database state as authoritative after compactions, restarts, or model
changes; never guess column names from memory.

## Authoritative v2 Schema

All five tables are created and migrated transactionally (`BEGIN IMMEDIATE` /
`COMMIT`, full `ROLLBACK` on failure) by:

```sh
node <project-setup-dir>/scripts/project-state.mjs migrate --db <session.db>
node <project-setup-dir>/scripts/project-state.mjs validate --db <session.db>
```

On hosts without session SQLite (such as Codex or plain CLI), pass
`--json <git-common-dir>/project-state.json` to store the exact same v2
structure atomically without touching tracked repository files.

### 1. `project_schema_meta`

```sql
CREATE TABLE IF NOT EXISTS project_schema_meta (
  version INTEGER PRIMARY KEY,
  applied_at TEXT NOT NULL,
  migrated_from INTEGER DEFAULT 0,
  notes TEXT DEFAULT ''
);
```

### 2. `project_config`

Canonical layout is key-value (`key`, `value`, `updated_at`).

```sql
CREATE TABLE IF NOT EXISTS project_config (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT ''
);
```

### 3. `project_queue`

```sql
CREATE TABLE IF NOT EXISTS project_queue (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  description TEXT DEFAULT '',
  kind TEXT DEFAULT 'feature',
  priority TEXT DEFAULT 'P1',
  target_repo TEXT DEFAULT '',
  predicted_surfaces TEXT DEFAULT '[]',
  ratchet INTEGER DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'queued',
  depends_on TEXT DEFAULT '[]',
  owner_session_id TEXT DEFAULT '',
  local_commit TEXT DEFAULT '',
  issue_ref TEXT DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT ''
);
```

Valid `status` values: `queued`, `in_progress`, `ready_to_merge`, `blocked`,
`done`, `cancelled`.

### 4. `project_decisions`

```sql
CREATE TABLE IF NOT EXISTS project_decisions (
  id TEXT PRIMARY KEY,
  queue_item_id TEXT DEFAULT '',
  target_repo TEXT DEFAULT '',
  scope_key TEXT NOT NULL DEFAULT '',
  approval_scope TEXT NOT NULL DEFAULT 'task',
  owner_session_id TEXT DEFAULT '',
  requesting_session_id TEXT DEFAULT '',
  request_id TEXT DEFAULT '',
  question TEXT NOT NULL DEFAULT '',
  decision TEXT DEFAULT '',
  rationale TEXT DEFAULT '',
  constraints_json TEXT DEFAULT '{}',
  expires_at TEXT DEFAULT '',
  source TEXT DEFAULT 'ask_user',
  status TEXT NOT NULL DEFAULT 'pending',
  superseded_by TEXT DEFAULT '',
  created_at TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT ''
);
```

Valid `status` values: `pending`, `resolved`, `superseded`, `revoked`.
Valid `approval_scope` values: `task`, `repo`, `project`, `release`,
`destructive`.

### 5. `project_locks`

```sql
CREATE TABLE IF NOT EXISTS project_locks (
  resource_key TEXT PRIMARY KEY,
  lock_kind TEXT NOT NULL DEFAULT 'merge',
  target_repo TEXT NOT NULL DEFAULT '',
  queue_item_id TEXT DEFAULT '',
  holder_session_id TEXT NOT NULL DEFAULT '',
  expected_base_oid TEXT DEFAULT '',
  head_oid TEXT DEFAULT '',
  acquired_at TEXT NOT NULL DEFAULT '',
  heartbeat_at TEXT NOT NULL DEFAULT '',
  expires_at TEXT DEFAULT ''
);
```

## Contracts for Legacy / Observed RCA Column Mismatches

Do not blindly add columns to accommodate broken queries. Apply these exact
contracts:

1. **`project_config.key` (legacy wide-column `project_config`):** Older
   Projects stored config in one row with named columns (`delivery_mode`,
   `merge_policy`, etc.) and no `key` column. `migrate` detects the wide-column
   shape inside a transaction, pivots every non-null column into canonical
   `(key, value, updated_at)` rows, and swaps the table atomically with zero
   data loss. Never run `SELECT key, value FROM project_config` before
   validating/migrating to v2.
2. **`project_queue.description` vs. `project_queue_context`:** Canonical
   details live in `project_queue.description`. When migrating a legacy DB
   lacking `description`, `migrate` adds `description TEXT DEFAULT ''` and
   backfills empty descriptions from `project_queue_context` if present,
   preserving `project_queue_context` intact.
3. **`project_queue.owner_session_id`:** Canonical worker ownership lives in
   `project_queue.owner_session_id`. When migrating a legacy DB missing that
   column, `migrate` adds `owner_session_id TEXT DEFAULT ''` and backfills from
   legacy `worker_session_id` or `session_id` columns if present.
4. **`device_waitlist.queued_at` vs. `requested_at`:** `device_waitlist` is an
   ad-hoc non-canonical side table whose actual timestamp column was
   `requested_at`. Never add `queued_at` and never query `device_waitlist` in
   new workflow steps. `validate`/`migrate` preserves any legacy
   `device_waitlist` rows untouched, reports its exact columns as a warning,
   and directs coordinators to serialize shared devices via `project_queue` +
   `depends_on` or `project_locks`.

## Canonical Shared SQL Queries (v2 Verified DB)

Run `validate` (or `migrate`) once on setup/resume/post-compaction; once v2 is
verified, use these exact queries instead of ad-hoc `PRAGMA` loops:

```sql
-- Check schema version
SELECT MAX(version) AS schema_version FROM project_schema_meta;

-- Read all config
SELECT key, value, updated_at FROM project_config ORDER BY key;

-- Upsert one config entry
INSERT INTO project_config (key, value, updated_at)
VALUES (?, ?, ?)
ON CONFLICT(key) DO UPDATE SET
  value = excluded.value,
  updated_at = excluded.updated_at;

-- Read active queue items in priority + FIFO order
SELECT id, title, description, kind, priority, target_repo, predicted_surfaces,
       ratchet, status, depends_on, owner_session_id, local_commit, issue_ref,
       updated_at
FROM project_queue
WHERE status NOT IN ('done', 'cancelled')
ORDER BY
  CASE priority WHEN 'P0' THEN 0 WHEN 'P1' THEN 1 WHEN 'P2' THEN 2 ELSE 3 END,
  updated_at ASC,
  id ASC;

-- Read active (pending or resolved) decisions
SELECT id, queue_item_id, target_repo, scope_key, approval_scope,
       owner_session_id, requesting_session_id, request_id, question,
       decision, rationale, constraints_json, expires_at, source, status,
       updated_at
FROM project_decisions
WHERE status IN ('pending', 'resolved')
ORDER BY updated_at DESC;

-- Read active merge/resource locks
SELECT resource_key, lock_kind, target_repo, queue_item_id, holder_session_id,
       expected_base_oid, head_oid, acquired_at, heartbeat_at, expires_at
FROM project_locks
ORDER BY acquired_at ASC;
```

## Safe Upgrade Instructions for Existing Projects

1. Run read-only validation first to inspect legacy tables and missing columns:
   ```sh
   node <project-setup-dir>/scripts/project-state.mjs validate --db <session.db>
   ```
2. Run transactional migration (or re-run `/project-setup`), which preserves
   all existing `project_queue` items, ownership, dependencies, config,
   decisions, locks, and legacy tables without recreating the Project:
   ```sh
   node <project-setup-dir>/scripts/project-state.mjs migrate --db <session.db>
   ```
3. Confirm `validation.valid === true` and `schemaVersion === 2`. If migration
   reports an error, the transaction rolled back automatically and the database
   remains in its pre-migration state.

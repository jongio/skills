# Release records

`project_releases` is the Project's machine-readable release history. Dashboards and companion apps read it
read-only from the coordinator's session SQLite, or from the `project_releases` array in
`<git-common-dir>/project-state.json`, without calling a skill. Keep it accurate; never invent dates or versions.

## Schema

Create it if missing (same schema as `project-setup`). Keep existing rows.

```sql
CREATE TABLE IF NOT EXISTS project_releases (id TEXT PRIMARY KEY, title TEXT NOT NULL,
target_repo TEXT DEFAULT '', version TEXT DEFAULT '', status TEXT NOT NULL DEFAULT 'planned',
channel TEXT DEFAULT '', target_date TEXT DEFAULT '', shipped_at TEXT DEFAULT '', summary TEXT DEFAULT '',
updated_at TEXT NOT NULL);
```

Only when `project_queue` exists and `PRAGMA table_info(project_queue)` has no `release_id` row, run
`ALTER TABLE project_queue ADD COLUMN release_id TEXT DEFAULT ''` (SQLite has no `ADD COLUMN IF NOT EXISTS`).

| Field | Meaning |
|---|---|
| `id` | Stable slug, such as `build-19` or `v1.4.0`. Never reuse or rename it. |
| `title` | Short name, such as `Build 19`. |
| `target_repo` | `owner/repo`, or `''` for the whole Project. |
| `version` | Shipped version, such as `1.0.0 (19)` or `1.4.0`. |
| `status` | `planned`, `in_progress`, `testing`, `shipping`, `released`, or `cancelled`. |
| `channel` | Where it ships, such as `npm`, `GitHub Release`, or app store test tracks. |
| `target_date` | ISO 8601 date, or `''` when unknown. |
| `shipped_at` | ISO 8601 timestamp, set when the release reaches `released`. |
| `summary` | One short plain-language line about current progress or the blocker. |
| `updated_at` | ISO 8601 timestamp of the last change. |

## Lifecycle

1. **Plan:** when the user names a new release, insert a `planned` row. For an existing `id`, keep its status and
   other lifecycle fields. Either way, set `release_id` on the queue items that ship in it.
2. **Build:** set `in_progress` when the first item for the release starts.
3. **Test:** set `testing` when its items are merged and the build is under verification.
4. **Ship:** set `shipping` while the release is being published or rolled out.
5. **Done:** set `released` and record `shipped_at` (and the final `version`) once it is live. Use `cancelled`
   when the user drops it.

On every change, refresh `summary` and `updated_at`. A blocked item keeps the release in its current status and
puts the blocker in `summary`. Move items between releases by updating `release_id`; never delete release rows.

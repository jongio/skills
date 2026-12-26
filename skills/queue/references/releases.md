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
   other lifecycle fields. Set `release_id` only on authorized queue items explicitly scoped to that release.
2. **Build:** set `in_progress` when the first authorized development item for the release is verified running or
   resumed. A reservation, planning note, or issue assignment alone does not advance it.
3. **Test:** set `testing` when its items are merged and the build is under verification.
4. **Ship:** set `shipping` while the release is being published or rolled out.
5. **Done:** set `released` and record `shipped_at` (and the final `version`) once it is live. Use `cancelled`
   when the user drops it.

On every change, refresh `summary` and `updated_at`. A blocked item keeps the release in its current status and
puts the blocker in `summary`. Move items between releases by updating `release_id`; never delete release rows.

## Rolling window

This is the default for tracked releases with authorized work. Within each confirmed release sequence, keep the
current delivery candidate and its actual prerequisites first. Use the approved order and verified delivery state
to identify the candidate and the immediate successor. Do not infer order from IDs, timestamps, or versions.

1. As soon as the candidate's delivery inputs are isolated from the successor's work, actively start or resume
   eligible successor development in spare capacity. Run this during verification, authentication or review waits,
   and shipping. An unreleased candidate by itself never blocks the successor.
2. Block only the affected step when work would change a frozen main tip, contend for an occupied device, change
   candidate inputs, or hit another verified conflict or explicit hold. Continue safe preparation in the worker's
   own worktree. Include the affected step and its unblock signal in the kickoff or resume message. Recheck that
   signal before resuming the step. Respect held work and all merge, approval, and rollout gates.
3. On verified release or cancellation, advance to the next confirmed candidate and repeat at the same refill.
   A successor already running keeps its owner. For example, while `sample-a` ships, start `sample-b`; when
   `sample-b` becomes the isolated delivery candidate and ships, start eligible `sample-c` without waiting for
   `sample-b` to be live.

Maintain the existing approved planning horizon. Reconcile known release rows and queue assignments on refill;
leave planning-only rows, `Later` issues, unapproved scope, and releases beyond the window untouched. If order,
authorization, or isolation is unclear, leave speculative work alone and continue verified independent work.
Never invent work, dates, versions, deployments, or permissions. Projects without tracked releases keep their
ordinary Queue ordering.

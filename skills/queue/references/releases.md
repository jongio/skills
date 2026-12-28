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
   - **Internal builds:** an internal or engineering-only release has no public live moment. Set it `released`,
     with `shipped_at`, once its work is merged and verified on its channel.
   - **Superseded releases:** when a later shipped release replaces an older unfinished one, close the older one:
     `released` (with `shipped_at`) if its work shipped in the later build, otherwise `cancelled`. Name the
     superseding release in `summary`, such as `Superseded by build-2; its work shipped there.`
6. **Unresolved items:** when a release reaches `released` or `cancelled`, move each of its `queued`,
   `in_progress`, or `blocked` items to the next active release (set `release_id`; clear it when none is active),
   keeping their status and owner. Close an item only on verified completion (`done`) or an explicit cancellation
   with its worker confirmed stopped (`cancelled`). Every item left open needs an owner session or a blocker reason
   in its `description`.

On every change, refresh `summary` and `updated_at`. A blocked item keeps the release in its current status and
puts the blocker in `summary`, unless the internal-build or superseded rule closes the release; then step 6 moves
the item. Move items between releases by updating `release_id`; never delete release rows.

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

## Reconcile on wake

On each coordinator wake or heartbeat, check active releases (`planned`, `in_progress`, `testing`, or `shipping`):

- any with no `updated_at` change in 6 or more hours;
- any older than a release that is already `released` for the same `target_repo`.

Apply the lifecycle rules above to fix each one (close it, supersede it, or move its items). If it really is still
open, record why in `summary`. Either way, refresh `updated_at`. Example: `build-1.5` (engineering-only, merged and
verified) sits in `testing` after `build-2` shipped, so set it `released` with `shipped_at` and move its blocked
item to `build-2.5` or close it.

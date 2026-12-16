import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

import {
  acquireLock,
  claimPendingDecision,
  formatCompactRecovery,
  listLocks,
  listQueueItems,
  migrateProjectDb,
  reconcileLocks,
  recoverJsonStateFile,
  recoverProjectDb,
  releaseLock,
  resolveDecision,
  setConfigEntries,
  upsertQueueItem,
} from "../scripts/project-state.mjs";

const T0 = () => "2026-12-15T20:00:00.000Z";
const T1 = () => "2026-12-15T20:30:00.000Z";

function makeTempDir(t, prefix = "project-state-recover-") {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("compaction and model-change recovery restores schema, config, repo digest, locks, decisions, and prevents duplicate workers or audits", () => {
  const db = new DatabaseSync(":memory:");
  try {
    migrateProjectDb(db, { now: T0 });
    setConfigEntries(
      db,
      {
        delivery_mode: "local-main",
        merge_policy: "auto",
        max_parallel_workers: "4",
        release_freeze: "off",
        repo_standards_digest: "example-org/sample-app: ASCII punctuation only, pnpm test required, zero private refs.",
      },
      { now: T0 },
    );

    upsertQueueItem(db, {
      id: "Q-01",
      title: "Fix auth token refresh",
      target_repo: "example-org/sample-app",
      predicted_surfaces: ["src/auth.ts"],
      priority: "P1",
      status: "in_progress",
      owner_session_id: "sess-auth-1",
    }, { now: T0 });
    upsertQueueItem(db, {
      id: "Q-02",
      title: "Security audit of auth token refresh",
      target_repo: "example-org/sample-app",
      predicted_surfaces: ["src/audit.md"],
      priority: "P1",
      status: "queued",
    }, { now: T0 });
    upsertQueueItem(db, {
      id: "Q-03",
      title: "Add metrics exporter",
      target_repo: "example-org/sample-app",
      predicted_surfaces: ["src/metrics.ts"],
      priority: "P1",
      status: "queued",
    }, { now: T0 });
    upsertQueueItem(db, {
      id: "Q-04",
      title: "Update auth helper docs",
      target_repo: "example-org/sample-app",
      predicted_surfaces: ["src/auth.ts"],
      priority: "P2",
      status: "queued",
    }, { now: T0 });
    upsertQueueItem(db, {
      id: "Q-05",
      title: "Orphaned billing fix",
      target_repo: "example-org/sample-app",
      predicted_surfaces: ["src/billing.ts"],
      priority: "P1",
      status: "in_progress",
      owner_session_id: "sess-dead-99",
    }, { now: T0 });

    const dec = claimPendingDecision(db, {
      id: "D-50",
      target_repo: "example-org/sample-app",
      scope_key: "ci:runner-image",
      approval_scope: "repo",
      question: "Use Ubuntu 24 runner?",
    }, { now: T0 });
    resolveDecision(db, { id: dec.decision.id, decision: "ubuntu-24.04" }, { now: T0 });

    const liveSessions = [
      { id: "sess-auth-1", name: "Fix auth token refresh", repository: "example-org/sample-app", activity: "busy" },
      { id: "sess-audit-1", name: "Security audit auth token refresh", repository: "example-org/sample-app", activity: "busy" },
    ];

    // Recover after compaction / model change
    const report = recoverProjectDb(db, { sessions: liveSessions, now: T1 });

    // Detached coordinator recovers repo standards digest cleanly
    assert.match(report.repo_standards_digest, /ASCII punctuation only/);
    assert.equal(report.confirmed_decisions.length, 1);
    assert.equal(report.confirmed_decisions[0].decision, "ubuntu-24.04");

    // Duplicate audit Q-02 skipped because sess-audit-1 already covers same repo + topic
    assert.ok(report.skipped_duplicates.some((d) => d.id === "Q-02" && d.existing_session_id === "sess-audit-1"));

    // Surface-overlapping Q-04 held behind active src/auth.ts worker
    assert.ok(report.held_by_surface_overlap.some((h) => h.id === "Q-04"));

    // Independent Q-03 dispatches cleanly
    assert.deepEqual(report.next_actions.dispatch_ready.map((d) => d.id), ["Q-03"]);

    // Orphaned Q-05 identified without silently dropping it
    assert.equal(report.orphaned_tasks.length, 1);
    assert.equal(report.orphaned_tasks[0].id, "Q-05");

    // Compact summary stays tight (< 1200 chars) so compaction prompts stay small
    const compact = formatCompactRecovery(report);
    assert.ok(compact.length < 1200, `compact recovery too large (${compact.length} chars)`);
    assert.match(compact, /Dispatch ready: Q-03/);
  } finally {
    db.close();
  }
});

test("pending user input does not block draining completed handoffs, merges, unblocks, idle resumes, and independent ready work", () => {
  const db = new DatabaseSync(":memory:");
  try {
    migrateProjectDb(db, { now: T0 });
    setConfigEntries(
      db,
      { delivery_mode: "local-main", merge_policy: "auto", max_parallel_workers: "4", release_freeze: "off" },
      { now: T0 },
    );

    upsertQueueItem(db, {
      id: "Q-DONE",
      title: "Upstream API contract",
      target_repo: "example-org/sample-api",
      status: "done",
    }, { now: T0 });
    upsertQueueItem(db, {
      id: "Q-WAIT",
      title: "Task blocked on user question",
      target_repo: "example-org/sample-web",
      predicted_surfaces: ["src/checkout.tsx"],
      status: "in_progress",
      owner_session_id: "sess-waiting",
    }, { now: T0 });
    upsertQueueItem(db, {
      id: "Q-MERGE",
      title: "Verified branch ready to merge",
      target_repo: "example-org/sample-api",
      status: "ready_to_merge",
      owner_session_id: "sess-merge-1",
      local_commit: "abc1234",
    }, { now: T0 });
    upsertQueueItem(db, {
      id: "Q-UNBLOCK",
      title: "Consumer waiting on Q-DONE",
      target_repo: "example-org/sample-web",
      predicted_surfaces: ["src/profile.tsx"],
      status: "blocked",
      depends_on: ["Q-DONE"],
      owner_session_id: "sess-idle-consumer",
    }, { now: T0 });
    upsertQueueItem(db, {
      id: "Q-INDEP",
      title: "Independent telemetry task",
      target_repo: "example-org/sample-web",
      predicted_surfaces: ["src/telemetry.ts"],
      status: "queued",
    }, { now: T0 });

    claimPendingDecision(db, {
      id: "D-WAIT",
      queue_item_id: "Q-WAIT",
      target_repo: "example-org/sample-web",
      scope_key: "checkout:tax-display",
      approval_scope: "task",
      owner_session_id: "sess-waiting",
      requesting_session_id: "sess-waiting",
      request_id: "req-checkout-1",
      question: "Show tax-inclusive pricing?",
    }, { now: T0 });

    const liveSessions = [
      {
        id: "sess-waiting",
        repository: "example-org/sample-web",
        activity: "waiting",
        awaiting_input: { request_id: "req-checkout-1", prompt: "Show tax-inclusive pricing?" },
      },
      { id: "sess-merge-1", repository: "example-org/sample-api", activity: "idle" },
      { id: "sess-idle-consumer", repository: "example-org/sample-web", activity: "idle" },
    ];

    const report = recoverProjectDb(db, { sessions: liveSessions, now: T1 });

    // Must drain autonomous actions BEFORE blocking on ask_user / relay
    assert.equal(report.next_actions.drain_autonomous_before_ask_user, true);
    assert.deepEqual(report.next_actions.drain_merges.map((m) => m.id), ["Q-MERGE"]);
    assert.equal(report.next_actions.drain_merges[0].action, "grant_merge_lock");
    assert.deepEqual(report.next_actions.unblock_dependencies.map((u) => u.id), ["Q-UNBLOCK"]);
    assert.deepEqual(report.next_actions.resume_idle_workers.map((r) => r.id), ["Q-UNBLOCK"]);
    assert.deepEqual(report.next_actions.dispatch_ready.map((d) => d.id), ["Q-INDEP"]);
    assert.equal(report.next_actions.pending_user_decisions.length, 1);
    assert.equal(report.next_actions.pending_user_decisions[0].request_id, "req-checkout-1");

    // Q-UNBLOCK was promoted in DB from blocked -> queued
    assert.equal(listQueueItems(db).find((i) => i.id === "Q-UNBLOCK").status, "queued");
  } finally {
    db.close();
  }
});

test("stale merge locks are detected, released on recovery, and enforce single-writer serialization while live", () => {
  const db = new DatabaseSync(":memory:");
  try {
    migrateProjectDb(db, { now: T0 });
    setConfigEntries(db, { merge_policy: "auto", release_freeze: "off" }, { now: T0 });
    upsertQueueItem(db, {
      id: "Q-M1",
      title: "Merge 1",
      target_repo: "example-org/sample-app",
      status: "ready_to_merge",
      owner_session_id: "sess-m1",
    }, { now: T0 });
    upsertQueueItem(db, {
      id: "Q-M2",
      title: "Merge 2",
      target_repo: "example-org/sample-app",
      status: "ready_to_merge",
      owner_session_id: "sess-m2",
    }, { now: T0 });

    // Acquire live lock for sess-m1
    const first = acquireLock(db, {
      resource_key: "merge:example-org/sample-app",
      target_repo: "example-org/sample-app",
      queue_item_id: "Q-M1",
      holder_session_id: "sess-m1",
      ttl_seconds: 600,
    }, { now: T0 });
    assert.equal(first.acquired, true);

    // Concurrent acquire by sess-m2 fails while sess-m1 is live & busy
    const blocked = acquireLock(db, {
      resource_key: "merge:example-org/sample-app",
      target_repo: "example-org/sample-app",
      queue_item_id: "Q-M2",
      holder_session_id: "sess-m2",
    }, { now: T0, sessions: [{ id: "sess-m1", activity: "busy" }] });
    assert.equal(blocked.acquired, false);
    assert.equal(blocked.held_by.holder_session_id, "sess-m1");

    // Wrong owner cannot release
    assert.throws(
      () => releaseLock(db, { resource_key: "merge:example-org/sample-app", holder_session_id: "sess-m2" }),
      (err) => err.code === "LOCK_OWNER_MISMATCH",
    );

    // After restart/timeout (T1 is +30m, past 10m TTL, and sess-m1 is gone), recovery releases stale lock and drains merge
    const report = recoverProjectDb(db, {
      sessions: [{ id: "sess-m2", activity: "idle" }],
      now: T1,
    });
    assert.equal(report.locks.released.length, 1);
    assert.equal(report.locks.released[0].resource_key, "merge:example-org/sample-app");
    assert.equal(listLocks(db).length, 0);
    assert.equal(report.next_actions.drain_merges.length, 1);

    // Reconcile read-only on active lock leaves it untouched
    acquireLock(db, {
      resource_key: "merge:example-org/sample-app",
      target_repo: "example-org/sample-app",
      queue_item_id: "Q-M2",
      holder_session_id: "sess-m2",
    }, { now: T1 });
    const rec = reconcileLocks(db, { sessions: [{ id: "sess-m2", activity: "busy" }], now: T1, releaseStale: true });
    assert.equal(rec.activeLocks.length, 1);
    assert.equal(rec.released.length, 0);
  } finally {
    db.close();
  }
});

test("release_freeze holds non-P0 dispatches and merges behind active P0 release work", () => {
  const db = new DatabaseSync(":memory:");
  try {
    migrateProjectDb(db, { now: T0 });
    setConfigEntries(db, { release_freeze: "auto", merge_policy: "auto" }, { now: T0 });
    upsertQueueItem(db, {
      id: "Q-P0",
      title: "Critical v2 release cut",
      priority: "P0",
      target_repo: "example-org/sample-app",
      status: "in_progress",
      owner_session_id: "sess-p0",
    }, { now: T0 });
    upsertQueueItem(db, {
      id: "Q-P2",
      title: "Optional docs polish",
      priority: "P2",
      target_repo: "example-org/sample-app",
      status: "queued",
    }, { now: T0 });

    const report = recoverProjectDb(db, {
      sessions: [{ id: "sess-p0", activity: "busy" }],
      now: T1,
    });
    assert.equal(report.config_summary.release_freeze_active, true);
    assert.deepEqual(report.next_actions.dispatch_ready, []);
    assert.ok(report.held_by_release_freeze.some((h) => h.id === "Q-P2"));
  } finally {
    db.close();
  }
});

test("repository-rooted JSON project-state.json coordinator supports full deterministic recovery", (t) => {
  const dir = makeTempDir(t);
  const jsonPath = path.join(dir, "project-state.json");
  writeFileSync(
    jsonPath,
    JSON.stringify({
      project_config: {
        delivery_mode: "pr",
        merge_policy: "ask",
        release_freeze: "off",
        repo_standards_digest: "example-org/sample-repo: run npm test before PR",
      },
      project_queue: [
        { id: "Q-1", title: "Done prerequisite", target_repo: "example-org/sample-repo", status: "done" },
        { id: "Q-2", title: "Follow-up task", target_repo: "example-org/sample-repo", status: "blocked", depends_on: ["Q-1"] },
      ],
      project_decisions: [
        {
          id: "D-OLD",
          target_repo: "example-org/sample-repo",
          scope_key: "ui:copy",
          approval_scope: "task",
          request_id: "req-withdrawn",
          question: "Old question?",
          status: "pending",
        },
      ],
      project_locks: [
        {
          resource_key: "merge:example-org/sample-repo",
          lock_kind: "merge",
          target_repo: "example-org/sample-repo",
          holder_session_id: "sess-gone",
          acquired_at: T0(),
          heartbeat_at: T0(),
        },
      ],
    }),
    "utf8",
  );

  const report = recoverJsonStateFile(jsonPath, { sessions: [], now: T1 });
  assert.equal(report.migrated, true);
  assert.equal(report.locks.released.length, 1);
  assert.equal(report.stale_decisions.length, 1);
  assert.deepEqual(report.next_actions.unblock_dependencies.map((u) => u.id), ["Q-2"]);
  assert.deepEqual(report.next_actions.dispatch_ready.map((d) => d.id), ["Q-2"]);
  assert.match(report.repo_standards_digest, /run npm test/);
});

test("single-shot post-compaction recovery benchmark runs in one deterministic call with zero missing-column errors", () => {
  const db = new DatabaseSync(":memory:");
  try {
    // Seed a legacy v1 RCA database with 25 queue items, wide-column config, context table, and device_waitlist
    db.exec(`
      CREATE TABLE project_config (id INTEGER PRIMARY KEY, delivery_mode TEXT, merge_policy TEXT, max_parallel_workers TEXT);
      INSERT INTO project_config VALUES (1, 'local-main', 'auto', '4');
      CREATE TABLE project_queue (
        id TEXT PRIMARY KEY, title TEXT NOT NULL, priority TEXT DEFAULT 'P1',
        target_repo TEXT DEFAULT '', predicted_surfaces TEXT DEFAULT '[]',
        status TEXT NOT NULL DEFAULT 'queued', depends_on TEXT DEFAULT '[]',
        worker_session_id TEXT DEFAULT ''
      );
      CREATE TABLE project_queue_context (queue_id TEXT PRIMARY KEY, context TEXT NOT NULL);
      CREATE TABLE device_waitlist (id INTEGER PRIMARY KEY, device TEXT, requested_at TEXT);
      INSERT INTO device_waitlist VALUES (1, 'sim-a', '2026-12-15T19:00:00Z');
    `);
    const insQ = db.prepare(
      "INSERT INTO project_queue (id, title, priority, target_repo, predicted_surfaces, status, depends_on, worker_session_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    );
    const domains = [
      "auth", "billing", "metrics", "search", "export", "notifications", "themes",
      "routing", "caching", "webhooks", "profiles", "settings", "uploads", "backups",
      "logging", "quotas", "invites", "roles", "tokens", "reports", "filters",
      "sorting", "paging", "banners", "tooltips",
    ];
    for (let i = 1; i <= 25; i += 1) {
      const id = `Q-${String(i).padStart(2, "0")}`;
      const domain = domains[i - 1];
      insQ.run(
        id,
        `Improve ${domain} handler ${i}`,
        i <= 2 ? "P1" : "P2",
        "example-org/sample-app",
        JSON.stringify([`src/${domain}.ts`]),
        i <= 10 ? "done" : i <= 12 ? "in_progress" : "queued",
        "[]",
        i <= 12 && i > 10 ? `sess-${i}` : "",
      );
    }

    const start = performance.now();
    const report = recoverProjectDb(db, {
      sessions: [
        { id: "sess-11", name: "Improve profiles handler 11", repository: "example-org/sample-app", activity: "busy" },
        { id: "sess-12", name: "Improve settings handler 12", repository: "example-org/sample-app", activity: "busy" },
      ],
      now: T1,
    });
    const elapsedMs = performance.now() - start;

    assert.equal(report.ok, true);
    assert.equal(report.migrated, true);
    assert.equal(report.schema_version, 2);
    assert.equal(report.queue_counts.total, 25);
    assert.equal(report.next_actions.dispatch_ready.length, 2, "4 worker cap minus 2 busy leaves 2 open slots");
    assert.ok(elapsedMs < 500, `single-shot recovery should stay fast (took ${elapsedMs.toFixed(1)}ms)`);

    const compact = formatCompactRecovery(report);
    assert.ok(compact.length < 1200, `compact summary must stay concise (got ${compact.length} chars)`);
  } finally {
    db.close();
  }
});

test("recovery preserves non-dependency blocks, exempts P0 prerequisites from release_freeze, guards busy locks and waiting owners, and supports wrapped sessions and JSON CLI mutations", (t) => {
  const db = new DatabaseSync(":memory:");
  try {
    migrateProjectDb(db, { now: T0 });
    setConfigEntries(db, { release_freeze: "auto", merge_policy: "auto" }, { now: T0 });

    // Active P0 depends on P1 prerequisite Q-P1-PRE -> Q-P1-PRE must NOT be frozen
    upsertQueueItem(db, {
      id: "Q-P1-PRE",
      title: "Build release signing helper",
      priority: "P1",
      target_repo: "example-org/sample-app",
      predicted_surfaces: ["src/sign.ts"],
      status: "queued",
    }, { now: T0 });
    upsertQueueItem(db, {
      id: "Q-P0-REL",
      title: "Cut v2.0 release",
      priority: "P0",
      target_repo: "example-org/sample-app",
      predicted_surfaces: ["src/release.ts"],
      status: "blocked",
      depends_on: ["Q-P1-PRE"],
    }, { now: T0 });
    // User-blocked item with empty depends_on must stay blocked
    upsertQueueItem(db, {
      id: "Q-USER-BLK",
      title: "Wait for design mock",
      priority: "P0",
      target_repo: "example-org/sample-app",
      status: "blocked",
      depends_on: [],
    }, { now: T0 });
    // Waiting owner on queued item must NOT fall through to spawn a duplicate worker
    upsertQueueItem(db, {
      id: "Q-WAIT-OWN",
      title: "Waiting owner item",
      priority: "P0",
      target_repo: "example-org/sample-app",
      predicted_surfaces: ["src/wait.ts"],
      status: "queued",
      owner_session_id: "sess-wait-own",
    }, { now: T0 });

    // Busy lock holder must NOT be stolen even after expires_at
    acquireLock(db, {
      resource_key: "merge:example-org/busy-repo",
      target_repo: "example-org/busy-repo",
      holder_session_id: "sess-busy-merge",
      ttl_seconds: 60,
    }, { now: T0 });

    // Wrapped { sessions: [...] } snapshot (matches host get_sessions_status shape)
    const wrappedSnapshot = {
      sessions: [
        { id: "sess-busy-merge", activity: "busy" },
        { id: "sess-wait-own", activity: "waiting", awaiting_input: { request_id: "req-w1", prompt: "Confirm?" } },
      ],
    };

    const report = recoverProjectDb(db, { sessions: wrappedSnapshot, now: T1 });
    assert.ok(report.next_actions.dispatch_ready.some((d) => d.id === "Q-P1-PRE"), "P0 prerequisite must bypass release_freeze");
    assert.equal(report.next_actions.unblock_dependencies.some((u) => u.id === "Q-USER-BLK"), false, "non-dependency blocked item must stay blocked");
    assert.equal(report.next_actions.dispatch_ready.some((d) => d.id === "Q-WAIT-OWN"), false, "waiting owner must not spawn duplicate");
    assert.ok(report.skipped_duplicates.some((s) => s.id === "Q-WAIT-OWN" && s.reason === "owner_awaiting_input"));
    assert.equal(report.locks.active.some((l) => l.resource_key === "merge:example-org/busy-repo"), true, "busy holder lock must never be stolen");
  } finally {
    db.close();
  }
});

test("review hardening: lock holder required, task claim requires queue_item_id, literal extension surfaces do not collide, audit does not block impl, catalog/repo aliases work, and compact output preserves all required fields", (t) => {
  const db = new DatabaseSync(":memory:");
  try {
    migrateProjectDb(db, { now: T0 });
    setConfigEntries(db, { release_freeze: "off", merge_policy: "auto", max_parallel_workers: "3" }, { now: T0 });

    // Lock release without holder_session_id fails closed unless force=true
    acquireLock(db, { resource_key: "merge:example-org/a", target_repo: "example-org/a", holder_session_id: "sess-a" }, { now: T0 });
    assert.throws(
      () => releaseLock(db, { resource_key: "merge:example-org/a" }),
      (err) => err.code === "MISSING_LOCK_HOLDER",
    );
    assert.equal(releaseLock(db, { resource_key: "merge:example-org/a", force: true }).released, true);

    // Task-scoped claim without queue_item_id fails closed
    assert.throws(
      () => claimPendingDecision(db, { target_repo: "example-org/a", scope_key: "x", approval_scope: "task", question: "Q?" }, { now: T0 }),
      (err) => err.code === "MISSING_TASK_ID",
    );

    // Confirmed task decision with constraints & expiry preserved in report + compact summary
    const dec = claimPendingDecision(db, {
      id: "D-SCOPE",
      queue_item_id: "Q-A",
      target_repo: "example-org/a",
      scope_key: "deploy:env",
      approval_scope: "task",
      constraints: { env: "staging" },
      expires_at: "2026-12-20T00:00:00.000Z",
      question: "Deploy staging?",
    }, { now: T0 });
    resolveDecision(db, { id: dec.decision.id, decision: "approved" }, { now: T0 });

    // Pending child decision with coordinator owner and distinct requester
    claimPendingDecision(db, {
      id: "D-PEND",
      queue_item_id: "Q-B",
      target_repo: "example-org/a",
      scope_key: "ui:copy",
      approval_scope: "task",
      owner_session_id: "coord-1",
      requesting_session_id: "sess-child-b",
      request_id: "req-b-99",
      question: "Pick copy?",
    }, { now: T0 });

    // Q-B has a pending decision so it must NOT receive a merge lock even when ready_to_merge
    upsertQueueItem(db, { id: "Q-B", title: "Copy update waiting on approval", target_repo: "example-org/a", predicted_surfaces: ["src/copy.ts"], status: "ready_to_merge", owner_session_id: "sess-child-b" }, { now: T0 });

    // Queue items testing: src/auth.ts vs src/auth.tsx (no collision!), live audit vs queued impl (no false dedup!), idle in_progress (process_completed!)
    upsertQueueItem(db, { id: "Q-DONE-IDLE", title: "Done worker", target_repo: "example-org/a", predicted_surfaces: ["src/auth.ts"], status: "in_progress", owner_session_id: "sess-done" }, { now: T0 });
    upsertQueueItem(db, { id: "Q-IMPL", title: "Implement auth token refresh", target_repo: "example-org/a", predicted_surfaces: ["src/auth.tsx"], status: "queued" }, { now: T0 });
    upsertQueueItem(db, { id: "Q-BUSY-Q", title: "Queued with live busy owner", target_repo: "example-org/a", predicted_surfaces: ["src/busy.ts"], status: "queued", owner_session_id: "sess-live-q" }, { now: T0 });

    const report = recoverProjectDb(db, {
      sessions: {
        sessions: [
          { id: "sess-done", repo_full_name: "example-org/a", activity: "idle" },
          { id: "sess-audit", project_repo: "example-org/a", activity: "busy" },
          { id: "sess-live-q", repo_full_name: "example-org/a", activity: "busy" },
          { id: "sess-child-b", repo_full_name: "example-org/a", activity: "waiting", awaiting_input: { request_id: "req-b-99", prompt: "Pick copy?" } },
        ],
        catalog: [{ id: "sess-audit", name: "Security audit auth token refresh" }],
      },
      now: T1,
    });

    // Q-IMPL dispatches: src/auth.tsx does NOT collide with src/auth.ts, and audit session does NOT suppress impl!
    assert.deepEqual(report.next_actions.dispatch_ready.map((d) => d.id), ["Q-IMPL"]);
    assert.equal(report.next_actions.drain_merges.some((m) => m.id === "Q-B"), false, "pending decision must hold ready_to_merge item");
    assert.equal(report.next_actions.process_completed.length, 1);
    assert.equal(report.confirmed_decisions[0].queue_item_id, "Q-A");
    assert.deepEqual(report.confirmed_decisions[0].constraints, { env: "staging" });

    const compact = formatCompactRecovery(report);
    assert.match(compact, /Process completed: Q-DONE-IDLE->sess-done/);
    assert.match(compact, /D-PEND owner=coord-1 requester=sess-child-b req=req-b-99/);
    assert.match(compact, /example-org\/a,item=Q-A.*constraints=\{"env":"staging"\}.*exp=2026-12-20T00:00:00\.000Z/);
  } finally {
    db.close();
  }

  // JSON priority sorting: P1 after P2 in file order still dispatches P1 first under 1-worker cap
  const dir = makeTempDir(t);
  const jsonPath = path.join(dir, "state.json");
  writeFileSync(jsonPath, JSON.stringify({
    project_config: { release_freeze: "off", max_parallel_workers: "1" },
    project_queue: [
      { id: "Q-LOW", title: "Low priority", priority: "P2", target_repo: "example-org/a", status: "queued" },
      { id: "Q-HIGH", title: "High priority", priority: "P1", target_repo: "example-org/a", status: "queued" },
    ],
    project_decisions: [],
    project_locks: [],
  }));
  const jsonReport = recoverJsonStateFile(jsonPath, { sessions: [], now: T1 });
  assert.deepEqual(jsonReport.next_actions.dispatch_ready.map((d) => d.id), ["Q-HIGH"]);
});

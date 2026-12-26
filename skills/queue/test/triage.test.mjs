import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

const source = readFileSync(new URL("../references/triage.sql", import.meta.url), "utf8");
const [, ...sections] = source.split(/^-- (\w+)\r?\n/m);
const sql = Object.fromEntries(sections.flatMap((part, i) => i % 2 ? [] : [[part, sections[i + 1]]]));
const repo = "example-org/sample-repo";
const issue = "I_sample";
const token = "first-request";
const policyFor = (settings) => JSON.stringify({ enabled: true, repos: { [repo]: settings } });
const route = { label: "area: docs", targetRepo: repo, preapproved: true };
const settings = { mode: "auto-go", dispatch: "on", assignment: "on", routes: [route] };
const permissive = policyFor(settings);
const eligible = {
  targetRepo: repo, labels: ["area: docs"], evidenceComplete: true, straightforward: true, existingWork: false,
};

function open(t, path = ":memory:") {
  const db = new DatabaseSync(path);
  const close = () => { if (db.isOpen) db.close(); };
  t.after(close);
  const run = (name, args) => db.prepare(sql[name]).run(args).changes;
  return {
    close,
    init(policy = permissive) {
      db.exec("CREATE TABLE project_config (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL)");
      db.exec("CREATE TABLE project_queue (id TEXT PRIMARY KEY, heavy INTEGER, status TEXT, owner_session_id TEXT)");
      db.exec(sql.schema);
      db.prepare("INSERT INTO project_config VALUES ('triage_policy_json', ?, '2026-01-01')").run(policy);
    },
    upgradeSlots() {
      db.exec("DROP VIEW queue_worker_slots; CREATE VIEW queue_worker_slots AS SELECT 0 AS active, 0 AS occupied");
      db.exec(sql.schema);
    },
    setPolicy(policy) {
      db.prepare("UPDATE project_config SET value = ? WHERE key = 'triage_policy_json'").run(policy);
    },
    limit(key, value) {
      db.prepare("INSERT INTO project_config VALUES (?, ?, '2026-01-01')").run(key, value);
    },
    reserve: (fields = {}) => run("reserve", { issue, repo, token, manual_only: 0, ...fields }),
    decide: (decision, action, fields = {}) => run("decide", {
      issue, token, decision, action, origin: "user", reopen_at: null, reopen_label: null,
      effect_scope: '{"targetRepo":"example-org/sample-repo"}', ...fields,
    }),
    claim: (fields = {}) => run("claim", {
      issue, repo, token, policy: permissive, authorized: 1, ...fields,
    }),
    finish: () => run("finish", { issue, token }),
    addQueueRow(id, heavy, status, owner = "") {
      db.prepare("INSERT INTO project_queue VALUES (?, ?, ?, ?)").run(id, heavy, status, owner);
    },
    setQueueStatus(id, status) {
      db.prepare("UPDATE project_queue SET status = ? WHERE id = ?").run(status, id);
    },
    heavySlots: () => db.prepare(sql.heavy_slots).get().occupied,
    reopen: (fields = {}) => run("reopen", {
      issue, token, new_token: "next-request", manual_only: 0, explicit: 0, no_effect: 0,
      now: "2026-02-01T00:00:00Z", observed_label: null, ...fields,
    }),
    row: () => db.prepare("SELECT * FROM project_triage WHERE issue_id = ?").get(issue),
  };
}

test("one issue has one claim across monitors and a reopened database with uncertain launch", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "queue-triage-"));
  const path = join(directory, "project.sqlite");
  const connections = [];
  t.after(() => {
    for (const connection of connections) connection.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const shared = open(t, path);
  connections.push(shared);
  shared.init();
  const otherMonitor = open(t, path);
  connections.push(otherMonitor);
  assert.equal(shared.reserve(), 1);
  assert.equal(otherMonitor.reserve({ token: "competing-request" }), 0);
  assert.equal(otherMonitor.decide("go", "go", { token: "competing-request" }), 0);
  assert.equal(shared.decide("go", "go"), 1);
  assert.equal(shared.row().queue_id, "Q-T-first-request");
  assert.equal(shared.claim(), 1);
  assert.equal(otherMonitor.claim(), 0);
  shared.close();
  otherMonitor.close();
  const afterRestart = open(t, path);
  connections.push(afterRestart);
  assert.equal(afterRestart.claim(), 0);
  assert.equal(afterRestart.reopen({ explicit: 1 }), 0);
  assert.equal(afterRestart.finish(), 1);
  assert.equal(afterRestart.claim(), 0);
  assert.equal(afterRestart.reopen({ explicit: 1, no_effect: 1 }), 0);
});

for (const action of ["go", "investigate", "assign"]) {
  test(`manual-only work cannot claim ${action}`, (t) => {
    const store = open(t);
    store.init();
    assert.equal(store.reserve({ manual_only: 1 }), 1);
    assert.equal(store.decide("custom", action), 1);
    assert.equal(store.claim(), 0);
  });
}

test("Defer blocks assignment and launch until its condition and invalidates the old token", (t) => {
  const store = open(t);
  store.init();
  assert.equal(store.reserve(), 1);
  assert.equal(store.decide("defer", "assign"), 0);
  assert.equal(store.decide("defer", "none", { reopen_label: "ready-for-work" }), 1);
  assert.equal(store.decide("go", "go"), 0);
  assert.equal(store.claim(), 0);
  assert.equal(store.row().queue_id, null);
  assert.equal(store.reopen({ observed_label: "other-label" }), 0);
  assert.equal(store.reopen({ observed_label: "ready-for-work" }), 1);
  assert.equal(store.decide("assign", "assign"), 0);
  assert.equal(store.decide("assign", "assign", { token: "next-request" }), 1);
  assert.equal(store.claim({ token: "next-request" }), 1);
  assert.equal(store.row().queue_id, null);
});

test("a time-based reopen cannot remove a manual-only designation", (t) => {
  const store = open(t);
  store.init();
  assert.equal(store.reserve({ manual_only: 1 }), 1);
  assert.equal(store.decide("defer", "none", { reopen_at: "2026-02-02T00:00:00Z" }), 1);
  assert.equal(store.reopen(), 0);
  assert.equal(store.reopen({ now: "2026-02-02T00:00:00Z" }), 1);
  assert.equal(store.decide("go", "go", { token: "next-request" }), 1);
  assert.equal(store.claim({ token: "next-request" }), 0);
});

test("live policy keeps assignment and dispatch independent and blocks stale authority", (t) => {
  const store = open(t);
  const assignOnly = policyFor({ mode: "ask", assignment: "on" });
  store.init(assignOnly);
  assert.equal(store.reserve(), 1);
  assert.equal(store.decide("go", "go"), 1);
  assert.equal(store.claim({ policy: assignOnly }), 0);
  store.setPolicy(permissive);
  assert.equal(store.claim({ policy: assignOnly }), 0);
  assert.equal(store.claim({ authorized: 0 }), 0);
  assert.equal(store.claim(), 1);

  const second = open(t);
  const dispatchOnly = policyFor({ mode: "ask", dispatch: "on" });
  second.init(dispatchOnly);
  assert.equal(second.reserve(), 1);
  assert.equal(second.decide("assign", "assign", { origin: "policy" }), 0);
  assert.equal(second.decide("assign", "assign"), 1);
  assert.equal(second.claim({ policy: dispatchOnly }), 0);
  second.setPolicy(assignOnly);
  assert.equal(second.claim({ policy: assignOnly }), 1);
});

test("Ask, notify-only, exclusion and disabled Triage block policy-driven Go", (t) => {
  const store = open(t);
  store.init();
  assert.equal(store.reserve(), 1);
  assert.equal(store.decide("go", "go", { origin: "policy", effect_scope: JSON.stringify(eligible) }), 1);
  for (const policy of [
    policyFor({ mode: "ask", dispatch: "on" }),
    policyFor({ mode: "notify-only", dispatch: "on" }),
    policyFor({ mode: "auto-go", dispatch: "on", excluded: true }),
    permissive.replace('"enabled":true', '"enabled":false'),
  ]) {
    store.setPolicy(policy);
    assert.equal(store.claim({ policy }), 0);
  }
  store.setPolicy(permissive);
  assert.equal(store.claim(), 1);
});

test("auto-go requires complete evidence and the first matching route to be pre-approved", (t) => {
  const cases = [
    { scope: { labels: ["other-area"] } },
    { routes: [{ ...route, preapproved: false }, route] },
    { scope: { targetRepo: "example-org/other-repo" } },
    { scope: { evidenceComplete: false } },
    { scope: { straightforward: false } },
    { scope: { existingWork: true } },
    { scope: { existingWork: undefined } },
    { scope: { labels: [], area: "docs" }, routes: [{ area: "docs", targetRepo: repo, preapproved: true }], allow: 1 },
    { allow: 1 },
  ];
  for (const { scope, routes = settings.routes, allow = 0 } of cases) {
    const store = open(t);
    const policy = policyFor({ ...settings, routes });
    store.init(policy);
    assert.equal(store.reserve(), 1);
    assert.equal(store.decide("go", "go", {
      origin: "policy", effect_scope: JSON.stringify({ ...eligible, ...scope }),
    }), 1);
    assert.equal(store.claim({ policy }), allow, JSON.stringify({ scope, routes }));
  }
});

for (const [name, active, heavy, limit] of [
  ["default total", 4, false],
  ["configured total", 2, false, "max_active_workers"],
  ["default heavy", 2, true],
  ["configured heavy", 1, true, "max_heavy_workers"],
]) {
  test(`dispatch: ${name} waits then resumes once`, (t) => {
    const store = open(t);
    store.init();
    if (limit) store.limit(limit, String(active));
    for (let i = 0; i < active; i++) store.addQueueRow(`Q-${i}`, Number(heavy), "in_progress");
    store.reserve();
    store.decide("go", "go", { effect_scope: JSON.stringify({ ...eligible, heavy }) });
    assert.equal(store.claim(), 0);
    store.setQueueStatus("Q-0", "done");
    assert.equal(store.claim(), 1);
    assert.equal(store.claim(), 0);
  });
}

test("unfinished workers retain capacity through stage changes and schema upgrades", (t) => {
  const store = open(t);
  store.init();
  store.limit("max_active_workers", "1");
  store.addQueueRow("Q-1", 1, "in_progress", "sample-worker");
  store.reserve();
  store.decide("investigate", "investigate", { effect_scope: JSON.stringify({ ...eligible, heavy: false }) });
  store.upgradeSlots();
  for (const status of ["blocked", "in_progress", "verifying", "integrated", "ready_to_merge"]) {
    store.setQueueStatus("Q-1", status);
    assert.equal(store.claim(), 0);
    assert.equal(store.heavySlots(), 1);
  }
  store.setQueueStatus("Q-1", "done");
  assert.equal(store.claim(), 1);
});

test("a paused parent yields its only slot to a prerequisite and reserves it again before resume", (t) => {
  const store = open(t);
  store.init();
  store.limit("max_active_workers", "1");
  store.addQueueRow("Q-parent", 1, "blocked", "sample-worker");
  store.reserve();
  store.decide("go", "go", { effect_scope: JSON.stringify({ ...eligible, heavy: true }) });
  assert.equal(store.claim(), 0);
  store.setQueueStatus("Q-parent", "queued");
  assert.equal(store.claim(), 1);
  assert.equal(store.heavySlots(), 1);
  store.addQueueRow(store.row().queue_id, 1, "in_progress", "sample-prerequisite");
  store.finish();
  assert.equal(store.heavySlots(), 1);
  store.setQueueStatus(store.row().queue_id, "done");
  assert.equal(store.heavySlots(), 0);
  store.setQueueStatus("Q-parent", "in_progress");
  assert.equal(store.heavySlots(), 1);
});

test("dispatch: unresolved light launch counts once, even before row insertion", (t) => {
  const store = open(t);
  store.init();
  store.limit("max_active_workers", "1");
  store.reserve();
  store.decide("investigate", "investigate", { effect_scope: JSON.stringify({ ...eligible, heavy: false }) });
  assert.equal(store.claim(), 1);
  assert.equal(store.heavySlots(), 0);
  const other = { issue: "I_second", token: "second" };
  store.reserve(other);
  store.decide("go", "go", other);
  assert.equal(store.claim(other), 0);
  store.addQueueRow(store.row().queue_id, 0, "blocked");
  assert.equal(store.claim(other), 0);
  store.setQueueStatus(store.row().queue_id, "done");
  store.finish();
  assert.equal(store.claim(other), 1);
});

test("dispatch: a full heavy lane still admits light work", (t) => {
  const store = open(t);
  store.init();
  store.addQueueRow("Q-1", 1, "in_progress");
  store.addQueueRow("Q-2", 1, "in_progress");
  store.reserve();
  store.decide("investigate", "investigate", { effect_scope: JSON.stringify({ ...eligible, heavy: false }) });
  assert.equal(store.claim(), 1);
});

test("an uncertain heavy Triage launch holds capacity until reconciliation", (t) => {
  const store = open(t);
  store.init();
  store.addQueueRow("Q-01", 1, "in_progress");
  store.addQueueRow("Q-02", 1, "blocked");
  store.addQueueRow("Q-03", 0, "in_progress");
  assert.equal(store.reserve(), 1);
  assert.equal(store.decide("go", "go"), 1);
  assert.equal(store.claim(), 1);
  const id = store.row().queue_id;
  store.addQueueRow(id, 1, "blocked", "sample-triage");
  assert.equal(store.heavySlots(), 2);
  store.setQueueStatus(id, "in_progress");
  assert.equal(store.finish(), 1);
  assert.equal(store.heavySlots(), 2);
  store.setQueueStatus(id, "done");
  assert.equal(store.heavySlots(), 1);
});

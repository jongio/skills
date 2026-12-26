import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { createCanvasRuntime } from "../runtime/canvas-kit/server.mjs";
import { attachCanvasLifecycle, createProgressCanvas } from "../runtime/canvas.mjs";
import { createLocalFleetCache, readLocalFleetSnapshot, readSavedInbox } from "../runtime/fleet-local-reader.mjs";
import { createFleetService } from "../runtime/fleet-service.mjs";
import { createFleetWorkerClient } from "../runtime/fleet-worker-client.mjs";
import { createProgressService } from "../runtime/progress.mjs";

function makeTempCopilotHome(t) {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "copilot-fleet-perf-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function seedSessionDb(dbPath, { todos = [], deps = [], workflowStatus = null } = {}) {
  const db = new DatabaseSync(dbPath);
  try {
    db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE todos (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        description TEXT DEFAULT '',
        status TEXT NOT NULL DEFAULT 'pending',
        created_at TEXT DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE todo_deps (
        todo_id TEXT NOT NULL,
        depends_on TEXT NOT NULL
      );
      CREATE TABLE workflow_runs (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        status TEXT NOT NULL,
        updated_at TEXT DEFAULT CURRENT_TIMESTAMP
      );
    `);
    const insertTodo = db.prepare("INSERT INTO todos (id, title, description, status) VALUES (?, ?, ?, ?)");
    for (const row of todos) insertTodo.run(row.id, row.title, row.description || "", row.status);
    const insertDep = db.prepare("INSERT INTO todo_deps (todo_id, depends_on) VALUES (?, ?)");
    for (const dep of deps) insertDep.run(dep.todoId, dep.dependsOn);
    if (workflowStatus) {
      db.prepare("INSERT INTO workflow_runs (id, name, status) VALUES (?, ?, ?)").run("wf-1", "batch", workflowStatus);
    }
  } finally {
    db.close();
  }
}

test("saved Inbox aliases survive the activity cap and are revalidated before use", (t) => {
  const home = makeTempCopilotHome(t);
  const cache = createLocalFleetCache();
  for (const id of ["recent", "older"]) {
    const dir = join(home, "session-state", id);
    mkdirSync(join(dir, "extensions", "waiting-on-you"), { recursive: true });
    writeFileSync(join(dir, "workspace.yaml"), `id: ${id}\nmc_session_id: app-${id}\n`);
    writeFileSync(join(dir, "extensions", "waiting-on-you", "inbox.json"), '{"items":[{"id":"sample"}]}');
  }
  const snap = readLocalFleetSnapshot({ copilotHome: home, cache, maxSessions: 1, prioritySessionIds: ["recent"] });
  assert.deepEqual(snap.sessions.map((s) => s.id), ["recent"]);
  const read = () => readSavedInbox(home, ["app-older"], cache.aliases);
  assert.equal(read().sources[0].sessionId, "app-older");
  writeFileSync(join(home, "session-state", "older", "workspace.yaml"), "id: changed\n");
  assert.deepEqual(read(), { sources: [], incomplete: true });
});

test("closed-panel saved decisions survive idle and busy owners and require a current version and positive receipt", async (t) => {
  const home = makeTempCopilotHome(t);
  const stamp = (n) => new Date(1000 * n).toISOString();
  const item = {
    id: "guide", version: "first", title: "Choose a guide", detail: "A new decision is needed.",
    at: stamp(1), answer: "Earlier choice", answeredAt: stamp(2), status: "Waiting",
    steps: ["Read the guide", "Choose the format"], choices: ["Short", "Long"],
    messages: [{ by: "You", body: "Earlier choice", at: stamp(2) },
      { by: "Copilot", body: "Which format?", steps: ["Review options"], at: stamp(3) }],
  };
  const write = (id, items) => {
    const dir = join(home, "session-state", id, "extensions", "waiting-on-you");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "inbox.json"), JSON.stringify({ items }));
  };
  write("local-owner", [item, { ...item, version: "older", status: "Sent", messages: [] },
    { ...item, id: "sent", status: "Sent" }, { ...item, id: "closed", status: "Closed" },
    { ...item, id: "cleared", status: "Closed", clearedAt: stamp(4) }]);
  write("unrelated", [{ ...item, title: "Excluded" }]);
  write("archived", [{ ...item, title: "Archived" }]);
  const dir = join(home, "session-state", "local-owner");
  writeFileSync(join(dir, "workspace.yaml"), "id: local-owner\nmc_session_id: owner\n");
  writeFileSync(join(dir, "events.jsonl"), '{"type":"session.idle"}\n');
  let activity = "busy";
  let receipt = { ok: false, message: "Rejected" };
  const sent = [];
  const fleet = createFleetService({
    hostSessionId: "dashboard", workerClient: createFleetWorkerClient({ copilotHome: home }),
    executeHostTool: async (name, args) => {
      if (name === "list_sessions_and_chats") return [
        { id: "dashboard", session_type: "agent" }, { id: "owner", name: "Sample project", project_repo: "example-org/guide" },
        { id: "child", coordinating_creator_session_id: "owner" }, { id: "unrelated" },
        { id: "archived", parent_session_id: "owner", archived_at: stamp(1) },
      ];
      if (name === "get_sessions_status") return [{ id: "dashboard", session_type: "agent" }, { id: "owner", activity }];
      if (name === "send_session_message") { sent.push(args); return receipt; }
      return [];
    },
  });
  t.after(() => fleet.shutdown());
  await fleet.setViewerActive("sample", true);
  const snapshot = fleet.snapshot();
  assert.equal(snapshot.sharedAttention, 2);
  assert.deepEqual(snapshot.inbox, []);
  assert.deepEqual(snapshot.sharedInbox.map((entry) => entry.stage), ["waiting", "working", "verify"]);
  const [waiting, , closed] = snapshot.sharedInbox;
  assert.equal(waiting.sessionId, "owner");
  assert.equal(waiting.projectId, "owner");
  assert.deepEqual(waiting.conversation.map((entry) => entry.text), ["Earlier choice", "Which format?"]);
  assert.deepEqual(waiting.conversation[1].steps, ["Review options"]);
  const action = (entry, operation) => fleet.inboxAction({
    itemId: entry.id, projectId: entry.projectId, conversationId: entry.conversationId, operation, message: "Short",
  });
  assert.equal(closed.canVerify, false);
  await assert.rejects(action(closed, "verify"), /New evidence/);
  activity = "idle";
  const afterBusy = await fleet.refreshFleet();
  assert.equal(afterBusy.sharedInbox.find((entry) => entry.id === closed.id).stage, "waiting");
  const resultAt = new Date(Date.now() + 1000).toISOString();
  write("local-owner", [item, { ...item, id: "sent", status: "Sent" },
    { ...item, id: "closed", status: "Closed", messages: [{ by: "Resolved", body: "Rechecked.", at: resultAt }] }]);
  const confirmed = (await fleet.refreshFleet()).sharedInbox.find((entry) => entry.id === closed.id);
  assert.equal(confirmed.stage, "verify");
  await action(confirmed, "verify");
  assert.equal((await fleet.refreshFleet()).sharedInbox.length, 2);
  await assert.rejects(action(waiting, "reply"), /Rejected/);
  assert.equal(fleet.snapshot().sharedInbox[0].stage, "waiting");
  write("local-owner", [{ ...item, version: "next", at: stamp(5) }]);
  await assert.rejects(action(waiting, "reply"), /changed/);
  assert.equal(sent.length, 1);
  receipt = { status: "accepted" };
  await action(fleet.snapshot().sharedInbox[0], "reply");
  assert.equal(sent[1].session_id, "owner");
  assert.match(sent[1].message, /Choose a guide[\s\S]+Short/);
  assert.equal(fleet.snapshot().sharedInbox[0].stage, "working");
  write("local-owner", [{ ...item, version: "follow-up", at: stamp(6) }]);
  assert.equal((await fleet.refreshFleet()).sharedInbox[0].stage, "waiting");
  write("local-owner", [{ ...item, version: "follow-up", clearedAt: stamp(7) }]);
  assert.deepEqual((await fleet.refreshFleet()).sharedInbox, []);
});

test("answered decisions survive report replacement and require readable board and finished workflows", async (t) => {
  const home = makeTempCopilotHome(t);
  const dir = join(home, "session-state", "root");
  const boardDir = join(dir, "files", "session-progress");
  mkdirSync(boardDir, { recursive: true });
  writeFileSync(join(dir, "workspace.yaml"), "id: root\n");
  const board = join(boardDir, "board.json");
  const report = { id: "report", actorId: "primary", goalId: null, sequence: 1, at: "2026-01-01T12:00:00Z",
    requiresOperator: true, message: "Pick format", decisions: [
      { id: "format", title: "Guide", bullets: ["Choose format"], choices: ["Short"] },
    ] };
  writeFileSync(board, JSON.stringify({ reports: [report] }));
  const writeWorkflow = (sql) => {
    const db = new DatabaseSync(join(dir, "session.db"));
    try { db.exec(sql); } finally { db.close(); }
  };
  writeWorkflow(`CREATE TABLE workflow_runs(id TEXT, status TEXT);
    WITH RECURSIVE history(id) AS (SELECT 1 UNION ALL SELECT id + 1 FROM history WHERE id < 55)
    INSERT INTO workflow_runs SELECT id, 'completed' FROM history;
    INSERT INTO workflow_runs VALUES('sample','running')`);
  let prompt;
  let activity = "idle";
  let time = Date.parse("2026-01-01T12:01:00Z");
  const fleet = createFleetService({
    hostSessionId: "root", workerClient: createFleetWorkerClient({ copilotHome: home }),
    now: () => time,
    askHostAgent: async (text) => { prompt = text; return "message-id"; },
    executeHostTool: async (name) => name === "list_sessions_and_chats" || name === "get_sessions_status"
      ? name === "get_sessions_status" && !activity ? [] : [{ id: "root", session_type: "agent", activity }] : [],
  });
  t.after(() => fleet.shutdown());
  await fleet.setViewerActive("test", true);
  const [card] = fleet.snapshot().sharedInbox;
  const target = { itemId: card.id, projectId: card.projectId, conversationId: card.conversationId };
  await fleet.inboxAction({ ...target, operation: "reply", message: "Short" });
  const [tag] = prompt.match(/\[inbox:[a-f0-9]+\]/);
  const completed = JSON.stringify({ reports: [{ ...report, requiresOperator: false, status: "result_ready", sequence: 2 }] });
  writeFileSync(board, completed);
  writeFileSync(join(dir, "events.jsonl"), JSON.stringify({
    type: "assistant.message", timestamp: "2026-01-01T12:02:00Z", data: { content: `${tag}\nGuide ready` },
  }) + "\n");
  const [working] = (await fleet.refreshFleet()).sharedInbox;
  assert.equal(working.stage, "working");
  assert.equal(working.conversation.at(-1).text, "Guide ready");
  writeWorkflow("UPDATE workflow_runs SET status='completed'");
  writeWorkflow("CREATE TABLE factory_runs AS SELECT * FROM workflow_runs");
  for (const status of ["running", "active", "paused", "failed"]) {
    writeWorkflow(`UPDATE factory_runs SET status='${status}' WHERE id='sample'`);
    assert.equal((await fleet.refreshFleet()).sharedInbox[0].stage, "working", status);
  }
  writeWorkflow("UPDATE factory_runs SET status='completed'");
  writeFileSync(board, "{");
  const [stale] = (await fleet.refreshFleet()).sharedInbox;
  assert.equal(stale.canVerify, false);
  assert.equal(stale.canReply, false);
  writeFileSync(board, completed);
  const [ready] = (await fleet.refreshFleet()).sharedInbox;
  assert.equal(ready.stage, "verify");
  assert.equal(ready.title, "Guide");
  time = Date.parse("2026-01-01T12:03:00Z");
  activity = null;
  await assert.rejects(fleet.inboxAction({ ...target, operation: "verify", conversationId: ready.conversationId }), /New evidence/);
  activity = "idle";
  assert.equal((await fleet.refreshFleet()).sharedInbox[0].stage, "waiting");
  writeFileSync(join(dir, "events.jsonl"), JSON.stringify({
    type: "assistant.message", timestamp: "2026-01-01T12:04:00Z", data: { content: `${tag}\nRechecked` },
  }) + "\n");
  const [rechecked] = (await fleet.refreshFleet()).sharedInbox;
  assert.equal(rechecked.stage, "verify");
  await fleet.inboxAction({ ...target, operation: "verify", conversationId: rechecked.conversationId });
  assert.deepEqual(fleet.snapshot().sharedInbox, []);
});

test("coordinator queue pauses keep scoped child owners alongside unrelated saved decisions without todos", async (t) => {
  const home = makeTempCopilotHome(t);
  const root = join(home, "session-state", "root");
  mkdirSync(root, { recursive: true });
  const db = new DatabaseSync(join(root, "session.db"));
  try {
    db.exec(`CREATE TABLE project_queue (id TEXT, title TEXT, status TEXT, owner_session_id TEXT);
      INSERT INTO project_queue VALUES ('A','Build guide','blocked','child'), ('B','Review guide','paused','child'),
        ('C','Check sample','blocked','outside'), ('D','Finished','done','child');`);
  } finally {
    db.close();
  }
  const saved = join(home, "session-state", "child", "extensions", "waiting-on-you");
  mkdirSync(saved, { recursive: true });
  writeFileSync(join(saved, "inbox.json"), JSON.stringify({ items: [
    { id: "choice", title: "Choose theme", status: "Waiting", at: "2026-01-01T00:00:00Z", version: "alpha" },
  ] }));
  const fleet = createFleetService({
    hostSessionId: "root", workerClient: createFleetWorkerClient({ copilotHome: home }),
    executeHostTool: async (name) => name === "list_sessions_and_chats" ? [
      { id: "root" }, { id: "child", parent_session_id: "root" }, { id: "outside", session_type: "agent" },
    ] : [],
  });
  t.after(() => fleet.shutdown());
  const { sharedInbox, sharedAttention } = await fleet.refreshFleet();
  assert.equal(sharedAttention, 1);
  assert.deepEqual(sharedInbox.map((i) => [i.title, i.sessionId, i.stage]), [
    ["Choose theme", "child", "waiting"], ["Build guide", "child", "working"],
    ["Review guide", "child", "working"], ["Check sample", "root", "working"],
  ]);
});

test("managed reports remain distinct while blocked and paused work alone needs no decision", async (t) => {
  const fleet = createFleetService({
    hostSessionId: "root",
    executeHostTool: async (name) => name === "list_sessions_and_chats" ? [
      { id: "root" }, { id: "worker", parent_session_id: "root" }, { id: "paused", parent_session_id: "root" },
    ] : [],
    workerClient: { scan: async () => ({ sessions: [
      { id: "root", board: { operatorReports: ["first", "second"].map((actorId) => ({
        actorId, goalId: null, requiresOperator: true, message: actorId,
      })) } },
      { id: "worker", todos: [{ id: "work", status: "blocked" }] },
      { id: "paused", workflows: [{ id: "run", status: "paused" }] },
    ] }) },
  });
  t.after(() => fleet.shutdown());
  const { sharedAttention, sharedInbox } = await fleet.refreshFleet();
  assert.equal(sharedAttention, 2);
  assert.deepEqual(sharedInbox.filter((i) => i.stage === "waiting").map((i) => i.message), ["first", "second"]);
  assert.deepEqual(sharedInbox.filter((i) => i.stage === "working").map((i) => i.sessionId), ["worker", "paused"]);
});

test("default session scope performs zero fleet scans, zero host RPCs, and zero worker/timer activity", async (t) => {
  let hostRpcCalls = 0;
  let workerScans = 0;

  const progressService = await createProgressService({
    sessionId: "perf-host",
    store: { load: async () => null, save: async () => {} },
    readSources: async () => ({ plan: { exists: false, content: null }, rows: [], dependencies: [] }),
  });

  const fleetService = createFleetService({
    hostSessionId: "perf-host",
    pollIntervalMs: 40,
    executeHostTool: async () => {
      hostRpcCalls += 1;
      return { items: [] };
    },
    workerClient: {
      scan: async () => {
        workerScans += 1;
        return { sessions: [], stats: {} };
      },
      stop: async () => {},
      isRunning: () => false,
    },
  });
  t.after(() => fleetService.shutdown());

  const canvasConfig = createProgressCanvas(progressService, "perf-host", { fleetService });
  const runtime = attachCanvasLifecycle(createCanvasRuntime(canvasConfig), canvasConfig);
  t.after(() => runtime.shutdown());

  // Opening with {} as attributed primary stays in single-session mode: zero fleet activity.
  const panel = await runtime.openInstance({ instanceId: "panel-1", input: {}, ctx: { sessionId: "perf-host", agentId: null } });
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(hostRpcCalls, 0);
  assert.equal(workerScans, 0);
  assert.equal(fleetService.isPolling(), false);

  const endpoint = (p) => {
    const u = new URL(p, panel.url);
    u.search = new URL(panel.url).search;
    return u;
  };

  // Switching scope to projects starts polling only while panel is open in fleet mode.
  const res = await fetch(endpoint("action"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ actionName: "set_scope", input: { scope: "projects", instanceId: "panel-1" } }),
  });
  assert.equal(res.status, 200);
  assert.equal(fleetService.isPolling(), true);
  assert.ok(workerScans >= 1);

  // Closing the panel tears down fleet polling immediately.
  await runtime.closeInstance("panel-1");
  assert.equal(fleetService.isPolling(), false);
});

test("Windows SQLite reader releases file handles immediately, caches by mtime, and yields under exclusive writer locks", (t) => {
  const home = makeTempCopilotHome(t);
  const sessionDir = join(home, "session-state", "cli-session-1");
  mkdirSync(sessionDir, { recursive: true });
  writeFileSync(
    join(sessionDir, "workspace.yaml"),
    "id: cli-session-1\ncwd: C:\\code\\demo\nrepository: jongio/demo\nbranch: feat-x\nclient_name: github/cli\nname: Demo CLI\n",
  );
  const dbPath = join(sessionDir, "session.db");
  seedSessionDb(dbPath, {
    todos: [
      { id: "t1", title: "Write tests", status: "done" },
      { id: "t2", title: "Ship feature", status: "in_progress" },
    ],
    deps: [{ todoId: "t2", dependsOn: "t1" }],
    workflowStatus: "running",
  });

  const cache = createLocalFleetCache();
  const first = readLocalFleetSnapshot({ copilotHome: home, cache, sqliteTimeoutMs: 40 });
  assert.equal(first.sessions.length, 1);
  assert.equal(first.sessions[0].todos.length, 2);
  assert.equal(first.stats.sqliteOpens, 1);

  // Second read with unchanged mtime performs ZERO SQLite opens.
  const second = readLocalFleetSnapshot({ copilotHome: home, cache, sqliteTimeoutMs: 40 });
  assert.equal(second.stats.sqliteOpens, 0);
  assert.equal(second.sessions[0].todos.length, 2);

  // Simulate an active session holding an EXCLUSIVE transaction on session.db while mtime changes.
  const writer = new DatabaseSync(dbPath, { timeout: 1000 });
  try {
    writer.exec("PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE; INSERT INTO todos (id, title, status) VALUES ('t3', 'Busy write', 'pending');");
    const future = new Date(Date.now() + 5000);
    utimesSync(dbPath, future, future);

    const startMs = performance.now();
    const underLock = readLocalFleetSnapshot({ copilotHome: home, cache, sqliteTimeoutMs: 25 });
    const elapsedMs = performance.now() - startMs;
    assert.ok(elapsedMs < 500, `expected non-blocking fallback under lock, took ${elapsedMs}ms`);
    // Preserves previously cached todos instead of wiping or crashing.
    assert.equal(underLock.sessions[0].todos.length, 2);
    writer.exec("COMMIT; PRAGMA locking_mode = NORMAL;");
  } finally {
    writer.close();
  }

  // After writer commits, next read picks up all 3 todos cleanly.
  const afterCommit = readLocalFleetSnapshot({ copilotHome: home, cache, sqliteTimeoutMs: 40 });
  assert.equal(afterCommit.sessions[0].todos.length, 3);

  // Also verify unvalidated workspace.yaml IDs, root abort vs child events, hook-resolved prompts, and overlapping request IDs.
  writeFileSync(
    join(sessionDir, "workspace.yaml"),
    "id: \"cli-session-1; calc.exe\"\nrepository: jongio/demo\nclient_name: github/cli\n",
  );
  writeFileSync(
    join(sessionDir, "events.jsonl"),
    [
      JSON.stringify({ type: "session.error", timestamp: "2026-11-11T10:00:00Z", data: { message: "503 overloaded" } }),
      JSON.stringify({ type: "subagent.failed", timestamp: "2026-11-11T10:00:01Z", data: { agentId: "s1", error: "boom" } }),
      JSON.stringify({ type: "abort", timestamp: "2026-11-11T10:00:05Z", data: {} }),
      // Child turn_start after root abort MUST NOT clear parent rootCancelled!
      JSON.stringify({ type: "assistant.turn_start", agentId: "child-1", timestamp: "2026-11-11T10:00:06Z", data: { agentId: "child-1" } }),
      // Hook-resolved permission request MUST NOT mark session waiting!
      JSON.stringify({ type: "permission.requested", timestamp: "2026-11-11T10:00:07Z", data: { requestId: "hook-1", resolvedByHook: true } }),
      // Overlapping user_input A and B where A completes leaves B pending!
      JSON.stringify({ type: "user_input.requested", timestamp: "2026-11-11T10:00:08Z", data: { requestId: "ask-a", question: "First?" } }),
      JSON.stringify({ type: "user_input.requested", timestamp: "2026-11-11T10:00:09Z", data: { requestId: "ask-b", question: "Second?" } }),
      JSON.stringify({ type: "user_input.completed", timestamp: "2026-11-11T10:00:10Z", data: { requestId: "ask-a" } }),
    ].join("\n") + "\n",
  );
  const sanitizedSnap = readLocalFleetSnapshot({ copilotHome: home, cache, sqliteTimeoutMs: 40 });
  assert.equal(sanitizedSnap.sessions[0].id, "cli-session-1");
  assert.equal(sanitizedSnap.sessions[0].tailState?.rootCancelled, true);
  assert.equal(sanitizedSnap.sessions[0].tailState?.lastError, null);
  assert.equal(sanitizedSnap.sessions[0].tailState?.pendingPermission, null);
  assert.equal(sanitizedSnap.sessions[0].tailState?.awaitingInput?.requestId, "ask-b");
  assert.equal(sanitizedSnap.sessions[0].tailState?.awaitingInput?.question, "Second?");

  // Unterminated initial JSONL line is preserved as remainder and completed on subsequent append!
  const partialSessionDir = join(home, "session-state", "partial-jsonl-1");
  mkdirSync(partialSessionDir, { recursive: true });
  writeFileSync(join(partialSessionDir, "workspace.yaml"), "id: partial-jsonl-1\nrepository: jongio/demo\nclient_name: github/cli\n");
  const fullRecord = JSON.stringify({ type: "user_input.requested", timestamp: "2026-11-11T12:00:00Z", data: { requestId: "frag-1", question: "Fragmented?" } }) + "\n";
  const halfIdx = Math.floor(fullRecord.length / 2);
  const partialEventsPath = join(partialSessionDir, "events.jsonl");
  writeFileSync(partialEventsPath, fullRecord.slice(0, halfIdx));
  const partialRead1 = readLocalFleetSnapshot({ copilotHome: home, cache, sqliteTimeoutMs: 40 });
  assert.equal(partialRead1.sessions.find((s) => s.id === "partial-jsonl-1")?.tailState?.awaitingInput, null);

  writeFileSync(partialEventsPath, fullRecord);
  const nextTick = new Date(Date.now() + 8000);
  utimesSync(partialEventsPath, nextTick, nextTick);
  const partialRead2 = readLocalFleetSnapshot({ copilotHome: home, cache, sqliteTimeoutMs: 40 });
  assert.equal(partialRead2.sessions.find((s) => s.id === "partial-jsonl-1")?.tailState?.awaitingInput?.question, "Fragmented?");
  assert.deepEqual(
    sanitizedSnap.sessions[0].tailState?.subagents.filter((s) => s.state === "failed"),
    [],
  );

  // Prove zero Windows handles remain open: renaming and deleting the session directory succeeds immediately on Windows.
  const renamedDir = join(home, "session-state", "cli-session-1-archived");
  renameSync(sessionDir, renamedDir);
  rmSync(renamedDir, { recursive: true, force: true });
});

test("server registry reader strips secret tokens and network endpoints before returning state", (t) => {
  const home = makeTempCopilotHome(t);
  const serversDir = join(home, "servers");
  const sessionDir = join(home, "session-state", "srv-session-1");
  mkdirSync(serversDir, { recursive: true });
  mkdirSync(sessionDir, { recursive: true });
  writeFileSync(join(sessionDir, "workspace.yaml"), "id: srv-session-1\nrepository: jongio/skills\nclient_name: github/cli\n");
  writeFileSync(
    join(serversDir, `${process.pid}.json`),
    JSON.stringify({
      schemaVersion: 2,
      kind: "managed-server",
      pid: process.pid,
      host: "127.0.0.1",
      port: 59123,
      token: "SECRET_BEARER_TOKEN_DO_NOT_LEAK_999",
      sessionId: "srv-session-1",
      status: "attention",
      attentionKind: "user_input",
      statusRevision: 7,
      lastTerminalEvent: "turn_end",
      startedAt: "2026-11-11T19:00:00.000Z",
      copilotVersion: "1.0.106",
    }),
  );

  const snapshot = readLocalFleetSnapshot({ copilotHome: home });
  const serialized = JSON.stringify(snapshot);
  assert.equal(serialized.includes("SECRET_BEARER_TOKEN_DO_NOT_LEAK_999"), false);
  assert.equal(serialized.includes("59123"), false);
  assert.equal(serialized.includes('"token"'), false);
  assert.equal(snapshot.sessions[0].liveServer?.status, "attention");
  assert.equal(snapshot.sessions[0].liveServer?.attentionKind, "user_input");
});

test("worker client bounds large session directories and 512KB event logs off the main thread and stops cleanly", async (t) => {
  const home = makeTempCopilotHome(t);
  const stateRoot = join(home, "session-state");
  mkdirSync(stateRoot, { recursive: true });

  const now = Date.now();
  for (let i = 0; i < 65; i += 1) {
    const id = `bulk-session-${String(i).padStart(3, "0")}`;
    const dir = join(stateRoot, id);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "workspace.yaml"), `id: ${id}\nrepository: jongio/skills\nclient_name: github/cli\nname: Session ${i}\n`);
    if (i === 64) {
      // 512 KB events.jsonl: tail reader must read only the last 64 KB and still capture the latest state.
      const filler = `${JSON.stringify({ type: "assistant.message", timestamp: "2026-11-11T10:00:00Z", data: { content: "x".repeat(500) } })}\n`.repeat(950);
      const finalEvents = [
        JSON.stringify({ type: "subagent.started", timestamp: "2026-11-11T11:00:00Z", data: { agentId: "sub-1", name: "explore" } }),
        JSON.stringify({ type: "user_input.requested", timestamp: "2026-11-11T11:01:00Z", data: { requestId: "req-9", question: "Pick target?" } }),
      ].join("\n") + "\n";
      writeFileSync(join(dir, "events.jsonl"), filler + finalEvents);
    }
    const stamp = new Date(now - (65 - i) * 1000);
    utimesSync(dir, stamp, stamp);
    utimesSync(join(dir, "workspace.yaml"), stamp, stamp);
  }

  const client = createFleetWorkerClient({ copilotHome: home, maxSessions: 20 });
  t.after(() => client.stop());

  let maxLagMs = 0;
  let lastTick = performance.now();
  const lagTimer = setInterval(() => {
    const current = performance.now();
    const lag = current - lastTick - 5;
    if (lag > maxLagMs) maxLagMs = lag;
    lastTick = current;
  }, 5);

  let result;
  try {
    result = await client.scan();
  } finally {
    clearInterval(lagTimer);
  }

  assert.equal(client.isRunning(), true);
  assert.equal(result.sessions.length, 20);
  assert.equal(result.stats.totalDiscoveredDirs, 65);
  const newest = result.sessions.find((s) => s.id === "bulk-session-064");
  assert.ok(newest);
  assert.equal(newest.tailState?.awaitingInput?.question, "Pick target?");
  // Cold 512 KB tail with no root lifecycle event and no waiting prompt would mark lifecycleUnknown; verify oldest live session priority & scratch board fallback too:
  const oldLiveDir = join(stateRoot, "bulk-session-000");
  writeFileSync(join(oldLiveDir, `inuse.${process.pid}.lock`), "");
  const scratchDir = join(oldLiveDir, "extensions", "session-progress");
  mkdirSync(scratchDir, { recursive: true });
  writeFileSync(
    join(scratchDir, "board.json"),
    JSON.stringify({
      activeGoalId: "g2",
      goals: [
        { id: "g1", taskIds: ["m1"], delivery: { phase: "awaiting_merge_approval", status: "waiting" } },
        { id: "g2", taskIds: ["m1"], delivery: { phase: "implementing", status: "running" } },
      ],
      delivery: { phase: "awaiting_merge_approval", status: "waiting" },
      hierarchy: [{ parentId: "m1", childIds: ["c1"] }],
      agents: [],
      reports: [],
    }),
  );
  const reprioritized = await client.scan();
  const prioritizedLive = reprioritized.sessions.find((s) => s.id === "bulk-session-000");
  assert.ok(prioritizedLive, "expected live older CLI session to be prioritized ahead of inactive newer dirs");
  assert.deepEqual(prioritizedLive.board?.hierarchy, [{ parentId: "m1", childIds: ["c1"] }]);
  assert.equal(prioritizedLive.board?.delivery?.phase, "implementing");
  assert.ok(maxLagMs < 100, `expected main-thread event loop to stay responsive, maxLagMs=${maxLagMs}`);

  await client.stop();
  assert.equal(client.isRunning(), false);
});

test("fleet service coalesces concurrent refreshes and backs off polling when host RPCs are slow", async (t) => {
  let listCalls = 0;
  const fleetService = createFleetService({
    hostSessionId: "host-1",
    pollIntervalMs: 100,
    maxPollIntervalMs: 800,
    slowRpcThresholdMs: 30,
    executeHostTool: async (name) => {
      if (name === "list_sessions_and_chats") {
        listCalls += 1;
        await new Promise((r) => setTimeout(r, 60));
        return [];
      }
      return [];
    },
    workerClient: {
      scan: async () => ({ sessions: [], stats: {} }),
      stop: async () => {},
      isRunning: () => false,
    },
  });
  t.after(() => fleetService.shutdown());

  // Concurrent refresh calls coalesce into a single host RPC flight, and viewerless refresh stops any worker on exit.
  let workerStopped = 0;
  const viewerlessFleet = createFleetService({
    hostSessionId: "host-2",
    executeHostTool: async () => [],
    workerClient: {
      scan: async () => ({ sessions: [], stats: {} }),
      stop: async () => { workerStopped += 1; },
      isRunning: () => false,
    },
  });
  t.after(() => viewerlessFleet.shutdown());
  await viewerlessFleet.refreshFleet();
  assert.ok(workerStopped >= 1, "expected viewerless refreshFleet to stop workerClient in finally");

  const [a, b, c] = await Promise.all([
    fleetService.refreshFleet(),
    fleetService.refreshFleet(),
    fleetService.refreshFleet(),
  ]);
  assert.equal(listCalls, 1);
  assert.equal(a.revision, b.revision);
  assert.equal(b.revision, c.revision);
  // Slow RPC (>30ms) backs off the interval from 100ms to 200ms.
  assert.equal(fleetService.currentPollIntervalMs(), 200);
});

test("local fleet reader projects project_queue and fleet service parses live object activity, project_repo, and questions", async (t) => {
  const home = makeTempCopilotHome(t);
  const coordDir = join(home, "session-state", "proj-coord-1");
  mkdirSync(coordDir, { recursive: true });
  writeFileSync(join(coordDir, "workspace.yaml"), "id: proj-coord-1\nname: Sample Project\n");
  const db = new DatabaseSync(join(coordDir, "session.db"));
  try {
    db.exec(`
      CREATE TABLE todos (id TEXT PRIMARY KEY, title TEXT NOT NULL, description TEXT DEFAULT '', status TEXT NOT NULL DEFAULT 'pending', updated_at TEXT DEFAULT CURRENT_TIMESTAMP);
      CREATE TABLE todo_deps (todo_id TEXT NOT NULL, depends_on TEXT NOT NULL);
      CREATE TABLE project_queue (id TEXT PRIMARY KEY, title TEXT NOT NULL, kind TEXT NOT NULL, priority TEXT DEFAULT 'P1', target_repo TEXT NOT NULL, predicted_surfaces TEXT DEFAULT '[]', ratchet INTEGER DEFAULT 0, status TEXT DEFAULT 'queued', depends_on TEXT DEFAULT '[]', updated_at TEXT DEFAULT CURRENT_TIMESTAMP);
      INSERT INTO project_queue (id, title, kind, target_repo, status, depends_on) VALUES
        ('Q-01', 'Ship feature', 'feature', 'example-org/sample-app', 'done', '[]'),
        ('Q-02', 'Verify layout', 'ux', 'example-org/sample-app', 'in_progress', '["Q-01"]'),
        ('Q-03', 'Dropped task', 'bug', 'example-org/sample-app', 'cancelled', '[]');
    `);
  } finally {
    db.close();
  }

  const localSnap = readLocalFleetSnapshot({ copilotHome: home, sqliteTimeoutMs: 50 });
  const coordLocal = localSnap.sessions.find((s) => s.id === "proj-coord-1");
  assert.ok(coordLocal);
  assert.deepEqual(coordLocal.todos.map((row) => [row.id, row.status]), [
    ["queue:Q-01", "done"],
    ["queue:Q-02", "in_progress"],
  ]);
  assert.deepEqual(coordLocal.dependencies, [{ todoId: "queue:Q-02", dependsOn: "queue:Q-01" }]);

  // Fleet reader fails closed (todosTruncated=true, no busy-lock misclassification) when a todo uses the reserved "queue:" prefix.
  const badDir = join(home, "session-state", "bad-namespace-1");
  mkdirSync(badDir, { recursive: true });
  writeFileSync(join(badDir, "workspace.yaml"), "id: bad-namespace-1\nname: Bad Namespace\n");
  const badDb = new DatabaseSync(join(badDir, "session.db"));
  try {
    badDb.exec(`
      CREATE TABLE todos (id TEXT PRIMARY KEY, title TEXT NOT NULL, description TEXT DEFAULT '', status TEXT NOT NULL DEFAULT 'done', updated_at TEXT DEFAULT CURRENT_TIMESTAMP);
      CREATE TABLE todo_deps (todo_id TEXT NOT NULL, depends_on TEXT NOT NULL);
      CREATE TABLE project_queue (id TEXT PRIMARY KEY, title TEXT NOT NULL, kind TEXT NOT NULL, target_repo TEXT NOT NULL, status TEXT DEFAULT 'in_progress', updated_at TEXT DEFAULT CURRENT_TIMESTAMP);
      INSERT INTO todos (id, title, status) VALUES ('queue:Q-01', 'Spoofed', 'done');
      INSERT INTO project_queue (id, title, kind, target_repo, status) VALUES ('Q-01', 'Real work', 'bug', 'example-org/sample-app', 'in_progress');
    `);
  } finally {
    badDb.close();
  }
  const badSnap = readLocalFleetSnapshot({ copilotHome: home, sqliteTimeoutMs: 50 });
  assert.equal(badSnap.stats.sqliteBusySkips, 0);
  const badSess = badSnap.sessions.find((s) => s.id === "bad-namespace-1");
  assert.equal(badSess?.todosTruncated, true);
  assert.deepEqual(badSess?.todos, []);

  const fleetService = createFleetService({
    hostSessionId: "proj-coord-1",
    executeHostTool: async (name) => {
      if (name === "list_sessions_and_chats") {
        return [
          { type: "chat", id: "proj-coord-1", title: "Sample Project", app_url: "ghapp://sessions/proj-coord-1" },
          {
            type: "session",
            id: "worker-1",
            name: "UI worker",
            project_repo: "example-org/sample-app",
            coordinating_creator_session_id: "proj-coord-1",
            app_url: "ghapp://sessions/worker-1",
          },
          {
            type: "session",
            id: "worker-2",
            name: "Multi-question worker",
            project_repo: "example-org/sample-app",
            coordinating_creator_session_id: "proj-coord-1",
            app_url: "ghapp://sessions/worker-2",
          },
        ];
      }
      if (name === "get_sessions_status") {
        return [
          { id: "proj-coord-1", session_type: "agent", activity: { status: "idle" }, mode: "interactive" },
          {
            id: "worker-1",
            project_repo: "example-org/sample-app",
            activity: { status: "busy", busy_for_seconds: 42 },
            mode: "autopilot",
          },
          {
            id: "worker-2",
            project_repo: "example-org/sample-app",
            activity: { status: "busy", busy_for_seconds: 90, waiting_on: "user_input" },
            mode: "plan",
            awaiting_user_input: true,
            awaiting_input: {
              request_id: "req-multi-1",
              prompt: "Choose behavior and scope",
              questions: [
                { id: "q1", text: "Behavior", choices: ["A", "B"] },
                { id: "q2", text: "Scope", choices: ["X", "Y"] },
              ],
            },
          },
        ];
      }
      return [];
    },
    workerClient: {
      scan: async () => localSnap,
      stop: async () => {},
      isRunning: () => false,
    },
  });
  t.after(() => fleetService.shutdown());

  const fleet = await fleetService.refreshFleet();
  const coord = fleet.sessions.find((s) => s.id === "proj-coord-1");
  assert.deepEqual(coord.taskProgress, { done: 1, total: 2, percent: 50, truncated: false });
  assert.equal(coord.projectName, "Sample Project");

  const w1 = fleet.sessions.find((s) => s.id === "worker-1");
  assert.equal(w1.activity, "busy");
  assert.equal(w1.busyDurationMs, 42000);
  assert.equal(w1.repo, "example-org/sample-app");
  assert.equal(w1.parentSessionId, "proj-coord-1");

  const w2 = fleet.sessions.find((s) => s.id === "worker-2");
  assert.equal(w2.activity, "waiting");
  const w2Inbox = fleet.inbox.find((item) => item.sessionId === "worker-2" && item.kind === "ask_user");
  assert.ok(w2Inbox);
  assert.equal(w2Inbox.canAnswerInline, false, "multi-question forms must link to the session instead of single-answer reply");
});

test("local reader skips dot and empty non-session dirs and project coordinators scope fleet view to their own children", async (t) => {
  const home = makeTempCopilotHome(t);
  const stateRoot = join(home, "session-state");
  // Hidden internal lock directory and empty optimistic-chat placeholder must be ignored.
  mkdirSync(join(stateRoot, ".session-operation-locks"), { recursive: true });
  writeFileSync(join(stateRoot, ".session-operation-locks", "abc.lock"), "");
  mkdirSync(join(stateRoot, "optimistic-chat-11111111-2222-3333-4444-555555555555", "files"), { recursive: true });
  // Real sessions: coordinator + 1 coordinated child + 1 unrelated CLI session on another repo.
  mkdirSync(join(stateRoot, "proj-coord-scope"), { recursive: true });
  writeFileSync(join(stateRoot, "proj-coord-scope", "workspace.yaml"), "id: proj-coord-scope\nname: My Project\n");
  mkdirSync(join(stateRoot, "child-scope-1"), { recursive: true });
  writeFileSync(join(stateRoot, "child-scope-1", "workspace.yaml"), "id: child-scope-1\nrepository: example-org/app-a\n");
  mkdirSync(join(stateRoot, "unrelated-cli-1"), { recursive: true });
  writeFileSync(join(stateRoot, "unrelated-cli-1", "workspace.yaml"), "id: unrelated-cli-1\nrepository: example-org/other-repo\nclient_name: github/cli\n");

  const localSnap = readLocalFleetSnapshot({ copilotHome: home, sqliteTimeoutMs: 50 });
  assert.deepEqual(
    localSnap.sessions.map((s) => s.id).sort(),
    ["child-scope-1", "proj-coord-scope", "unrelated-cli-1"],
  );

  const fleetService = createFleetService({
    hostSessionId: "proj-coord-scope",
    executeHostTool: async (name) => {
      if (name === "list_repositories") {
        return [
          { id: "r1", name: "app-a", github_repo: "example-org/app-a", default_branch: "main" },
          { id: "r2", name: "other-repo", github_repo: "example-org/other-repo", default_branch: "main" },
        ];
      }
      if (name === "list_sessions_and_chats") {
        return [
          { type: "chat", id: "proj-coord-scope", title: "My Project" },
          { type: "session", id: "child-scope-1", name: "Child A", project_repo: "example-org/app-a", coordinating_creator_session_id: "proj-coord-scope" },
          { type: "session", id: "unrelated-desktop-1", name: "Other Project Session", project_repo: "example-org/other-repo" },
          { type: "chat", id: "unrelated-chat-1", title: "Random chat" },
        ];
      }
      if (name === "get_sessions_status") {
        // Persistent Project receives only itself + its coordinated child.
        return [
          { id: "proj-coord-scope", session_type: "agent", activity: { status: "idle" } },
          { id: "child-scope-1", project_repo: "example-org/app-a", activity: { status: "busy", busy_for_seconds: 12 } },
        ];
      }
      return [];
    },
    workerClient: {
      scan: async () => localSnap,
      stop: async () => {},
      isRunning: () => false,
    },
  });
  t.after(() => fleetService.shutdown());

  const fleet = await fleetService.refreshFleet();
  assert.equal(fleet.coordinatorScoped, true);
  assert.equal(fleet.projectScoped, true);
  assert.deepEqual(
    fleet.sessions.map((s) => s.id).sort(),
    ["child-scope-1", "proj-coord-scope"],
  );
  assert.equal(fleet.projects.some((p) => p.key === "example-org/other-repo"), false);

  // Equal-sized catalog and status responses (only this Project + its child) must STILL enforce projectScoped and exclude unrelated local CLI sessions!
  const equalSizedFleet = createFleetService({
    hostSessionId: "proj-coord-scope",
    executeHostTool: async (name) => {
      if (name === "list_sessions_and_chats") {
        return [
          { type: "chat", id: "proj-coord-scope", title: "My Project" },
          { type: "session", id: "child-scope-1", name: "Child A", project_repo: "example-org/app-a", coordinating_creator_session_id: "proj-coord-scope" },
        ];
      }
      if (name === "get_sessions_status") {
        return [
          { id: "proj-coord-scope", session_type: "agent", activity: { status: "idle" } },
          { id: "child-scope-1", project_repo: "example-org/app-a", activity: { status: "busy" }, coordinating_creator_session_id: "proj-coord-scope" },
        ];
      }
      return [];
    },
    workerClient: {
      scan: async () => localSnap,
      stop: async () => {},
      isRunning: () => false,
    },
  });
  t.after(() => equalSizedFleet.shutdown());
  const eqSnap = await equalSizedFleet.refreshFleet();
  assert.equal(eqSnap.coordinatorScoped, false);
  assert.equal(eqSnap.projectScoped, true);
  assert.deepEqual(
    eqSnap.sessions.map((s) => s.id).sort(),
    ["child-scope-1", "proj-coord-scope"],
  );
  assert.equal(eqSnap.sessions.some((s) => s.id === "unrelated-cli-1"), false);

  // 1. Standalone host receiving a partial status response (no Project/parent metadata) must NOT be trapped in projectScoped.
  const standaloneFleet = createFleetService({
    hostSessionId: "standalone-host",
    executeHostTool: async (name) => {
      if (name === "list_sessions_and_chats") {
        return [
          { type: "session", id: "standalone-host", name: "Host", project_repo: "example-org/app-a" },
          { type: "session", id: "other-desktop", name: "Sibling", project_repo: "example-org/other-repo" },
        ];
      }
      if (name === "get_sessions_status") {
        return [{ id: "standalone-host", activity: { status: "idle" } }];
      }
      return [];
    },
    workerClient: { scan: async () => localSnap, stop: async () => {}, isRunning: () => false },
  });
  t.after(() => standaloneFleet.shutdown());
  const standaloneSnap = await standaloneFleet.refreshFleet();
  assert.equal(standaloneSnap.coordinatorScoped, true);
  assert.equal(standaloneSnap.projectScoped, false);
  assert.equal(standaloneSnap.sessions.some((s) => s.id === "other-desktop"), true);
  assert.equal(standaloneSnap.sessions.some((s) => s.id === "unrelated-cli-1"), true);

  // 2. Conflicting parent metadata excludes another Project's worker even if it appears in get_sessions_status.
  const projectWithForeignWorker = createFleetService({
    hostSessionId: "proj-coord-scope",
    executeHostTool: async (name) => {
      if (name === "list_sessions_and_chats") {
        return [
          { type: "chat", id: "proj-coord-scope", title: "My Project" },
          { type: "session", id: "child-scope-1", name: "Own Child", project_repo: "example-org/app-a", coordinating_creator_session_id: "proj-coord-scope" },
          { type: "session", id: "foreign-child", name: "Other Project Child", project_repo: "example-org/other-repo", coordinating_creator_session_id: "other-project-99" },
          { type: "session", id: "reassigned-child", name: "Reassigned Child", project_repo: "example-org/other-repo", coordinating_creator_session_id: "other-project-99" },
        ];
      }
      if (name === "get_sessions_status") {
        return [
          { id: "proj-coord-scope", session_type: "agent", activity: { status: "idle" } },
          { id: "foreign-child", activity: { status: "busy" }, coordinating_creator_session_id: "other-project-99" },
          // Stale status response claiming Project A ownership must NOT override catalog ownership by Project B.
          { id: "reassigned-child", activity: { status: "idle" }, coordinating_creator_session_id: "proj-coord-scope" },
        ];
      }
      return [];
    },
    workerClient: {
      scan: async () => ({
        ...localSnap,
        sessions: [
          ...localSnap.sessions,
          { id: "reassigned-child", name: "Reassigned Child", repository: "example-org/other-repo", todos: [], updatedAt: new Date().toISOString() },
        ],
      }),
      stop: async () => {},
      isRunning: () => false,
    },
  });
  t.after(() => projectWithForeignWorker.shutdown());
  await projectWithForeignWorker.setViewerActive("panel-proj-a", true);
  const ownedSnap = projectWithForeignWorker.snapshot();
  assert.equal(ownedSnap.projectScoped, true);
  assert.deepEqual(ownedSnap.sessions.map((s) => s.id).sort(), ["child-scope-1", "proj-coord-scope"]);
});

test("reopen awaiting slow service.refresh does not override a newer set_scope('session') transition", async (t) => {
  let blockRefresh = false;
  let releaseRefresh = () => {};
  let refreshStarted = () => {};
  const refreshStartedPromise = new Promise((r) => { refreshStarted = r; });

  const progressService = await createProgressService({
    sessionId: "reopen-race-host",
    store: { load: async () => null, save: async () => {} },
    readSources: async () => {
      if (blockRefresh) {
        refreshStarted();
        await new Promise((r) => { releaseRefresh = r; });
      }
      return { plan: { exists: false, content: null }, rows: [], dependencies: [] };
    },
  });
  const fleetService = createFleetService({
    hostSessionId: "reopen-race-host",
    pollIntervalMs: 50,
    executeHostTool: async () => [],
    workerClient: { scan: async () => ({ sessions: [], stats: {} }), stop: async () => {}, isRunning: () => false },
  });
  t.after(() => fleetService.shutdown());

  const canvasConfig = createProgressCanvas(progressService, "reopen-race-host", { fleetService });
  const runtime = attachCanvasLifecycle(createCanvasRuntime(canvasConfig), canvasConfig);
  t.after(() => runtime.shutdown());

  // Open panel in fleet mode first.
  const panel = await runtime.openInstance({
    instanceId: "panel-race",
    input: { scope: "fleet" },
    ctx: { sessionId: "reopen-race-host", agentId: null },
  });
  assert.equal(fleetService.isPolling(), true);

  // Start a fleet reopen blocked on service.refresh(), then switch to "session" before refresh resolves.
  blockRefresh = true;
  const pendingReopen = runtime.openInstance({
    instanceId: "panel-race",
    input: { scope: "fleet" },
    ctx: { sessionId: "reopen-race-host", agentId: null },
  });
  await refreshStartedPromise;

  const actionUrl = new URL("/action", panel.url);
  actionUrl.search = new URL(panel.url).search;
  const switchRes = await fetch(actionUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ actionName: "set_scope", input: { scope: "session" } }),
  });
  assert.equal(switchRes.status, 200);
  assert.equal(fleetService.isPolling(), false);

  // Now let the stale reopen's refresh finish; session scope must remain active and polling must stay off.
  releaseRefresh();
  await pendingReopen;
  assert.equal(fleetService.isPolling(), false);
  const stateUrl = new URL("/state", panel.url);
  stateUrl.search = new URL(panel.url).search;
  const finalState = await (await fetch(stateUrl)).json();
  assert.equal(finalState.activeScope, "session");
});

test("concurrent opens of two primary panels keep both registered as fleet viewers", async (t) => {
  let refreshCount = 0;
  let releaseFirstRefresh = () => {};
  let firstRefreshStarted = () => {};
  const firstRefreshPromise = new Promise((r) => { firstRefreshStarted = r; });

  const progressService = await createProgressService({
    sessionId: "two-panel-host",
    store: { load: async () => null, save: async () => {} },
    readSources: async () => {
      refreshCount += 1;
      if (refreshCount === 1) {
        firstRefreshStarted();
        await new Promise((r) => { releaseFirstRefresh = r; });
      }
      return { plan: { exists: false, content: null }, rows: [], dependencies: [] };
    },
  });
  const fleetService = createFleetService({
    hostSessionId: "two-panel-host",
    pollIntervalMs: 50,
    executeHostTool: async () => [],
    workerClient: { scan: async () => ({ sessions: [], stats: {} }), stop: async () => {}, isRunning: () => false },
  });
  t.after(() => fleetService.shutdown());

  const canvasConfig = createProgressCanvas(progressService, "two-panel-host", { fleetService });
  const runtime = attachCanvasLifecycle(createCanvasRuntime(canvasConfig), canvasConfig);
  t.after(() => runtime.shutdown());

  // Open panel A first (blocks in service.refresh), then start panel B concurrently before releasing refresh.
  const openA = runtime.openInstance({
    instanceId: "panel-a",
    input: { scope: "fleet" },
    ctx: { sessionId: "two-panel-host", agentId: null },
  });
  await firstRefreshPromise;
  const openB = runtime.openInstance({
    instanceId: "panel-b",
    input: { scope: "fleet" },
    ctx: { sessionId: "two-panel-host", agentId: null },
  });
  await new Promise((r) => setTimeout(r, 15));
  releaseFirstRefresh();
  const [panelA, panelB] = await Promise.all([openA, openB]);
  assert.equal(fleetService.isPolling(), true);

  // Closing panel B must keep panel A registered as a fleet viewer with polling and projects scope active.
  await runtime.closeInstance("panel-b");
  assert.equal(fleetService.isPolling(), true);
  const stateUrlA = new URL("/state", panelA.url);
  stateUrlA.search = new URL(panelA.url).search;
  const stateA = await (await fetch(stateUrlA)).json();
  assert.equal(stateA.activeScope, "projects");

  // Closing panel A stops polling cleanly.
  await runtime.closeInstance("panel-a");
  assert.equal(fleetService.isPolling(), false);
  assert.ok(panelB.url);
});

test("closing a newer concurrent fleet panel before refresh completes preserves fleet scope for the surviving panel", async (t) => {
  let refreshCount = 0;
  let releaseFirstRefresh = () => {};
  let firstRefreshStarted = () => {};
  const firstRefreshPromise = new Promise((r) => { firstRefreshStarted = r; });

  const progressService = await createProgressService({
    sessionId: "cancel-winner-host",
    store: { load: async () => null, save: async () => {} },
    readSources: async () => {
      refreshCount += 1;
      if (refreshCount === 1) {
        firstRefreshStarted();
        await new Promise((r) => { releaseFirstRefresh = r; });
      }
      return { plan: { exists: false, content: null }, rows: [], dependencies: [] };
    },
  });
  const fleetService = createFleetService({
    hostSessionId: "cancel-winner-host",
    pollIntervalMs: 50,
    executeHostTool: async () => [],
    workerClient: { scan: async () => ({ sessions: [], stats: {} }), stop: async () => {}, isRunning: () => false },
  });
  t.after(() => fleetService.shutdown());

  const canvasConfig = createProgressCanvas(progressService, "cancel-winner-host", { fleetService });
  const runtime = attachCanvasLifecycle(createCanvasRuntime(canvasConfig), canvasConfig);
  t.after(() => runtime.shutdown());

  // Open panel A (blocks in service.refresh), then open panel B concurrently, then close B BEFORE releasing refresh.
  const openA = runtime.openInstance({
    instanceId: "panel-a",
    input: { scope: "fleet" },
    ctx: { sessionId: "cancel-winner-host", agentId: null },
  });
  await firstRefreshPromise;
  const openB = runtime.openInstance({
    instanceId: "panel-b",
    input: { scope: "fleet" },
    ctx: { sessionId: "cancel-winner-host", agentId: null },
  });
  await new Promise((r) => setTimeout(r, 15));
  await runtime.closeInstance("panel-b");

  // Release refresh: surviving panel A must win the transition, enter projects scope, and start fleet polling.
  releaseFirstRefresh();
  const [panelA] = await Promise.all([openA, openB]);
  assert.equal(fleetService.isPolling(), true);
  const stateUrlA = new URL("/state", panelA.url);
  stateUrlA.search = new URL(panelA.url).search;
  const stateA = await (await fetch(stateUrlA)).json();
  assert.equal(stateA.activeScope, "projects");

  await runtime.closeInstance("panel-a");
  assert.equal(fleetService.isPolling(), false);
});

test("closing one of two concurrent panels during fleet discovery preserves fleet scope for the surviving panel", async (t) => {
  let releaseDiscovery = () => {};
  let discoveryStarted = () => {};
  const discoveryStartedPromise = new Promise((r) => { discoveryStarted = r; });
  let scanCalls = 0;

  const progressService = await createProgressService({
    sessionId: "discovery-close-host",
    store: { load: async () => null, save: async () => {} },
    readSources: async () => ({ plan: { exists: false, content: null }, rows: [], dependencies: [] }),
  });
  const fleetService = createFleetService({
    hostSessionId: "discovery-close-host",
    pollIntervalMs: 50,
    executeHostTool: async () => [],
    workerClient: {
      scan: async () => {
        scanCalls += 1;
        if (scanCalls === 1) {
          discoveryStarted();
          await new Promise((r) => { releaseDiscovery = r; });
        }
        return { sessions: [], stats: {} };
      },
      stop: async () => {},
      isRunning: () => false,
    },
  });
  t.after(() => fleetService.shutdown());

  const canvasConfig = createProgressCanvas(progressService, "discovery-close-host", { fleetService });
  const runtime = attachCanvasLifecycle(createCanvasRuntime(canvasConfig), canvasConfig);
  t.after(() => runtime.shutdown());

  // Open panel A (finishes progress refresh, then blocks in fleet discovery) and panel B concurrently.
  const openA = runtime.openInstance({
    instanceId: "panel-a",
    input: { scope: "fleet" },
    ctx: { sessionId: "discovery-close-host", agentId: null },
  });
  await discoveryStartedPromise;
  const openB = runtime.openInstance({
    instanceId: "panel-b",
    input: { scope: "fleet" },
    ctx: { sessionId: "discovery-close-host", agentId: null },
  });
  await new Promise((r) => setTimeout(r, 15));

  // Close panel B WHILE fleet discovery is still in flight for panel A.
  await runtime.closeInstance("panel-b");
  releaseDiscovery();
  const [panelA] = await Promise.all([openA, openB]);

  assert.equal(fleetService.isPolling(), true);
  const stateUrlA = new URL("/state", panelA.url);
  stateUrlA.search = new URL(panelA.url).search;
  const stateA = await (await fetch(stateUrlA)).json();
  assert.equal(stateA.activeScope, "projects");

  await runtime.closeInstance("panel-a");
  assert.equal(fleetService.isPolling(), false);
});

test("closing the initiating panel during fleet discovery still schedules polling for a surviving concurrent panel", async (t) => {
  let releaseDiscovery = () => {};
  let discoveryStarted = () => {};
  const discoveryStartedPromise = new Promise((r) => { discoveryStarted = r; });
  let scanCalls = 0;

  const progressService = await createProgressService({
    sessionId: "discovery-close-initiator-host",
    store: { load: async () => null, save: async () => {} },
    readSources: async () => ({ plan: { exists: false, content: null }, rows: [], dependencies: [] }),
  });
  const fleetService = createFleetService({
    hostSessionId: "discovery-close-initiator-host",
    pollIntervalMs: 50,
    executeHostTool: async () => [],
    workerClient: {
      scan: async () => {
        scanCalls += 1;
        if (scanCalls === 1) {
          discoveryStarted();
          await new Promise((r) => { releaseDiscovery = r; });
        }
        return { sessions: [], stats: {} };
      },
      stop: async () => {},
      isRunning: () => false,
    },
  });
  t.after(() => fleetService.shutdown());

  const canvasConfig = createProgressCanvas(progressService, "discovery-close-initiator-host", { fleetService });
  const runtime = attachCanvasLifecycle(createCanvasRuntime(canvasConfig), canvasConfig);
  t.after(() => runtime.shutdown());

  // Open panel A (initiates fleet discovery), then open panel B while discovery is pending.
  const openA = runtime.openInstance({
    instanceId: "panel-a",
    input: { scope: "fleet" },
    ctx: { sessionId: "discovery-close-initiator-host", agentId: null },
  });
  await discoveryStartedPromise;
  const panelB = await runtime.openInstance({
    instanceId: "panel-b",
    input: { scope: "fleet" },
    ctx: { sessionId: "discovery-close-initiator-host", agentId: null },
  });

  // Close initiating panel A BEFORE discovery completes; surviving panel B must retain projects scope and start polling.
  await runtime.closeInstance("panel-a");
  releaseDiscovery();
  await openA;

  assert.equal(fleetService.isPolling(), true);
  const stateUrlB = new URL("/state", panelB.url);
  stateUrlB.search = new URL(panelB.url).search;
  const stateB = await (await fetch(stateUrlB)).json();
  assert.equal(stateB.activeScope, "projects");

  await runtime.closeInstance("panel-b");
  assert.equal(fleetService.isPolling(), false);
});

test("stale fleet refresh from a prior viewer epoch cannot restore revoked project ownership", async (t) => {
  let scanCall = 0;
  let releaseFirstScan = () => {};
  let firstScanStarted = () => {};
  const firstScanPromise = new Promise((r) => { firstScanStarted = r; });

  let phase = 1;
  const fleet = createFleetService({
    hostSessionId: "proj-stale-owner",
    executeHostTool: async (name) => {
      if (name === "list_sessions_and_chats") {
        if (phase === 1) {
          return [
            { type: "chat", id: "proj-stale-owner", title: "Project A" },
            { type: "session", id: "reassigned-w1", name: "Worker 1", coordinating_creator_session_id: "proj-stale-owner" },
          ];
        }
        if (phase === 2) {
          return [
            { type: "chat", id: "proj-stale-owner", title: "Project A" },
            { type: "session", id: "reassigned-w1", name: "Worker 1", coordinating_creator_session_id: "other-project" },
          ];
        }
        // Phase 3: catalog omits reassigned-w1, local scan still has its folder.
        return [{ type: "chat", id: "proj-stale-owner", title: "Project A" }];
      }
      if (name === "get_sessions_status") {
        return [{ id: "proj-stale-owner", session_type: "agent", activity: { status: "idle" } }];
      }
      return [];
    },
    workerClient: {
      scan: async () => {
        scanCall += 1;
        if (scanCall === 1) {
          firstScanStarted();
          await new Promise((r) => { releaseFirstScan = r; });
        }
        return {
          sessions: [
            { id: "proj-stale-owner", name: "Project A", todos: [], updatedAt: new Date().toISOString() },
            { id: "reassigned-w1", name: "Worker 1", todos: [], updatedAt: new Date().toISOString() },
          ],
          stats: {},
        };
      },
      stop: async () => {},
      isRunning: () => false,
    },
  });
  t.after(() => fleet.shutdown());

  // Epoch 1 starts slow discovery with stale ownership for reassigned-w1.
  const staleActivate = fleet.setViewerActive("panel-1", true);
  await firstScanPromise;

  // Close panel-1 (advances viewerEpoch) and reopen panel-2 in Phase 2 where ownership is revoked.
  await fleet.setViewerActive("panel-1", false);
  phase = 2;
  await fleet.setViewerActive("panel-2", true);
  assert.equal(fleet.snapshot().sessions.some((s) => s.id === "reassigned-w1"), false);

  // Release the stale Epoch 1 refresh; it must NOT re-add reassigned-w1 to confirmedOwnedIds.
  releaseFirstScan();
  await staleActivate;

  // Phase 3 omits reassigned-w1 from catalog; it must remain excluded from Project A's board.
  phase = 3;
  const finalSnap = await fleet.refreshFleet();
  assert.equal(finalSnap.sessions.some((s) => s.id === "reassigned-w1"), false);
});

test("catalog ownership revocation persists when later refreshes omit the worker while status and local artifacts stay stale", async (t) => {
  let phase = 1;
  const fleet = createFleetService({
    hostSessionId: "proj-a",
    executeHostTool: async (name) => {
      if (name === "list_sessions_and_chats") {
        if (phase === 1) {
          return [
            { id: "proj-a", name: "Project A", session_type: "agent" },
            { id: "moved-w1", name: "Worker 1", parent_session_id: "proj-a", coordinating_creator_session_id: "proj-a" },
          ];
        }
        if (phase === 2) {
          return [
            { id: "proj-a", name: "Project A", session_type: "agent" },
            { id: "moved-w1", name: "Worker 1", parent_session_id: "proj-b", coordinating_creator_session_id: "proj-b" },
          ];
        }
        if (phase === 3) {
          return [{ id: "proj-a", name: "Project A", session_type: "agent" }];
        }
        return [
          { id: "proj-a", name: "Project A", session_type: "agent" },
          { id: "moved-w1", name: "Worker 1", parent_session_id: "proj-a", coordinating_creator_session_id: "proj-a" },
        ];
      }
      if (name === "get_sessions_status") {
        return [
          { id: "proj-a", name: "Project A", session_type: "agent", activity: { status: "idle" } },
          {
            id: "moved-w1",
            name: "Worker 1",
            parent_session_id: "proj-a",
            coordinating_creator_session_id: "proj-a",
            activity: { status: "busy", waiting_on: "user_input" },
            awaiting_user_input: true,
            awaiting_input: { request_id: "req-stale", prompt: "Stale prompt" },
          },
        ];
      }
      return [];
    },
    workerClient: {
      scan: async () => ({
        sessions: [
          { id: "proj-a", name: "Project A", todos: [], updatedAt: new Date().toISOString() },
          { id: "moved-w1", name: "Worker 1", todos: [{ id: "t1", title: "Work", status: "in_progress" }], updatedAt: new Date().toISOString() },
        ],
        stats: {},
      }),
      stop: async () => {},
      isRunning: () => false,
    },
  });
  t.after(() => fleet.shutdown());

  // Snapshot 1: owned by Project A -> present in A's board and inbox.
  const snap1 = await fleet.refreshFleet();
  assert.equal(snap1.sessions.some((s) => s.id === "moved-w1"), true);
  assert.equal(snap1.inbox.some((item) => item.sessionId === "moved-w1"), true);

  // Snapshot 2: catalog reparents moved-w1 to Project B while status still says A -> excluded.
  phase = 2;
  const snap2 = await fleet.refreshFleet();
  assert.equal(snap2.sessions.some((s) => s.id === "moved-w1"), false);
  assert.equal(snap2.inbox.some((item) => item.sessionId === "moved-w1"), false);

  // Snapshot 3: catalog omits moved-w1 while stale status + local artifacts remain -> MUST stay excluded.
  phase = 3;
  const snap3 = await fleet.refreshFleet();
  assert.equal(snap3.sessions.some((s) => s.id === "moved-w1"), false);
  assert.equal(snap3.inbox.some((item) => item.sessionId === "moved-w1"), false);

  // Snapshot 4: authoritative catalog re-ownership by Project A restores moved-w1 cleanly.
  phase = 4;
  const snap4 = await fleet.refreshFleet();
  assert.equal(snap4.sessions.some((s) => s.id === "moved-w1"), true);
});

test("closing panels during discovery leaves an independent session panel isolated", async (t) => {
  let blockThirdRefresh = false;
  let releaseThirdRefresh = () => {};
  let thirdRefreshStarted = () => {};
  const thirdRefreshPromise = new Promise((r) => { thirdRefreshStarted = r; });

  let scanCount = 0;
  let releaseFirstScan = () => {};
  let firstScanStarted = () => {};
  const firstScanPromise = new Promise((r) => { firstScanStarted = r; });

  const progressService = await createProgressService({
    sessionId: "abc-scope-host",
    store: { load: async () => null, save: async () => {} },
    readSources: async () => {
      if (blockThirdRefresh) {
        blockThirdRefresh = false;
        thirdRefreshStarted();
        await new Promise((r) => { releaseThirdRefresh = r; });
      }
      return { plan: { exists: false, content: null }, rows: [], dependencies: [] };
    },
  });
  const fleetService = createFleetService({
    hostSessionId: "abc-scope-host",
    pollIntervalMs: 50,
    executeHostTool: async () => [],
    workerClient: {
      scan: async () => {
        scanCount += 1;
        if (scanCount === 1) {
          firstScanStarted();
          await new Promise((r) => { releaseFirstScan = r; });
        }
        return { sessions: [], stats: {} };
      },
      stop: async () => {},
      isRunning: () => false,
    },
  });
  t.after(() => fleetService.shutdown());

  const canvasConfig = createProgressCanvas(progressService, "abc-scope-host", { fleetService });
  const runtime = attachCanvasLifecycle(createCanvasRuntime(canvasConfig), canvasConfig);
  t.after(() => runtime.shutdown());

  // Open A and B in default session scope.
  const panelA = await runtime.openInstance({
    instanceId: "panel-a",
    input: {},
    ctx: { sessionId: "abc-scope-host", agentId: null },
  });
  const panelB = await runtime.openInstance({
    instanceId: "panel-b",
    input: {},
    ctx: { sessionId: "abc-scope-host", agentId: null },
  });

  // Switch A to projects (blocks in fleet discovery while activating A).
  const actionUrlA = new URL("/action", panelA.url);
  actionUrlA.search = new URL(panelA.url).search;
  const switchPromise = fetch(actionUrlA, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ actionName: "set_scope", input: { scope: "projects" } }),
  });
  await firstScanPromise;

  // Start opening C (blocks in service.refresh), then close both A and C before discovery or refresh finishes.
  blockThirdRefresh = true;
  const openC = runtime.openInstance({
    instanceId: "panel-c",
    input: { scope: "fleet" },
    ctx: { sessionId: "abc-scope-host", agentId: null },
  });
  await thirdRefreshPromise;

  await runtime.closeInstance("panel-a");
  await runtime.closeInstance("panel-c");
  releaseFirstScan();
  releaseThirdRefresh();
  await Promise.all([switchPromise.catch(() => {}), openC]);

  // B never opted into fleet scope.
  assert.equal(fleetService.isPolling(), false);
  const stateUrlB = new URL("/state", panelB.url);
  stateUrlB.search = new URL(panelB.url).search;
  const stateB = await (await fetch(stateUrlB)).json();
  assert.equal(stateB.activeScope, "session");

  await runtime.closeInstance("panel-b");
  assert.equal(fleetService.isPolling(), false);
});

test("panel A finishing refresh while panel B is still refreshing preserves fleet scope when B closes after A returns", async (t) => {
  let refreshCall = 0;
  let releaseRefreshA = () => {};
  let releaseRefreshB = () => {};
  let refreshAStarted = () => {};
  let refreshBStarted = () => {};
  const refreshAPromise = new Promise((r) => { refreshAStarted = r; });
  const refreshBPromise = new Promise((r) => { refreshBStarted = r; });

  const baseService = await createProgressService({
    sessionId: "a-before-b-host",
    store: { load: async () => null, save: async () => {} },
    readSources: async () => ({ plan: { exists: false, content: null }, rows: [], dependencies: [] }),
  });
  const progressService = {
    ...baseService,
    refresh: async () => {
      refreshCall += 1;
      if (refreshCall === 1) {
        refreshAStarted();
        await new Promise((r) => { releaseRefreshA = r; });
        return baseService.snapshot();
      }
      if (refreshCall === 2) {
        refreshBStarted();
        await new Promise((r) => { releaseRefreshB = r; });
        return baseService.snapshot();
      }
      return baseService.refresh();
    },
  };
  const fleetService = createFleetService({
    hostSessionId: "a-before-b-host",
    pollIntervalMs: 50,
    executeHostTool: async () => [],
    workerClient: { scan: async () => ({ sessions: [], stats: {} }), stop: async () => {}, isRunning: () => false },
  });
  t.after(() => fleetService.shutdown());

  const canvasConfig = createProgressCanvas(progressService, "a-before-b-host", { fleetService });
  const runtime = attachCanvasLifecycle(createCanvasRuntime(canvasConfig), canvasConfig);
  t.after(() => runtime.shutdown());

  // Start opening panel A and panel B concurrently, both in fleet scope.
  const openA = runtime.openInstance({
    instanceId: "panel-a",
    input: { scope: "fleet" },
    ctx: { sessionId: "a-before-b-host", agentId: null },
  });
  await refreshAPromise;

  const openB = runtime.openInstance({
    instanceId: "panel-b",
    input: { scope: "fleet" },
    ctx: { sessionId: "a-before-b-host", agentId: null },
  });
  await refreshBPromise;

  // Release panel A's refresh while panel B is still refreshing; A must commit fleet scope instead of yielding to uncommitted B.
  releaseRefreshA();
  const panelA = await openA;

  // Now close panel B before B's refresh finishes; A must remain open in projects scope with active fleet polling.
  await runtime.closeInstance("panel-b");
  releaseRefreshB();
  await openB;

  assert.equal(fleetService.isPolling(), true);
  const stateUrlA = new URL("/state", panelA.url);
  stateUrlA.search = new URL(panelA.url).search;
  const stateA = await (await fetch(stateUrlA)).json();
  assert.equal(stateA.activeScope, "projects");

  await runtime.closeInstance("panel-a");
  assert.equal(fleetService.isPolling(), false);
});

test("failed sqlite read after db change marks cached tasks stale/incomplete until a fresh read succeeds", async (t) => {
  const home = makeTempCopilotHome(t);
  const stateRoot = join(home, "session-state");
  const sid = "stale-after-lock";
  const dir = join(stateRoot, sid);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "workspace.yaml"), `id: ${sid}\nname: Stale Lock Session\n`);

  const dbPath = join(dir, "session.db");
  const db = new DatabaseSync(dbPath);
  db.exec("CREATE TABLE todos (id TEXT PRIMARY KEY, title TEXT, description TEXT, status TEXT, updated_at TEXT);");
  db.exec("INSERT INTO todos VALUES ('t1', 'First task', '', 'done', '2026-04-16T00:00:00Z');");
  db.close();

  const cache = createLocalFleetCache();
  const snap1 = readLocalFleetSnapshot({ copilotHome: home, cache, maxSessions: 10 });
  const s1 = snap1.sessions.find((s) => s.id === sid);
  assert.equal(s1?.todosTruncated, false);
  assert.equal(s1?.todos.length, 1);

  // Hold a rollback-journal EXCLUSIVE lock after bumping the DB mtime so the reader sees a signature change and hits SQLITE_BUSY.
  const writer2 = new DatabaseSync(dbPath);
  writer2.exec("PRAGMA journal_mode = DELETE;");
  writer2.exec("BEGIN EXCLUSIVE;");
  writer2.exec("INSERT INTO todos VALUES ('t2', 'Locked write', '', 'pending', '2026-04-16T00:02:00Z');");
  const bumped = new Date(Date.now() + 5000);
  utimesSync(dbPath, bumped, bumped);

  const snapLocked = readLocalFleetSnapshot({ copilotHome: home, cache, maxSessions: 10, sqliteTimeoutMs: 1 });
  const sLocked = snapLocked.sessions.find((s) => s.id === sid);
  assert.equal(snapLocked.stats.sqliteBusySkips, 1);
  assert.equal(sLocked?.todosTruncated, true, "failed read on changed DB must mark cached tasks truncated/stale");

  // Verify fleet progress refuses to report 100% completion while truncated is true.
  const fleet = createFleetService({
    hostSessionId: sid,
    executeHostTool: async () => [],
    workerClient: { scan: async () => snapLocked, stop: async () => {}, isRunning: () => false },
  });
  t.after(() => fleet.shutdown());
  const lockedFleet = await fleet.refreshFleet();
  const lockedEntry = lockedFleet.sessions.find((s) => s.id === sid);
  assert.equal(lockedEntry?.taskProgress?.truncated, true);
  assert.equal(lockedEntry?.taskProgress?.percent, null);

  // Release the lock; the next successful read clears todosTruncated and exposes both tasks cleanly.
  writer2.exec("COMMIT;");
  writer2.close();
  const snapRecovered = readLocalFleetSnapshot({ copilotHome: home, cache, maxSessions: 10 });
  const sRecovered = snapRecovered.sessions.find((s) => s.id === sid);
  assert.equal(sRecovered?.todosTruncated, false);
  assert.equal(sRecovered?.todos.length, 2);
});

test("local fleet reader tails lifecycle, prompt, subagent, error, and root-abort events accurately", (t) => {
  const home = makeTempCopilotHome(t);
  const stateRoot = join(home, "session-state");
  const sid = "event-tail-lifecycle";
  const dir = join(stateRoot, sid);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "workspace.yaml"), `id: ${sid}\nname: Lifecycle Session\n`);
  const eventsPath = join(dir, "events.jsonl");

  const lines = [
    "{not-valid-json",
    JSON.stringify({ type: "user.message", timestamp: "2026-12-01T00:00:01Z", data: {} }),
    JSON.stringify({ type: "assistant.turn_start", timestamp: "2026-12-01T00:00:02Z", data: {} }),
    JSON.stringify({ type: "subagent.started", timestamp: "2026-12-01T00:00:03Z", data: { agentId: "sub-1", name: "Explore" } }),
    JSON.stringify({ type: "subagent.failed", timestamp: "2026-12-01T00:00:04Z", data: { agentId: "sub-1", name: "Explore", error: "timeout" } }),
    JSON.stringify({ type: "subagent.completed", timestamp: "2026-12-01T00:00:05Z", data: { agentId: "sub-2", name: "Check", cancelled: true } }),
    JSON.stringify({ type: "user_input.requested", timestamp: "2026-12-01T00:00:06Z", data: { requestId: "hook-skip", question: "Ignored", resolvedByHook: true } }),
    JSON.stringify({ type: "user_input.requested", timestamp: "2026-12-01T00:00:07Z", data: { requestId: "req-1", question: "Deploy?", choices: ["Yes", "No"], allowFreeform: false } }),
    JSON.stringify({ type: "exit_plan_mode.requested", timestamp: "2026-12-01T00:00:08Z", data: { requestId: "plan-1", summary: "Ship v2" } }),
    JSON.stringify({ type: "permission.requested", timestamp: "2026-12-01T00:00:09Z", data: { requestId: "perm-1", toolName: "powershell" } }),
    JSON.stringify({ type: "elicitation.requested", timestamp: "2026-12-01T00:00:10Z", data: { requestId: "el-1", message: "Auth required" } }),
    JSON.stringify({ type: "session.error", timestamp: "2026-12-01T00:00:11Z", data: { message: "Stream reset" } }),
  ];
  writeFileSync(eventsPath, `${lines.join("\n")}\n`);

  const cache = createLocalFleetCache();
  const snap1 = readLocalFleetSnapshot({ copilotHome: home, cache, maxSessions: 10 });
  const s1 = snap1.sessions.find((s) => s.id === sid);
  assert.equal(s1?.tailState.activity, "waiting");
  assert.equal(s1?.tailState.lastError?.message, "Stream reset");
  assert.equal(s1?.tailState.awaitingInputs.length, 1);
  assert.equal(s1?.tailState.awaitingInput?.requestId, "req-1");
  assert.equal(s1?.tailState.pendingPlan?.requestId, "plan-1");
  assert.equal(s1?.tailState.pendingPermission?.requestId, "perm-1");
  assert.equal(s1?.tailState.pendingElicitation?.requestId, "el-1");
  assert.equal(s1?.tailState.subagents.find((a) => a.id === "sub-1")?.state, "failed");
  assert.equal(s1?.tailState.subagents.find((a) => a.id === "sub-2")?.state, "cancelled");

  // Incremental append resolves prompts, starts a new turn (clearing failed subagents), then root abort cancels active subagents.
  const moreLines = [
    JSON.stringify({ type: "user_input.completed", timestamp: "2026-12-01T00:00:12Z", data: { requestId: "req-1" } }),
    JSON.stringify({ type: "exit_plan_mode.completed", timestamp: "2026-12-01T00:00:13Z", data: { requestId: "plan-1" } }),
    JSON.stringify({ type: "permission.completed", timestamp: "2026-12-01T00:00:14Z", data: { requestId: "perm-1" } }),
    JSON.stringify({ type: "elicitation.completed", timestamp: "2026-12-01T00:00:15Z", data: { requestId: "el-1" } }),
    JSON.stringify({ type: "assistant.turn_start", timestamp: "2026-12-01T00:00:16Z", data: {} }),
    JSON.stringify({ type: "subagent.started", timestamp: "2026-12-01T00:00:17Z", data: { agentId: "sub-3", name: "Builder" } }),
    JSON.stringify({ type: "abort", timestamp: "2026-12-01T00:00:18Z", data: {} }),
  ];
  writeFileSync(eventsPath, `${[...lines, ...moreLines].join("\n")}\n`);
  const snap2 = readLocalFleetSnapshot({ copilotHome: home, cache, maxSessions: 10 });
  const s2 = snap2.sessions.find((s) => s.id === sid);
  assert.equal(s2?.tailState.activity, "idle");
  assert.equal(s2?.tailState.rootCancelled, true);
  assert.equal(s2?.tailState.lastError, null);
  assert.equal(s2?.tailState.awaitingInputs.length, 0);
  assert.equal(s2?.tailState.pendingPlan, null);
  assert.equal(s2?.tailState.pendingPermission, null);
  assert.equal(s2?.tailState.pendingElicitation, null);
  assert.equal(s2?.tailState.subagents.some((a) => a.id === "sub-1"), false);
  assert.equal(s2?.tailState.subagents.find((a) => a.id === "sub-3")?.state, "cancelled");

  // Truncating/rotating events.jsonl resets the tail parser cleanly instead of keeping stale state.
  writeFileSync(eventsPath, `${JSON.stringify({ type: "assistant.turn_end", timestamp: "2026-12-01T00:01:00Z", data: {} })}\n`);
  const snap3 = readLocalFleetSnapshot({ copilotHome: home, cache, maxSessions: 10 });
  const s3 = snap3.sessions.find((s) => s.id === sid);
  assert.equal(s3?.tailState.rootCancelled, false);
  assert.equal(s3?.tailState.completedTurns, 1);
  renameSync(eventsPath, join(dir, "saved-events"));
  mkdirSync(eventsPath);
  const stale = readLocalFleetSnapshot({ copilotHome: home, cache }).sessions.find((s) => s.id === sid);
  assert.equal(stale.eventsUnavailable, true);
  renameSync(eventsPath, join(dir, "unreadable-events"));
  writeFileSync(eventsPath, `${JSON.stringify({ type: "assistant.turn_start", timestamp: "2026-12-01T00:02:00Z", data: {} })}\n`);
  const fresh = readLocalFleetSnapshot({ copilotHome: home, cache }).sessions.find((s) => s.id === sid);
  assert.equal(fresh.eventsUnavailable, false);
  assert.equal(fresh.tailState.activity, "busy");
});

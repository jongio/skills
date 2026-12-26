import assert from "node:assert/strict";
import test from "node:test";
import {
  actorFor,
  createCanvasOpenerTracker,
  createProgressEventGate,
  isMutatingSqlTool,
  isProgressEvent,
  readSessionSources,
  progressInputSchema,
} from "../runtime/host.mjs";
import { DatabaseSync } from "node:sqlite";
import { acquireProvider } from "../runtime/provider.mjs";
import {
  MAX_QUEUE_DEPENDENCIES,
  mergeCanonicalTasks,
  normalizeQueueStatus,
  qualifyQueueId,
  QueueIdentityError,
  readProjectQueueFile,
  readProjectQueueFileAsync,
  readProjectQueueFromDb,
} from "../runtime/queue-source.mjs";
import { validate } from "../runtime/canvas-kit/validate.mjs";
import { createProgressService } from "../runtime/progress.mjs";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("runtime caller attribution cannot be replaced with input actor/session IDs", () => {
  assert.deepEqual(actorFor({ sessionId: "s", agentId: undefined }, "s"), { id: "primary", primary: true });
  assert.deepEqual(actorFor({ sessionId: "s", agentId: "worker" }, "s"), { id: "worker", primary: false });
  assert.throws(() => actorFor({ sessionId: "other", agentId: undefined }, "s"), /Cross-session/);
  assert.throws(() => actorFor({ sessionId: "s" }, "s"), /attribution unavailable/);
});

test("the public tool boundary accepts explicit null report origin but not numeric goals", () => {
  const input = { action: "report", goalId: null, updateId: "clear", sequence: 2, status: "working", message: "Resolved" };
  assert.deepEqual(validate(progressInputSchema, input), []);
  assert.ok(validate(progressInputSchema, { ...input, goalId: 7 }).length);
});

test("OS session lease prevents duplicate loaders and releases on close", async () => {
  const id = `provider-test-${process.pid}`;
  const first = await acquireProvider(id);
  assert.ok(first);
  try {
    assert.equal(await acquireProvider(id), null);
    const other = await acquireProvider(`${id}-other-session`);
    assert.ok(other);
    await other.close();
  } finally { await first.close(); }
  const next = await acquireProvider(id);
  assert.ok(next);
  await next.close();
});

test("source adapter preserves canonical dependencies and bounds hung RPC reads", async () => {
  const session = { rpc: { plan: {
    read: async () => ({ exists: true, content: "Plan" }),
    readSqlTodosWithDependencies: async () => ({ rows: [{ id: "a" }], dependencies: [{ todoId: "a", dependsOn: "b" }] }),
  } } };
  assert.deepEqual((await readSessionSources(session)).dependencies, [{ todoId: "a", dependsOn: "b" }]);
  session.rpc.plan.read = () => new Promise(() => {});
  await assert.rejects(readSessionSources(session, 10), /timed out/);
});

test("startup requests cannot overtake their completion while service hydration is in progress", async () => {
  let release;
  const loaded = new Promise((resolve) => { release = resolve; });
  let service;
  const events = createProgressEventGate((event) => service.observe(event));
  const initializing = createProgressService({
    sessionId: "startup-order",
    store: { load: async () => { await loaded; return null; }, save: async () => {} },
    readSources: async () => ({ plan: {}, rows: [], dependencies: [] }),
  });
  events.push({ type: "exit_plan_mode.requested", data: { requestId: "plan", summary: "Approve plan" } });
  release();
  service = await initializing;
  events.push({ type: "exit_plan_mode.completed", data: { requestId: "plan", approved: true } });
  await events.start();
  assert.deepEqual(service.snapshot().attention, []);
  await events.push({ type: "user_input.requested", data: { requestId: "next", question: "Next decision" } });
  assert.equal(service.snapshot().attention[0].message, "Next decision");
});

test("events arriving during an asynchronous startup drain remain FIFO", async () => {
  let release;
  const wait = new Promise((resolve) => { release = resolve; });
  const order = [];
  const events = createProgressEventGate(async (event) => {
    order.push(event);
    if (event === "request") await wait;
  });
  events.push("request");
  const started = events.start();
  events.push("completion");
  release();
  await started;
  await events.push("live");
  assert.deepEqual(order, ["request", "completion", "live"]);
});

test("the host routes root cancellation through startup buffering but ignores delegate cancellation", async () => {
  const service = await createProgressService({
    sessionId: "startup-cancel",
    store: { load: async () => null, save: async () => {} },
    readSources: async () => ({ plan: {}, rows: [], dependencies: [] }),
  });
  const events = createProgressEventGate((event) => service.observe(event));
  const route = (event) => isProgressEvent(event) ? events.push(event) : undefined;
  route({ type: "user_input.requested", data: { requestId: "pending" } });
  route({ type: "abort", data: {} });
  await events.start();
  assert.deepEqual(service.snapshot().attention, []);
  await route({ type: "permission.requested", data: { requestId: "next" } });
  for (const event of [
    { type: "abort", agentId: "worker", data: {} },
    { type: "session.shutdown", data: { agentId: "worker" } },
  ]) {
    assert.equal(isProgressEvent(event), false);
    await route(event);
    assert.equal(service.snapshot().attention.length, 1);
  }
  await route({ type: "abort", data: {} });
  assert.deepEqual(service.snapshot().attention, []);
});

test("the actual board entrypoint refreshes canonical tracking without recursive native hooks", (t) => {
  const home = mkdtempSync(join(tmpdir(), "board-native-adapter-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const overrides = { COPILOT_HOME: home, LOCALAPPDATA: join(home, "appdata"), SESSION_ID: `board-adapter-${process.pid}` };
  const previous = new Map(Object.keys(overrides).map((key) => [key, process.env[key]]));
  try {
    Object.assign(process.env, overrides);
    const result = spawnSync(process.execPath, ["--input-type=module", "-e", `
      import assert from "node:assert/strict";
      import { registerHooks } from "node:module";
      import { join } from "node:path";
      import { setTimeout as delay } from "node:timers/promises";
      import * as storageFs from "node:fs/promises";
      let configuration, observer, reads = 0, readBarrier = null, releaseRead, failPendingWrites = 0;
      const logs = [];
      const ownedPr = { url: "https://github.com/fixture/repo/pull/1", owned: true, headRefOid: "a".repeat(40) };
      const ownedIssue = { url: "https://github.com/fixture/repo/issues/9", owned: true };
      let prs = [ownedPr], issues = [];
      const sessionId = process.env.SESSION_ID;
      const session = {
        sessionId, workspacePath: join(process.env.COPILOT_HOME, "session-state", sessionId),
        on: (handler) => { observer = handler; return () => {}; }, getEvents: async () => [],
        log: async (message) => { logs.push(message); }, disconnect: async () => {},
        rpc: {
          plan: { read: async () => ({ exists: true }), readSqlTodosWithDependencies: async () => ({
            rows: [{ id: "task", title: "Canonical task", status: "pending" }], dependencies: [],
          }) },
          tools: { execute: async ({ name, arguments: args }) => {
            if (!["session_prs", "session_issues"].includes(name)) {
              return { resultType: "success", textResultForLlm: "[]" };
            }
            assert.ok(++reads <= 20, "recursive native tracking read");
            assert.deepEqual(args, { action: "list" });
            if (readBarrier) await readBarrier;
            const result = { resultType: "success", textResultForLlm: JSON.stringify(name === "session_prs" ? prs : issues) };
            await configuration.hooks.onPostToolUse({ toolName: name, toolArgs: args, toolResult: result }, { sessionId });
            return result;
          } },
        },
      };
      globalThis.boardSdk = { createCanvas: (value) => value, CanvasError: class extends Error {},
        joinSession: async (value) => { configuration = value; return session; } };
      globalThis.boardStorageFs = { ...storageFs, writeFile: async (file, data, ...args) => {
        if (failPendingWrites && String(data).includes("Session tracking refresh pending")) {
          failPendingWrites--;
          throw Object.assign(new Error("Fixture pending-state ENOSPC"), { code: "ENOSPC" });
        }
        return storageFs.writeFile(file, data, ...args);
      } };
      const sdk = "data:text/javascript," + encodeURIComponent("export const {createCanvas,CanvasError,joinSession}=globalThis.boardSdk;");
      const storage = "data:text/javascript," + encodeURIComponent(
        "export const {readFile,writeFile,mkdir,rename,unlink}=globalThis.boardStorageFs;");
      registerHooks({ resolve(specifier, context, next) {
        if (specifier === "node:fs/promises" && context.parentURL ===
            ${JSON.stringify(new URL("../runtime/canvas-kit/storage.mjs", import.meta.url).href)}) {
          return { url: storage, shortCircuit: true };
        }
        return specifier === "@github/copilot-sdk/extension" ? { url: sdk, shortCircuit: true } : next(specifier, context);
      } });
      await import(${JSON.stringify(new URL("../runtime/extension.mjs", import.meta.url).href)});
      const tool = configuration.tools.find((entry) => entry.name === "session_progress").handler;
      const status = async () => JSON.parse(await tool({ action: "status" }, { sessionId, agentId: undefined }));
      const until = async (predicate) => {
        for (let attempt = 0; attempt < 100; attempt++) {
          const value = await status();
          if (predicate(value)) return value;
          await delay(10);
        }
        throw new Error("Canonical tracking snapshot did not arrive");
      };
      await configuration.hooks.onPostToolUse({ toolName: "session_prs", toolArgs: { action: "list" },
        toolResult: { resultType: "success", textResultForLlm: JSON.stringify(prs) } }, { sessionId });
      await until((value) => reads === 1 && value.references.prs.length === 1);
      prs = [];
      observer({ type: "session.info", data: { infoType: "notification", message: "Session tracking changed: prs",
        prs: [{ url: "https://github.com/other/repo/pull/9", owned: true }] } });
      await until((value) => reads === 2 && value.references.prs.length === 0);
      const panel = await configuration.canvases[0].open({ sessionId, instanceId: "test-panel", input: {} });
      const url = new URL("action", panel.url);
      url.search = new URL(panel.url).search;
      const response = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ actionName: "refresh", input: {} }), signal: AbortSignal.timeout(5000) });
      assert.equal(response.status, 200);
      await response.json();
      const final = await until((value) => reads === 4 && value.references.source.status === "verified");
      assert.deepEqual(final.references.prs, []);
      assert.equal(final.tasks[0].status, "pending");
      await tool({ action: "goal", goalId: "current-goal", title: "Current goal", taskIds: ["task"] },
        { sessionId, agentId: undefined });
      const currentGoal = (await status()).goals;
      await tool({ action: "references", prs: [ownedPr], issues: [ownedIssue] }, { sessionId, agentId: undefined });
      prs = []; issues = [];
      const pending = JSON.parse(await tool({ action: "refresh" }, { sessionId, agentId: undefined }));
      assert.notEqual(pending.references.source.status, "verified", "Direct refresh cannot return stale ownership as verified");
      assert.equal(pending.references.prs.length, 1, "Pending reads retain last-known history rather than inventing empty ownership");
      await until((value) => reads === 6 && value.references.source.status === "verified"
        && value.references.prs.length === 0 && value.references.issues.length === 0);
      await tool({ action: "references", prs: [ownedPr], issues: [ownedIssue] }, { sessionId, agentId: undefined });
      await configuration.hooks.onPostToolUse({ toolName: "session_statusline", toolArgs: { action: "refresh" },
        toolResult: { resultType: "success",
          textResultForLlm: "Refreshed this session's tracked statusline entries. Tracking and enabled components are unchanged." } }, { sessionId });
      const refreshed = await until((value) => reads === 8 && value.references.source.status === "verified"
        && value.references.prs.length === 0 && value.references.issues.length === 0);
      assert.equal(refreshed.tasks[0].status, "pending");
      assert.equal(refreshed.activeGoalId, "current-goal");
      assert.deepEqual(refreshed.goals, currentGoal, "Membership refresh must not erase canonical goal history");
      for (const surface of ["canvas", "statusline"]) {
        await tool({ action: "references", prs: [ownedPr], issues: [ownedIssue] }, { sessionId, agentId: undefined });
        readBarrier = new Promise((resolve) => { releaseRead = resolve; });
        if (surface === "canvas") {
          const refreshing = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ actionName: "refresh", input: {} }), signal: AbortSignal.timeout(5000) });
          assert.equal(refreshing.status, 200);
          await refreshing.json();
        } else {
          await configuration.hooks.onPostToolUse({ toolName: "session_statusline", toolArgs: { action: "refresh" },
            toolResult: { resultType: "success",
              textResultForLlm: "Refreshed this session's tracked statusline entries. Tracking and enabled components are unchanged." } }, { sessionId });
        }
        const uncertain = await status();
        const ci = await tool({ action: "ci", reference: "fixture/repo#1", headRefOid: ownedPr.headRefOid,
          status: "passed", passed: 1, total: 1, observedAt: new Date().toISOString() }, { sessionId, agentId: undefined });
        assert.equal(ci.resultType, "failure", surface + " must reject CI while canonical membership is pending");
        assert.match(ci.textResultForLlm, /ownership.*not verified/i);
        assert.equal(uncertain.references.source.known.prs, false);
        assert.equal(uncertain.references.prs.length, 1, "Uncertainty must retain last-known history");
        releaseRead(); readBarrier = null;
        const expectedReads = surface === "canvas" ? 10 : 12;
        await until((value) => reads === expectedReads && value.references.source.status === "verified"
          && value.references.prs.length === 0 && value.references.issues.length === 0);
      }
      let expectedFaultReads = 12;
      for (const surface of ["signal", "progress", "canvas"]) {
        await tool({ action: "references", prs: [ownedPr], issues: [ownedIssue] }, { sessionId, agentId: undefined });
        readBarrier = new Promise((resolve) => { releaseRead = resolve; });
        failPendingWrites = 1;
        if (surface === "signal") {
          observer({ type: "session.info", data: { infoType: "notification", message: "Session tracking changed: all" } });
        } else if (surface === "progress") {
          const failure = await tool({ action: "refresh" }, { sessionId, agentId: undefined });
          assert.equal(failure.resultType, "failure", "Awaited refresh must expose its persistence failure");
          assert.match(failure.textResultForLlm, /ENOSPC/);
        } else {
          const failure = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ actionName: "refresh", input: {} }), signal: AbortSignal.timeout(5000) });
          assert.equal(failure.status, 500, "Awaited canvas refresh must not claim success");
          assert.match((await failure.json()).message, /ENOSPC/);
        }
        const uncertain = await until((value) => value.references.source.known.prs === false);
        assert.equal(uncertain.references.prs.length, 1, "Failed invalidation must retain history");
        assert.deepEqual(uncertain.goals, currentGoal);
        const ci = await tool({ action: "ci", reference: "fixture/repo#1", headRefOid: ownedPr.headRefOid,
          status: "passed", passed: 1, total: 1, observedAt: new Date().toISOString() }, { sessionId, agentId: undefined });
        assert.equal(ci.resultType, "failure", "Transient save recovery must not authorize stale CI");
        assert.match(ci.textResultForLlm, /ownership.*not verified/i);
        const stateUrl = new URL("state", panel.url);
        stateUrl.search = new URL(panel.url).search;
        const livePanel = await fetch(stateUrl).then((response) => response.json());
        assert.equal(livePanel.references.source.known.prs, false, "Existing panels must remain responsive and unverified");
        releaseRead(); readBarrier = null;
        expectedFaultReads += 2;
        await until((value) => reads === expectedFaultReads && value.references.source.status === "verified"
          && value.references.prs.length === 0 && value.references.issues.length === 0);
      }
      assert.ok(logs.some((message) => /Session board tracking sync unavailable:.*ENOSPC/.test(message)));
      // Hooks must remain purely observational and never inject chat-coaching additionalContext.
      observer({ type: "assistant.message", data: { content: "" } });
      assert.equal(
        await configuration.hooks.onPostToolUse(
          { toolName: "read_powershell", toolArgs: { shellId: "pr-watch-1", delay: 60 }, toolResult: { resultType: "success", textResultForLlm: '{"status":{"headRefOid":"abc"}}' } },
          { sessionId },
        ),
        undefined,
      );
      assert.equal(
        await configuration.hooks.onPostToolUseFailure(
          { toolName: "task", toolArgs: { name: "sub" }, error: "denied" },
          { sessionId },
        ),
        undefined,
      );
      // Verify primary open_canvas with scope="fleet" succeeds when SDK omits agentId (real Copilot App/CLI shape).
      const fleetPanel = await configuration.canvases[0].open({ sessionId, instanceId: "fleet-panel", input: { scope: "fleet" } });
      assert.ok(fleetPanel.url, "Primary open with scope=fleet must succeed when SDK omits agentId");
      const fleetStateUrl = new URL("state", fleetPanel.url);
      fleetStateUrl.search = new URL(fleetPanel.url).search;
      const fleetState = await fetch(fleetStateUrl).then((r) => r.json());
      assert.equal(fleetState.activeScope, "projects");
      await configuration.canvases[0].onClose({ sessionId, instanceId: "fleet-panel" });
      console.log("native adapter boundaries passed");
      process.emit("SIGTERM");
    `], { encoding: "utf8", timeout: 15000, windowsHide: true, env: process.env });
    assert.ifError(result.error);
    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
    assert.match(result.stdout, /native adapter boundaries passed/);
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("slow worker startup and warm queue reads have separate bounded budgets", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "board-slow-queue-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "session.db");
  const db = new DatabaseSync(file);
  db.exec("CREATE TABLE project_queue (id TEXT, title TEXT); INSERT INTO project_queue VALUES ('Q-1','Ship')");
  db.close();
  const preload = `
    import { isMainThread } from "node:worker_threads";
    import { DatabaseSync } from "node:sqlite";
    if (!isMainThread) {
      const pause = () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 550);
      pause();
      const exec = DatabaseSync.prototype.exec;
      DatabaseSync.prototype.exec = function(sql) { pause(); return exec.call(this, sql); };
    }`;
  const result = spawnSync(process.execPath, ["--import", `data:text/javascript,${encodeURIComponent(preload)}`, "-e", `
    import { readProjectQueueFileAsync } from ${JSON.stringify(new URL("../runtime/queue-source.mjs", import.meta.url).href)};
    import assert from "node:assert/strict";
    for (let i = 0; i < 2; i++) {
      const out = await readProjectQueueFileAsync(${JSON.stringify(file)}, 200);
      assert.equal(out.rows[0]?.id, "queue:Q-1", out.error);
    }
  `], { encoding: "utf8", timeout: 10000, windowsHide: true });
  assert.equal(result.status, 0, result.stderr);
});

test("readSessionSources projects project_queue rows and dependencies while excluding cancelled entries", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "board-queue-source-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const db = new DatabaseSync(join(dir, "session.db"));
  try {
    db.exec(`
      CREATE TABLE project_queue (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        kind TEXT NOT NULL,
        priority TEXT NOT NULL DEFAULT 'P1',
        owner_session_id TEXT DEFAULT '',
        target_repo TEXT NOT NULL,
        predicted_surfaces TEXT NOT NULL DEFAULT '[]',
        ratchet INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'queued',
        depends_on TEXT NOT NULL DEFAULT '[]',
        updated_at TEXT DEFAULT CURRENT_TIMESTAMP
      );
    `);
    const ins = db.prepare(
      "INSERT INTO project_queue (id, title, kind, priority, target_repo, predicted_surfaces, ratchet, status, depends_on) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    );
    ins.run("Q-01", "Fix layout", "ux", "P1", "example-org/sample-app", '["Header","Nav"]', 1, "in_progress", "[]");
    db.exec("UPDATE project_queue SET owner_session_id = 'worker-layout' WHERE id = 'Q-01'");
    ins.run("Q-02", "Follow-up parity", "bug", "P1", "example-org/sample-app", '["Site"]', 0, "queued", '["Q-01","Q-03"]');
    ins.run("Q-03", "Dropped option", "bug", "P2", "example-org/sample-app", "[]", 0, "cancelled", "[]");
    ins.run("Q-04", "Completed check", "ratchet", "P1", "example-org/sample-app", "[]", 1, "done", "[]");
    ins.run("Q-05", "Verified branch", "feature", "P1", "example-org/sample-app", "[]", 0, "ready_to_merge", "[]");
  } finally {
    db.close();
  }

  const session = {
    workspacePath: dir,
    rpc: {
      plan: {
        read: async () => ({ exists: false, content: null }),
        readSqlTodosWithDependencies: async () => ({ rows: [], dependencies: [] }),
      },
    },
  };
  const out = await readSessionSources(session);
  assert.deepEqual(out.rows.map((r) => [r.id, r.status]), [
    ["queue:Q-01", "in_progress"],
    ["queue:Q-02", "pending"],
    ["queue:Q-04", "done"],
    ["queue:Q-05", "ready_to_merge"],
  ]);
  assert.match(out.rows[0].description, /P1 · ux · example-org\/sample-app · ratchet/);
  assert.match(out.rows[0].description, /Surfaces: Header, Nav/);
  assert.match(out.rows[3].description, /^ready to merge · P1 · feature · example-org\/sample-app/);
  assert.deepEqual(out.dependencies, [{ todoId: "queue:Q-02", dependsOn: "queue:Q-01" }]);

  // Two-refresh goal stability: adding an unrelated completed todo with raw ID "Q-01" never corrupts or completes a goal tracking "queue:Q-01",
  // removing that todo keeps identity unchanged, and cancelling the queue item never transfers the goal to the todo.
  let currentTodos = [];
  let currentTodoDeps = [];
  const dynamicSession = {
    workspacePath: dir,
    rpc: {
      plan: {
        read: async () => ({ exists: false, content: null }),
        readSqlTodosWithDependencies: async () => ({ rows: currentTodos, dependencies: currentTodoDeps }),
      },
    },
  };
  const service = await createProgressService({
    sessionId: "queue-goal-stability",
    store: { load: async () => null, save: async () => {} },
    readSources: () => readSessionSources(dynamicSession),
  });
  await service.refresh();
  assert.equal(service.snapshot().tasks.find((task) => task.id === "queue:Q-01").ownerSessionId, "worker-layout");
  await service.update(
    { action: "goal", goalId: "g-queue", title: "Queue goal", taskIds: ["queue:Q-01"] },
    { id: "primary", primary: true },
  );
  assert.deepEqual(service.snapshot().metrics, { done: 0, total: 1, percent: 0 });

  currentTodos = [{ id: "Q-01", title: "Unrelated completed todo", status: "done" }];
  await service.refresh();
  assert.equal(service.snapshot().source.status, "live");
  assert.deepEqual(service.snapshot().metrics, { done: 0, total: 1, percent: 0 });
  assert.equal(service.snapshot().tasks.find((t) => t.id === "queue:Q-01")?.status, "in_progress");

  // Missing queue dependency "Q-99" is qualified as "queue:Q-99" and never satisfied by a completed todo named "Q-99".
  const depDb = new DatabaseSync(join(dir, "session.db"));
  try {
    depDb.exec("INSERT INTO project_queue (id, title, kind, target_repo, status, depends_on) VALUES ('Q-06', 'Needs missing dep', 'bug', 'example-org/sample-app', 'queued', '[\"Q-99\"]')");
  } finally {
    depDb.close();
  }
  currentTodos = [
    { id: "Q-01", title: "Unrelated completed todo", status: "done" },
    { id: "Q-99", title: "Completed todo with same raw ID", status: "done" },
  ];
  await service.refresh();
  const q06 = service.snapshot().tasks.find((t) => t.id === "queue:Q-06");
  assert.deepEqual(q06?.waitingOn, ["queue:Q-99"]);
  assert.ok(q06?.issues.includes("Missing dependency: queue:Q-99"));

  // Cancelling Q-01 while todo Q-01 still exists never transfers goal "g-queue" to the completed todo; source becomes stale retaining queue:Q-01.
  const cancelDb = new DatabaseSync(join(dir, "session.db"));
  try {
    cancelDb.exec("UPDATE project_queue SET status = 'cancelled' WHERE id = 'Q-01'");
  } finally {
    cancelDb.close();
  }
  await service.refresh();
  assert.equal(service.snapshot().source.status, "stale");
  assert.deepEqual(service.snapshot().metrics, { done: 0, total: 1, percent: 0 });

  // Todo using the reserved "queue:" prefix fails closed instead of colliding with queue records.
  currentTodos = [{ id: "queue:Q-02", title: "Reserved prefix todo", status: "done" }];
  await assert.rejects(readSessionSources(dynamicSession), /reserved "queue:" namespace/i);

  // Truncated (>2000 rows) or unreadable project_queue reads must fail closed rather than publishing partial live snapshots.
  const truncDir = mkdtempSync(join(tmpdir(), "board-queue-trunc-"));
  t.after(() => rmSync(truncDir, { recursive: true, force: true }));
  const truncDb = new DatabaseSync(join(truncDir, "session.db"));
  try {
    truncDb.exec("CREATE TABLE project_queue (id TEXT PRIMARY KEY, title TEXT NOT NULL, status TEXT DEFAULT 'queued'); BEGIN;");
    const ins = truncDb.prepare("INSERT INTO project_queue (id, title, status) VALUES (?, ?, 'done')");
    for (let i = 0; i < 2005; i += 1) ins.run(`Q-${i}`, `Task ${i}`);
    truncDb.exec("COMMIT;");
  } finally {
    truncDb.close();
  }
  await assert.rejects(
    readSessionSources({
      workspacePath: truncDir,
      rpc: {
        plan: {
          read: async () => ({ exists: false, content: null }),
          readSqlTodosWithDependencies: async () => ({ rows: [], dependencies: [] }),
        },
      },
    }),
    /truncated/i,
  );

  // Malformed project_queue missing required id/title columns fails closed rather than silently appearing empty.
  const badSchemaDir = mkdtempSync(join(tmpdir(), "board-queue-schema-"));
  t.after(() => rmSync(badSchemaDir, { recursive: true, force: true }));
  const badSchemaDb = new DatabaseSync(join(badSchemaDir, "session.db"));
  try {
    badSchemaDb.exec("CREATE TABLE project_queue (name TEXT); INSERT INTO project_queue (name) VALUES ('broken');");
  } finally {
    badSchemaDb.close();
  }
  await assert.rejects(
    readSessionSources({
      workspacePath: badSchemaDir,
      rpc: {
        plan: {
          read: async () => ({ exists: false, content: null }),
          readSqlTodosWithDependencies: async () => ({ rows: [], dependencies: [] }),
        },
      },
    }),
    /missing required id or title/i,
  );

  // Blank or NULL project_queue ID fails closed rather than dropping unfinished work.
  const blankIdDir = mkdtempSync(join(tmpdir(), "board-queue-blank-id-"));
  t.after(() => rmSync(blankIdDir, { recursive: true, force: true }));
  const blankIdDb = new DatabaseSync(join(blankIdDir, "session.db"));
  try {
    blankIdDb.exec(`
      CREATE TABLE project_queue (id TEXT PRIMARY KEY, title TEXT NOT NULL, status TEXT DEFAULT 'queued');
      INSERT INTO project_queue (id, title, status) VALUES ('Q-01', 'Done item', 'done'), ('   ', 'Hidden active item', 'in_progress');
    `);
  } finally {
    blankIdDb.close();
  }
  await assert.rejects(
    readSessionSources({
      workspacePath: blankIdDir,
      rpc: {
        plan: {
          read: async () => ({ exists: false, content: null }),
          readSqlTodosWithDependencies: async () => ({ rows: [], dependencies: [] }),
        },
      },
    }),
    /Empty project_queue identifier/i,
  );

  // Distinct SQLite IDs that normalize to the same qualified ID fail closed rather than silently dropping unfinished work.
  const dupIdDir = mkdtempSync(join(tmpdir(), "board-queue-dup-id-"));
  t.after(() => rmSync(dupIdDir, { recursive: true, force: true }));
  const dupIdDb = new DatabaseSync(join(dupIdDir, "session.db"));
  try {
    dupIdDb.exec(`
      CREATE TABLE project_queue (id TEXT PRIMARY KEY, title TEXT NOT NULL, status TEXT DEFAULT 'queued');
      INSERT INTO project_queue (id, title, status) VALUES ('Q-01', 'Done item', 'done'), (' Q-01 ', 'Hidden active item', 'in_progress');
    `);
  } finally {
    dupIdDb.close();
  }
  await assert.rejects(
    readSessionSources({
      workspacePath: dupIdDir,
      rpc: {
        plan: {
          read: async () => ({ exists: false, content: null }),
          readSqlTodosWithDependencies: async () => ({ rows: [], dependencies: [] }),
        },
      },
    }),
    /Duplicate project_queue identifier/i,
  );

  // Exclusive writer lock on session.db causes readSessionSources to fail closed off the main thread without blocking event-loop ticks.
  const lockedDb = new DatabaseSync(join(dir, "session.db"), { timeout: 1000 });
  try {
    lockedDb.exec("PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE; INSERT INTO project_queue (id, title, kind, target_repo) VALUES ('Q-99', 'Locked', 'bug', 'example-org/sample-app');");
    let timerTicks = 0;
    const tick = setInterval(() => { timerTicks += 1; }, 10);
    try {
      const asyncLocked = await readProjectQueueFileAsync(join(dir, "session.db"), 80);
      assert.equal(asyncLocked.ok, false);
      assert.ok(timerTicks >= 2, `expected event loop to stay responsive during locked SQLite read (ticks=${timerTicks})`);
      assert.match(asyncLocked.error, /locked|busy/i);
      await assert.rejects(readSessionSources(session), /project_queue read failed: .*locked/i);
      await assert.rejects(readSessionSources(session, 1), /Session progress source read timed out/);
    } finally {
      clearInterval(tick);
    }
    lockedDb.exec("ROLLBACK; PRAGMA locking_mode = NORMAL;");
  } finally {
    lockedDb.close();
  }

  // Dependency fan-out exceeding MAX_QUEUE_DEPENDENCIES (5000 edges) truncates and rejects partial snapshot.
  const denseDbPath = join(dir, "dense-deps.db");
  const denseDb = new DatabaseSync(denseDbPath);
  try {
    denseDb.exec("CREATE TABLE project_queue (id TEXT PRIMARY KEY, title TEXT NOT NULL, status TEXT, depends_on TEXT);");
    const insertDense = denseDb.prepare("INSERT INTO project_queue (id, title, status, depends_on) VALUES (?, ?, 'queued', ?)");
    const priorIds = [];
    for (let i = 1; i <= 102; i += 1) {
      const id = `D-${i}`;
      insertDense.run(id, `Dense ${i}`, JSON.stringify(priorIds));
      priorIds.push(id);
    }
    const denseResult = readProjectQueueFromDb(denseDb);
    assert.equal(denseResult.truncated, true);
    assert.equal(denseResult.dependencies.length, MAX_QUEUE_DEPENDENCIES);
  } finally {
    denseDb.close();
  }
  const denseDir = mkdtempSync(join(tmpdir(), "session-board-dense-"));
  t.after(() => rmSync(denseDir, { recursive: true, force: true }));
  const denseSessionDb = new DatabaseSync(join(denseDir, "session.db"));
  try {
    denseSessionDb.exec("CREATE TABLE project_queue (id TEXT PRIMARY KEY, title TEXT NOT NULL, status TEXT, depends_on TEXT);");
    const insertDense = denseSessionDb.prepare("INSERT INTO project_queue (id, title, status, depends_on) VALUES (?, ?, 'queued', ?)");
    const priorIds = [];
    for (let i = 1; i <= 102; i += 1) {
      const id = `D-${i}`;
      insertDense.run(id, `Dense ${i}`, JSON.stringify(priorIds));
      priorIds.push(id);
    }
  } finally {
    denseSessionDb.close();
  }
  await assert.rejects(
    readSessionSources({
      workspacePath: denseDir,
      rpc: {
        plan: {
          read: async () => ({ exists: false, content: null, path: null }),
          readSqlTodosWithDependencies: async () => ({ rows: [], dependencies: [] }),
        },
      },
    }),
    /truncated/i,
  );
});

test("canvas opener tracker attributes primary and direct UI opens without agentId while blocking subagents", () => {
  let time = 1000;
  const tracker = createCanvasOpenerTracker({ now: () => time, ttlMs: 5000 });

  // Direct UI / host open without agentId resolves as primary for the joined session only.
  assert.deepEqual(
    tracker.resolveOpenContext({ sessionId: "s1", instanceId: "panel-1" }, "s1"),
    { sessionId: "s1", instanceId: "panel-1", agentId: null },
  );
  // Cross-session context is never elevated.
  assert.deepEqual(
    tracker.resolveOpenContext({ sessionId: "other", instanceId: "panel-1" }, "s1"),
    { sessionId: "other", instanceId: "panel-1" },
  );
  // Subagent open_canvas observed via onPreToolUse propagates subagent agentId and fails closed for concurrent opens.
  tracker.observePreToolUse(
    { toolCallId: "tc-sub-1", toolName: "open_canvas", toolArgs: { canvasId: "session-progress", instanceId: "sub-panel" } },
    { sessionId: "s1", agentId: "worker-9" },
    "s1",
  );
  // Delayed subagent callback beyond ttlMs must NEVER expire and fall back to primary access.
  time += 60000;
  assert.deepEqual(
    tracker.resolveOpenContext({ sessionId: "s1", instanceId: "sub-panel" }, "s1"),
    { sessionId: "s1", instanceId: "sub-panel", agentId: "worker-9" },
  );
  assert.equal(
    Object.hasOwn(tracker.resolveOpenContext({ sessionId: "s1", instanceId: "other-panel" }, "s1"), "agentId"),
    false,
  );
  // Overlapping primary open on the SAME instanceId must NOT overwrite subagent attribution - fails closed until subagent completes!
  tracker.observePreToolUse(
    { toolCallId: "tc-prim-1", toolName: "open_canvas", toolArgs: { canvasId: "session-progress", instanceId: "sub-panel" } },
    { sessionId: "s1", agentId: null },
    "s1",
  );
  assert.equal(
    Object.hasOwn(tracker.resolveOpenContext({ sessionId: "s1", instanceId: "sub-panel" }, "s1"), "agentId"),
    false,
  );
  // Completing the primary call first must NOT clear the still-active subagent attribution!
  tracker.observePostToolUse(
    { toolCallId: "tc-prim-1", toolName: "open_canvas", toolArgs: { canvasId: "session-progress", instanceId: "sub-panel" } },
    { sessionId: "s1", agentId: null },
    "s1",
  );
  assert.deepEqual(
    tracker.resolveOpenContext({ sessionId: "s1", instanceId: "sub-panel" }, "s1"),
    { sessionId: "s1", instanceId: "sub-panel", agentId: "worker-9" },
  );
  tracker.observePostToolUse(
    { toolCallId: "tc-sub-1", toolName: "open_canvas", toolArgs: { canvasId: "session-progress", instanceId: "sub-panel" } },
    { sessionId: "s1", agentId: "worker-9" },
    "s1",
  );
  // After subagent completes, direct primary open succeeds cleanly again.
  assert.deepEqual(
    tracker.resolveOpenContext({ sessionId: "s1", instanceId: "sub-panel" }, "s1"),
    { sessionId: "s1", instanceId: "sub-panel", agentId: null },
  );
  // Explicit host-supplied agentId is preserved verbatim.
  assert.deepEqual(
    tracker.resolveOpenContext({ sessionId: "s1", instanceId: "panel-1", agentId: "explicit-sub" }, "s1"),
    { sessionId: "s1", instanceId: "panel-1", agentId: "explicit-sub" },
  );
  // Real Copilot SDK root/primary hook omits input.agentId and passes only { sessionId } in invocation -> primary (agentId: null).
  tracker.observePreToolUse(
    { sessionId: "s1", toolCallId: "tc-sdk-root", toolName: "open_canvas", toolArgs: { canvasId: "session-progress", instanceId: "sdk-root-panel" } },
    { sessionId: "s1" },
    "s1",
  );
  assert.deepEqual(
    tracker.resolveOpenContext({ sessionId: "s1", instanceId: "sdk-root-panel" }, "s1"),
    { sessionId: "s1", instanceId: "sdk-root-panel", agentId: null },
  );
  tracker.observePostToolUse(
    { sessionId: "s1", toolCallId: "tc-sdk-root", toolName: "open_canvas", toolArgs: { canvasId: "session-progress", instanceId: "sdk-root-panel" } },
    { sessionId: "s1" },
    "s1",
  );

  // Real Copilot SDK subagent hook passes agentId on input (not invocation) -> restricted to that subagent.
  tracker.observePreToolUse(
    { sessionId: "s1", agentId: "sdk-sub-7", toolCallId: "tc-sdk-sub", toolName: "open_canvas", toolArgs: { canvasId: "session-progress", instanceId: "sdk-sub-panel" } },
    { sessionId: "s1" },
    "s1",
  );
  assert.deepEqual(
    tracker.resolveOpenContext({ sessionId: "s1", instanceId: "sdk-sub-panel" }, "s1"),
    { sessionId: "s1", instanceId: "sdk-sub-panel", agentId: "sdk-sub-7" },
  );
  tracker.observePostToolUse(
    { sessionId: "s1", agentId: "sdk-sub-7", toolCallId: "tc-sdk-sub", toolName: "open_canvas", toolArgs: { canvasId: "session-progress", instanceId: "sdk-sub-panel" } },
    { sessionId: "s1" },
    "s1",
  );

  // Unattributed subagent open (parentAgentId or child sessionId without agentId) fails closed across TTL and unmatched callbacks until completion.
  tracker.observePreToolUse(
    { sessionId: "child-s2", parentAgentId: "primary", toolCallId: "tc-unattr-1", toolName: "open_canvas", toolArgs: { canvasId: "session-progress", instanceId: "unattr-panel" } },
    { sessionId: "s1" },
    "s1",
  );
  time += 60000;
  assert.equal(
    Object.hasOwn(tracker.resolveOpenContext({ sessionId: "s1", instanceId: "unattr-panel" }, "s1"), "agentId"),
    false,
  );
  assert.equal(
    Object.hasOwn(tracker.resolveOpenContext({ sessionId: "s1", instanceId: "other-panel" }, "s1"), "agentId"),
    false,
  );
  tracker.observePostToolUse(
    { sessionId: "child-s2", parentAgentId: "primary", toolCallId: "tc-unattr-1", toolName: "open_canvas", toolArgs: { canvasId: "session-progress", instanceId: "unattr-panel" } },
    { sessionId: "s1" },
    "s1",
  );
  assert.deepEqual(
    tracker.resolveOpenContext({ sessionId: "s1", instanceId: "unattr-panel" }, "s1"),
    { sessionId: "s1", instanceId: "unattr-panel", agentId: null },
  );

  // Anonymous (no toolCallId) post-tool cleanup matches by (instanceId, agentId).
  tracker.observePreToolUse(
    { toolName: "open_canvas", toolArgs: { canvasId: "session-progress", instanceId: "anon-panel" } },
    { sessionId: "s1", agentId: "worker-anon" },
    "s1",
  );
  assert.equal(tracker.resolveOpenContext({ sessionId: "s1", instanceId: "anon-panel" }, "s1").agentId, "worker-anon");
  tracker.observePostToolUse(
    { toolName: "open_canvas", toolArgs: { canvasId: "session-progress", instanceId: "anon-panel" } },
    { sessionId: "s1", agentId: "worker-anon" },
    "s1",
  );
  assert.equal(tracker.resolveOpenContext({ sessionId: "s1", instanceId: "anon-panel" }, "s1").agentId, null);

  // subagent.completed/failed and root abort retain restrictive attribution for delayed callbacks until postToolUse or TTL expiry.
  tracker.observePreToolUse(
    { toolCallId: "tc-a", toolName: "open_canvas", toolArgs: { canvasId: "session-progress", instanceId: "p-a" } },
    { sessionId: "s1", agentId: "sub-a" },
    "s1",
  );
  tracker.observePreToolUse(
    { toolCallId: "tc-b", toolName: "open_canvas", toolArgs: { canvasId: "session-progress", instanceId: "p-b" } },
    { sessionId: "s1", agentId: "sub-b" },
    "s1",
  );
  tracker.observeEvent({ type: "subagent.failed", data: { agentId: "sub-a" } });
  // Delayed callback for sub-a right after subagent.failed must still retain sub-a attribution (cannot bypass fleet auth).
  assert.equal(tracker.resolveOpenContext({ sessionId: "s1", instanceId: "p-a" }, "s1").agentId, "sub-a");
  assert.equal(tracker.resolveOpenContext({ sessionId: "s1", instanceId: "p-b" }, "s1").agentId, "sub-b");
  // After TTL expires, settled sub-a entry prunes while active sub-b stays restricted.
  time += 30001;
  assert.equal(tracker.resolveOpenContext({ sessionId: "s1", instanceId: "p-b" }, "s1").agentId, "sub-b");
  assert.equal(Object.hasOwn(tracker.resolveOpenContext({ sessionId: "s1", instanceId: "p-a" }, "s1"), "agentId"), false);
  // Root abort settles sub-b; after TTL expires, tombstones still fail closed for delayed p-a/p-b callbacks
  // even if a primary retry opens p-a, until the originating subagent tool call completes; unrelated panels stay open.
  tracker.observeEvent({ type: "abort" });
  assert.equal(tracker.resolveOpenContext({ sessionId: "s1", instanceId: "p-b" }, "s1").agentId, "sub-b");
  assert.equal(Object.hasOwn(tracker.resolveOpenContext({ sessionId: "s1", instanceId: "p-a" }, "s1"), "agentId"), false);
  time += 30001;
  assert.equal(Object.hasOwn(tracker.resolveOpenContext({ sessionId: "s1", instanceId: "p-a" }, "s1"), "agentId"), false);
  assert.equal(Object.hasOwn(tracker.resolveOpenContext({ sessionId: "s1", instanceId: "p-b" }, "s1"), "agentId"), false);
  assert.equal(tracker.resolveOpenContext({ sessionId: "s1", instanceId: "p-fresh" }, "s1").agentId, null);
  tracker.observePreToolUse(
    { toolCallId: "tc-prim-retry", toolName: "open_canvas", toolArgs: { canvasId: "session-progress", instanceId: "p-a" } },
    { sessionId: "s1", agentId: null },
    "s1",
  );
  // Primary retry on tombstoned p-a must NOT promote a delayed sub-a callback to primary!
  assert.equal(Object.hasOwn(tracker.resolveOpenContext({ sessionId: "s1", instanceId: "p-a" }, "s1"), "agentId"), false);
  tracker.observePostToolUse(
    { toolCallId: "tc-prim-retry", toolName: "open_canvas", toolArgs: { canvasId: "session-progress", instanceId: "p-a" } },
    { sessionId: "s1", agentId: null },
    "s1",
  );
  // Completing the originating tc-a clears its tombstone; primary opens on p-a then succeed.
  tracker.observePostToolUse(
    { toolCallId: "tc-a", toolName: "open_canvas", toolArgs: { canvasId: "session-progress", instanceId: "p-a" } },
    { sessionId: "s1", agentId: "sub-a" },
    "s1",
  );
  assert.equal(tracker.resolveOpenContext({ sessionId: "s1", instanceId: "p-a" }, "s1").agentId, null);

  // subagent.completed also retains restrictive attribution until postToolUse settles the callback.
  tracker.observePreToolUse(
    { toolCallId: "tc-c", toolName: "open_canvas", toolArgs: { canvasId: "session-progress", instanceId: "p-c" } },
    { sessionId: "s1", agentId: "sub-c" },
    "s1",
  );
  tracker.observeEvent({ type: "subagent.completed", data: { agentId: "sub-c" } });
  assert.equal(tracker.resolveOpenContext({ sessionId: "s1", instanceId: "p-c" }, "s1").agentId, "sub-c");
  tracker.observePostToolUse(
    { toolCallId: "tc-c", toolName: "open_canvas", toolArgs: { canvasId: "session-progress", instanceId: "p-c" } },
    { sessionId: "s1", agentId: "sub-c" },
    "s1",
  );
  assert.equal(tracker.resolveOpenContext({ sessionId: "s1", instanceId: "p-c" }, "s1").agentId, null);

  // Late postToolUse for an already-cleared toolCallId must not delete a newer unattributed open on the same panel.
  tracker.observePreToolUse(
    { sessionId: "child-old", parentAgentId: "primary", toolCallId: "tc-old", toolName: "open_canvas", toolArgs: { canvasId: "session-progress", instanceId: "p-race" } },
    { sessionId: "s1" },
    "s1",
  );
  tracker.observeEvent({ type: "abort" });
  time += 30001;
  tracker.observePreToolUse(
    { sessionId: "child-new", parentAgentId: "primary", toolCallId: "tc-new", toolName: "open_canvas", toolArgs: { canvasId: "session-progress", instanceId: "p-race" } },
    { sessionId: "s1" },
    "s1",
  );
  tracker.observePostToolUse(
    { sessionId: "child-old", parentAgentId: "primary", toolCallId: "tc-old", toolName: "open_canvas", toolArgs: { canvasId: "session-progress", instanceId: "p-race" } },
    { sessionId: "s1" },
    "s1",
  );
  assert.equal(
    Object.hasOwn(tracker.resolveOpenContext({ sessionId: "s1", instanceId: "p-race" }, "s1"), "agentId"),
    false,
    "stale toolCallId completion must not clear newer unattributed open or grant primary attribution",
  );
  tracker.observePostToolUse(
    { sessionId: "child-new", parentAgentId: "primary", toolCallId: "tc-new", toolName: "open_canvas", toolArgs: { canvasId: "session-progress", instanceId: "p-race" } },
    { sessionId: "s1" },
    "s1",
  );
  assert.equal(tracker.resolveOpenContext({ sessionId: "s1", instanceId: "p-race" }, "s1").agentId, null);

  // Overflowing >256 unresolved restricted tombstones fails closed even for the evicted oldest panel.
  let overflowTime = 1000;
  const overflowTracker = createCanvasOpenerTracker({ now: () => overflowTime, ttlMs: 100 });
  for (let i = 0; i <= 260; i += 1) {
    overflowTracker.observePreToolUse(
      { toolCallId: `tc-ov-${i}`, toolName: "open_canvas", toolArgs: { canvasId: "session-progress", instanceId: `ov-${i}` } },
      { sessionId: "s1", agentId: `sub-${i}` },
      "s1",
    );
  }
  overflowTracker.observeEvent({ type: "abort" });
  overflowTime += 200;
  assert.equal(
    Object.hasOwn(overflowTracker.resolveOpenContext({ sessionId: "s1", instanceId: "ov-0" }, "s1"), "agentId"),
    false,
    "evicted tombstone panel must still fail closed after >256 unresolved restricted opens",
  );

  // Mutating SQL detector flags writes and ignores read-only SELECT queries.
  assert.equal(isMutatingSqlTool({ toolName: "sql", toolArgs: { query: "INSERT INTO project_queue VALUES ('Q-01')" } }), true);
  assert.equal(isMutatingSqlTool({ toolName: "sql", toolArgs: { query: "UPDATE project_queue SET status = 'done'" } }), true);
  assert.equal(isMutatingSqlTool({ toolName: "sql", toolArgs: { query: "SELECT * FROM project_queue" } }), false);
  assert.equal(isMutatingSqlTool({ toolName: "view", toolArgs: { query: "INSERT" } }), false);
});

test("queue-source enforces identifier confinement, status normalization, malformed surfaces, and namespace guards", (t) => {
  // Identifier confinement rejects empty, oversized (>128), and invalid characters with QueueIdentityError.
  for (const badId of ["", "   ", "../escape", "Q 1", "a".repeat(125)]) {
    assert.throws(() => qualifyQueueId(badId), (err) => err instanceof QueueIdentityError && err.code === "QUEUE_IDENTITY_ERROR");
  }
  assert.equal(qualifyQueueId(" Q-01 "), "queue:Q-01");

  // Status normalization covers canonical statuses, default null/undefined, and unknown values.
  assert.equal(normalizeQueueStatus(null), "pending");
  assert.equal(normalizeQueueStatus("queued"), "pending");
  assert.equal(normalizeQueueStatus("in_progress"), "in_progress");
  assert.equal(normalizeQueueStatus("ready_to_merge"), "ready_to_merge");
  assert.equal(normalizeQueueStatus("blocked"), "blocked");
  assert.equal(normalizeQueueStatus("done"), "done");
  assert.equal(normalizeQueueStatus("delivered"), "done");
  assert.equal(normalizeQueueStatus("verifying"), "in_progress");
  assert.equal(normalizeQueueStatus("integrated"), "in_progress");
  assert.equal(normalizeQueueStatus("planned"), "pending");
  assert.equal(normalizeQueueStatus("cancelled"), null);
  assert.equal(normalizeQueueStatus("paused"), "unknown");

  // DB without project_queue returns hasTable: false cleanly; malformed JSON surfaces, explicit description/commit, and self-deps work cleanly.
  const dir = mkdtempSync(join(tmpdir(), "queue-source-edges-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const emptyDb = new DatabaseSync(join(dir, "empty.db"));
  try {
    emptyDb.exec("CREATE TABLE todos (id TEXT PRIMARY KEY, title TEXT);");
    const absent = readProjectQueueFromDb(emptyDb);
    assert.equal(absent.hasTable, false);
    assert.deepEqual(absent.rows, []);

    emptyDb.exec(`
      CREATE TABLE project_queue (
        id TEXT PRIMARY KEY, title TEXT NOT NULL, description TEXT, kind TEXT, priority TEXT,
        target_repo TEXT, predicted_surfaces TEXT, ratchet INTEGER, status TEXT, depends_on TEXT, issue_ref TEXT, local_commit TEXT, updated_at TEXT
      );
      INSERT INTO project_queue VALUES
        ('Q-10', 'Ship fix', 'Explicit summary', 'bug', 'P0', 'example-org/app', '[not-json', 0, 'done', '["Q-10","Q-11"]', 'example-org/app#42', 'abc1234', '2026-12-01T00:00:00Z'),
        ('Q-11', 'Upstream', '', 'feature', 'P1', 'example-org/app', '[]', 1, 'unknown_state', '[]', '', '', NULL);
    `);
    const parsed = readProjectQueueFromDb(emptyDb);
    assert.equal(parsed.hasTable, true);
    assert.equal(parsed.rows.length, 2);
    assert.match(parsed.rows[0].description, /^Explicit summary\nP0 · bug · example-org\/app · example-org\/app#42 · commit abc1234$/);
    assert.equal(parsed.rows[1].status, "unknown");
    assert.deepEqual(parsed.dependencies, [{ todoId: "queue:Q-10", dependsOn: "queue:Q-11" }]);
  } finally {
    emptyDb.close();
  }

  // mergeCanonicalTasks rejects reserved queue: prefix in todoDeps, deduplicates edges, and qualifies raw queue IDs.
  assert.throws(
    () => mergeCanonicalTasks([{ id: "t1", title: "T1", status: "pending" }], [{ todoId: "t1", dependsOn: "queue:Q-01" }], [], []),
    QueueIdentityError,
  );
  const merged = mergeCanonicalTasks(
    [{ id: "t1", title: "T1", status: "pending" }, { id: "t1", title: "Dup", status: "done" }],
    [{ todoId: "t1", dependsOn: "t0" }, { todoId: "t1", dependsOn: "t0" }],
    [{ id: "Q-20", title: "Raw queue row", status: "pending" }],
    [{ todoId: "Q-20", dependsOn: "Q-19" }, { todoId: "queue:Q-20", dependsOn: "queue:Q-19" }],
  );
  assert.deepEqual(merged.rows.map((r) => r.id), ["t1", "queue:Q-20"]);
  assert.deepEqual(merged.dependencies, [
    { todoId: "t1", dependsOn: "t0" },
    { todoId: "queue:Q-20", dependsOn: "queue:Q-19" },
  ]);

  // readProjectQueueFile fails closed on missing DB path without throwing.
  const missing = readProjectQueueFile(join(dir, "does-not-exist.db"));
  assert.equal(missing.ok, false);
  assert.ok(missing.error.length > 0);
});

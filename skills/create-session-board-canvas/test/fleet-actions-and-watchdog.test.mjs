import assert from "node:assert/strict";
import test from "node:test";
import { createCanvasRuntime } from "../runtime/canvas-kit/server.mjs";
import { attachCanvasLifecycle, createProgressCanvas } from "../runtime/canvas.mjs";
import { createFleetService } from "../runtime/fleet-service.mjs";
import { createProgressService } from "../runtime/progress.mjs";
import { acquireFleetLeader, createRecoveryWatchdog } from "../runtime/watchdog.mjs";

function memoryStore(initial = null) {
  let state = initial;
  return {
    load: async (fallback = null) => (state ? structuredClone(state) : fallback),
    save: async (next) => { state = structuredClone(next); },
  };
}

test("fleet aggregator rolls up projects with leaf-only progress, deduplicates CLI/desktop sessions, and flags coordinator scoping", async (t) => {
  const fleetService = createFleetService({
    hostSessionId: "coord-1",
    executeHostTool: async (name) => {
      if (name === "list_repositories") {
        return [{ id: "proj-1", name: "skills", github_repo: "jongio/skills", default_branch: "main" }];
      }
      if (name === "list_sessions_and_chats") {
        return [
          { id: "sess-a", name: "Feature A", repo_full_name: "jongio/skills", branch: "feat-a", app_url: "ghapp://sessions/sess-a", pr_number: 101, pr_url: "https://github.com/jongio/skills/pull/101", pr_head_sha: "a".repeat(40) },
          { id: "sess-b", name: "Unscoped sibling", repo_full_name: "jongio/skills", branch: "feat-b", app_url: "ghapp://sessions/sess-b", pr_number: 102, pr_url: "https://github.com/jongio/skills/pull/102", pr_head_sha: "c".repeat(40) },
          { id: "sess-null-check", name: "Null Conclusion PR", repo_full_name: "jongio/skills", branch: "feat-c", pr_number: 103, pr_url: "https://github.com/jongio/skills/pull/103", pr_head_sha: "d".repeat(40) },
          { id: "archived-mc-alias", name: "Archived Session", repo_full_name: "jongio/skills", archived_at: "2026-11-10T00:00:00Z" },
          { id: "chat-1", name: "Design chat", session_kind: "chat", app_url: "ghapp://sessions/chat-1" },
        ];
      }
      if (name === "get_sessions_status") {
        // Simulates a Persistent Project coordinator receiving only its own + coordinated child status.
        return [
          {
            id: "sess-a",
            activity: "waiting",
            mode: "interactive",
            awaiting_input: {
              request_id: "req-ask-1",
              question: "Which cache strategy?",
              choices: ["LRU", "TTL"],
              allow_freeform: false,
            },
          },
        ];
      }
      if (name === "list_workflows") {
        return [{ id: "wf-1", name: "CI Sweep", enabled: true, project_id: "proj-1" }];
      }
      return [];
    },
    workerClient: {
      scan: async () => ({
        sessions: [
          {
            id: "sess-a",
            repository: "jongio/skills",
            branch: "feat-a",
            clientName: "github/autopilot",
            todos: [
              { id: "parent", title: "Milestone", status: "in_progress" },
              { id: "leaf-1", title: "Step 1", status: "done" },
              { id: "leaf-2", title: "Step 2", status: "in_progress" },
            ],
            dependencies: [],
            board: {
              hierarchy: [{ parentId: "parent", childIds: ["leaf-1", "leaf-2"] }],
              agents: [{ id: "primary", role: "primary", state: "working" }, { id: "sub-1", role: "subagent", name: "explore", state: "completed" }],
              references: {
                prs: [{
                  url: "https://github.com/jongio/skills/pull/101",
                  reference: "jongio/skills#101",
                  title: "Old title",
                  state: "OPEN",
                  headRefOid: "a".repeat(40),
                  ci: { status: "unknown", headRefOid: "a".repeat(40), observedAt: "2026-11-11T00:00:00Z" },
                }],
              },
            },
          },
          {
            id: "cli-only-1",
            repository: "jongio/skills",
            branch: "cli-branch",
            clientName: "github/cli",
            name: "Terminal debug",
            lockState: { alive: true, pid: 4444 },
            todos: [{ id: "c1", title: "CLI check", status: "done" }],
            dependencies: [],
          },
          {
            id: "local-archived-dir",
            mcSessionId: "archived-mc-alias",
            repository: "jongio/skills",
            clientName: "github/autopilot",
            todos: [{ id: "old", title: "Should be excluded", status: "in_progress" }],
            dependencies: [],
          },
          {
            id: "truncated-cli",
            repository: "jongio/other",
            clientName: "github/cli",
            todos: [{ id: "t-done", title: "Done sample", status: "done" }],
            todosTruncated: true,
            dependencies: [],
          },
        ],
        prCache: {
          "https://github.com/jongio/skills/pull/101": {
            checkedAt: Date.now(),
            info: {
              state: "MERGED",
              title: "Unified board",
              headRefOid: "a".repeat(40),
              statusCheckRollup: [
                { name: "lint", status: "COMPLETED", conclusion: "SUCCESS" },
                { name: "unit", status: "COMPLETED", conclusion: "SUCCESS" },
                { context: "vally", state: "SUCCESS" },
              ],
            },
          },
          "https://github.com/jongio/skills/pull/102": {
            checkedAt: Date.now(),
            info: {
              state: "OPEN",
              headRefOid: "b".repeat(40), // Stale head != pr_head_sha ("c"*40) => CI must be cleared to unknown!
              statusCheckRollup: [{ name: "lint", status: "COMPLETED", conclusion: "SUCCESS" }],
            },
          },
          "https://github.com/jongio/skills/pull/103": {
            checkedAt: Date.now(),
            info: {
              state: "OPEN",
              headRefOid: "d".repeat(40),
              statusCheckRollup: [
                { name: "lint", status: "COMPLETED", conclusion: "SUCCESS" },
                { name: "mystery", status: "COMPLETED", conclusion: null }, // Null conclusion must count in total & keep CI unknown!
              ],
            },
          },
        },
        stats: {},
      }),
      stop: async () => {},
      isRunning: () => false,
    },
  });
  t.after(() => fleetService.shutdown());

  const state = await fleetService.refreshFleet();
  assert.equal(state.coordinatorScoped, true);
  // Archived local alias ("local-archived-dir") is excluded; sess-a, sess-b, sess-null-check, chat-1, cli-only-1, truncated-cli => 6 sessions.
  assert.equal(state.sessions.some((s) => s.id === "local-archived-dir" || s.id === "archived-mc-alias"), false);
  assert.equal(state.sessions.length, 6);
  const nullCheckPr = state.sessions.find((s) => s.id === "sess-null-check")?.prs[0];
  assert.equal(nullCheckPr?.ciStatus, "unknown");
  assert.equal(nullCheckPr?.ciPassed, 1);
  assert.equal(nullCheckPr?.ciTotal, 2);
  const truncatedSess = state.sessions.find((s) => s.id === "truncated-cli");
  assert.equal(truncatedSess?.taskProgress.percent, null);
  assert.ok((truncatedSess?.incompleteLeafCount || 0) >= 1);
  const truncatedProj = state.projects.find((p) => p.key === "jongio/other");
  assert.equal(truncatedProj?.taskProgress.percent, null);
  assert.equal(truncatedProj?.taskProgress.truncated, true);

  const skillsProject = state.projects.find((p) => p.key === "jongio/skills");
  assert.ok(skillsProject);
  // Leaf-only progress across sess-a (1/2 leaves; parent excluded!) + cli-only-1 (1/1 leaf) = 2/3 leaves = 66%.
  assert.deepEqual(skillsProject.taskProgress, { done: 2, total: 3, percent: 66, truncated: false });
  const mergedPr = skillsProject.sessions.find((s) => s.id === "sess-a")?.prs[0];
  assert.equal(mergedPr?.state, "MERGED");
  assert.equal(mergedPr?.ciStatus, "passed");
  assert.equal(mergedPr?.ciPassed, 3);
  assert.equal(mergedPr?.ciTotal, 3);
  const mismatchedHeadPr = skillsProject.sessions.find((s) => s.id === "sess-b")?.prs[0];
  assert.equal(mismatchedHeadPr?.ciStatus, "unknown");
  assert.equal(mismatchedHeadPr?.ciPassed, null);
  assert.equal(mismatchedHeadPr?.ciTotal, null);
  assert.equal(state.inbox.length, 1);
  assert.equal(state.inbox[0].kind, "ask_user");
  assert.equal(state.inbox[0].requestId, "req-ask-1");
});

test("operator actions validate choices, degrade uncoordinated plan approvals to deep links, and route self/peer messages safely", async (t) => {
  const calls = [];
  const hostPrompts = [];
  const fleetService = createFleetService({
    hostSessionId: "host-self",
    askHostAgent: async (prompt) => { hostPrompts.push(prompt); },
    executeHostTool: async (name, args) => {
      calls.push({ name, args });
      if (name === "list_sessions_and_chats") {
        return [
          { id: "peer-ask", name: "Peer Ask" },
          { id: "peer-plan-root", name: "Root Plan" },
          { id: "peer-plan-child", name: "Child Plan" },
          { id: "peer-idle", name: "Idle Peer" },
          { id: "host-self", name: "Self" },
        ];
      }
      if (name === "get_sessions_status") {
        return [
          {
            id: "peer-ask",
            activity: "waiting",
            awaiting_input: { request_id: "r-1", question: "Pick DB", choices: ["Postgres", "SQLite"], allow_freeform: false },
          },
          {
            id: "peer-plan-root",
            activity: "waiting",
            pending_plan: { request_id: "plan-root-1", summary: "Root plan summary" },
          },
          {
            id: "peer-plan-child",
            activity: "waiting",
            pending_plan: { request_id: "plan-child-1", summary: "Child plan summary" },
          },
          { id: "peer-idle", activity: "idle", mode: "interactive" },
        ];
      }
      if (name === "respond_to_session_plan_v2" && args.project_session_id === "peer-plan-root") {
        throw new Error("Session peer-plan-root is not a coordinated child of host-self");
      }
      return { ok: true };
    },
    workerClient: {
      scan: async () => ({ sessions: [], stats: {} }),
      stop: async () => {},
      isRunning: () => false,
    },
  });
  t.after(() => fleetService.shutdown());
  await fleetService.refreshFleet();

  // Invalid choice rejected before calling host tool.
  await assert.rejects(
    fleetService.answerInput({ targetSessionId: "peer-ask", requestId: "r-1", answer: "MongoDB" }),
    /must match one of the allowed choices/i,
  );

  // Valid choice invokes answer_session_input with exact request_id.
  const answered = await fleetService.answerInput({ targetSessionId: "peer-ask", requestId: "r-1", answer: "SQLite" });
  assert.equal(answered.ok, true);
  assert.deepEqual(calls.find((c) => c.name === "answer_session_input")?.args, {
    project_session_id: "peer-ask",
    request_id: "r-1",
    answer: "SQLite",
  });

  // Sending a plain message while blocked on ask_user fails closed so the operator answers the prompt first.
  await assert.rejects(
    fleetService.sendMessage({ targetSessionId: "peer-ask", message: "Continue anyway" }),
    /blocked on an input question/i,
  );

  // Uncoordinated root plan approval cleanly returns deep-link fallback instead of crashing.
  const rootPlanResult = await fleetService.respondPlan({
    targetSessionId: "peer-plan-root",
    requestId: "plan-root-1",
    approved: true,
    selectedAction: "autopilot",
  });
  assert.equal(rootPlanResult.ok, false);
  assert.equal(rootPlanResult.requiresDeepLink, true);
  assert.equal(rootPlanResult.deepLink, "ghapp://sessions/peer-plan-root");

  // Coordinated child plan approval succeeds directly.
  const childPlanResult = await fleetService.respondPlan({
    targetSessionId: "peer-plan-child",
    requestId: "plan-child-1",
    approved: true,
    selectedAction: "autopilot",
  });
  assert.equal(childPlanResult.ok, true);

  // Peer message uses send_session_message; self message uses askHostAgent.
  await fleetService.sendMessage({ targetSessionId: "peer-idle", message: "Resume tests", deliveryMode: "enqueue", mode: "autopilot" });
  assert.deepEqual(calls.find((c) => c.name === "send_session_message")?.args, {
    session_id: "peer-idle",
    message: "Resume tests",
    delivery_mode: "enqueue",
    mode: "autopilot",
  });
  await fleetService.sendMessage({ targetSessionId: "host-self", message: "Check local status" });
  assert.deepEqual(hostPrompts, ["Check local status"]);
});

test("recovery watchdog enforces off-by-default, 60s grace window, non-retryable exclusions, progress-gated 3-strike breaker, and pipe leader lease", async () => {
  let currentMs = Date.parse("2026-11-11T12:00:00.000Z");
  const dispatched = [];

  const leaderOne = await acquireFleetLeader("test-leader-scope-" + process.pid);
  assert.ok(leaderOne);
  const leaderTwo = await acquireFleetLeader("test-leader-scope-" + process.pid);
  assert.equal(leaderTwo, null);
  await leaderOne.close();

  const watchdog = await createRecoveryWatchdog({
    store: memoryStore(),
    now: () => currentMs,
    graceMs: 60_000,
    baseBackoffMs: 10_000,
    maxRetries: 3,
    isLeader: () => true,
    recoverSession: async (action) => { dispatched.push(action); },
  });

  // 1. Default policy is "off": zero automatic recoveries.
  assert.equal(watchdog.getPolicy(), "off");
  const candidate = {
    id: "auto-1",
    surface: "desktop",
    mode: "autopilot",
    activity: "idle",
    wasInterrupted: true,
    interruptionReason: "stream reset",
    failedAtMs: currentMs - 120_000,
    incompleteLeafCount: 2,
    progressFingerprint: "turns:1|done:0|head:aaa",
  };
  await watchdog.evaluate([candidate]);
  assert.equal(dispatched.length, 0);

  // 2. Enable "autopilot_only": ignores interactive sessions and respects 60s grace window.
  await watchdog.setPolicy("autopilot_only");
  await watchdog.evaluate([
    { ...candidate, id: "interactive-1", mode: "interactive" },
    { ...candidate, id: "too-fresh", failedAtMs: currentMs - 30_000 },
    { ...candidate, id: "auth-blocked", interruptionReason: "401 Unauthorized MCP OAuth token expired" },
    { ...candidate, id: "trust-blocked", interruptionReason: "Repository trust required" },
    { ...candidate, id: "user-aborted", interruptionReason: "User cancelled turn (abort)" },
    { ...candidate, id: "waiting-input", awaitingInput: { requestId: "r1", question: "?" } },
  ]);
  assert.equal(dispatched.length, 0);

  // 3. Eligible stalled autopilot session recovers up to 3 times, then trips circuit breaker if progress does not advance.
  for (let attempt = 1; attempt <= 4; attempt += 1) {
    currentMs += 120_000;
    await watchdog.evaluate([candidate]);
  }
  assert.equal(dispatched.length, 3);
  assert.equal(watchdog.snapshot().entries["auto-1"].circuitOpen, true);

  // 4. Advancing progressFingerprint resets circuit breaker and retry counter.
  currentMs += 120_000;
  await watchdog.evaluate([{
    ...candidate,
    failedAtMs: currentMs - 90_000,
    progressFingerprint: "turns:2|done:1|head:bbb",
  }]);
  assert.equal(dispatched.length, 4);
  assert.equal(watchdog.snapshot().entries["auto-1"].attempts, 1);
  assert.equal(watchdog.snapshot().entries["auto-1"].circuitOpen, false);
});

test("HTTP capability token gates all fleet operator actions and serves unified web assets", async (t) => {
  const progressService = await createProgressService({
    sessionId: "cap-host",
    store: memoryStore(),
    readSources: async () => ({ plan: { exists: false, content: null }, rows: [], dependencies: [] }),
  });
  const watchdog = await createRecoveryWatchdog({
    store: memoryStore(),
    isLeader: () => true,
  });
  const fleetService = createFleetService({
    hostSessionId: "cap-host",
    watchdog,
    executeHostTool: async () => [],
    workerClient: {
      scan: async () => ({ sessions: [], stats: {} }),
      stop: async () => {},
      isRunning: () => false,
    },
  });
  t.after(() => fleetService.shutdown());

  const canvasConfig = createProgressCanvas(progressService, "cap-host", { fleetService });
  const runtime = attachCanvasLifecycle(createCanvasRuntime(canvasConfig), canvasConfig);
  t.after(() => runtime.shutdown());

  // Unattributed or subagent callers cannot open fleet-scoped panels.
  await assert.rejects(
    runtime.openInstance({ instanceId: "unattributed", input: { scope: "fleet" }, ctx: { sessionId: "cap-host" } }),
    /attribution unavailable/i,
  );
  await assert.rejects(
    runtime.openInstance({ instanceId: "sub-open", input: { scope: "fleet" }, ctx: { sessionId: "cap-host", agentId: "worker-1" } }),
    /Only the primary session agent/i,
  );

  const opened = await runtime.openInstance({
    instanceId: "fleet-panel",
    input: { scope: "fleet" },
    ctx: { sessionId: "cap-host", agentId: null },
  });
  assert.equal(fleetService.isPolling(), true);

  // Unauthenticated action requests are rejected with 403.
  const noCapAction = new URL("/action", opened.url);
  const denied = await fetch(noCapAction, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ actionName: "set_recovery_policy", input: { policy: "autopilot_only" } }),
  });
  assert.equal(denied.status, 403);

  // Capability-authenticated fleet actions succeed.
  const capAction = new URL("/action", opened.url);
  capAction.search = new URL(opened.url).search;
  const allowed = await fetch(capAction, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ actionName: "set_recovery_policy", input: { policy: "autopilot_only" } }),
  });
  assert.equal(allowed.status, 200);
  const body = await allowed.json();
  assert.equal(body.ok, true);
  assert.equal(body.result.policy, "autopilot_only");

  // All browser assets resolve cleanly over HTTP 200.
  for (const assetPath of ["/", "/app.mjs", "/fleet-view.mjs", "/deeplinks.mjs", "/style.css", "/kit/core-client.mjs", "/kit/icons.mjs"]) {
    const assetRes = await fetch(new URL(assetPath, opened.url));
    assert.equal(assetRes.status, 200, `expected 200 for ${assetPath}`);
  }

  // Agent callers (non-UI ctx) never receive cross-session fleet state and cannot invoke fleet actions.
  const agentStatus = await runtime.invokeFromAgent("get_status", {}, { sessionId: "cap-host", instanceId: "fleet-panel" });
  assert.equal("fleet" in agentStatus, false);
  assert.equal("activeScope" in agentStatus, false);
  await assert.rejects(
    runtime.invokeFromAgent("set_scope", { scope: "projects" }, { sessionId: "cap-host", instanceId: "fleet-panel" }),
    /restricted to capability-authenticated UI/i,
  );

  // Multi-panel symmetry: opening a second panel in fleet mode and switching scope to "session" stops polling for all panels.
  const second = await runtime.openInstance({
    instanceId: "fleet-panel-2",
    input: { scope: "inbox" },
    ctx: { sessionId: "cap-host", agentId: null },
  });
  assert.equal(fleetService.isPolling(), true);
  const switchRes = await fetch(capAction, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ actionName: "set_scope", input: { scope: "session" } }),
  });
  assert.equal(switchRes.status, 200);
  assert.equal(fleetService.isPolling(), false);

  // Subagent or unattributed {} open receives ONLY single-session state and cannot invoke set_scope even with its capability URL!
  const subDefaultPanel = await runtime.openInstance({
    instanceId: "sub-default",
    input: {},
    ctx: { sessionId: "cap-host", agentId: "subagent-x" },
  });
  const subStateUrl = new URL("/state", subDefaultPanel.url);
  subStateUrl.search = new URL(subDefaultPanel.url).search;
  const subState = await (await fetch(subStateUrl)).json();
  assert.equal("fleet" in subState, false);
  const subActionUrl = new URL("/action", subDefaultPanel.url);
  subActionUrl.search = new URL(subDefaultPanel.url).search;
  const subEscalation = await fetch(subActionUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ actionName: "set_scope", input: { scope: "projects" } }),
  });
  assert.equal(subEscalation.status, 500);

  // Reusing an existing primary panel from a subagent revokes its fleet privilege too.
  const downgraded = await runtime.openInstance({
    instanceId: "fleet-panel-2",
    input: {},
    ctx: { sessionId: "cap-host", agentId: "subagent-x" },
  });
  const downgradedAction = new URL("/action", downgraded.url);
  downgradedAction.search = new URL(downgraded.url).search;
  const downgradedEscalation = await fetch(downgradedAction, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ actionName: "set_scope", input: { scope: "projects" } }),
  });
  assert.equal(downgradedEscalation.status, 500);

  // Elevating a subagent-opened instance rotates its capability & closes the old server so the subagent's saved URL cannot read fleet state!
  const elevated = await runtime.openInstance({
    instanceId: "sub-default",
    input: { scope: "fleet" },
    ctx: { sessionId: "cap-host", agentId: null },
  });
  assert.notEqual(elevated.url, subDefaultPanel.url);
  await assert.rejects(fetch(subStateUrl));

  // Closing the last fleet panel and reopening with {} publishes fresh "session" scope immediately.
  await runtime.closeInstance("fleet-panel");
  await runtime.closeInstance("fleet-panel-2");
  await runtime.closeInstance("sub-default");
  assert.equal(fleetService.isPolling(), false);
  const freshSessionOpen = await runtime.openInstance({
    instanceId: "fresh-session-panel",
    input: {},
    ctx: { sessionId: "cap-host", agentId: null },
  });
  const freshStateUrl = new URL("/state", freshSessionOpen.url);
  freshStateUrl.search = new URL(freshSessionOpen.url).search;
  const freshState = await (await fetch(freshStateUrl)).json();
  assert.equal(freshState.activeScope, "session");

  // Concurrent primary + subagent opens on the same instanceId serialize cleanly so the final subagent state holds zero operator privilege!
  const [racePrimary, raceSub] = await Promise.all([
    runtime.openInstance({ instanceId: "race-panel", input: { scope: "fleet" }, ctx: { sessionId: "cap-host", agentId: null } }),
    runtime.openInstance({ instanceId: "race-panel", input: {}, ctx: { sessionId: "cap-host", agentId: "sub-racer" } }),
  ]);
  assert.notEqual(racePrimary.url, raceSub.url);
  const raceSubStateUrl = new URL("/state", raceSub.url);
  raceSubStateUrl.search = new URL(raceSub.url).search;
  assert.equal("fleet" in (await (await fetch(raceSubStateUrl)).json()), false);
});

test("closeInstance and shutdown immediately invalidate viewer activity and block recovery during pending fleet open/reopen", async (t) => {
  const nowMs = Date.parse("2026-11-11T16:00:00.000Z");
  let releaseHostDiscovery = null;
  let hostDiscoveryStarted = null;
  let hostDiscoveryStartedResolve = () => {};
  let discoveryGatePromise = null;
  const armSlowDiscovery = () => {
    discoveryGatePromise = new Promise((resolve) => {
      releaseHostDiscovery = resolve;
    });
    hostDiscoveryStarted = new Promise((resolve) => {
      hostDiscoveryStartedResolve = resolve;
    });
  };

  let workerRunning = false;
  let workerStopCount = 0;
  let recoveryDispatches = 0;

  const progressService = await createProgressService({
    sessionId: "close-race-host",
    store: memoryStore(),
    readSources: async () => ({ plan: { exists: false, content: null }, rows: [], dependencies: [] }),
  });
  const watchdog = await createRecoveryWatchdog({
    store: memoryStore(),
    now: () => nowMs,
    graceMs: 60_000,
    isLeader: () => true,
    recoverSession: async () => {
      recoveryDispatches += 1;
    },
  });
  await watchdog.setPolicy("all_active");

  const fleetService = createFleetService({
    hostSessionId: "close-race-host",
    now: () => nowMs,
    watchdog,
    executeHostTool: async (name) => {
      if (discoveryGatePromise) {
        hostDiscoveryStartedResolve();
        await discoveryGatePromise;
      }
      if (name === "list_sessions_and_chats") {
        return [{ id: "stalled-target", name: "Stalled target", repository: "jongio/skills" }];
      }
      if (name === "get_sessions_status") {
        return [{ id: "stalled-target", activity: "idle", mode: "autopilot", was_interrupted: true }];
      }
      return [];
    },
    workerClient: {
      scan: async () => {
        workerRunning = true;
        return {
          sessions: [{
            id: "stalled-target",
            repository: "jongio/skills",
            todos: [{ id: "leaf-1", title: "Finish task", status: "in_progress" }],
            tailState: {
              activity: "idle",
              lastError: { message: "Stream disconnected", at: new Date(nowMs - 180_000).toISOString() },
            },
          }],
          stats: {},
        };
      },
      stop: async () => {
        workerRunning = false;
        workerStopCount += 1;
      },
      isRunning: () => workerRunning,
    },
  });
  t.after(() => fleetService.shutdown());

  const canvasConfig = createProgressCanvas(progressService, "close-race-host", { fleetService });
  const runtime = attachCanvasLifecycle(createCanvasRuntime(canvasConfig), canvasConfig);
  t.after(() => runtime.shutdown());

  // 1. Pending initial fleet open + immediate closeInstance: close resolves before slow host discovery finishes,
  //    stops the worker immediately, prevents recovery dispatch, and never reactivates polling!
  armSlowDiscovery();
  const pendingOpen = runtime.openInstance({
    instanceId: "slow-fleet-open",
    input: { scope: "fleet" },
    ctx: { sessionId: "close-race-host", agentId: null },
  });
  await hostDiscoveryStarted;
  let closeSettledWhileBlocked = false;
  await runtime.closeInstance("slow-fleet-open").then(() => {
    closeSettledWhileBlocked = true;
  });
  assert.equal(closeSettledWhileBlocked, true);
  assert.equal(workerRunning, false);
  assert.ok(workerStopCount >= 1);
  assert.equal(fleetService.isPolling(), false);

  releaseHostDiscovery();
  discoveryGatePromise = null;
  await pendingOpen;
  assert.equal(recoveryDispatches, 0);
  assert.equal(fleetService.isPolling(), false);
  assert.equal(workerRunning, false);

  // 2. Pending fleet reopen on an already-open session panel + immediate closeInstance:
  const basePanel = await runtime.openInstance({
    instanceId: "reopen-panel",
    input: {},
    ctx: { sessionId: "close-race-host", agentId: null },
  });
  assert.ok(basePanel.url);
  armSlowDiscovery();
  const pendingReopen = runtime.openInstance({
    instanceId: "reopen-panel",
    input: { scope: "inbox" },
    ctx: { sessionId: "close-race-host", agentId: null },
  });
  await hostDiscoveryStarted;
  await runtime.closeInstance("reopen-panel");
  assert.equal(workerRunning, false);
  assert.equal(fleetService.isPolling(), false);

  releaseHostDiscovery();
  discoveryGatePromise = null;
  await pendingReopen;
  assert.equal(recoveryDispatches, 0);
  assert.equal(fleetService.isPolling(), false);

  // 3. Pending fleet open + immediate shutdown(): shutdown resolves immediately while discovery is still blocked,
  //    cleans up the worker, and prevents recovery dispatch or reactivation when discovery unwinds.
  armSlowDiscovery();
  const pendingBeforeShutdown = runtime.openInstance({
    instanceId: "shutdown-panel",
    input: { scope: "projects" },
    ctx: { sessionId: "close-race-host", agentId: null },
  });
  await hostDiscoveryStarted;
  await runtime.shutdown();
  assert.equal(workerRunning, false);
  assert.equal(fleetService.isPolling(), false);

  releaseHostDiscovery();
  discoveryGatePromise = null;
  await pendingBeforeShutdown;
  assert.equal(recoveryDispatches, 0);
  assert.equal(fleetService.isPolling(), false);
  assert.equal(workerRunning, false);
});

test("set_scope transitions do not restart polling after switching back to session, and operator-attention signals block auto/manual wakes", async (t) => {
  const nowMs = Date.parse("2026-11-11T17:00:00.000Z");
  let releaseSlowScope = null;
  let slowScopeStartedResolve = () => {};
  let slowScopeGate = null;
  let slowScopeStarted = null;
  const armSlowScope = () => {
    slowScopeGate = new Promise((r) => { releaseSlowScope = r; });
    slowScopeStarted = new Promise((r) => { slowScopeStartedResolve = r; });
  };

  let recoveryCalls = 0;
  const progressService = await createProgressService({
    sessionId: "scope-race-host",
    store: memoryStore(),
    readSources: async () => ({ plan: { exists: false, content: null }, rows: [], dependencies: [] }),
  });
  const watchdog = await createRecoveryWatchdog({
    store: memoryStore(),
    now: () => nowMs,
    graceMs: 60_000,
    isLeader: () => true,
    recoverSession: async () => { recoveryCalls += 1; },
  });
  await watchdog.setPolicy("all_active");

  const fleetService = createFleetService({
    hostSessionId: "scope-race-host",
    now: () => nowMs,
    watchdog,
    executeHostTool: async (name) => {
      if (slowScopeGate) {
        slowScopeStartedResolve();
        await slowScopeGate;
      }
      if (name === "list_sessions_and_chats") {
        return [
          { id: "board-attn", name: "Board operator wait", repository: "jongio/skills" },
          { id: "new-goal-active", name: "New goal supersedes prior merge wait", repository: "jongio/skills" },
          { id: "host-waiting", name: "Host waiting status", repository: "jongio/skills" },
          { id: "omitted-cold-tail", name: "Omitted cold tail", repository: "jongio/skills" },
        ];
      }
      if (name === "get_sessions_status") {
        // Coordinator-scoped: omits "omitted-cold-tail" while reporting "host-waiting" with activity="waiting" and no awaiting_input payload!
        return [
          { id: "board-attn", activity: "idle", mode: "autopilot", was_interrupted: true },
          { id: "new-goal-active", activity: "idle", mode: "autopilot", was_interrupted: true },
          { id: "host-waiting", activity: "waiting", mode: "autopilot", was_interrupted: true },
        ];
      }
      return [];
    },
    workerClient: {
      scan: async () => ({
        sessions: [
          {
            id: "board-attn",
            repository: "jongio/skills",
            todos: [{ id: "t1", title: "Merge PR", status: "in_progress" }],
            board: {
              activeGoalId: "g1",
              delivery: { phase: "awaiting_merge_approval", status: "waiting" },
              operatorReports: [{ id: "r1", goalId: "g1", taskId: "t1", requiresOperator: true, message: "Approve merge?" }],
            },
            tailState: {
              activity: "idle",
              lastError: { message: "Earlier transient hiccup", at: new Date(nowMs - 300_000).toISOString() },
            },
          },
          {
            id: "new-goal-active",
            repository: "jongio/skills",
            todos: [{ id: "g2-task", title: "Implement next goal", status: "in_progress" }],
            board: {
              activeGoalId: "g2",
              goals: [
                { id: "g1", taskIds: ["g1-task"], delivery: { phase: "awaiting_merge_approval", status: "waiting" } },
                { id: "g2", taskIds: ["g2-task"], delivery: { phase: "implementing", status: "running" } },
              ],
              // Stale top-level delivery from previous goal g1 must NOT block recovery on active goal g2!
              delivery: { phase: "awaiting_merge_approval", status: "waiting" },
              operatorReports: [{ id: "old-rep", goalId: "g1", taskId: "g1-task", requiresOperator: true, message: "Old goal prompt" }],
            },
            tailState: {
              activity: "idle",
              lastError: { message: "Stream dropped on g2", at: new Date(nowMs - 300_000).toISOString() },
            },
          },
          {
            id: "host-waiting",
            repository: "jongio/skills",
            todos: [{ id: "t2", title: "Confirm step", status: "in_progress" }],
            tailState: {
              activity: "idle",
              lastError: { message: "Earlier transient hiccup", at: new Date(nowMs - 300_000).toISOString() },
            },
          },
          {
            id: "omitted-cold-tail",
            repository: "jongio/skills",
            todos: [{ id: "t3", title: "Work", status: "in_progress" }],
            tailState: {
              activity: "idle",
              truncatedStart: true,
              lastError: { message: "Earlier transient hiccup", at: new Date(nowMs - 300_000).toISOString() },
            },
          },
        ],
        stats: {},
      }),
      stop: async () => {},
      isRunning: () => false,
    },
  });
  t.after(() => fleetService.shutdown());

  const canvasConfig = createProgressCanvas(progressService, "scope-race-host", { fleetService });
  const runtime = attachCanvasLifecycle(createCanvasRuntime(canvasConfig), canvasConfig);
  t.after(() => runtime.shutdown());

  // Open two primary panels in default "session" scope.
  const panelA = await runtime.openInstance({ instanceId: "scope-a", input: {}, ctx: { sessionId: "scope-race-host", agentId: null } });
  await runtime.openInstance({ instanceId: "scope-b", input: {}, ctx: { sessionId: "scope-race-host", agentId: null } });
  const actionUrl = new URL("/action", panelA.url);
  actionUrl.search = new URL(panelA.url).search;

  // Start set_scope("projects") (which iterates across scope-a & scope-b) and switch back to "session" while slow discovery is in flight!
  armSlowScope();
  const projectsReq = fetch(actionUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ actionName: "set_scope", input: { scope: "projects" } }),
  });
  await slowScopeStarted;
  const sessionReq = await fetch(actionUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ actionName: "set_scope", input: { scope: "session" } }),
  });
  assert.equal(sessionReq.status, 200);
  assert.equal(fleetService.isPolling(), false);

  releaseSlowScope();
  slowScopeGate = null;
  await projectsReq;
  // Stale projectsReq must NOT restart polling on the second panel or overwrite activeScope!
  assert.equal(fleetService.isPolling(), false);
  const stateUrl = new URL("/state", panelA.url);
  stateUrl.search = new URL(panelA.url).search;
  assert.equal((await (await fetch(stateUrl)).json()).activeScope, "session");

  // Switch cleanly to "inbox": the 3 awaiting/omitted sessions stay blocked, while "new-goal-active" (whose active goal g2 superseded stale g1 merge wait) recovers!
  const inboxReq = await fetch(actionUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ actionName: "set_scope", input: { scope: "inbox" } }),
  });
  assert.equal(inboxReq.status, 200);
  assert.equal(recoveryCalls, 1);
  assert.equal(fleetService.snapshot().sessions.find((s) => s.id === "new-goal-active")?.awaitingOperator, false);

  await assert.rejects(
    fleetService.triggerRecovery({ targetSessionId: "board-attn" }),
    /waiting on operator input or approval/i,
  );
  await assert.rejects(
    fleetService.triggerRecovery({ targetSessionId: "host-waiting" }),
    /waiting on operator input or approval/i,
  );
});

test("leader handover, viewer-close cancellation, cross-instance policy sync, RPC failure accounting, subagent auth exclusions, and untimestamped grace windows hold", async (t) => {
  let nowMs = Date.parse("2026-11-11T15:00:00.000Z");
  const sharedStore = memoryStore();
  const scopeKey = `handover-${process.pid}-${Date.now()}`;
  const recoveredByA = [];
  const recoveredByB = [];

  const makeBoard = (bucket) =>
    createFleetService({
      hostSessionId: "host",
      now: () => nowMs,
      acquireLeader: () => acquireFleetLeader(scopeKey),
      createWatchdog: ({ isLeader }) =>
        createRecoveryWatchdog({
          store: sharedStore,
          now: () => nowMs,
          graceMs: 60_000,
          baseBackoffMs: 10_000,
          maxRetries: 3,
          isLeader,
          recoverSession: async (action) => { bucket.push(action); },
        }),
      executeHostTool: async (name) => {
        if (name === "list_sessions_and_chats") {
          return [
            { id: "stalled-auto", name: "Auto Worker", repo_full_name: "jongio/skills" },
            { id: "subagent-401", name: "Subagent OAuth", repo_full_name: "jongio/skills" },
          ];
        }
        if (name === "get_sessions_status") {
          return [
            { id: "stalled-auto", activity: "idle", mode: "autopilot", was_interrupted: true, interruption_reason: "network stream reset" },
            { id: "subagent-401", activity: "idle", mode: "autopilot" },
          ];
        }
        return [];
      },
      workerClient: {
        scan: async () => ({
          sessions: [
            {
              id: "stalled-auto",
              repository: "jongio/skills",
              recencyMs: nowMs - 7_200_000, // 2 hours old workspace mtime MUST NOT bypass 60s grace window!
              todos: [{ id: "t1", title: "Work", status: "in_progress" }],
              tailState: { completedTurns: 1, activity: "idle" },
            },
            {
              id: "subagent-401",
              repository: "jongio/skills",
              todos: [{ id: "t2", title: "Auth work", status: "in_progress" }],
              board: {
                // board.agents omits error details (just like progress.mjs); mergeSubagentRecords must preserve tailState error!
                agents: [{ id: "sub-auth", name: "research", role: "subagent", state: "failed" }],
              },
              tailState: {
                activity: "idle",
                subagents: [{ id: "sub-auth", name: "research", state: "failed", error: "401 Unauthorized: OAuth token expired" }],
              },
            },
          ],
          stats: {},
        }),
        stop: async () => {},
        isRunning: () => false,
      },
    });

  const boardA = makeBoard(recoveredByA);
  const boardB = makeBoard(recoveredByB);
  t.after(async () => { await boardA.shutdown(); await boardB.shutdown(); });

  await boardA.setRecoveryPolicy("autopilot_only");
  await boardA.setViewerActive("panel-a", true);
  await boardB.setViewerActive("panel-b", true);

  // First observation has no error timestamp: must enter 60s grace wait despite 2h-old workspace recencyMs!
  assert.equal(recoveredByA.length, 0);
  assert.equal(recoveredByB.length, 0);
  // Failed subagent with 401 OAuth error is classified attention_only, never auto-woken.
  const snap1 = boardA.snapshot();
  assert.equal(snap1.sessions.find((s) => s.id === "subagent-401")?.recovery?.action, "attention_only");
  assert.equal(snap1.sessions.find((s) => s.id === "stalled-auto")?.recovery?.action, "grace_wait");

  // Advance past 60s grace window: Board A (leader) dispatches attempt 1; Board B does not double-dispatch.
  nowMs += 65_000;
  await boardA.refreshFleet();
  await boardB.refreshFleet();
  assert.equal(recoveredByA.length, 1);
  assert.equal(recoveredByB.length, 0);

  // Cross-instance policy sync: operator turns policy "off" on Board B; Board A honors "off" on next refresh without clobbering it!
  await boardB.setRecoveryPolicy("off");
  nowMs += 65_000;
  await boardA.refreshFleet();
  assert.equal(recoveredByA.length, 1);
  assert.equal(boardA.snapshot().recoveryPolicy, "off");

  // Re-enable on Board B, then close Board A's viewer -> Board A releases leadership and Board B takes over automatically!
  await boardB.setRecoveryPolicy("autopilot_only");
  await boardA.setViewerActive("panel-a", false);
  nowMs += 65_000;
  await boardB.refreshFleet();
  assert.equal(recoveredByB.length, 1);

  // Activity-only changes (completedTurns / statusRevision) without todo or headSha change do NOT reset attempts;
  // and rejected recovery RPCs still increment attempts up to maxRetries=3 without throwing out of refreshFleet!
  let failRpcCalls = 0;
  const flakyWatchdog = await createRecoveryWatchdog({
    store: memoryStore(),
    now: () => nowMs,
    graceMs: 60_000,
    baseBackoffMs: 1_000,
    maxRetries: 3,
    isLeader: () => true,
    recoverSession: async () => {
      failRpcCalls += 1;
      throw new Error("Transient IPC timeout");
    },
  });
  await flakyWatchdog.setPolicy("all_active");
  const failingCandidate = {
    id: "rpc-fail-1",
    surface: "desktop",
    mode: "interactive",
    activity: "idle",
    wasInterrupted: true,
    failedAtMs: nowMs - 120_000,
    incompleteLeafCount: 1,
    progressFingerprint: "todos:abc|head:-",
  };
  for (let i = 0; i < 4; i += 1) {
    nowMs += 30_000;
    await flakyWatchdog.evaluate([failingCandidate]);
  }
  assert.equal(failRpcCalls, 3);
  assert.equal(flakyWatchdog.snapshot().entries["rpc-fail-1"].circuitOpen, true);

  // Manual recovery rejects pending operator prompts and root-cancelled sessions.
  await assert.rejects(
    flakyWatchdog.triggerManual({ ...failingCandidate, awaitingInput: { requestId: "q1", question: "Confirm?" } }),
    /waiting on operator input/i,
  );
  await assert.rejects(
    flakyWatchdog.triggerManual({ ...failingCandidate, rootCancelled: true }),
    /cancelled by the operator/i,
  );

  // Failure reset persistence: after a healthy/busy observation clears firstObservedFailureMs, a new untimestamped failure enforces a fresh 60s grace window!
  let graceCalls = 0;
  const resetWatchdog = await createRecoveryWatchdog({
    store: memoryStore(),
    now: () => nowMs,
    graceMs: 60_000,
    isLeader: () => true,
    recoverSession: async () => { graceCalls += 1; },
  });
  await resetWatchdog.setPolicy("all_active");
  const untimestamped = {
    id: "grace-reset-1",
    surface: "desktop",
    mode: "autopilot",
    activity: "idle",
    wasInterrupted: true,
    failedAtMs: null,
    incompleteLeafCount: 1,
    progressFingerprint: "todos:same|head:same",
  };
  await resetWatchdog.evaluate([untimestamped]); // First observed at nowMs -> enters grace_wait
  assert.equal(graceCalls, 0);
  nowMs += 30_000;
  await resetWatchdog.evaluate([{ ...untimestamped, activity: "busy", wasInterrupted: false }]); // Healthy/busy clears failure
  nowMs += 40_000; // 70s after original failure, but NEW interruption starts now!
  const secondObs = await resetWatchdog.evaluate([untimestamped]);
  assert.equal(secondObs["grace-reset-1"].action, "grace_wait");
  assert.equal(graceCalls, 0);

  // Cancelled retry rollback during async persist must NOT be undone by mergeEntries on disk!
  let allowDispatch = true;
  let cancelPersistData = null;
  const cancelStore = {
    load: async (fb = null) => (cancelPersistData ? structuredClone(cancelPersistData) : fb),
    save: async (next) => {
      cancelPersistData = structuredClone(next);
      // Simulate the last fleet view closing while the pre-dispatch persist() is awaiting!
      if (next.entries?.["cancel-mid-persist"]?.pendingAttemptId) {
        allowDispatch = false;
      }
    },
  };
  let cancelledDispatches = 0;
  const cancelWatchdog = await createRecoveryWatchdog({
    store: cancelStore,
    now: () => nowMs,
    graceMs: 60_000,
    isLeader: () => true,
    recoverSession: async () => { cancelledDispatches += 1; },
  });
  await cancelWatchdog.setPolicy("all_active");
  allowDispatch = true;
  await cancelWatchdog.evaluate(
    [{
      id: "cancel-mid-persist",
      surface: "desktop",
      mode: "autopilot",
      activity: "idle",
      wasInterrupted: true,
      failedAtMs: nowMs - 120_000,
      incompleteLeafCount: 1,
      progressFingerprint: "todos:x|head:y",
    }],
    { canDispatch: () => allowDispatch },
  );
  assert.equal(cancelledDispatches, 0);
  assert.equal(cancelWatchdog.snapshot().entries["cancel-mid-persist"].attempts, 0);
  assert.equal(cancelPersistData.entries["cancel-mid-persist"].attempts, 0);

  // Reserved prototype keys (__proto__, constructor, prototype) cannot pollute Object.prototype even with recovery off!
  await cancelWatchdog.setPolicy("off");
  await cancelWatchdog.evaluate([
    { id: "__proto__", surface: "desktop", activity: "idle", wasInterrupted: true, incompleteLeafCount: 1, progressFingerprint: "p1" },
    { id: "constructor", surface: "desktop", activity: "idle", wasInterrupted: true, incompleteLeafCount: 1, progressFingerprint: "p2" },
  ]);
  assert.equal(({}).attempts, undefined);
  assert.equal(Object.hasOwn(cancelWatchdog.snapshot().entries, "__proto__"), false);
});

test("per-session recovery leases and store lock prevent duplicate wakes across standalone and Project boards while preserving disjoint Project retries", async () => {
  let nowMs = Date.parse("2026-11-12T12:00:00.000Z");
  let persisted = null;
  const sharedStore = {
    load: async (fb = null) => {
      await new Promise((r) => setTimeout(r, 5));
      return persisted ? structuredClone(persisted) : fb;
    },
    save: async (next) => {
      await new Promise((r) => setTimeout(r, 5));
      persisted = structuredClone(next);
    },
  };

  const heldLocks = new Set();
  const tryAcquire = async (key) => {
    if (heldLocks.has(key)) return null;
    heldLocks.add(key);
    return { close: async () => { heldLocks.delete(key); } };
  };

  const dispatched = [];
  const makeWatchdog = (label) =>
    createRecoveryWatchdog({
      store: sharedStore,
      now: () => nowMs,
      graceMs: 60_000,
      baseBackoffMs: 30_000,
      maxRetries: 3,
      isLeader: () => true,
      acquireSessionLease: (sessionId) => tryAcquire(`session:${sessionId}`),
      acquireStoreLock: () => tryAcquire("recovery-store"),
      storeLockRetryMs: 5,
      recoverSession: async (action) => {
        await new Promise((r) => setTimeout(r, 15));
        dispatched.push({ label, ...action });
      },
    });

  const standaloneWatchdog = await makeWatchdog("standalone");
  const projectAWatchdog = await makeWatchdog("project-a");
  const projectBWatchdog = await makeWatchdog("project-b");
  await standaloneWatchdog.setPolicy("autopilot_only");

  const sharedWorker = {
    id: "worker-a-1",
    surface: "desktop",
    mode: "autopilot",
    activity: "idle",
    wasInterrupted: true,
    interruptionReason: "stream reset",
    failedAtMs: nowMs - 120_000,
    incompleteLeafCount: 1,
    progressFingerprint: "fp:a1",
  };
  const projectBWorker = {
    ...sharedWorker,
    id: "worker-b-1",
    progressFingerprint: "fp:b1",
  };

  // Concurrent evaluation: standalone + Project A overlap on worker-a-1, while Project B concurrently recovers worker-b-1.
  await Promise.all([
    standaloneWatchdog.evaluate([sharedWorker]),
    projectAWatchdog.evaluate([sharedWorker]),
    projectBWatchdog.evaluate([projectBWorker]),
  ]);

  const aDispatches = dispatched.filter((d) => d.sessionId === "worker-a-1");
  const bDispatches = dispatched.filter((d) => d.sessionId === "worker-b-1");
  assert.equal(aDispatches.length, 1, "overlapping standalone and Project watchdogs must dispatch only one wake");
  assert.equal(bDispatches.length, 1, "disjoint Project B must still recover its own worker concurrently");
  assert.equal(persisted.entries["worker-a-1"].attempts, 1);
  assert.equal(persisted.entries["worker-b-1"].attempts, 1);
  assert.equal(persisted.history.filter((h) => h.sessionId === "worker-a-1").length, 1);
  assert.equal(persisted.history.filter((h) => h.sessionId === "worker-b-1").length, 1);

  // Sequential evaluation within backoff window by the other board must also respect the persisted attempt without double-waking.
  nowMs += 5_000;
  await standaloneWatchdog.evaluate([sharedWorker]);
  await projectAWatchdog.evaluate([sharedWorker]);
  assert.equal(dispatched.filter((d) => d.sessionId === "worker-a-1").length, 1);
  assert.equal(persisted.entries["worker-a-1"].attempts, 1);

  // Stale or truncated snapshots from another board must NEVER reset shared retry counts or reopen the circuit breaker!
  const freshAt = new Date(nowMs).toISOString();
  const staleAt = new Date(nowMs - 60_000).toISOString();
  const freshWorker = { ...sharedWorker, progressFingerprint: "fp:a2-fresh", progressUpdatedAt: freshAt };
  const staleWorker = { ...sharedWorker, progressFingerprint: "fp:a1-stale", progressUpdatedAt: staleAt };
  const busyWorker = {
    ...sharedWorker,
    progressFingerprint: "fp:a3-busy-sqlite",
    progressUpdatedAt: new Date(nowMs + 500_000).toISOString(),
    taskProgress: { done: 0, total: 0, percent: 0, truncated: true },
  };

  // Trip the 3-strike circuit breaker on freshWorker.
  for (let i = 0; i < 4; i += 1) {
    nowMs += 180_000;
    await projectAWatchdog.evaluate([freshWorker]);
  }
  assert.equal(persisted.entries["worker-a-1"].circuitOpen, true);
  const dispatchesAtBreaker = dispatched.filter((d) => d.sessionId === "worker-a-1").length;

  // Alternating stale snapshot and busy-SQLite truncated snapshot from standalone board must NOT reset attempts or wake!
  nowMs += 180_000;
  await standaloneWatchdog.evaluate([staleWorker]);
  await standaloneWatchdog.evaluate([busyWorker]);
  await projectAWatchdog.evaluate([freshWorker]);
  await standaloneWatchdog.evaluate([staleWorker]);
  assert.equal(dispatched.filter((d) => d.sessionId === "worker-a-1").length, dispatchesAtBreaker);
  assert.equal(persisted.entries["worker-a-1"].circuitOpen, true);
  assert.equal(persisted.entries["worker-a-1"].attempts, 3);

  // Verifiably newer non-truncated progress DOES reset the circuit breaker and allow recovery.
  nowMs += 180_000;
  const newerWorker = {
    ...sharedWorker,
    failedAtMs: nowMs - 120_000,
    progressFingerprint: "fp:a4-verified-new",
    progressUpdatedAt: new Date(nowMs).toISOString(),
    taskProgress: { done: 1, total: 2, percent: 50, truncated: false },
  };
  await projectAWatchdog.evaluate([newerWorker]);
  assert.equal(dispatched.filter((d) => d.sessionId === "worker-a-1").length, dispatchesAtBreaker + 1);
  assert.equal(persisted.entries["worker-a-1"].circuitOpen, false);
  assert.equal(persisted.entries["worker-a-1"].attempts, 1);
});




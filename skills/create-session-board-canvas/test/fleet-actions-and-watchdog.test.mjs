import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { workspaceStore } from "../runtime/canvas-kit/storage.mjs";
import { createInbox, threadTag } from "../runtime/inbox.mjs";
import { createCanvasRuntime } from "../runtime/canvas-kit/server.mjs";
import { attachCanvasLifecycle, createProgressCanvas } from "../runtime/canvas.mjs";
import { createFleetService } from "../runtime/fleet-service.mjs";
import { createProgressService } from "../runtime/progress.mjs";
import { createRecoveryWatchdog } from "../runtime/watchdog.mjs";

function memoryStore(initial = null) {
  let state = initial;
  return {
    load: async (fallback = null) => (state ? structuredClone(state) : fallback),
    save: async (next) => { state = structuredClone(next); },
  };
}

test("unreadable Inbox history leaves live sessions visible and prompts read-only until recovery", async (t) => {
  let broken = true;
  const service = createFleetService({
    hostSessionId: "root",
    workerClient: { scan: async () => ({ sessions: [{ id: "root", board: { operatorReports: [{
      id: "notice", at: new Date(1000).toISOString(), requiresOperator: true,
      decisions: [{ id: "format", title: "Guide format", bullets: ["Choose one"], choices: ["Short"] }],
    }] } }] }), readSavedInbox: async () => ({ incomplete: false, sources: [{ sessionId: "root", items: [
      { id: "saved", title: "Choose size", version: "v1", status: "Waiting", at: new Date(1000).toISOString() },
    ] }] }) },
    inboxStore: { ...memoryStore(), load: async () => {
      if (broken) throw new SyntaxError("Invalid JSON");
      return [];
    } },
    executeHostTool: async (name) => {
      if (name === "list_sessions_and_chats") return [{ id: "root", session_type: "agent" }];
      if (name === "get_sessions_status") return [{ id: "root", activity: "waiting",
        awaiting_input: { request_id: "q", question: "Continue?" } }];
      return [];
    },
  });
  t.after(() => service.shutdown());
  const degraded = await service.refreshFleet();
  assert.equal(degraded.inboxIncomplete, true);
  assert.equal(degraded.sessions[0].id, "root");
  assert.equal(degraded.sharedInbox[0].canAnswerInline, false);
  assert.equal(degraded.sharedAttention, 3);
  const saved = degraded.sharedInbox.find((item) => item.title === "Choose size");
  assert.equal(saved.canReply, false);
  assert.equal(saved.canVerify, false);
  const decision = degraded.sharedInbox.find((item) => item.title === "Guide format");
  assert.equal(decision.deepLink, "ghapp://sessions/root");
  assert.ok(!decision.canReply);
  assert.equal((await service.respondPlan({ targetSessionId: "root", requestId: "p", approved: true })).requiresDeepLink, true);
  broken = false;
  const recovered = await service.refreshFleet();
  assert.equal(recovered.inboxIncomplete, false);
  assert.equal(recovered.sharedInbox[0].canAnswerInline, true);
});

test("independent dashboards retain concurrent replies and surface recurring attention", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "sample-inbox-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const dashboard = () => createInbox(workspaceStore(dir, "inbox.json"), Date.now);
  const exited = spawnSync(process.execPath, ["-e", ""]);
  assert.equal(exited.status, 0);
  const lock = join(dir, "inbox.json.lock");
  await mkdir(lock);
  await writeFile(join(lock, `inbox.json.lock.${exited.pid}-sample`), "");
  const item = { id: "attn:worker", sessionId: "worker", projectId: "root", kind: "operator_attention", message: "Review" };
  await Promise.all([dashboard().reply(item, "First"), dashboard().reply(item, "Second")]);
  const owners = new Map([["worker", { projectId: "root", replies: [] }]]);
  const [current] = await dashboard().project([{ ...item, message: "Review again" }], owners);
  assert.equal(current.stage, "waiting");
  assert.equal(current.message, "Review again");
  assert.deepEqual(current.conversation.map((entry) => entry.text).sort(), ["First", "Second"]);
});

test("delayed confirmations preserve chronology and cannot verify a newer reply with older evidence", async () => {
  const store = memoryStore();
  const dashboard = createInbox(store, Date.now);
  const item = { id: "ask:worker:one", sessionId: "worker", projectId: "root" };
  await dashboard.reply(item, "Second", 2000);
  await dashboard.reply(item, "First", 1000);
  const replies = [{ at: new Date(1500).toISOString(), text: "First result" }];
  const owners = new Map([["worker", { projectId: "root", complete: true, replies }]]);
  const [thread] = await dashboard.project([], owners);
  assert.equal(thread.stage, "working");
  assert.deepEqual(thread.conversation.map((m) => m.text), ["First", "First result", "Second"]);
  replies.push({ at: new Date(2500).toISOString(), text: "Second result" });
  const [reviewed] = await dashboard.project([], owners);
  assert.equal(reviewed.stage, "verify");
  await createInbox(store, Date.now).reply(item, "One more thing", 2500);
  await assert.rejects(dashboard.clear(reviewed), /Conversation changed/);
  assert.equal((await dashboard.project([], owners))[0].conversation.at(-1).text, "One more thing");
});

test("childless projects retain fast replies across worker changes and expose external recovery by link", async (t) => {
  let child = false;
  let now = 1000;
  const replies = [];
  const service = createFleetService({
    hostSessionId: "home", now: () => now, watchdog: await createRecoveryWatchdog(),
    executeHostTool: async (name) => {
      if (name === "list_sessions_and_chats") return [
        { id: "home" }, { id: "remote", project_id: "repo" },
        ...(child ? [{ id: "worker", parent_session_id: "remote" }] : []),
      ];
      if (name === "get_sessions_status") return [
        { id: "home", session_type: "agent" },
        { id: "remote", session_type: "agent", activity: replies.length ? "idle" : "waiting",
          awaiting_input: replies.length ? null : { request_id: "ask", question: "Proceed?" } },
        { id: "worker", activity: "idle", was_interrupted: true },
      ];
      if (name === "answer_session_input") {
        replies.push({ text: "Done", at: new Date(++now).toISOString() });
        now++;
        return { ok: true };
      }
      return [];
    },
    workerClient: { scan: async () => ({ sessions: [
      { id: "remote", tailState: { activity: "idle", replies } },
      { id: "worker", todos: [{ id: "task", status: "pending" }] },
    ] }) },
  });
  t.after(() => service.shutdown());
  const initial = await service.refreshFleet();
  assert.equal(initial.sharedAttention, 1);
  assert.deepEqual(initial.inbox, []);
  await service.answerInput({ targetSessionId: "remote", requestId: "ask", answer: "Yes" });
  child = true;
  const { sharedInbox } = await service.refreshFleet();
  assert.equal(sharedInbox.find((item) => item.sessionId === "remote").stage, "verify");
  const recovery = sharedInbox.find((item) => item.sessionId === "worker");
  assert.equal(recovery.canWakeInline, false);
  assert.ok(recovery.deepLink);
  child = false;
  assert.equal((await service.refreshFleet()).sharedInbox[0].stage, "verify");
});

test("local-only sessions count each pending prompt and suppress exited CLI prompts", async (t) => {
  const awaitingInputs = ["one", "two"].map((requestId) => ({ requestId, question: requestId }));
  const tailState = { awaitingInput: awaitingInputs[0], awaitingInputs };
  const service = createFleetService({
    workerClient: { scan: async () => ({ sessions: [
      { id: "active", tailState }, { id: "exited", tailState, lockState: { hasLockFile: true, alive: false } },
    ] }) },
  });
  t.after(() => service.shutdown());
  const state = await service.refreshFleet();
  assert.equal(state.sharedAttention, 2);
  assert.deepEqual(state.inbox.map((i) => [i.sessionId, i.requestId, i.canAnswerInline]), [
    ["active", "one", false], ["active", "two", false],
  ]);
});

test("one owner's two Inbox threads isolate follow-ups, verification and clearing across tail replay", async (t) => {
  const awaiting_inputs = ["A", "B"].map((id) => ({ request_id: id, question: `Question ${id}` }));
  const replies = [];
  const messages = [];
  let time = 1000;
  const service = createFleetService({
    hostSessionId: "root", now: () => ++time, inboxStore: memoryStore(),
    executeHostTool: async (name, args) => {
      if (name === "list_sessions_and_chats") return [{ id: "root" }, { id: "owner", parent_session_id: "root" }];
      if (name === "get_sessions_status") return [{ id: "owner", activity: "idle", awaiting_inputs }];
      if (name === "answer_session_input") awaiting_inputs.splice(awaiting_inputs.findIndex((q) => q.request_id === args.request_id), 1);
      if (name === "send_session_message") messages.push(args);
      return { ok: true };
    },
    workerClient: { scan: async () => ({ sessions: [{ id: "owner", tailState: { activity: "idle", replies } }] }) },
  });
  t.after(() => service.shutdown());
  const refresh = async () => (await service.refreshFleet()).inbox;
  const [a, b] = await refresh();
  const target = (item) => ({ itemId: item.id, projectId: item.projectId });
  const result = (text, requestId) => replies.push({ text, requestId, at: new Date(++time).toISOString() });
  for (const item of [a, b]) {
    await service.answerInput({ targetSessionId: item.sessionId, requestId: item.requestId, answer: `Answer ${item.requestId}` });
  }
  await service.inboxAction({ ...target(b), operation: "reply", message: "Check this one." });
  assert.equal(messages.length, 1);
  assert.equal(messages[0].session_id, "owner");
  assert.match(messages[0].message, /Question B[\s\S]*Check this one\./);
  assert.doesNotMatch(messages[0].message, /Question A/);
  const [tag] = messages[0].message.match(/\[inbox:[a-f0-9]+\]/);
  await service.inboxAction({ ...target(b), operation: "reply", message: "Check again." });
  const [currentTag] = messages[1].message.match(/\[inbox:[a-f0-9]+\]/);
  assert.notEqual(currentTag, tag);
  result(`${tag}\nDelayed result`);
  result("Previous answer", "B");
  result("Ambiguous result");
  result(`${tag}\nConflicting metadata`, "A");
  assert.deepEqual((await refresh()).map((i) => i.stage), ["working", "working"]);
  result(`${currentTag}\nB result`);
  const [pending, ready] = await refresh();
  assert.deepEqual(pending.conversation.map((m) => m.text), ["Answer A"]);
  assert.deepEqual(ready.conversation.map((m) => m.text), ["Answer B", "Check this one.", "Check again.", "B result"]);
  assert.equal(pending.stage, "working");
  assert.equal(ready.stage, "verify");
  await assert.rejects(service.inboxAction({ ...target(a), operation: "verify", conversationId: ready.conversationId }), /no result/);
  await service.inboxAction({ ...target(b), operation: "verify", conversationId: ready.conversationId });
  result("Late unscoped response");
  const remaining = await refresh();
  assert.deepEqual(remaining.map((i) => [i.id, i.stage, i.conversation.length]), [[a.id, "working", 1]]);
  result("A result", "A");
  const [verified] = await refresh();
  assert.equal(verified.stage, "verify");
  assert.deepEqual(verified.conversation.map((m) => m.text), ["Answer A", "A result"]);
  await service.inboxAction({ ...target(a), operation: "verify", conversationId: verified.conversationId });
  assert.deepEqual(await refresh(), []);
});

test("an old verification cannot reopen a newer follow-up", async (t) => {
  const store = memoryStore();
  const item = { id: "ask:worker:one", sessionId: "worker", projectId: "root" };
  const writer = createInbox(store, Date.now);
  await writer.reply(item, "First", 1000);
  const service = createFleetService({
    hostSessionId: "root", inboxStore: store,
    executeHostTool: async (name) => {
      if (name === "list_sessions_and_chats") return [{ id: "root" }, { id: "worker", parent_session_id: "root" }];
      if (name === "get_sessions_status") return [{ id: "root", activity: "idle" }, { id: "worker", activity: "idle" }];
      return [];
    },
    workerClient: { scan: async () => ({ sessions: [{ id: "worker", tailState: {
      activity: "idle", replies: [{ at: new Date(2000).toISOString(), text: "First result" }],
    } }] }) },
  });
  t.after(() => service.shutdown());
  const [reviewed] = (await service.refreshFleet()).sharedInbox;
  assert.equal(reviewed.stage, "verify");
  await writer.reply(item, "Follow-up", 3000);
  await assert.rejects(writer.reply(reviewed, "Reopen", 4000, "manual"), /Conversation changed/);
  await assert.rejects(service.inboxAction({
    itemId: item.id, projectId: item.projectId, operation: "verify", conversationId: reviewed.conversationId,
  }), /Status changed/);
  const [current] = (await service.refreshFleet()).sharedInbox;
  assert.equal(current.stage, "working");
  assert.equal(current.conversation.at(-1).text, "Follow-up");
  await assert.rejects(service.inboxAction({
    itemId: item.id, projectId: item.projectId, operation: "reopen", conversationId: reviewed.conversationId,
  }), /no result/);
});

test("a later waiting request reappears even when its saved version is unchanged", async () => {
  const inbox = createInbox(memoryStore(), Date.now);
  const source = { id: "guide", version: "one", title: "Guide", status: "Closed", at: new Date(1000).toISOString() };
  const owners = new Map([["owner", { projectId: "root", replies: [], complete: true }]]);
  const read = () => inbox.project([], owners, [{ sessionId: "owner", items: [source] }]);
  const [closed] = await read();
  await inbox.savedAction(closed, "verify");
  assert.deepEqual(await read(), []);
  source.status = "Waiting";
  source.at = new Date(2000).toISOString();
  assert.equal((await read())[0]?.stage, "waiting");
});

test("a repeated saved answer counts once per distinct response time", async () => {
  const inbox = createInbox(memoryStore(), Date.now);
  const source = { id: "format", title: "Keep format?", status: "Sent", version: "one",
    at: new Date(1000).toISOString(), answer: "Yes", answeredAt: new Date(3000).toISOString(),
    messages: [{ by: "You", body: "Yes", at: new Date(2000).toISOString() }] };
  const owners = new Map([["owner", { projectId: "root", replies: [] }]]);
  const read = async () => (await inbox.project([], owners, [{ sessionId: "owner", items: [source] }]))[0]
    .conversation.map((entry) => Date.parse(entry.at));
  assert.deepEqual(await read(), [2000, 3000]);
  source.messages.push({ by: "You", body: "Yes", at: source.answeredAt });
  assert.deepEqual(await read(), [2000, 3000]);
});

test("an accepted reply survives a failed save and concurrent refresh without a second delivery", async (t) => {
  const store = memoryStore();
  let sends = 0;
  let fail = true;
  const service = createFleetService({
    hostSessionId: "root",
    inboxStore: { ...store, save: async (rows) => {
      if (fail && rows[0]?.replies.length) throw new Error("Disk busy");
      await store.save(rows);
    } },
    executeHostTool: async (name) => name === "list_sessions_and_chats" || name === "get_sessions_status"
      ? [{ id: "root", session_type: "agent", activity: "idle" }] : [],
    askHostAgent: async () => { sends++; return "confirmed-id"; },
    workerClient: { scan: async () => ({ sessions: [] }), readSavedInbox: async () => ({
      sources: [{ sessionId: "root", items: [
        { id: "choice", version: "one", title: "Choose", at: new Date(1000).toISOString(), status: "Waiting" },
      ] }],
    }) },
  });
  t.after(() => service.shutdown());
  const [item] = (await service.refreshFleet()).sharedInbox;
  const send = () => service.inboxAction({ itemId: item.id, projectId: item.projectId,
    conversationId: item.conversationId, operation: "reply", message: "Blue" });
  await assert.rejects(send(), /Delivery confirmed/);
  const generation = (await store.load())[0].pending.generation;
  fail = false;
  await assert.rejects(send(), /changed/);
  assert.equal(sends, 1);
  const [saved] = await store.load();
  assert.equal(saved.generation, generation);
  assert.equal(saved.pending, undefined);
  assert.deepEqual(saved.replies.map((r) => r.text), ["Blue"]);
});

test("native questions, plans and follow-ups retry only persistence after host acceptance", async () => {
  for (const kind of ["ask_user", "pending_plan", "follow-up"]) {
    const store = memoryStore();
    const owner = { projectId: "project", complete: true, replies: [] };
    const owners = new Map([["owner", owner]]);
    const item = { id: kind, kind, sessionId: "owner", projectId: "project", conversation: [] };
    let sends = 0;
    let fail = false;
    const inbox = createInbox({ ...store, save: async (rows) => {
      if (fail) throw new Error("Save interrupted");
      await store.save(rows);
    } }, () => 2000);
    if (kind === "follow-up") {
      await inbox.reply(item, "First", 1000);
      owner.replies.push({ at: new Date(1500).toISOString(), text: "First result" });
      Object.assign(item, (await inbox.project([], owners))[0], { generation: "new" });
    }
    await assert.rejects(inbox.deliver(item, "Confirmed", async () => {
      sends++;
      fail = true;
    }), /Delivery confirmed/);
    const other = createInbox(store, Date.now);
    const [pending] = await other.project([], owners);
    assert.notEqual(pending.stage, "verify");
    await assert.rejects(other.clear(pending), /changed/);
    fail = false;
    const [restored] = await inbox.project([], owners);
    assert.equal(restored.conversation.at(-1).text, "Confirmed");
    assert.equal(restored.stage, "working");
    assert.equal(sends, 1);
  }
});

test("a lost transport receipt waits for matching owner evidence without a resend", async () => {
  const store = memoryStore();
  const item = { id: "ask:owner:first", requestId: "first", sessionId: "owner", projectId: "project", kind: "ask_user" };
  const owner = { projectId: "project", complete: true, canReply: true, replies: [] };
  const owners = new Map([["owner", owner]]);
  const inbox = createInbox(store, () => 1000);
  let sends = 0;
  const send = () => inbox.deliver(item, "Blue", async () => { sends++; throw new Error("Connection lost"); });
  await assert.rejects(send(), /Delivery unconfirmed/);
  await assert.rejects(send(), /in progress/);
  assert.equal(sends, 1);
  const reopened = createInbox(store, Date.now);
  owner.replies.push({ at: new Date(2000).toISOString(), text: "Unrelated" });
  const [waiting] = await reopened.project([], owners);
  assert.equal(waiting.stage, "waiting");
  assert.equal(waiting.canReply, false);
  assert.match(waiting.conversation.at(-1).text, /Blue/);
  owner.replies.push({ at: new Date(3000).toISOString(), text: "Applied", requestId: "first" });
  const [ready] = await reopened.project([], owners);
  assert.equal(ready.stage, "verify");
  assert.equal(ready.conversation[0].text, "Blue");
});

test("an inaccessible sender keeps its reservation without blocking Inbox refresh", async (t) => {
  const store = memoryStore();
  const inbox = createInbox(store, Date.now);
  const owners = new Map([["owner", { projectId: "project", replies: [], canReply: true }]]);
  const [decision] = await inbox.project([], owners, [{ sessionId: "owner", operator: true, items: [
    { id: "choice", title: "Pick a guide", status: "Waiting", at: new Date(1000).toISOString(), version: "one" },
  ] }]);
  await inbox.savedAction({ ...decision, generation: "attempt" }, "reserve", "Short", 1000);
  t.mock.method(process, "kill", () => { throw Object.assign(new Error("Access denied"), { code: "EPERM" }); });
  const [item] = await inbox.project([], owners);
  assert.equal(item.canReply, false);
  assert.equal((await store.load())[0].pending.uncertain, true);
});

test("an interrupted reservation recovers after the operator report has disappeared", async () => {
  const exited = spawnSync(process.execPath, ["-e", ""]);
  assert.equal(exited.status, 0);
  const store = memoryStore();
  const inbox = createInbox(store, Date.now);
  const owners = new Map([["owner", { projectId: "project", replies: [] }]]);
  const [decision] = await inbox.project([], owners, [{ sessionId: "owner", operator: true, items: [
    { id: "choice", title: "Pick a guide", status: "Waiting", at: new Date(1000).toISOString(), version: "one" },
  ] }]);
  await inbox.savedAction({ ...decision, generation: "attempt" }, "reserve", "Short", 1000);
  const rows = await store.load();
  rows[0].pending.pid = exited.pid;
  await store.save(rows);
  const [item] = await inbox.project([], owners);
  assert.equal(item.title, "Pick a guide");
  assert.equal(item.stage, "waiting");
  assert.match(item.conversation.at(-1).text, /interrupted/);
  assert.equal(item.canReply, false);
  assert.equal((await store.load())[0].pending.uncertain, true);
  owners.get("owner").replies.push({ at: new Date(2000).toISOString(), text: `${threadTag({ ...decision, generation: "attempt" })}\nDone` });
  assert.equal((await inbox.project([], owners))[0].conversation.at(-1).text, "Done");
  assert.equal((await store.load())[0].pending, undefined);
});

test("saved replies merge across panels, survive metadata edits and require a scoped newer result", async () => {
  const store = memoryStore();
  const first = createInbox(store, () => 2000);
  const second = createInbox(store, () => 3000);
  const source = { id: "style", title: "Choose style", status: "Closed", version: "one", at: new Date(1000).toISOString() };
  const replies = [];
  const owner = { projectId: "root", complete: true, replies };
  const project = (inbox) => inbox.project([], new Map([["owner", owner]]), [{ sessionId: "owner", items: [source] }]);
  const [card] = await project(first);
  const [other] = await project(second);
  card.generation = "first";
  other.generation = "second";
  await first.savedAction(card, "reserve");
  await assert.rejects(second.savedAction(other, "verify"), /changed/);
  assert.equal((await project(second))[0].canVerify, false);
  await first.savedAction(card, "reply", "Try large");
  await second.savedAction(other, "reply", "Try small");
  await assert.rejects(second.savedAction(other, "verify"), /changed/);
  source.messages = [{ by: "You", body: "Try small", at: new Date(1500).toISOString() },
    { by: "You", body: "Try large", at: new Date(2000).toISOString() }];
  source.steps = ["Check the sample"];
  source.version = "two";
  replies.push({ at: new Date(3500).toISOString(), text: `${threadTag(card)}\nEarlier result` },
    { at: new Date(4000).toISOString(), text: "Unrelated response" });
  const [pending] = await project(first);
  assert.equal(pending.stage, "working");
  assert.deepEqual(pending.conversation.map((m) => m.text), ["Try small", "Try large", "Try small"]);
  assert.deepEqual(await first.project([], new Map([["owner", owner]]), []), []);
  assert.deepEqual((await project(first))[0].conversation, pending.conversation);
  replies.push({ at: new Date(5000).toISOString(), text: `${threadTag(other)}\nResult ready` });
  owner.complete = false;
  assert.equal((await project(first))[0].stage, "working");
  owner.complete = true;
  const [ready] = await project(second);
  assert.equal(ready.stage, "verify");
  assert.equal(ready.conversation.at(-1).text, "Result ready");
  await second.savedAction(ready, "reopen", "Needs work", 6000);
  source.steps = ["Updated step"];
  assert.equal((await project(first))[0].stage, "waiting");
});

test("truncated lists allow only a fresh matching self report and confirmed current-session delivery", async (t) => {
  const decisions = [{ id: "format", title: "Choose format", bullets: ["Pick one"], choices: ["Short", "Long"] }];
  const report = { id: "update", sequence: 1, at: new Date().toISOString(), actorId: "primary", goalId: null,
    message: "Decision", requiresOperator: true, decisions };
  const sent = [];
  let current = "self";
  let receipt = { ok: false, message: "Owner refused" };
  const fleet = createFleetService({
    hostSessionId: "self",
    executeHostTool: async (name, args) => {
      if (name === "get_session") {
        assert.deepEqual(args, { project_session_id: "self" });
        return { resultType: "success", textResultForLlm: JSON.stringify({ id: current, activity: { status: "busy" } }) };
      }
      return { resultType: "success", textResultForLlm: '{"sessions":[{"id":"self"}, [output truncated]' };
    },
    askHostAgent: async (message) => { sent.push(message); return receipt; },
    workerClient: { scan: async () => ({ sessions: [{ id: "self", name: "Sample", board: { operatorReports: [report] } }] }) },
  });
  t.after(() => fleet.shutdown());
  const [item] = (await fleet.refreshFleet()).sharedInbox;
  const target = { itemId: item.id, projectId: item.projectId, conversationId: item.conversationId };
  const reply = () => fleet.inboxAction({ ...target, operation: "reply", message: "Short" });
  assert.ok(item.verifiedAt);
  assert.equal((await fleet.inboxAction({ ...target, operation: "check" })).status, "Input requested");
  await assert.rejects(reply(), /Owner refused/);
  assert.equal(fleet.snapshot().sharedInbox[0].stage, "waiting");
  receipt = "sample-message-id";
  await Promise.all([reply(), assert.rejects(reply(), /in progress/)]);
  assert.equal(sent.length, 2);
  assert.equal(fleet.snapshot().sharedInbox[0].stage, "working");
  await assert.rejects(reply(), /changed/);
  current = "wrong";
  await assert.rejects(reply(), /changed|owner|available/i);
  assert.equal(sent.length, 2);
});

test("mixed questions and elicitations stay independently actionable in either order", async (t) => {
  const inputs = [{ request_id: "q", question: "Which guide?" }, { request_id: "e", kind: "elicitation", message: "Sign in" }];
  for (const awaiting_inputs of [inputs, [...inputs].reverse()]) {
    const calls = [];
    const service = createFleetService({
      hostSessionId: "home",
      executeHostTool: async (name, args) => {
        if (name === "list_sessions_and_chats") return [{ id: "worker" }];
        if (name === "get_sessions_status") return [{ id: "worker", awaiting_inputs }];
        if (name === "answer_session_input") calls.push(args.request_id);
        return { ok: true };
      },
    });
    t.after(() => service.shutdown());
    const { inbox } = await service.refreshFleet();
    assert.deepEqual(inbox.map((item) => item.kind), ["ask_user", "elicitation"]);
    assert.equal(inbox[1].message, "Sign in");
    await assert.rejects(service.answerInput({ targetSessionId: "worker", requestId: "e", answer: "Yes" }), /elicitations/);
    await service.answerInput({ targetSessionId: "worker", requestId: "q", answer: "Guide" });
    assert.deepEqual(calls, ["q"]);
  }
});

test("Inbox persists confirmed replies, refuses stale owners and reopens when completion no longer holds", async (t) => {
  const inboxStore = memoryStore();
  let time = Date.parse("2026-01-01T10:00:00Z");
  let activity = "waiting";
  let rejected = { ok: false, message: "Delivery refused" };
  let offline = false;
  let statusOverride;
  let eventsUnavailable = false;
  const subagents = [];
  const liveServer = { status: "idle" };
  const replies = [];
  const calls = [];
  const open = () => {
    const service = createFleetService({
      hostSessionId: "root", inboxStore, now: () => time,
      executeHostTool: async (name, args) => {
        if (name === "list_sessions_and_chats") return [{ id: "root" }, { id: "worker", parent_session_id: "root" }];
        if (name === "get_sessions_status" && offline) throw new Error("Status unavailable");
        if (name === "get_sessions_status" && statusOverride !== undefined) return statusOverride;
        if (name === "get_sessions_status") return [{
          id: "worker", activity,
          awaiting_inputs: activity === "waiting" ? [
            { request_id: "one", question: "Pick a size", choices: ["Small"] },
            { request_id: "two", question: "Pick a color", choices: ["Blue"] },
          ] : [],
        }];
        if (name === "answer_session_input") {
          calls.push(args);
          if (rejected) return rejected;
          activity = "idle";
          return { ok: true };
        }
        if (name === "send_session_message") calls.push(args);
        return [];
      },
      workerClient: { scan: async () => ({ sessions: [{ id: "worker", liveServer, eventsUnavailable, tailState: { activity, replies, subagents } }] }) },
    });
    t.after(() => service.shutdown());
    return service;
  };
  const first = open();
  assert.equal((await first.refreshFleet()).sharedAttention, 2);
  const answer = { targetSessionId: "worker", requestId: "two", answer: "Blue" };
  await assert.rejects(first.answerInput(answer), /Delivery refused/);
  rejected = { status: "stale" };
  await assert.rejects(first.answerInput(answer), /did not confirm/);
  assert.deepEqual(await inboxStore.load(), []);
  rejected = null;
  await first.answerInput(answer);
  const next = open();
  const state = await next.refreshFleet();
  assert.equal(state.sharedAttention, 0);
  assert.equal(state.inbox[0].stage, "working", "idle alone is insufficient");
  assert.equal(state.inbox[0].conversation[0].text, "Blue");
  const itemId = state.inbox[0].id;
  await assert.rejects(next.inboxAction({ itemId, projectId: "other", operation: "reply", message: "Hello" }), /no longer available/);
  assert.equal(calls.length, 3);
  const evidenceAt = new Date(++time).toISOString();
  replies.push({ at: evidenceAt, text: "Color applied." });
  subagents.push({ id: "helper", state: "working" });
  assert.equal((await next.refreshFleet()).inbox[0].stage, "working");
  subagents[0].state = "completed";
  for (const status of ["working", "busy"]) {
    liveServer.status = status;
    assert.equal((await next.refreshFleet()).inbox[0].stage, "working");
  }
  liveServer.status = "idle";
  const [reviewed] = (await next.refreshFleet()).inbox;
  assert.equal(reviewed.stage, "verify");
  for (statusOverride of [null, {}, { ok: false, error: "Status unavailable", sessions: [] }]) {
    assert.equal((await next.refreshFleet()).inbox[0].stage, "working");
  }
  statusOverride = undefined;
  eventsUnavailable = true;
  assert.equal((await next.refreshFleet()).inbox[0].stage, "working");
  eventsUnavailable = false;
  replies.push({ at: evidenceAt, text: "Additional detail." });
  const verify = { itemId, projectId: "root", operation: "verify" };
  await assert.rejects(next.inboxAction({ ...verify, conversationId: reviewed.conversationId }), /Status changed/);
  const [updated] = next.snapshot().inbox;
  assert.equal(updated.conversation.at(-1).text, "Additional detail.");
  offline = true;
  time++;
  await assert.rejects(next.inboxAction({ ...verify, conversationId: updated.conversationId }), /Status changed/);
  assert.equal(next.snapshot().inbox[0].stage, "waiting");
  assert.equal(next.snapshot().sharedAttention, 1);
  offline = false;
  assert.equal((await next.refreshFleet()).inbox[0].stage, "waiting", "stale evidence cannot undo a failed check");
  replies.push({ at: new Date(++time).toISOString(), text: "Rechecked after recovery." });
  const [recovered] = (await next.refreshFleet()).inbox;
  assert.equal(recovered.stage, "verify");
  assert.equal(recovered.conversation.at(-1).text, "Rechecked after recovery.");
  activity = "busy";
  await assert.rejects(next.inboxAction({ ...verify, conversationId: recovered.conversationId }), /Status changed/);
  activity = "idle";
  replies.push({ at: new Date(++time).toISOString(), text: "New information." });
  const [reopened] = (await next.refreshFleet()).inbox;
  assert.equal(reopened.stage, "waiting");
  assert.equal(reopened.conversation.at(-1).text, "New information.");
});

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

test("recovery watchdog stays observational during evaluate and enforces manual recovery guards", async () => {
  const currentMs = Date.parse("2026-11-11T12:00:00.000Z");
  const dispatched = [];
  let releaseManual = () => {};
  const manualStarted = new Promise((resolve) => {
    const orig = releaseManual;
    void orig;
  });
  void manualStarted;

  let blockManual = false;
  let manualGate = null;
  let manualEntered = () => {};
  const manualEnteredPromise = new Promise((r) => { manualEntered = r; });

  const watchdog = await createRecoveryWatchdog({
    store: memoryStore(),
    now: () => currentMs,
    graceMs: 60_000,
    recoverSession: async (action) => {
      if (blockManual) {
        manualEntered();
        await manualGate;
      }
      dispatched.push(action);
    },
  });

  const candidate = {
    id: "auto-1",
    surface: "desktop",
    mode: "autopilot",
    activity: "idle",
    wasInterrupted: true,
    interruptionReason: "stream reset",
    failedAtMs: currentMs - 120_000,
    incompleteLeafCount: 2,
  };

  // Observational evaluate classifies every case without ever auto-dispatching wakes.
  const evals = await watchdog.evaluate([
    candidate,
    { ...candidate, id: "too-fresh", failedAtMs: currentMs - 30_000 },
    { ...candidate, id: "auth-blocked", interruptionReason: "401 Unauthorized MCP OAuth token expired" },
    { ...candidate, id: "trust-blocked", interruptionReason: "Repository trust required" },
    { ...candidate, id: "user-aborted", interruptionReason: "User cancelled turn (abort)" },
    { ...candidate, id: "waiting-input", awaitingInput: { requestId: "r1", question: "?" } },
    { ...candidate, id: "cli-crash", surface: "cli", lockState: { hasLockFile: true, alive: false } },
    { id: "zombie-1", surface: "desktop", activity: "busy", busyDurationMs: 1_000_000 },
    { id: "__proto__", surface: "desktop", activity: "idle", wasInterrupted: true, incompleteLeafCount: 1 },
  ]);
  assert.equal(dispatched.length, 0);
  assert.equal(evals["auto-1"].action, "wake_verify");
  assert.equal(evals["auto-1"].autoEligible, false);
  assert.equal(evals["too-fresh"].action, "grace_wait");
  assert.equal(evals["auth-blocked"].action, "attention_only");
  assert.equal(evals["trust-blocked"].action, "attention_only");
  assert.equal(evals["user-aborted"].action, "attention_only");
  assert.equal(evals["waiting-input"].action, "none");
  assert.equal(evals["cli-crash"].action, "cli_resume");
  assert.equal(evals["cli-crash"].resumeCommand, "copilot --resume cli-crash");
  assert.equal(evals["zombie-1"].action, "zombie_stall");
  assert.equal(({}).action, undefined);

  // Manual recovery rejects CLI, awaiting-operator, operator-cancelled, and non-retryable blockers (even when busy/unknown).
  await assert.rejects(watchdog.triggerManual({ ...candidate, id: "cli-1", surface: "cli" }), /copilot --resume cli-1/);
  await assert.rejects(watchdog.triggerManual({ ...candidate, awaitingInput: { requestId: "r1", question: "?" } }), /waiting on operator/i);
  await assert.rejects(watchdog.triggerManual({ ...candidate, rootCancelled: true }), /cancelled by the operator/i);
  await assert.rejects(watchdog.triggerManual({ ...candidate, interruptionReason: "403 Forbidden" }), /Non-retryable blocker/i);
  await assert.rejects(
    watchdog.triggerManual({ ...candidate, id: "busy-auth", activity: "busy", lastError: { message: "401 Unauthorized token expired" } }),
    /Non-retryable blocker/i,
  );
  await assert.rejects(
    watchdog.triggerManual({ ...candidate, id: "unknown-quota", activity: "unknown", lifecycleUnknown: true, lastError: { message: "Quota exceeded" } }),
    /Non-retryable blocker/i,
  );

  // Manual recovery succeeds for stalled desktop sessions and prevents concurrent double-dispatch.
  blockManual = true;
  manualGate = new Promise((r) => { releaseManual = r; });
  const firstCall = watchdog.triggerManual(candidate);
  await manualEnteredPromise;
  await assert.rejects(watchdog.triggerManual(candidate), /already in progress/i);
  releaseManual();
  const res = await firstCall;
  assert.equal(res.ok, true);
  assert.equal(res.attempt, 1);
  assert.equal(dispatched.length, 1);
  assert.equal(watchdog.snapshot().history.length, 1);

  // Per-session attempt numbering stays strictly monotonic past the 50-entry history cap and across reloads.
  const store50 = memoryStore();
  const monoNow = () => Date.parse("2026-04-12T12:00:00.000Z");
  const wd50 = await createRecoveryWatchdog({
    store: store50,
    now: monoNow,
    recoverSession: async () => {},
  });
  for (let i = 1; i <= 52; i += 1) {
    const out = await wd50.triggerManual({ ...candidate, id: "sess-mono" });
    assert.equal(out.attempt, i);
  }
  await wd50.triggerManual({ ...candidate, id: "sess-other" });
  const reloaded = await createRecoveryWatchdog({
    store: store50,
    now: monoNow,
    recoverSession: async () => {},
  });
  assert.equal((await reloaded.triggerManual({ ...candidate, id: "sess-mono" })).attempt, 53);
  assert.equal(reloaded.snapshot().history.length, 50);
});

test("HTTP capability token gates all fleet operator actions and serves unified web assets", async (t) => {
  const progressService = await createProgressService({
    sessionId: "cap-host",
    store: memoryStore(),
    readSources: async () => ({ plan: { exists: false, content: null }, rows: [], dependencies: [] }),
  });
  const watchdog = await createRecoveryWatchdog({
    store: memoryStore(),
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
    body: JSON.stringify({ actionName: "set_scope", input: { scope: "inbox" } }),
  });
  assert.equal(denied.status, 403);

  // Capability-authenticated fleet actions succeed.
  const capAction = new URL("/action", opened.url);
  capAction.search = new URL(opened.url).search;
  const allowed = await fetch(capAction, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ actionName: "set_scope", input: { scope: "inbox" } }),
  });
  assert.equal(allowed.status, 200);
  const body = await allowed.json();
  assert.equal(body.ok, true);
  assert.equal(body.result.scope, "inbox");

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

  // A second panel keeps its own Overview when the first panel switches to Session.
  const overviewPanel = await runtime.openInstance({
    instanceId: "fleet-panel-2",
    input: { scope: "overview" },
    ctx: { sessionId: "cap-host", agentId: null },
  });
  assert.equal(fleetService.isPolling(), true);
  const switchRes = await fetch(capAction, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ actionName: "set_scope", input: { scope: "session" } }),
  });
  assert.equal(switchRes.status, 200);
  const overviewState = new URL("/state", overviewPanel.url);
  overviewState.search = new URL(overviewPanel.url).search;
  assert.equal((await (await fetch(overviewState)).json()).activeScope, "overview");
  assert.equal(fleetService.isPolling(), true);
  await runtime.closeInstance("fleet-panel-2");
  assert.equal(fleetService.isPolling(), false);

  // Subagent opens receive ONLY single-session state and cannot invoke set_scope even with capability URL.
  const subDefaultPanel = await runtime.openInstance({
    instanceId: "sub-default",
    input: {},
    ctx: { sessionId: "cap-host", agentId: "subagent-x" },
  });
  const subStateUrl = new URL("/state", subDefaultPanel.url);
  subStateUrl.search = new URL(subDefaultPanel.url).search;
  assert.equal("fleet" in (await (await fetch(subStateUrl)).json()), false);
  const subActionUrl = new URL("/action", subDefaultPanel.url);
  subActionUrl.search = new URL(subDefaultPanel.url).search;
  const subEscalation = await fetch(subActionUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ actionName: "set_scope", input: { scope: "projects" } }),
  });
  assert.equal(subEscalation.status, 500);

  // Elevating a subagent-opened instance rotates its capability & closes the old server.
  const elevated = await runtime.openInstance({
    instanceId: "sub-default",
    input: { scope: "fleet" },
    ctx: { sessionId: "cap-host", agentId: null },
  });
  assert.notEqual(elevated.url, subDefaultPanel.url);
  await assert.rejects(fetch(subStateUrl));

  // Closing all fleet panels stops polling cleanly.
  await runtime.closeInstance("fleet-panel");
  await runtime.closeInstance("fleet-panel-2");
  await runtime.closeInstance("sub-default");
  assert.equal(fleetService.isPolling(), false);
});

test("watchdog classifies lifecycle edge cases and releases in-flight reservation when manual wake fails", async () => {
  const currentMs = Date.parse("2026-11-11T12:00:00.000Z");
  let shouldFail = true;
  const dispatched = [];
  const seededHistory = Array.from({ length: 50 }, (_, idx) => ({
    sessionId: `old-${idx}`,
    at: "2026-11-11T10:00:00.000Z",
    attempt: 1,
    mode: "manual",
    reason: "prior",
  }));

  const watchdog = await createRecoveryWatchdog({
    store: memoryStore({ version: 1, history: seededHistory }),
    now: () => currentMs,
    graceMs: 60_000,
    recoverSession: async (action) => {
      if (shouldFail) throw new Error("RPC timeout");
      dispatched.push(action);
    },
  });

  const evals = await watchdog.evaluate([
    null,
    { id: "cancelled-root", surface: "desktop", activity: "idle", rootCancelled: true, wasInterrupted: true, incompleteLeafCount: 2 },
    { id: "unknown-life", surface: "desktop", activity: "unknown", lifecycleUnknown: true, wasInterrupted: true, incompleteLeafCount: 2 },
    { id: "normal-busy", surface: "desktop", activity: "busy", busyDurationMs: 5_000 },
    { id: "no-remaining", surface: "desktop", activity: "idle", wasInterrupted: true, incompleteLeafCount: 0 },
    {
      id: "sub-fail",
      surface: "desktop",
      activity: "idle",
      failedSubagents: [{ id: "sub-1", name: "linter", error: "" }],
      failedAtMs: currentMs - 120_000,
    },
  ]);
  assert.equal(evals["cancelled-root"].action, "none");
  assert.equal(evals["unknown-life"].action, "none");
  assert.equal(evals["normal-busy"].action, "none");
  assert.equal(evals["no-remaining"].action, "none");
  assert.equal(evals["sub-fail"].action, "wake_verify");
  assert.equal(evals["sub-fail"].kind, "subagent_failed");
  assert.match(evals["sub-fail"].reason, /Subagent linter failed/);

  // Invalid / reserved session IDs fail closed.
  await assert.rejects(watchdog.triggerManual(null), /Target session is required/);
  await assert.rejects(watchdog.triggerManual({ id: "__proto__", surface: "desktop" }), /Target session is required/);

  // Failed wake attempt releases inFlight lock and does not record a false history entry.
  const subSession = {
    id: "sub-fail",
    surface: "desktop",
    activity: "idle",
    failedSubagents: [{ id: "sub-1", name: "linter", error: "" }],
    failedAtMs: currentMs - 120_000,
  };
  await assert.rejects(watchdog.triggerManual(subSession), /RPC timeout/);
  assert.equal(watchdog.snapshot().history.length, 50);
  assert.equal(dispatched.length, 0);

  // Subsequent retry succeeds with subagent-specific prompt and trims history ring buffer to 50.
  shouldFail = false;
  const res = await watchdog.triggerManual(subSession);
  assert.equal(res.ok, true);
  assert.equal(dispatched.length, 1);
  assert.match(dispatched[0].prompt, /subagent \(linter\) failed/);
  assert.equal(watchdog.snapshot().history.length, 50);
  assert.equal(watchdog.snapshot().history.at(-1).sessionId, "sub-fail");

  // Failing history persistence preserves successful dispatch status, surfaces a warning, and still allows fleet refresh.
  let scanCount = 0;
  const failingStoreWakes = [];
  const failingStoreWatchdog = await createRecoveryWatchdog({
    store: {
      load: async () => ({ version: 1, history: [] }),
      save: async () => { throw new Error("disk full"); },
    },
    now: () => currentMs,
    graceMs: 60_000,
    recoverSession: async (action) => { failingStoreWakes.push(action); },
  });
  const fleetWithFailingStore = createFleetService({
    hostSessionId: "host-store-fail",
    watchdog: failingStoreWatchdog,
    executeHostTool: async (name) => {
      if (name === "list_sessions_and_chats") {
        return [{ id: "worker-1", name: "Worker 1", repo_full_name: "example-org/app" }];
      }
      if (name === "get_sessions_status") {
        return [{ id: "worker-1", activity: { status: "idle" }, was_interrupted: true }];
      }
      return { ok: true };
    },
    workerClient: {
      scan: async () => {
        scanCount += 1;
        return {
          sessions: [{
            id: "worker-1",
            name: "Worker 1",
            todos: [{ id: "t1", title: "Finish task", status: "in_progress" }],
            updatedAt: new Date(currentMs - 120_000).toISOString(),
          }],
          stats: {},
        };
      },
      stop: async () => {},
      isRunning: () => false,
    },
  });
  await fleetWithFailingStore.refreshFleet();
  const scansBefore = scanCount;
  const recoverRes = await fleetWithFailingStore.triggerRecovery({ targetSessionId: "worker-1" });
  assert.equal(recoverRes.ok, true);
  assert.equal(recoverRes.sessionId, "worker-1");
  assert.equal(recoverRes.attempt, 1);
  assert.match(recoverRes.warning, /history persistence failed: disk full/i);
  assert.equal(failingStoreWakes.length, 1);
  assert.equal(scanCount, scansBefore + 1, "fleet refresh must still run after successful wake despite store save failure");
  fleetWithFailingStore.shutdown();
});

test("fleet service enforces input, plan, messaging, selection, recovery, and cached PR rollup contracts", async (t) => {
  const calls = [];
  let failPlanWith = null;
  let planId = "p1";

  const fleet = createFleetService({
    hostSessionId: "host-1",
    executeHostTool: async (name, args) => {
      calls.push({ name, args });
      if (name === "list_sessions_and_chats") {
        return [
          { id: "desk-1", name: "Desktop", repo_full_name: "example-org/app", pr_number: 10, pr_url: "https://github.com/example-org/app/pull/10" },
          { id: "desk-2", name: "Elicitation", repo_full_name: "example-org/app", pr_number: 11, pr_url: "https://github.com/example-org/app/pull/11" },
          { id: "desk-3", name: "Merged PR", repo_full_name: "example-org/app", pr_number: 12, pr_url: "https://github.com/example-org/app/pull/12" },
        ];
      }
      if (name === "get_sessions_status") {
        return [
          {
            id: "desk-1",
            activity: { status: "busy", waiting_on: "user_input" },
            awaiting_user_input: true,
            awaiting_input: { request_id: "req-strict", prompt: "Pick one", choices: ["A", "B"], allow_freeform: false },
          },
          {
            id: "desk-2",
            activity: { status: "busy", waiting_on: "user_input" },
            awaiting_user_input: true,
            awaiting_input: { request_id: "req-elicit", prompt: "Sign in", is_elicitation: true },
          },
          { id: "desk-3", activity: { status: "idle" }, pending_plan: { request_id: planId, summary: "Review change" } },
        ];
      }
      if (name === "get_session") return { id: args.project_session_id, branch: "feat-x" };
      if (name === "respond_to_session_plan_v2") {
        if (failPlanWith) throw new Error(failPlanWith);
        if (args.request_id === "unconfirmed") return {};
        return { ok: true };
      }
      return { ok: true };
    },
    workerClient: {
      scan: async () => ({
        sessions: [
          { id: "cli-only", name: "CLI Worker", surface: "cli", todos: [], updatedAt: "2026-11-11T10:00:00Z" },
        ],
        prCache: {
          "https://github.com/example-org/app/pull/10": {
            checkedAt: 1700000000000,
            info: {
              state: "OPEN",
              title: "Running & failing checks",
              headRefOid: "a".repeat(40),
              statusCheckRollup: [
                { status: "IN_PROGRESS", conclusion: null },
                { status: "COMPLETED", conclusion: "FAILURE" },
                { status: "COMPLETED", conclusion: "SUCCESS" },
                { status: "COMPLETED", conclusion: "MYSTERY" },
              ],
            },
          },
          "https://github.com/example-org/app/pull/11": {
            checkedAt: 1700000000000,
            lastError: "rate limited",
            info: null,
          },
          "https://github.com/example-org/app/pull/12": {
            checkedAt: 1700000000000,
            info: {
              state: "MERGED",
              mergedAt: "2026-11-11T09:00:00Z",
              title: "Shipped PR",
              commits: { nodes: [{ commit: { oid: "b".repeat(40) } }] },
              statusCheckRollup: [{ status: "COMPLETED", conclusion: "FAILURE" }],
            },
          },
        },
        stats: {},
      }),
      stop: async () => {},
      isRunning: () => false,
    },
  });
  t.after(() => fleet.shutdown());

  const snap = await fleet.refreshFleet();
  const pr10 = snap.sessions.find((s) => s.id === "desk-1")?.prs?.[0];
  const pr11 = snap.sessions.find((s) => s.id === "desk-2")?.prs?.[0];
  const pr12 = snap.sessions.find((s) => s.id === "desk-3")?.prs?.[0];
  assert.equal(pr10?.ciStatus, "running");
  assert.equal(pr10?.ciPassed, 1);
  assert.equal(pr10?.ciTotal, 4);
  assert.equal(pr11?.ciStatus, "unknown");
  assert.equal(pr11?.stale, true);
  assert.equal(pr12?.state, "MERGED");
  assert.equal(pr12?.ciStatus, "failed");
  assert.equal(pr12?.headRefOid, "b".repeat(40));

  // selectSession calls get_session for desktop, skips it for CLI, and clears on null.
  const deskDetail = await fleet.selectSession("desk-3");
  assert.equal(deskDetail?.hostMetadata?.branch, "feat-x");
  const getCallsBeforeCli = calls.filter((c) => c.name === "get_session").length;
  await fleet.selectSession("cli-only");
  assert.equal(calls.filter((c) => c.name === "get_session").length, getCallsBeforeCli);
  assert.equal(await fleet.selectSession(null), null);

  // answerInput negative boundaries.
  await assert.rejects(fleet.answerInput({ targetSessionId: "", requestId: "r", answer: "A" }), /required/);
  await assert.rejects(fleet.answerInput({ targetSessionId: "cli-only", requestId: "r", answer: "A" }), /Standalone CLI/);
  await assert.rejects(fleet.answerInput({ targetSessionId: "desk-2", requestId: "req-elicit", answer: "ok" }), /elicitations/);
  await assert.rejects(fleet.answerInput({ targetSessionId: "desk-1", requestId: "req-strict", answer: "C" }), /allowed choices/);

  // respondPlan negative boundaries + rejection payload without selected_action + unexpected error rethrow.
  await assert.rejects(fleet.respondPlan({ targetSessionId: "desk-3", requestId: "p1", approved: "yes" }), /boolean approved/);
  await assert.rejects(fleet.respondPlan({ targetSessionId: "desk-3", requestId: "expired", approved: true }), /Plan changed/);
  assert.equal(calls.some((call) => call.name === "respond_to_session_plan_v2"), false);
  await fleet.respondPlan({ targetSessionId: "desk-3", requestId: "p1", approved: false, feedback: "Add tests", selectedAction: "autopilot" });
  const planRejectCall = calls.find((c) => c.name === "respond_to_session_plan_v2");
  assert.deepEqual(planRejectCall?.args, { project_session_id: "desk-3", request_id: "p1", approved: false, feedback: "Add tests" });
  planId = "unconfirmed";
  await fleet.refreshFleet();
  await assert.rejects(fleet.respondPlan({ targetSessionId: "desk-3", requestId: "unconfirmed", approved: true }), /unconfirmed/);
  planId = "p2";
  await fleet.refreshFleet();
  failPlanWith = "HTTP 500 internal server error";
  await assert.rejects(fleet.respondPlan({ targetSessionId: "desk-3", requestId: "p2", approved: true }), /HTTP 500/);

  // sendMessage negative boundaries.
  await assert.rejects(fleet.sendMessage({ targetSessionId: "desk-3", message: "hi", deliveryMode: "invalid" }), /Invalid deliveryMode/);
  await assert.rejects(fleet.sendMessage({ targetSessionId: "desk-3", message: "hi", mode: "bogus" }), /Invalid session mode/);
  await assert.rejects(fleet.sendMessage({ targetSessionId: "cli-only", message: "hi" }), /Standalone CLI/);
  await assert.rejects(fleet.sendMessage({ targetSessionId: "desk-1", message: "hi" }), /blocked on an input question/);
  await assert.rejects(fleet.sendMessage({ targetSessionId: "host-1", message: "hi" }), /forwarding is unavailable/);

  // triggerRecovery without watchdog configured fails closed.
  await assert.rejects(fleet.triggerRecovery({ targetSessionId: "desk-3" }), /watchdog is not configured/);

  // Environment without executeHostTool degrades respondPlan to deep link and rejects answerInput/sendMessage.
  const noToolsFleet = createFleetService({
    hostSessionId: "host-no-tools",
    watchdog: await createRecoveryWatchdog({ store: memoryStore() }),
    workerClient: { scan: async () => ({ sessions: [], stats: {} }), stop: async () => {}, isRunning: () => false },
  });
  t.after(() => noToolsFleet.shutdown());
  await assert.rejects(noToolsFleet.answerInput({ targetSessionId: "s", requestId: "r", answer: "yes" }), /unavailable/);
  await assert.rejects(noToolsFleet.sendMessage({ targetSessionId: "other", message: "hi" }), /unavailable/);
  await assert.rejects(noToolsFleet.triggerRecovery({ targetSessionId: "missing" }), /Unknown session/);
  const noToolsPlan = await noToolsFleet.respondPlan({ targetSessionId: "s", requestId: "r", approved: true });
  assert.equal(noToolsPlan.ok, false);
  assert.equal(noToolsPlan.requiresDeepLink, true);
});

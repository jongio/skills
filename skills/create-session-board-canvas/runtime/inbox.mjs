import { mkdir, mkdtemp, readdir, rename, rmdir, unlink, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import { createHash, randomUUID } from "node:crypto";

export function threadTag(item) {
  const key = JSON.stringify([item.projectId, item.sessionId, item.id, ...(item.generation ? [item.generation] : [])]);
  return `[inbox:${createHash("sha256").update(key).digest("hex").slice(0, 24)}]`;
}

const strings = (values) => Array.isArray(values) ? values.filter((s) => typeof s === "string" && s.trim()) : [];
const digest = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

export function savedItems(sources, owners) {
  const items = new Map();
  for (const source of sources) {
    const owner = owners.get(source.sessionId);
    if (!owner) continue;
    for (const raw of source.items) {
      if (typeof raw?.id !== "string" || !raw.id.trim() || raw.id.length > (source.operator ? 1024 : 256)) continue;
      if (typeof raw.version !== "string" || !raw.version.trim()) continue;
      const version = raw.version;
      if (typeof raw.at !== "string" || !Number.isFinite(Date.parse(raw.at))) continue;
      const messages = Array.isArray(raw.messages) ? raw.messages : [];
      const updated = [raw.at, raw.answeredAt, raw.clearedAt, ...messages.map((m) => m?.at)]
        .reduce((last, at) => Math.max(last, Date.parse(at) || 0), 0);
      const id = `${source.operator ? "decision" : "saved"}:${JSON.stringify([source.sessionId, raw.id])}`;
      const previous = items.get(id);
      if (previous && (previous.updated > updated || (previous.updated === updated && previous.cleared))) continue;
      if (typeof raw.status !== "string") continue;
      const stage = { Waiting: "waiting", Sent: "working", Closed: "verify" }[raw.status];
      if (raw.clearedAt) {
        items.set(id, { id, version, updated, cleared: true, projectId: owner.projectId, sessionId: source.sessionId });
        continue;
      }
      if (typeof stage !== "string" || typeof raw.title !== "string" || !raw.title.trim()) continue;
      const conversation = [];
      for (const msg of messages) {
        if (typeof msg?.body !== "string") continue;
        conversation.push({
          author: ["You", "Resolved", "Verified", "Reopened"].includes(msg.by) ? msg.by : "Copilot",
          text: msg.body, at: typeof msg.at === "string" && Number.isFinite(Date.parse(msg.at)) ? msg.at : raw.at, steps: strings(msg.steps),
        });
      }
      const answeredAt = Number.isFinite(Date.parse(raw.answeredAt)) ? raw.answeredAt : null;
      if (typeof raw.answer === "string" && raw.answer && !conversation.some((m) =>
        m.author === "You" && m.text === raw.answer && (!answeredAt || Date.parse(m.at) === Date.parse(answeredAt)))) {
        conversation.push({ author: "You", text: raw.answer, at: answeredAt || raw.at });
      }
      conversation.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
      const item = {
        id, savedId: raw.id, kind: source.operator ? "operator_attention" : "saved", tracked: true,
        version, updated, stage, sessionId: source.sessionId,
        projectId: owner.projectId, sessionTitle: owner.title, deepLink: owner.deepLink, surface: owner.surface,
        title: raw.title, message: typeof raw.detail === "string" ? raw.detail : "",
        steps: strings(raw.steps), choices: strings(raw.choices), conversation,
      };
      item.sourceId = digest([version, updated, stage, item.title, item.message, item.steps, item.choices, conversation]);
      item.checkedAt = typeof raw.checkedAt === "string" ? raw.checkedAt : null;
      items.set(id, item);
    }
  }
  return items;
}

function attributedReply(row, msg, siblings) {
  const tags = msg.text.match(/\[inbox:[^\]\r\n]*\]/gi) || [];
  if (msg.requestId && msg.requestId !== row.requestId) return null;
  if (tags.length) {
    const tag = threadTag(row);
    if (!msg.text.startsWith(tag) || tags.some((value) => value !== tag)) return null;
    return msg.text.slice(tag.length).trim();
  }
  if (row.generation) return null;
  if (msg.requestId) return siblings.some((other) => other.id !== row.id && other.requestId === msg.requestId) ? null : msg.text;
  return row.requiresTag ? null : msg.text;
}

async function release(dir, marker) {
  if (marker) await unlink(join(dir, marker));
  try {
    await rmdir(dir);
  } catch (error) {
    if (!["ENOENT", "ENOTEMPTY", "EEXIST"].includes(error.code)) throw error;
  }
}

async function recover(lock) {
  try {
    const entries = await readdir(lock);
    if (!entries.length) return await release(lock);
    const owner = /^inbox\.json\.lock\.(\d+)-\w+$/.exec(entries[0]);
    if (entries.length !== 1 || !owner) return;
    try {
      process.kill(Number(owner[1]), 0);
    } catch (error) {
      // Only unlink the exact dead owner's marker. A successor has a unique name.
      if (error.code === "ESRCH") await release(lock, entries[0]);
    }
  } catch (error) {
    // Windows reports delete-pending markers as EPERM while another provider reclaims them.
    if (error.code !== "ENOENT" && !(process.platform === "win32" && error.code === "EPERM")) throw error;
  }
}

async function transaction(file, run) {
  if (!file) return run();
  const lock = `${file}.lock`;
  await mkdir(dirname(file), { recursive: true });
  const candidate = await mkdtemp(`${lock}.${process.pid}-`);
  const marker = basename(candidate);
  let held = false;
  try {
    // Publish a nonempty directory atomically; no lock can exist without an owner.
    await writeFile(join(candidate, marker), "");
    for (let attempt = 0; ; attempt++) {
      try {
        await rename(candidate, lock);
        held = true;
        break;
      } catch (error) {
        if (!["EEXIST", "ENOTEMPTY", "EPERM", "EACCES"].includes(error.code)) throw error;
        if (attempt >= 80) throw new Error("Inbox is locked by another dashboard. Refresh before retrying.");
        await recover(lock);
        await delay(25);
      }
    }
    return await run();
  } finally {
    await release(held ? lock : candidate, marker);
  }
}

export function createInbox(store, now) {
  let records = [];
  let pending = Promise.resolve();
  const confirmed = new Map();

  async function load() {
    const rows = await store.load([]);
    if (!Array.isArray(rows) || rows.some((row) => !row ||
        !Array.isArray(row.kind === "saved" ? row.replies : row.conversation))) {
      throw new Error("Invalid Inbox history");
    }
    return rows;
  }

  // The queue covers local panels; the directory lock also covers other providers.
  function update(change, readFirst = false) {
    const run = pending.then(async () => {
      if (readFirst && store?.file) {
        const snapshot = await load();
        if (!change(snapshot)) {
          records = snapshot;
          return;
        }
      }
      await transaction(store?.file, async () => {
        const rows = store ? await load() : records;
        if (change(rows)) await store?.save(rows);
        records = rows;
      });
    });
    pending = run.catch(() => {});
    return run;
  }

  async function reply(item, text, sentAt = now(), reopen = null, operation = "reply") {
    await update((rows) => {
      let row = rows.find((r) => r.id === item.id && r.projectId === item.projectId);
      if (row?.pending && row.pending.generation !== item.deliveryId) throw new Error("Reply already in progress.");
      if (operation === "cancel") {
        if (!row?.pending) return false;
        delete row.pending;
        if (!row.conversation.length) rows.splice(rows.indexOf(row), 1);
        return true;
      }
      if (item.deliveryId && row?.deliveryId === item.deliveryId) return false;
      if (operation === "reserve" && row && !isDeepStrictEqual(row.conversation, item.conversation)) {
        throw new Error("Conversation changed. Check status again.");
      }
      if (reopen && (!row || !isDeepStrictEqual(row.conversation, item.conversation))) {
        throw new Error("Conversation changed. Check status again.");
      }
      if (!row) {
        row = {
          id: item.id, sessionId: item.sessionId, projectId: item.projectId, kind: item.kind,
          requestId: item.requestId || null,
          context: item.question || item.summary || item.message || item.reason,
          conversation: [],
        };
        rows.push(row);
      }
      if (operation === "reserve") {
        row.pending = { generation: item.deliveryId, tagged: Boolean(item.generation), pid: process.pid, text, sentAt };
        return true;
      }
      if (item.deliveryId) {
        delete row.pending;
        row.deliveryId = item.deliveryId;
      }
      if (!row.conversation.length) {
        const siblings = rows.filter((r) => r.sessionId === item.sessionId);
        if (siblings.length > 1) {
          for (const sibling of siblings) sibling.requiresTag = true;
        }
      }
      const at = new Date(sentAt).toISOString();
      if (!row.sentAt || sentAt >= Date.parse(row.sentAt)) {
        row.sentAt = at;
        if (!reopen) row.generation = item.generation;
        row.reopened = reopen;
      }
      row.conversation.push({ author: reopen ? "Verification" : "You", text, at });
      row.conversation.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
      return true;
    });
  }

  async function savedAction(item, operation, text, sentAt = now()) {
    await update((rows) => {
      const row = rows.find((r) => r.id === item.id && r.projectId === item.projectId);
      if (operation === "reply" && item.generation && row?.generation === item.generation) return false;
      if (!row || row.sourceId !== item.sourceId || row.cleared ||
          (row.pending && (row.pending.generation !== item.generation || !["reply", "cancel"].includes(operation))) ||
          (!["reply", "cancel"].includes(operation) && !isDeepStrictEqual(row.replies, item.localReplies))) {
        throw new Error("Saved request changed. Refresh the Inbox.");
      }
      if (item.kind === "operator_attention" && operation !== "verify" && operation !== "cancel") {
        row.decision = { id: item.id, savedId: item.savedId, projectId: item.projectId, sessionId: item.sessionId,
          sourceId: item.sourceId, kind: item.kind, version: item.version, title: item.title, message: item.message,
          steps: item.steps, choices: item.choices, tracked: true, conversation: [] };
      }
      if (operation === "reserve") {
        row.pending = { generation: item.generation, tagged: true, pid: process.pid, text, sentAt };
        return true;
      }
      delete row.pending;
      if (operation === "cancel") return true;
      if (operation === "verify") {
        row.cleared = true;
        row.replies = [];
        delete row.decision;
      } else {
        if (!row.sentAt || sentAt >= row.sentAt) {
          row.stage = operation === "reply" ? "working" : "waiting";
          row.recheck = operation === "recheck";
          row.sentAt = sentAt;
          if (operation === "reply") row.generation = item.generation;
        }
        row.replies.push({ author: operation === "reply" ? "You" : "Verification", text, at: new Date(sentAt).toISOString() });
      }
      return true;
    });
  }

  async function deliver(item, text, send) {
    if (!item) return send();
    item = { ...item, deliveryId: item.generation || randomUUID() };
    const sentAt = now();
    const change = (operation) => item.sourceId ? savedAction(item, operation, text, sentAt) : reply(item, text, sentAt, null, operation);
    await change("reserve");
    try {
      await send();
    } catch (error) {
      if (error.rejected === true) {
        await change("cancel");
        throw error;
      }
      await update((rows) => {
        const row = rows.find((r) => r.pending?.generation === item.deliveryId);
        if (!row) return false;
        row.pending.uncertain = true;
        return true;
      });
      throw new Error(`Delivery unconfirmed. Check the owner session before retrying. ${error.message}`, { cause: error });
    }
    await confirmReply(item, text, sentAt);
  }

  async function confirmReply(item, text, sentAt) {
    // The host already accepted this generation. Retry only its local write.
    confirmed.set(item.deliveryId, { item, text, sentAt });
    try {
      if (item.sourceId) await savedAction(item, "reply", text, sentAt);
      else await reply(item, text, sentAt);
      confirmed.delete(item.deliveryId);
    } catch (error) {
      throw new Error("Delivery confirmed. Refresh to save the reply without resending.", { cause: error });
    }
  }

  async function project(live, owners, sources = []) {
    for (const { item, text, sentAt } of [...confirmed.values()]) {
      await confirmReply(item, text, sentAt);
    }
    const saved = savedItems(sources, owners);
    await update((rows) => {
      let changed = false;
      for (const row of rows) {
        if (!row.pending) continue;
        const attempt = row.pending;
        if (!attempt.uncertain) {
          try {
            process.kill(attempt.pid, 0);
            continue;
          } catch (error) {
            if (error.code !== "ESRCH" && error.code !== "EPERM") throw error;
            attempt.uncertain = true;
            changed = true;
          }
        }
        const owner = owners.get(row.sessionId);
        if (!owner || owner.projectId !== row.projectId || !attempt.text) continue;
        const generation = attempt.tagged ? attempt.generation : undefined;
        const match = owner.replies.some((msg) => Date.parse(msg.at) > attempt.sentAt &&
          (generation ? attributedReply({ ...row, generation }, msg, []) : row.requestId && msg.requestId === row.requestId));
        if (!match) continue;
        delete row.pending;
        row.generation = generation;
        row.sentAt = row.kind === "saved" ? attempt.sentAt : new Date(attempt.sentAt).toISOString();
        row.stage = "working";
        row.reopened = null;
        (row.replies || row.conversation).push({ author: "You", text: attempt.text, at: new Date(attempt.sentAt).toISOString() });
        changed = true;
      }
      for (const item of saved.values()) {
        const index = rows.findIndex((r) => r.id === item.id && r.projectId === item.projectId);
        const prev = rows[index];
        if (prev?.pending) continue;
        if (prev && (prev.updated > item.updated || (prev.updated === item.updated && prev.version === item.version &&
          (prev.cleared || (!item.cleared && prev.sourceId === item.sourceId))))) continue;
        const replies = item.cleared ? [] : (prev?.replies || []).filter((reply) =>
          !item.conversation.some((m) => m.author === reply.author && m.text === reply.text && m.at === reply.at));
        const row = { kind: "saved", id: item.id, sessionId: item.sessionId, projectId: item.projectId,
          version: item.version, updated: item.updated, sourceId: item.sourceId, cleared: Boolean(item.cleared), replies };
        if (prev?.sentAt && !item.cleared && !(item.stage === "waiting" &&
            (item.version !== prev.version || item.updated > prev.updated))) {
          row.sentAt = prev.sentAt;
          row.generation = prev.generation;
          row.stage = prev.stage;
          row.recheck = prev.recheck;
          if (prev.decision) row.decision = item;
        }
        if (index < 0) rows.push(row);
        else rows[index] = row;
        changed = true;
      }
      const bySession = Map.groupBy([...live, ...rows.filter((r) => r.kind !== "saved" || (!r.cleared && (r.decision || saved.has(r.id))))], (item) => item.sessionId);
      for (const row of rows) {
        const owner = owners.get(row.sessionId);
        if (!owner || owner.projectId !== row.projectId || row.pending) continue;
        if (row.kind === "saved") {
          if (row.cleared || !row.sentAt || (!row.decision && !saved.has(row.id))) continue;
          for (const msg of owner.replies) {
            if (!(Date.parse(msg.at) > row.sentAt) || !msg.text.startsWith(threadTag(row))) continue;
            const text = attributedReply(row, msg, []);
            if (!text || row.replies.some((r) => r.at === msg.at && r.text === text)) continue;
            row.replies.push({ author: "Copilot", at: msg.at, text, generation: row.generation });
            changed = true;
          }
          continue;
        }
        const siblings = bySession.get(row.sessionId);
        // Keep the restriction after a sibling clears so replaying the event tail
        // cannot turn previously ambiguous evidence into a single-thread result.
        if (!row.requiresTag && siblings.some((i) => i.id !== row.id)) {
          row.requiresTag = true;
          changed = true;
        }
        for (const msg of owner.replies) {
          if (Date.parse(msg.at) <= Date.parse(row.conversation[0].at) || !Number.isFinite(Date.parse(msg.at))) continue;
          const text = attributedReply(row, msg, siblings);
          if (!text) continue;
          const existing = row.conversation.find((m) => m.author === "Copilot" && m.at === msg.at && m.text === text);
          if (existing) {
            if (row.requiresTag && !existing.scoped) {
              existing.scoped = true;
              changed = true;
            }
            continue;
          }
          row.conversation.push({ author: "Copilot", at: msg.at, text, generation: row.generation, scoped: Boolean(msg.requestId || msg.text !== text) });
          row.conversation.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
          changed = true;
        }
        if (row.reopened === "unavailable" && owner.complete && Date.parse(row.conversation.at(-1).at) > Date.parse(row.sentAt)) {
          row.reopened = null;
          changed = true;
        }
      }
      return changed;
    }, true);
    const items = live.map((item) => ({ ...item, stage: "waiting", conversation: [] }));
    for (const row of records) {
      const owner = owners.get(row.sessionId);
      if (!owner || owner.projectId !== row.projectId) continue;
      if (row.kind === "saved") {
        const item = (row.pending && row.decision) || saved.get(row.id) || row.decision;
        if (!item || row.cleared || item.cleared || item.sourceId !== row.sourceId) continue;
        const conversation = [...item.conversation, ...row.replies].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
        const latest = conversation.at(-1);
        const answered = (row.stage === "working" || row.recheck) && owner.complete && ["Copilot", "Resolved", "Verified"].includes(latest?.author) &&
          (!row.generation || latest.generation === row.generation) && Date.parse(latest.at) > row.sentAt;
        items.push({ ...item, pendingDelivery: row.pending, sessionTitle: owner.title, deepLink: owner.deepLink, surface: owner.surface,
          stage: answered ? "verify" : row.stage || item.stage, conversation, localReplies: structuredClone(row.replies),
          canVerify: !row.pending && owner.complete && (!row.stage || answered), conversationId: digest([item.sourceId, row.replies]) });
        continue;
      }
      const current = items.find((i) => i.id === row.id);
      const last = row.conversation.at(-1);
      const ready = !current && !row.pending && owner.complete && last?.author === "Copilot" &&
        (!row.generation || last.generation === row.generation) &&
        (!row.requiresTag || last.scoped) && Date.parse(last.at) > Date.parse(row.sentAt);
      const item = current || {
        id: row.id, sessionId: row.sessionId, kind: row.kind, message: row.context,
        sessionTitle: owner.title, surface: owner.surface, deepLink: owner.deepLink,
      };
      item.conversation = structuredClone(row.conversation);
      item.pendingDelivery = row.pending;
      item.conversationId = createHash("sha256").update(JSON.stringify(row.conversation)).digest("hex");
      item.stage = current || row.reopened || owner.failed ? "waiting" : ready ? "verify" : "working";
      item.reopened = row.reopened;
      item.tracked = true;
      if (!current) items.push(item);
    }
    return items.map((item) => {
      const owner = owners.get(item.sessionId);
      const { pendingDelivery, ...card } = item;
      if (pendingDelivery?.uncertain) {
        card.stage = "waiting";
        card.conversation = [...card.conversation, { author: "Verification", at: new Date(pendingDelivery.sentAt || now()).toISOString(),
          text: `Delivery interrupted. Check the owner session before resending: ${pendingDelivery.text || ""}` }];
      }
      return {
        ...card, projectId: owner.projectId, projectName: owner.projectName,
        verifiedAt: item.checkedAt || owner.verifiedAt, statusReason: owner.statusReason,
        status: owner.status, unavailable: owner.unavailable,
        canReply: !pendingDelivery && owner.canReply, external: owner.external,
      };
    });
  }

  async function clear(item) {
    await update((rows) => {
      const index = rows.findIndex((r) => r.id === item.id && r.projectId === item.projectId);
      if (index < 0 || rows[index].pending || !isDeepStrictEqual(rows[index].conversation, item.conversation)) {
        throw new Error("Conversation changed. Check status again.");
      }
      rows.splice(index, 1);
      return true;
    });
  }

  return { project, reply, clear, savedAction, deliver };
}

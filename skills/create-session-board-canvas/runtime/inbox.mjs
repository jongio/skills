import { mkdir, rmdir } from "node:fs/promises";
import { dirname } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

async function transaction(file, run) {
  if (!file) return run();
  const lock = `${file}.lock`;
  await mkdir(dirname(file), { recursive: true });
  for (let attempt = 0; ; attempt++) {
    try {
      await mkdir(lock);
      break;
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      if (attempt >= 80) throw new Error("Inbox is locked by another dashboard. Refresh before retrying.");
      await delay(25);
    }
  }
  try {
    return await run();
  } finally {
    await rmdir(lock);
  }
}

export function createInbox(store, now) {
  let records = [];
  let pending = Promise.resolve();

  // The queue covers local panels; the directory lock also covers other providers.
  function update(change, readFirst = false) {
    const run = pending.then(async () => {
      if (readFirst && store?.file) {
        const snapshot = await store.load([]);
        if (!change(snapshot)) {
          records = snapshot;
          return;
        }
      }
      await transaction(store?.file, async () => {
        const rows = store ? await store.load([]) : records;
        if (change(rows)) await store?.save(rows);
        records = rows;
      });
    });
    pending = run.catch(() => {});
    return run;
  }

  async function reply(item, text, sentAt = now(), reopen = false) {
    await update((rows) => {
      let row = rows.find((r) => r.id === item.id && r.projectId === item.projectId);
      if (!row) {
        row = {
          id: item.id, sessionId: item.sessionId, projectId: item.projectId, kind: item.kind,
          context: item.question || item.summary || item.message || item.reason,
          conversation: [],
        };
        rows.push(row);
      }
      row.sentAt = new Date(sentAt).toISOString();
      row.reopened = reopen;
      row.conversation.push({ author: reopen ? "Verification" : "You", text, at: row.sentAt });
      return true;
    });
  }

  async function project(live, owners) {
    await update((rows) => {
      let changed = false;
      for (const row of rows) {
        const owner = owners.get(row.sessionId);
        if (!owner || owner.projectId !== row.projectId || row.reopened) continue;
        for (const msg of owner.replies) {
          if (Date.parse(msg.at) <= Date.parse(row.sentAt) || !Number.isFinite(Date.parse(msg.at))) continue;
          if (row.conversation.some((m) => m.at === msg.at && m.text === msg.text)) continue;
          row.conversation.push({ author: "Copilot", ...msg });
          changed = true;
        }
      }
      return changed;
    }, true);
    const items = live.map((item) => ({ ...item, stage: "waiting", conversation: [] }));
    for (const row of records) {
      const owner = owners.get(row.sessionId);
      if (!owner || owner.projectId !== row.projectId) continue;
      const current = items.find((i) => i.id === row.id);
      const last = row.conversation.at(-1);
      const ready = !current && owner.complete && last?.author === "Copilot";
      const item = current || {
        id: row.id, sessionId: row.sessionId, kind: row.kind, message: row.context,
        sessionTitle: owner.title, surface: owner.surface, deepLink: owner.deepLink,
      };
      item.conversation = row.conversation;
      item.stage = current || row.reopened || owner.failed ? "waiting" : ready ? "verify" : "working";
      item.reopened = row.reopened;
      item.tracked = true;
      if (!current) items.push(item);
    }
    return items.map((item) => {
      const owner = owners.get(item.sessionId);
      return {
        ...item, projectId: owner.projectId, projectName: owner.projectName,
        verifiedAt: owner.verifiedAt, status: owner.status,
        canReply: owner.canReply, external: owner.external,
      };
    });
  }

  async function clear(item) {
    await update((rows) => {
      const index = rows.findIndex((r) => r.id === item.id && r.projectId === item.projectId);
      if (index < 0 || rows[index].conversation.at(-1)?.at !== item.conversation.at(-1)?.at) {
        throw new Error("Conversation changed. Check status again.");
      }
      rows.splice(index, 1);
      return true;
    });
  }

  return { project, reply, clear };
}

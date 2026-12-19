import { mkdir, mkdtemp, readdir, rename, rmdir, unlink, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import { createHash } from "node:crypto";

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

  async function reply(item, text, sentAt = now(), reopen = null) {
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
      const at = new Date(sentAt).toISOString();
      if (!row.sentAt || sentAt >= Date.parse(row.sentAt)) {
        row.sentAt = at;
        row.reopened = reopen;
      }
      row.conversation.push({ author: reopen ? "Verification" : "You", text, at });
      row.conversation.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
      return true;
    });
  }

  async function project(live, owners) {
    await update((rows) => {
      let changed = false;
      for (const row of rows) {
        const owner = owners.get(row.sessionId);
        if (!owner || owner.projectId !== row.projectId) continue;
        for (const msg of owner.replies) {
          if (Date.parse(msg.at) <= Date.parse(row.conversation[0].at) || !Number.isFinite(Date.parse(msg.at))) continue;
          if (row.conversation.some((m) => m.at === msg.at && m.text === msg.text)) continue;
          row.conversation.push({ author: "Copilot", ...msg });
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
      const current = items.find((i) => i.id === row.id);
      const last = row.conversation.at(-1);
      const ready = !current && owner.complete && last?.author === "Copilot" && Date.parse(last.at) > Date.parse(row.sentAt);
      const item = current || {
        id: row.id, sessionId: row.sessionId, kind: row.kind, message: row.context,
        sessionTitle: owner.title, surface: owner.surface, deepLink: owner.deepLink,
      };
      item.conversation = structuredClone(row.conversation);
      item.conversationId = createHash("sha256").update(JSON.stringify(row.conversation)).digest("hex");
      item.stage = current || row.reopened || owner.failed ? "waiting" : ready ? "verify" : "working";
      item.reopened = row.reopened;
      item.tracked = true;
      if (!current) items.push(item);
    }
    return items.map((item) => {
      const owner = owners.get(item.sessionId);
      return {
        ...item, projectId: owner.projectId, projectName: owner.projectName,
        verifiedAt: owner.verifiedAt, status: owner.status, unavailable: owner.unavailable,
        canReply: owner.canReply, external: owner.external,
      };
    });
  }

  async function clear(item) {
    await update((rows) => {
      const index = rows.findIndex((r) => r.id === item.id && r.projectId === item.projectId);
      if (index < 0 || !isDeepStrictEqual(rows[index].conversation, item.conversation)) {
        throw new Error("Conversation changed. Check status again.");
      }
      rows.splice(index, 1);
      return true;
    });
  }

  return { project, reply, clear };
}

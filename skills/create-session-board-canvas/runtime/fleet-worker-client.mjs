import { Worker } from "node:worker_threads";

export function createFleetWorkerClient({
  copilotHome,
  maxSessions = 50,
  sqliteTimeoutMs = 50,
} = {}) {
  let worker = null;
  let nextId = 1;
  let inFlight = null;
  const pending = new Map();

  function cleanupWorker(instance, message) {
    for (const [reqId, entry] of pending.entries()) {
      if (entry.instance === instance) {
        pending.delete(reqId);
        entry.reject(message instanceof Error ? message : new Error(String(message)));
      }
    }
    if (worker === instance) {
      worker = null;
    }
  }

  function ensureWorker() {
    if (worker) return worker;
    const instance = new Worker(new URL("./fleet-worker.mjs", import.meta.url));
    instance.unref();
    instance.on("message", (msg) => {
      const entry = pending.get(msg?.id);
      if (!entry || entry.instance !== instance) return;
      pending.delete(msg.id);
      if (msg.ok) entry.resolve(msg.result);
      else entry.reject(new Error(msg.error || "Fleet worker scan failed"));
    });
    instance.on("error", (error) => {
      cleanupWorker(instance, error);
    });
    instance.on("exit", () => {
      cleanupWorker(instance, "Fleet worker exited");
    });
    worker = instance;
    return instance;
  }

  function request(input) {
    return new Promise((resolve, reject) => {
      const id = nextId++;
      const instance = ensureWorker();
      pending.set(id, { resolve, reject, instance });
      instance.postMessage({
        id,
        copilotHome,
        maxSessions,
        sqliteTimeoutMs,
        ...input,
      });
    });
  }

  function scan(options = {}) {
    if (inFlight && !options?.force) return inFlight;
    const scanRequest = request({
      prioritySessionIds: Array.isArray(options?.prioritySessionIds) ? options.prioritySessionIds : [],
      ownerSessionId: typeof options?.ownerSessionId === "string" ? options.ownerSessionId : null,
    }).finally(() => {
      if (inFlight === scanRequest) inFlight = null;
    });
    inFlight = scanRequest;
    return scanRequest;
  }

  async function stop() {
    if (!worker) return;
    const current = worker;
    worker = null;
    cleanupWorker(current, "Fleet worker stopped");
    await current.terminate();
  }

  return {
    scan,
    readSavedInbox: (managedOwners) => request({ managedOwners }),
    stop,
    isRunning: () => worker !== null,
  };
}

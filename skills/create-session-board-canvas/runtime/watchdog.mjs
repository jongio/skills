import { createHash } from "node:crypto";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

const POLICIES = new Set(["off", "autopilot_only", "all_active"]);
const SAFE_SESSION_ID = /^[A-Za-z0-9._-]{1,128}$/;
const RESERVED_OBJECT_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const isSafeKey = (key) => typeof key === "string" && key.length > 0 && !RESERVED_OBJECT_KEYS.has(key);

function createEntryMap(source = null) {
  const map = Object.create(null);
  if (!source || typeof source !== "object") return map;
  for (const [key, value] of Object.entries(source)) {
    if (!isSafeKey(key) || !value || typeof value !== "object") continue;
    map[key] = structuredClone(value);
  }
  return map;
}

const NON_RETRYABLE_RE =
  /\b(401|403|unauthorized|forbidden|oauth|mcp\b[\s\S]{0,40}auth|token\s+expired|sign[\s-]?in|quota|billing|insufficient|trust|untrusted|user\s+cancel|cancelled|canceled|aborted|abort)\b/i;

export async function acquireFleetLeader(scopeKey = "default") {
  const digest = createHash("sha256").update(String(scopeKey)).digest("hex").slice(0, 32);
  const address =
    process.platform === "win32"
      ? `\\\\.\\pipe\\copilot-fleet-leader-${digest}`
      : process.platform === "linux"
        ? `\0copilot-fleet-leader-${digest}`
        : join(tmpdir(), `copilot-fleet-leader-${digest}.sock`);

  const server = createServer((socket) => socket.destroy());
  return new Promise((resolve, reject) => {
    server.once("error", (error) => {
      if (error.code === "EADDRINUSE") resolve(null);
      else reject(error);
    });
    server.listen(address, () =>
      resolve({
        close: () => new Promise((done, fail) => server.close((err) => (err ? fail(err) : done()))),
      }),
    );
  });
}

function isAwaitingOperator(session) {
  return Boolean(
    session.awaitingOperator ||
    session.activity === "waiting" ||
    session.activity === "attention" ||
    session.awaitingInput ||
    session.pendingPlan ||
    session.pendingPermission ||
    session.pendingElicitation,
  );
}

export function classifyRecoveryCandidate(
  session,
  currentMs,
  { graceMs = 60_000, zombieThresholdMs = 900_000, observedAtMs = null } = {},
) {
  if (!session || typeof session !== "object") return { action: "none", autoEligible: false, reason: null, hasSignal: false };

  if (session.rootCancelled) {
    return { action: "none", autoEligible: false, reason: "Session turn was cancelled by operator", hasSignal: false };
  }

  if (isAwaitingOperator(session)) {
    return { action: "none", autoEligible: false, reason: "Waiting on operator input or approval", hasSignal: false };
  }

  if (session.activity === "unknown" || session.lifecycleUnknown) {
    return { action: "none", autoEligible: false, reason: "Session lifecycle state is incomplete", hasSignal: false };
  }

  if (session.activity === "busy") {
    if (Number.isFinite(session.busyDurationMs) && session.busyDurationMs >= zombieThresholdMs) {
      return {
        action: "zombie_stall",
        autoEligible: false,
        hasSignal: false,
        reason: "Session has been busy beyond threshold without completion; inspect or restart CLI.",
      };
    }
    return { action: "none", autoEligible: false, reason: null, hasSignal: false };
  }

  const failedSubagents = Array.isArray(session.failedSubagents) ? session.failedSubagents : [];
  const errorText = [
    session.interruptionReason,
    session.lastError?.message,
    ...failedSubagents.map((sub) => sub?.error),
  ]
    .filter((part) => typeof part === "string" && part.trim())
    .join(" — ");

  const hasCliCrash =
    session.surface === "cli" &&
    session.lockState?.hasLockFile === true &&
    session.lockState?.alive === false &&
    (session.incompleteLeafCount || 0) > 0;

  const hasSignal =
    Boolean(session.wasInterrupted) ||
    Boolean(session.lastError) ||
    failedSubagents.length > 0 ||
    hasCliCrash;

  if (!hasSignal) return { action: "none", autoEligible: false, reason: null, hasSignal: false };

  if (errorText && NON_RETRYABLE_RE.test(errorText)) {
    return {
      action: "attention_only",
      autoEligible: false,
      hasSignal: true,
      reason: `Non-retryable blocker: ${errorText.slice(0, 240)}`,
    };
  }

  if (session.surface === "cli") {
    const idStr = String(session.id || "");
    const safeId = isSafeKey(idStr) && SAFE_SESSION_ID.test(idStr) ? idStr : null;
    return {
      action: "cli_resume",
      autoEligible: false,
      hasSignal: true,
      resumeCommand: safeId ? `copilot --resume ${safeId}` : null,
      reason: errorText || "Standalone CLI process exited with unfinished tasks.",
    };
  }

  const hasRemainingWork =
    (session.incompleteLeafCount || 0) > 0 ||
    failedSubagents.length > 0 ||
    (session.resumableWorkflowCount || 0) > 0;

  if (!hasRemainingWork) {
    return { action: "none", autoEligible: false, reason: null, hasSignal: false };
  }

  const effectiveFailedAtMs = Number.isFinite(session.failedAtMs)
    ? session.failedAtMs
    : Number.isFinite(observedAtMs)
      ? observedAtMs
      : currentMs;
  if (currentMs - effectiveFailedAtMs < graceMs) {
    return {
      action: "grace_wait",
      autoEligible: false,
      hasSignal: true,
      reason: "Waiting for built-in host retry grace window to elapse.",
    };
  }

  const kind = failedSubagents.length > 0 ? "subagent_failed" : "interrupted_work";
  return {
    action: "wake_verify",
    kind,
    autoEligible: true,
    hasSignal: true,
    reason:
      errorText ||
      (failedSubagents.length > 0
        ? `Subagent ${failedSubagents[0].name || failedSubagents[0].id} failed while parent session went idle.`
        : "Session stopped with unfinished canonical tasks."),
  };
}

function buildRecoveryPrompt(session, classified) {
  if (classified.kind === "subagent_failed" && Array.isArray(session.failedSubagents) && session.failedSubagents.length > 0) {
    const names = session.failedSubagents.map((s) => s.name || s.id).slice(0, 3).join(", ");
    return `Automated recovery check: subagent (${names}) failed and this session became idle with unfinished tasks. Inspect current task and workspace state before resuming remaining work.`;
  }
  return "Automated recovery check: the previous turn stopped unexpectedly while canonical tasks remain incomplete. Verify git status and SQL todos first, then continue safely from the last verified state.";
}

function historyKey(item) {
  if (!item || typeof item !== "object") return "";
  if (typeof item.attemptId === "string" && item.attemptId) return `id:${item.attemptId}`;
  return `${item.sessionId || ""}|${item.at || ""}|${item.attempt || ""}|${item.mode || ""}`;
}

function mergeHistory(localHistory = [], diskHistory = []) {
  const seen = new Set();
  const merged = [];
  for (const item of [...(diskHistory || []), ...(localHistory || [])]) {
    if (!item || typeof item !== "object") continue;
    const key = historyKey(item);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    merged.push(structuredClone(item));
  }
  merged.sort((a, b) => String(a.at || "").localeCompare(String(b.at || "")));
  return merged.slice(-50);
}

function parseObservedMs(session) {
  const raw = session?.progressUpdatedAt !== undefined ? session.progressUpdatedAt : session?.updatedAt;
  if (typeof raw === "number" && Number.isFinite(raw)) return raw;
  if (typeof raw === "string" && raw.trim()) {
    const parsed = Date.parse(raw);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function unionFingerprints(first = [], second = [], extra = null) {
  const merged = [];
  const seen = new Set();
  for (const fp of [...(Array.isArray(first) ? first : []), ...(Array.isArray(second) ? second : []), extra]) {
    if (typeof fp !== "string" || !fp || seen.has(fp)) continue;
    seen.add(fp);
    merged.push(fp);
  }
  return merged.slice(-16);
}

function canAdvanceProgress(entry, fingerprint, observedMs, truncated) {
  if (!fingerprint || truncated) return false;
  if (!entry?.progressFingerprint || fingerprint === entry.progressFingerprint) return false;
  if (Number.isFinite(entry.progressObservedAtMs)) {
    if (!Number.isFinite(observedMs) || observedMs <= entry.progressObservedAtMs) return false;
  }
  if (Array.isArray(entry.seenFingerprints) && entry.seenFingerprints.includes(fingerprint)) return false;
  return true;
}

function applyProgressObservation(entry, fingerprint, observedMs, truncated, currentMs) {
  if (!fingerprint || truncated) return false;
  if (!entry.progressFingerprint) {
    entry.progressFingerprint = fingerprint;
    if (Number.isFinite(observedMs)) {
      entry.progressObservedAtMs = Number.isFinite(entry.progressObservedAtMs)
        ? Math.max(entry.progressObservedAtMs, observedMs)
        : observedMs;
    }
    entry.seenFingerprints = unionFingerprints(entry.seenFingerprints, null, fingerprint);
    return false;
  }
  if (fingerprint === entry.progressFingerprint) {
    if (Number.isFinite(observedMs)) {
      entry.progressObservedAtMs = Number.isFinite(entry.progressObservedAtMs)
        ? Math.max(entry.progressObservedAtMs, observedMs)
        : observedMs;
    }
    entry.seenFingerprints = unionFingerprints(entry.seenFingerprints, null, fingerprint);
    return false;
  }
  if (!canAdvanceProgress(entry, fingerprint, observedMs, truncated)) {
    return false;
  }
  entry.attempts = 0;
  entry.circuitOpen = false;
  entry.firstObservedFailureMs = null;
  entry.failureClearedAtMs = currentMs;
  entry.progressFingerprint = fingerprint;
  if (Number.isFinite(observedMs)) {
    entry.progressObservedAtMs = Number.isFinite(entry.progressObservedAtMs)
      ? Math.max(entry.progressObservedAtMs, observedMs)
      : observedMs;
  }
  entry.seenFingerprints = unionFingerprints(entry.seenFingerprints, null, fingerprint);
  return true;
}

class StoreLockTimeoutError extends Error {
  constructor() {
    super("Timed out waiting for exclusive recovery store lock");
    this.name = "StoreLockTimeoutError";
  }
}

export async function createRecoveryWatchdog({
  store,
  now = Date.now,
  graceMs = 60_000,
  baseBackoffMs = 30_000,
  maxRetries = 3,
  zombieThresholdMs = 900_000,
  isLeader = () => false,
  acquireSessionLease = null,
  acquireStoreLock = null,
  storeLockRetryMs = 20,
  storeLockMaxAttempts = 50,
  recoverSession = async () => {},
} = {}) {
  function normalizeStoreData(data) {
    if (!data || data.version !== 1 || typeof data.entries !== "object") return null;
    return {
      version: 1,
      policy: POLICIES.has(data.policy) ? data.policy : "off",
      entries: createEntryMap(data.entries),
      history: Array.isArray(data.history) ? structuredClone(data.history.slice(-50)) : [],
    };
  }

  async function withStoreLock(work) {
    if (!acquireStoreLock) return work();
    let lock = null;
    for (let attempt = 0; attempt < storeLockMaxAttempts; attempt += 1) {
      lock = await Promise.resolve(acquireStoreLock()).catch(() => null);
      if (lock) break;
      await new Promise((resolve) => setTimeout(resolve, storeLockRetryMs));
    }
    if (!lock) throw new StoreLockTimeoutError();
    try {
      return await work();
    } finally {
      await lock.close?.().catch(() => {});
    }
  }

  const initialLoaded = normalizeStoreData(await store?.load?.(null));
  const state = initialLoaded || { version: 1, policy: "off", entries: createEntryMap(), history: [] };
  let queueTail = Promise.resolve();
  const serialize = (work) => {
    const next = queueTail.catch(() => {}).then(work);
    queueTail = next;
    return next;
  };

  function mergeEntries(targetEntries, diskEntries) {
    for (const [id, diskEntry] of Object.entries(diskEntries || {})) {
      if (!isSafeKey(id) || !diskEntry || typeof diskEntry !== "object") continue;
      const local = Object.hasOwn(targetEntries, id) ? targetEntries[id] : null;
      if (!local) {
        targetEntries[id] = structuredClone(diskEntry);
        continue;
      }
      const mergedSeen = unionFingerprints(diskEntry.seenFingerprints, local.seenFingerprints, diskEntry.progressFingerprint);
      const localObs = Number.isFinite(local.progressObservedAtMs) ? local.progressObservedAtMs : null;
      const diskObs = Number.isFinite(diskEntry.progressObservedAtMs) ? diskEntry.progressObservedAtMs : null;
      const maxObs = localObs != null && diskObs != null ? Math.max(localObs, diskObs) : (localObs ?? diskObs);

      if (diskEntry.progressFingerprint === local.progressFingerprint) {
        local.attempts = Math.max(local.attempts || 0, diskEntry.attempts || 0);
        local.circuitOpen = Boolean(local.circuitOpen || diskEntry.circuitOpen);
        if (Number.isFinite(diskEntry.lastAttemptMs) && (!Number.isFinite(local.lastAttemptMs) || diskEntry.lastAttemptMs > local.lastAttemptMs)) {
          local.lastAttemptMs = diskEntry.lastAttemptMs;
          local.lastReason = diskEntry.lastReason ?? local.lastReason;
        }
        const clearedAt = Math.max(
          Number.isFinite(local.failureClearedAtMs) ? local.failureClearedAtMs : 0,
          Number.isFinite(diskEntry.failureClearedAtMs) ? diskEntry.failureClearedAtMs : 0,
        );
        local.failureClearedAtMs = clearedAt > 0 ? clearedAt : null;
        const validLocalObs =
          Number.isFinite(local.firstObservedFailureMs) && local.firstObservedFailureMs > clearedAt
            ? local.firstObservedFailureMs
            : null;
        const validDiskObs =
          Number.isFinite(diskEntry.firstObservedFailureMs) && diskEntry.firstObservedFailureMs > clearedAt
            ? diskEntry.firstObservedFailureMs
            : null;
        local.firstObservedFailureMs =
          validLocalObs != null && validDiskObs != null
            ? Math.min(validLocalObs, validDiskObs)
            : validLocalObs ?? validDiskObs;
        local.progressObservedAtMs = maxObs;
        local.seenFingerprints = unionFingerprints(mergedSeen, null, local.progressFingerprint);
      } else {
        const localStrictlyNewerEvidence =
          localObs != null && (diskObs == null || localObs > diskObs);
        const diskStrictlyNewerEvidence =
          diskObs != null && (localObs == null || diskObs > localObs);
        const preferDisk =
          diskStrictlyNewerEvidence ||
          (!localStrictlyNewerEvidence &&
            ((diskEntry.lastAttemptMs || 0) >= (local.lastAttemptMs || 0) ||
              (diskEntry.attempts || 0) >= (local.attempts || 0)));
        if (preferDisk) {
          const adopted = structuredClone(diskEntry);
          adopted.progressObservedAtMs = maxObs;
          adopted.seenFingerprints = unionFingerprints(mergedSeen, null, local.progressFingerprint);
          targetEntries[id] = adopted;
        } else {
          local.progressObservedAtMs = maxObs;
          local.seenFingerprints = unionFingerprints(mergedSeen, null, local.progressFingerprint);
        }
      }
    }
  }

  async function syncPolicyFromStore() {
    const disk = normalizeStoreData(await store?.load?.(null));
    if (!disk) return;
    state.policy = disk.policy;
    mergeEntries(state.entries, disk.entries);
    state.history = mergeHistory(state.history, disk.history);
  }

  async function rollbackCancelledAttempt(sessionId, attemptId, { priorAttempts, priorLastAttemptMs, priorReason }) {
    if (!isSafeKey(sessionId)) return null;
    if (!store?.save) {
      const local = Object.hasOwn(state.entries, sessionId) ? state.entries[sessionId] : null;
      if (local && local.pendingAttemptId === attemptId) {
        local.attempts = priorAttempts;
        local.lastAttemptMs = priorLastAttemptMs;
        local.lastReason = priorReason ?? null;
        local.pendingAttemptId = null;
      }
      state.history = state.history.filter((item) => item.attemptId !== attemptId);
      return local;
    }
    return withStoreLock(async () => {
      const disk = normalizeStoreData(await store.load(null));
      if (disk) {
        state.policy = disk.policy;
        mergeEntries(state.entries, disk.entries);
        state.history = mergeHistory(state.history, disk.history);
        const diskTarget = Object.hasOwn(disk.entries, sessionId) ? disk.entries[sessionId] : null;
        if (diskTarget && diskTarget.pendingAttemptId && diskTarget.pendingAttemptId !== attemptId) {
          // A newer attempt was already recorded by another active leader; preserve that newer accounting!
          state.entries[sessionId] = structuredClone(diskTarget);
          state.history = state.history.filter((item) => item.attemptId !== attemptId).slice(-50);
          await store.save(state);
          return state.entries[sessionId];
        }
      }
      const target = Object.hasOwn(state.entries, sessionId) ? state.entries[sessionId] : null;
      if (target && target.pendingAttemptId === attemptId) {
        target.attempts = priorAttempts;
        target.lastAttemptMs = priorLastAttemptMs;
        target.lastReason = priorReason ?? null;
        target.pendingAttemptId = null;
      }
      state.history = state.history.filter((item) => item.attemptId !== attemptId);
      await store.save(state);
      return state.entries[sessionId];
    });
  }

  async function persist({ preservePolicy = false } = {}) {
    if (!store?.save) return;
    await withStoreLock(async () => {
      const disk = normalizeStoreData(await store?.load?.(null));
      if (disk) {
        if (!preservePolicy) state.policy = disk.policy;
        mergeEntries(state.entries, disk.entries);
        state.history = mergeHistory(state.history, disk.history);
      }
      await store.save(state);
    });
  }

  function setPolicy(nextPolicy) {
    return serialize(async () => {
      if (!POLICIES.has(nextPolicy)) {
        throw new Error(`Invalid recovery policy: ${String(nextPolicy)}`);
      }
      await withStoreLock(async () => {
        const disk = normalizeStoreData(await store?.load?.(null));
        if (disk) {
          // Adopt authoritative persisted retry/breaker entries on policy-only writes so a follower never clobbers leader state.
          state.entries = createEntryMap(disk.entries);
          state.history = structuredClone(disk.history);
        }
        state.policy = nextPolicy;
        await store?.save?.(state);
      });
      return state.policy;
    });
  }

  function evaluate(sessions = [], { canDispatch = () => true } = {}) {
    return serialize(async () => {
      await syncPolicyFromStore();
      const currentMs = now();
      let dirty = false;
      const evaluations = Object.create(null);

      for (const session of sessions) {
        if (!session?.id || !isSafeKey(session.id)) continue;
        const observedMs = parseObservedMs(session);
        const truncated = Boolean(session.progressIncomplete || session.taskProgress?.truncated);
        const prev = Object.hasOwn(state.entries, session.id)
          ? state.entries[session.id]
          : {
          attempts: 0,
          circuitOpen: false,
          lastAttemptMs: null,
          firstObservedFailureMs: null,
          failureClearedAtMs: null,
          progressFingerprint: truncated ? null : (session.progressFingerprint || null),
          progressObservedAtMs: truncated ? null : observedMs,
          seenFingerprints: !truncated && session.progressFingerprint ? [session.progressFingerprint] : [],
          lastReason: null,
        };

        if (applyProgressObservation(prev, session.progressFingerprint || null, observedMs, truncated, currentMs)) {
          dirty = true;
        }

        const probeObserved = prev.firstObservedFailureMs ?? currentMs;
        const classified = classifyRecoveryCandidate(session, currentMs, {
          graceMs,
          zombieThresholdMs,
          observedAtMs: probeObserved,
        });

        if (classified.hasSignal) {
          if (prev.firstObservedFailureMs == null) {
            const candidateObs = Number.isFinite(session.failedAtMs) ? session.failedAtMs : currentMs;
            prev.firstObservedFailureMs =
              Number.isFinite(prev.failureClearedAtMs) && candidateObs <= prev.failureClearedAtMs
                ? currentMs
                : candidateObs;
            dirty = true;
          }
        } else if (prev.firstObservedFailureMs != null) {
          prev.firstObservedFailureMs = null;
          prev.failureClearedAtMs = currentMs;
          dirty = true;
        }

        evaluations[session.id] = {
          ...classified,
          attempts: prev.attempts,
          maxRetries,
          circuitOpen: prev.circuitOpen,
        };

        const modeAllowed =
          state.policy === "all_active" ||
          (state.policy === "autopilot_only" && session.mode === "autopilot");

        if (classified.autoEligible && state.policy !== "off" && modeAllowed && isLeader() && canDispatch()) {
          if (prev.circuitOpen || prev.attempts >= maxRetries) {
            if (!prev.circuitOpen) {
              prev.circuitOpen = true;
              dirty = true;
            }
            evaluations[session.id].circuitOpen = true;
          } else {
            const requiredWait = prev.attempts === 0 ? 0 : baseBackoffMs * 2 ** (prev.attempts - 1);
            const sinceLast = prev.lastAttemptMs == null ? Infinity : currentMs - prev.lastAttemptMs;
            if (sinceLast >= requiredWait && canDispatch()) {
              const sessionLease = acquireSessionLease
                ? await Promise.resolve(acquireSessionLease(session.id)).catch(() => null)
                : null;
              if (acquireSessionLease && !sessionLease) {
                state.entries[session.id] = prev;
                continue;
              }
              try {
                const prompt = buildRecoveryPrompt(session, classified);
                const attemptId = `${session.id}:${currentMs}:${Math.random().toString(36).slice(2, 8)}`;
                let claim = null;
                try {
                  claim = await withStoreLock(async () => {
                    const disk = normalizeStoreData(await store?.load?.(null));
                    if (disk) {
                      state.policy = disk.policy;
                      mergeEntries(state.entries, disk.entries);
                      state.history = mergeHistory(state.history, disk.history);
                    }
                    const diskEntry = disk && Object.hasOwn(disk.entries, session.id) ? disk.entries[session.id] : null;
                    const latest = diskEntry ? structuredClone(diskEntry) : prev;
                    applyProgressObservation(latest, session.progressFingerprint || null, observedMs, truncated, currentMs);
                    state.entries[session.id] = latest;
                    const latestModeAllowed =
                      state.policy === "all_active" ||
                      (state.policy === "autopilot_only" && session.mode === "autopilot");
                    if (state.policy === "off" || !latestModeAllowed || !isLeader() || !canDispatch()) {
                      return { claimed: false, entry: latest };
                    }
                    if (latest.circuitOpen || latest.attempts >= maxRetries) {
                      if (!latest.circuitOpen) {
                        latest.circuitOpen = true;
                        state.entries[session.id] = latest;
                        await store?.save?.(state);
                      }
                      return { claimed: false, entry: latest };
                    }
                    const latestWait = latest.attempts === 0 ? 0 : baseBackoffMs * 2 ** (latest.attempts - 1);
                    const latestSince = latest.lastAttemptMs == null ? Infinity : currentMs - latest.lastAttemptMs;
                    if (latestSince < latestWait) {
                      return { claimed: false, entry: latest };
                    }
                    const priorAttempts = latest.attempts;
                    const priorLastAttemptMs = latest.lastAttemptMs;
                    const priorReason = latest.lastReason ?? null;
                    latest.attempts += 1;
                    latest.lastAttemptMs = currentMs;
                    latest.lastReason = classified.reason;
                    latest.pendingAttemptId = attemptId;
                    state.entries[session.id] = latest;
                    state.history.push({
                      attemptId,
                      sessionId: session.id,
                      at: new Date(currentMs).toISOString(),
                      attempt: latest.attempts,
                      mode: "auto",
                      reason: classified.reason,
                    });
                    if (state.history.length > 50) state.history = state.history.slice(-50);
                    await store?.save?.(state);
                    dirty = false;
                    return {
                      claimed: true,
                      entry: latest,
                      priorAttempts,
                      priorLastAttemptMs,
                      priorReason,
                    };
                  });
                } catch (lockError) {
                  if (lockError instanceof StoreLockTimeoutError) {
                    state.entries[session.id] = prev;
                    continue;
                  }
                  throw lockError;
                }

                const claimedEntry = claim.entry;
                evaluations[session.id].attempts = claimedEntry.attempts;
                evaluations[session.id].circuitOpen = Boolean(claimedEntry.circuitOpen);
                if (!claim.claimed) {
                  state.entries[session.id] = claimedEntry;
                  continue;
                }

                // Recheck leader, policy, and active-viewer cancellation after async persistence before dispatching!
                const stillAllowed =
                  state.policy !== "off" &&
                  (state.policy === "all_active" || (state.policy === "autopilot_only" && session.mode === "autopilot")) &&
                  isLeader() &&
                  canDispatch();
                if (!stillAllowed) {
                  const rolledBack = await rollbackCancelledAttempt(session.id, attemptId, {
                    priorAttempts: claim.priorAttempts,
                    priorLastAttemptMs: claim.priorLastAttemptMs,
                    priorReason: claim.priorReason,
                  });
                  evaluations[session.id].attempts = rolledBack?.attempts ?? claim.priorAttempts;
                  continue;
                }

                claimedEntry.pendingAttemptId = null;
                try {
                  await recoverSession({
                    sessionId: session.id,
                    prompt,
                    attempt: claimedEntry.attempts,
                    reason: classified.reason,
                    manual: false,
                  });
                } catch (dispatchError) {
                  evaluations[session.id].dispatchError = String(dispatchError?.message || dispatchError).slice(0, 200);
                }
                state.entries[session.id] = claimedEntry;
                continue;
              } finally {
                await sessionLease?.close?.().catch(() => {});
              }
            }
          }
        }

        state.entries[session.id] = prev;
      }

      if (dirty) {
        try {
          await persist();
        } catch (lockError) {
          if (!(lockError instanceof StoreLockTimeoutError)) throw lockError;
        }
      }
      return evaluations;
    });
  }

  function triggerManual(session) {
    return serialize(async () => {
      if (!session?.id || !isSafeKey(session.id)) throw new Error("Target session is required");
      if (session.surface === "cli") {
        const safeId = isSafeKey(String(session.id)) && SAFE_SESSION_ID.test(String(session.id)) ? session.id : "<session-id>";
        throw new Error(`Standalone CLI sessions must be resumed in a terminal: copilot --resume ${safeId}`);
      }
      if (isAwaitingOperator(session)) {
        throw new Error("Session is waiting on operator input or approval; resolve the pending prompt first.");
      }
      if (session.rootCancelled) {
        throw new Error("Session turn was cancelled by the operator; send an explicit message in the composer to resume.");
      }
      const sessionLease = acquireSessionLease
        ? await Promise.resolve(acquireSessionLease(session.id)).catch(() => null)
        : null;
      if (acquireSessionLease && !sessionLease) {
        throw new Error("Recovery is already in progress for this session.");
      }
      try {
        const currentMs = now();
        const classified = classifyRecoveryCandidate(session, currentMs, { graceMs: 0, zombieThresholdMs });
        if (classified.action === "attention_only") {
          throw new Error(classified.reason || "Session has a non-retryable blocker");
        }
        const prompt = buildRecoveryPrompt(session, classified);
        const attemptId = `${session.id}:${currentMs}:${Math.random().toString(36).slice(2, 8)}`;
        const claimed = await withStoreLock(async () => {
          const disk = normalizeStoreData(await store?.load?.(null));
          if (disk) {
            state.policy = disk.policy;
            mergeEntries(state.entries, disk.entries);
            state.history = mergeHistory(state.history, disk.history);
          }
          const prev = Object.hasOwn(state.entries, session.id)
            ? state.entries[session.id]
            : {
            attempts: 0,
            circuitOpen: false,
            lastAttemptMs: null,
            firstObservedFailureMs: null,
            progressFingerprint: session.progressFingerprint || null,
          };
          prev.circuitOpen = false;
          prev.attempts += 1;
          prev.lastAttemptMs = currentMs;
          state.entries[session.id] = prev;
          state.history.push({
            attemptId,
            sessionId: session.id,
            at: new Date(currentMs).toISOString(),
            attempt: prev.attempts,
            mode: "manual",
            reason: classified.reason || "Manual operator recovery wake",
          });
          if (state.history.length > 50) state.history = state.history.slice(-50);
          await store?.save?.(state);
          return prev;
        });
        await recoverSession({
          sessionId: session.id,
          prompt,
          attempt: claimed.attempts,
          reason: classified.reason || "Manual operator recovery wake",
          manual: true,
        });
        return { ok: true, sessionId: session.id, attempt: claimed.attempts };
      } finally {
        await sessionLease?.close?.().catch(() => {});
      }
    });
  }

  return {
    getPolicy: () => state.policy,
    setPolicy,
    evaluate,
    triggerManual,
    snapshot: () => structuredClone(state),
  };
}

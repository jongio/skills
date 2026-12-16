const SAFE_SESSION_ID = /^[A-Za-z0-9._-]{1,128}$/;
const RESERVED_OBJECT_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const isSafeKey = (key) => typeof key === "string" && key.length > 0 && !RESERVED_OBJECT_KEYS.has(key);

const NON_RETRYABLE_RE =
  /\b(401|403|unauthorized|forbidden|oauth|mcp\b[\s\S]{0,40}auth|token\s+expired|sign[\s-]?in|quota|billing|insufficient|trust|untrusted|user\s+cancel|cancelled|canceled|aborted|abort)\b/i;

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
  { graceMs = 60_000, zombieThresholdMs = 900_000 } = {},
) {
  if (!session || typeof session !== "object") {
    return { action: "none", autoEligible: false, reason: null, hasSignal: false };
  }
  if (session.rootCancelled) {
    return { action: "none", autoEligible: false, reason: "Session turn was cancelled by operator", hasSignal: false };
  }
  if (isAwaitingOperator(session)) {
    return { action: "none", autoEligible: false, reason: "Waiting on operator input or approval", hasSignal: false };
  }

  const failedSubagents = Array.isArray(session.failedSubagents) ? session.failedSubagents : [];
  const errorText = [
    session.interruptionReason,
    session.lastError?.message,
    ...failedSubagents.map((sub) => sub?.error),
  ]
    .filter((part) => typeof part === "string" && part.trim())
    .join(" - ");

  if (errorText && NON_RETRYABLE_RE.test(errorText)) {
    return {
      action: "attention_only",
      autoEligible: false,
      hasSignal: true,
      reason: `Non-retryable blocker: ${errorText.slice(0, 240)}`,
    };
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

  if (Number.isFinite(session.failedAtMs) && currentMs - session.failedAtMs < graceMs) {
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
    autoEligible: false,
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
    return `Manual recovery check: subagent (${names}) failed and this session became idle with unfinished tasks. Inspect current task and workspace state before resuming remaining work.`;
  }
  return "Manual recovery check: the previous turn stopped unexpectedly while canonical tasks remain incomplete. Verify git status and SQL todos first, then continue safely from the last verified state.";
}

export async function createRecoveryWatchdog({
  store,
  now = Date.now,
  graceMs = 60_000,
  zombieThresholdMs = 900_000,
  recoverSession = async () => {},
} = {}) {
  const loaded = await store?.load?.(null);
  const history = Array.isArray(loaded?.history) ? structuredClone(loaded.history.slice(-50)) : [];
  const attemptsBySession = Object.create(null);
  if (loaded?.attemptsBySession && typeof loaded.attemptsBySession === "object") {
    for (const [sid, count] of Object.entries(loaded.attemptsBySession)) {
      if (isSafeKey(sid) && Number.isInteger(count) && count > 0) attemptsBySession[sid] = count;
    }
  }
  for (const item of history) {
    if (!item?.sessionId || !isSafeKey(item.sessionId)) continue;
    const prev = attemptsBySession[item.sessionId] || 0;
    const observed = Number.isInteger(item.attempt) && item.attempt > 0 ? item.attempt : prev + 1;
    attemptsBySession[item.sessionId] = Math.max(prev, observed);
  }
  const inFlight = new Set();

  async function evaluate(sessions = []) {
    const currentMs = now();
    const evaluations = Object.create(null);
    for (const session of sessions) {
      if (!session?.id || !isSafeKey(session.id)) continue;
      evaluations[session.id] = classifyRecoveryCandidate(session, currentMs, {
        graceMs,
        zombieThresholdMs,
      });
    }
    return evaluations;
  }

  async function triggerManual(session) {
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
    if (inFlight.has(session.id)) {
      throw new Error("Recovery is already in progress for this session.");
    }
    inFlight.add(session.id);
    try {
      const currentMs = now();
      const classified = classifyRecoveryCandidate(session, currentMs, { graceMs: 0, zombieThresholdMs });
      if (classified.action === "attention_only") {
        throw new Error(classified.reason || "Session has a non-retryable blocker");
      }
      const prompt = buildRecoveryPrompt(session, classified);
      const attempt = (attemptsBySession[session.id] || 0) + 1;
      await recoverSession({
        sessionId: session.id,
        prompt,
        attempt,
        reason: classified.reason || "Manual operator recovery wake",
        manual: true,
      });
      attemptsBySession[session.id] = attempt;
      history.push({
        sessionId: session.id,
        at: new Date(currentMs).toISOString(),
        attempt,
        mode: "manual",
        reason: classified.reason || "Manual operator recovery wake",
      });
      if (history.length > 50) history.splice(0, history.length - 50);
      let warning = null;
      try {
        await store?.save?.({ version: 1, history, attemptsBySession: { ...attemptsBySession } });
      } catch (err) {
        warning = `Recovery wake sent, but history persistence failed: ${err?.message || String(err)}`;
      }
      return warning
        ? { ok: true, sessionId: session.id, attempt, warning }
        : { ok: true, sessionId: session.id, attempt };
    } finally {
      inFlight.delete(session.id);
    }
  }

  return {
    evaluate,
    triggerManual,
    snapshot: () => structuredClone({ version: 1, history, attemptsBySession: { ...attemptsBySession } }),
  };
}

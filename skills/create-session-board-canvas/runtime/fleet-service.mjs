
import { createGithubBuildsClient } from "./github-builds.mjs";
import { randomUUID } from "node:crypto";
import { createInbox, savedItems, threadTag } from "./inbox.mjs";
import { progressInputSchema } from "./host.mjs";
import { validate } from "./canvas-kit/validate.mjs";
import { buildProjectOverview, resolveScopedRepoTargets } from "./project-overview.mjs";
import { createRepoProbe } from "./repo-probe.mjs";
import {
  buildPullRequestDeepLink,
  buildSessionDeepLink,
  buildSessionDetailDeepLink,
  buildSessionRestartDeepLink,
  isSafeSessionId,
  isRepoFullName,
  safeDeepLinkUrl,
} from "./web/deeplinks.mjs";

const DELIVERY_MODES = new Set(["immediate", "enqueue"]);
const SESSION_MODES = new Set(["plan", "interactive", "autopilot"]);

function extractJsonPayload(raw) {
  if (raw == null) return null;
  if (Array.isArray(raw)) return raw;
  if (typeof raw === "object") {
    if (raw.resultType && raw.resultType !== "success") {
      throw new Error(String(raw.error || raw.textResultForLlm || "Host tool call failed"));
    }
    if (typeof raw.textResultForLlm === "string") {
      return extractJsonPayload(raw.textResultForLlm);
    }
    return raw;
  }
  const text = String(raw).trim();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    const startArr = text.indexOf("[");
    const startObj = text.indexOf("{");
    const candidates = [startArr, startObj].filter((idx) => idx >= 0).sort((a, b) => a - b);
    for (const idx of candidates) {
      try {
        return JSON.parse(text.slice(idx));
      } catch {
        /* try next JSON start */
      }
    }
    return { text };
  }
}

function asArray(payload, ...keys) {
  if (Array.isArray(payload)) return payload;
  if (payload && typeof payload === "object") {
    for (const key of keys) {
      if (Array.isArray(payload[key])) return payload[key];
    }
  }
  return [];
}

function computeLeafMetrics(todos = [], hierarchy = [], { truncated = false } = {}) {
  const validTodos = Array.isArray(todos) ? todos.filter((t) => t && typeof t.id === "string" && t.id) : [];
  if (validTodos.length === 0) {
    return { done: 0, total: 0, incomplete: truncated ? 1 : 0, percent: null, truncated: Boolean(truncated) };
  }
  const byId = new Set(validTodos.map((t) => t.id));
  const parentWithValidChild = new Set();
  for (const entry of Array.isArray(hierarchy) ? hierarchy : []) {
    if (!entry?.parentId || !Array.isArray(entry.childIds)) continue;
    if (entry.childIds.some((childId) => byId.has(childId))) {
      parentWithValidChild.add(entry.parentId);
    }
  }
  const leaves = validTodos.filter((t) => !parentWithValidChild.has(t.id));
  const done = leaves.filter((t) => t.status === "done").length;
  const total = leaves.length;
  if (truncated) {
    return {
      done,
      total,
      incomplete: Math.max(1, total - done),
      percent: null,
      truncated: true,
    };
  }
  return {
    done,
    total,
    incomplete: Math.max(0, total - done),
    percent: total > 0 ? Math.floor((done * 100) / total) : null,
    truncated: false,
  };
}

function extractActivityStatus(raw) {
  if (typeof raw === "string") return raw.trim().toLowerCase();
  if (raw && typeof raw === "object") {
    if (raw.waiting_on) return "waiting";
    if (typeof raw.status === "string" && raw.status.trim()) {
      return raw.status.trim().toLowerCase();
    }
  }
  return "";
}

function extractBusyDurationMs(st) {
  if (Number.isFinite(st?.busy_duration_ms)) return st.busy_duration_ms;
  if (Number.isFinite(st?.activity?.busy_for_seconds)) {
    return Math.round(st.activity.busy_for_seconds * 1000);
  }
  return null;
}

function normalizeAwaitingInput(raw) {
  if (!raw || typeof raw !== "object") return null;
  const requestId = String(raw.request_id || raw.requestId || "").trim();
  const questions = Array.isArray(raw.questions) ? raw.questions.filter((q) => q && typeof q === "object") : [];
  const singleQuestion = questions.length === 1 ? questions[0] : null;
  const multiQuestion = questions.length > 1;
  const question = String(
    raw.question || raw.prompt || raw.message || singleQuestion?.text || questions[0]?.text || "",
  ).trim();
  if (!question && !requestId) return null;
  const rawChoices = Array.isArray(raw.choices)
    ? raw.choices
    : Array.isArray(singleQuestion?.choices)
      ? singleQuestion.choices
      : [];
  const choices = rawChoices.map((c) => String(c));
  const isElicitation = Boolean(raw.is_elicitation || raw.kind === "elicitation" || raw.mcp_server);
  const explicitFreeform =
    raw.allow_freeform !== undefined
      ? Boolean(raw.allow_freeform)
      : raw.allowFreeform !== undefined
        ? Boolean(raw.allowFreeform)
        : singleQuestion?.allow_freeform !== undefined
          ? Boolean(singleQuestion.allow_freeform)
          : undefined;
  const allowFreeform = explicitFreeform !== undefined ? explicitFreeform : choices.length === 0;
  return {
    requestId,
    question: question || "Input required",
    choices,
    allowFreeform,
    isElicitation,
    multiQuestion,
  };
}

function normalizePendingPlan(raw) {
  if (!raw || typeof raw !== "object") return null;
  const requestId = String(raw.request_id || raw.requestId || "").trim();
  const summary = String(raw.summary || raw.plan_summary || "").trim();
  if (!requestId && !summary) return null;
  return {
    requestId,
    summary: summary || "Plan awaiting review.",
  };
}

function normalizeRepoSlug(raw) {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return isRepoFullName(trimmed) ? trimmed : null;
}

function normalizeCachedPr(cached) {
  if (!cached || typeof cached !== "object") return null;
  // Support canonical pr-statusline/pr-cache.json format: { info: { state, title, mergedAt, statusCheckRollup }, checkedAt, lastError }
  if ("info" in cached || "checkedAt" in cached || "lastError" in cached) {
    const info = cached.info && typeof cached.info === "object" ? cached.info : null;
    if (!info) {
      return {
        state: null,
        title: null,
        headRefOid: null,
        ciStatus: "unknown",
        ciPassed: null,
        ciTotal: null,
        checkedAt: Number.isFinite(cached.checkedAt) ? cached.checkedAt : null,
        stale: Boolean(cached.lastError),
      };
    }
    const rawState = String(info.state || "").toUpperCase();
    const state = rawState === "MERGED" || info.mergedAt ? "MERGED" : rawState === "CLOSED" ? "CLOSED" : rawState === "OPEN" ? "OPEN" : null;
    const checks = Array.isArray(info.statusCheckRollup) ? info.statusCheckRollup : null;
    let ciStatus = "unknown";
    let ciPassed = null;
    let ciTotal = null;
    if (checks && checks.length > 0 && !cached.lastError) {
      let passed = 0;
      let running = 0;
      let failed = 0;
      let unknown = 0;
      for (const check of checks) {
        const conclusion = String(check?.conclusion ?? "").toUpperCase();
        const status = String(check?.status ?? "").toUpperCase();
        const checkState = String(check?.state ?? "").toUpperCase();
        if (
          ["IN_PROGRESS", "QUEUED", "PENDING", "WAITING", "REQUESTED"].includes(status) ||
          checkState === "PENDING" ||
          (status && status !== "COMPLETED" && !conclusion)
        ) {
          running += 1;
        } else if (
          ["FAILURE", "ERROR", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE"].includes(conclusion) ||
          ["FAILURE", "ERROR"].includes(checkState)
        ) {
          failed += 1;
        } else if (["SUCCESS", "NEUTRAL", "SKIPPED"].includes(conclusion) || checkState === "SUCCESS") {
          passed += 1;
        } else {
          unknown += 1;
        }
      }
      const total = checks.length;
      ciPassed = passed;
      ciTotal = total;
      ciStatus = running > 0 ? "running" : failed > 0 ? "failed" : unknown > 0 ? "unknown" : "passed";
    }
    const headFromCommits = info.commits?.nodes?.[0]?.commit?.oid;
    const rawHead = info.headRefOid || info.headOid || headFromCommits || null;
    return {
      state,
      title: typeof info.title === "string" && info.title.trim() ? info.title.trim() : null,
      headRefOid: typeof rawHead === "string" && rawHead.trim() ? rawHead.trim().toLowerCase() : null,
      ciStatus,
      ciPassed,
      ciTotal,
      checkedAt: Number.isFinite(cached.checkedAt) ? cached.checkedAt : null,
      stale: Boolean(cached.lastError),
    };
  }
  return {
    state: typeof cached.state === "string" ? cached.state.toUpperCase() : null,
    title: typeof cached.title === "string" ? cached.title : null,
    headRefOid: typeof cached.headRefOid === "string" && cached.headRefOid.trim() ? cached.headRefOid.trim().toLowerCase() : null,
    ciStatus: cached.status || cached.ciStatus || "unknown",
    ciPassed: cached.passed ?? null,
    ciTotal: cached.total ?? null,
    checkedAt: null,
    stale: false,
  };
}

function mergeSubagentRecords(boardAgents = [], tailAgents = []) {
  const merged = new Map();
  for (const agent of Array.isArray(boardAgents) ? boardAgents : []) {
    if (!agent?.id || agent.role === "primary" || agent.id === "primary") continue;
    merged.set(String(agent.id), {
      id: String(agent.id),
      name: String(agent.name || agent.id),
      state: String(agent.state || "unknown"),
      error: typeof agent.error === "string" && agent.error ? agent.error : null,
      updatedAt: typeof agent.updatedAt === "string" ? agent.updatedAt : null,
    });
  }
  for (const tail of Array.isArray(tailAgents) ? tailAgents : []) {
    if (!tail?.id || tail.id === "primary") continue;
    const id = String(tail.id);
    const existing = merged.get(id);
    if (!existing) {
      merged.set(id, {
        id,
        name: String(tail.name || id),
        state: String(tail.state || "working"),
        error: typeof tail.error === "string" && tail.error ? tail.error : null,
        updatedAt: typeof tail.updatedAt === "string" ? tail.updatedAt : null,
      });
      continue;
    }
    const existingMs = existing.updatedAt ? Date.parse(existing.updatedAt) : NaN;
    const tailMs = tail.updatedAt ? Date.parse(tail.updatedAt) : NaN;
    const tailIsNewerOrSame = !Number.isFinite(existingMs) || (Number.isFinite(tailMs) && tailMs >= existingMs);
    if (tailIsNewerOrSame) {
      existing.state = String(tail.state || existing.state);
      if (tail.updatedAt) existing.updatedAt = tail.updatedAt;
    }
    if (existing.state === "failed" && !existing.error && typeof tail.error === "string" && tail.error) {
      existing.error = tail.error;
    } else if (existing.state !== "failed") {
      existing.error = null;
    }
  }
  return [...merged.values()];
}

function enrichPrList(catalogEntry, localEntry, prCache = {}) {
  const byUrl = new Map();
  const catUrl = catalogEntry?.pr_url || catalogEntry?.pull_request_url || catalogEntry?.created_pr_html_url || null;
  const catRepo = normalizeRepoSlug(
    catalogEntry?.created_pr_repo || catalogEntry?.repo_full_name || catalogEntry?.project_repo || catalogEntry?.repository || localEntry?.repository,
  );
  const catNum = Number(catalogEntry?.pr_number || catalogEntry?.pull_request_number || catalogEntry?.created_pr_number || 0);
  const synthesizedCatUrl = catUrl || (catRepo && catNum > 0 ? `https://github.com/${catRepo}/pull/${catNum}` : null);
  const catHead = typeof catalogEntry?.pr_head_sha === "string" && catalogEntry.pr_head_sha.trim()
    ? catalogEntry.pr_head_sha.trim().toLowerCase()
    : null;
  const catState = typeof catalogEntry?.pr_state === "string" && catalogEntry.pr_state.trim()
    ? catalogEntry.pr_state.trim().toUpperCase()
    : null;
  const catTitle = typeof catalogEntry?.pr_title === "string" && catalogEntry.pr_title.trim()
    ? catalogEntry.pr_title.trim()
    : null;

  function buildReconciledPr({ url, reference, boardPr = null, matchesCatalog = false }) {
    const rawCached = prCache[url] || (reference ? prCache[reference] : null) || null;
    const cached = normalizeCachedPr(rawCached);
    const boardHead = typeof boardPr?.headRefOid === "string" && boardPr.headRefOid.trim()
      ? boardPr.headRefOid.trim().toLowerCase()
      : null;
    const boardObservedMs = boardPr?.ci?.observedAt ? Date.parse(boardPr.ci.observedAt) : NaN;
    const cacheNewerThanBoard =
      cached &&
      !cached.stale &&
      cached.checkedAt != null &&
      (!Number.isFinite(boardObservedMs) || cached.checkedAt >= boardObservedMs);

    const selectedHead =
      (matchesCatalog && catHead) ||
      (cacheNewerThanBoard && cached?.headRefOid ? cached.headRefOid : null) ||
      boardHead ||
      cached?.headRefOid ||
      null;

    // State reconciliation: prefer explicit catalog state, then terminal/newer non-stale cache state, then board state.
    const boardState = typeof boardPr?.state === "string" ? boardPr.state.toUpperCase() : null;
    const cachedTerminalUpgrade =
      cached && !cached.stale && cached.state && (cached.state === "MERGED" || cached.state === "CLOSED");
    const state =
      (matchesCatalog && catState) ||
      (cached && !cached.stale && cached.state && (cacheNewerThanBoard || cachedTerminalUpgrade || !boardState) ? cached.state : null) ||
      boardState ||
      "OPEN";

    const title =
      (matchesCatalog && catTitle) ||
      (cached && !cached.stale && cached.title && (cacheNewerThanBoard || !boardPr?.title) ? cached.title : null) ||
      boardPr?.title ||
      reference ||
      "Pull request";

    // Strict head-verified CI selection: reuse CI only when its recorded head matches selectedHead!
    const cacheHeadMatches = Boolean(
      cached &&
      !cached.stale &&
      selectedHead &&
      cached.headRefOid &&
      cached.headRefOid === selectedHead,
    );
    const boardCiHead = typeof boardPr?.ci?.headRefOid === "string" ? boardPr.ci.headRefOid.trim().toLowerCase() : null;
    const boardHeadMatches = Boolean(selectedHead && boardCiHead && boardCiHead === selectedHead);

    let ciStatus = "unknown";
    let ciPassed = null;
    let ciTotal = null;
    if (cacheHeadMatches && (!boardHeadMatches || cacheNewerThanBoard)) {
      ciStatus = cached.ciStatus || "unknown";
      ciPassed = cached.ciPassed ?? null;
      ciTotal = cached.ciTotal ?? null;
    } else if (boardHeadMatches) {
      ciStatus = boardPr.ci?.status || "unknown";
      ciPassed = boardPr.ci?.passed ?? null;
      ciTotal = boardPr.ci?.total ?? null;
    }

    const parts = catRepo ? catRepo.split("/") : [];
    const parsedNum = Number((url.match(/\/pull\/([1-9]\d*)/) || [])[1] || (matchesCatalog ? catNum : 0));
    const observedAtMs =
      cacheHeadMatches && Number.isFinite(cached?.checkedAt)
        ? cached.checkedAt
        : boardHeadMatches && Number.isFinite(boardObservedMs)
          ? boardObservedMs
          : null;
    return {
      url,
      deepLink: parts.length === 2 && parsedNum > 0 ? buildPullRequestDeepLink({ owner: parts[0], repo: parts[1], number: parsedNum }) : null,
      reference: reference || url,
      title: String(title).trim(),
      state,
      headRefOid: selectedHead,
      observedAtMs,
      ciStatus,
      ciPassed,
      ciTotal,
      stale: Boolean(cached?.stale),
    };
  }

  const boardPrs = localEntry?.board?.references?.prs;
  if (Array.isArray(boardPrs)) {
    for (const pr of boardPrs) {
      if (pr?.url) {
        byUrl.set(
          pr.url,
          buildReconciledPr({
            url: pr.url,
            reference: pr.reference || pr.url,
            boardPr: pr,
            matchesCatalog: Boolean(synthesizedCatUrl && pr.url === synthesizedCatUrl),
          }),
        );
      }
    }
  }

  if (synthesizedCatUrl && !byUrl.has(synthesizedCatUrl)) {
    byUrl.set(
      synthesizedCatUrl,
      buildReconciledPr({
        url: synthesizedCatUrl,
        reference: catRepo && catNum > 0 ? `${catRepo}#${catNum}` : synthesizedCatUrl,
        boardPr: null,
        matchesCatalog: true,
      }),
    );
  }

  return [...byUrl.values()];
}

function resolveBoardOperatorState(board, todos, rootCancelled = false) {
  if (!board || typeof board !== "object" || rootCancelled) {
    return { waiting: false, message: null, actions: [] };
  }
  const activeGoalId = board.activeGoalId || null;
  const goals = Array.isArray(board.goals) ? board.goals : [];
  const activeGoal = activeGoalId ? goals.find((goal) => goal?.id === activeGoalId) || null : null;
  const effectiveDelivery = activeGoal?.delivery || board.delivery || null;
  const awaitingMergeApproval = effectiveDelivery?.phase === "awaiting_merge_approval";

  const todoStatusById = new Map((todos || []).map((t) => [t.id, t.status]));
  for (const gt of activeGoal?.tasks || []) {
    if (gt?.id && !todoStatusById.has(gt.id)) todoStatusById.set(gt.id, gt.status);
  }
  const activeTaskIds = activeGoal && Array.isArray(activeGoal.taskIds)
    ? new Set(activeGoal.taskIds)
    : new Set(todoStatusById.keys());
  const agents = Array.isArray(board.agents) ? board.agents : [];

  const attention = Array.isArray(board.attention) ? board.attention.filter((item) => item?.message) : [];
  const reports = Array.isArray(board.operatorReports)
    ? board.operatorReports.filter((report) => {
        if (!report || report.superseded === true || report.requiresOperator !== true) return false;
        if (report.taskId && todoStatusById.get(report.taskId) === "done") return false;
        if (report.taskId && activeGoal && !activeTaskIds.has(report.taskId)) return false;
        if (!report.taskId && report.goalId === null) return true;
        if (report.goalId != null) return report.goalId === activeGoalId;
        if (!activeGoalId) return true;
        if (report.taskId) return activeTaskIds.has(report.taskId);
        return agents.some((agent) => agent?.id === report.actorId && agent.goalId === activeGoalId);
      })
    : [];

  const actions = reports.flatMap((report) => {
    const stream = [report.actorId, report.goalId, report.taskId];
    const decisions = report.decisions;
    if (Array.isArray(decisions) && !validate(progressInputSchema.properties.decisions, decisions).length &&
        new Set(decisions.map((d) => d.id)).size === decisions.length) {
      return decisions.map((d) => ({
        key: JSON.stringify([...stream, d.id]), title: d.title, steps: d.bullets, choices: d.choices,
        message: d.detail || "", version: String(report.id || report.sequence), at: report.at,
      }));
    }
    return [{ key: JSON.stringify(stream), message: report.message, reportId: report.id }];
  });
  if (awaitingMergeApproval) actions.push({ key: "merge", message: "Awaiting final merge approval." });
  for (const request of attention) actions.push({ key: request.id || request.message, message: request.message, native: true });
  return { waiting: actions.length > 0, message: actions[0]?.message || null, actions };
}

export function createFleetService({
  hostSessionId,
  inboxStore,
  executeHostTool = null,
  askHostAgent = null,
  workerClient,
  watchdog = null,
  createWatchdog = null,
  repoProbe = null,
  githubBuilds = null,
  pollIntervalMs = 5000,
  maxPollIntervalMs = 30000,
  slowRpcThresholdMs = 250,
  onChange = () => {},
  now = Date.now,
} = {}) {
  const activeViewers = new Set();
  const threads = createInbox(inboxStore, now);
  const answering = new Set();
  let viewerEpoch = 0;
  let pollTimer = null;
  let effectivePollMs = pollIntervalMs;
  let inFlightRefresh = null;
  let inFlightRefreshOverviewEpoch = -1;
  let hostToolsAvailable = Boolean(executeHostTool);
  let selectedSessionId = null;
  let stopped = false;
  let overviewActive = false;
  let overviewEpoch = 0;
  let resolvedOwnerSessionId = hostSessionId || null;
  let resolvedWatchdog = watchdog;
  let watchdogInitPromise = null;
  let stickyProjectScoped = false;
  let lastOverviewInputs = null;
  let lastRepoProbes = new Map();
  const activeRepoProbe = repoProbe || createRepoProbe({ now });
  const activeGithubBuilds = githubBuilds || createGithubBuildsClient({ now });
  const confirmedOwnedIds = new Set();
  const revokedOwnedIds = new Set();

  async function ensureWatchdog() {
    if (resolvedWatchdog) return resolvedWatchdog;
    if (!createWatchdog) return null;
    watchdogInitPromise ||= Promise.resolve(createWatchdog()).then((instance) => {
      resolvedWatchdog = instance;
      return instance;
    });
    return watchdogInitPromise;
  }

  let state = {
    revision: 0,
    lastRefresh: null,
    hostToolsAvailable,
    coordinatorScoped: false,
    projectScoped: false,
    pollIntervalMs: effectivePollMs,
    selectedSessionId: null,
    selectedDetail: null,
    recoveryHistory: [],
    summary: {
      totalSessions: 0,
      busy: 0,
      waiting: 0,
      attention: 0,
      idle: 0,
      totalProjects: 0,
    },
    projects: [],
    sessions: [],
    inbox: [],
    workflows: [],
    overview: null,
    error: null,
  };

  function normalizeSessionAutomations(payload) {
    if (!payload) return [];
    if (Array.isArray(payload)) return payload;
    if (typeof payload === "object") {
      if (Array.isArray(payload.automations)) return payload.automations;
      if (Array.isArray(payload.items)) return payload.items;
      if (payload.automation && typeof payload.automation === "object") return [payload.automation];
      if (payload.automation_id || payload.interval || payload.cron_expression) return [payload];
    }
    return [];
  }

  function setOverviewActive(active) {
    const next = Boolean(active);
    if (next !== overviewActive) {
      overviewEpoch += 1;
      if (!next) {
        activeRepoProbe.abort?.();
        activeGithubBuilds.abort?.();
      }
    }
    overviewActive = next;
  }

  async function safeToolCall(name, args = {}) {
    if (!executeHostTool) return { ok: false, unavailable: true, data: null };
    try {
      const raw = await executeHostTool(name, args);
      return { ok: true, unavailable: false, data: extractJsonPayload(raw) };
    } catch (error) {
      const msg = String(error?.message || error);
      if (/unknown tool|not found|unsupported|unavailable/i.test(msg)) {
        return { ok: false, unavailable: true, error: msg, data: null };
      }
      return { ok: false, unavailable: false, error: msg, data: null };
    }
  }

  function scheduleNextTick() {
    clearTimeout(pollTimer);
    pollTimer = null;
    if (stopped || activeViewers.size === 0) return;
    pollTimer = setTimeout(() => {
      if (stopped || activeViewers.size === 0) return;
      void refreshFleet().catch(() => {}).finally(() => {
        if (!stopped && activeViewers.size > 0) scheduleNextTick();
      });
    }, effectivePollMs);
    pollTimer.unref?.();
  }

  async function clearAllViewers() {
    if (activeViewers.size > 0) viewerEpoch += 1;
    inFlightRefresh = null;
    if (overviewActive) overviewEpoch += 1;
    overviewActive = false;
    activeViewers.clear();
    clearTimeout(pollTimer);
    pollTimer = null;
    activeRepoProbe.abort?.();
    activeGithubBuilds.abort?.();
    await workerClient?.stop?.().catch(() => {});
  }

  async function setViewerActive(instanceId, active) {
    if (!instanceId || stopped) return;
    if (active) {
      const activateEpoch = viewerEpoch;
      const wasEmpty = activeViewers.size === 0;
      activeViewers.add(instanceId);
      if (wasEmpty) {
        await refreshFleet();
        if (!stopped && activeViewers.size > 0 && viewerEpoch === activateEpoch) {
          scheduleNextTick();
        }
      }
    } else {
      activeViewers.delete(instanceId);
      if (activeViewers.size === 0) {
        viewerEpoch += 1;
        inFlightRefresh = null;
        if (overviewActive) overviewEpoch += 1;
        overviewActive = false;
        clearTimeout(pollTimer);
        pollTimer = null;
        activeRepoProbe.abort?.();
        activeGithubBuilds.abort?.();
        await workerClient?.stop?.().catch(() => {});
      }
    }
  }

  async function refreshFleet() {
    while (inFlightRefresh) {
      if (!overviewActive || inFlightRefreshOverviewEpoch === overviewEpoch) {
        return inFlightRefresh;
      }
      // Overview became active under a newer generation while an older refresh was running;
      // wait for the older refresh to settle, then re-check coalescing before starting a new pass.
      await inFlightRefresh.catch(() => {});
      if (stopped || activeViewers.size === 0) return structuredClone(state);
    }
    const refreshEpoch = viewerEpoch;
    const startOverviewEpoch = overviewEpoch;
    inFlightRefreshOverviewEpoch = startOverviewEpoch;
    let currentRefresh = null;
    currentRefresh = (async () => {
      const rpcStart = performance.now();
      const scanOpts = {
        prioritySessionIds: [hostSessionId, resolvedOwnerSessionId].filter(Boolean),
        ownerSessionId: resolvedOwnerSessionId,
      };
      const [localResultInitial, reposRes, catalogRes, statusRes, workflowsRes, sessionAutoRes] = await Promise.all([
        workerClient ? workerClient.scan(scanOpts).catch(() => ({ sessions: [], prCache: {}, stats: {}, unavailable: true })) : Promise.resolve({ sessions: [], prCache: {}, stats: {} }),
        safeToolCall("list_repositories"),
        safeToolCall("list_sessions_and_chats"),
        safeToolCall("get_sessions_status"),
        safeToolCall("list_workflows"),
        safeToolCall("get_session_automation"),
      ]);
      let localResult = localResultInitial;
      if (stopped || refreshEpoch !== viewerEpoch) {
        return state;
      }
      const rpcElapsed = performance.now() - rpcStart;
      if (executeHostTool) {
        if (rpcElapsed > slowRpcThresholdMs) {
          effectivePollMs = Math.min(maxPollIntervalMs, effectivePollMs * 2);
        } else {
          effectivePollMs = pollIntervalMs;
        }
      }

      hostToolsAvailable = Boolean(executeHostTool) && !(catalogRes.unavailable && statusRes.unavailable);
      const missingList = ({ ok, data }, ...keys) => !ok || !data || data.ok === false || data.success === false ||
        Boolean(data.error) || (!Array.isArray(data) && !keys.some((key) => Array.isArray(data[key])));
      const hostIncomplete = Boolean(executeHostTool &&
        (missingList(catalogRes, "sessions", "items") || missingList(statusRes, "sessions", "statuses", "items")));
      const inboxIncomplete = Boolean(localResult.unavailable || hostIncomplete);

      const repositories = asArray(reposRes.data, "repositories", "containers", "items");
      const catalogItems = asArray(catalogRes.data, "sessions", "items").map((entry) =>
        entry?.project_session_id && !entry.id && !entry.session_id ? { ...entry, id: entry.project_session_id } : entry);
      const statusItems = asArray(statusRes.data, "sessions", "statuses", "items");
      const workflows = asArray(workflowsRes.data, "workflows", "automations", "items");

      const statusById = new Map();
      for (const st of statusItems) {
        const id = String(st?.id || st?.session_id || st?.project_session_id || "");
        if (id) statusById.set(id, st);
      }

      const localById = new Map();
      for (const loc of localResult.sessions || []) {
        localById.set(loc.id, loc);
        if (loc.mcSessionId) localById.set(loc.mcSessionId, loc);
      }

      // A truncated fleet list cannot establish another owner's identity. Only
      // recover the joined session, using its runtime ID and fresh local report.
      let verifiedSelf = false;
      const self = localById.get(hostSessionId);
      if (hostIncomplete && hostSessionId && !self?.boardUnavailable && self?.board?.operatorReports?.length) {
        const detail = await safeToolCall("get_session", { project_session_id: hostSessionId });
        const current = detail.data?.session || detail.data;
        const matches = (current?.id || current?.project_session_id || current?.session_id) === hostSessionId;
        const activity = extractActivityStatus(current?.activity) || extractActivityStatus(current?.status);
        verifiedSelf = Boolean(detail.ok && !detail.data?.error && detail.data?.ok !== false && matches &&
          !current.archived_at && ["idle", "busy", "working", "waiting", "attention"].includes(activity));
        if (verifiedSelf) {
          statusById.set(hostSessionId, current);
          if (!catalogItems.some((entry) => (entry.id || entry.session_id) === hostSessionId)) {
            catalogItems.push({ id: hostSessionId, name: current.name, project_repo: current.project_repo });
          }
        }
      }
      if (stopped || refreshEpoch !== viewerEpoch) return structuredClone(state);

      // Coordinator scoping check: when get_sessions_status returns a non-empty subset smaller than catalog.
      const archived = (item) => Boolean(item?.archived_at || item?.archived === true || item?.is_archived === true);
      const unarchivedCatalog = catalogItems.filter((item) => !archived(item) && !archived(statusById.get(item.id || item.session_id)));
      const coordinatorScoped =
        statusRes.ok &&
        statusById.size > 0 &&
        unarchivedCatalog.length > statusById.size &&
        unarchivedCatalog.some((item) => {
          const id = String(item?.id || item?.session_id || "");
          return id && !statusById.has(id);
        });
      const parentOf = (item) => {
        if (!item || typeof item !== "object") return null;
        return String(item.coordinating_creator_session_id || item.parent_session_id || "").trim() || null;
      };
      const catalogById = new Map();
      for (const item of unarchivedCatalog) {
        const id = String(item?.id || item?.session_id || "");
        if (id) catalogById.set(id, item);
      }
      // A Project can itself be nested under a chat. Its workers belong to the Project.
      const isProjectRoot = (id) => catalogById.get(id)?.session_type === "agent" ||
        statusById.get(id)?.session_type === "agent" ||
        (id === hostSessionId && localResult.projectOwner?.sessionId === id && localResult.projectOwner.queue?.hasTable);
      const resolveRootCoordinator = (startId) => {
        if (!startId) return null;
        const visited = new Set([startId]);
        let current = startId;
        let ancestor = null;
        for (let depth = 0; depth < 8; depth += 1) {
          if (isProjectRoot(current)) return ancestor;
          const next = parentOf(catalogById.get(current)) || parentOf(statusById.get(current));
          if (!next) return ancestor;
          if (visited.has(next)) return null; // Cycle detected: fail closed rather than picking a cyclic node as root.
          visited.add(next);
          ancestor = next;
          current = next;
        }
        // Depth exceeded without reaching a root: fail closed if the ancestor itself still has a parent.
        const beyond = ancestor ? parentOf(catalogById.get(ancestor)) || parentOf(statusById.get(ancestor)) : null;
        return beyond ? null : ancestor;
      };
      const rootCoordinatorForHost = resolveRootCoordinator(hostSessionId);
      const isOwnedByHost = (item) => {
        if (!hostSessionId || !item || typeof item !== "object") return false;
        if (parentOf(item) === hostSessionId) return true;
        const id = String(item.id || item.session_id || item.project_session_id || "");
        return Boolean(id && resolveRootCoordinator(id) === hostSessionId);
      };
      const hasConflictingParent = (item) => {
        const parent = parentOf(item);
        if (!hostSessionId || !parent || parent === hostSessionId) return false;
        const id = String(item?.id || item?.session_id || item?.project_session_id || "");
        return resolveRootCoordinator(id) !== hostSessionId;
      };
      // Require confirmed root Project ownership before enabling sticky Project filtering;
      // a coordinated child that also spawns a sub-session is NOT the root Project coordinator.
      const hasProjectCoordinatorMetadata = Boolean(
        hostSessionId &&
        !rootCoordinatorForHost &&
        (isProjectRoot(hostSessionId) ||
          unarchivedCatalog.some(isOwnedByHost) ||
          statusItems.some(isOwnedByHost)),
      );
      if (hasProjectCoordinatorMetadata) {
        stickyProjectScoped = true;
      }
      const projectScoped = Boolean(stickyProjectScoped && hostSessionId);
      if (projectScoped) {
        confirmedOwnedIds.add(hostSessionId);
        for (const item of catalogItems) {
          const id = String(item?.id || item?.session_id || "");
          if (!id || id === hostSessionId) continue;
          if (archived(item) || archived(statusById.get(id)) || hasConflictingParent(item)) {
            confirmedOwnedIds.delete(id);
            revokedOwnedIds.add(id);
          } else if (isOwnedByHost(item)) {
            revokedOwnedIds.delete(id);
            confirmedOwnedIds.add(id);
          }
        }
        for (const st of statusItems) {
          const id = String(st?.id || st?.session_id || st?.project_session_id || "");
          if (!id || id === hostSessionId) continue;
          if (archived(st) || hasConflictingParent(st)) {
            confirmedOwnedIds.delete(id);
            revokedOwnedIds.add(id);
          } else if (revokedOwnedIds.has(id)) {
            confirmedOwnedIds.delete(id);
          } else if (isOwnedByHost(st)) {
            confirmedOwnedIds.add(id);
          }
        }
      }
      const scopedSessionIds = projectScoped ? new Set(confirmedOwnedIds) : null;
      const scopedCatalog = scopedSessionIds
        ? unarchivedCatalog.filter((item) => {
            const id = String(item?.id || item?.session_id || "");
            return Boolean(id && scopedSessionIds.has(id) && !hasConflictingParent(item));
          })
        : unarchivedCatalog;

      const mergedSessions = [];
      const externalOwners = [];
      const scopedIds = new Set(scopedCatalog.map((c) => String(c.id || c.session_id)));
      const managedRoots = new Set(unarchivedCatalog.map((c) => resolveRootCoordinator(String(c.id || c.session_id))).filter(Boolean));
      for (const [id, entry] of catalogById) {
        if (entry.session_type === "agent" || statusById.get(id)?.session_type === "agent") managedRoots.add(id);
      }
      if (hostSessionId && localResult.projectOwner?.sessionId === hostSessionId &&
          (localResult.projectOwner.config?.hasTable || localResult.projectOwner.queue?.hasTable)) {
        managedRoots.add(hostSessionId);
      }
      const consumedLocalIds = new Set();
      for (const item of catalogItems) {
        if (!archived(item) && !archived(statusById.get(item.id || item.session_id))) continue;
        const archivedId = String(item?.id || item?.session_id || "");
        if (!archivedId) continue;
        consumedLocalIds.add(archivedId);
        const archivedLocal = localById.get(archivedId);
        if (archivedLocal) {
          consumedLocalIds.add(archivedLocal.id);
          if (archivedLocal.mcSessionId) consumedLocalIds.add(archivedLocal.mcSessionId);
        }
      }

      for (const cat of unarchivedCatalog) {
        const id = String(cat?.id || cat?.session_id || "");
        if (!id) continue;
        const root = resolveRootCoordinator(id) || id;
        const external = !scopedIds.has(id);
        if (external && (!managedRoots.has(root) || !catalogById.has(root))) continue;
        const st = statusById.get(id) || null;
        const loc = localById.get(id) || null;
        if (loc) {
          consumedLocalIds.add(loc.id);
          if (loc.mcSessionId) consumedLocalIds.add(loc.mcSessionId);
        }

        const repo = normalizeRepoSlug(
          cat.repo_full_name || cat.github_repo || cat.project_repo || st?.repo_full_name || st?.project_repo || loc?.repository,
        );
        const isChat = Boolean(
          cat.type === "chat" ||
          cat.session_kind === "chat" ||
          cat.kind === "chat" ||
          (!repo && !cat.path && !loc?.cwd),
        );
        const surface = isChat ? "chat" : "desktop";

        const rawInputs = Array.isArray(st?.awaiting_inputs) && st.awaiting_inputs.length > 0
          ? st.awaiting_inputs
          : [st?.awaiting_input];
        const rawPlans = Array.isArray(st?.pending_plans) && st.pending_plans.length > 0
          ? st.pending_plans[0]
          : st?.pending_plan;

        const inputs = rawInputs.map(normalizeAwaitingInput).filter(Boolean);
        const awaitingInput = inputs[0] || loc?.tailState?.awaitingInput || null;
        const pendingPlan = normalizePendingPlan(rawPlans) || loc?.tailState?.pendingPlan || null;
        const pendingPermission = loc?.tailState?.pendingPermission || null;
        const pendingElicitation = inputs.find((input) => input.isElicitation) || loc?.tailState?.pendingElicitation || null;

        const todos = loc?.todos || [];
        const rootCancelled = Boolean(loc?.tailState?.rootCancelled);
        const boardOp = resolveBoardOperatorState(loc?.board, todos, rootCancelled);
        const serverAttention = !rootCancelled && String(loc?.liveServer?.status || "").toLowerCase() === "attention";

        const stActivity = extractActivityStatus(st?.activity) || extractActivityStatus(st?.status);
        let activity = stActivity || extractActivityStatus(loc?.liveServer?.status) || extractActivityStatus(loc?.tailState?.activity) || "idle";
        if (activity === "working") activity = "busy";
        if (activity === "attention") activity = "waiting";
        const awaitingOperator = Boolean(
          activity === "waiting" ||
          st?.awaiting_user_input === true ||
          st?.awaiting_plan_approval === true ||
          serverAttention ||
          boardOp.waiting ||
          awaitingInput ||
          pendingPlan ||
          pendingPermission ||
          pendingElicitation,
        );
        if (awaitingOperator) activity = "waiting";
        const operatorAttentionMessage =
          boardOp.message ||
          (serverAttention ? `Awaiting operator (${loc.liveServer.attentionKind || "attention"}).` : null);

        const hierarchy = loc?.board?.hierarchy || [];
        const leafMetrics = computeLeafMetrics(todos, hierarchy, { truncated: Boolean(loc?.todosTruncated) });
        const prs = enrichPrList(cat, loc, localResult.prCache);
        const subagents = mergeSubagentRecords(loc?.board?.agents, loc?.tailState?.subagents);
        const failedSubagents = subagents.filter((a) => a.state === "failed");

        const wasInterrupted = Boolean(st?.was_interrupted || st?.interrupted);
        const interruptionReason = st?.interruption_reason ? String(st.interruption_reason) : null;
        const lastError = loc?.tailState?.lastError || null;
        const errorStamp = lastError?.at ? Date.parse(lastError.at) : NaN;
        const failedAtMs = Number.isFinite(errorStamp) ? errorStamp : null;

        const deepLink = safeDeepLinkUrl(cat.app_url) || safeDeepLinkUrl(st?.app_url) || buildSessionDetailDeepLink(id);
        const restartDeepLink = buildSessionRestartDeepLink(id);
        const unverifiedCoordinatorOmission = Boolean(
          coordinatorScoped && !st && surface === "desktop" && (!loc?.tailState || loc.tailState.truncatedStart),
        );
        const parentSessionId = String(
          cat.coordinating_creator_session_id || st?.coordinating_creator_session_id || cat.parent_session_id || "",
        ).trim() || null;

        (external ? externalOwners : mergedSessions).push({
          id,
          projectId: root,
          projectLabel: managedRoots.has(root) ? catalogById.get(root)?.name || catalogById.get(root)?.title || root : cat.project_name,
          external,
          title: String(cat.name || cat.title || loc?.name || id),
          surface,
          repo,
          parentSessionId,
          projectName: repo || String(
            cat.project_name || (st?.session_type === "agent" ? (cat.title || cat.name || "Projects") : (isChat ? "Standalone Chats" : "Local Workspaces")),
          ),
          branch: String(cat.branch || st?.branch || loc?.branch || ""),
          mode: String(st?.mode || cat.mode || "interactive"),
          activity,
          lifecycleUnknown: Boolean(
            activity !== "waiting" &&
              ((!stActivity && !loc?.liveServer?.status && loc?.tailState?.lifecycleUnknown) ||
                unverifiedCoordinatorOmission),
          ),
          rootCancelled,
          busyDurationMs: extractBusyDurationMs(st),
          wasInterrupted,
          interruptionReason,
          lastError,
          failedAtMs,
          awaitingOperator,
          operatorAttentionMessage,
          operatorActions: boardOp.actions,
          awaitingInput: awaitingInput && !awaitingInput.isElicitation ? awaitingInput : null,
          awaitingInputs: inputs.length ? inputs : loc?.tailState?.awaitingInputs,
          pendingPlan,
          pendingPermission,
          pendingElicitation,
          taskProgress: {
            done: leafMetrics.done,
            total: leafMetrics.total,
            percent: leafMetrics.percent,
            truncated: Boolean(leafMetrics.truncated),
          },
          incompleteLeafCount: leafMetrics.incomplete,
          resumableWorkflowCount: (loc?.workflows || []).filter((w) => w.status === "paused" || w.status === "failed").length,
          todos,
          dependencies: loc?.dependencies || [],
          plan: loc?.plan || { exists: false, content: null },
          subagents,
          failedSubagents,
          prs,
          deepLink,
          restartDeepLink,
          updatedAt: String(cat.updated_at || loc?.updatedAt || new Date(now()).toISOString()),
        });
      }

      // Append standalone CLI or local-only sessions not present in desktop catalog
      // (skipped for unrelated sessions when projectScoped restricts view to this Project and its children).
      for (const loc of localResult.sessions || []) {
        if (consumedLocalIds.has(loc.id) || (loc.mcSessionId && consumedLocalIds.has(loc.mcSessionId))) continue;
        if (scopedSessionIds && !scopedSessionIds.has(loc.id) && !(loc.mcSessionId && scopedSessionIds.has(loc.mcSessionId))) {
          continue;
        }
        const isCli = !loc.clientName || /cli/i.test(loc.clientName);
        const surface = isCli ? "cli" : "desktop";
        const repo = normalizeRepoSlug(loc.repository);
        const todos = loc.todos || [];
        const hierarchy = loc.board?.hierarchy || [];
        const leafMetrics = computeLeafMetrics(todos, hierarchy, { truncated: Boolean(loc.todosTruncated) });
        const prs = enrichPrList(null, loc, localResult.prCache);
        const subagents = mergeSubagentRecords(loc.board?.agents, loc.tailState?.subagents);
        const failedSubagents = subagents.filter((a) => a.state === "failed");

        const awaitingInput = loc.tailState?.awaitingInput || null;
        const pendingPlan = loc.tailState?.pendingPlan || null;
        const pendingPermission = loc.tailState?.pendingPermission || null;
        const pendingElicitation = loc.tailState?.pendingElicitation || null;

        const cliProcessAlive = !(surface === "cli" && loc.lockState?.hasLockFile && !loc.lockState.alive);
        const rootCancelled = Boolean(loc.tailState?.rootCancelled);
        const boardOp = resolveBoardOperatorState(loc.board, todos, rootCancelled || !cliProcessAlive);
        const serverAttention = cliProcessAlive && !rootCancelled && String(loc.liveServer?.status || "").toLowerCase() === "attention";

        let activity = String(loc.liveServer?.status || loc.tailState?.activity || (loc.lockState?.alive ? "idle" : "idle")).toLowerCase();
        if (activity === "working") activity = "busy";
        if (activity === "attention") activity = "waiting";
        if (!cliProcessAlive) {
          activity = "idle";
        }
        const awaitingOperator = Boolean(
          cliProcessAlive &&
            (activity === "waiting" ||
              serverAttention ||
              boardOp.waiting ||
              awaitingInput ||
              pendingPlan ||
              pendingPermission ||
              pendingElicitation),
        );
        if (awaitingOperator) {
          activity = "waiting";
        }
        const operatorAttentionMessage =
          boardOp.message ||
          (serverAttention ? `Awaiting operator (${loc.liveServer.attentionKind || "attention"}).` : null);

        const errorStamp = loc.tailState?.lastError?.at ? Date.parse(loc.tailState.lastError.at) : NaN;
        mergedSessions.push({
          id: loc.id,
          title: String(loc.name || loc.liveServer?.sessionName || loc.branch || loc.id),
          surface,
          repo,
          projectName: repo || (surface === "cli" ? "CLI Terminals" : "Local Workspaces"),
          branch: String(loc.branch || loc.liveServer?.branch || ""),
          mode: "interactive",
          activity,
          lifecycleUnknown: Boolean(!loc.liveServer?.status && loc.tailState?.lifecycleUnknown && activity !== "waiting"),
          rootCancelled: Boolean(loc.tailState?.rootCancelled),
          busyDurationMs: null,
          wasInterrupted: false,
          interruptionReason: null,
          lastError: loc.tailState?.lastError || null,
          failedAtMs: Number.isFinite(errorStamp) ? errorStamp : null,
          lockState: loc.lockState,
          awaitingOperator,
          operatorAttentionMessage,
          operatorActions: boardOp.actions,
          awaitingInput: cliProcessAlive ? awaitingInput : null,
          awaitingInputs: cliProcessAlive ? loc.tailState?.awaitingInputs : null,
          pendingPlan: cliProcessAlive ? pendingPlan : null,
          pendingPermission: cliProcessAlive ? pendingPermission : null,
          pendingElicitation: cliProcessAlive ? pendingElicitation : null,
          taskProgress: {
            done: leafMetrics.done,
            total: leafMetrics.total,
            percent: leafMetrics.percent,
            truncated: Boolean(leafMetrics.truncated),
          },
          incompleteLeafCount: leafMetrics.incomplete,
          resumableWorkflowCount: (loc.workflows || []).filter((w) => w.status === "paused" || w.status === "failed").length,
          todos,
          dependencies: loc.dependencies || [],
          plan: loc.plan || { exists: false, content: null },
          subagents,
          failedSubagents,
          prs,
          deepLink: surface === "desktop" ? buildSessionDetailDeepLink(loc.id) : null,
          restartDeepLink: surface === "desktop" ? buildSessionRestartDeepLink(loc.id) : null,
          updatedAt: loc.updatedAt,
        });
      }

      // Bail out immediately if all fleet viewers closed or shutdown ran while discovery RPCs were in flight.
      if (stopped || refreshEpoch !== viewerEpoch) {
        return structuredClone(state);
      }

      // Observational classification only (never auto-dispatches wakes from the board).
      const activeWatchdog = await ensureWatchdog();
      const inboxSessions = [...mergedSessions, ...externalOwners];
      const recoveryEvaluations = activeWatchdog
        ? await activeWatchdog.evaluate(inboxSessions)
        : {};

      // Build unified operator Attention Inbox.
      const live = [];
      const decisions = [];
      const owners = new Map();
      for (const session of inboxSessions) {
        const rec = recoveryEvaluations[session.id] || null;
        session.recovery = rec;
        const st = statusById.get(session.id);
        const local = localById.get(session.id);
        const tail = local?.tailState;
        const liveActivity = extractActivityStatus(local?.liveServer?.status);
        const hostActivity = extractActivityStatus(st?.activity) || extractActivityStatus(st?.status);
        const activity = hostActivity || liveActivity || tail?.activity;
        const selfConfirmed = verifiedSelf && session.id === hostSessionId;
        const freshStatus = (!hostIncomplete || selfConfirmed) && hostActivity && hostActivity !== "unknown";
        const unavailable = Boolean(localResult.unavailable || local?.eventsUnavailable || local?.boardUnavailable ||
          (executeHostTool && !freshStatus));
        const failed = session.rootCancelled || session.wasInterrupted || session.lastError || st?.last_error || session.failedSubagents.length;
        const blocked = session.awaitingInput || session.pendingPlan || session.pendingPermission || session.pendingElicitation;
        owners.set(session.id, {
          ...session, projectId: session.projectId || session.projectName,
          projectName: session.projectLabel || session.projectName,
          replies: tail?.replies || [],
          unavailable,
          verifiedAt: freshStatus ? new Date(now()).toISOString() : tail?.lastEventAt || null,
          statusReason: local?.boardUnavailable ? "Owner board could not be read. Open the owner session and refresh." :
            freshStatus ? null : "Live owner status unavailable. Open the owner session and refresh.",
          status: failed ? "Interrupted or failed" : session.awaitingOperator ? "Input requested" : activity || "Unknown",
          failed: Boolean(failed),
          complete: !unavailable && activity === "idle" && !session.awaitingOperator && !blocked && !failed && !session.lifecycleUnknown &&
            liveActivity !== "working" && liveActivity !== "busy" &&
            Boolean(tail) && tail.activity !== "busy" && !session.subagents.some((agent) => agent.state === "working") &&
            !session.taskProgress.truncated && !session.incompleteLeafCount && !session.resumableWorkflowCount &&
            !local?.workflows?.some((run) => run.status === "running") &&
            !local?.factories?.some((run) => ["running", "active", "paused", "failed"].includes(run.status)) &&
            !["wake_verify", "attention_only", "cli_resume", "zombie_stall"].includes(rec?.action),
          canReply: !local?.boardUnavailable && !blocked && !rec?.hasSignal && session.surface !== "cli" && (!hostIncomplete || selfConfirmed) &&
            (session.id === hostSessionId ? Boolean(askHostAgent) : hostToolsAvailable),
        });

        const prompts = session.awaitingInputs?.length ? session.awaitingInputs : [session.awaitingInput];
        for (const prompt of prompts) {
          if (!prompt || prompt.isElicitation) continue;
          live.push({
            id: `ask:${session.id}:${prompt.requestId || "live"}`,
            kind: "ask_user",
            priority: 1,
            sessionId: session.id,
            sessionTitle: session.title,
            projectName: session.projectName,
            surface: session.surface,
            requestId: prompt.requestId,
            question: prompt.question,
            choices: prompt.choices,
            allowFreeform: prompt.allowFreeform,
            canAnswerInline:
              session.surface !== "cli" &&
              Boolean(prompt.requestId) &&
              !prompt.multiQuestion &&
              hostToolsAvailable,
            deepLink: session.deepLink,
          });
        }
        if (session.pendingPlan) {
          live.push({
            id: `plan:${session.id}:${session.pendingPlan.requestId || "live"}`,
            kind: "pending_plan",
            priority: 2,
            sessionId: session.id,
            sessionTitle: session.title,
            projectName: session.projectName,
            surface: session.surface,
            requestId: session.pendingPlan.requestId,
            summary: session.pendingPlan.summary,
            planContent: session.plan?.content || null,
            canRespondInline: session.surface !== "cli" && Boolean(session.pendingPlan.requestId) && hostToolsAvailable,
            deepLink: session.deepLink,
          });
        }
        const elicitations = prompts.filter((prompt) => prompt?.isElicitation);
        if (!elicitations.length && session.pendingElicitation) elicitations.push(session.pendingElicitation);
        for (const item of [session.pendingPermission, ...elicitations]) {
          if (!item) continue;
          const kind = item === session.pendingPermission ? "permission" : "elicitation";
          live.push({
            id: `${kind}:${session.id}:${item.requestId || "live"}`,
            kind,
            priority: 2,
            sessionId: session.id,
            sessionTitle: session.title,
            projectName: session.projectName,
            surface: session.surface,
            message: item.message || item.question,
            deepLink: session.deepLink,
          });
        }
        const actions = session.operatorActions || [];
        for (const action of actions) {
          if (action.choices) {
            decisions.push({ sessionId: session.id, operator: true, items: [{
              id: action.key, version: action.version, at: action.at, title: action.title, detail: action.message,
              steps: action.steps, choices: action.choices, status: "Waiting",
            }] });
            continue;
          }
          if (action.native && live.some((item) => item.sessionId === session.id &&
              (item.question === action.message || item.summary === action.message || item.message === action.message))) continue;
          live.push({
            id: `report:${JSON.stringify([session.id, action.key, action.reportId])}`,
            kind: "operator_attention", priority: 2, sessionId: session.id, sessionTitle: session.title,
            surface: session.surface, deepLink: session.deepLink, message: action.message,
          });
        }
        if (session.awaitingOperator && !blocked && !actions.length) {
          live.push({
            id: `attn:${session.id}`,
            kind: "operator_attention",
            priority: 2,
            sessionId: session.id,
            sessionTitle: session.title,
            projectName: session.projectName,
            surface: session.surface,
            message: session.operatorAttentionMessage || "Session is awaiting operator attention.",
            deepLink: session.deepLink,
          });
        }
        if (rec && ["wake_verify", "attention_only", "cli_resume", "zombie_stall"].includes(rec.action)) {
          live.push({
            id: `rec:${session.id}`,
            kind: rec.circuitOpen ? "circuit_open" : rec.action,
            priority: 3,
            sessionId: session.id,
            sessionTitle: session.title,
            projectName: session.projectName,
            surface: session.surface,
            reason: rec.reason,
            attempts: rec.attempts,
            maxRetries: rec.maxRetries,
            canWakeInline: !session.external && session.surface !== "cli" && rec.action !== "attention_only" && hostToolsAvailable,
            resumeCommand: rec.resumeCommand || null,
            deepLink: session.deepLink,
            restartDeepLink: session.restartDeepLink,
          });
        }
      }
      live.sort((a, b) => a.priority - b.priority || a.sessionTitle.localeCompare(b.sessionTitle));
      const managedOwners = new Set(inboxSessions.filter((session) => session.projectId && catalogById.has(session.id) &&
        managedRoots.has(session.projectId) && catalogById.has(session.projectId)).map((session) => session.id));
      if (hostIncomplete) {
        for (const id of managedOwners) if (id !== hostSessionId || !verifiedSelf) managedOwners.delete(id);
      }
      const saved = managedOwners.size && workerClient?.readSavedInbox
        ? await workerClient.readSavedInbox([...managedOwners]).catch(() => ({ sources: [], incomplete: true }))
        : { sources: [], incomplete: false };
      if (stopped || refreshEpoch !== viewerEpoch) return structuredClone(state);
      let sharedInbox;
      let inboxStoreUnavailable = false;
      try {
        sharedInbox = await threads.project(live, owners, [...saved.sources, ...decisions]);
      } catch (error) {
        if (!inboxStore || !(error instanceof SyntaxError || error.code ||
            /^(storage:|Inbox is locked|Invalid Inbox history|Delivery confirmed)/.test(error.message))) throw error;
        // Keep live prompts visible, but don't send an answer we can't track.
        inboxStoreUnavailable = true;
        const readOnly = [...savedItems([...saved.sources, ...decisions], owners).values()]
          .filter((item) => item.stage === "waiting" && !item.cleared);
        sharedInbox = [...live, ...readOnly].map((item) => ({
          ...item, stage: "waiting", projectId: owners.get(item.sessionId).projectId,
          projectName: owners.get(item.sessionId).projectName, canReply: false, canVerify: false,
          external: owners.get(item.sessionId).external, canAnswerInline: false, canRespondInline: false,
          canWakeInline: false, statusReason: "Inbox history unavailable. Open the owner session.",
        }));
      }
      for (const id of managedOwners) {
        const source = owners.get(id);
        const paused = source.todos.filter((task) => ["blocked", "paused"].includes(task.status));
        if (source.resumableWorkflowCount) paused.push({ id: null, title: "Workflow awaiting recovery" });
        for (const task of paused) {
          const assigned = managedOwners.has(task.ownerSessionId) && owners.get(task.ownerSessionId);
          const owner = assigned?.projectId === source.projectId ? assigned : source;
          sharedInbox.push({
            id: `paused:${JSON.stringify([id, task.id])}`, kind: "paused", stage: "working",
            sessionId: owner.id, sessionTitle: owner.title, title: task.title,
            projectName: owner.projectName, projectId: owner.projectId, external: owner.external, surface: owner.surface,
            deepLink: owner.deepLink, verifiedAt: owner.verifiedAt, status: "Blocked or paused",
            message: "Copilot has unfinished work. No operator decision was requested.",
          });
        }
      }
      if (stopped || refreshEpoch !== viewerEpoch) return structuredClone(state);
      const inbox = sharedInbox.filter((item) => !item.external);
      const actionable = inbox.filter((item) => item.stage !== "working");

      // Group into Project rollups.
      const projectGroups = new Map();
      const activeRepos = projectScoped
        ? new Set(mergedSessions.map((s) => s.repo).filter(Boolean))
        : null;
      for (const repoEntry of repositories) {
        const slug = normalizeRepoSlug(repoEntry?.github_repo);
        const key = slug || String(repoEntry?.name || repoEntry?.id || "");
        if (!key) continue;
        if (activeRepos && (!slug || !activeRepos.has(slug))) continue;
        projectGroups.set(key, {
          key,
          name: slug || String(repoEntry.name || key),
          repo: slug,
          defaultBranch: String(repoEntry?.default_branch || "main"),
          newSessionDeepLink: slug ? buildSessionDeepLink({ repo: slug }) : null,
          sessions: [],
          workflows: workflows.filter((w) => w?.project_id && w.project_id === repoEntry.id),
        });
      }

      for (const session of mergedSessions) {
        const key = session.repo || session.projectName;
        if (!projectGroups.has(key)) {
          projectGroups.set(key, {
            key,
            name: key,
            repo: session.repo,
            defaultBranch: "main",
            newSessionDeepLink: session.repo ? buildSessionDeepLink({ repo: session.repo }) : null,
            sessions: [],
            workflows: [],
          });
        }
        projectGroups.get(key).sessions.push(session);
      }

      const projects = [...projectGroups.values()]
        .filter((group) => group.sessions.length > 0 || group.workflows.length > 0)
        .map((group) => {
          const done = group.sessions.reduce((sum, s) => sum + (s.taskProgress.done || 0), 0);
          const total = group.sessions.reduce((sum, s) => sum + (s.taskProgress.total || 0), 0);
          const truncated = group.sessions.some((s) => s.taskProgress?.truncated === true);
            const attentionCount = actionable.filter((item) => group.sessions.some((s) => s.id === item.sessionId)).length;
          return {
            key: group.key,
            name: group.name,
            repo: group.repo,
            newSessionDeepLink: group.newSessionDeepLink,
            sessionCount: group.sessions.length,
            busyCount: group.sessions.filter((s) => s.activity === "busy").length,
            waitingCount: group.sessions.filter((s) => s.activity === "waiting").length,
            attentionCount,
            taskProgress: {
              done,
              total,
              percent: !truncated && total > 0 ? Math.floor((done * 100) / total) : null,
              truncated,
            },
            workflowCount: group.workflows.length,
            sessions: group.sessions,
          };
        })
        .sort((a, b) => b.attentionCount - a.attentionCount || b.busyCount - a.busyCount || a.name.localeCompare(b.name));

      const watchdogSnap = activeWatchdog?.snapshot?.() || null;
      const selectedDetail = selectedSessionId
        ? mergedSessions.find((s) => s.id === selectedSessionId) || null
        : null;

      // Resolve canonical Project owner without guessing or merging across unrelated sessions by repo name.
      // Use the cycle-safe root ancestor walk so nested children resolve the true Project root.
      const rawSessionAutomations = sessionAutoRes.ok ? normalizeSessionAutomations(sessionAutoRes.data) : [];

      let ownershipMode = "unconfigured";
      let canonicalOwnerId = null;
      if (rootCoordinatorForHost && rootCoordinatorForHost !== hostSessionId) {
        ownershipMode = "coordinator";
        canonicalOwnerId = rootCoordinatorForHost;
      } else if (projectScoped && hostSessionId) {
        ownershipMode = "self";
        canonicalOwnerId = hostSessionId;
      } else if (
        hostSessionId &&
        localResult.projectOwner?.sessionId === hostSessionId &&
        (localResult.projectOwner.config?.hasTable || localResult.projectOwner.queue?.hasTable)
      ) {
        ownershipMode = "self";
        canonicalOwnerId = hostSessionId;
      }

      // Only attribute host's get_session_automation results to the Project when host IS the canonical owner.
      const sessionAutomations = ownershipMode === "self" ? rawSessionAutomations : [];

      if (canonicalOwnerId && canonicalOwnerId !== resolvedOwnerSessionId) {
        resolvedOwnerSessionId = canonicalOwnerId;
        if (workerClient && localResult.projectOwner?.sessionId !== canonicalOwnerId) {
          const ownerScan = await workerClient
            .scan({
              prioritySessionIds: [hostSessionId, canonicalOwnerId].filter(Boolean),
              ownerSessionId: canonicalOwnerId,
              force: true,
            })
            .catch(() => null);
          if (ownerScan?.projectOwner) {
            localResult = { ...localResult, projectOwner: ownerScan.projectOwner };
          }
        }
      }

      if (stopped || refreshEpoch !== viewerEpoch) {
        return structuredClone(state);
      }

      const ownerRecord =
        canonicalOwnerId && localResult.projectOwner?.sessionId === canonicalOwnerId
          ? localResult.projectOwner
          : null;
      const coordinatorEntry = canonicalOwnerId
        ? unarchivedCatalog.find((item) => String(item?.id || item?.session_id || "") === canonicalOwnerId) ||
          mergedSessions.find((s) => s.id === canonicalOwnerId) ||
          null
        : null;
      const coordinatorTitle = coordinatorEntry
        ? String(coordinatorEntry.name || coordinatorEntry.title || canonicalOwnerId)
        : canonicalOwnerId || null;

      // Fail closed on Overview scope: coordinator children see only their root coordinator's tree,
      // configured standalone owners see only themselves + children, and unconfigured sessions see
      // only their own session (or [] when hostSessionId is missing), never probing or fetching
      // unrelated host repositories.
      const hasHostSessionId = typeof hostSessionId === "string" && hostSessionId.trim().length > 0;
      const overviewSessions =
        ownershipMode === "coordinator" && canonicalOwnerId
          ? mergedSessions.filter((s) => {
              if (s.id === canonicalOwnerId || (hasHostSessionId && s.id === hostSessionId)) return true;
              return resolveRootCoordinator(s.id) === canonicalOwnerId;
            })
          : ownershipMode === "self" && !projectScoped && hasHostSessionId
            ? mergedSessions.filter((s) => s.id === hostSessionId || s.parentSessionId === hostSessionId)
            : ownershipMode === "unconfigured"
              ? (hasHostSessionId ? mergedSessions.filter((s) => s.id === hostSessionId) : [])
              : mergedSessions;
      const overviewSessionIds = new Set(overviewSessions.map((s) => s.id));
      const overviewInbox =
        ownershipMode === "coordinator" || ownershipMode === "unconfigured" || (ownershipMode === "self" && !projectScoped)
          ? actionable.filter((item) => overviewSessionIds.has(item.sessionId))
          : actionable;
      const overviewScoped = true;
      const emptyConfig = { hasTable: false, settings: null, configuredRepos: [], omittedKeyCount: 0, updatedAt: null };
      const emptyQueue = { hasTable: false, items: [], truncated: false };
      const ownerConfig = ownerRecord?.config || emptyConfig;
      const ownerQueue = ownerRecord?.queue || emptyQueue;
      // A partial catalog can omit a direct child present in status. Only recover
      // navigation metadata here; this must not enable Inbox actions or repo probes.
      const ownerLinks = new Map();
      for (const [id, st] of statusById) {
        if (catalogById.has(id) || revokedOwnedIds.has(id) || consumedLocalIds.has(id)) continue;
        if (canonicalOwnerId && !archived(st) && parentOf(st) === canonicalOwnerId) {
          ownerLinks.set(id, safeDeepLinkUrl(st.app_url) || buildSessionDetailDeepLink(id));
        }
      }
      for (const session of overviewSessions) {
        if (session.deepLink && !ownerLinks.has(session.id)) ownerLinks.set(session.id, session.deepLink);
      }
      if (overviewActive && hostIncomplete && canonicalOwnerId && ownerRecord?.dbStatus === "ok") {
        // Oversized host lists can arrive as a preview. Look up only assigned workers,
        // never read a tool-provided file or widen the fleet to recover a link.
        const ids = new Set();
        for (const row of ownerQueue.items) {
          const id = row.ownerSessionId;
          if (isSafeSessionId(id) && !ownerLinks.has(id) && !catalogById.has(id) && !revokedOwnedIds.has(id) &&
              !consumedLocalIds.has(id) && !["cancelled", "done", "delivered", "deferred"].includes(row.status)) ids.add(id);
          if (ids.size === 8) break;
        }
        await Promise.all([...ids].map(async (id) => {
          const detail = await safeToolCall("get_session", { project_session_id: id });
          const child = detail.data?.session || detail.data;
          if (detail.ok && !detail.data?.error && detail.data?.ok !== false && !archived(child) &&
              (child?.id || child?.project_session_id || child?.session_id) === id && parentOf(child) === canonicalOwnerId) {
            ownerLinks.set(id, safeDeepLinkUrl(child.app_url) || buildSessionDetailDeepLink(id));
          }
        }));
        if (stopped || refreshEpoch !== viewerEpoch) return structuredClone(state);
      }
      for (const session of overviewSessions) {
        session.todos = session.todos.map((task) => task.ownerSessionId
          ? { ...task, ownerDeepLink: ownerLinks.get(task.ownerSessionId) || null } : task);
      }

      if (overviewActive) {
        const myOverviewEpoch = overviewEpoch;
        const probeTargets = resolveScopedRepoTargets({
          configuredRepos: ownerConfig.configuredRepos,
          repositories,
          sessions: overviewSessions,
          projectScoped: overviewScoped,
        });
        const probed = await activeRepoProbe.probeMany(probeTargets).catch(() => new Map());
        if (!stopped && refreshEpoch === viewerEpoch && overviewActive && myOverviewEpoch === overviewEpoch) {
          lastRepoProbes = probed;
        }
      }

      if (stopped || refreshEpoch !== viewerEpoch) {
        return structuredClone(state);
      }

      const ownership = {
        mode: ownershipMode,
        coordinatorId: canonicalOwnerId,
        coordinatorTitle,
        coordinatorDeepLink: canonicalOwnerId ? buildSessionDetailDeepLink(canonicalOwnerId) : null,
        dbStatus: ownerRecord?.dbStatus || (canonicalOwnerId ? "missing" : "missing"),
        dbError: ownerRecord?.dbError || null,
      };
      lastOverviewInputs = {
        ownership,
        projectConfig: ownerConfig,
        projectQueue: ownerQueue,
        ownerLinks,
        repositories,
        sessions: overviewSessions,
        inbox: overviewInbox,
        sessionAutomations,
        workflows,
        projectScoped: overviewScoped,
      };
      const overview = buildProjectOverview({
        ...lastOverviewInputs,
        repoProbesByKey: lastRepoProbes,
        githubBuildsByRepo: activeGithubBuilds.snapshot(),
        now,
      });

      state = {
        revision: state.revision + 1,
        lastRefresh: new Date(now()).toISOString(),
        hostToolsAvailable,
        coordinatorScoped,
        projectScoped,
        pollIntervalMs: effectivePollMs,
        selectedSessionId,
        selectedDetail,
        recoveryHistory: watchdogSnap?.history || [],
        summary: {
          totalSessions: mergedSessions.length,
          busy: mergedSessions.filter((s) => s.activity === "busy").length,
          waiting: mergedSessions.filter((s) => s.activity === "waiting").length,
          attention: actionable.length,
          idle: mergedSessions.filter((s) => s.activity === "idle").length,
          totalProjects: projects.length,
        },
        projects,
        sessions: mergedSessions,
        inbox,
        sharedInbox,
        inboxIncomplete: inboxIncomplete || saved.incomplete || inboxStoreUnavailable,
        inboxStoreUnavailable,
        sharedAttention: sharedInbox.filter((item) => item.stage !== "working").length,
        workflows,
        overview,
        error: null,
      };
      await onChange(state);
      return structuredClone(state);
    })().finally(async () => {
      if (inFlightRefresh === currentRefresh) {
        inFlightRefresh = null;
      }
      if (stopped || activeViewers.size === 0) {
        await workerClient?.stop?.().catch(() => {});
      }
    });
    inFlightRefresh = currentRefresh;
    return currentRefresh;
  }

  async function selectSession(targetSessionId) {
    selectedSessionId = targetSessionId ? String(targetSessionId) : null;
    let detail = selectedSessionId ? state.sessions.find((s) => s.id === selectedSessionId) || null : null;
    if (selectedSessionId && executeHostTool && (!detail || detail.surface !== "cli")) {
      const detailRes = await safeToolCall("get_session", { project_session_id: selectedSessionId });
      if (detailRes.ok && detailRes.data && detail) {
        detail = { ...detail, hostMetadata: detailRes.data };
      }
    }
    state = { ...state, revision: state.revision + 1, selectedSessionId, selectedDetail: detail };
    await onChange(state);
    return detail;
  }

  function accepted(raw, requireReceipt = false) {
    const result = extractJsonPayload(raw);
    if (!result || result.ok === false || result.success === false || result.accepted === false || result.error || result.isError ||
        ["rejected", "failed", "error", "denied", "cancelled", "stale"].includes(result.status)) {
      const error = new Error(result?.message || result?.error || "Owner did not confirm delivery.");
      error.rejected = result?.accepted === false || ["rejected", "denied", "stale"].includes(result?.status) ||
        (result?.ok === false && /refused|rejected|denied/i.test(result.message || ""));
      throw error;
    }
    if (requireReceipt && result.ok !== true && result.success !== true && result.accepted !== true &&
        !(typeof result.messageId === "string" && result.messageId.trim()) &&
        !(raw?.resultType === "success" && typeof result.text === "string" && /^(?:message )?(?:sent|queued|accepted|delivered)\b/i.test(result.text)) &&
        !["accepted", "queued", "sent", "delivered"].includes(result.status)) {
      throw new Error("Delivery unconfirmed. Check the owner session before retrying.");
    }
  }

  const pendingReplies = new Set();
  async function inboxAction({ itemId, projectId, operation, message, conversationId }) {
    if (operation !== "reply") return performInboxAction({ itemId, projectId, operation, message, conversationId });
    if (pendingReplies.has(itemId)) throw new Error("Reply already in progress.");
    pendingReplies.add(itemId);
    try {
      return await performInboxAction({ itemId, projectId, operation, message, conversationId });
    } finally {
      pendingReplies.delete(itemId);
    }
  }

  async function performInboxAction({ itemId, projectId, operation, message, conversationId }) {
    const find = () => state.sharedInbox?.find((item) => item.id === itemId && item.projectId === projectId);
    const before = find();
    if (!before) throw new Error("This item is no longer available.");
    if (inFlightRefresh) await inFlightRefresh;
    await refreshFleet();
    const item = find();
    if (operation === "check") return { status: item?.statusReason || item?.status || "No longer listed. Refresh the Inbox." };
    if (!item || item.sessionId !== before.sessionId) throw new Error("Owner changed. Refresh the inbox.");
    if (item.sourceId) {
      if (!conversationId || conversationId !== item.conversationId) {
        throw new Error("Saved request changed or unavailable. Refresh the Inbox.");
      }
      if (operation === "reply" && item.canReply && message?.trim()) {
        await sendMessage({ targetSessionId: item.sessionId, message, deliveryMode: "enqueue" }, item);
      } else if (operation === "reopen" && item.stage === "verify") {
        await threads.savedAction(item, operation, "Verification failed. Follow-up needed.");
      } else if (operation === "verify" && before.stage === "verify") {
        if (item.stage !== "verify" || !item.canVerify) {
          await threads.savedAction(item, "recheck", "Verification failed. Waiting for fresh owner evidence.");
          await refreshFleet();
          throw new Error("Check owner status. New evidence is required before clearing.");
        }
        await threads.savedAction(item, operation);
      } else {
        throw new Error(item.statusReason || "Check owner status in the session before continuing.");
      }
      await refreshFleet();
      return { ok: true };
    }
    if (operation === "verify" || operation === "reopen") {
      if (before.stage !== "verify" && item.stage !== "verify") throw new Error("This thread has no result to verify.");
      if (!conversationId || conversationId !== item.conversationId) {
        throw new Error("Status changed. Review the latest evidence before clearing.");
      }
      if (operation === "reopen") {
        if (item.stage !== "verify") throw new Error("Status changed. Refresh the Inbox.");
        await threads.reply(item, "Verification failed. Follow-up needed.", now(), "manual");
      } else if (item.stage !== "verify") {
        await threads.reply(item, "Verification failed. Review current status.", now(), item.unavailable ? "unavailable" : "manual");
        await refreshFleet();
        throw new Error("Status changed. Review the latest evidence before clearing.");
      } else {
        await threads.clear(item);
      }
    } else if (operation === "reply" && item.canReply && message?.trim()) {
      await sendMessage({ targetSessionId: item.sessionId, message, deliveryMode: "enqueue" }, item);
    } else {
      throw new Error("Reply unavailable. Check the owner session.");
    }
    await refreshFleet();
    return { ok: true };
  }

  async function answerInput({ targetSessionId, requestId, answer }) {
    const id = String(targetSessionId || "").trim();
    const reqId = String(requestId || "").trim();
    const text = String(answer ?? "").trim();
    if (!id || !reqId || !text) throw new Error("targetSessionId, requestId, and non-empty answer are required");
    if (!executeHostTool) throw new Error("Host input tool is unavailable in this environment");

    const session = state.sessions.find((s) => s.id === id);
    if (session?.surface === "cli") {
      throw new Error("Standalone CLI prompts must be answered in the terminal");
    }
    const item = state.sharedInbox?.find((i) => i.sessionId === id && i.kind === "ask_user" && i.requestId === reqId);
    const prompt = item || session?.awaitingInput;
    if (prompt?.isElicitation || (!item && session?.pendingElicitation)) {
      throw new Error("Structured MCP elicitations must be completed in the session view");
    }
    if (prompt && Array.isArray(prompt.choices) && prompt.choices.length > 0 && !prompt.allowFreeform) {
      if (!prompt.choices.includes(text)) {
        throw new Error(`Answer must match one of the allowed choices: ${prompt.choices.join(", ")}`);
      }
    }

    if (!item?.canAnswerInline || item.tracked || answering.has(item.id)) {
      throw new Error("Question changed or already answered. Check status.");
    }
    answering.add(item.id);
    try {
      await threads.deliver(item, text, async () => accepted(await executeHostTool("answer_session_input", {
        project_session_id: id,
        request_id: reqId,
        answer: text,
      }), true));
      if (inFlightRefresh) await inFlightRefresh;
      await refreshFleet();
      return { ok: true, targetSessionId: id };
    } finally {
      answering.delete(item.id);
    }
  }

  async function respondPlan({ targetSessionId, requestId, approved, feedback, selectedAction }) {
    const id = String(targetSessionId || "").trim();
    const reqId = String(requestId || "").trim();
    if (!id || !reqId || typeof approved !== "boolean") {
      throw new Error("targetSessionId, requestId, and boolean approved are required");
    }
    const deepLink = buildSessionDetailDeepLink(id);
    if (!executeHostTool || state.inboxStoreUnavailable) {
      return { ok: false, requiresDeepLink: true, deepLink, message: "Open the session directly to review and approve its plan." };
    }

    try {
      const payload = {
        project_session_id: id,
        request_id: reqId,
        approved,
      };
      if (typeof feedback === "string" && feedback.trim()) payload.feedback = feedback.trim();
      if (approved && typeof selectedAction === "string" && selectedAction) payload.selected_action = selectedAction;
      const item = state.sharedInbox?.find((i) => i.sessionId === id && i.kind === "pending_plan" && i.requestId === reqId);
      if (!item?.canRespondInline || item.tracked) throw new Error("Plan changed or already answered. Check status.");
      const text = [approved ? "Plan approved." : "Changes requested.", payload.feedback].filter(Boolean).join(" ");
      await threads.deliver(item, text, async () => accepted(await executeHostTool("respond_to_session_plan_v2", payload), true));
      await refreshFleet();
      return { ok: true, targetSessionId: id };
    } catch (error) {
      const msg = String(error?.message || error);
      if (/coordinat|not a child|uncoordinated|autopilot|permission|parent/i.test(msg)) {
        return {
          ok: false,
          requiresDeepLink: true,
          deepLink,
          message: "Uncoordinated root session plans require confirmation inside the session view.",
        };
      }
      throw error;
    }
  }

  async function sendMessage({ targetSessionId, message, deliveryMode = "immediate", mode }, item) {
    const id = String(targetSessionId || "").trim();
    const text = String(message ?? "").trim();
    if (!id || !text) throw new Error("targetSessionId and non-empty message are required");
    if (!DELIVERY_MODES.has(deliveryMode)) throw new Error("Invalid deliveryMode");
    if (mode != null && mode !== "" && !SESSION_MODES.has(mode)) throw new Error("Invalid session mode");

    const session = state.sessions.find((s) => s.id === id);
    if (session?.awaitingInput) {
      throw new Error("Target session is blocked on an input question; answer the question first before sending a message.");
    }

    if (item) item = { ...item, generation: randomUUID() };
    const saved = Boolean(item?.sourceId);
    const context = saved ? { id: item.savedId, title: item.title, bullets: item.steps, detail: item.message, version: item.version } :
      item?.question || item?.summary || item?.message || item?.reason;
    const routed = item
      ? `Inbox follow-up. Start your response with ${threadTag(item)} on its own line.\nOriginal request (context only): ${JSON.stringify(context)}\n\n${text}`
      : text;
    const self = id === hostSessionId;
    if (self && !askHostAgent) throw new Error("Host session prompt forwarding is unavailable");
    if (!self && session?.surface === "cli") {
      throw new Error(`Standalone CLI sessions cannot be messaged via desktop RPC; resume with: copilot --resume ${id}`);
    }

    if (!self && !executeHostTool) throw new Error("Cross-session messaging tool is unavailable in this environment");
    const args = {
      session_id: id,
      message: routed,
      delivery_mode: deliveryMode,
    };
    if (mode) args.mode = mode;
    await threads.deliver(item, text, async () => {
      const raw = self ? await askHostAgent(routed) : await executeHostTool("send_session_message", args);
      if (!self || (item && !(typeof raw === "string" && /^[\w-]+$/.test(raw) && !/^(error|fail|denied|reject)/i.test(raw)))) {
        accepted(raw, Boolean(item));
      }
    });
    if (!item && !self) await refreshFleet();
    return { ok: true, targetSessionId: id, ...(self ? { selfRouted: true } : {}) };
  }

  async function triggerRecovery({ targetSessionId }) {
    const activeWatchdog = await ensureWatchdog();
    if (!activeWatchdog) throw new Error("Recovery watchdog is not configured");
    const session = state.sessions.find((s) => s.id === targetSessionId);
    if (!session) throw new Error("Unknown session");
    const item = state.sharedInbox?.find((i) => i.sessionId === targetSessionId && i.canWakeInline);
    if (!item) throw new Error("Recovery request changed. Check status.");
    let result;
    await threads.deliver(item, "Recovery requested.", async () => {
      result = await activeWatchdog.triggerManual(session);
      accepted(result, true);
    });
    await refreshFleet();
    return result;
  }

  async function refreshBuilds({ repo } = {}) {
    if (stopped || !overviewActive) {
      throw new Error("Switch to Project overview before fetching GitHub CI and Releases");
    }
    const refreshEpoch = viewerEpoch;
    const myOverviewEpoch = overviewEpoch;
    if (!state.overview) {
      await refreshFleet();
    }
    if (stopped || refreshEpoch !== viewerEpoch || myOverviewEpoch !== overviewEpoch || !overviewActive) {
      return { fetched: 0, repos: [], cancelled: true };
    }
    const availableRepos = (state.overview?.repos || []).filter((r) => Boolean(r.repo));
    let targets = availableRepos.map((r) => ({ repo: r.repo, defaultBranch: r.defaultBranch || "main" }));
    if (typeof repo === "string" && repo.trim()) {
      const requested = repo.trim();
      const match = targets.find((t) => t.repo === requested);
      if (!match) {
        throw new Error(`Repository "${requested}" is not in the verified Project Overview scope`);
      }
      targets = [match];
    }
    if (targets.length === 0) {
      return { fetched: 0, repos: [] };
    }

    const results = await activeGithubBuilds.fetchForRepos(targets);
    if (stopped || refreshEpoch !== viewerEpoch || myOverviewEpoch !== overviewEpoch || !overviewActive) {
      return { fetched: 0, repos: [], cancelled: true };
    }
    if (lastOverviewInputs) {
      const overview = buildProjectOverview({
        ...lastOverviewInputs,
        repoProbesByKey: lastRepoProbes,
        githubBuildsByRepo: activeGithubBuilds.snapshot(),
        now,
      });
      state = {
        ...state,
        revision: state.revision + 1,
        overview,
      };
      await onChange(state);
    }
    return {
      fetched: results.length,
      repos: results.map((r) => ({
        repo: r.repo,
        status: r.status,
        runs: r.runs.length,
        releases: r.releases.length,
        error: r.runsError || r.releasesError || null,
      })),
    };
  }

  async function shutdown() {
    stopped = true;
    if (overviewActive) overviewEpoch += 1;
    overviewActive = false;
    viewerEpoch += 1;
    inFlightRefresh = null;
    activeViewers.clear();
    clearTimeout(pollTimer);
    pollTimer = null;
    activeRepoProbe.abort?.();
    activeGithubBuilds.abort?.();
    await workerClient?.stop?.().catch(() => {});
  }

  return {
    refreshFleet,
    refreshBuilds,
    setViewerActive,
    setOverviewActive,
    clearAllViewers,
    selectSession,
    inboxAction,
    answerInput,
    respondPlan,
    sendMessage,
    triggerRecovery,
    snapshot: () => structuredClone(state),
    isPolling: () => pollTimer !== null,
    currentPollIntervalMs: () => effectivePollMs,
    shutdown,
  };
}

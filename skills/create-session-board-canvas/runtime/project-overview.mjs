import {
  buildNewAutomationDeepLink,
  buildSessionDeepLink,
  buildSessionDetailDeepLink,
  isRepoFullName,
} from "./web/deeplinks.mjs";

const PRIORITY_RANK = Object.freeze({ P0: 0, P1: 1, P2: 2, P3: 3 });
const STATUS_RANK = Object.freeze({
  blocked: 0,
  ready_to_merge: 1,
  in_progress: 2,
  queued: 3,
  unknown: 4,
  done: 5,
  cancelled: 6,
});
const RELEASE_STATUS_RANK = Object.freeze({
  blocked: 0,
  in_progress: 1,
  ready_to_ship: 2,
  queue_done: 3,
  draft: 4,
  unknown: 5,
  shipped: 6,
  cancelled: 7,
});

const BUILD_TOKEN_RE = /\bbuild[\s#_-]*(\d+(?:\.\d+)*)\b/i;
const RELEASE_TOKEN_RE = /\brelease[\s/#_-]*v?(\d+(?:\.\d+){1,2}(?:-[0-9A-Za-z.-]+)?)\b/i;
const PRERELEASE_TOKEN_RE = /\b(v?\d+\.\d+(?:\.\d+)?-(?:rc|beta|alpha)[.\d-]*)\b/i;
const STRICT_SEMVER_RE = /\bv?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\b/i;

export function extractReleaseIdentity(rawText, { allowBareSemver = false } = {}) {
  const input = typeof rawText === "string" ? rawText.trim() : "";
  if (!input) return null;

  const buildMatch = BUILD_TOKEN_RE.exec(input);
  if (buildMatch) {
    const num = buildMatch[1];
    return { key: `build:${num.toLowerCase()}`, label: `Build ${num}`, sortNum: Number(num.split(".")[0]) || 0 };
  }

  const releaseMatch = RELEASE_TOKEN_RE.exec(input);
  if (releaseMatch) {
    const ver = releaseMatch[1];
    return { key: `release:${ver.toLowerCase()}`, label: `Release ${ver}`, sortNum: 0 };
  }

  const preMatch = PRERELEASE_TOKEN_RE.exec(input);
  if (preMatch) {
    const ver = preMatch[1];
    const clean = ver.startsWith("v") || ver.startsWith("V") ? ver : `v${ver}`;
    return { key: `release:${clean.toLowerCase().replace(/^v/, "")}`, label: clean, sortNum: 0 };
  }

  if (allowBareSemver) {
    const semverMatch = STRICT_SEMVER_RE.exec(input);
    if (semverMatch) {
      const ver = semverMatch[1];
      return { key: `release:${ver.toLowerCase()}`, label: `v${ver}`, sortNum: 0 };
    }
  }

  return null;
}

function buildReleaseTracks({ queueItems = [], sessions = [], repos = [], ownerQueueVerified = true }) {
  const tracks = new Map();
  const queueById = new Map(queueItems.map((q) => [q.id, q]));

  const ensureTrack = (key, label, sortNum = 0, { coordinated = false } = {}) => {
    let track = tracks.get(key);
    if (!track) {
      track = {
        id: key,
        label,
        sortNum: sortNum || 0,
        coordinated,
        sources: new Set(),
        queueItems: new Map(),
        sessions: new Map(),
        repos: new Set(),
        githubReleases: new Map(),
      };
      tracks.set(key, track);
    }
    return track;
  };

  // 1. Discover queue release tracks partitioned by repo unless explicitly linked via depends_on
  const queueTracksByRepoToken = new Map();
  const trackByQueueItemId = new Map();

  const mergeTracks = (target, source) => {
    if (!source || target === source) return;
    for (const s of source.sources) target.sources.add(s);
    for (const [qId, qVal] of source.queueItems.entries()) {
      const existing = target.queueItems.get(qId);
      if (!existing || (existing.viaDependency && !qVal.viaDependency)) {
        target.queueItems.set(qId, qVal);
      }
      trackByQueueItemId.set(qId, target);
    }
    for (const [sId, sVal] of source.sessions.entries()) {
      if (!target.sessions.has(sId)) target.sessions.set(sId, sVal);
    }
    for (const r of source.repos) target.repos.add(r);
    for (const [rKey, rel] of source.githubReleases.entries()) {
      if (!target.githubReleases.has(rKey)) target.githubReleases.set(rKey, rel);
    }
    for (const [aliasKey, mapped] of queueTracksByRepoToken.entries()) {
      if (mapped === source) queueTracksByRepoToken.set(aliasKey, target);
    }
    tracks.delete(source.id);
  };

  for (const item of queueItems) {
    const isReleaseKind = item.kind === "release";
    const ident =
      extractReleaseIdentity(item.title, { allowBareSemver: isReleaseKind }) ||
      extractReleaseIdentity(item.description, { allowBareSemver: false }) ||
      (isReleaseKind ? { key: `queue:${item.id}`, label: item.title, sortNum: 0 } : null);
    if (!ident) continue;

    // Collect ALL existing tracks connected via explicit depends_on edges (in either direction) for the same token.
    const connected = new Set();
    for (const depId of item.dependsOn || []) {
      const linked = trackByQueueItemId.get(depId);
      if (linked && linked.tokenKey === ident.key) connected.add(linked);
    }
    for (const other of queueItems) {
      if ((other.dependsOn || []).includes(item.id)) {
        const linked = trackByQueueItemId.get(other.id);
        if (linked && linked.tokenKey === ident.key) connected.add(linked);
      }
    }

    const repoTokenKey = `${item.targetRepo || "workspace"}::${ident.key}`;
    const existingByRepo = queueTracksByRepoToken.get(repoTokenKey);
    if (existingByRepo) connected.add(existingByRepo);

    let track = null;
    for (const candidate of connected) {
      if (!track) track = candidate;
      else mergeTracks(track, candidate);
    }
    if (!track) {
      track = ensureTrack(repoTokenKey, ident.label, ident.sortNum, { coordinated: true });
      track.tokenKey = ident.key;
    }
    // Always register this repo/token alias so sessions and GitHub releases in joined secondary repos attach to this track.
    queueTracksByRepoToken.set(repoTokenKey, track);

    track.sources.add("queue");
    track.queueItems.set(item.id, { ...item, viaDependency: false });
    trackByQueueItemId.set(item.id, track);
    if (item.targetRepo) track.repos.add(item.targetRepo);

    // Traverse the transitive depends_on closure with a visited set so indirect blockers enter the release track.
    const depQueue = [...(item.dependsOn || [])];
    const visitedDeps = new Set([item.id]);
    while (depQueue.length > 0) {
      const depId = depQueue.shift();
      if (!depId || visitedDeps.has(depId)) continue;
      visitedDeps.add(depId);
      const dep = queueById.get(depId);
      if (!dep) continue;
      if (!track.queueItems.has(dep.id)) {
        track.queueItems.set(dep.id, { ...dep, viaDependency: true });
        trackByQueueItemId.set(dep.id, track);
        if (dep.targetRepo) track.repos.add(dep.targetRepo);
      }
      for (const nextDep of dep.dependsOn || []) {
        if (!visitedDeps.has(nextDep)) depQueue.push(nextDep);
      }
    }
  }

  // 2. Map scoped child sessions via direct queue ownership OR repo-scoped title/branch/PR release tokens
  const sessionsById = new Map(sessions.map((s) => [s.id, s]));
  const addSessionToTrack = (track, session, matchReason) => {
    if (!session) return;
    if (session.repo) track.repos.add(session.repo);
    const existing = track.sessions.get(session.id);
    if (existing && existing.matchReason === "queue_owner") return;
    const prs = Array.isArray(session.prs) ? session.prs : [];
    track.sessions.set(session.id, {
      id: session.id,
      title: session.title,
      repo: session.repo || null,
      branch: session.branch || "",
      activity: session.activity || "idle",
      awaitingOperator: Boolean(session.awaitingOperator),
      operatorAttentionMessage: session.operatorAttentionMessage || null,
      taskProgress: session.taskProgress || { done: 0, total: 0, percent: null, truncated: false },
      prs: prs.map((pr) => ({
        url: pr.url,
        reference: pr.reference,
        state: pr.state,
        ciStatus: pr.ciStatus || "unknown",
      })),
      matchReason,
      deepLink: session.deepLink || null,
    });
  };

  for (const track of tracks.values()) {
    for (const qItem of track.queueItems.values()) {
      if (qItem.ownerSessionId && sessionsById.has(qItem.ownerSessionId)) {
        addSessionToTrack(track, sessionsById.get(qItem.ownerSessionId), "queue_owner");
      }
    }
  }

  for (const session of sessions) {
    const branchIsRelease = /^release\//i.test(session.branch || "");
    const titleIsRelease = /\b(release|build)\b/i.test(session.title || "");
    const ident =
      extractReleaseIdentity(session.title, { allowBareSemver: titleIsRelease }) ||
      extractReleaseIdentity(session.branch, { allowBareSemver: branchIsRelease }) ||
      (session.prs || [])
        .map((pr) => extractReleaseIdentity(pr?.title || "", { allowBareSemver: false }))
        .find(Boolean) ||
      null;
    if (!ident) continue;

    const scopedKey = `${session.repo || "workspace"}::${ident.key}`;
    const track = queueTracksByRepoToken.get(scopedKey) || ensureTrack(scopedKey, ident.label, ident.sortNum, { coordinated: false });
    track.tokenKey ||= ident.key;
    track.sources.add("session");
    addSessionToTrack(track, session, "session_ref");
  }

  // 3. Match or surface GitHub draft / prerelease releases (strictly repo-scoped)
  for (const repoEntry of repos) {
    const repoKey = repoEntry?.repo || repoEntry?.key || "workspace";
    for (const rel of repoEntry?.releases?.items || []) {
      const ident =
        extractReleaseIdentity(rel.name, { allowBareSemver: true }) ||
        extractReleaseIdentity(rel.tagName, { allowBareSemver: true });
      const scopedMatch = ident
        ? queueTracksByRepoToken.get(`${repoKey}::${ident.key}`) || tracks.get(`${repoKey}::${ident.key}`) || null
        : null;

      if (scopedMatch) {
        scopedMatch.sources.add("github_release");
        if (repoEntry.repo) scopedMatch.repos.add(repoEntry.repo);
        if (!scopedMatch.githubReleases.has(repoKey)) {
          scopedMatch.githubReleases.set(repoKey, { ...rel, repo: repoEntry.repo });
        }
      } else if (rel.isDraft || rel.isPrerelease) {
        const key = `${repoKey}::gh-release:${rel.tagName}`;
        const track = ensureTrack(key, rel.name || rel.tagName, 0, { coordinated: false });
        track.sources.add("github_release");
        if (repoEntry.repo) track.repos.add(repoEntry.repo);
        if (!track.githubReleases.has(repoKey)) {
          track.githubReleases.set(repoKey, { ...rel, repo: repoEntry.repo });
        }
      }
    }
  }

  // 4. Finalize status, progress, and sorting (never overstate "Shipped" or "Ready to ship" without complete verified evidence!)
  return [...tracks.values()]
    .map((track) => {
      const allQ = [...track.queueItems.values()].sort(
        (a, b) => (STATUS_RANK[a.status] ?? 9) - (STATUS_RANK[b.status] ?? 9) || a.id.localeCompare(b.id),
      );
      const activeQ = allQ.filter((q) => q.status !== "cancelled");
      const childSessions = [...track.sessions.values()].sort((a, b) => {
        const score = (s) => (s.awaitingOperator ? 0 : s.activity === "busy" ? 1 : s.activity === "waiting" ? 2 : 3);
        return score(a) - score(b) || a.title.localeCompare(b.title);
      });

      const trackReleases = [...track.githubReleases.values()];
      const primaryGithubRelease =
        trackReleases.find((r) => r.isDraft) ||
        trackReleases.find((r) => r.isPrerelease) ||
        trackReleases[0] ||
        null;
      const anyDraftGh = trackReleases.some((r) => r.isDraft);
      const allParticipatingReposPublished = Boolean(
        trackReleases.length > 0 &&
          (track.repos.size === 0 || [...track.repos].every((r) => track.githubReleases.has(r))) &&
          trackReleases.every((r) => !r.isDraft && !r.isPrerelease),
      );

      const queueBacked = allQ.length > 0;
      const anyUnknownQueueStatus = activeQ.some((q) => q.status === "unknown");
      const anyMissingPrereq = activeQ.some((q) => (q.dependsOn || []).some((depId) => !queueById.has(depId)));
      const queueEvidenceTrusted = !queueBacked || (ownerQueueVerified && !anyUnknownQueueStatus && !anyMissingPrereq);

      const anyBlockedQueue = activeQ.some((q) => q.status === "blocked");
      const anyWaitingSession = childSessions.some((s) => s.awaitingOperator);
      const anyFailingCi = childSessions.some((s) => s.prs.some((pr) => pr.state === "OPEN" && pr.ciStatus === "failed"));
      const anyUnverifiedOpenPr = childSessions.some((s) => s.prs.some((pr) => pr.state === "OPEN" && pr.ciStatus !== "passed"));
      const anyBusySession = childSessions.some((s) => s.activity === "busy");
      const anyIncompleteSession = childSessions.some(
        (s) => s.taskProgress.truncated || (s.taskProgress.total > 0 && s.taskProgress.done < s.taskProgress.total),
      );
      const anyCompleteSessionTasks = childSessions.some(
        (s) => !s.taskProgress.truncated && s.taskProgress.total > 0 && s.taskProgress.done === s.taskProgress.total,
      );
      const anyInProgressQueue = activeQ.some((q) => q.status === "in_progress" || q.status === "queued");
      const anyReadyQueue = activeQ.some((q) => q.status === "ready_to_merge");
      const allDoneQueue = activeQ.length > 0 && activeQ.every((q) => q.status === "done");
      const allCancelledQueue = allQ.length > 0 && activeQ.length === 0 && childSessions.length === 0;

      let status = "unknown";
      if (!queueEvidenceTrusted) {
        status = anyBlockedQueue || anyWaitingSession || anyFailingCi
          ? "blocked"
          : anyInProgressQueue || anyBusySession || anyIncompleteSession || anyUnverifiedOpenPr
            ? "in_progress"
            : "unknown";
      } else if (allCancelledQueue) {
        status = "cancelled";
      } else if (anyBlockedQueue || anyWaitingSession || anyFailingCi) {
        status = "blocked";
      } else if (allParticipatingReposPublished && !anyInProgressQueue && !anyReadyQueue && !anyBusySession && !anyIncompleteSession && !anyUnverifiedOpenPr) {
        status = "shipped";
      } else if (anyInProgressQueue || anyBusySession || anyIncompleteSession || anyUnverifiedOpenPr) {
        status = "in_progress";
      } else if (anyReadyQueue) {
        status = "ready_to_ship";
      } else if (allDoneQueue || anyCompleteSessionTasks) {
        // Tasks are done, but no published GitHub release or ready_to_merge queue state has been verified.
        status = "queue_done";
      } else if (anyDraftGh) {
        status = "draft";
      }

      let progress;
      if (activeQ.length > 0) {
        const done = activeQ.filter((q) => q.status === "done").length;
        progress = {
          done,
          total: activeQ.length,
          percent: ownerQueueVerified ? Math.floor((done * 100) / activeQ.length) : null,
          unit: "queue_items",
        };
      } else if (childSessions.length > 0) {
        const done = childSessions.reduce((sum, s) => sum + (s.taskProgress.done || 0), 0);
        const total = childSessions.reduce((sum, s) => sum + (s.taskProgress.total || 0), 0);
        const truncated = childSessions.some((s) => s.taskProgress.truncated);
        progress = {
          done,
          total,
          percent: !truncated && total > 0 ? Math.floor((done * 100) / total) : null,
          unit: "session_tasks",
        };
      } else {
        progress = { done: 0, total: 0, percent: null, unit: "none" };
      }

      return {
        id: track.id,
        label: track.label,
        sortNum: track.sortNum,
        status,
        sources: [...track.sources],
        repos: [...track.repos],
        progress,
        githubRelease: primaryGithubRelease,
        queueItems: allQ.map((q) => ({
          id: q.id,
          title: q.title,
          priority: q.priority,
          status: q.status,
          targetRepo: q.targetRepo,
          ownerSessionId: q.ownerSessionId,
          issueRef: q.issueRef,
          issueUrl: q.issueUrl,
          viaDependency: Boolean(q.viaDependency),
        })),
        sessions: childSessions.map((s) => ({ ...s, prs: s.prs.slice(0, 3) })),
      };
    })
    .sort((a, b) => {
      const sr = (RELEASE_STATUS_RANK[a.status] ?? 9) - (RELEASE_STATUS_RANK[b.status] ?? 9);
      if (sr !== 0) return sr;
      if (b.sortNum !== a.sortNum) return b.sortNum - a.sortNum;
      return a.label.localeCompare(b.label);
    });
}

const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function formatScheduleLabel(item) {
  if (!item || typeof item !== "object") return "Manual";
  const cron = typeof item.cron_expression === "string" && item.cron_expression.trim()
    ? item.cron_expression.trim()
    : null;
  const interval = String(item.interval || item.schedule_interval || "").toLowerCase();
  if (cron) return `cron ${cron}`;
  if (interval === "minutes" && Number.isFinite(Number(item.every_minutes))) {
    return `every ${Number(item.every_minutes)}m`;
  }
  if (interval === "hourly") return "hourly";
  if (interval === "daily") {
    const h = Number.isInteger(item.schedule_hour) ? String(item.schedule_hour).padStart(2, "0") : "00";
    const m = Number.isInteger(item.schedule_minute) ? String(item.schedule_minute).padStart(2, "0") : "00";
    return `daily ${h}:${m}`;
  }
  if (interval === "weekly") {
    const day = Number.isInteger(item.schedule_day) && DAY_NAMES[item.schedule_day] ? DAY_NAMES[item.schedule_day] : "Weekly";
    const h = Number.isInteger(item.schedule_hour) ? String(item.schedule_hour).padStart(2, "0") : "00";
    const m = Number.isInteger(item.schedule_minute) ? String(item.schedule_minute).padStart(2, "0") : "00";
    return `${day} ${h}:${m}`;
  }
  if (interval === "once") {
    return item.run_at ? `once (${String(item.run_at).slice(0, 16)})` : "once";
  }
  return interval || "manual";
}

function normalizeAutomationOutcome(raw) {
  const s = String(raw || "").toLowerCase();
  if (["success", "succeeded", "completed", "passed", "ok"].includes(s)) return "passed";
  if (["failure", "failed", "error", "errored"].includes(s)) return "failed";
  if (["running", "in_progress", "busy", "pending", "queued"].includes(s)) return "running";
  return "unknown";
}

function normalizeRecentRuns(item) {
  const raw = Array.isArray(item?.recent_runs)
    ? item.recent_runs
    : Array.isArray(item?.runs)
      ? item.runs
      : item?.latest_run
        ? [item.latest_run]
        : item?.last_run
          ? [item.last_run]
          : [];
  return raw.slice(-5).map((run) => ({
    outcome: normalizeAutomationOutcome(run?.conclusion || run?.outcome || run?.status || run),
    at: run?.completed_at || run?.started_at || run?.updated_at || run?.at || null,
  }));
}

function buildCadences({
  sessionAutomations = [],
  workflows = [],
  scopedRepoProjectIds = new Set(),
  projectScoped = false,
  settings = null,
}) {
  const out = [];
  const seenIds = new Set();

  for (const auto of Array.isArray(sessionAutomations) ? sessionAutomations : []) {
    if (!auto || typeof auto !== "object") continue;
    const id = String(auto.automation_id || auto.id || auto.session_id || `auto-${out.length + 1}`);
    if (seenIds.has(id)) continue;
    seenIds.add(id);
    const enabled = auto.enabled !== false && auto.paused !== true;
    const recentRuns = normalizeRecentRuns(auto);
    const lastRun = recentRuns[recentRuns.length - 1] || null;
    const targetSessionId = typeof auto.session_id === "string" && auto.session_id ? auto.session_id : null;
    out.push({
      id,
      name: String(auto.name || auto.title || "Project automation").trim().slice(0, 80),
      kind: "project_automation",
      source: "host",
      cadenceLabel: formatScheduleLabel(auto),
      enabled,
      status: enabled ? "enabled" : "paused",
      execution: typeof auto.execution === "string" ? auto.execution : "session",
      lastRunAt: auto.last_run_at || lastRun?.at || null,
      lastRunStatus: auto.last_run_status
        ? normalizeAutomationOutcome(auto.last_run_status)
        : lastRun?.outcome || null,
      nextRunAt: auto.next_run_at || auto.run_at || null,
      recentRuns,
      sessionId: targetSessionId,
      deepLink: targetSessionId ? buildSessionDetailDeepLink(targetSessionId) : null,
    });
  }

  for (const wf of Array.isArray(workflows) ? workflows : []) {
    if (!wf || typeof wf !== "object") continue;
    if (projectScoped && (!wf.project_id || !scopedRepoProjectIds.has(String(wf.project_id)))) {
      continue;
    }
    const id = `wf:${String(wf.id || wf.workflow_id || out.length + 1)}`;
    if (seenIds.has(id)) continue;
    seenIds.add(id);
    const enabled = wf.enabled !== false;
    const recentRuns = normalizeRecentRuns(wf);
    const lastRun = recentRuns[recentRuns.length - 1] || null;
    out.push({
      id,
      name: String(wf.name || "Workflow").trim().slice(0, 80),
      kind: "app_workflow",
      source: "host",
      cadenceLabel: formatScheduleLabel(wf),
      enabled,
      status: enabled ? "enabled" : "paused",
      execution: "workflow",
      lastRunAt: wf.last_run_at || lastRun?.at || null,
      lastRunStatus: wf.last_run_status
        ? normalizeAutomationOutcome(wf.last_run_status)
        : lastRun?.outcome || null,
      nextRunAt: wf.next_run_at || null,
      recentRuns,
      sessionId: null,
      deepLink: null,
    });
  }

  // Surface configured project_config cadences when host automation metadata did not already include them.
  if (settings) {
    const configCadences = [
      {
        key: "manager_sweep",
        label: "Manager sweep",
        value: settings.managerSweep,
        autoId: settings.managerAutomationId,
      },
      {
        key: "architect_automation",
        label: "Architect delta audit",
        value: settings.architectAutomation,
        autoId: settings.architectAutomationId,
      },
    ];
    for (const cfg of configCadences) {
      if (!cfg.value) continue;
      if (cfg.autoId && seenIds.has(cfg.autoId)) continue;
      const isOff = /^(off|false|disabled|none|0)$/i.test(cfg.value);
      out.push({
        id: `cfg:${cfg.key}`,
        name: cfg.label,
        kind: "configured",
        source: "project_config",
        cadenceLabel: isOff ? "off" : cfg.value,
        enabled: !isOff,
        status: isOff ? "off" : "configured",
        execution: "session",
        lastRunAt: null,
        lastRunStatus: null,
        nextRunAt: null,
        recentRuns: [],
        sessionId: cfg.key === "architect_automation" ? settings.architectSessionId || null : null,
        deepLink:
          cfg.key === "architect_automation" && settings.architectSessionId
            ? buildSessionDetailDeepLink(settings.architectSessionId)
            : null,
      });
    }
  }

  return out;
}

function parseDayKey(iso) {
  if (typeof iso !== "string" || !iso) return null;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  const d = new Date(ms);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function buildVelocity({ queueItems = [], githubBuildsByRepo = new Map(), scopedRepoSlugs = null, nowMs = Date.now() }) {
  const days = [];
  const byDate = new Map();
  const baseDate = new Date(nowMs);
  baseDate.setUTCHours(0, 0, 0, 0);

  for (let offset = 29; offset >= 0; offset -= 1) {
    const d = new Date(baseDate.getTime() - offset * 86400000);
    const y = d.getUTCFullYear();
    const m = String(d.getUTCMonth() + 1).padStart(2, "0");
    const day = String(d.getUTCDate()).padStart(2, "0");
    const key = `${y}-${m}-${day}`;
    const entry = {
      date: key,
      label: `${MONTH_NAMES[d.getUTCMonth()]} ${d.getUTCDate()}`,
      completedItems: 0,
      buildsPassed: 0,
      buildsFailed: 0,
    };
    days.push(entry);
    byDate.set(key, entry);
  }

  let hasData = false;
  for (const item of queueItems) {
    if (item.status !== "done") continue;
    const key = parseDayKey(item.updatedAt);
    const bucket = key ? byDate.get(key) : null;
    if (bucket) {
      bucket.completedItems += 1;
      hasData = true;
    }
  }

  for (const [repoSlug, buildRecord] of githubBuildsByRepo.entries()) {
    if (scopedRepoSlugs && !scopedRepoSlugs.has(repoSlug)) continue;
    for (const run of buildRecord?.runs || []) {
      const key = parseDayKey(run.updatedAt || run.createdAt);
      const bucket = key ? byDate.get(key) : null;
      if (!bucket) continue;
      if (run.outcome === "passed") {
        bucket.buildsPassed += 1;
        hasData = true;
      } else if (run.outcome === "failed") {
        bucket.buildsFailed += 1;
        hasData = true;
      }
    }
  }

  return { hasData, days };
}

export function resolveScopedRepoTargets({
  configuredRepos = [],
  repositories = [],
  sessions = [],
  projectScoped = false,
}) {
  const byKey = new Map();
  const repoIndexBySlug = new Map();
  const repoIndexByProjectId = new Map();

  for (const r of Array.isArray(repositories) ? repositories : []) {
    if (!r || typeof r !== "object") continue;
    const slug = typeof r.github_repo === "string" && isRepoFullName(r.github_repo.trim())
      ? r.github_repo.trim()
      : null;
    if (slug) repoIndexBySlug.set(slug, r);
    if (r.id) repoIndexByProjectId.set(String(r.id), r);
  }

  const upsert = ({ repo, name, defaultBranch, projectId, localPath }) => {
    const cleanRepo = repo && isRepoFullName(repo) ? repo : null;
    const key = cleanRepo || String(projectId || name || "");
    if (!key) return;
    const existing = byKey.get(key);
    if (existing) {
      if (!existing.localPath && localPath) existing.localPath = localPath;
      if (!existing.projectId && projectId) existing.projectId = projectId;
      if (!existing.defaultBranch && defaultBranch) existing.defaultBranch = defaultBranch;
      return;
    }
    byKey.set(key, {
      key,
      repo: cleanRepo,
      name: cleanRepo || String(name || key),
      defaultBranch: defaultBranch || "main",
      projectId: projectId ? String(projectId) : null,
      localPath: localPath || null,
    });
  };

  // 1. Canonical repos from project_config.repos_json (verify slug agrees before borrowing host checkout path)
  for (const cfg of Array.isArray(configuredRepos) ? configuredRepos : []) {
    const byIdMatch = cfg.projectId ? repoIndexByProjectId.get(String(cfg.projectId)) || null : null;
    const byIdSlug = typeof byIdMatch?.github_repo === "string" && isRepoFullName(byIdMatch.github_repo.trim())
      ? byIdMatch.github_repo.trim()
      : null;
    const idMatchAgrees = byIdMatch && (!cfg.repo || !byIdSlug || byIdSlug === cfg.repo);
    const hostMatch = (idMatchAgrees ? byIdMatch : null) || (cfg.repo ? repoIndexBySlug.get(cfg.repo) || null : null);
    const safeProjectId = idMatchAgrees ? cfg.projectId : hostMatch?.id || null;
    upsert({
      repo: cfg.repo || (hostMatch?.github_repo && isRepoFullName(hostMatch.github_repo) ? hostMatch.github_repo : null),
      name: cfg.repo || hostMatch?.name || cfg.key,
      defaultBranch: cfg.defaultBranch || hostMatch?.default_branch || "main",
      projectId: safeProjectId,
      localPath: cfg.localPath || hostMatch?.main_repo_path || null,
    });
  }

  // 2. Host repositories marked in_this_project (or all repositories when unconfigured/fleet-wide)
  for (const r of Array.isArray(repositories) ? repositories : []) {
    if (!r || typeof r !== "object") continue;
    if (projectScoped && !r.in_this_project) continue;
    const slug = typeof r.github_repo === "string" && isRepoFullName(r.github_repo.trim())
      ? r.github_repo.trim()
      : null;
    upsert({
      repo: slug,
      name: slug || r.name || r.id,
      defaultBranch: r.default_branch || "main",
      projectId: r.id || null,
      localPath: r.main_repo_path || null,
    });
  }

  // 3. Repos observed on verified scoped sessions
  for (const session of Array.isArray(sessions) ? sessions : []) {
    if (!session?.repo || !isRepoFullName(session.repo)) continue;
    const hostMatch = repoIndexBySlug.get(session.repo) || null;
    upsert({
      repo: session.repo,
      name: session.repo,
      defaultBranch: hostMatch?.default_branch || "main",
      projectId: hostMatch?.id || null,
      localPath: hostMatch?.main_repo_path || null,
    });
  }

  return [...byKey.values()];
}

export function buildProjectOverview({
  ownership = { mode: "unconfigured", coordinatorId: null, coordinatorTitle: null, coordinatorDeepLink: null, dbStatus: "missing", dbError: null },
  projectConfig = { hasTable: false, settings: null, configuredRepos: [], omittedKeyCount: 0, updatedAt: null },
  projectQueue = { hasTable: false, items: [], truncated: false },
  repositories = [],
  sessions = [],
  inbox = [],
  sessionAutomations = [],
  workflows = [],
  repoProbesByKey = new Map(),
  githubBuildsByRepo = new Map(),
  projectScoped = false,
  now = Date.now,
} = {}) {
  const nowMs = now();
  const sessionsById = new Map((Array.isArray(sessions) ? sessions : []).map((s) => [s.id, s]));
  const rawQueueItems = Array.isArray(projectQueue?.items) ? projectQueue.items : [];
  const queueById = new Map(rawQueueItems.map((item) => [item.id, item]));

  // 1. Enrich and sort structured project_queue items
  const queueItems = rawQueueItems
    .map((item) => {
      const owner = item.ownerSessionId ? sessionsById.get(item.ownerSessionId) || null : null;
      const dependencyStates = (item.dependsOn || []).map((depId) => {
        const dep = queueById.get(depId);
        const status = dep ? dep.status : "unknown";
        return {
          id: depId,
          status,
          resolved: status === "done" || status === "cancelled",
        };
      });
      return {
        ...item,
        ownerSession: owner
          ? {
              id: owner.id,
              title: owner.title,
              activity: owner.activity,
              surface: owner.surface,
              deepLink: owner.deepLink,
            }
          : null,
        dependencyStates,
      };
    })
    .sort((a, b) => {
      const sr = (STATUS_RANK[a.status] ?? 9) - (STATUS_RANK[b.status] ?? 9);
      if (sr !== 0) return sr;
      const pr = (PRIORITY_RANK[a.priority] ?? 9) - (PRIORITY_RANK[b.priority] ?? 9);
      if (pr !== 0) return pr;
      return a.id.localeCompare(b.id);
    });

  // Workstream signal counts
  const counts = {
    queued: 0,
    inProgress: 0,
    readyToMerge: 0,
    blocked: 0,
    done: 0,
    cancelled: 0,
    unknown: 0,
  };
  let activeP0Count = 0;
  for (const item of queueItems) {
    if (item.status === "queued") counts.queued += 1;
    else if (item.status === "in_progress") counts.inProgress += 1;
    else if (item.status === "ready_to_merge") counts.readyToMerge += 1;
    else if (item.status === "blocked") counts.blocked += 1;
    else if (item.status === "done") counts.done += 1;
    else if (item.status === "cancelled") counts.cancelled += 1;
    else counts.unknown += 1;

    if (
      item.priority === "P0" &&
      !["done", "cancelled"].includes(item.status) &&
      (item.kind === "release" || Boolean(extractReleaseIdentity(item.title, { allowBareSemver: false })))
    ) {
      activeP0Count += 1;
    }
  }
  const activeTotal = queueItems.length - counts.cancelled;
  const ownerQueueVerified = Boolean(
    ownership?.dbStatus === "ok" && projectQueue?.hasTable && !projectQueue?.truncated,
  );
  const workstreamPercent =
    ownerQueueVerified && activeTotal > 0
      ? Math.floor((counts.done * 100) / activeTotal)
      : null;

  // 2. Scoped repositories + local git probes + cached PR CI + on-demand GitHub Actions & Releases
  const repoTargets = resolveScopedRepoTargets({
    configuredRepos: projectConfig?.configuredRepos,
    repositories,
    sessions,
    projectScoped,
  });
  const scopedRepoProjectIds = new Set(repoTargets.map((r) => r.projectId).filter(Boolean));

  let prPassed = 0;
  let prFailed = 0;
  let prPending = 0;
  let prUnknown = 0;
  let openPrCount = 0;
  let runPassed = 0;
  let runFailed = 0;
  let runRunning = 0;
  let runPending = 0;
  let githubFetchedCount = 0;
  let lastGithubFetchAt = null;
  const recentRunsAll = [];

  // Reconcile open PRs across all scoped sessions by validated PR repository URL and freshest observation.
  const prRepoFromUrl = (rawUrl) => {
    if (typeof rawUrl !== "string") return null;
    try {
      const u = new URL(rawUrl);
      if (u.protocol !== "https:") return null;
      const m = /^\/([^/]+\/[^/]+)\/pull\/[1-9]\d*(?:\/|$)/.exec(u.pathname);
      return m && isRepoFullName(m[1]) ? m[1] : null;
    } catch {
      return null;
    }
  };
  const reconciledPrsByRepo = new Map();
  for (const s of sessions) {
    for (const pr of s.prs || []) {
      if (!pr?.url) continue;
      const prRepo = prRepoFromUrl(pr.url) || (s.repo && isRepoFullName(s.repo) ? s.repo : null);
      if (!prRepo) continue;
      let repoMap = reconciledPrsByRepo.get(prRepo);
      if (!repoMap) {
        repoMap = new Map();
        reconciledPrsByRepo.set(prRepo, repoMap);
      }
      const prev = repoMap.get(pr.url);
      if (!prev) {
        repoMap.set(pr.url, pr);
        continue;
      }
      const prevMs = Number.isFinite(prev.observedAtMs) ? prev.observedAtMs : -1;
      const nextMs = Number.isFinite(pr.observedAtMs) ? pr.observedAtMs : -1;
      if (nextMs > prevMs) {
        repoMap.set(pr.url, pr);
      } else if (nextMs === prevMs) {
        const nextTerminal = pr.state === "MERGED" || pr.state === "CLOSED";
        const prevTerminal = prev.state === "MERGED" || prev.state === "CLOSED";
        if (nextTerminal && !prevTerminal) {
          repoMap.set(pr.url, pr);
        } else if (!prevTerminal) {
          const headsConflict = Boolean(prev.headRefOid && pr.headRefOid && prev.headRefOid !== pr.headRefOid);
          const statusConflict = prev.ciStatus !== pr.ciStatus;
          if (headsConflict || statusConflict) {
            repoMap.set(pr.url, { ...prev, ciStatus: "unknown" });
          }
        }
      }
    }
  }

  const repos = repoTargets.map((target) => {
    const repoSessions = sessions.filter((s) => s.repo && target.repo && s.repo === target.repo);
    const openPrs = target.repo && reconciledPrsByRepo.has(target.repo)
      ? [...reconciledPrsByRepo.get(target.repo).values()].filter((pr) => pr.state === "OPEN")
      : [];
    for (const pr of openPrs) {
      openPrCount += 1;
      if (pr.ciStatus === "passed") prPassed += 1;
      else if (pr.ciStatus === "failed") prFailed += 1;
      else if (pr.ciStatus === "running" || pr.ciStatus === "pending") prPending += 1;
      else prUnknown += 1;
    }

    const gitProbe = repoProbesByKey.get(target.key) || {
      available: false,
      reason: target.localPath ? "Not probed yet" : "Remote-only repository",
      probedAt: null,
    };

    const ghRecord = target.repo ? githubBuildsByRepo.get(target.repo) || null : null;
    if (ghRecord && ghRecord.status === "fetched") {
      githubFetchedCount += 1;
      if (ghRecord.fetchedAt && (!lastGithubFetchAt || ghRecord.fetchedAt > lastGithubFetchAt)) {
        lastGithubFetchAt = ghRecord.fetchedAt;
      }
    }
    const runs = ghRecord?.runs || [];
    let repoRunPass = 0;
    let repoRunFail = 0;
    let repoRunRunning = 0;
    for (const run of runs) {
      if (run.outcome === "passed") {
        repoRunPass += 1;
        runPassed += 1;
      } else if (run.outcome === "failed") {
        repoRunFail += 1;
        runFailed += 1;
      } else if (run.outcome === "running") {
        repoRunRunning += 1;
        runRunning += 1;
      } else if (run.outcome === "pending") {
        runPending += 1;
      }
      recentRunsAll.push({ ...run, repo: target.repo });
    }

    const ghReleases = ghRecord?.releases || [];
    const latestGhRelease = ghReleases.find((r) => r.isLatest && !r.isDraft) || ghReleases.find((r) => !r.isDraft) || null;

    return {
      key: target.key,
      repo: target.repo,
      name: target.name,
      defaultBranch: target.defaultBranch,
      hasLocalPath: Boolean(target.localPath),
      repoUrl: target.repo ? `https://github.com/${target.repo}` : null,
      actionsUrl: target.repo ? `https://github.com/${target.repo}/actions` : null,
      releasesUrl: target.repo ? `https://github.com/${target.repo}/releases` : null,
      prsUrl: target.repo ? `https://github.com/${target.repo}/pulls` : null,
      newSessionDeepLink: target.repo ? buildSessionDeepLink({ repo: target.repo }) : null,
      git: gitProbe,
      openPrs,
      sessions: repoSessions.map((s) => ({
        id: s.id,
        title: s.title,
        activity: s.activity,
        branch: s.branch,
      })),
      builds: {
        status: ghRecord ? ghRecord.status : "not_fetched",
        fetchedAt: ghRecord?.fetchedAt || null,
        error: ghRecord?.runsError || null,
        runs,
        passedCount: repoRunPass,
        failedCount: repoRunFail,
        runningCount: repoRunRunning,
      },
      releases: {
        status: ghRecord ? ghRecord.status : "not_fetched",
        fetchedAt: ghRecord?.fetchedAt || null,
        error: ghRecord?.releasesError || null,
        latest: latestGhRelease,
        items: ghReleases,
      },
    };
  });

  // Sort recent runs newest-first, keep latest 16 for the CI telemetry bar chart
  recentRunsAll.sort((a, b) => Date.parse(b.createdAt || b.updatedAt || 0) - Date.parse(a.createdAt || a.updatedAt || 0));
  const recentRuns = recentRunsAll.slice(0, 16).reverse();

  const totalGithubRepos = repos.filter((r) => Boolean(r.repo)).length;
  const totalCompletedRuns = runPassed + runFailed;
  const totalVerifiedPrs = prPassed + prFailed;
  const ciPassRate =
    totalCompletedRuns > 0
      ? Math.round((runPassed * 100) / totalCompletedRuns)
      : totalVerifiedPrs > 0
        ? Math.round((prPassed * 100) / totalVerifiedPrs)
        : null;

  // 3. Release gate & primary version signal (strictly labeled by source; never show "Clear" when queue is missing/truncated/locked!)
  const settings = projectConfig?.settings || null;
  const freezePolicy = settings?.releaseFreeze ? String(settings.releaseFreeze).trim().toLowerCase() : null;
  const queueComplete = Boolean(
    ownership?.dbStatus === "ok" && projectQueue?.hasTable && !projectQueue?.truncated,
  );
  let frozen = false;
  let gateStatus = "unconfigured";
  let freezeReason = null;
  if (freezePolicy === "on") {
    frozen = true;
    gateStatus = "held";
    freezeReason = "Release freeze explicitly enabled in project_config";
  } else if (freezePolicy === "off") {
    gateStatus = "clear";
  } else if (freezePolicy === "auto") {
    if (activeP0Count > 0) {
      frozen = true;
      gateStatus = "held";
      freezeReason = `${activeP0Count} active P0 ${activeP0Count === 1 ? "item" : "items"} in queue`;
    } else if (!queueComplete) {
      gateStatus = "unknown";
      freezeReason = ownership?.dbStatus === "locked" || ownership?.dbStatus === "error"
        ? "Queue database unavailable; release freeze state unverified"
        : projectQueue?.truncated
          ? "Queue truncated; release freeze state unverified"
          : "Queue unavailable; release freeze state unverified";
    } else {
      gateStatus = "clear";
    }
  }

  let latestVersion = null;
  let latestVersionSource = null;
  let latestVersionRepo = null;
  let commitsSinceTag = null;
  for (const r of repos) {
    if (r.releases.latest?.tagName) {
      latestVersion = r.releases.latest.tagName;
      latestVersionSource = "github_release";
      latestVersionRepo = r.name;
      commitsSinceTag = r.git?.latestTag === r.releases.latest.tagName
        ? (r.git?.commitsSinceTag ?? null)
        : null;
      break;
    }
  }
  if (!latestVersion) {
    for (const r of repos) {
      if (r.git?.latestTag) {
        latestVersion = r.git.latestTag;
        latestVersionSource = "local_tag";
        latestVersionRepo = r.name;
        commitsSinceTag = r.git.commitsSinceTag ?? null;
        break;
      }
    }
  }
  if (!latestVersion) {
    for (const r of repos) {
      if (r.git?.manifestVersion) {
        latestVersion = r.git.manifestVersion;
        latestVersionSource = "manifest";
        latestVersionRepo = r.name;
        commitsSinceTag = null;
        break;
      }
    }
  }

  // 4. Workers & capacity signal (exclude the canonical coordinator itself from max_parallel_workers capacity counts)
  const workerPool = ownership?.coordinatorId
    ? sessions.filter((s) => s.id !== ownership.coordinatorId)
    : sessions;
  const busySessions = workerPool.filter((s) => s.activity === "busy");
  const waitingSessions = workerPool.filter((s) => s.activity === "waiting");
  const idleSessions = workerPool.filter((s) => s.activity === "idle");
  const maxParallelRaw = settings?.maxParallelWorkers || null;
  const parsedCap = maxParallelRaw && /^\d+$/.test(maxParallelRaw) ? Number(maxParallelRaw) : null;

  // 5. Cadences & automations
  const cadences = buildCadences({
    sessionAutomations,
    workflows,
    scopedRepoProjectIds,
    projectScoped,
    settings,
  });

  // 6. Active release tracks & child session mapping (using reconciled PR observations so release tracks match repo cards)
  const reconciledPrByUrl = new Map();
  for (const repoMap of reconciledPrsByRepo.values()) {
    for (const [url, pr] of repoMap.entries()) {
      reconciledPrByUrl.set(url, pr);
    }
  }
  const sessionsWithReconciledPrs = sessions.map((s) => ({
    ...s,
    prs: (s.prs || []).map((pr) => (pr?.url && reconciledPrByUrl.has(pr.url) ? reconciledPrByUrl.get(pr.url) : pr)),
  }));
  const releaseTracks = buildReleaseTracks({ queueItems, sessions: sessionsWithReconciledPrs, repos, ownerQueueVerified });

  // 7. Velocity (30d daily buckets from real done timestamps & scoped fetched runs)
  const scopedRepoSlugs = new Set(repos.map((r) => r.repo).filter(Boolean));
  const velocity = buildVelocity({ queueItems, githubBuildsByRepo, scopedRepoSlugs, nowMs });

  return {
    identity: {
      name:
        ownership.coordinatorTitle ||
        (repos.length === 1 ? repos[0].name : repos.length > 1 ? `${repos.length} repositories` : "Project overview"),
      ownershipMode: ownership.mode || "unconfigured",
      coordinatorId: ownership.coordinatorId || null,
      coordinatorTitle: ownership.coordinatorTitle || null,
      coordinatorDeepLink: ownership.coordinatorDeepLink || null,
      dbStatus: ownership.dbStatus || "missing",
      dbError: ownership.dbError || null,
      scopedSessionCount: sessions.length,
      scopedSessionIds: sessions.map((s) => s.id),
    },
    signals: {
      workstream: {
        total: queueItems.length,
        activeTotal,
        done: counts.done,
        readyToMerge: counts.readyToMerge,
        inProgress: counts.inProgress,
        blocked: counts.blocked,
        queued: counts.queued,
        cancelled: counts.cancelled,
        unknown: counts.unknown,
        percent: workstreamPercent,
        truncated: Boolean(projectQueue?.truncated),
      },
      workers: {
        busy: busySessions.length,
        waiting: waitingSessions.length,
        idle: idleSessions.length,
        total: workerPool.length,
        maxParallelRaw,
        maxParallelCap: parsedCap,
        mode: settings?.workerMode || null,
        activeWorkers: [...busySessions, ...waitingSessions, ...idleSessions].slice(0, 8).map((s) => ({
          id: s.id,
          title: s.title,
          activity: s.activity,
          branch: s.branch,
          repo: s.repo,
        })),
      },
      ci: {
        prPassed,
        prFailed,
        prPending,
        prUnknown,
        openPrCount,
        runPassed,
        runFailed,
        runRunning,
        runPending,
        totalRuns: runPassed + runFailed + runRunning + runPending,
        passRate: ciPassRate,
        githubFetchedCount,
        totalGithubRepos,
        lastGithubFetchAt,
        recentRuns,
      },
      releaseGate: {
        policy: freezePolicy,
        status: gateStatus,
        frozen,
        freezeReason,
        activeP0Count,
        latestVersion,
        latestVersionSource,
        latestVersionRepo,
        commitsSinceTag,
      },
      attentionCount: Array.isArray(inbox) ? inbox.length : 0,
    },
    queue: {
      hasTable: Boolean(projectQueue?.hasTable),
      truncated: Boolean(projectQueue?.truncated),
      items: queueItems,
    },
    releaseTracks,
    repos,
    cadences,
    newAutomationDeepLink: buildNewAutomationDeepLink({}),
    settings: {
      configured: Boolean(projectConfig?.hasTable && settings),
      dbStatus: ownership.dbStatus || "missing",
      omittedKeyCount: projectConfig?.omittedKeyCount || 0,
      updatedAt: projectConfig?.updatedAt || null,
      values: settings,
    },
    velocity,
  };
}

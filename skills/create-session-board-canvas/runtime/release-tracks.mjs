export const STATUS_RANK = Object.freeze({
  blocked: 0,
  ready_to_merge: 1,
  verifying: 2,
  integrated: 2,
  in_progress: 2,
  queued: 3,
  planned: 4,
  unknown: 5,
  deferred: 6,
  done: 7,
  delivered: 7,
  cancelled: 8,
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

function targetIdentity(value) {
  const label = String(value ?? "").trim();
  if (!label) return null;
  if (/^\d+$/.test(label)) return extractReleaseIdentity(`Build ${label}`);
  return extractReleaseIdentity(label, { allowBareSemver: true }) ||
    { key: `target:${label.toLowerCase()}`, label, sortNum: 0 };
}

export function buildReleaseTracks({
  queueItems = [], sessions = [], repos = [], ownerQueueVerified = true,
  activeReleaseScope, releaseEta, releases = [], nowMs = Date.now(),
} = {}) {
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
  const releaseTracks = new Map();
  for (const record of releases) {
    const ident = (/^build[-_# ]*\d+(?:\.\d+)*$/i.test(record.id) && extractReleaseIdentity(record.id)) ||
      targetIdentity(record.title);
    if (!ident) continue;
    const key = `${record.targetRepo || "workspace"}::${ident.key}`;
    const track = ensureTrack(`release:${record.id}`, ident.label, ident.sortNum, { coordinated: true });
    track.record = record;
    track.tokenKey = ident.key;
    track.sources.add("project_releases");
    if (record.targetRepo) track.repos.add(record.targetRepo);
    releaseTracks.set(record.id, track);
    queueTracksByRepoToken.set(key, queueTracksByRepoToken.has(key) ? null : track);
  }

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

  const assignedOwners = new Set();
  for (const item of queueItems) {
    // A canonical null leaves the item unassigned. Legacy queues lack the column.
    if (item.ownerSessionId && item.targetBuild !== undefined) assignedOwners.add(item.ownerSessionId);
    if (item.targetBuild === null) continue;
    const isReleaseKind = item.kind === "release";
    const ident =
      targetIdentity(item.targetBuild) ||
      extractReleaseIdentity(item.title, { allowBareSemver: isReleaseKind }) ||
      extractReleaseIdentity(item.description, { allowBareSemver: false }) ||
      (isReleaseKind ? { key: `queue:${item.id}`, label: item.title, sortNum: 0 } : null);
    if (!ident) continue;

    // Collect ALL existing tracks connected via explicit depends_on edges (in either direction) for the same token.
    const connected = new Set();
    for (const depId of releases.length ? [] : item.dependsOn || []) {
      const linked = trackByQueueItemId.get(depId);
      if (linked && linked.tokenKey === ident.key) connected.add(linked);
    }
    for (const other of releases.length ? [] : queueItems) {
      if ((other.dependsOn || []).includes(item.id)) {
        const linked = trackByQueueItemId.get(other.id);
        if (linked && linked.tokenKey === ident.key) connected.add(linked);
      }
    }

    const repoTokenKey = `${item.targetRepo || "workspace"}::${ident.key}`;
    const existingByRepo = releaseTracks.get(item.releaseId) || queueTracksByRepoToken.get(repoTokenKey);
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
    if (!track.record || !queueTracksByRepoToken.has(repoTokenKey)) queueTracksByRepoToken.set(repoTokenKey, track);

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
      if (track.record && dep.releaseId !== track.record.id) continue;
      if (!track.queueItems.has(dep.id)) {
        track.queueItems.set(dep.id, { ...dep, viaDependency: true });
        if (!trackByQueueItemId.has(dep.id)) trackByQueueItemId.set(dep.id, track);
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
    if (assignedOwners.has(session.id)) continue;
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

  // Queue completion alone never proves publication.
  const scopeLabel = String(activeReleaseScope ?? "").trim();
  const scope = targetIdentity(scopeLabel.replace(/\s*\([^()]+\)$/, ""));
  const ranked = [...tracks.values()]
    .map((track) => {
      const allQ = [...track.queueItems.values()].sort(
        (a, b) => (STATUS_RANK[a.status] ?? 9) - (STATUS_RANK[b.status] ?? 9) || a.id.localeCompare(b.id),
      );
      const deferred = allQ.filter((q) => q.status === "deferred").length;
      const activeQ = allQ.filter((q) => q.status !== "cancelled" && q.status !== "deferred");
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
          trackReleases.every((r) => !r.isDraft && !r.isPrerelease && Number.isFinite(Date.parse(r.publishedAt))),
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
      const anyInProgressQueue = activeQ.some((q) => ["in_progress", "queued", "integrated", "verifying"].includes(q.status));
      const anyReadyQueue = activeQ.some((q) => q.status === "ready_to_merge");
      const anyPlanned = activeQ.some((q) => q.status === "planned");
      const done = activeQ.filter((q) => q.status === "done" || q.status === "delivered").length;
      const allDoneQueue = activeQ.length > 0 && done === activeQ.length;
      const allCancelledQueue = queueBacked && !deferred && activeQ.length === 0 && childSessions.length === 0;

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
      } else if (allParticipatingReposPublished && !anyPlanned && !anyInProgressQueue && !anyReadyQueue && !anyBusySession && !anyIncompleteSession && !anyUnverifiedOpenPr) {
        status = "shipped";
      } else if (anyInProgressQueue || anyBusySession || anyIncompleteSession || anyUnverifiedOpenPr) {
        status = "in_progress";
      } else if (anyPlanned) {
        status = "planned";
      } else if (deferred && !activeQ.length) {
        status = "deferred";
      } else if (anyReadyQueue) {
        status = "ready_to_merge";
      } else if (allDoneQueue || anyCompleteSessionTasks) {
        // Tasks are done, but no published GitHub release or ready_to_merge queue state has been verified.
        status = "queue_done";
      } else if (anyDraftGh) {
        status = "draft";
      }

      const record = track.record;
      if (record) {
        if (record.status === "released") status = "shipped";
        else if (record.status === "cancelled") status = "cancelled";
        else if (record.status === "planned") status = "planned";
        else if (["in_progress", "testing", "shipping"].includes(record.status)) {
          status = anyBlockedQueue ? "blocked" : record.status;
        }
      }

      let progress;
      if (activeQ.length > 0 || deferred) {
        progress = {
          done,
          total: activeQ.length,
          percent: ownerQueueVerified && activeQ.length ? Math.floor((done * 100) / activeQ.length) : null,
          ...(deferred ? { deferred } : {}),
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
        record,
        completed: (!activeQ.length || allDoneQueue) && (!deferred || allDoneQueue) && (status === "shipped" || status === "queue_done") &&
          !trackReleases.some((r) => r.isDraft || r.isPrerelease) &&
          !childSessions.some((s) => s.prs.some((pr) => pr.state === "OPEN")),
        sources: [...track.sources],
        repos: [...track.repos],
        progress,
        githubRelease: primaryGithubRelease,
        queueItems: allQ.map((q) => ({
          id: q.id,
          title: q.title,
          priority: q.priority,
          status: q.status,
          localCommit: q.localCommit,
          blocker: ["blocked", "deferred"].includes(q.status) ? q.blocker : null,
          targetRepo: q.targetRepo,
          ownerSessionId: q.ownerSessionId,
          ownerDeepLink: q.ownerDeepLink || null,
          ownerUnavailable: q.ownerUnavailable,
          ownerTitle: q.ownerSession?.title || null,
          ownerWaiting: Boolean(q.ownerSession?.awaitingOperator),
          issueRef: q.issueRef,
          issueUrl: q.issueUrl,
          viaDependency: Boolean(q.viaDependency),
        })),
        sessions: childSessions.map((s) => ({ ...s, prs: s.prs.slice(0, 3) })),
      };
    })
    .sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true }));
  const known = ranked.filter((t) => releases.length ? t.record : t.progress.unit === "queue_items");
  const candidates = known.filter((t) => !["shipped", "cancelled", "deferred"].includes(t.status));
  const matches = scope ? known.filter((t) => tracks.get(t.id).tokenKey === scope.key) : [];
  const scopeRepo = scopeLabel.match(/\(([^()]+)\)$/)?.[1];
  const scoped = scopeRepo ? matches.filter((t) => queueTracksByRepoToken.get(`${scopeRepo}::${scope.key}`)?.id === t.id) : matches;
  const unique = scoped.length === 1 && candidates.includes(scoped[0]) ? scoped[0] : null;
  const current = unique ||
    candidates.find((t) => ["testing", "shipping"].includes(t.record?.status)) ||
    candidates.find((t) => t.record?.status === "in_progress") ||
    candidates.find((t) => t.queueItems.some((item) => ["in_progress", "verifying", "integrated"].includes(item.status))) ||
    candidates.find((t) => !t.record && t.progress.done < t.progress.total) ||
    candidates.find((t) => !t.record && !t.completed && !t.progress.deferred);
  if (current) current.current = true;
  // A fallback current track is not evidence that an estimate belongs to it.
  if (ownerQueueVerified && unique && releaseEta?.scope === scopeLabel &&
      releaseEta.as_of <= nowMs && nowMs < Math.min(releaseEta.expires_at, releaseEta.latest)) {
    current.eta = releaseEta;
  }
  for (const track of ranked) {
    const older = current?.sortNum && track.sortNum && track.sortNum < current.sortNum;
    track.history = track !== current && (track.record ? track.status === "shipped" : track.completed || Boolean(older));
  }
  const upcoming = ranked.filter((t) => t !== current && !t.history);
  const history = ranked.filter((t) => t.history).reverse();
  return current ? [current, ...upcoming, ...history] : [...upcoming, ...history];
}

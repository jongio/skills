import { DatabaseSync } from "node:sqlite";
import { QueueIdentityError, qualifyQueueId } from "./queue-source.mjs";
import { buildIssueDeepLink, isRepoFullName, isSafeSessionId } from "./web/deeplinks.mjs";

const MAX_QUEUE_ITEMS = 500;
const MAX_SCALAR_LEN = 120;
const MAX_TITLE_LEN = 240;
const MAX_DESC_LEN = 1000;
const SAFE_BRANCH_RE = /^[A-Za-z0-9._/-]{1,128}$/;
const SAFE_COMMIT_RE = /^[A-Za-z0-9._/-]{4,64}$/;
const ISSUE_REF_RE = /^([A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)\/([A-Za-z0-9._-]+)#([1-9]\d*)$/;

const ALLOWED_SCALAR_KEYS = Object.freeze({
  delivery_mode: "deliveryMode",
  merge_policy: "mergePolicy",
  local_push_policy: "localPushPolicy",
  release_freeze: "releaseFreeze",
  release_orchestration: "releaseOrchestration",
  active_release_scope: "activeReleaseScope",
  issue_tracking: "issueTracking",
  pr_copilot_review: "prCopilotReview",
  worker_mode: "workerMode",
  worker_agent: "workerAgent",
  max_parallel_workers: "maxParallelWorkers",
  max_active_workers: "maxActiveWorkers",
  session_board: "sessionBoard",
  manager_sweep: "managerSweep",
  architect_automation: "architectAutomation",
  manager_automation_id: "managerAutomationId",
  architect_automation_id: "architectAutomationId",
  architect_session_id: "architectSessionId",
});

const ALLOWED_JSON_KEYS = new Set([
  "active_release_eta",
  "repos_json",
  "pr_reviewers_json",
  "model_routing_json",
  "issue_tracking_repos_json",
  "accepted_unverified_ui_platforms_json",
]);

const KNOWN_QUEUE_STATUSES = new Set([
  "planned",
  "deferred",
  "queued",
  "in_progress",
  "verifying",
  "integrated",
  "delivered",
  "ready_to_merge",
  "blocked",
  "done",
  "cancelled",
]);

function cleanScalar(value, maxLen = MAX_SCALAR_LEN) {
  if (value == null) return null;
  const cleaned = String(value)
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .trim()
    .slice(0, maxLen);
  return cleaned || null;
}

function parseJsonSafe(raw) {
  if (raw == null) return null;
  if (typeof raw === "object") return raw;
  const text = String(raw).trim();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function parseStringList(raw, maxItems = 32, maxLen = 120) {
  const parsed = Array.isArray(raw) ? raw : parseJsonSafe(raw);
  if (!Array.isArray(parsed)) return [];
  const out = [];
  const seen = new Set();
  for (const item of parsed) {
    if (out.length >= maxItems) break;
    const text = cleanScalar(item, maxLen);
    if (!text || seen.has(text)) continue;
    seen.add(text);
    out.push(text);
  }
  return out;
}

function parseConfiguredRepos(raw) {
  const parsed = parseJsonSafe(raw);
  if (!Array.isArray(parsed)) return { internal: [], publicView: [] };
  const internal = [];
  const publicView = [];
  const seen = new Set();
  for (const entry of parsed) {
    if (!entry || typeof entry !== "object") continue;
    const rawRepo = cleanScalar(entry.repo ?? entry.github_repo, 140);
    const repo = rawRepo && isRepoFullName(rawRepo) ? rawRepo : null;
    const rawBranch = cleanScalar(entry.default_branch ?? entry.defaultBranch, 128);
    const defaultBranch = rawBranch && !rawBranch.startsWith("-") && SAFE_BRANCH_RE.test(rawBranch)
      ? rawBranch
      : "main";
    const projectId = cleanScalar(entry.project_id ?? entry.projectId, 128);
    const localPath = typeof entry.local_path === "string" && entry.local_path.trim()
      ? entry.local_path.trim().slice(0, 512)
      : typeof entry.localPath === "string" && entry.localPath.trim()
        ? entry.localPath.trim().slice(0, 512)
        : null;
    const key = repo || projectId || (localPath ? `local:${internal.length + 1}` : null);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    internal.push({ key, repo, defaultBranch, projectId, localPath });
    publicView.push({
      key,
      repo,
      defaultBranch,
      projectId,
      hasLocalPath: Boolean(localPath),
    });
    if (internal.length >= 25) break;
  }
  return { internal, publicView };
}

function parseModelRouting(raw) {
  const parsed = parseJsonSafe(raw);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
  const out = {};
  for (const [roleRaw, spec] of Object.entries(parsed)) {
    const role = cleanScalar(roleRaw, 40);
    if (!role || !spec || typeof spec !== "object" || Array.isArray(spec)) continue;
    const model = cleanScalar(spec.model, 80);
    const reasoningEffort = cleanScalar(spec.reasoning_effort ?? spec.reasoningEffort, 32);
    const contextTier = cleanScalar(spec.context_tier ?? spec.contextTier, 32);
    if (!model && !reasoningEffort && !contextTier) continue;
    out[role] = {
      model: model || null,
      reasoningEffort: reasoningEffort || null,
      contextTier: contextTier || null,
    };
    if (Object.keys(out).length >= 8) break;
  }
  return out;
}

function parseIssueTrackingRepos(raw) {
  const parsed = parseJsonSafe(raw);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
  const out = {};
  for (const [repo, mode] of Object.entries(parsed)) {
    const cleanRepo = cleanScalar(repo, 140);
    const cleanMode = cleanScalar(mode, 32);
    if (!cleanRepo || !isRepoFullName(cleanRepo) || !cleanMode) continue;
    out[cleanRepo] = cleanMode;
    if (Object.keys(out).length >= 25) break;
  }
  return out;
}

function parseReleaseEta(raw) {
  const value = parseJsonSafe(raw);
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const eta = {};
  for (const [key, limit] of Object.entries({ scope: MAX_SCALAR_LEN, audience: 80, uncertainty: 80, dependency: 160 })) {
    const field = value[key];
    if (typeof field !== "string" || cleanScalar(field, limit) !== field) return null;
    eta[key] = field;
  }
  for (const key of ["earliest", "latest", "as_of", "expires_at"]) {
    const field = value[key];
    if (typeof field !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(field)) return null;
    const ms = Date.parse(field);
    if (!Number.isFinite(ms) || new Date(ms).toISOString() !== field.replace(/(\d\d:\d\d:\d\d)Z$/, "$1.000Z")) return null;
    eta[key] = ms;
  }
  return eta.as_of <= eta.earliest && eta.earliest < eta.latest && eta.as_of < eta.expires_at ? eta : null;
}

function parseIssueRef(raw) {
  const text = cleanScalar(raw, 160);
  if (!text) return { issueRef: null, issueUrl: null, issueDeepLink: null };
  const match = ISSUE_REF_RE.exec(text);
  if (!match) return { issueRef: text, issueUrl: null, issueDeepLink: null };
  const [, owner, repo, numStr] = match;
  const num = Number(numStr);
  if (!isRepoFullName(`${owner}/${repo}`) || !Number.isInteger(num) || num <= 0) {
    return { issueRef: text, issueUrl: null, issueDeepLink: null };
  }
  return {
    issueRef: `${owner}/${repo}#${num}`,
    issueUrl: `https://github.com/${owner}/${repo}/issues/${num}`,
    issueDeepLink: buildIssueDeepLink({ owner, repo, number: num }),
  };
}

function extractRawConfigPairs(db) {
  const hasTable = Boolean(
    db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'project_config'").get(),
  );
  if (!hasTable) return { hasTable: false, pairs: [], updatedAt: null };

  const cols = new Set(
    db.prepare("PRAGMA table_info(project_config)").all().map((c) => String(c.name)),
  );
  const pairs = [];
  let latestUpdatedAt = null;
  const recordTimestamp = (ts) => {
    const clean = cleanScalar(ts, 64);
    if (!clean) return;
    if (!latestUpdatedAt || clean > latestUpdatedAt) latestUpdatedAt = clean;
  };

  if (cols.has("key") && cols.has("value")) {
    const selectSql = cols.has("updated_at")
      ? "SELECT key, value, updated_at FROM project_config LIMIT 200"
      : "SELECT key, value FROM project_config LIMIT 200";
    for (const row of db.prepare(selectSql).all()) {
      const k = cleanScalar(row.key, 80);
      if (!k) continue;
      pairs.push([k, row.value]);
      if (row.updated_at) recordTimestamp(row.updated_at);
    }
    return { hasTable: true, pairs, updatedAt: latestUpdatedAt };
  }

  // Legacy wide single-row table fallback: inspect only known column names.
  const selectable = [...cols].filter((name) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(name));
  if (selectable.length === 0) return { hasTable: true, pairs: [], updatedAt: null };
  const row = db.prepare(`SELECT ${selectable.join(", ")} FROM project_config LIMIT 1`).get();
  if (row && typeof row === "object") {
    for (const col of selectable) {
      if (col === "updated_at") {
        recordTimestamp(row[col]);
        continue;
      }
      if (col === "id") continue;
      pairs.push([col, row[col]]);
    }
  }
  return { hasTable: true, pairs, updatedAt: latestUpdatedAt };
}

export function readProjectConfigFromDb(db) {
  const { hasTable, pairs, updatedAt } = extractRawConfigPairs(db);
  if (!hasTable) {
    return {
      hasTable: false,
      settings: null,
      configuredRepos: [],
      omittedKeyCount: 0,
      updatedAt: null,
    };
  }

  const settings = {
    deliveryMode: null,
    mergePolicy: null,
    localPushPolicy: null,
    releaseFreeze: null,
    releaseOrchestration: null,
    activeReleaseScope: null,
    issueTracking: null,
    issueTrackingRepos: {},
    prCopilotReview: null,
    prReviewers: [],
    workerMode: null,
    workerAgent: null,
    maxParallelWorkers: null,
    modelRouting: {},
    sessionBoard: null,
    managerSweep: null,
    architectAutomation: null,
    managerAutomationId: null,
    architectAutomationId: null,
    architectSessionId: null,
    acceptedUnverifiedUiPlatforms: [],
    repos: [],
  };

  let configuredRepos = [];
  let releaseEta = null;
  let omittedKeyCount = 0;

  for (const [key, rawValue] of pairs) {
    if (Object.hasOwn(ALLOWED_SCALAR_KEYS, key)) {
      const targetKey = ALLOWED_SCALAR_KEYS[key];
      const value = cleanScalar(rawValue, MAX_SCALAR_LEN);
      if (
        (key === "manager_automation_id" ||
          key === "architect_automation_id" ||
          key === "architect_session_id") &&
        value &&
        !isSafeSessionId(value)
      ) {
        continue;
      }
      settings[targetKey] = value;
    } else if (ALLOWED_JSON_KEYS.has(key)) {
      if (key === "active_release_eta") {
        releaseEta = parseReleaseEta(rawValue);
      } else if (key === "repos_json") {
        const repos = parseConfiguredRepos(rawValue);
        configuredRepos = repos.internal;
        settings.repos = repos.publicView;
      } else if (key === "pr_reviewers_json") {
        settings.prReviewers = parseStringList(rawValue, 20, 80);
      } else if (key === "accepted_unverified_ui_platforms_json") {
        settings.acceptedUnverifiedUiPlatforms = parseStringList(rawValue, 12, 48);
      } else if (key === "model_routing_json") {
        settings.modelRouting = parseModelRouting(rawValue);
      } else if (key === "issue_tracking_repos_json") {
        settings.issueTrackingRepos = parseIssueTrackingRepos(rawValue);
      }
    } else {
      omittedKeyCount += 1;
    }
  }

  if (settings.maxActiveWorkers) settings.maxParallelWorkers = settings.maxActiveWorkers;
  return {
    hasTable: true,
    settings,
    releaseEta,
    configuredRepos,
    omittedKeyCount,
    updatedAt,
  };
}

export function readProjectQueueDetailsFromDb(db, { limit = MAX_QUEUE_ITEMS } = {}) {
  const releaseCols = new Set(db.prepare("PRAGMA table_info(project_releases)").all().map((col) => col.name));
  const releases = [];
  if (["id", "title", "target_repo"].every((col) => releaseCols.has(col))) {
    const fields = ["id", "title", "target_repo", "status", "summary", "shipped_at", "next_step"]
      .filter((col) => releaseCols.has(col));
    for (const row of db.prepare(`SELECT ${fields.join(", ")} FROM project_releases LIMIT ?`).all(MAX_QUEUE_ITEMS + 1)) {
      const repo = cleanScalar(row.target_repo, 140);
      const title = cleanScalar(row.title, MAX_TITLE_LEN);
      if (!title || !row.id || (repo && !isRepoFullName(repo))) continue;
      releases.push({ id: row.id, title, targetRepo: repo, status: cleanScalar(row.status, 32),
        summary: cleanScalar(row.summary, 500), nextStep: cleanScalar(row.next_step, 240),
        shippedAt: cleanScalar(row.shipped_at, 64) });
    }
  }
  const releasesTruncated = releases.length > MAX_QUEUE_ITEMS;
  if (releasesTruncated) releases.pop();
  const byRelease = new Map(releases.map((release) => [release.id, release]));
  const hasTable = Boolean(
    db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'project_queue'").get(),
  );
  if (!hasTable) {
    return { hasTable: false, items: [], releases, truncated: releasesTruncated };
  }

  const cols = new Set(
    db.prepare("PRAGMA table_info(project_queue)").all().map((c) => String(c.name)),
  );
  if (!cols.has("id") || !cols.has("title")) {
    throw new QueueIdentityError("project_queue table is missing required id or title columns");
  }

  const wanted = [
    "id",
    "title",
    "description",
    "kind",
    "priority",
    "target_repo",
    "target_build",
    "release_id",
    "blocker",
    "predicted_surfaces",
    "ratchet",
    "status",
    "depends_on",
    "owner_session_id",
    "local_commit",
    "issue_ref",
    "completed_at",
    "updated_at",
  ].filter((col) => cols.has(col));

  const safeLimit = Number.isInteger(limit) && limit > 0 ? Math.min(limit, 1000) : MAX_QUEUE_ITEMS;
  const rawRows = db
    .prepare(`SELECT ${wanted.join(", ")} FROM project_queue LIMIT ?`)
    .all(safeLimit + 1);
  const truncated = rawRows.length > safeLimit;
  const bounded = truncated ? rawRows.slice(0, safeLimit) : rawRows;

  const items = [];
  const seen = new Set();
  let depsTruncated = false;
  for (const row of bounded) {
    const rawId = String(row.id ?? "").trim();
    qualifyQueueId(rawId);
    const id = rawId;
    if (seen.has(id)) {
      throw new QueueIdentityError(`Duplicate project_queue identifier "${id}"`);
    }
    seen.add(id);

    const rawStatus = cleanScalar(row.status, 32)?.toLowerCase() || "queued";
    const status = KNOWN_QUEUE_STATUSES.has(rawStatus) ? rawStatus : "unknown";
    const rawRepo = cleanScalar(row.target_repo, 140);
    const targetRepo = rawRepo && isRepoFullName(rawRepo) ? rawRepo : null;
    let targetBuild = row.target_build === null ? null : cleanScalar(row.target_build) ?? undefined;
    const release = byRelease.get(row.release_id);
    const assigned = release && (!release.targetRepo || release.targetRepo.toLowerCase() === targetRepo?.toLowerCase());
    if (row.release_id) {
      // An unresolved assignment must not fall back to incidental build mentions.
      targetBuild = assigned ? release.title : null;
    } else if (releases.length && !targetBuild) {
      targetBuild = null;
    }
    const rawOwner = typeof row.owner_session_id === "string" ? row.owner_session_id.trim() : "";
    const ownerSessionId = rawOwner && isSafeSessionId(rawOwner) ? rawOwner : null;
    const rawCommit = cleanScalar(row.local_commit, 64);
    const localCommit = rawCommit && SAFE_COMMIT_RE.test(rawCommit) ? rawCommit : null;
    const { issueRef, issueUrl, issueDeepLink } = parseIssueRef(row.issue_ref);
    const rawDepArray = Array.isArray(row.depends_on) ? row.depends_on : parseJsonSafe(row.depends_on);
    const distinctDeps = [];
    const seenDeps = new Set();
    if (Array.isArray(rawDepArray)) {
      for (const rawDep of rawDepArray) {
        const depId = String(rawDep ?? "").trim();
        if (!depId) continue;
        qualifyQueueId(depId);
        if (seenDeps.has(depId)) continue;
        seenDeps.add(depId);
        distinctDeps.push(depId);
      }
    }
    if (distinctDeps.length > 24) {
      depsTruncated = true;
    }
    const dependsOn = distinctDeps.slice(0, 24);

    items.push({
      id,
      title: cleanScalar(row.title, MAX_TITLE_LEN) || id,
      description: cleanScalar(row.description, MAX_DESC_LEN) || "",
      kind: (cleanScalar(row.kind, 32) || "feature").toLowerCase(),
      priority: (cleanScalar(row.priority, 16) || "P1").toUpperCase().replace(/^(\d+)$/, "P$1"),
      targetRepo,
      targetBuild,
      releaseId: assigned ? release.id : null,
      blocker: cleanScalar(row.blocker),
      predictedSurfaces: parseStringList(row.predicted_surfaces, 20, 120),
      ratchet: Boolean(row.ratchet && row.ratchet !== "0" && row.ratchet !== "false"),
      status,
      dependsOn,
      ownerSessionId,
      ...(rawOwner && !ownerSessionId ? { ownerUnavailable: true } : {}),
      localCommit,
      issueRef,
      issueUrl,
      issueDeepLink,
      completedAt: cleanScalar(row.completed_at, 64),
      updatedAt: cleanScalar(row.updated_at, 64),
    });
  }

  return { hasTable: true, items, releases, truncated: truncated || depsTruncated || releasesTruncated };
}

export function readProjectOwnerDb(dbPath, timeoutMs = 50) {
  let db;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true, timeout: timeoutMs });
    db.exec("PRAGMA query_only = ON;");
    const config = readProjectConfigFromDb(db);
    const queue = readProjectQueueDetailsFromDb(db);
    return { ok: true, config, queue, error: null };
  } catch (error) {
    return {
      ok: false,
      identityError: error?.code === "QUEUE_IDENTITY_ERROR",
      config: { hasTable: false, settings: null, configuredRepos: [], omittedKeyCount: 0, updatedAt: null },
      queue: { hasTable: false, items: [], truncated: false },
      error: String(error?.message || error).slice(0, 200),
    };
  } finally {
    try { db?.close(); } catch { /* ensure zero retained handles */ }
  }
}

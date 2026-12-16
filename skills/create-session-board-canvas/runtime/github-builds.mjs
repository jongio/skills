import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { isRepoFullName } from "./web/deeplinks.mjs";

const execFileAsync = promisify(execFile);

const DEFAULT_TIMEOUT_MS = 8000;
const MAX_BUFFER_BYTES = 512 * 1024;
const MAX_REPOS_PER_FETCH = 10;
const MAX_CONCURRENCY = 3;
const SAFE_BRANCH_RE = /^[A-Za-z0-9._/-]{1,128}$/;

async function defaultRunGh(args, { timeoutMs = DEFAULT_TIMEOUT_MS, signal } = {}) {
  const { stdout } = await execFileAsync("gh", args, {
    shell: false,
    timeout: timeoutMs,
    maxBuffer: MAX_BUFFER_BYTES,
    windowsHide: true,
    signal,
  });
  return String(stdout ?? "");
}

function safeGithubHttpsUrl(raw) {
  if (typeof raw !== "string" || !raw.trim()) return null;
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== "https:" || parsed.username || parsed.password) return null;
    return parsed.href;
  } catch {
    return null;
  }
}

export function classifyRunOutcome(statusRaw, conclusionRaw) {
  const status = String(statusRaw || "").toLowerCase();
  const conclusion = String(conclusionRaw || "").toLowerCase();
  if (["in_progress", "queued", "waiting", "pending", "requested"].includes(status)) {
    return status === "in_progress" ? "running" : "pending";
  }
  if (status && status !== "completed" && !conclusion) return "running";
  if (["success", "neutral", "skipped"].includes(conclusion)) return "passed";
  if (["failure", "timed_out", "action_required", "startup_failure", "stale"].includes(conclusion)) return "failed";
  if (conclusion === "cancelled") return "cancelled";
  return "unknown";
}

function normalizeRun(raw) {
  if (!raw || typeof raw !== "object") return null;
  const id = raw.databaseId ?? raw.id;
  if (id == null) return null;
  const outcome = classifyRunOutcome(raw.status, raw.conclusion);
  return {
    id: String(id),
    name: String(raw.workflowName || raw.name || "Workflow").trim().slice(0, 100),
    title: String(raw.displayTitle || raw.workflowName || "Workflow run").trim().slice(0, 140),
    status: String(raw.status || "unknown").toLowerCase(),
    conclusion: raw.conclusion ? String(raw.conclusion).toLowerCase() : null,
    outcome,
    headBranch: raw.headBranch ? String(raw.headBranch).trim().slice(0, 128) : null,
    headSha: raw.headSha ? String(raw.headSha).trim().slice(0, 40) : null,
    event: raw.event ? String(raw.event).trim().slice(0, 40) : null,
    url: safeGithubHttpsUrl(raw.url),
    createdAt: typeof raw.createdAt === "string" ? raw.createdAt : null,
    updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : null,
  };
}

function normalizeRelease(raw, repo) {
  if (!raw || typeof raw !== "object") return null;
  const tagName = typeof raw.tagName === "string" ? raw.tagName.trim().slice(0, 80) : "";
  if (!tagName) return null;
  return {
    tagName,
    name: typeof raw.name === "string" && raw.name.trim() ? raw.name.trim().slice(0, 120) : tagName,
    isDraft: Boolean(raw.isDraft),
    isPrerelease: Boolean(raw.isPrerelease),
    isLatest: Boolean(raw.isLatest),
    publishedAt: typeof raw.publishedAt === "string" && raw.publishedAt ? raw.publishedAt : (typeof raw.createdAt === "string" ? raw.createdAt : null),
    url: `https://github.com/${repo}/releases/tag/${encodeURIComponent(tagName)}`,
  };
}

function formatGhError(error) {
  if (error?.code === "ENOENT") {
    return "GitHub CLI (gh) is not installed on this host.";
  }
  const stderr = typeof error?.stderr === "string" ? error.stderr.trim() : "";
  const msg = stderr || String(error?.message || error || "");
  if (error?.killed || /timed? ?out/i.test(msg)) {
    return "GitHub CLI request timed out.";
  }
  if (/not logged in|authentication|gh auth login|401/i.test(msg)) {
    return "GitHub CLI is not authenticated. Run `gh auth login` to fetch Actions and Releases.";
  }
  if (/rate limit|403/i.test(msg)) {
    return "GitHub API rate limit or access restriction reached. Try again later.";
  }
  if (/404|not found|could not resolve to a repository/i.test(msg)) {
    return "Repository not found or inaccessible via GitHub CLI.";
  }
  return "GitHub CLI request failed.";
}

export function createGithubBuildsClient({
  runGh = defaultRunGh,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  now = Date.now,
} = {}) {
  const byRepo = new Map();
  let activeController = null;

  function abort() {
    if (activeController) {
      activeController.abort();
      activeController = null;
    }
  }

  async function fetchSingleRepo({ repo, defaultBranch = "main" }, signal) {
    if (!isRepoFullName(repo)) {
      return {
        repo,
        status: "error",
        fetchedAt: new Date(now()).toISOString(),
        runs: [],
        releases: [],
        runsError: "Invalid repository identifier",
        releasesError: "Invalid repository identifier",
      };
    }

    const safeBranch =
      typeof defaultBranch === "string" &&
      defaultBranch.trim() &&
      !defaultBranch.startsWith("-") &&
      SAFE_BRANCH_RE.test(defaultBranch.trim())
        ? defaultBranch.trim()
        : "main";

    const runsArgs = [
      "run",
      "list",
      "-R",
      repo,
      "--branch",
      safeBranch,
      "--limit",
      "7",
      "--json",
      "databaseId,displayTitle,workflowName,status,conclusion,headBranch,headSha,url,createdAt,updatedAt,event",
    ];
    const releasesArgs = [
      "release",
      "list",
      "-R",
      repo,
      "--limit",
      "5",
      "--json",
      "tagName,name,isDraft,isPrerelease,isLatest,publishedAt,createdAt",
    ];

    const [runsOutcome, releasesOutcome] = await Promise.allSettled([
      runGh(runsArgs, { timeoutMs, signal }),
      runGh(releasesArgs, { timeoutMs, signal }),
    ]);

    if (signal?.aborted) {
      return null;
    }

    let runs = [];
    let runsError = null;
    if (runsOutcome.status === "fulfilled") {
      try {
        const parsed = JSON.parse(runsOutcome.value || "[]");
        runs = Array.isArray(parsed) ? parsed.map(normalizeRun).filter(Boolean) : [];
      } catch {
        runsError = "Malformed workflow runs response from gh";
      }
    } else {
      runsError = formatGhError(runsOutcome.reason);
    }

    let releases = [];
    let releasesError = null;
    if (releasesOutcome.status === "fulfilled") {
      try {
        const parsed = JSON.parse(releasesOutcome.value || "[]");
        releases = Array.isArray(parsed)
          ? parsed.map((r) => normalizeRelease(r, repo)).filter(Boolean)
          : [];
      } catch {
        releasesError = "Malformed releases response from gh";
      }
    } else {
      releasesError = formatGhError(releasesOutcome.reason);
    }

    const bothFailed = Boolean(runsError && releasesError);
    const unavailable =
      (runsOutcome.status === "rejected" && runsOutcome.reason?.code === "ENOENT") ||
      (releasesOutcome.status === "rejected" && releasesOutcome.reason?.code === "ENOENT");

    return {
      repo,
      status: unavailable ? "unavailable" : bothFailed ? "error" : "fetched",
      fetchedAt: new Date(now()).toISOString(),
      runs,
      releases,
      runsError,
      releasesError,
    };
  }

  async function fetchForRepos(targets = []) {
    abort();
    const controller = new AbortController();
    activeController = controller;

    const validTargets = [];
    const seen = new Set();
    for (const item of Array.isArray(targets) ? targets : []) {
      const repo = typeof item === "string" ? item : item?.repo;
      if (!isRepoFullName(repo) || seen.has(repo)) continue;
      seen.add(repo);
      validTargets.push({
        repo,
        defaultBranch: typeof item === "object" && item?.defaultBranch ? item.defaultBranch : "main",
      });
      if (validTargets.length >= MAX_REPOS_PER_FETCH) break;
    }

    let index = 0;
    const fetched = [];

    async function worker() {
      while (index < validTargets.length && !controller.signal.aborted) {
        const target = validTargets[index++];
        const result = await fetchSingleRepo(target, controller.signal);
        if (result && !controller.signal.aborted) {
          byRepo.set(target.repo, result);
          fetched.push(result);
        }
      }
    }

    const workers = Array.from({ length: Math.min(MAX_CONCURRENCY, validTargets.length) }, () => worker());
    await Promise.all(workers);
    if (activeController === controller) activeController = null;
    return fetched;
  }

  return {
    fetchForRepos,
    snapshot: () => new Map(byRepo),
    abort,
    clear: () => byRepo.clear(),
  };
}

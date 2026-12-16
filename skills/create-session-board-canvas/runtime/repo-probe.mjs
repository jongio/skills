import { execFile } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const DEFAULT_TIMEOUT_MS = 3000;
const DEFAULT_TTL_MS = 30000;
const MAX_BUFFER_BYTES = 256 * 1024;
const MAX_MANIFEST_BYTES = 16 * 1024;
const MAX_CONCURRENCY = 4;

const GIT_SAFE_FLAGS = ["--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "core.untrackedCache=false"];

async function defaultRunGit(cwd, args, { timeoutMs = DEFAULT_TIMEOUT_MS, signal } = {}) {
  const { stdout } = await execFileAsync("git", [...GIT_SAFE_FLAGS, ...args], {
    cwd,
    shell: false,
    timeout: timeoutMs,
    maxBuffer: MAX_BUFFER_BYTES,
    windowsHide: true,
    signal,
  });
  return String(stdout ?? "");
}

export function parsePorcelainV2Branch(output) {
  let branch = null;
  let headSha = null;
  let ahead = null;
  let behind = null;
  let dirtyCount = 0;

  for (const line of String(output || "").split(/\r?\n/)) {
    if (!line) continue;
    if (line.startsWith("# branch.oid ")) {
      const sha = line.slice("# branch.oid ".length).trim();
      if (sha && sha !== "(initial)") headSha = sha;
    } else if (line.startsWith("# branch.head ")) {
      const head = line.slice("# branch.head ".length).trim();
      branch = head === "(detached)" ? "detached" : head || null;
    } else if (line.startsWith("# branch.ab ")) {
      const match = /\+(\d+)\s+-(\d+)/.exec(line);
      if (match) {
        ahead = Number(match[1]);
        behind = Number(match[2]);
      }
    } else if (!line.startsWith("#")) {
      dirtyCount += 1;
    }
  }

  return { branch, headSha, ahead, behind, dirtyCount };
}

function readLocalManifestVersion(repoDir) {
  for (const candidate of ["plugin.json", "package.json"]) {
    const filePath = join(repoDir, candidate);
    try {
      const info = statSync(filePath);
      if (!info.isFile() || info.size <= 0 || info.size > MAX_MANIFEST_BYTES) continue;
      const parsed = JSON.parse(readFileSync(filePath, "utf8"));
      if (typeof parsed?.version === "string" && parsed.version.trim()) {
        return { version: parsed.version.trim().slice(0, 64), source: candidate };
      }
    } catch {
      /* ignore unreadable or malformed manifest */
    }
  }
  return { version: null, source: null };
}

function isVerifiedGitDir(rawPath) {
  if (typeof rawPath !== "string" || !rawPath.trim()) return null;
  try {
    const resolved = resolve(rawPath.trim());
    const info = statSync(resolved);
    if (!info.isDirectory()) return null;
    if (!existsSync(join(resolved, ".git"))) return null;
    return resolved;
  } catch {
    return null;
  }
}

export function createRepoProbe({
  runGit = defaultRunGit,
  ttlMs = DEFAULT_TTL_MS,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  now = Date.now,
} = {}) {
  const cache = new Map();
  let activeController = null;

  function abort() {
    if (activeController) {
      activeController.abort();
      activeController = null;
    }
  }

  function clearCache() {
    cache.clear();
  }

  async function probeSingle(rawPath, signal) {
    const cwd = isVerifiedGitDir(rawPath);
    if (!cwd) {
      return {
        available: false,
        reason: rawPath ? "Local git repository not found at path" : "Remote-only repository",
        probedAt: new Date(now()).toISOString(),
      };
    }

    const cached = cache.get(cwd);
    if (cached && now() - cached.at < ttlMs) {
      return cached.value;
    }

    try {
      const [statusOut, logOut, tagOut] = await Promise.all([
        runGit(cwd, ["status", "--porcelain=v2", "--branch"], { timeoutMs, signal }),
        runGit(cwd, ["log", "-1", "--format=%h%x1f%s%x1f%cI"], { timeoutMs, signal }).catch(() => ""),
        runGit(cwd, ["describe", "--tags", "--abbrev=0"], { timeoutMs, signal }).catch(() => ""),
      ]);

      if (signal?.aborted) {
        return { available: false, reason: "Probe cancelled", probedAt: new Date(now()).toISOString() };
      }

      const parsedStatus = parsePorcelainV2Branch(statusOut);
      const logParts = String(logOut || "").trim().split("\x1f");
      const headShortSha = (logParts[0] || (parsedStatus.headSha ? parsedStatus.headSha.slice(0, 8) : "")).trim() || null;
      const headSubject = (logParts[1] || "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 120) || null;
      const headCommittedAt = (logParts[2] || "").trim() || null;

      const latestTag = String(tagOut || "").trim().split(/\r?\n/)[0]?.trim() || null;
      let commitsSinceTag = null;
      let latestTagAt = null;
      if (latestTag && !latestTag.startsWith("-")) {
        const [countOut, tagDateOut] = await Promise.all([
          runGit(cwd, ["rev-list", "--count", `${latestTag}..HEAD`], { timeoutMs, signal }).catch(() => ""),
          runGit(cwd, ["log", "-1", "--format=%cI", latestTag], { timeoutMs, signal }).catch(() => ""),
        ]);
        if (signal?.aborted) {
          return { available: false, reason: "Probe cancelled", probedAt: new Date(now()).toISOString() };
        }
        const trimmedCount = String(countOut || "").trim();
        if (/^\d+$/.test(trimmedCount)) {
          commitsSinceTag = Number(trimmedCount);
        }
        latestTagAt = String(tagDateOut || "").trim() || null;
      }

      if (signal?.aborted) {
        return { available: false, reason: "Probe cancelled", probedAt: new Date(now()).toISOString() };
      }

      const manifest = readLocalManifestVersion(cwd);
      const value = {
        available: true,
        branch: parsedStatus.branch,
        dirtyCount: parsedStatus.dirtyCount,
        ahead: parsedStatus.ahead,
        behind: parsedStatus.behind,
        headShortSha,
        headSubject,
        headCommittedAt,
        latestTag,
        commitsSinceTag,
        latestTagAt,
        manifestVersion: manifest.version,
        manifestSource: manifest.source,
        probedAt: new Date(now()).toISOString(),
        error: null,
      };
      cache.set(cwd, { at: now(), value });
      return value;
    } catch (error) {
      // Return categorized reasons only so raw checkout paths from git stderr never leak into SSE state.
      const reason = signal?.aborted
        ? "Probe cancelled"
        : error?.code === "ENOENT"
          ? "Git executable unavailable"
          : error?.killed || /timed? ?out/i.test(String(error?.message || ""))
            ? "Git probe timed out"
            : "Git probe failed";
      const value = {
        available: false,
        reason,
        probedAt: new Date(now()).toISOString(),
        error: reason,
      };
      return value;
    }
  }

  async function probeMany(targets = []) {
    abort();
    const controller = new AbortController();
    activeController = controller;
    const results = new Map();
    const queue = Array.isArray(targets) ? targets.filter((t) => t && t.key) : [];
    let index = 0;

    async function worker() {
      while (index < queue.length && !controller.signal.aborted) {
        const item = queue[index++];
        const probed = await probeSingle(item.localPath, controller.signal);
        if (!controller.signal.aborted) {
          results.set(item.key, probed);
        }
      }
    }

    const workers = Array.from({ length: Math.min(MAX_CONCURRENCY, queue.length) }, () => worker());
    await Promise.all(workers);
    if (activeController === controller) activeController = null;
    return results;
  }

  return {
    probeSingle,
    probeMany,
    abort,
    clearCache,
  };
}

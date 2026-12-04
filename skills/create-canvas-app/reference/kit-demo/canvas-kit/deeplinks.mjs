// canvas-kit/deeplinks.mjs
//
// Deep links INTO the GitHub Copilot App, for canvases that need to open a
// session, jump to a surface, or otherwise integrate with the host app. Pure JS
// (no Node, no DOM) so it imports from BOTH the browser view (web/app.mjs, via
// /kit/deeplinks.mjs or /kit/client.mjs) and the SDK-free server (canvas.mjs).
//
// Grounded in the Copilot App's public deep-link contract:
//   * The official scheme is `ghapp://` (the app also accepts compatibility
//     schemes in `safeDeepLinkUrl`).
//   * A canvas renders these as ordinary anchors with `target="_blank"`: the
//     webview intercepts the trusted click and routes an accepted-scheme URL
//     into the app's confirmation-gated deeplink pipeline. So a canvas needs
//     only to BUILD a correct URL (no OS launcher, no IPC, no SDK).
//   * Every builder validates its inputs to match the app's parsing and encodes
//     params via URLSearchParams, so attacker-influenced text (a decision title,
//     a fetched value) can neither inject an extra query key nor change the
//     target route. Free-form prompt text additionally goes through
//     `quoteUntrusted` so it reads as data to the agent.

/** Official documented app scheme. Rendered links should use this one. */
export const APP_DEEP_LINK_SCHEME = "ghapp";

// Accepted compatibility schemes for `safeDeepLinkUrl`; builders emit ghapp://.
const ACCEPTED_SCHEMES = new Set(["ghapp:", "github-app:", "gh:"]);

const SESSION_MODES = new Set(["plan", "interactive", "autopilot"]);
const WORKSPACE_MODES = new Set(["worktree", "checkout"]);
const REASONING_EFFORTS = new Set(["none", "minimal", "low", "medium", "high", "xhigh", "max"]);
const AUTOMATION_TRIGGERS = new Set(["manual", "hourly", "daily", "weekly"]);
const AUTOMATION_MODES = new Set(["local", "cloud"]);

// Mirror the Copilot App's repository validation so every built link passes parsing:
//   owner: <=39 chars, alphanumeric with internal hyphens (no leading/trailing hyphen)
//   repo:  <=100 chars, [A-Za-z0-9._-], not "." or ".."
const OWNER_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/;
const REPO_RE = /^[A-Za-z0-9._-]+$/;
// A conservative safe token (ids). Prevents extra path segments or query keys.
const SAFE_ID_RE = /^[A-Za-z0-9._-]+$/;
// Canvas id contract: 1-128 chars, alphanumeric start, then [A-Za-z0-9._-].
const CANVAS_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
// Plain positive decimal digits (rejects scientific notation and hex literals).
const DECIMAL_POS_INT_RE = /^[1-9]\d*$/;
const TIME_HHMM_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
const BARE_HOST_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*(?::([1-9]\d{0,4}))?$/;

function isOwner(v) {
  return typeof v === "string" && v.length > 0 && v.length <= 39 && OWNER_RE.test(v);
}

function isRepoName(v) {
  return (
    typeof v === "string" &&
    v.length > 0 &&
    v.length <= 100 &&
    v !== "." &&
    v !== ".." &&
    REPO_RE.test(v)
  );
}

// A safe session/workspace id: 1-256 chars of [A-Za-z0-9._-], excluding the dot
// segments "." and ".." (which WHATWG URL parsing would otherwise collapse into an
// id-less path). Shared by the `sessions/:sessionId` route and `session/new`'s
// `parent` param.
function isSafeSessionId(v) {
  return (
    typeof v === "string" &&
    v.length > 0 &&
    v.length <= 256 &&
    v !== "." &&
    v !== ".." &&
    SAFE_ID_RE.test(v)
  );
}

/**
 * True when `value` is a valid `owner/repo` full name, matching the Copilot
 * App's validation. Exposed so a canvas can check a repo before offering a link.
 * @param {unknown} value
 * @returns {boolean}
 */
export function isRepoFullName(value) {
  if (typeof value !== "string") return false;
  const parts = value.split("/");
  return parts.length === 2 && isOwner(parts[0]) && isRepoName(parts[1]);
}

// A positive integer, or null. Accepts a safe positive integer number or a plain
// decimal digit string (rejecting scientific notation like "6.602e3" or hex).
function toPositiveInt(v) {
  if (v == null || v === "") return null;
  if (typeof v === "number") {
    return Number.isSafeInteger(v) && v > 0 ? v : null;
  }
  if (typeof v === "string") {
    const trimmed = v.trim();
    if (!DECIMAL_POS_INT_RE.test(trimmed)) return null;
    const n = Number(trimmed);
    return Number.isSafeInteger(n) && n > 0 ? n : null;
  }
  return null;
}

// Weekly day 0-6 (0 = Sunday), or null.
function toDay(v) {
  if (v == null || v === "") return null;
  const s = typeof v === "number" ? String(v) : typeof v === "string" ? v.trim() : "";
  if (!/^[0-6]$/.test(s)) return null;
  return Number(s);
}

function normalizeBareHost(v) {
  if (typeof v !== "string") return null;
  const trimmed = v.trim();
  if (!trimmed || trimmed.length > 255) return null;
  const m = BARE_HOST_RE.exec(trimmed);
  if (!m) return null;
  if (m[1] !== undefined) {
    const port = Number(m[1]);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  }
  return trimmed;
}

function parseOptionalBoundedToken(v, max = 200) {
  if (v == null || v === "") return { present: false, value: null };
  if (typeof v !== "string") return { present: true, value: null };
  if (/[\u0000-\u001f\u007f]/.test(v)) return { present: true, value: null };
  const trimmed = v.trim();
  if (!trimmed || trimmed.length > max) return { present: true, value: null };
  return { present: true, value: trimmed };
}

// Free-text param (prompt). URLSearchParams percent-encodes the value, so it is
// URL-safe regardless; we only strip NUL + C0 control chars (KEEPING tab/newline,
// so a multi-line prompt survives) and cap length. Untrusted CONTENT should be
// wrapped by the caller with `quoteUntrusted` before it reaches here.
function cleanText(v, max = 4096) {
  if (v == null) return "";
  return String(v)
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "")
    .slice(0, max)
    .trim();
}

// Structured single-line param (branch, automation name). Strips ALL control
// chars and caps length. Returns "" when nothing usable remains.
function cleanLine(v, max = 512) {
  if (v == null) return "";
  return String(v).replace(/[\u0000-\u001f\u007f]/g, "").slice(0, max).trim();
}

/**
 * Validate + normalize an app deep link. Returns the normalized URL string, or
 * null for anything that isn't an accepted-scheme URL. Control chars and
 * over-long input are rejected as defense-in-depth even though the builders
 * here never introduce them. Every builder funnels through this, so a bad link
 * surfaces as null rather than a broken href.
 * @param {unknown} raw
 * @returns {string|null}
 */
export function safeDeepLinkUrl(raw) {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > 4096) return null;
  if (/[\u0000-\u001f\u007f]/.test(raw)) return null;
  let u;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (!ACCEPTED_SCHEMES.has(u.protocol)) return null;
  return u.href;
}

/**
 * Wrap attacker-influenced free text in guillemets so it reads as DATA, not an
 * instruction, when embedded in a prompt handed to the agent. Existing guillemets
 * are stripped first so a hostile value can't forge the boundary.
 * @param {unknown} value
 * @returns {string}
 */
export function quoteUntrusted(value) {
  return `\u00ab${String(value ?? "").replace(/[\u00ab\u00bb]/g, "")}\u00bb`;
}

/**
 * Build a `ghapp://session/new` deep link: the primary way a canvas opens a
 * session in the app.
 *
 * Supports two modes:
 * 1. Repository session (`repo` is a valid `owner/repo`):
 *    - Target selectors (`pr`, `issue`, `branch`, `sourceBranch`) are mutually
 *      exclusive (at most one may be set).
 *    - `parent` nests under an existing workspace id; cannot combine with `pr`,
 *      `issue`, or `sourceBranch` (may combine with `branch`).
 *    - `canvas` opens a repository canvas id (1-128 safe chars); cannot combine
 *      with `pr`, `issue`, or `sourceBranch`.
 *    - `workspace` (`"worktree"` | `"checkout"`): `"checkout"` cannot combine
 *      with `pr`, `issue`, or `branch`.
 *    - `host`: bare GitHub host (e.g. `ghe.example.com`).
 *    - `agent` cannot be combined with `repo`.
 * 2. Repository-free session (`repo` omitted):
 *    - Requires at least one of `prompt`, `agent`, or `model`.
 *    - Cannot include repo-only params (`pr`, `issue`, `branch`, `sourceBranch`,
 *      `parent`, `canvas`, `workspace`, `host`).
 *
 * `model` and `reasoningEffort` (`reasoning_effort`, requires `model`) and
 * `mode` (`plan` | `interactive` | `autopilot`) work in both modes. Returns
 * null on invalid or conflicting inputs. Never put secrets in `prompt`.
 * @param {object} parts
 * @returns {string|null}
 */
export function buildSessionDeepLink({
  repo,
  prompt,
  pr,
  issue,
  branch,
  sourceBranch,
  parent,
  canvas,
  workspace,
  host,
  agent,
  model,
  reasoningEffort,
  mode,
} = {}) {
  if (mode != null && mode !== "" && !SESSION_MODES.has(mode)) return null;

  const agentParsed = parseOptionalBoundedToken(agent);
  if (agentParsed.present && (!agentParsed.value || agentParsed.value.toLowerCase() === "default")) {
    return null;
  }
  const modelParsed = parseOptionalBoundedToken(model);
  if (modelParsed.present && !modelParsed.value) return null;

  let effortStr = null;
  if (reasoningEffort != null && reasoningEffort !== "") {
    if (!modelParsed.value) return null;
    if (typeof reasoningEffort !== "string" || !REASONING_EFFORTS.has(reasoningEffort)) return null;
    effortStr = reasoningEffort;
  }

  const promptStr = cleanText(prompt);
  const hasRepo = repo != null && repo !== "";

  if (!hasRepo) {
    // Repo-free session: reject any repo-only param and require prompt, agent, or model.
    const hasRepoOnly =
      (pr != null && pr !== "") ||
      (issue != null && issue !== "") ||
      (branch != null && branch !== "") ||
      (sourceBranch != null && sourceBranch !== "") ||
      (parent != null && parent !== "") ||
      (canvas != null && canvas !== "") ||
      (workspace != null && workspace !== "") ||
      (host != null && host !== "");
    if (hasRepoOnly) return null;
    if (!promptStr && !agentParsed.value && !modelParsed.value) return null;

    const params = new URLSearchParams();
    if (promptStr) params.set("prompt", promptStr);
    if (agentParsed.value) params.set("agent", agentParsed.value);
    if (modelParsed.value) params.set("model", modelParsed.value);
    if (effortStr) params.set("reasoning_effort", effortStr);
    if (mode && SESSION_MODES.has(mode)) params.set("mode", mode);
    return safeDeepLinkUrl(`${APP_DEEP_LINK_SCHEME}://session/new?${params.toString()}`);
  }

  if (!isRepoFullName(repo)) return null;
  if (agentParsed.present) return null; // agent is only supported for repo-free sessions

  const prNum = toPositiveInt(pr);
  if (pr != null && pr !== "" && prNum == null) return null;
  const issueNum = toPositiveInt(issue);
  if (issue != null && issue !== "" && issueNum == null) return null;
  const branchStr = cleanLine(branch);
  const sourceBranchStr = cleanLine(sourceBranch);

  // Target selectors are mutually exclusive: at most one may be set.
  const selectors =
    (prNum != null ? 1 : 0) +
    (issueNum != null ? 1 : 0) +
    (branchStr ? 1 : 0) +
    (sourceBranchStr ? 1 : 0);
  if (selectors > 1) return null;

  let parentId = null;
  if (parent != null && parent !== "") {
    if (!isSafeSessionId(parent)) return null;
    if (prNum != null || issueNum != null || sourceBranchStr) return null;
    parentId = parent;
  }

  let canvasId = null;
  if (canvas != null && canvas !== "") {
    if (typeof canvas !== "string" || !CANVAS_ID_RE.test(canvas)) return null;
    if (prNum != null || issueNum != null || sourceBranchStr) return null;
    canvasId = canvas;
  }

  let workspaceStr = null;
  if (workspace != null && workspace !== "") {
    if (typeof workspace !== "string" || !WORKSPACE_MODES.has(workspace)) return null;
    if (workspace === "checkout" && (prNum != null || issueNum != null || branchStr)) return null;
    workspaceStr = workspace;
  }

  let hostStr = null;
  if (host != null && host !== "") {
    hostStr = normalizeBareHost(host);
    if (!hostStr) return null;
  }

  const params = new URLSearchParams();
  params.set("repo", repo);
  if (hostStr) params.set("host", hostStr);
  if (prNum != null) params.set("pr", String(prNum));
  else if (issueNum != null) params.set("issue", String(issueNum));
  else if (branchStr) params.set("branch", branchStr);
  else if (sourceBranchStr) params.set("source_branch", sourceBranchStr);
  if (parentId) params.set("parent", parentId);
  if (canvasId) params.set("canvas", canvasId);
  if (workspaceStr) params.set("workspace", workspaceStr);
  if (promptStr) params.set("prompt", promptStr);
  if (mode && SESSION_MODES.has(mode)) params.set("mode", mode);
  if (modelParsed.value) params.set("model", modelParsed.value);
  if (effortStr) params.set("reasoning_effort", effortStr);

  return safeDeepLinkUrl(`${APP_DEEP_LINK_SCHEME}://session/new?${params.toString()}`);
}

/**
 * `ghapp://sessions/:sessionId`: open an existing session/workspace by id.
 * Returns null for an id that isn't a safe token (so it can't smuggle extra path
 * segments or query keys), including the dot segments `.` and `..` which WHATWG
 * URL parsing would otherwise collapse into an id-less `ghapp://sessions/` link.
 * @param {string} sessionId
 * @returns {string|null}
 */
export function buildSessionDetailDeepLink(sessionId) {
  if (!isSafeSessionId(sessionId)) return null;
  return safeDeepLinkUrl(`${APP_DEEP_LINK_SCHEME}://sessions/${sessionId}`);
}

/**
 * `ghapp://sessions/:sessionId/restart`: restart a session's Copilot CLI process
 * - kill the child process and spawn a fresh one, the same operation as the
 * `/restart-session` slash command. Reach for this when a canvas needs the app to
 * pick up process-start-resolved state (MCP servers, extensions resolved at
 * launch) that a plain `plugins.reload()` / `skills.reload()` re-reads from disk
 * but can't actually respawn.
 *
 * The route is DESTRUCTIVE (queued input and any in-flight response are discarded)
 * and a global entry point, so the app ALWAYS shows a confirmation dialog before
 * restarting and never navigates or self-approves - the canvas only BUILDS the
 * URL. The id is resolved against the app's own live sessions, so an id that is
 * not a session on this device (or one that runs on a remote host) is rejected
 * before the dialog rather than prompting for something known to fail. `sessionId`
 * must be the same safe token shape as {@link buildSessionDetailDeepLink};
 * returns null otherwise, so a caller can withhold the control instead of
 * rendering a dead link.
 * @param {string} sessionId
 * @returns {string|null}
 */
export function buildSessionRestartDeepLink(sessionId) {
  if (!isSafeSessionId(sessionId)) return null;
  return safeDeepLinkUrl(`${APP_DEEP_LINK_SCHEME}://sessions/${sessionId}/restart`);
}

/** `ghapp://chats`: open the Chats surface. */
export function buildChatsDeepLink() {
  return safeDeepLinkUrl(`${APP_DEEP_LINK_SCHEME}://chats`);
}

/**
 * `ghapp://chats/new?prompt=<text>`: create a NEW chat and optionally send
 * `prompt`. The app shows a confirmation dialog before creating the chat;
 * denying or dismissing is a no-op. A non-empty `prompt` is REQUIRED - returns
 * null without one. Optional `send` (boolean, default true on the host),
 * `agent` (non-"default" custom agent id/name), `model`, and `reasoningEffort`
 * (requires `model`). Wrap untrusted prompt text with `quoteUntrusted`, and
 * never put secrets or sensitive content in `prompt`.
 * @param {object} parts
 * @param {string} parts.prompt               required kickoff prompt
 * @param {boolean} [parts.send]              true sends immediately; false fills composer draft
 * @param {string} [parts.agent]              custom agent id/name (not "default")
 * @param {string} [parts.model]              model id or "auto"
 * @param {string} [parts.reasoningEffort]    reasoning effort (requires model)
 * @returns {string|null}
 */
export function buildNewChatDeepLink({ prompt, send, agent, model, reasoningEffort } = {}) {
  const promptStr = cleanText(prompt);
  if (!promptStr) return null; // the route requires a non-empty prompt
  if (send !== undefined && typeof send !== "boolean") return null;

  const agentParsed = parseOptionalBoundedToken(agent);
  if (agentParsed.present && (!agentParsed.value || agentParsed.value.toLowerCase() === "default")) {
    return null;
  }
  const modelParsed = parseOptionalBoundedToken(model);
  if (modelParsed.present && !modelParsed.value) return null;

  let effortStr = null;
  if (reasoningEffort != null && reasoningEffort !== "") {
    if (!modelParsed.value) return null;
    if (typeof reasoningEffort !== "string" || !REASONING_EFFORTS.has(reasoningEffort)) return null;
    effortStr = reasoningEffort;
  }

  const params = new URLSearchParams();
  params.set("prompt", promptStr);
  if (typeof send === "boolean") params.set("send", String(send));
  if (agentParsed.value) params.set("agent", agentParsed.value);
  if (modelParsed.value) params.set("model", modelParsed.value);
  if (effortStr) params.set("reasoning_effort", effortStr);
  return safeDeepLinkUrl(`${APP_DEEP_LINK_SCHEME}://chats/new?${params.toString()}`);
}

function normalizeAutomationTimes(time) {
  const items = Array.isArray(time)
    ? time
    : typeof time === "string"
      ? time.split(",")
      : [];
  const valid = [];
  let minute = null;
  for (const raw of items) {
    if (typeof raw !== "string") continue;
    const trimmed = raw.trim();
    const m = TIME_HHMM_RE.exec(trimmed);
    if (!m) continue;
    if (minute === null) minute = m[2];
    else if (m[2] !== minute) return null; // daily multi-time entries must share the same minute
    if (!valid.includes(trimmed)) valid.push(trimmed);
  }
  return valid.length ? valid.join(",") : null;
}

function normalizeAutomationDays(day) {
  const items = Array.isArray(day)
    ? day
    : typeof day === "string"
      ? day.split(",")
      : day != null
        ? [day]
        : [];
  const valid = [];
  for (const raw of items) {
    const n = toDay(raw);
    if (n != null && !valid.includes(n)) valid.push(n);
  }
  return valid.length ? valid.join(",") : null;
}

/**
 * `ghapp://automations/new`: open the new-automation dialog with fields
 * pre-filled. The dialog is the confirmation step; this never auto-creates a
 * workflow. `trigger` and `mode` are allowlisted, `time` accepts `HH:mm` (or
 * same-minute comma-separated/array list for daily), `day` accepts `0`-`6` (or
 * comma-separated/array list for weekly); unknown values are dropped rather
 * than failing the whole link.
 * @param {object} [parts]
 * @param {string} [parts.name]
 * @param {string} [parts.prompt]              wrap untrusted parts with quoteUntrusted
 * @param {string} [parts.trigger]             manual | hourly | daily | weekly
 * @param {string|string[]} [parts.time]       HH:mm (daily/weekly; daily supports same-minute list)
 * @param {number|string|Array<number|string>} [parts.day]  0-6, 0 = Sunday (weekly)
 * @param {string} [parts.mode]                local | cloud
 * @returns {string|null}
 */
export function buildNewAutomationDeepLink({ name, prompt, trigger, time, day, mode } = {}) {
  const params = new URLSearchParams();
  const nameStr = cleanLine(name, 200);
  if (nameStr) params.set("name", nameStr);
  const promptStr = cleanText(prompt);
  if (promptStr) params.set("prompt", promptStr);
  if (typeof trigger === "string" && AUTOMATION_TRIGGERS.has(trigger)) params.set("trigger", trigger);
  const timeStr = normalizeAutomationTimes(time);
  if (timeStr) params.set("time", timeStr);
  const dayStr = normalizeAutomationDays(day);
  if (dayStr) params.set("day", dayStr);
  if (typeof mode === "string" && AUTOMATION_MODES.has(mode)) params.set("mode", mode);
  const qs = params.toString();
  return safeDeepLinkUrl(`${APP_DEEP_LINK_SCHEME}://automations/new${qs ? `?${qs}` : ""}`);
}

/**
 * `ghapp://github.com/:owner/:repo/issues/:number`: open an issue (in Inbox when
 * the repo is already added as a project). Returns null for invalid parts.
 * @param {object} parts
 * @param {string} parts.owner
 * @param {string} parts.repo
 * @param {number|string} parts.number
 * @returns {string|null}
 */
export function buildIssueDeepLink({ owner, repo, number } = {}) {
  return buildGithubItemDeepLink("issues", owner, repo, number);
}

/**
 * `ghapp://github.com/:owner/:repo/pull/:number`: open a pull request.
 * @param {object} parts
 * @param {string} parts.owner
 * @param {string} parts.repo
 * @param {number|string} parts.number
 * @returns {string|null}
 */
export function buildPullRequestDeepLink({ owner, repo, number } = {}) {
  return buildGithubItemDeepLink("pull", owner, repo, number);
}

function buildGithubItemDeepLink(kind, owner, repo, number) {
  const num = toPositiveInt(number);
  if (!isOwner(owner) || !isRepoName(repo) || num == null) return null;
  return safeDeepLinkUrl(`${APP_DEEP_LINK_SCHEME}://github.com/${owner}/${repo}/${kind}/${num}`);
}

/**
 * Wrap an app deep link in the hosted dotcom launcher, the recommended form for a
 * WEB surface (it handles retry, fallback, and an app-missing install prompt). A
 * canvas running inside the app can link the raw `ghapp://` directly; use this
 * when the link may be opened from a browser instead. Returns null if `deepLink`
 * isn't a valid accepted-scheme URL. `entryPoint` is optional, non-sensitive
 * attribution only (sanitized to [A-Za-z0-9_]).
 * @param {string} deepLink
 * @param {object} [opts]
 * @param {string} [opts.entryPoint]
 * @returns {string|null}
 */
export function hostedLauncherUrl(deepLink, { entryPoint } = {}) {
  const safe = safeDeepLinkUrl(deepLink);
  if (!safe) return null;
  const params = new URLSearchParams();
  const ep = typeof entryPoint === "string" ? entryPoint.replace(/[^A-Za-z0-9_]/g, "") : "";
  if (ep) params.set("entry_point", ep);
  params.set("open", safe);
  return `https://github.com/copilot/app/launch?${params.toString()}`;
}

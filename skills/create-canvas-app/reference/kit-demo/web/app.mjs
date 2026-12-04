// web/app.mjs - Interactive Canvas Kit Demo & Verifier view.
// Exercises core-client.mjs (mountCanvas, hooks, pollWhileVisible, formatters,
// CanvasActionError, KIT_VERSION), icons.mjs (Lucide 1.52.0 + aliases),
// deeplinks.mjs (all Copilot App deep-link builders), and theme.css primitives.

import {
  html,
  mountCanvas,
  useState,
  useEffect,
  useMemo,
  pollWhileVisible,
  nid,
  relativeTime,
  compactNumber,
  percent,
  KIT_VERSION,
  CanvasActionError,
} from "/kit/core-client.mjs";
import { Icon, hasIcon, iconNames } from "/kit/icons.mjs";
import {
  buildSessionDeepLink,
  buildSessionDetailDeepLink,
  buildSessionRestartDeepLink,
  buildChatsDeepLink,
  buildNewChatDeepLink,
  buildNewAutomationDeepLink,
  buildIssueDeepLink,
  buildPullRequestDeepLink,
  hostedLauncherUrl,
  quoteUntrusted,
  isRepoFullName,
} from "/kit/deeplinks.mjs";

const TABS = [
  { id: "live", label: "Live & SSE", icon: "activity" },
  { id: "verify", label: "Verify", icon: "shield-check" },
  { id: "net", label: "Net & Storage", icon: "database" },
  { id: "ai", label: "Host AI", icon: "bot" },
  { id: "links", label: "Deep Links", icon: "link-2" },
  { id: "theme", label: "Theme & Icons", icon: "palette" },
];

const POLL_OPTIONS = [
  { v: 0, label: "Off" },
  { v: 5, label: "5s" },
  { v: 15, label: "15s" },
  { v: 60, label: "60s" },
];

function LinkButton({ href, icon, label, title }) {
  return href
    ? html`<a class="ck-btn ck-btn-sm" href=${href} target="_blank" rel="noopener noreferrer" title=${title}>
        <${Icon} name=${icon} size=${14} />${label}
      </a>`
    : html`<button class="ck-btn ck-btn-sm" disabled title=${title}>
        <${Icon} name=${icon} size=${14} />${label}
      </button>`;
}

function LiveTab({ state, invoke }) {
  const [text, setText] = useState("");
  const [severity, setSeverity] = useState("success");
  const [draftNote, setDraftNote] = useState("");
  const [busy, setBusy] = useState(false);

  async function addItem() {
    const t = text.trim();
    if (!t || busy) return;
    setBusy(true);
    try {
      await invoke("add_item", { text: t, severity });
      setText("");
    } finally {
      setBusy(false);
    }
  }

  return html`
    <div class="ck-col">
      <div class="ck-card ck-col">
        <div class="ck-spread">
          <div class="ck-row" style="gap:6px">
            <${Icon} name="activity" size=${16} />
            <strong>SSE Push & Focus Preservation</strong>
          </div>
          <div class="ck-row" style="gap:6px">
            <button class="ck-btn ck-btn-sm ck-btn-primary" onClick=${() => invoke("tick", { note: "UI tick" })}>
              <${Icon} name="refresh-cw" size=${14} />Push Tick
            </button>
            <select
              class="ck-select"
              style="width:auto"
              aria-label="Visibility-gated auto-poll"
              value=${String(state.pollSec ?? 0)}
              onChange=${(e) => invoke("set_poll_seconds", { seconds: Number(e.target.value) })}
            >
              ${POLL_OPTIONS.map((o) => html`<option value=${String(o.v)}>Poll: ${o.label}</option>`)}
            </select>
          </div>
        </div>
        <div class="kd-grid">
          <div class="kd-stat">
            <div class="ck-caption">Live SSE Ticks</div>
            <div class="kd-stat-val">${state.ticks}</div>
            <div class="ck-caption">${state.lastTickAt ? relativeTime(state.lastTickAt) : "none yet"}</div>
          </div>
          <div class="kd-stat">
            <div class="ck-caption">compactNumber()</div>
            <div class="kd-stat-val">${compactNumber(state.metrics?.count)}</div>
            <div class="ck-caption">raw: ${String(state.metrics?.count)}</div>
          </div>
          <div class="kd-stat">
            <div class="ck-caption">percent()</div>
            <div class="kd-stat-val">${percent(state.metrics?.deltaPct)}</div>
            <div class="ck-caption">raw: ${String(state.metrics?.deltaPct)}</div>
          </div>
        </div>
        <input
          class="ck-input"
          placeholder="Type here while clicking Push Tick or polling - Preact preserves focus & caret"
          value=${draftNote}
          onInput=${(e) => setDraftNote(e.target.value)}
        />
      </div>

      <div class="ck-card ck-col">
        <strong>Shared Durable List (userStore)</strong>
        <div class="ck-row">
          <input
            class="ck-input ck-grow"
            placeholder="Add an item..."
            value=${text}
            onInput=${(e) => setText(e.target.value)}
            onKeyDown=${(e) => { if (e.key === "Enter") addItem(); }}
          />
          <select class="ck-select" style="width:auto" value=${severity} onChange=${(e) => setSeverity(e.target.value)}>
            <option value="success">success</option>
            <option value="accent">accent</option>
            <option value="attention">attention</option>
            <option value="danger">danger</option>
            <option value="muted">muted</option>
          </select>
          <button class="ck-btn ck-btn-primary" disabled=${!text.trim() || busy} onClick=${addItem}>
            <${Icon} name="plus" size=${16} />Add
          </button>
        </div>
        <div class="ck-col" style="gap:8px">
          ${state.items.length
            ? state.items.map((item) => html`
                <div class="ck-spread" key=${item.id} style="padding:6px 8px;border:1px solid var(--ck-border-muted);border-radius:var(--ck-radius)">
                  <button class="ck-btn ck-btn-sm" onClick=${() => invoke("toggle_item", { id: item.id })}>
                    <${Icon} name=${item.done ? "circle-check" : "circle"} size=${14} />
                    <span style=${item.done ? "text-decoration:line-through;opacity:.6" : ""}>${item.text}</span>
                  </button>
                  <div class="ck-row" style="gap:6px">
                    <span class=${`ck-badge ck-badge-${item.severity}`}>${item.severity}</span>
                    <button class="ck-btn ck-btn-sm ck-btn-danger" onClick=${() => invoke("remove_item", { id: item.id })}>
                      <${Icon} name="trash-2" size=${14} />
                    </button>
                  </div>
                </div>
              `)
            : html`<div class="ck-empty"><${Icon} name="inbox" size=${20} />No items yet.</div>`}
        </div>
      </div>
    </div>
  `;
}

function VerifyTab({ state, invoke }) {
  const [clientChecks, setClientChecks] = useState([]);
  const [running, setRunning] = useState(false);

  async function runAll() {
    if (running) return;
    setRunning(true);
    const local = [];
    const add = (id, label, ok, detail) => local.push({ id, label, ok: Boolean(ok), detail });
    try {
      await invoke("run_self_checks");

      // 1. inputSchema 400 rejection
      let inputRejected = false;
      try {
        await invoke("set_poll_seconds", { seconds: -5 });
      } catch (err) {
        inputRejected = err instanceof CanvasActionError && err.code === "invalid_input";
      }
      add("client-input-schema", "inputSchema rejects invalid payload (400 invalid_input)", inputRejected, inputRejected ? "CanvasActionError(invalid_input)" : "did not reject");

      // 2. stateSchema rollback preservation (verify both error and unchanged server ticks)
      const ticksBefore = state.ticks;
      let stateRejected = false;
      try {
        await invoke("trigger_invalid_state");
      } catch (err) {
        stateRejected = err instanceof CanvasActionError;
      }
      const afterSummary = await invoke("get_summary");
      const rollbackOk = stateRejected && afterSummary?.ticks === ticksBefore;
      add("client-state-schema", "stateSchema rejects invalid mutation and preserves ticks", rollbackOk, `rejected=${stateRejected}, ticks=${afterSummary?.ticks} (was ${ticksBefore})`);

      // 3. Lucide alias + prototype safety
      const iconOk = hasIcon("trash-2") && hasIcon("sparkles") && !hasIcon("toString");
      add("client-icons", "icons.mjs resolves alias (trash-2) & blocks prototype keys", iconOk, `${iconNames().length} canonical icons vendored`);

      // 4. Theme tokens & --status-bar-color
      const cs = getComputedStyle(document.documentElement);
      const statusBar = cs.getPropertyValue("--status-bar-color").trim();
      const mode = document.documentElement.getAttribute("data-color-mode") || "fallback";
      add("client-theme", "theme.css sets --status-bar-color", Boolean(statusBar), `--status-bar-color=${statusBar || "unset"} (mode=${mode})`);

      // 5. Client formatters + nid
      const a = nid();
      const b = nid();
      add("client-format", "core-client formatters & nid()", a !== b && percent(1.5) === "+1.50%", `KIT_VERSION=${KIT_VERSION}`);

      setClientChecks(local);
    } finally {
      setRunning(false);
    }
  }

  const serverChecks = state.selfChecks?.checks ?? [];
  const allChecks = [...serverChecks, ...clientChecks];
  const passed = allChecks.filter((c) => c.ok).length;

  return html`
    <div class="ck-card ck-col">
      <div class="ck-spread">
        <div class="ck-row" style="gap:6px">
          <${Icon} name="shield-check" size=${16} />
          <strong>Live Self-Verification Suite</strong>
        </div>
        <button class="ck-btn ck-btn-primary ck-btn-sm" disabled=${running} onClick=${runAll}>
          <${Icon} name=${running ? "loader-circle" : "play"} size=${14} class=${running ? "ck-spinner" : ""} />
          ${running ? "Running..." : "Run All Checks"}
        </button>
      </div>
      ${allChecks.length
        ? html`
            <div class="ck-caption">${passed}/${allChecks.length} checks passed (kit ${KIT_VERSION})</div>
            <div class="ck-col" style="gap:6px">
              ${allChecks.map((c) => html`
                <div class="ck-spread" key=${c.id} style="padding:6px 8px;border:1px solid var(--ck-border-muted);border-radius:var(--ck-radius)">
                  <div class="ck-row" style="gap:6px">
                    <${Icon} name=${c.ok ? "circle-check" : "circle-x"} size=${14} />
                    <span>${c.label}</span>
                  </div>
                  <span class=${`ck-badge ${c.ok ? "ck-badge-success" : "ck-badge-danger"}`}>${c.detail}</span>
                </div>
              `)}
            </div>
          `
        : html`<div class="ck-empty"><${Icon} name="shield-check" size=${20} />Click "Run All Checks" to verify every kit contract live.</div>`}
    </div>
  `;
}

function NetStorageTab({ state, invoke }) {
  const [target, setTarget] = useState("http://169.254.169.254/latest/meta-data/");
  const [fetchUrl, setFetchUrl] = useState("http://127.0.0.1:1/blocked");
  const [sessNote, setSessNote] = useState("");
  const [wsNote, setWsNote] = useState("");
  const [sessReadback, setSessReadback] = useState(null);
  const [wsReadback, setWsReadback] = useState(null);
  const [ghOwner, setGhOwner] = useState("example-org");
  const [ghRepo, setGhRepo] = useState("sample-repo");
  const [ghPath, setGhPath] = useState("state/demo.json");
  const [ghApi, setGhApi] = useState("");

  async function saveTier(tier, text) {
    const res = await invoke("save_scratch", { tier, text });
    if (tier === "session") setSessReadback(res?.ok ? res.saved : (res?.error || "failed"));
    else setWsReadback(res?.ok ? res.saved : (res?.error || "unavailable"));
  }

  return html`
    <div class="ck-col">
      <div class="ck-card ck-col">
        <strong>SSRF Egress Guard (net.mjs)</strong>
        <div class="ck-row">
          <input class="ck-input ck-grow" value=${target} onInput=${(e) => setTarget(e.target.value)} />
          <button class="ck-btn ck-btn-sm" onClick=${() => invoke("check_url_safety", { target })}>Check</button>
        </div>
        <div class="ck-row ck-wrap" style="gap:6px">
          ${["http://127.0.0.1/", "http://169.254.169.254/", "::ffff:7f00:1", "http://8.8.8.8/"].map((preset) => html`
            <button class="ck-btn ck-btn-sm" onClick=${() => { setTarget(preset); invoke("check_url_safety", { target: preset }); }}>
              ${preset}
            </button>
          `)}
        </div>
        ${state.netCheck
          ? html`<div class=${`ck-callout ${state.netCheck.allowed ? "" : "ck-error"}`}>
              <${Icon} name=${state.netCheck.allowed ? "shield-check" : "shield-alert"} size=${16} />
              <span><strong>${state.netCheck.target}</strong>: ${state.netCheck.detail}</span>
            </div>`
          : null}

        <div class="ck-row" style="margin-top:6px">
          <input class="ck-input ck-grow" value=${fetchUrl} onInput=${(e) => setFetchUrl(e.target.value)} />
          <button class="ck-btn ck-btn-sm ck-btn-primary" onClick=${() => invoke("fetch_source", { url: fetchUrl })}>
            <${Icon} name="globe" size=${14} />safeFetch
          </button>
        </div>
        ${state.fetchResult
          ? html`<pre class="kd-pre ck-mono">${JSON.stringify(state.fetchResult, null, 2)}</pre>`
          : null}
      </div>

      <div class="ck-card ck-col">
        <strong>Storage Tiers (sessionStore / workspaceStore / githubStore)</strong>
        <div class="ck-row">
          <input class="ck-input ck-grow" placeholder="Per-session scratch note..." value=${sessNote} onInput=${(e) => setSessNote(e.target.value)} />
          <button class="ck-btn ck-btn-sm" onClick=${() => saveTier("session", sessNote)}>Save sessionStore</button>
        </div>
        ${sessReadback != null
          ? html`<div class="ck-caption">sessionStore readback: <code>${sessReadback}</code>${state.scratch?.lastSessionSaveAt ? ` (${relativeTime(state.scratch.lastSessionSaveAt)})` : ""}</div>`
          : null}

        <div class="ck-row">
          <input class="ck-input ck-grow" placeholder="Workspace scratch note..." value=${wsNote} onInput=${(e) => setWsNote(e.target.value)} />
          <button class="ck-btn ck-btn-sm" onClick=${() => saveTier("workspace", wsNote)}>Save workspaceStore</button>
        </div>
        <div class="ck-caption">
          workspaceStore: ${wsReadback != null ? wsReadback : (state.scratch?.workspaceAvailable ? "ready" : "available when opened with a workspacePath")}
        </div>

        <div class="ck-row ck-wrap" style="gap:6px;margin-top:4px">
          <input class="ck-input" style="max-width:130px" placeholder="owner" value=${ghOwner} onInput=${(e) => setGhOwner(e.target.value)} />
          <input class="ck-input" style="max-width:130px" placeholder="repo" value=${ghRepo} onInput=${(e) => setGhRepo(e.target.value)} />
          <input class="ck-input ck-grow" placeholder="path" value=${ghPath} onInput=${(e) => setGhPath(e.target.value)} />
          <input class="ck-input" style="max-width:170px" placeholder="optional apiBase" value=${ghApi} onInput=${(e) => setGhApi(e.target.value)} />
          <button
            class="ck-btn ck-btn-sm"
            onClick=${() => invoke("validate_github_store", { owner: ghOwner, repo: ghRepo, path: ghPath, ...(ghApi.trim() ? { apiBase: ghApi.trim() } : {}) })}
          >
            Validate githubStore
          </button>
        </div>
        ${state.githubStoreCheck
          ? html`<div class=${`ck-callout ${state.githubStoreCheck.ok ? "" : "ck-error"}`}>
              <${Icon} name=${state.githubStoreCheck.ok ? "check" : "circle-x"} size=${16} />
              <span>${state.githubStoreCheck.detail}${state.githubStoreCheck.target ? ` (${state.githubStoreCheck.target})` : ""}</span>
            </div>`
          : null}
      </div>
    </div>
  `;
}

function AiTab({ state, invoke }) {
  const [prompt, setPrompt] = useState("Give one short tip for building interactive Copilot canvases.");
  const [busy, setBusy] = useState(null);

  async function run(actionName) {
    const p = prompt.trim();
    if (!p || busy) return;
    setBusy(actionName);
    try {
      await invoke(actionName, { prompt: p });
    } finally {
      setBusy(null);
    }
  }

  return html`
    <div class="ck-card ck-col">
      <strong>Host AI (ctx.ai silent + ctx.askAgent handoff)</strong>
      <textarea class="ck-textarea" value=${prompt} onInput=${(e) => setPrompt(e.target.value)}></textarea>
      <div class="ck-row">
        <button class="ck-btn ck-btn-primary" disabled=${!prompt.trim() || !!busy} onClick=${() => run("ask_ai")}>
          <${Icon} name=${busy === "ask_ai" ? "loader-circle" : "sparkles"} size=${16} class=${busy === "ask_ai" ? "ck-spinner" : ""} />
          Ask AI (silent)
        </button>
        <button class="ck-btn" disabled=${!prompt.trim() || !!busy} onClick=${() => run("hand_to_agent")}>
          <${Icon} name=${busy === "hand_to_agent" ? "loader-circle" : "send"} size=${16} class=${busy === "hand_to_agent" ? "ck-spinner" : ""} />
          Hand to Agent
        </button>
      </div>
      ${state.aiResult
        ? state.aiResult.ok
          ? html`<div class="ck-callout"><${Icon} name="sparkles" size=${16} /><span>${state.aiResult.answer}</span></div>`
          : html`<div class="ck-callout ck-error"><${Icon} name="circle-x" size=${16} /><span>${state.aiResult.error}</span></div>`
        : null}
      ${state.agentResult
        ? state.agentResult.ok
          ? html`<div class="ck-callout"><${Icon} name="send" size=${16} /><span>Sent to main conversation (${relativeTime(state.agentResult.at)}).</span></div>`
          : html`<div class="ck-callout ck-error"><${Icon} name="circle-x" size=${16} /><span>${state.agentResult.error}</span></div>`
        : null}
    </div>
  `;
}

function DeepLinksTab({ state, invoke }) {
  const [repoDraft, setRepoDraft] = useState(state.repo ?? "example-org/sample-repo");
  const [sessionId, setSessionId] = useState("sample-session-1");
  const [itemNo, setItemNo] = useState("42");
  const [webMode, setWebMode] = useState(false);

  const repo = state.repo ?? "";
  const validRepo = repoDraft.trim() === "" || isRepoFullName(repoDraft.trim());
  const [owner, name] = repo.split("/");
  const wrap = (u) => (u && webMode ? hostedLauncherUrl(u, { entryPoint: "kit_demo" }) : u);

  const links = useMemo(() => ({
    repoSession: wrap(buildSessionDeepLink({
      repo,
      branch: "main",
      canvas: "kit-demo",
      workspace: "worktree",
      model: "auto",
      reasoningEffort: "medium",
      mode: "interactive",
      prompt: `Inspect ${quoteUntrusted(repo || "demo")}`,
    })),
    repoFreeSession: wrap(buildSessionDeepLink({
      prompt: `Brainstorm ${quoteUntrusted("canvas UX")}`,
      agent: "jongio-skills:dev",
      model: "auto",
      mode: "plan",
    })),
    chats: wrap(buildChatsDeepLink()),
    newChatDraft: wrap(buildNewChatDeepLink({
      prompt: "Summarize what this canvas kit demo covers",
      send: false,
      model: "auto",
    })),
    automation: wrap(buildNewAutomationDeepLink({
      name: "Daily Kit Health Check",
      prompt: "Run Canvas Kit freshness checks",
      trigger: "daily",
      time: ["09:00", "17:00"],
      mode: "local",
    })),
    issue: repo ? wrap(buildIssueDeepLink({ owner, repo: name, number: itemNo })) : null,
    pr: repo ? wrap(buildPullRequestDeepLink({ owner, repo: name, number: itemNo })) : null,
    sessionDetail: wrap(buildSessionDetailDeepLink(sessionId.trim())),
    sessionRestart: wrap(buildSessionRestartDeepLink(sessionId.trim())),
  }), [repo, owner, name, itemNo, sessionId, webMode]);

  return html`
    <div class="ck-card ck-col">
      <div class="ck-spread">
        <strong>Copilot App Deep Links (deeplinks.mjs)</strong>
        <label class="ck-row ck-caption" style="gap:6px;cursor:pointer">
          <input type="checkbox" checked=${webMode} onChange=${(e) => setWebMode(e.target.checked)} />
          hostedLauncherUrl
        </label>
      </div>
      <div class="ck-row">
        <input class="ck-input ck-grow" value=${repoDraft} onInput=${(e) => setRepoDraft(e.target.value)} placeholder="owner/repo" />
        <button class="ck-btn ck-btn-sm" disabled=${!validRepo} onClick=${() => invoke("set_repo", { repo: repoDraft.trim() })}>Save Repo</button>
      </div>
      <div class="ck-row ck-wrap" style="gap:6px">
        <${LinkButton} href=${links.repoSession} icon="rocket" label="Repo Session + Canvas" title="session/new with repo, branch, canvas, model" />
        <${LinkButton} href=${links.repoFreeSession} icon="sparkles" label="Repo-Free Session" title="session/new without repo (agent + model + plan)" />
        <${LinkButton} href=${links.chats} icon="message-circle" label="Chats" title="Open Chats" />
        <${LinkButton} href=${links.newChatDraft} icon="send" label="New Chat Draft" title="chats/new with send=false" />
        <${LinkButton} href=${links.automation} icon="calendar-clock" label="Automation Draft" title="automations/new with multi-time" />
      </div>
      <div class="ck-row ck-wrap" style="gap:6px">
        <input class="ck-input" style="max-width:90px" value=${itemNo} onInput=${(e) => setItemNo(e.target.value)} placeholder="#" />
        <${LinkButton} href=${links.issue} icon="circle-dot" label="Open Issue" title="Open issue" />
        <${LinkButton} href=${links.pr} icon="git-pull-request" label="Open PR" title="Open PR" />
        <input class="ck-input" style="max-width:170px" value=${sessionId} onInput=${(e) => setSessionId(e.target.value)} placeholder="session id" />
        <${LinkButton} href=${links.sessionDetail} icon="app-window" label="Session" title="Open session" />
        <${LinkButton} href=${links.sessionRestart} icon="rotate-ccw" label="Restart" title="Restart session" />
      </div>
      <pre class="kd-pre ck-mono">${links.repoSession || "(set a valid owner/repo)"}</pre>
    </div>
  `;
}

function ThemeIconsTab() {
  const cs = typeof getComputedStyle === "function" ? getComputedStyle(document.documentElement) : null;
  const statusBar = cs ? cs.getPropertyValue("--status-bar-color").trim() : "";
  const colorMode = typeof document !== "undefined" ? (document.documentElement.getAttribute("data-color-mode") || "os-fallback") : "n/a";
  const sampleIcons = ["sparkles", "shield-check", "activity", "database", "globe", "link-2", "palette", "rocket", "trash-2", "circle-check", "loader-circle", "terminal"];

  return html`
    <div class="ck-col">
      <div class="ck-card ck-col">
        <strong>Primer Theme Primitives & Tokens</strong>
        <div class="ck-caption">
          <code>data-color-mode=${colorMode}</code> · <code>--status-bar-color=${statusBar || "var(--ck-bg)"}</code> · <code>KIT_VERSION=${KIT_VERSION}</code>
        </div>
        <div class="ck-row ck-wrap" style="gap:8px">
          <button class="ck-btn">Default</button>
          <button class="ck-btn ck-btn-primary">Primary</button>
          <button class="ck-btn ck-btn-danger">Danger</button>
          <button class="ck-btn ck-btn-sm">Small</button>
          <button class="ck-btn" disabled>Disabled</button>
        </div>
        <div class="ck-row ck-wrap" style="gap:6px">
          <span class="ck-badge ck-badge-success">success</span>
          <span class="ck-badge ck-badge-accent">accent</span>
          <span class="ck-badge ck-badge-attention">attention</span>
          <span class="ck-badge ck-badge-danger">danger</span>
          <span class="ck-badge ck-badge-muted">muted</span>
        </div>
        <div class="ck-callout"><${Icon} name="sparkles" size=${16} /><span>Standard callout using <code>.ck-callout</code>.</span></div>
        <div class="ck-callout ck-error"><${Icon} name="circle-x" size=${16} /><span>Error callout using <code>.ck-callout.ck-error</code>.</span></div>
        <div class="ck-row" style="gap:10px">
          <${Icon} name="loader-circle" size=${16} class="ck-spinner" />
          <div class="ck-skeleton ck-grow" style="height:16px"></div>
        </div>
      </div>

      <div class="ck-card ck-col">
        <strong>Official Lucide 1.52.0 Icons (Scoped Subset + Alias)</strong>
        <div class="kd-icons">
          ${sampleIcons.map((name) => html`
            <div class="kd-icon-cell" key=${name}>
              <${Icon} name=${name} size=${16} />
              <span class="ck-mono">${name}</span>
            </div>
          `)}
        </div>
      </div>
    </div>
  `;
}

function App({ state, invoke, connected }) {
  const [tab, setTab] = useState("live");

  useEffect(
    () => pollWhileVisible(() => invoke("tick", { note: "auto-poll" }), state?.pollSec || 0),
    [state?.pollSec]
  );

  if (!state) return html`<p class="ck-muted">Loading Canvas Kit Demo...</p>`;

  return html`
    <div>
      <div class="ck-spread kd-head">
        <div class="ck-row" style="gap:8px">
          <${Icon} name="sparkles" size=${20} />
          <h1 style="margin:0">Canvas Kit Demo & Verifier</h1>
          <span class="ck-badge ck-badge-accent">kit ${KIT_VERSION}</span>
        </div>
        <span class="ck-status">
          <span class=${`ck-dot ${connected ? "ck-dot-live" : "ck-dot-off"}`}></span>
          ${connected ? "live" : "reconnecting..."}
        </span>
      </div>

      <div class="ck-tabs kd-section" role="tablist" style="flex-wrap:wrap">
        ${TABS.map((t) => html`
          <button
            class="ck-tab ck-row"
            style="gap:5px"
            role="tab"
            aria-selected=${String(tab === t.id)}
            onClick=${() => setTab(t.id)}
          >
            <${Icon} name=${t.icon} size=${12} />${t.label}
          </button>
        `)}
      </div>

      ${tab === "live" ? html`<${LiveTab} state=${state} invoke=${invoke} />` : null}
      ${tab === "verify" ? html`<${VerifyTab} state=${state} invoke=${invoke} />` : null}
      ${tab === "net" ? html`<${NetStorageTab} state=${state} invoke=${invoke} />` : null}
      ${tab === "ai" ? html`<${AiTab} state=${state} invoke=${invoke} />` : null}
      ${tab === "links" ? html`<${DeepLinksTab} state=${state} invoke=${invoke} />` : null}
      ${tab === "theme" ? html`<${ThemeIconsTab} />` : null}
    </div>
  `;
}

mountCanvas({ view: (model) => html`<${App} ...${model} />` });

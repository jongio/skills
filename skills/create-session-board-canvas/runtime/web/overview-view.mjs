import { html, useState } from "/kit/core-client.mjs";
import { Icon } from "/kit/icons.mjs";
import { safeDeepLinkUrl } from "./deeplinks.mjs";
import { TaskSessionLink } from "./fleet-view.mjs";
import { safeHttpsUrl, timestamp } from "./view-model.mjs";

const list = (v) => (Array.isArray(v) ? v.filter(Boolean) : []);
const text = (v) => (v == null ? "" : typeof v === "object" ? JSON.stringify(v) : String(v));
const pretty = (v) => text(v).replace(/[_-]/g, " ").replace(/^\w/, (c) => c.toUpperCase());

function Badge({ children, tone = "muted" }) {
  return html`<span class=${`ck-badge ck-badge-${tone}`}>${children}</span>`;
}

function shortRelTime(iso) {
  const ms = timestamp(iso);
  if (!ms) return "-";
  const diffSec = Math.round((Date.now() - ms) / 1000);
  if (diffSec < 0) {
    const ahead = Math.abs(diffSec);
    if (ahead < 60) return "in <1m";
    if (ahead < 3600) return `in ${Math.round(ahead / 60)}m`;
    if (ahead < 86400) return `in ${Math.floor(ahead / 3600)}h ${Math.floor((ahead % 3600) / 60)}m`;
    return `in ${Math.round(ahead / 86400)}d`;
  }
  if (diffSec < 60) return "just now";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  return `${Math.floor(diffSec / 86400)}d ago`;
}

function priorityTone(priority) {
  if (priority === "P0") return "danger";
  if (priority === "P1") return "attention";
  return "muted";
}

function queueStatusBadge(status) {
  if (status === "planned" || status === "deferred") return { label: pretty(status), tone: "muted" };
  if (["in_progress", "verifying", "integrated"].includes(status)) return { label: pretty(status), tone: "accent" };
  if (status === "ready_to_merge") return { label: "Ready to merge", tone: "attention" };
  if (status === "delivered") return { label: "Delivered", tone: "success" };
  if (status === "blocked") return { label: "Blocked", tone: "danger" };
  if (status === "done") return { label: "Done", tone: "success" };
  if (status === "cancelled") return { label: "Cancelled", tone: "muted" };
  if (status === "queued") return { label: "Queued", tone: "muted" };
  return { label: "Unknown", tone: "muted" };
}

function runOutcomeTone(outcome) {
  if (outcome === "passed") return "success";
  if (outcome === "failed") return "danger";
  if (outcome === "running") return "accent";
  if (outcome === "pending") return "attention";
  return "muted";
}

function ciStatusMeta(ciStatus) {
  if (ciStatus === "passed") return { label: "CI verified", tone: "success" };
  if (ciStatus === "failed") return { label: "CI failed", tone: "danger" };
  if (ciStatus === "running" || ciStatus === "pending") return { label: "CI running", tone: "attention" };
  return { label: "CI unknown", tone: "muted" };
}

function WorkstreamDonutCard({ workstream }) {
  const w = workstream || {
    total: 0, activeTotal: 0, done: 0, readyToMerge: 0, inProgress: 0, blocked: 0, queued: 0, percent: null, truncated: false,
  };
  const radius = 33;
  const circumference = 2 * Math.PI * radius;
  const denom = w.activeTotal > 0 ? w.activeTotal : 0;
  const segments = [
    { id: "done", label: "Done", count: w.done, color: "var(--ck-success)" },
    { id: "ready", label: "Ready to merge", count: w.readyToMerge, color: "var(--ck-attention)" },
    { id: "doing", label: "Doing", count: w.inProgress, color: "var(--ck-accent)" },
    { id: "blocked", label: "Blocked", count: w.blocked, color: "var(--ck-danger)" },
    { id: "queued", label: "Queued", count: w.queued, color: "var(--ck-border)" },
    { id: "planned", label: "Planned", count: w.planned, color: "var(--ck-muted)" },
  ];

  let offset = 0;
  const arcs = denom > 0
    ? segments
        .filter((s) => s.count > 0)
        .map((s) => {
          const length = (s.count / denom) * circumference;
          const arc = { ...s, length, offset };
          offset += length;
          return arc;
        })
    : [];

  return html`<article class="ck-card ov-kpi-card" aria-label="Workstream progress">
    <div class="ov-kpi-head">
      <${Icon} name="layers" size=${16} />
      <h2>Workstream</h2>
    </div>
    <div class="ov-donut-layout">
      <div class="ov-donut-wrap">
        <svg class="ov-donut-svg" viewBox="0 0 84 84" role="img" aria-label=${w.percent != null ? `${w.percent}% workstream done` : "No workstream items"}>
          <circle class="ov-donut-track" cx="42" cy="42" r=${radius} />
          ${arcs.map((arc) => html`
            <circle
              key=${arc.id}
              cx="42"
              cy="42"
              r=${radius}
              fill="none"
              stroke=${arc.color}
              stroke-width="8"
              stroke-dasharray=${`${arc.length} ${circumference}`}
              stroke-dashoffset=${-arc.offset}
              transform="rotate(-90 42 42)"
            />
          `)}
        </svg>
        <div class="ov-donut-center">
          <strong>${w.percent != null ? `${w.percent}%` : "-"}</strong>
          <span>${w.truncated ? "truncated" : "done"}</span>
        </div>
      </div>
      <ul class="ov-legend-list">
        ${segments.slice(0, 4).map((s) => html`
          <li key=${s.id}>
            <span class="ov-legend-dot" style=${{ background: s.color }}></span>
            <span class="ov-legend-name">${s.label}</span>
            <strong class="ov-legend-val">${s.count}</strong>
          </li>
        `)}
      </ul>
    </div>
    <div class="ov-kpi-foot">
      <span><strong>${w.done} / ${w.activeTotal}</strong> items</span>
      ${w.queued > 0 && html`<span class="ck-caption">${w.queued} queued</span>`}
      ${w.planned > 0 && html`<span class="ck-caption">${w.planned} planned</span>`}
      ${w.deferred > 0 && html`<span class="ck-caption">${w.deferred} deferred</span>`}
    </div>
  </article>`;
}

function WorkersCapacityCard({ workers, onInspectSession }) {
  const wk = workers || { busy: 0, waiting: 0, idle: 0, total: 0, maxParallelRaw: null, maxParallelCap: null, mode: null, activeWorkers: [] };
  const capacity = wk.maxParallelCap || Math.max(4, wk.total || 4);
  const visualSlots = Math.min(8, Math.max(4, capacity));
  const activeCount = wk.busy;
  const waitingCount = wk.waiting;
  const busySlots = Math.min(visualSlots, Math.round((activeCount / capacity) * visualSlots));
  const waitingSlots = Math.min(visualSlots - busySlots, Math.round((waitingCount / capacity) * visualSlots));
  const slotItems = Array.from({ length: visualSlots }, (_, idx) => {
    if (idx < busySlots) return "busy";
    if (idx < busySlots + waitingSlots) return "waiting";
    return "empty";
  });

  return html`<article class="ck-card ov-kpi-card" aria-label="Workers and capacity">
    <div class="ov-kpi-head">
      <${Icon} name="users" size=${16} />
      <h2>Workers & capacity</h2>
    </div>
    <div class="ov-capacity-headline">
      <strong>${wk.busy}${wk.maxParallelCap ? ` / ${wk.maxParallelCap}` : ""}</strong>
      <span>active</span>
      ${wk.mode && html`<span class="ck-caption">· ${wk.mode}</span>`}
      ${!wk.maxParallelCap && wk.maxParallelRaw && html`<${Badge} tone="muted">cap ${wk.maxParallelRaw}</${Badge}>`}
    </div>
    <div class="ov-cap-slots" role="meter" aria-label="Worker capacity" aria-valuemin="0" aria-valuemax=${capacity} aria-valuenow=${Math.min(activeCount, capacity)}>
      ${slotItems.map((kind, i) => html`<span key=${i} class=${`ov-cap-slot ov-cap-${kind}`}></span>`)}
    </div>
    <div class="ov-worker-chips">
      ${list(wk.activeWorkers).length > 0 ? list(wk.activeWorkers).slice(0, 4).map((s) => html`
        <button key=${s.id} type="button" class="ov-worker-chip" onClick=${() => onInspectSession(s.id)} title=${`${s.title} (${s.activity})`}>
          <span class=${`status-dot tone-${s.activity === "busy" ? "success" : s.activity === "waiting" ? "attention" : "muted"}`}></span>
          <span>${s.title}</span>
        </button>
      `) : html`<span class="ck-caption">No active sessions in scope</span>`}
    </div>
  </article>`;
}

function CiHealthCard({ ci, fetchingBuilds, onFetchBuilds }) {
  const c = ci || {
    prPassed: 0, prFailed: 0, prPending: 0, prUnknown: 0, openPrCount: 0,
    runPassed: 0, runFailed: 0, runRunning: 0, runPending: 0, totalRuns: 0,
    passRate: null, githubFetchedCount: 0, totalGithubRepos: 0, recentRuns: [],
  };
  const recent = list(c.recentRuns);
  const bars = recent.length > 0
    ? recent.map((run, idx) => ({
        key: run.id || idx,
        outcome: run.outcome,
        height: run.outcome === "passed" ? 42 : run.outcome === "failed" ? 34 : 24,
        title: `${run.repo || ""} ${run.name}: ${run.outcome}`,
      }))
    : [];

  const totalPass = (c.totalRuns > 0 ? c.runPassed : c.prPassed) || 0;
  const totalFail = (c.totalRuns > 0 ? c.runFailed : c.prFailed) || 0;
  const totalPending = (c.totalRuns > 0 ? (c.runRunning || 0) + (c.runPending || 0) : c.prPending) || 0;

  return html`<article class="ck-card ov-kpi-card" aria-label="CI and build health">
    <div class="ov-kpi-head">
      <${Icon} name="activity" size=${16} />
      <h2>CI & build health</h2>
    </div>
    <div class="ov-ci-body">
      <div class="ov-ci-chart">
        ${bars.length > 0 ? html`
          <svg class="ov-bars-svg" viewBox=${`0 0 ${Math.max(120, bars.length * 10)} 52`} preserveAspectRatio="none" role="img" aria-label="Recent workflow build outcomes">
            ${bars.map((bar, idx) => {
              const color = bar.outcome === "passed" ? "var(--ck-success)"
                : bar.outcome === "failed" ? "var(--ck-danger)"
                : bar.outcome === "running" ? "var(--ck-accent)" : "var(--ck-muted)";
              return html`<rect
                key=${bar.key}
                x=${idx * 10 + 2}
                y=${50 - bar.height}
                width="6"
                height=${bar.height}
                rx="2"
                fill=${color}
              ><title>${bar.title}</title></rect>`;
            })}
          </svg>
        ` : html`
          <div class="ov-ci-empty">
            ${c.totalGithubRepos > 0 ? html`
              <button type="button" class="ck-btn ck-btn-sm" disabled=${fetchingBuilds} onClick=${() => onFetchBuilds(null)}>
                <${Icon} name="refresh-cw" size=${12} class=${fetchingBuilds ? "ck-spinner" : ""} />
                ${fetchingBuilds ? "Syncing…" : "Sync GitHub CI"}
              </button>
            ` : html`<span class="ck-caption">No GitHub repos</span>`}
          </div>
        `}
      </div>
      <ul class="ov-legend-list ov-legend-compact">
        <li><span class="ov-legend-dot" style=${{ background: "var(--ck-success)" }}></span><span class="ov-legend-name">Pass</span><strong class="ov-legend-val">${totalPass}</strong></li>
        <li><span class="ov-legend-dot" style=${{ background: "var(--ck-danger)" }}></span><span class="ov-legend-name">Fail</span><strong class="ov-legend-val">${totalFail}</strong></li>
        <li><span class="ov-legend-dot" style=${{ background: "var(--ck-muted)" }}></span><span class="ov-legend-name">Pending</span><strong class="ov-legend-val">${totalPending}</strong></li>
      </ul>
    </div>
    <div class="ov-kpi-foot">
      <span><strong>${c.passRate != null ? `${c.passRate}% pass` : "Unverified"}</strong> · ${c.openPrCount} ${c.openPrCount === 1 ? "PR" : "PRs"}</span>
      <span class="ck-caption">${c.githubFetchedCount > 0 ? `Synced ${shortRelTime(c.lastGithubFetchAt)}` : "Cached PR CI"}</span>
    </div>
  </article>`;
}

function ReleaseGateCard({ releaseGate }) {
  const rg = releaseGate || {
    policy: null, status: "unconfigured", frozen: false, freezeReason: null, activeP0Count: 0,
    latestVersion: null, latestVersionSource: null, latestVersionRepo: null, commitsSinceTag: null,
  };
  const status = rg.status || (rg.frozen ? "held" : rg.policy ? "clear" : "unconfigured");
  const gateTone = status === "held" ? "danger" : status === "clear" ? "success" : status === "unknown" ? "attention" : "muted";
  const gateText = rg.policy
    ? `Freeze: ${rg.policy.toUpperCase()} · ${status === "held" ? "Held" : status === "unknown" ? "Unknown" : "Clear"}`
    : "Freeze: Not configured";
  const sourceLabel = rg.latestVersionSource === "github_release" ? "GitHub release"
    : rg.latestVersionSource === "local_tag" ? "Local git tag"
    : rg.latestVersionSource === "manifest" ? "Manifest version"
    : "No release or tag observed";

  return html`<article class="ck-card ov-kpi-card" aria-label="Release gate">
    <div class="ov-kpi-head">
      <${Icon} name=${rg.frozen ? "shield-alert" : "shield-check"} size=${16} />
      <h2>Release gate</h2>
    </div>
    <div class="ov-release-gate">
      <${Badge} tone=${gateTone}>${gateText}</${Badge}>
      <strong class="ov-release-version">${rg.latestVersion || "-"}</strong>
      ${rg.commitsSinceTag != null && html`<span class="ov-release-delta">+${rg.commitsSinceTag} ${rg.commitsSinceTag === 1 ? "commit" : "commits"} since tag</span>`}
    </div>
    <div class="ov-kpi-foot">
      <span class="ck-caption">${rg.freezeReason || sourceLabel}</span>
      ${rg.latestVersionRepo && html`<span class="ck-caption">${rg.latestVersionRepo}</span>`}
    </div>
  </article>`;
}

function releaseTrackStatusBadge(status) {
  if (status === "testing") return { label: "Testing", tone: "accent" };
  if (status === "shipping") return { label: "Rolling out", tone: "accent" };
  if (status === "planned" || status === "deferred") return queueStatusBadge(status);
  if (status === "blocked") return { label: "Blocked", tone: "danger" };
  if (status === "ready_to_merge") return queueStatusBadge(status);
  if (status === "in_progress") return { label: "In progress", tone: "accent" };
  if (status === "queue_done") return { label: "Tasks done", tone: "accent" };
  if (status === "shipped") return { label: "Shipped", tone: "success" };
  if (status === "draft") return { label: "Draft", tone: "muted" };
  if (status === "cancelled") return { label: "Superseded", tone: "muted" };
  return { label: "Status unknown", tone: "muted" };
}

function ownerLabel(item) {
  if (item.ownerDeepLink) return "Assigned";
  return item.ownerSessionId || item.ownerUnavailable ? "Owner unavailable" : "Unassigned";
}

function ReleaseItem({ item }) {
  const status = queueStatusBadge(item.status);
  const waiting = item.ownerWaiting && item.status === "in_progress";
  return html`<div class="ov-summary-item">
    <div>
      <strong>${item.title}</strong>
      ${item.blocker && html`<div class=${item.status === "blocked" ? "tone-danger" : "ck-caption"}>${item.blocker}</div>`}
      <div class="ck-caption">${item.ownerTitle ? `Owner: ${item.ownerTitle}` : ownerLabel(item)} · <code>${item.id}</code>
        ${item.localCommit && html` · Local commit <code>${item.localCommit.slice(0, 8)}</code>`}
        <${TaskSessionLink} task=${item} />
      </div>
    </div>
    <${Badge} tone=${waiting ? "attention" : status.tone}>${waiting ? "Needs input" : status.label}</${Badge}>
  </div>`;
}

function ReleaseCount({ progress }) {
  if (progress?.unit !== "queue_items") return html`<span class="ck-caption">No queue items</span>`;
  const { done, total, percent, deferred } = progress;
  if (!total && deferred) return html`<span class="ck-caption">${deferred} deferred</span>`;
  return html`<span class="ov-summary-count">
    ${percent != null && html`<span class="progress-track ov-mini-track"><span style=${{ width: `${percent}%` }}></span></span>`}
    ${done}/${total} done${percent == null ? " (partial)" : ""}${deferred ? ` · ${deferred} deferred` : ""}
  </span>`;
}

const etaTime = new Intl.DateTimeFormat(undefined, {
  month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short",
});

function BuildStages({ track }) {
  const stages = new Map();
  for (const item of track.queueItems) {
    if (item.status !== "cancelled") stages.set(item.status, (stages.get(item.status) || 0) + 1);
  }
  const { done, total, percent } = track.progress;
  const eta = track.eta;
  return html`
    <div class="ov-stages" aria-label="Task stages">
      ${[...stages].map(([stage, count]) => {
        const { label, tone } = queueStatusBadge(stage);
        return html`<${Badge} key=${stage} tone=${tone}>${count} ${label}</${Badge}>`;
      })}
    </div>
    <div class="ov-estimate">
      ${eta && eta.as_of <= Date.now() && Date.now() < Math.min(eta.expires_at, eta.latest) ? html`
        <strong>${eta.audience} ETA · ${etaTime.formatRange(eta.earliest, eta.latest)}</strong>
        <div>${eta.dependency}</div>
        <div class="ck-caption">Uncertainty: ${eta.uncertainty} · As of ${etaTime.format(eta.as_of)} · Expires ${etaTime.format(eta.expires_at)}</div>
      ` : html`<span class="ck-caption">Tester ETA unavailable</span>`}
    </div>
    ${total > 0 && html`<div class="ck-caption ov-final-count">${done}/${total} tasks complete · ${total - done} remaining${percent == null ? " (partial)" : ""}</div>`}
  `;
}

function ReleaseSummary({ releaseTracks, hidden, toggle, completedCount, deferredCount, showDeferred }) {
  const current = releaseTracks.find((t) => t.current);
  const tracks = releaseTracks.filter((t) => !t.current && !["cancelled", "deferred"].includes(t.status));
  if (!current && !tracks.length && !completedCount) return null;
  const currentStatus = releaseTrackStatusBadge(current?.status);
  const history = tracks.find((t) => t.history);
  const tasks = list(current?.queueItems).filter((item) => !["cancelled", "deferred"].includes(item.status));
  const running = tasks.find((q) => ["verifying", "in_progress"].includes(q.status) && !q.ownerWaiting) ||
    tasks.find((q) => ["ready_to_merge", "integrated", "in_progress"].includes(q.status));
  const blocker = tasks.find((q) => q.status === "blocked");
  const next = current?.record?.nextStep;
  return html`<section class="ck-card ov-summary" aria-label="Release progress">
    ${current && html`<div class="ov-current" key=${current.id}>
      <div class="ov-summary-head">
        <h2>Current · ${current.label}</h2>
        <${Badge} tone=${currentStatus.tone}>${currentStatus.label}</${Badge}>
      </div>
      ${current.record?.targetRepo && html`<div class="ck-caption">${current.record.targetRepo}</div>`}
      ${current.record?.summary && html`<p class="ov-brief">${current.record.summary}</p>`}
      ${running && html`<p class="ov-now"><b>${running.ownerWaiting ? "Needs input" : queueStatusBadge(running.status).label}</b> ${running.title}</p>`}
      ${blocker && html`<p class="ov-now tone-danger"><b>Blocked</b> ${blocker.blocker || blocker.title}</p>`}
      ${next && html`<p class="ov-now"><b>Next</b> ${next}</p>`}
      <details class="ov-task-details" key=${current.id}>
        <summary>Build details${tasks.length ? ` (${tasks.length} ${tasks.length === 1 ? "task" : "tasks"})` : ""}</summary>
        <${BuildStages} track=${current} />
        <div class="ov-summary-list">
          ${tasks.map((item) => html`<${ReleaseItem} key=${item.id} item=${item} />`)}
        </div>
      </details>
    </div>`}
    <div>
      <div class="ov-summary-head">
        <h2>Build order</h2>
        ${completedCount > 0 && html`<div class="ov-section-actions">
          ${hidden && deferredCount > 0 && html`<button class="ck-btn ck-btn-sm" type="button" onClick=${showDeferred}>
            View deferred (${deferredCount})
          </button>`}
          <button class="ck-btn ck-btn-sm" type="button" onClick=${toggle}>
            ${hidden ? "Show" : "Hide"} completed (${completedCount})
          </button>
        </div>`}
      </div>
      <div class="ov-summary-list">
        ${!tracks.length && html`<p class="ck-caption">${hidden ? "Completed builds are hidden." : "No upcoming builds."}</p>`}
        ${tracks.map((track) => {
          const status = releaseTrackStatusBadge(track.status);
          return html`<div key=${track.id}>
            ${track === history && html`<h3>History</h3>`}
            <details class="ov-order-entry">
              <summary class="ov-summary-row">
                <strong>${track.label}</strong>
                <span class="ov-purpose">${track.record?.summary || (track.record?.title !== track.label && track.record?.title) ||
                  track.queueItems?.find((q) => !["cancelled", "deferred"].includes(q.status))?.title || list(track.repos).join(", ")}</span>
                <${Badge} tone=${status.tone}>${status.label}</${Badge}>
              </summary>
              <div class="ck-caption">${list(track.repos).join(", ")} <${ReleaseCount} progress=${track.progress} /></div>
              ${list(track.queueItems).filter((q) => q.status !== "cancelled").map((q) =>
                html`<${ReleaseItem} key=${q.id} item=${q} />`)}
            </details>
          </div>`;
        })}
      </div>
    </div>
  </section>`;
}

function ActiveReleasesCard({ releaseTracks, onInspectSession }) {
  const tracks = list(releaseTracks);
  if (tracks.length === 0) return null;
  const active = tracks.filter((t) => t.status !== "cancelled");
  const cancelled = tracks.filter((t) => t.status === "cancelled");

  return html`<section class="ck-card ov-section-card" aria-labelledby="ov-releases-heading">
    <div class="ov-section-head">
      <div class="ov-section-title">
        <${Icon} name="rocket" size=${16} />
        <h2 id="ov-releases-heading">Releases & child sessions</h2>
        <span class="ov-count">${active.length}</span>
      </div>
    </div>

    ${active.length === 0 ? html`
      <div class="ck-empty compact-empty">
        <${Icon} name="rocket" size=${20} />
        <span>No active releases detected.</span>
      </div>
    ` : html`
      <div class="ov-release-tracks">
        ${active.map((track) => {
          const st = releaseTrackStatusBadge(track.status);
          const prog = track.progress || { done: 0, total: 0, percent: null, unit: "none" };
          const ghUrl = safeHttpsUrl(track.githubRelease?.url);
          const childSessions = list(track.sessions);
          const qItems = list(track.queueItems).filter((q) => q.status !== "cancelled");

          return html`<article class="ov-release-track" key=${track.id}>
            <div class="ov-release-track-head">
              <div class="ov-release-track-title">
                <${Icon} name="tag" size=${14} />
                <h3>${track.label}</h3>
                <${Badge} tone=${st.tone}>${st.label}</${Badge}>
                ${list(track.repos).map((repo) => html`<span key=${repo} class="ov-repo-tag"><${Icon} name="folder-git-2" size=${12} /> ${repo}</span>`)}
                ${track.githubRelease && (
                  ghUrl
                    ? html`<a class="ov-tag" href=${ghUrl} target="_blank" rel="noopener noreferrer">${track.githubRelease.isDraft ? "Draft" : track.githubRelease.isPrerelease ? "Pre-release" : "Release"} · ${track.githubRelease.tagName}</a>`
                    : html`<span class="ov-tag">${track.githubRelease.tagName}</span>`
                )}
              </div>
              <div class="ov-release-track-prog">
                ${prog.deferred ? html`<${ReleaseCount} progress=${prog} />` : prog.total > 0 ? html`
                  <span class="ck-caption"><strong>${prog.done} / ${prog.total}</strong> ${prog.unit === "queue_items" ? "items" : "tasks"}${prog.percent != null ? ` (${prog.percent}%)` : ""}</span>
                  <div class="progress-track ov-mini-track" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow=${prog.percent ?? 0}>
                    <span style=${{ width: `${prog.percent ?? 0}%` }}></span>
                  </div>
                ` : html`<span class="ck-caption">No tracked tasks</span>`}
              </div>
            </div>

            ${childSessions.length > 0 ? html`
              <div class="ov-release-sessions">
                ${childSessions.map((s) => {
                  const safeOpen = safeDeepLinkUrl(s.deepLink);
                  const dotTone = s.awaitingOperator ? "attention" : s.activity === "busy" ? "success" : s.activity === "waiting" ? "attention" : "muted";
                  const tp = s.taskProgress || { done: 0, total: 0, percent: null };
                  return html`<div class="ov-release-session-row" key=${s.id}>
                    <div class="ov-release-session-main">
                      <span class=${`status-dot tone-${dotTone}`}></span>
                      <button type="button" class="session-title-btn" onClick=${() => onInspectSession(s.id)}>${s.title}</button>
                      <${Badge} tone=${dotTone}>${s.awaitingOperator ? "Needs attention" : pretty(s.activity)}</${Badge}>
                      ${s.branch && html`<code class="ov-tag">${s.branch}</code>`}
                    </div>
                    <div class="ov-release-session-meta">
                      ${tp.total > 0 && html`
                        <span class="ov-session-prog">
                          <span class="ck-caption">${tp.done}/${tp.total}</span>
                          <span class="progress-track ov-tiny-track"><span style=${{ width: `${tp.percent ?? 0}%` }}></span></span>
                        </span>
                      `}
                      ${list(s.prs).map((pr) => {
                        const safePr = safeHttpsUrl(pr.url);
                        const ci = ciStatusMeta(pr.ciStatus);
                        const shortRef = pr.reference?.includes("#") ? `#${pr.reference.split("#").pop()}` : pr.reference;
                        return html`<span key=${pr.url} class="ov-pr-item">
                          ${safePr ? html`<a href=${safePr} target="_blank" rel="noopener noreferrer">${shortRef}</a>` : shortRef}
                          <${Badge} tone=${ci.tone}>${ci.label}</${Badge}>
                        </span>`;
                      })}
                      <button type="button" class="ck-btn ck-btn-sm" onClick=${() => onInspectSession(s.id)}>Inspect</button>
                      ${safeOpen && html`<a class="ck-btn ck-btn-sm ck-btn-icon" href=${safeOpen} target="_blank" rel="noopener noreferrer" title="Open session" aria-label=${`Open ${s.title}`}><${Icon} name="arrow-up-right" size=${12} /></a>`}
                    </div>
                  </div>`;
                })}
              </div>
            ` : html`<p class="ck-caption ov-release-empty-sessions">No child sessions mapped yet.</p>`}

            ${qItems.length > 0 && html`
              <details class="ov-release-queue-summary">
                <summary>View ${qItems.length} ${qItems.length === 1 ? "item" : "items"}</summary>
                ${qItems.map((item) => html`<${ReleaseItem} key=${item.id} item=${item} />`)}
              </details>
            `}
          </article>`;
        })}
      </div>
    `}

    ${cancelled.length > 0 && html`
      <details class="ov-cancelled-disclosure">
        <summary>Superseded releases (${cancelled.length})</summary>
        <ul class="plain-list">
          ${cancelled.map((t) => html`<li key=${t.id}>${t.label}</li>`)}
        </ul>
      </details>
    `}
  </section>`;
}

function QueueWorkstreamCard({ queue, onInspectSession, filter, setFilter }) {
  const allItems = list(queue?.items);
  const nonCancelled = allItems.filter((item) => item.status !== "cancelled");
  const cancelled = allItems.filter((item) => item.status === "cancelled");

  const counts = {
    planned: nonCancelled.filter((i) => i.status === "planned").length,
    deferred: nonCancelled.filter((i) => i.status === "deferred").length,
    queued: nonCancelled.filter((i) => i.status === "queued").length,
    in_progress: nonCancelled.filter((i) => ["in_progress", "verifying", "integrated"].includes(i.status)).length,
    ready_to_merge: nonCancelled.filter((i) => i.status === "ready_to_merge").length,
    blocked: nonCancelled.filter((i) => i.status === "blocked").length,
    done: nonCancelled.filter((i) => ["done", "delivered"].includes(i.status)).length,
  };
  const ratchetCount = nonCancelled.filter((i) => i.ratchet).length;
  const totalBar = Math.max(1, nonCancelled.length);

  const visibleItems = nonCancelled.filter((item) => {
    if (filter === "planned" || filter === "deferred") return item.status === filter;
    if (filter === "active") return ["in_progress", "verifying", "integrated", "ready_to_merge", "blocked", "queued"].includes(item.status);
    if (filter === "ready") return item.status === "ready_to_merge";
    if (filter === "blocked") return item.status === "blocked";
    if (filter === "ratchet") return item.ratchet;
    if (filter === "done") return ["done", "delivered"].includes(item.status);
    return true;
  });

  const filters = [
    { id: "all", label: `All (${nonCancelled.length})`, show: true },
    { id: "active", label: `Active (${counts.in_progress + counts.ready_to_merge + counts.blocked + counts.queued})`, show: true },
    { id: "ready", label: `Ready (${counts.ready_to_merge})`, show: counts.ready_to_merge > 0 || filter === "ready" },
    { id: "blocked", label: `Blocked (${counts.blocked})`, show: counts.blocked > 0 || filter === "blocked" },
    { id: "planned", label: `Planned (${counts.planned})`, show: counts.planned > 0 || filter === "planned" },
    { id: "deferred", label: `Deferred (${counts.deferred})`, show: counts.deferred > 0 || filter === "deferred" },
    { id: "ratchet", label: `Ratchets (${ratchetCount})`, show: ratchetCount > 0 || filter === "ratchet" },
    { id: "done", label: `Done (${counts.done})`, show: true },
  ].filter((f) => f.show);

  const stages = [
    { id: "planned", label: "Planned", count: counts.planned, color: "var(--ck-muted)" },
    { id: "deferred", label: "Deferred", count: counts.deferred, color: "var(--ck-border)" },
    { id: "queued", label: "Queued", count: counts.queued, color: "var(--ck-muted)" },
    { id: "in_progress", label: "Doing", count: counts.in_progress, color: "var(--ck-accent)" },
    { id: "ready_to_merge", label: "Ready to merge", count: counts.ready_to_merge, color: "var(--ck-attention)" },
    { id: "blocked", label: "Blocked", count: counts.blocked, color: "var(--ck-danger)" },
    { id: "done", label: "Done", count: counts.done, color: "var(--ck-success)" },
  ].filter((s) => s.count > 0);

  return html`<section class="ck-card ov-section-card" aria-labelledby="ov-queue-heading">
    <div class="ov-section-head">
      <div class="ov-section-title">
        <${Icon} name="layout-list" size=${16} />
        <h2 id="ov-queue-heading" tabindex="-1">Active workstream & queue</h2>
        <span class="ov-count">${nonCancelled.length}</span>
        ${queue?.truncated && html`<${Badge} tone="attention">Truncated</${Badge}>`}
      </div>
      <div class="ov-segmented" role="group" aria-label="Filter queue items">
        ${filters.map((f) => html`
          <button
            key=${f.id}
            type="button"
            class=${`ov-seg-btn ${filter === f.id ? "ov-seg-active" : ""}`}
            aria-pressed=${filter === f.id}
            onClick=${() => setFilter(f.id)}
          >${f.label}</button>
        `)}
      </div>
    </div>

    ${nonCancelled.length > 0 && html`
      <div class="ov-pipeline">
        <div class="ov-pipeline-bar" aria-label="Queue stage distribution">
          ${stages.map((s) => html`
            <span
              key=${s.id}
              class="ov-pipeline-seg"
              style=${{ width: `${(s.count * 100) / totalBar}%`, background: s.color }}
              title=${`${s.label}: ${s.count}`}
            ></span>
          `)}
        </div>
        <div class="ov-pipeline-legend">
          ${stages.map((s) => html`
            <span key=${s.id} class="ov-pipeline-stat">
              <span class="ov-legend-dot" style=${{ background: s.color }}></span>
              <span>${s.label}</span>
              <strong>${s.count}</strong>
            </span>
          `)}
        </div>
      </div>
    `}

    ${!queue?.hasTable ? html`
      <div class="ck-empty compact-empty">
        <${Icon} name="inbox" size=${20} />
        <span>No project_queue table found.</span>
      </div>
    ` : visibleItems.length === 0 ? html`
      <div class="ck-empty compact-empty">
        <${Icon} name="inbox" size=${20} />
        <span>${nonCancelled.length === 0 ? "Queue is empty." : "No queue items match this filter."}</span>
      </div>
    ` : html`
      <div class="ov-table-wrap">
        <table class="ov-table">
          <thead>
            <tr>
              <th>ID</th>
              <th>Priority</th>
              <th>Kind</th>
              <th>Work item</th>
              <th>Deps</th>
              <th>Issue</th>
              <th>Worker</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            ${visibleItems.map((item) => {
              const st = queueStatusBadge(item.status);
              const safeIssueUrl = safeHttpsUrl(item.issueUrl);
              return html`<tr key=${item.id}>
                <td><code class="ov-qid">${item.id}</code></td>
                <td><span class=${`ov-priority tone-${priorityTone(item.priority)}`}>${item.priority}</span></td>
                <td>
                  <div class="ov-kind-cell">
                    <span class="ov-kind-text">${item.kind}</span>
                    ${item.ratchet && item.kind !== "ratchet" && html`<span class="ov-tag">ratchet</span>`}
                  </div>
                </td>
                <td class="ov-item-cell">
                  <div class="ov-item-title">${item.title}</div>
                  ${item.status === "deferred" && item.blocker && html`<div class="ck-caption">${item.blocker}</div>`}
                  <div class="ov-item-sub">
                    ${item.targetRepo && html`<span class="ov-repo-tag"><${Icon} name="folder-git-2" size=${12} /> ${item.targetRepo}</span>`}
                    ${item.localCommit && html`<span class="ov-repo-tag"><${Icon} name="git-commit-horizontal" size=${12} /> <code>${item.localCommit.slice(0, 8)}</code></span>`}
                  </div>
                </td>
                <td>
                  <div class="ov-deps-cell">
                    ${list(item.dependencyStates).length > 0 ? list(item.dependencyStates).map((dep) => html`
                      <span key=${dep.id} class=${`ov-tag ${dep.resolved ? "ov-dep-done" : "ov-dep-wait"}`} title=${`${dep.id}: ${dep.status}`}>
                        ${dep.id}
                      </span>
                    `) : html`<span class="ck-muted">-</span>`}
                  </div>
                </td>
                <td>
                  ${safeIssueUrl ? html`
                    <a class="ov-issue-link" href=${safeIssueUrl} target="_blank" rel="noopener noreferrer">${item.issueRef.replace(/^[^#]+/, "")}</a>
                  ` : item.issueRef ? html`<span class="ck-caption">${item.issueRef}</span>` : html`<span class="ck-muted">-</span>`}
                </td>
                <td>
                  ${item.ownerSession ? html`
                    <button type="button" class="ov-worker-inline" onClick=${() => onInspectSession(item.ownerSession.id)}>
                      <span class=${`status-dot tone-${item.ownerSession.activity === "busy" ? "success" : item.ownerSession.activity === "waiting" ? "attention" : "muted"}`}></span>
                      <span>${item.ownerSession.title}</span>
                    </button>
                  ` : html`<span class="ck-muted">${ownerLabel(item)}</span>`}
                  <${TaskSessionLink} task=${item} />
                </td>
                <td><${Badge} tone=${st.tone}>${st.label}</${Badge}></td>
              </tr>`;
            })}
          </tbody>
        </table>
      </div>
    `}

    ${cancelled.length > 0 && html`
      <details class="ov-cancelled-disclosure">
        <summary>Cancelled items (${cancelled.length})</summary>
        <ul class="plain-list">
          ${cancelled.map((item) => html`<li key=${item.id}><code>${item.id}</code> · ${item.title} <${TaskSessionLink} task=${item} /></li>`)}
        </ul>
      </details>
    `}
  </section>`;
}

function ReposBuildsCard({ repos, fetchingRepo, onRefreshRepo }) {
  const items = list(repos);
  return html`<section class="ck-card ov-section-card" aria-labelledby="ov-repos-heading">
    <div class="ov-section-head">
      <div class="ov-section-title">
        <${Icon} name="folder-git-2" size=${16} />
        <h2 id="ov-repos-heading">Repositories, builds & releases</h2>
        <span class="ov-count">${items.length}</span>
      </div>
    </div>

    ${items.length === 0 ? html`
      <div class="ck-empty compact-empty">
        <${Icon} name="folder-git-2" size=${20} />
        <span>No repositories attached.</span>
      </div>
    ` : html`
      <div class="ov-repo-grid">
        ${items.map((repo) => {
          const safeRepoUrl = safeHttpsUrl(repo.repoUrl);
          const safeActionsUrl = safeHttpsUrl(repo.actionsUrl);
          const safeReleasesUrl = safeHttpsUrl(repo.releasesUrl);
          const safeNewSession = safeDeepLinkUrl(repo.newSessionDeepLink);
          const git = repo.git || { available: false };
          const builds = repo.builds || { status: "not_fetched", runs: [] };
          const releases = repo.releases || { status: "not_fetched", latest: null };
          const latestReleaseTag = releases.latest?.tagName || git.latestTag || git.manifestVersion || null;
          const latestReleaseLabel = releases.latest?.tagName
            ? "Latest release"
            : git.latestTag
              ? "Local tag"
              : git.manifestVersion
                ? "Manifest"
                : "Release";
          const latestReleaseUrl = safeHttpsUrl(releases.latest?.url) || safeReleasesUrl;
          const isFetchingThis = fetchingRepo === "__all__" || fetchingRepo === repo.repo;

          return html`<article class="ov-repo-card" key=${repo.key}>
            <div class="ov-repo-head">
              <div class="ov-repo-name">
                <${Icon} name="folder-git-2" size=${14} />
                ${safeRepoUrl
                  ? html`<a href=${safeRepoUrl} target="_blank" rel="noopener noreferrer">${repo.name}</a>`
                  : html`<strong>${repo.name}</strong>`}
              </div>
              <div class="ov-repo-badges">
                <span class="ov-tag"><${Icon} name="git-branch" size=${12} /> ${git.branch || repo.defaultBranch}</span>
                ${repo.repo && html`
                  <button
                    type="button"
                    class="ck-btn ck-btn-sm ck-btn-icon"
                    disabled=${isFetchingThis}
                    title="Fetch GitHub Actions & Releases for this repository"
                    aria-label=${`Fetch GitHub CI and Releases for ${repo.name}`}
                    onClick=${() => onRefreshRepo(repo.repo)}
                  >
                    <${Icon} name="refresh-cw" size=${12} class=${isFetchingThis ? "ck-spinner" : ""} />
                  </button>
                `}
              </div>
            </div>

            <div class="ov-repo-git">
              ${git.available ? html`
                <${Badge} tone=${git.dirtyCount > 0 ? "attention" : "success"}>
                  ${git.dirtyCount > 0 ? `${git.dirtyCount} dirty` : "clean"}
                </${Badge}>
                ${git.ahead != null && git.behind != null ? html`
                  <span class="ck-caption">Ahead <strong>${git.ahead}</strong> · Behind <strong>${git.behind}</strong></span>
                ` : html`<span class="ck-caption">No upstream</span>`}
              ` : html`
                <${Badge} tone="muted">${repo.hasLocalPath ? "git unavailable" : "remote-only"}</${Badge}>
                ${git.reason && html`<span class="ck-caption">${git.reason}</span>`}
              `}
            </div>

            ${git.available && git.headShortSha && html`
              <div class="ov-repo-commit" title=${git.headSubject || ""}>
                <span class="ck-caption">Latest commit</span>
                <code>${git.headShortSha}</code>
                <span class="ck-caption">${shortRelTime(git.headCommittedAt)}</span>
              </div>
            `}

            <div class="ov-repo-builds">
              <div class="minor-spread">
                <span class="ck-caption">
                  ${builds.status === "fetched" && safeActionsUrl
                    ? html`<a href=${safeActionsUrl} target="_blank" rel="noopener noreferrer">GitHub Actions</a>`
                    : "GitHub Actions"}
                  ${builds.runs.length > 0 ? ` (last ${builds.runs.length})` : ""}
                </span>
                ${builds.fetchedAt
                  ? html`<span class="ck-caption">${shortRelTime(builds.fetchedAt)}</span>`
                  : repo.repo && builds.status !== "fetched" && !builds.error
                    ? html`<button type="button" class="ov-inline-link" disabled=${isFetchingThis} onClick=${() => onRefreshRepo(repo.repo)}>
                        ${isFetchingThis ? "Syncing…" : "Sync CI"}
                      </button>`
                    : null}
              </div>
              ${builds.status === "fetched" && builds.runs.length > 0 ? html`
                <div class="ov-run-strip">
                  <div class="ov-run-bars">
                    ${[...builds.runs].reverse().map((run) => {
                      const safeRunUrl = safeHttpsUrl(run.url);
                      const cls = `ov-run-bar ov-run-${run.outcome}`;
                      const label = `${run.name}: ${run.outcome} (${run.title})`;
                      return safeRunUrl
                        ? html`<a key=${run.id} class=${cls} href=${safeRunUrl} target="_blank" rel="noopener noreferrer" title=${label} aria-label=${label}></a>`
                        : html`<span key=${run.id} class=${cls} title=${label}></span>`;
                    })}
                  </div>
                  <div class="ov-run-counts">
                    <span class="tone-success">${builds.passedCount} passing</span>
                    <span class=${builds.failedCount > 0 ? "tone-danger" : "ck-muted"}>${builds.failedCount} failing</span>
                  </div>
                </div>
              ` : builds.error ? html`
                <p class="ck-caption tone-danger">${builds.error}</p>
              ` : builds.status === "fetched" ? html`
                <p class="ck-caption">No recent runs on ${repo.defaultBranch}.</p>
              ` : !repo.repo ? html`
                <p class="ck-caption">Local repository only.</p>
              ` : null}
            </div>

            <div class="ov-repo-footer">
              <div class="ov-repo-prs">
                <span class="ck-caption">Open PRs</span>
                ${list(repo.openPrs).length > 0 ? html`
                  <div class="ov-pr-list">
                    ${list(repo.openPrs).slice(0, 3).map((pr) => {
                      const safePr = safeHttpsUrl(pr.url);
                      const ci = ciStatusMeta(pr.ciStatus);
                      const shortRef = pr.reference?.includes("#") ? `#${pr.reference.split("#").pop()}` : pr.reference;
                      return html`<span key=${pr.url} class="ov-pr-item">
                        ${safePr
                          ? html`<a href=${safePr} target="_blank" rel="noopener noreferrer">${shortRef}</a>`
                          : html`<span>${shortRef}</span>`}
                        <${Badge} tone=${ci.tone}>${ci.label}</${Badge}>
                      </span>`;
                    })}
                  </div>
                ` : html`<span class="ck-caption">None tracked</span>`}
              </div>
              <div class="ov-repo-release">
                <span class="ck-caption">${latestReleaseLabel}</span>
                ${releases.error ? html`
                  <span class="ck-caption tone-danger" title=${releases.error}>Release fetch failed</span>
                ` : latestReleaseTag ? (
                  latestReleaseUrl
                    ? html`<a class="ov-tag ov-release-pill" href=${latestReleaseUrl} target="_blank" rel="noopener noreferrer">${latestReleaseTag}</a>`
                    : html`<span class="ov-tag ov-release-pill">${latestReleaseTag}</span>`
                ) : html`<span class="ck-caption">-</span>`}
              </div>
            </div>

            ${safeNewSession && html`
              <div class="ov-repo-actions">
                <a class="ck-btn ck-btn-sm" href=${safeNewSession} target="_blank" rel="noopener noreferrer">
                  <${Icon} name="plus" size=${12} /> Session
                </a>
              </div>
            `}
          </article>`;
        })}
      </div>
    `}
  </section>`;
}

function CadencesCard({ cadences, newAutomationDeepLink, onInspectSession }) {
  const items = list(cadences);
  const safeNewAuto = safeDeepLinkUrl(newAutomationDeepLink);
  return html`<section class="ck-card ov-section-card" aria-labelledby="ov-cadences-heading">
    <div class="ov-section-head">
      <div class="ov-section-title">
        <${Icon} name="calendar" size=${16} />
        <h2 id="ov-cadences-heading">Cadences & automations</h2>
        <span class="ov-count">${items.length}</span>
      </div>
      ${safeNewAuto && html`
        <a class="ck-btn ck-btn-sm" href=${safeNewAuto} target="_blank" rel="noopener noreferrer">
          <${Icon} name="plus" size=${12} /> Automation
        </a>
      `}
    </div>

    ${items.length === 0 ? html`
      <div class="ck-empty compact-empty">
        <${Icon} name="clock" size=${20} />
        <span>No scheduled automations.</span>
      </div>
    ` : html`
      <ul class="ov-cadence-list">
        ${items.map((item) => {
          const statusTone = item.status === "enabled" ? "success" : item.status === "configured" ? "accent" : "muted";
          const dots = list(item.recentRuns);
          return html`<li key=${item.id} class="ov-cadence-row">
            <div class="ov-cadence-copy">
              <div class="ov-cadence-title">
                ${item.sessionId ? html`
                  <button type="button" class="session-title-btn" onClick=${() => onInspectSession(item.sessionId)}>${item.name}</button>
                ` : html`<strong>${item.name}</strong>`}
                <${Badge} tone=${statusTone}>${pretty(item.status)}</${Badge}>
              </div>
              <span class="ck-caption">${item.cadenceLabel}${item.source === "project_config" ? " · project_config" : ""}</span>
            </div>
            <div class="ov-cadence-meta">
              <div class="ov-cadence-time">
                <span class="ck-caption">${item.nextRunAt ? "Next run" : item.lastRunAt ? "Last run" : "Schedule"}</span>
                <strong>${item.nextRunAt ? shortRelTime(item.nextRunAt) : item.lastRunAt ? shortRelTime(item.lastRunAt) : "-"}</strong>
              </div>
              <div class="ov-cadence-dots" aria-label="Recent runs">
                ${dots.length > 0 ? dots.map((run, idx) => html`
                  <span key=${idx} class=${`ov-run-dot tone-${runOutcomeTone(run.outcome)}`} title=${run.outcome}></span>
                `) : html`<span class="ck-caption">-</span>`}
              </div>
            </div>
          </li>`;
        })}
      </ul>
    `}
  </section>`;
}

function ProjectSettingsCard({ settings, identity, hostSessionId, invoke }) {
  const [runningSetup, setRunningSetup] = useState(false);
  const [setupFeedback, setSetupFeedback] = useState("");
  const configured = Boolean(settings?.configured && settings?.values);
  const v = settings?.values || {};
  const routingEntries = Object.entries(v.modelRouting || {});
  const targetSessionId =
    identity?.ownershipMode === "coordinator" && identity?.coordinatorId
      ? identity.coordinatorId
      : hostSessionId || identity?.coordinatorId || null;
  const targetLabel =
    identity?.ownershipMode === "coordinator" && identity?.coordinatorId
      ? (identity.coordinatorTitle || identity.coordinatorId)
      : "this session";
  const allCells = [
    { label: "Delivery mode", value: v.deliveryMode },
    { label: "Merge policy", value: v.mergePolicy },
    { label: "Issue tracking", value: v.issueTracking },
    { label: "Copilot review", value: v.prCopilotReview },
    { label: "Parallel workers", value: v.maxParallelWorkers },
    { label: "Release freeze", value: v.releaseFreeze },
    { label: "Release orchestration", value: v.releaseOrchestration },
    { label: "Active release scope", value: v.activeReleaseScope },
    { label: "Push policy", value: v.localPushPolicy },
    { label: "Worker mode", value: v.workerMode },
  ];
  const cells = allCells.filter((cell) => Boolean(cell.value));

  async function handleRerunSetup() {
    if (runningSetup || !targetSessionId) return;
    setRunningSetup(true);
    setSetupFeedback("");
    try {
      await invoke("send_message", {
        targetSessionId,
        message: "Run /project-setup to review and update project settings.",
        deliveryMode: "immediate",
      });
      setSetupFeedback(`Sent /project-setup to ${targetLabel}.`);
    } catch (err) {
      setSetupFeedback(err?.message || "Could not start /project-setup.");
    } finally {
      setRunningSetup(false);
    }
  }

  return html`<section class="ck-card ov-section-card" aria-labelledby="ov-settings-heading">
    <div class="ov-section-head">
      <div class="ov-section-title">
        <${Icon} name="settings" size=${16} />
        <h2 id="ov-settings-heading">Project settings</h2>
      </div>
      <div class="ov-section-actions">
        ${targetSessionId ? html`
          <button
            type="button"
            class="ck-btn ck-btn-sm"
            disabled=${runningSetup}
            onClick=${handleRerunSetup}
            title=${`Run /project-setup in ${targetLabel}`}
          >
            <${Icon} name="sliders-horizontal" size=${12} />
            ${runningSetup ? "Starting…" : configured ? "Rerun setup" : "Run setup"}
          </button>
        ` : html`<span class="ck-caption">read-only</span>`}
      </div>
    </div>

    ${setupFeedback && html`<p class="ck-caption inbox-feedback" role="status">${setupFeedback}</p>`}

    ${!configured ? html`
      <div class="ck-empty compact-empty">
        <${Icon} name="sliders-horizontal" size=${20} />
        <span>No project_config found.</span>
      </div>
    ` : html`
      <dl class="ov-settings-grid">
        ${cells.map((cell) => html`
          <div class="ov-setting-cell" key=${cell.label}>
            <dt class="ck-caption">${cell.label}</dt>
            <dd>${cell.value}</dd>
          </div>
        `)}
      </dl>

      ${routingEntries.length > 0 && html`
        <div class="ov-settings-extra">
          <span class="ck-caption">Model routing</span>
          <div class="ov-chip-row">
            ${routingEntries.map(([role, spec]) => html`
              <span key=${role} class="ov-tag">
                ${role}: ${spec.model || "default"}${spec.reasoningEffort ? ` (${spec.reasoningEffort})` : ""}
              </span>
            `)}
          </div>
        </div>
      `}

      ${list(v.prReviewers).length > 0 && html`
        <div class="ov-settings-extra">
          <span class="ck-caption">PR reviewers</span>
          <div class="ov-chip-row">
            ${list(v.prReviewers).map((rev) => html`<span key=${rev} class="ov-tag">${rev}</span>`)}
          </div>
        </div>
      `}

      ${list(v.acceptedUnverifiedUiPlatforms).length > 0 && html`
        <div class="ov-settings-extra">
          <span class="ck-caption">Accepted unverified UI platforms</span>
          <div class="ov-chip-row">
            ${list(v.acceptedUnverifiedUiPlatforms).map((plat) => html`<${Badge} key=${plat} tone="attention">${plat}</${Badge}>`)}
          </div>
        </div>
      `}

      <div class="ov-settings-foot">
        ${v.workerAgent && html`<span class="ck-caption">Worker agent: <code>${v.workerAgent}</code></span>`}
        ${settings.omittedKeyCount > 0 && html`<span class="ck-caption">${settings.omittedKeyCount} non-allowlisted ${settings.omittedKeyCount === 1 ? "key" : "keys"} omitted</span>`}
      </div>
    `}
  </section>`;
}

function VelocityCard({ velocity }) {
  const [range, setRange] = useState(7);
  const allDays = list(velocity?.days);
  const slice = allDays.slice(-range);
  const maxVal = Math.max(
    4,
    ...slice.map((d) => Math.max(d.completedItems || 0, (d.buildsPassed || 0) + (d.buildsFailed || 0))),
  );

  const width = 320;
  const height = 104;
  const padLeft = 24;
  const padRight = 8;
  const padTop = 10;
  const padBottom = 20;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;

  const stepX = slice.length > 1 ? plotW / (slice.length - 1) : plotW;
  const yFor = (val) => padTop + plotH - (Math.min(maxVal, val) / maxVal) * plotH;

  const areaPoints = slice.map((d, idx) => `${(padLeft + idx * stepX).toFixed(1)},${yFor(d.completedItems || 0).toFixed(1)}`);
  const areaPath = slice.length > 0
    ? `M ${padLeft},${padTop + plotH} L ${areaPoints.join(" L ")} L ${(padLeft + (slice.length - 1) * stepX).toFixed(1)},${padTop + plotH} Z`
    : "";
  const linePath = slice.length > 0 ? `M ${areaPoints.join(" L ")}` : "";

  const labelStep = range <= 7 ? 1 : range <= 14 ? 3 : 6;
  const barWidth = Math.max(3, Math.min(10, Math.floor(plotW / Math.max(1, slice.length * 2.2))));

  return html`<section class="ck-card ov-section-card" aria-labelledby="ov-velocity-heading">
    <div class="ov-section-head">
      <div class="ov-section-title">
        <${Icon} name="chart-column" size=${16} />
        <h2 id="ov-velocity-heading">Velocity & activity</h2>
      </div>
      <div class="ov-segmented" role="group" aria-label="Velocity window">
        ${[7, 14, 30].map((d) => html`
          <button
            key=${d}
            type="button"
            class=${`ov-seg-btn ${range === d ? "ov-seg-active" : ""}`}
            aria-pressed=${range === d}
            onClick=${() => setRange(d)}
          >${d}D</button>
        `)}
      </div>
    </div>

    <div class="ov-vel-legend">
      <span><span class="ov-legend-dot" style=${{ background: "var(--ck-accent)" }}></span>Completed queue items</span>
      <span><span class="ov-legend-dot" style=${{ background: "var(--ck-success)" }}></span>Builds passed</span>
      <span><span class="ov-legend-dot" style=${{ background: "var(--ck-danger)" }}></span>Builds failed</span>
    </div>

    ${!velocity?.hasData ? html`
      <div class="ck-empty compact-empty">
        <${Icon} name="chart-column" size=${20} />
        <span>No activity in the last ${range} days.</span>
      </div>
    ` : html`
      <svg class="ov-vel-svg" viewBox=${`0 0 ${width} ${height}`} role="img" aria-label=${`Activity over the last ${range} days`}>
        ${[0, 0.5, 1].map((frac) => {
          const y = padTop + plotH * (1 - frac);
          const tick = Math.round(maxVal * frac);
          return html`<g key=${frac}>
            <line x1=${padLeft} y1=${y} x2=${width - padRight} y2=${y} class="ov-grid-line" />
            <text x=${padLeft - 5} y=${y + 3} class="ov-axis-text" text-anchor="end">${tick}</text>
          </g>`;
        })}
        ${areaPath && html`<path d=${areaPath} class="ov-area-fill" />`}
        ${slice.map((d, idx) => {
          const x = padLeft + idx * stepX - barWidth / 2;
          const totalBuilds = (d.buildsPassed || 0) + (d.buildsFailed || 0);
          if (totalBuilds === 0) return null;
          const passH = ((d.buildsPassed || 0) / maxVal) * plotH;
          const failH = ((d.buildsFailed || 0) / maxVal) * plotH;
          return html`<g key=${d.date}>
            ${passH > 0 && html`<rect x=${x} y=${padTop + plotH - passH} width=${barWidth} height=${passH} rx="1.5" fill="var(--ck-success)" opacity="0.85" />`}
            ${failH > 0 && html`<rect x=${x} y=${padTop + plotH - passH - failH} width=${barWidth} height=${failH} rx="1.5" fill="var(--ck-danger)" opacity="0.9" />`}
          </g>`;
        })}
        ${linePath && html`<path d=${linePath} class="ov-area-line" />`}
        ${slice.map((d, idx) => {
          if (idx % labelStep !== 0 && idx !== slice.length - 1) return null;
          const x = padLeft + idx * stepX;
          return html`<text key=${d.date} x=${x} y=${height - 4} class="ov-axis-text" text-anchor="middle">${d.label}</text>`;
        })}
      </svg>
    `}
  </section>`;
}

export function OverviewWorkspace({
  fleet,
  sessionId,
  invoke,
  onSelectScope,
  fetchingBuilds,
  fetchingRepo,
  onFetchBuilds,
  DrillDownComponent,
}) {
  const model = fleet || {};
  const overview = model.overview || null;
  const [hideCompleted, setHideCompleted] = useState(false);
  const [queueFilter, setQueueFilter] = useState("all");

  function showDeferred() {
    setQueueFilter("deferred");
    requestAnimationFrame(() => {
      const heading = document.getElementById("ov-queue-heading");
      heading?.focus({ preventScroll: true });
      heading?.scrollIntoView({ block: "start" });
    });
  }

  async function inspectSession(sessionId) {
    await invoke("select_session", { targetSessionId: sessionId });
  }

  if (!overview) {
    return html`<div class="ck-card board-empty">
      <p class="ck-muted">Loading Project Overview…</p>
    </div>`;
  }

  const identity = overview.identity || {};
  const signals = overview.signals || {};
  const attentionCount = model.sharedAttention ?? signals.attentionCount;
  const allTracks = list(overview.releaseTracks);
  const current = allTracks.find((t) => t.current);
  const activeRepo = current?.record?.targetRepo;
  const tracks = current?.record ? allTracks.filter((t) =>
    (t.record ? t.record.targetRepo === activeRepo : t.repos.includes(activeRepo) && t.history) &&
    (!current.sortNum || t.sortNum)) : allTracks;
  const visibleTracks = hideCompleted ? tracks.filter((t) => !t.completed) : tracks;

  return html`<div class="ov-container">
    ${(identity.dbStatus === "locked" || identity.dbStatus === "error") && html`
      <div class="ck-callout ck-error" role="alert">
        <${Icon} name="circle-alert" size=${16} />
        <span>Project database ${identity.dbStatus}: ${identity.dbError || "Showing last available snapshot."}</span>
      </div>
    `}

    <${ReleaseSummary} releaseTracks=${visibleTracks} hidden=${hideCompleted}
      deferredCount=${signals.workstream?.deferred} showDeferred=${showDeferred}
      toggle=${() => setHideCompleted(!hideCompleted)} completedCount=${tracks.filter((t) => t.completed).length} />
    <p class="ck-caption">GitHub snapshot · ${signals.ci?.lastGithubFetchAt ? `Synced ${shortRelTime(signals.ci.lastGithubFetchAt)}` : "Select Sync GitHub to refresh"}</p>
    <section class="ov-kpi-grid" aria-label="Project overview telemetry">
      <${WorkstreamDonutCard} workstream=${signals.workstream} />
      <${WorkersCapacityCard} workers=${signals.workers} onInspectSession=${inspectSession} />
      <${CiHealthCard} ci=${signals.ci} fetchingBuilds=${fetchingBuilds} onFetchBuilds=${onFetchBuilds} />
      <${ReleaseGateCard} releaseGate=${signals.releaseGate} />
    </section>

    ${attentionCount > 0 ? html`
      <div class="ck-card ov-attention-bar" role="region" aria-label="Operator attention alert">
        <div class="ov-attention-copy">
          <${Icon} name="alert-triangle" size=${16} class="tone-attention" />
          <strong>${attentionCount} ${attentionCount === 1 ? "item needs" : "items need"} operator attention</strong>
        </div>
        <button type="button" class="ck-btn ck-btn-sm" onClick=${() => onSelectScope("inbox")}>
          Open Inbox <${Icon} name="arrow-up-right" size=${12} />
        </button>
      </div>
    ` : html`<p class="ck-caption" role="status">${model.inboxIncomplete ? "Inbox status unavailable." : "No action needed."}</p>`}

    ${model.selectedDetail && DrillDownComponent && html`
      <${DrillDownComponent}
        key=${model.selectedDetail.id}
        session=${model.selectedDetail}
        recoveryHistory=${model.recoveryHistory}
        invoke=${invoke}
        onClose=${() => inspectSession(null)}
      />
    `}

    <div class="ov-main-grid">
      <div class="ov-left-col">
        <${ActiveReleasesCard} releaseTracks=${hideCompleted ? allTracks.filter((t) => !t.completed) : allTracks}
          onInspectSession=${inspectSession} />
        <${QueueWorkstreamCard} queue=${overview.queue} onInspectSession=${inspectSession}
          filter=${queueFilter} setFilter=${setQueueFilter} />
        <${ReposBuildsCard}
          repos=${overview.repos}
          fetchingRepo=${fetchingBuilds ? fetchingRepo : null}
          onRefreshRepo=${(repo) => onFetchBuilds(repo)}
        />
      </div>
      <aside class="ov-right-col" aria-label="Cadences, settings, and velocity">
        <${CadencesCard}
          cadences=${overview.cadences}
          newAutomationDeepLink=${overview.newAutomationDeepLink}
          onInspectSession=${inspectSession}
        />
        <${ProjectSettingsCard}
          settings=${overview.settings}
          identity=${identity}
          hostSessionId=${sessionId}
          invoke=${invoke}
        />
        <${VelocityCard} velocity=${overview.velocity} />
      </aside>
    </div>
  </div>`;
}

import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { chromium } from "playwright-core";
import { createCanvasRuntime } from "../../runtime/canvas-kit/server.mjs";
import { attachCanvasLifecycle, createProgressCanvas } from "../../runtime/canvas.mjs";
import { readLocalFleetSnapshot, readSavedInbox } from "../../runtime/fleet-local-reader.mjs";
import { createFleetService } from "../../runtime/fleet-service.mjs";
import { createGithubBuildsClient } from "../../runtime/github-builds.mjs";
import { createProgressService } from "../../runtime/progress.mjs";

const VIEWPORTS = [
  { name: "desktop", width: 1440, height: 900 },
  { name: "side-panel", width: 480, height: 860 },
  { name: "compact", width: 375, height: 812 },
];

const SCOPES = [
  { id: "overview", requiredSelector: ".ov-kpi-grid" },
  { id: "session", requiredSelector: ".goal-overview" },
  { id: "projects", requiredSelector: ".session-table" },
  { id: "inbox", requiredSelector: ".inbox-stack" },
];

function makeTempDir(t, prefix = "session-board-browser-") {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), prefix)));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function seedProjectDb(dbPath, includeBuilds) {
  const db = new DatabaseSync(dbPath);
  try {
    db.exec("PRAGMA journal_mode = WAL;");
    db.exec(`
      CREATE TABLE project_config (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE project_queue (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        description TEXT DEFAULT '',
        kind TEXT DEFAULT 'feature',
        priority TEXT DEFAULT 'P1',
        target_repo TEXT DEFAULT '',
        target_build TEXT,
        blocker TEXT,
        predicted_surfaces TEXT DEFAULT '[]',
        ratchet INTEGER DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'queued',
        depends_on TEXT DEFAULT '[]',
        owner_session_id TEXT DEFAULT '',
        local_commit TEXT DEFAULT '',
        issue_ref TEXT DEFAULT '',
        updated_at TEXT NOT NULL
      );
    `);
    const isoHoursAgo = (hours) => new Date(Date.now() - hours * 3_600_000).toISOString();
    const insCfg = db.prepare("INSERT INTO project_config (key, value, updated_at) VALUES (?, ?, ?)");
    const cfgRows = [
      ["delivery_mode", "pr"],
      ["merge_policy", "ask"],
      ["local_push_policy", "ask"],
      ["release_freeze", "auto"],
      ["active_release_scope", "Build 18 (example-org/core-app)"],
      ["active_release_eta", JSON.stringify({
        scope: "Build 18 (example-org/core-app)", audience: "Testing stores",
        as_of: isoHoursAgo(0.25), expires_at: isoHoursAgo(-1),
        earliest: isoHoursAgo(-2), latest: isoHoursAgo(-4),
        uncertainty: "Medium", dependency: "Signing access and store review",
      })],
      ["issue_tracking", "auto"],
      ["pr_copilot_review", "auto"],
      ["worker_mode", "autopilot"],
      ["worker_agent", "sample-team:dev"],
      ["max_parallel_workers", "4"],
      ["manager_sweep", "30m"],
      ["repos_json", JSON.stringify([
        { repo: "example-org/core-app", default_branch: "main", project_id: "repo-core" },
        { repo: "example-org/web-ui", default_branch: "main", project_id: "repo-web" },
      ])],
    ];
    for (const [key, value] of cfgRows) {
      insCfg.run(key, value, isoHoursAgo(4));
    }

    const insQ = db.prepare(`
      INSERT INTO project_queue (
        id, title, description, kind, priority, target_repo, predicted_surfaces,
        ratchet, status, depends_on, owner_session_id, local_commit, issue_ref, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const queueRows = [
      ["Q-01", "Package Build 18 candidate", "Coordinate release checks", "release", "P0", "example-org/core-app", "[\"src/release.mjs\"]", 0, "in_progress", "[\"Q-02\"]", "worker-release", "a1b2c3d4", "example-org/core-app#101", isoHoursAgo(2)],
      ["Q-02", "Stabilize auth token refresh", "Fix retry backoff", "bug", "P0", "example-org/core-app", "[\"src/auth.mjs\"]", 1, "done", "[]", "worker-auth", "e5f6a7b8", "example-org/core-app#98", isoHoursAgo(6)],
      ["Q-03", "Add browser layout ratchet", "Verify rendered UI layout", "ratchet", "P1", "example-org/web-ui", "[\"test/layout.mjs\"]", 1, "ready_to_merge", "[]", "worker-ui", "c9d0e1f2", "example-org/web-ui#42", isoHoursAgo(1)],
      ["Q-04", "Audit docs links for release", "Check README and guides", "docs", "P2", "example-org/web-ui", "[\"README.md\"]", 0, "queued", "[\"Q-03\"]", "", "", "", isoHoursAgo(3)],
    ];
    for (const row of queueRows) {
      insQ.run(...row);
    }
    if (includeBuilds) db.exec(`
      CREATE TABLE project_releases(id TEXT PRIMARY KEY, title TEXT, target_repo TEXT, status TEXT, summary TEXT, next_step TEXT);
      INSERT INTO project_releases VALUES
        ('current', 'Build 18', 'example-org/core-app', 'testing', 'Checking the installer and offline startup.', 'Sign the installer, then submit for testing.'),
        ('upcoming', 'Build 19', 'example-org/core-app', 'planned', 'Update release notes', ''),
        ('device', 'Build 20', 'example-org/core-app', 'planned', 'Upgrade checks', ''),
        ('future', 'Build 21', 'example-org/core-app', 'planned', 'Offline mode', ''),
        ('summer', 'Summer', 'example-org/core-app', 'planned', 'New colors', ''),
        ('past', 'Build 16', 'example-org/core-app', 'released', 'Faster startup', ''),
        ('later', 'Build 99', '', 'planned', 'Unscoped idea', '');
      UPDATE project_queue SET target_build = '18' WHERE id IN ('Q-01', 'Q-02');
      UPDATE project_queue SET status = 'ready_to_merge' WHERE id = 'Q-02';
      UPDATE project_queue SET description = 'Previous branch: release/build-17' WHERE id = 'Q-04';
      INSERT INTO project_queue (id, title, target_repo, target_build, status, blocker, updated_at) VALUES
        ('Q-05', 'Verify the installer', 'example-org/core-app', '18', 'blocked', 'Waiting for signing access', datetime('now')),
        ('Q-06', 'Update release notes', 'example-org/core-app', '19', 'planned', NULL, datetime('now')),
        ('Q-07', 'Run upgrade tests', 'example-org/core-app', '20', 'blocked', 'Waiting for a test device', datetime('now')),
        ('Q-19', 'Prepare upgrade notes', 'example-org/core-app', '20', 'queued', NULL, datetime('now')),
        ('Q-08', 'Refresh setup guide', 'example-org/core-app', '17', 'done', NULL, datetime('now')),
        ('Q-09', 'Improve startup time', 'example-org/core-app', '16', 'done', NULL, datetime('now')),
        ('Q-10', 'Refresh translations', 'example-org/core-app', '17', 'deferred', 'Awaiting final copy', datetime('now')),
        ('Q-11', 'Record demo', 'example-org/core-app', '17', 'done', NULL, datetime('now')),
        ('Q-12', 'Package release', 'example-org/core-app', '17', 'done', NULL, datetime('now')),
        ('Q-13', 'Verify install', 'example-org/core-app', '17', 'done', NULL, datetime('now')),
        ('Q-14', 'Check links', 'example-org/core-app', '17', 'done', NULL, datetime('now')),
        ('Q-15', 'Publish notes', 'example-org/core-app', '17', 'done', NULL, datetime('now')),
        ('Q-16', 'Check offline startup', 'example-org/core-app', '18', 'verifying', NULL, datetime('now')),
        ('Q-17', 'Run accessibility checks', 'example-org/core-app', '18', 'queued', NULL, datetime('now')),
        ('Q-18', 'Prepare update notes', 'example-org/core-app', '18', 'queued', NULL, datetime('now'));
    `);
  } finally {
    db.close();
  }
}

async function launchBrowser() {
  const envPath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
  if (envPath) {
    return chromium.launch({ headless: true, executablePath: envPath });
  }
  try {
    return await chromium.launch({ headless: true });
  } catch (defaultErr) {
    const candidates = [
      process.platform === "win32" ? "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe" : null,
      process.platform === "win32" ? "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe" : null,
      process.platform === "darwin" ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" : null,
      process.platform === "linux" ? "/usr/bin/google-chrome" : null,
      process.platform === "linux" ? "/usr/bin/chromium" : null,
      process.platform === "linux" ? "/usr/bin/chromium-browser" : null,
    ].filter((p) => p && existsSync(p));
    for (const executablePath of candidates) {
      try {
        return await chromium.launch({ headless: true, executablePath });
      } catch {
        // try next local binary
      }
    }
    throw new Error(
      `No Chromium binary found for Playwright browser tests (${defaultErr.message}). `
      + "Run `npx --prefix skills/create-session-board-canvas playwright-core install chromium --only-shell` "
      + "or set PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH.",
    );
  }
}

async function startFixtureCanvas(t, saved = [], reports = [], { includeBuilds = false } = {}) {
  const home = makeTempDir(t);
  const coordDir = join(home, "session-state", "coord-root");
  const workerRelDir = join(home, "session-state", "worker-release");
  const workerUiDir = join(home, "session-state", "worker-ui");
  for (const dir of [coordDir, workerRelDir, workerUiDir]) {
    mkdirSync(dir, { recursive: true });
  }
  writeFileSync(join(coordDir, "workspace.yaml"), "id: coord-root\nrepository: example-org/core-app\nname: Sample Platform Project\n");
  writeFileSync(join(workerRelDir, "workspace.yaml"), "id: worker-release\nrepository: example-org/core-app\nname: Build 18 Release Prep\n");
  writeFileSync(join(workerUiDir, "workspace.yaml"), "id: worker-ui\nrepository: example-org/web-ui\nname: Browser Layout Ratchet\n");
  seedProjectDb(join(coordDir, "session.db"), includeBuilds);
  const savedDir = join(home, "session-state", "other-root", "extensions", "waiting-on-you");
  mkdirSync(savedDir, { recursive: true });
  writeFileSync(join(savedDir, "inbox.json"), JSON.stringify({ items: saved }));
  if (reports.length) {
    const boardDir = join(coordDir, "files", "session-progress");
    mkdirSync(boardDir, { recursive: true });
    writeFileSync(join(boardDir, "board.json"), JSON.stringify({ reports }));
    writeFileSync(join(savedDir, "inbox.json"), "{");
  }

  const messages = [];
  let answered = false;
  const fleetService = createFleetService({
    hostSessionId: "coord-root",
    askHostAgent: async (prompt) => { messages.push(prompt); return "sample-message-id"; },
    pollIntervalMs: 60_000,
    executeHostTool: async (name, args) => {
      if (name === "answer_session_input" || name === "send_session_message") {
        messages.push(args);
        answered = true;
        return { ok: true };
      }
      if (name === "list_repositories") {
        return [
          { id: "repo-core", github_repo: "example-org/core-app", default_branch: "main", in_this_project: true },
          { id: "repo-web", github_repo: "example-org/web-ui", default_branch: "main", in_this_project: true },
        ];
      }
      if (name === "list_sessions_and_chats") {
        return [
          { id: "coord-root", name: "Sample Platform Project", repo_full_name: "example-org/core-app" },
          { id: "worker-release", name: "Build 18 Release Prep", app_url: "gh://sessions/worker-release", repo_full_name: "example-org/core-app", branch: "release/build-18", coordinating_creator_session_id: "coord-root" },
          { id: "worker-ui", name: "Browser Layout Ratchet", repo_full_name: "example-org/web-ui", branch: "feat/layout-ratchet", coordinating_creator_session_id: "coord-root" },
          { id: "other-root", name: "Sample Docs" },
          { id: "docs", name: "Docs worker", coordinating_creator_session_id: "other-root" },
        ];
      }
      if (name === "get_sessions_status") {
        if (reports.length) return { resultType: "success", textResultForLlm: JSON.stringify({ sessions: [
          { project_session_id: "coord-root", activity: { status: "busy" } },
        ] }) };
        return [
          { id: "docs", activity: "waiting", awaiting_input: { request_id: "req-1", question: "Which guide?" } },
          answered ? { id: "worker-release", activity: "idle" } : {
            id: "worker-release",
            activity: "waiting",
            mode: "autopilot",
            coordinating_creator_session_id: "coord-root",
            awaiting_input: {
              request_id: "req-1",
              allow_freeform: true,
              prompt: "Approve Build 18 cutover window?",
              questions: [{ id: "q1", prompt: "Approve Build 18 cutover window?", choices: ["Approve now", "Hold for QA"] }],
            },
            pull_requests: [{ url: "https://github.com/example-org/core-app/pull/114", number: 114, state: "OPEN", ci_status: "passed" }],
          },
          {
            id: "worker-ui",
            activity: "busy",
            mode: "autopilot",
            coordinating_creator_session_id: "coord-root",
            pending_plan: { request_id: "plan-1", summary: "Add Playwright layout ratchet across desktop and narrow viewports." },
            pull_requests: [{ url: "https://github.com/example-org/web-ui/pull/42", number: 42, state: "OPEN", ci_status: "passed" }],
          },
        ];
      }
      if (name === "get_session_automation") {
        return {
          automations: [
            { automation_id: "auto-arch", name: "Architect sweep", interval: "daily", schedule_hour: 9, schedule_minute: 0, enabled: true },
            { automation_id: "auto-mgr", name: "Manager sweep", interval: "minutes", every_minutes: 30, enabled: true },
          ],
        };
      }
      if (name === "list_workflows") {
        return [{ id: "wf-nightly", name: "Nightly layout audit", project_id: "repo-web", interval: "daily", enabled: true }];
      }
      return [];
    },
    workerClient: {
      readSavedInbox: async (owners) => readSavedInbox(home, owners),
      scan: async (opts) => readLocalFleetSnapshot({ copilotHome: home, ...opts }),
      stop: async () => {},
      isRunning: () => false,
    },
    repoProbe: {
      probeMany: async (targets) => new Map(targets.map((target, idx) => [
        target.key,
        {
          available: true,
          branch: "main",
          dirtyCount: idx === 0 ? 0 : 1,
          ahead: idx === 0 ? 2 : 0,
          behind: 0,
          latestTag: idx === 0 ? "v2.8.1" : "v1.4.0",
          commitsSinceTag: idx === 0 ? 5 : 2,
          headSubject: "feat: harden layout checks",
        },
      ])),
      abort: () => {},
    },
    githubBuilds: createGithubBuildsClient({
      runGh: async (args) => {
        const hoursAgo = (h) => new Date(Date.now() - h * 3_600_000).toISOString();
        if (args[0] === "run") {
          return JSON.stringify([
            {
              databaseId: 901,
              workflowName: "CI",
              displayTitle: "feat: browser layout ratchet",
              status: "completed",
              conclusion: "success",
              headBranch: "main",
              headSha: "a".repeat(40),
              url: "https://github.com/example-org/core-app/actions/runs/901",
              createdAt: hoursAgo(4),
              updatedAt: hoursAgo(3),
            },
            {
              databaseId: 900,
              workflowName: "CI",
              displayTitle: "fix: retry logic",
              status: "completed",
              conclusion: "failure",
              headBranch: "main",
              headSha: "b".repeat(40),
              url: "https://github.com/example-org/core-app/actions/runs/900",
              createdAt: hoursAgo(18),
              updatedAt: hoursAgo(17),
            },
          ]);
        }
        return JSON.stringify([
          {
            tagName: "v2.8.1",
            name: "Build 16",
            isLatest: true,
            isDraft: false,
            isPrerelease: false,
            publishedAt: hoursAgo(96),
            url: "https://github.com/example-org/core-app/releases/tag/v2.8.1",
          },
        ]);
      },
    }),
  });
  t.after(() => fleetService.shutdown());

  const progressService = await createProgressService({
    sessionId: "coord-root",
    store: { load: async () => null, save: async () => {} },
    readSources: async () => ({
      plan: { exists: true, content: "# Plan\nShip Build 14 with verified layout ratchets." },
      rows: [
        { id: "task-1", title: "Audit overview layout", description: "Verify desktop and narrow viewports", status: "done" },
        { id: "task-2", title: "Verify release tracks", description: "Check Build 14 progress badges", status: "in_progress" },
        { id: "task-3", title: "Await QA sign-off", description: "Waiting on release blocker clearance", status: "blocked", ownerSessionId: "worker-release" },
        { id: "task-4", title: "Publish final PR", description: "Run CI and hand off for merge", status: "pending" },
        { id: "task-5", title: "Merge layout ratchet", description: "Checks green on head commit", status: "ready_to_merge" },
      ],
      dependencies: [{ todoId: "task-4", dependsOn: "task-3" }],
    }),
  });
  await progressService.refresh();
  await progressService.update(
    { action: "goal", goalId: "g-14", title: "Build 14 Release & Layout Ratchet", taskIds: ["task-1", "task-2", "task-3", "task-4", "task-5"] },
    { id: "primary", primary: true },
  );
  await progressService.update(
    { action: "report", updateId: "rep-1", taskId: "task-3", status: "blocked", message: "Waiting on Build 14 cutover approval", sequence: 1 },
    { id: "worker-release", primary: false },
  );

  const canvasConfig = createProgressCanvas(progressService, "coord-root", { fleetService });
  const runtime = attachCanvasLifecycle(createCanvasRuntime(canvasConfig), canvasConfig);
  t.after(() => runtime.shutdown());

  const panel = await runtime.openInstance({
    instanceId: "browser-ratchet-panel",
    input: { scope: "overview" },
    ctx: { sessionId: "coord-root", agentId: null },
  });
  return { panel, runtime, messages, complete(text) {
    const [tag] = messages.at(-1).message.match(/\[inbox:[a-f0-9]+\]/);
    writeFileSync(join(workerRelDir, "events.jsonl"), JSON.stringify({
      type: "assistant.message", timestamp: new Date().toISOString(), data: { content: `${tag}\n${text}` },
    }) + "\n");
  } };
}

test("compact owner decisions stay actionable despite an unrelated broken saved source", async (t) => {
  const decisions = ["Guide", "Theme"].map((title) => ({
    id: title, title, bullets: [`Pick a ${title.toLowerCase()}`], choices: [`Use ${title}`], detail: "Technical context ".repeat(20),
  }));
  const { panel, messages } = await startFixtureCanvas(t, [], [
    { id: "r1", actorId: "primary", goalId: null, at: "2026-01-01T12:00:00Z", requiresOperator: true,
      message: "Unrelated summary", decisions },
    { id: "r2", actorId: "helper", goalId: null, at: "2026-01-01T12:00:00Z", requiresOperator: true,
      message: "Approve the proposal? This is a plain report." },
  ]);
  const browser = await launchBrowser();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 360, height: 660 } });
  page.setDefaultTimeout(10000);
  await page.goto(panel.url, { waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: /^Inbox/ }).click();
  const card = page.locator(".decision-card").filter({ has: page.getByRole("heading", { name: "Guide", exact: true }) });
  await card.getByText("Pick a guide").waitFor();
  assert.equal(await page.locator(".decision-card").count(), 3);
  assert.equal(await page.getByRole("button", { name: /Approve/ }).count(), 0);
  assert.doesNotMatch(await card.innerText(), /Technical context|Unrelated summary|Unavailable/);
  await card.getByRole("button", { name: "Check status" }).click();
  await card.locator(".inbox-feedback").waitFor();
  assert.equal(await card.locator(".inbox-feedback").innerText(), "Input requested");
  assert.deepEqual((await auditLayout(page, "compact-decisions")).issues, []);
  await card.getByRole("button", { name: "Use Guide" }).evaluate((button) => { button.click(); button.click(); });
  await page.getByRole("button", { name: "With Copilot (1)" }).waitFor();
  assert.equal(messages.length, 1);
  assert.match(messages[0], /Pick a guide[\s\S]*Use Guide$/);
  assert.doesNotMatch(messages[0], /Theme|Unrelated summary/);
  assert.equal(await page.getByRole("button", { name: "Use Theme" }).count(), 1);
});

test("saved follow-up is visible without a live prompt and submits the preset to its owner", async (t) => {
  const { panel, messages } = await startFixtureCanvas(t, [{
    id: "guide", version: "v-next", title: "Guide format", detail: "Select a format.",
    status: "Waiting", at: "2026-01-01T12:00:00Z", answer: "Old answer",
    choices: ["Use compact format"], steps: ["Review the options"],
    messages: [{ by: "Copilot", body: "New follow-up", at: "2026-01-01T12:05:00Z" }],
  }]);
  const browser = await launchBrowser();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 375, height: 812 } });
  page.setDefaultTimeout(10000);
  await page.goto(panel.url, { waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: /^Inbox/ }).click();
  await page.getByLabel("Filter by project").selectOption("other-root");
  const card = page.locator(".inbox-card").filter({ hasText: "Guide format" });
  await card.locator(".inbox-prompt span").filter({ hasText: "New follow-up" }).waitFor();
  assert.doesNotMatch(await card.innerText(), /Old answer/);
  assert.equal(await card.locator("ul li").first().innerText(), "Review the options");
  assert.deepEqual((await auditLayout(page, "saved-inbox")).issues, []);
  await card.getByRole("button", { name: "Use compact format" }).click();
  await page.getByRole("button", { name: "With Copilot (1)" }).click();
  await card.locator(".inbox-prompt span").filter({ hasText: "Use compact format" }).waitFor();
  assert.equal(await card.locator(".inbox-prompt span").innerText(), "Use compact format");
  assert.equal(messages.length, 1);
  assert.equal(messages[0].session_id, "other-root");
});

test("Inbox filters by coordinator, keeps replies and verifies the latest result", async (t) => {
  const { panel, messages, complete } = await startFixtureCanvas(t);
  const browser = await launchBrowser();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 480, height: 860 } });
  page.setDefaultTimeout(5000);
  await page.goto(panel.url, { waitUntil: "domcontentloaded" });
  const click = (name) => page.getByRole("button", { name }).click();
  await click(/^Inbox/);
  const filter = page.getByLabel("Filter by project");
  await filter.selectOption("other-root");
  assert.equal(await page.locator(".inbox-prompt").innerText(), "Which guide?");
  await filter.selectOption("coord-root");
  await page.getByLabel("Answer", { exact: true }).fill("Check the build.");
  assert.equal(messages.length, 0);
  await page.getByRole("button", { name: "Approve now" }).evaluate((button) => {
    button.click();
    button.click();
  });
  await click("With Copilot (1)");
  assert.deepEqual(messages, [{ project_session_id: "worker-release", request_id: "req-1", answer: "Approve now" }]);
  const reply = page.getByLabel("Reply to owner");
  assert.equal(await reply.inputValue(), "Check the build.");
  await reply.press("Control+Enter");
  await page.locator(".inbox-prompt span").filter({ hasText: "Check the build." }).waitFor();
  assert.equal(messages[1].session_id, "worker-release");
  complete("Build checked.");
  await click("Refresh all");
  await click("To verify (1)");
  await page.locator(".inbox-prompt span").filter({ hasText: "Build checked." }).waitFor();
  await click("Verification failed");
  await click("Waiting on you (2)");
  await reply.fill("Check again.");
  await click(/^Send$/);
  await click("With Copilot (1)");
  complete("Confirmed again.");
  await click("Check status");
  await click("To verify (1)");
  await page.locator(".inbox-prompt span").filter({ hasText: "Confirmed again." }).waitFor();
  await click("Verify & clear");
  await page.getByText("No items in To verify.").waitFor();
  assert.equal(await page.locator(".inbox-card").count(), 0);
});

async function auditLayout(page, label) {
  return page.evaluate((viewLabel) => {
    const issues = [];
    const vw = window.innerWidth;
    const docScrollW = document.documentElement.scrollWidth;
    if (docScrollW > vw + 1) {
      issues.push(`${viewLabel}: document horizontal overflow (scrollWidth=${docScrollW} > innerWidth=${vw})`);
    }

    const isVisible = (el) => {
      if (!el || !(el instanceof HTMLElement)) return false;
      const style = getComputedStyle(el);
      if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) return false;
      const r = el.getBoundingClientRect();
      return r.width > 0.5 && r.height > 0.5;
    };

    const describe = (el) => {
      const tag = el.tagName.toLowerCase();
      const cls = typeof el.className === "string" && el.className.trim()
        ? `.${el.className.trim().split(/\s+/).slice(0, 2).join(".")}`
        : "";
      const txt = (el.textContent || "").trim().replace(/\s+/g, " ").slice(0, 32);
      return `${tag}${cls}${txt ? `("${txt}")` : ""}`;
    };

    const overlaps = (a, b, tol = 1.5) => (
      a.left < b.right - tol
      && a.right > b.left + tol
      && a.top < b.bottom - tol
      && a.bottom > b.top + tol
    );

    const checkSiblingsNoOverlap = (container, selector, groupName) => {
      if (!container || !isVisible(container)) return;
      const items = [...container.querySelectorAll(selector)].filter((el) => el.parentElement === container && isVisible(el));
      for (let i = 0; i < items.length; i += 1) {
        const ri = items[i].getBoundingClientRect();
        for (let j = i + 1; j < items.length; j += 1) {
          const rj = items[j].getBoundingClientRect();
          if (overlaps(ri, rj)) {
            issues.push(
              `${viewLabel}: overlap in ${groupName} between ${describe(items[i])} and ${describe(items[j])}`,
            );
          }
        }
      }
    };

    // 1. Header regions and scope tabs must not overlap
    const header = document.querySelector(".page-header");
    if (header) {
      checkSiblingsNoOverlap(header, ":scope > *", "page-header");
      const headerRect = header.getBoundingClientRect();
      if (headerRect.right > vw + 1) {
        issues.push(`${viewLabel}: .page-header extends past viewport (${Math.round(headerRect.right)} > ${vw})`);
      }
    }
    const scopeNav = document.querySelector(".scope-nav");
    if (scopeNav) {
      checkSiblingsNoOverlap(scopeNav, ".scope-tab", "scope-nav");
    }

    // 2. Grid and list sibling containers must not have overlapping cards or controls
    const siblingContainers = [
      [".ov-kpi-grid", ":scope > *", "ov-kpi-grid"],
      [".ov-summary", ":scope > *", "release-summary"],
      [".ov-summary-item", ":scope > *", "release-task"],
      [".ov-main-grid", ":scope > *", "ov-main-grid"],
      [".ov-release-tracks", ".ov-release-track", "ov-release-tracks"],
      [".ov-section-head", ":scope > *", "ov-section-head"],
      [".ov-segmented", "button", "ov-segmented"],
      [".ov-pipeline-legend", ":scope > *", "ov-pipeline-legend"],
      [".ov-repo-grid", ":scope > *", "ov-repo-grid"],
      [".ov-cadence-list", ":scope > *", "ov-cadence-list"],
      [".ov-settings-grid", ":scope > *", "ov-settings-grid"],
      [".ov-worker-chips", "button", "ov-worker-chips"],
      [".ov-chip-row", ":scope > *", "ov-chip-row"],
      [".header-actions", "button, a", "header-actions"],
      [".goal-controls", ":scope > *", "goal-controls"],
      [".board-filters", ":scope > *", "board-filters"],
      [".kanban", ".kanban-column", "kanban"],
      [".blocker-list", ":scope > *", "blocker-list"],
      [".inbox-stack", ":scope > *", "inbox-stack"],
      [".session-table", ":scope > *", "session-table"],
      [".drilldown-grid", ":scope > *", "drilldown-grid"],
    ];
    for (const [containerSel, childSel, name] of siblingContainers) {
      for (const container of document.querySelectorAll(containerSel)) {
        checkSiblingsNoOverlap(container, childSel, name);
      }
    }

    const hasHorizontalScrollAncestor = (el) => {
      let parent = el.parentElement;
      while (parent && parent !== document.documentElement) {
        const ps = getComputedStyle(parent);
        if ((ps.overflowX === "auto" || ps.overflowX === "scroll") && parent.scrollWidth > parent.clientWidth + 1) {
          return true;
        }
        parent = parent.parentElement;
      }
      return false;
    };

    // 3. Visible interactive controls must stay within viewport and avoid unintentional clipping
    const controls = [...document.querySelectorAll("button, a[href], summary, input, select, textarea")].filter(isVisible);
    for (const ctrl of controls) {
      const r = ctrl.getBoundingClientRect();
      if (!hasHorizontalScrollAncestor(ctrl) && (r.left < -1 || r.right > vw + 1)) {
        issues.push(`${viewLabel}: control outside viewport ${describe(ctrl)} (left=${Math.round(r.left)}, right=${Math.round(r.right)}, vw=${vw})`);
      }

      let parent = ctrl.parentElement;
      while (parent && parent !== document.documentElement) {
        const ps = getComputedStyle(parent);
        const clipsX = ps.overflowX === "hidden" || ps.overflowX === "clip";
        const clipsY = ps.overflowY === "hidden" || ps.overflowY === "clip";
        if (clipsX || clipsY) {
          const pr = parent.getBoundingClientRect();
          if (clipsX && (r.left < pr.left - 2 || r.right > pr.right + 2)) {
            issues.push(`${viewLabel}: control horizontally clipped by ${describe(parent)} -> ${describe(ctrl)}`);
            break;
          }
          if (clipsY && (r.top < pr.top - 2 || r.bottom > pr.bottom + 2)) {
            issues.push(`${viewLabel}: control vertically clipped by ${describe(parent)} -> ${describe(ctrl)}`);
            break;
          }
        }
        parent = parent.parentElement;
      }

      if (ctrl.tagName === "BUTTON" && !ctrl.classList.contains("ck-btn-icon")) {
        const cs = getComputedStyle(ctrl);
        const allowsEllipsis = cs.textOverflow === "ellipsis" || ctrl.classList.contains("ov-worker-chip");
        if (!allowsEllipsis && ctrl.scrollWidth > ctrl.clientWidth + 2) {
          issues.push(`${viewLabel}: button text clipped ${describe(ctrl)} (scrollWidth=${ctrl.scrollWidth} > clientWidth=${ctrl.clientWidth})`);
        }
      }
    }

    // 4. Representative headings and content labels must not clip silently without ellipsis
    const textTargets = [
      ...document.querySelectorAll(
        "h1, h2, h3, .ov-item-title, .ov-repo-name, .ov-cadence-title, .ov-setting-cell dt, .ov-setting-cell dd, .ov-release-version, .task-title",
      ),
    ].filter(isVisible);
    for (const el of textTargets) {
      const cs = getComputedStyle(el);
      const allowsEllipsis = cs.textOverflow === "ellipsis";
      if (!allowsEllipsis && (cs.overflowX === "hidden" || cs.overflowX === "clip") && el.scrollWidth > el.clientWidth + 2) {
        issues.push(`${viewLabel}: text clipped horizontally ${describe(el)} (scrollWidth=${el.scrollWidth} > clientWidth=${el.clientWidth})`);
      }
      if ((cs.overflowY === "hidden" || cs.overflowY === "clip") && el.scrollHeight > el.clientHeight + 2) {
        issues.push(`${viewLabel}: text clipped vertically ${describe(el)} (scrollHeight=${el.scrollHeight} > clientHeight=${el.clientHeight})`);
      }
      const r = el.getBoundingClientRect();
      if (!hasHorizontalScrollAncestor(el) && (r.left < -1 || r.right > vw + 1)) {
        issues.push(`${viewLabel}: text outside viewport ${describe(el)} (left=${Math.round(r.left)}, right=${Math.round(r.right)}, vw=${vw})`);
      }
      let parent = el.parentElement;
      while (parent && parent !== document.documentElement) {
        const ps = getComputedStyle(parent);
        const clipsX = ps.overflowX === "hidden" || ps.overflowX === "clip";
        const clipsY = ps.overflowY === "hidden" || ps.overflowY === "clip";
        if (clipsX || clipsY) {
          const pr = parent.getBoundingClientRect();
          if (!allowsEllipsis && clipsX && (r.left < pr.left - 2 || r.right > pr.right + 2)) {
            issues.push(`${viewLabel}: text horizontally clipped by ${describe(parent)} -> ${describe(el)}`);
            break;
          }
          if (clipsY && (r.top < pr.top - 2 || r.bottom > pr.bottom + 2)) {
            issues.push(`${viewLabel}: text vertically clipped by ${describe(parent)} -> ${describe(el)}`);
            break;
          }
        }
        parent = parent.parentElement;
      }
    }

    return {
      issues,
      controlCount: controls.length,
      headingText: document.querySelector(".page-header h1")?.textContent?.trim() || "",
    };
  }, label);
}

test("Session Board Canvas renders all scopes cleanly across desktop and narrow viewports without overlap, clipping, overflow, or runtime errors", async (t) => {
  const { panel } = await startFixtureCanvas(t, [], [], { includeBuilds: true });
  const browser = await launchBrowser();
  t.after(() => browser.close());

  const context = await browser.newContext({ viewport: { width: VIEWPORTS[0].width, height: VIEWPORTS[0].height } });
  t.after(() => context.close());

  const page = await context.newPage();
  const pageErrors = [];
  const consoleErrors = [];
  const failedRequests = [];

  page.on("pageerror", (err) => pageErrors.push(err.message || String(err)));
  page.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(msg.text());
  });
  page.on("response", (res) => {
    if (res.status() >= 400) failedRequests.push(`${res.status()} ${res.url()}`);
  });
  page.on("requestfailed", (req) => {
    const reason = req.failure()?.errorText || "failed";
    if (!req.url().includes("/events") || !/ERR_ABORTED/i.test(reason)) {
      failedRequests.push(`${reason} ${req.url()}`);
    }
  });

  await page.goto(panel.url, { waitUntil: "domcontentloaded" });
  await page.waitForSelector(".page-header h1", { timeout: 10_000 });
  await page.waitForSelector(".scope-nav .scope-tab", { timeout: 10_000 });

  const syncBtn = page.getByRole("button", { name: "Sync GitHub", exact: true });
  await syncBtn.waitFor({ state: "visible", timeout: 10_000 });
  await syncBtn.click();
  await page.waitForFunction(
    () => !document.querySelector('button[aria-busy="true"]'),
    { timeout: 10_000 },
  );
  await page.waitForSelector(".ov-run-bars", { timeout: 10_000 });

  for (const vp of VIEWPORTS) {
    await page.setViewportSize({ width: vp.width, height: vp.height });

    for (let tabIndex = 0; tabIndex < SCOPES.length; tabIndex += 1) {
      const { id: scope, requiredSelector } = SCOPES[tabIndex];
      const tab = page.locator(".scope-nav .scope-tab").nth(tabIndex);
      await tab.click();
      await page.waitForFunction(
        (idx) => document.querySelectorAll(".scope-nav .scope-tab")[idx]?.getAttribute("aria-pressed") === "true",
        tabIndex,
        { timeout: 10_000 },
      );
      await page.waitForSelector(requiredSelector, { timeout: 10_000 });
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));

      if (scope === "session") {
        for (const section of [".task-meta", ".blocker-owner", ".dependency-context"]) {
          const link = page.locator(section).getByRole("link", { name: "Open session for Await QA sign-off" });
          assert.equal(await link.getAttribute("href", { timeout: 3000 }), "gh://sessions/worker-release");
        }
      }
      if (scope === "overview") {
        const summary = page.getByRole("region", { name: "Release progress" });
        assert.match(await summary.innerText(), /Checking the installer.*Waiting for signing access.*Sign the installer.*Build 19.*Build 20.*Build 21/s);
        assert.doesNotMatch(await summary.innerText(), /Unscoped idea|Testing stores ETA/);
        const third = await summary.getByText("Build 21", { exact: true }).boundingBox();
        assert.ok(third.y + third.height <= vp.height, "third upcoming build above fold");
        const planned = summary.locator(".ov-order-entry").filter({ hasText: "Build 20" });
        assert.match(await planned.locator("summary").innerText(), /Planned/);
        await planned.locator("summary").click();
        assert.match(await planned.innerText(), /Waiting for a test device.*Blocked.*Prepare upgrade notes.*Queued/s);
        await planned.locator("summary").click();
        assert.equal(await summary.locator(".ov-task-details > summary").innerText(), "Build details (6 tasks)");
        await summary.locator(".ov-task-details > summary").click();
        await page.locator(".ov-release-queue-summary > summary").first().click();
        for (const section of [".ov-current", ".ov-release-queue-summary", ".ov-table"]) {
          const link = page.locator(section).getByRole("link", { name: "Open session for Package Build 18 candidate" });
          assert.equal(await link.getAttribute("href", { timeout: 3000 }), "gh://sessions/worker-release");
          assert.equal(await page.locator(section).getByRole("link", { name: "Open session for Verify the installer" }).count(), 0);
        }
        const checkOrder = async (builds) => {
          const labels = builds.map((n) => typeof n === "number" ? `Build ${n}` : n);
          assert.deepEqual(await summary.locator(".ov-summary-row strong").evaluateAll((nodes) =>
            nodes.map((node) => node.firstChild.textContent.trim())), labels);
          assert.deepEqual(await page.locator(".ov-release-track-title h3").allTextContents(),
            ["Build 18", ...labels.slice(0, 3), "Build 99", ...labels.slice(3)]);
        };
        await checkOrder([19, 20, 21, "Summer", 17, 16]);
        const current = await summary.locator(".ov-current").innerText();
        assert.match(current, /Current · Build 18.*1 Ready to merge.*1 Verifying.*2 Queued.*Testing stores ETA.*0\/6 tasks complete · 6 remaining/s);
        assert.match(current, /Signing access and store review.*Uncertainty: Medium.*As of.*Expires/s);
        assert.doesNotMatch(current, /Delivered|Integrated|Shipped/);
        await summary.locator(".ov-order-entry").filter({ hasText: "Build 17" }).locator("summary").click();
        assert.match(await summary.innerText(), /Build 19.*Planned.*History.*Build 17.*Tasks done.*6\/6 done · 1 deferred.*Build 16.*Shipped/s);
        assert.doesNotMatch(await summary.innerText(), /Status unknown|6\/7|web-ui/);
        const items = await summary.locator(".ov-current .ov-summary-item").allTextContents();
        assert.equal(items.length, 6);
        assert.match(items[0].trim(), /^Verify the installer.*Waiting for signing access.*Q-05.*Blocked/s);
        assert.match(items[1].trim(), /^Stabilize auth token refresh.*Local commit e5f6a7b8.*Ready to merge/s);
        assert.match(items[2].trim(), /^Package Build 18 candidate.*Owner: Build 18 Release Prep.*Q-01.*Needs input/s);
        assert.doesNotMatch(items.join(" "), /Q-06/);
        assert.ok((await summary.locator(".ov-current").boundingBox()).y < (await summary.locator(".ov-summary-row").first().boundingBox()).y);
        assert.match(await page.locator(".ov-release-track").first().innerText(), /Verify the installer.*Waiting for signing access/s);
        await page.clock.setFixedTime(new Date(Date.now() + 90 * 60_000));
        await summary.getByRole("button", { name: "Hide completed (2)" }).click();
        assert.equal(await summary.locator(".ov-estimate").innerText(), "Tester ETA unavailable");
        await page.clock.setFixedTime(new Date());
        await checkOrder([19, 20, 21, "Summer"]);
        await summary.getByRole("button", { name: "View deferred (1)" }).click();
        await page.waitForSelector("#ov-queue-heading:focus");
        assert.deepEqual(await page.locator(".ov-table .ov-item-title").allTextContents(), ["Refresh translations"]);
        assert.match(await page.locator(".ov-table tbody").innerText(), /Awaiting final copy.*Deferred/s);
        await checkOrder([19, 20, 21, "Summer"]);
        await summary.getByRole("button", { name: "Show completed (2)" }).click();
        await checkOrder([19, 20, 21, "Summer", 17, 16]);
        const filters = page.getByRole("group", { name: "Filter queue items" });
        for (const [label, title] of [["Planned", "Update release notes"], ["Deferred", "Refresh translations"]]) {
          await filters.getByRole("button", { name: `${label} (1)` }).click();
          assert.deepEqual(await page.locator(".ov-table .ov-item-title").allTextContents(), [title]);
        }
        await filters.getByRole("button", { name: /^All/ }).click();
        const overviewStats = await page.evaluate(() => ({
          kpis: document.querySelectorAll(".ov-kpi-grid > *").length,
          releases: document.querySelectorAll(".ov-release-track").length,
          queueRows: document.querySelectorAll(".ov-table tbody tr").length,
          repos: document.querySelectorAll(".ov-repo-card").length,
          buildStrips: document.querySelectorAll(".ov-run-bars").length,
          velocitySvg: document.querySelectorAll(".ov-vel-svg").length,
          cadences: document.querySelectorAll(".ov-cadence-row").length,
          settings: document.querySelectorAll(".ov-setting-cell").length,
          errorNotices: document.querySelectorAll(".ck-callout.ck-error, .error-notice").length,
        }));
        assert.ok(overviewStats.kpis >= 4, `${vp.name}/overview: expected >=4 KPI cards, got ${overviewStats.kpis}`);
        assert.ok(overviewStats.releases >= 1, `${vp.name}/overview: expected populated release tracks`);
        assert.ok(overviewStats.queueRows >= 4, `${vp.name}/overview: expected >=4 queue rows, got ${overviewStats.queueRows}`);
        assert.ok(overviewStats.repos >= 2, `${vp.name}/overview: expected >=2 repo cards, got ${overviewStats.repos}`);
        assert.ok(overviewStats.buildStrips >= 1, `${vp.name}/overview: expected populated GitHub build strips`);
        assert.equal(overviewStats.velocitySvg, 1, `${vp.name}/overview: expected velocity SVG chart`);
        assert.ok(overviewStats.cadences >= 1, `${vp.name}/overview: expected populated cadences`);
        assert.ok(overviewStats.settings >= 4, `${vp.name}/overview: expected populated settings`);
        assert.equal(overviewStats.errorNotices, 0, `${vp.name}/overview: unexpected error notice`);
      }

      const result = await auditLayout(page, `${vp.name}/${scope}`);
      assert.ok(result.headingText.length > 0, `${vp.name}/${scope}: expected visible heading`);
      assert.ok(result.controlCount > 0, `${vp.name}/${scope}: expected visible interactive controls`);
      assert.deepEqual(result.issues, [], `Layout defects in ${vp.name}/${scope}:\n${result.issues.join("\n")}`);

      if (scope === "overview") {
        const chip = page.locator(".ov-worker-chip").first();
        assert.ok((await chip.count()) > 0, `${vp.name}/overview: expected worker chip to inspect`);
        await chip.click();
        await page.waitForSelector(".drilldown-panel", { timeout: 5_000 });
        await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        const drillResult = await auditLayout(page, `${vp.name}/overview-drilldown`);
        assert.deepEqual(drillResult.issues, [], `Layout defects in ${vp.name}/overview-drilldown:\n${drillResult.issues.join("\n")}`);
        await page.getByRole("button", { name: "Close session inspector" }).click();
        await page.waitForSelector(".drilldown-panel", { state: "detached", timeout: 5_000 });
      }
    }
  }

  // Negative control: verify auditLayout catches overflow, sibling overlap, clipped button text, and clipped content text
  await page.setViewportSize({ width: 480, height: 860 });
  await page.locator(".scope-nav .scope-tab").nth(0).click();
  await page.waitForSelector(".ov-kpi-grid", { timeout: 10_000 });
  const negativeState = await page.evaluate(() => {
    const marker = document.createElement("div");
    marker.id = "ratchet-negative-control";
    marker.style.cssText = "width: 900px; height: 10px;";
    document.body.appendChild(marker);

    const nav = document.querySelector(".scope-nav");
    const tabs = nav ? [...nav.querySelectorAll(".scope-tab")] : [];
    const origMargin = tabs[1] ? tabs[1].style.marginLeft : "";
    if (tabs[1]) tabs[1].style.marginLeft = "-30px";

    const seg = document.querySelector(".ov-segmented");
    const segBtns = seg ? [...seg.querySelectorAll("button")] : [];
    const origSegMargin = segBtns[1] ? segBtns[1].style.marginLeft : "";
    if (segBtns[1]) segBtns[1].style.marginLeft = "-30px";

    const btn = document.createElement("button");
    btn.id = "ratchet-clipped-btn";
    btn.type = "button";
    btn.textContent = "This button label is intentionally wider than its box";
    btn.style.cssText = "width: 40px; white-space: nowrap; overflow: hidden;";
    document.body.appendChild(btn);

    const title = document.querySelector(".ov-item-title");
    const origTitleStyle = title ? title.getAttribute("style") || "" : "";
    if (title) {
      title.style.cssText = "width: 24px; white-space: nowrap; overflow: hidden; text-overflow: clip;";
    }

    const clipHost = document.createElement("div");
    clipHost.id = "ratchet-ancestor-clip";
    clipHost.style.cssText = "width: 40px; overflow: hidden;";
    const clippedHeading = document.createElement("h3");
    clippedHeading.textContent = "Heading intentionally clipped by narrow ancestor";
    clippedHeading.style.cssText = "width: 200px; white-space: nowrap;";
    clipHost.appendChild(clippedHeading);
    document.body.appendChild(clipHost);

    return { origMargin, origSegMargin, origTitleStyle };
  });
  const syntheticAudit = await auditLayout(page, "negative-control");
  assert.ok(
    syntheticAudit.issues.some((msg) => msg.includes("document horizontal overflow")),
    `Expected overflow detection, got: ${syntheticAudit.issues.join(" | ")}`,
  );
  assert.ok(
    syntheticAudit.issues.some((msg) => msg.includes("overlap in scope-nav")),
    `Expected scope-nav overlap detection, got: ${syntheticAudit.issues.join(" | ")}`,
  );
  assert.ok(
    syntheticAudit.issues.some((msg) => msg.includes("overlap in ov-segmented")),
    `Expected ov-segmented overlap detection, got: ${syntheticAudit.issues.join(" | ")}`,
  );
  assert.ok(
    syntheticAudit.issues.some((msg) => msg.includes("button text clipped")),
    `Expected clipped button detection, got: ${syntheticAudit.issues.join(" | ")}`,
  );
  assert.ok(
    syntheticAudit.issues.some((msg) => msg.includes("text clipped horizontally")),
    `Expected clipped text detection, got: ${syntheticAudit.issues.join(" | ")}`,
  );
  assert.ok(
    syntheticAudit.issues.some((msg) => msg.includes("text horizontally clipped by")),
    `Expected ancestor-clipped text detection, got: ${syntheticAudit.issues.join(" | ")}`,
  );
  await page.evaluate(({ origMargin, origSegMargin, origTitleStyle }) => {
    document.getElementById("ratchet-negative-control")?.remove();
    document.getElementById("ratchet-clipped-btn")?.remove();
    document.getElementById("ratchet-ancestor-clip")?.remove();
    const tabs = [...document.querySelectorAll(".scope-nav .scope-tab")];
    if (tabs[1]) tabs[1].style.marginLeft = origMargin;
    const segBtns = [...document.querySelectorAll(".ov-segmented button")];
    if (segBtns[1]) segBtns[1].style.marginLeft = origSegMargin;
    const title = document.querySelector(".ov-item-title");
    if (title) title.setAttribute("style", origTitleStyle);
  }, negativeState);

  assert.deepEqual(pageErrors, [], `Uncaught page errors: ${pageErrors.join("; ")}`);
  assert.deepEqual(consoleErrors, [], `Console errors: ${consoleErrors.join("; ")}`);
  assert.deepEqual(failedRequests, [], `Failed HTTP requests: ${failedRequests.join("; ")}`);
});

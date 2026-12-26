import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { createCanvasRuntime } from "../runtime/canvas-kit/server.mjs";
import { attachCanvasLifecycle, createProgressCanvas } from "../runtime/canvas.mjs";
import { createLocalFleetCache, readLocalFleetSnapshot } from "../runtime/fleet-local-reader.mjs";
import { createFleetService } from "../runtime/fleet-service.mjs";
import { classifyRunOutcome, createGithubBuildsClient } from "../runtime/github-builds.mjs";
import {
  buildProjectOverview,
  buildReleaseTracks as reExportedBuildReleaseTracks,
  extractReleaseIdentity,
  resolveScopedRepoTargets,
} from "../runtime/project-overview.mjs";
import {
  buildReleaseTracks,
  extractReleaseIdentity as directExtractReleaseIdentity,
} from "../runtime/release-tracks.mjs";
import {
  readProjectConfigFromDb,
  readProjectOwnerDb,
  readProjectQueueDetailsFromDb,
} from "../runtime/project-source.mjs";
import { createProgressService } from "../runtime/progress.mjs";
import { createRepoProbe, parsePorcelainV2Branch } from "../runtime/repo-probe.mjs";

function makeTempDir(t, prefix = "copilot-overview-") {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), prefix)));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function seedProjectDb(dbPath, { config = [], queue = [], legacyWideConfig = null } = {}) {
  const db = new DatabaseSync(dbPath);
  try {
    db.exec("PRAGMA journal_mode = WAL;");
    if (legacyWideConfig) {
      const cols = Object.keys(legacyWideConfig);
      db.exec(`CREATE TABLE project_config (${cols.map((c) => `${c} TEXT`).join(", ")});`);
      db.prepare(`INSERT INTO project_config (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`).run(
        ...cols.map((c) => legacyWideConfig[c]),
      );
    } else if (config.length > 0) {
      db.exec(`
        CREATE TABLE project_config (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
      `);
      const ins = db.prepare("INSERT INTO project_config (key, value, updated_at) VALUES (?, ?, ?)");
      for (const row of config) {
        ins.run(row.key, row.value, row.updated_at || "2026-12-16T08:00:00Z");
      }
    }
    if (queue.length > 0) {
      db.exec(`
        CREATE TABLE project_queue (
          id TEXT PRIMARY KEY,
          title TEXT NOT NULL,
          description TEXT DEFAULT '',
          kind TEXT DEFAULT 'feature',
          priority TEXT DEFAULT 'P1',
          target_repo TEXT DEFAULT '',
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
      const ins = db.prepare(`
        INSERT INTO project_queue (
          id, title, description, kind, priority, target_repo, predicted_surfaces,
          ratchet, status, depends_on, owner_session_id, local_commit, issue_ref, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const q of queue) {
        ins.run(
          q.id,
          q.title,
          q.description ?? "",
          q.kind ?? "feature",
          q.priority ?? "P1",
          q.target_repo ?? "",
          JSON.stringify(q.predicted_surfaces ?? []),
          q.ratchet ? 1 : 0,
          q.status ?? "queued",
          JSON.stringify(q.depends_on ?? []),
          q.owner_session_id ?? "",
          q.local_commit ?? "",
          q.issue_ref ?? "",
          q.updated_at ?? "2026-12-16T08:30:00Z",
        );
      }
    }
  } finally {
    db.close();
  }
}

test("project-source allowlists safe project_config keys, omits unknown/secret keys, and strips local paths from public settings", (t) => {
  const dir = makeTempDir(t);
  const dbPath = join(dir, "session.db");
  seedProjectDb(dbPath, {
    config: [
      { key: "delivery_mode", value: "pr" },
      { key: "merge_policy", value: "ask" },
      { key: "local_push_policy", value: "auto-push" },
      { key: "release_freeze", value: "auto" },
      { key: "release_orchestration", value: "auto" },
      { key: "active_release_scope", value: "Build 12 (example-org/core-app)" },
      { key: "issue_tracking", value: "auto" },
      { key: "pr_copilot_review", value: "auto" },
      { key: "pr_reviewers_json", value: JSON.stringify(["octocat", "example-org/core"]) },
      { key: "worker_mode", value: "autopilot" },
      { key: "worker_agent", value: "sample-team:dev" },
      { key: "max_parallel_workers", value: "4" },
      { key: "model_routing_json", value: JSON.stringify({ worker: { model: "gpt-sample", reasoning_effort: "high", context_tier: "default", secret: "drop-me" } }) },
      { key: "issue_tracking_repos_json", value: JSON.stringify({ "example-org/core-app": "auto", "bad repo": "on" }) },
      { key: "accepted_unverified_ui_platforms_json", value: JSON.stringify(["ios"]) },
      { key: "repos_json", value: JSON.stringify([{ repo: "example-org/core-app", local_path: "/sample/work/core-app", default_branch: "main", project_id: "proj-1" }]) },
      { key: "custom_api_token", value: "super-secret-token-value" },
      { key: "code_root", value: "/sample/work" },
    ],
    queue: [
      {
        id: "Q-01",
        title: "Stabilize auth retry",
        kind: "bug",
        priority: "P0",
        target_repo: "example-org/core-app",
        predicted_surfaces: ["src/auth.mjs"],
        ratchet: true,
        status: "in_progress",
        depends_on: [],
        owner_session_id: "worker-1",
        local_commit: "a1b2c3d4",
        issue_ref: "example-org/core-app#42",
      },
      {
        id: "Q-02",
        title: "Build overview canvas",
        kind: "feature",
        priority: "P1",
        target_repo: "example-org/core-app",
        status: "ready_to_merge",
        depends_on: ["Q-01"],
        owner_session_id: "worker-2",
        issue_ref: "example-org/core-app#43",
      },
      {
        id: "Q-03",
        title: "Superseded prototype",
        status: "cancelled",
      },
      {
        id: "Q-04",
        title: "Weird status entry",
        status: "mystical",
        owner_session_id: "../bad-id",
        local_commit: "not a valid commit!",
      },
    ],
  });

  const result = readProjectOwnerDb(dbPath);
  assert.equal(result.ok, true);
  assert.equal(result.config.hasTable, true);
  assert.equal(result.config.omittedKeyCount, 2); // custom_api_token + code_root
  assert.equal(result.config.settings.deliveryMode, "pr");
  assert.equal(result.config.settings.releaseOrchestration, "auto");
  assert.equal(result.config.settings.activeReleaseScope, "Build 12 (example-org/core-app)");
  assert.equal(result.config.settings.maxParallelWorkers, "4");
  assert.deepEqual(result.config.settings.prReviewers, ["octocat", "example-org/core"]);
  assert.deepEqual(result.config.settings.issueTrackingRepos, { "example-org/core-app": "auto" });
  assert.deepEqual(result.config.settings.modelRouting, {
    worker: { model: "gpt-sample", reasoningEffort: "high", contextTier: "default" },
  });
  // Verify zero secrets or workstation paths leaked into SSE-safe settings object
  const serializedSettings = JSON.stringify(result.config.settings);
  assert.equal(serializedSettings.includes("super-secret-token-value"), false);
  assert.equal(serializedSettings.includes("/sample/work"), false);
  assert.equal(serializedSettings.includes("drop-me"), false);
  // Internal configuredRepos retains localPath for server-side git probing only
  assert.equal(result.config.configuredRepos[0].localPath, "/sample/work/core-app");
  assert.equal(result.config.settings.repos[0].hasLocalPath, true);

  // Structured queue preserves all statuses including cancelled & unknown, sanitizes unsafe fields
  assert.equal(result.queue.hasTable, true);
  assert.equal(result.queue.items.length, 4);
  const q1 = result.queue.items.find((i) => i.id === "Q-01");
  assert.equal(q1.ratchet, true);
  assert.equal(q1.issueUrl, "https://github.com/example-org/core-app/issues/42");
  assert.equal(q1.issueDeepLink, "ghapp://github.com/example-org/core-app/issues/42");
  assert.equal(q1.ownerSessionId, "worker-1");
  assert.equal(result.queue.items.find((i) => i.id === "Q-03").status, "cancelled");
  const q4 = result.queue.items.find((i) => i.id === "Q-04");
  assert.equal(q4.status, "unknown");
  assert.equal(q4.ownerSessionId, null);
  assert.equal(q4.localCommit, null);
});

test("the configured active worker limit overrides the legacy parallel limit in either row order", (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec("CREATE TABLE project_config (key TEXT, value TEXT)");
  const rows = ["('max_active_workers', '2')", "('max_parallel_workers', '4')"];
  for (const values of [rows, [...rows].reverse()]) {
    db.exec(`DELETE FROM project_config; INSERT INTO project_config VALUES ${values.join(",")}`);
    const projectConfig = readProjectConfigFromDb(db);
    assert.equal(buildProjectOverview({ projectConfig }).signals.workers.maxParallelCap, 2);
  }
});

test("project-source supports legacy wide project_config tables and handles missing/corrupt DBs cleanly", (t) => {
  const dir = makeTempDir(t);
  const legacyPath = join(dir, "legacy.db");
  seedProjectDb(legacyPath, {
    legacyWideConfig: {
      delivery_mode: "local-main",
      merge_policy: "auto",
      release_freeze: "on",
      unknown_secret_col: "never-expose",
      updated_at: "2026-12-16T07:00:00Z",
    },
  });
  const db = new DatabaseSync(legacyPath, { readOnly: true });
  try {
    const cfg = readProjectConfigFromDb(db);
    assert.equal(cfg.hasTable, true);
    assert.equal(cfg.settings.deliveryMode, "local-main");
    assert.equal(cfg.settings.mergePolicy, "auto");
    assert.equal(cfg.settings.releaseFreeze, "on");
    assert.equal(cfg.omittedKeyCount, 1);
    assert.equal(JSON.stringify(cfg.settings).includes("never-expose"), false);
    const queue = readProjectQueueDetailsFromDb(db);
    assert.equal(queue.hasTable, false);
    assert.deepEqual(queue.items, []);
  } finally {
    db.close();
  }

  const missing = readProjectOwnerDb(join(dir, "nonexistent.db"));
  assert.equal(missing.ok, false);
  assert.ok(missing.error);
});

test("repo-probe parses porcelain v2 branch output, probes real git repo with TTL cache, and handles non-git paths", async (t) => {
  const parsed = parsePorcelainV2Branch([
    "# branch.oid 0123456789abcdef0123456789abcdef01234567",
    "# branch.head feat/overview",
    "# branch.upstream origin/feat/overview",
    "# branch.ab +3 -1",
    "1 .M N... 100644 100644 100644 abc def src/app.mjs",
    "? untracked.txt",
  ].join("\n"));
  assert.deepEqual(parsed, {
    branch: "feat/overview",
    headSha: "0123456789abcdef0123456789abcdef01234567",
    ahead: 3,
    behind: 1,
    dirtyCount: 2,
  });

  const detached = parsePorcelainV2Branch("# branch.head (detached)\n");
  assert.equal(detached.branch, "detached");
  assert.equal(detached.ahead, null);

  // Create a real minimal temporary git repo with a tag, commit after tag, dirty file, and package.json
  const repoDir = makeTempDir(t, "copilot-git-probe-");
  const git = (args) => {
    const r = spawnSync("git", ["-c", "core.fsmonitor=false", ...args], {
      cwd: repoDir,
      encoding: "utf8",
      windowsHide: true,
    });
    assert.equal(r.status, 0, r.stderr);
  };
  git(["init", "-b", "main"]);
  git(["config", "user.email", "dev@example.org"]);
  git(["config", "user.name", "Sample Dev"]);
  writeFileSync(join(repoDir, "package.json"), JSON.stringify({ name: "sample", version: "1.4.2" }));
  git(["add", "package.json"]);
  git(["commit", "-m", "initial commit"]);
  git(["tag", "v1.4.2"]);
  writeFileSync(join(repoDir, "README.md"), "# sample\n");
  git(["add", "README.md"]);
  git(["commit", "-m", "add readme"]);
  writeFileSync(join(repoDir, "dirty.txt"), "uncommitted\n");

  let nowMs = 1_700_000_000_000;
  const probe = createRepoProbe({ ttlMs: 30000, now: () => nowMs });
  const results = await probe.probeMany([
    { key: "example-org/sample", localPath: repoDir },
    { key: "example-org/remote-only", localPath: null },
    { key: "example-org/missing", localPath: join(repoDir, "does-not-exist") },
  ]);

  const localRes = results.get("example-org/sample");
  assert.equal(localRes.available, true);
  assert.equal(localRes.branch, "main");
  assert.equal(localRes.dirtyCount, 1);
  assert.equal(localRes.latestTag, "v1.4.2");
  assert.equal(localRes.commitsSinceTag, 1);
  assert.equal(localRes.manifestVersion, "1.4.2");
  assert.equal(localRes.manifestSource, "package.json");
  assert.equal(localRes.headSubject, "add readme");

  // Verify TTL cache hit performs zero redundant git calls until clearCache()
  let gitInvocations = 0;
  const cachedProbe = createRepoProbe({
    ttlMs: 60000,
    now: () => nowMs,
    runGit: async (_cwd, args) => {
      gitInvocations += 1;
      if (args[0] === "status") return "# branch.head main\n";
      if (args[0] === "log") return "abcd1234\x1finit\x1f2026-12-16T08:00:00Z";
      return "";
    },
  });
  await cachedProbe.probeSingle(repoDir);
  const afterFirst = gitInvocations;
  assert.ok(afterFirst >= 2);
  await cachedProbe.probeSingle(repoDir);
  assert.equal(gitInvocations, afterFirst); // cache hit!
  cachedProbe.clearCache();
  await cachedProbe.probeSingle(repoDir);
  assert.ok(gitInvocations > afterFirst);

  // Error path in runGit degrades cleanly with categorized message (never leaking raw checkout path)
  const failingProbe = createRepoProbe({
    runGit: async () => { throw new Error("fatal: not a git repository: /private/path/here"); },
  });
  const failRes = await failingProbe.probeSingle(repoDir);
  assert.equal(failRes.available, false);
  assert.equal(failRes.error, "Git probe failed");
  assert.equal(failRes.error.includes("/private/path/here"), false);
});

test("github-builds classifies outcomes, handles partial errors, missing gh binary, and invalid slugs", async () => {
  assert.equal(classifyRunOutcome("completed", "success"), "passed");
  assert.equal(classifyRunOutcome("completed", "failure"), "failed");
  assert.equal(classifyRunOutcome("in_progress", null), "running");
  assert.equal(classifyRunOutcome("queued", null), "pending");
  assert.equal(classifyRunOutcome("completed", "cancelled"), "cancelled");
  assert.equal(classifyRunOutcome("completed", null), "unknown");

  const calls = [];
  const client = createGithubBuildsClient({
    runGh: async (args) => {
      calls.push(args);
      const repoIdx = args.indexOf("-R");
      const repo = args[repoIdx + 1];
      if (repo === "example-org/core-app" && args[0] === "run") {
        return JSON.stringify([
          {
            databaseId: 901,
            workflowName: "CI",
            displayTitle: "feat: overview",
            status: "completed",
            conclusion: "success",
            headBranch: "main",
            headSha: "a".repeat(40),
            url: "https://github.com/example-org/core-app/actions/runs/901",
            createdAt: "2026-12-16T08:00:00Z",
            updatedAt: "2026-12-16T08:05:00Z",
          },
          {
            databaseId: 900,
            workflowName: "CI",
            displayTitle: "fix: flaky test",
            status: "completed",
            conclusion: "failure",
            headBranch: "main",
            headSha: "b".repeat(40),
            url: "javascript:alert(1)",
            createdAt: "2026-12-15T10:00:00Z",
          },
        ]);
      }
      if (repo === "example-org/core-app" && args[0] === "release") {
        return JSON.stringify([
          { tagName: "v2.8.1", name: "Release 2.8.1", isLatest: true, isDraft: false, isPrerelease: false, publishedAt: "2026-12-14T12:00:00Z" },
          { tagName: "v2.8.0", name: "Build 17", createdAt: "2026-12-10T12:00:00Z" },
        ]);
      }
      if (repo === "example-org/partial-err" && args[0] === "run") {
        return JSON.stringify([]);
      }
      const err = new Error("gh auth login required");
      err.stderr = "You are not logged into any GitHub hosts. Run gh auth login";
      throw err;
    },
  });

  const fetched = await client.fetchForRepos([
    { repo: "example-org/core-app", defaultBranch: "main" },
    { repo: "example-org/partial-err", defaultBranch: "main" },
    { repo: "invalid slug/repo", defaultBranch: "main" },
  ]);
  assert.equal(fetched.length, 2);
  const core = client.snapshot().get("example-org/core-app");
  assert.equal(core.status, "fetched");
  assert.equal(core.runs.length, 2);
  assert.equal(core.runs[0].outcome, "passed");
  assert.equal(core.runs[1].url, null); // unsafe javascript: URL stripped
  assert.equal(core.releases[0].tagName, "v2.8.1");
  assert.equal(core.releases[1].publishedAt, null);

  const partial = client.snapshot().get("example-org/partial-err");
  assert.equal(partial.status, "fetched"); // runs succeeded even though releases failed
  assert.match(partial.releasesError, /not authenticated/i);

  // Missing gh binary degrades to unavailable without throwing
  const missingGh = createGithubBuildsClient({
    runGh: async () => {
      const err = new Error("spawn gh ENOENT");
      err.code = "ENOENT";
      throw err;
    },
  });
  const missingRes = await missingGh.fetchForRepos([{ repo: "example-org/core-app", defaultBranch: "main" }]);
  assert.equal(missingRes[0].status, "unavailable");
  assert.match(missingRes[0].runsError, /not installed/i);

  // Rate limit and malformed JSON degrade gracefully; clear() resets cache
  const errGh = createGithubBuildsClient({
    runGh: async (args) => {
      if (args[0] === "run") return "{not valid json";
      const err = new Error("HTTP 403 API rate limit exceeded");
      err.stderr = "API rate limit exceeded";
      throw err;
    },
  });
  const errRes = await errGh.fetchForRepos([{ repo: "example-org/core-app", defaultBranch: "-bad-branch" }]);
  assert.equal(errRes[0].status, "error");
  assert.match(errRes[0].runsError, /Malformed/);
  assert.match(errRes[0].releasesError, /rate limit/i);
  errGh.clear();
  assert.equal(errGh.snapshot().size, 0);
});

test("buildProjectOverview computes honest signals, release freeze, cadences, velocity, and strict project scoping", () => {
  const nowMs = Date.parse("2026-12-16T12:00:00Z");
  const targets = resolveScopedRepoTargets({
    configuredRepos: [{ repo: "example-org/core-app", defaultBranch: "main", projectId: "p-1", localPath: "/sample/core" }],
    repositories: [
      { id: "p-1", github_repo: "example-org/core-app", default_branch: "main", in_this_project: true },
      { id: "p-other", github_repo: "example-org/unrelated", default_branch: "main", in_this_project: false },
    ],
    sessions: [],
    projectScoped: true,
  });
  assert.deepEqual(targets.map((r) => r.repo), ["example-org/core-app"]);

  const buildsMap = new Map([
    [
      "example-org/core-app",
      {
        repo: "example-org/core-app",
        status: "fetched",
        fetchedAt: "2026-12-16T11:55:00Z",
        runs: [
          { id: "1", name: "CI", title: "build", outcome: "passed", createdAt: "2026-12-16T11:00:00Z", updatedAt: "2026-12-16T11:05:00Z" },
          { id: "2", name: "CI", title: "lint", outcome: "failed", createdAt: "2026-12-15T11:00:00Z", updatedAt: "2026-12-15T11:05:00Z" },
        ],
        releases: [{ tagName: "v2.8.1", name: "v2.8.1", isLatest: true, isDraft: false, publishedAt: "2026-12-10T00:00:00Z" }],
      },
    ],
  ]);

  const overview = buildProjectOverview({
    ownership: { mode: "self", coordinatorId: "coord-1", coordinatorTitle: "Core Project", dbStatus: "ok", dbError: null },
    projectConfig: {
      hasTable: true,
      configuredRepos: [{ repo: "example-org/core-app", defaultBranch: "main", projectId: "p-1", localPath: "/sample/core" }],
      settings: {
        deliveryMode: "pr",
        mergePolicy: "ask",
        releaseFreeze: "auto",
        maxParallelWorkers: "4",
        workerMode: "autopilot",
        managerSweep: "30m",
        architectAutomation: "off",
        repos: [{ repo: "example-org/core-app", defaultBranch: "main", projectId: "p-1", hasLocalPath: true }],
      },
      omittedKeyCount: 0,
      updatedAt: "2026-12-16T08:00:00Z",
    },
    projectQueue: {
      hasTable: true,
      truncated: false,
      items: [
        { id: "Q-01", title: "Done item", kind: "feature", priority: "P1", status: "done", dependsOn: [], updatedAt: "2026-12-16T09:00:00Z" },
        { id: "Q-02", title: "Release blocker", kind: "release", priority: "P0", status: "in_progress", dependsOn: ["Q-01"], ownerSessionId: "s1", targetRepo: "example-org/core-app" },
        { id: "Q-03", title: "Cancelled item", kind: "feature", priority: "P2", status: "cancelled", dependsOn: [] },
      ],
    },
    repositories: [
      { id: "p-1", github_repo: "example-org/core-app", default_branch: "main", in_this_project: true },
      { id: "p-other", github_repo: "example-org/unrelated", default_branch: "main", in_this_project: false },
    ],
    sessions: [
      {
        id: "s1",
        title: "Worker 1",
        activity: "busy",
        surface: "desktop",
        repo: "example-org/core-app",
        branch: "fix/blocker",
        prs: [{ url: "https://github.com/example-org/core-app/pull/10", reference: "example-org/core-app#10", state: "OPEN", ciStatus: "passed" }],
      },
    ],
    inbox: [{ id: "ask:s1:r1", sessionId: "s1" }],
    sessionAutomations: [{ automation_id: "auto-1", name: "Architect sweep", interval: "daily", schedule_hour: 9, schedule_minute: 0, enabled: true }],
    workflows: [
      { id: "wf-1", name: "Scoped workflow", project_id: "p-1", interval: "hourly", enabled: true },
      { id: "wf-other", name: "Unrelated workflow", project_id: "p-other", interval: "daily", enabled: true },
    ],
    repoProbesByKey: new Map([["example-org/core-app", { available: true, branch: "main", dirtyCount: 0, ahead: 2, behind: 0, latestTag: "v2.8.1", commitsSinceTag: 6 }]]),
    githubBuildsByRepo: buildsMap,
    projectScoped: true,
    now: () => nowMs,
  });

  // Workstream excludes cancelled from activeTotal (1 done / 2 active = 50%)
  assert.equal(overview.signals.workstream.activeTotal, 2);
  assert.equal(overview.signals.workstream.done, 1);
  assert.equal(overview.signals.workstream.percent, 50);
  // P0 active triggers auto release freeze
  assert.equal(overview.signals.releaseGate.frozen, true);
  assert.equal(overview.signals.releaseGate.latestVersion, "v2.8.1");
  assert.equal(overview.signals.releaseGate.latestVersionSource, "github_release");
  assert.equal(overview.signals.releaseGate.commitsSinceTag, 6);
  // CI pass rate from fetched runs: 1 passed, 1 failed => 50%
  assert.equal(overview.signals.ci.passRate, 50);
  assert.equal(overview.signals.ci.openPrCount, 1);
  // Unrelated repo and workflow excluded by projectScoped
  assert.equal(overview.repos.length, 1);
  assert.equal(overview.cadences.some((c) => c.name === "Unrelated workflow"), false);
  assert.equal(overview.cadences.some((c) => c.name === "Scoped workflow"), true);
  assert.equal(overview.cadences.some((c) => c.name === "Architect sweep"), true);
  assert.equal(overview.cadences.some((c) => c.name === "Manager sweep"), true);
  // Velocity captures done queue item & fetched build runs
  assert.equal(overview.velocity.hasData, true);
  const todayBucket = overview.velocity.days[overview.velocity.days.length - 1];
  assert.equal(todayBucket.completedItems, 1);
  assert.equal(todayBucket.buildsPassed, 1);
  // Queue item resolves dependency & owner session
  const q2 = overview.queue.items.find((i) => i.id === "Q-02");
  assert.equal(q2.ownerSession.title, "Worker 1");
  assert.equal(q2.dependencyStates[0].resolved, true);

  // Verify releaseFreeze="on", local_tag & manifest version fallbacks, cron/weekly/once cadence labels, and PR-only CI fallback
  const fallbackOv = buildProjectOverview({
    projectConfig: {
      hasTable: true,
      configuredRepos: [],
      settings: { releaseFreeze: "on", deliveryMode: "local-main" },
    },
    projectQueue: { hasTable: true, truncated: true, items: [{ id: "Q-1", title: "X", status: "queued", dependsOn: [] }] },
    repositories: [{ id: "r1", github_repo: "example-org/tag-repo", default_branch: "main" }],
    sessions: [{
      id: "s-pr",
      title: "PR session",
      activity: "idle",
      repo: "example-org/tag-repo",
      prs: [
        { url: "https://github.com/example-org/tag-repo/pull/1", reference: "example-org/tag-repo#1", state: "OPEN", ciStatus: "passed" },
        { url: "https://github.com/example-org/tag-repo/pull/2", reference: "example-org/tag-repo#2", state: "OPEN", ciStatus: "failed" },
      ],
    }],
    sessionAutomations: [
      { automation_id: "a-cron", name: "Cron sweep", cron_expression: "*/15 * * * 1-5", enabled: true },
      { automation_id: "a-week", name: "Weekly audit", interval: "weekly", schedule_day: 1, schedule_hour: 9, schedule_minute: 30, enabled: false },
      { automation_id: "a-once", name: "One-off", interval: "once", run_at: "2026-12-20T12:00:00Z", enabled: true },
    ],
    repoProbesByKey: new Map([["example-org/tag-repo", { available: true, latestTag: "v0.9.0", commitsSinceTag: 4 }]]),
    now: () => nowMs,
  });
  assert.equal(fallbackOv.signals.workstream.percent, null); // truncated => null %
  assert.equal(fallbackOv.signals.releaseGate.frozen, true);
  assert.equal(fallbackOv.signals.releaseGate.latestVersion, "v0.9.0");
  assert.equal(fallbackOv.signals.releaseGate.latestVersionSource, "local_tag");
  assert.equal(fallbackOv.signals.ci.passRate, 50); // 1 passed / 1 failed PR fallback
  assert.equal(fallbackOv.cadences.find((c) => c.id === "a-cron").cadenceLabel, "cron */15 * * * 1-5");
  assert.equal(fallbackOv.cadences.find((c) => c.id === "a-week").cadenceLabel, "Mon 09:30");
  assert.match(fallbackOv.cadences.find((c) => c.id === "a-once").cadenceLabel, /^once /);

  const manifestOv = buildProjectOverview({
    repositories: [{ id: "r2", github_repo: "example-org/manifest-repo", default_branch: "main" }],
    repoProbesByKey: new Map([["example-org/manifest-repo", { available: true, manifestVersion: "3.1.0" }]]),
    now: () => nowMs,
  });
  assert.equal(manifestOv.signals.releaseGate.latestVersion, "3.1.0");
  assert.equal(manifestOv.signals.releaseGate.latestVersionSource, "manifest");

  // Unknown release freeze when policy is AUTO but queue is missing/truncated/locked, plus case-insensitive "ON"
  const unknownFreezeOv = buildProjectOverview({
    ownership: { mode: "self", dbStatus: "ok" },
    projectConfig: { hasTable: true, configuredRepos: [], settings: { releaseFreeze: "AUTO" } },
    projectQueue: { hasTable: false, truncated: false, items: [] },
    now: () => nowMs,
  });
  assert.equal(unknownFreezeOv.signals.releaseGate.status, "unknown");
  assert.equal(unknownFreezeOv.signals.releaseGate.frozen, false);

  const upperOnFreezeOv = buildProjectOverview({
    ownership: { mode: "self", dbStatus: "ok" },
    projectConfig: { hasTable: true, configuredRepos: [], settings: { releaseFreeze: "ON" } },
    projectQueue: { hasTable: true, truncated: false, items: [] },
    now: () => nowMs,
  });
  assert.equal(upperOnFreezeOv.signals.releaseGate.status, "held");
  assert.equal(upperOnFreezeOv.signals.releaseGate.frozen, true);

  // Global workflow without project_id is excluded when projectScoped === true
  const scopedWfOv = buildProjectOverview({
    workflows: [{ id: "wf-global", name: "Global workflow", interval: "daily", enabled: true }],
    projectScoped: true,
    now: () => nowMs,
  });
  assert.equal(scopedWfOv.cadences.length, 0);

  // Stale projectId mismatch does not borrow another repo's local checkout path or projectId
  const safeTargets = resolveScopedRepoTargets({
    configuredRepos: [{ repo: "example-org/repo-a", defaultBranch: "main", projectId: "stale-id", localPath: null }],
    repositories: [{ id: "stale-id", github_repo: "example-org/repo-b", main_repo_path: "/sample/wrong-repo" }],
    projectScoped: true,
  });
  // Locked/errored DB never reports a definite workstream completion percentage from cached rows
  const lockedPctOv = buildProjectOverview({
    ownership: { mode: "self", coordinatorId: "coord-1", dbStatus: "locked", dbError: "SQLITE_BUSY" },
    projectQueue: { hasTable: true, truncated: false, items: [{ id: "Q-1", title: "Done cached", status: "done", dependsOn: [] }] },
    now: () => nowMs,
  });
  assert.equal(lockedPctOv.signals.workstream.percent, null);
  assert.deepEqual(lockedPctOv.identity.scopedSessionIds, []);

  // Joined cross-repo release tracks via dependsOn merge diamond dependencies cleanly and register all repo aliases
  const joinedOv = buildProjectOverview({
    ownership: { mode: "self", coordinatorId: "coord-1", dbStatus: "ok" },
    projectConfig: { hasTable: true, configuredRepos: [], settings: { releaseFreeze: "auto", maxParallelWorkers: "4" } },
    projectQueue: {
      hasTable: true,
      truncated: false,
      items: [
        { id: "Q-a", title: "Build 12 core", kind: "release", targetRepo: "example-org/repo-a", status: "in_progress", dependsOn: [] },
        { id: "Q-b", title: "Build 12 api", kind: "release", targetRepo: "example-org/repo-b", status: "in_progress", dependsOn: [] },
        { id: "Q-c", title: "Build 12 bundle", kind: "release", targetRepo: "example-org/repo-c", status: "queued", dependsOn: ["Q-a", "Q-b"] },
        { id: "Q-p0-bug", title: "Urgent bug", kind: "bug", priority: "P0", targetRepo: "example-org/repo-a", status: "in_progress", dependsOn: [] },
      ],
    },
    sessions: [
      { id: "coord-1", title: "Coordinator", activity: "busy", prs: [] },
      { id: "s-b2", title: "Build 12 api helper", repo: "example-org/repo-b", branch: "build-12", activity: "busy", taskProgress: { done: 0, total: 1, percent: 0 }, prs: [] },
    ],
    now: () => nowMs,
  });
  const joinedBuild12 = joinedOv.releaseTracks.filter((t) => t.label === "Build 12");
  assert.equal(joinedBuild12.length, 1);
  assert.equal(joinedBuild12[0].queueItems.length, 3);
  assert.equal(joinedBuild12[0].sessions[0].id, "s-b2");
  // Coordinator is excluded from max_parallel_workers counts, while staying in identity.scopedSessionIds
  assert.equal(joinedOv.signals.workers.busy, 1);
  assert.equal(joinedOv.identity.scopedSessionIds.includes("coord-1"), true);
  // Non-release P0 bug does NOT trigger automatic release_freeze
  assert.equal(joinedOv.signals.releaseGate.frozen, false);
  // Local-only configuredRepo with opaque key survives resolveScopedRepoTargets without leaking path
  const localOnlyTargets = resolveScopedRepoTargets({
    configuredRepos: [{ key: "local:1", repo: null, defaultBranch: "main", projectId: null, localPath: "/sample/local-only" }],
    repositories: [],
    projectScoped: true,
  });
  assert.equal(localOnlyTargets.length, 1);
  assert.equal(localOnlyTargets[0].key, "local:1");
  assert.equal(localOnlyTargets[0].localPath, "/sample/local-only");
});

test("overview uses explicit build assignments before text and shows only current blockers", (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec(`
    CREATE TABLE project_queue (id TEXT, title TEXT, target_build, status TEXT, blocker TEXT, description TEXT);
    INSERT INTO project_queue VALUES
      ('a', 'Fix regression from Build 8', 12, 'blocked', '  Waiting for access  ', ''),
      ('b', 'Update docs', 'Build 12', 'done', 'Resolved', ''),
      ('c', 'Retired', 12, 'cancelled', NULL, ''),
      ('d', 'Prepare package', ' ', 'in_progress', NULL, 'For Build 13'),
      ('e', 'Build 9 cleanup', 'Spring', 'queued', NULL, '');
  `);
  const queue = readProjectQueueDetailsFromDb(db);
  const { releaseTracks } = buildProjectOverview({
    ownership: { dbStatus: "ok" }, projectQueue: queue, projectConfig: { settings: { activeReleaseScope: "Build 13" } },
  });
  assert.deepEqual(releaseTracks.map((t) => t.label), ["Build 13", "Spring", "Build 12"]);
  const older = releaseTracks[2];
  assert.equal(older.history, true);
  assert.equal(older.completed, false);
  assert.equal(older.progress.total, 2);
  assert.equal(older.progress.done, 1);
  assert.deepEqual(older.queueItems.map((q) => q.blocker), ["Waiting for access", null, null]);
});

test("canonical assignments exclude historical references without dropping legacy releases", (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec(`
    CREATE TABLE project_queue (id TEXT, title TEXT, description TEXT, target_repo TEXT, owner_session_id TEXT);
    INSERT INTO project_queue VALUES ('old', 'Diagnostics', 'Previous branch release/build-17', 'example-org/tools', 'w');
  `);
  const tracks = (sessions = []) => buildReleaseTracks({ queueItems: readProjectQueueDetailsFromDb(db).items, sessions });
  const owners = [{ id: "w", title: "Diagnostics", repo: "example-org/tools", branch: "release/build-17" }];
  assert.equal(tracks()[0].id, "example-org/tools::build:17");
  db.exec("ALTER TABLE project_queue ADD COLUMN target_build INTEGER");
  assert.deepEqual(tracks(owners), []);
  db.exec("INSERT INTO project_queue (id, title, target_repo, target_build) VALUES ('new', 'Package', 'example-org/app', 17)");
  assert.deepEqual(tracks().map((t) => t.id), ["example-org/app::build:17"]);
  db.exec("UPDATE project_queue SET target_build = 18 WHERE id = 'old'");
  assert.deepEqual(tracks(owners).map((t) => t.id), ["example-org/app::build:17", "example-org/tools::build:18"]);
});

test("nested project owns its queue and resolves only its workers even with partial host lists", async (t) => {
  const host = { id: "project", parent_session_id: "chat", session_type: "agent" };
  const worker = { id: "worker", name: "Install", coordinating_creator_session_id: host.id, app_url: "gh://sessions/worker" };
  let partial = false;
  const archived = { id: "archived", archived: true, coordinating_creator_session_id: host.id };
  const fleet = createFleetService({
    hostSessionId: host.id,
    executeHostTool: async (name) => {
      if (name === "list_sessions_and_chats") return partial ? [host] : [
        { id: "chat", type: "chat" }, host, worker, archived, { id: "other", parent_session_id: "chat" },
      ];
      if (name === "get_sessions_status") return partial ? [host, worker, archived] : [host];
      return [];
    },
    workerClient: { scan: async ({ ownerSessionId }) => ({
      sessions: [],
      projectOwner: { sessionId: ownerSessionId, dbStatus: "ok", queue: { hasTable: true,
        items: ["worker", "other", null, "archived", "missing"].map((ownerSessionId, i) => ({
          id: `Q-${i}`, title: "Build 8", status: "queued", ownerSessionId,
        })) } },
    }) },
  });
  t.after(() => fleet.shutdown());
  for (partial of [false, true]) {
    const { overview } = await fleet.refreshFleet();
    assert.equal(overview.identity.coordinatorId, host.id);
    const items = overview.releaseTracks[0].queueItems;
    assert.equal(items.find((q) => q.id === "Q-0").ownerDeepLink, worker.app_url);
    assert.equal(items.find((q) => q.id === "Q-1").ownerDeepLink, null);
    assert.equal(items.find((q) => q.id === "Q-2").ownerSessionId, null);
    assert.equal(items.find((q) => q.id === "Q-3").ownerDeepLink, null);
    assert.equal(items.find((q) => q.id === "Q-4").ownerDeepLink, null);
    assert.ok(!overview.identity.scopedSessionIds.includes("other"));
  }
});

test("oversized host lists recover only confirmed direct queue owners for navigation", async (t) => {
  const fleet = createFleetService({
    hostSessionId: "project",
    executeHostTool: async (name, args) => {
      if (name === "get_session") return { id: args.project_session_id, app_url: `gh://sessions/${args.project_session_id}`,
        parent_session_id: args.project_session_id === "worker" ? "project" : "foreign" };
      return { resultType: "success", textResultForLlm: "Output too large. Preview only." };
    },
    workerClient: { scan: async () => ({ sessions: [], projectOwner: {
      sessionId: "project", dbStatus: "ok", queue: { hasTable: true,
        items: ["worker", "other"].map((ownerSessionId) => ({
          id: ownerSessionId, title: "Build 8", status: "in_progress", ownerSessionId,
        })) },
    } }) },
  });
  t.after(() => fleet.shutdown());
  fleet.setOverviewActive(true);
  const { overview, sessions } = await fleet.refreshFleet();
  assert.equal(overview.queue.items.find((i) => i.id === "worker").ownerDeepLink, "gh://sessions/worker");
  assert.equal(overview.releaseTracks[0].queueItems.find((i) => i.id === "other").ownerDeepLink, null);
  assert.deepEqual(sessions, []);
});

test("velocity uses completion time even after a later queue edit", (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec(`CREATE TABLE project_queue(id TEXT, title TEXT, status TEXT, enqueued_at TEXT, completed_at TEXT, updated_at TEXT);
    INSERT INTO project_queue VALUES ('a','Package','done','2026-12-20T00:00:00Z','2026-12-26T12:00:00Z','2026-12-27T12:00:00Z')`);
  const { velocity } = buildProjectOverview({ projectQueue: readProjectQueueDetailsFromDb(db),
    now: () => Date.parse("2026-12-28T12:00:00Z") });
  assert.deepEqual(velocity.days.filter((day) => day.completedItems).map((day) => day.date), ["2026-12-26"]);
});

test("release records include taskless plans and shipped history without adopting incidental work", (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec(`
    CREATE TABLE project_releases(id TEXT PRIMARY KEY, title TEXT, target_repo TEXT, status TEXT, summary TEXT);
    INSERT INTO project_releases VALUES
      ('next','Build 10','example-org/app','planned','Offline support'),
      ('build-9','Upgrade from Build 7','example-org/app','testing','Checking upgrades'),
      ('past','Build 8','example-org/app','released','Account fixes');
    CREATE TABLE project_queue(id TEXT PRIMARY KEY, title TEXT, target_repo TEXT, release_id TEXT, status TEXT);
    INSERT INTO project_queue VALUES ('a','Compare Build 4','example-org/app','build-9','done'),
      ('b','Compare Build 2','example-org/app','','in_progress');
  `);
  const { releaseTracks } = buildProjectOverview({ projectQueue: readProjectQueueDetailsFromDb(db), ownership: { dbStatus: "ok" } });
  assert.deepEqual(releaseTracks.map((r) => [r.label, r.status, r.queueItems.length]),
    [["Build 9", "testing", 1], ["Build 10", "planned", 0], ["Build 8", "shipped", 0]]);
  assert.equal(releaseTracks[0].current, true);
  assert.equal(releaseTracks[0].completed, false);
  assert.equal(releaseTracks[1].record.summary, "Offline support");
  assert.equal(releaseTracks[2].history, true);
});

test("Project release assignments override incidental build mentions and respect repository scope", (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec(`
    CREATE TABLE project_releases(id TEXT PRIMARY KEY, title TEXT, target_repo TEXT);
    CREATE TABLE project_queue(id TEXT PRIMARY KEY, title TEXT, target_repo TEXT, release_id TEXT);
    INSERT INTO project_releases VALUES ('summer','Build 12','example-org/app'), ('shared','Build 13','');
    INSERT INTO project_queue VALUES
      ('a','Fix sorting','example-org/app','summer'),
      ('b','Compare Build 9','example-org/app','summer'),
      ('c','Build 8','example-org/other','summer'),
      ('d','Build 7','example-org/app','unknown'),
      ('e','Update docs','example-org/other','shared');
  `);
  db.exec("ALTER TABLE project_queue ADD COLUMN priority INTEGER DEFAULT 0");
  const projectQueue = readProjectQueueDetailsFromDb(db);
  const tracks = buildReleaseTracks({ queueItems: projectQueue.items });
  assert.equal(buildProjectOverview({ projectQueue }).signals.releaseGate.activeP0Count, 3);
  assert.deepEqual(tracks.map((track) => [track.label, track.queueItems.map((item) => item.id)]),
    [["Build 12", ["a", "b"]], ["Build 13", ["e"]]]);
});

test("ambiguous build scope falls back to active work without attaching the estimate", () => {
  const queueItems = [
    { id: "a", targetRepo: "example-org/one", targetBuild: 12, status: "deferred" },
    { id: "b", targetRepo: "example-org/two", targetBuild: 12, status: "in_progress" },
  ];
  const releaseEta = { scope: "Build 12", as_of: 1, expires_at: 3, latest: 4 };
  for (const status of ["done", "deferred"]) {
    queueItems[0].status = status;
    for (const items of [queueItems, [...queueItems].reverse()]) {
      const [current] = buildReleaseTracks({ queueItems: items, activeReleaseScope: releaseEta.scope, releaseEta, nowMs: 2 });
      assert.equal(current.queueItems[0].id, "b");
      assert.equal(current.eta, undefined);
    }
  }
});

test("deferred work stays visible outside completion totals; only published builds are shipped", () => {
  const repo = "example-org/app";
  const queueItems = ["done", "done", "deferred"].map((status, i) => ({
    id: `q${i}`, targetRepo: repo, targetBuild: 17, status,
  }));
  const track = (release) => buildReleaseTracks({ queueItems, repos: [
    { repo, releases: { items: [{ name: "Build 17", ...release }] } },
  ] })[0];
  const done = track({ createdAt: "2026-04-01" });
  assert.equal(done.status, "queue_done");
  assert.equal(done.completed, true);
  assert.deepEqual(done.progress, { done: 2, total: 2, percent: 100, deferred: 1, unit: "queue_items" });
  const shipped = track({ publishedAt: "2026-04-02", isDraft: false, isPrerelease: false });
  assert.equal(shipped.status, "shipped");
  assert.equal(shipped.completed, true);
  assert.equal(track({ isDraft: true }).completed, false);
  assert.equal(buildReleaseTracks({ queueItems, ownerQueueVerified: false })[0].completed, false);
  assert.equal(buildReleaseTracks({ queueItems: [...queueItems, { id: "q3", targetBuild: 17, status: "planned" }] })[0].completed, false);
  const [deferred] = buildReleaseTracks({ queueItems: queueItems.slice(2) });
  assert.equal(deferred.status, "deferred");
  assert.equal(deferred.completed, false);
  assert.equal(deferred.progress.total, 0);
  assert.equal(deferred.current, undefined);
  const planned = { id: "p", targetBuild: 19, status: "planned" };
  const overview = buildProjectOverview({
    ownership: { dbStatus: "ok" }, projectQueue: { hasTable: true, items: [...queueItems, planned] },
  });
  assert.equal(overview.releaseTracks[0].status, "planned");
  assert.equal(overview.signals.workstream.activeTotal, 3);
  assert.equal(overview.signals.workstream.deferred, 1);
  assert.equal(overview.signals.workstream.unknown, 0);
});

test("coordinator ETA expires on cached reads and never follows a fallback, ambiguous or stale build", (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec("CREATE TABLE project_config (key TEXT PRIMARY KEY, value TEXT)");
  const put = db.prepare("INSERT OR REPLACE INTO project_config VALUES (?, ?)");
  const eta = {
    scope: "Build 18 (example-org/app)", audience: "Testing stores", dependency: "Review", uncertainty: "Medium",
    as_of: "2026-12-23T08:00:00Z", expires_at: "2026-12-23T09:00:00Z",
    earliest: "2026-12-23T10:00:00Z", latest: "2026-12-23T12:00:00Z",
  };
  const config = (value) => {
    put.run("active_release_scope", eta.scope);
    put.run("active_release_eta", typeof value === "string" ? value : JSON.stringify(value));
    return readProjectConfigFromDb(db);
  };
  const start = Date.parse(eta.as_of);
  const items = [{ id: "a", targetRepo: "example-org/app", targetBuild: 18, status: "ready_to_merge" }];
  const read = (projectConfig, time = start, rows = items, dbStatus = "ok") => buildProjectOverview({
    projectConfig, projectQueue: { hasTable: true, items: rows }, ownership: { dbStatus }, now: () => time,
  }).releaseTracks.find((track) => track.current)?.eta;
  assert.equal(read(readProjectConfigFromDb(db)), undefined);
  const cached = config({ ...eta, ignored: "not for display" });
  assert.equal(read(cached).audience, eta.audience);
  assert.equal(read(cached).ignored, undefined);
  assert.equal(read(cached, start - 1), undefined);
  assert.equal(read(cached, Date.parse(eta.expires_at)), undefined);
  assert.equal(read(cached, start, items, "locked"), undefined);
  assert.equal(read(cached, start, [{ ...items[0], targetBuild: 19 }]), undefined);
  const other = { ...items[0], id: "b", targetRepo: "example-org/other" };
  assert.equal(read(cached, start, [other]), undefined);
  for (const invalid of ["bad JSON", { scope: "Build 19" }, { audience: "" }, { uncertainty: null },
    { earliest: eta.latest }, { earliest: "2026-02-30T08:00:00Z" }, { dependency: "x".repeat(161) }]) {
    assert.equal(read(config(typeof invalid === "string" ? invalid : { ...eta, ...invalid })), undefined);
  }
  assert.equal(read(config({ ...eta, expires_at: "2026-12-23T13:00:00Z" }), Date.parse(eta.latest)), undefined);
  put.run("active_release_scope", "Build 18");
  put.run("active_release_eta", JSON.stringify({ ...eta, scope: "Build 18" }));
  assert.equal(read(readProjectConfigFromDb(db), start, [other, ...items]), undefined);
});

test("only explicit queue stages identify verification, integration and delivery", (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec("CREATE TABLE project_queue (id TEXT, title TEXT, target_build INTEGER, status TEXT, local_commit TEXT)");
  const stages = ["ready_to_merge", "verifying", "queued", "blocked", "integrated", "delivered", "in_progress", "done"];
  const insert = db.prepare("INSERT INTO project_queue VALUES (?, 'Check build', 18, ?, 'abcdef12')");
  for (const stage of stages) insert.run(stage, stage);
  const queue = readProjectQueueDetailsFromDb(db);
  const [track] = buildReleaseTracks({ queueItems: queue.items });
  assert.deepEqual(track.queueItems.map((item) => item.status).sort(), stages.sort());
  assert.equal(track.progress.done, 2);
  assert.equal(track.completed, false);
  assert.equal(track.eta, undefined);
  const [ready] = buildReleaseTracks({ queueItems: queue.items.filter((i) => i.status === "ready_to_merge") });
  assert.equal(ready.status, "ready_to_merge");
  assert.equal(ready.progress.done, 0);
});

test("current work precedes numeric upcoming builds and history keeps pending reviews visible", () => {
  const queueItems = [100, 20, 18, 19, 17, 16].map((n) => ({
    id: `Q-${n}`, title: `Package ${n}`, targetBuild: n, ownerSessionId: `worker-${n}`,
    status: n < 18 ? "done" : n === 18 ? "in_progress" : n === 19 ? "queued" : "blocked",
  }));
  const tracks = buildReleaseTracks({ queueItems, sessions: [
    { id: "worker-17", title: "Review changes", prs: [{ state: "OPEN", ciStatus: "passed" }] },
  ] });
  assert.deepEqual(tracks.map((t) => t.sortNum), [18, 19, 20, 100, 17, 16]);
  assert.equal(tracks[0].current, true);
  assert.deepEqual(tracks.filter((t) => t.completed).map((t) => t.sortNum), [16]);
  assert.equal(tracks.at(-1).status, "queue_done");
  const draft = buildReleaseTracks({ queueItems, repos: [{ releases: { items: [{ name: "Build 16", isDraft: true }] } }] });
  assert.equal(draft.find((t) => t.sortNum === 16).completed, false);
  assert.ok(buildReleaseTracks({ queueItems, ownerQueueVerified: false }).every((t) => !t.completed));
});

test("releaseTracks maps active builds/releases across queue items, upstream deps, child sessions, and GitHub drafts without false positives", () => {
  assert.equal(extractReleaseIdentity("Ship Build 12 release candidate").key, "build:12");
  assert.equal(extractReleaseIdentity("build-12").label, "Build 12");
  assert.equal(extractReleaseIdentity("release/v2.9.0", { allowBareSemver: true }).key, "release:2.9.0");
  // Ordinary dependency bump with bare semver must NOT trigger a release track
  assert.equal(extractReleaseIdentity("Bump dependency tool v0.22.0"), null);

  const nowMs = Date.parse("2026-12-16T12:00:00Z");
  const buildsMap = new Map([
    [
      "example-org/core-app",
      {
        repo: "example-org/core-app",
        status: "fetched",
        fetchedAt: "2026-12-16T11:55:00Z",
        runs: [],
        releases: [
          { tagName: "v2.9.0-rc.1", name: "v2.9.0-rc.1", isDraft: true, isPrerelease: true, url: "https://github.com/example-org/core-app/releases/tag/v2.9.0-rc.1" },
        ],
      },
    ],
  ]);

  const ov = buildProjectOverview({
    ownership: { mode: "self", coordinatorId: "coord-1", dbStatus: "ok" },
    projectQueue: {
      hasTable: true,
      truncated: false,
      items: [
        { id: "Q-10", title: "Cut Build 12", kind: "release", priority: "P0", targetRepo: "example-org/core-app", status: "in_progress", dependsOn: ["Q-11"], ownerSessionId: "s-rel" },
        { id: "Q-11", title: "Fix crash before Build 12", kind: "bug", priority: "P0", targetRepo: "example-org/core-app", status: "done", dependsOn: [], ownerSessionId: "s-fix" },
        { id: "Q-09", title: "Cut Build 11", kind: "release", priority: "P1", targetRepo: "example-org/core-app", status: "cancelled", dependsOn: [] },
        { id: "Q-12", title: "Bump linter v0.22.0", kind: "feature", priority: "P2", targetRepo: "example-org/core-app", status: "queued", dependsOn: [] },
      ],
    },
    repositories: [{ id: "r1", github_repo: "example-org/core-app", default_branch: "main", in_this_project: true }],
    sessions: [
      {
        id: "s-rel",
        title: "Build 12 Release Prep",
        repo: "example-org/core-app",
        branch: "release/build-12",
        activity: "busy",
        awaitingOperator: false,
        taskProgress: { done: 2, total: 4, percent: 50, truncated: false },
        prs: [{ url: "https://github.com/example-org/core-app/pull/50", reference: "example-org/core-app#50", state: "OPEN", ciStatus: "passed" }],
        deepLink: "ghapp://sessions/s-rel",
      },
      {
        id: "s-fix",
        title: "Audio crash fix",
        repo: "example-org/core-app",
        branch: "fix/audio",
        activity: "waiting",
        awaitingOperator: true,
        taskProgress: { done: 3, total: 3, percent: 100, truncated: false },
        prs: [],
        deepLink: "ghapp://sessions/s-fix",
      },
      {
        id: "s-extra",
        title: "Build 12 QA smoke check",
        repo: "example-org/core-app",
        branch: "qa/build-12",
        activity: "idle",
        awaitingOperator: false,
        taskProgress: { done: 1, total: 2, percent: 50, truncated: false },
        prs: [],
        deepLink: "ghapp://sessions/s-extra",
      },
    ],
    githubBuildsByRepo: buildsMap,
    projectScoped: true,
    now: () => nowMs,
  });

  // Build 12 maps Q-10 + upstream Q-11 + all 3 child sessions (2 via queue ownership + 1 via title/branch)
  const build12 = ov.releaseTracks.find((t) => t.id === "example-org/core-app::build:12");
  assert.ok(build12);
  assert.equal(build12.label, "Build 12");
  assert.equal(build12.status, "blocked"); // s-fix has awaitingOperator: true
  assert.equal(build12.progress.done, 1);
  assert.equal(build12.progress.total, 2);
  assert.equal(build12.progress.percent, 50);
  assert.deepEqual(build12.sessions.map((s) => s.id).sort(), ["s-extra", "s-fix", "s-rel"]);

  // GitHub draft prerelease creates a draft track
  const rcTrack = ov.releaseTracks.find((t) => t.githubRelease?.tagName === "v2.9.0-rc.1");
  assert.ok(rcTrack);
  assert.equal(rcTrack.status, "draft");

  // Superseded Build 11 is marked cancelled
  const build11 = ov.releaseTracks.find((t) => t.id === "example-org/core-app::build:11");
  assert.equal(build11.status, "cancelled");

  // Ordinary dependency bump did NOT create a release track
  assert.equal(ov.releaseTracks.some((t) => t.label.includes("0.22.0")), false);

  // Uncoordinated session-only "Build 12" sessions in two different repos stay partitioned per repo,
  // and idle 0-task sessions report "unknown" rather than falsely claiming "ready_to_ship" or "shipped".
  const multiRepoOv = buildProjectOverview({
    ownership: { mode: "self", dbStatus: "ok" },
    sessions: [
      { id: "s-a", title: "Build 12 prep", repo: "example-org/repo-a", branch: "build-12", activity: "idle", taskProgress: { done: 0, total: 0, percent: null, truncated: false }, prs: [] },
      { id: "s-b", title: "Build 12 prep", repo: "example-org/repo-b", branch: "build-12", activity: "idle", taskProgress: { done: 0, total: 0, percent: null, truncated: false }, prs: [] },
    ],
    projectQueue: {
      hasTable: true,
      truncated: false,
      items: [{ id: "Q-done", title: "Cut Build 9", kind: "release", targetRepo: "example-org/repo-a", status: "done", dependsOn: [] }],
    },
    now: () => nowMs,
  });
  const build12Tracks = multiRepoOv.releaseTracks.filter((t) => t.label === "Build 12");
  assert.equal(build12Tracks.length, 2);
  assert.equal(build12Tracks[0].status, "unknown");
  assert.equal(multiRepoOv.releaseTracks.find((t) => t.id === "example-org/repo-a::build:9").status, "queue_done");

  // Locked owner DB suppresses definite release-track completion/readiness
  const lockedRelOv = buildProjectOverview({
    ownership: { mode: "self", dbStatus: "locked", dbError: "SQLITE_BUSY" },
    projectQueue: {
      hasTable: true,
      truncated: false,
      items: [{ id: "Q-ready", title: "Cut Build 9", kind: "release", targetRepo: "example-org/repo-a", status: "ready_to_merge", dependsOn: [] }],
    },
    now: () => nowMs,
  });
  const lockedBuild9 = lockedRelOv.releaseTracks.find((t) => t.id === "example-org/repo-a::build:9");
  assert.equal(lockedBuild9.status, "unknown");
  assert.equal(lockedBuild9.progress.percent, null);

  // Ready-to-merge release with a mapped open PR whose CI is pending or unknown stays in_progress
  const pendingCiRelOv = buildProjectOverview({
    ownership: { mode: "self", dbStatus: "ok" },
    projectQueue: {
      hasTable: true,
      truncated: false,
      items: [{ id: "Q-ci", title: "Cut Build 14", kind: "release", targetRepo: "example-org/repo-a", status: "ready_to_merge", ownerSessionId: "s-ci", dependsOn: [] }],
    },
    sessions: [{
      id: "s-ci",
      title: "Build 14 worker",
      repo: "example-org/repo-a",
      branch: "release/build-14",
      activity: "idle",
      taskProgress: { done: 2, total: 2, percent: 100, truncated: false },
      prs: [{ url: "https://github.com/example-org/repo-a/pull/77", reference: "example-org/repo-a#77", state: "OPEN", ciStatus: "pending" }],
    }],
    now: () => nowMs,
  });
  assert.equal(pendingCiRelOv.releaseTracks.find((t) => t.id === "example-org/repo-a::build:14").status, "in_progress");
});

test("canonical Project owner resolution reads verified coordinator DB directly, scopes child views, and gates refresh_builds over HTTP", async (t) => {
  const home = makeTempDir(t, "copilot-home-ov-");
  const coordDir = join(home, "session-state", "coord-root");
  const childDir = join(home, "session-state", "child-worker");
  const otherDir = join(home, "session-state", "unrelated-project");
  mkdirSync(coordDir, { recursive: true });
  mkdirSync(childDir, { recursive: true });
  mkdirSync(otherDir, { recursive: true });

  writeFileSync(join(coordDir, "workspace.yaml"), "id: coord-root\nrepository: example-org/core-app\nname: Core Coordinator\n");
  writeFileSync(join(childDir, "workspace.yaml"), "id: child-worker\nrepository: example-org/core-app\nname: Child Worker\n");
  writeFileSync(join(otherDir, "workspace.yaml"), "id: unrelated-project\nrepository: example-org/core-app\nname: Unrelated\n");

  seedProjectDb(join(coordDir, "session.db"), {
    config: [
      { key: "delivery_mode", value: "pr" },
      { key: "repos_json", value: JSON.stringify([{ repo: "example-org/core-app", default_branch: "main" }]) },
    ],
    queue: [{ id: "Q-10", title: "Canonical coord task", status: "in_progress", target_repo: "example-org/core-app", owner_session_id: "child-worker" }],
  });
  seedProjectDb(join(otherDir, "session.db"), {
    queue: [{ id: "Q-99", title: "Must NEVER leak by repo name", status: "queued", target_repo: "example-org/core-app" }],
  });

  // Verify local reader prioritizes explicit ownerSessionId even with maxSessions: 1
  const cache = createLocalFleetCache();
  const directSnap = readLocalFleetSnapshot({
    copilotHome: home,
    maxSessions: 1,
    prioritySessionIds: ["coord-root"],
    ownerSessionId: "coord-root",
    cache,
  });
  assert.equal(directSnap.projectOwner.dbStatus, "ok");
  assert.equal(directSnap.projectOwner.queue.items[0].id, "Q-10");

  // Now open session-progress from child-worker: it must resolve coord-root as canonical owner,
  // exclude unrelated-project's Q-99, run zero git probes in session scope, and gate refresh_builds!
  let probeCalls = 0;
  let ghFetchCalls = 0;
  const fleetService = createFleetService({
    hostSessionId: "child-worker",
    pollIntervalMs: 60000,
    executeHostTool: async (name) => {
      if (name === "list_repositories") {
        return [{ id: "r1", github_repo: "example-org/core-app", default_branch: "main", in_this_project: true }];
      }
      if (name === "list_sessions_and_chats") {
        return [
          { id: "coord-root", name: "Core Coordinator", repo_full_name: "example-org/core-app" },
          { id: "child-worker", name: "Child Worker", repo_full_name: "example-org/core-app", coordinating_creator_session_id: "coord-root" },
          { id: "unrelated-project", name: "Unrelated", repo_full_name: "example-org/core-app" },
        ];
      }
      if (name === "get_sessions_status") {
        return [{ id: "child-worker", activity: "busy", mode: "autopilot", coordinating_creator_session_id: "coord-root" }];
      }
      if (name === "get_session_automation") {
        return { automations: [{ automation_id: "auto-m", name: "Manager sweep", interval: "minutes", every_minutes: 30, enabled: true }] };
      }
      return [];
    },
    workerClient: {
      scan: async (opts) => readLocalFleetSnapshot({ copilotHome: home, ...opts }),
      stop: async () => {},
      isRunning: () => false,
    },
    repoProbe: {
      probeMany: async (targets) => {
        probeCalls += 1;
        return new Map(targets.map((r) => [r.key, { available: true, branch: "main", dirtyCount: 0, ahead: 0, behind: 0, latestTag: "v1.0.0", commitsSinceTag: 2 }]));
      },
      abort: () => {},
    },
    githubBuilds: createGithubBuildsClient({
      runGh: async (args) => {
        ghFetchCalls += 1;
        if (args[0] === "run") {
          return JSON.stringify([{ databaseId: 50, workflowName: "CI", displayTitle: "main", status: "completed", conclusion: "success", createdAt: "2026-12-16T09:00:00Z" }]);
        }
        return JSON.stringify([{ tagName: "v1.0.0", name: "v1.0.0", isLatest: true, isDraft: false, publishedAt: "2026-12-15T00:00:00Z" }]);
      },
    }),
  });
  t.after(() => fleetService.shutdown());

  const progressService = await createProgressService({
    sessionId: "child-worker",
    store: { load: async () => null, save: async () => {} },
    readSources: async () => ({ plan: { exists: false, content: null }, rows: [], dependencies: [] }),
  });
  const canvasConfig = createProgressCanvas(progressService, "child-worker", { fleetService });
  const runtime = attachCanvasLifecycle(createCanvasRuntime(canvasConfig), canvasConfig);
  t.after(() => runtime.shutdown());

  // 1. Subagent cannot open scope: "overview"
  await assert.rejects(
    runtime.openInstance({ instanceId: "sub-panel", input: { scope: "overview" }, ctx: { sessionId: "child-worker", agentId: "sub-1" } }),
    /primary session agent/,
  );

  // 2. Default open ({}) stays in session scope: zero probes, zero gh calls
  const panel = await runtime.openInstance({ instanceId: "ov-panel", input: {}, ctx: { sessionId: "child-worker", agentId: null } });
  assert.equal(probeCalls, 0);
  assert.equal(ghFetchCalls, 0);

  const endpoint = (p) => {
    const u = new URL(p, panel.url);
    u.search = new URL(panel.url).search;
    return u;
  };

  // 3. refresh_builds fails while still in session scope
  const badScopeRes = await fetch(endpoint("action"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ actionName: "refresh_builds", input: {} }),
  });
  assert.equal(badScopeRes.status, 500);
  assert.equal(ghFetchCalls, 0);

  // 4. Switch to overview: resolves coord-root DB, excludes Q-99, runs local probe once, ZERO automatic gh calls
  const switchRes = await fetch(endpoint("action"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ actionName: "set_scope", input: { scope: "overview", instanceId: "ov-panel" } }),
  });
  assert.equal(switchRes.status, 200);
  assert.ok(probeCalls >= 1);
  assert.equal(ghFetchCalls, 0);

  const stateBefore = await fetch(endpoint("state")).then((r) => r.json());
  assert.equal(stateBefore.activeScope, "overview");
  assert.equal(stateBefore.fleet.overview.identity.ownershipMode, "coordinator");
  assert.equal(stateBefore.fleet.overview.identity.coordinatorId, "coord-root");
  assert.deepEqual(stateBefore.fleet.overview.queue.items.map((i) => i.id), ["Q-10"]);
  assert.equal(stateBefore.fleet.overview.repos[0].builds.status, "not_fetched");

  // 5. Rejects refresh_builds for an arbitrary out-of-scope repo
  const foreignRepoRes = await fetch(endpoint("action"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ actionName: "refresh_builds", input: { repo: "example-org/not-in-project" } }),
  });
  assert.equal(foreignRepoRes.status, 500);

  // 6. Operator-triggered refresh_builds populates GitHub Actions & Releases
  const fetchRes = await fetch(endpoint("action"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ actionName: "refresh_builds", input: {} }),
  });
  assert.equal(fetchRes.status, 200);
  assert.equal(ghFetchCalls, 2); // run list + release list

  const stateAfter = await fetch(endpoint("state")).then((r) => r.json());
  assert.equal(stateAfter.fleet.overview.repos[0].builds.status, "fetched");
  assert.equal(stateAfter.fleet.overview.repos[0].builds.passedCount, 1);
  assert.equal(stateAfter.fleet.overview.repos[0].releases.latest.tagName, "v1.0.0");

  // 7. Closing panel tears down fleet polling cleanly
  await runtime.closeInstance("ov-panel");
  assert.equal(fleetService.isPolling(), false);
});

test("OverviewWorkspace compiles and renders populated, empty, and error states cleanly with real Preact htm", () => {
  const appUrl = new URL("../runtime/web/app.mjs", import.meta.url).href;
  const preactUrl = new URL("../runtime/canvas-kit/vendor/preact-htm-standalone.mjs", import.meta.url).href;
  const result = spawnSync(process.execPath, ["--experimental-vm-modules", "--input-type=module", "-e", `
    import { readFile } from "node:fs/promises";
    import { SourceTextModule, SyntheticModule } from "node:vm";
    const { html } = await import(${JSON.stringify(preactUrl)});
    let capturedView = null;
    const kit = new SyntheticModule(["html", "mountCanvas", "useState", "Icon"], function () {
      this.setExport("html", html);
      this.setExport("mountCanvas", ({ view }) => { capturedView = view; });
      this.setExport("useState", (initial) => [initial, () => {}]);
      this.setExport("Icon", ({ name }) => html\`<span data-icon=\${name}></span>\`);
    });
    const modules = new Map();
    const resolveLocal = async (specifier, referencingModule) => {
      if (specifier === "/kit/core-client.mjs" || specifier === "/kit/icons.mjs") return kit;
      const url = new URL(specifier, referencingModule.identifier);
      if (!modules.has(url.href)) {
        modules.set(url.href, new SourceTextModule(await readFile(url, "utf8"), { identifier: url.href }));
      }
      return modules.get(url.href);
    };
    const appUrl = ${JSON.stringify(appUrl)};
    const app = new SourceTextModule(await readFile(new URL(appUrl), "utf8"), { identifier: appUrl });
    await app.link(resolveLocal);
    await app.evaluate();

    function collectText(vnode, acc = []) {
      if (vnode == null || typeof vnode === "boolean") return acc;
      if (typeof vnode === "string" || typeof vnode === "number") { acc.push(String(vnode)); return acc; }
      if (Array.isArray(vnode)) { for (const c of vnode) collectText(c, acc); return acc; }
      if (typeof vnode.type === "function") {
        return collectText(vnode.type({ ...(vnode.props || {}), children: vnode.props?.children }), acc);
      }
      if (vnode.props?.children !== undefined) collectText(vnode.props.children, acc);
      return acc;
    }

    const populated = {
      sessionId: "coord-1",
      revision: 3,
      activeScope: "overview",
      source: { status: "live", lastRefresh: "2026-12-16T10:00:00Z" },
      fleet: {
        revision: 2,
        lastRefresh: "2026-12-16T10:00:00Z",
        summary: { totalSessions: 2, busy: 1, waiting: 1, attention: 1, idle: 0, totalProjects: 1 },
        overview: {
          identity: { ownershipMode: "self", coordinatorId: "coord-1", coordinatorTitle: "Sample Project", dbStatus: "ok" },
          signals: {
            workstream: { total: 3, activeTotal: 2, done: 1, readyToMerge: 0, inProgress: 1, blocked: 0, queued: 0, cancelled: 1, percent: 50, truncated: false },
            workers: { busy: 1, waiting: 1, idle: 0, total: 2, maxParallelRaw: "4", maxParallelCap: 4, mode: "autopilot", activeWorkers: [{ id: "w1", title: "Worker 1", activity: "busy" }] },
            ci: { prPassed: 1, prFailed: 0, prPending: 0, prUnknown: 0, openPrCount: 1, runPassed: 2, runFailed: 0, runRunning: 0, runPending: 0, totalRuns: 2, passRate: 100, githubFetchedCount: 1, totalGithubRepos: 1, lastGithubFetchAt: "2026-12-16T09:58:00Z", recentRuns: [{ id: "r1", name: "CI", outcome: "passed", repo: "example-org/core-app" }] },
            releaseGate: { policy: "auto", frozen: false, freezeReason: null, activeP0Count: 0, latestVersion: "v2.8.1", latestVersionSource: "github_release", latestVersionRepo: "example-org/core-app", commitsSinceTag: 3 },
            attentionCount: 1,
          },
          queue: {
            hasTable: true,
            truncated: false,
            items: [
              { id: "Q-01", title: "Build overview", kind: "feature", priority: "P0", targetRepo: "example-org/core-app", ratchet: true, status: "in_progress", dependencyStates: [{ id: "Q-00", status: "done", resolved: true }], issueRef: "example-org/core-app#411", issueUrl: "https://github.com/example-org/core-app/issues/411", ownerSession: { id: "w1", title: "Worker 1", activity: "busy" } },
              { id: "Q-99", title: "Old task", kind: "feature", priority: "P2", status: "cancelled", dependencyStates: [] },
            ],
          },
          releaseTracks: [{
            id: "build:12", label: "Build 12", current: true, status: "in_progress", repos: ["example-org/core-app"],
            progress: { done: 0, total: 1, percent: 0, unit: "queue_items" },
            queueItems: [{ id: "Q-01", title: "Build overview", status: "in_progress" }],
            sessions: [{ id: "w1", title: "Worker 1", branch: "release/build-12", activity: "busy", awaitingOperator: false, taskProgress: { done: 2, total: 4, percent: 50 }, prs: [{ url: "https://github.com/example-org/core-app/pull/412", reference: "example-org/core-app#412", ciStatus: "passed" }], deepLink: "ghapp://sessions/w1" }],
          }],
          repos: [{
            key: "example-org/core-app", repo: "example-org/core-app", name: "example-org/core-app", defaultBranch: "main", hasLocalPath: true,
            repoUrl: "https://github.com/example-org/core-app", actionsUrl: "https://github.com/example-org/core-app/actions", releasesUrl: "https://github.com/example-org/core-app/releases", newSessionDeepLink: "ghapp://session/new?repo=example-org%2Fcore-app",
            git: { available: true, branch: "main", dirtyCount: 0, ahead: 1, behind: 0, headShortSha: "a1b2c3d4", headCommittedAt: "2026-12-16T09:00:00Z", latestTag: "v2.8.1", commitsSinceTag: 3 },
            openPrs: [{ url: "https://github.com/example-org/core-app/pull/412", reference: "example-org/core-app#412", ciStatus: "passed" }],
            sessions: [{ id: "w1", title: "Worker 1", activity: "busy" }],
            builds: { status: "fetched", fetchedAt: "2026-12-16T09:58:00Z", runs: [{ id: "1", name: "CI", title: "ok", outcome: "passed", url: "https://github.com/example-org/core-app/actions/runs/1" }], passedCount: 1, failedCount: 0 },
            releases: { status: "fetched", latest: { tagName: "v2.8.1", url: "https://github.com/example-org/core-app/releases/tag/v2.8.1" }, items: [] },
          }],
          cadences: [{ id: "a1", name: "Manager sweep", kind: "project_automation", source: "host", cadenceLabel: "every 30m", status: "enabled", nextRunAt: "2026-12-16T10:30:00Z", recentRuns: [{ outcome: "passed" }] }],
          newAutomationDeepLink: "ghapp://automations/new",
          settings: { configured: true, omittedKeyCount: 1, values: { deliveryMode: "pr", mergePolicy: "ask", issueTracking: "auto", prCopilotReview: "auto", maxParallelWorkers: "4", releaseFreeze: "auto", releaseOrchestration: "auto", activeReleaseScope: "Build 12", localPushPolicy: "auto-push", workerMode: "autopilot", workerAgent: "sample:dev", modelRouting: { worker: { model: "gpt-sample", reasoningEffort: "high" } }, prReviewers: ["octocat"], acceptedUnverifiedUiPlatforms: [] } },
          velocity: { hasData: true, days: [{ date: "2026-12-15", label: "Dec 15", completedItems: 1, buildsPassed: 2, buildsFailed: 0 }, { date: "2026-12-16", label: "Dec 16", completedItems: 2, buildsPassed: 3, buildsFailed: 1 }] },
        },
      },
    };

    const emptyLocked = {
      sessionId: "standalone-1",
      revision: 1,
      activeScope: "overview",
      source: { status: "live" },
      fleet: {
        revision: 1,
        summary: { totalSessions: 0, busy: 0, waiting: 0, attention: 0, idle: 0, totalProjects: 0 },
        overview: {
          identity: { ownershipMode: "coordinator", coordinatorId: "coord-1", coordinatorTitle: "Core", coordinatorDeepLink: "ghapp://sessions/coord-1", dbStatus: "locked", dbError: "SQLITE_BUSY" },
          signals: { workstream: { total: 0, activeTotal: 0, done: 0, readyToMerge: 0, inProgress: 0, blocked: 0, queued: 0, percent: null }, workers: { busy: 0, waiting: 0, idle: 0, total: 0, activeWorkers: [] }, ci: { openPrCount: 0, totalRuns: 0, passRate: null, githubFetchedCount: 0, totalGithubRepos: 0, recentRuns: [] }, releaseGate: { policy: null, frozen: false }, attentionCount: 0 },
          queue: { hasTable: false, items: [] },
          repos: [],
          cadences: [],
          settings: { configured: false, omittedKeyCount: 0, values: null },
          velocity: { hasData: false, days: [] },
        },
      },
    };

    const popText = collectText(capturedView({ state: populated, invoke: async () => {}, connected: true })).join(" ");
    const emptyText = collectText(capturedView({ state: emptyLocked, invoke: async () => {}, connected: true })).join(" ");
    console.log(JSON.stringify({ popText, emptyText }));
  `], { encoding: "utf8", timeout: 10000, windowsHide: true });

  assert.equal(result.status, 0, result.stderr || result.error?.message);
  const parsedOut = JSON.parse(result.stdout);
  const popText = parsedOut.popText.replace(/\s+/g, " ");
  const emptyText = parsedOut.emptyText.replace(/\s+/g, " ");
  assert.match(popText, /Sample Project/);
  assert.match(popText, /Sync GitHub/);
  assert.doesNotMatch(popText, /Session coord-1/);
  assert.doesNotMatch(popText, /\brev \d+\b/);
  assert.match(popText, /50%/);
  assert.match(popText, /Freeze: AUTO · Clear/);
  assert.match(popText, /1 item needs operator attention/);
  assert.match(popText, /Q-01/);
  assert.match(popText, /Releases & child sessions/);
  assert.match(popText, /Build 12/);
  assert.match(popText, /Build details\s*\(1 task\)/);
  assert.match(popText, /release\/build-12/);
  assert.match(popText, /Build overview/);
  assert.match(popText, /example-org\/core-app/);
  assert.match(popText, /Manager sweep/);
  assert.match(popText, /Release orchestration/);
  assert.match(popText, /Active release scope/);
  assert.match(popText, /Rerun setup/);
  assert.match(popText, /non-allowlisted key omitted/);
  assert.match(popText, /Cancelled items \(\s*1\s*\)/);

  assert.match(emptyText, /Core/);
  assert.doesNotMatch(emptyText, /Showing Project Overview owned by coordinator/);
  assert.doesNotMatch(emptyText, /Open coordinator/);
  assert.doesNotMatch(emptyText, /Releases & child sessions/);
  assert.match(emptyText, /Project database locked\s*:\s*SQLITE_BUSY/);
  assert.match(emptyText, /Run setup/);
  assert.match(emptyText, /No project_queue table found/);
  assert.match(emptyText, /No project_config found/);
  assert.match(emptyText, /No repositories attached/);
});

test("unconfigured overview fails closed to empty sessions when hostSessionId is null or empty", async (t) => {
  const home = makeTempDir(t, "copilot-home-unconf-");
  for (const hostSessionId of [null, "", "   "]) {
    let probedTargets = [];
    const fleetService = createFleetService({
      hostSessionId,
      pollIntervalMs: 60000,
      executeHostTool: async (name) => {
        if (name === "list_repositories") return [];
        if (name === "list_sessions_and_chats") {
          return [
            { id: "other-1", name: "Unrelated Session 1", repo_full_name: "example-org/unrelated-a" },
            { id: "other-2", name: "Unrelated Session 2", repo_full_name: "example-org/unrelated-b" },
          ];
        }
        if (name === "get_sessions_status") {
          return [
            {
              id: "other-1",
              activity: "waiting",
              awaiting_input: { request_id: "req-1", prompt: "Need answer", questions: [{ id: "q1", question: "Continue?" }] },
            },
          ];
        }
        return [];
      },
      workerClient: {
        scan: async (opts) => readLocalFleetSnapshot({ copilotHome: home, ...opts }),
        stop: async () => {},
        isRunning: () => false,
      },
      repoProbe: {
        probeMany: async (targets) => {
          probedTargets = targets;
          return new Map();
        },
        abort: () => {},
      },
    });
    t.after(() => fleetService.shutdown());

    fleetService.setViewerActive("panel-unconf", true);
    fleetService.setOverviewActive(true);
    await fleetService.refreshFleet({ force: true });
    const snap = fleetService.snapshot();

    assert.equal(snap.overview.identity.ownershipMode, "unconfigured");
    assert.equal(snap.overview.identity.scopedSessionCount, 0);
    assert.deepEqual(snap.overview.identity.scopedSessionIds, []);
    assert.equal(snap.overview.signals.attentionCount, 0);
    assert.deepEqual(snap.overview.repos, []);
    assert.deepEqual(probedTargets, []);
  }
});

test("reconciling conflicting PR headRefOid with a null observedAtMs keeps ciStatus unknown in every session order", () => {
  const nowMs = Date.parse("2026-12-16T12:00:00Z");
  const prUrl = "https://github.com/example-org/core-app/pull/88";
  const headOld = "a".repeat(40);
  const headNew = "b".repeat(40);

  const sessionTimestampedOld = {
    id: "s-old",
    title: "Build 15 old cache",
    repo: "example-org/core-app",
    branch: "release/build-15",
    activity: "idle",
    taskProgress: { done: 1, total: 1, percent: 100, truncated: false },
    prs: [{
      url: prUrl,
      reference: "example-org/core-app#88",
      state: "OPEN",
      headRefOid: headOld,
      observedAtMs: nowMs - 60_000,
      ciStatus: "passed",
      ciPassed: 5,
      ciTotal: 5,
    }],
  };
  const sessionUntimestampedNew = {
    id: "s-new",
    title: "Build 15 fresh push",
    repo: "example-org/core-app",
    branch: "release/build-15",
    activity: "idle",
    taskProgress: { done: 1, total: 1, percent: 100, truncated: false },
    prs: [{
      url: prUrl,
      reference: "example-org/core-app#88",
      state: "OPEN",
      headRefOid: headNew,
      observedAtMs: null,
      ciStatus: "unknown",
      ciPassed: null,
      ciTotal: null,
    }],
  };
  const sessionTimestampedNewerOldHead = {
    ...sessionTimestampedOld,
    id: "s-old-2",
    prs: [{ ...sessionTimestampedOld.prs[0], observedAtMs: nowMs - 10_000 }],
  };
  const sessionTimestampedNullHead = {
    ...sessionTimestampedOld,
    id: "s-null-head",
    prs: [{ ...sessionTimestampedOld.prs[0], headRefOid: null }],
  };

  for (const orderedSessions of [
    [sessionTimestampedOld, sessionUntimestampedNew],
    [sessionUntimestampedNew, sessionTimestampedOld],
    [sessionTimestampedOld, sessionUntimestampedNew, sessionTimestampedNewerOldHead],
    [sessionTimestampedNullHead, sessionTimestampedOld, sessionUntimestampedNew],
    [sessionUntimestampedNew, sessionTimestampedNullHead, sessionTimestampedOld],
  ]) {
    const ov = buildProjectOverview({
      ownership: { mode: "self", dbStatus: "ok" },
      projectQueue: {
        hasTable: true,
        truncated: false,
        items: [{ id: "Q-15", title: "Cut Build 15", kind: "release", targetRepo: "example-org/core-app", status: "ready_to_merge", dependsOn: [] }],
      },
      repositories: [{ id: "r1", github_repo: "example-org/core-app", default_branch: "main", in_this_project: true }],
      sessions: orderedSessions,
      projectScoped: true,
      now: () => nowMs,
    });
    const openPr = ov.repos[0].openPrs[0];
    assert.equal(openPr.headRefOid, null);
    assert.equal(openPr.ciStatus, "unknown");
    assert.equal(openPr.ciPassed, null);
    assert.equal(openPr.ciTotal, null);
    assert.equal(ov.signals.ci.prPassed, 0);
    assert.equal(ov.signals.ci.prUnknown, 1);
    // Reconciled unknown CI must also prevent release track from claiming ready_to_ship
    assert.equal(ov.releaseTracks.find((tr) => tr.id === "example-org/core-app::build:15").status, "in_progress");
  }

  // Non-conflicting same head with one null observedAtMs still trusts the verified timestamped observation
  const sameHeadOv = buildProjectOverview({
    ownership: { mode: "self", dbStatus: "ok" },
    repositories: [{ id: "r1", github_repo: "example-org/core-app", default_branch: "main", in_this_project: true }],
    sessions: [
      sessionTimestampedOld,
      { ...sessionUntimestampedNew, prs: [{ ...sessionUntimestampedNew.prs[0], headRefOid: headOld }] },
    ],
    projectScoped: true,
    now: () => nowMs,
  });
  assert.equal(sameHeadOv.repos[0].openPrs[0].ciStatus, "passed");
  assert.equal(sameHeadOv.signals.ci.prPassed, 1);

  // Two timestamped conflicting heads still allow the strictly newer verified observation to win
  const bothTimestampedOv = buildProjectOverview({
    ownership: { mode: "self", dbStatus: "ok" },
    repositories: [{ id: "r1", github_repo: "example-org/core-app", default_branch: "main", in_this_project: true }],
    sessions: [
      sessionTimestampedOld,
      { ...sessionUntimestampedNew, prs: [{ ...sessionUntimestampedNew.prs[0], observedAtMs: nowMs - 5_000, ciStatus: "failed", ciPassed: 3, ciTotal: 5 }] },
    ],
    projectScoped: true,
    now: () => nowMs,
  });
  assert.equal(bothTimestampedOv.repos[0].openPrs[0].ciStatus, "failed");
  assert.equal(bothTimestampedOv.signals.ci.prFailed, 1);
});

test("release-tracks module exports buildReleaseTracks and extractReleaseIdentity directly and via project-overview re-exports", () => {
  assert.equal(buildReleaseTracks, reExportedBuildReleaseTracks);
  assert.equal(directExtractReleaseIdentity, extractReleaseIdentity);

  const tracks = buildReleaseTracks({
    queueItems: [
      { id: "Q-20", title: "Release 3.0.0", kind: "release", priority: "P1", targetRepo: "example-org/core-app", status: "in_progress", dependsOn: ["Q-21"] },
      { id: "Q-21", title: "Harden installer", kind: "feature", priority: "P1", targetRepo: "example-org/core-app", status: "done", dependsOn: [] },
    ],
    sessions: [],
    repos: [],
    ownerQueueVerified: true,
  });
  assert.equal(tracks.length, 1);
  assert.equal(tracks[0].id, "example-org/core-app::release:3.0.0");
  assert.equal(tracks[0].status, "in_progress");
  assert.deepEqual(tracks[0].progress, { done: 1, total: 2, percent: 50, unit: "queue_items" });
});

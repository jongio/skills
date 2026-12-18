import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import {
  compareSnapshots,
  loadSnapshot,
  main,
  normalizeProfile,
  sanitizeSnapshot,
  saveSnapshot,
  snapshotPathForProfile,
  stableJson,
} from "../scripts/baseline-store.mjs";

const BASELINE = {
  schemaVersion: 1,
  profile: "home-lab",
  capturedAt: "2026-10-01T12:00:00.000Z",
  context: {
    os: "windows",
    powerSource: "ac",
    vpnActive: false,
    proxyActive: false,
    routerVendor: "unifi",
  },
  wan: {
    downloadMbps: 340,
    uploadMbps: 310,
    gatewayPingIdleMs: 4.5,
    gatewayPingLoadedMs: 28,
    publicPingIdleMs: 12,
    publicPingLoadedMs: 95,
    jitterMs: 8.2,
    packetLossPct: 0.5,
    dnsRouterMs: 48,
    dnsPublicMs: 11,
    ipv6Enabled: false,
    ipv6RoutablePrefix: false,
  },
  wifi: {
    band: "5GHz",
    channel: 52,
    widthMhz: 80,
    phyRxMbps: 650,
    phyTxMbps: 520,
    rssiDbm: -66,
    congestionScore: 7.5,
  },
  infrastructure: {
    devicesTotal: 4,
    devicesOnline: 4,
    meshedAps: [{ label: "office-ap", parentLabel: "hall-ap", uplinkRssiDbm: -68, onDfs: true }],
    legacyClientsConnected: 3,
    totalClientsConnected: 18,
  },
  findings: [
    {
      id: "dfs-mesh-parent",
      severity: "High",
      category: "wifi",
      state: "open",
      evidenceState: "Verified",
      summary: "Mesh parent AP operates on DFS channel 52.",
    },
    {
      id: "slow-router-dns",
      severity: "Medium",
      category: "wan",
      state: "open",
      evidenceState: "Verified",
      summary: "Router DNS adds 37 ms over public resolver.",
    },
    {
      id: "switch-stp-priority",
      severity: "Low",
      category: "lan",
      state: "open",
      evidenceState: "Verified",
      summary: "Core switch uses default RSTP priority.",
    },
  ],
};

const IMPROVED_CURRENT = {
  ...BASELINE,
  capturedAt: "2026-10-01T13:00:00.000Z",
  wan: {
    ...BASELINE.wan,
    downloadMbps: 860,
    uploadMbps: 820,
    gatewayPingIdleMs: 1.8,
    gatewayPingLoadedMs: 6.2,
    publicPingIdleMs: 9.5,
    publicPingLoadedMs: 19,
    jitterMs: 1.4,
    packetLossPct: 0,
    dnsRouterMs: 12,
    dnsPublicMs: 10,
    ipv6Enabled: false,
    ipv6RoutablePrefix: false,
  },
  wifi: {
    ...BASELINE.wifi,
    channel: 149,
    phyRxMbps: 1201,
    phyTxMbps: 1080,
    rssiDbm: -56,
    congestionScore: 1.5,
  },
  infrastructure: {
    devicesTotal: 4,
    devicesOnline: 4,
    meshedAps: [{ label: "office-ap", parentLabel: "hall-ap", uplinkRssiDbm: -56, onDfs: false }],
    legacyClientsConnected: 3,
    totalClientsConnected: 18,
  },
  findings: [
    {
      id: "dfs-mesh-parent",
      severity: "High",
      category: "wifi",
      state: "resolved",
      evidenceState: "Verified",
      summary: "Mesh parent moved to non-DFS channel 149.",
    },
    {
      id: "slow-router-dns",
      severity: "Medium",
      category: "wan",
      state: "resolved",
      evidenceState: "Verified",
      summary: "Router DNS matches public resolver within 2 ms.",
    },
    {
      id: "switch-stp-priority",
      severity: "Low",
      category: "lan",
      state: "open",
      evidenceState: "Verified",
      summary: "Core switch uses default RSTP priority.",
    },
  ],
};

test("normalizeProfile and snapshotPathForProfile enforce safe slugs and OS cache conventions", () => {
  assert.equal(normalizeProfile("home-lab"), "home-lab");
  assert.throws(() => normalizeProfile("../escape"), /lowercase alphanumeric slug/);
  assert.throws(() => normalizeProfile("Bad_Name"), /lowercase alphanumeric slug/);
  assert.throws(() => normalizeProfile("-leading"), /lowercase alphanumeric slug/);

  assert.equal(
    snapshotPathForProfile("home-lab", {
      platform: "win32",
      env: { LOCALAPPDATA: "C:\\AppLocal" },
      home: "C:\\ExampleHome",
    }),
    "C:\\AppLocal\\network-doctor\\cache\\home-lab.json",
  );
  assert.equal(
    snapshotPathForProfile("home-lab", { platform: "darwin", env: {}, home: "/home/sample" }),
    "/home/sample/Library/Caches/network-doctor/home-lab.json",
  );
  assert.equal(
    snapshotPathForProfile("home-lab", {
      platform: "linux",
      env: { XDG_CACHE_HOME: "/tmp/xdg" },
      home: "/home/sample",
    }),
    "/tmp/xdg/network-doctor/home-lab.json",
  );
  assert.throws(
    () => snapshotPathForProfile("home-lab", { cacheRoot: "relative/path" }),
    /must be an absolute path/,
  );
});

test("sanitizeSnapshot rejects credentials, personal paths, unredacted MACs, and bad timestamps", () => {
  const clean = sanitizeSnapshot(BASELINE, "home-lab");
  assert.equal(clean.profile, "home-lab");
  assert.equal(stableJson(clean).includes('"profile": "home-lab"'), true);

  // Synthetic RFC 7042 MAC is allowed
  const withSyntheticMac = sanitizeSnapshot({
    ...BASELINE,
    findings: [
      {
        id: "mac-test",
        severity: "Low",
        state: "open",
        evidenceState: "Verified",
        summary: "Synthetic BSSID 00:00:5E:00:53:01 observed.",
      },
    ],
  });
  assert.equal(withSyntheticMac.findings.length, 1);

  assert.throws(
    () => sanitizeSnapshot({ ...BASELINE, routerPassword: "secret" }),
    /Refusing credential-shaped key/,
  );
  assert.throws(
    () =>
      sanitizeSnapshot({
        ...BASELINE,
        findings: [
          { id: "leak", severity: "Low", state: "open", evidenceState: "Verified", summary: "Authorization: Bearer abcdefghijklmnopqrstuv" },
        ],
      }),
    /sensitive secret or personal path/,
  );
  const samplePathLeak = ["", "Users", "sample-user", "wifi.txt"].join("/");
  assert.throws(
    () =>
      sanitizeSnapshot({
        ...BASELINE,
        findings: [
          { id: "path-leak", severity: "Low", state: "open", evidenceState: "Verified", summary: `Log at ${samplePathLeak}` },
        ],
      }),
    /sensitive secret or personal path/,
  );
  assert.throws(
    () =>
      sanitizeSnapshot({
        ...BASELINE,
        findings: [
          { id: "mac-leak", severity: "Low", state: "open", evidenceState: "Verified", summary: "Real AP aa:bb:cc:dd:ee:ff" },
        ],
      }),
    /unredacted MAC address/,
  );
  assert.throws(
    () => sanitizeSnapshot({ ...BASELINE, capturedAt: "2099-01-01T00:00:00.000Z" }),
    /more than 24 hours in the future/,
  );
  assert.throws(() => sanitizeSnapshot({ ...BASELINE, schemaVersion: 99 }), /Unsupported snapshot/);
  assert.throws(() => sanitizeSnapshot(BASELINE, "other-site"), /does not match requested profile/);
  assert.throws(
    () => sanitizeSnapshot(JSON.parse('{"__proto__":{"x":1},"profile":"home-lab"}')),
    /Forbidden key/,
  );
  assert.throws(() => sanitizeSnapshot("not-object"), /must be a JSON object/);
  assert.throws(() => sanitizeSnapshot({ ...BASELINE, capturedAt: "not-a-date" }), /valid ISO timestamp/);
  assert.throws(
    () => sanitizeSnapshot({ ...BASELINE, wan: { ...BASELINE.wan, downloadMbps: -5 } }),
    /finite number between/,
  );
  assert.throws(
    () => sanitizeSnapshot({ ...BASELINE, wan: { ...BASELINE.wan, ipv6Enabled: "yes" } }),
    /must be a boolean/,
  );
  assert.throws(
    () => sanitizeSnapshot({ ...BASELINE, context: { os: 123 } }),
    /must be a string/,
  );
  assert.throws(
    () => sanitizeSnapshot({ ...BASELINE, findings: [{ severity: "High" }] }),
    /id is required/,
  );
  assert.throws(
    () => sanitizeSnapshot({ ...BASELINE, findings: [{ id: "x", severity: "Extreme" }] }),
    /Invalid finding severity/,
  );
  assert.throws(
    () => sanitizeSnapshot({ ...BASELINE, findings: [{ id: "x", state: "unknown" }] }),
    /Invalid finding state/,
  );
  assert.throws(
    () => sanitizeSnapshot({ ...BASELINE, findings: [{ id: "x", evidenceState: "Guessed" }] }),
    /Invalid finding evidenceState/,
  );
});

test("compareSnapshots handles unchanged, mixed, incomplete, ipv6-healthy, and unverified findings verdicts", () => {
  const unchanged = compareSnapshots(IMPROVED_CURRENT, IMPROVED_CURRENT);
  assert.equal(unchanged.verdict, "unchanged");

  const empty = { schemaVersion: 1, profile: "home-lab", capturedAt: "2026-10-01T12:00:00.000Z" };
  const incomplete = compareSnapshots(empty, empty);
  assert.equal(incomplete.verdict, "incomplete");
  assert.equal(incomplete.verification.meshUplinksHealthy, true);

  const ipv6Healthy = compareSnapshots(IMPROVED_CURRENT, {
    ...IMPROVED_CURRENT,
    wan: { ...IMPROVED_CURRENT.wan, ipv6Enabled: true, ipv6RoutablePrefix: true },
  });
  assert.equal(ipv6Healthy.verification.ipv6PrefixHealthy, true);
  assert.equal(ipv6Healthy.rollbackRecommended, false);

  const mixedCurrent = {
    ...IMPROVED_CURRENT,
    wan: { ...IMPROVED_CURRENT.wan, downloadMbps: 920, uploadMbps: 780 },
    findings: [
      { ...IMPROVED_CURRENT.findings[0], evidenceState: "Not verified" },
    ],
  };
  const mixed = compareSnapshots(IMPROVED_CURRENT, mixedCurrent);
  assert.equal(mixed.verdict, "mixed");
  assert.equal(mixed.findingsDelta.find((f) => f.id === "dfs-mesh-parent").status, "Not reverified");
});

test("saveSnapshot and loadSnapshot persist deterministic atomic JSON", async (t) => {
  const cacheRoot = await mkdtemp(path.join(tmpdir(), "baseline-store-"));
  t.after(() => rm(cacheRoot, { recursive: true, force: true }));

  const missing = await loadSnapshot("home-lab", { cacheRoot });
  assert.equal(missing.found, false);

  const saved = await saveSnapshot("home-lab", BASELINE, { cacheRoot });
  assert.equal(saved.saved, true);

  const rawText = await readFile(saved.path, "utf8");
  assert.equal(rawText, stableJson(saved.snapshot));

  const loaded = await loadSnapshot("home-lab", { cacheRoot });
  assert.equal(loaded.found, true);
  assert.deepEqual(loaded.snapshot, saved.snapshot);
});

test("compareSnapshots reports verified improvements and triggers rollback on failed post-change gates", () => {
  const improved = compareSnapshots(BASELINE, IMPROVED_CURRENT);
  assert.equal(improved.verdict, "improved");
  assert.equal(improved.rollbackRecommended, false);
  assert.equal(improved.verification.allDevicesOnline, true);
  assert.equal(improved.verification.meshUplinksHealthy, true);
  assert.equal(improved.verification.legacyClientsReconnected, true);
  assert.equal(improved.verification.ipv6PrefixHealthy, true);
  assert.equal(improved.metrics.downloadMbps.direction, "improved");
  assert.equal(improved.metrics.bufferbloatDeltaMs.direction, "improved");
  assert.equal(improved.metrics.dnsRouterMs.direction, "improved");

  const byId = Object.fromEntries(improved.findingsDelta.map((f) => [f.id, f.status]));
  assert.equal(byId["dfs-mesh-parent"], "Resolved");
  assert.equal(byId["slow-router-dns"], "Resolved");
  assert.equal(byId["switch-stp-priority"], "Unchanged");

  // Regression case: AP offline, unhealthy mesh uplink, dropped legacy IoT, IPv6 without prefix, WAN speed drop, DNS regression
  const regressedCurrent = {
    ...IMPROVED_CURRENT,
    wan: {
      ...IMPROVED_CURRENT.wan,
      downloadMbps: 210,
      dnsRouterMs: 85,
      ipv6Enabled: true,
      ipv6RoutablePrefix: false,
    },
    infrastructure: {
      devicesTotal: 4,
      devicesOnline: 3,
      meshedAps: [{ label: "office-ap", parentLabel: "hall-ap", uplinkRssiDbm: -71, onDfs: true }],
      legacyClientsConnected: 1,
      totalClientsConnected: 15,
    },
    findings: [
      {
        id: "ipv6-no-prefix",
        severity: "High",
        category: "wan",
        state: "open",
        evidenceState: "Verified",
        summary: "ISP delegated no routable IPv6 prefix.",
      },
      {
        id: "slow-router-dns",
        severity: "High",
        category: "wan",
        state: "open",
        evidenceState: "Verified",
        summary: "Router DNS latency regressed.",
      },
    ],
  };

  const regressed = compareSnapshots(BASELINE, regressedCurrent);
  assert.equal(regressed.verdict, "regressed");
  assert.equal(regressed.rollbackRecommended, true);
  const triggerChecks = regressed.rollbackTriggers.map((t) => t.check).sort();
  assert.deepEqual(triggerChecks, [
    "allDevicesOnline",
    "dnsRouterMs",
    "downloadMbps",
    "ipv6PrefixHealthy",
    "legacyClientsReconnected",
    "meshUplinksHealthy",
  ]);

  const regressedDelta = Object.fromEntries(regressed.findingsDelta.map((f) => [f.id, f.status]));
  assert.equal(regressedDelta["ipv6-no-prefix"], "Added");
  assert.equal(regressedDelta["slow-router-dns"], "Changed");
  assert.equal(regressedDelta["dfs-mesh-parent"], "Not reverified");
});

test("CLI main supports path, save, load, compare (saved and bundled), help, and error handling", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "baseline-cli-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const cacheRoot = path.join(dir, "cache");
  const baseFile = path.join(dir, "base.json");
  const currFile = path.join(dir, "curr.json");
  const pairFile = path.join(dir, "pair.json");
  await writeFile(baseFile, JSON.stringify(BASELINE), "utf8");
  await writeFile(currFile, JSON.stringify(IMPROVED_CURRENT), "utf8");
  await writeFile(pairFile, JSON.stringify({ baseline: BASELINE, current: IMPROVED_CURRENT }), "utf8");

  const runCli = async (argv) => {
    let out = "";
    const code = await main(argv, { stdout: { write: (c) => { out += c; } } });
    return { code, out };
  };

  const pathRes = await runCli(["path", "--profile", "home-lab", "--cache-root", cacheRoot]);
  assert.equal(pathRes.code, 0);
  assert.equal(JSON.parse(pathRes.out).profile, "home-lab");

  const saveRes = await runCli(["save", "--profile", "home-lab", "--input", baseFile, "--cache-root", cacheRoot]);
  assert.equal(saveRes.code, 0);
  assert.equal(JSON.parse(saveRes.out).saved, true);

  const loadRes = await runCli(["load", "--profile", "home-lab", "--cache-root", cacheRoot]);
  assert.equal(loadRes.code, 0);
  assert.equal(JSON.parse(loadRes.out).found, true);

  const compareSaved = await runCli(["compare", "--profile", "home-lab", "--input", currFile, "--cache-root", cacheRoot]);
  assert.equal(compareSaved.code, 0);
  assert.equal(JSON.parse(compareSaved.out).verdict, "improved");

  const compareExplicit = await runCli(["compare", "--profile", "home-lab", "--baseline", baseFile, "--input", currFile]);
  assert.equal(compareExplicit.code, 0);
  assert.equal(JSON.parse(compareExplicit.out).verdict, "improved");

  const comparePair = await runCli(["compare", "--profile", "home-lab", "--input", pairFile]);
  assert.equal(comparePair.code, 0);
  assert.equal(JSON.parse(comparePair.out).verdict, "improved");

  assert.equal((await runCli(["--help"])).code, 0);
  assert.equal((await runCli([])).code, 1);
  await assert.rejects(() => runCli(["save", "--profile", "home-lab"]), /save requires --input/);
  await assert.rejects(() => runCli(["compare", "--profile", "home-lab"]), /compare requires --input/);
  await assert.rejects(() => runCli(["compare", "--profile", "missing-site", "--input", currFile, "--cache-root", cacheRoot]), /No saved baseline/);
  await assert.rejects(() => runCli(["--bad-flag"]), /Unknown option/);
  await assert.rejects(() => runCli(["path", "--profile"]), /requires a value/);
});

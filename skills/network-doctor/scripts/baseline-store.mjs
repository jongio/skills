#!/usr/bin/env node

import { randomBytes } from "node:crypto";
import { constants, lstat, mkdir, open, rename, rm, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, posix, resolve, win32 } from "node:path";
import { fileURLToPath } from "node:url";

export const SCHEMA_VERSION = 1;
export const MAX_SNAPSHOT_BYTES = 1024 * 1024;
const MAX_FUTURE_SKEW_MS = 24 * 60 * 60 * 1000;
const BLOCKED_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const PROFILE_RE = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;
const SENSITIVE_KEY_RE = /(?:password|passphrase|psk|cookie|token|secret|api[-_]?key|authorization|session|credential)/i;
const SENSITIVE_TEXT_PATTERNS = [
  /(?:authorization|proxy-authorization|cookie|set-cookie)\s*:/i,
  /\b(?:api[_ -]?key|access[_ -]?token|client[_ -]?secret|password|passphrase|psk)\s*[=:]/i,
  /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]+/,
  /\b(?:Basic|Bearer)\s+[A-Za-z0-9+/._-]{16,}={0,2}/,
  /[A-Za-z]:\\Users\\[^\s"'\\]+/i,
  /(?:^|[\s"'(=])\/Users\/[A-Za-z0-9._-]+/,
];
const MAC_ADDRESS_RE = /\b([0-9a-f]{2}(?::[0-9a-f]{2}){5})\b/gi;
const SYNTHETIC_MAC_RE = /^00:00:5e:00:53:[0-9a-f]{2}$/i;
const FINDING_STATES = new Set(["open", "resolved", "accepted-risk"]);
const EVIDENCE_STATES = new Set([
  "Verified",
  "Corroborated",
  "Inferred",
  "Not verified",
  "Not applicable",
]);
const SEVERITIES = new Set(["Critical", "High", "Medium", "Low", "Informational"]);

export function normalizeProfile(value) {
  if (typeof value !== "string" || !PROFILE_RE.test(value)) {
    throw new Error("profile must be a lowercase alphanumeric slug (1-64 chars, hyphens inside)");
  }
  return value;
}

export function snapshotPathForProfile(profile, options = {}) {
  const normalized = normalizeProfile(profile);
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const home = options.home ?? homedir();
  const pathApi = platform === "win32" ? win32 : posix;
  let root = options.cacheRoot;
  if (!root && platform === "win32") {
    root = pathApi.join(
      env.LOCALAPPDATA || pathApi.join(home, "AppData", "Local"),
      "network-doctor",
      "cache",
    );
  } else if (!root && platform === "darwin") {
    root = pathApi.join(home, "Library", "Caches", "network-doctor");
  } else if (!root) {
    root = pathApi.join(env.XDG_CACHE_HOME || pathApi.join(home, ".cache"), "network-doctor");
  }
  if (!pathApi.isAbsolute(root)) throw new Error("cache root must be an absolute path");
  return pathApi.join(root, `${normalized}.json`);
}

function stableSortValue(value) {
  if (Array.isArray(value)) return value.map((item) => stableSortValue(item));
  if (value && typeof value === "object") {
    const out = {};
    for (const key of Object.keys(value).sort()) {
      if (value[key] !== undefined) out[key] = stableSortValue(value[key]);
    }
    return out;
  }
  return value;
}

export function stableJson(value) {
  return `${JSON.stringify(stableSortValue(value), null, 2)}\n`;
}

function assertCleanValue(value, pathLabel = "snapshot", depth = 0) {
  if (depth > 16) throw new Error(`${pathLabel} exceeds maximum nesting depth`);
  if (typeof value === "string") {
    for (const pattern of SENSITIVE_TEXT_PATTERNS) {
      if (pattern.test(value)) {
        throw new Error(`${pathLabel} contains sensitive secret or personal path text`);
      }
    }
    for (const match of value.matchAll(MAC_ADDRESS_RE)) {
      if (!SYNTHETIC_MAC_RE.test(match[1])) {
        throw new Error(
          `${pathLabel} contains an unredacted MAC address; replace with a synthetic placeholder or device alias`,
        );
      }
    }
    return;
  }
  if (!value || typeof value !== "object") return;
  if (Array.isArray(value)) {
    if (value.length > 200) throw new Error(`${pathLabel} exceeds maximum array size`);
    for (let i = 0; i < value.length; i += 1) {
      assertCleanValue(value[i], `${pathLabel}[${i}]`, depth + 1);
    }
    return;
  }
  const keys = Object.keys(value);
  if (keys.length > 200) throw new Error(`${pathLabel} exceeds maximum key count`);
  for (const key of keys) {
    if (BLOCKED_KEYS.has(key)) throw new Error(`Forbidden key in snapshot: ${key}`);
    if (SENSITIVE_KEY_RE.test(key)) {
      throw new Error(`Refusing credential-shaped key in snapshot: ${key}`);
    }
    assertCleanValue(value[key], `${pathLabel}.${key}`, depth + 1);
  }
}

function optionalNumber(value, label, { min = -Infinity, max = Infinity } = {}) {
  if (value === undefined || value === null) return null;
  const num = Number(value);
  if (!Number.isFinite(num) || num < min || num > max) {
    throw new Error(`${label} must be a finite number between ${min} and ${max}`);
  }
  return Number(num.toFixed(2));
}

function optionalBoolean(value, label) {
  if (value === undefined || value === null) return null;
  if (typeof value !== "boolean") throw new Error(`${label} must be a boolean`);
  return value;
}

function optionalString(value, label, maxLength = 200) {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string" || value.length > maxLength) {
    throw new Error(`${label} must be a string up to ${maxLength} chars`);
  }
  return value.trim();
}

export function sanitizeSnapshot(raw, expectedProfile = null, nowMs = Date.now()) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("Snapshot must be a JSON object");
  }
  assertCleanValue(raw);
  const schemaVersion = raw.schemaVersion ?? SCHEMA_VERSION;
  if (schemaVersion !== SCHEMA_VERSION) {
    throw new Error(`Unsupported snapshot schemaVersion: ${schemaVersion}`);
  }
  const profile = normalizeProfile(raw.profile ?? expectedProfile);
  if (expectedProfile && profile !== normalizeProfile(expectedProfile)) {
    throw new Error(`Snapshot profile "${profile}" does not match requested profile "${expectedProfile}"`);
  }
  const capturedAt = typeof raw.capturedAt === "string" ? raw.capturedAt : new Date(nowMs).toISOString();
  const parsedTime = Date.parse(capturedAt);
  if (!Number.isFinite(parsedTime)) throw new Error("capturedAt must be a valid ISO timestamp");
  if (parsedTime > nowMs + MAX_FUTURE_SKEW_MS) {
    throw new Error("capturedAt cannot be more than 24 hours in the future");
  }

  const contextRaw = raw.context ?? {};
  const wanRaw = raw.wan ?? {};
  const wifiRaw = raw.wifi ?? {};
  const infraRaw = raw.infrastructure ?? {};
  const findingsRaw = Array.isArray(raw.findings) ? raw.findings : [];

  const meshedAps = Array.isArray(infraRaw.meshedAps)
    ? infraRaw.meshedAps.map((ap, index) => ({
        label: optionalString(ap?.label, `meshedAps[${index}].label`, 80) ?? `mesh-ap-${index + 1}`,
        parentLabel: optionalString(ap?.parentLabel, `meshedAps[${index}].parentLabel`, 80),
        uplinkRssiDbm: optionalNumber(ap?.uplinkRssiDbm, `meshedAps[${index}].uplinkRssiDbm`, { min: -100, max: -10 }),
        onDfs: optionalBoolean(ap?.onDfs, `meshedAps[${index}].onDfs`),
      }))
    : [];

  const findings = findingsRaw.map((item, index) => {
    const id = optionalString(item?.id, `findings[${index}].id`, 80);
    if (!id) throw new Error(`findings[${index}].id is required`);
    const severity = item?.severity ?? "Medium";
    if (!SEVERITIES.has(severity)) throw new Error(`Invalid finding severity: ${severity}`);
    const state = item?.state ?? "open";
    if (!FINDING_STATES.has(state)) throw new Error(`Invalid finding state: ${state}`);
    const evidenceState = item?.evidenceState ?? "Verified";
    if (!EVIDENCE_STATES.has(evidenceState)) {
      throw new Error(`Invalid finding evidenceState: ${evidenceState}`);
    }
    return {
      id,
      severity,
      category: optionalString(item?.category, `findings[${index}].category`, 40) ?? "general",
      state,
      evidenceState,
      summary: optionalString(item?.summary, `findings[${index}].summary`, 300) ?? "",
    };
  });

  const sanitized = {
    schemaVersion: SCHEMA_VERSION,
    profile,
    capturedAt: new Date(parsedTime).toISOString(),
    context: {
      os: optionalString(contextRaw.os, "context.os", 40),
      powerSource: optionalString(contextRaw.powerSource, "context.powerSource", 20),
      vpnActive: optionalBoolean(contextRaw.vpnActive, "context.vpnActive"),
      proxyActive: optionalBoolean(contextRaw.proxyActive, "context.proxyActive"),
      routerVendor: optionalString(contextRaw.routerVendor, "context.routerVendor", 60),
    },
    wan: {
      downloadMbps: optionalNumber(wanRaw.downloadMbps, "wan.downloadMbps", { min: 0, max: 100000 }),
      uploadMbps: optionalNumber(wanRaw.uploadMbps, "wan.uploadMbps", { min: 0, max: 100000 }),
      gatewayPingIdleMs: optionalNumber(wanRaw.gatewayPingIdleMs, "wan.gatewayPingIdleMs", { min: 0, max: 10000 }),
      gatewayPingLoadedMs: optionalNumber(wanRaw.gatewayPingLoadedMs, "wan.gatewayPingLoadedMs", { min: 0, max: 10000 }),
      publicPingIdleMs: optionalNumber(wanRaw.publicPingIdleMs, "wan.publicPingIdleMs", { min: 0, max: 10000 }),
      publicPingLoadedMs: optionalNumber(wanRaw.publicPingLoadedMs, "wan.publicPingLoadedMs", { min: 0, max: 10000 }),
      jitterMs: optionalNumber(wanRaw.jitterMs, "wan.jitterMs", { min: 0, max: 10000 }),
      packetLossPct: optionalNumber(wanRaw.packetLossPct, "wan.packetLossPct", { min: 0, max: 100 }),
      dnsRouterMs: optionalNumber(wanRaw.dnsRouterMs, "wan.dnsRouterMs", { min: 0, max: 10000 }),
      dnsPublicMs: optionalNumber(wanRaw.dnsPublicMs, "wan.dnsPublicMs", { min: 0, max: 10000 }),
      ipv6Enabled: optionalBoolean(wanRaw.ipv6Enabled, "wan.ipv6Enabled"),
      ipv6RoutablePrefix: optionalBoolean(wanRaw.ipv6RoutablePrefix, "wan.ipv6RoutablePrefix"),
    },
    wifi: {
      band: optionalString(wifiRaw.band, "wifi.band", 20),
      channel: optionalNumber(wifiRaw.channel, "wifi.channel", { min: 1, max: 233 }),
      widthMhz: optionalNumber(wifiRaw.widthMhz, "wifi.widthMhz", { min: 20, max: 320 }),
      phyRxMbps: optionalNumber(wifiRaw.phyRxMbps, "wifi.phyRxMbps", { min: 0, max: 100000 }),
      phyTxMbps: optionalNumber(wifiRaw.phyTxMbps, "wifi.phyTxMbps", { min: 0, max: 100000 }),
      rssiDbm: optionalNumber(wifiRaw.rssiDbm, "wifi.rssiDbm", { min: -100, max: -10 }),
      congestionScore: optionalNumber(wifiRaw.congestionScore, "wifi.congestionScore", { min: 0, max: 1000 }),
    },
    infrastructure: {
      devicesTotal: optionalNumber(infraRaw.devicesTotal, "infrastructure.devicesTotal", { min: 0, max: 1000 }),
      devicesOnline: optionalNumber(infraRaw.devicesOnline, "infrastructure.devicesOnline", { min: 0, max: 1000 }),
      meshedAps,
      legacyClientsConnected: optionalNumber(infraRaw.legacyClientsConnected, "infrastructure.legacyClientsConnected", { min: 0, max: 10000 }),
      totalClientsConnected: optionalNumber(infraRaw.totalClientsConnected, "infrastructure.totalClientsConnected", { min: 0, max: 10000 }),
    },
    findings,
  };

  const serialized = stableJson(sanitized);
  if (Buffer.byteLength(serialized, "utf8") > MAX_SNAPSHOT_BYTES) {
    throw new Error(`Sanitized snapshot exceeds ${MAX_SNAPSHOT_BYTES} byte limit`);
  }
  return sanitized;
}

async function assertNoSymlinkAncestors(targetPath) {
  let current = resolve(targetPath);
  const visited = new Set();
  while (!visited.has(current)) {
    visited.add(current);
    try {
      const stats = await lstat(current);
      if (stats.isSymbolicLink()) {
        throw new Error(`Refusing symbolic link path: ${current}`);
      }
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
}

export async function loadSnapshot(profile, options = {}) {
  const filePath = snapshotPathForProfile(profile, options);
  await assertNoSymlinkAncestors(filePath);
  let stats;
  try {
    stats = await lstat(filePath);
  } catch (error) {
    if (error.code === "ENOENT") return { found: false, path: filePath, snapshot: null };
    throw error;
  }
  if (stats.isSymbolicLink() || !stats.isFile()) {
    throw new Error(`Snapshot path must be a regular file: ${filePath}`);
  }
  if (stats.size > MAX_SNAPSHOT_BYTES) {
    throw new Error(`Snapshot file exceeds ${MAX_SNAPSHOT_BYTES} byte limit`);
  }
  const raw = JSON.parse(await readFile(filePath, "utf8"));
  const snapshot = sanitizeSnapshot(raw, profile);
  return { found: true, path: filePath, snapshot };
}

export async function saveSnapshot(profile, rawSnapshot, options = {}) {
  const filePath = snapshotPathForProfile(profile, options);
  const snapshot = sanitizeSnapshot(rawSnapshot, profile);
  await assertNoSymlinkAncestors(filePath);
  const dir = dirname(filePath);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const tempPath = join(dir, `.${normalizeProfile(profile)}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`);
  const payload = stableJson(snapshot);
  let handle = null;
  try {
    handle = await open(tempPath, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o600);
    await handle.writeFile(payload, "utf8");
    await handle.sync();
    await handle.close();
    handle = null;
    await rename(tempPath, filePath);
  } catch (error) {
    if (handle) await handle.close().catch(() => {});
    await rm(tempPath, { force: true }).catch(() => {});
    throw error;
  }
  return { saved: true, path: filePath, snapshot };
}

function metricDelta(before, after, higherIsBetter) {
  if (before === null || before === undefined || after === null || after === undefined) {
    return { before: before ?? null, after: after ?? null, delta: null, pctChange: null, direction: "not-verified" };
  }
  const delta = Number((after - before).toFixed(2));
  const pctChange = before !== 0 ? Number(((delta / Math.abs(before)) * 100).toFixed(1)) : null;
  let direction = "unchanged";
  if (Math.abs(delta) > 0.01) {
    const improved = higherIsBetter ? delta > 0 : delta < 0;
    direction = improved ? "improved" : "regressed";
  }
  return { before, after, delta, pctChange, direction };
}

export function compareSnapshots(rawBaseline, rawCurrent) {
  const baseline = sanitizeSnapshot(rawBaseline);
  const current = sanitizeSnapshot(rawCurrent, baseline.profile);

  const baselineBloat = baseline.wan.publicPingLoadedMs !== null && baseline.wan.publicPingIdleMs !== null
    ? Number((baseline.wan.publicPingLoadedMs - baseline.wan.publicPingIdleMs).toFixed(2))
    : null;
  const currentBloat = current.wan.publicPingLoadedMs !== null && current.wan.publicPingIdleMs !== null
    ? Number((current.wan.publicPingLoadedMs - current.wan.publicPingIdleMs).toFixed(2))
    : null;

  const metrics = {
    downloadMbps: metricDelta(baseline.wan.downloadMbps, current.wan.downloadMbps, true),
    uploadMbps: metricDelta(baseline.wan.uploadMbps, current.wan.uploadMbps, true),
    gatewayPingIdleMs: metricDelta(baseline.wan.gatewayPingIdleMs, current.wan.gatewayPingIdleMs, false),
    gatewayPingLoadedMs: metricDelta(baseline.wan.gatewayPingLoadedMs, current.wan.gatewayPingLoadedMs, false),
    publicPingIdleMs: metricDelta(baseline.wan.publicPingIdleMs, current.wan.publicPingIdleMs, false),
    publicPingLoadedMs: metricDelta(baseline.wan.publicPingLoadedMs, current.wan.publicPingLoadedMs, false),
    bufferbloatDeltaMs: metricDelta(baselineBloat, currentBloat, false),
    jitterMs: metricDelta(baseline.wan.jitterMs, current.wan.jitterMs, false),
    packetLossPct: metricDelta(baseline.wan.packetLossPct, current.wan.packetLossPct, false),
    dnsRouterMs: metricDelta(baseline.wan.dnsRouterMs, current.wan.dnsRouterMs, false),
    dnsPublicMs: metricDelta(baseline.wan.dnsPublicMs, current.wan.dnsPublicMs, false),
    phyRxMbps: metricDelta(baseline.wifi.phyRxMbps, current.wifi.phyRxMbps, true),
    phyTxMbps: metricDelta(baseline.wifi.phyTxMbps, current.wifi.phyTxMbps, true),
    rssiDbm: metricDelta(baseline.wifi.rssiDbm, current.wifi.rssiDbm, true),
  };

  const rollbackTriggers = [];
  const verification = {
    allDevicesOnline: null,
    meshUplinksHealthy: null,
    legacyClientsReconnected: null,
    ipv6PrefixHealthy: null,
  };

  if (current.infrastructure.devicesTotal !== null && current.infrastructure.devicesOnline !== null) {
    verification.allDevicesOnline = current.infrastructure.devicesOnline === current.infrastructure.devicesTotal;
    if (!verification.allDevicesOnline) {
      rollbackTriggers.push({
        check: "allDevicesOnline",
        reason: `Only ${current.infrastructure.devicesOnline}/${current.infrastructure.devicesTotal} infrastructure devices are Online.`,
      });
    }
  }

  if (current.infrastructure.meshedAps.length > 0) {
    const unhealthyMesh = current.infrastructure.meshedAps.filter(
      (ap) => (ap.uplinkRssiDbm !== null && ap.uplinkRssiDbm < -60) || ap.onDfs === true,
    );
    verification.meshUplinksHealthy = unhealthyMesh.length === 0;
    for (const ap of unhealthyMesh) {
      rollbackTriggers.push({
        check: "meshUplinksHealthy",
        reason: `Meshed AP "${ap.label}" uplink is unhealthy (RSSI: ${ap.uplinkRssiDbm ?? "unknown"} dBm, DFS: ${ap.onDfs === true}). Target is -60 dBm or better on a non-DFS channel.`,
      });
    }
  } else {
    verification.meshUplinksHealthy = true;
  }

  if (
    baseline.infrastructure.legacyClientsConnected !== null &&
    current.infrastructure.legacyClientsConnected !== null
  ) {
    verification.legacyClientsReconnected =
      current.infrastructure.legacyClientsConnected >= baseline.infrastructure.legacyClientsConnected;
    if (!verification.legacyClientsReconnected) {
      rollbackTriggers.push({
        check: "legacyClientsReconnected",
        reason: `Legacy IoT clients dropped from ${baseline.infrastructure.legacyClientsConnected} to ${current.infrastructure.legacyClientsConnected}. Revert SSID security/rate/roaming changes.`,
      });
    }
  }

  if (current.wan.ipv6Enabled === true) {
    verification.ipv6PrefixHealthy = current.wan.ipv6RoutablePrefix === true;
    if (!verification.ipv6PrefixHealthy) {
      rollbackTriggers.push({
        check: "ipv6PrefixHealthy",
        reason: "IPv6 was enabled but the ISP delegated no routable global IPv6 prefix. Revert IPv6 to Disabled.",
      });
    }
  } else if (current.wan.ipv6Enabled === false) {
    verification.ipv6PrefixHealthy = true;
  }

  if (metrics.downloadMbps.pctChange !== null && metrics.downloadMbps.pctChange <= -15) {
    rollbackTriggers.push({
      check: "downloadMbps",
      reason: `WAN download regressed by ${metrics.downloadMbps.pctChange}% (${metrics.downloadMbps.before} -> ${metrics.downloadMbps.after} Mbps). Check Smart Queues hardware offload impact.`,
    });
  }
  if (metrics.dnsRouterMs.delta !== null && metrics.dnsRouterMs.delta >= 20) {
    rollbackTriggers.push({
      check: "dnsRouterMs",
      reason: `Router DNS latency regressed by +${metrics.dnsRouterMs.delta} ms (${metrics.dnsRouterMs.before} -> ${metrics.dnsRouterMs.after} ms).`,
    });
  }

  // Classify findings delta
  const baselineFindings = new Map(baseline.findings.map((f) => [f.id, f]));
  const currentFindings = new Map(current.findings.map((f) => [f.id, f]));
  const findingsDelta = [];
  const allFindingIds = [...new Set([...baselineFindings.keys(), ...currentFindings.keys()])].sort();

  for (const id of allFindingIds) {
    const prev = baselineFindings.get(id);
    const curr = currentFindings.get(id);
    if (!prev && curr) {
      findingsDelta.push({ id, status: "Added", severity: curr.severity, summary: curr.summary });
    } else if (prev && !curr) {
      findingsDelta.push({ id, status: "Not reverified", severity: prev.severity, summary: prev.summary });
    } else if (curr.evidenceState === "Not verified") {
      findingsDelta.push({ id, status: "Not reverified", severity: curr.severity, summary: curr.summary });
    } else if (prev.state === "open" && curr.state === "resolved") {
      findingsDelta.push({ id, status: "Resolved", severity: curr.severity, summary: curr.summary });
    } else if (prev.state !== curr.state || prev.severity !== curr.severity || prev.summary !== curr.summary) {
      findingsDelta.push({ id, status: "Changed", severity: curr.severity, summary: curr.summary });
    } else {
      findingsDelta.push({ id, status: "Unchanged", severity: curr.severity, summary: curr.summary });
    }
  }

  const directions = Object.values(metrics).map((m) => m.direction);
  const improvedCount = directions.filter((d) => d === "improved").length;
  const regressedCount = directions.filter((d) => d === "regressed").length;
  const verifiedCount = directions.filter((d) => d !== "not-verified").length;

  let verdict = "unchanged";
  if (verifiedCount === 0) {
    verdict = "incomplete";
  } else if (rollbackTriggers.length > 0 || (regressedCount > 0 && improvedCount === 0)) {
    verdict = "regressed";
  } else if (improvedCount > 0 && regressedCount > 0) {
    verdict = "mixed";
  } else if (improvedCount > 0) {
    verdict = "improved";
  }

  return {
    profile: baseline.profile,
    baselineCapturedAt: baseline.capturedAt,
    currentCapturedAt: current.capturedAt,
    verdict,
    rollbackRecommended: rollbackTriggers.length > 0,
    rollbackTriggers,
    verification,
    metrics,
    findingsDelta,
  };
}

async function readBoundedJsonFile(filePath) {
  const absolute = resolve(filePath);
  const stats = await lstat(absolute);
  if (stats.isSymbolicLink() || !stats.isFile()) {
    throw new Error(`Input file must be a regular non-symlink file: ${filePath}`);
  }
  if (stats.size > MAX_SNAPSHOT_BYTES) {
    throw new Error(`Input file exceeds ${MAX_SNAPSHOT_BYTES} byte limit`);
  }
  return JSON.parse(await readFile(absolute, "utf8"));
}

function parseCliArgs(argv) {
  const opts = { command: null };
  const positional = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      opts.help = true;
    } else if (["--profile", "--input", "--baseline", "--cache-root"].includes(arg)) {
      const val = argv[i + 1];
      if (!val || val.startsWith("--")) throw new Error(`${arg} requires a value`);
      if (arg === "--profile") opts.profile = val;
      if (arg === "--input") opts.input = val;
      if (arg === "--baseline") opts.baseline = val;
      if (arg === "--cache-root") opts.cacheRoot = val;
      i += 1;
    } else if (arg.startsWith("--")) {
      throw new Error(`Unknown option: ${arg}`);
    } else {
      positional.push(arg);
    }
  }
  opts.command = positional[0] ?? null;
  return opts;
}

export async function main(argv = process.argv.slice(2), io = { stdout: process.stdout }) {
  const opts = parseCliArgs(argv);
  if (opts.help || !opts.command || !["path", "load", "save", "compare"].includes(opts.command)) {
    io.stdout.write(
      "Usage: baseline-store.mjs <path|load|save|compare> --profile <slug> [--input <file>] [--baseline <file>] [--cache-root <dir>]\n",
    );
    return opts.help ? 0 : 1;
  }

  const storeOptions = opts.cacheRoot ? { cacheRoot: resolve(opts.cacheRoot) } : {};

  if (opts.command === "path") {
    const target = snapshotPathForProfile(opts.profile, storeOptions);
    io.stdout.write(`${JSON.stringify({ profile: normalizeProfile(opts.profile), path: target }, null, 2)}\n`);
    return 0;
  }
  if (opts.command === "load") {
    const result = await loadSnapshot(opts.profile, storeOptions);
    io.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return 0;
  }
  if (opts.command === "save") {
    if (!opts.input) throw new Error("save requires --input <file>");
    const raw = await readBoundedJsonFile(opts.input);
    const result = await saveSnapshot(opts.profile, raw, storeOptions);
    io.stdout.write(`${JSON.stringify({ saved: result.saved, path: result.path, profile: result.snapshot.profile }, null, 2)}\n`);
    return 0;
  }
  // compare
  if (!opts.input) throw new Error("compare requires --input <file>");
  const currentRaw = await readBoundedJsonFile(opts.input);
  let baselineRaw;
  if (opts.baseline) {
    baselineRaw = await readBoundedJsonFile(opts.baseline);
  } else if (currentRaw?.baseline && currentRaw?.current) {
    const report = compareSnapshots(currentRaw.baseline, currentRaw.current);
    io.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    return 0;
  } else {
    const loaded = await loadSnapshot(opts.profile, storeOptions);
    if (!loaded.found) {
      throw new Error(`No saved baseline found for profile "${opts.profile}"`);
    }
    baselineRaw = loaded.snapshot;
  }
  const report = compareSnapshots(baselineRaw, currentRaw);
  io.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then(
    (code) => {
      process.exitCode = code;
    },
    (error) => {
      process.stderr.write(`${error.message}\n`);
      process.exitCode = 1;
    },
  );
}

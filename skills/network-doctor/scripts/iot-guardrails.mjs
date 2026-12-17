#!/usr/bin/env node

import { lstat, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const MAX_INVENTORY_BYTES = 1024 * 1024;
const BLOCKED_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const SENSITIVE_KEY_RE = /(?:password|passphrase|psk|cookie|token|secret|api[-_]?key|authorization|credential)/i;

const LEGACY_IOT_CLASSES = new Set([
  "printer",
  "thermostat",
  "smart-plug",
  "plug",
  "iot",
  "sensor",
  "camera",
  "appliance",
  "garage",
  "irrigation",
  "vacuum",
  "bulb",
  "switch",
  "legacy-iot",
]);

const DISCOVERY_CLASSES = new Set([
  "printer",
  "airplay",
  "chromecast",
  "cast",
  "speaker",
  "media",
  "tv",
  "apple-tv",
  "sonos",
  "homekit",
]);

function assertSafeObject(value, depth = 0) {
  if (depth > 16) throw new Error("Input JSON exceeds maximum nesting depth");
  if (!value || typeof value !== "object") return;
  if (Array.isArray(value)) {
    for (const item of value) assertSafeObject(item, depth + 1);
    return;
  }
  for (const key of Object.keys(value)) {
    if (BLOCKED_KEYS.has(key)) throw new Error(`Forbidden key in input: ${key}`);
    if (SENSITIVE_KEY_RE.test(key)) {
      throw new Error(`Refusing credential-shaped key in client inventory: ${key}`);
    }
    assertSafeObject(value[key], depth + 1);
  }
}

export function normalizeWifiGeneration(raw) {
  if (typeof raw !== "string" || !raw.trim()) return "unknown";
  const value = raw.trim().toLowerCase().replace(/wi[-_\s]?fi/g, "wifi").replace(/[\s_]+/g, "-");
  if (value.includes("11be") || value === "wifi-7" || value === "be") return "wifi-7";
  if (value.includes("6e")) return "wifi-6e";
  if (value.includes("11ax") || value === "wifi-6" || value === "ax") return "wifi-6";
  if (value.includes("11ac") || value === "wifi-5" || value === "ac") return "wifi-5";
  if (/(?:^|[^a-z])11n(?:$|[^a-z])/.test(value) || value === "wifi-4" || value === "n") return "wifi-4";
  if (/(?:^|[^a-z])11g(?:$|[^a-z])/.test(value) || value === "wifi-3" || value === "g") return "wifi-3";
  if (/(?:^|[^a-z])11b(?:$|[^a-z])/.test(value) || value === "wifi-1" || value === "wifi-2") return "wifi-2";
  return "unknown";
}

function normalizeClient(raw, index) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error(`Client entry at index ${index} must be an object`);
  }
  const generation = normalizeWifiGeneration(raw.wifiGeneration ?? raw.standard ?? raw.radio ?? "");
  const deviceClass = typeof raw.deviceClass === "string" && raw.deviceClass.trim()
    ? raw.deviceClass.trim().toLowerCase()
    : "unknown";
  const ssid = typeof raw.ssid === "string" && raw.ssid.trim() ? raw.ssid.trim() : "shared-ssid";
  const band = typeof raw.band === "string" && raw.band.trim() ? raw.band.trim() : "2.4GHz";
  const isLegacyWifi3 = generation === "wifi-3" || generation === "wifi-2";
  const isLegacyWifi4Iot =
    generation === "wifi-4" &&
    (raw.legacyIot === true || LEGACY_IOT_CLASSES.has(deviceClass));
  const usesLocalDiscovery =
    raw.usesLocalDiscovery === true || DISCOVERY_CLASSES.has(deviceClass);

  return {
    label: typeof raw.label === "string" && raw.label.trim() ? raw.label.trim() : `client-${index + 1}`,
    ssid,
    band,
    generation,
    deviceClass,
    isLegacyWifi3,
    isLegacyWifi4Iot,
    usesLocalDiscovery,
  };
}

export function evaluateGuardrails(inventoryInput, proposedOverride = null, options = {}) {
  assertSafeObject(inventoryInput);
  if (proposedOverride !== null) assertSafeObject(proposedOverride);

  const rawClients = Array.isArray(inventoryInput)
    ? inventoryInput
    : Array.isArray(inventoryInput?.clients)
      ? inventoryInput.clients
      : null;
  if (!rawClients) {
    throw new Error("Client inventory must be an array or an object with a clients array");
  }

  const proposed = proposedOverride ?? inventoryInput?.proposedChanges ?? {};
  const trustedHomeNetwork = options.trustedHomeNetwork ?? inventoryInput?.trustedHomeNetwork ?? true;
  const clients = rawClients.map((item, idx) => normalizeClient(item, idx));

  const bySsid = new Map();
  for (const client of clients) {
    if (!bySsid.has(client.ssid)) bySsid.set(client.ssid, []);
    bySsid.get(client.ssid).push(client);
  }
  if (bySsid.size === 0) {
    bySsid.set("shared-ssid", []);
  }

  const ssidReports = {};
  const allBlocked = [];
  const allSafe = [];
  const allWarnings = [];

  for (const [ssid, ssidClients] of bySsid.entries()) {
    const wifi3 = ssidClients.filter((c) => c.isLegacyWifi3);
    const legacyWifi4 = ssidClients.filter((c) => c.isLegacyWifi4Iot);
    const legacyAll = [...wifi3, ...legacyWifi4];
    const discovery = ssidClients.filter((c) => c.usesLocalDiscovery);
    const legacyIsolated = proposed.separateIotSsid === true;
    const hasSharedLegacy = legacyAll.length > 0 && !legacyIsolated;
    const affectedClasses = [...new Set(legacyAll.map((c) => c.deviceClass))].sort();

    const constraints = {
      allowWpa3Only: !hasSharedLegacy,
      allowPmfRequired: !hasSharedLegacy,
      allowMlo: !hasSharedLegacy,
      allowFastRoaming80211r: !hasSharedLegacy,
      allowUapsd: !hasSharedLegacy,
      maxMinDataRate24Mbps: hasSharedLegacy ? 6 : 12,
      maxMinDataRate5Mbps: hasSharedLegacy ? 12 : 24,
      allowAggressiveMulticastSuppression: !(trustedHomeNetwork || discovery.length > 0),
    };

    const blocked = [];
    const safe = [];
    const warnings = [];

    const checkBooleanBlock = (key, allowed, reason, safeAlternative) => {
      if (proposed[key] !== true) return;
      if (!allowed) {
        blocked.push({
          ssid,
          setting: key,
          proposedValue: true,
          reason,
          affectedCount: legacyAll.length,
          affectedClasses,
          safeAlternative,
        });
      } else {
        safe.push({ ssid, setting: key, proposedValue: true });
      }
    };

    checkBooleanBlock(
      "wpa3Only",
      constraints.allowWpa3Only,
      "Wi-Fi 3 (802.11g) or legacy Wi-Fi 4 IoT devices share this SSID and cannot associate with WPA3-only security.",
      "Keep WPA2 on the shared SSID, or isolate legacy IoT onto a separate 2.4 GHz WPA2 SSID first.",
    );
    checkBooleanBlock(
      "pmfRequired",
      constraints.allowPmfRequired,
      "PMF Required rejects legacy Wi-Fi 3/4 IoT clients that lack 802.11w Protected Management Frames support.",
      "Keep PMF Optional or Disabled on the shared SSID until legacy IoT devices are isolated.",
    );
    checkBooleanBlock(
      "mlo",
      constraints.allowMlo,
      "Multi-Link Operation (MLO) requires WPA3/Wi-Fi 7 framing that breaks legacy clients on a shared SSID.",
      "Keep MLO off the shared SSID or move modern Wi-Fi 7 clients to a dedicated WPA3 SSID.",
    );
    checkBooleanBlock(
      "fastRoaming",
      constraints.allowFastRoaming80211r,
      "Fast Roaming (802.11r) causes association failures and reconnect loops on older Wi-Fi 3/4 printers, thermostats, and smart plugs.",
      "Keep Fast Roaming (802.11r) off on the shared SSID unless legacy IoT is isolated onto a separate 2.4 GHz SSID.",
    );
    checkBooleanBlock(
      "uapsd",
      constraints.allowUapsd,
      "UAPSD (WMM Power Save) can stall frames or drop legacy IoT devices sharing the SSID.",
      "Keep UAPSD off on the shared SSID unless legacy IoT is isolated onto a separate 2.4 GHz SSID.",
    );

    if (proposed.multicastSuppression === true) {
      if (!constraints.allowAggressiveMulticastSuppression) {
        blocked.push({
          ssid,
          setting: "multicastSuppression",
          proposedValue: true,
          reason:
            "Aggressive Multicast Suppression blocks local discovery for AirPlay, Chromecast, and local network printers on trusted home networks.",
          affectedCount: discovery.length,
          affectedClasses: [...new Set(discovery.map((c) => c.deviceClass))].sort(),
          safeAlternative:
            "Keep aggressive Multicast Suppression off on trusted home networks; use Multicast-to-Unicast (IGMPv3 enhancement) instead.",
        });
      } else {
        safe.push({ ssid, setting: "multicastSuppression", proposedValue: true });
      }
    }

    if (proposed.minDataRate24Mbps !== undefined) {
      const rate = Number(proposed.minDataRate24Mbps);
      if (!Number.isFinite(rate) || rate < 1) {
        throw new Error("proposed.minDataRate24Mbps must be a positive number");
      }
      if (rate > constraints.maxMinDataRate24Mbps) {
        blocked.push({
          ssid,
          setting: "minDataRate24Mbps",
          proposedValue: rate,
          reason: `2.4 GHz Minimum Data Rate ${rate} Mbps exceeds the 6 Mbps cap for shared legacy Wi-Fi 3/4 IoT SSIDs.`,
          affectedCount: legacyAll.length,
          affectedClasses,
          safeAlternative:
            "Cap 2.4 GHz Minimum Data Rate at 6 Mbps (drops 1/2/5.5 Mbps 802.11b overhead while preserving 802.11g OFDM compatibility).",
        });
      } else {
        safe.push({ ssid, setting: "minDataRate24Mbps", proposedValue: rate });
      }
    }

    if (proposed.minDataRate5Mbps !== undefined) {
      const rate = Number(proposed.minDataRate5Mbps);
      if (!Number.isFinite(rate) || rate < 6) {
        throw new Error("proposed.minDataRate5Mbps must be a number >= 6");
      }
      if (rate > constraints.maxMinDataRate5Mbps) {
        blocked.push({
          ssid,
          setting: "minDataRate5Mbps",
          proposedValue: rate,
          reason: `5 GHz Minimum Data Rate ${rate} Mbps exceeds the ${constraints.maxMinDataRate5Mbps} Mbps safe ceiling for this SSID.`,
          affectedCount: legacyAll.length,
          affectedClasses,
          safeAlternative: `Cap 5 GHz Minimum Data Rate at ${constraints.maxMinDataRate5Mbps} Mbps.`,
        });
      } else {
        safe.push({ ssid, setting: "minDataRate5Mbps", proposedValue: rate });
      }
    }

    for (const safeKey of ["bssTransition", "proxyArp", "multicastEnhancement"]) {
      if (proposed[safeKey] === true) {
        safe.push({ ssid, setting: safeKey, proposedValue: true });
      }
    }

    if (proposed.bandSteering === true) {
      warnings.push({
        ssid,
        setting: "bandSteering",
        message: "Verify 2.4 GHz transmit power is 6-12 dB lower than 5 GHz before relying on Band Steering.",
      });
    }
    if (proposed.wpa2Wpa3Transition === true && wifi3.length > 0) {
      warnings.push({
        ssid,
        setting: "wpa2Wpa3Transition",
        message: "Some Wi-Fi 3 (802.11g) devices reject WPA2/WPA3 Transition frames; verify reconnection immediately after applying and keep WPA2 as rollback.",
      });
    }

    const recommendations = [
      hasSharedLegacy
        ? "Keep WPA3-only, PMF Required, MLO, Fast Roaming (802.11r), and UAPSD off on this shared SSID."
        : "No legacy Wi-Fi 3/4 IoT devices detected on this SSID; modern security and roaming settings may be evaluated.",
      `Cap Minimum Basic Data Rates at ${constraints.maxMinDataRate24Mbps} Mbps (2.4 GHz) and ${constraints.maxMinDataRate5Mbps} Mbps (5 GHz).`,
      constraints.allowAggressiveMulticastSuppression
        ? "Multicast Suppression may be evaluated for segmented guest/untrusted SSIDs."
        : "Keep aggressive Multicast Suppression off so AirPlay, Chromecast, and local printer discovery keep working.",
    ];

    ssidReports[ssid] = {
      totalClients: ssidClients.length,
      wifi3Count: wifi3.length,
      legacyWifi4IotCount: legacyWifi4.length,
      discoveryDeviceCount: discovery.length,
      hasSharedLegacy,
      constraints,
      blocked,
      safe,
      warnings,
      recommendations,
    };

    allBlocked.push(...blocked);
    allSafe.push(...safe);
    allWarnings.push(...warnings);
  }

  const status = allBlocked.length > 0
    ? "blocked"
    : allWarnings.length > 0
      ? "caution"
      : "safe";

  return {
    status,
    trustedHomeNetwork,
    totalClients: clients.length,
    blockedCount: allBlocked.length,
    safeCount: allSafe.length,
    warningCount: allWarnings.length,
    blocked: allBlocked,
    safe: allSafe,
    warnings: allWarnings,
    ssids: ssidReports,
  };
}

async function readBoundedJson(filePath) {
  const absolute = resolve(filePath);
  const stats = await lstat(absolute);
  if (stats.isSymbolicLink() || !stats.isFile()) {
    throw new Error(`Input path must be a regular non-symlink file: ${filePath}`);
  }
  if (stats.size > MAX_INVENTORY_BYTES) {
    throw new Error(`Input file exceeds ${MAX_INVENTORY_BYTES} byte limit`);
  }
  return JSON.parse(await readFile(absolute, "utf8"));
}

function parseCliArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      opts.help = true;
    } else if (arg === "--input" || arg === "--proposed" || arg === "--trusted-home") {
      const val = argv[i + 1];
      if (!val || val.startsWith("--")) throw new Error(`${arg} requires a value`);
      if (arg === "--input") opts.input = val;
      if (arg === "--proposed") opts.proposed = val;
      if (arg === "--trusted-home") opts.trustedHome = val;
      i += 1;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return opts;
}

export async function main(argv = process.argv.slice(2), io = { stdout: process.stdout }) {
  const opts = parseCliArgs(argv);
  if (opts.help || !opts.input) {
    io.stdout.write(
      "Usage: iot-guardrails.mjs --input <clients.json> [--proposed <changes.json|inline-json>] [--trusted-home true|false]\n",
    );
    return opts.help ? 0 : 1;
  }
  const inventory = await readBoundedJson(opts.input);
  let proposed = null;
  if (opts.proposed) {
    const trimmed = opts.proposed.trim();
    proposed = trimmed.startsWith("{")
      ? JSON.parse(trimmed)
      : await readBoundedJson(opts.proposed);
  }
  const trustedHomeNetwork = opts.trustedHome === undefined
    ? undefined
    : opts.trustedHome === "true"
      ? true
      : opts.trustedHome === "false"
        ? false
        : (() => {
            throw new Error("--trusted-home must be true or false");
          })();

  const report = evaluateGuardrails(inventory, proposed, { trustedHomeNetwork });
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

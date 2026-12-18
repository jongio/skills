#!/usr/bin/env node

import { lstat, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const MAX_INPUT_BYTES = 2 * 1024 * 1024;
export const NON_OVERLAPPING_24GHZ = Object.freeze([1, 6, 11]);
export const NON_DFS_5GHZ = Object.freeze([36, 40, 44, 48, 149, 153, 157, 161, 165]);
export const DFS_5GHZ = Object.freeze([
  52, 56, 60, 64, 100, 104, 108, 112, 116, 120, 124, 128, 132, 136, 140, 144,
]);
export const FIVE_GHZ_80MHZ_BLOCKS = Object.freeze([
  Object.freeze({ primary: 36, channels: Object.freeze([36, 40, 44, 48]), dfs: false, bandName: "UNII-1" }),
  Object.freeze({ primary: 52, channels: Object.freeze([52, 56, 60, 64]), dfs: true, bandName: "UNII-2A" }),
  Object.freeze({ primary: 100, channels: Object.freeze([100, 104, 108, 112]), dfs: true, bandName: "UNII-2C" }),
  Object.freeze({ primary: 116, channels: Object.freeze([116, 120, 124, 128]), dfs: true, bandName: "UNII-2C-Weather" }),
  Object.freeze({ primary: 132, channels: Object.freeze([132, 136, 140, 144]), dfs: true, bandName: "UNII-2C" }),
  Object.freeze({ primary: 149, channels: Object.freeze([149, 153, 157, 161]), dfs: false, bandName: "UNII-3" }),
]);
export const SIX_GHZ_PSC_CHANNELS = Object.freeze([
  5, 21, 37, 53, 69, 85, 101, 117, 133, 149, 165, 181, 197, 213,
]);

const BLOCKED_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const SYNTHETIC_MAC_RE = /^00:00:5e:00:53:[0-9a-f]{2}$/i;

export function signalPercentToDbm(percent) {
  const numeric = Number(percent);
  if (!Number.isFinite(numeric)) return -90;
  const clamped = Math.max(0, Math.min(100, numeric));
  return Math.max(-100, Math.min(-30, Math.round(clamped / 2 - 100)));
}

export function freqMhzToBandAndChannel(freqMhz) {
  const freq = Number(freqMhz);
  if (!Number.isFinite(freq)) return null;
  if (freq === 2484) return { band: "2.4GHz", channel: 14 };
  if (freq >= 2412 && freq <= 2472) {
    return { band: "2.4GHz", channel: Math.round((freq - 2407) / 5) };
  }
  if (freq >= 5160 && freq <= 5885) {
    return { band: "5GHz", channel: Math.round((freq - 5000) / 5) };
  }
  if (freq >= 5955 && freq <= 7115) {
    return { band: "6GHz", channel: Math.round((freq - 5950) / 5) };
  }
  return null;
}

export function detectBand(channel, explicitBand, freqMhz) {
  if (typeof explicitBand === "string" && explicitBand.trim()) {
    const normalized = explicitBand.toLowerCase().replace(/\s+/g, "");
    if (normalized.includes("6g") || normalized === "6") return "6GHz";
    if (normalized.includes("5g") || normalized === "5") return "5GHz";
    if (normalized.includes("2.4") || normalized === "24") return "2.4GHz";
  }
  if (freqMhz !== undefined && freqMhz !== null) {
    const derived = freqMhzToBandAndChannel(freqMhz);
    if (derived) return derived.band;
  }
  const ch = Number(channel);
  if (Number.isInteger(ch) && ch >= 1 && ch <= 14) return "2.4GHz";
  if (Number.isInteger(ch) && ch >= 32 && ch <= 177) return "5GHz";
  return "unknown";
}

export function isDfsChannel(band, channel) {
  return band === "5GHz" && DFS_5GHZ.includes(Number(channel));
}

function assertSafeKeys(value, depth = 0) {
  if (depth > 16) throw new Error("Scan JSON exceeds maximum nesting depth");
  if (!value || typeof value !== "object") return;
  if (Array.isArray(value)) {
    for (const item of value) assertSafeKeys(item, depth + 1);
    return;
  }
  for (const key of Object.keys(value)) {
    if (BLOCKED_KEYS.has(key)) throw new Error(`Forbidden key in scan input: ${key}`);
    assertSafeKeys(value[key], depth + 1);
  }
}

function normalizeEntry(raw) {
  const freqInfo = raw.freqMhz !== undefined ? freqMhzToBandAndChannel(raw.freqMhz) : null;
  const channel = Number.isInteger(Number(raw.channel)) && Number(raw.channel) > 0
    ? Number(raw.channel)
    : freqInfo?.channel ?? null;
  const band = detectBand(channel, raw.band, raw.freqMhz);
  let rssiDbm = null;
  if (raw.rssiDbm !== undefined && raw.rssiDbm !== null && Number.isFinite(Number(raw.rssiDbm))) {
    rssiDbm = Math.round(Number(raw.rssiDbm));
  } else if (raw.signalPercent !== undefined && raw.signalPercent !== null) {
    rssiDbm = signalPercentToDbm(raw.signalPercent);
  } else {
    rssiDbm = -85;
  }
  const widthMhz = Number.isFinite(Number(raw.widthMhz)) && Number(raw.widthMhz) > 0
    ? Number(raw.widthMhz)
    : band === "2.4GHz"
      ? 20
      : band === "6GHz"
        ? 80
        : 80;
  return {
    ssid: typeof raw.ssid === "string" && raw.ssid.trim() ? raw.ssid.trim() : "<hidden>",
    bssid: typeof raw.bssid === "string" && raw.bssid.trim() ? raw.bssid.trim().toLowerCase() : null,
    band,
    channel,
    widthMhz,
    rssiDbm,
    radioType: typeof raw.radioType === "string" && raw.radioType.trim() ? raw.radioType.trim() : null,
    isOwn: raw.isOwn === true,
  };
}

export function parseWindowsNetsh(text) {
  const entries = [];
  let currentSsid = "<hidden>";
  let current = null;

  const flush = () => {
    if (current && current.channel !== null) {
      entries.push(normalizeEntry(current));
    }
    current = null;
  };

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    const ssidMatch = line.match(/^SSID\s+\d+\s*:\s*(.*)$/i);
    if (ssidMatch) {
      flush();
      currentSsid = ssidMatch[1].trim() || "<hidden>";
      continue;
    }
    const bssidMatch = line.match(/^BSSID\s+\d+\s*:\s*([0-9a-f:.-]+)$/i);
    if (bssidMatch) {
      flush();
      current = { ssid: currentSsid, bssid: bssidMatch[1], channel: null };
      continue;
    }
    if (!current) continue;
    const signalMatch = line.match(/^Signal\s*:\s*(\d+)%/i);
    if (signalMatch) {
      current.signalPercent = Number(signalMatch[1]);
      continue;
    }
    const radioMatch = line.match(/^Radio type\s*:\s*(.+)$/i);
    if (radioMatch) {
      current.radioType = radioMatch[1].trim();
      continue;
    }
    const bandMatch = line.match(/^Band\s*:\s*(.+)$/i);
    if (bandMatch) {
      current.band = bandMatch[1].trim();
      continue;
    }
    const channelMatch = line.match(/^Channel\s*:\s*(\d+)$/i);
    if (channelMatch) {
      current.channel = Number(channelMatch[1]);
    }
  }
  flush();
  return entries;
}

export function parseMacOsProfiler(text) {
  const entries = [];
  let current = null;
  let inNetworks = false;

  const flush = () => {
    if (current && current.channel !== null) {
      entries.push(normalizeEntry(current));
    }
    current = null;
  };

  for (const rawLine of text.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (/^(?:Current Network Information|Other Local Wi-Fi Networks):$/i.test(trimmed)) {
      flush();
      inNetworks = true;
      continue;
    }
    if (!inNetworks || !trimmed) continue;

    const headerMatch = rawLine.match(/^(\s{8,})([^:]+):$/);
    if (
      headerMatch &&
      !/^(?:PHY Mode|Channel|Country Code|Network Type|Security|Signal \/ Noise|Transmit Rate|MCS Index)$/i.test(
        headerMatch[2].trim(),
      )
    ) {
      flush();
      current = { ssid: headerMatch[2].trim(), channel: null };
      continue;
    }
    if (!current) continue;

    const channelMatch = trimmed.match(/^Channel:\s*(\d+)(?:\s*\(([^)]+)\))?/i);
    if (channelMatch) {
      current.channel = Number(channelMatch[1]);
      const details = channelMatch[2] ?? "";
      const bandMatch = details.match(/(2\.4GHz|5GHz|6GHz)/i);
      if (bandMatch) current.band = bandMatch[1];
      const widthMatch = details.match(/(\d+)\s*MHz/i);
      if (widthMatch) current.widthMhz = Number(widthMatch[1]);
      continue;
    }
    const signalMatch = trimmed.match(/^Signal\s*\/\s*Noise:\s*(-?\d+)\s*dBm/i);
    if (signalMatch) {
      current.rssiDbm = Number(signalMatch[1]);
      continue;
    }
    const phyMatch = trimmed.match(/^PHY Mode:\s*(.+)$/i);
    if (phyMatch) {
      current.radioType = phyMatch[1].trim();
    }
  }
  flush();
  return entries;
}

function splitNmcliTerseLine(line) {
  const fields = [];
  let token = "";
  for (let i = 0; i < line.length; i += 1) {
    if (line[i] === "\\" && i + 1 < line.length && line[i + 1] === ":") {
      token += ":";
      i += 1;
    } else if (line[i] === ":") {
      fields.push(token);
      token = "";
    } else {
      token += line[i];
    }
  }
  fields.push(token);
  return fields;
}

export function parseLinuxScan(text) {
  if (/^BSS\s+[0-9a-f:]{17}/im.test(text)) {
    const entries = [];
    let current = null;
    const flush = () => {
      if (current && (current.channel !== null || current.freqMhz !== undefined)) {
        entries.push(normalizeEntry(current));
      }
      current = null;
    };
    for (const rawLine of text.split(/\r?\n/)) {
      const bssMatch = rawLine.match(/^BSS\s+([0-9a-f:]{17})/i);
      if (bssMatch) {
        flush();
        current = { bssid: bssMatch[1], channel: null };
        continue;
      }
      if (!current) continue;
      const trimmed = rawLine.trim();
      const freqMatch = trimmed.match(/^freq:\s*(\d+)/i);
      if (freqMatch) {
        current.freqMhz = Number(freqMatch[1]);
        continue;
      }
      const signalMatch = trimmed.match(/^signal:\s*(-?\d+(?:\.\d+)?)\s*dBm/i);
      if (signalMatch) {
        current.rssiDbm = Math.round(Number(signalMatch[1]));
        continue;
      }
      const ssidMatch = trimmed.match(/^SSID:\s*(.*)$/);
      if (ssidMatch) {
        current.ssid = ssidMatch[1].trim() || "<hidden>";
        continue;
      }
      const chanMatch = trimmed.match(/^DS Parameter set:\s*channel\s*(\d+)/i);
      if (chanMatch) {
        current.channel = Number(chanMatch[1]);
        continue;
      }
      const widthMatch = trimmed.match(/channel width:\s*(\d+)\s*MHz/i);
      if (widthMatch) {
        current.widthMhz = Number(widthMatch[1]);
      }
    }
    flush();
    return entries;
  }

  // nmcli -t -f BSSID,SSID,CHAN,SIGNAL device wifi list
  const entries = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || /^IN-USE\s+BSSID|^BSSID\s+SSID/i.test(trimmed)) continue;
    const fields = splitNmcliTerseLine(trimmed);
    if (fields.length >= 4 && /^[0-9a-f:]{17}$/i.test(fields[0])) {
      entries.push(
        normalizeEntry({
          bssid: fields[0],
          ssid: fields[1] || "<hidden>",
          channel: Number(fields[2]),
          signalPercent: Number(fields[3]),
        }),
      );
    }
  }
  return entries;
}

export function parseJsonScan(text) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new Error(`Invalid scan JSON: ${error.message}`);
  }
  assertSafeKeys(parsed);
  const rawList = Array.isArray(parsed)
    ? parsed
    : Array.isArray(parsed?.networks)
      ? parsed.networks
      : Array.isArray(parsed?.scan?.networks)
        ? parsed.scan.networks
        : null;
  if (!rawList) {
    throw new Error("Scan JSON must be an array or an object with a networks array");
  }
  return rawList.map((item) => normalizeEntry(item)).filter((entry) => entry.channel !== null);
}

export function parseScanText(text, format = "auto") {
  if (typeof text !== "string") throw new Error("Scan input must be a string");
  if (Buffer.byteLength(text, "utf8") > MAX_INPUT_BYTES) {
    throw new Error(`Scan input exceeds ${MAX_INPUT_BYTES} byte limit`);
  }
  const mode = format.toLowerCase();
  if (mode === "json") return parseJsonScan(text);
  if (mode === "windows") return parseWindowsNetsh(text);
  if (mode === "macos") return parseMacOsProfiler(text);
  if (mode === "linux") return parseLinuxScan(text);
  if (mode !== "auto") throw new Error(`Unsupported scan format: ${format}`);

  const trimmed = text.trim();
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) return parseJsonScan(text);
  if (/^\s*SSID\s+\d+\s*:/im.test(text) && /^\s*BSSID\s+\d+\s*:/im.test(text)) {
    return parseWindowsNetsh(text);
  }
  if (/Other Local Wi-Fi Networks:|Current Network Information:/i.test(text)) {
    return parseMacOsProfiler(text);
  }
  return parseLinuxScan(text);
}

function signalWeight(rssiDbm) {
  if (rssiDbm >= -60) return 3;
  if (rssiDbm >= -70) return 2;
  if (rssiDbm >= -80) return 1;
  return 0.5;
}

function crowdingSeverity(score) {
  if (score >= 6) return "high";
  if (score >= 3) return "medium";
  return "low";
}

function sanitizeNetworkForOutput(entry, index, redactIdentifiers) {
  const isSyntheticMac = entry.bssid !== null && SYNTHETIC_MAC_RE.test(entry.bssid);
  const label = !redactIdentifiers || isSyntheticMac
    ? entry.bssid ?? `ap-${index + 1}`
    : `redacted-ap-${index + 1}`;
  const ssid = !redactIdentifiers || entry.isOwn
    ? entry.ssid
    : entry.ssid === "<hidden>"
      ? "<hidden>"
      : `neighbor-${index + 1}`;
  return {
    id: label,
    ssid,
    band: entry.band,
    channel: entry.channel,
    widthMhz: entry.widthMhz,
    rssiDbm: entry.rssiDbm,
    dfs: isDfsChannel(entry.band, entry.channel),
    isOwn: entry.isOwn,
  };
}

export function analyzeScan(rawEntries, options = {}) {
  const {
    ownSsid = null,
    excludeDfs = false,
    redactIdentifiers = true,
  } = options;

  const entries = rawEntries.map((raw) => {
    const entry = normalizeEntry(raw);
    if (ownSsid && entry.ssid.toLowerCase() === ownSsid.toLowerCase()) {
      entry.isOwn = true;
    }
    return entry;
  });

  const findings = [];
  const bands = {
    "2.4GHz": { networkCount: 0, channels: {}, recommendedChannels: [] },
    "5GHz": { networkCount: 0, channels: {}, recommendedChannels: [] },
    "6GHz": { networkCount: 0, channels: {}, recommendedChannels: [] },
  };

  const byBand = {
    "2.4GHz": entries.filter((e) => e.band === "2.4GHz"),
    "5GHz": entries.filter((e) => e.band === "5GHz"),
    "6GHz": entries.filter((e) => e.band === "6GHz"),
  };

  // Analyze 2.4 GHz
  const list24 = byBand["2.4GHz"];
  bands["2.4GHz"].networkCount = list24.length;
  const observed24Channels = [...new Set(list24.map((e) => e.channel))].sort((a, b) => a - b);
  const nonStandard24 = observed24Channels.filter((ch) => !NON_OVERLAPPING_24GHZ.includes(ch));
  if (nonStandard24.length > 0) {
    findings.push({
      id: "non-standard-24ghz-channel",
      severity: "Medium",
      band: "2.4GHz",
      channels: nonStandard24,
      summary: `Observed 2.4 GHz radios on overlapping non-standard channels (${nonStandard24.join(", ")}); use 20 MHz on channels 1, 6, or 11.`,
    });
  }
  const wide24 = list24.filter((e) => e.widthMhz > 20);
  if (wide24.length > 0) {
    findings.push({
      id: "wide-24ghz-channel",
      severity: "High",
      band: "2.4GHz",
      channels: [...new Set(wide24.map((e) => e.channel))].sort((a, b) => a - b),
      summary: "2.4 GHz channel width exceeds 20 MHz; set 2.4 GHz strictly to 20 MHz to prevent overlap and legacy IoT dropouts.",
    });
  }

  for (const ch of [...new Set([...NON_OVERLAPPING_24GHZ, ...observed24Channels])].sort((a, b) => a - b)) {
    const co = list24.filter((e) => e.channel === ch);
    const adj = list24.filter((e) => e.channel !== ch && Math.abs(e.channel - ch) <= 4);
    const score = Number(
      (
        co.reduce((sum, e) => sum + signalWeight(e.rssiDbm), 0) +
        adj.reduce((sum, e) => sum + signalWeight(e.rssiDbm) * 1.5, 0)
      ).toFixed(2),
    );
    const strongNeighbors = [...co, ...adj].filter((e) => !e.isOwn && e.rssiDbm >= -70).length;
    const strongestDbm = co.length > 0 ? Math.max(...co.map((e) => e.rssiDbm)) : null;
    bands["2.4GHz"].channels[String(ch)] = {
      count: co.length,
      adjacentOverlapCount: adj.length,
      strongNeighbors,
      strongestDbm,
      dfs: false,
      crowdingScore: score,
      severity: crowdingSeverity(score),
    };
  }

  bands["2.4GHz"].recommendedChannels = [...NON_OVERLAPPING_24GHZ]
    .map((ch) => ({
      channel: ch,
      widthMhz: 20,
      dfs: false,
      crowdingScore: bands["2.4GHz"].channels[String(ch)].crowdingScore,
    }))
    .sort((a, b) => a.crowdingScore - b.crowdingScore || a.channel - b.channel);

  for (const entry of list24.filter((e) => e.isOwn)) {
    const stats = bands["2.4GHz"].channels[String(entry.channel)];
    if (stats && stats.severity === "high") {
      findings.push({
        id: `crowded-24ghz-ch-${entry.channel}`,
        severity: "High",
        band: "2.4GHz",
        channels: [entry.channel],
        summary: `Own 2.4 GHz radio on channel ${entry.channel} faces high crowding (score ${stats.crowdingScore}, ${stats.count} co-channel, ${stats.adjacentOverlapCount} adjacent). Cleanest 2.4 GHz candidate: channel ${bands["2.4GHz"].recommendedChannels[0].channel}.`,
      });
    }
  }

  // Analyze 5 GHz
  const list5 = byBand["5GHz"];
  bands["5GHz"].networkCount = list5.length;
  const blockScores = FIVE_GHZ_80MHZ_BLOCKS.map((block) => {
    const overlapping = list5.filter((e) => block.channels.includes(e.channel));
    const score = Number(
      overlapping.reduce((sum, e) => sum + signalWeight(e.rssiDbm), 0).toFixed(2),
    );
    const strongNeighbors = overlapping.filter((e) => !e.isOwn && e.rssiDbm >= -70).length;
    const strongestDbm = overlapping.length > 0 ? Math.max(...overlapping.map((e) => e.rssiDbm)) : null;
    bands["5GHz"].channels[String(block.primary)] = {
      blockChannels: [...block.channels],
      bandName: block.bandName,
      count: overlapping.length,
      strongNeighbors,
      strongestDbm,
      dfs: block.dfs,
      crowdingScore: score,
      severity: crowdingSeverity(score),
    };
    return {
      channel: block.primary,
      blockChannels: [...block.channels],
      bandName: block.bandName,
      widthMhz: 80,
      dfs: block.dfs,
      crowdingScore: score,
    };
  });

  const eligible5 = excludeDfs ? blockScores.filter((b) => !b.dfs) : blockScores;
  bands["5GHz"].recommendedChannels = [...eligible5].sort(
    (a, b) =>
      a.crowdingScore - b.crowdingScore ||
      Number(a.dfs) - Number(b.dfs) ||
      a.channel - b.channel,
  );

  const ownDfs5 = list5.filter((e) => e.isOwn && isDfsChannel("5GHz", e.channel));
  if (ownDfs5.length > 0 && excludeDfs) {
    findings.push({
      id: "dfs-mesh-risk",
      severity: "High",
      band: "5GHz",
      channels: [...new Set(ownDfs5.map((e) => e.channel))].sort((a, b) => a - b),
      summary: "Own 5 GHz radio uses a DFS channel while DFS exclusion (mesh stability) is active; move mesh parent to a clean non-DFS UNII-1 or UNII-3 channel.",
    });
  }

  for (const entry of list5.filter((e) => e.isOwn)) {
    const block = FIVE_GHZ_80MHZ_BLOCKS.find((b) => b.channels.includes(entry.channel));
    const stats = block ? bands["5GHz"].channels[String(block.primary)] : null;
    if (stats && stats.severity === "high") {
      findings.push({
        id: `crowded-5ghz-ch-${block.primary}`,
        severity: "Medium",
        band: "5GHz",
        channels: [entry.channel],
        summary: `Own 5 GHz radio on channel ${entry.channel} (${block.bandName}) has high block crowding (score ${stats.crowdingScore}). Consider cleanest candidate channel ${bands["5GHz"].recommendedChannels[0]?.channel ?? "36"}.`,
      });
    }
  }

  // Analyze 6 GHz
  const list6 = byBand["6GHz"];
  bands["6GHz"].networkCount = list6.length;
  for (const ch of [...new Set(list6.map((e) => e.channel))].sort((a, b) => a - b)) {
    const co = list6.filter((e) => e.channel === ch);
    const score = Number(co.reduce((sum, e) => sum + signalWeight(e.rssiDbm), 0).toFixed(2));
    bands["6GHz"].channels[String(ch)] = {
      count: co.length,
      psc: SIX_GHZ_PSC_CHANNELS.includes(ch),
      strongestDbm: Math.max(...co.map((e) => e.rssiDbm)),
      dfs: false,
      crowdingScore: score,
      severity: crowdingSeverity(score),
    };
  }
  bands["6GHz"].recommendedChannels = SIX_GHZ_PSC_CHANNELS.slice(0, 4).map((ch) => ({
    channel: ch,
    widthMhz: 160,
    psc: true,
    dfs: false,
    crowdingScore: bands["6GHz"].channels[String(ch)]?.crowdingScore ?? 0,
  }));

  return {
    totalObserved: entries.length,
    excludeDfs,
    bands,
    findings,
    networks: entries.map((entry, index) => sanitizeNetworkForOutput(entry, index, redactIdentifiers)),
  };
}

export async function readBoundedRegularFile(filePath, maxBytes = MAX_INPUT_BYTES) {
  const absolute = resolve(filePath);
  const stats = await lstat(absolute);
  if (stats.isSymbolicLink() || !stats.isFile()) {
    throw new Error(`Input path must be a regular non-symlink file: ${filePath}`);
  }
  if (stats.size > maxBytes) {
    throw new Error(`Input file exceeds ${maxBytes} byte limit`);
  }
  return readFile(absolute, "utf8");
}

function parseCliArgs(argv) {
  const opts = { format: "auto", excludeDfs: false, redactIdentifiers: true };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      opts.help = true;
    } else if (arg === "--exclude-dfs") {
      opts.excludeDfs = true;
    } else if (arg === "--keep-identifiers") {
      opts.redactIdentifiers = false;
    } else if (arg === "--input" || arg === "--format" || arg === "--own-ssid") {
      const val = argv[i + 1];
      if (!val || val.startsWith("--")) throw new Error(`${arg} requires a value`);
      if (arg === "--input") opts.input = val;
      if (arg === "--format") opts.format = val;
      if (arg === "--own-ssid") opts.ownSsid = val;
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
    const usage =
      "Usage: scan-analyzer.mjs --input <file> [--format auto|windows|macos|linux|json] [--own-ssid <name>] [--exclude-dfs] [--keep-identifiers]\n";
    io.stdout.write(usage);
    return opts.help ? 0 : 1;
  }
  const text = await readBoundedRegularFile(opts.input);
  const parsed = parseScanText(text, opts.format);
  const report = analyzeScan(parsed, {
    ownSsid: opts.ownSsid ?? null,
    excludeDfs: opts.excludeDfs,
    redactIdentifiers: opts.redactIdentifiers,
  });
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

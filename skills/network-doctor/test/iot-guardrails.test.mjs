import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import {
  evaluateGuardrails,
  main,
  normalizeWifiGeneration,
} from "../scripts/iot-guardrails.mjs";

const LEGACY_SHARED_CLIENTS = [
  { label: "office-printer", ssid: "SampleWiFi", band: "2.4GHz", wifiGeneration: "802.11g", deviceClass: "printer" },
  { label: "hall-thermostat", ssid: "SampleWiFi", band: "2.4GHz", wifiGeneration: "Wi-Fi 4", deviceClass: "thermostat" },
  { label: "lamp-plug", ssid: "SampleWiFi", band: "2.4GHz", wifiGeneration: "802.11n", deviceClass: "smart-plug" },
  { label: "living-room-cast", ssid: "SampleWiFi", band: "5GHz", wifiGeneration: "Wi-Fi 5", deviceClass: "chromecast" },
  { label: "work-laptop", ssid: "SampleWiFi", band: "5GHz", wifiGeneration: "Wi-Fi 6E", deviceClass: "laptop" },
];

test("normalizeWifiGeneration maps standard Wi-Fi generations cleanly", () => {
  assert.equal(normalizeWifiGeneration("802.11b"), "wifi-2");
  assert.equal(normalizeWifiGeneration("802.11g"), "wifi-3");
  assert.equal(normalizeWifiGeneration("Wi-Fi 3"), "wifi-3");
  assert.equal(normalizeWifiGeneration("802.11n"), "wifi-4");
  assert.equal(normalizeWifiGeneration("Wi-Fi 5"), "wifi-5");
  assert.equal(normalizeWifiGeneration("802.11ax"), "wifi-6");
  assert.equal(normalizeWifiGeneration("Wi-Fi 6E"), "wifi-6e");
  assert.equal(normalizeWifiGeneration("802.11be"), "wifi-7");
  assert.equal(normalizeWifiGeneration(""), "unknown");
  assert.equal(normalizeWifiGeneration("custom"), "unknown");
});

test("blocks incompatible changes on a shared SSID containing Wi-Fi 3 and legacy Wi-Fi 4 IoT devices", () => {
  const report = evaluateGuardrails(LEGACY_SHARED_CLIENTS, {
    wpa3Only: true,
    pmfRequired: true,
    mlo: true,
    fastRoaming: true,
    uapsd: true,
    minDataRate24Mbps: 12,
    minDataRate5Mbps: 24,
    multicastSuppression: true,
    bssTransition: true,
    proxyArp: true,
    multicastEnhancement: true,
    bandSteering: true,
    wpa2Wpa3Transition: true,
  });

  assert.equal(report.status, "blocked");
  const blockedSettings = report.blocked.map((item) => item.setting).sort();
  assert.deepEqual(blockedSettings, [
    "fastRoaming",
    "minDataRate24Mbps",
    "minDataRate5Mbps",
    "mlo",
    "multicastSuppression",
    "pmfRequired",
    "uapsd",
    "wpa3Only",
  ]);
  const safeSettings = report.safe.map((item) => item.setting).sort();
  assert.deepEqual(safeSettings, ["bssTransition", "multicastEnhancement", "proxyArp"]);
  assert.equal(report.warnings.length, 2);

  const ssid = report.ssids.SampleWiFi;
  assert.equal(ssid.hasSharedLegacy, true);
  assert.equal(ssid.wifi3Count, 1);
  assert.equal(ssid.legacyWifi4IotCount, 2);
  assert.equal(ssid.constraints.maxMinDataRate24Mbps, 6);
  assert.equal(ssid.constraints.maxMinDataRate5Mbps, 12);
});

test("allows 6 Mbps 2.4 GHz and 12 Mbps 5 GHz minimum data rates plus safe airtime toggles on shared SSID", () => {
  const report = evaluateGuardrails(LEGACY_SHARED_CLIENTS, {
    minDataRate24Mbps: 6,
    minDataRate5Mbps: 12,
    bssTransition: true,
    proxyArp: true,
    multicastEnhancement: true,
  });
  assert.equal(report.status, "safe");
  assert.equal(report.blockedCount, 0);
  assert.equal(report.safeCount, 5);

  const caution = evaluateGuardrails(LEGACY_SHARED_CLIENTS, { bandSteering: true });
  assert.equal(caution.status, "caution");
  assert.equal(caution.warningCount, 1);
});

test("allows modern settings when legacy IoT devices are isolated onto a separate 2.4 GHz SSID or absent", () => {
  const isolated = evaluateGuardrails(LEGACY_SHARED_CLIENTS, {
    separateIotSsid: true,
    wpa3Only: true,
    pmfRequired: true,
    mlo: true,
    fastRoaming: true,
    uapsd: true,
    minDataRate24Mbps: 12,
    minDataRate5Mbps: 24,
  });
  assert.equal(isolated.status, "safe");
  assert.equal(isolated.blockedCount, 0);

  const untrustedGuest = evaluateGuardrails(
    { clients: [{ label: "guest-phone", ssid: "SampleGuest", wifiGeneration: "Wi-Fi 6", deviceClass: "phone" }], trustedHomeNetwork: false },
    { multicastSuppression: true, wpa3Only: true },
  );
  assert.equal(untrustedGuest.status, "safe");
  assert.equal(untrustedGuest.ssids.SampleGuest.constraints.allowAggressiveMulticastSuppression, true);

  const empty = evaluateGuardrails([]);
  assert.equal(empty.status, "safe");
  assert.equal(empty.totalClients, 0);
});

test("rejects credential-shaped keys, prototype keys, and malformed inputs", () => {
  assert.throws(
    () => evaluateGuardrails([{ label: "x", wifiPassword: "secret" }]),
    /Refusing credential-shaped key/,
  );
  assert.throws(
    () => evaluateGuardrails(JSON.parse('{"__proto__":{"a":1},"clients":[]}')),
    /Forbidden key/,
  );
  assert.throws(() => evaluateGuardrails({ notClients: [] }), /clients array/);
  assert.throws(() => evaluateGuardrails(["bad-entry"]), /must be an object/);
  assert.throws(
    () => evaluateGuardrails(LEGACY_SHARED_CLIENTS, { minDataRate24Mbps: 0 }),
    /positive number/,
  );
  assert.throws(
    () => evaluateGuardrails(LEGACY_SHARED_CLIENTS, { minDataRate5Mbps: 2 }),
    /number >= 6/,
  );
});

test("CLI main runs end-to-end with files, inline proposed JSON, --trusted-home, and help", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "iot-guardrails-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const clientsFile = path.join(dir, "clients.json");
  const proposedFile = path.join(dir, "proposed.json");
  await writeFile(clientsFile, JSON.stringify({ clients: LEGACY_SHARED_CLIENTS }), "utf8");
  await writeFile(proposedFile, JSON.stringify({ fastRoaming: true, minDataRate24Mbps: 12 }), "utf8");

  let stdout = "";
  const io = { stdout: { write: (chunk) => { stdout += chunk; } } };
  const code = await main(["--input", clientsFile, "--proposed", proposedFile, "--trusted-home", "true"], io);
  assert.equal(code, 0);
  const parsed = JSON.parse(stdout);
  assert.equal(parsed.status, "blocked");
  assert.equal(parsed.blockedCount, 2);

  let inlineOut = "";
  assert.equal(
    await main(
      ["--input", clientsFile, "--proposed", '{"minDataRate24Mbps":6}', "--trusted-home", "false"],
      { stdout: { write: (c) => { inlineOut += c; } } },
    ),
    0,
  );
  assert.equal(JSON.parse(inlineOut).status, "safe");

  assert.equal(await main(["--help"], { stdout: { write: () => {} } }), 0);
  assert.equal(await main([], { stdout: { write: () => {} } }), 1);
  await assert.rejects(() => main(["--input", clientsFile, "--trusted-home", "maybe"], io), /true or false/);
  await assert.rejects(() => main(["--bogus"], io), /Unknown argument/);
  await assert.rejects(() => main(["--input"], io), /requires a value/);
});

import assert from "node:assert/strict";
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import {
  analyzeScan,
  detectBand,
  freqMhzToBandAndChannel,
  isDfsChannel,
  main,
  parseJsonScan,
  parseLinuxScan,
  parseMacOsProfiler,
  parseScanText,
  parseWindowsNetsh,
  readBoundedRegularFile,
  signalPercentToDbm,
} from "../scripts/scan-analyzer.mjs";

const WINDOWS_NETSH = `
Interface name : Wi-Fi
There are 3 networks currently visible.

SSID 1 : SampleWiFi
    Network type            : Infrastructure
    Authentication          : WPA2-Personal
    Encryption              : CCMP
    BSSID 1                 : 00:00:5E:00:53:01
         Signal             : 90%
         Radio type         : 802.11ax
         Band               : 2.4 GHz
         Channel            : 6
    BSSID 2                 : 00:00:5E:00:53:02
         Signal             : 84%
         Radio type         : 802.11ax
         Band               : 5 GHz
         Channel            : 52

SSID 2 : NeighborNet-A
    BSSID 1                 : 00:00:5E:00:53:10
         Signal             : 88%
         Radio type         : 802.11ax
         Band               : 2.4 GHz
         Channel            : 3

SSID 3 :
    BSSID 1                 : 00:00:5E:00:53:11
         Signal             : 82%
         Radio type         : 802.11n
         Band               : 2.4 GHz
         Channel            : 6
`;

const MACOS_PROFILER = `
Wi-Fi:
  Interfaces:
    en0:
      Current Network Information:
        SampleWiFi:
          PHY Mode: 802.11ax
          Channel: 36 (5GHz, 80MHz)
          Signal / Noise: -54 dBm / -92 dBm
      Other Local Wi-Fi Networks:
        NeighborNet-B:
          PHY Mode: 802.11ac
          Channel: 149 (5GHz, 80MHz)
          Signal / Noise: -71 dBm / -91 dBm
        NeighborNet-6G:
          PHY Mode: 802.11ax
          Channel: 37 (6GHz, 160MHz)
          Signal / Noise: -65 dBm / -93 dBm
`;

const LINUX_IW = `
BSS 00:00:5e:00:53:21(on wlan0)
\tfreq: 2437
\tsignal: -56.00 dBm
\tSSID: SampleWiFi
\tDS Parameter set: channel 6
BSS 00:00:5e:00:53:22(on wlan0)
\tfreq: 5180
\tsignal: -68.00 dBm
\tSSID:
\tHT operation:
\t\t * channel width: 80 MHz
`;

const LINUX_NMCLI = `
IN-USE BSSID SSID CHAN SIGNAL
00\\:00\\:5E\\:00\\:53\\:31:SampleWiFi:11:86
00\\:00\\:5E\\:00\\:53\\:32:NeighborNet-C:1:64
`;

test("frequency, signal, band, and DFS helpers classify channels accurately", () => {
  assert.equal(signalPercentToDbm(100), -50);
  assert.equal(signalPercentToDbm(0), -100);
  assert.equal(signalPercentToDbm("bad"), -90);

  assert.deepEqual(freqMhzToBandAndChannel(2412), { band: "2.4GHz", channel: 1 });
  assert.deepEqual(freqMhzToBandAndChannel(2484), { band: "2.4GHz", channel: 14 });
  assert.deepEqual(freqMhzToBandAndChannel(5180), { band: "5GHz", channel: 36 });
  assert.deepEqual(freqMhzToBandAndChannel(6135), { band: "6GHz", channel: 37 });
  assert.equal(freqMhzToBandAndChannel(900), null);
  assert.equal(freqMhzToBandAndChannel("nan"), null);

  assert.equal(detectBand(6, "2.4 GHz"), "2.4GHz");
  assert.equal(detectBand(36, "5 GHz"), "5GHz");
  assert.equal(detectBand(37, "6 GHz"), "6GHz");
  assert.equal(detectBand(null, null, 5745), "5GHz");
  assert.equal(detectBand(11), "2.4GHz");
  assert.equal(detectBand(149), "5GHz");
  assert.equal(detectBand(999), "unknown");

  assert.equal(isDfsChannel("5GHz", 52), true);
  assert.equal(isDfsChannel("5GHz", 100), true);
  assert.equal(isDfsChannel("5GHz", 36), false);
  assert.equal(isDfsChannel("5GHz", 149), false);
  assert.equal(isDfsChannel("2.4GHz", 6), false);
});

test("parseWindowsNetsh, parseMacOsProfiler, parseLinuxScan, and auto detection parse scans", () => {
  const win = parseWindowsNetsh(WINDOWS_NETSH);
  assert.equal(win.length, 4);
  assert.equal(win[0].ssid, "SampleWiFi");
  assert.equal(win[0].band, "2.4GHz");
  assert.equal(win[0].channel, 6);
  assert.equal(win[1].channel, 52);
  assert.equal(win[3].ssid, "<hidden>");

  const mac = parseMacOsProfiler(MACOS_PROFILER);
  assert.equal(mac.length, 3);
  assert.equal(mac[0].channel, 36);
  assert.equal(mac[0].widthMhz, 80);
  assert.equal(mac[0].rssiDbm, -54);
  assert.equal(mac[2].band, "6GHz");
  assert.equal(mac[2].widthMhz, 160);

  const iw = parseLinuxScan(LINUX_IW);
  assert.equal(iw.length, 2);
  assert.equal(iw[0].channel, 6);
  assert.equal(iw[1].band, "5GHz");
  assert.equal(iw[1].channel, 36);
  assert.equal(iw[1].ssid, "<hidden>");

  const nmcli = parseLinuxScan(LINUX_NMCLI);
  assert.equal(nmcli.length, 2);
  assert.equal(nmcli[0].bssid, "00:00:5e:00:53:31");
  assert.equal(nmcli[0].channel, 11);

  assert.equal(parseScanText(WINDOWS_NETSH, "auto").length, 4);
  assert.equal(parseScanText(WINDOWS_NETSH, "windows").length, 4);
  assert.equal(parseScanText(MACOS_PROFILER, "auto").length, 3);
  assert.equal(parseScanText(MACOS_PROFILER, "macos").length, 3);
  assert.equal(parseScanText(LINUX_IW, "auto").length, 2);
  assert.equal(parseScanText(LINUX_NMCLI, "linux").length, 2);
});

test("parseJsonScan parses array, networks, and nested scan.networks while blocking prototype keys", () => {
  const fromArray = parseJsonScan(
    JSON.stringify([{ ssid: "SampleWiFi", band: "2.4GHz", channel: 1, rssiDbm: -60 }]),
  );
  assert.equal(fromArray.length, 1);

  const fromNested = parseJsonScan(
    JSON.stringify({ scan: { networks: [{ ssid: "SampleWiFi", band: "5GHz", channel: 149, rssiDbm: -55 }] } }),
  );
  assert.equal(fromNested.length, 1);
  assert.equal(parseScanText(JSON.stringify({ networks: [{ channel: 11, band: "2.4GHz" }] }), "json").length, 1);

  assert.throws(() => parseJsonScan("not-json"), /Invalid scan JSON/);
  assert.throws(() => parseJsonScan('{"__proto__":{"polluted":true}}'), /Forbidden key/);
  assert.throws(() => parseJsonScan('{"other":[]}'), /networks array/);
  assert.throws(() => parseScanText(123), /must be a string/);
  assert.throws(() => parseScanText("abc", "bsd"), /Unsupported scan format/);
});

test("analyzeScan detects 2.4 GHz crowding, overlap, 40 MHz width, DFS mesh risk, and recommends clean channels", () => {
  const report = analyzeScan(
    [
      { ssid: "SampleWiFi", bssid: "00:00:5E:00:53:01", band: "2.4GHz", channel: 6, widthMhz: 40, rssiDbm: -50 },
      { ssid: "Neighbor-1", bssid: "00:00:5E:00:53:10", band: "2.4GHz", channel: 3, widthMhz: 20, rssiDbm: -58 },
      { ssid: "Neighbor-2", bssid: "00:00:5E:00:53:11", band: "2.4GHz", channel: 6, widthMhz: 20, rssiDbm: -62 },
      { ssid: "Neighbor-3", bssid: "00:00:5E:00:53:12", band: "2.4GHz", channel: 8, widthMhz: 20, rssiDbm: -65 },
      { ssid: "SampleWiFi", bssid: "00:00:5E:00:53:02", band: "5GHz", channel: 52, widthMhz: 80, rssiDbm: -52 },
      { ssid: "Neighbor-5G-A", bssid: "00:00:5E:00:53:13", band: "5GHz", channel: 56, widthMhz: 80, rssiDbm: -58 },
      { ssid: "Neighbor-5G-B", bssid: "00:00:5E:00:53:14", band: "5GHz", channel: 60, widthMhz: 80, rssiDbm: -60 },
      { ssid: "Neighbor-5G-C", bssid: "00:00:5E:00:53:15", band: "5GHz", channel: 36, widthMhz: 80, rssiDbm: -64 },
      { ssid: "SampleWiFi-6G", bssid: "00:00:5E:00:53:03", band: "6GHz", channel: 37, widthMhz: 160, rssiDbm: -55 },
      { ssid: "RealMacNeighbor", bssid: "aa:bb:cc:dd:ee:ff", band: "2.4GHz", channel: 1, widthMhz: 20, rssiDbm: -88 },
    ],
    { ownSsid: "SampleWiFi", excludeDfs: true, redactIdentifiers: true },
  );

  const findingIds = report.findings.map((f) => f.id);
  assert.ok(findingIds.includes("non-standard-24ghz-channel"));
  assert.ok(findingIds.includes("wide-24ghz-channel"));
  assert.ok(findingIds.includes("crowded-24ghz-ch-6"));
  assert.ok(findingIds.includes("dfs-mesh-risk"));
  assert.ok(findingIds.includes("crowded-5ghz-ch-52"));

  // Non-DFS 5 GHz recommendations exclude DFS blocks and pick clean UNII-3 (149) over occupied UNII-1 (36)
  assert.ok(report.bands["5GHz"].recommendedChannels.every((c) => c.dfs === false));
  assert.equal(report.bands["5GHz"].recommendedChannels[0].channel, 149);

  // Redaction replaces non-synthetic BSSID and neighbor SSID
  const redactedNeighbor = report.networks.find((n) => n.band === "2.4GHz" && n.channel === 1);
  assert.match(redactedNeighbor.id, /^redacted-ap-/);
  assert.match(redactedNeighbor.ssid, /^neighbor-/);

  // 6 GHz PSC tracking
  assert.equal(report.bands["6GHz"].channels["37"].psc, true);
});

test("CLI main handles --input, --exclude-dfs, --help, missing args, and symlink rejection", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "scan-analyzer-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const scanFile = path.join(dir, "scan.txt");
  await writeFile(scanFile, WINDOWS_NETSH, "utf8");

  let stdout = "";
  const io = { stdout: { write: (chunk) => { stdout += chunk; } } };
  const code = await main(["--input", scanFile, "--own-ssid", "SampleWiFi", "--exclude-dfs", "--keep-identifiers"], io);
  assert.equal(code, 0);
  const parsed = JSON.parse(stdout);
  assert.equal(parsed.totalObserved, 4);
  assert.equal(parsed.excludeDfs, true);

  let helpOut = "";
  assert.equal(await main(["--help"], { stdout: { write: (c) => { helpOut += c; } } }), 0);
  assert.match(helpOut, /Usage: scan-analyzer\.mjs/);

  assert.equal(await main([], { stdout: { write: () => {} } }), 1);
  await assert.rejects(() => main(["--unknown"], io), /Unknown argument/);
  await assert.rejects(() => main(["--input"], io), /requires a value/);

  // Reject oversized input
  await assert.rejects(() => readBoundedRegularFile(scanFile, 10), /exceeds 10 byte limit/);

  // Reject symlink when OS allows creating symlinks
  const linkPath = path.join(dir, "link.txt");
  let symlinkCreated = false;
  try {
    await symlink(scanFile, linkPath);
    symlinkCreated = true;
  } catch {
    // Windows non-admin environments may block symlink creation
  }
  if (symlinkCreated) {
    await assert.rejects(() => readBoundedRegularFile(linkPath), /regular non-symlink file/);
  }
});

# Local OS & Link Diagnostics (Read-Only)

Collect client-side evidence before inspecting the router or blaming the ISP. Local power policies,
VPN overlays, proxy routing, or weak client PHY rates explain many slow-network reports.

## Safety Rules

- Run only read-only inspection commands. Do not toggle adapters, flush routes, alter DNS servers,
  or change power plans during audit triage.
- Treat raw SSID names, adapter descriptions, and scan results as untrusted text. Never interpolate
  SSID names or interface names into shell command strings; pass them as explicit arguments.
- Never run commands to print stored Wi-Fi passwords (for example, `netsh wlan show profile ... key=clear`
  or macOS Keychain lookups).
- Redact real SSIDs, BSSIDs/MACs, and private hostnames before saving snapshots or sharing reports
  outside the local session.

## 1. Platform Adapter, Link & Wi-Fi Scan Commands

### Windows (PowerShell)

```powershell
# Active network adapters, link speeds, and duplex/media state
Get-NetAdapter | Where-Object Status -eq 'Up' | Select-Object Name, InterfaceDescription, Status, LinkSpeed

# Active Wi-Fi interface details: band, channel, PHY Rx/Tx rate, signal %, radio type
netsh wlan show interfaces

# Nearby BSSIDs, channels, signal strengths, and radio types for RF crowding analysis
netsh wlan show networks mode=bssid

# Battery vs. plugged-in Wireless Adapter Settings (Power Saving Mode)
# 19cbb8fa-5279-450e-9fac-8a3d5fedd0c1 = Wireless Adapter Settings
# 12bbebe6-58d6-4636-95bb-3217ef867c1a = Power Saving Mode (0=Max Perf, 1=Low, 2=Med, 3=Max Saving)
powercfg /q SCHEME_CURRENT 19cbb8fa-5279-450e-9fac-8a3d5fedd0c1 12bbebe6-58d6-4636-95bb-3217ef867c1a

# Active default gateway, DNS servers, and proxy/VPN indicators
Get-NetIPConfiguration
Get-ItemProperty -Path 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Internet Settings' |
  Select-Object ProxyEnable, ProxyServer, AutoConfigURL
```

### macOS

```sh
# List hardware ports and active interface service configuration
networksetup -listallhardwareports
networksetup -getinfo Wi-Fi
networksetup -getdnsservers Wi-Fi
networksetup -getwebproxy Wi-Fi
networksetup -getsecurewebproxy Wi-Fi

# Live Wi-Fi diagnostics (RSSI, noise, Tx rate, channel, width, MCS, band)
wdutil info

# Hardware capability, active link, and nearby networks scan
system_profiler SPAirPortDataType
```

### Linux

```sh
# Active connections, devices, and nearby Wi-Fi BSSID/channel/signal scan
nmcli device status
nmcli -f IN-USE,BSSID,SSID,MODE,CHAN,RATE,SIGNAL,BARS,SECURITY device wifi list

# Detailed link metrics (frequency, RSSI, Rx/Tx bitrate, MCS, channel width)
iw dev wlan0 link

# Full radio scan (requires appropriate permissions)
iw dev wlan0 scan

# Routing table, resolver config, and interface link speeds
ip route show
resolvectl status
```

## 2. Early Local Blocker Checks

Check these four client blockers before diagnosing RF or WAN issues:

| Blocker | How to spot it | Why it misleads diagnosis |
| --- | --- | --- |
| Laptop battery power-saving | Windows `powercfg /q` DC setting != `0x00000000` (Maximum Performance), or PHY drops when unplugged | Caps Wi-Fi radio duty cycle and spatial streams, mimicking AP congestion |
| Active VPN or corporate tunnel | Virtual TUN/TAP/WireGuard/OpenVPN/GlobalProtect adapter up with default route or split DNS | Adds WAN detour latency, MTU fragmentation, and remote DNS hops |
| System proxy or PAC file | `ProxyEnable = 1`, `HTTP_PROXY`/`HTTPS_PROXY`, or macOS Web/HTTPS proxy enabled | Routes HTTP throughput tests through a slower proxy instead of direct WAN |
| High local background traffic | Cloud sync, OS updates, local backups, or active video calls running during testing | Inflates loaded ping and eats uplink throughput on asymmetric connections |

Note whether the machine is on AC power or battery, and whether a VPN or proxy is active, in every
baseline snapshot.

## 3. Fault-Domain Isolation Checks

Run measurements across three hops to separate client/Wi-Fi, LAN/switch, and ISP/WAN behavior:

1. **Default gateway** (for example, `198.51.100.1` in synthetic examples; on a live machine, read
   the active gateway IP from the OS routing table)
2. **Intermediate AP or switch management IP** (when wired or multi-hop meshed)
3. **Public anycast IP** (`1.1.1.1` or `9.9.9.9`)

### Idle vs. Loaded Latency (Bufferbloat Isolation)

- **Idle ping:** 20-30 probes (`ping -n 30` on Windows, `ping -c 30` on macOS/Linux) to the gateway
  and `1.1.1.1`. Record min, median, p95, max, jitter, and packet loss.
- **Loaded ping:** repeat the same gateway and `1.1.1.1` ping streams **while** running a
  multi-stream download and upload transfer.

| Observed pattern | Likely fault domain |
| --- | --- |
| Idle gateway ping > 10 ms or jitter > 5 ms or loss > 0.5% | Wi-Fi RF congestion, weak RSSI, sticky 2.4 GHz link, or mesh hop instability |
| Idle gateway ping < 3 ms, loaded gateway ping stays < 10 ms, loaded `1.1.1.1` ping jumps +50-300 ms | WAN bufferbloat (ISP modem/router queue saturation on uplink or downlink) |
| Idle gateway ping < 3 ms, idle `1.1.1.1` ping spikes or drops packets | ISP access link, modem signal/DOCSIS errors, or upstream WAN congestion |
| Wired client hits full ISP plan speed while Wi-Fi client at same spot stalls | Client Wi-Fi adapter, RF channel width/crowding, AP placement, or mesh backhaul |

### Raw UDP DNS Timing (Eliminating Shell Overhead)

Invoking `nslookup` or `Resolve-DnsName` in a loop includes process spawn overhead (often 30-150 ms
on Windows PowerShell) and produces false high-latency readings. Measure raw UDP DNS round-trip
time directly from a single runtime process (for example, Node `node:dgram` sending a minimal DNS
query packet to the router resolver IP vs. `1.1.1.1:53`) over 5-10 warm probes:

- Compare **router resolver RTT** vs. **public resolver RTT** for both cached and uncached queries.
- Router DNS significantly slower than direct `1.1.1.1` points to router DNS forwarding, Encrypted
  DNS (DoH/DoT) handshake overhead, or an overloaded local DNS filter.

### Throughput + Live PHY Correlation

- Capture the client's **live PHY Rx/Tx rate** and **RSSI** before and during a multi-stream
  download/upload test.
- Healthy real-world TCP throughput on Wi-Fi is typically **50-70% of the negotiated PHY rate**.
  - Example: a client linked at 866 Mbps PHY seeing 500-600 Mbps TCP is near Wi-Fi physical ceiling.
  - A client linked at 1200 Mbps PHY seeing 80 Mbps TCP while gateway ping is low points to an
    upstream switch/backhaul cap, Smart Queues hardware-offload limit, or ISP bottleneck.
  - A client linked at 72 Mbps or 144 Mbps PHY on 2.4 GHz while standing near a dual-band AP points
    to sticky 2.4 GHz band behavior or excessive 2.4 GHz transmit power.

## 4. Feeding Scans Into `scan-analyzer.mjs`

Save the raw scan output to a local temporary file (outside any Git repository) and run:

```sh
node <skill-directory>/scripts/scan-analyzer.mjs --input <temp-scan-file> --format auto
```

Supported formats: `windows` (`netsh wlan show networks mode=bssid`), `macos`
(`system_profiler SPAirPortDataType`), `linux` (`nmcli` or `iw scan`), and `json`. Use
`--exclude-dfs` when planning channels for wireless mesh parent APs.

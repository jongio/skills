# Wi-Fi, RF Spectrum & Legacy IoT Tuning

Wi-Fi is a shared half-duplex medium. Faster real-world throughput and lower latency come from clean
airtime, non-overlapping channels, balanced cell sizes, and protecting legacy clients from
incompatible security or roaming features.

## 1. Band & Channel Planning

### 2.4 GHz Band

- **Channel width:** always **20 MHz**. Using 40 MHz on 2.4 GHz consumes two-thirds of the band,
  forces coexistence fallback whenever a neighbor is detected, and breaks older IoT radios.
- **Allowed channels:** strictly **1, 6, and 11** (North America / universal non-overlapping set).
  Channels 2-5 and 7-10 create adjacent-channel interference, which degrades airtime worse than
  co-channel contention because radios cannot coordinate cleanly via CSMA/CA.
- **Multi-AP reuse:** assign different non-overlapping channels (1, 6, 11) to neighboring APs.
- **Transmit power:** keep 2.4 GHz power **6-12 dB lower than 5 GHz** (for example, Low or 9-12 dBm
  EIRP on 2.4 GHz paired with Medium/High or 17-20 dBm on 5 GHz). Because 2.4 GHz propagates
  further through walls, equal power makes 2.4 GHz look stronger and traps dual-band clients on slow
  2.4 GHz ("sticky clients").

### 5 GHz Band

- **Channel width:**
  - **80 MHz** is the default balance for modern home and small-office Wi-Fi 5/6/6E/7 deployments
    (provides 6 non-overlapping 80 MHz blocks including DFS, or 2 non-DFS blocks: UNII-1 ch 36-48
    and UNII-3 ch 149-161).
  - **40 MHz** is preferred in dense apartments or multi-AP deployments where 80 MHz channels collide
    with strong neighbors (`-70 dBm` or stronger).
  - **160 MHz** delivers higher peak speed only when spectrum is clean and clients support 160 MHz;
    it always spans DFS spectrum (UNII-2A / UNII-2C), halves available non-overlapping channels, and
    reduces SNR by ~3 dB per width doubling.
- **DFS channels (52-64, 100-144):**
  - Useful for wired APs in clean areas with low radar activity to escape crowded UNII-1/UNII-3.
  - Channel Availability Check (CAC) pauses service for 60 seconds (up to 10 minutes on weather
    radar channels 120-128) on boot or radar hit.
  - **Avoid DFS on wireless mesh parent APs** whenever radar events could force a sudden channel
    switch and drop the mesh backhaul link.
  - Verify legacy clients and regional devices support the chosen DFS channel before assigning it.

### 6 GHz Band (Wi-Fi 6E / Wi-Fi 7)

- **Channel width:** **80 MHz** or **160 MHz** (320 MHz on Wi-Fi 7 in clean environments).
- **Mandatory security:** 6 GHz requires **WPA3** and **PMF Required** per the Wi-Fi 6E/7 standard.
- **Preferred Scanning Channels (PSC):** prefer PSC primary channels (5, 21, 37, 53, 69, 85, 101,
  117, 133, 149, 165, 181, 197, 213) so 6 GHz clients discover the AP quickly without full-band
  passive scanning.
- **Coexistence with legacy clients:** never force WPA3-only or PMF Required on a shared
  2.4/5 GHz SSID just to enable 6 GHz if Wi-Fi 3/4 legacy devices share that SSID; use a dedicated
  6 GHz-capable modern SSID or verify WPA2/WPA3 transition behavior where the vendor supports
  per-band security profiles cleanly.

## 2. Transmit Power & Roaming Balance

Clients decide when to roam, not the AP. Running every AP at `Auto` (usually maximum power) causes
three classic problems:

1. Clients cling to a distant AP at `-78 dBm` while standing next to a closer AP.
2. Asymmetric link budgets: the high-power AP shouts at 23-26 dBm, so the client hears it, while the
   phone or laptop replies at 12-15 dBm and drops upstream packets.
3. Co-channel interference between your own APs grows across floors and rooms.

**Target tuning:**

- Keep cell overlap around `-65 dBm` to `-67 dBm` on 5 GHz at the midpoint between adjacent APs.
- Keep 2.4 GHz **6-12 dB below 5 GHz** on each AP.
- Prefer lowering transmit power over setting aggressive Minimum RSSI kick thresholds (forced kicks
  break voice calls and cause IoT reconnect loops).

## 3. Wireless Meshing Health

Every wireless mesh hop shares airtime with clients and roughly halves effective throughput on a
dual-band radio.

- **Wired first:** run Ethernet (or MoCA 2.5 where coax exists) to every AP that can be wired.
- **Parent uplink RSSI:** target **`-60 dBm` or better** (for example, `-55 dBm`) on the 5 GHz
  backhaul link. Worse than `-65 dBm` degrades modulation and causes jitter spikes; worse than
  `-70 dBm` requires relocating the meshed AP closer to its parent.
- **Disable mesh-connect on wired APs:** a wired AP with wireless uplink enabled can fail over onto
  a slow mesh loop during brief switch reboots or PoE resets.
- **Disable unused mesh-parent beacons on leaf APs:** leaf APs that serve no downstream wireless
  children should disable wireless downlink / mesh-parent broadcasting to save airtime.
- **Channel stability:** keep mesh parent 5 GHz channels on non-DFS spectrum (UNII-1 or UNII-3)
  unless the area is verified radar-free and fallback impact is accepted.

## 4. SSID & Airtime Efficiency Controls

| Control | Recommendation | Notes & Caveats |
| --- | --- | --- |
| Minimum Basic Data Rate (2.4 GHz) | **6 Mbps** on shared SSIDs with legacy IoT; 12 Mbps only on modern-only SSIDs | 6 Mbps disables 1/2/5.5 Mbps 802.11b beacons and probes while keeping 802.11g OFDM working |
| Minimum Basic Data Rate (5 GHz) | **12 Mbps** (or 24 Mbps in dense multi-AP layouts) | Cuts beacon overhead and encourages timely roaming |
| BSS Transition (802.11v) | **On** | Advises modern clients of better APs without hard disconnects; safe for legacy clients |
| Proxy ARP | **On** | AP answers ARP for sleeping wireless clients, cutting broadcast chatter |
| Multicast-to-Unicast (IGMPv3 / Multicast Enhancement) | **On** for streaming media | Converts low-rate multicast streams to high-rate unicast without breaking discovery |
| Band Steering | **Off** or **Prefer 5 GHz** only after Tx power is balanced | Proper 6-12 dB power offset solves sticky clients cleanly without probe delays |
| Fast Roaming (802.11r) | **Off** on shared SSIDs with legacy IoT; On only for modern-only WPA2/WPA3-Enterprise or validated client sets | Many Wi-Fi 3/4 printers, smart plugs, and thermostats refuse to associate when 802.11r is advertised |
| UAPSD (WMM Power Save) | **Off** on shared SSIDs with legacy IoT | Known to stall packets or drop older IoT devices |
| DTIM Period | 1 (default) or **3** on 5 GHz/modern SSIDs | DTIM 3 improves smartphone battery life; verify older IoT devices stay responsive |
| Aggressive Multicast Suppression / Block LAN to WLAN Broadcast | **Off** on trusted home networks | Breaks AirPlay, Chromecast, Sonos, HomeKit, and local mDNS printer discovery |
| Hidden auto-link / provisioning SSIDs | **Off** when unused | Extra virtual SSIDs add management beacon airtime on every radio |

## 5. Legacy Client & IoT Compatibility Gate (Mandatory)

Before proposing any SSID security, roaming, or data-rate change, inventory every connected wireless
client and run `scripts/iot-guardrails.mjs`.

| Client class detected on shared SSID | Blocked changes on that shared SSID | Safe alternative |
| --- | --- | --- |
| Wi-Fi 3 (802.11g) printers, older thermostats, appliances | WPA3-only, PMF Required, MLO, Fast Roaming (802.11r), UAPSD, 2.4 GHz Min Data Rate > 6 Mbps | Keep WPA2 (or validated WPA2/WPA3 Transition if every client tolerates it), PMF Optional/Disabled, 2.4 GHz Min Rate at **6 Mbps**, 5 GHz at **12 Mbps**, 802.11r Off, UAPSD Off |
| Legacy Wi-Fi 4 (802.11n) smart plugs, sensors, older cameras | WPA3-only, PMF Required, MLO, Fast Roaming (802.11r), UAPSD, 2.4 GHz Min Data Rate > 6 Mbps | Isolate legacy IoT onto a dedicated 2.4 GHz WPA2 SSID if you want WPA3/MLO/802.11r on the main SSID |
| AirPlay, Chromecast, mDNS printers, smart speakers | Aggressive Multicast/Broadcast Suppression without explicit exceptions | Keep Multicast Suppression off on trusted home LANs; scope mDNS proxy cleanly across VLANs only if segmented |

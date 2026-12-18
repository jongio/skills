# Ubiquiti UniFi Deep Audit & Optimization Reference

Use this reference when the local network runs a Ubiquiti UniFi gateway (UDM, UDM-Pro/SE/Max, UCG,
UXG), UniFi switches, or UniFi Access Points (U6/U7/AC series).

## Access & Privacy Rules

- Prefer an already-authenticated UniFi Network browser session when browser automation is
  available; otherwise walk the user through exact UniFi Network settings paths.
- Never ask for UniFi account passwords, local admin passwords, MFA codes, Wi-Fi passphrases, or
  API keys in chat. Never inspect cookies, localStorage, sessionStorage, or password fields.
- Capture only sanitized settings and device/client capabilities (radio generation, band, RSSI,
  channel, width, link speed) without recording credentials or unredacted personal identifiers.

## 1. UniFi Network Audit Map (Read-Only Inventory)

Inspect these sections in the UniFi Network web UI (Settings paths reflect current UniFi Network
8.x/9.x layouts; note minor label differences if an older controller version is observed):

| Domain | UniFi Network Path | What to record |
| --- | --- | --- |
| Gateway & WAN | **Settings -> Internet -> Primary (WAN1)** | ISP link speed, gateway built-in Speed Test (down/up/latency), Smart Queues on/off + caps, WAN DNS servers, IPv6 mode (DHCPv6-PD / SLAAC / Disabled) |
| Encrypted DNS | **Settings -> Security -> Protection / DNS** (or **Internet -> DNS Shield**) | Whether DNS Shield / DoH is enabled and which upstream servers are active |
| Global AP Settings | **Settings -> WiFi -> Global AP Settings** | Nightly Channel Optimization, global 2.4/5/6 GHz channel widths, global Tx power, Wireless Meshing toggle |
| Per-AP Radios & Mesh | **UniFi Devices -> [AP] -> Settings -> Radios & Meshing** | Wired vs. Wireless uplink, parent AP & uplink RSSI, `Allow Wireless Uplink` / `Mesh Connect`, `Allow Meshing to Other APs` / `Mesh Parent`, per-band channel, width, Tx power, port link speed (100M / 1GbE / 2.5GbE) |
| SSID & Airtime | **Settings -> WiFi -> [SSID]** | Bands enabled, Security Protocol (WPA2 / WPA2-WPA3 / WPA3), PMF, MLO, Band Steering, BSS Transition, Fast Roaming (802.11r), Proxy ARP, UAPSD, Multicast Enhancement, Multicast and Broadcast Control, Minimum Data Rate Control (2.4 and 5 GHz), DTIM Period |
| Provisioning / Hidden SSIDs | **Settings -> System -> Advanced** | Wireless Connectivity / New WiFi Device Auto-Link / Element Adoption (creates hidden SSIDs consuming beacon airtime) |
| Client Inventory | **Client Devices** (filter: Wireless) | Wi-Fi generation (Wi-Fi 3 / 4 / 5 / 6 / 6E / 7), band, signal dBm, Tx/Rx PHY rate, AP attachment, device class (printer, thermostat, smart plug, media cast, laptop/phone) |
| Switches & LAN | **Settings -> Networks -> [LAN/VLAN]** and **UniFi Devices -> [Switch] -> Settings** | IGMP Snooping, mDNS proxy scope, DHCP Guarding, Flow Control, Jumbo Frames, RSTP/STP enabled and per-switch Bridge Priority, uplink port speeds and PoE budget |

## 2. UniFi-Specific Pitfalls & Diagnostics

### WAN: Smart Queues, Hardware Offload, Flow Control, DNS, and IPv6

- **Smart Queues (QoS / fq_codel):**
  - On connections **under ~300 Mbps** (especially asymmetric cable/DSL with 10-40 Mbps upload),
    Smart Queues dramatically cuts bufferbloat when set to ~85-95% of measured gateway speed.
  - On **gigabit / multi-gigabit fiber (500 Mbps - 2+ Gbps)**, Smart Queues disables hardware
    offload on many UniFi gateways and can cap WAN throughput well below line rate. Verify via the
    gateway's built-in speed test and loaded ping before enabling or disabling Smart Queues.
- **Flow Control (802.3x):**
  - Enabling global Flow Control (**Settings -> Networks -> Global Switch Settings**) often smooths
    throughput mismatches between 2.5 GbE / 10 GbE uplinks and 1 GbE clients or APs, eliminating
    micro-burst TCP retransmits.
- **WAN DNS vs. DNS Shield (Encrypted DNS):**
  - Check raw UDP DNS timing against the gateway vs. `1.1.1.1`. Misconfigured or distant DNS Shield
    endpoints add 40-150 ms to every uncached lookup. Compare standard low-latency resolvers
    (for example, Cloudflare `1.1.1.1` / `1.0.0.1` or Quad9 `9.9.9.9`) against ISP DNS.
- **IPv6 Verification:**
  - Enabling DHCPv6-PD when the ISP does not delegate a routable prefix leaves interfaces in a
    broken dual-stack or timeout state. After enabling IPv6, verify an active routable global IPv6
    prefix on the WAN/LAN and test IPv6 connectivity; **revert IPv6 to Disabled** immediately if no
    routable prefix is assigned.

### Radios, Channel Optimization, and Wireless Meshing

- **Auto Power & Nightly Channel Optimization:**
  - UniFi `Auto` transmit power defaults to **High** on most APs, creating sticky 2.4 GHz clients
    and AP-to-AP overlap.
  - Prefer explicit non-overlapping static channels (2.4 GHz: 1/6/11 at 20 MHz; 5 GHz: clean
    non-overlapping 40 or 80 MHz channels verified by neighbor scan) and explicit Tx power (for
    example, 2.4 GHz Low or Custom 9-12 dBm; 5 GHz Medium/High or Custom 17-20 dBm so 2.4 GHz stays
    6-12 dB below 5 GHz).
  - If Nightly Channel Optimization repeatedly moves a mesh parent onto a DFS channel or creates
    co-channel overlaps across adjacent APs, disable it and pin vetted channels.
- **Wireless Meshing Controls (Per-AP):**
  - **Wired APs:** disable **Mesh Connect** (wireless uplink) so a wired AP never falls back to a
    wireless uplink. Keep **Mesh Parent** (downlink) enabled *only* on wired APs that actively serve
    a downstream wireless-meshed AP.
  - **Leaf APs (wired or meshed with no wireless children):** disable **Mesh Parent** (downlink) so
    they stop broadcasting unused mesh beacons.
  - **Meshed APs:** target parent uplink RSSI of **`-60 dBm` or better** on 5 GHz, and keep the
    parent AP's 5 GHz radio on a **non-DFS channel** (UNII-1 or UNII-3) so radar events do not sever
    backhaul.
  - **All-wired deployments (zero meshed APs):** disable global **Wireless Meshing** and **New WiFi
    Device Auto-Link** (Element Adoption) completely to reclaim airtime and remove hidden SSIDs.

### SSID Airtime & Legacy IoT Safety on UniFi

Check **Client Devices** first and run `scripts/iot-guardrails.mjs`. On a shared main SSID with
Wi-Fi 3 (802.11g) or legacy Wi-Fi 4 IoT devices:

- **Security:** keep WPA2 (or carefully tested WPA2/WPA3 Transition); do **not** enable WPA3-only,
  PMF Required, or MLO on the shared SSID.
- **Roaming & Power Save:** keep **Fast Roaming (802.11r)** Off and **UAPSD** Off; keep **BSS
  Transition (802.11v)** On and **Proxy ARP** On.
- **Minimum Data Rate Control:** enable Manual control and set **2.4 GHz = 6 Mbps** and
  **5 GHz = 12 Mbps** (do not push 2.4 GHz to 12 Mbps while 802.11g / legacy IoT shares the SSID).
- **Multicast:** enable **Multicast Enhancement** (IGMPv3 multicast-to-unicast) while keeping
  **Multicast and Broadcast Control** (aggressive suppression) **Off** on trusted home LANs so
  AirPlay, Chromecast, and local printers stay discoverable.
- **Separate IoT SSID option:** if the user wants WPA3, MLO, 802.11r, or higher minimum data rates
  for modern Wi-Fi 6E/7 clients, propose isolating legacy IoT onto a dedicated 2.4 GHz WPA2 SSID as
  a separate user-approved step.

### Switches & LAN Health on UniFi

- **RSTP / STP Priority:** assign explicit bridge priorities matching topology depth so the core
  switch (or gateway switch) is deterministically the root bridge:
  - Core switch: `4096`
  - Distribution / secondary switches: `8192`
  - Access / edge switches: `16384` or `32768`
  - Enable STP/RSTP per switch and confirm no inadvertent loops or blocking ports on uplinks.
- **Port Link Speeds & PoE+:** inspect every gateway-to-switch and switch-to-AP port. Spot cables
  negotiating at `100 Mbps FE` (bad termination/cable), 1 GbE bottlenecks on 2.5 GbE-capable APs
  (like U6-Enterprise / U7-Pro), or PoE vs. PoE+ budget pressure causing AP resets.
- **IGMP Snooping & mDNS:** enable IGMP Snooping on LANs with multicast streaming; enable mDNS
  reflector/proxy only across VLANs that intentionally share casting or printing services.
- **DHCP Guarding:** enable DHCP Guarding pointing at the authoritative gateway IP to stop rogue
  DHCP servers from hijacking LAN leases.
- **Jumbo Frames:** keep **Off** (standard 1500 MTU) unless every device on an isolated storage VLAN
  is verified end-to-end for 9000 MTU.

## 3. UniFi Dependency-Ordered Apply & Verification

Apply only user-approved batches in this order:

1. **Global AP Settings** (channel widths, Nightly Channel Optimization, global Wireless Meshing)
2. **Per-AP Radios, Mesh, and Transmit Power** (channels, Tx power balance, mesh-connect / mesh-parent)
3. **SSID Airtime & Compatibility Settings** (BSS Transition, Proxy ARP, Multicast Enhancement,
   Minimum Data Rates, DTIM, hidden auto-link SSIDs)
4. **Switch & LAN Settings** (Flow Control, RSTP priorities, IGMP Snooping, DHCP Guarding, mDNS)
5. **WAN Settings** (WAN DNS, Smart Queues, IPv6)

After provisioning finishes (~15-30 seconds Wi-Fi reconnect; wired stays up):

1. Confirm every gateway, switch, and AP returns to `Online` in **UniFi Devices**.
2. Confirm every meshed AP shows parent uplink RSSI `-60 dBm` or better.
3. Confirm legacy IoT devices and primary laptops/phones reappear in **Client Devices**.
4. Re-run gateway speed test, raw UDP DNS timing, and client Wi-Fi throughput/loaded ping; revert
   any change that fails verification (including disabling IPv6 if no routable prefix is assigned).

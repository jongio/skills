# Generic Router, Mesh & Gateway Reference

Use this reference for non-UniFi home, prosumer, and small-office routers and mesh systems: ASUS /
Asuswrt-Merlin, TP-Link Omada / Deco / Archer, Eero, Netgear Orbi / Nighthawk, OpenWrt,
pfSense / OPNsense, and ISP combo modem/routers.

## Guided Collection Without Browser Access

When browser automation is unavailable or the user prefers manual control:

1. Ask the user for their router vendor/model and whether an ISP modem/ONT sits upstream.
2. Walk the user through one read-only screen at a time (WAN/Internet, Wireless 2.4/5/6 GHz,
   Mesh/Nodes, Client List, LAN/Switch/QoS).
3. Never ask for router admin passwords, Wi-Fi passphrases, or session tokens.
4. Record any hidden or vendor-locked setting as **Not verified** rather than guessing its value.

## Cross-Vendor Settings Map

| Optimization domain | ASUS / Asuswrt-Merlin | TP-Link Omada / Deco / Archer | Eero / Netgear Orbi | OpenWrt / pfSense / OPNsense |
| --- | --- | --- | --- | --- |
| 2.4 GHz width & channel | Wireless -> General -> 2.4 GHz: 20 MHz, ch 1/6/11 | Wireless -> 2.4G: 20 MHz, ch 1/6/11 (Deco auto-optimizes) | Eero auto-selects; Orbi: Wireless -> 2.4 GHz ch 1/6/11 | OpenWrt `/etc/config/wireless`: `htmode HT20`, ch 1/6/11 |
| 5 GHz width & DFS | Wireless -> General -> 5 GHz: 40/80 MHz; uncheck Auto DFS if mesh backhaul drops | Omada Devices -> Radios -> 5G: 40/80 MHz; avoid DFS on mesh root | Orbi: separate backhaul radio on tri-band; check node link state | OpenWrt: `htmode HE80` or `VHT80`; verify country code (`regdomain`) |
| Tx power balance | Wireless -> Professional -> Tx power adjustment (2.4 GHz lower than 5 GHz) | Omada AP -> Radios -> Tx Power (2.4G Low, 5G Medium/High) | Orbi: Advanced -> Wireless -> Transmit Power Control (2.4G 50%, 5G 100%) | OpenWrt: `txpower` per radio (keep 2.4 GHz 6-12 dB below 5 GHz) |
| Bufferbloat / SQM | Adaptive QoS -> Cake / fq_codel (check hardware NAT offload impact on gigabit) | QoS -> Bandwidth Control (verify line-rate impact on gigabit) | Eero: Discover -> Eero Labs -> Optimize for Conferencing and Gaming (SQM) | OpenWrt `luci-app-sqm` (CAKE / `piece_of_cake`); pfSense/OPNsense FQ-CoDel limiters |
| Roaming & airtime | Wireless -> Professional -> Roaming Assistant, Airtime Fairness, IGMP Snooping, Proxy ARP | Omada -> WLAN -> Fast Roaming (off for shared IoT), Band Steering, Multicast-to-Unicast | Eero: Client Steering; Orbi: MU-MIMO, Fast Roaming (test IoT) | OpenWrt: `ieee80211v`, `ieee80211k`; keep `ieee80211r` off on shared legacy IoT SSIDs |
| WAN DNS & IPv6 | WAN -> Internet Connection -> DNS Server; IPv6 page (verify routable prefix) | Network -> Internet -> WAN DNS; IPv6 (revert if no prefix delegated) | Network Settings -> DNS (Custom); IPv6 toggle | DHCP/DNS (`dnsmasq` / Unbound); verify DHCPv6-PD prefix on WAN/LAN |

## Common Non-UniFi Pitfalls

### 1. ISP Combo Modem/Router + Personal Router (Double NAT)

- **Symptom:** WAN IP on the personal router is an RFC 1918 private address (for example,
  `192.168.1.x` or `10.0.0.x`), or two overlapping Wi-Fi radios broadcast from the same shelf.
- **Fix (approval-gated):** place the ISP combo unit into **Bridge Mode** or **IP Passthrough** and
  disable its built-in Wi-Fi radios so the primary router owns NAT, DHCP, and clean RF channels.
- **CGNAT check:** if the ISP assigns `100.64.0.0/10` on the WAN even in bridge mode, note Carrier
  Grade NAT as an ISP characteristic rather than local double NAT.

### 2. Locked Consumer Mesh Systems (Eero, Google Nest, Basic Deco)

- Many consumer mesh kits hide manual channel selection, channel width, and Tx power controls.
- Focus on levers that actually work on locked kits:
  1. **Wired Ethernet or MoCA 2.5 backhaul** between mesh nodes.
  2. **Node placement:** move wireless leaf nodes halfway between the gateway and the dead zone
     (target `-60 dBm` or better parent link), rather than inside the dead zone itself.
  3. **Disable duplicate ISP gateway Wi-Fi** so it stops crowding nearby channels.
  4. **Check SQM / gaming optimization** and custom low-latency DNS (`1.1.1.1` / `9.9.9.9`).
  5. **Legacy IoT safety:** use the vendor's temporary 2.4 GHz pause or dedicated IoT/Guest 2.4 GHz
     SSID rather than forcing WPA3-only on the main network.

### 3. Hardware Offload vs. QoS / SQM

- On ARM/MIPS home routers and OpenWrt devices, enabling software SQM (`CAKE` / `fq_codel`) disables
  hardware NAT/flow offload.
- Rule of thumb:
  - ISP download/upload **under ~300 Mbps** with loaded ping spikes > +40 ms: SQM usually improves
    responsiveness significantly when capped at 85-95% of measured WAN speed.
  - ISP **500 Mbps - 2+ Gbps**: verify CPU ceiling first; if SQM caps throughput below line rate,
    test whether bufferbloat exists only on upload (shape upload only) or requires hardware with a
    faster CPU.

### 4. Switch & Cabling Checks

- Inspect unmanaged and managed switch link LEDs or port status tables for unexpected `100 Mbps`
  negotiations caused by damaged Cat5e/Cat6 terminations.
- Confirm wired mesh backhaul links traverse gigabit or 2.5 GbE ports and that managed switches
  avoid STP loops or mismatched IGMP Querier settings.

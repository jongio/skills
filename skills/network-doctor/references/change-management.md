# Approval-Gated Change Management, Verification & Rollback

`network-doctor` runs read-only by default. Live changes to router, gateway, switch, access point,
or local OS settings are permitted only in `network-doctor fix` mode after the user explicitly
approves the exact proposed changes.

## 1. Approval Boundary

Never infer approval from a request to audit, diagnose, check Wi-Fi, optimize, or even a broad
"fix my Wi-Fi" prompt. Before applying any change:

1. Complete the read-only OS triage, router/AP/switch audit, and legacy client/IoT inventory.
2. Run `scripts/iot-guardrails.mjs` against the observed client inventory and proposed SSID/radio
   changes. Remove or revise any blocked change before proposing it.
3. Save a sanitized pre-change baseline snapshot via `scripts/baseline-store.mjs`.
4. Present a plain-language summary organized into logical fix batches with every field below:

| Field | Required detail |
| --- | --- |
| Batch & Scope | Exact device or surface (Global AP, AP radio, SSID, Switch/LAN, WAN, or Local OS) |
| Setting | Exact setting name as shown in the router UI or OS |
| Current Value | Directly observed pre-change value |
| Proposed Value | Exact target value |
| Compatibility Check | Legacy Wi-Fi 3/4 IoT impact, DFS/mesh impact, or offload impact |
| Expected Disruption | Concrete reconnect impact (for example, 15-30 s Wi-Fi drop; wired stays up) |
| Rollback Step | Exact setting and prior value to restore if verification fails |
| Verification Check | Exact post-change check confirming success |

5. Ask for explicit user approval (`ask_user` when available) letting the user choose which fix
   batches to apply (or decline all changes and keep the report only).

Separate high-risk changes into their own explicit confirmation item and never bundle them silently
inside a routine airtime batch:

- Switching SSID security modes (WPA2 -> WPA2/WPA3 or WPA3) or PMF settings
- Creating or migrating legacy IoT devices to a separate SSID
- Enabling or changing IPv6 or WAN DNS / DNS Shield
- Disabling Wireless Meshing when any AP currently relies on wireless uplink
- Changing RSTP root bridge priority or switch port VLAN assignments
- Modifying local OS power plans, adapter drivers, or DNS resolver configuration

## 2. Drift Check Before Execution

Immediately before applying an approved batch, re-read the current target settings from the router
UI or OS. If any setting differs from the approved `Current Value`, stop and present the updated
state for fresh approval.

## 3. Dependency-Ordered Apply Sequence

Apply approved batches in strict dependency order so dependent radios and links settle cleanly
without cascading disconnects:

1. **Batch 1 - Global Channel Widths & Global Wireless Settings**
   - Set global 2.4 GHz (20 MHz) and 5/6 GHz widths, disable Nightly Channel Optimization if static
     vetted channels are planned, and keep global Wireless Meshing enabled if any AP is wireless.
2. **Batch 2 - Per-AP Radios, Mesh & Transmit Power**
   - Pin vetted non-overlapping channels (keeping DFS off mesh parent APs), balance 2.4 GHz Tx
     power 6-12 dB below 5 GHz, disable mesh-connect on wired APs, and disable unused mesh-parent
     beacons on leaf APs. Wait for APs to finish provisioning and return `Online`.
3. **Batch 3 - SSID Airtime & Compatibility Toggles**
   - Apply verified-safe toggles (BSS Transition 802.11v, Proxy ARP, Multicast Enhancement,
     safe Minimum Data Rates capped at 6 Mbps / 12 Mbps when legacy IoT shares the SSID, DTIM,
     and disabling unused hidden auto-link SSIDs). Wait 15-30 seconds for Wi-Fi clients to
     reassociate.
4. **Batch 4 - Switch & LAN Settings**
   - Apply Flow Control, RSTP priorities (core -> distribution -> access), IGMP Snooping, DHCP
     Guarding, and scoped mDNS proxy. Confirm wired links remain stable.
5. **Batch 5 - WAN DNS, Smart Queues & IPv6**
   - Apply WAN DNS, Smart Queues adjustments, or IPv6 last so LAN and Wi-Fi telemetry remain
     reachable throughout. Test IPv6 prefix delegation immediately after enabling.

Pause between batches if any error, unexpected provisioning stall, or device disconnect occurs. Do
not continue to the next batch while a previous batch is unverified.

## 4. Mandatory Four-Point Post-Change Verification

After applying approved changes, verify all four items and record a post-change sanitized snapshot:

1. **Infrastructure Online:** confirm every gateway, switch, and access point returns to `Online`
   status with expected port link speeds (1 GbE / 2.5 GbE).
2. **Mesh Uplink Health:** confirm every wireless-meshed AP connects to its expected parent AP with
   uplink signal **`-60 dBm` or better** (and no unexpected fallback of a wired AP onto mesh).
3. **Client & Legacy IoT Reconnection:** confirm previously connected legacy Wi-Fi 3/4 IoT devices
   (printers, thermostats, smart plugs) and primary laptops/phones reconnect cleanly and maintain
   local discovery (AirPlay, Chromecast, printing).
4. **Live Performance Re-Measurement:** re-run gateway speed test, raw UDP DNS latency (router vs.
   public), and client Wi-Fi PHY rate, throughput, and idle/loaded ping, then run
   `scripts/baseline-store.mjs compare` against the pre-change baseline.

## 5. Immediate Revert Protocol

Revert a specific change immediately if any verification gate fails:

- **IPv6 yields no routable prefix or causes lookup timeouts:** revert IPv6 to `Disabled` and verify
  dual-stack errors clear.
- **Legacy IoT clients fail to reconnect within 2-3 minutes:** revert the SSID security, minimum
  data rate, or roaming toggle from Batch 3 to its exact recorded `Current Value`.
- **Meshed AP drops offline or uplink degrades worse than `-60 dBm`:** revert the parent AP channel
  or Tx power change from Batch 2.
- **Gateway speed drops below baseline after enabling Smart Queues:** revert Smart Queues to `Off`
  (or adjust upload-only shaping) and re-measure gateway speed.
- **DNS latency regresses after changing WAN DNS or Encrypted DNS:** restore prior WAN DNS servers
  and re-run raw UDP DNS timing.

Record every applied, verified, or reverted change in the final report and post-change baseline.

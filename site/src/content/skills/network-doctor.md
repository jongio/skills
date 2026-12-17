---
title: network-doctor
tagline: "Diagnose local Wi-Fi, LAN, switch, router, and ISP issues with RF analysis, legacy IoT guardrails, and approval-gated optimization."
useWhen: "When local Wi-Fi is slow, latency or bufferbloat spikes, mesh backhaul drops, channels overlap, or a UniFi or home router needs an evidence-first audit and safe, user-approved tuning."
repoPath: skills/network-doctor
thumb: images/thumb-network-doctor.png
install:
  - label: Install for GitHub Copilot
    cmd: "npx skills add jongio/skills --skill network-doctor"
  - label: Install from the plugin marketplace
    cmd: "copilot plugin marketplace add jongio/skills && copilot plugin install network-doctor@jongio-skills"
---

## What it does

`network-doctor` separates local client and OS blockers from Wi-Fi RF congestion,
mesh backhaul bottlenecks, switch and LAN misconfigurations, and ISP or WAN
latency, then prepares approval-gated improvements with verification and rollback.

- Runs strictly read-only OS triage across Windows, macOS, and Linux, checking
  adapters, PHY link rates, RSSI, nearby BSSIDs, battery throttling, VPN or
  proxy overlays, idle vs. loaded latency, raw UDP DNS timing, and throughput.
- Audits router, switch, and access point configuration across WAN, Smart
  Queues, 2.4/5/6 GHz radios, DFS channels, transmit power balance, wireless
  mesh uplinks, SSID airtime controls, and switching (with a deep Ubiquiti
  UniFi reference pack alongside generic router guidance).
- Enforces a mandatory legacy Wi-Fi 3/4 IoT compatibility gate before applying
  WPA3-only, PMF Required, MLO, Fast Roaming (802.11r), UAPSD, aggressive
  multicast suppression, or overly high minimum basic data rates on shared SSIDs.
- Applies changes only after explicit user approval, in dependency order, with
  four-point post-change verification and rollback steps.
- Stores sanitized before/after snapshots to measure real gains and flag
  regressions without exposing private network details or credentials.

## Use it

```text
network-doctor
network-doctor audit
network-doctor wifi
network-doctor fix
network-doctor compare
```

For public domain DNS, DNSSEC, TLS, CDN, or email authentication audits, use
`dns-doctor`. For repository security audits, use `secops-doctor`.


---
author: @jongio
status: approved
---

# Network Doctor

## Problem

Local Wi-Fi, LAN, switch, router, and ISP performance complaints often get misdiagnosed because
client-side power throttling, VPN/proxy overlays, RF channel crowding, wireless mesh instability,
bad Ethernet cables, and WAN bufferbloat share the same user symptom ("the Wi-Fi feels slow").
Naive router tuning also breaks older Wi-Fi 3 (802.11g) and Wi-Fi 4 (802.11n) IoT devices
(printers, thermostats, smart plugs) when WPA3-only, PMF Required, MLO, Fast Roaming (802.11r),
UAPSD, aggressive multicast suppression, or overly high minimum data rates are enabled on a shared
SSID.

Users need a portable, evidence-first skill in `jongio/skills` that isolates each fault domain
from read-only measurements, enforces legacy IoT compatibility guardrails before proposing SSID
changes, guides deep Ubiquiti UniFi and generic router tuning behind explicit approval gates, and
verifies real before/after gains with rollback triggers.

## Goals

- Join the `jongio/skills` `*-doctor` family with a clean boundary beside `dns-doctor` (public
  domain DNS/DNSSEC/TLS/CDN/mail) and `secops-doctor` (repository/app/container/CI security).
- Provide four modes: `network-doctor` / `network-doctor audit` (read-only triage),
  `network-doctor wifi` (RF, mesh, power, client compatibility), `network-doctor fix` (audit first,
  approval-gated dependency-ordered changes, four-point verification, rollback), and
  `network-doctor compare` (sanitized before/after baseline delta comparison).
- Ship zero-dependency Node.js diagnostic tools (`scan-analyzer.mjs`, `iot-guardrails.mjs`,
  `baseline-store.mjs`) with deterministic `node:test` coverage at 90% line/branch/function floors.
- Protect user privacy and credentials: never ask for or scrape router passwords, Wi-Fi
  passphrases, API keys, cookies, or local storage, and never persist or commit real SSIDs, MACs,
  private/ISP IPs, ISP names, neighbor networks, or personal paths.
- Ship Vally 0.22 strict-compliant capability evals with synthetic fixtures and full repository
  manifest, catalog, Dependabot, and README registration.

## Acceptance Criteria

- **AC-1:** `skills/network-doctor/SKILL.md` declares portable frontmatter (`name`, `description`,
  `metadata.version: "1.0.0"`), clean sibling boundaries (`dns-doctor`, `secops-doctor`), all four
  modes, explicit evidence states, safety rules, workflow steps, and exit criteria.
- **AC-2:** Five modular reference packs cover cross-platform OS diagnostics (Windows, macOS,
  Linux), Wi-Fi/RF/IoT tuning, deep Ubiquiti UniFi configuration, generic router mapping, and
  approval-gated change management with dependency ordering and four-point post-change verification.
- **AC-3:** `scripts/scan-analyzer.mjs` parses Windows `netsh`, macOS `system_profiler`, Linux
  `nmcli`/`iw`, and JSON scan inputs without external dependencies, detects 2.4/5/6 GHz crowding,
  overlap, 40 MHz 2.4 GHz violations, and DFS mesh risks, and recommends clean channels.
- **AC-4:** `scripts/iot-guardrails.mjs` evaluates client inventories per SSID, blocks WPA3-only,
  PMF Required, MLO, Fast Roaming (802.11r), UAPSD, >6 Mbps 2.4 GHz min rate, >12 Mbps 5 GHz min
  rate, and aggressive Multicast Suppression when legacy Wi-Fi 3/4 IoT or local discovery devices
  share the SSID, and allows them when isolated onto a separate 2.4 GHz SSID.
- **AC-5:** `scripts/baseline-store.mjs` enforces safe profile slugs, OS cache paths, credential
  and unredacted-MAC rejection, atomic writes, symlink refusal, deterministic JSON serialization,
  and before/after metric and finding delta comparison with automatic rollback triggers (including
  offline devices, meshed AP uplink worse than `-60 dBm` or on DFS, dropped legacy clients, and
  IPv6 enabled without a routable prefix).
- **AC-6:** `evals/network-doctor/eval.yaml` and its three synthetic fixtures
  (`crowded-channel-and-mesh.json`, `legacy-iot-shared-ssid.json`, `clean-baseline-delta.json`)
  pass Vally 0.22 strict linting with mandatory behavioral guards (`skill-invocation`, `diff-empty`,
  `tool-calls`), zero YAML aliases, and zero private identifiers.
- **AC-7:** All repository surfaces (`plugin.json`, `marketplace.json`, `.claude-plugin`,
  `.codex-plugin`, `.cursor-plugin`, `gemini-extension.json`, `README.md`,
  `site/src/content/skills/network-doctor.md`, `site/public/images/IMAGES.md`,
  `docs/thumbnail-prompts.md`, `.github/dependabot.yml`, `.npmrc`, `package.json`,
  `package-lock.json`) are registered, synchronized, and pass all root and site test suites.

## Non-Goals

- Auditing public domain DNS delegation, DNSSEC, SPF/DKIM/DMARC, TLS certificates, or CDN routing
  (owned by `dns-doctor`).
- Performing repository or application security audits (owned by `secops-doctor`).
- Unattended router, switch, AP, or OS mutations without explicit user approval.
- Collecting, storing, or scraping router passwords, Wi-Fi passphrases, browser cookies, local
  storage, or API tokens.
- Adding third-party runtime dependencies to the shipped skill scripts.

## Solution

`network-doctor` is structured as a portable skill under `skills/network-doctor/` scaffolded and
registered via `skills/create-skill`. `SKILL.md` provides a nimble, directional five-stage
workflow:

1. Read-only local OS and link triage across Windows, macOS, and Linux, checking local blockers
   (battery throttling, VPNs, proxies, background traffic) and isolating gateway, AP/switch, and
   public latency/DNS/throughput.
2. Read-only router, switch, and AP deep audit using either an already-authenticated browser
   session or step-by-step user guidance across WAN, radios/channels, wireless meshing, SSID
   airtime controls, and LAN/switching, backed by dedicated UniFi and generic router references.
3. Mandatory legacy Wi-Fi 3/4 IoT compatibility gate via `scripts/iot-guardrails.mjs` before
   proposing SSID security, roaming, multicast, or minimum data-rate changes.
4. Sanitized baseline persistence and before/after delta verification via
   `scripts/baseline-store.mjs`.
5. Approval-gated remediation (`fix` mode only) applied in strict dependency order (global channel
   widths -> AP radios/mesh/power -> SSID airtime toggles -> switch/LAN -> WAN DNS/IPv6) followed
   by four mandatory post-change verification checks and immediate rollback on verification
   failure.

## Cross-Cutting Concerns

- **Privacy & Public Repo Confidentiality:** All tracked docs, tests, scripts, and fixtures use
  only synthetic placeholders (`SampleWiFi`, `198.51.100.x`, `00:00:5E:00:53:xx`, `ExampleFiber`)
  and ASCII `-` punctuation. `baseline-store.mjs` rejects credentials, personal paths, and
  unredacted MAC addresses at save/load time.
- **Security:** Scripts enforce bounded file reads, symlink refusal, prototype-pollution key
  blocking, atomic temp-file writes, and zero shell execution.
- **Portability:** Pure ESM Node.js scripts with zero external runtime dependencies and explicit
  diagnostic recipes for Windows, macOS, and Linux.

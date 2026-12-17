# network-doctor

`network-doctor` is a portable, evidence-first local Wi-Fi, LAN, switch, router, and ISP
diagnostic and optimization skill for AI coding agents. It isolates local client/OS issues from RF
congestion, mesh and switch bottlenecks, and WAN/ISP problems, enforces legacy IoT compatibility
guardrails, and applies router or OS changes only after explicit user approval with post-change
verification and rollback.

## Clean Boundary

- **`network-doctor`** owns local Wi-Fi, LAN, switch, access point, mesh, router, and ISP link
  health.
- **`dns-doctor`** owns public domain DNS, DNSSEC, CAA, TLS, CDN, and email authentication audits.
- **`secops-doctor`** owns repository, application, container, and CI/CD security audits.

## Install

```sh
npx skills add jongio/skills --skill network-doctor
```

Reload skills or start a new agent session, then invoke `/network-doctor`.

From the Copilot plugin marketplace:

```sh
copilot plugin marketplace add jongio/skills
copilot plugin install network-doctor@jongio-skills
```

## Use it

```text
network-doctor
network-doctor audit
network-doctor wifi
network-doctor fix
network-doctor compare
```

- `network-doctor` / `network-doctor audit`: read-only local OS, latency/DNS/throughput, and
  router/AP triage with prioritized findings and a safe change plan.
- `network-doctor wifi`: focused RF spectrum, channel width, DFS, AP overlap, transmit power
  balance, wireless mesh health, and client compatibility review.
- `network-doctor fix`: read-only audit first, exact before/after preview with compatibility and
  disruption notes, explicit approval per batch, dependency-ordered apply, and four-point
  post-change verification with rollback on failure.
- `network-doctor compare`: compares a fresh sanitized snapshot against a prior baseline to confirm
  real before/after gains and flag regressions.

## Included Scripts and References

- [references/os-diagnostics.md](references/os-diagnostics.md): Windows, macOS, and Linux read-only
  adapter, scan, power, VPN/proxy, latency, raw UDP DNS, and throughput diagnostics.
- [references/wifi-and-rf-tuning.md](references/wifi-and-rf-tuning.md): 2.4/5/6 GHz channel plans,
  DFS tradeoffs, Tx power balance, wireless mesh health, SSID airtime tuning, and IoT matrix.
- [references/router-unifi.md](references/router-unifi.md): Deep Ubiquiti UniFi gateway, AP, mesh,
  SSID, and switch audit and tuning pack.
- [references/router-generic.md](references/router-generic.md): Portable settings mapping for ASUS,
  TP-Link, Eero, Orbi, OpenWrt, pfSense/OPNsense, and ISP gateways.
- [references/change-management.md](references/change-management.md): Approval-gated batch changes,
  dependency ordering, drift checks, four-point verification, and rollback rules.
- `scripts/scan-analyzer.mjs`: Zero-dependency parser for OS Wi-Fi scan output and JSON scan
  snapshots that detects channel crowding, overlap, DFS exposure, and clean channel choices.
- `scripts/iot-guardrails.mjs`: Zero-dependency compatibility evaluator for legacy Wi-Fi 3/4 IoT
  clients on shared SSIDs.
- `scripts/baseline-store.mjs`: Zero-dependency sanitized snapshot store and before/after delta
  comparator.

## Development

```sh
cd skills/network-doctor
npm ci --ignore-scripts
npm test
npm run test:coverage
npm run eval:lint
npm run eval
```

## License

MIT. See [LICENSE](LICENSE).


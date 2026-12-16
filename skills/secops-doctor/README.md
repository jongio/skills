# secops-doctor

Defensive source-code, configuration, and architecture security audits across auth/BOLA, IAP/webhooks/TOCTOU, serverless/actor concurrency, native FFI, containers, Cloudflare, and CI/CD with Public Repo Stealth Mode.

## Modes & Reference Packs

- `/secops-doctor audit [scope]` (default for audit/review requests): strictly read-only source-first audit separating **Confirmed Findings (High / Medium)** from **Verified-Clean Surfaces**.
- `/secops-doctor fix [scope]`: audits first, then applies minimal behavior-preserving fixes and regression tests under Public Repo Stealth Mode when `visibility == "PUBLIC"`.
- Stack-scoped reference checklists under `references/`:
  - `references/auth-and-business-logic.md`
  - `references/edge-concurrency-and-ffi.md`
  - `references/cicd-and-release-hardening.md`

## Install

```sh
npx skills add jongio/skills --skill secops-doctor
```

Reload your agent skills, then invoke `/secops-doctor`.

## Development

```sh
npm ci --ignore-scripts
npm test
npm run eval:lint
```

The deterministic test checks the portable skill shape and reference packs. The Vally capability eval verifies that the agent follows the workflow.

## License

MIT. See [LICENSE](LICENSE).

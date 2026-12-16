---
title: secops-doctor
tagline: "Defensive source-code, configuration, and architecture security audits across auth/BOLA, IAP/webhooks/TOCTOU, serverless/actor concurrency, native FFI, containers, and CI/CD with Public Repo Stealth Mode."
useWhen: "secops doctor, secops-doctor, security audit, threat model, source security review, OWASP STRIDE check, BOLA IDOR audit, IAP webhook race audit, serverless concurrency audit, FFI memory safety audit, stealth security fixes, container and Cloudflare security audit"
repoPath: skills/secops-doctor
thumb: images/thumb-secops-doctor.png
install:
  - label: Install for GitHub Copilot
    cmd: "npx skills add jongio/skills --skill secops-doctor"
---

## What it does

Run defensive source-code, configuration, and architecture security audits across auth/BOLA, monetization/IAP, serverless/actor concurrency, native FFI, containers, Cloudflare, and CI/CD with **Public Repo Stealth Mode** enforced automatically whenever a repository is public.

- **Read-only `audit` vs. surgical `fix` modes:** separates **Confirmed Findings (High / Medium)** (with `file:line`, trust boundary, and concrete impact) from **Verified-Clean Surfaces** with zero exploit payloads or live probing.
- **Public Repo Stealth Mode (default when `visibility == "PUBLIC"`):** checks `gh repo view --json visibility,isPrivate` before any output or commit; strips `CWE-*`, `CVE-*`, `GHSA-*`, CVSS scores, exploit payloads, and vulnerability jargon from public commits, branches, PRs, and issues; writes technical details only to untracked private reports and uses neutral hardening framing (`fix(validation): normalize path inputs...`).
- **Auth, multi-tenant & business-logic checks (`references/auth-and-business-logic.md`):** audits token minting/verification/revocation, mobile SSO/keychain and tenant header boundaries, route-wide BOLA/IDOR variants, monotonic IAP/webhook state machines, atomic ownership + Family Sharing claim caps, and TOCTOU double-spend races.
- **Edge, actor concurrency, anti-cheat & native FFI checks (`references/edge-concurrency-and-ffi.md`):** checks Cloudflare `wrangler.toml` secrets/CORS/headers, rate-limit IP key drops, Durable Object read-`await`-write races, global `ORDER BY ... LIMIT N` lobby eviction, parameterized SQL, SSRF `redirect: "error"` guards, server-authoritative game state/RNG/hidden-state leaks, and C/C++/WASM/JNI/Swift FFI bounds and overflow checks.
- **CI/CD, release scripts & container hardening (`references/cicd-and-release-hardening.md`):** audits 40-char SHA pinning, `pull_request_target` fork checkouts, `env:` interpolation, least-privilege permissions, release-script endpoint/redirect/secret-flag hygiene, and `Dockerfile` non-root `USER`, digest pinning, and BuildKit secret mounts.

## Use it

```text
/secops-doctor
/secops-doctor audit
/secops-doctor fix
```

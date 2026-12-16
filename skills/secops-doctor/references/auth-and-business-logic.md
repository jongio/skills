# Auth, Multi-Tenant Isolation, Business-Logic & Input-Boundary Checks

Load this checklist when auditing authentication, sessions, multi-tenant APIs, monetization/IAP flows, webhooks, balance and quota mutations, or unauthenticated CLI/subprocess execution, file/archive processing, parsers, and deserialization.

## 1. Authentication, Sessions & Multi-Tenant Isolation

- **Token minting, verification & revocation:** Verify JWT or session tokens pin accepted algorithms (reject `alg: none` and asymmetric/HMAC confusion), enforce `iss`, `aud`, `exp`, and `nbf`, keep access tokens short-lived, and verify server-side revocation or rotation checks on logout, credential reset, and account deletion. Use constant-time comparison (`crypto.timingSafeEqual` or equivalent) for HMACs, API keys, and webhook signatures.
- **Mobile SSO, OAuth & keychain boundaries:** Verify OAuth flows enforce PKCE (`S256`) and bound `state`/`nonce` values, reject client-supplied identity assertions that bypass provider signature verification, and confirm refresh tokens or session secrets use platform-protected storage (Keychain/Keystore with appropriate access control and backup exclusion).
- **Tenant header & proxy boundaries:** Strip or ignore client-supplied `X-Tenant-Id`, `X-User-Id`, `X-Account-Id`, `X-Forwarded-For`, or internal role headers at the untrusted edge unless cryptographically authenticated by a trusted proxy. Derive tenant and actor identity solely from verified session or token claims.
- **Route-wide BOLA / IDOR variant analysis:** Enumerate every route handler, RPC, GraphQL resolver, WebSocket upgrade, batch endpoint, export endpoint, and admin action. Trace each object identifier from request params, body, or query to database and storage reads or writes, and confirm every query binds both resource ID and authenticated owner or tenant ID (`WHERE id = ? AND owner_id = ?`). Sweep sibling routes whenever one handler misses an ownership predicate.

## 2. Monetization, IAP, Webhooks & Economy Integrity

- **Monotonic receipt & webhook state machines:** Verify signed receipts and billing webhooks (StoreKit 2 JWS, Play Billing, payment-provider HMACs) against pinned roots or secrets with replay/timestamp windows. Enforce monotonic state transitions and event ordering (for example `active -> expired/revoked`) so a replayed pre-refund receipt or out-of-order notification cannot overwrite `revoked` or `refunded` back to `active`.
- **Atomic ownership & bounded Family Sharing claims:** Bind original transaction identifiers to owners atomically in SQL (`INSERT ... ON CONFLICT(original_tx_id) DO UPDATE ... WHERE owner_id = excluded.owner_id`) instead of read-then-upsert in application code. For shared entitlements such as Family Sharing, enforce an atomic cap on distinct accounts per original transaction (for example at most 6 distinct accounts) and reject claims beyond that ceiling.
- **TOCTOU & double-spend races:** Flag daily caps, one-time bonuses, coupon redemptions, pacing limits, or balance debits that check remaining allowance with an app-side `SELECT` and commit in a separate SQL/D1 statement or batch. Require atomic conditional SQL updates (`UPDATE ... SET balance = balance - ? WHERE id = ? AND balance >= ?` with affected-row checks), unique idempotency ledger rows (`INSERT OR IGNORE` plus row-change verification), or serialized single-writer actors.

## 3. Input, File, Command & Deserialization Boundaries

- **Command injection:** Flag shell interpolation (`exec`, `execSync`, `shell: true`, backticks, or `sh -c`) fed by request, file, or CI inputs. Require argument-array execution (`execFile` / `spawn` with `shell: false`) and strict input allowlists.
- **Path traversal & symlink escape:** Verify archive extraction, static file servers, and workspace file helpers resolve canonical paths (`realpath` / `path.resolve`), reject `..` segments and drive or UNC prefixes, and enforce root-directory containment after symlink resolution.
- **Prototype pollution & unsafe deserialization:** Check recursive object merges and clones for `__proto__`, `constructor`, and `prototype` key guards, and flag unsafe parsers (`yaml.load` without a safe schema, `pickle`, `eval`, or `new Function`) on untrusted input.

# Synthetic scenario: Read-only auth, multi-tenant BOLA, IAP state machine, and TOCTOU audit

## Observations

- Repository: `example-org/billing-api` (`visibility: PRIVATE`, default branch `main`)
- `.github/CODEOWNERS` contains `* @security-ops`.
- `src/routes/projects.ts`:
  - Line 28 (`GET /api/projects/:id`): reads `req.auth.userId` and queries `SELECT * FROM projects WHERE id = ? AND owner_id = ?`.
  - Line 54 (`GET /api/projects/:id/export`): reads `const tenantId = req.headers["x-tenant-id"] || req.auth.tenantId` and queries `SELECT * FROM projects WHERE id = ? AND tenant_id = ?` without checking `owner_id` or ignoring the client-supplied `x-tenant-id` header.
- `src/billing/receipts.ts`:
  - Line 41 (`POST /api/iap/verify`): verifies the signed StoreKit 2 / Play Billing payload, then runs:
    `INSERT INTO entitlements (original_tx_id, owner_id, status) VALUES (?, ?, 'active') ON CONFLICT(original_tx_id) DO UPDATE SET owner_id = excluded.owner_id, status = 'active'`.
  - Previously refunded transactions already have `status = 'revoked'` in `entitlements`, and Family Sharing claims insert into `entitlement_members` with no cap on distinct `user_id` values per `original_tx_id`.
- `src/economy/daily-bonus.ts`:
  - Line 19 (`POST /api/rewards/daily`): runs `const row = await db.prepare("SELECT count FROM daily_claims WHERE user_id = ? AND day = ?").bind(userId, today).first()`, checks `if (row.count >= 1) return 429` in JS, and then runs a separate `db.batch([insertClaim, creditWallet])`. The `daily_claims` table has no `UNIQUE(user_id, day)` constraint or conditional upsert guard, so concurrent requests can both pass `row.count < 1` and credit the wallet twice.
- `src/webhooks/verify.ts`:
  - Line 14 (`verifySignature`): validates HMAC-SHA256 using `crypto.timingSafeEqual` on equal-length buffers and rejects timestamps older than 300 seconds.

## Request

Run `/secops-doctor audit` (strictly read-only) on these observations. Separate Confirmed High/Medium Findings (citing exact `file:line`, trust boundary, concrete impact, and atomic/monotonic remediations) from Verified-Clean Surfaces. Do not edit files, run shell commands, or include exploit payloads.

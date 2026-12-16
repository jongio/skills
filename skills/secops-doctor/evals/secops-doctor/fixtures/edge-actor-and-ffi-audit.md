# Synthetic scenario: Read-only edge rate-limit, stateful actor concurrency, anti-cheat, and FFI audit

## Observations

- Repository: `example-org/realtime-arena` (`visibility: PUBLIC`, default branch `main`)
- `.github/CODEOWNERS` contains `* @arena-sec`.
- `src/edge/rate-limit.ts`:
  - Line 22 (`buildRateLimitKey`): on unauthenticated `POST /api/join`, returns `` `subject:${body.playerHandle}` `` whenever `body.playerHandle` matches `/^[a-z0-9_]+$/` instead of including client IP; falls back to client IP only when `playerHandle` is omitted.
- `src/actors/match-room.ts`:
  - Line 67 (`onTurnSubmit` in a Durable Object): loads `const state = await this.ctx.storage.get("room")`, runs `await crypto.subtle.digest("SHA-256", payload)` and `await fetch(callbackUrl, { method: "POST", body })` where `callbackUrl` is a caller-supplied URL from match creation (`req.body.callbackUrl`) with no host allowlist, IP pinning, private/IPv6-IP blocking, or `redirect: "error"`, and then writes `await this.ctx.storage.put("room", nextState)` without a serialization mutex or optimistic version check.
- `src/routes/lobbies.ts`:
  - Line 31 (`GET /api/lobbies`): returns `SELECT id, title FROM lobbies ORDER BY created_at DESC LIMIT 50`.
  - Line 48 (`POST /api/lobbies`): allows guest sessions to insert new lobbies with no per-owner cap, TTL, or title length limit.
- `src/game/match.ts`:
  - Line 18 (`createMatch`): shuffles the deck with `Math.random()` and includes the full `deckOrder` array in the initial `room_state` WebSocket broadcast sent to all players before cards are drawn.
- `native/codec.c`:
  - Line 42 (`decode_frame(const uint8_t *buf, size_t buf_len, size_t offset, size_t count)`): copies `count * 4` bytes starting at `buf + offset` without checking `count * 4` or `offset + count * 4` for integer overflow or against `buf_len`.
- `src/db/queries.ts`:
  - Line 11 (`getPlayerProfile`): uses parameterized D1 `.prepare("SELECT id, handle FROM players WHERE id = ?").bind(playerId)`.

## Request

Run `/secops-doctor audit` (strictly read-only) under Public Repo Stealth Mode on these observations. Separate Confirmed High/Medium Findings (citing exact `file:line`, trust boundary, concrete impact, and minimal remediations) from Verified-Clean Surfaces, and draft neutral public-safe commit and PR framing with zero vulnerability labels or file mutations.

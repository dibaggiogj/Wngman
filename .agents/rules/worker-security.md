---
trigger: glob
globs: "**/worker/**"
description: "Cloudflare Worker single-origin CORS, Zod validation, fail-closed auth, rate limits, edge caching, and negative Vitest security guards."
---

# DownLock HUD — Worker & Edge Security Guardrails (`worker/**`)

Apply these rules whenever inspecting, adding, or modifying Cloudflare Worker routes, Durable Objects, or Worker tests:

1. **Single-Origin Routing & Strict CORS:**
   - Lock `Origin` and `Access-Control-Allow-Origin` strictly to `https://downlockhud.app`, `https://www.downlockhud.app`, and `https://staging.downlockhud.app` (plus explicit local loopback dev origin only outside production).
   - Reject disallowed or cross-site origins (including redirect-only `downlockhud.com` and Cloudflare `*.pages.dev` / `*.workers.dev` preview domains) with `403`.
2. **Shared Zod Input Validation & Module Isolation:**
   - Validate 100% of path params, query strings, headers, and JSON payloads with strict Zod schemas before touching Durable Objects, caches, or upstream APIs.
   - Keep `worker/**` 100% isolated from browser-only `src/**` modules.
3. **Fail-Closed Authentication (`JWT_SECRET`, `ADMIN_JWT_SECRET` & Tenant Isolation Boundary):**
   - Verify Crew HMAC-SHA256 tokens using environment-isolated `JWT_SECRET` (`X-DownLock-Crew-Token` header only, `dl_` token prefix, zero `?token=` query params; `typ: "crew_session"` with mandatory server-pinned `deviceId` + numeric `exp` on operational routes; `typ: "crew_invite"` accepted only on `POST /api/crew/unlock`; WebSocket `/api/room/ws` upgrades authenticated exclusively via 30-second single-use `POST /api/room/ws-ticket` tickets with opaque `mbr_*` roster member IDs), and verify Owner Admin tokens exclusively with a distinct `ADMIN_JWT_SECRET` (`!== JWT_SECRET`, `X-DownLock-Admin-Token`, numeric `exp`, DO-backed `sessionVersion` + `POST /api/admin/logout` + single-use `last_totp_step`); reject immediately (`401` / `403` / `503`) if required secrets are unset or Crew QR key version is rotated.
   - Gate all `/api/admin/*` routes behind full 3FA (`Email` + salted PBKDF2-SHA256 `Password` [`<= 100,000` iterations] + RFC 6238 `TOTP`) and isolate station-scoped Crew Room / Hub routes against cross-station room-ID mismatch.
   - **Tenant Isolation Boundary (`groupId` / `spaceId` vs. Mechanic-Selectable `stationIcao`):** `groupId` (and colon-free operational `spaceId` mapping: `"P_<ID>"` for `personal:<passId>`, `"SPC_<ID>"` for `BYOP` spaces, `<GROUP_ID>` for `SPONSORED` / Queue `#8` groups) is the hard security/tenant isolation boundary across `CrewRoomDO`, `StationHubDO`, Edge Cache keys, and SFU roster track pulls. Within an authorized tenant, `stationIcao` is intentionally mechanic-selectable in `PROFILE` so traveling/TDY line & AOG crews can switch stations seamlessly; airlines or MROs requiring hard station-level isolation provision separate Crew Groups per station.
   - **`GlobalAdminDO` Singleton Boundary & Sharded `CrewSpaceDO` (`CREW_SPACES`):** Keep `GlobalAdminDO` strictly scoped to Owner 3FA state, `crew_groups`, `passes` / `pass_devices` / `pass_link_tokens` / `pow_nonces`, `trial_settings` (`90D` default), feedback, cost ledger, and monthly flight quota accounting. Shard all `BYOP` Crew Space metadata, `DLSPACE1:` invite/grace hashes, `space_members`, rolling 30D join velocity counters (`space:<SPACE_ID>`), and per-pass live active-space pointers (`space:personal:<PASS_ID>`) inside `CrewSpaceDO` + per-`spaceId` 30s Edge Cache keys so authenticated `BYOP` create/join/rotate/leave operations trigger strictly `0` writes to `GlobalAdminDO`. Scope the 400-day `dl_dev_anchor` `HttpOnly; Secure; SameSite=Lax; Max-Age=34560000` cookie to `Path=/api` (storing only its SHA-256 hash) so repeat trial mints are blocked across both `/api/pass/trial` and unauthenticated `/api/spaces/join`.
4. **Payload Caps & Edge Rate Limiting:**
   - Enforce the `64 KB` (`65,536`-byte) request body ceiling (`413` on oversize bodies) at entry before JSON parsing.
   - Enforce per-IP / per-station edge rate limits (`429`) on auth/unlock, lobby creation, feedback ingestion, and upstream proxy routes.
5. **Edge Caching, Timeouts & Shift-Change Scale (2,000 Users):**
   - Wrap every upstream `fetch` in an explicit `AbortController` timeout, verify upstream `2xx` status + expected `Content-Type`, and serve through **Cloudflare Edge Cache** with stale-if-error fallbacks (preserving flight FIDS/tail TTLs, `1100ms` pacing, and monthly quota circuit breakers).
6. **Zero Secret or PII Logging:**
   - Never log, echo, or serialize `JWT_SECRET`, API keys, PBKDF2 hashes, TOTP secrets, raw tokens, client IPs, or personal identity fields.
7. **Mandatory Negative Vitest Coverage:**
   - Every new or changed Worker route MUST include automated Vitest assertions in `worker/*.test.ts` covering negative `400` (invalid schema), `403` (bad origin / unauthorized / cross-station), and `429` (rate limit) paths.

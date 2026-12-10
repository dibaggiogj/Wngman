---
trigger: glob
globs: "**/worker/**"
description: "Cloudflare Worker single-origin CORS, Zod validation, fail-closed auth, rate limits, edge caching, and negative Vitest security guards."
---

# DownLock HUD — Worker & Edge Security Guardrails (`worker/**`)

Apply these rules whenever inspecting, adding, or modifying Cloudflare Worker routes, Durable Objects, or Worker tests:

1. **Single-Origin Routing & Strict CORS:**
   - Lock `Origin` and `Access-Control-Allow-Origin` strictly to `https://downlockhud.app` and `https://staging.downlockhud.app` (plus transition `https://wngman.app` and `https://staging.wngman.app` during domain cutover, and explicit local dev origin only when configured).
   - Reject disallowed or cross-site origins (including redirect-only `downlockhud.com` and Cloudflare `*.pages.dev` / `*.workers.dev` preview domains) with `403`.
2. **Shared Zod Input Validation & Module Isolation:**
   - Validate 100% of path params, query strings, headers, and JSON payloads with strict Zod schemas before touching Durable Objects, caches, or upstream APIs.
   - Keep `worker/**` 100% isolated from browser-only `src/**` modules.
3. **Fail-Closed Authentication (`JWT_SECRET`, `ADMIN_JWT_SECRET` & Tenant Isolation Boundary):**
   - Verify Crew HMAC-SHA256 tokens using environment-isolated `JWT_SECRET` (`X-Wngman-Crew-Token` header only, zero `?token=` query params; `typ: "crew_session"` with mandatory server-pinned `deviceId` + numeric `exp` on operational routes; `typ: "crew_invite"` accepted only on `POST /api/crew/unlock`; WebSocket `/api/room/ws` upgrades authenticated exclusively via 30-second single-use `POST /api/room/ws-ticket` tickets with opaque `mbr_*` roster member IDs), and verify Owner Admin tokens exclusively with a distinct `ADMIN_JWT_SECRET` (`!== JWT_SECRET`, numeric `exp`, DO-backed `sessionVersion` + `POST /api/admin/logout` + single-use `last_totp_step`); reject immediately (`401` / `403` / `503`) if required secrets are unset or Crew QR key version is rotated.
   - Gate all `/api/admin/*` routes behind full 3FA (`Email` + salted PBKDF2-SHA256 `Password` [`<= 100,000` iterations] + RFC 6238 `TOTP`) and isolate station-scoped Crew Room / Hub routes against cross-station room-ID mismatch.
   - **Tenant Isolation Boundary (`groupId` vs. Mechanic-Selectable `stationIcao`):** `groupId` is the hard security/tenant isolation boundary across `CrewRoomDO`, `StationHubDO`, Edge Cache keys, and SFU roster track pulls. Within an authorized `groupId`, `stationIcao` is intentionally mechanic-selectable in `PROFILE` so traveling/TDY line & AOG crews can switch stations seamlessly; airlines or MROs requiring hard station-level isolation provision separate Crew Groups per station.
4. **Payload Caps & Edge Rate Limiting:**
   - Enforce the `64 KB` (`65,536`-byte) request body ceiling (`413` on oversize bodies) at entry before JSON parsing.
   - Enforce per-IP / per-station edge rate limits (`429`) on auth/unlock, lobby creation, feedback ingestion, and upstream proxy routes.
5. **Edge Caching, Timeouts & Shift-Change Scale (2,000 Users):**
   - Wrap every upstream `fetch` in an explicit `AbortController` timeout, verify upstream `2xx` status + expected `Content-Type`, and serve through **Cloudflare Edge Cache** with stale-if-error fallbacks (preserving flight FIDS/tail TTLs, `1100ms` pacing, and monthly quota circuit breakers).
6. **Zero Secret or PII Logging:**
   - Never log, echo, or serialize `JWT_SECRET`, API keys, PBKDF2 hashes, TOTP secrets, raw tokens, client IPs, or personal identity fields.
7. **Mandatory Negative Vitest Coverage:**
   - Every new or changed Worker route MUST include automated Vitest assertions in `worker/worker.test.ts` covering negative `400` (invalid schema), `403` (bad origin / unauthorized / cross-station), and `429` (rate limit) paths.

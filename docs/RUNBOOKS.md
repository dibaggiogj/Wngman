# DownLock HUD — Operational Runbooks

> **Audience:** Product Owner / Administrator (`SWAMECHWN@GMAIL.COM` / `DIBAGGIOGJ@GMAIL.COM`).
> **Golden Rule:** Never commit live secrets, passwords, or API keys into Git files (`wrangler.toml`, `.env`, or source code). Store all secrets exclusively in GitHub Actions Encrypted Secrets and Cloudflare Worker Encrypted Variables.

---

## Runbook 1: Generating Owner 3FA Secrets (`ADMIN_PASSWORD_HASH` & `ADMIN_TOTP_SECRET`)

Run this one-time command inside a GitHub Codespace terminal (or local Node 22 terminal) to generate a salted PBKDF2-SHA256 hash for your LastPass password and a 160-bit Base32 secret for Google Authenticator—nothing leaves the machine:

```bash
node -e '
const crypto = require("node:crypto");
const password = process.argv[1];
if (!password || password.length < 12) {
  console.error("Usage: node -e \"...\" \"YourStrongLastPassPassword\"");
  process.exit(1);
}
const salt = crypto.randomBytes(16);
const iter = 100000;
const derived = crypto.pbkdf2Sync(password, salt, iter, 32, "sha256");
const b64u = (b) => b.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const alpha = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const rawTotp = crypto.randomBytes(20);
let bits = 0, val = 0, totp = "";
for (const byte of rawTotp) {
  val = (val << 8) | byte;
  bits += 8;
  while (bits >= 5) { bits -= 5; totp += alpha[(val >>> bits) & 31]; }
}
console.log("\nADMIN_PASSWORD_HASH=" + `pbkdf2$${iter}$${b64u(salt)}$${b64u(derived)}`);
console.log("ADMIN_TOTP_SECRET=" + totp);
console.log("JWT_SECRET=" + b64u(crypto.randomBytes(32)));
console.log("ADMIN_JWT_SECRET=" + b64u(crypto.randomBytes(32)));
console.log("\nGoogle Authenticator Manual Setup Key (Time-based): " + totp + "\n");
' "REPLACE_WITH_YOUR_STRONG_PASSWORD"
```

---

## Runbook 2: Queue #25 Pre-Deploy Secret & GitHub Environment Checkpoint Walkthrough

Execute these 3 one-time infrastructure checkpoints BEFORE pushing `staging` or merging a release PR to `main`:

### Checkpoint 1 — Provision Dedicated `ADMIN_JWT_SECRET` (Distinct from `JWT_SECRET`)
1. **Exact Action:** Generate two distinct 256-bit secrets (`node -e "const c=require('node:crypto');console.log(c.randomBytes(32).toString('base64url'))"` twice) and upload `ADMIN_JWT_SECRET` to both Worker environments:
   - `npx wrangler secret put ADMIN_JWT_SECRET --env staging`
   - `npx wrangler secret put ADMIN_JWT_SECRET --env production`
2. **Success Signal:** Wrangler prints `Success! Uploaded secret ADMIN_JWT_SECRET` for both `downlock-api-staging` and `downlock-api`.
3. **Stop-and-Check:** Verify `ADMIN_JWT_SECRET` is NOT identical to `JWT_SECRET` (`/#admin` fails closed with `503 ADMIN_SECRET_UNCONFIGURED` if missing or identical, while mechanic offline/Crew workflows remain unaffected).

### Checkpoint 2 — Verify Distinct Staging vs. Production `JWT_SECRET`
1. **Exact Action:** Ensure `downlock-api-staging` and `downlock-api` NEVER share the same `JWT_SECRET` (`npx wrangler secret put JWT_SECRET --env staging` vs. `--env production`) so staging tokens can never validate against production.
2. **Success Signal:** Staging mechanics re-scan the staging Crew QR once (`CREW SESSION UPGRADE REQUIRED — RE-SCAN CREW QR`), while production tokens remain isolated.
3. **Stop-and-Check:** Confirm `npx wrangler secret list --env staging` and `npx wrangler secret list --env production` both list `JWT_SECRET`, `ADMIN_JWT_SECRET`, `ADMIN_PASSWORD_HASH`, and `ADMIN_TOTP_SECRET`.

### Checkpoint 3 — Configure GitHub `production` Environment Gate (`ci-deploy.yml`)
1. **Exact Action:** In GitHub Repository `Settings -> Environments -> New environment`, create `production`, enable **Required reviewers** (your GitHub account), and restrict deployment branches to `main`. Verify `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` are set in Repository Secrets (or `production` Environment Secrets).
2. **Success Signal:** `deploy-staging` runs automatically on pushes to `staging` (failing fast if Cloudflare secrets are blank), while `deploy-production` pauses for explicit reviewer approval on pushes to `main`.
3. **Stop-and-Check:** Confirm `wrangler.toml` top-level `name = "downlock-api-dev"` has zero live routes so accidental bare `wrangler deploy` calls without `--env` never overwrite staging or production.

---

## Runbook 3: Live `downlockhud.app` Cloudflare Zone Cache Rules & Precache Poisoning Triage

DownLock HUD enforces a 4-layer defense so a hashed `/assets/*` JS/CSS chunk or `/sw.js` can never be poisoned by a cached `200 OK` `text/html` fallback during mid-rollout propagation or airport captive-portal transitions:
1. **`public/404.html`:** Forces Cloudflare Pages to return a true HTTP `404 Not Found` (never a cacheable `200 OK` `index.html` SPA fallback) for missing `/assets/*` paths.
2. **`scripts/build-sw.mjs` (`{ cache: "no-store" }` + Captive-Portal HTML Guard):** `fetchAndCacheSingleUrl()` bypasses the browser HTTP disk cache during `sw.js` `install` and aborts immediately if any `.js`/`.mjs`/`.css`/`.json` precache URL returns `Content-Type: text/html`.
3. **`scripts/verify-pages-deploy.mjs` (CI Smoke Gate):** Runs automatically after `wrangler pages deploy` in `ci-deploy.yml` (`deploy-staging` & `deploy-production`) with bounded retry/backoff, verifying `/sw.js` (`200`, JS `Content-Type`, `no-store`, matching `PRECACHE_NAME`), all `PRECACHE_URLS` `/assets/*` entries (`200`, JS/CSS `Content-Type`), and `/assets/downlock-ci-404-probe.js` (`404`).
4. **Cloudflare Zone Rules on `downlockhud.app` (Keep Active Across All Environments):**
   - **Rule A — `Block HTML fallback caching under /assets/` (Cache Rules / Response Header Match):** When `URI Path` starts with `/assets/` AND Response Header `content-type` contains `text/html` → **Bypass cache** (Edge TTL `0`), preventing Cloudflare's CDN from caching an HTML response under an immutable `/assets/*` key.
   - **Rule B — `Bypass edge cache for sw.js` (Standard Cache Rule):** When `URI Path` equals `/sw.js` → **Bypass cache**, reinforcing `public/_headers` (`Cache-Control: no-cache, no-store, must-revalidate`) so devices always fetch the latest Service Worker manifest directly.

### Triage: `Captive portal HTML blocked during precache`
If a device or CI smoke run logs `Captive portal HTML blocked during precache: /assets/<chunk>.js`:
1. **Exact Action:** Run `node scripts/verify-pages-deploy.mjs https://staging.downlockhud.app` (or `https://downlockhud.app`) from a trusted non-captive connection, and inspect headers directly with `curl -sI https://staging.downlockhud.app/sw.js` and `curl -sI https://staging.downlockhud.app/assets/downlock-ci-404-probe.js`.
2. **Success Signal:** `verify-pages-deploy.mjs` prints `PASSED`, `/sw.js` returns `200` with `application/javascript` + `no-store`, and `/assets/downlock-ci-404-probe.js` returns `404` (confirming `404.html` and both zone rules are intact, meaning the mechanic's device hit a local hotel/airport Wi-Fi captive portal that `sw.js` safely blocked from poisoning CacheStorage).
3. **Stop-and-Check:** If `verify-pages-deploy.mjs` fails from a clean network with `text/html` on a real `/assets/*` URL, verify `dist/404.html` was uploaded in the latest Pages deployment, confirm both Cloudflare Zone Cache Rules above are enabled on `downlockhud.app`, and purge the single affected URL in Cloudflare Dashboard (`Caching -> Configuration -> Custom Purge`).

---

## Runbook 4: `Q30.3` Cloudflare Dashboard Cutover Checklist (`downlock-*` Targets)

Complete Staging Checkpoints 1–4 **BEFORE** pushing `staging` to `origin/staging`, and Production Checkpoints 5–7 **BEFORE** merging `staging` into `main`:

### Staging Pre-Push Cutover (`downlock-staging` & `downlock-api-staging`)
1. **Create Direct-Upload Pages Project (`downlock-staging`):**
   - **Exact Action:** In Cloudflare Dashboard (`Workers & Pages -> Create -> Pages -> Direct Upload`) or CLI (`npx wrangler pages project create downlock-staging --production-branch=staging`), create `downlock-staging` with **built-in Git auto-deploy disabled** (GitHub Actions `ci-deploy.yml` is the sole deployer). Move/attach custom domain `staging.downlockhud.app` to `downlock-staging`.
   - **Success Signal:** `downlock-staging` shows `staging.downlockhud.app` `Active` with SSL certificate issued and zero Git integration builds attached.
2. **Provision Encrypted Secrets on `downlock-api-staging`:**
   - **Exact Action:** Populate all required encrypted Worker secrets for `--env staging` (`downlock-api-staging`): `JWT_SECRET`, `ADMIN_JWT_SECRET` (distinct from `JWT_SECRET` and distinct from production), `CREW_INVITE_CODE`, `ADMIN_EMAILS`, `ADMIN_PASSWORD_HASH`, `ADMIN_TOTP_SECRET`, `AERODATABOX_API_KEY`, `FLIGHTAWARE_API_KEY` (if used), `REALTIME_APP_ID`, `REALTIME_APP_TOKEN`, `TURN_TOKEN_ID`, and `TURN_API_TOKEN`. Remove any old route binding on `staging.downlockhud.app/api/*` from the retired staging Worker so `downlock-api-staging` can claim it cleanly.
   - **Success Signal:** `npx wrangler secret list --env staging` lists all required encrypted secrets under `downlock-api-staging`.
3. **Verify `CLOUDFLARE_API_TOKEN` Scope & Zone Rules:**
   - **Exact Action:** Confirm GitHub Secret `CLOUDFLARE_API_TOKEN` has `Account -> Cloudflare Pages: Edit`, `Account -> Workers Scripts: Edit`, and `Zone (downlockhud.app) -> Workers Routes: Edit` (`0` `Zone -> Cache Purge` permissions needed), and confirm both `downlockhud.app` Zone Cache Rules in Runbook 3 are `Enabled`.
   - **Success Signal:** Token permissions remain least-privilege and both zone rules show `Active`.
4. **Push `staging` & Verify Post-Deploy Smoke Check:**
   - **Exact Action:** Push `staging` to `origin/staging` and watch GitHub Actions `deploy-staging`.
   - **Success Signal:** `deploy-staging` deploys `downlock-staging`, passes `node scripts/verify-pages-deploy.mjs https://staging.downlockhud.app`, deploys `downlock-api-staging`, and `https://staging.downlockhud.app/api/health` returns `200 OK` (`"service": "downlock-hud-api"`).

### Production Cutover (`downlock` & `downlock-api` — Before Release PR to `main`)
5. **Create Direct-Upload Pages Project (`downlock`):** Create `downlock` (`--production-branch=main`, Direct Upload only, built-in Git auto-deploy disabled) and attach custom domains `downlockhud.app` and `www.downlockhud.app`.
6. **Provision Encrypted Secrets & Route Clear for `downlock-api`:** Populate all production encrypted secrets (`--env production`, using production-only `JWT_SECRET` and `ADMIN_JWT_SECRET`), release `downlockhud.app/api/*` & `www.downlockhud.app/api/*` from the retired Worker, and approve the `deploy-production` GitHub Environment gate on merge to `main`.
7. **Post-Cutover Retirement:** Once `deploy-production` passes `verify-pages-deploy.mjs https://downlockhud.app` and field QA confirms `HOME`, `OFFLINE PWA`, `/#admin`, and `/#studio` on `downlockhud.app`, delete the retired pre-cutover Pages projects and Workers in Cloudflare Dashboard and complete the GitHub repo + local folder rename to `downlock-hud`.

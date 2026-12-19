# DownLock HUD — Operational Runbooks

> **Audience:** Product Owner / Administrator (configured solely via Cloudflare Worker encrypted secret `ADMIN_EMAILS`).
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

---

## Runbook 5: Emergency `hotfix/*` Branch → `staging` → `main` Workflow (`Q36A.2`)

Never push or cherry-pick directly onto `main`. Every emergency production hotfix MUST flow through `staging` verification first:

1. **Branch from Known-Good `main`:**
   - **Exact Action:** `git fetch origin && git checkout -b hotfix/<short-slug> origin/main`
   - **Success Signal:** `git branch --show-current` prints `hotfix/<short-slug>` at the exact live `origin/main` commit SHA.
   - **Stop-and-Check:** Confirm `git status` is clean before making the surgical fix.
2. **Verify Locally (`check` + `@smoke` + Targeted E2E):**
   - **Exact Action:** Implement the surgical fix + regression test, then run `npm run check && npx playwright test --grep @smoke --retries=0 && npm audit --omit=dev`.
   - **Success Signal:** All checks, bundle budgets (`120 / 190 / 90 / 46`), and `@smoke` tests exit `0`.
   - **Stop-and-Check:** Confirm zero unrelated staging-only work is mixed into `hotfix/<short-slug>`.
3. **Merge / Deploy to `staging` First:**
   - **Exact Action:** Merge `hotfix/<short-slug>` into `staging` (or open a fast-track PR targeting `staging`), push `staging`, and wait for `DownLock HUD CI and Deploy` (`deploy-staging`) + `node scripts/verify-pages-deploy.mjs https://staging.downlockhud.app` to turn green.
   - **Success Signal:** `https://staging.downlockhud.app` and `https://staging.downlockhud.app/api/health` return `200 OK` and reproduce the verified fix on `staging`.
   - **Stop-and-Check:** Verify zero `worker_error` regressions in Cloudflare Worker tail logs (`npx wrangler tail --env staging --format json`).
4. **Promote to `main` via Reviewed PR:**
   - **Exact Action:** Open a Pull Request from `hotfix/<short-slug>` (or verified `staging` if `staging` carries only the hotfix) → `main`, wait for all GitHub Actions checks to pass, merge, and approve the `production` GitHub Environment gate.
   - **Success Signal:** `deploy-production` passes `node scripts/verify-pages-deploy.mjs https://downlockhud.app` and `https://downlockhud.app/api/health` returns `200 OK`.
   - **Stop-and-Check:** Rebase or merge `main` back into `staging` if `staging` had diverged so `staging` retains 100% of the hotfix history.

---

## Runbook 6: End-to-End Cloudflare Pages + Worker Rollback Drill (Ops Gate `#2`)

Practice this rollback drill on `staging` (`downlock-staging` + `downlock-api-staging`) before executing any production rollback (`downlock` + `downlock-api`). Always roll back **Pages and Worker together** when a release altered `/api/*` contracts, and verify Service Worker asset availability immediately afterward:

### Step 1 — Roll Back Cloudflare Worker (`downlock-api-staging` or `downlock-api`)
1. **Exact Action:** List recent Worker deployments and roll back to the prior verified version ID:
   - Staging drill: `npx wrangler deployments list --env staging` → `npx wrangler rollback <PREVIOUS_VERSION_ID> --env staging --message "Rollback drill / incident revert"`
   - Production: `npx wrangler deployments list --env production` → `npx wrangler rollback <PREVIOUS_VERSION_ID> --env production --message "Emergency production Worker rollback"`
2. **Success Signal:** Wrangler reports active version switched to `<PREVIOUS_VERSION_ID>`, and `curl -fsS https://staging.downlockhud.app/api/health` (or `https://downlockhud.app/api/health`) returns `200 OK` with `"ok": true`.
3. **Stop-and-Check:** Confirm Durable Object SQLite schemas are backward-compatible (DownLock HUD DO migrations are additive-only; never drop active SQLite columns in a minor release).

### Step 2 — Roll Back Cloudflare Pages (`downlock-staging` or `downlock`)
1. **Exact Action:** In Cloudflare Dashboard (`Workers & Pages -> downlock-staging` [or `downlock`] `-> Deployments`), locate the prior known-good deployment row, open `•••`, and click **Rollback to this deployment** (or redeploy the prior verified Git tag/SHA via `git checkout <GOOD_SHA> && npm run build && npx wrangler pages deploy dist --project-name=downlock-staging --branch=staging`).
2. **Success Signal:** Cloudflare Pages marks the restored deployment `Active` on `staging.downlockhud.app` (or `downlockhud.app`).
3. **Stop-and-Check:** Run `node scripts/verify-pages-deploy.mjs https://staging.downlockhud.app` (or `https://downlockhud.app`) locally — confirming `/sw.js` (`200`, `no-store`), every `/assets/*` entry in `PRECACHE_URLS` (`200`, JS/CSS `Content-Type`), and `/assets/downlock-ci-404-probe.js` (`404`) pass cleanly.

### Step 3 — Verify Installed PWA Update Banner & Git Sync
1. **Exact Action:** Open an already-installed iPad/mobile `DownLock` PWA session online, return to a non-Sterile-Cockpit screen (`HOME`), verify the calm `#sw-update-banner` (*"Update ready — Tap to refresh"*) transitions cleanly to the rolled-back `PRECACHE_NAME` with zero local IndexedDB/OPFS data loss, and revert the bad commit on `staging` (`git revert <BAD_SHA>`) before opening any follow-up PR.
2. **Success Signal:** Local `AIRCRAFT OVERVIEW`, `LOTO STATUS`, `COWLS / DOORS`, and `LIBRARY` data remain 100% intact across the rollback refresh.

---

## Runbook 7: The 2-Flake Rule — Test Quarantine, Root-Cause & Repeat-Verification Standard

Flaky tests erode aviation safety confidence and mask real regressions. Apply the **2-Flake Rule** across all Vitest (`src/**/*.test.ts`, `worker/**/*.test.ts`) and Playwright (`e2e/**/*.spec.ts`) suites:

1. **Trigger Threshold (2 Non-Deterministic Failures):** Any test failing intermittently twice (locally or in CI without a deterministic code defect) is immediately classified as a **Flake Incident** — never "re-run until green" and ignore.
2. **Mandatory Root-Cause Elimination (Zero Blind Sleeps):**
   - Replace fixed wall-clock `setTimeout` sleeps with deterministic condition polling (`vi.waitFor(...)` in Vitest; `expect(locator).toBeVisible()` / `toBeEnabled()` / `toBeHidden()` / `expect.poll(...)` in Playwright).
   - Intercept Service Worker-routed `/api/*` requests with `context.route(...)` (not `page.route(...)`, which SW `fetch()` can bypass), register hardware stubs (`navigator.mediaDevices.getUserMedia`, `WebSocket`) via `page.addInitScript(...)` prior to `page.goto("/")`, clear module-level jitter/reconnect timers in `beforeEach`/`afterEach`, and allow `>= 820ms` (`+120ms` over `HOLD_CONFIRM_MS = 700`) plus modal-close waits around press-and-hold gestures.
3. **Exit Gate Before Closing or Un-Quarantining a Flake Fix:**
   - **Vitest unit/integration test:** MUST pass **`10` consecutive runs** (`1..10` with `0` failures).
   - **Playwright E2E spec:** MUST pass **`npx playwright test <spec> --retries=0 --repeat-each=5`** (`0` retries, `5×` consecutive full passes across every test in the spec).
   - **Fast Critical-Path Smoke Check:** Run `npx playwright test --grep @smoke --retries=0` (`6` tagged critical-path tests across boot/brand, 3-zone Left Rail, `LIVE BOARD`/Airplane Mode, `COWLS / DOORS` rapid-tap sync, `FEEDBACK & SUPPORT`/`TOOL BOX`, and `/#studio` 3-role desktop gate) whenever triaging shell, SW, or routing regressions.

---

## Runbook 8: Quarterly iPadOS Safari / Standalone PWA + Wrangler Ops Smoke Checklist

Run this 15-minute physical hardware + edge smoke check once per quarter (and immediately after major iPadOS point releases or Wrangler major upgrades):

1. **iPadOS Standalone PWA vs. Safari Tab Parity (`Compact` Split View & `Wide` Full Screen):**
   - Boot `https://staging.downlockhud.app` in both an installed Home-Screen `DownLock` icon and a standard Safari tab; resize across iPad `1/3` Split View (`Compact <= 700px`), `1/2` Split View, and Full Screen (`Wide > 700px`) across `DARK`, `LIGHT`, and `#000000` `STEALTH`. Confirm `0px` `LEFT RAIL` bottom-nav jump, `>= 44×44 px` touch targets, `16px+` zero-auto-zoom input focus, and clean `SAVE BACKUP (.ZIP)` Share Sheet export.
2. **Airplane Mode Cold-Relaunch & Lazy Chunk Integrity:**
   - Enable iPad **Airplane Mode**, force-close `DownLock`, and cold-relaunch from the Home Screen. Open `AIRCRAFT OVERVIEW`, `COWLS / DOORS`, `LOTO STATUS`, `AIRCRAFT STATUS MODAL` (`700ms` hold), `REMOVE FROM RAIL` confirm, `PROFILE -> CERTIFICATIONS -> ADDITIONAL CARDS`, `LIBRARY` PDF `<canvas>` viewer, and 3 `TOOL BOX` calculators (`TORQUE`, `RULER`, `CALC | CUSTOM`) — confirming `0` network errors or white screens.
3. **Polite Hardware Teardown (`CAMERA`, `FLASHLIGHT`, `MIC` & `CREW COMMS`):**
   - Capture a `BOARD PHOTO` with `FLASHLIGHT` toggled on, verify the iPad rear LED extinguishes and the orange/green iPadOS camera/mic privacy indicator clears immediately upon modal close, and test `HOLD TO DICTATE` (`[ MIC ]`) + `CREW COMMS` `JOIN VOICE` / `LEAVE VOICE` background-to-foreground recovery.
4. **Cloudflare Worker Observability, Synthetic Canary & Scheduled Workflows Audit:**
   - Run `npx wrangler tail --env staging --format json` while triggering an intentional `404` (`/api/nonexistent`) and verify `worker/observability.ts` emits strictly `{ event: "worker_error", route: "/api/*", status: 404, errorCode: "ROUTE_NOT_FOUND", latencyBucket, doClass: null, requestId }` with `X-Request-Id` correlation and `0` PII/tokens.
   - Confirm `.github/workflows/staging-canary.yml` (every `12h`), `.github/workflows/weekly-security-audit.yml` (Mondays), `.github/workflows/monthly-faa-registry-refresh.yml` (1st of month PR -> `staging`), and `.github/dependabot.yml` (`target-branch: "staging"`) are green with `0` unreviewed security advisories.


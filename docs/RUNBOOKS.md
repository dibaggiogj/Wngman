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
2. **Success Signal:** Wrangler prints `Success! Uploaded secret ADMIN_JWT_SECRET` for both `wngman-api-staging` and `wngman-api`.
3. **Stop-and-Check:** Verify `ADMIN_JWT_SECRET` is NOT identical to `JWT_SECRET` (`/#admin` fails closed with `503 ADMIN_SECRET_UNCONFIGURED` if missing or identical, while mechanic offline/Crew workflows remain unaffected).

### Checkpoint 2 — Verify Distinct Staging vs. Production `JWT_SECRET`
1. **Exact Action:** If `wngman-api-staging` and `wngman-api` previously shared the same `JWT_SECRET`, rotate staging's `JWT_SECRET` (`npx wrangler secret put JWT_SECRET --env staging`) so staging tokens can never validate against production.
2. **Success Signal:** Staging mechanics re-scan the staging Crew QR once (`CREW SESSION UPGRADE REQUIRED — RE-SCAN CREW QR`), while production tokens remain isolated.
3. **Stop-and-Check:** Confirm `npx wrangler secret list --env staging` and `npx wrangler secret list --env production` both list `JWT_SECRET`, `ADMIN_JWT_SECRET`, `ADMIN_PASSWORD_HASH`, and `ADMIN_TOTP_SECRET`.

### Checkpoint 3 — Configure GitHub `production` Environment Gate (`ci-deploy.yml`)
1. **Exact Action:** In GitHub Repository `Settings -> Environments -> New environment`, create `production`, enable **Required reviewers** (your GitHub account), and restrict deployment branches to `main`. Verify `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` are set in Repository Secrets (or `production` Environment Secrets).
2. **Success Signal:** `deploy-staging` runs automatically on pushes to `staging` (failing fast if Cloudflare secrets are blank), while `deploy-production` pauses for explicit reviewer approval on pushes to `main`.
3. **Stop-and-Check:** Confirm `wrangler.toml` top-level `name = "downlock-api-dev"` has zero live routes so accidental bare `wrangler deploy` calls without `--env` never overwrite staging or production.

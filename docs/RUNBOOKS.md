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
console.log("\nGoogle Authenticator Manual Setup Key (Time-based): " + totp + "\n");
' "REPLACE_WITH_YOUR_STRONG_PASSWORD"

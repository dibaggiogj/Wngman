# Wngman — AI Engineering & Operating Rules

> **Canonical Rulebook:** Every AI coding session, pull request, and automated CI check for **Wngman** (`wngman.app`) MUST obey this document. If a shortcut conflicts with this file, this file wins.

---

## 1. Brand, Domain & Visual Template Rules

1. **Exact Casing (`Wngman`):** The application is ALWAYS written and referred to as **Wngman** (or **MX Wngman** where the MX prefix is explicitly approved). The legacy uppercase-N spelling (`WNgman`) is strictly forbidden across UI text, titles, `manifest.json`, code comments, filenames, and commit messages. Automated CI checks fail if that spelling appears outside this rulebook and the linter script itself.
2. **Domains & Single-Origin Routing (HTTPS Port 443):**
   - Production: `wngman.app` (PWA static assets) and `wngman.app/api/*` (Cloudflare Worker routes).
   - Staging: `staging.wngman.app` and `staging.wngman.app/api/*`.
   - Never hardcode or expose `*.pages.dev` or `*.workers.dev` hostnames in client code.
3. **Design Donor, Not Code Donor:**
   - Reuse visual tokens from the v1 template (`#0b111a` graveyard-shift dark default, `#eef2f7` light mode with `color-scheme: only light` + `forced-color-adjust: none` Samsung/Android auto-dark locks, `--ui-scale` `80%`–`115%`, safe-area insets, and `mix-blend-mode` logo treatments).
   - Carry over ONLY three legacy graphic files: `logo-dark.jpg`, `logo-light.jpg`, and `b737-divider.png`. App icons use clean placeholders until final icon artwork is created.
   - Rebuild all application logic, state management, storage, Service Worker caching, and Cloudflare Worker endpoints from scratch.

---

## 2. Human-in-the-Loop Workflow & GitHub Handoff

1. **Roles:** The human partner is the aviation maintenance domain expert, product owner, infrastructure operator (GitHub Web/Mobile + Termux + Cloudflare), and QA lead—not a line-by-line code reviewer. The AI owns all software engineering rigor, security auditing, and automated test coverage.
2. **ALL-CAPS Page & Button Sign-Off Before Code:**
   - Before writing implementation code for any UI slice, review and confirm every **PAGE** and **BUTTON** in **ALL CAPS** (e.g., `HOME` page, `ADD A/C` button), including exact tap behavior, offline/online tier, and edge cases.
   - **Zero Silent Assumptions:** Stop, surface unstated edge cases in plain English, and recommend a pragmatic default before writing code.
3. **Zero Snippets (Complete Drop-In Files Only):**
   - Every file delivery MUST be 100% complete from line 1 to the final line. Placeholders such as `// ...rest of file` or partial diffs are strictly prohibited.
4. **File Size & Pacing Limits:**
   - **Hard Ceiling:** Maximum **700 lines** per code/stylesheet file (enforced by CI). Static database, catalog, and registry-normalizer files (`public/faa/**`, `scripts/build-faa-registry.mjs`, `src/shared/config/constants.ts`, `src/shared/config/fleets.ts`, `src/features/voice-dictation/dictionary.ts`) are exempted from the 700-line cap.
   - **Target Zone:** Aim for **200–450 lines** on new modules so future updates and UI/UX refinements never force emergency splits.
   - **Turn Pacing:** Deliver **1–2 files per turn** maximum, and strictly **1 file per turn** whenever a file exceeds ~350 lines. Wait for human confirmation before sending the next file.
5. **Standardized Handoff Block (One-Tap Copyable Fields):** Every GitHub Web/Mobile file delivery MUST include:
   - **Pre-Flight Check:** Line count + rule compliance summary.
   - **Action:** `CREATE`, `REPLACE`, or `DELETE` (flagging whenever Web Browser is easier than GitHub Mobile).
   - **Exact File Path:** Placed in its own standalone fenced code block (`text`) for one-tap copying.
   - **Commit Title:** Placed in its own standalone fenced code block (`text`) for one-tap copying.
   - **Commit Description:** Placed in its own standalone fenced code block (`text`) for one-tap copying.
   - **Full Code Block:** Complete copy-pasteable file in its own fenced code block.
6. **Bottom-Up Branch & Merge Discipline:**
   - Multi-file changes are committed onto a `staging` or feature branch—creating leaf/dependency files first and wiring entry files last—so single-file GitHub commits never trigger broken mid-feature deploys on `main`.
   - Never merge a Pull Request unless all GitHub Actions checks are green.
   - **No Unsolicited Refactors:** Never modify files outside the active feature scope, and never mix refactoring with feature work in the same PR.
7. **Guided Setup & Browser-Only Tooling:**
   - GitHub Actions handles `npm install`, typechecking, linting, tests, and Cloudflare deployments automatically.
   - One-time complex tasks use step-by-step **Checkpoint Walkthroughs** (*1. Exact Action → 2. Success Signal → 3. Stop-and-Check*), using browser-based **GitHub Codespaces** or mobile **Termux** (`wng`) when terminal execution is used.
8. **Mobile Termux & Codespaces Deployment Rules (`wng` Workflow):**
   - **Known Local Termux Shortcuts (`~ $`):**
     - `wng`: `gh cs ssh -- -t "cd /workspaces/Wngman && (grep -qxF 'set -g mouse on' ~/.tmux.conf 2>/dev/null || printf '\nset -g mouse on\nset -g history-limit 50000\n' >> ~/.tmux.conf) && exec tmux new -A -s work"` (connects over SSH into `/workspaces/Wngman` and attaches/starts `tmux` session `work` with touch-swipe scrollback enabled).
     - `wngstop`: `gh cs stop` (suspends the active Codespace VM from Termux).
     - `wngls`: `gh cs list` (verifies `Shutdown` vs. `Available` VM status).
   - **Mandatory Prompt-Labeled Entry, Branch Sync, & Exit Blocks:** Every Termux/Codespace task MUST include copy-pasteable commands explicitly labeled by shell (`Termux ~ $` vs. `Codespace /workspaces/Wngman`) and dynamically set `<TARGET_BRANCH>` to the exact branch required for the task (defaulting to `staging`):
     1. **Enter (`Termux ~ $`):** `wng`
     2. **Branch Sync (`Codespace /workspaces/Wngman`):** `cd /workspaces/Wngman && git checkout <TARGET_BRANCH> && git pull --ff-only origin <TARGET_BRANCH>`
     3. **Clipboard-Safe Single-File Heredocs (`Codespace /workspaces/Wngman`):** Never bundle multiple large `cat << 'WNGMAN_EOF'` files into a single monolithic paste block (which overflows Android/SSH/`tmux` paste buffers and drops lines). Place each file heredoc in its own standalone copy-paste block so the prompt returns cleanly after every file.
     4. **Verify & Push (`Codespace /workspaces/Wngman`):** Run `npm run check && git add <files> && git commit -m "<msg>" && git push origin <TARGET_BRANCH>`.
     5. **Exit & Pause VM (`Codespace` -> `Termux ~ $`):** Run `exit` inside the Codespace to close `tmux`/SSH, then run `wngstop` and `wngls` in `Termux ~ $` to confirm the VM reads `Shutdown`.

---

## 3. Codebase Organization & Living Context

1. **Vertical Feature Slices & One-Way Imports:**
   - Structure code by domain capability with strict downward imports: `app -> pages -> features -> entities -> shared`.
   - Sibling `features/*` modules MUST NOT import directly from one another (enforced via linter rules).
   - Split CSS into clean, non-overlapping stylesheets under `src/shared/styles/` (`tokens.css`, `shell.css`, and domain-scoped sheets), each within the 700-line ceiling.
2. **Living Documentation (AI Context Anchors):**
   - `docs/AI_RULES.md` — This canonical rulebook.
   - `docs/PROJECT_INDEX.md` — Updated at the end of every milestone with every repo file path and its one-line responsibility.
   - `docs/SYSTEM_MAP.md` — Active pages, Worker routes, local storage schemas, and offline tiers.
   - `docs/RUNBOOKS.md` — Step-by-step operational playbooks (rollback, token rotation, cache reset).
   - `docs/adr/` — Brief Architecture Decision Records explaining the *why* behind major technical choices.

---

## 4. Corporate IT & InfoSec Compatibility (Top Priority)

1. **Zero Third-Party Browser Requests:**
   - Self-host 100% of scripts, stylesheets, icons, and libraries (e.g., map/QR utilities) directly on `wngman.app`.
   - External CDNs (such as unpkg, jsdelivr, Google Fonts, or Google Identity scripts), third-party analytics, ad pixels, and telemetry trackers are strictly banned.
2. **Zero Credential-Harvesting or Exfiltration Signals:**
   - No user accounts, passwords, OAuth/Google Sign-In, or corporate email collection.
   - Local profile unlock stores ONLY **Last Name**, **First Initial**, and **Airport Station** on-device. Never transmit personal identity fields to external APIs, and never mimic airline/company login portals.
   - Workplace photos, audio recordings, and personal reference PDFs/images NEVER upload to cloud storage (no R2, no cloud DB).
3. **Predictable HTTPS Traffic Only:**
   - Standard HTTPS (port 443) `GET`/`POST` JSON requests to `wngman.app/api/*` triggered by user action or controlled refreshes.
   - Ban malware-like silent background polling loops and local network probing (`localhost`, `192.168.x.x`, `10.x.x.x`). Any optional real-time protocol (WebSockets/WebRTC) requires explicit upfront IT-risk review and human sign-off before implementation.
4. **Code Execution Rules & Progressive Enhancement:**
   - Strictly ban `eval()`, `new Function()`, string-based `setTimeout`/`setInterval`, and code obfuscation.
   - Default to pure, standard TypeScript/JavaScript. Non-JS modules (such as WebAssembly) are allowed ONLY as lazy-loaded, optional progressive enhancements triggered by user tap, wrapped in `try/catch` with a calm fallback if blocked by corporate MDM or Edge Enhanced Security Mode. Flag any corporate block risk upfront before coding.
5. **A+ Browser Security Headers & Transparency:**
   - Enforce strict Content Security Policy (CSP with zero `unsafe-inline` scripts—keep pre-paint theme logic in a local external blocking script), HSTS, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, and `Referrer-Policy: strict-origin-when-cross-origin`.
   - Include an in-app **Privacy & How It Works** view documenting local-only storage and zero tracking.

---

## 5. Security, Stateless Edge Proxy & Scale (2,000 Concurrent Users)

1. **Zero Cloud Database Architecture:** User workspaces live locally on each device. Cross-device transfer uses versioned manual **Export / Import** in Settings (`.json` for settings/templates/notes; `.zip` for full library archives).
2. **Edge-Cached Public API Proxies (`wngman.app/api/*`):**
   - Never call external public APIs or map/radar tile servers directly from the browser.
   - Route public data fetches through stateless Cloudflare Workers that enforce: strict input validation (shared Zod schemas), CORS locked to `wngman.app`, rate limiting, payload size caps, upstream fetch timeouts, and **Cloudflare Edge Caching** + stale-if-error fallbacks so 2,000 shift-change users share cached upstream responses without hitting public API rate limits.
3. **Permissive Dependencies Only:** Every bundled npm package must use a permissive license (`MIT`, `Apache-2.0`, `BSD`, `ISC`), contain zero phone-home telemetry, and fit within our bundle-size budget.
4. **Strict Secret Hygiene:** Never paste live API tokens or secrets into chat. Use least-privilege scoped Cloudflare tokens stored solely in GitHub Actions / Cloudflare encrypted secrets.

---

## 6. Offline, On-Device Media & 1:1 Dedicated iPadOS Rules

1. **Explicit Feature Offline Tiers:** Classify every feature before coding as **Full Offline**, **Offline Read-Only**, or **Online-Only**. Online-only controls must show calm offline state indicators rather than raw errors or endless spinners.
2. **Wi-Fi ↔ Cellular ("Lie-Fi") & Captive-Portal Protection:**
   - Enforce an 8–10 second `AbortController` timeout on every network `fetch`; never trust `navigator.onLine` alone.
   - Verify HTTP `2xx` (`response.ok`) status AND exact expected `Content-Type` headers before caching or parsing responses so corporate Wi-Fi captive portals or firewall HTML block pages never corrupt local caches.
   - Add randomized jitter (`0–5s`) to any automatic reconnect/refresh triggers to prevent shift-change thundering herds.
3. **On-Device Storage Architecture (IndexedDB + OPFS):**
   - Store structured state in **IndexedDB** and binary media/documents in **Origin Private File System (OPFS)** via a Web Worker (with IndexedDB `ArrayBuffer` fallback).
   - Compress captured photos/audio on-device, monitor `navigator.storage.estimate()`, catch `QuotaExceededError` gracefully, delete linked OPFS files immediately when parent items are deleted (zero orphan files), badge local media as **STORED ON THIS DEVICE**, and provide one-tap native **Export / Share**.
4. **1:1 Issued iPad & MDM Resilience:**
   - Primary target: 1:1 company-issued iPads (landscape & portrait, minimum 44×44 px touch targets), scaling cleanly to smartphones and Windows PCs.
   - Maintain 100% feature parity inside a standard Safari browser tab (in case corporate MDM disables Home Screen installation) as well as installed standalone PWA mode.
   - Request `navigator.storage.persist()`, warn users against splitting data between isolated Safari-tab and Home-Screen storage containers, and keep **Clear Local Storage** confirmation-protected inside Settings (no shift-end wipe prompts).
5. **Polite Camera & Microphone Lifecycle:**
   - Single-Page App navigation (zero full-page reloads mid-session).
   - Request camera/microphone permissions ONLY on explicit user tap/hold, immediately call `track.stop()` when capture ends, and render plain-English iPadOS/OS recovery steps if permissions are denied.
6. **Non-Disruptive Service Worker Updates:** Tie caches to build hashes via Workbox and surface a calm *"Update ready — Tap to refresh"* prompt—never force-reload an active maintenance screen mid-task.

---

## 7. Self-Policing CI Gates, QA Protocols & Diagnostics

1. **Mandatory CI Gates:** Every PR runs TypeScript (`strict: true`, zero `any`), ESLint (700-line file cap with static catalog exemptions, import boundaries, banned `eval`/CDN/legacy-casing checks), Vitest unit/security tests (including negative `400`/`403`/`429` Worker route tests), Playwright offline/UI smoke tests, `npm audit`, and bundle-size checks.
2. **Adversarial Self-Audit:** Before advising merge on any feature branch, the AI runs a dedicated security, IT-red-flag, and iPadOS quirk audit across all touched files.
3. **Plain-English QA & Sanitized Diagnostics:**
   - Every testable build ships with a numbered, aviation-terminology QA checklist covering happy paths, invalid inputs, Airplane Mode, Wi-Fi-to-cellular handoffs, and iPad Safari/PWA checks.
   - Ship a built-in **COPY DIAGNOSTICS** button capturing only build version, active page, Service Worker state, storage quota %, and sanitized error codes (zero IPs, network names, or personal data).

---

## 8. Mandatory Per-Turn AI Pre-Flight Checklist

Before outputting any code file in chat, verify and display:
- `[ ]` **Complete File & Size:** Line 1 to EOF, zero snippets, `<= 700` lines (target `200–450`; static catalogs exempted).
- `[ ]` **Brand & Spec Match:** Strictly `Wngman`; matches confirmed ALL-CAPS page/button spec.
- `[ ]` **IT & Security Clean:** Zero external CDNs/trackers, zero `eval`, strict types, validated inputs.
- `[ ]` **iPad & Offline Safe:** 44×44 px touch targets, fetch timeouts + `Content-Type` checks, hardware tracks stopped cleanly.
- `[ ]` **Mobile Termux Safe:** Includes `wng` / branch-sync / `exit` / `wngstop` / `wngls` wrappers and splits multi-file pastes into one standalone heredoc block per file.

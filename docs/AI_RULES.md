# DownLock HUD — AI Engineering & Operating Rules

> **Canonical Rulebook:** Every AI coding session, pull request, and automated CI check for **DownLock HUD** (`downlockhud.app`, f/k/a `MX Wngman`) MUST obey this document. If a shortcut conflicts with this file, this file wins.

---

## 1. Brand, Domain & Visual Template Rules

1. **Exact Casing (`DownLock HUD` / `DownLock`) & Legal Marking:**
   - The application is ALWAYS written and referred to as **DownLock HUD** (display title) or **DownLock** (8-character PWA `short_name` for untruncated iOS/iPadOS & Android Home Screen labels).
   - Mistyped variants (`Downlock`, `DownLOck`, `downLock`, `DownLock Hud`, or prose `DOWNLOCK HUD` outside ALL-CAPS UI/print/template strings) and legacy user-facing spellings (`WNgman`, `MX Wngman`, `Wngman` in titles/manifests) are strictly forbidden and enforced by `scripts/ci-guards.mjs`.
   - **Pre-Pilot Legal Marking:** Do NOT add `©` or `®` symbols anywhere before LLC formation and USPTO registration; `DownLock HUD™` may appear in brand/privacy headers where appropriate.
   - **Zero-Data-Loss Internal Storage & Protocol Compatibility:** Internal on-device storage and wire identifiers (`wngman_db_v2`, `/wngman/*` OPFS directories, `wngman_theme_v2` / `wngman_*` Web Storage keys, `wngman-precache-v2-*` / `wngman-faa-shards-v2` CacheStorage buckets, `X-Wngman-*` headers, `WNGCREW2:` / `WNGTASK2:` / `WNGDOC2:` / `WNGLOTO2:` QR prefixes, and dual legacy `wngman_*` + new `downlock_*` backup schemas) are intentionally preserved so existing testers retain 100% of local data across updates.
2. **Domains & Single-Origin Routing (HTTPS Port 443):**
   - Production: `downlockhud.app` (PWA static assets) and `downlockhud.app/api/*` (Cloudflare Worker routes); defensive redirect `downlockhud.com` -> `https://downlockhud.app` (future sub-origins reserved: `pay.downlockhud.app`, `portal.downlockhud.app`).
   - Staging: `staging.downlockhud.app` and `staging.downlockhud.app/api/*`.
   - Transition Allowlist: Worker CORS/Origin checks and CSP `connect-src` temporarily accept `staging.wngman.app` and `wngman.app` alongside `staging.downlockhud.app` and `downlockhud.app` for zero-outage domain cutover.
   - Never hardcode or expose `*.pages.dev` or `*.workers.dev` hostnames in client code.
3. **Design Donor, Not Code Donor:**
   - Reuse visual tokens from the v1 template (`#0b111a` graveyard-shift dark default, `#eef2f7` light mode with `color-scheme: only light` + `forced-color-adjust: none` Samsung/Android auto-dark locks, `--ui-scale` `80%`–`120%` with `13.5px` = `100%` baseline, safe-area insets, and `mix-blend-mode` logo treatments).
   - Carry over ONLY three legacy graphic files: `logo-dark.jpg`, `logo-light.jpg`, and `b737-divider.png`. App icons use clean monochrome `DL` placeholders until post-clearance icon artwork is created.
   - Rebuild all application logic, state management, storage, Service Worker caching, and Cloudflare Worker endpoints from scratch.

---

## 2. Two-Environment Notebook ↔ Gemini AG Workflow

1. **Roles & Two-Environment Split:**
   - **Human Partner:** Aviation maintenance domain expert, product owner, Cloudflare/GitHub infrastructure operator, and QA lead—not a line-by-line code reviewer. The AI owns all software engineering rigor, security auditing, and automated test coverage.
   - **Notebook (`AI PWA design`):** Owns architecture brainstorming, spec refinement, automated **4-Lane Build Queue** cohesion, and copyable prompt generation:
     - `Lane A` — UI / Layout Polish
     - `Lane B` — App Logic & Features
     - `Lane C` — Data / Registry / Storage
     - `Lane D` — Backend / Comms / Infra & Rules
   - **Gemini AG (`Google Carbon` on `High` thinking):** Owns all direct workspace file edits, automated test execution, and atomic `staging` commits inside a **fresh chat session per Build Queue**.
   - **Retired Delivery Formats:** Legacy PC Codespaces terminal paste scripts (`cat << 'WNGMAN_EOF'`), Mobile single-file GitHub copy-paste handoff blocks, and Mobile SSH (`Termux` + `tmux`) workflows are permanently retired. One-time external infrastructure setups use step-by-step **Checkpoint Walkthroughs** (*1. Exact Action → 2. Success Signal → 3. Stop-and-Check*).
2. **ALL-CAPS Sign-Off & Implementation Plan Gate:**
   - Start every Build Queue from a verified clean working tree on branch `staging` (`git branch --show-current` is `staging` and `git status` is clean).
   - Before editing any files, inspect referenced docs/code and present a concise **ALL-CAPS Implementation Plan** confirming every affected **PAGE**, **MODAL**, and **BUTTON** (or **DOC** / **RULE FILE**), exact tap behavior, offline/online tier, edge cases, and exact file paths—then **wait for explicit human approval**.
   - **Zero Silent Assumptions:** Stop, surface unstated edge cases in plain English, and recommend a pragmatic default before writing code.
3. **Prompt Contract (`DONE WHEN` & `MUST NEVER`):**
   - Every queued item (`Q<N>.1`, `Q<N>.2`, ...) MUST carry explicit **`DONE WHEN`** acceptance criteria and **`MUST NEVER`** guardrails. Every clause is verified before committing.
4. **Complete Direct Edits & File-Size Limits:**
   - Edit files directly on disk with 100% complete code—zero placeholders (`// ...rest of file`), stubs, or dead code.
   - **Hard Ceiling:** Maximum **700 lines** per code/stylesheet file (enforced by CI). Static database, catalog, and registry-normalizer files (`public/faa/**`, `scripts/build-faa-registry.mjs`, `src/shared/config/constants.ts`, `src/shared/config/fleets.ts`, `src/features/voice-dictation/dictionary.ts`) are exempted from the 700-line cap.
   - **Target Zone:** Aim for **200–450 lines** on new modules so future updates and UI/UX refinements never force emergency splits.
5. **Mandatory Test Coverage & Closeout Verification Mandate:**
   - **Logic, Data & Worker Changes (`Lane B` / `Lane C` / `Lane D`):** Add or update **Vitest** unit and security tests (including negative `400`/`403`/`429` route tests for Worker endpoints).
   - **UI, Layout & Routing Changes (`Lane A` / `Lane B`):** Add or update **Playwright** E2E assertions covering **mobile portrait** (`360×800`, `390×844`), **mobile landscape** (`844×390`), and **iPad** (`834×1194`) viewports (`>= 44×44 px` touch targets, zero unintended overflow, offline resilience).
   - **Atomic Commits & Branch Discipline (`staging` Only):** Work strictly on `staging` (or an explicitly approved feature branch off `staging`)—NEVER commit or push directly to `main`. Create **atomic commits on `staging`** (one logical commit per queued item, ordered bottom-up so leaf modules land cleanly before entry wiring) once verification passes and commit approval is given. Never merge a Pull Request to `main` unless all GitHub Actions checks are green, and never modify files outside the active Build Queue scope.
6. **Queue Closeout & 7-Field Notebook Handoff Block:**
   - Close every Build Queue with green `npm run check` (+ `CI=1 npm run test:e2e` when UI/routing changes + `npm audit --omit=dev`), an **Adversarial Self-Audit**, and a single standalone fenced `text` code block labeled **NOTEBOOK HANDOFF (COPY BACK TO DOWNLOCK HUD)** containing ONLY these 7 compact fields (with **zero duplicate checklist** outside the block):
     1. `QUEUE / BRANCH / GIT STATUS`
     2. `ITEMS & DEVIATIONS`
     3. `FILES CHANGED` (`CREATED`, `MODIFIED`, `DELETED`)
     4. `LIVING DOCS UPDATED`
     5. `VERIFICATION & AUDIT`
     6. `FOLLOW-UPS / HARDWARE CHECKS`
     7. `FIELD QA CHECKLIST (staging)`

---

## 3. Codebase Organization & Living Context

1. **Vertical Feature Slices & One-Way Imports:**
   - Structure code by domain capability with strict downward imports: `app -> pages -> features -> entities -> shared` (`worker/*` is 100% isolated from `src/*`).
   - Sibling `features/*` modules MUST NOT import directly from one another (enforced via ESLint and `scripts/ci-guards.mjs`).
   - Split CSS into clean, non-overlapping stylesheets under `src/shared/styles/` (`tokens.css`, `shell.css`, and domain-scoped sheets), each within the 700-line ceiling.
2. **Living Documentation & Agent Rules (AI Context Anchors):**
   - `GEMINI.md` — Lean `always_on` workspace rule anchor loading `docs/AI_RULES.md` and referencing living docs + `.agents/rules/*.md`.
   - `.agents/rules/*.md` — Scoped glob and manual Antigravity rule files (`worker-security.md`, `ipad-ui-hardware.md`, `release-audit.md`).
   - `docs/AI_RULES.md` — This canonical rulebook.
   - `docs/MASTER_SPEC.md` — Locked master UI, page, modal, button, security, and backend specification.
   - `docs/PROJECT_INDEX.md` — Updated whenever files are added, moved, or removed with every repo file path and its one-line responsibility.
   - `docs/SYSTEM_MAP.md` — Active pages, Worker routes, local storage schemas, and offline tiers.
   - `docs/RUNBOOKS.md` — Step-by-step operational playbooks (rollback, token rotation, cache reset).
   - `docs/adr/` — Brief Architecture Decision Records explaining the *why* behind major technical choices.

---

## 4. Corporate IT & InfoSec Compatibility (Top Priority)

1. **Zero Third-Party Browser Requests:**
   - Self-host 100% of scripts, stylesheets, icons, and libraries (e.g., map/QR/PDF utilities) directly on `downlockhud.app`.
   - External CDNs (such as unpkg, jsdelivr, cdnjs, Google Fonts, or Google Identity scripts), third-party analytics, ad pixels, and telemetry trackers are strictly banned.
2. **Zero Credential-Harvesting or Exfiltration Signals:**
   - No user accounts, passwords, OAuth/Google Sign-In, or corporate email collection.
   - Local profile unlock stores ONLY **Last Name**, **First Initial**, **Airport Station**, and **My Fleets**—plus any optional local-only carrier/fleet filters—strictly on-device. Never transmit personal identity fields or local-only carrier filters to external APIs, and never mimic airline/company login portals.
   - Workplace photos, audio recordings, and personal reference PDFs/images NEVER upload to cloud storage (no R2, no cloud DB).
3. **Predictable HTTPS Traffic Only:**
   - Standard HTTPS (port 443) `GET`/`POST` JSON requests to `downlockhud.app/api/*` triggered by user action or controlled refreshes.
   - Ban malware-like silent background polling loops and local network probing (`localhost`, `192.168.x.x`, `10.x.x.x`). Any optional real-time protocol (WebSockets/WebRTC) requires explicit upfront IT-risk review and human sign-off before implementation.
4. **Code Execution Rules & Progressive Enhancement:**
   - Strictly ban `eval()`, `new Function()`, string-based `setTimeout`/`setInterval`, and code obfuscation.
   - Default to pure, standard TypeScript/JavaScript. Non-JS modules (such as WebAssembly) are allowed ONLY as lazy-loaded, optional progressive enhancements triggered by user tap, wrapped in `try/catch` with a calm fallback if blocked by corporate MDM or Edge Enhanced Security Mode. Flag any corporate block risk upfront before coding.
5. **A+ Browser Security Headers & Transparency:**
   - Enforce strict Content Security Policy (CSP with zero `unsafe-inline` scripts—keep pre-paint theme logic in a local external blocking script), HSTS, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, and `Referrer-Policy: strict-origin-when-cross-origin`.
   - Include an in-app **Privacy & How It Works** view documenting local-only storage and zero tracking.

---

## 5. Security, Stateless Edge Proxy & Scale (2,000 Concurrent Users)

1. **Zero Cloud Database Architecture:** User workspaces live locally on each device. Cross-device transfer uses versioned manual **Export / Import** in Settings/Library (`.json` for settings/templates/notes; `.zip` for full library archives, accepting both `downlock_*` and legacy `wngman_*` schemas).
2. **Edge-Cached Public API Proxies (`downlockhud.app/api/*`):**
   - Never call external public APIs or map/radar tile servers directly from the browser.
   - Route public data fetches through stateless Cloudflare Workers that enforce: strict input validation (shared Zod schemas), CORS locked to `downlockhud.app` / `staging.downlockhud.app` (plus transition `wngman.app` / `staging.wngman.app`), fail-closed auth where gated, rate limiting, payload size caps, upstream fetch timeouts, and **Cloudflare Edge Caching** + stale-if-error fallbacks so 2,000 shift-change users share cached upstream responses without hitting public API rate limits.
3. **Permissive Dependencies Only:** Every bundled npm package must use a permissive license (`MIT`, `Apache-2.0`, `BSD`, `ISC`), contain zero phone-home telemetry, and fit within our bundle-size budget.
4. **Strict Secret Hygiene:** Never paste, read, log, or commit live API tokens or secrets. Use least-privilege scoped Cloudflare tokens stored solely in GitHub Actions / Cloudflare encrypted secrets.

---

## 6. Offline, On-Device Media & 1:1 Dedicated iPadOS Rules

1. **Explicit Feature Offline Tiers:** Classify every feature before coding as **Full Offline**, **Offline Read-Only**, or **Online-Only**. Online-only controls must show calm offline state indicators rather than raw errors or endless spinners.
2. **Wi-Fi ↔ Cellular ("Lie-Fi") & Captive-Portal Protection:**
   - Enforce an 8–10 second `AbortController` timeout on every network `fetch`; never trust `navigator.onLine` alone.
   - Verify HTTP `2xx` (`response.ok`) status AND exact expected `Content-Type` headers before caching or parsing responses so corporate Wi-Fi captive portals or firewall HTML block pages never corrupt local caches.
   - Add randomized jitter (`0–5s`) to any automatic reconnect/refresh triggers to prevent shift-change thundering herds.
3. **On-Device Storage Architecture (IndexedDB + OPFS):**
   - Store structured state in **IndexedDB** (`wngman_db_v2`) and binary media/documents in **Origin Private File System (OPFS)** (`/wngman/*`) via a Web Worker (with IndexedDB `ArrayBuffer` fallback).
   - Compress captured photos/audio on-device, monitor `navigator.storage.estimate()`, catch `QuotaExceededError` gracefully, delete linked OPFS files immediately when parent items are deleted (zero orphan files), badge local media as **STORED ON THIS DEVICE** (on Wide Display `> 480px`, inside `PHOTO VIEWER` / `DOCUMENT VIEWER` modals, and in **Privacy & How It Works**—omitting redundant card-level badge text on compact Mobile Portrait `<= 480px` surfaces), and provide one-tap native **Export / Share**.
4. **1:1 Issued iPad, Two-Display Typography & MDM Resilience:**
   - Primary target: 1:1 company-issued iPads (landscape & portrait, minimum 44×44 px touch targets), scaling cleanly across two intentional display modes:
     - **Wide Display (`> 480px` — iPad portrait/landscape, phone landscape, PC/desktop):** Honors user-selected `--ui-scale` (`80%`–`120%`, `13.5px` = `100%`) and full inline headings/toolbars.
     - **Mobile Portrait Display (`<= 480px` — iPhone/Android portrait):** Locks root typography to `100%` (`13.5px`), hides `UI SCALE`, uses compact two-part semantic headings (hiding `&` / `,` / `—` connectors when stacking) and atomic item spans so no visual line ever ends with a dangling connector, delimiter, or split identifier.
   - Maintain 100% feature parity inside a standard Safari browser tab (in case corporate MDM disables Home Screen installation) as well as installed standalone PWA mode.
   - Request `navigator.storage.persist()`, warn users against splitting data between isolated Safari-tab and Home-Screen storage containers, and keep **Clear Local Storage** confirmation-protected inside Settings (no shift-end wipe prompts).
5. **Polite Camera & Microphone Lifecycle:**
   - Single-Page App navigation (zero full-page reloads mid-session).
   - Request camera/microphone permissions ONLY on explicit user tap/hold, immediately call `track.stop()` (and reset `torch` state) when capture ends, and render plain-English iPadOS/OS recovery steps if permissions are denied.
6. **Non-Disruptive Service Worker Updates:** Tie caches to build hashes via Workbox and surface a calm *"Update ready — Tap to refresh"* prompt—never force-reload an active maintenance screen mid-task.

---

## 7. Self-Policing CI Gates, QA Protocols & Diagnostics

1. **Mandatory CI Gates:** Every PR and Build Queue runs TypeScript (`strict: true`, zero `any`), ESLint + `scripts/ci-guards.mjs` (700-line file cap with static catalog exemptions, import boundaries, banned `eval`/CDN/brand-casing/legal-symbol checks), Vitest unit/security tests (including negative `400`/`403`/`429` Worker route tests), Playwright offline/UI tests across mobile portrait, mobile landscape, and iPad viewports, `npm audit`, and bundle-size checks.
2. **Adversarial Self-Audit:** Before committing or advising merge on any branch, the AI runs a dedicated security, IT-red-flag, import-boundary, and iPadOS quirk audit across all touched files (see `.agents/rules/release-audit.md`).
3. **Plain-English QA & Sanitized Diagnostics:**
   - Every testable build ships with a numbered, aviation-terminology QA checklist covering happy paths, invalid inputs, Airplane Mode, Wi-Fi-to-cellular handoffs, and mobile/iPad Safari & PWA checks.
   - Ship a built-in **COPY DIAGNOSTICS** button capturing only build version, active page, Service Worker state, storage quota %, and sanitized error codes (zero IPs, network names, or personal data).

---

## 8. Mandatory Pre-Commit & Closeout Verification Gate

### 8.A Pre-Commit Verification Checklist
Before creating atomic `staging` commits, verify:
- `[ ]` **Plan & Clause Match:** Approved ALL-CAPS `PAGE`/`MODAL`/`BUTTON` spec; every `DONE WHEN` satisfied and zero `MUST NEVER` violated; strictly `DownLock HUD` / `DownLock` (zero `©`/`®`).
- `[ ]` **Size & Slice Clean:** Complete files, `<= 700` lines (target `200–450`; static catalogs exempted), downward slice imports intact, living docs synced.
- `[ ]` **IT, Security & iPad Safe:** Zero external CDNs/trackers/`eval`/secrets, local-only identity & optional carrier filters, `>= 44×44 px` touch targets, fetch timeouts + `Content-Type` checks, hardware tracks + `torch` stopped cleanly.
- `[ ]` **Tests & Audit Green:** `npm run check` (+ multi-viewport `CI=1 npm run test:e2e` when UI/routing changes + `npm audit --omit=dev`) green, Adversarial Self-Audit complete, and atomic `staging` commits created.

### 8.B Standalone 7-Field Notebook Handoff Output
End every Build Queue response with a **SINGLE** standalone fenced `text` code block labeled **NOTEBOOK HANDOFF (COPY BACK TO DOWNLOCK HUD)** containing ONLY Fields `1`–`7` (`QUEUE / BRANCH / GIT STATUS`, `ITEMS & DEVIATIONS`, `FILES CHANGED`, `LIVING DOCS UPDATED`, `VERIFICATION & AUDIT`, `FOLLOW-UPS / HARDWARE CHECKS`, and `FIELD QA CHECKLIST (staging)`)—with **no duplicate QA checklist outside the block**.

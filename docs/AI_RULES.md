# DownLock HUD — AI Engineering & Operating Rules

> **Canonical Rulebook:** Every AI coding session, pull request, and automated CI check for **DownLock HUD** (`downlockhud.app`) MUST obey this document. If a shortcut conflicts with this file, this file wins.

---

## 1. Brand, Domain & Visual Template Rules

1. **Exact Casing (`DownLock HUD` / `DownLock`) & Legal Marking:**
   - The application is ALWAYS written and referred to as **DownLock HUD** (display title) or **DownLock** (8-character PWA `short_name` for untruncated iOS/iPadOS & Android Home Screen labels).
   - Mistyped lowercase-L, mixed-case, or lowercase-H variants, prose ALL-CAPS brand text outside ALL-CAPS UI/print/template strings, and retired pre-v1.0 brand/storage/QR tokens are strictly forbidden and enforced repo-wide by `scripts/ci-guards.mjs`.
   - **Pre-Pilot Legal Marking:** Do NOT add `©` or `®` symbols anywhere before LLC formation and USPTO registration; `DownLock HUD™` may appear in brand/privacy headers where appropriate.
   - **Clean-Slate v1.0 Storage & Protocol Identifiers:** On-device storage, cache buckets, wire headers, token prefixes, QR prefixes, and backup schemas use unified `DownLock` / `downlock_*` / `DL*` identifiers (`downlock_db_v1`, `/downlock/*` OPFS directories, `downlock_theme_v1` / `downlock_ruler_cal_v1` Web Storage keys, `downlock-precache-v1-*` / `downlock-faa-shards-v1` CacheStorage buckets, `X-DownLock-*` headers, `dl_` signed token prefixes, `DL-XXXXX-XXXXX` 50-bit backup codes, `DLCREW1:` / `DLTASK1:` / `DLDOC1:` / `DLLOTO1:` / `DLCALC1:` / `DLPHONE1:` / `DLLINKS1:` QR prefixes, and clean-slate `downlock_*` backup & Master Pack schemas with zero legacy dual-read shims).
2. **Domains & Single-Origin Routing (HTTPS Port 443):**
   - Production: `downlockhud.app` (PWA static assets) and `downlockhud.app/api/*` (Cloudflare Worker routes); defensive redirect `downlockhud.com` -> `https://downlockhud.app` (future sub-origins reserved: `pay.downlockhud.app`, `portal.downlockhud.app`).
   - Staging: `staging.downlockhud.app` and `staging.downlockhud.app/api/*`.
   - Strict Origin Lock: Worker CORS/Origin checks and CSP `connect-src` accept strictly `downlockhud.app` (and `www.downlockhud.app`) and `staging.downlockhud.app` (plus local loopback only outside `APP_ENV = "production"`).
   - Never hardcode or expose `*.pages.dev` or `*.workers.dev` hostnames in client code.
3. **Design Donor, Not Code Donor:**
   - Reuse visual tokens from the v1 template (`#0b111a` graveyard-shift dark default with `color-scheme: only dark` + `forced-color-adjust: none`, `#eef2f7` light mode with `color-scheme: only light` + `forced-color-adjust: none` Samsung/Android auto-dark/light locks, `--ui-scale` `80%`–`120%` with `13.5px` = `100%` baseline, safe-area insets, and `mix-blend-mode` logo treatments).
   - Carry over ONLY the legacy `b737-divider.png` section graphic on `HOME` and `AIRCRAFT OVERVIEW` (the chunky top-center winged raster logo banner is retired under `G-4` in favor of a compact left-aligned uppercase `DOWNLOCK` wordmark on `HOME` and `PROFILE`). App icons use clean monochrome `DL` placeholders until post-clearance icon artwork is created.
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
   - **Retired Delivery Formats:** Legacy PC Codespaces terminal heredoc paste scripts, Mobile single-file GitHub copy-paste handoff blocks, and Mobile SSH (`Termux` + `tmux`) workflows are permanently retired. One-time external infrastructure setups use step-by-step **Checkpoint Walkthroughs** (*1. Exact Action → 2. Success Signal → 3. Stop-and-Check*).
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
   - **Personal `LINKS` vs. Untrusted External URLs Boundary (`Q17B`):** Personal saved `LIBRARY → LINKS` entries enforce strict `https://` (port `443`, rejecting `http:`, `javascript:`, `data:`, `file:`, embedded credentials, intranet hostnames, private/loopback/CGNAT IPv4, and IPv6 literals) on save and backup import, and open directly in **1 tap** via `window.open(url, "_blank", "noopener,noreferrer")` when online (or show a calm `4.0s` offline toast with zero dead tab). Shared or untrusted URL surfaces (`Q10.3` external `.zip` QR handoff and `Q17.3` Quick Ref card auto-links) MUST retain a Class 1 hostname confirmation modal before opening.
4. **Code Execution Rules & Progressive Enhancement:**
   - Strictly ban `eval()`, `new Function()`, string-based `setTimeout`/`setInterval`, and code obfuscation.
   - Default to pure, standard TypeScript/JavaScript. Non-JS modules (such as WebAssembly) are allowed ONLY as lazy-loaded, optional progressive enhancements triggered by user tap, wrapped in `try/catch` with a calm fallback if blocked by corporate MDM or Edge Enhanced Security Mode. Flag any corporate block risk upfront before coding.
5. **A+ Browser Security Headers & Transparency:**
   - Enforce strict Content Security Policy (CSP with zero `unsafe-inline` scripts—keep pre-paint theme logic in a local external blocking script), HSTS, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, and `Referrer-Policy: strict-origin-when-cross-origin`.
   - Include an in-app **Privacy & How It Works** view documenting local-only storage and zero tracking.

---

## 5. Security, Stateless Edge Proxy & Scale (2,000 Concurrent Users)

1. **Zero Cloud Database Architecture & Clean-Slate `.ZIP` Backups:** User workspaces live locally on each device. Cross-device transfer uses unified manual **`SAVE BACKUP (.ZIP)` / `RESTORE FROM BACKUP (.ZIP)`** in `PROFILE → BACKUP & STORAGE` and `.ZIP BACKUP` in `LIBRARY` (backed strictly by clean-slate `downlock-backup.zip`, `downlock_full_backup_zip_v1`, `downlock_workspace_v2`, `downlock_library_zip_v2`, and `downlock_pack_zip_v1` schemas with zero legacy dual-read shims).
2. **Edge-Cached Public API Proxies (`downlockhud.app/api/*`):**
   - Never call external public APIs or map/radar tile servers directly from the browser.
   - Route public data fetches through stateless Cloudflare Workers that enforce: strict input validation (shared Zod schemas), CORS locked strictly to `downlockhud.app` / `staging.downlockhud.app`, fail-closed auth where gated, rate limiting, payload size caps, upstream fetch timeouts, and **Cloudflare Edge Caching** + stale-if-error fallbacks so 2,000 shift-change users share cached upstream responses without hitting public API rate limits.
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
   - Store structured state in **IndexedDB** (`downlock_db_v1`) and binary media/documents in **Origin Private File System (OPFS)** (`/downlock/*`) via a Web Worker (with IndexedDB `ArrayBuffer` fallback).
   - Compress captured photos/audio on-device, monitor `navigator.storage.estimate()`, catch `QuotaExceededError` gracefully, delete linked OPFS files immediately when parent items are deleted (zero orphan files), badge local media as **STORED ON THIS DEVICE** (on Wide `> 700px`, inside `PHOTO VIEWER` / `DOCUMENT VIEWER` modals, and in plain-English **Privacy & How It Works**—omitting redundant card-level badge text on Compact `<= 700px` surfaces), and provide one-tap native **Export / Share**.
4. **1:1 Issued iPad, Official 2-Mode Display Classification (`Compact <= 700px` vs. `Wide > 700px`) & MDM Resilience:**
   - Primary target: 1:1 company-issued iPads (landscape, portrait & Split View, minimum 44×44 px touch targets), scaling cleanly across two official display modes:
     - **Wide (`> 700px` — full-screen iPad portrait/landscape, mobile landscape, PC/desktop):** Honors adjustable `--ui-scale` (`80%`–`120%`, `13.5px` = `100%`) + `TRY SPLIT SCREEN MODE`, single-row 6-field flight strip, expanded `#ac-overview-toolbar`, 3-col `ADD TO LOTO` + `STATE` header, 3-col `TOOL BOX` & `CREW LOBBIES`, 5-card `WEATHER`, side-by-side 2-column `CREW COMMS`, single-row `PHONE`, inline `CERTIFICATIONS` status text, and fuller `LIVE BOARD` labels (`GATE D1 • ETA 12:36`).
     - **Compact (`<= 700px` — smartphone portrait + iPad 1/3 & 1/2 Split View):** Locks root typography to `100%` (`13.5px`), hides `UI SCALE` & `TRY SPLIT SCREEN MODE`, renders 2-row flight strip, 3-tool `#ac-overview-toolbar` cap + `TOOL BAG`, stacked 3-row `ADD TO LOTO`, 1-col `TOOL BOX` & `CREW LOBBIES`, 2-col `WEATHER`, flat `VOICE | CHAT` `CREW COMMS` tabs (live background voice + 1-line status strip + unread `BLUE ●`), stacked 2-line `PHONE` rows, Set `#1` `CERTIFICATIONS` silhouettes, compact `LIVE BOARD` metadata (`D1 • 12:36`), and two-part semantic headings / atomic item spans so no visual line ever ends with a dangling connector or split identifier.
   - Maintain 100% feature parity inside a standard Safari browser tab (in case corporate MDM disables Home Screen installation) as well as installed standalone PWA mode.
   - Request `navigator.storage.persist()`, warn users against splitting data between isolated Safari-tab and Home-Screen storage containers, and keep **Clear Local Storage** confirmation-protected inside Settings (no shift-end wipe prompts).
5. **Polite Camera & Microphone Lifecycle:**
   - Single-Page App navigation (zero full-page reloads mid-session).
   - Request camera/microphone permissions ONLY on explicit user tap/hold, immediately call `track.stop()` (and reset `torch` state) when capture ends, and render plain-English iPadOS/OS recovery steps if permissions are denied.
6. **Non-Disruptive Service Worker Updates:** Tie caches to build hashes via Workbox and surface a calm *"Update ready — Tap to refresh"* prompt—never force-reload an active maintenance screen mid-task, and inhibit lifecycle banners while inside Sterile Cockpit screens.

---

## 6B. Boeing "Dark Cockpit", 6 Aviation Safety Principles & Production UI/UX Standards v2.2 (`#1–#9` & `G-1`–`G-12`)

1. **5-Point Boeing "Dark Cockpit" Gate & EICAS Color Hierarchy:**
   - **Normal = Dark / Unlit:** Nominal controls, rows, badges, and status pills stay dark-neutral/unlit (zero passive green/red/amber chrome on healthy or idle states; nominal `LIVE BOARD` rows render zero `GREEN` badge/flag; nominal `AIRCRAFT OVERVIEW` status button renders quiet dark-neutral `STATUS` with zero green dot at rest).
   - **Strict EICAS Color Roles:** `RED` = warnings, active safety hazards (`▲` crisp white on red), expired certs, abrupt mid-session comms drops, or destructive actions only; `AMBER` = cautions, advisories (`◆ HELP`), overdue timer pulses, data staleness flags, active voice dictation, aircraft tail numbers (`N8918Q` / `← N8918Q`), and high-contrast primary CTAs (`var(--accent-text)` dark ink across `DARK`/`LIGHT`/`RED`); `BLUE` = `CREW COMMS` unread (`● NEW MSG` borderless) / live voice (`--blue-on-fill` dark ink in Night `RED`); subdued `GREEN` (`--green-surface` + `1px` `--green` border, `>= 4.5:1` WCAG AA contrast) = earned positive verification only (`VERIFIED ✓`, `CLOSED & LATCHED`, active PTT / Hot Mic, completed checklist check, active `GREEN / NORMAL` modal choice).
   - **`LEFT RAIL` Static 3-Zone Architecture, Uniform Active State & 4-Tier Alert Precedence (`G-3`):** `#left-rail` enforces a fixed 3-zone vertical flex layout: **(1) Top Fixed (`flex-shrink: 0`):** borderless date/UTC/local/station readout → `1px` hairline → `HOME`; **(2) Middle Scrollable (`flex: 1`, independent vertical scroll):** permanently visible `— A/C —` hairline divider + active aircraft tail tabs (clean dark canvas at `0` tails, zero dashed boxes per `G-5`); **(3) Bottom Fixed (`flex-shrink: 0`):** `1px` hairline → fixed-coordinate stack in strict top-to-bottom order **`CREW LOBBIES` → `LIBRARY` → `WEATHER` → `PROFILE` → `SYNC`** (reserving `SYNC`'s fixed bottom slot when pre-unlock so adding/removing `0–N` tails or toggling `ICONS` / `TEXT` produces `0px` bottom-nav coordinate shift and never hides `— A/C —`). Every active Left Rail button (nav tabs and active A/C tail tabs) shares one dark warm-tinted fill + `1px` amber border + `3px` left accent bar (live voice shifts Headset to dark-blue tint + blue border). Mounted `<span class="rail-loto-dot">` renders crisp inline-SVG Set `#1` silhouettes in strict order: `1. RED ▲` (Open `LOTO STATUS` / `COWLS / DOORS`) > `2. AMBER ◆` (Overdue Timer Pulse) > `3. BLUE ●` (Unread `CREW COMMS`) > `4. Unlit` (Nominal).
   - **Sterile Active Ramp Screens, Compact `DOWNLOCK` Top Header Bar (`G-4`) & Motion Discipline:** Retire the chunky top-center winged raster logo altogether; render a compact left-aligned uppercase **`DOWNLOCK`** placeholder wordmark (`tokens.css` variables/typography, 3-theme parity) strictly on `HOME` and `PROFILE`, keeping `HOME`'s top row aligned cleanly as `DOWNLOCK` (left) | quiet ghost `WHAT'S NEW` + square `44×44 px` `[ ? ]` (`8px` gap, right edge aligned vertically with the `SHIFT BOARD` Camera button directly below). Keep active aircraft work screens free of promotional/lifecycle banners and top brand bars, retain the decorative 737 divider on `HOME` and `AIRCRAFT OVERVIEW`, and honor `prefers-reduced-motion: reduce` with static double-ring alert parity.
2. **6 Aviation Human-Factors Safety Principles:**
   - **Redundant Coding Set `#1` Silhouettes:** Pair safety/status colors with monochrome inline-SVG silhouettes: `▲` Warning (with optional `!` cutout on narrow flags), `◆` Caution, `●` Comms/Advisory, `✓` Verified.
   - **Data Staleness ("Validity Flags"):** Shift neutral UTC freshness stamps to **amber** once stale (`WEATHER` `> 60m`, live-fetched `/api/flight` strip `> 60m` [omitted on manual-only flights], `LIVE BOARD` offline snapshot `> 15m`).
   - **Temporal "Sterile Cockpit" Inhibition:** Suppress non-safety lifecycle prompts (Service Worker update banner, `SAVE BACKUP (.ZIP)` strip, trial feedback modals) while inside `COWLS / DOORS`, `LOTO STATUS`, active `CREW COMMS` voice, `CAMERA` / `MARKUP` / `MAGNIFIER`, or Floating Dictation HUD, surfacing queued notices upon returning to `HOME`, `LIBRARY`, `WEATHER`, or `PROFILE`.
   - **"Blind-Reach" Spatial Polarity & Explicit Action Verbs:** Place safe escape (`CANCEL` / `CLOSE` / `KEEP EDITING`) far **left** and the exact action verb + noun (`SAVE STATUS`, `DELETE CONTACT`, `SAVE MARKUP`, `GO TO PAGE`, `DISCARD`) far **right**; ban generic `OK`, `YES`, `NO`, `SUBMIT`, and standalone `CONFIRM` (`DONE` permitted only on non-mutating config/share drawers).
   - **Challenge–Response Batch Verification (CRM):** Batch safety confirmations (`VERIFY ALL LOTO RESTORED`, `VERIFY ALL COWLS / DOORS LATCHED`) echo exact open counts and peer attribution callouts (`(N OPENED BY <NAME|CREW>)`).
   - **Global 5s `↩ UNDO` Toast (`UNDO_TOAST_MS = 5000`) & Anti-Misread Typography:** Reversible actions use the serialized right-of-rail 5s `↩ UNDO` toast with Flush-on-Proceed, `originTailId`-scoped closeout flush, and outbound sync suppression until committed (superseding any standing `AIRCRAFT OVERVIEW` `1/3 UNDO` button). Enforce `font-variant-numeric: slashed-zero tabular-nums` and mandatory leading zeros (`0.25`, never `.25`) across tails, C/B panel/grid codes, and `TOOL BOX` readouts.
3. **Pre-Lock 3-Tier Control & Button Standard:**
   - **Tier 1 (1-Tap + 5s `↩ UNDO`):** Low-blast-radius reversible actions (`TASKS` load, Timer `✕`, `LOTO STATUS` `✕`, `COWLS / DOORS` `✕`).
   - **Tier 2 (`700ms` Hold + 5s `↩ UNDO` or Mode Toggle):** `bindHoldAction()` (`HOLD_CONFIRM_MS = 700`, `12px` drag-cancel, multi-touch palm-cancel `activePointers > 1`, `pointerup + 120ms` ghost-click shield, standardized `"PRESS & HOLD TO <ACTION>"` short-tap cue; voice dictation retains `"HOLD BUTTON DOWN WHILE SPEAKING"`) used on `TOOL BOX` `RESET DEFAULTS`, ephemeral Ramp/`SHIFT BOARD` `PHOTO VIEWER` `DELETE`, `PROFILE` card padlocks, `POCKET LOCK` speaker, `AIRCRAFT OVERVIEW` status button, and `QUICK-PINGS`.
   - **Tier 3 (Class 1 Hard Confirmation Modal, + `700ms` Hold on Exposed Screens):** Irreversible high-blast-radius wipes (`closeOnBackdrop: false`), gated by a `700ms` hold when exposed on top-level/scroll-path screens (`HOME` & `AIRCRAFT OVERVIEW` `.notepad-clear-btn` `CLEAR`, `PROFILE` `CLEAR LOCAL STORAGE`; `BOARD PHOTO` `CLEAR` and `CERTIFICATIONS` badge `DELETE` retain Class 1 modals).
4. **Global UI/UX Standards `#1–#9` (v2.2):**
   - **`#1` Modal Classes & Flex-Column Sticky-Header Anatomy:** Class 1 Confirm (`closeOnBackdrop: false`), Class 2A Action Sheet, Class 2B Editor (`DISCARD UNSAVED CHANGES?` [`KEEP EDITING` | `DISCARD`] + silent dirty backdrop block), Class 3 Viewer (`PHOTO VIEWER → MARKUP` single-step Escape/Back to View Mode). Scrollable Class 2A/2B modals use flex-column layout: non-shrinking sticky top header (title + `>= 44×44 px` `[ ✕ ]` + `1px` bottom divider), internally scrollable body (`>= 12px` top/bottom inner padding so text never clips across rounded borders), and pinned bottom action footer where present (`CANCEL` | primary CTA / `DONE`). Enforce `boxEl` `tabIndex = -1` focus trap (zero touch keyboard pop), `activeElement` restore, `#main-scroll` scroll-lock, `popstate` `closeOnBack`, and forced-nav teardown.
   - **`#2` 4-Profile Aviation Keyboard Matrix, Persistent Modal Labels, 360px-Safe Placeholders & Adjacent Presets:** `TAIL/CODE`, `PROSE/TITLE`, `SIGNED/FRACTION CALC` (`inputmode="text"` preserving `-` and `/`), and `STRICT NUMERIC`/`URL`/`TEL`, plus Search/Filter-only inline `✕` clear buttons and `isSubmitting` double-Enter guards. Every modal `<input>`/`<select>` requires a persistent visible label above it and an untruncated placeholder at `360px`; calculator preset chips sit directly below their controlled input with `G-1` amber-bordered active state on value match.
   - **`#3` Toast Tiers & Right-of-Rail Geometry:** `2.5s` cues/confirmations, `4.0s` validation/offline notices, `5.0s` `UNDO_TOAST_MS`, 1-tap early dismiss on standard toasts, right-of-rail centering (`toastRect.left >= railRect.right`), and `:has()` auto-lift above `↩ UNDO`.
   - **`#4` Monochrome `24×24`, `2px`-Stroke SVGs, Universal Chevrons (`^` / `v`) & Icon Parity:** All app chrome uses `currentColor` inline SVGs (`icons.ts` / `status-icons.ts`), universal chevron orientation (`^` = expanded, `v` = collapsed app-wide), sibling-button icon parity (`SHARE QR` & `SCAN QR`), unambiguous zipped-archive `.ZIP BACKUP` SVG (never resembling a trash can), and vertical `UP`/`DOWN` fixed-slot (`visibility: hidden`) reorder arrows; OS emojis in app chrome are banned by `scripts/ci-guards.mjs` (monochrome glyphs `✓`, `✕`, `←`, `→`, `↑`, `↓`, `↩`, `•`, `—`, `–` allowed).
   - **`#5` `WORK SCREEN TIPS` & Strict 2-Tier Ink Separation:** `WORK SCREEN TIPS: SHOW | HIDE` in `PROFILE → DISPLAY & EXPERIENCE` hides optional tutorials/guides (never mandatory safety/math/hardware disclosures). Enforce full primary ink (`>= 4.5:1`) on every currently actionable button (including neutral `700ms` holds like `REMOVE FROM RAIL`); reserve dimmed/recessed tokens (`>= 3.0:1`, never `opacity: 0.35`) strictly for `aria-disabled="true"` blocked buttons (`CLOSE OUT BLOCKED`), standby `VOICE` toggles prior to `JOIN VOICE`, and padlocked `PROFILE` card interiors while locked.
   - **`#6` Gloved Feel, ALL-CAPS Placeholders, Clean Separators & Unloaded Telemetry:** Instant `:active` feedback (`0px` shift), `user-select: none` / `-webkit-touch-callout: none` on chrome, `>= 44×44 px` touch targets (including `.leaflet-bar a` and open `COWLS / DOORS` `[ ✕ ]`), `>= 16px` touch inputs, Single-Row Collapsible `[ ADD TO LOTO ] [ MIC ]` (`SAVE TO LOTO` when expanded, zero auto-focus, auto-collapse on save), and `LIGHT` top safe-area status-bar scrim. `ALL CAPS` chrome includes input placeholders (except exact-case URLs or multi-sentence prose); ban bare hyphen `-` separators in status/header lines (`•` or `—` only, never `•` immediately before a negative sign); render `--` / `---` on all unloaded telemetry fields (including `WEATHER -> GUST`).
   - **`#7` Sentence-Case Subtitles & Smart Bottom-Right Return-to-Top (`↑`, `G-11`):** ALL-CAPS headers/buttons/badges paired with borderless **Sentence case** 1-line subtitles (`US fractions`, `Ohm's law (any 2 of V/I/R/P)`, preserving uppercase Greek `Δ`) and plain-English guides (zero `OPFS`/`IndexedDB`/`.JSON` internals); conditional **bottom-right** `↑` (`scrollTop >= 320px`, hidden over modals/toasts/`CREW COMMS`, and on Compact `<= 700px` shown strictly on upward-scroll intent—hiding immediately on downward scroll toward bottom CTAs and auto-fading after `2.5s` scroll idle), scrollable-tab scroll memory, and `AIRCRAFT OVERVIEW` `scrollTop = 0` reset.
   - **`#8` 3-Theme WCAG AA Tokenization, Zero Hardcoded Hex/RGB & Global Visual Standards (`G-1`–`G-12`):** `>= 4.5:1` text and `>= 3.0:1` UI borders/icons across `DARK`, `LIGHT`, and `RED`; zero hardcoded `#hex`/`rgb()`/`rgba()`/`hsl()` in component CSS outside `tokens.css` (enforced by `scripts/ci-guards.mjs`); `G-1` flat vertical-divider view-switcher tabs (`A | B | C` + bottom accent underline), dark warm-tinted `1px`-amber-bordered active filters/toggles/presets, strictly 1 solid amber CTA per zone, and neutral dark-slate passive modal `CLOSE`/`DONE`; `G-2` borderless non-tappable telemetry/counts/disclosures; `G-5` **State-Boundary-Only Containers** (outer wrapper cards strictly reserved for padlocked `PROFILE` cards, collapsible `SHIFT BOARD`/`NOTEPAD` modules, floating modal shells, calculator hero live-answer cards, and interactive control cards—everything else lives directly on canvas/modal body separated by `1px` hairlines with borderless empty states); `G-6` `[ ← PARENT ] | PAGE TITLE | [ ACTION ]` sub-page bars (amber `← [TAIL]` vs. crisp white non-aircraft back buttons), unified `SHIFT BOARD` & collapsible `NOTEPAD` (default expanded) card headers (left-aligned title + left-paired `^`/`v` chevron + persistent right-aligned `>= 44×44 px` monochrome `[ CAMERA ]` auto-expanding on capture, superseding legacy "Camera inside body" phrasing, with compact right-aligned neutral `CLEAR` in `NOTEPAD`'s bottom utility zone when items exist), and icon-paired `SHARE QR` / `SCAN QR`; `G-9` monochrome idle chrome; `G-10` unified square `>= 44×44 px` `[ MIC ]` in `[ INPUT ] [ MIC ] [ + / SEND ]` order across both `Compact` and `Wide`; `G-12` **Compact (`<= 700px`) Geometry, Header & Wrap Discipline** (`width: 100%; max-width: none` single-column flow, square `44×44 px` `[ ⚙ ]` sub-page config buttons so titles never truncate, `>= 44×44 px` touch-target floor, `white-space: nowrap` value+unit parentheticals, zero single-letter orphan tab wraps, line-2 secondary badge stacking instead of primary title truncation, `>= 8px` horizontal action gaps, and symmetric inner padding on empty-state wells).
   - **`#9` Help & Tutorial Modal Architecture (`APP GUIDE`):** Single lazy-loaded Class 2A engine (`openAppGuide(chapterId)` via `loadLazyChunk()`, `0.0 KB` Core JS impact, Workbox-precached offline) launched from uniform top-right `>= 44×44 px` monochrome `2px`-stroke `[ ? ]` bookmark triggers placed strictly on the **6 mechanic root pages** (`HOME`, `AIRCRAFT OVERVIEW`, `CREW COMMS` / `CREW LOBBIES`, `WEATHER`, `LIBRARY`, `PROFILE`) + **`DOWNLOCK STUDIO` (`/#studio`)** (tab-aware on tabbed roots; strictly omitted on sub-pages and Class 2B editable modals). Uses an in-place **`[ CONTENTS ]` | `[ CLOSE ]`** footer swapping to a `G-5` `1px`-divided **Main Page → Subpages** Table of Contents ordered in onboarding flow with **`PROFILE` #1** (`PROFILE` → `HOME` → `AIRCRAFT` → `CREW COMMS` → `WEATHER` → `LIBRARY`) plus inline `‹ PREV | NEXT ›` chapter stepping, rendering strictly **2 cohesive chapter formats**: **Type 1 (Scannable Text Guide)** + **Type 2 (Unified Interactive Schematic in 3-theme `tokens.css` inline SVG with tappable numbered pins + `>= 44×44 px` gloved-thumb chip strip + live readout panel; zero raster screenshots in the PWA bundle; zero static-vs-interactive pin clash)**. Strictly pull-only (never auto-popped on active ramp screens) and decoupled from `WORK SCREEN TIPS: SHOW | HIDE` (which governs dismissible inline tips including the `PROFILE` Day-1 pointer beside `[ ? ]`, never hiding `[ ? ]` triggers). `DOWNLOCK STUDIO` guide chapters stay isolated in the non-precached `desktop-studio` chunk, backed by a single-source walkthrough data module so in-app guides and external developer-side pitch-deck screenshot annotation scripts remain 100% synchronized.
5. **Profile-Driven Downstream Scoping (Single Source of Truth — `Q16D.1`):**
   - **`OPERATED FLEETS` / `MY FLEETS` Catalog Isolation:** Keep the full `COMMERCIAL | GENERAL AVIATION` tabs and collapsible OEM accordion catalog strictly inside **`COMPANY PROFILE -> OPERATED FLEETS (MY FLEETS)`** in `/#studio` (and **`PROFILE -> MY FLEETS`** on mechanic devices). Downstream authoring/configuration tabs (`DOCUMENTS`, `TASKS`, `LOTO CONFIG` custom doors, `FLEET -> TAIL ROSTER`, and `PREVIEW AS MECHANIC`) MUST NEVER re-render OEM accordions, `COMMERCIAL | GENERAL AVIATION` tabs, unselected aircraft models, or `SHOW ALL FLEETS` catalog fallbacks; they render a flat `G-1` `[ ALL FLEETS ]` + canonical `companyFleets[]` chip strip (with `[ GENERAL (NON-FLEET) ]` kept on `DOCUMENTS`, last-chip uncheck falling back to `[ ALL FLEETS ]`, an empty-profile `Select operated fleets in COMPANY PROFILE` jump link when `companyFleets[]` is empty, and non-destructive inline `NOT IN OPERATED FLEETS` orphan preservation). **Safety Exception (`Q14.2`):** Mechanic **`AIRCRAFT OVERVIEW -> FLEET TYPE`** remains 1-tap overridable across the full aircraft catalog for contract/AOG turns.
   - **`ETOPS DISABLED | ETOPS ENABLED` Master Toggle Consolidation:** Keep the Studio ETOPS master toggle strictly inside **`COMPANY PROFILE`** (`ETOPS DISABLED` [`mode = "none"`, default] | `ETOPS ENABLED` [`mode = "by_tail"`]). When **`ETOPS DISABLED`**, hide `FLEET -> ETOPS` and the `TAIL ROSTER | ETOPS` sub-tab bar, hide all downstream ETOPS columns, toggles, filters, chips, `ETOPS SIGNIFICANT` controls, list badges, `PREVIEW AS MECHANIC` ETOPS filters, and summary counts while preserving RAM ETOPS setup non-destructively and normalizing compiled `.zip` output (`ALL` scope, tail `etops: false`, `etopsTailCount: 0`) so mechanics never have `ETOPS ONLY` items silently hidden.

---

## 7. Self-Policing CI Gates, QA Protocols & Diagnostics

1. **Mandatory CI Gates:** Every PR and Build Queue runs TypeScript (`strict: true`, zero `any`), ESLint + `scripts/ci-guards.mjs` (700-line file cap with static catalog exemptions, import boundaries, banned `eval`/CDN/brand-casing/legal-symbol checks, **Zero Hardcoded Hex/RGB Colors in Component CSS**, and **Zero OS Emojis in App Chrome**), Vitest unit/security tests (including negative `400`/`403`/`429` Worker route tests), Playwright offline/UI tests across mobile portrait, mobile landscape, and iPad viewports (plus WebKit smoke when WebKit binaries are available), `npm audit`, and bundle-size checks.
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
- `[ ]` **IT, Security & iPad Safe:** Zero external CDNs/trackers/`eval`/secrets, zero component-CSS hardcoded hex/RGB or OS emojis, 3-theme WCAG AA contrast + Dark Cockpit + Set `#1` silhouettes + Blind-Reach polarity intact, local-only identity & optional carrier filters, `>= 44×44 px` touch targets, `>= 16px` touch inputs, fetch timeouts + `Content-Type` checks, hardware tracks + `torch` stopped cleanly.
- `[ ]` **Tests & Audit Green:** `npm run check` (+ multi-viewport `CI=1 npm run test:e2e` when UI/routing changes + `npm audit --omit=dev`) green, Adversarial Self-Audit complete, and atomic `staging` commits created.

### 8.B Standalone 7-Field Notebook Handoff Output
End every Build Queue response with a **SINGLE** standalone fenced `text` code block labeled **NOTEBOOK HANDOFF (COPY BACK TO DOWNLOCK HUD)** containing ONLY Fields `1`–`7` (`QUEUE / BRANCH / GIT STATUS`, `ITEMS & DEVIATIONS`, `FILES CHANGED`, `LIVING DOCS UPDATED`, `VERIFICATION & AUDIT`, `FOLLOW-UPS / HARDWARE CHECKS`, and `FIELD QA CHECKLIST (staging)`)—with **no duplicate QA checklist outside the block**.

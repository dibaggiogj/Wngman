# MX Wngman — Project File Index (v2.0.0)

> **Living Context Anchor:** Every repository file path and its single-line responsibility. Keep updated at the close of each milestone.
> **Import Direction Rule:** `src/app -> src/pages -> src/features -> src/entities -> src/shared` (zero sibling `features/*` imports; `worker/*` is 100% isolated from `src/*`).

---

## 1. Living Documentation (`docs/`), Workspace Anchors & Agent Rules (`.agents/rules/`)
- `GEMINI.md` — Lean `always_on` Google Antigravity workspace rule anchor syncing the Notebook ↔ Gemini AG workflow, doc pointers, and `.agents/rules/*.md`.
- `.agents/rules/worker-security.md` — Glob-scoped (`worker/**`) guardrails for single-origin CORS, Zod validation, fail-closed auth, rate limits, edge caching, and negative Vitest tests.
- `.agents/rules/ipad-ui-hardware.md` — Glob-scoped UI/CSS/media guardrails for `44×44 px` touch targets, `16px+` input zoom locks, dark/Samsung themes, `track.stop()`/`torch` teardown, and multi-viewport Playwright checks.
- `.agents/rules/release-audit.md` — Manual (`@release-audit`) Adversarial Self-Audit rubric and 6-field Notebook Handoff Block template.
- `docs/AI_RULES.md` — Canonical engineering, Two-Environment Notebook ↔ Gemini AG workflow, brand casing, corporate-IT, offline/OPFS, and CI gate rulebook.
- `docs/MASTER_SPEC.md` — Locked master UI, security, and backend specification across all 6 vertical slices.
- `docs/SYSTEM_MAP.md` — Active SPA pages, `/api/*` Worker routes, IndexedDB/OPFS schemas, and feature offline tiers.
- `docs/PROJECT_INDEX.md` — Complete file-by-file repository map and one-line module responsibilities.
- `docs/RUNBOOKS.md` — Operational playbooks for Cloudflare secrets, TOTP/PBKDF2 setup, Crew QR rotation, rollback, and cache reset.
- `docs/adr/001-offline-it-safe-architecture.md` — Architecture Decision Record covering single-origin routing, zero-CDN bundling, OPFS media, and 3FA Owner Admin.

---

## 2. Root Config, Build Scripts & CI/CD (`/`, `scripts/`, `.github/`)
- `.gitignore` — Ignores `node_modules/`, `dist/`, `public/vendor/`, `public/ocr/`, `.wrangler/`, local secret files, and test reports.
- `package.json` — Permissive local runtime dependencies (`fflate`, `jsqr`, `leaflet`, `pdfjs-dist`, `tesseract.js`, `@tesseract.js-data/eng`, `zod`) and build/check scripts.
- `tsconfig.json` — Strict ES2022 browser and Web Worker TypeScript configuration with `@app/*`..`@shared/*` aliases.
- `tsconfig.worker.json` — Isolated strict TypeScript configuration for Cloudflare Worker and SQLite Durable Objects.
- `tsconfig.node.json` — Strict Node TypeScript configuration for Vite, Vitest, and Playwright E2E specs.
- `vite.config.ts` — Single-origin ES2022 build config without sourcemaps, local vendor chunk splitting (including lazy `vendor-ocr`), and dev `/api` proxy.
- `vitest.config.ts` — JSDOM unit, optical QR round-trip, and negative Worker route test configuration.
- `playwright.config.ts` — iPad touch viewport (`834×1194`) and offline PWA E2E runner configuration.
- `eslint.config.mjs` — ESLint 9 flat config enforcing 700-line ceiling, zero `any`/`eval`, and vertical slice import boundaries.
- `wrangler.toml` — Cloudflare Worker (`wngman-api`) and SQLite Durable Objects config for `staging.wngman.app` and `wngman.app`.
- `index.html` — Single-origin CSP-clean PWA shell HTML with Left Rail dual clock, 3-letter station badge, Brand Bar, and 14 page mounts (including `#page-board-qr`).
- `scripts/ci-guards.mjs` — Static CI guard checking banned legacy spellings/CDNs/hostnames, sibling feature imports, and 700-line caps.
- `scripts/prepare-static-assets.mjs` — Pre-build copier staging `pdf.worker.min.mjs`, `/ocr/*` local WASM + compact `eng.traineddata.gz`, carried-over brand graphics, and `MX WM` placeholder icons.
- `scripts/build-sw.mjs` — Zero-CDN Workbox manifest Service Worker builder (`dist/sw.js`) excluding `/ocr/*` from cold-boot precache while serving `/ocr/*` via `wngman-ocr-v1` with captive-portal HTML shields and `SKIP_WAITING`.
- `scripts/check-bundle-budget.mjs` — Gzipped Core JS / Lazy JS / CSS / `vendor-ocr` bundle-size budget, SW precache & `/ocr/` exclusion check, and permissive dependency license verifier.
- `scripts/build-faa-registry.mjs` — FAA `ACFTREF.txt` + `MASTER.txt` normalizer producing `commercial-pack.json` (with Part 121/`TRUST` `reg` codes) and 2-char GA shards.
- `.github/workflows/ci-deploy.yml` — Automated PR/push verification gates and Cloudflare Pages + Worker staging/production deployments.
- `.github/workflows/faa-registry.yml` — Scheduled Sunday GitHub Action refreshing the FAA Commercial Jet Pack and GA shards on `staging`.

---

## 3. Public Static Assets (`public/`)
- `public/manifest.webmanifest` — Standalone PWA manifest with `MX Wngman` / `Wngman` titles and `#0b111a` dark theme tokens.
- `public/_headers` — Cloudflare Pages CSP (`script-src 'self' 'wasm-unsafe-eval'` isolated WASM pilot on `staging`), `Permissions-Policy`, `nosniff`, `DENY`, and `/ocr/*` cache-control rules.
- `public/ocr/*` — Staged same-origin `tesseract.js` Web Worker, SIMD/LSTM WASM cores, and compact `eng.traineddata.gz` cached on demand into `wngman-ocr-v1`.
- `public/logo-dark.jpg` — Winged header brand artwork for graveyard-shift dark mode.
- `public/logo-light.jpg` — Winged header brand artwork for daylight light mode.
- `public/b737-divider.png` — Horizontal aircraft silhouette section divider on Home and Aircraft Overview.
- `public/faa/commercial-pack.json` — Precached US commercial transport N-number registry pack (~9,000 tails) for offline nose/fleet lookup.
- `public/faa/shards/*.json` — 2-character US General Aviation N-number shards served via edge-cached `/api/faa-shard/:prefix`.

---

## 4. Shared Core, Storage & Styles (`src/shared/`)
- `src/shared/config/constants.ts` — App version, IndexedDB store names, limits, 3-letter/ICAO station & timezone maps, ATA chapters, and What's New entries.
- `src/shared/config/fleets.ts` — Commercial & GA OEM fleet groups, fleet-to-manufacturer resolvers, FAA/ICAO model normalizer, fleet engine cowl specs, and 737 E/E door defaults.
- `src/shared/config/carriers.ts` — Generic A–Z US Part 121 passenger/cargo/regional carrier catalog and local-only `carrierFilter` sanitizers.
- `src/shared/lib/format.ts` — Station 3-letter/ICAO converters, tail/nose parser, dual UTC/station 24h clock & byte-size formatters, SHA-256 helper, and OS/PWA detector.
- `src/shared/lib/diagnostics.ts` — Sanitized non-PII diagnostics ring buffer and `COPY DIAGNOSTICS` report generator.
- `src/shared/lib/http.ts` — Single-origin HTTP client enforcing 8-second `AbortController` timeouts, captive-portal HTML rejection, and Crew/Admin headers.
- `src/shared/lib/events.ts` — Typed cross-slice event bus (`navigate`, `profile_changed`, `aircraft_changed`, `weather_changed`, `library_changed`, `ocr_cache_changed`, etc.).
- `src/shared/lib/torch.ts` — Reusable `MediaStreamTrack` `torch` capability probe and amber `FLASHLIGHT` toggle button controller.
- `src/shared/storage/idb.ts` — Typed `wngman_db_v2` IndexedDB engine managing all 11 local object stores.
- `src/shared/storage/opfs.worker.ts` — Dedicated Web Worker executing OPFS binary reads/writes/deletes under `/wngman/` via Safari sync access handles.
- `src/shared/storage/opfs.ts` — Main-thread OPFS worker client with path-traversal protection and IndexedDB `ArrayBuffer` fallback.
- `src/shared/ui/toast-modal.ts` — Toast notifier and stackable back-button-aware modals (including flashing red `⚠` cowl/door closeout banners).
- `src/shared/styles/tokens.css` — Dark and Samsung-locked light theme tokens, `44×44 px` touch-safe inputs/buttons, modals, and toasts.
- `src/shared/styles/shell.css` — App shell, Left Rail dual clock/station badge/A/C safety dots, Brand Bar, SW update banner, and What's New styles.
- `src/shared/styles/workspace.css` — Home nose-match list, Notepad/Photos strip, `100dvh` camera, Overview grid, 1-tap Cowls/Doors, enlarged `C/B`/`LOTO` headings, and OEM task-card `C/B` table styles.
- `src/shared/styles/library-weather.css` — Library, 3-step Task Builder, canvas PDF/image/QR viewers, and Weather metrics/forecast/NEXRAD radar styles.
- `src/shared/styles/comms-profile-admin.css` — Crew Lobbies, SFU Comms, CSP-clean OLED Pocket Lock, Profile OEM/wallet scanner, Feedback, and Admin styles.
- `src/shared/styles/smart-workflows.css` — Home assignment scanner, `#board-qr` Assignment QR Generator, `@media print` QR sheets, Paste-to-LOTO format switcher, and `LOTO FORMATS` tab styles.
- `src/shared/styles/smart-ocr.css` — Dedicated stylesheet for `100dvh` Smart Camera mode dropdowns, `DOWNLOAD OFFLINE OCR ENGINE` pre-cache bar, and `LEARN NEW FORMAT` tap-to-tag bounding boxes & role pills.
- `src/shared/test/setup.ts` — Vitest browser setup (`fake-indexeddb/auto`, `matchMedia`, and Blob URL stubs).
- `src/shared/shared.test.ts` — Unit & security tests for normalizers, captive-portal HTTP shields, OPFS path guards, and diagnostics sanitization.

---

## 5. Domain Entity Stores (`src/entities/`)
- `src/entities/profile/store.ts` — 4-item Profile unlock gate, optional local `carrierFilter`, UI preferences, Run/Taxi OPFS wallet cards, 15-cap favorite lobbies, and 30-day work history.
- `src/entities/known-tails/store.ts` — Persistent local `known_tails` ETOPS/fleet memory plus 3-tier carrier-filtered offline FAA Commercial Pack and GA shard search.
- `src/entities/loto-config/oem-formats.ts` — Carrier-agnostic built-in OEM `C/B` format catalog, `LotoFormatProfile` schema (including `action`/`skip` roles & spatial column bands), and coordinate/OCR line formatters.
- `src/entities/loto-config/home-formats.ts` — `HomeBoardFormatProfile` schema, sanitizer, and spatial/generic OCR assignment board parser.
- `src/entities/loto-config/store.ts` — Mechanic-configurable `C/B` & `LOTO` action types, `displayComponentId` toggle, custom fields, custom `LotoFormatProfile`, `HomeBoardFormatProfile`, per-OEM active format map, and Cowl/Door card definitions.
- `src/entities/home-workspace/store.ts` — Home shift checklist notes and local OPFS photo binaries.
- `src/entities/aircraft/model.ts` — Pure Aircraft state transitions, coupled `FAN` vs `FAN / CORE` cowl rules, 3-state button calculators, and crew snapshot merger.
- `src/entities/aircraft/store-helpers.ts` — Pure Aircraft record builders, flight merger, LOTO item factory, and Task apply/undo state helpers.
- `src/entities/aircraft/store.ts` — Up to 6 open A/C tabs, `RON`-safe flight refresh, LOTO, Cowls/Doors, Task apply/undo, OPFS tail photos, and closeout gate.
- `src/entities/tasks/store.ts` — Personal Task Builder template store (`LOTO | COWLS / DOORS | NOTE` steps, ATA sorting, and fleet filtering).
- `src/entities/docs/store.ts` — Local OPFS + IndexedDB PDF/image/card Library store with SHA-256 deduplication and fleet-only Quick Ref filtering.
- `src/entities/weather/store.ts` — IndexedDB station METAR, alerts, coordinates, and 12-hour forecast cache with `°F`/`°C` and `MPH`/`KT` formatters.
- `src/entities/entities.test.ts` — Domain tests verifying Profile gate, `known_tails` ETOPS survival across closeouts, coupled cowls, Task undo, and Quick Ref rules.

---

## 6. Feature Controllers (`src/features/`)
- `src/features/voice-dictation/dictionary.ts` — Offline aviation MX phonetic/acronym normalizer and Smart LOTO panel/type extractor.
- `src/features/voice-dictation/hold-to-dictate.ts` — Hold-to-speak Web Speech controller with Android duplicate-chunk deduplication and iPadOS touch capture.
- `src/features/camera-media/camera-modal.ts` — `100dvh` rear camera with thumb-edge shutter, `1.586:1` Run/Taxi wallet-card cropper, WebP compression, and `track.stop()`.
- `src/features/camera-media/photo-viewer.ts` — Local Photo Viewer modal (`SAVE`, `SHARE`, `FULL SCREEN`, `DELETE`) and memory-safe thumbnail strip renderer.
- `src/features/qr-sync/base45.ts` — Pure-TypeScript RFC 9285 Base45 codec and ISO/IEC 18004 QR Alphanumeric character set helpers.
- `src/features/qr-sync/qr-encoder.ts` — Pure-TypeScript ISO/IEC 18004 QR Code matrix generator (Versions 1–26, ECC Level L, Alphanumeric & Byte modes) and canvas renderer.
- `src/features/qr-sync/qr-payloads.ts` — Deflate-compressed URL-safe Base64 codecs for `WNGTASK2:`, `WNGDOC2:`, `WNGLOTO2:`, `WNGFMT1:` (both `LOTO` and `HOME` learned formats), and `WNGCREW2:`.
- `src/features/qr-sync/assignment-qr.ts` — Base45+deflate codecs for `WNGASSN1:` (with auto V25 chunking/merge) & `WNGTAIL1:`, TSV/CSV board parser, and mechanic name matcher.
- `src/features/qr-sync/qr-modals.ts` — Offline QR share modal (`SAVE QR PNG` + JSON AirDrop fallback, including `WNGFMT1:` `LOTO`/`HOME` format sharing) and `1024px` `BarcodeDetector` + bundled `jsQR` + photo scanner.
- `src/features/qr-sync/qr-sync.test.ts` — Automated optical QR round-trip CI gate (V1–26 Alphanumeric & Byte modes, `WNGASSN1:`/`WNGTAIL1:`, `WNGFMT1:` `LOTO` & `HOME`, and bundled `jsQR` decoding).
- `src/features/loto-paste/loto-paste-cb.ts` — OEM & custom `LotoFormatProfile` `C/B` row/header matchers (including learned `SKIP` and `SWITCH / PIN / TAG` columns).
- `src/features/loto-paste/loto-paste-parser.ts` — Manufacturer-aware offline AMM & task card parser for `C/B` tables, structured grid coordinates, `(C00276)`/`FIN` IDs, pins/switches/tags, and coupled cowls.
- `src/features/loto-paste/paste-loto-modal.ts` — 3-tap iPadOS-friendly `PASTE LOTO` preview modal with `FORMAT: AUTO (...)` in-modal OCR/text re-parse switcher, `⚙ FORMATS` shortcut, duplicate detection, and amber restore warnings.
- `src/features/loto-paste/loto-paste.test.ts` — Unit tests for stacked CB panels, wrapped breaker names, `componentId` extraction, `SKIP`/`SWITCH / PIN / TAG` columns, `WARNING` stripping, and coupled cowls.
- `src/features/smart-ocr/ocr-cache.ts` — Dedicated `wngman-ocr-v1` Cache Storage manager, WASM policy precheck, and 1-tap `DOWNLOAD OFFLINE OCR ENGINE` Wi-Fi pre-cache widget.
- `src/features/smart-ocr/ocr-preprocess.ts` — Volatile-RAM image decoder, highlight-resilient luminance/contrast normalizer, and zero-retention canvas disposer.
- `src/features/smart-ocr/ocr-engine.ts` — Lazy same-origin `/ocr/*` `tesseract.js` wrapper (`cacheMethod: "none"`, `workerBlobURL: false`, 10s timeout, and MDM/WASM fallback).
- `src/features/smart-ocr/format-learner-logic.ts` — Auto-header/mechanic guesser, column band mapper, 2–3 row Live Test Preview builder, and compact `HOME`/`LOTO` blueprint serializer.
- `src/features/smart-ocr/learn-format-modal.ts` — Lazy `LEARN NEW FORMAT` tap-to-tag overlay modal (`HOME` & `LOTO` scopes, RAM-only sample handling, manufacturer checkboxes, and default-checked active toggle).
- `src/features/smart-ocr/smart-camera-modal.ts` — `100dvh` Smart Camera viewfinder with top-center mode dropdown, `FLASHLIGHT` torch, `FROM PHOTO / SCREENSHOT`, and `track.stop()` teardown.
- `src/features/smart-ocr/smart-ocr.test.ts` — Unit & security tests for highlight preprocessing, MDM/WASM block fallback, `HOME`/`LOTO` format learning, and zero-photo-retention assertions.
- `src/features/doc-viewer/viewer-modal.ts` — Self-hosted `pdfjs-dist` multi-page `<canvas>` PDF viewer, zoomable image viewer, and Quick Ref card viewer.
- `src/features/backup-io/backup-io.ts` — Offline `fflate` `.zip` Library export/import and `.json` Workspace backup/restore (including `known_tails`, custom `LOTO` formats, and `homeBoardFormats`).
- `src/features/backup-io/backup-io.test.ts` — Unit tests verifying `.json` Workspace and `.zip` Library round-trip preservation of custom `LOTO` and `HOME` board formats.
- `src/features/weather-radar/radar-controller.ts` — Interactive Leaflet NEXRAD loop (`RE-CENTER`, `PAUSE`/`PLAY`, `maxNativeZoom: 12`, gesture-paused tile loading).
- `src/features/crew-comms/sfu-audio-helpers.ts` — Opus SDP hardening, ramp mic capture, TURN fetcher, Wake Lock, and keep-alive audio helpers.
- `src/features/crew-comms/sfu-voice.ts` — Cloudflare Realtime SFU + TURN WebRTC voice engine with Opus FEC/DTX hardening, ramp mic constraints, and 250ms PTT ducking.
- `src/features/crew-comms/pocket-lock.ts` — CSP-clean `#000000` OLED Pocket Lock overlay with tactile PTT zone and horizontal slide-to-unlock.
- `src/features/crew-comms/ac-watch-socket.ts` — Passive active-aircraft WebSocket watcher and live crew count tracker.
- `src/features/crew-comms/ac-sync.ts` — 400ms debounced live aircraft crew sync, passive active-tab WebSocket watcher, and silent remote closeout cleanup.
- `src/features/crew-comms/comms-hub.ts` — StationHub status poller, unread tracker, and Crew Invite code redeemer.
- `src/features/crew-comms/comms-client.ts` — Station-isolated Crew Lobbies status poller, `FIND LOBBY` creator, Crew Invite unlock, and active WebSocket room client.
- `src/features/device-guides/guide-modals.ts` — Split Screen, iPad Voice Isolation, Privacy, and What's New modals.
- `src/features/device-guides/device-guides.ts` — Modal-first PWA install flow, Split Screen & Voice Isolation guides, polite Mic/Camera precheck, Privacy modal, and What's New.

---

## 7. SPA Pages & App Shell (`src/pages/`, `src/app/`)
- `src/pages/shared/notepad-widget.ts` — Reusable `NOTEPAD / PHOTOS` checklist and untouched `STANDARD` OPFS camera strip card for Home and Aircraft Overview.
- `src/pages/shared/loto-smart-scan.ts` — Page-layer coordinator connecting `LOTO SMART CAMERA` (`SCAN LOTO`), offline `/ocr/`, `LEARN NEW FORMAT`, and `PASTE LOTO`.
- `src/pages/home/assignment-confirm-modal.ts` — Multi-Aircraft Confirm Sheet with in-modal OCR format switcher, mechanic auto-matching, nose resolution, 6-tab cap guard, and Crew-Synced note deduplication.
- `src/pages/home/home-smart-scanner.ts` — Page-layer coordinator connecting `HOME SMART CAMERA` (`AUTO` / `QR ONLY` / learned `HOME` formats / `+ LEARN NEW FORMAT`), live QR merge, and `ASSIGNMENT CONFIRM SHEET`.
- `src/pages/home/home-page.ts` — Home page tail/3–4 digit 3-tier FAA nose launcher, `HOME SMART CAMERA` `SCAN` trigger, `b737-divider.png`, and shift Notepad/Photos.
- `src/pages/aircraft/overview-page.ts` — Aircraft Overview (`ETOPS` toggle, `SET FLEET ▾`, flight grid, 5-button safety grid, Notepad/Photos, and Close Out gate).
- `src/pages/aircraft/loto-cb-table.ts` — Fleet/OEM-adaptive task-card `C/B` table renderer (`panel_grouped` & `inline_table`, native `NUMBER`/`FIN`/`ID` column gating, instant `✕` delete, and `OPEN`/`VERIFIED` toggle).
- `src/pages/aircraft/loto-format-editor-modal.ts` — Sub-modals for creating, duplicating, editing, renaming, and previewing custom multi-manufacturer `C/B` display formats.
- `src/pages/aircraft/home-formats-section.ts` — Compact `HOME BOARD FORMATS` manager card (`+ LEARN HOME FORMAT`, `RENAME`, `WNGFMT1:` `QR SHARE`, and `DELETE`) inside `LOTO FORMATS`.
- `src/pages/aircraft/loto-formats-tab.ts` — `LOTO CONFIG -> LOTO FORMATS` tab with `DOWNLOAD OFFLINE OCR ENGINE`, `SCAN LOTO`, `+ LEARN NEW FORMAT`, per-manufacturer active formats, custom `LOTO` formats, and `HOME BOARD FORMATS`.
- `src/pages/aircraft/loto-config-modal.ts` — Mechanic-accessible three-tab `LOTO CONFIG` modal (`LOTO ITEMS`, `COWLS / DOORS`, and `LOTO FORMATS` + `WNGLOTO2:`/`WNGFMT1:` QR sync).
- `src/pages/aircraft/cowls-page.ts` — Fleet-adaptive 1-tap `COWLS / DOORS` page with coupled engine lockouts, `✕` reset, and Verify All Latched.
- `src/pages/aircraft/loto-page.ts` — `LOTO STATUS` page with OEM task-card `C/B` display, enlarged `C/B`/`LOTO` sections, 3-tap `PASTE LOTO` (no `SCAN LOTO` clutter), Smart MX voice capture, and Verify All Restored.
- `src/pages/aircraft/tasks-quickref-pages.ts` — `TASKS` template loader (with `↩ UNDO` snapshot) and strictly fleet-matched `QUICK REF` document browser.
- `src/pages/library/doc-editor-modal.ts` — Local PDF/Image/Quick Ref Card editor modal and shared fleet/ATA selectors.
- `src/pages/library/doc-task-modals.ts` — Local PDF/Image/Card editor modal and 3-step (`LOTO | COWLS / DOORS | NOTE`) Personal Task Builder modal with `SCAN LOTO` and `PASTE LOTO`.
- `src/pages/library/library-rows.ts` — Library Document and Task Builder row builders, ATA grouper, and QR help modal.
- `src/pages/library/library-page.ts` — `LIBRARY` page with 1-tap `.zip` Export/Import, `ASSIGNMENT QR` launcher, QR scanner/help, Documents ATA tree, and Task Builder manager.
- `src/pages/board-qr/board-qr-helpers.ts` — Labeled QR PNG exporter, WebKit-safe `ClipboardItem` PNG copier, and CSP-clean `@media print` QR sheet renderer.
- `src/pages/board-qr/board-qr-page.ts` — Zero-trace RAM-only `ASSIGNMENT QR GENERATOR` (`#board-qr`) supporting `FULL BOARD (LINE RON)` and `PER-TAIL CARDS (HANGAR RON)`.
- `src/pages/weather/weather-page.ts` — `WEATHER` page with `°F`/`°C` & `MPH`/`KT` toggles, `LAST UPDATED - HH:MM` badge, 12h strip, and NEXRAD radar.
- `src/pages/comms/lobbies-page.ts` — Station-scoped `CREW LOBBIES` page with Crew QR share/scan, Voice Isolation guide, `FIND LOBBY`, and `★` Favorites.
- `src/pages/comms/comms-page.ts` — `CREW COMMS` room view with SFU voice controls, pointer-captured PTT, Pocket Lock, tap-to-mute roster, and 10h chat.
- `src/pages/profile/profile-sections.ts` — Profile cards for `MY FLEETS` OEM accordions + collapsible `CARRIER FILTER (OPTIONAL)`, `RUN / TAXI` wallet scanner, Permissions, and Work History.
- `src/pages/profile/profile-page.ts` — `PROFILE` page with 4-item unlock banner (`LEAD BOARD → QR TOOL`), identity/station inputs, display/scale controls, `DOWNLOAD OFFLINE OCR ENGINE` pre-cache control, `.json` backup, and 5-tap Admin trigger.
- `src/pages/feedback/feedback-page.ts` — 3-tab `FEEDBACK & SUPPORT` page (`FEEDBACK` 5-star ratings, `REPORT BUG` severity + sanitized diagnostics, `FEATURE REQUEST`).
- `src/pages/admin/admin-auth.ts` — Tab-scoped `sessionStorage` Owner Admin token manager and 3FA (`Email` + `Password` + `6-digit TOTP`) unlock modal.
- `src/pages/admin/admin-tabs.ts` — Owner Admin sub-tabs for Flight API Quota/Settings, Costs & Reimbursement Ledger, and 1-tap Crew QR Rotation.
- `src/pages/admin/admin-page.ts` — 3FA-gated `OWNER ADMIN PANEL` shell and Feedback Inbox manager.
- `src/app/router-shell.ts` — SPA router (`#board-qr` pre-unlock bypass), Left Rail dual UTC/station clock & 3-letter station badge, A/C safety/unread dots, and PWA Back-button exit lock.
- `src/app/main.ts` — PWA entrypoint bootstrapping offline stores, mounting core pages, lazy-loading secondary routes/modals (precached via Workbox SW), and wiring polite Service Worker updates.

---

## 8. Cloudflare Worker, Durable Objects & E2E (`worker/`, `e2e/`)
- `worker/types.ts` — Worker bindings, encrypted secret interfaces, `wngman.app` CORS/Origin guards, and 3-to-4 letter ICAO station helpers.
- `worker/auth.ts` — Web Crypto HMAC-SHA256 Crew/Admin tokens, salted PBKDF2-SHA256 password verification, RFC 6238 TOTP, and edge rate limiter.
- `worker/do-admin.ts` — SQLite `GlobalAdminDO` storing Feedback Inbox, AeroDataBox 4,800-unit monthly circuit breaker, Costs Ledger, and Crew QR version.
- `worker/do-station-hub.ts` — SQLite `StationHubDO` (`hub:<ICAO>`) managing 50-cap custom station lobbies, 30-day idle prune, and zero-fanout room status.
- `worker/do-crew-room.ts` — SQLite `CrewRoomDO` with WebSocket Hibernation, 10h chat auto-wipe, voice/Hot Mic roster, and shared aircraft state sync.
- `worker/routes-flight.ts` — `/api/flight` proxy with 15m airport FIDS board, 5m tail cache, `1100ms` pacing, monthly unit cap check, and FlightAware fallback.
- `worker/routes-weather-tiles.ts` — `/api/weather`, `/api/tiles/base/*`, `/api/tiles/nexrad/*`, `/api/faa-shard/:prefix` edge proxies, and Monday NWS cron.
- `worker/routes-comms.ts` — Crew-gated `/api/crew/unlock`, `/api/room/status`, `/api/lobbies/create`, `/api/room/ws`, `/api/aircraft/*`, and `/api/voice/*` SFU/TURN routes.
- `worker/routes-admin-feedback.ts` — Sanitized `/api/feedback` ingestion and 3FA-gated `/api/admin/*` endpoints.
- `worker/index.ts` — Cloudflare Worker entrypoint enforcing Origin checks, `64 KB` body caps, `/api/*` routing, cron dispatch, and DO exports.
- `worker/worker.test.ts` — Vitest negative security (`400`/`401`/`403`/`413`/`429`), 3FA Owner Admin, cross-station spoofing block, and Crew QR rotation tests.
- `e2e/offline-pwa.spec.ts` — Playwright iPad touch & Airplane Mode E2E suite verifying single-origin CSP, `44×44 px` touch targets, Cowls/Doors closeout gate, and ETOPS recall.
- `e2e/smart-ocr-pilot.spec.ts` — Multi-viewport (`390×844`, `844×390`, `834×1194`) Playwright E2E suite verifying zero-CDN `/ocr/` Airplane Mode execution, `wngman-ocr-v1` Wi-Fi pre-cache, `HOME` & `LOTO` Smart Camera modes, `LEARN NEW FORMAT` zero photo retention, and WASM block fallback.

# DownLock HUD — Project File Index (v2.0.0)

> **Living Context Anchor:** Every repository file path and its single-line responsibility. Keep updated at the close of each milestone.
> **Import Direction Rule:** `src/app -> src/pages -> src/features -> src/entities -> src/shared` (zero sibling `features/*` imports; `worker/*` is 100% isolated from `src/*`).

---

## 1. Living Documentation (`docs/`), Workspace Anchors & Agent Rules (`.agents/rules/`)
- `GEMINI.md` — Lean `always_on` Google Antigravity workspace rule anchor syncing the Notebook ↔ Gemini AG workflow, doc pointers, and `.agents/rules/*.md`.
- `.agents/rules/worker-security.md` — Glob-scoped (`worker/**`) guardrails for single-origin CORS, Zod validation, fail-closed auth, rate limits, edge caching, and negative Vitest tests.
- `.agents/rules/ipad-ui-hardware.md` — Glob-scoped UI/CSS/media guardrails for `44×44 px` touch targets, `16px+` input zoom locks, dark/Samsung themes, `track.stop()`/`torch` teardown, and multi-viewport Playwright checks.
- `.agents/rules/release-audit.md` — Manual (`@release-audit`) Adversarial Self-Audit rubric and 7-field Notebook Handoff Block template.
- `docs/AI_RULES.md` — Canonical engineering, Two-Environment Notebook ↔ Gemini AG workflow, brand casing, corporate-IT, offline/OPFS, and CI gate rulebook.
- `docs/MASTER_SPEC.md` — Locked master UI, security, and backend specification across all 6 vertical slices.
- `docs/SYSTEM_MAP.md` — Active SPA pages, `/api/*` Worker routes, IndexedDB/OPFS schemas, and feature offline tiers.
- `docs/PROJECT_INDEX.md` — Complete file-by-file repository map and one-line module responsibilities.
- `docs/RUNBOOKS.md` — Operational playbooks for Cloudflare secrets, TOTP/PBKDF2 setup, Crew QR rotation, rollback, and cache reset.
- `docs/adr/001-offline-it-safe-architecture.md` — Architecture Decision Record covering single-origin routing, zero-CDN bundling, OPFS media, and 3FA Owner Admin.

---

## 2. Root Config, Build Scripts & CI/CD (`/`, `scripts/`, `.github/`)
- `.gitignore` — Ignores `node_modules/`, `dist/`, `public/vendor/`, `.wrangler/`, local secret files, and test reports.
- `package.json` — Permissive local runtime dependencies (`fflate`, `jsqr`, `leaflet`, `pdfjs-dist`, `zod`) and build/check scripts.
- `tsconfig.json` — Strict ES2022 browser and Web Worker TypeScript configuration with `@app/*`..`@shared/*` aliases.
- `tsconfig.worker.json` — Isolated strict TypeScript configuration for Cloudflare Worker and SQLite Durable Objects.
- `tsconfig.node.json` — Strict Node TypeScript configuration for Vite, Vitest, and Playwright E2E specs.
- `vite.config.ts` — Single-origin ES2022 build config without sourcemaps, local vendor chunk splitting, and dev `/api` proxy.
- `vitest.config.ts` — JSDOM unit, optical QR round-trip, and negative Worker route test configuration.
- `playwright.config.ts` — iPad touch viewport (`834×1194`) and offline PWA E2E runner configuration.
- `eslint.config.mjs` — ESLint 9 flat config enforcing 700-line ceiling, zero `any`/`eval`, and vertical slice import boundaries.
- `wrangler.toml` — Cloudflare Worker (`wngman-api` / `wngman-api-staging` DO-bound services) and SQLite Durable Objects config for `staging.downlockhud.app` / `downlockhud.app` (plus transition `staging.wngman.app` / `wngman.app`).
- `index.html` — Single-origin CSP-clean `DownLock HUD` PWA shell HTML with external `/theme-init.js` pre-paint theme hook, Left Rail `MM/DD` UTC date + dual clock, 3-letter station badge, Brand Bar, and 13 page mounts.
- `scripts/ci-guards.mjs` — Static CI guard checking `DownLock` / `DownLock HUD` brand casing, banned legacy spellings/legal symbols/CDNs/hostnames/CSP relaxations, sibling feature imports, and 700-line caps (with static-catalog exemptions mirroring ESLint).
- `scripts/prepare-static-assets.mjs` — Pre-build copier staging `pdf.worker.min.mjs` (failing hard if missing), removing dead duplicate `public/vendor/leaflet.css`, and staging carried-over brand graphics + monochrome `DL` placeholder icons.
- `scripts/build-sw.mjs` — Zero-CDN Workbox manifest Service Worker builder (`dist/sw.js`) with bounded-batch timed precache fetches, captive-portal HTML shields, and `SKIP_WAITING`.
- `scripts/check-bundle-budget.mjs` — Real cold-boot Core JS (`< 120.0 KB gz`, `0` `vendor-*` boot preloads) / Lazy JS (`<= 125.0 KB gz`) / CSS bundle-size budget, required SW precache asset verifier, and permissive dependency license check.
- `scripts/build-faa-registry.mjs` — FAA `ACFTREF.txt` + `MASTER.txt` normalizer producing `commercial-pack.json` (with Part 121/`TRUST` `reg` codes) and 2-char GA shards.
- `.github/workflows/ci-deploy.yml` — Automated PR/push verification gates and Cloudflare Pages + Worker staging/production deployments.
- `.github/workflows/faa-registry.yml` — Scheduled Sunday GitHub Action refreshing the FAA Commercial Jet Pack and GA shards on `staging`.

---

## 3. Public Static Assets (`public/`)
- `public/manifest.webmanifest` — Standalone PWA manifest with `DownLock HUD` / `DownLock` titles, monochrome `DL` icons, and `#0b111a` dark theme tokens.
- `public/_headers` — Cloudflare Pages strict CSP (`script-src 'self'`, dual-origin `wss://downlockhud.app` + transition `wss://wngman.app`), `Permissions-Policy`, `nosniff`, `DENY`, and asset cache-control rules.
- `public/theme-init.js` — Workbox-precached pre-paint theme script (`dark` | `light` | `red`) preventing white/wrong-theme boot flash under strict `script-src 'self'` CSP.
- `public/logo-dark.jpg` — Winged header brand artwork for graveyard-shift dark mode.
- `public/logo-light.jpg` — Winged header brand artwork for daylight light mode.
- `public/b737-divider.png` — Horizontal aircraft silhouette section divider on Home and Aircraft Overview.
- `public/faa/commercial-pack.json` — Precached US commercial transport N-number registry pack (~9,000 tails) for offline nose/fleet lookup.
- `public/faa/shards/*.json` — 2-character US General Aviation N-number shards served via edge-cached `/api/faa-shard/:prefix`.

---

## 4. Shared Core, Storage & Styles (`src/shared/`)
- `src/shared/config/constants.ts` — App version, IndexedDB store names, global `HOLD_CONFIRM_MS = 700` & `UNDO_TOAST_MS = 5000`, limits (including `MAX_AIRCRAFT_TIMERS = 5`), 3-letter/ICAO station & timezone maps, ATA chapters, and What's New entries.
- `src/shared/config/fleets.ts` — Commercial & GA OEM fleet groups, fleet-to-manufacturer resolvers, FAA/ICAO model normalizer, fleet engine cowl specs, and empty default door list.
- `src/shared/config/carriers.ts` — Generic A–Z US Part 121 passenger/cargo/regional carrier catalog and local-only `carrierFilter` sanitizers.
- `src/shared/lib/format.ts` — Station 3-letter/ICAO converters, tail/nose parser, `MM/DD` UTC date + dual UTC/station 24h clock & byte-size formatters, SHA-256 helper, and OS/PWA detector.
- `src/shared/lib/diagnostics.ts` — Sanitized non-PII diagnostics ring buffer and `COPY DIAGNOSTICS` report generator.
- `src/shared/lib/http.ts` — Single-origin HTTP client enforcing 8-second `AbortController` timeouts, captive-portal HTML rejection, and Crew/Admin headers.
- `src/shared/lib/events.ts` — Typed cross-slice event bus (`navigate`, `profile_changed`, `aircraft_changed`, `weather_changed`, `library_changed`, `storage_health_changed`, `storage_reset_pre_teardown`, `sterile_cockpit_changed`, `idb_version_change`, `open_crew_access_handoff`, etc.).
- `src/shared/lib/lazy-chunk.ts` — Shared `loadLazyChunk()` dynamic import wrapper and `vite:preloadError` listener surfacing `#sw-update-banner` and `swRegistration.update()` on stale post-deploy chunks.
- `src/shared/lib/media-file.ts` — Magic-byte `%PDF-`/PNG/JPEG/WEBP media sniffer, extension-preserving `64`-char filename truncator, Safari WebP capability probe, and zeroed offscreen `<canvas>` encoder.
- `src/shared/lib/tab-sync.ts` — Per-tab `TAB_CLIENT_ID`, `BroadcastChannel("wngman_tab_sync_v1")` + `visibilitychange` store rehydrator, and Split-View outgoing aircraft op echo tracker.
- `src/shared/lib/torch.ts` — Generation-guarded `MediaStreamTrack` `torch` capability probe, amber `FLASHLIGHT` toggle controller, and settle-off reset helper.
- `src/shared/storage/idb.ts` — Typed `wngman_db_v2` IndexedDB engine with WebKit `onclose`/`InvalidStateError` auto-reconnect, `onversionchange` notification, `IDBKeyRange` prefix delete, and atomic multi-store `readwrite` transactions.
- `src/shared/storage/opfs.worker.ts` — Per-path serialized Web Worker executing atomic temp-file swap OPFS binary reads/writes/deletes under `/wngman/` with `QuotaExceededError` preservation.
- `src/shared/storage/opfs.ts` — Main-thread OPFS worker client with cold-boot ping retry, zero-double-slice transfers, stale counterpart cleanup, and non-double-writing `QuotaExceededError` propagation.
- `src/shared/ui/file-share.ts` — Cancel-safe local file picker, `>= 30s` TTL Blob downloader, `showSaveFilePicker` helper, and iOS/iPadOS synchronous 2nd-tap `SHARE NOW` modal returning `{ outcome: "shared" | "downloaded" | "cancelled" }`.
- `src/shared/ui/toast-modal.ts` — Bottom-center safe-area toast notifier and object-identity-tracked stackable modals (preventing duplicate-ID deadlocks & infinite `closeAllModals` loops, emitting `sterile_cockpit_changed`).
- `src/shared/ui/undo-toast.ts` — Global 5-second `↩ UNDO` toast (`UNDO_TOAST_MS = 5000`) positioned bottom-center strictly right of `LEFT RAIL` above modals (`2`-line countdown + ellipsis title, `3px` shrinking bar, `1`-tap `↩ UNDO`, single-level queue, and Flush-on-Proceed).
- `src/shared/ui/two-display-text.ts` — Pure-DOM Two-Display typography helpers (`setTwoDisplayHeading`, `setNonDanglingText`, `appendAtomicCommaList`) eliminating mobile-portrait dangling connectors and split modal items.
- `src/shared/ui/icons.ts` — Standardized `.rail-svg`-matched inline SVG icon helper (`arrowLeft`, `mic`, `speakerOn`, `speakerMuted`, `pen`, `undo`, `stopwatch`, `qrFinder`, `plus`, `refresh`, `torch`, `share`, `save`, `fullscreen`, `star`, `play`, `pause`, `recenter`, `flag`, `folder`, `moreHorizontal`, `arrowToTop`, `search`, `toolBag`, `gear`, and 9 aviation tool icons) and `44×44 px` inline input `✕` clear wrapper.
- `src/shared/ui/hold-action.ts` — Reusable press-and-hold confirmation helper (`bindHoldAction`, `HOLD_CONFIRM_MS = 700`, `12px` drag/brush-cancel guard, live fill progress, and pointer/visibility teardown).
- `src/shared/ui/hold-action.test.ts` — Unit tests for `bindHoldAction()` (`< 700ms` short-tap cue, `> 12px` drag cancel, `pointercancel`/`visibilitychange` teardown, and steady `700ms` confirmation).
- `src/shared/ui/responsive-placeholder.ts` — Mobile-safe compact input placeholder observer keeping touch inputs readable on narrow viewports.
- `src/shared/styles/tokens.css` — Dark, Samsung-locked light, and `#000000` OLED Night Flight-Deck Red theme tokens, 3-tier corner radii, tactile `:active` & reduced-motion rules, `44×44 px` controls/clear buttons, modals, and bottom-center toasts.
- `src/shared/styles/shell.css` — App shell, Left Rail `tabular-nums` `MM/DD` UTC date + dual clock, `3px` amber active edge bar, contextual `SYNC` button/dot, preview-host banner, Brand Bar, and What's New styles.
- `src/shared/styles/workspace.css` — Home unified nose/tail launcher, headerless A/C sub-page `← [TAIL]` bars, Two-Display `AIRCRAFT OVERVIEW` Primary/Flags Identity Bar + `AIRCRAFT STATUS MODAL` controls, Notepad/Photos strip, `100dvh` camera, Overview grid, Cowls/Doors, and OEM `C/B` table styles.
- `src/shared/styles/library-weather.css` — Library collapsible `.zip` backup bar, compact sticky `DOCUMENTS` search/breadcrumb bar, 2-level folder tiles, decluttered 2-line rows, 4-tab `LIBRARY GUIDE`, Personal Tasks, canvas PDF/image/QR viewers, and 5-card Weather/NEXRAD styles.
- `src/shared/styles/comms-profile-admin.css` — Crew Lobbies, headerless SFU Crew Comms (`← [TAIL / LOBBY]` + `LEAVE ROOM` + `LIVE` pill), roster, 10h chat, and OLED Pocket Lock styles.
- `src/shared/styles/profile-admin.css` — Profile 2-line portrait gate banner, collapsible padlock cards, OEM/`OTHER COMMERCIAL`/`CARRIER FILTER` rows, inline `RUN / TAXI` status/flag, Feedback, and Owner Admin styles.
- `src/shared/styles/smart-workflows.css` — Collapsible 2-tab `SHIFT BOARD` (`LIVE BOARD` `LINE`/`HGR` rows, status flags, `STATUS DETAIL MODAL`, & `BOARD PHOTO` multi-photo preview window) and 3-tier carrier nose filter styles.
- `src/shared/styles/toolkit.css` — `LIBRARY` 3-tab `TOOL BOX` & `CONFIG` controls, `AIRCRAFT OVERVIEW` fixed `TOOL BAR` & 3-column `TOOL BAG` grid, and 4-part self-explanatory tool modal styles.
- `src/shared/test/setup.ts` — Vitest browser setup (`fake-indexeddb/auto`, `matchMedia`, and Blob URL stubs).
- `src/shared/shared.test.ts` — Unit & security tests for strict `script-src 'self'` CSP, normalizers, captive-portal HTTP shields, OPFS path guards, Split-View echo tracking, and diagnostics sanitization.
- `src/shared/q20-resilience.test.ts` — Unit tests for `CYYZ`/`EGLL` ICAO & `^B737$`/`MD-11`/`DC-10`/`MD-88` normalizers, duplicate-ID `toast-modal` stack safety, WebKit `idb.ts` `InvalidStateError` reconnect, OPFS `QuotaExceededError` isolation, magic-byte media sniffing, and `loadLazyChunk()`.

---

## 5. Domain Entity Stores (`src/entities/`)
- `src/entities/profile/storage-health.ts` — Silent `navigator.storage.persist()` boot/unlock manager, `< 128 MB` Private Mode & `> 80%` quota probe, Dark Cockpit Storage Health classifier, durable `unsavedChanges` counter, and graveyard-shift backup-strip silence state (`storage_health_v1`).
- `src/entities/profile/storage-health.test.ts` — Unit tests for modern iPadOS `"Macintosh"` + `maxTouchPoints > 1` detection, Dark Cockpit Storage Health tones, durable-only `unsavedChanges`, graveyard-shift strip silence, and sanitized diagnostics fields.
- `src/entities/profile/certifications.ts` — Expandable `CERTIFICATIONS` wallet schema (default `RUN / TAXI` + up to 7 custom cards, 8 max), whole local calendar-day expiry calculator (`"EXPIRES TODAY"`, immediate `00:00` `"EXPIRED"`, rollover date rejection), and OPFS `wngman/wallet/<cardId>/*` helpers.
- `src/entities/profile/certifications.test.ts` — Unit tests for legacy `RUN / TAXI` OPFS & IDB migration, 8-card cap, blank-date expiry omission, custom-card OPFS purge, and portable projection.
- `src/entities/profile/store.ts` — 4-item Profile unlock gate, optional local `carrierFilter`, `dark`/`light`/`red` UI theme & `photoStampEnabled` preferences, `CERTIFICATIONS` host binding, 15-cap favorite lobbies, and 30-day work history.
- `src/entities/known-tails/store.ts` — Persistent local `known_tails` ETOPS/fleet memory plus 3-tier carrier-filtered offline FAA Commercial Pack and GA shard search.
- `src/entities/loto-config/oem-formats.ts` — Carrier-agnostic built-in OEM `C/B` format catalog (`BOEING`, `AIRBUS`, `EMBRAER`, `CRJ`, `MD`, `ATR`, `GENERIC`) and all-OEM `C/B` panel/grid splitter (including CRJ 3-part sub-grids like `CBP-2 5E5`).
- `src/entities/loto-config/store.ts` — 5 built-in `LOTO` action types (`C/B`, `PIN`, `SWITCH`, `VALVE`, `TAG`), `cbDisplayFormat` (`oem` vs `generic`) toggle, custom fields, custom doors, and automatic legacy config migration.
- `src/entities/home-workspace/store.ts` — Home shift checklist notes, `wngman/home-photos/*` photos, and independent 2-tab `SHIFT BOARD` (`LIVE BOARD` | `BOARD PHOTO` active tab + `wngman/home-board/*` + persisted collapsed/page state).
- `src/entities/live-board/model.ts` — Pure `LIVE BOARD` model (`LINE`/`HGR` partitioner, `OTS -> HELP -> GREEN` + natural numeric tail comparator, 6h edit-only activity filter, Crew contributor & Gate/RON/ETA formatters, and group-isolated IndexedDB `live_board:<GROUP_ID>:<ICAO>` cache/purger).
- `src/entities/aircraft/timers-attribution.ts` — Pure `AircraftTimer` & `SyncedItemAttribution` models, UTC `endsAt` countdown/overdue formatters, 4-tier Left Rail alert resolver, zero-idle-CPU 1s UI tick coordinator, passive stamp formatter, and `summarizeOpenPeerAttribution` helper.
- `src/entities/aircraft/timers-attribution.test.ts` — Unit tests for timer validation/5-cap/sequential labels, UTC `endsAt` crossover, 4-tier Left Rail precedence, Global 5s `↩ UNDO` single-level queue & Flush-on-Proceed, solo vs. Crew passive attribution, and `summarizeOpenPeerAttribution`.
- `src/entities/aircraft/model.ts` — Pure Aircraft state transitions (`area`, `boardStatus`, `statusReason`, `lastActionAt`, `timers[]`, `cowlDoorMeta{}`), coupled `FAN` vs `FAN / CORE` cowl rules, 3-state button calculators, and crew snapshot merger.
- `src/entities/aircraft/aircraft-restore.ts` — Strict backup aircraft snapshot sanitizer (matching Worker field/attribution/timer clamps) and non-destructive live-turn conflict planner (`matching tail + turnId` merge vs. Class 1 `KEEP BOTH` / `REPLACE TABS`).
- `src/entities/aircraft/store-helpers.ts` — Pure Aircraft record builders, foreign-safe tail normalizer (`9V-SMA`), flight merger, attributed LOTO/timer/note factories, remote closeout turn matcher, and Task apply/undo state helpers.
- `src/entities/aircraft/store.ts` — Up to 6 open A/C tabs, Crew-gated `RON`-safe `/api/flight` refresh + zero-401 manual fallback, `LINE`/`HGR` & `boardStatus` setters, Crew-synced Timers (with staged 5s undo), attributed LOTO/Cowls/Notes, OPFS tail photos, and closeout gate.
- `src/entities/tasks/store.ts` — Personal Tasks store (`LOTO | COWLS / DOORS | NOTE` steps, ATA sorting, and fleet filtering).
- `src/entities/toolkit/store.ts` — Extensible built-in tool layout store (`tool_layout_v1` in `profile_prefs`: `barIds`, `bagIds`, `hiddenIds`, default blank) and viewport overflow partitioner.
- `src/entities/docs/folders.ts` — 2-level scope-agnostic `LIBRARY` custom folder store (`doc_folders`), depth-2 validators, breadcrumb/path formatters, and idempotent `.zip` folder tree merger.
- `src/entities/docs/store.ts` — Local OPFS + IndexedDB PDF/image/card Library store with `folderId`/`pinned`/PDF `lastPage` support, collision-safe folder deletion/OPFS cleanup, SHA-256 deduplication, and fleet-only Quick Ref filtering.
- `src/entities/docs/folders.test.ts` — Unit tests for IDB v1→v2 upgrade safety, strict 2-level folder cap, collision-safe `DELETE FOLDER ONLY`, OPFS-clean `DELETE FOLDER & DOCS`, and `QUICK REF` fleet invariance.
- `src/entities/weather/store.ts` — IndexedDB station METAR, alerts, coordinates, and 12-hour forecast cache with `°F`/`°C`, sustained `WIND` (`VRB`/`CALM`), and `GUST` (`NONE`/`--`) formatters.
- `src/entities/entities.test.ts` — Domain tests verifying Profile gate, `known_tails` ETOPS survival, `SHIFT BOARD` OPFS isolation, `cbDisplayFormat` toggle, 5 built-in LOTO types + legacy migration, coupled cowls, Task undo, and Quick Ref rules.
- `src/entities/queue6-lookup-weather.test.ts` — Unit tests for unified `HOME` tail/nose lookup (`891`/`N891`/`8918`/`N8918`/`8918Q`/`N8918Q`), foreign tail launch, sustained `WIND` vs. `GUST` formatting, and `RUN / TAXI` status states.

---

## 6. Feature Controllers (`src/features/`)
- `src/features/voice-dictation/dictionary.ts` — Offline aviation MX phonetic/acronym normalizer with restored v1 guards (`LOTO`, fuller `RADOME`, `T/R`, `BORESCOPE`, `#5`–`#12`, context-safe `AFT`, and `WORN` protection list).
- `src/features/voice-dictation/loto-speech-parser.ts` — 3-stage dash-less OEM `VOICE → LOTO` circuit-breaker & zone parser (`Panel -> Post-Panel Grid Window -> Description`, scoped grid homophones, and zero `"FLT DECK"` default trap).
- `src/features/voice-dictation/dictation-hud.ts` — Lazy-loaded Workbox-precached Stage 2 Floating Dictation HUD review/edit/confirm controller (`REVIEW VOICE NOTE`, `REVIEW VOICE CHAT` with live WebSocket disconnect guard, and `REVIEW VOICE LOTO` editable `PANEL` / `GRID` / `DESCRIPTION` fields).
- `src/features/voice-dictation/dictation-hud-stage1.ts` — Fixed non-blocking Stage 1 Floating Dictation HUD DOM controller (`180ms` short-tap flicker guard, live interim readout, reversible `RELEASE TO CANCEL`, in-place Stage 2 `"FINALIZING..."` transition, and lazy Stage 2 chunk handoff).
- `src/features/voice-dictation/speech-segments.ts` — Cumulative and revised Android interim speech-segment deduplicator (`mergeSpeechSegments`).
- `src/features/voice-dictation/hold-to-dictate.ts` — Hold-to-speak Web Speech controller (`onend` + `900ms` fallback commit, Android mid-hold `rec.onend` continuation guard, `< 350ms` short-tap guard, `2.5s` iPadOS startup watchdog, zero `processLocally` mutation, safe audio pause/resume, and reversible `>= 60px` slide-to-cancel).
- `src/features/voice-dictation/voice-dictation.test.ts` — Unit tests for `bindHoldToDictate` timers, `2.5s` iPadOS watchdog, `< 350ms` short-tap non-flash guard, Samsung Blink zero-`processLocally` crash regression, and safe audio resume.
- `src/features/voice-dictation/dictation-hud.test.ts` — Unit tests for Stage 1 live readout & reversible `>= 60px` slide-to-cancel, empty-speech `"NO SPEECH DETECTED"` auto-close, immediate pre-review audio resume, and unfocused Stage 2 review/edit/confirm (`ADD NOTE`, `SEND CHAT` disconnect guard, `ADD LOTO`).
- `src/features/voice-dictation/loto-speech-parser.test.ts` — Unit tests for Boeing, Airbus, CRJ, and Embraer/Dash 8 dash-less spoken breaker parsing, scoped post-panel homophones, zero `"FLT DECK"` trap, and restored v1 MX dictionary guards.
- `src/features/camera-media/camera-modal.ts` — `100dvh` rear camera with thumb-edge shutter, `FLASHLIGHT` torch, `1.586:1` wallet-card cropper (dynamic card label), WebP compression, and `track.stop()`.
- `src/features/camera-media/photo-viewer.ts` — Lightweight local thumbnail strip renderer and lazy launcher for `PHOTO VIEWER`.
- `src/features/camera-media/photo-viewer-modal.ts` — Lazy-loaded `PHOTO VIEWER` modal (`MARKUP`, persistent `STAMP` toggle + live UTC corner preview, `SAVE`, `SHARE`, `FULL SCREEN`, `DELETE`, and desktop fine-pointer zoom buttons hidden on touch devices).
- `src/features/camera-media/photo-markup.ts` — Lazy-loaded `<canvas>` photo markup overlay (Red/Amber `ARROW`, `CIRCLE`, `DRAW` freehand, `UNDO`, `CANCEL`, offscreen `<canvas>` flattening to OPFS, and strict `URL.revokeObjectURL` cleanup).
- `src/features/camera-media/photo-stamp.ts` — Lazy-loaded UTC watermark formatter (`[TAIL] • [ICAO] • YYYY-MM-DD HH:MMZ` / `[ICAO] • YYYY-MM-DD HH:MMZ` with empty-segment filtering) and non-destructive export `<canvas>` composer.
- `src/features/camera-media/photo-markup-stamp.test.ts` — Unit tests for normalized markup strokes/undo, canvas flattening, OPFS overwrite across `HOME`/`SHIFT BOARD`/`AIRCRAFT`, UTC stamp formatting/rollover/fallback, and non-destructive export.
- `src/features/qr-sync/qr-encoder.ts` — Pure-TypeScript ISO/IEC 18004 QR Code matrix generator (Versions 1–26, ECC Level L, Alphanumeric & Byte modes) and canvas renderer.
- `src/features/qr-sync/qr-payloads.ts` — Deflate-compressed URL-safe Base64 codecs for `WNGTASK2:`, `WNGDOC2:`, `WNGLOTO2:` (including `cbDisplayFormat`), and multi-group `WNGCREW2:`.
- `src/features/qr-sync/qr-print.ts` — CSP-safe black-on-white `@media print` QR flyer builder (`afterprint` cleanup), `COPY QR IMAGE` clipboard helper, and PNG downloader.
- `src/features/qr-sync/qr-zip-url.ts` — IT-safe `https://.../*.zip` QR URL validator (`new URL()`, non-`https:`/credential/local-IP rejection, safe `decodeURIComponent` fallback) and `EXTERNAL LIBRARY .ZIP` external-browser confirmation modal.
- `src/features/qr-sync/qr-modals.ts` — Expanded QR share/print modal (`PRINT QR`, `COPY QR IMAGE`, `SAVE QR PNG`, `DONE` + Admin backup-code print toggle), online `WNGCREW2:` group-switch/unlock verifier, and `1024px` `BarcodeDetector` + bundled `jsQR` scanner (with `.zip` URL camera/torch teardown).
- `src/features/qr-sync/qr-sync.test.ts` — Automated optical QR round-trip CI gate (V1–26 Alphanumeric & Byte modes, `WNGTASK2:`, `WNGDOC2:`, `WNGLOTO2:`, multi-group `WNGCREW2:`, and PC print sheet verification).
- `src/features/qr-sync/qr-zip-url.test.ts` — Unit & security tests for `https://.../*.zip` QR parsing, non-`https:` scheme rejection, camera/torch teardown, Crew QR isolation, and zero-`fetch()` `noopener,noreferrer` handoff.
- `src/features/doc-viewer/pdf-search-engine.ts` — Pure `pdfjs-dist` `getTextContent()` session indexer (per-page `viewport` + `page.cleanup()`), case-insensitive single/multi-span matcher, percentage highlight box projector, and `1..N` page/match clamping helpers.
- `src/features/doc-viewer/pdf-canvas-pool.ts` — Viewport-windowed (`currentPage ± 2`) PDF `<canvas>` pool enforcing per-page `6.3 MP` WebKit pixel caps, `RenderTask.cancel()` + `page.cleanup()`, and `0×0` evicted canvas release.
- `src/features/doc-viewer/pdf-viewer-pane.ts` — PDF toolbar (`PG X / N` inline jump, `⤒` Return-to-Top, `150ms`-debounced `>= 2`-char `🔍` search strip + `"X / Y"` / zero-text notice), visible-page amber highlight overlays, `activePdfDoc.destroy()`, and `lastPage` resume.
- `src/features/doc-viewer/viewer-modal.ts` — Self-hosted `pdfjs-dist` windowed PDF viewer host (with zero-clone re-parented `FULL SCREEN`), zoomable image viewer, and Quick Ref card viewer.
- `src/features/doc-viewer/pdf-search-engine.test.ts` — Unit tests for PDF search match indexing/navigation, zero-text PDF detection, page clamping, and `DOCS_META` `lastPage` persistence.
- `src/features/toolkit/registry.ts` — Lightweight (~1 KB) metadata-only `TOOL_REGISTRY` mapping all 9 built-in tools to their per-tool lazy `import()` chunks and modal launcher.
- `src/features/toolkit/tool-shell.ts` — Shared lazy-only 4-part self-explanatory tool layout builder (purpose banner, labeled inputs, `tabular-nums` primary output card, and disclosed live formula box).
- `src/features/toolkit/tools/torque.ts` — Lazy-loaded `TORQUE` crowfoot/extension wrench calculator (FAA AC 43.13-1B forward `Tw` & reverse `Ta`, inline SVG `L`/`E`/`θ` diagram, and `180°` `L <= E` safety guard).
- `src/features/toolkit/tools/units.ts` — Lazy-loaded `UNITS` aviation converter (`FROM → TO` across Torque, Pressure, Temp, Length, Weight, and Volume with inline factors).
- `src/features/toolkit/tools/drill-frac.ts` — Lazy-loaded `DRILL / FRAC` US fractional (`1/64"`–`1"`), decimal, mm, Number (`#1`–`#60`), and Letter (`A`–`Z`) drill matcher and chart.
- `src/features/toolkit/tools/mix-ratio.ts` — Lazy-loaded `MIX RATIO` two-part sealant/paint/potting weight calculator (`TARGET TOTAL WEIGHT` & `GIVEN PART A → ADD PART B`).
- `src/features/toolkit/tools/leak-rate.ts` — Lazy-loaded `LEAK RATE` pneumatic/hydraulic/cabin decay calculator (`ΔPSI`, `PSI/MIN`, `PSI/HR` from `MM:SS` with `0` time & rise guards).
- `src/features/toolkit/tools/electrical.ts` — Lazy-loaded `ELECTRICAL` 3-mode calculator (2-of-4 Ohm's Law `28V`/`115V`, Parallel Resistors, and pure-resistance 2-way DC copper wire drop).
- `src/features/toolkit/tools/hardware.ts` — Lazy-loaded `HARDWARE` `AN3`–`AN16` standard bolt diameter, hex wrench, UNF thread pitch, and `1/8"` length dash decoder.
- `src/features/toolkit/tools/sheet-metal.ts` — Lazy-loaded `SHEET METAL` Bend Allowance (`K = 0.446` AC 43.13-1B ref), Setback, flat pattern, and shop-practice rivet proportions (`1.5D`, `0.5D`, `2D`, `4D–6D`).
- `src/features/toolkit/tools/density-alt.ts` — Lazy-loaded `DENSITY ALT` Pressure Altitude, ISA temp/deviation, and Density Altitude calculator.
- `src/features/toolkit/toolkit.test.ts` — Unit tests covering all 9 tool formulas/guards, 4-part modal rendering, `TOOL_REGISTRY`, and `BAR` / `BAG` / `HIDE` layout & overflow partitioning.
- `src/features/backup-io/backup-schemas.ts` — Strict Zod validators for unified `downlock_full_backup_zip_v1` / `wngman_full_backup_zip_v1`, `downlock_workspace_v2` / `wngman_workspace_v2`, Library `.zip`, single-item Task/Card/LOTO JSON, and safe-preference profile allowlisting (blocking `crewToken`/`crewGroupId`/`crewSharePayload`/`crewGraceExpiresAt`/`rulerCalibration*`).
- `src/features/backup-io/backup-zip.worker.ts` — Workbox-precached Web Worker executing store-level `0` binary zip packaging and 2-pass zip-bomb-guarded extraction (`manifest.json <= 1 MB`, `<= 150 MB` archive, `<= 250 MB` cumulative uncompressed).
- `src/features/backup-io/backup-zip-client.ts` — Main-thread async worker client with 2-pass `fflate` streaming fallback for unified `.zip` archive creation and extraction.
- `src/features/backup-io/backup-inspect.ts` — Pre-mutation `.zip` / `.json` backup inspector, FileReader-compatible byte/text reader, and `BACKUP PREVIEW MODAL` count summarizer.
- `src/features/backup-io/backup-restore-engine.ts` — Atomic restore engine staging OPFS files first (with `QuotaExceededError` rollback), executing a single multi-store `readwrite` IDB transaction, preserving surviving Cert Wallet photos when `includeCertPhotos = false`, and purging superseded OPFS folders post-commit.
- `src/features/backup-io/backup-modals.ts` — Guided 1-Tap `BACKUP PREVIEW MODAL` (`RESTORE MY WORKSPACE`, completion banner, auto-unlock to `HOME`, `RESTORE CREW / PASS ACCESS` handoff), non-destructive Class 1 conflict modals, and plain-English damaged-file recovery modal.
- `src/features/backup-io/backup-io.ts` — Unified fixed-filename `downlock-backup.zip` exporter, Library `.zip` & Workspace `.json` backup/restore facade, single-item oversize QR `.zip` builder, and `{ outcome: "shared" | "downloaded" | "cancelled" }` Share Sheet accounting.
- `src/features/backup-io/backup-io.test.ts` — Unit tests verifying dual `downlock_*` + legacy `wngman_*` `.json` Workspace and `.zip` Library round-trip preservation of `cbDisplayFormat`, `toolLayout`, custom LOTO/door configs, and 2-level folder merging.
- `src/features/backup-io/backup-q20.test.ts` — Unit & security tests verifying `downlock-backup.zip` round-trip, safe-preference `crewToken`/`rulerCalibration*` stripping, 2-pass `250 MB` zip-bomb rejection, non-destructive Task/Aircraft conflict guards, Cert Wallet photo preservation, and cancelled Share Sheet accounting.
- `src/features/weather-radar/radar-controller.ts` — Interactive Leaflet NEXRAD loop (`RE-CENTER`, `PAUSE`/`PLAY`, `maxNativeZoom: 12`, gesture-paused tile loading).
- `src/features/crew-comms/sfu-audio-helpers.ts` — Remote SFU peer `<audio>` lifecycle (`volume = 1.0`, abrupt-drop track teardown, `#comms-audio-sink` orphan sweep, per-peer mute chip reconciliation, and safe dictation audio pause/resume).
- `src/features/crew-comms/sfu-media.ts` — Opus SDP hardening, clean ramp mic capture (`autoGainControl: true`), WebAudio `AudioContext` gesture resume/teardown, TURN fetcher, Wake Lock, and keep-alive audio helpers.
- `src/features/crew-comms/sfu-voice.ts` — Cloudflare Realtime SFU + TURN WebRTC voice engine with pre-rejoin background mic `track.stop()` recovery, Opus FEC/DTX hardening, and 250ms PTT ducking.
- `src/features/crew-comms/pocket-lock.ts` — Voice-gated auto-dismissing `#000000` OLED Pocket Lock overlay with text-free colored connection flag, bold green talker readout, top-right `700ms` hold-to-mute `SPEAKER` button, tactile PTT zone, and slide-to-unlock.
- `src/features/crew-comms/sfu-voice-q12.test.ts` — Unit tests for Hot Mic background-drop -> rejoin `track.stop()`/`AudioContext` lifecycle, abrupt remote peer `<audio>` replacement (`volume = 1.0`), and safe dictation audio resume.
- `src/features/crew-comms/reconnect-guard.ts` — Contextual 1-tap Crew `SYNC` controller (3s cooldown, zero Flight/Weather fetches), consecutive `1006` WS HTTP auth/captive-portal probe, and `*.pages.dev` preview guard.
- `src/features/crew-comms/ac-watch-socket.ts` — Turn-scoped (`turnId`) passive active-aircraft WebSocket watcher and live crew count tracker.
- `src/features/crew-comms/ac-sync.ts` — Serialized `turnId`-scoped `/api/aircraft/join` + 400ms debounced live crew sync, passive active-tab WebSocket watcher, and silent remote closeout cleanup.
- `src/features/crew-comms/comms-hub.ts` — StationHub status poller, unread tracker, and Crew Invite code redeemer.
- `src/features/crew-comms/comms-client.ts` — Station-isolated Crew Lobbies status poller, `FIND LOBBY` creator, Crew Invite unlock, and active WebSocket room client.
- `src/features/crew-comms/sync-guardrails.test.ts` — Unit tests for contextual Crew `SYNC` gating/cooldown, offline safety, `1006` HTTP probe token teardown, and `*.pages.dev` preview detection.
- `src/features/device-guides/guide-modals.ts` — Lazy-loaded Workbox-precached Split Screen, iPad Voice Isolation, Privacy & How It Works, and What's New (`HIGHLIGHTS` | `CHANGELOG`) modals.
- `src/features/device-guides/device-guides.ts` — Modal-first PWA install flow, lazy guide/What's New modal launchers, polite Mic/Camera precheck, and complete storage wipe helper (tearing down live WS/SFU, weather RAM cache, and `wngman-faa-shards-v2` CacheStorage).
- `src/features/device-guides/device-guides.test.ts` — Unit tests verifying `purgeAllLocalDeviceStorage()` emits `storage_reset_pre_teardown`, clears `weather/store` RAM cache, and deletes `wngman-faa-shards-v2`.

---

## 7. SPA Pages & App Shell (`src/pages/`, `src/app/`)
- `src/pages/shared/backup-nudge-strip.ts` — Risk-based `HOME` & `LIBRARY` `SAVE BACKUP (.ZIP)` strip obeying Temporal Sterile Cockpit inhibition and graveyard-shift dismiss silence.
- `src/pages/shared/notepad-widget.ts` — Reusable compact headerless `NOTEPAD` checklist and local OPFS camera strip card (Row 1 far-left `CAMERA` + conditional `CLEAR`, Zero-Shift Two-Stage Floating Dictation HUD, single-row Row 2 `[INPUT] [MIC / HOLD: VOICE → NOTE] [+]`) for Home and Aircraft Overview.
- `src/pages/shared/fleet-manufacturer-tabs.ts` — Reusable collapsible manufacturer accordion selector strictly scoped to `PROFILE -> MY FLEETS`, 3-state `DOCUMENTS` `VIEW` toggle (`FOLDERS` → `ATA` → `A–Z`), and `SORT: ATA` ↔ `SORT: A-Z` toggle.
- `src/pages/shared/fleet-manufacturer-tabs.test.ts` — Unit tests for strict `MY FLEETS` OEM grouping (zero unselected-fleet leaks), 3-state `VIEW` cycle, and `SORT: ATA` ↔ `SORT: A-Z` toggle state.
- `src/pages/home/status-detail-modal.ts` — Lazy-loaded Workbox-precached `STATUS DETAIL MODAL` (`<= 480px` narrow-display `LIVE BOARD` Tail/Status/Reason/set-by+UTC readout with `CLOSE` & `OPEN AIRCRAFT`).
- `src/pages/home/live-board-widget.ts` — Lazy-loaded Workbox-precached `LIVE BOARD` controller (`GET /api/aircraft/board`, `LINE`/`HGR` `OTS -> HELP -> GREEN` rows, 1-tap Left Rail open, IndexedDB offline snapshot cache, and calm unlock prompt).
- `src/pages/home/shift-board-widget.ts` — Collapsible 2-tab `SHIFT BOARD` card (`LIVE BOARD` | `BOARD PHOTO` with `wngman/home-board/*`, single-row mobile-portrait `BOARD 1..N` pills + `✕`, zoomable `PHOTO VIEWER`, and independent clear).
- `src/pages/home/home-page.ts` — Home page hosting `SHIFT BOARD`, tail/3–4 digit 3-tier FAA nose launcher (zero inline `✕` clear; bottom `SHOW ALL CARRIERS` in mobile portrait), `b737-divider.png`, and separate shift `NOTEPAD / PHOTOS`.
- `src/pages/home/live-board.test.ts` — Unit tests for `HOLD_CONFIRM_MS = 700` `PROFILE` lock unification, `LIVE BOARD` `LINE`/`HGR` `OTS -> HELP -> GREEN` + numeric tail sorting & 6h prune, `GREEN` reason auto-clear, group-isolated IDB cache purge, and Crew-locked `/api/flight` fallback.
- `src/pages/aircraft/aircraft-status-modal.ts` — Lazy-loaded Workbox-precached `AIRCRAFT STATUS MODAL` (`GREEN / NORMAL` auto-clear, `HELP`, `OTS`, 5 preset reason chips, 20-char custom note) and `SELECT AIRCRAFT FLEET` picker modal.
- `src/pages/aircraft/timers-modal.ts` — Lazy-loaded Workbox-precached `TIMERS` modal (`max 5` active timers, `[+] [HH] : [MM] [DESCRIPTION]` add row, dynamic connector rows, Global 5s `↩ UNDO` delete wiring) and `TOOL BAG` overflow/bag modal.
- `src/pages/aircraft/overview-toolbar.ts` — Unlabeled fixed `AIRCRAFT OVERVIEW` `TOOL BAR` card (`[data-slot="timers-anchor"]` Stopwatch chip with 2-line portrait / inline wide readout, `#1`–`#3` portrait / `ResizeObserver` wide-display `BAR` icons, and lazy `TIMERS` / `TOOL BAG` launchers).
- `src/pages/aircraft/overview-page.ts` — Aircraft Overview (Two-Display Primary/Flags Identity Bar with plain clickable matched `FLEET TYPE`, `ETOPS`, `LINE`/`HGR`, `700ms` hold `GREEN`/`HELP`/`OTS`, Crew-gated flight grid + manual hint, 5-button safety grid, fixed `TOOL BAR` / `TOOL BAG`, Notepad, and Close Out gate).
- `src/pages/aircraft/loto-cb-table.ts` — Fleet/OEM-adaptive task-card `C/B` table renderer (`panel_grouped` & `inline_table`, zero ID column, instant `✕` delete, and `OPEN`/`VERIFIED` toggle).
- `src/pages/aircraft/loto-cb-table.test.ts` — Unit tests verifying CRJ 3-part sub-grid (`CBP-2 5E5`) and all-OEM `C/B` coordinate parsing plus OEM/Generic table DOM rendering.
- `src/pages/aircraft/loto-config-modal.ts` — Two-tab `LOTO CONFIG` modal (`LOTO ITEMS` with `OEM FORMATS` | `GENERIC FORMAT` toggle + 5 built-in types, and `COWLS / DOORS` with collapsible `MY FLEETS` manufacturer tabs + `WNGLOTO2:` QR sync).
- `src/pages/aircraft/cowls-page.ts` — Fleet-adaptive 1-tap `COWLS / DOORS` page with coupled engine lockouts, `✕` reset, and Verify All Latched.
- `src/pages/aircraft/loto-page.ts` — `LOTO STATUS` page with OEM/Generic task-card `C/B` display, auto-splitting 2-field manual entry, Smart MX voice capture, and Verify All Restored.
- `src/pages/aircraft/tasks-quickref-pages.ts` — Personal `TASKS` loader (with `↩ UNDO` snapshot) and strictly fleet-matched `QUICK REF` document browser using single amber `SORT: ATA` ↔ `SORT: A-Z` toggles.
- `src/pages/library/doc-editor-modal.ts` — Local PDF/Image/Quick Ref Card editor modal (`737NG PANEL BOOK` placeholder, `LIBRARY FOLDER` selector, `ADD PDF / IMAGE`, amber camera icon button, and collapsible `MY FLEETS` manufacturer tabs).
- `src/pages/library/doc-task-modals.ts` — 3-step (`LOTO | COWLS / DOORS | NOTE`) `NEW / EDIT PERSONAL TASK` modal with collapsible `MY FLEETS` manufacturer tabs.
- `src/pages/library/library-folder-modals.ts` — Folder create/rename/move modals, `MOVE TO FOLDER` picker, 3-button `DELETE NON-EMPTY FOLDER` modal, and `•••` document/folder action sheets.
- `src/pages/library/library-guide-modal.ts` — 4-tab `LIBRARY GUIDE` (`size: "lg"`: `CREATE` | `IMPORT` | `EXPORT` | `SHARE`) carrier-agnostic aviation help modal.
- `src/pages/library/library-rows.ts` — Compact folder tile builder, decluttered 2-line tap-to-open Document rows (`PDF` / `IMG` / `CARD` badges + `•••` trigger), Personal Task rows, and ATA grouper.
- `src/pages/library/toolbox-config.ts` — `LIBRARY -> TOOL BOX` `CONFIG` mode renderer (`TOOL BAR ORDER` `#1..#N` + `MOBILE BAR` badge, `◀`/`▶` reorder, `RESET DEFAULTS`, and `BAR | BAG | BOX | HIDE` segmented pills).
- `src/pages/library/toolbox-tab.ts` — Lazy-loaded `LIBRARY -> TOOL BOX` tab renderer (active tool cards, `CONFIG` / `DONE` toggle, and collapsed `HIDDEN TOOLS (N) ▾` drawer).
- `src/pages/library/library-page.ts` — `LIBRARY` page (`DOCUMENTS` | `TASKS` | `TOOL BOX` tabs, collapsible `.zip` Export/Import, QR scanner, `?` `LIBRARY GUIDE`, compact sticky `DOCUMENTS` search/breadcrumb bar, 3-state `VIEW` toggle, and collapsible `MY FLEETS` filter tabs).
- `src/pages/weather/weather-page.ts` — `WEATHER` page with `°F`/`°C` & `MPH`/`KT` toggles, `LAST UPDATED - HH:MM` badge, 12h strip, and NEXRAD radar.
- `src/pages/comms/crew-access-modal.ts` — Crew QR / Backup Text Code switch modal (with headerless `SWITCH CREW ACCESS GROUP?` confirm) and reusable amber grace countdown banner.
- `src/pages/comms/lobbies-page.ts` — Group- & station-scoped `CREW LOBBIES` page with Crew QR share/scan, `SCAN NEW QR TO SHARE` grace lock, `SCAN / SWITCH QR`, Voice Isolation guide, `FIND LOBBY`, and `★` Favorites.
- `src/pages/comms/comms-page.ts` — `CREW COMMS` room view (identical across Station & A/C lobbies) with grace banner, SFU voice controls, voice-gated Pocket Lock, single-row `CREW ROSTER (N)` & `SHIFT CHAT (CLEARS IN 10H)` headers, and single-row `[CHAT MESSAGE...] [SEND] [MIC / HOLD: VOICE → CHAT]` composer.
- `src/pages/profile/profile-card-lock.ts` — Reusable collapsible Profile card wrapper with Two-Display headings and global `HOLD_CONFIRM_MS = 700` (`bindHoldAction`) hold-to-lock/unlock padlock.
- `src/pages/profile/profile-device-history.ts` — Profile cards for `DEVICE PERMISSIONS` (with Two-Display OS recovery headings) and 30-day collapsed date-accordion `LOCAL WORK HISTORY`.
- `src/pages/profile/certifications-modal.ts` — Lazy-loaded `ADD / EDIT CERTIFICATION CARD` modal with carrier-agnostic quick preset chips (`A&P LICENSE`, `SIDA BADGE`, `ETOPS`, `RII`, `BORESCOPE`, `ENGINE RUN`) and optional blank-safe expiration date.
- `src/pages/profile/profile-certifications-card.ts` — Expandable `CERTIFICATIONS` wallet card (`RUN / TAXI` + collapsed `ADDITIONAL CARDS (N) ▾` + lazy `1.586:1` 2-column OPFS scanner).
- `src/pages/profile/profile-storage-ui.ts` — Inline Day-1 `INSTALL FULL SCREEN APP FIRST` soft-gate (+ MDM bypass & Private Mode banner), blank-`PROFILE` 1-tap restore card, Dark Cockpit Storage Health indicator, unified `FULL BACKUP (.ZIP)` controls, and `700ms` hold-confirmed Class 1 `CLEAR LOCAL STORAGE` modal.
- `src/pages/profile/profile-sections.ts` — Profile card for `MY FLEETS` OEM accordions + collapsible `CARRIER FILTER (OPTIONAL)`.
- `src/pages/profile/profile-page.ts` — `PROFILE` page with inline Day-1 install soft-gate, 4-item unlock banner, identity/station inputs, `CERTIFICATIONS` card, 1-tap restore card, single-row `DARK | LIGHT | RED` theme switcher, Wide-Display `UI SCALE`, unified `.zip`/`.json` backup, and 5-tap Admin trigger.
- `src/pages/feedback/feedback-page.ts` — 3-tab `FEEDBACK & SUPPORT` page (`FEEDBACK` 5-star ratings, `REPORT BUG` severity + sanitized diagnostics, `FEATURE REQUEST`).
- `src/pages/admin/admin-auth.ts` — Tab-scoped `sessionStorage` Owner Admin token manager and 3FA (`Email` + `Password` + `6-digit TOTP`) unlock modal.
- `src/pages/admin/admin-send-template.ts` — Carrier-neutral `SEND TEMPLATE` sub-tab editor, token substitution engine (`{{REV}}`, `{{BACKUP_CODE}}`, `{{GRACE_DAYS}}`, `{{GRACE_DEADLINE}}`, `{{APP_URL}}`), and `SEND TO CONTACTS` modal.
- `src/pages/admin/admin-crew-group-detail.ts` — Expandable Admin Group Detail Page (QR thumbnail print/expand, `END GRACE NOW`, private contacts/notes, soft/hard headcount cap, `ROTATE CODE`, and `SEND TO CONTACTS`).
- `src/pages/admin/admin-crew-groups.ts` — `CREW GROUPS` overview list (`+ NEW GROUP`, `SHOW ARCHIVED`, rolling 30D active device counts, and grace/status badges).
- `src/pages/admin/admin-crew-groups.test.ts` — Unit tests for `SEND TEMPLATE` token substitution, permanent `deviceId` stability across rotations, grace countdowns, and revocation offline-data safety.
- `src/pages/admin/admin-tabs.ts` — Owner Admin sub-tabs for Flight API Quota/Settings (`5,000,000` ceiling), Costs Ledger, and `CREW GROUPS` | `SEND TEMPLATE` sub-tab host.
- `src/pages/admin/admin-page.ts` — 3FA-gated `OWNER ADMIN PANEL` shell (2×2 mobile-portrait / 1×4 landscape & iPad tab grid) and Feedback Inbox manager.
- `src/app/router-shell.ts` — SPA router, Left Rail `MM/DD` UTC date + dual UTC/station clock & 3-letter station badge, 4-tier Dark Cockpit A/C tab alerts (`RED` > `AMBER` overdue timer pulse > `BLUE` unread > `Nominal`), and PWA Back-button exit lock.
- `src/app/main.ts` — PWA entrypoint bootstrapping offline stores, mounting core pages, lazy-loading secondary routes/modals (precached via Workbox SW), and wiring polite Service Worker updates.

---

## 8. Cloudflare Worker, Durable Objects & E2E (`worker/`, `e2e/`)
- `worker/types.ts` — Worker bindings, multi-group/policy DTOs, dual `downlockhud.app` + transition `wngman.app` CORS/Origin guards, and group-scoped DO/ICAO station helpers.
- `worker/auth.ts` — Web Crypto HMAC-SHA256 Crew/Admin tokens, group-grace token verifier, PBKDF2-SHA256 password verification, RFC 6238 TOTP, and NAT-safe/per-IP rate limiters.
- `worker/crew-group-policy.ts` — Zod validation schemas, normalized `WNG-XXXX-WORD` backup-code helpers, 30-second group-policy cache + invalidator, and 24-hour check-in throttle.
- `worker/crew-groups.ts` — SQLite `CrewGroupsRepo` managing multi-group access, zero-lockout `DEFAULT GROUP` seeding, 7-day grace rotation, `blockOverLimit`, and rolling 30D active devices.
- `worker/do-admin.ts` — SQLite `GlobalAdminDO` storing Feedback Inbox, AeroDataBox monthly circuit breaker (default `4,800`, max `5,000,000`), Costs Ledger, `crew_groups` / `crew_group_devices`, and `send_template`.
- `worker/do-station-hub.ts` — SQLite `StationHubDO` (`hub:<GROUP_ID>:<ICAO>`) managing 50-cap custom station lobbies, 30-day idle prune, zero-fanout room status, and `aircraft_board` `LIVE BOARD` rollup with 6-hour edit-only inactivity auto-prune.
- `worker/do-crew-room-sanitizers.ts` — Bounded `CrewRoomDO` sanitizers for `timers[]` (`<= 5`), `cowlDoorMeta{}`, `loto[]`, and `notes[]` `{ updatedBy, updatedAt, openedBy }` attribution fields.
- `worker/do-crew-room-helpers.ts` — `CrewRoomDO` aircraft snapshot merger, contributor tracker, `lastActionAt` edit-only activity rules, `StationHubDO` `LIVE BOARD` rollup publisher, and `/join`/`/sync`/`/update`/`/close` HTTP handlers (clearing `timers: []` on closeout).
- `worker/do-crew-room.ts` — SQLite `CrewRoomDO` (`lobby:<GROUP_ID>:<ICAO>:<NAME>` / `ac:<GROUP_ID>:<ICAO>:<TAIL>`) with WebSocket Hibernation, 30s active-socket policy re-check + `4403` live ejection, 10h chat auto-wipe, and aircraft sync.
- `worker/flight-settings-cache.ts` — Zod `FlightLookupQuerySchema` validator and 60-second Worker isolate + Cloudflare Edge Cache `api-settings` reader/invalidator.
- `worker/routes-flight.ts` — Fail-closed Crew-QR-gated `/api/flight` proxy enforcing `verifyCrewRequest` & NAT-safe `groupId:deviceId` rate limits ahead of flight Edge Cache, 60s cached `api-settings`, 15m airport FIDS board, 5m tail cache, `1100ms` pacing, monthly unit cap check, and FlightAware fallback.
- `worker/routes-weather-tiles.ts` — `/api/weather`, `/api/tiles/base/*`, `/api/tiles/nexrad/*`, `/api/faa-shard/:prefix` edge proxies, and Monday NWS cron.
- `worker/routes-voice.ts` — Crew-gated `/api/voice/*` Cloudflare Realtime SFU and TURN credential proxy with `deviceId`-keyed rate limiting and SDP sanitization.
- `worker/routes-comms.ts` — `/api/crew/unlock` (QR + normalized `backupCode` + 5-fail 15m IP lockout), `/api/crew/checkin`, `(groupId, station)` 3s-cached `/api/room/status`, proxy-safe 3s-cached `/api/aircraft/board`, `/api/lobbies/create`, `/api/room/ws`, and `/api/aircraft/*`.
- `worker/routes-admin-feedback.ts` — Sanitized `/api/feedback` ingestion and 3FA-gated `/api/admin/*` endpoints (including `/api/admin/api-settings` instant Edge/isolate cache bust, `/api/admin/crew-groups*`, and `/api/admin/send-template`).
- `worker/index.ts` — Cloudflare Worker entrypoint enforcing Origin checks, `64 KB` body caps, `/api/*` routing, cron dispatch, and DO exports.
- `worker/test-do-harness.ts` — Stateful in-memory SQLite Durable Object & Hibernating WebSocket test harness for Worker unit/security suites.
- `worker/worker.test.ts` — Vitest negative security (`400`/`401`/`403`/`413`/`429`), 3FA Owner Admin, zero-lockout `DEFAULT GROUP` migration, and brute-force lockout tests.
- `worker/crew-groups.test.ts` — Vitest multi-group DO isolation, dual grace rotation (`WNGCREW2:` vs immediate old `backupCode` cutoff), `4403` 30s alarm ejection, `blockOverLimit`, 30s policy cache invalidation, `5,000,000` cap, and NAT-safe rate-limit tests.
- `worker/queue14-liveboard-flight.test.ts` — Vitest `GET /api/aircraft/board` negative `400`/`401`/`403`/`429` guards, multi-group `KDAL` isolation, proxy-safe 3s Edge Cache (`private, no-store` response), and 6-hour edit-only inactivity auto-prune vs. passive sync tests.
- `worker/queue14-flight-gate.test.ts` — Vitest `GET /api/flight` fail-closed Crew QR edge gate (`0` DO/upstream reads on `401`/`403`), grace token access, 60s `api-settings` cache + Admin write invalidation, NAT-safe `groupId:deviceId` rate limits, and public `/api/weather` / `/api/faa-shard` / `/api/feedback` invariance tests.
- `worker/queue15-timers-attribution.test.ts` — Vitest `CrewRoomDO` `timers[]` 5-cap/sorting/closeout wipe, `{ openedBy, updatedBy, updatedAt }` & legacy zero-timestamp sanitization, `lastActionAt` edit-only bumps, and negative `400`/`401`/`403`/`429` `/api/aircraft/*` security tests.
- `e2e/offline-pwa.spec.ts` — Multi-viewport (`390×844`, `844×390`, `834×1194`) Playwright Airplane Mode E2E suite verifying strict single-origin CSP, `44×44 px` touch targets, 2×2 portrait / 1×4 landscape & iPad Admin tabs, `CREW GROUPS` + `PRINT QR` flyer controls, offline Crew unlock safety, `SHIFT BOARD`, `LOTO CONFIG`, `LIBRARY`, and Cowls/Doors closeout gate.
- `e2e/queue6-ui-polish.spec.ts` — Multi-viewport (`390×844`, `844×390`, `834×1194`) dark & light Playwright E2E suite verifying contextual `SYNC`, unified `HOME` lookup, headerless A/C sub-pages, headerless `CREW COMMS`, Apple-only Voice Isolation, 5-card `WEATHER` `WIND`/`GUST` split, and `PROFILE` layout/standalone polish.
- `e2e/mobile-portrait-layout.spec.ts` — Multi-viewport (`360×800`, `390×844`, `844×390`, `834×1194`) Playwright E2E suite verifying `turnId` closeout/re-add safety, optically centered bold SVG back arrows, `PAD` header mic scroll guard, `13.5px` portrait `UI SCALE` lock, touch vs fine-pointer `PHOTO VIEWER` zoom, and `Range.getClientRects()` dangling-wrap & single-row guardrails.
- `e2e/queue9-loto-fleets.spec.ts` — Multi-viewport (`390×844`, `844×390`, `834×1194`) Playwright E2E suite verifying CRJ `CBP-2 5E5` `C/B` grid parsing and strict `PROFILE -> MY FLEETS` manufacturer tab scoping across `LOTO CONFIG` and `LIBRARY`.
- `e2e/queue10-library-folders.spec.ts` — Multi-viewport (`360×800`, `390×844`, `844×390`, `834×1194`) Playwright E2E suite verifying 2-level folders, decluttered `DOCUMENTS` rows, 3-state `VIEW` cycle, compact sticky bar, idempotent `.zip` round-trip, IT-safe `https://.../*.zip` QR handoff + camera/torch stop, and 4-tab `LIBRARY GUIDE`.
- `e2e/queue11-pdf-toolbox.spec.ts` — Multi-viewport (`360×800`, `390×844`, `844×390`, `834×1194`) Playwright E2E suite verifying PDF `PG X / N` page jump, `⤒` Return-to-Top, amber text search + zero-text notice, `lastPage` resume, 3-tab `LIBRARY` `TOOL BOX` `CONFIG`, fixed `AIRCRAFT OVERVIEW` `TOOL BAR` / `TOOL BAG` overflow, `.json` round-trip, and Airplane Mode lazy-chunk tool launch.
- `e2e/queue12-voice-comms.spec.ts` — Multi-viewport (`360×800`, `390×844`, `844×390`, `834×1194`) Playwright E2E suite verifying Voice Engine Phase 1 (`< 350ms` short-tap guard, Floating Dictation HUD Stage 1/2 flow, reversible `>= 60px` slide-to-cancel, dash-less OEM `VOICE → LOTO`), compact headerless `NOTEPAD` parity, and `CREW COMMS` single-row composer/headers + voice-gated OLED `POCKET LOCK` `700ms` hold-to-mute `SPEAKER` across both Station and A/C lobbies.
- `e2e/queue12b-dictation-hud.spec.ts` — Multi-viewport (`360×800`, `390×844`, `844×390`, `834×1194`) Playwright E2E suite verifying `Q12.7` zero-`processLocally` Samsung Blink trap and `Q12.8` Zero-Shift Two-Stage Floating Dictation HUD (`0px` Y-shift across all 4 surfaces, Left Rail clearance, `< 350ms` non-flash guard, unfocused Stage 2 edit/confirm, LOTO `PANEL` edit, `CREW COMMS` WebSocket disconnect guard, and `DARK`/`LIGHT`/`RED` themes).
- `e2e/queue13-offline-ramp-polish.spec.ts` — Multi-viewport (`360×800`, `390×844`, `844×390`, `834×1194`) Playwright Airplane Mode E2E suite verifying lazy `PHOTO VIEWER` `MARKUP` `<canvas>` drawing/OPFS persistence, `DARK | LIGHT | RED` theme switcher + `/theme-init.js` zero-flash offline boot + red-filtered `WEATHER` tiles, expandable `CERTIFICATIONS` wallet (`RUN / TAXI` + blank-date `A&P LICENSE` + `ADDITIONAL CARDS (N) ▾` + zero Left Rail expiry dot), non-destructive Tail/Station/UTC `STAMP` export, and Left Rail `MM/DD` UTC date compactness with 6 active A/C tabs + `SYNC`.
- `e2e/queue14-liveboard-flightgate.spec.ts` — Multi-viewport (`360×800`, `390×844`, `844×390`, `834×1194`) Playwright E2E suite verifying `700ms` `PROFILE` padlock hold unification, Two-Display `AIRCRAFT OVERVIEW` Primary/Flags Identity Bar across `DARK`/`LIGHT`/`RED`, Airplane Mode `LINE`/`HGR` & lazy `AIRCRAFT STATUS MODAL`, self-assembling `HOME -> SHIFT BOARD` (`LIVE BOARD` | `BOARD PHOTO`) + `<= 480px` lazy `STATUS DETAIL MODAL` + IndexedDB offline cache, and Crew-locked zero-401 manual `/api/flight` fallback.
- `e2e/queue15-timers-attribution.spec.ts` — Multi-viewport (`360×800`, `390×844`, `844×390`, `834×1194`) Playwright E2E suite verifying Airplane Mode lazy `TIMERS` modal, `360×800` `TOOL BAR` fit with 3 `BAR` tools + overdue `+00:02:15`/`+1` chip, right-of-rail Global 5s `↩ UNDO` toast + Flush-on-Proceed, 4-tier `LEFT RAIL` precedence across `DARK`/`LIGHT`/`RED`, and solo UTC-only vs. Crew single-line ellipsis attribution.
- `e2e/queue20-storage-backup.spec.ts` — Multi-viewport (`360×800`, `390×844`, `844×390`, `834×1194`) Playwright Airplane Mode E2E suite verifying iPadOS `"Macintosh"` inline Day-1 soft-gate + MDM bypass, `< 128 MB` Private Mode alert, Dark Cockpit Storage Health, `700ms` Class 1 `CLEAR LOCAL STORAGE` hold modal, unified `downlock-backup.zip` + legacy `wngman-backup.zip` Guided 1-Tap blank-`PROFILE` restore, risk-based `HOME`/`LIBRARY` backup strip + shift dismiss silence, lazy `WEATHER`/`LIBRARY`/`CREW LOBBIES` offline navigation, and `DARK`/`LIGHT`/`RED` zero-overflow parity.
- `e2e/queue26-brand-cutover.spec.ts` — Multi-viewport (`360×800`, `390×844`, `844×390`, `834×1194`) Playwright Airplane Mode E2E suite verifying `DownLock HUD` / `DownLock` shell & manifest titles, Workbox-precached monochrome `DL` placeholder icons, preserved `wngman_db_v2` storage, `PROFILE` version footer & guides/privacy copy across `DARK`/`LIGHT`/`RED`, zero `©`/`®`, and `>= 44×44 px` touch targets.

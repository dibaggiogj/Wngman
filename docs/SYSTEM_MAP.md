# DownLock HUD — System Architecture & Storage Map

> **Living Context Anchor:** Authoritative map of **DownLock HUD** (`downlockhud.app`, f/k/a `MX Wngman`) pages, offline tiers, on-device storage stores, and single-origin Cloudflare Worker routes. Updated alongside architectural changes per `docs/AI_RULES.md`.

---

## 1. Domain & Single-Origin Routing Contract

- **Production Origin:** `https://downlockhud.app` (static PWA shell + precached assets) and `https://downlockhud.app/api/*` (Cloudflare Worker API, tile proxies, WebSocket rooms, and SFU voice signaling), with `downlockhud.com` `301`-redirecting to `https://downlockhud.app` (and `https://wngman.app` temporarily accepted in Worker CORS/CSP during zero-outage domain cutover).
- **Staging Origin:** `https://staging.downlockhud.app` and `https://staging.downlockhud.app/api/*` (plus `https://staging.wngman.app` accepted in Worker CORS/CSP during domain cutover).
- **Zero Third-Party Browser Calls:** Every script, stylesheet, icon, PDF canvas worker, QR codec, and Leaflet map asset is self-hosted on the app origin over HTTPS port 443 under strict `script-src 'self'` CSP (zero `'unsafe-eval'`, zero `'wasm-unsafe-eval'`, zero inline `<script>`). Direct browser requests to external CDNs, OAuth providers, public weather/flight APIs, or external map tile hosts are strictly prohibited.

---

## 2. Vertical Feature Slice & Import Hierarchy

Frontend modules enforce strict downward-only imports (`app -> pages -> features -> entities -> shared`). Sibling `features/*` slices never import directly from one another.

```text
/
├── docs/                     # Living rules, system map, project index, runbooks, ADRs
├── public/                   # Manifest, _headers, icons, logo-dark.jpg, logo-light.jpg, divider graphic, FAA pack
├── scripts/                  # CI line-cap/brand/import/CSP guards, SW builder & scheduled FAA registry builder
├── src/
│   ├── app/                  # Boot entry, router, back-button sentinel, SW update banner
│   ├── pages/                # Page-level orchestrators (home + shift-board, overview, cowls, loto, library, etc.)
│   ├── features/             # Isolated capabilities (voice-dictation, camera-media, doc-viewer, toolkit, qr-sync,
│   │                         #   backup-io, weather-radar, crew-comms, device-guides)
│   ├── entities/             # Domain models & stores (aircraft, known-tails, profile, loto-config, home-workspace, docs, tasks, toolkit, weather)
│   └── shared/               # Design tokens & domain CSS, IDB/OPFS worker client, safe fetch, UI modals
└── worker/                   # Modular TypeScript Cloudflare Worker + SQLite Durable Objects
    ├── routes-*.ts           # /api/flight, /api/weather, /api/tiles, /api/voice, /api/crew, /api/admin
    ├── do-*.ts               # CrewRoomDO, StationHubDO, GlobalAdminDO
    └── auth.ts / types.ts    # Zod schemas, HMAC/PBKDF2/TOTP crypto, CORS, station helpers
```

---

## 3. Active Pages, Modals & Explicit Offline Tiers

| Surface / Page ID | UI Header (ALL CAPS) | Offline Tier | Primary Responsibilities & Key Controls |
| :--- | :--- | :--- | :--- |
| **App Shell** | `LEFT RAIL` + `BRAND BAR` | **Full Offline** (Crew `SYNC` **Hybrid**) | `RAIL CLOCK` (`tabular-nums` `MM/DD` UTC date + amber `HH:MMZ` UTC time + `HH:MM` local station time, `00:00Z` rollover), 3-letter `[STATION]` badge, `3px` amber active bar, `HOME`, `WEATHER`, `LOBBIES`, `LIBRARY`, `PROFILE`, contextual Crew-unlocked `SYNC` (`#btn-rail-sync`, 3s cooldown, zero Flight/Weather calls), up to 6 `A/C` tail tabs obeying strict 4-tier Dark Cockpit precedence (`1. RED` open safety > `2. AMBER` overdue timer pulse > `3. BLUE` unread Comms > `4. Unlit` nominal), and `HOME`-only `WHAT'S NEW`. |
| `page-home` | `HOME` | **Full Offline** (`LIVE BOARD` **Online-Only + Offline IDB Cache**) | Collapsible 2-tab `SHIFT BOARD` card (`LIVE BOARD` \| `BOARD PHOTO`, default collapsed on `LIVE BOARD`; `LIVE BOARD` displays `StationHubDO` 6h edit-only `LINE` / `HGR` rollup sorted `OTS -> HELP -> GREEN` + numeric tail order, Crew contributor overflow, 1-tap Left Rail open, Wide-Display inline reason vs. `<= 480px` lazy `STATUS DETAIL MODAL`, IndexedDB offline snapshot cache + Two-Display `"OFFLINE"` / `"LAST UPDATED HH:MMZ"` badge, and calm unlock prompt when `!isCrewUnlocked()`; `BOARD PHOTO` auto-expands on camera capture under `wngman/home-board/*`, single-row portrait `BOARD 1..N` tabs + `✕`, `PHOTO VIEWER`, independent `CLEAR`), unified `ADD AIRCRAFT (TAIL OR NOSE #)` live lookup (`891`/`N891`/`8918`/`N8918`/`8918Q`/`N8918Q` + `+` add, zero inline `✕`, 3-tier `CARRIER FILTER` with bottom `SHOW ALL CARRIERS` in mobile portrait), and separate compact headerless `NOTEPAD` card (Row 1 far-left `CAMERA` + conditional `CLEAR`, Zero-Shift Two-Stage Floating Dictation HUD, Row 2 `[INPUT] [MIC / HOLD: VOICE → NOTE] [+]`). |
| `page-overview` | `AIRCRAFT OVERVIEW` | **Hybrid** (`LINE`/`HGR`, Status & Timers **Full Offline + Crew Sync**; Live Flight **Crew-Gated Online**) | Two-Display Identity Bar splitting Primary (amber `TAIL` + always-clickable `>= 44×44 px` `FLEET TYPE` rendering plain borderless/caretless text when matched or `"SET FLEET ▾"` when blank) and Flags (`ETOPS` / `NON-ETOPS` toggle, 1-tap `LINE` / `HGR` toggle, and `700ms` hold 3-state `GREEN` / `HELP` / `OTS` button opening lazy `AIRCRAFT STATUS MODAL`), flight/gate/RON/ETA fields + `↻` refresh (Crew-QR-gated `/api/flight` with zero-401 manual fallback + Two-Display `"LIVE FLIGHT FEED"` / `"UNLOCK WITH CREW QR"` hint when `!isCrewUnlocked()`), 5-button grid (`COWLS / DOORS`, `QUICK REF`, `LOTO`, `TASKS` + `↩ UNDO`, `CREW COMMS`), unlabeled fixed non-scrolling `TOOL BAR` card (far-left Crew-synced Quick Ramp & Cure Timers Stopwatch `#btn-ac-timers` opening lazy `TIMERS` modal + `#1`–`#3` portrait / dynamic wide-display `BAR` icons + lazy `TOOL BAG` modal with automatic overflow safety net), hybrid compact headerless `NOTEPAD` card (passive `"HH:MMZ"` solo / `"[NAME] • HH:MMZ"` Crew stamps), and `turnId`-scoped safety-gated `CLOSE OUT & ARCHIVE LOCALLY` (clears timers, atomic cowl/door warning items + immediate `LIVE BOARD` removal). |
| `page-cowls` | *(Headerless `← [TAIL]`)* | **Full Offline** (Crew sync **Hybrid**) | Headerless non-sticky bold inline SVG `← [TAIL NUMBER]` + `⚙ CONFIG` bar; direct 1-tap state cards (`CLOSED` → red `OPEN / UNLATCHED` → green `CLOSED & LATCHED ✓` + left `✕` undo) with single-line ellipsis passive stamps (`"HH:MMZ"` solo / `"[NAME] • HH:MMZ"` Crew), coupled turbofan `FAN COWLS` / `FAN / CORE COWLS`, custom fleet-scoped doors, and `VERIFY ALL COWLS / DOORS LATCHED`. |
| `page-loto` | *(Headerless `← [TAIL]`)* | **Full Offline** (Crew sync **Hybrid**) | Headerless non-sticky bold inline SVG `← [TAIL NUMBER]` + `⚙ CONFIG` bar; OEM/Generic task-card `C/B` display (including CRJ `CBP-2 5E5` 3-part sub-grids), enlarged `C/B` & `LOTO` sections, auto-splitting 2-field manual entry, `HOLD: VOICE → LOTO` (Zero-Shift Two-Stage Floating Dictation HUD + `>= 60px` slide-to-cancel + unfocused Stage 2 editable `PANEL` / `GRID` / `DESCRIPTION` pre-filled by 3-stage dash-less OEM speech parser with zero `"FLT DECK"` false default), left `✕` instant delete, tap-to-verify green rows, single-line ellipsis passive stamps (`"HH:MMZ"` solo / `"[NAME] • HH:MMZ"` Crew), and `VERIFY ALL LOTO RESTORED`. |
| `page-routines` | *(Headerless `← [TAIL]`)* | **Full Offline** | Headerless non-sticky `← [TAIL NUMBER]` bar (no duplicate `LIBRARY` button); fleet-filtered personal task loader (`SORT: ATA` ↔ `SORT: A-Z` + inline `✕` search clear). Tapping a card snapshots `↩ UNDO`, applies steps, and returns to `AIRCRAFT OVERVIEW`. |
| `page-quickref` | *(Headerless `← [TAIL]`)* | **Full Offline** | Headerless non-sticky `← [TAIL NUMBER]` bar (no duplicate `LIBRARY` button); strictly fleet-matched local PDFs, images, and text Quick Ref cards (excludes `GENERAL` docs; `SORT: ATA` ↔ `SORT: A-Z` + inline `✕` search clear). |
| `page-library` | `LIBRARY` | **Full Offline** (`.zip` URL QR handoff **Online-Only** external browser open) | `DOCUMENTS` \| `TASKS` \| `TOOL BOX` single-row tabs, collapsible `LIBRARY .ZIP BACKUP` (`EXPORT LIBRARY` / `IMPORT LIBRARY` with 2-level folder round-trip & idempotent merge), `QR`-finder scan icon (offline `WNG*` payloads + IT-safe `https://.../*.zip` URL confirmation handoff), 4-tab `?` `LIBRARY GUIDE` (`CREATE` \| `IMPORT` \| `EXPORT` \| `SHARE`), collapsible `MY FLEETS` filter tabs, compact sticky `DOCUMENTS` search/breadcrumb bar (`+ NEW FOLDER`, `+ ADD HERE`, 3-state `VIEW: FOLDERS` → `VIEW: ATA` → `VIEW: A–Z`), decluttered 2-line tap-to-open rows (`PDF` / `IMG` / `CARD` badges + `•••` action sheet), `TASKS` `SORT: ATA` ↔ `SORT: A-Z`, and extensible `TOOL BOX` (`CONFIG` `BAR \| BAG \| BOX \| HIDE`, `#1..#N` `TOOL BAR ORDER` + `MOBILE BAR` badge, `HIDDEN TOOLS` drawer, and 9 lazy-loaded offline aviation tools). |
| `page-weather` | `WEATHER` | **Offline Read-Only** (Radar **Online-Only**) | 5 compact telemetry cards (`TEMPERATURE`, `HUMIDITY`, sustained `WIND` [`VRB`/`CALM`], `GUST` [`NONE`/`--`], `ALTIMETER`), `⚠ WX ALERT` banner, single-state amber `°F` & `MPH` toggles, circular `↻` refresh, 12-hour forecast (`LAST UPDATED - HH:MM`), and NEXRAD loop (`⌖` & `⏸`/`▶`, red-spectrum night filter in `RED` theme). |
| `page-lobbies` | `CREW LOBBIES` | **Online-Only** (Offline-safe gate) | Multi-group Crew QR & Backup Code unlock (`SHARE CREW QR`, `QR`-finder scan/switch icon, headerless `SWITCH CREW ACCESS GROUP?` confirm), amber grace banner, Apple-only `NOISE FILTER (VOICE ISOLATION)`, `FIND LOBBY` + inline `✕` clear, `★ FAVORITE LOBBIES`, `ACTIVE AT [STA]`, and `OPEN AIRCRAFT COMMS`. |
| `page-comms` | *(Headerless `← [TAIL / LOBBY]`)* | **Online-Only** | Headerless non-sticky top row combining optically centered bold inline SVG two-line `← [TAIL / LOBBY]` / `LEAVE ROOM` button with right-side `LIVE` / `CONNECTING...` / `OFFLINE` pill, grace banner, Cloudflare Realtime SFU + TURN audio, voice-gated auto-dismissing OLED `POCKET LOCK` (text-free colored flag, green talker readout, `700ms` hold-to-mute `SPEAKER`), single-row `CREW ROSTER (N)` & `SHIFT CHAT (CLEARS IN 10H)` headers, Zero-Shift Two-Stage Floating Dictation HUD (with live WebSocket disconnect guard on `SEND CHAT`), and single-row `[CHAT MESSAGE...] [SEND] [MIC / HOLD: VOICE → CHAT]` composer. |
| `page-profile` | `PROFILE` | **Full Offline** | 4-item unlock gate (2-line portrait / 1-line wider banner, `HOLD_CONFIRM_MS = 700` padlock hold unification, direct `OTHER COMMERCIAL` toggle, dedicated `ALL CARRIERS` top row), expandable `CERTIFICATIONS` wallet card (default `RUN / TAXI` + up to 7 custom cards behind `ADDITIONAL CARDS (N) ▾`, optional non-expiring blank dates, `1.586:1` 2-column `FRONT` & `BACK` OPFS scanner, zero Left Rail expiry dot), browser-only `INSTALL FULL SCREEN APP` (hidden in standalone PWA), `TRY SPLIT SCREEN MODE`, single-row `DARK \| LIGHT \| RED` theme switcher & rail controls, Wide-Display `UI SCALE` (`13.5px` mobile-portrait lock), `DEVICE PERMISSIONS`, `.json` Export/Import, `PRIVACY & HOW IT WORKS`, `COPY DIAGNOSTICS`, and 30-day `LOCAL WORK HISTORY`. |
| `page-feedback` | `FEEDBACK & SUPPORT` | **Online-Only** | 3-tab form (`FEEDBACK` 5-star ratings, `REPORT BUG` severity, `FEATURE REQUEST`) via `/api/feedback`. |
| `page-admin` | `OWNER ADMIN PANEL` | **Online-Only** | Hidden behind 5-tap version trigger + Owner 3-factor check (`EMAIL` + `PASSWORD` + 6-digit TOTP). 2×2 mobile-portrait / 1×4 landscape & iPad top tab grid: Feedback Inbox, Flight API Quota (`5,000,000` ceiling), Costs Ledger, and `CREW QR & SECURITY` (`CREW GROUPS` expandable Group Detail Pages + `SEND TEMPLATE` & `SEND TO CONTACTS`). |
| **Shared Modals** | `VIEWERS, TOOLS & GUIDES` | **Full Offline** | `GLOBAL 5-SECOND ↩ UNDO TOAST` (`#wngman-undo-toast`, right-of-rail above modal z-index, `"REMOVING • 5S"` + ellipsis title + `3px` shrinking bar + 1-tap `↩ UNDO`, single-level queue & Flush-on-Proceed), lazy-loaded `TIMERS` modal (`max 5` UTC `endsAt` countdown / pulsing red `+HH:MM:SS` overdue timers), `FLOATING DICTATION HUD` (Stage 1 non-blocking fixed live readout -> lazy-loaded unfocused Stage 2 review/edit/confirm card across `ADD NOTE`, `SEND CHAT`, and `PANEL`/`GRID`/`DESCRIPTION` `ADD LOTO`), lazy-loaded `AIRCRAFT STATUS MODAL` (`GREEN / NORMAL` auto-clear, `HELP`, `OTS`, 5 preset reason chips, 20-char custom note, `CANCEL` / `SAVE`), lazy-loaded `STATUS DETAIL MODAL` (`<= 480px` `LIVE BOARD` status/reason/actor/UTC readout + `CLOSE` / `OPEN AIRCRAFT`), `CAMERA` (`100dvh` rear capture + `FLASHLIGHT` + `capturedAt` UTC), lazy-loaded zoomable `PHOTO VIEWER` (`MARKUP` Red/Amber `<canvas>` flattening to OPFS + persistent non-destructive `STAMP` Tail/Station/UTC export watermark), `WALLET CARD SCANNER`, lazy `ADD / EDIT CERTIFICATION CARD`, `DOCUMENT VIEWER` (PDF `PG X / N` jump, `⤒` top, `🔍` amber text search, and `lastPage` resume), lazy `TOOL BAG` & 9 lazy-loaded self-explanatory tool modals (`TORQUE`, `UNITS`, `DRILL / FRAC`, `MIX RATIO`, `LEAK RATE`, `ELECTRICAL`, `HARDWARE`, `SHEET METAL`, `DENSITY ALT`), `ADD / EDIT LOCAL DOCUMENT`, `NEW / EDIT PERSONAL TASK`, `LIBRARY GUIDE` (4-tab `CREATE` \| `IMPORT` \| `EXPORT` \| `SHARE`), `DOCUMENT / FOLDER ACTIONS` & `MOVE TO FOLDER` sheets, 2-tab `LOTO CONFIG`, expanded `QR SHARE & PC PRINT` (`PRINT QR`, `COPY QR IMAGE`, `SAVE QR PNG`, `DONE` + Admin backup-code print toggle) / `QR SCAN` (`WNGTASK2:`, `WNGDOC2:`, `WNGLOTO2:`, `WNGCREW2:`, and external `https://.../*.zip` confirm modal), lazy `WHAT'S NEW` & guide modals, and headerless confirmation dialogs. |

---

## 4. On-Device Storage Architecture (100% Local — Zero Cloud Storage)

### 4.1 IndexedDB (`wngman_db_v2` — Preserved for Zero-Data-Loss Compatibility)

| Object Store | Key Path | Contents & Lifecycle |
| :--- | :--- | :--- |
| `profile_prefs` | `key` | `"singleton"`: Permanent anonymous `deviceId`, mechanic identity (`lastName`, `firstInitial`, `station`), `myFleets`, optional local-only `carrierFilter[]`, `certifications[]` (built-in `run-taxi` + up to 7 custom cards) + mirrored `runTaxiExp`, `photoStampEnabled`, UI `theme` (`"dark"` \| `"light"` \| `"red"`)/scale/rail flags, weather units, signed `crewToken`, opaque `crewGroupId`, `crewGraceExpiresAt`, and `lastDeviceCheckinAt`. `"tool_layout_v1"`: Extensible mechanic tool layout (`{ barIds, bagIds, hiddenIds }`, default blank, synced in `.json` Workspace Export/Import). |
| `known_tails` | `tail` | Persistent IT-safe local aircraft memory (`{ tail, etops, fleetOverride, updatedAt }`). Automatically recalls `ETOPS` and manual fleet overrides across future turns; included in `.json` Workspace Export/Import. |
| `aircraft_tabs` | `id` | Up to 6 active aircraft workspaces (`tail`, `fleet`, `etops`, `area` [`"LINE"` \| `"HGR"`], `boardStatus` [`"GREEN"` \| `"HELP"` \| `"OTS"`], `statusReason`, `statusUpdatedBy`, `statusUpdatedAt`, `lastActionAt`, flight/gate/RON/ETA/status, `timers[]` [max 5 `{ id, label, endsAt, durationSec, createdBy }`], `loto[]` [`{ openedBy?, updatedBy?, updatedAt? }`], `cowlDoorStates{}`, `cowlDoorMeta{}` [`{ openedBy?, updatedBy?, updatedAt? }`], `openedHistory[]`, `notes[]` [`{ openedBy?, updatedBy?, updatedAt? }`], `photos[]`, `undoStack[]`). |
| `home_workspace` | `id` | `"singleton"`: General shift `NOTEPAD` checklist `notes[]` + `photos[]` (`wngman/home-photos/*`) AND independent 2-tab `SHIFT BOARD` metadata (`boardPhotos[]`, `boardExpanded`, `boardActivePhotoId`, `boardActiveTab`). `"live_board:<GROUP_ID>:<ICAO>"`: Group- & station-isolated offline `LIVE BOARD` snapshot cache (purged automatically on Crew Group switches / revocation). |
| `docs_meta` | `id` | Metadata for local `LIBRARY` PDFs, images, and text Quick Ref cards (`title`, `ataChapter`, `isGeneral`, `effectivity[]`, `folderId`, `pinned`, additive PDF `lastPage`, `opfsPath`, `sha256`, `fileSize`). |
| `doc_folders` | `id` | 2-level scope-agnostic custom `LIBRARY -> DOCUMENTS` folders (`{ id, name, parentId: string \| null, createdAt, updatedAt }`; max depth 2 `ROOT -> FOLDER -> SUBFOLDER`, included in `.zip` `EXPORT LIBRARY` / `IMPORT LIBRARY`). |
| `task_templates` | `id` | Personal `TASKS` records (`title`, `ataChapter`, `allFleets`, `effectivity[]`, `lotoSteps[]`, `cowlSteps[]`, `noteSteps[]` — zero AMM reference fields). |
| `loto_config` | `id` | `cbDisplayFormat` (`"oem"` \| `"generic"`, default `"oem"`), 5 built-in `LOTO` action types (`C/B`, `PIN`, `SWITCH`, `VALVE`, `TAG`) + custom types, optional custom fields (default `[]`), and custom fleet-scoped `COWLS / DOORS` definitions (default `[]`). |
| `weather_cache` | `station` | Last fetched METAR, alerts, 12-hour forecast, coordinates, and `fetchedAt` timestamp for offline `LAST UPDATED - HH:MM` rendering. |
| `lobby_favorites` | `roomId` | Up to 15 starred (`★`) station lobbies plus per-room `lastReadTs` markers. |
| `work_history` | `id` | Closed-out tail summaries (`tail`, `station`, `dateKey` `MM/DD/YY`, `closedAt`); auto-purges entries older than 30 days on boot and closeout. |

### 4.2 Origin Private File System (`OPFS` `/wngman/*` — Preserved for Zero-Data-Loss Compatibility)

- `/wngman/home-board/<photoId>.<ext>` — Compressed `SHIFT BOARD` multi-photo images; deleted immediately on per-photo `✕` / `PHOTO VIEWER` `DELETE` or `SHIFT BOARD` `CLEAR` (completely independent of `home-photos`).
- `/wngman/home-photos/<photoId>.<ext>` — Compressed `HOME` `NOTEPAD / PHOTOS` images; deleted on thumbnail `✕` or `NOTEPAD / PHOTOS` `CLEAR`.
- `/wngman/ac-photos/<acId>/<photoId>.<ext>` — Tail-scoped local photos; purged immediately on thumbnail `✕`, aircraft `CLEAR`, or `CLOSE OUT & ARCHIVE LOCALLY`.
- `/wngman/wallet/<cardId>/front.webp` & `/wngman/wallet/<cardId>/back.webp` (plus seamless legacy read/delete fallback for `/wngman/run-taxi/front.webp` & `back.webp`) — Cropped `1.586:1` local `CERTIFICATIONS` wallet-card scans; purged immediately on per-side delete, custom-card delete, or `CLEAR LOCAL STORAGE`, and never serialized into `.json` or transmitted over the network.
- `/wngman/library-docs/<docId>.<ext>` — Local PDF and image binaries; deleted immediately when the parent `LIBRARY` item is deleted, and bundled during `.zip` `EXPORT LIBRARY`.

---

## 5. Single-Origin Worker Routes (`downlockhud.app/api/*`) & Durable Objects

| Route | Auth Gate | Backing Service / Cache Strategy |
| :--- | :--- | :--- |
| `GET /api/health` | Public (Origin-checked) | Returns Worker build version and service readiness (zero secrets exposed). |
| `GET /api/faa-shard/:prefix` | Public (Origin-checked) | Serves edge-cached (`max-age=86400`) General Aviation `N`-number lookup shards built by `.github/workflows/faa-registry.yml`. |
| `GET /api/flight` | **Crew Token (Fail-Closed)** | Enforces `verifyCrewRequest` (active + in-window grace tokens) & NAT-safe `groupId:deviceId` rate limits BEFORE flight Edge Cache (`5m` tail / `15m` airport FIDS board), 60s isolate + Edge Cache `api-settings` lookup (busted immediately on Admin `/api/admin/api-settings` writes), `FLIGHT_API_MIN_INTERVAL_MS` (`1100ms` default) + monthly quota cap, request coalescing, and FlightAware fallback (`0` DO/upstream reads on `401`/`403`). |
| `GET /api/weather` | Public (Origin-checked) | Proxies `aviationweather.gov` METAR + `api.weather.gov` alerts/hourly forecast with `15m` Edge Cache + `stale-if-error`. |
| `GET /api/tiles/base/:z/:x/:y` | Public (Origin-checked) | Proxies OpenStreetMap base tiles through `7-day` Cloudflare Edge Cache to prevent corporate NAT `429` blocks. |
| `GET /api/tiles/nexrad/:frame/:z/:x/:y` | Public (Origin-checked) | Proxies Iowa Mesonet NEXRAD radar tiles through `2-minute` Cloudflare Edge Cache. |
| `POST /api/crew/unlock` | Invite QR / Backup Code | Verifies signed `WNGCREW2:` payload or normalized `backupCode` (per-IP 5-fail 15m `429` lockout, `blockOverLimit`, side-effect-free group-switch preflight); issues `{ role: "crew", g, v, deviceId, iat }` + `{ isGrace, graceExpiresAt }`. |
| `POST /api/crew/checkin` | **Crew Token (Fail-Closed)** | 24-hour throttled active-device heartbeat updating rolling 30-day unique devices (`crew_group_devices`) in `GlobalAdminDO`. |
| `GET /api/room/status` | **Crew Token (Fail-Closed)** | Verifies group/grace access via 30s group-policy cache; queries `StationHubDO` (`hub:<GROUP_ID>:<ICAO>`) with `(groupId, station)` `3s` Edge Cache + per-caller grace metadata. |
| `GET /api/aircraft/board` | **Crew Token (Fail-Closed)** | Verifies group/grace access and NAT-safe `deviceId` rate limits; serves `StationHubDO` (`hub:<GROUP_ID>:<ICAO>`) `LIVE BOARD` rollup with 6-hour edit-only inactivity auto-prune, proxy-safe `3s` internal Edge Cache, and `Cache-Control: private, no-store` HTTP responses. |
| `GET /api/room/ws` | **Crew Token (Fail-Closed)** | Upgrades to hibernating WebSocket in `CrewRoomDO` (`lobby:<GROUP_ID>:<ICAO>:<NAME>` or `ac:<GROUP_ID>:<ICAO>:<TAIL>`); 30s active-socket policy re-check (`4403` live ejection), 10h chat wipe, 14h idle cleanup. |
| `POST /api/aircraft/:action` | **Crew Token (Fail-Closed)** | Group-isolated HTTP join/update/closeout routes for `CrewRoomDO` (`ac:<GROUP_ID>:<ICAO>:<TAIL>`) with `deviceId`-keyed NAT-safe rate limiting. |
| `POST /api/voice/*` | **Crew Token (Fail-Closed)** | Proxies Cloudflare Realtime SFU and TURN credentials over port 443 with `deviceId`-keyed NAT-safe rate limits and SDP sanitization. |
| `POST /api/feedback` | Public (Rate-limited) | Stores sanitized feedback, bug reports, and feature requests in `GlobalAdminDO`. |
| `POST /api/admin/login` & `/api/admin/*` | **Owner 3FA (Fail-Closed)** | Verifies allowlisted `EMAIL` + PBKDF2 `PASSWORD` + RFC 6238 `TOTP`; gates Feedback Inbox, Flight API settings (`5,000,000` ceiling), Costs Ledger, multi-group `/api/admin/crew-groups*` (private labels/contacts/notes), and `/api/admin/send-template`. |

---

## 6. Cross-Cutting Safety & Corporate IT Invariants

1. **Captive-Portal & "Lie-Fi" Shield:** Every client `fetch()` uses an 8-second `AbortController` timeout and verifies HTTP `200` plus `Content-Type: application/json` (or `image/png` on map tiles) before parsing or caching.
2. **Polite Hardware Lifecycle:** Camera and microphone streams activate strictly on explicit user tap/hold, reset `torch` (`FLASHLIGHT`), and invoke `track.stop()` immediately when capture, QR scan, or voice participation ends.
3. **Installed PWA Back-Button Lock:** `popstate` closes open modals first, steps sub-pages back to their parent page second, returns top-level pages to `HOME` third, and re-arms a root history sentinel on `HOME` so repeated Back presses never exit the standalone app.

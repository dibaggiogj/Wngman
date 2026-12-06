# MX Wngman — System Architecture & Storage Map

> **Living Context Anchor:** Authoritative map of **MX Wngman** (`wngman.app`) pages, offline tiers, on-device storage stores, and single-origin Cloudflare Worker routes. Updated alongside architectural changes per `docs/AI_RULES.md`.

---

## 1. Domain & Single-Origin Routing Contract

- **Production Origin:** `https://wngman.app` (static PWA shell + precached assets) and `https://wngman.app/api/*` (Cloudflare Worker API, tile proxies, WebSocket rooms, and SFU voice signaling).
- **Staging Origin:** `https://staging.wngman.app` and `https://staging.wngman.app/api/*`.
- **Zero Third-Party Browser Calls:** Every script, stylesheet, icon, PDF canvas worker, `/ocr/*` WASM + compact English traineddata pack, QR codec, and Leaflet map asset is self-hosted on the app origin over HTTPS port 443 (`script-src 'self' 'wasm-unsafe-eval'` isolated WASM CSP pilot on `staging`; never `'unsafe-eval'`). Direct browser requests to external CDNs, OAuth providers, public weather/flight APIs, or external map tile hosts are strictly prohibited.

---

## 2. Vertical Feature Slice & Import Hierarchy

Frontend modules enforce strict downward-only imports (`app -> pages -> features -> entities -> shared`). Sibling `features/*` slices never import directly from one another.

```text
/
├── docs/                     # Living rules, system map, project index, runbooks, ADRs
├── public/                   # Manifest, icons, logo-dark.jpg, logo-light.jpg, divider graphic, FAA pack
├── scripts/                  # CI line-cap/brand/import guards & scheduled FAA registry builder
├── src/
│   ├── app/                  # Boot entry, router, back-button sentinel, SW update banner
│   ├── pages/                # Page-level orchestrators (home, overview, cowls, loto, weather, etc.)
│   ├── features/             # Isolated capabilities (voice-mx, camera-capture, pdf-viewer, qr-codec,
│   │                         #   comms-room, sfu-voice, pocket-lock, task-builder, library-zip, admin)
│   ├── entities/             # Domain models & stores (aircraft, known-tails, profile, loto-config, docs)
│   └── shared/               # Design tokens & domain CSS, IDB/OPFS worker client, safe fetch, UI modals
└── worker/                   # Modular TypeScript Cloudflare Worker + SQLite Durable Objects
    ├── routes/               # /api/flight, /api/weather, /api/tiles, /api/voice, /api/auth, /api/admin
    ├── durable-objects/      # CrewRoomDO, StationHubDO, GlobalAdminDO
    └── shared/               # Zod schemas, HMAC/PBKDF2/TOTP crypto, CORS, station & fleet normalizers
```

---

## 3. Active Pages, Modals & Explicit Offline Tiers

| Surface / Page ID | UI Header (ALL CAPS) | Offline Tier | Primary Responsibilities & Key Controls |
| :--- | :--- | :--- | :--- |
| **App Shell** | `LEFT RAIL` + `BRAND BAR` | **Full Offline** | Dual UTC/local `RAIL CLOCK`, 3-letter `[STATION]` badge, `HOME`, `WEATHER`, `LOBBIES`, `LIBRARY`, `PROFILE`, visual-only `↻ SYNC`, up to 6 `A/C` tail tabs (green/red safety dot + blue unread flash), and `HOME`-only `WHAT'S NEW`. |
| `page-home` | `HOME` | **Full Offline** (Flight auto-fill **Hybrid**; `/ocr/` **Full Offline** once cached) | `ADD A/C` by full US `N`-number or 3–4 digit nose prefix (3-tier carrier-filtered offline FAA Commercial Pack + GA shards), `SCAN` (`HOME SMART CAMERA`: `AUTO` live `WNGASSN1:`/`WNGTAIL1:` QR + Smart OCR, `QR ONLY`, learned `HOME` board formats, `+ LEARN NEW FORMAT` -> Multi-Aircraft Confirm Sheet with in-modal format switcher), and unified `NOTEPAD / PHOTOS` card (untouched `STANDARD` camera). |
| `page-overview` | `AIRCRAFT OVERVIEW` | **Hybrid** | Tail header (`ETOPS ✓` / `NON-ETOPS` local memory toggle + `SET FLEET ▾`), flight/gate/RON/ETA fields + `↻` refresh, 5-button grid (`COWLS / DOORS`, `QUICK REF`, `LOTO`, `TASKS` + `↩ UNDO`, `CREW COMMS`), hybrid `NOTEPAD / PHOTOS`, and safety-gated `CLOSE OUT & ARCHIVE LOCALLY`. |
| `page-cowls` | `COWLS / DOORS` | **Full Offline** (Crew sync **Hybrid**) | Direct 1-tap state cards (`CLOSED` → red `OPEN / UNLATCHED` → green `CLOSED & LATCHED ✓` + left `✕` undo). Coupled turbofan `FAN COWLS` / `FAN / CORE COWLS` (or GA `ENGINE COWLS`), 737 `FWD E/E DOOR` & `MAIN E/E DOOR` defaults, fleet custom cards, `⚙ CONFIG`, and `VERIFY ALL COWLS / DOORS LATCHED`. |
| `page-loto` | `LOTO STATUS` | **Full Offline** (Crew sync **Hybrid**) | Fleet/OEM-adaptive task-card `C/B` display (`panel_grouped` & `inline_table`, native `NUMBER`/`FIN`/`ID` column gating via `DISPLAY COMPONENT ID`), enlarged `C/B` & `LOTO` sections, 3-tap `PASTE LOTO`, `HOLD: VOICE → LOTO`, left `✕` instant delete, tap-to-verify green rows, `⚙ CONFIG`, and `VERIFY ALL LOTO RESTORED`. |
| `page-routines` | `TASKS` | **Full Offline** | Fleet-filtered personal task loader (`ATA TREE` / `A–Z`). Tapping a card snapshots `↩ UNDO`, applies `LOTO` + `COWLS / DOORS` + `NOTE` actions, and returns to `AIRCRAFT OVERVIEW`. |
| `page-quickref` | `QUICK REF` | **Full Offline** | Strictly fleet-matched local PDFs, images, and text Quick Ref cards (excludes `GENERAL` docs). |
| `page-library` | `LIBRARY` | **Full Offline** (`/ocr/` **Full Offline** once cached) | `DOCUMENTS` tab (OPFS PDFs, images, text cards, `.zip` `EXPORT LIBRARY` / `IMPORT LIBRARY`), `ASSIGNMENT QR` launcher, and `TASK BUILDER` tab (`LOTO | COWLS / DOORS | NOTE` step pill, `SCAN LOTO` + `PASTE LOTO`, `+ NEW TEMPLATE`, `SCAN QR`). |
| `page-board-qr` | `ASSIGNMENT QR GENERATOR` | **Full Offline** (RAM-Only) | Pre-unlock ready-room `#board-qr` tool (`FULL BOARD (LINE RON)` Excel TSV/CSV + column overrides & `PER-TAIL CARDS (HANGAR RON)`, Base45 + V1–26 Alphanumeric QR, `COPY QR IMAGE`, `SAVE PNG`, `PRINT QR SHEET`, `CLEAR BOARD`). |
| `page-weather` | `WEATHER` | **Offline Read-Only** (Radar **Online-Only**) | Home-station METAR metrics, `⚠ WX ALERT` banner, `°F`/`°C` & `MPH`/`KT` toggles, 12-hour forecast (`LAST UPDATED - HH:MM` offline), and interactive pan/zoom NEXRAD loop with `PAUSE`/`PLAY` and `RE-CENTER`. |
| `page-lobbies` | `CREW LOBBIES` | **Online-Only** | Crew QR unlock (`SCAN CREW QR` / `SHARE CREW QR`), station-isolated `FIND LOBBY` search/create, `★ FAVORITE LOBBIES` (max 15), `ACTIVE AT [STA]`, `OPEN AIRCRAFT COMMS`, and `IPAD NOISE FILTER`. |
| `page-comms` | `CREW COMMS` | **Online-Only** | Cloudflare Realtime SFU + TURN audio (`JOIN VOICE`, `HOT MIC`, `SPEAKER`, `HOLD TO TALK (PTT)`), OLED `POCKET LOCK`, tap-to-mute `CREW ROSTER`, and 10h ephemeral chat with `HOLD: VOICE → TEXT`. |
| `page-profile` | `PROFILE` | **Full Offline** (OCR pre-cache **Hybrid**) | Mandatory 4-item unlock gate (`LAST NAME`, `FIRST INITIAL`, `HOME STATION`, `MY FLEETS`), `RUN / TAXI EXPIRATION` + `FRONT`/`BACK` wallet-card scanner, `INSTALL FULL SCREEN APP`, `TRY SPLIT SCREEN MODE`, theme/rail/scale controls, `DEVICE PERMISSIONS`, `DOWNLOAD OFFLINE OCR ENGINE` (`wngman-ocr-v1`), `.json` Workspace Export/Import, `PRIVACY & HOW IT WORKS`, `COPY DIAGNOSTICS`, and 30-day date-grouped `LOCAL WORK HISTORY`. |
| `page-feedback` | `FEEDBACK & SUPPORT` | **Online-Only** | 3-tab form (`FEEDBACK` 5-star ratings, `REPORT BUG` severity, `FEATURE REQUEST`) via `/api/feedback`. |
| `page-admin` | `ADMIN PANEL` | **Online-Only** | Hidden behind 5-tap version trigger + Owner 3-factor check (`EMAIL` + `PASSWORD` + 6-digit TOTP). Manages Feedback Inbox, Flight API Quota/Settings, Costs Ledger, and 1-Tap Crew QR Rotation. |
| **Shared Modals** | `VIEWERS & GUIDES` | **Full Offline** | `CAMERA` (`100dvh` rear `STANDARD` capture), `HOME SMART CAMERA` & `LOTO SMART CAMERA` (`100dvh` mode dropdown + `FROM PHOTO / SCREENSHOT`), `LEARN NEW FORMAT` (`HOME` & `LOTO` scopes, RAM-only sample, zero photo retention), `PHOTO VIEWER`, `WALLET CARD SCANNER`, `DOCUMENT VIEWER`, `LOTO CONFIG` (`LOTO ITEMS` \| `COWLS / DOORS` \| `LOTO FORMATS` + `HOME BOARD FORMATS`), `PASTE LOTO` (`FORMAT: AUTO` + `⚙ FORMATS`), `QR SHARE` / `QR SCAN` (`WNGTASK2:`, `WNGDOC2:`, `WNGLOTO2:`, `WNGFMT1:`, `WNGCREW2:`), `WHAT'S NEW`, and confirmation/guide dialogs (heavy modals lazy-split & SW-precached; `/ocr/*` cached separately in `wngman-ocr-v1`). |

---

## 4. On-Device Storage Architecture (100% Local — Zero Cloud Storage)

### 4.1 IndexedDB (`wngman_db_v2`)

| Object Store | Key Path | Contents & Lifecycle |
| :--- | :--- | :--- |
| `profile_prefs` | `key` | Mechanic identity (`lastName`, `firstInitial`, `station`), `myFleets`, optional local-only `carrierFilter[]`, `runTaxiExp`, UI theme/scale/rail flags, weather units, and signed `crewToken`. |
| `known_tails` | `tail` | Persistent IT-safe local aircraft memory (`{ tail, etops, fleetOverride, updatedAt }`). Automatically recalls `ETOPS ✓` and manual fleet overrides across future turns; included in `.json` Workspace Export/Import. |
| `aircraft_tabs` | `id` | Up to 6 active aircraft workspaces (`tail`, `fleet`, `etops`, flight/gate/RON/ETA/status, `loto[]`, `cowlsDoors{}`, `openedHistory[]`, `notes[]`, `photoIds[]`, `undoStack[]`). |
| `home_workspace` | `id` | General shift `NOTEPAD` checklist items and local `photoIds[]` metadata for `HOME`. |
| `docs_meta` | `id` | Metadata for local `LIBRARY` PDFs, images, and text Quick Ref cards (`title`, `ataChapter`, `isGeneral`, `effectivity[]`, `opfsPath`, `sha256`, `fileSize`). |
| `task_templates` | `id` | Personal `TASK BUILDER` templates (`title`, `ataChapter`, `effectivity[]`, `lotoSteps[]`, `cowlDoorSteps[]`, `noteSteps[]` — zero AMM reference fields). |
| `loto_config` | `id` | Custom/default `C/B` & `LOTO` action types, `displayComponentId` flag (default `false`), optional custom fields, custom `LotoFormatProfile[]` + per-manufacturer `activeFormatsByMfr` map, learned `HomeBoardFormatProfile[]` (`homeFormats`), and fleet-scoped `COWLS / DOORS` custom door/panel definitions. |
| `weather_cache` | `station` | Last fetched METAR, alerts, 12-hour forecast, coordinates, and `fetchedAt` timestamp for offline `LAST UPDATED - HH:MM` rendering. |
| `lobby_favorites` | `roomId` | Up to 15 starred (`★`) station lobbies plus per-room `lastReadTs` markers. |
| `work_history` | `id` | Closed-out tail summaries (`tail`, `station`, `dateKey` `MM/DD/YY`, `closedAt`); auto-purges entries older than 30 days on boot and closeout. |

### 4.2 Origin Private File System (`OPFS` via Dedicated Web Worker, IDB ArrayBuffer Fallback)

- `/wngman/home-photos/<photoId>.webp` — Compressed `HOME` shift photos; deleted on thumbnail `✕` or `HOME` `CLEAR`.
- `/wngman/ac-photos/<acId>/<photoId>.webp` — Tail-scoped local photos; purged immediately on thumbnail `✕`, aircraft `CLEAR`, or `CLOSE OUT & ARCHIVE LOCALLY`.
- `/wngman/run-taxi/front.webp` & `/wngman/run-taxi/back.webp` — Cropped local wallet-card scans; never transmitted over the network.
- `/wngman/library-docs/<docId>.<ext>` — Local PDF and image binaries; deleted immediately when the parent `LIBRARY` item is deleted, and bundled during `.zip` `EXPORT LIBRARY`.

---

## 5. Single-Origin Worker Routes (`wngman.app/api/*`) & Durable Objects

| Route | Auth Gate | Backing Service / Cache Strategy |
| :--- | :--- | :--- |
| `GET /api/health` | Public (Origin-checked) | Returns Worker build version and service readiness (zero secrets exposed). |
| `GET /api/faa-shard/:prefix` | Public (Origin-checked) | Serves edge-cached (`max-age=86400`) General Aviation `N`-number lookup shards built by `.github/workflows/faa-registry.yml`. |
| `GET /api/flight` | Public (Origin-checked) | Checks Cloudflare Edge Cache (`5m` tail / `15m` airport FIDS board) first, enforces `FLIGHT_API_MIN_INTERVAL_MS` (`1100ms` default) + monthly quota cap, coalesces concurrent requests, and falls back to FlightAware if configured. |
| `GET /api/weather` | Public (Origin-checked) | Proxies `aviationweather.gov` METAR + `api.weather.gov` alerts/hourly forecast with `15m` Edge Cache + `stale-if-error`. |
| `GET /api/tiles/base/:z/:x/:y` | Public (Origin-checked) | Proxies OpenStreetMap base tiles through `7-day` Cloudflare Edge Cache to prevent corporate NAT `429` blocks. |
| `GET /api/tiles/nexrad/:frame/:z/:x/:y` | Public (Origin-checked) | Proxies Iowa Mesonet NEXRAD radar tiles through `2-minute` Cloudflare Edge Cache. |
| `POST /api/auth/crew-unlock` | Invite / QR Signature | Verifies signed Crew QR payload or backup invite code against current `crewInviteVersion`; issues indefinite HMAC `crewToken` (valid until rotated in Admin). |
| `GET /api/room/status` | **Crew Token (Fail-Closed)** | Queries `StationHubDO` (`hub:<ICAO>`) with `3s` Edge Cache; returns `FAVORITE` + `ACTIVE` station lobbies (max 50, 30-day idle auto-prune) and open tail counts. |
| `GET /api/room/ws` | **Crew Token (Fail-Closed)** | Upgrades to hibernating WebSocket in `CrewRoomDO` (`lobby:<ICAO>:<NAME>` or `ac:<ICAO>:<TAIL>`); 10h chat auto-wipe and 14h stale aircraft room wipe. |
| `POST /api/aircraft/:action` | **Crew Token (Fail-Closed)** | HTTP fallback/join/closeout routes for `CrewRoomDO` shared tail state (`FLIGHT`, `GATE`, `RON`, `ETA`, `ETOPS`, `FLEET`, `LOTO`, `COWLS / DOORS`, `NOTEPAD`). |
| `POST /api/voice/*` | **Crew Token (Fail-Closed)** | Proxies Cloudflare Realtime SFU (`/session`, `/tracks/new`, `/renegotiate`, `/tracks/close`) and short-lived TURN credentials (`/turn`) over port 443 with SDP sanitization. |
| `POST /api/feedback` | Public (Rate-limited) | Stores sanitized feedback, bug reports, and feature requests in `GlobalAdminDO`. |
| `POST /api/admin/unlock` & `/api/admin/*` | **Owner 3FA (Fail-Closed)** | Verifies allowlisted `EMAIL` + PBKDF2 `PASSWORD` + RFC 6238 `TOTP` code against Worker secrets; gates Feedback Inbox, Flight API settings, Costs Ledger, and Crew QR Rotation. |

---

## 6. Cross-Cutting Safety & Corporate IT Invariants

1. **Captive-Portal & "Lie-Fi" Shield:** Every client `fetch()` uses an 8-second `AbortController` timeout and verifies HTTP `200` plus `Content-Type: application/json` (or `image/png` on map tiles) before parsing or caching.
2. **Polite Hardware Lifecycle:** Camera and microphone streams activate strictly on explicit user tap/hold and invoke `track.stop()` immediately when capture, QR scan, or voice participation ends.
3. **Installed PWA Back-Button Lock:** `popstate` closes open modals first, steps sub-pages back to their parent page second, returns top-level pages to `HOME` third, and re-arms a root history sentinel on `HOME` so repeated Back presses never exit the standalone app.

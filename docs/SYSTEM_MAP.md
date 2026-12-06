# MX Wngman — System Architecture & Storage Map

> **Living Context Anchor:** Authoritative map of **MX Wngman** (`wngman.app`) pages, offline tiers, on-device storage stores, and single-origin Cloudflare Worker routes. Updated alongside architectural changes per `docs/AI_RULES.md`.

---

## 1. Domain & Single-Origin Routing Contract

- **Production Origin:** `https://wngman.app` (static PWA shell + precached assets) and `https://wngman.app/api/*` (Cloudflare Worker API, tile proxies, WebSocket rooms, and SFU voice signaling).
- **Staging Origin:** `https://staging.wngman.app` and `https://staging.wngman.app/api/*`.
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
│   ├── features/             # Isolated capabilities (voice-dictation, camera-media, doc-viewer, qr-sync,
│   │                         #   backup-io, weather-radar, crew-comms, device-guides)
│   ├── entities/             # Domain models & stores (aircraft, known-tails, profile, loto-config, home-workspace, docs, tasks, weather)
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
| **App Shell** | `LEFT RAIL` + `BRAND BAR` | **Full Offline** | Dual UTC/local `RAIL CLOCK`, 3-letter `[STATION]` badge, `HOME`, `WEATHER`, `LOBBIES`, `LIBRARY`, `PROFILE`, visual-only `↻ SYNC`, up to 6 `A/C` tail tabs (green/red safety dot + blue unread flash), and `HOME`-only `WHAT'S NEW`. |
| `page-home` | `HOME` | **Full Offline** (Flight auto-fill **Hybrid**) | Collapsible camera-only multi-photo `SHIFT BOARD` window (`wngman/home-board/*`, slim empty bar, auto-expand on capture, `BOARD 1..N` tabs, zoomable `PHOTO VIEWER`, independent `✕` & `CLEAR`), `ADD A/C` by full US `N`-number or 3–4 digit nose prefix (3-tier carrier-filtered offline FAA Commercial Pack + GA shards), and separate `NOTEPAD / PHOTOS` card. |
| `page-overview` | `AIRCRAFT OVERVIEW` | **Hybrid** | Tail header (`ETOPS` / `NON-ETOPS` local memory toggle + `SET FLEET ▾`), flight/gate/RON/ETA fields + `↻` refresh, 5-button grid (`COWLS / DOORS`, `QUICK REF`, `LOTO`, `TASKS` + `↩ UNDO`, `CREW COMMS`), hybrid `NOTEPAD / PHOTOS`, and safety-gated `CLOSE OUT & ARCHIVE LOCALLY`. |
| `page-cowls` | `COWLS / DOORS` | **Full Offline** (Crew sync **Hybrid**) | Direct 1-tap state cards (`CLOSED` → red `OPEN / UNLATCHED` → green `CLOSED & LATCHED ✓` + left `✕` undo). Coupled turbofan `FAN COWLS` / `FAN / CORE COWLS` (or GA `ENGINE COWLS`), custom fleet-scoped door/panel cards (empty default `[]`), `⚙ CONFIG`, and `VERIFY ALL COWLS / DOORS LATCHED`. |
| `page-loto` | `LOTO STATUS` | **Full Offline** (Crew sync **Hybrid**) | OEM/Generic task-card `C/B` display (`panel_grouped` & `inline_table`, zero ID column), enlarged `C/B` & `LOTO` sections, auto-splitting 2-field manual entry (`PANEL / LOCATION (E.G., P18-2 B5 OR 49VU A03)...`), `HOLD: VOICE → LOTO`, left `✕` instant delete, tap-to-verify green rows, `⚙ CONFIG`, and `VERIFY ALL LOTO RESTORED`. |
| `page-routines` | `TASKS` | **Full Offline** | Fleet-filtered personal task loader (single amber `SORT: ATA` ↔ `SORT: A-Z` toggle). Tapping a card snapshots `↩ UNDO`, applies `LOTO` + `COWLS / DOORS` + `NOTE` actions, and returns to `AIRCRAFT OVERVIEW`. |
| `page-quickref` | `QUICK REF` | **Full Offline** | Strictly fleet-matched local PDFs, images, and text Quick Ref cards (excludes `GENERAL` docs; single amber `SORT: ATA` ↔ `SORT: A-Z` toggle). |
| `page-library` | `LIBRARY` | **Full Offline** | `DOCUMENTS` tab (OPFS PDFs, images, text cards, `.zip` `EXPORT LIBRARY` / `IMPORT LIBRARY`, `ALL` + `GENERAL` + collapsible active-`MY FLEETS` manufacturer tabs, `SORT: ATA` ↔ `SORT: A-Z`) and `TASKS` tab (`+ NEW TASK`, `LOTO | COWLS / DOORS | NOTE` step pill, `SORT: ATA` ↔ `SORT: A-Z`, `SCAN QR`). |
| `page-weather` | `WEATHER` | **Offline Read-Only** (Radar **Online-Only**) | Home-station METAR metrics, `⚠ WX ALERT` banner, `°F`/`°C` & `MPH`/`KT` toggles, 12-hour forecast (`LAST UPDATED - HH:MM` offline), and interactive pan/zoom NEXRAD loop with `PAUSE`/`PLAY` and `RE-CENTER`. |
| `page-lobbies` | `CREW LOBBIES` | **Online-Only** (Offline-safe gate) | Multi-group Crew QR & Backup Code unlock (`SCAN CREW QR` / `SHARE CREW QR` / `SCAN / SWITCH QR` + headerless `SWITCH CREW ACCESS GROUP?` confirm), amber grace banner + `SCAN NEW QR TO SHARE` lock, group- & station-isolated `FIND LOBBY`, `★ FAVORITE LOBBIES`, `ACTIVE AT [STA]`, `OPEN AIRCRAFT COMMS`, and `IPAD NOISE FILTER`. |
| `page-comms` | `CREW COMMS` | **Online-Only** | Non-blocking amber grace banner, Cloudflare Realtime SFU + TURN audio (`JOIN VOICE`, `HOT MIC`, `SPEAKER`, `HOLD TO TALK (PTT)`), OLED `POCKET LOCK`, tap-to-mute `CREW ROSTER`, and 10h ephemeral chat with `HOLD: VOICE → TEXT`. |
| `page-profile` | `PROFILE` | **Full Offline** | Mandatory 4-item unlock gate (`LAST NAME`, `FIRST INITIAL`, `STATION`, `MY FLEETS` + collapsible `CARRIER FILTER (OPTIONAL)`), permanent anonymous `deviceId`, `RUN / TAXI EXPIRATION` + `FRONT`/`BACK` wallet-card scanner, `INSTALL FULL SCREEN APP`, `TRY SPLIT SCREEN MODE`, theme/rail/scale controls, `DEVICE PERMISSIONS`, `.json` Workspace Export/Import, `PRIVACY & HOW IT WORKS`, `COPY DIAGNOSTICS`, and 30-day date-grouped `LOCAL WORK HISTORY`. |
| `page-feedback` | `FEEDBACK & SUPPORT` | **Online-Only** | 3-tab form (`FEEDBACK` 5-star ratings, `REPORT BUG` severity, `FEATURE REQUEST`) via `/api/feedback`. |
| `page-admin` | `OWNER ADMIN PANEL` | **Online-Only** | Hidden behind 5-tap version trigger + Owner 3-factor check (`EMAIL` + `PASSWORD` + 6-digit TOTP). 2×2 mobile-portrait / 1×4 landscape & iPad top tab grid: Feedback Inbox, Flight API Quota (`5,000,000` ceiling), Costs Ledger, and `CREW QR & SECURITY` (`CREW GROUPS` expandable Group Detail Pages + `SEND TEMPLATE` & `SEND TO CONTACTS`). |
| **Shared Modals** | `VIEWERS & GUIDES` | **Full Offline** | `CAMERA` (`100dvh` rear capture + `FLASHLIGHT`), zoomable `PHOTO VIEWER`, `WALLET CARD SCANNER`, `DOCUMENT VIEWER`, `ADD / EDIT LOCAL DOCUMENT`, `NEW / EDIT PERSONAL TASK`, 2-tab `LOTO CONFIG`, expanded `QR SHARE & PC PRINT` (`PRINT QR`, `COPY QR IMAGE`, `SAVE QR PNG`, `DONE` + Admin backup-code print toggle) / `QR SCAN` (`WNGTASK2:`, `WNGDOC2:`, `WNGLOTO2:`, `WNGCREW2:`), `WHAT'S NEW`, and headerless confirmation/guide dialogs. |

---

## 4. On-Device Storage Architecture (100% Local — Zero Cloud Storage)

### 4.1 IndexedDB (`wngman_db_v2`)

| Object Store | Key Path | Contents & Lifecycle |
| :--- | :--- | :--- |
| `profile_prefs` | `key` | Permanent anonymous `deviceId`, mechanic identity (`lastName`, `firstInitial`, `station`), `myFleets`, optional local-only `carrierFilter[]`, `runTaxiExp`, UI theme/scale/rail flags, weather units, signed `crewToken`, opaque `crewGroupId`, `crewGraceExpiresAt`, and `lastDeviceCheckinAt`. |
| `known_tails` | `tail` | Persistent IT-safe local aircraft memory (`{ tail, etops, fleetOverride, updatedAt }`). Automatically recalls `ETOPS` and manual fleet overrides across future turns; included in `.json` Workspace Export/Import. |
| `aircraft_tabs` | `id` | Up to 6 active aircraft workspaces (`tail`, `fleet`, `etops`, flight/gate/RON/ETA/status, `loto[]`, `cowlDoorStates{}`, `openedHistory[]`, `notes[]`, `photos[]`, `undoStack[]`). |
| `home_workspace` | `id` | General shift `NOTEPAD` checklist `notes[]` + `photos[]` (`wngman/home-photos/*`) AND independent multi-photo `SHIFT BOARD` metadata (`boardPhotos[]`, `boardExpanded`, `boardActivePhotoId`). |
| `docs_meta` | `id` | Metadata for local `LIBRARY` PDFs, images, and text Quick Ref cards (`title`, `ataChapter`, `isGeneral`, `effectivity[]`, `opfsPath`, `sha256`, `fileSize`). |
| `task_templates` | `id` | Personal `TASKS` records (`title`, `ataChapter`, `allFleets`, `effectivity[]`, `lotoSteps[]`, `cowlSteps[]`, `noteSteps[]` — zero AMM reference fields). |
| `loto_config` | `id` | `cbDisplayFormat` (`"oem"` \| `"generic"`, default `"oem"`), 5 built-in `LOTO` action types (`C/B`, `PIN`, `SWITCH`, `VALVE`, `TAG`) + custom types, optional custom fields (default `[]`), and custom fleet-scoped `COWLS / DOORS` definitions (default `[]`). |
| `weather_cache` | `station` | Last fetched METAR, alerts, 12-hour forecast, coordinates, and `fetchedAt` timestamp for offline `LAST UPDATED - HH:MM` rendering. |
| `lobby_favorites` | `roomId` | Up to 15 starred (`★`) station lobbies plus per-room `lastReadTs` markers. |
| `work_history` | `id` | Closed-out tail summaries (`tail`, `station`, `dateKey` `MM/DD/YY`, `closedAt`); auto-purges entries older than 30 days on boot and closeout. |

### 4.2 Origin Private File System (`OPFS` via Dedicated Web Worker, IDB ArrayBuffer Fallback)

- `/wngman/home-board/<photoId>.<ext>` — Compressed `SHIFT BOARD` multi-photo images; deleted immediately on per-photo `✕` / `PHOTO VIEWER` `DELETE` or `SHIFT BOARD` `CLEAR` (completely independent of `home-photos`).
- `/wngman/home-photos/<photoId>.<ext>` — Compressed `HOME` `NOTEPAD / PHOTOS` images; deleted on thumbnail `✕` or `NOTEPAD / PHOTOS` `CLEAR`.
- `/wngman/ac-photos/<acId>/<photoId>.<ext>` — Tail-scoped local photos; purged immediately on thumbnail `✕`, aircraft `CLEAR`, or `CLOSE OUT & ARCHIVE LOCALLY`.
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
| `POST /api/crew/unlock` | Invite QR / Backup Code | Verifies signed `WNGCREW2:` payload or normalized `backupCode` (per-IP 5-fail 15m `429` lockout, `blockOverLimit`, side-effect-free group-switch preflight); issues `{ role: "crew", g, v, deviceId, iat }` + `{ isGrace, graceExpiresAt }`. |
| `POST /api/crew/checkin` | **Crew Token (Fail-Closed)** | 24-hour throttled active-device heartbeat updating rolling 30-day unique devices (`crew_group_devices`) in `GlobalAdminDO`. |
| `GET /api/room/status` | **Crew Token (Fail-Closed)** | Verifies group/grace access via 30s group-policy cache; queries `StationHubDO` (`hub:<GROUP_ID>:<ICAO>`) with `(groupId, station)` `3s` Edge Cache + per-caller grace metadata. |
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

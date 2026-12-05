# MX Wngman v2 — Locked Master UI, Security & Backend Specification

## 1. Branding, Shell & Navigation
- **Primary Title:** `MX Wngman` (code identifiers: `Wngman` / `wngman` / `WNGMAN`; legacy uppercase-N spelling strictly banned).
- **Assets:** `MX WM` monogram placeholder icons; carried-over `logo-dark.jpg`, `logo-light.jpg`, `b737-divider.png`.
- **Left Rail:**
  - `RAIL CLOCK` (UTC top in amber + 24h local station time bottom).
  - `[STATION]` display-only 3-letter badge directly below `RAIL CLOCK` (`---` before unlock).
  - Buttons: `HOME`, `WEATHER` (red `WX ALERT` badge), `LOBBIES` (unread blue dot, live voice count, Hot Mic blue pulse), `LIBRARY`, `PROFILE` (always unlocked), `SYNC` (non-interactive visual placeholder), and up to 6 dynamic A/C tail tabs (far-left dot: GREEN when LOTO + Cowls/Doors clear, RED when any LOTO or Cowl/Door item is open, flashing with BLUE on unread Comms).
- **Brand Bar:** Centered winged logo on all pages; `WHAT'S NEW` button (`HIGHLIGHTS` + `CHANGELOG` modal) shown exclusively on `HOME`.
- **Device Back Button:** Closes open modals -> steps sub-pages back to parent -> returns top-level pages to `HOME` -> holds root sentinel in installed PWA mode so repeated Back taps never exit.

## 2. Slice 1 — HOME Page
- **ADD AIRCRAFT BY TAIL NUMBER + ADD A/C:** Accepts US N-numbers or 3-4 digit nose prefixes from the automated FAA Registry pipeline (filtered/sorted by `MY FLEETS`), recalls persistent local `known_tails` ETOPS & manual fleet overrides, deduplicates open tabs, max 6 open A/C tabs. Offline Commercial Jet Pack precached; GA shards via edge cache.
- **Unified NOTEPAD / PHOTOS Card:** Header (`NOTEPAD / PHOTOS` + `CAMERA` icon + `CLEAR`), tap-to-complete checklist notes (green + strikethrough, no per-row delete X, blank compact empty state), `HOLD: VOICE -> NOTEPAD`, `100dvh` full-screen rear camera (with `FLASHLIGHT` torch toggle, no `PHOTO` button, automatic file-picker fallback only if camera access is blocked) stopping tracks immediately on capture and returning to `HOME`, compact thumbnails with red `X` confirm + Photo Viewer (`SAVE`, `SHARE`, `FULL SCREEN`, `DELETE`), and headerless `CLEAR` confirm purging notes, thumbnails, and OPFS files.

## 3. Slice 2 — AIRCRAFT OVERVIEW, COWLS / DOORS & LOTO STATUS
- **AIRCRAFT OVERVIEW:** Enlarged tail number header, local+crew-synced `ETOPS / NON-ETOPS` toggle, `SET FLEET` picker (`MY FLEETS` first + `ALL OTHER FLEETS` sorted A–Z with `OTHER` last), tightened Flight Info strip (`FLIGHT #`, read-only `STA`, `STA`-width-matched `GATE` & `RON` with `---` placeholder, `ETA`, read-only `STATUS` + `↻` refresh via AeroDataBox 15m FIDS / 5m tail cache / FlightAware fallback; 2-row mobile portrait collapse), 5-button grid (`COWLS / DOORS` & `LOTO` 3-state Neutral/Red/Green, `QUICK REF`, 2/3 `TASKS` + 1/3 `UNDO`, full-width `CREW COMMS`), hybrid `NOTEPAD / PHOTOS` (crew-synced text, strictly local photos), and `CLOSE OUT & ARCHIVE LOCALLY` (blocked if any LOTO or Cowl/Door open; headerless confirm warns on local photos + flashing red warning triangles for opened cowls/doors; preserves `known_tails` ETOPS/fleet memory; archives to 30-day `LOCAL WORK HISTORY`).
- **COWLS / DOORS:** 2-column side-by-side `.cowl-grid` in both mobile portrait and landscape; direct 1-tap state cards (Neutral CLOSED -> 1st tap RED OPEN/UNLATCHED -> 2nd tap GREEN CLOSED & LATCHED + far-left `X` reset + bottom `VERIFY ALL COWLS / DOORS LATCHED`). Clean `#1 ENG`, `#2 ENG` (`#3 ENG`, `#4 ENG`) engine labels without directional parentheticals, and door cards without `ACCESS / DOOR` top labels. Coupled turbofan `FAN COWLS` vs `FAN / CORE COWLS` lockouts; single `ENGINE COWLS` card for GA piston/turboprop. 737 subfleets pre-load `FWD E/E DOOR` and `MAIN E/E DOOR`; custom fleet-scoped doors managed in `LOTO CONFIG -> COWLS / DOORS`.
- **LOTO STATUS & LOTO CONFIG:** Mechanic-accessible two-tab `LOTO CONFIG` (`LOTO ITEMS` & `COWLS / DOORS` + QR/JSON share; zero AMM/technical data reference fields). Neutral cards with red `OPEN` badge + instant red `X` delete; tap card turns green `VERIFIED`; bottom `VERIFY ALL LOTO RESTORED`.

## 4. Slice 3 — TASKS, QUICK REF & LIBRARY
- Self-hosted `pdfjs-dist` canvas PDF viewer (no iPadOS iframes), zoomable image viewer, and text Quick Ref cards in OPFS + IndexedDB.
- `QUICK REF` shows strictly fleet-matched local docs (excludes `GENERAL`).
- `LIBRARY` includes 1-tap `.zip` `EXPORT LIBRARY` / `IMPORT LIBRARY`.
- `TASK BUILDER` uses 3-way step pill (`LOTO | COWLS / DOORS | NOTE`), zero AMM reference fields, multi-line `NOTE` as a single checkable row, and bundled ISO QR encoder + local `jsQR` / `BarcodeDetector` + `FLASHLIGHT` torch toggle + photo fallback scanner.

## 5. Slice 4 — WEATHER
- Defaults to 3-letter `HOME STATION`, `°F`/`°C` and `MPH`/`KT` toggles, `LAST UPDATED - HH:MM` offline badge, 12-hour strip, and self-hosted Leaflet NEXRAD radar (`RE-CENTER`, `PAUSE`/`PLAY`, `maxNativeZoom: 12`, `maxZoom: 16`, gesture-paused tile loading) via single-origin `/api/tiles/*`.

## 6. Slice 5 — CREW LOBBIES & CREW COMMS
- Crew QR unlock (fail-closed Worker verification; revocable via 1-tap Admin rotation).
- Station-isolated `FIND LOBBY` search/create + `★ FAVORITES` (max 15 favorites/device, max 50 custom lobbies/station, 30-day idle prune).
- Cloudflare Realtime SFU + TURN voice, ramp mic constraints, PTT speaker ducking, wake recovery, CSP-clean OLED `POCKET LOCK`, and silent remote aircraft closeout cleanup.

## 7. Slice 6 — PROFILE, FEEDBACK & OWNER ADMIN
- Mandatory 4-item `PROFILE` unlock gate: `LAST NAME`, `FIRST INITIAL`, `HOME STATION`, and `MY FLEETS` (Commercial & GA OEM dropdowns sorted A–Z with `OTHER` last, models sorted A–Z by prefix + ascending series number with `737-CLASSIC` before `737-700`, and saved `MY FLEETS` pills sorted consistently app-wide).
- `UI SCALE` slider (`13.5px` = `100%` root baseline, `80%–120%` range, `44×44 px` touch targets preserved).
- `RUN / TAXI EXPIRATION` with `1.586:1` wallet-card scanner (`FRONT` & `BACK` local thumbnails, `FLASHLIGHT` torch toggle).
- OS-specific permanent mic/camera guides, modal-first `INSTALL FULL SCREEN APP`, `TRY SPLIT SCREEN MODE`, local `.json` workspace export/import (including `known_tails`), `PRIVACY & HOW IT WORKS`, `COPY DIAGNOSTICS`, and 30-day collapsed date-accordion `LOCAL WORK HISTORY`.
- Hidden `OWNER ADMIN PANEL`: 5-tap version footer -> 3FA (`Email` + PBKDF2 `Password` + 6-digit `TOTP`) -> Feedback Inbox, Flight API Quota/Settings, Costs Ledger, and 1-Tap Crew QR Rotation.

# ADR 001: Offline-First, Single-Origin & Corporate-IT-Safe Architecture

- **Status:** Accepted
- **Date:** 2026-12-03
- **Target Scale:** 50 pilot mechanics scaling to 3,500 total / 2,000 concurrent shift-change users on 1:1 issued iPads, smartphones, and desktop browsers.

---

## Context

Line and hangar aviation mechanics operate across dead-zone metal hangars, noisy airport ramps (APU/jet roar), shared corporate NAT Wi-Fi, and Wi-Fi-to-cellular ("Lie-Fi") transitions—primarily during graveyard shifts on 1:1 issued iPads. At the same time, corporate InfoSec teams block web apps that load third-party CDN scripts, mimic enterprise SSO/OAuth login screens, or upload workplace photos and reference documents to external cloud storage.

---

## Key Architectural Decisions

### 1. Strict Single-Origin Routing (`downlockhud.app` + `/api/*`) & Zero External CDNs
- **Decision:** Bundle 100% of runtime code, stylesheets, fonts, and permissive libraries (`pdfjs-dist`, `leaflet`, `jsqr`, `fflate`, `zod`) directly onto `downlockhud.app`, and proxy all public weather, radar tile, and flight lookups through same-origin `/api/*` Cloudflare Worker routes.
- **Why:** Eliminates corporate firewall blocks, prevents OpenStreetMap/NOAA shared-NAT rate-limiting when 2,000 mechanics open radar at shift change, and enables a strict Content Security Policy (`default-src 'self'; script-src 'self'`) with zero `unsafe-inline` scripts.

### 2. Split On-Device Storage (`IndexedDB` Metadata + Dedicated-Worker `OPFS` Binaries)
- **Decision:** Keep all workplace photos, `RUN / TAXI` wallet-card scans, and `LIBRARY` PDFs/images 100% on the mechanic's device—storing structured JSON state in `IndexedDB` (`downlock_db_v1`) and binary blobs in the Origin Private File System (`OPFS`, `/downlock/*`) via a Dedicated Web Worker using `createSyncAccessHandle()` (with automatic `IndexedDB` `ArrayBuffer` fallback).
- **Why:** Removes cloud object-storage costs and hangar upload failures, prevents large binary blobs from slowing down `IndexedDB` cursor reads on iPadOS Safari, and guarantees orphan-free storage by deleting linked `OPFS` files immediately whenever a photo, document, or aircraft tab is deleted/closed out. Cross-device transfer uses explicit `.json` Workspace and `.zip` Library archives.

### 3. Self-Hosted `<canvas>` PDF Viewer & Optical-Verified ISO 18004 QR Sync
- **Decision:** Render local PDFs onto multi-page `<canvas>` elements via self-hosted `pdfjs-dist`, and pair a pure-TypeScript ISO/IEC 18004 QR encoder (`fflate`-compressed `DLTASK1:`, `DLDOC1:`, `DLLOTO1:`, `DLCREW1:`, `DLCALC1:`, `DLPHONE1:`, `DLLINKS1:`) with a dual-engine `BarcodeDetector` + bundled `jsQR` + photo decoder verified in CI.
- **Why:** iPadOS standalone PWAs fail to scroll multi-page PDFs inside `<iframe src="blob:...">` elements and omit `window.BarcodeDetector` by default. Pixel-level optical round-trip tests in Vitest guarantee QR format/version bits never regress.

### 4. Scheduled Static FAA Commercial Pack + Edge-Cached GA Shards + Local `known_tails` Memory
- **Decision:** Pre-build a ~200 KB US Commercial Jet Pack (`public/faa/commercial-pack.json`) precached offline by the Service Worker, serve 2-character General Aviation shards via edge-cached `/api/faa-shard/:prefix`, and persist per-tail `ETOPS` and manual `FLEET` overrides locally in `IndexedDB` (`known_tails`).
- **Why:** Delivers instant carrier-neutral 3–4 digit nose search (`8712` → `N8712L`) and automatic fleet detection inside zero-signal hangars with zero live database row-read bottlenecks, while remembering operator-specific `ETOPS` status across future turns on that device.

### 5. Station-Isolated SQLite Durable Objects (`StationHubDO` & `CrewRoomDO`)
- **Decision:** Partition optional real-time Crew Lobbies and shared Aircraft sync strictly by 4-letter ICAO station (`hub:<ICAO>`, `lobby:<ICAO>:<NAME>`, `ac:<ICAO>:<TAIL>`), gated by an HMAC-signed versioned Crew QR token, with 3-second edge-cached status polling and 10-hour chat auto-purge.
- **Why:** Physically isolates stations at the Durable Object layer, serves 2,000 shift-change status polls from a single edge-cached summary without waking idle rooms, leaves zero permanent cloud chat logs, and allows instant 1-tap leak recovery via Crew QR version rotation.

### 6. Zero-OAuth 3-Factor Owner Admin (`ADMIN_EMAILS` + Salted PBKDF2 + RFC 6238 TOTP)
- **Decision:** Remove all Google Identity / OAuth scripts and protect the hidden Owner Admin Panel (5-tap version footer) with constant-time server verification of an allowlisted Owner email, a salted PBKDF2-SHA256 password (LastPass), and a 6-digit RFC 6238 Google Authenticator TOTP code.
- **Why:** Provides hardware-grade multi-factor admin security for Feedback Inbox, Flight API Quota tuning, Costs Ledger, and Crew QR rotation while keeping regular mechanics' browsers 100% free of login prompts or credential-harvesting signals.

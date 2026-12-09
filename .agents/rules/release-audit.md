---
trigger: manual
description: "On-demand Adversarial Self-Audit rubric and 7-field Notebook Handoff Block template for closing DownLock HUD Build Queues."
---

# DownLock HUD — Adversarial Release Audit & Notebook Handoff (`@release-audit`)

Run this audit across `git status` and `git diff` before creating atomic `staging` commits at the close of every Build Queue:

## 1. Adversarial Self-Audit Rubric
1. **Corporate IT & InfoSec Red Flags:**
   - Zero external CDNs, third-party fonts, OAuth/SSO scripts, analytics, or telemetry URLs; 100% single-origin `downlockhud.app` / `staging.downlockhud.app` routing (plus transition `wngman.app` / `staging.wngman.app`; zero Cloudflare Pages/Workers preview domains).
   - Zero `eval()`, `new Function()`, string timers, or inline `<script>` blocks (`script-src 'self'` intact).
   - Zero hardcoded secrets, tokens, passwords, or TOTP seeds; profile identity fields and optional carrier/fleet filters remain strictly local on-device and are never transmitted.
2. **Offline, Lie-Fi & Hardware Safety:**
   - Network fetches enforce `8–10s` `AbortController` timeouts and verify both HTTP `2xx` (`response.ok`) and expected `Content-Type` headers so captive-portal HTML never poisons IndexedDB/Workbox caches.
   - OPFS files are cleaned up on parent delete (zero orphans), and camera/mic flows reset `torch` and call `track.stop()` on every exit path.
3. **Architecture, Casing & File-Size Invariants:**
   - Brand casing is strictly `DownLock HUD` / `DownLock` (zero mistyped lowercase-L or mixed-case variants, zero user-facing legacy spellings, and zero premature `©` / `®` symbols; documented internal `wngman*` / `WNG*` storage and QR identifiers preserved for zero data loss).
   - Strict downward imports (`app -> pages -> features -> entities -> shared`; zero sibling `features/*` imports; `worker/*` isolated).
   - Complete files with zero snippets/placeholders and `<= 700` lines per code/CSS file (static catalogs exempted).
   - Living docs (`docs/PROJECT_INDEX.md`, `docs/SYSTEM_MAP.md`, `docs/MASTER_SPEC.md`) updated for any added/changed files, routes, or UI behavior.
4. **Two-Display Typography & Mobile-Portrait Wrapping Gate:**
   - Every new or modified heading/label containing `&`, `,`, `—`, `:`, or `(...)` uses Two-Display two-part semantic spans (`setTwoDisplayHeading`) or non-dangling spans (`setNonDanglingText`) so connectors never dangle at the end of a mobile-portrait line (`390×844` and `360×800`).
   - Every dynamic comma-joined modal warning or confirmation list wraps items in `.atomic-modal-item` spans so individual items never split mid-name across lines, and every `[data-single-row]` control strip stays on a single horizontal row (`>= 44×44 px` targets, zero horizontal overflow).
5. **Verification & Atomic `staging` Discipline:**
   - Branch is `staging`, every `DONE WHEN` / `MUST NEVER` clause is met, `npm run check` (+ multi-viewport Playwright E2E if UI/routing changed) exited `0`, and changes split cleanly into one atomic commit per queued item.

## 2. Exact 7-Field Notebook Handoff Block Template
End every Build Queue response with this exact standalone `text` block (ONLY these 7 fields — do NOT duplicate the Field QA Checklist outside the block):

```text
NOTEBOOK HANDOFF (COPY BACK TO DOWNLOCK HUD)
1. QUEUE / BRANCH / GIT STATUS: Build Queue #<N> (<Lane>) | branch: staging | <clean / pushed commit SHAs>
2. ITEMS & DEVIATIONS: <Q<N>.1..Q<N>.k status; "Zero deviations" or concise approved edge-case resolution>
3. FILES CHANGED: CREATED: [<paths or none>] | MODIFIED: [<paths or none>] | DELETED: [<paths or none>]
4. LIVING DOCS UPDATED: <exact docs updated or "None required">
5. VERIFICATION & AUDIT: <npm run check / Vitest / Playwright / npm audit / bundle sizes + Adversarial Self-Audit pass summary>
6. FOLLOW-UPS / HARDWARE CHECKS: <on-device iPad/mobile/Cloudflare checks or "None">
7. FIELD QA CHECKLIST (staging):
   1. <Compact numbered plain-English aviation QA steps using ALL-CAPS PAGE / MODAL / BUTTON names>
```

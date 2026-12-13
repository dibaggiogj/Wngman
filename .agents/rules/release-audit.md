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
   - **`Q17B` External URL Security Boundary:** Personal saved `LIBRARY → LINKS` entries strictly validate `https://` port `443` (rejecting `http:`, `javascript:`, `data:`, `file:`, credentials, intranet, private/loopback/CGNAT IPv4, and IPv6 literals) on save and backup import and open in **1 tap** (`noopener,noreferrer`), whereas shared/untrusted URL surfaces (`Q10.3` `.zip` QR handoff and `Q17.3` Quick Ref card auto-links) retain the Class 1 hostname confirmation modal.
2. **Offline, Lie-Fi & Hardware Safety:**
   - Network fetches enforce `8–10s` `AbortController` timeouts and verify both HTTP `2xx` (`response.ok`) and expected `Content-Type` headers so captive-portal HTML never poisons IndexedDB/Workbox caches.
   - OPFS files are cleaned up on parent delete (zero orphans), and camera/mic flows reset `torch` and call `track.stop()` on every exit path.
3. **Architecture, Casing & File-Size Invariants:**
   - Brand casing is strictly `DownLock HUD` / `DownLock` (zero mistyped lowercase-L or mixed-case variants, zero user-facing legacy spellings, and zero premature `©` / `®` symbols; documented internal `wngman*` / `WNG*` storage and QR identifiers preserved for zero data loss).
   - Strict downward imports (`app -> pages -> features -> entities -> shared`; zero sibling `features/*` imports; `worker/*` isolated).
   - Complete files with zero snippets/placeholders and `<= 700` lines per code/CSS file (static catalogs exempted).
   - Living docs (`docs/PROJECT_INDEX.md`, `docs/SYSTEM_MAP.md`, `docs/MASTER_SPEC.md`) updated for any added/changed files, routes, or UI behavior.
4. **Official 2-Mode (`Compact <= 700px` / `Wide > 700px`) Typography, `G-12` Geometry & Wrapping Gate:**
   - Every new or modified heading/label containing `&`, `,`, `—`, `:`, or `(...)` uses Two-Display two-part semantic spans (`setTwoDisplayHeading`) or non-dangling spans (`setNonDanglingText`) so connectors never dangle at the end of a Compact line (`<= 700px`, verified at `390×844`, `360×800`, and iPad Split View), while sub-page headers collapse `[ ⚙ CONFIG ]` to square `44×44 px` `[ ⚙ ]` so titles never truncate, Compact panels span `width: 100%; max-width: none`, value+unit parentheticals (`(6.53 MM)`) stay `white-space: nowrap`, secondary badges (`COMPACT BAR`) stack onto line 2 instead of clipping titles, horizontal action rows keep `>= 8px` gaps, and empty-state wells keep symmetric padding.
   - Every dynamic comma-joined modal warning or confirmation list wraps items in `.atomic-modal-item` spans so individual items never split mid-name across lines, and every `[data-single-row]` control strip stays on a single horizontal row (`>= 44×44 px` targets, zero horizontal overflow).
5. **Boeing "Dark Cockpit", 6 Aviation Safety Principles & Production UI/UX Standards v2.2 (`#1–#9` & `G-1`–`G-12`) Gate:**
   - **Dark Cockpit, `G-1`–`G-12`, Standard `#9` `APP GUIDE` & Set `#1` Silhouettes:** Nominal chrome/rows are dark-neutral/unlit (`0` nominal green flags on `LIVE BOARD`, quiet dark-neutral `STATUS` button on `AIRCRAFT OVERVIEW`, Single-Row Collapsible `[ ADD TO LOTO ] [ MIC ]` starting collapsed with `SAVE TO LOTO` submit and `VERIFY ALL LOTO RESTORED` hidden at `0` open items, **`G-3` Static 3-Zone Left Rail** [Top Fixed clock/station + hairline + `HOME`, Middle Scrollable permanent `— A/C —` divider + active tails with `0` dashed empty box, Bottom Fixed hairline + `CREW LOBBIES → LIBRARY → WEATHER → PROFILE → SYNC` with `0px` bottom-nav coordinate shift across `0–N` tails and `ICONS | TEXT`] + uniform active state, **`G-4` Compact `DOWNLOCK` Top Header Bar** retiring the chunky winged raster logo in favor of a compact left-aligned uppercase `DOWNLOCK` wordmark strictly on `HOME` & `PROFILE` [`HOME` aligned as `DOWNLOCK` left | ghost `WHAT'S NEW` + `8px` gap + `44×44 px` `[ ? ]` right aligned with `SHIFT BOARD` Camera; 737 divider kept on `HOME` & `AIRCRAFT OVERVIEW`], **`#9` Uniform Root `[ ? ]` Triggers & Lazy `APP GUIDE`** [`>= 44×44 px` monochrome `2px`-stroke `?` inline SVG strictly on the 6 mechanic root pages + non-precached `/#studio`, `0` `[ ? ]` on sub-pages or Class 2B modals, `0.0 KB` Core JS impact, pull-only with `WORK SCREEN TIPS: SHOW | HIDE` governing the `PROFILE` Day-1 pointer without hiding `[ ? ]`, `[ CONTENTS ] | [ CLOSE ]` `PROFILE`-first ToC + `‹ PREV | NEXT ›`, and Type 1 Text + Type 2 3-theme SVG Schematic with `0` raster screenshots], `G-1` flat vertical-divider tabs + amber-highlighted active presets adjacent to controlled inputs + neutral dark-slate passive `CLOSE`/`DONE`, `G-2` borderless readouts & `--`/`---` unloaded telemetry incl. `WEATHER -> GUST`, `G-5` State-Boundary-Only Containers with `1px`-hairline canvas sections and borderless empty states, `G-6` icon-paired `SHARE QR`/`SCAN QR` + unambiguous archive `.ZIP BACKUP` SVG, `G-10` unified square `[ MIC ]` in `[ INPUT ] [ MIC ] [ + / SEND ]` order, `G-11` Smart Compact upward-scroll + `2.5s` idle-fade bottom-right `↑`, and clean-slate `.ZIP`-only backup UI); `LEFT RAIL` tail tabs obey `1. RED ▲ > 2. AMBER ◆ > 3. BLUE ● > 4. Unlit`.
   - **3-Theme WCAG AA, 2-Tier Ink Separation, Zero Component Hexes & Zero OS Emojis:** `>= 4.5:1` text and `>= 3.0:1` UI borders/icons across `DARK`, `LIGHT`, and `RED` (`0` hardcoded `#hex`/`rgb()`/`rgba()`/`hsl()` in component CSS outside `tokens.css`; `0` OS emojis in app chrome; monochrome `24×24`, `2px`-stroke `currentColor` SVGs; universal `^` expanded / `v` collapsed chevrons; vertical fixed-slot `UP`/`DOWN` reorder arrows; full `>= 4.5:1` primary ink on actionable buttons incl. `REMOVE FROM RAIL` vs. recessed `>= 3.0:1` tokens strictly on `aria-disabled="true"` blocked buttons, standby `VOICE` toggles before `JOIN VOICE`, and locked `PROFILE` padlock interiors).
   - **Sticky-Header Modals, 3-Tier Controls, 5s `↩ UNDO` & Safety Guards:** Scrollable Class 2A/2B modals enforce flex-column sticky top header + `>= 12px`-padded scrollable body + pinned bottom footer, persistent visible input labels, `360px`-safe `ALL CAPS` placeholders, and clean `•`/`—` separators (`0` bare `-` or `• -` clashes); Tier 1/2 reversible actions use serialized 5s `↩ UNDO` (`UNDO_TOAST_MS = 5000`, right-of-rail `toastRect.left >= railRect.right`, Flush-on-Proceed, `originTailId` scoping); `700ms` holds use `bindHoldAction()` (`PRESS & HOLD TO <ACTION>`, palm-cancel, `pointerup + 120ms` ghost-click shield); Blind-Reach polarity (`CANCEL` left, exact action verb right; zero `OK`/`YES`/`NO`/`SUBMIT`/standalone `CONFIRM`), Class 1 `closeOnBackdrop: false`, Class 2B `DISCARD UNSAVED CHANGES?`, single-step `MARKUP` Back, Sterile Cockpit inhibit, Data Staleness amber flags (`60m`/`15m`), CRM `VERIFY ALL` open counts + peer callouts, Sentence-case subtitles (uppercase `Δ` preserved), `>= 16px` touch inputs, `slashed-zero tabular-nums`, and mandatory leading zeros (`0.25`) all verified.
6. **Verification & Atomic `staging` Discipline:**
   - Branch is `staging`, every `DONE WHEN` / `MUST NEVER` clause is met, `npm run check` (+ multi-viewport `CI=1 npm run test:e2e` if UI/routing changed + `npm audit --omit=dev`) exited `0`, and changes split cleanly into one atomic commit per queued item.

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

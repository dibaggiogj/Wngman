---
trigger: glob
globs: "**/src/**/*.css, **/src/features/camera-media/**, **/src/features/qr-sync/**, **/src/features/voice-dictation/**, **/src/pages/**"
description: "iPadOS & mobile touch targets, input zoom prevention, theme locks, camera/mic/torch teardown, PWA/Safari parity, and Playwright viewport checks."
---

# DownLock HUD — iPadOS UI, Stylesheet & Hardware Guardrails

Apply these rules whenever editing stylesheets, SPA pages, or camera/QR/voice feature controllers:

1. **Touch Targets, Gloved Feel & UI Scale Resilience (`>= 44×44 px`):**
   - Every interactive button, icon trigger, pill, toggle, tab, Leaflet map control (`.leaflet-bar a`), and close (`✕`) control MUST maintain at least a `44×44 px` hit area across the entire `--ui-scale` range (`80%`–`120%`, `13.5px` = `100%` baseline), with instant `:active` feedback (`0px` layout shift) and `user-select: none` / `-webkit-touch-callout: none` on UI chrome.
   - Multi-step press-and-hold controls MUST use `bindHoldAction()` (`HOLD_CONFIRM_MS = 700`, `12px` drag-cancel, multi-touch palm-cancel `activePointers > 1`, `pointerup + 120ms` ghost-click shield, and standardized `"PRESS & HOLD TO <ACTION>"` short-tap cue; voice dictation retains `"HOLD BUTTON DOWN WHILE SPEAKING"`).
2. **iOS / iPadOS Safari Auto-Zoom Prevention (`16px+` Inputs) & 4-Profile Aviation Keyboard Matrix:**
   - Keep text inputs, `<select>`, and `<textarea>` controls (including `.ac-info-grid` flight inputs) at a `16px+` effective font-size minimum so iOS/iPadOS Safari never auto-zooms on focus, and never auto-focus inputs when expanding collapsible cards (`ADD TO LOTO`) or opening modal focus traps (`boxEl.tabIndex = -1`).
   - Apply the 4-Profile Aviation Keyboard Matrix (`TAIL/CODE`, `PROSE/TITLE`, `SIGNED/FRACTION CALC` using `inputmode="text"` so iPadOS preserves `-` and `/`, and `STRICT NUMERIC`/`URL`/`TEL`), restrict inline `✕` clear buttons strictly to Search/Filter inputs, and guard Enter-key submissions with `isSubmitting`.
3. **3-Theme WCAG AA, Dark Cockpit Tokenization & Samsung/Android Light Locks:**
   - Preserve `#0b111a` graveyard-shift `DARK` default, `#eef2f7` daylight `LIGHT` locked with `color-scheme: only light` + `forced-color-adjust: none` + top safe-area status-bar scrim for `black-translucent`, and `#000000` OLED Night `RED`, meeting WCAG AA (`>= 4.5:1` text, `>= 3.0:1` UI borders/icons, recessed unavailable tokens `>= 3.0:1` instead of `opacity: 0.35`) across all 3 themes.
   - Obey the Boeing "Dark Cockpit" hierarchy (`Normal = Dark / Unlit`, `RED ▲` warnings, `AMBER ◆` cautions/staleness/active voice, `BLUE ●` comms, subdued `GREEN ✓` earned verification only) with **zero hardcoded `#hex`/`rgb()`/`rgba()`/`hsl()` in component CSS outside `tokens.css`** and **zero OS emojis in app chrome** (use `24×24`, `2px`-stroke `currentColor` SVGs and vertical fixed-slot `UP`/`DOWN` reorder arrows).
   - Respect `env(safe-area-inset-*)`, `100dvh` full-screen modals, `prefers-reduced-motion: reduce` static double-ring parity, right-of-rail bottom toasts (`toastRect.left >= railRect.right`), non-overlapping CSS files (`<= 700` lines each), and zero unintended horizontal overflow.
4. **Polite Camera, Torch & Microphone Teardown:**
   - Request camera or microphone access ONLY on explicit user tap/hold—never on page mount or background timers.
   - Immediately reset `torch` (`FLASHLIGHT`) constraints and call `track.stop()` on every `MediaStreamTrack` whenever capture completes, modal closes, navigation occurs, or an error is thrown.
   - Provide calm file-picker / AirDrop fallbacks and plain-English iPadOS/OS permission recovery steps when hardware access is blocked.
5. **Safari Browser Tab vs. Home-Screen PWA Parity:**
   - Maintain 100% feature parity in both standard Safari tabs (corporate MDM fallback) and standalone Home-Screen PWA mode, including SPA-only navigation, root Back-button sentinel protection, and isolated-storage container guidance.
   - Never use `<iframe>` for PDFs on iPadOS (always render locally via `<canvas>`).
6. **Two-Display Typography & Mobile-Portrait Wrapping Guardrails:**
   - **Wide Display (`> 480px` — iPad portrait/landscape, phone landscape, PC):** Honors `--ui-scale` (`80%`–`120%`) and full inline headings, labels, and `STORED ON THIS DEVICE` card badges.
   - **Mobile Portrait Display (`<= 480px` — iPhone/Android portrait):** Locks root font-size to `13.5px` (`100%`), hides `UI SCALE`, keeps `[data-single-row]` action strips on one horizontal band (`>= 44×44 px` targets, zero overflow at `390×844` and `360×800`), uses two-part semantic headings (hiding `&`, `,`, `—`, or `:` connectors when stacking), and wraps dynamic comma-joined modal items in atomic non-breaking spans so no non-final line ever ends with a dangling connector or split identifier.
7. **Modal Ergonomics, Sentence-Case Subtitles, Return-to-Top (`↑`) & Anti-Misread Typography:**
   - Enforce Blind-Reach polarity (safe `CANCEL`/`CLOSE`/`KEEP EDITING` left, explicit action verb right; ban `OK`/`YES`/`NO`/`SUBMIT`/standalone `CONFIRM`), Class 1 `closeOnBackdrop: false`, Class 2B dirty-form guards (`DISCARD UNSAVED CHANGES?`), single-step `PHOTO VIEWER → MARKUP` Back/Escape, `#main-scroll` modal scroll-lock, **Sentence case** on 1-line tool/card subtitles & guides, conditional bottom-center `↑` (`scrollTop >= 320px`, hidden over modals/toasts and `CREW COMMS`), and `slashed-zero tabular-nums` + mandatory leading zeros (`0.25`).
8. **Multi-Viewport Playwright E2E Mandate:**
   - Any UI, stylesheet, layout, or routing change MUST add or update Playwright assertions verifying **mobile portrait** (`390×844` and `360×800`), **mobile landscape** (`844×390`), and **iPad** (`834×1194`) viewports across `DARK`, `LIGHT`, and `RED` themes.

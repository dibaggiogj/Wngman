---
trigger: glob
globs: "**/src/**/*.css, **/src/features/camera-media/**, **/src/features/qr-sync/**, **/src/features/voice-dictation/**, **/src/pages/**"
description: "iPadOS & mobile touch targets, input zoom prevention, theme locks, camera/mic/torch teardown, PWA/Safari parity, and Playwright viewport checks."
---

# DownLock HUD — iPadOS UI, Stylesheet & Hardware Guardrails

Apply these rules whenever editing stylesheets, SPA pages, or camera/QR/voice feature controllers:

1. **Touch Targets & UI Scale Resilience (`>= 44×44 px`):**
   - Every interactive button, icon trigger, pill, toggle, tab, and close (`✕`) control MUST maintain at least a `44×44 px` hit area across the entire `--ui-scale` range (`80%`–`120%`, `13.5px` = `100%` baseline).
2. **iOS / iPadOS Safari Auto-Zoom Prevention (`16px+` Inputs):**
   - Keep text inputs, `<select>`, and `<textarea>` controls at a `16px+` effective font-size minimum on touch viewports where needed so iOS/iPadOS Safari never auto-zooms the viewport on focus.
3. **Graveyard-Shift Dark Default & Samsung/Android Light Locks:**
   - Preserve `#0b111a` graveyard-shift dark mode as default and `#eef2f7` daylight light mode locked with `color-scheme: only light` + `forced-color-adjust: none` so Samsung Internet / Android auto-dark never inverts colors.
   - Respect `env(safe-area-inset-*)`, `100dvh` full-screen modals, non-overlapping CSS files (`<= 700` lines each), and zero unintended horizontal overflow.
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
7. **Multi-Viewport Playwright E2E Mandate:**
   - Any UI, stylesheet, layout, or routing change MUST add or update Playwright assertions verifying **mobile portrait** (`390×844` and `360×800`), **mobile landscape** (`844×390`), and **iPad** (`834×1194`) viewports.

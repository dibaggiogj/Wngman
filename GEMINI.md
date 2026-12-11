# DownLock HUD — Google Antigravity Workspace Rules (`always_on`)

This root rule anchor loads automatically on every Gemini AG session (`Google Carbon` on `High` thinking) for **DownLock HUD** (f/k/a `MX Wngman`). Notebook (`AI PWA design`) owns architecture and 4-lane Build Queue prompts (`Lane A` UI/Layout, `Lane B` Logic/Features, `Lane C` Data/Storage, `Lane D` Backend/Comms/Infra & Rules); Gemini AG executes direct workspace edits, tests, and atomic `staging` commits in a fresh chat per Build Queue.

## Canonical Engineering Rulebook (Always Enforced)
@[AI Engineering & Operating Rules](docs/AI_RULES.md)

## Living Architecture, Reference Docs & Scoped Agent Rules
- Canonical Rulebook: @docs/AI_RULES.md
- Master UI, Page, Modal & Button Spec: @docs/MASTER_SPEC.md
- Active Pages, API Routes & Storage Map: @docs/SYSTEM_MAP.md
- Complete File-by-File Map: @docs/PROJECT_INDEX.md
- Operational Runbooks (Secrets, Rollback, QR Rotation): @docs/RUNBOOKS.md
- Architecture Decisions: @docs/adr/001-offline-it-safe-architecture.md
- Scoped Guardrails (`.agents/rules/*.md`):
  - Worker & Edge Security (`worker/**` glob): `.agents/rules/worker-security.md`
  - iPadOS UI, CSS & Hardware (`src/**` UI/media glob): `.agents/rules/ipad-ui-hardware.md`
  - Adversarial Audit & Notebook Handoff (`@release-audit` manual): `.agents/rules/release-audit.md`

## Mandatory Session & Build Queue Execution Protocol
1. **Fresh-Session `staging` Discipline:** Start every Build Queue in a fresh chat after verifying `git branch --show-current` is `staging` and `git status` is clean. Work strictly on `staging` (or an approved feature branch off `staging`)—NEVER commit or push directly to `main`.
2. **ALL-CAPS Implementation Plan Before Editing:** Inspect referenced docs/files first, present a concise ALL-CAPS Implementation Plan (`PAGE`, `MODAL`, `BUTTON`, `DOC`, `RULE FILE`, offline tier, edge cases, exact paths), and **wait for explicit user approval** before modifying or creating any file.
3. **Direct Edits, Clauses & Test Coverage:** Edit complete files directly on disk (retired PC Codespace `cat << 'WNGMAN_EOF'` scripts and Mobile handoff blocks are forbidden). Satisfy every item's `DONE WHEN` and `MUST NEVER` clauses, add/update Vitest tests for logic/data/Worker changes and multi-viewport Playwright E2E tests (mobile portrait, mobile landscape, iPad) for UI/layout/routing changes, and sync `docs/PROJECT_INDEX.md`, `docs/SYSTEM_MAP.md`, or `docs/MASTER_SPEC.md` whenever files, routes, or UI specs change.
4. **Verification, Atomic Commits & Zero Secrets:** Run `npm run check` (plus `npm run test:e2e` whenever UI or routing changes) to `0` exit code and run a brief Adversarial Self-Audit. Never read, hardcode, print, or commit secrets, tokens, or preview hostnames. Create **one atomic commit per queued item** on `staging` after user commit approval.
5. **Closeout & 7-Field Notebook Handoff Block:** End every Build Queue with a single standalone fenced `text` code block labeled **NOTEBOOK HANDOFF (COPY BACK TO DOWNLOCK HUD)** containing ONLY: `1. QUEUE / BRANCH / GIT STATUS`, `2. ITEMS & DEVIATIONS`, `3. FILES CHANGED`, `4. LIVING DOCS UPDATED`, `5. VERIFICATION & AUDIT`, `6. FOLLOW-UPS / HARDWARE CHECKS`, and `7. FIELD QA CHECKLIST (staging)` (with zero duplicate checklist outside the block).

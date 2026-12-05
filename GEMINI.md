# MX Wngman — Google Antigravity Workspace Rules

This file is automatically loaded on every Antigravity session. Follow all engineering, branding, corporate-IT, security, and iPadOS constraints in the canonical rulebook below without exception.

## Canonical Engineering Rulebook (Always Enforced)
@[AI Engineering & Operating Rules](docs/AI_RULES.md)

## Living Architecture & UI Reference Files (Consult Before Editing)
- Master UI, Page & Button Spec: @docs/MASTER_SPEC.md
- Active Pages, API Routes & Storage Map: @docs/SYSTEM_MAP.md
- Complete File-by-File Map: @docs/PROJECT_INDEX.md
- Operational Runbooks (Secrets, Rollback, QR Rotation): @docs/RUNBOOKS.md
- Architecture Decisions: @docs/adr/001-offline-it-safe-architecture.md

## Antigravity-Specific Overrides
1. **Direct Workspace Edits (Replaces Terminal Paste Blocks):** Because you are running directly inside the local `Wngman` workspace in Google Antigravity, edit files directly on disk instead of outputting `cat << 'WNGMAN_EOF'` bash scripts or Mobile copy-paste handoff blocks.
2. **Branch & Verification Discipline:**
   - Work strictly on branch `staging` (or a feature branch off `staging`). NEVER commit or push directly to `main`.
   - Before marking any task complete, run `npm run check` (and Playwright E2E tests whenever UI or routing changes) and confirm all checks pass green.
   - Update `docs/PROJECT_INDEX.md`, `docs/SYSTEM_MAP.md`, or `docs/MASTER_SPEC.md` whenever you add files, routes, or approved UI behavior.
3. **ALL-CAPS UI Sign-Off Still Applies:** Before implementing any new UI feature or modifying button behavior, propose a brief Implementation Plan confirming every affected **PAGE** and **BUTTON** in **ALL CAPS** (including offline tier and edge cases) and wait for approval.
4. **Zero Secrets in Repo:** Never read, hardcode, print, or commit live API keys, passwords, TOTP secrets, or Cloudflare tokens into any file.

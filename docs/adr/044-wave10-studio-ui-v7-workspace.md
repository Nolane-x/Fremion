# ADR-044: Studio UI v7 — 5-Zone Obsidian Editorial NLE Workspace, Bilingual Vietnamese/English (`i18n.js`), Command Palette (`Ctrl+K`) & Responsive Layouts (`W10-M2`)

- **Status:** Accepted
- **Date:** 2026-12-21
- **Wave:** Wave 10 (Milestone 2)
- **Authors:** Fremion Core Team
- **Related:** `ADR-013`, `ADR-019`, `ADR-022`, `ADR-025`, `ADR-029`, `ADR-035`, `ADR-043`, [docs/ROADMAP.md](../ROADMAP.md)

---

## Context

`W10-M1` (`ADR-043`) added the disk-persisted Human + AI collaboration store (`CollabStore`), session auto-discovery, REST/SSE endpoints (`/api/collab/*`, `/api/assets`, `/api/project/create`), and the stdio MCP server (`bin/fremion-mcp.js`). However, Browser/Desktop Studio (`src/studio/ui/*`) still used the single-language Wave 8 layout:
1. All toolbar controls, inspector panels, and shortcuts were English-only, without Vietnamese (`NFC`) localization or live language switching.
2. Secondary controls crowded the top header while lacking a keyboard-first `Ctrl+K` / `Cmd+K` Command Palette, frame-step/loop transport controls, collapsible left workspace rail (Scenes, Outliner, Assets, Tools), tabbed right dock (`Inspector` | `AI Co-Op` | `QA & Export`), or resizable timeline splitter.
3. Collaboration state (`GET /api/collab/state` and `collab-*` SSE events) was not yet surfaced in the Studio header presence pill or right dock.

---

## Decision

### 1. `src/studio/ui/i18n.js` — Bilingual Vietnamese (`NFC`) & English Engine
- Defaults to `'vi'` with strict `.normalize('NFC')` enforcement across every dictionary entry and template interpolation (`t(key, vars)`).
- Persists user locale choice (`'vi' | 'en'`) in `localStorage` (`fremion.studio.locale`, wrapped in `try/catch` for restricted origins) and updates `<html lang>` + `data-fm-locale`.
- `applyI18nToDom(root)` updates `[data-i18n]`, `[data-i18n-title]`, `[data-i18n-aria-label]`, and `[data-i18n-placeholder]` cleanly without overwriting dynamic counters or breaking existing DOM IDs/test contracts.

### 2. `src/studio/ui/command-palette.js` — Keyboard-First `Ctrl+K` / `Cmd+K` Palette
- Accessible modal dialog (`role="dialog"`, `aria-modal="true"`, focus trap, `ArrowUp`/`ArrowDown` roving `aria-activedescendant`, `Enter` execute, `Escape` close + focus restore).
- Implements Vietnamese-diacritic-insensitive fuzzy/substring matching (`foldVietnamese`, `scoreFuzzyMatch`) across bilingual keywords (`buildBilingualKeywords`), shortcuts (`<kbd>`), and dynamic workspace scenes from `#scene-switcher`.

### 3. 5-Zone Obsidian Editorial NLE Workspace (`index.html`, `studio.css`, `studio.js`, `server.js`)
- **Zone 1 (Top Command Bar, 44px):** Brand mark `FM`, `#scene-title`, `#scene-switcher`, `#scene-meta` (`tabular-nums`), `#cmd-palette-btn` (`Ctrl+K`), live `#collab-presence-pill` (`GET /api/collab/state` + SSE `collab-presence`), `#open-scene-btn` (desktop mode), `#undo-btn`, `#redo-btn`, `#lang-toggle-btn` (`VI`/`EN`), `#render-thumb-btn`, `#render-mp4-btn`, `#render-cancel-btn`, and `#right-dock-toggle-btn`.
- **Zone 2 (Collapsible Left Rail `44px` + `248px` Drawer):** `Scenes` (with `+ New Scene` W10-M4 slot), `Outliner` (clickable stage node tree), `Assets` (lazy `GET /api/assets` summary), and `Tools` (`#export-timings-btn`, `#export-excalidraw-btn`, `#import-excalidraw-btn`, `#import-excalidraw-file`).
- **Zone 3 (Dominant Center Stage + Bottom Transport Strip):** Preserves `#stage-viewport`, `#stage-scale-box`, `#fm-stage`, `#fm-math-layer`, `#qa-overlay`, `#stage-gizmo-overlay`, `#fm-orbit-gizmo`, adds `#pin-overlay` (W10-M3 hook), and places `#step-back-btn`, `#play-btn`, `#step-fwd-btn`, `#loop-btn`, `#audio-btn`, `#frame-readout`, `#mastering-readout`, `#safe-grid-btn`, `#ripple-mode-btn`, `#curve-editor-btn`, `#qa-overlay-btn`, `#proxy-scale-select`, and `#dope-sheet-toggle-btn` in a single compact row at `>= 1280px`.
- **Zone 4 (Tabbed Right Dock, `304px` on `>= 1200px`):** `Inspector` (active by default, keeping all existing inspector sections visible and clickable on initial load), `AI Co-Op` (`#collab-dock-root` + `#collab-badge`, live presence/proposals/messages, Review Pin Mode `P`, Auto-Repair trigger), and `QA & Export` (re-parents `#qa-section` cleanly without duplicate IDs + render/export actions).
- **Zone 5 (Bottom Resizable Multi-Track Timeline):** Adds `#timeline-resizer` (pointer drag + keyboard `ArrowUp`/`ArrowDown` with `[120, 420]` clamping) and `#timeline-ruler-ticks` above `#waveform-canvas`, `#waveform-marker-track`, `#dope-sheet-panel`, `#frame-scrubber`, and `#timeline-markers`.
- **Server Static Whitelist (`src/studio/server.js`):** Serves `/i18n.js` and `/command-palette.js` with `application/javascript; charset=utf-8`, `Cache-Control: no-store`, and `X-Content-Type-Options: nosniff`.
- **Keyboard Shortcuts (`studio.js`):** `Ctrl+K`/`Cmd+K`, `Space`, `←`/`→` (`Shift+←/→` ±10 frames), `Home`/`End`, `J`/`K`/`L`, `G`, `Q`, `P`, `Ctrl+Z`/`Ctrl+Y`, and `Escape`.

---

## R5 Scope Gate Checklist (`G1`–`G6`)
- **G1 (Core Contract Purity):** Zero changes to `src/index.js` (`88` browser-safe barrel modules intact); 100% of existing Studio DOM IDs and selectors preserved.
- **G2 (Zero Heavy Dependencies):** Pure Vanilla ESM + CSS — zero React, zero Tailwind, zero Webpack, zero external URLs.
- **G3 (Seek-Invariance Determinism):** Zero `Math.random()`, zero `Date.now()`, zero `Georgia` across all `src/studio/ui/*` files.
- **G4 (Visual QA Compliance):** Matte Obsidian palette (`#060608`, `#020203`, `#0E0E12`, `#121216`, `#18181F`), restraint accents (`#EAB308`, `#60A5FA`, `#14B8A6`, `#F87171`), `>= 4.5:1` contrast, `tabular-nums`, inline monochrome SVGs, zero horizontal overflow across `1440×900`, `1280×720`, and `800×600`.
- **G5 (Audio & Bilingual Support):** Vietnamese (`NFC`) default + instant `VI <-> EN` toggle persisted in `localStorage`.
- **G6 (Non-Goal Justification):** Focused educational Studio UI upgrade wired directly to `CollabStore` (`W10-M1`) and ready for `W10-M3`/`W10-M4` without NLE bloat.

---

## Verification
- `node --check` on all modified/new `.js` files.
- `test/w10m2.studio-ui-v7.test.js` (CI-wired in `linux-integration`) + `test/w10m1.collab-mcp.test.js`, `test/studio.server-ui.test.js`, `test/studio.v2.test.js`, `test/studio.v3.test.js`, `test/w6m2.desktop-studio.test.js`, `test/w6m5.studio-v4.test.js`, `test/w7m4.editorial-studio-director.test.js`, `test/w8m5.ecosystem-studio-director.test.js`, `test/index.barrel.test.js`, and `test/w7m1.ci-hygiene.test.js`.

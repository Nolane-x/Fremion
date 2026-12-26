# ADR-066: Wave 12.5 Milestone 3 — Comprehensive UX Overhaul Test Suite, `S21` Responsive Update, `v1.12.1` Release & Desktop EXE Rebuild (`W12.5-M3`)

- **Status:** Accepted
- **Date:** 2026-12-26
- **Wave / Milestone:** Wave 12.5 — Milestone 3 (`W12.5-M3`, Final Polish, Verification & `v1.12.1` Release)
- **Supersedes / Extends:** `ADR-063` (`W12-M9`), `ADR-064` (`W12.5-M1`), `ADR-065` (`W12.5-M2`)
- **Target Files:** `src/studio/ui/w12/{asset-browser-v2,motion-rig-panel,render-queue-panel}.js`, `test/w12_5.studio-ux-overhaul.test.js`, `test/w12m5.libraries-ui.test.js`, `.github/workflows/ci.yml`, `test/e2e/tier4/{s21-wave12-creative-suite,s20-wave11-board-authoring}.e2e.mjs`, `test/{w11m1.board-core-mcp,w12m2.project-manager,w12m7.character-motion}.test.js`, `package.json`, `package-lock.json`, `desktop/FremionStudioLauncher.cs`, `bin/fremion-mcp.js`, `docs/adr/{066-wave12-5-ux-overhaul-release-v1-12-1,README}.md`, `docs/{ROADMAP,STUDIO_GUIDE}.md`, `README.md`

---

## 1. Context & Problem Statement

Wave 12.5 Milestones 1–2 (`ADR-064`, `ADR-065`) delivered the 8-mode topbar navigation bar, responsive `More ▾` ARIA menu (`<= 1180px`), `Alt+1..8` shortcuts, 4-button Left Utility Rail quick-access hub, direct non-blocking workspaces for `Character`, `Camera`, `Sequence`, and `Render`, and degree-based (`°`) Character rig controls.

Two final visual/test polish defects remained before closing Wave 12.5 at **`v1.12.1`**:
1. **Below-the-fold project asset lazy loading (`src/studio/ui/w12/asset-browser-v2.js`):** Imported `project`-scoped thumbnails (such as `diamond.svg` sorting alphabetically behind 100+ built-in assets) carried `loading: 'lazy'`, preventing immediate decode in `#w12-assets-grid` until scrolled (`test/w12m5.libraries-ui.test.js:158`).
2. **Compact `800×600` Character auto-frame overflow (`src/studio/ui/w12/motion-rig-panel.js`):** `autoFrameActiveRig()` zoomed `#stage-scale-box` to `1.15–2.0×` even on viewports `<= 960px`, visually overlapping `#w12-viewport-zoom-bar` and cropping the character rig.

Additionally, Wave 12.5 required a dedicated Chrome CDP regression suite registered in CI, `S21` alignment with the responsive `8 / 4` mode switcher breakpoint, atomic `v1.12.1` version parity across JS/C#/MCP/tests, docs sync, and a rebuilt `< 200 KB` `dist/fremion-studio.exe`.

---

## 2. Architecture & Release Decisions

### 2.1 Surgical `W12.5-M2` Polish Fixes
- **`src/studio/ui/w12/asset-browser-v2.js`:** Switched thumbnail `loading` attribute to `(asset.scope === 'project' || asset.id === this._selectedId) ? 'eager' : 'lazy'` so user/project and selected assets decode immediately while keeping 250+ built-in assets lazy. Also cleared `this._gridEl.textContent = ''` inside `close()`, guarded `refresh()` with `!this._isOpen` and `_refreshSeq`, and guarded `open()` focus restoration with `!this._isOpen` because leaving hidden incomplete `loading="lazy"` `<img>` thumbnails attached in `document.images` (`79` → `1`)—or allowing an in-flight `refresh()` to re-populate them after `close()`—stalled `RenderGate.waitForReady({ checkMedia: true })` during subsequent scene switches (discovered by `test/w12_5.studio-ux-overhaul.test.js`).
- **`src/studio/ui/w12/render-queue-panel.js`:** Cleared `this._bodyEl` inside `deactivateWorkspace()` and `close()`, and guarded `_mutate()`'s `_renderBody()` call with `if (this.isOpen)`, so preview/compare `<img>` elements cannot remain attached inside `document.images` after leaving Render workspace or closing the modal.
- **`src/studio/ui/w12/motion-rig-panel.js`:** In `autoFrameActiveRig()`, when `typeof window !== 'undefined' && window.innerWidth <= 960`, clamp auto-frame transform to `{ zoom: 1, panX: 0, panY: 0 }` and store it in `_lastAutoFrameTransform` so compact `800×600` splits keep the entire rig unobstructed alongside `#w12-viewport-zoom-bar`, while resizing back above `960px` automatically re-frames via `reframeOnResize()`. Also switched `#w12-motion-rig-overlay` (`<svg>`) visibility toggles from the `.hidden` JS expando to `setAttribute('hidden', '')` / `removeAttribute('hidden')` (matching `camera-panel.js`) so the SVG is truly `display: none` and hidden from the accessibility tree when inactive.

### 2.2 Dedicated CI Regression Suite (`test/w12_5.studio-ux-overhaul.test.js`)
Registered in `.github/workflows/ci.yml` inside **`linux-integration`** (never `unit-matrix`, zero overlap) with isolated `userLibraryRoot`, `projectsRoot`, `packagesRoot`, and `sessionRegistryPath` under `os.tmpdir()`. Exercises real Headless Chrome CDP across both `desktopMode: true` and standard mode (`desktopMode: false`):
- Canonical 8-mode order (`VI`/`EN`), legacy IDs (`#mode-home-btn`, `#mode-stage-btn`, `#mode-board-btn`, `#mode-preview-btn`), exact EN `'Board'`, single-line `toolbarH <= 56px`, and zero horizontal overflow across `1440×900`, `1280×720`, `1181×720` (`8` tabs) and `1180×720`, `800×600` (`4` core tabs + `#mode-more-btn` `aria-haspopup="menu"`, keyboard wrap nav, active amber dot `.is-active`).
- Conflict-free `Alt+1..8` switching (blocked in `<input>`, `<textarea>`, `<select>`, `isComposing`) and focus restoration across all 4 Left Utility Rail quick-access buttons (`#rail-assets-v2-btn`, `#rail-components-btn`, `#rail-design-system-btn`, `#rail-layouts-btn`).
- Direct non-blocking workspaces for `Character` (on an isolated copy of `scenes/wave6-character-showcase/scene.js`), `Camera`, `Sequence`, and `Render`, verifying live `Space` / `Ctrl+K` shortcuts, all 10 bilingual joint labels (`VI`/`EN`), degree (`°`) → radians `.motion.json` round-trip (`90°` → `~1.5708 rad`), human-friendly override status badges, all 4 tabs docked and at `800×600` (`zoom === 1`, zero zoom-bar overlap), and empty-rig CTA switching cleanly while staying in `character` mode without mutating repo scenes.

### 2.3 `S21` Responsive Update, `v1.12.1` Parity & Untouched Surface
- Updated `test/e2e/tier4/s21-wave12-creative-suite.e2e.mjs` `checkModeToggleSingleLine()` to expect `window.innerWidth <= 1180 ? 4 : 8` visible buttons inside `#workspace-mode-toggle`.
- Bumped **`1.12.0` → `1.12.1`** atomically across `package.json`, `package-lock.json` (both entries), `desktop/FremionStudioLauncher.cs`, `bin/fremion-mcp.js` (`MCP_SERVER_INFO.version` only — `8` resources / `34` tools unchanged), `test/w11m1.board-core-mcp.test.js`, `test/w12m2.project-manager.test.js`, `test/w12m7.character-motion.test.js`, `test/e2e/tier4/s20-wave11-board-authoring.e2e.mjs`, and `test/e2e/tier4/s21-wave12-creative-suite.e2e.mjs`.
- Rebuilt `< 200 KB` `dist/fremion-studio.exe` (`npm run build:studio-exe`, kept untracked) and refreshed local Windows Desktop Studio (`v1.12.1`).
- Kept `src/index.js` (`88` modules), `src/studio/w12/`, and `src/render/` **100% untouched**. Zero new runtime dependencies.

---

## 3. Verification Scope
- Syntax checks (`node --check`) on every new/modified `.js`/`.mjs` file.
- Pure-Node batch: `w7m1.ci-hygiene`, `index.barrel`, `w6m2.desktop-studio`, `w10m1.collab-mcp`, `w11m1.board-core-mcp`, `w12m2.project-manager`, `w12m7.character-motion`, `w12m8.render-workspace`.
- Headless Chrome UI & Tier 4 E2E (sequential): `w12m5.libraries-ui`, `w12_5.studio-ux-overhaul` (plus refreshed `w12_5_m2_character_split_800x600_vi.png` when `FREMION_CAPTURE_SCREENSHOT_DIR` is set), `w12m7.character-motion-ui`, `w12m6.camera-director-ui`, `w10m2.studio-ui-v7`, `S21`, and `S20`.
- Build & install checks: `dist/fremion-studio.exe < 204,800` bytes and `fremion studio status --json` (`version: "1.12.1"`, `healthy: true`, `hashOk: true`).

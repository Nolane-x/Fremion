# ADR-065: Wave 12.5 Milestone 2 — Direct Non-Blocking Workspaces (`Character`, `Camera`, `Sequence`, `Render`), Canvas Mode Parity & Human-Friendly Character Rig UX (`W12.5-M2`)

- **Status:** Accepted
- **Date:** 2026-12-26
- **Wave / Milestone:** Wave 12.5 — Milestone 2 (`W12.5-M2`, Direct Workspaces & Character Rig UX)
- **Supersedes / Extends:** `ADR-057` (`W12-M3`), `ADR-060` (`W12-M6`), `ADR-061` (`W12-M7`), `ADR-062` (`W12-M8`), `ADR-064` (`W12.5-M1`)
- **Target Files:** `src/studio/ui/{index.html,w12.css,i18n.js,studio.js}`, `src/studio/ui/w12/{motion-rig-panel,camera-panel,sequence-panel,render-queue-panel,composition-guides,object-workspace,dock-layout-manager}.js`, `docs/adr/{065-wave12-5-direct-workspaces-character-camera-sequence-render,README}.md`

---

## 1. Context & Problem Statement

In `W12.5-M1` (`ADR-064`), all 8 workspaces were promoted into the topbar mode switcher and `Alt+1..8`, but `Sequence`, `Character`, `Camera`, and `Render` still opened as blocking modal overlays with dimmed backdrops and Tab focus traps. Furthermore, Character Motion Designer exposed raw internal bone keys (`shoulderR`, `elbowL`) and raw radian sliders without degree inputs or an empty-rig onboarding CTA.

`W12.5-M2` promotes all 4 secondary modes into first-class non-blocking workspaces while preserving 100% compatibility with legacy modal triggers and all existing test suites (`w12m3`, `w12m6`, `w12m7`, `w12m8`, `w10m2`, `w12m4`, `w12m5`), zero backend/MCP/barrel changes, and zero new dependencies.

---

## 2. Architecture Decisions

### 2.1 Dual-Presentation Controllers & Focus Encapsulation
Each of the 4 controllers (`motion-rig-panel.js`, `camera-panel.js`, `sequence-panel.js`, `render-queue-panel.js`) now cleanly distinguishes **`presentation: 'workspace'`** from **`presentation: 'modal'`**:
- **Workspace mode** (topbar tabs, `More ▾`, `Alt+2/5/6/8`): `isWorkspaceActive = true`, `isModalOpen = false` (`isOverlayModalOpen = false` for Sequence). No dimmed backdrop, no Tab focus trap, and `Ctrl+K` / `Alt+1..8` remain live. Global Stage shortcuts (`Space`, `J/K/L`, `Arrows`, `Shift+1/2/0`) stay live in canvas modes (`stage`, `character`, `camera`).
- **Modal mode** (legacy triggers `#w12-open-motion-designer-btn`, `#w12-open-camera-director-btn`, Home `[data-open-sequence]`, `#open-render-queue-qa-btn`, `#open-render-queue-tools-btn`): exact legacy `role="dialog"`, `aria-modal="true"`, backdrop, Tab/Shift+Tab trap, IME Escape guard, and global shortcut suppression.
- All 4 controllers expose `getRestoreFocusTarget()` / `setRestoreFocusTarget(el)` so `studio.js` no longer mutates private `_restoreFocusEl` / `_returnFocusEl` fields directly.
- `close({ restoreFocus, notifyClose })` and `deactivateWorkspace({ restoreFocus, notifyClose })` decouple user Back-to-Stage actions (calling `setWorkspaceMode('stage')`) from programmatic mode transitions (`notifyClose: false`), preventing recursion and stale focus restoration.

### 2.2 DOM Containers & Responsive Layout
- Added `<aside id="w12-mode-dock" class="fm-w12-mode-dock" ... hidden>` inside `#fm-workspace-main` next to `#inspector-panel`.
  - Desktop (`> 960px`): `--fm-w12-mode-dock-w` (default `380px`, resizable `320..520px` via `#w12-right-resizer` relocated before `#w12-mode-dock`, without overwriting `#inspector-panel` `rightWidth` `304px`).
  - Compact (`<= 960px` / `800×600`): stacks cleanly below the Stage with `width: 100%; max-height: min(192px, 32vh); overflow: auto;` (lowered from `min(260px, 40vh)` after Chrome measurements showed `260px/40vh` overlapped `#left-drawer` at `800×600`, ensuring `drawerClearsDock === true` and zero horizontal overflow).
- Added `<section id="render-workspace" class="fm-render-workspace" role="tabpanel" aria-labelledby="mode-render-btn" ... hidden>` after `#preview-workspace` to host reparented `#w12-render-queue-modal` (`max-width: 1360px; height: 100%`) directly below `.fm-toolbar`.
- `#sequence-workspace[data-presentation="workspace"]` switches from `position: fixed; inset: 0;` to in-flow `position: static; flex: 1 1 auto; min-height: 0;`, while inner chapter/shot dialogs (`#seq-chapter-modal`, `#seq-shot-modal`, delete modals) remain `position: fixed` `role="dialog"` `aria-modal="true"`.
- Added `.fm-sr-only` utility in `src/studio/ui/w12.css` while preserving `--fm-w12-left-w, 248px` and `--fm-w12-right-w, 304px` literals untouched.

### 2.3 Split-Workspace `Character` & Human-Friendly Rig UX
- `MotionRigPanelController.activateWorkspace(dockHostEl)` reparents `#w12-motion-modal` into `#w12-mode-dock`, auto-enables `#w12-motion-rig-overlay` (restoring on exit only if auto-enabled), and auto-frames the active `StickCharacterRig` via `compositionGuides.getViewportTransform()` / `setViewportTransform({ zoom, panX, panY })` (`zoom` clamped `1.15–2.0×`, prior Stage transform saved on enter and restored on exit).
- All 10 FK joints display bilingual human labels (`Thân trên` / `Upper Torso`, `Đầu` / `Head`, `Vai trái` / `Left Shoulder`, `Khuỷu trái` / `Left Elbow`, `Vai phải` / `Right Shoulder`, `Khuỷu phải` / `Right Elbow`, `Hông trái` / `Left Hip`, `Gối trái` / `Left Knee`, `Hông phải` / `Right Hip`, `Gối phải` / `Right Knee`), with technical bone key and radians preserved in `title`.
- Canonical `#w12-motion-bone-${bone}` range sliders and `#w12-motion-con-min/max-${bone}` constraint inputs remain in **radians** (zero `.motion.json` schema change; full `w12m7` compatibility), paired with primary **degree (`°`)** numeric inputs (`#w12-motion-bone-deg-${bone}`, step `0.1` so every 1-decimal `radToDeg()` value and decimal bound passes HTML5 constraint validation with zero `stepMismatch`) and live formatted `°` readouts (`120°` / `120.3°`) converting bidirectionally `deg ↔ rad` with constraint clamping.
- `reframeOnResize()` re-runs `autoFrameActiveRig()` on viewport/splitter resizes only when the current viewport transform still matches `_lastAutoFrameTransform` (so manual `Space`-drag pans are never clobbered).
- Command Palette (`Ctrl+K`) entries for `sequence`, `character`, `camera`, and `render` route through `setWorkspaceMode(...)` so they always open direct workspaces instead of tearing reparented panels back into modals behind an empty dock.
- Shared `_renderRigStatusBadge(badgeEl)` displays **`Chưa chỉnh sửa riêng`** / **`Đang áp dụng bản chỉnh`** (EN: **`No custom overrides`** / **`Custom overrides active`**) with `title="seq:${seq}"`, `data-seq="${seq}"`, and `<span class="fm-w12-motion-seq-meta fm-sr-only"> · seq:${seq}</span>`.
- When the active scene has zero `StickCharacterRig` nodes, renders an Obsidian Editorial empty-state card with `#w12-motion-open-sample-btn` (selects `scenes/wave6-character-showcase/scene.js` or matching character/showcase scene via `GET /api/scenes` + `POST /api/scene/select` while staying in `character` mode, falling back to `home` if absent) and `#w12-motion-new-scene-btn` (opens New Scene flow).

### 2.4 Split-Workspace `Camera` & Canvas Mode Parity
- `CameraPanelController.activateWorkspace(dockHostEl)` reparents `#w12-cam-modal` into `#w12-mode-dock`, auto-enables `#w12-camera-path-overlay` (restoring prior visibility on exit only if auto-enabled), and leaves live Stage + NLE Timeline fully interactive beside it.
- Shared `isCanvasWorkspaceMode(mode)` (`mode === 'stage' || mode === 'character' || mode === 'camera'`) aligns `studio.js` (Outliner gizmo sync, Undo/Redo gating, mode transitions), `composition-guides.js` (`Space`-drag pan, `Shift+1/2/0`, plus `getViewportTransform()`/`setViewportTransform()`), `object-workspace.js` (layer shortcuts), and `dock-layout-manager.js` (`_syncResizerVisibility()` and mode-dock width resizing).

---

## 3. Compatibility & Verification Summary
- Untouched files: `src/index.js`, `package.json` (`1.12.0`), `package-lock.json`, `bin/fremion-mcp.js` (`1.12.0`, `8/34`), all backend stores/routes, all existing test files, `dist/`, and pre-existing untracked files under `scenes/`.
- Verified via `node --check`, pure-Node hygiene/barrel/render-workspace tests, 1:1 `vi`/`en` i18n NFC parity check, all 7 Chrome UI suites (`w12m3`, `w12m6`, `w12m7`, `w12m8`, `w10m2`, `w12m4`, `w12m5`), and 6 real Chrome CDP visual screenshots (`1440×900`, `1280×720`, `800×600`).

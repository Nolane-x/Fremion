# ADR-050: Infinite Storyboard Canvas UI (`Board` ↔ `Stage` Mode) (`W11-M2`)

**Status:** Accepted  
**Wave:** Wave 11 (Milestone M2)  
**Depends On:** [`ADR-049`](./049-wave11-board-core-mcp-codec.md)  
**Target Files:**
- `src/studio/ui/panel-registry.js`
- `src/studio/ui/board-canvas.js`
- `src/studio/ui/index.html`
- `src/studio/ui/studio.css`
- `src/studio/ui/studio.js`
- `src/studio/ui/i18n.js`
- `src/studio/board-store.js`
- `src/studio/server.js`
- `test/w11m2.board-canvas.test.js`
- `.github/workflows/ci.yml`

---

## 1. Context & Problem

`W11-M1` (`ADR-049`) delivered the disk-persisted Excalidraw v2 storyboard store (`board.excalidraw`), shared Canvas2D renderer (`src/studio/ui/board-renderer.js`), REST/SSE endpoints (`/api/board/*`, `board-updated`), Headless Chrome PNG capture (`GET /api/board/capture.png`), and stdio MCP tools (`studio_board_{get,draw,capture_png,compile}`).

Creators still lacked an interactive in-Studio workspace to draw 16:9 storyboard frames, sketch shapes/arrows/text/freedraw, review & approve live AI drafts, inspect corrupted board files safely, and compile 1-way into runnable `scene.js` modules without cluttering the existing Stage NLE workspace.

## 2. Decision

1. **`workspace-mode` Extension Slot:**
   - Extend `VALID_PANEL_SLOTS` in `src/studio/ui/panel-registry.js` with `'workspace-mode'` (preserving all 4 existing slots: `'left-rail'`, `'right-dock'`, `'inspector-section'`, `'stage-overlay'`).
   - Register `#board-workspace` and `#mode-board-btn` under `'workspace-mode'`.

2. **Clean Full-Bleed `Board` ↔ `Stage` Mode Switch:**
   - Preserve 100% of existing DOM IDs in `index.html`.
   - Mount compact segmented toggle `#workspace-mode-toggle` (`#mode-stage-btn` active by default, `#mode-board-btn`) in `.fm-toolbar-center`, keeping `1440×900` and `1280×720` single-row and `800×600` unclipped with zero horizontal overflow.
   - Switching to `Board` pauses Stage playback, closes Stage popovers, hides `#fm-workspace-main` and `#timeline-bar`, displays full-bleed `#board-workspace`, resizes/renders immediately, and fetches `GET /api/board`.
   - Switching back to `Stage` restores `#fm-workspace-main` + `#timeline-bar`, re-scales Stage, and re-syncs top-bar `#undo-btn`/`#redo-btn` to `CollabStore` + local Stage history.

3. **Pure-Browser `BoardCanvasController` (`src/studio/ui/board-canvas.js`):**
   - Directly reuses `renderBoardCanvas`, `computeBoardBounds`, `computeFrameBounds`, `resolveFrameList`, and `BOARD_THEME` from `/board-renderer.js` (zero duplicated rendering logic).
   - Zero `node:*`, zero `Math.random()`, zero `Date.now()`, zero `Georgia`, zero external URLs, zero unsafe DOM sinks, strict `.normalize('NFC')`.
   - Infinite pan/zoom clamped `[0.05, 4.0]`, cursor-centered `Ctrl/Meta+Wheel` zoom, plain wheel pan, `Hand (H)` / `Space+drag` / middle-mouse pan, and `Off / 10px / 20px` snap-to-grid cycle.
   - Left floating Obsidian tool rail with 10 tools (`V` Select, `H` Hand, `G` Frame 16:9, `R` Rect, `O` Ellipse, `D` Diamond, `L` Line, `A` Arrow, `T` Text, `F` Freedraw) using inline SVG icons (`createElementNS`) and bilingual `VI`/`EN` tooltips.
   - Direct manipulation: click/Shift-click selection, marquee drag, drag-to-move, **8 resize handles** (with `Shift` aspect-ratio lock), **rotation handle**, `Delete`/`Backspace`, `Ctrl+D`/`Cmd+D` duplicate, arrow nudge, and IME-safe inline `<textarea>`/`<input>` editor (protects Vietnamese Telex/VNI composition!).
   - Contextual Obsidian style bar (stroke/fill swatches, stroke width `1`/`2`/`4`, opacity `10..100`, frame title input, Duplicate/Delete), top-right action strip (Snap, Zoom `−`/`%`/`+`/`Fit`, `Accept AI Drafts` pill with live badge, `Capture PNG` inline preview modal, `Compile → Scene`), and bottom Frame Navigator strip (`#1`, `#2`, ... + `+ Frame 16:9`).
   - Mode-scoped Undo/Redo (`POST /api/board/undo` & `POST /api/board/redo`), independent from `CollabStore`.
   - Non-destructive optimistic updates persisted via `POST /api/board/draw` with pre-drag `rollbackDoc` restoration on HTTP rejection.
   - Conflict-safe live SSE `board-updated` sync: defers refresh while dragging, inline editing, or IME composing, flushing automatically upon completion, with toast notification on new AI draft elements.
   - Degraded `boardError` alert banner disables destructive board mutations until `board.excalidraw` is recovered and reloaded.

4. **Honest 1-Way Compile Modal (`#board-compile-modal`):**
   - Explicitly states that compilation is 1-way (`board.excalidraw` → new `scene.js`, never synced back).
   - Supports target `scenes/<name>/scene.js` path validation, `sceneId`, optional Vietnamese NFC `title` (now accepted and exported cleanly by `BoardStore.compileBoardToScene` and `POST /api/board/compile`), `includeDrafts`, unchecked-by-default `overwrite`, `unapproved-drafts` warning display, and 1-click **"Mở trong Stage"** (`POST /api/scene/select` + switch to `Stage` mode).

5. **Static Asset Serving & Security:**
   - Serve `/board-canvas.js` from `UI_DIR` with `Cache-Control: no-store` and `X-Content-Type-Options: nosniff`.
   - `src/index.js` remains 100% untouched (`88` modules).

## 3. Verification

- Real Headless Chrome CDP suite `test/w11m2.board-canvas.test.js` registered in `.github/workflows/ci.yml` (`linux-integration` only).
- Covers `Board` ↔ `Stage` mode switching, all drawing tools + Vietnamese NFC IME text persistence to disk, move/resize/rotate/duplicate/delete + mode-scoped undo/redo isolation, live AI SSE `board-updated` while inline editing + `Accept AI Drafts`, 1-way compile modal + `node --check` on compiled output, corrupted `board.excalidraw` read-only banner, real `capture.png` endpoints, and responsive overflow/clipping audit across `1440×900`, `1280×720`, and `800×600` (`VI` & `EN`).

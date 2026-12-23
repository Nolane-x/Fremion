# ADR-052: Direct Timeline CRUD UI (`Beat` / `Chapter` / `Marker`) (`W11-M4`)

**Status:** Accepted  
**Wave:** Wave 11 (Milestone 4)  
**Target Files:** `src/studio/ui/timeline-editor.js`, `src/studio/ui/{index.html,studio.css,studio.js,i18n.js,waveform.js}`, `src/studio/server.js`, `test/w11m4.timeline-crud-ui.test.js`, `.github/workflows/ci.yml`

---

## 1. Context & Problem

`W11-M3` (`ADR-051`) delivered full declarative add/rename/edit/delete CRUD for `markers`, `beats`, and `chapters` inside `Timeline.loadTimings()` and `POST /api/timings` (`<sceneDir>/<stem>.timings.json`), preserving hand-written `scene.js` byte-for-byte. However, Browser Studio still lacked a direct, IME-safe, bilingual UI for creating, renaming, editing, jumping to, and deleting these three timeline entities without manually editing JSON sidecars.

## 2. Decision

1. **Browser-Safe `TimelineEditorController` (`src/studio/ui/timeline-editor.js`):**
   - Pure browser ESM with zero `node:*` imports, zero `Math.random()` / `Date.now()`, zero `Georgia`, zero external URLs, zero unsafe DOM sinks, and strict `.normalize('NFC')` normalization.
   - Registered cleanly via `StudioPanelRegistry` (`'stage-overlay'` slot) with compact `+ Beat`, `+ Chapter`, `+ Marker`, and count-badge toggle triggers inside `#timeline-dock-header` (keeping the default Stage workspace sleek and avoiding clipping at `800×600`).
   - Provides full direct CRUD via floating Obsidian overlays (`#timeline-editor-panel` and `#timeline-crud-popover`) with zero `window.confirm()` / `window.prompt()`:
     - **`Marker`**: Add at playhead or custom time/frame, live `timeSec` ↔ `frame` sync, Obsidian palette color swatches (`#EAB308`, `#60A5FA`, `#F87171`, `#14B8A6`, `#F5F5F7`), optional NFC note, rename/edit, jump-to, delete (incl. `scene.js`-defined markers via `deletedMarkers`).
     - **`Chapter`**: Add/rename/edit NFC title with live `durationSec` ↔ `endSec` sync, jump-to, delete (incl. `scene.js`-defined chapters via `deletedChapters`).
     - **`Beat`**: Add/rename/edit NFC `id`/`label`, narration/note `text`, optional `chapter`, live `durationSec` ↔ `endSec` sync, and a validated `ease` selector populated strictly from `Object.keys(EASINGS)` in `src/core/easing.js`, jump-to, delete (incl. `scene.js`-defined beats via `deletedBeats`).
   - Displays honest origin badges (`scene.js`, `sidecar`, `scene.js + sidecar`) and persists strictly via `POST /api/timings` with `X-Fremion-Token` CSRF header while preserving existing `tweens`, `voiceTracks`, `markers`, `beats`, `chapters`, and `deleted*` lists.

2. **IME, Shortcut, Validation & Undo/Redo Hardening:**
   - Live client-side validation blocks save (disabled button + `role="alert"` inline error) for empty/oversized labels, duplicates, negative/non-finite times, non-integer frames, `duration <= 0`, `end <= start`, and unknown easing names.
   - Optimistic-free commits surface real `POST /api/timings` HTTP error responses (`400`/`403`/`404`/`413`/`500`) inline without corrupting local state.
   - Suppresses all Studio shortcuts (`Space`, `P`, arrows, `Ctrl+Z`/`Ctrl+Y`, `Ctrl+K`) while `#timeline-crud-popover` is open or during Vietnamese Telex/VNI IME composition (`compositionstart`..`compositionend`). Implements `Escape` cancel, `Tab`/`Shift+Tab` focus trap, and focus restoration to opener.
   - Tracks `baseTimingsSnapshot` and `timingsSidecar` in `studio.js` so `Undo`/`Redo` (both local and `CollabStore` server-synced) and SSE `sidecar-updated` (`kind: 'timings'`) accurately revert/restore `deletedMarkers`/`deletedBeats`/`deletedChapters` and re-apply `contentSidecar` + `layoutSidecar`.

3. **Coexistence & Integration:**
   - Preserves all legacy DOM IDs (`#timeline-bar`, `#waveform-marker-track`, `#dope-sheet-panel`, `#markers-list`) and keeps `collab-panel.js` Review Pin dots untouched.
   - `waveform.js` optionally applies allowlisted Obsidian marker colors to `.fm-wf-marker` pills.
   - Full bilingual `VI` (`NFC`) / `EN` keys in `i18n.js`, plus 4 Command Palette entries (`Ctrl+K`).
   - Serves `/timeline-editor.js` from `src/studio/server.js` with `no-store` and `nosniff`.
   - `src/index.js` remains 100% untouched (`88` modules).

## 3. Consequences

- **Positive:** Creators can author and maintain complete `Beat`/`Chapter`/`Marker` timelines with Vietnamese NFC fidelity, live sync, Undo/Redo, and zero edits to `scene.js`.
- **Negative / Risk:** Renaming a `scene.js`-defined item records its original key in `deleted*` and writes the renamed entry to the sidecar array; deleting a `scene.js`-defined item via UI always records it in `deleted*`, so external manual edits to `.timings.json` must preserve `deleted*` arrays to avoid re-surfacing removed `scene.js` entries.

# ADR-053: Direct Stage Node Authoring & Inspector Content Editor UI (`W11-M5`)

- **Status:** Accepted
- **Date:** 2026-12-23
- **Wave / Milestone:** Wave 11, Milestone 5 (`W11-M5`)

## Context

`W11-M3` (`ADR-051`) delivered the browser-safe `<scene>.content.json` sidecar core (`src/studio/content-sidecar.js`) with 9 node kinds, `analyzeNodeEditability`, `validateContentSidecar`, `validateSafeLocalMediaSrc`, `applyContentSidecar`, REST/SSE endpoints (`/api/content`), `CollabStore` undo/redo history, and headless Chrome render parity. `W11-M4` (`ADR-052`) added direct Timeline CRUD (`Beat` / `Chapter` / `Marker`). Creators still needed a direct, non-destructive Studio UI to add, edit, hide/restore, and attach deterministic Foley cues to stage nodes without hand-editing `scene.js` or JSON.

## Decision

Introduce **`src/studio/ui/content-editor.js`** (`ContentEditorController`), pure browser ESM strictly adhering to Fremion's constitutional invariants (zero `node:*`, zero `Math.random()` / `Date.now()`, zero `Georgia`, zero external URLs, zero unsafe DOM sinks, strict `.normalize('NFC')` on all strings).

### Key Components

1. **`+ Add Node` Palette (`#content-add-node-btn` → `#content-add-node-popover`)**
   - Anchored cleanly inside `#stage-transport-bar` with compact responsive layout across `1440×900`, `1280×720`, and `800×600`.
   - Accessible `aria-modal="true"` dialog with click-catching backdrop, `Escape` dismissal, and strict `Tab` / `Shift+Tab` focus trap.
   - Supports all 9 `CONTENT_NODE_KINDS`: `text`, `math` (with live safe KaTeX preview via `/assets/katex/katex.mjs` + `fremionKatexTrust`), `rect`, `circle`, `line`, `arrow`, `image` (`/api/assets` local archival/scene picker + `validateSafeLocalMediaSrc`), `svg` (`/api/assets` `.svg` picker or inline XML sanitized via `sanitizeSvgXml`), and `character` (`StickCharacterRig` with pose, expression, `characterFps`, scale).
   - Persists immediately via `POST /api/content` (CSRF header, `loadSeq` stale guard, `CollabStore` Undo/Redo) and auto-selects the new node in `StageGizmo` & Inspector.

2. **Inspector Content Section (`#inspector-content-section`)**
   - Registered via `StudioPanelRegistry` (`slot: 'inspector-section'`, `order: 15`) inside the Right Dock `Inspector` tab.
   - Driven by `analyzeNodeEditability(node, state.contentSidecar)` displaying tier badge (`studio-added`, `sidecar-editable`, or `imperative-guarded`).
   - For `imperative-guarded` nodes (`AlwaysRedraw`, `Viewport3D`, `Mesh3D`, Signal-bound or custom procedural updater nodes), renders an amber warning banner listing `blockedFields`, disables blocked inputs while keeping `visible`/`opacity` editable, and provides a 1-click **"Open AI Co-Op"** button that switches cleanly to the AI Co-Op right-dock tab.
   - Provides NFC-safe `text` and `latex` editors (with live `fremionKatexTrust` KaTeX preview and inline rejection of disallowed commands), Obsidian color swatches + validated hex inputs, `strokeWidth`, `opacity` slider, `visible` toggle, character controls (`pose`, `expression`, `characterFps`), timing controls (`enterAt`, `enterDuration`, `exitAt`, `exitDuration`, validated `ease` dropdown from `EASINGS`), and an inline **Foley SFX Cue Editor** supporting all 28 `FOLEY_PRESETS` and reusing `ProjectHubController.auditionFoley()` (`generateFoleySamples()`).
   - Non-destructive Delete/Hide & Restore: deleting a `studio-added` node removes it from `addedNodes`; deleting/hiding a hand-written `scene.js` node appends its ID to `deletedNodeIds` (leaving `scene.js` byte-identical) with a 1-click Restore list.

3. **Safety, Concurrency & Command Integration**
   - Suppresses Stage shortcuts (`Space`, `P`, `Arrow*`, `Ctrl+K`, `Ctrl+Z`, `Ctrl+Y`) while typing in `#inspector-content-section` inputs/textareas, when `#content-add-node-popover` is open, or during Vietnamese Telex/VNI IME composition (`compositionstart`..`compositionend`).
   - Guards `POST /api/content` and history apply paths with `state.loadSeq` stale-response checks.
   - Preserves active typing/IME/unsaved drafts on incoming SSE `sidecar-updated` (`kind: 'content'`) events.
   - Full `VI` (NFC) / `EN` bilingual parity in `src/studio/ui/i18n.js` and 5 Command Palette (`Ctrl+K`) entries.
   - Serves `/content-editor.js` from `src/studio/server.js` with `Cache-Control: no-store` and `X-Content-Type-Options: nosniff`.
   - Keeps `src/index.js` untouched (88 modules).

## Consequences

- Creators can author, style, animate, attach Foley cues, hide, and restore stage nodes directly from Browser Studio with full Undo/Redo and zero mutation to `scene.js`.
- Verified in real Headless Chrome CDP (`test/w11m5.content-editor-ui.test.js`) added to CI `linux-integration`.

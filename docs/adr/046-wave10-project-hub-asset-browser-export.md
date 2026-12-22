# ADR-046: Project Hub, Interactive Scene Outliner, Searchable Asset/Foley/Pose Browser & Unified Export Center (`W10-M4`)

- **Status:** Accepted
- **Date:** 2026-12-22
- **Wave:** Wave 10 (Milestone 4)
- **Authors:** Fremion Core Team
- **Related:** `ADR-012`, `ADR-019`, `ADR-024`, `ADR-029`, `ADR-038`, `ADR-043`, `ADR-044`, `ADR-045`, [docs/ROADMAP.md](../ROADMAP.md)

---

## Context

`W10-M2` (`ADR-044`) and `W10-M3` (`ADR-045`) delivered the 5-zone Obsidian workspace, Command Palette (`Ctrl+K`), bilingual `VI`/`EN` engine, and interactive Human + AI Co-Creation UI. However, creators still faced four workflow gaps:
1. Creating a new scene relied on `window.prompt()` with no template picker, no live filename validation, and no Vietnamese/English display title input.
2. The left drawer `Scenes` list lacked search/filtering and resolution/fps/frameCount metadata badges.
3. The `Outliner` rendered a flat list without hierarchy, container expand/collapse chevrons, search filtering, or signature-guarded memoization to prevent 60fps DOM thrashing.
4. The `Assets` tab only showed group counts without searchable Foley/Pose/Action/Media browsing, live WebAudio Foley audition, or 1-click snippet copying; and exports lacked a unified modal supporting MP4 presets, `section` export, and validated `startFrame..endFrame` range export alongside PNG, Excalidraw JSON, and Timings JSON.

---

## Decision

### 1. `src/studio/ui/project-hub.js` — `ProjectHubController`
- Pure browser ESM registered via `StudioPanelRegistry` (`project-hub-scenes`, `project-hub-outliner`, `project-hub-assets` in `left-rail`; `new-scene-modal` and `export-center-modal` in `stage-overlay`) and served from `src/studio/server.js` (`/project-hub.js`, `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`).
- Zero external dependencies, zero external `http(s)://` URLs, zero `Math.random()`/`Date.now()`, zero legacy serif font references, zero unsafe DOM sinks (`document.createElement` + `textContent` only), zero `window.prompt()`, and strict `.normalize('NFC')` across all strings.
- Full `AbortController` + `dispose()` lifecycle cleanup.

### 2. Scenes & Templates Hub (`#panel-scenes`) & Inline New Scene Modal (`#new-scene-modal`)
- Diacritic-insensitive search across `/api/scenes`, rich Obsidian metadata cards (`width×height · fps · frames` cached per visited/active scene, `ACTIVE` badge, 1-click switch).
- Clicking `#new-scene-slot-btn` (or Command Palette `New Scene from Template…`) opens `#new-scene-modal` (`role="dialog"`, `aria-modal="true"`, `Tab`/`Shift+Tab` focus trap, `Escape` close restoring focus, `ev.isComposing` IME guard):
  - Displays all **5 real backend templates** from `src/studio/collab-helpers.js`: `blank`, `manim_proof`, `calculus_riemann`, `multi_camera`, `mesh_3d`.
  - Live filename validation (`validateSceneNameInput`): accepts either stem (`bai-giang-1` -> `scenes/bai-giang-1/scene.js`) or `.js`/`.mjs` filename (`bai-giang-1.js` -> `scenes/bai-giang-1.js`), rejecting traversal (`..`, `/`, `\`, leading `.`), spaces, and illegal characters loudly.
  - Optional NFC-normalized Vietnamese/English title input.
  - Submits `POST /api/project/create` with CSRF/desktop headers, refreshes `/api/scenes`, and auto-loads the newly created scene.

### 3. Interactive Hierarchical Scene Outliner (`#panel-outliner`)
- Walks actual `stage.root` & `stage.hud` hierarchy (including `MultiPlaneMedia._planeNodes` planes with `plane` badges, `HUD` badges, `AlwaysRedraw` `REACTIVE` badges, and visible/hidden indicators).
- Search/filter by node `id` or `type` (preserving matching ancestor chains).
- Expand/collapse chevrons for container nodes.
- Bidirectional selection sync with `StageGizmo` & Inspector (selecting on stage highlights, expands collapsed ancestors if needed, and scrolls the row into view).
- Memoized structural signature (`_computeOutlinerSignature`) prevents DOM mutations on identical frames during 60fps playback.
- Preserves `[data-outliner-node-id]` selectors inside `#left-outliner-list`.

### 4. Searchable Asset, Foley & Pose Browser (`#panel-assets`)
- Consumes exact `GET /api/assets` schema (`fonts`, `foleyPresets.{presets,categories,audioFiles}`, `characterAssets.{poses,actions}`, `workspaceFiles.{maps,archival,icons,sceneFiles}`, `templates.{projectTemplates,manimTutorials}`).
- Preserves the 6 clickable summary pills (`[data-asset-group]`, `[data-asset-count]`) and localized `[data-assets-retry]` error recovery inside `#left-assets-list`.
- 3 accessible sub-tabs (`role="tablist"`, `ArrowLeft`/`ArrowRight`/`Home`/`End` roving nav): **Foley SFX**, **Poses / Actions**, **Media / SVG** with live diacritic-insensitive search.
- **Deterministic Foley Audition:** calls `generateFoleySamples(preset, { seed: 42, volume: 0.55 }, sampleRate)` from `/src/index.js` into a lazily created `AudioContext` (safe fallback & status toast when WebAudio is unavailable/suspended, `.is-playing` visual state with clean teardown).
- **1-Click Copy Snippet:** uses `navigator.clipboard.writeText` with an accessible modal fallback (`#asset-copy-fallback`) pre-selecting a readonly `<textarea>` when clipboard access is blocked.

### 5. Unified Export Center Modal (`#export-center-modal`) & Backend Validation (`src/studio/server.js`)
- Accessible via Command Palette (`Ctrl+K`), `#open-export-center-btn` (`Tools` drawer), and `#open-export-center-qa-btn` (`QA & Export` tab), while preserving legacy `#render-mp4-btn`, `#render-thumb-btn`, `#render-cancel-btn`, `#export-timings-btn`, and `#export-excalidraw-btn`.
- 5 modes (`mp4`, `section`, `range`, `png`, `sidecars`):
  - Full MP4 (`outPath` confined to `renders/`, `crf`, `proxy`, even `width`/`height` in `[64, 7680]`, `fps` in `[1, 120]`, `--chunks`).
  - Section export listing real `scene.sections` from `GET /api/scene`.
  - Frame Range export with live `0 <= startFrame <= endFrame <= maxFrame` validation.
  - Current Frame PNG export.
  - Excalidraw JSON & Timings JSON one-click exports.
- Live progress bar (`role="progressbar"`), status label, Cancel button (`POST /api/render/cancel`), and actionable completion/error feedback synced with SSE `render-*` events and `GET /api/render/status`.
- `POST /api/render` in `src/studio/server.js` enforces `assertAllowedObjectKeys` plus strict integer/range/section/flag-injection validation for `section`, `startFrame`, `endFrame`, `width`, `height`, and `fps` (returning HTTP `400` loudly on invalid inputs) and forwards `--section`, `--start-frame`, `--end-frame`, `--width`, `--height`, `--fps` to `bin/fremion.js`.

### 6. Global Shortcut Guard & Bilingual Parity
- `studio.js` checks `state.projectHub?.isModalOpen` at the top of the global `keydown` listener so `Ctrl+K`, `P`, `Space`, `J`/`K`/`L`, `G`, `Q`, arrows, and `Ctrl+Z` never leak behind `#new-scene-modal`, `#export-center-modal`, or `#asset-copy-fallback`.
- Full Vietnamese (`NFC`) and English parity added to `src/studio/ui/i18n.js` (`hub.*`, `newScene.*`, `exportCenter.*`, `cmd.*`).

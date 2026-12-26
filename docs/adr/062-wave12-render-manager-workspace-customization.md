# ADR-062: Wave 12 System 5 Render Manager & System 6 Workspace Customization (`W12-M8`)

- **Status:** Accepted
- **Date:** 2026-12-26
- **Milestone:** Wave 12 Milestone 8 (`W12-M8`)
- **Depends on:** ADR-055, ADR-056, ADR-057, ADR-058, ADR-059, ADR-060, ADR-061

---

## Context

Following Wave 12 Milestones 2–7 (Project Home, Sequence & Preview Theater, Object & Layer Workspace, Assets/Components/Design System, Camera Director, Character Motion Designer), Fremion Studio requires two final studio-grade workflow systems without introducing any new runtime dependencies, topbar bloat, or non-determinism:

1. **System 5 — Render Manager (`fremion.render-queue/v1`):**
   Creators need a durable multi-job FIFO export queue supporting built-in immutable presets and custom presets, deterministic filename templating (zero wall-clock timestamps), export scopes (`scene`, `range`, `section`, `frame`, `sequence`), pause/resume/cancel/retry/reorder/delete/clear-finished lifecycle, persistent history with SHA-256 checksums and failure diagnostics, safe HTTP `Range` artifact previewing, and side-by-side / split-wipe output comparison.
2. **System 6 — Workspace Customization (`fremion.workspace-layouts/v1`):**
   Creators working across authoring, storyboarding, character animation, camera layout, preview review, and production need 6 built-in named layouts, user-scoped and project-scoped custom preset CRUD, accessible draggable splitters, right-dock pin/float/re-dock and tab reordering, responsive clamping at `<= 960px` (`800×600`), and instant `Ctrl+K` Command Palette switching while keeping every existing DOM ID and `#workspace-mode-toggle` strictly single-line.

---

## Decisions

### 1. System 5 — Render Manager

- **Store (`src/studio/w12/render-queue-store.js`):**
  - Persists atomically at `<projectDir>/render-queue.json` (managed projects) or `<sceneDir>/render-queue.json` (standalone scenes), serialized through `sharedStoreQueues` and guarded by `src/studio/w12/path-guard.js`.
  - Ships 8 built-in immutable export presets (`mp4-1080p60`, `mp4-4k60`, `mp4-shorts-9x16`, `mp4-square-1x1`, `png-sequence`, `png-thumbnail`, `wav-audio`, `project-bundle`). Custom presets are CRUD-managed; built-in presets reject overwrite/delete with `403`.
  - Deterministic `namingTemplate` default `'{scene}_{preset}_{seq}'`, restricted strictly to `{project}`, `{scene}`, `{preset}`, `{format}`, `{seq}`, `{width}`, `{height}`, `{fps}` (zero timestamps); rejects encoded traversal (`%2e%2e`, `%00`, `%2f`, `%5c`) and reserved/protected rendered segments with `400`, and deterministically appends `_${seq}` whenever `{seq}` is omitted to prevent silent overwrites. `outputSubdir` defaults to `'renders'` and is strictly relative inside the authorized root, blocking `.fremion-library`, `render-queue.json`, `workspace-layouts.json`, and `sequence.json`.
  - Single-worker FIFO execution engine with injectable `renderExecutor` and `canStartJob` hook for pure-Node unit tests. Tracks per-job `AbortController` and `finalizedPromise` so `cancelJob()` and `dispose()` cleanly abort active renders (including `captureSceneFrames()` / `renderSceneThumbnail()` mid-flight CDP cancellation and partial artifact cleanup) and commit finalized history entries with zero orphan Chrome/FFmpeg processes. Re-authorizes `scenePath` on retry and execution, strips absolute `scenePath` from serialized API payloads (exposing relative `sceneRelPath`), returns `500` for corrupted on-disk stores, and populates `outputExists`/`previewExists` in `compareJobs()`.
  - Real `server.js` execution backend wires:
    - `png-thumbnail`: `renderSceneThumbnail()` with `AbortSignal` and partial-file cleanup
    - `png-sequence`: `captureSceneFrames()` writing `frame_000000.png`... + `manifest.json` (supports `sequence` scope with shot-FPS-accurate frame resampling, `AbortSignal`, and recursive partial-dir cleanup)
    - `mp4`: tracked `bin/fremion.js render` child with `FREMION_PROGRESS_LINES=1`, optional `-an` audio strip when `includeAudio === false`, native-FPS shot rendering + FFmpeg `fps=` conforming when `cfg.fps !== shot.fps`, and FFmpeg concat demuxer for `sequence` scope
    - `wav`: `OfflineMixer` + `encodeWav` (48kHz stereo mastered to `-14 LUFS` when enabled; uses native shot FPS in `sequence` scope for exact duration)
    - `bundle`: `projectStore.packageProject()` producing deterministic POSIX USTAR `.tar.gz` copied into the queue output directory (excluding `renders/`, active configured render output subdirs, `render-queue.json`, and `workspace-layouts.json` from both `packageProject()` and `auditIntegrity()`)
  - Coordinates mutual exclusion with legacy `activeRenderJob` in `POST /api/render` and `GET /api/render/status` (`busy` includes `renderQueueStore.isBusy()`), deferring queued jobs cleanly via `canStartJob`/`kickPending()` and `waitForLegacyRenderIdle(signal)` instead of permanently failing them; rejects `POST /api/render-queue/jobs` and `retry` with `409` when `activeState?.mode === 'memory'`.
  - Walks upward in `resolveActiveProjectId()` and `RenderQueueStore._resolveStorage()` so nested project scenes (`projects/<slug>/scenes/act1/scene.js`) correctly resolve their project root.
- **Routes (`src/studio/w12/render-routes.js`):**
  - Mounts `/api/render-queue*` with `verifyCollabRead` on reads/output/compare and `verifyHumanMutation` on all queue/preset/settings mutations, `If-Match`/`expectedSeq` (`409`), `405` on unsupported verbs, prototype-pollution rejection (`400`), `X-Content-Type-Options: nosniff`, `Cache-Control: no-store`, `Content-Security-Policy: sandbox; default-src 'none'` on non-media downloads, RFC 5987 UTF-8 + ASCII fallback `Content-Disposition` for Vietnamese NFC filenames, and HTTP `GET`/`HEAD` + `Range` (`206`/`416`) streaming for `<video>`/`<audio>`.
- **UI (`src/studio/ui/w12/render-queue-panel.js`):**
  - Accessible `.fm-w12-modal-backdrop` modal launched from `#open-render-queue-tools-btn`, `#open-render-queue-qa-btn`, and `Ctrl+K` (zero topbar additions).
  - 4 single-row tabs (`New & Presets`, `Queue`, `History`, `Compare`) with inline confirm restoring focus to the exact delete button, focus trap including `video[controls], audio[controls]`, IME `Escape` guard, targeted in-place SSE progress updates that never interrupt inputs/playback/wipe drags, live media preview, missing-output warnings in Compare, localized enum/preset labels, and a single-request split-wipe / side-by-side output comparator with SHA-256 and config diff table.

### 2. System 6 — Workspace Customization

- **Store (`src/studio/w12/workspace-layout-store.js`):**
  - Schema `fremion.workspace-layouts/v1` persisted atomically at `<workspaceRoot>/.fremion-library/workspace-layouts.json` (per-user) and `<projectDir>/workspace-layouts.json` (per-project override).
  - 6 immutable named presets (`default` with `248px` left drawer / `304px` right dock, `storyboard`, `character-animation`, `camera-layout`, `preview-review`, `production`) plus user/project custom preset CRUD (`savePreset`, `updatePreset`, `duplicatePreset`, `deletePreset`, `resetToDefault`), active-scope defaulting when a project override is active, `savePreset` activation into effective scope, `resetToDefault({ clearProjectOverride: true })` clearing both override and user layout back to `'default'`, active-delete fallback to `'default'`, `500` on corrupted stores, and `liveOverrides` persistence.
- **Routes (`src/studio/w12/workspace-layout-routes.js`):**
  - Mounts `/api/workspace-layouts*` with `verifyCollabRead` on `GET`, `verifyHumanMutation` on mutations, `405`, `If-Match`/`expectedSeq` (`409`), prototype-pollution rejection (`400`), and SSE `workspace-layout-updated`.
- **UI (`src/studio/ui/w12/dock-layout-manager.js`):**
  - Injects `#w12-left-resizer` (`200..440px`) and `#w12-right-resizer` (`240..520px`) with pointer drag (and mid-drag listener cleanup on `dispose()`) + keyboard (`ArrowLeft`/`ArrowRight`/`Home`/`End`), integrates `#timeline-resizer` (`120..420px`) via CSS custom property `--fm-w12-timeline-h` (ignoring zero-drag clicks), adds compact `#w12-dock-controls` right-dock strip (tab reorder, pin, float/re-dock, layout manager button `#dock-workspace-btn`) without altering `.fm-dock-tabs` grid or existing IDs, clamps/suspends floating mode cleanly at `<= 960px` (removing floating amber border), applies effective layout on every project switch, autofocuses Rename with `Enter`/`Escape`, guards initial `load()` against overwriting newer live patches, and provides accessible layout management modal plus `Ctrl+K` instant preset switching.

---

## Constitutional Compliance

- Pure JS ESM, zero new runtime dependencies.
- `src/index.js`, `package.json`, `package-lock.json`, and `bin/fremion-mcp.js` remain untouched.
- Zero `Math.random()`, `Date.now()`, `performance.now()` (in `src/`), module-global mutable counters, `Georgia`, external URLs, unsafe DOM sinks, inline `style` attributes/strings, `window.confirm`/`alert`/`prompt`, or personal paths.
- 1:1 `vi`/`en` strict-NFC i18n parity in `src/studio/ui/i18n.js`; Obsidian Editorial `#060608`/`#18181F`/`0px` styling with `>= 11px` font, `#8F8F98`+ AA contrast, and `prefers-reduced-motion`.

# ADR-074: `ProceduralGraphNode`, `fremion.graph/v1`, `.fremion-graph.json`, Studio UI Wave 13 Integration & `sidecar-pipeline.js` Migration (`W13-M8`)

- **Status:** Accepted (`W13-M8`)
- **Date:** 2026-12-27
- **Wave / Milestone:** Wave 13 Milestone 8 (`W13-M8` / Pillars 6B–7)
- **Barrel Impact:** `100 -> 101` browser-safe modules (`visited.size >= 102`)
- **MCP Impact:** Unchanged (`v1.12.1`, `8` resources / `34` tools; MCP bump reserved for `W13-M9` / `ADR-075`)

## Context

Following `W13-M6` (`CompositorPipeline`, `PlanarTracker`, `fremion.compositor/v1`) and `W13-M7` (strictly acyclic `ProceduralGraphEngine`, `FluidSim2D`, `ClothMesh2D`, `SoftBody2D`, `VoronoiFracture2D`), Fremion needed:

1. A browser-safe Stage `Node` (`ProceduralGraphNode`) bridging evaluated procedural DAG outputs and Wave 13 simulations onto pure Canvas2D (zero `ctx.filter`).
2. A canonical `fremion.graph/v1` sidecar (`<stem>.graph.json`) plus `.fremion-graph.json` reusable sub-graph validation, wired across `HeadlessRenderer`, `computeSceneCacheKey()` (`R10`), `computeStaticStateKey()`, `VisualAuditor`, CLI `bin/fremion.js`, and `src/studio/server.js`.
3. Atomic REST stores & routes for both `compositor` and `graph` sidecars (`If-Match` `412` / `expectedSeq` `409`, CSRF `403`, agent non-destructive `403`, symlink/traversal rejection, `withSuppressedSidecarWrite`).
4. Obsidian Editorial Wave 13 Studio UI integrated strictly inside Wave 12.5's locked 8-mode topbar and existing 5 `StudioPanelRegistry` slots (zero topbar bloat, zero new slot types), plus partial migration of Browser Studio's sidecar evaluation path onto `src/studio/w12/sidecars/sidecar-pipeline.js` (`renderCurrentFrame()` for `graph`/`compositor` and `applyTimelineMetaUpdate()`).

## Decision

1. **`src/primitives/procedural-graph-node.js` (Barrel `#101`):**
   - Extends `Node` (`isTimeDependent = true`, `type = 'ProceduralGraphNode'`).
   - Provides `DEFAULT_GRAPH_OPERATORS` (frozen stateless fallback) and `createDefaultProceduralGraphOperators()` (per-instance bounded LRU `_simCache` Map, zero module-global mutable state) wrapping 11 deterministic operators: `constNumber`, `constVec2`, `constColor`, `mathAdd`, `mathMul`, `waveSine`, `polygonRing`, `fluidSim2D`, `clothMesh2D`, `softBody2D`, `voronoiFracture2D`.
   - Keeps `src/core/procedural-graph.js` strictly acyclic (`./prng.js` only).
   - Stores runtime engines, caches, and offscreen fluid blit canvases strictly on `_`-prefixed fields so `Node.captureInitialState()` and `Node.copy()` never clone simulation buffers.
   - Blits `FluidSim2D.renderToRgbaBuffer({ transparentBg: true })` (default `false` preserves `W13-M7` opaque buffers) via cached `OffscreenCanvas` / `<canvas>` (zero `ctx.filter`) so empty cells stay `alpha = 0`, and draws fluid fields in pass 1 before vector/mesh overlays in pass 2.
2. **`src/studio/w12/sidecars/graph-sidecar.js`:**
   - Schema `fremion.graph/v1` (`<stem>.graph.json`) delegating DAG/cycle/port validation to `validateProceduralGraphSpec()` and `.fremion-graph.json` validation to `validateSubGraphAsset()`.
   - `applyGraphSidecar()` converts `frame` via `quantizeFrame((frame / opts.sceneFps) * doc.fps, doc.fps)` when `opts.sceneFps !== doc.fps` so `stage._graphState` stays synced with `ProceduralGraphNode.draw(ctx, frame / sceneFps, stage)`, and mounts/unmounts a managed `ProceduralGraphNode` tagged `_fmManagedByGraphSidecar = true` without mutating scene-authored nodes.
3. **Stores & Routes (`src/studio/w12/`):**
   - `compositor-sidecar-store.js` + `compositor-routes.js` (`GET/PATCH/PUT/DELETE /api/compositor`).
   - `graph-sidecar-store.js` + `graph-routes.js` (`GET/PATCH/PUT/DELETE /api/graph` + `POST /api/graph/validate-asset` stateless validator).
   - Wired into `src/studio/server.js` (including `graphBase` in `fs.watch` and `applyGraph: applyGraphSidecar` in `mixSceneSegmentPcm`).
4. **Renderer, Cache Key, `VisualAuditor` & CLI Parity:**
   - `src/render/headless-renderer.js` hashes `graphSidecarSha256` into `computeSceneCacheKey()` (`R10`), serializes `ctx.stage._graphState` into `computeStaticStateKey()`, and passes `graph` + `applyGraph: applyGraphSidecar` across `initializeHarnessInPage`, `mixSceneAudioToWav`, `captureSceneFrames`, and `renderSceneToMp4`.
   - `src/qa/visual-auditor.js` dynamically imports `ProceduralGraphNodeMod` and destructures W13-M7/M8 exports in `buildSceneObjectWrapperSource` while keeping `15` runtime exports and `0` static `studio`/`render` imports.
   - `bin/fremion.js` forwards `graphSidecar`, `applyGraph: applyGraphSidecar`, and `sidecars.graphApplied`.
5. **Wave 13 Studio UI (8-Mode / 5-Slot Compliant):**
   - `src/studio/ui/w12/vfx-graph-panel.js` registers in `StudioPanelRegistry` under existing slot `'right-dock'` (`id: 'w13-vfx-graph-dock'`). Left Utility Rail button `#w13-vfx-graph-rail-btn` lives inside `#fm-workspace-main` (visible in `Stage`, `Character`, `Camera`), while `Ctrl+K` Command Palette (`w13-open-compositor`, `w13-open-graph`) opens the panel from all 8 modes.
   - Provides two Obsidian Editorial tabs (Compositor Lift/Gamma/Gain, layers with valid matte source selector, halation, grain; Procedural Graph nodes/ports, topo order, error banners, SSE `412` conflict preservation + Reload button, `.fremion-graph.json` validator) with `If-Match`, CSRF, dirty badge, zero `innerHTML`, zero inline `style=`, `>= 11px` font, and 1:1 VI/EN NFC localization.
   - Adds live summary strip `#w13-motion-summary-bar` in `motion-rig-panel.js` (`_renderWave13Tab`) preserving all Wave 12/12.5 DOM IDs.
   - Partially migrates `src/studio/ui/studio.js` onto `src/studio/w12/sidecars/sidecar-pipeline.js`: `renderCurrentFrame()` (3 `evaluateSidecarsAtFrame()` sites for `graph`/`compositor`) and `applyTimelineMetaUpdate()` (1 `applyAllSidecarsToScene()` site); `_loadActiveSceneImpl()` and Undo/Redo retain direct `applyContentSidecar()` (10 call sites) and `applyLayoutToStage()` (44 call sites, 1 definition) calls.

## Consequences

- `src/index.js` reaches **101** browser-safe modules (`visited.size >= 102`).
- Cache invalidation (`R10`) covers both `compositor` and `graph` sidecars.
- Wave 12.5 topbar (`8` modes, `More ▾` at `800×600`, `toolbarH <= 56px` at `1440×900` / `1280×720`) and `StudioPanelRegistry` (`5` slots) remain untouched.
- `bin/fremion-mcp.js` stays at `v1.12.1` (`8/34`) until `W13-M9` (`ADR-075`).

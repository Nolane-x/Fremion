# ADR-067: Wave 13 Architecture Blueprint, Bounded R5 Gate G6 Amendment & Unified Sidecar Parity Foundation (`W13-M1`)

- **Status:** Accepted
- **Date:** 2026-12-26
- **Wave / Milestone:** Wave 13 — Milestone 1 (`W13-M1`, Architecture Lock & Sidecar Parity Foundation)
- **Supersedes / Extends:** `ADR-066` (`W12.5-M3`, `v1.12.1`), `ADR-055` (`W12-M1`, Wave 13 forward seams)
- **Companion Docs:** [../WAVE13_DEEP_RESEARCH.md](../WAVE13_DEEP_RESEARCH.md), [../WAVE13_VISION.md](../WAVE13_VISION.md), [../ROADMAP.md](../ROADMAP.md)
- **Target Files (`W13-M1`):** `docs/WAVE13_DEEP_RESEARCH.md`, `docs/adr/067-wave13-alan-becker-vfx-architecture.md`, `docs/adr/README.md`, `docs/WAVE13_VISION.md`, `docs/ROADMAP.md`, `src/studio/w12/sidecars/sidecar-pipeline.js`, `src/studio/server.js`, `src/render/headless-renderer.js`, `src/qa/visual-auditor.js`, `bin/fremion.js`, `test/w13m1.sidecar-parity-foundation.test.js`, `.github/workflows/ci.yml`

---

## 1. Context & Problem Statement

At `v1.12.1` (`HEAD e9d1cd1`), Fremion Studio ships all 12 Wave 12 creative systems, Wave 12.5's 8-mode topbar and direct non-blocking workspaces (`ADR-064`–`ADR-066`), `88` browser-safe barrel modules, and MCP `8/34`. Preparing for **Wave 13** (`W13-M1` → `W13-M10`, **`ADR-067` → `ADR-076`**: unified 2D+3D `CharacterRig3D`, Rive-style `MotionStateMachine`, offline `MotionRetargeter`, `ProceduralLocomotion`/`PhysicalInteraction`/`CharacterBehavior`/`ChoreographyDirector`, `CompositorPipeline`/`PlanarTracker`, and `ProceduralGraphEngine`/simulations) surfaces five architectural risks that must be locked before `W13-M2`:

1. **Sidecar Evaluation Drift:** `src/render/headless-renderer.js` duplicated layout application inline inside `initializeHarnessInPage` alongside `applySidecarsToScene`, `mixSceneAudioToWav()` / `renderSceneToMp4()` omitted `workspace`, `designSystem`, `camera`, and `motion` when forwarding sidecars into audio mixing, `src/qa/visual-auditor.js` carried a stale 2-sidecar (`timings` + `layout` only) `applySidecarsToScene` duplicate while `runVisualAudit()` only forwarded `layout`, `timings`, and `content`, and `bin/fremion.js` omitted `workspace`, `designSystem`, `camera`, and `motion` when invoking `applySidecarsToScene()` / `runVisualAudit()`.
2. **Contract Drift in `WAVE13_VISION.md` §4.2:** The forward-vision doc sketched `fremion.camera/v1` with `projection: 'perspective' | 'orthographic'`, `lens`, and `orbit: { theta, phi, gamma, distance, target }`, whereas shipped `src/studio/w12/sidecars/camera-sidecar.js` actually uses `projection: '2d' | 'perspective3d' | 'orthographic3d'`, `framing`, and `camera3d: { controlMode, pos3d, target3d, up3d, fovDeg, near, far, orbit: { azimuthDeg, elevationDeg, distance } }`.
3. **R5 Gate G6 Scope Boundary:** Wave 13 adds compositing, rotoscoping, planar tracking, match-move, and color grading (`Lift`/`Gamma`/`Gain`, halation, film grain). Without an explicit bounded amendment, Gate G6 ("no NLE/LUT grading creep") would be ambiguous.
4. **Cross-OS Render Determinism:** Canvas2D `ctx.filter` produces platform-dependent Gaussian blur and color kernels across Windows, macOS, and Linux, breaking bit-identical dual-render and visual-regression invariants.
5. **Core Graph Layering & Schema Stability:** A procedural DAG placed inside `src/core/` risks circular imports if it references `src/primitives/*` or `src/sim/*`; `fremion.motion/v2` must evolve without breaking any shipped `v1.12.1` project file.

---

## 2. Decisions

### 2.1 Bounded R5 Gate G6 Amendment (Compositing, Tracking & Grading Scope)
R5 Gate G6 in [../ROADMAP.md](../ROADMAP.md) is **boundedly amended** for Wave 13 as follows:
- **Authorized:** Deterministic, integer-frame pure-JS compositing passes, animated Bézier rotoscoping mattes, NCC pyramid 2D planar tracking + Hartley-normalized DLT homography warp, match-move camera export into `fremion.camera/v1`, and controlled color grading (`Lift`/`Gamma`/`Gain`, halation, `Stage._grainTiles`) strictly to support **live-action + procedural educational explainers** and unified 2D+3D Alan Becker storytelling.
- **Explicitly Still Rejected:** Multi-track NLE video editing timelines/ripple cutting, WebGL/Three.js dependencies (Gate G2 preserved), bundled Python/MediaPipe/ONNX/ML runtimes (Gate G2 preserved), TeXLive, React/Webpack, and arbitrary third-party plugin ecosystems or remote shader marketplaces.

### 2.2 Canonical Sidecar Evaluation Order & Browser-Safe Pipeline
In `W13-M1`, sidecar evaluation across Headless Chrome/FFmpeg (`initializeHarnessInPage` setup, frame render, font-reload re-render), Offline Audio mixing (`mixSceneAudioToWav`, `src/studio/server.js` `mixSceneSegmentPcm`), `VisualAuditor` (`runVisualAudit`), and CLI audit (`bin/fremion.js`) executes through `src/studio/w12/sidecars/sidecar-pipeline.js` (100% browser-safe pure JS ESM, zero `node:*` imports, zero `Math.random`/`Date.now`/`performance.now`, zero `Georgia`) in the single canonical order (Browser Studio UI `src/studio/ui/` migration to `sidecar-pipeline.js` is scheduled in `W13-M8`):

```
timings → content → designSystem → layout → workspace → motion → graph → camera (afterRestore re-applies motion + graph) → compositor
```

- `graph` and `compositor` remain explicit optional hooks in `W13-M1` (if a non-nullish `graph` or `compositor` sidecar is passed without a corresponding `applyGraph`/`applyCompositor` hook function, the pipeline throws `Error` loudly rather than silently ignoring it — Law 2).
- `src/render/headless-renderer.js` delegates `applySidecarsToScene()` directly to `applyAllSidecarsToScene()` and forwards **all active sidecars** (`layout`, `timings`, `content`, `workspace`, `designSystem`, `camera`, `motion`, `contentSvgXmlBySrc`) into `mixSceneAudioToWav()` from `renderSceneToMp4()`.
- `src/qa/visual-auditor.js` keeps **zero static `../studio/*` or `../render/*` imports** and **zero new named exports** (`test/index.barrel.test.js` requires every named export of `src/qa/*.js` to be re-exported by `src/index.js`). `runVisualAudit()` loads all 7 active sidecars and runs `sidecar-pipeline.js` via dynamic `import()` inside Chrome `evalInPage` (including font-reload re-render and `auditSceneGeometry` / `auditVisualMomentum` / `auditSpatialPanWindows` `evaluateFrame` callbacks). Synchronous `visual-auditor.js:applySidecarsToScene` continues to support `timings` + `layout` for browser-safe `src/index.js` callers and throws loudly (`Error`) if unsupported W11/W12/W13 sidecars (`content`, `designSystem`, `workspace`, `motion`, `camera`, `graph`, `compositor`, including `*Sidecar` aliases) are passed directly instead of using `headless-renderer.js:applySidecarsToScene` / `sidecar-pipeline.js`.
- `bin/fremion.js` forwards all 7 active sidecars (plus `contentSvgXmlBySrc`) to both `applySidecarsToScene()` and `runVisualAudit()`.

### 2.3 Backward-Compatible Additive `fremion.motion/v2` Strategy & `fremion.camera/v1` Sync
- **`fremion.motion/v2`:** Wave 13 extends `fremion.motion/v2` strictly via **additive optional fields** (state-machine blend trees, layer masks over `STICK_BONE_GROUPS`, triggers, retarget provenance, locomotion/grip/behavior metadata). Every valid `v1.12.1` `<stem>.motion.json` parses and evaluates identically with zero mandatory migration.
- **`fremion.camera/v1`:** `docs/WAVE13_VISION.md` §4.2 and all Wave 13 match-move producers target the exact shipped contract in `src/studio/w12/sidecars/camera-sidecar.js`:
  - `projection`: `'2d' | 'perspective3d' | 'orthographic3d'`
  - `framing`: `{ focalMm, aspectRatio, safeZones }`
  - `camera3d`: `{ controlMode, pos3d, target3d, up3d, fovDeg, near, far, orbit: { azimuthDeg, elevationDeg, distance } }`

### 2.4 Strictly Acyclic `src/core/procedural-graph.js` Dependency Injection
- `src/core/procedural-graph.js` (scheduled `W13-M7` / `ADR-073`) MUST contain **zero** static imports from `src/primitives/*`, `src/sim/*`, `src/render/*`, or `src/studio/*`.
- All primitive, simulation, FX, and geometry node operators are supplied via explicit operator registries / dependency injection from higher layers (`src/primitives/procedural-graph-node.js`, `src/studio/w12/sidecars/graph-sidecar.js`), preserving a strictly acyclic ESM dependency graph.

### 2.5 Cross-OS Pure-JS Separable Box-Blur Determinism Rule
- Canvas2D **`ctx.filter` is strictly banned** across `CompositorPipeline`, `RotoscopeMask`, and all Wave 13 VFX operators because platform rasterizers produce inconsistent blur radii/weights across Windows, macOS, and Linux.
- All mask feathering, soft mattes, and halation passes MUST use pure-JS **2-pass separable box-blur** over deterministic typed arrays (`Uint8ClampedArray` / `Float32Array`).

### 2.6 ADR Allocation (`ADR-067` → `ADR-076`) & Protected `W13-M1` Surface
Because Wave 12.5 used `ADR-064`–`ADR-066`, Wave 13 ADRs are strictly numbered **`ADR-067` → `ADR-076`**:
- `W13-M1` = `ADR-067` (Architecture Lock & Sidecar Parity Foundation)
- `W13-M2` = `ADR-068` (`CharacterRig3D`)
- `W13-M3` = `ADR-069` (`MotionStateMachine`)
- `W13-M4` = `ADR-070` (`MotionRetargeter` + `VideoMotionExtractor`)
- `W13-M5` = `ADR-071` (`ProceduralLocomotion`, `PhysicalInteraction`, `CharacterBehavior`, `ChoreographyDirector`)
- `W13-M6` = `ADR-072` (`CompositorPipeline`, `PlanarTracker`, `compositor-sidecar.js`, `video-plate-io.js`)
- `W13-M7` = `ADR-073` (Acyclic `ProceduralGraphEngine`, `FluidSim2D`, `ClothMesh2D`, `SoftBody2D`, `VoronoiFracture2D`)
- `W13-M8` = `ADR-074` (`ProceduralGraphNode`, `graph-sidecar.js`, Wave 13 Studio UI integrated into Wave 12.5's 8-mode topbar & direct split-workspaces)
- `W13-M9` = `ADR-075` (MCP `8/34` → `10/46` + `_assertAgentNonDestructiveSeams` HTTP `403` guards)
- `W13-M10` = `ADR-076` (Flagship `scenes/wave13-alan-becker-vfx/`, Tier 4 E2E `S22`, `v1.13.0` release)

Protected files untouched in `W13-M1`: `src/index.js` (`88` modules, `visited.size >= 89`), `package.json` (`1.12.1`), `package-lock.json` (`1.12.1`), `desktop/FremionStudioLauncher.cs`, `bin/fremion-mcp.js` (`1.12.1`, `8` resources / `34` tools), and `src/studio/ui/*`.

- By `W13-M10`, the browser-safe barrel grows cleanly by `+13` modules (`88` → `101`, `visited.size >= 102`), MCP grows cleanly from `8/34` → `10/46` (`W13-M9`) with `_assertAgentNonDestructiveSeams` HTTP `403` guards, and all `6` MCP count-checking test files update atomically in `W13-M9`.
- `StudioPanelRegistry` stays strictly at its existing **5 slots** (`left-rail`, `right-dock`, `inspector-section`, `stage-overlay`, `workspace-mode`).

---

## 3. Consequences

- **Positive:** Immediate elimination of sidecar drift across Headless Chrome/FFmpeg, Audio Mix (`mixSceneAudioToWav`, `src/studio/server.js` `mixSceneSegmentPcm`), `VisualAuditor`, and CLI audit (with Browser Studio UI `src/studio/ui/` migration scheduled in `W13-M8`); unambiguous R5 Gate G6 boundaries; guaranteed cross-OS blur determinism; safe acyclic DAG layering; zero collision with Wave 12.5 ADR numbering (`064`–`066`).
- **Trade-offs:** Pure-JS separable box-blur costs more CPU than hardware `ctx.filter` but preserves exact cross-OS determinism and avoids GPU driver variance; optional `graph`/`compositor` hooks require explicit injection until `W13-M6`/`W13-M8` ship their concrete validators/appliers; keeping `visual-auditor.js` free of static `studio`/`render` imports means browser-safe `src/index.js` callers requesting W11/W12/W13 sidecars receive a loud error directing them to `headless-renderer.js` or `sidecar-pipeline.js`.
- **Verification:** Locked by pure-Node `test/w13m1.sidecar-parity-foundation.test.js` (CI `unit-matrix`), `test/w7m1.ci-hygiene.test.js`, `test/index.barrel.test.js`, Wave 11/12 sidecar suites (`w11m3`, `w12m4`, `w12m6`, `w12m7`), and `test/qa.visual-auditor.test.js`.

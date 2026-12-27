# Wave 13 Deep Research & Master Architecture Blueprint — Alan Becker 2D+3D World, State Machines, Video-to-Motion, Procedural Locomotion, VFX Compositing & Procedural Graph Engine (`v1.13.0`)

- **Status:** Accepted Master Architecture Blueprint (`W13-M1`, `ADR-067`)
- **Date:** 2026-12-26
- **Baseline:** `HEAD e9d1cd1` · `v1.12.1` (`88` browser-safe barrel modules, `711` named exports, MCP `8` resources / `34` tools, Wave 12.5 8-mode topbar & direct workspaces `ADR-064`–`ADR-066`)
- **Target Release:** `v1.13.0` (`W13-M1` → `W13-M10`, `ADR-067` → `ADR-076`)
- **Repository:** `https://github.com/Nolane-x/Fremion`
- **Primary ADR:** [ADR-067](adr/067-wave13-alan-becker-vfx-architecture.md)
- **Vision Companion:** [WAVE13_VISION.md](WAVE13_VISION.md)
- **Operating Laws:** [AGENTS.md](../AGENTS.md) · [ROADMAP.md](ROADMAP.md) · [ARCHITECTURE.md](ARCHITECTURE.md)

---

## 1. Executive Summary

Wave 12 (`v1.12.0`, `ADR-055`–`ADR-063`) delivered the Complete 12-System Deterministic Creative Suite (`src/studio/w12/`, browser-safe sidecars under `src/studio/w12/sidecars/`, Obsidian Editorial UI under `src/studio/ui/w12/`, MCP `8/34`, Tier 4 E2E `S21`, and `< 200 KB` Windows Desktop launcher `dist/fremion-studio.exe`). Wave 12.5 (`v1.12.1`, `ADR-064`–`ADR-066`) refined Studio navigation with the canonical 8-mode topbar (`More ▾` responsive ARIA menu, `Alt+1..8`), Left Utility Rail quick-access hub, and direct non-blocking workspaces for `Character`, `Camera`, `Sequence`, and `Render` with degree-based (`°`) rig controls.

**Wave 13 (`v1.13.0`)** transforms Fremion from a 2D/2.5D explainer creative suite into a **unified 2D+3D Alan Becker-class acting, procedural motion, VFX compositing, and deterministic graph simulation engine** — strictly inside Fremion's constitutional laws:

1. **Integer-Frame & Sample Determinism:** Every rig pose, state-machine transition, retargeted keyframe, locomotion stride, fluid/cloth/fracture step, rotoscope matte blur, homography warp, and procedural graph evaluation is a pure function of integer `frame` (seeded `Mulberry32` only; zero `Math.random()`, `Date.now()`, `performance.now()` in `src/`, zero `dt` drift).
2. **Zero Heavy Runtime Bloat (R5 Gate G2 + Bounded Gate G6 Amendment):** Pure JS ESM (`Node >= 22`), **zero new runtime npm dependencies**, zero WebGL/Three.js, zero Python/MediaPipe/ONNX runtime, zero TeXLive, zero multi-track NLE editor creep.
3. **One Canonical Sidecar Evaluation Pipeline:** Unified browser-safe `src/studio/w12/sidecars/sidecar-pipeline.js` (`SIDECAR_EVAL_ORDER`) shared across Headless Chrome/FFmpeg rendering, `mixSceneAudioToWav()`, `src/studio/server.js` `mixSceneSegmentPcm()`, `VisualAuditor`, CLI `bin/fremion.js`, and partially in Browser Studio UI (`src/studio/ui/studio.js`: `renderCurrentFrame()` for `graph`/`compositor` [3 sites] & `applyTimelineMetaUpdate()` [1 site]; `_loadActiveSceneImpl()` & Undo/Redo retain direct `applyContentSidecar()` [10 call sites] & `applyLayoutToStage()` [44 call sites]).
4. **Backward-Compatible Evolution:** `fremion.motion/v2` keeps all shipped keys valid with additive optional fields only; `fremion.camera/v1` matches shipped `src/studio/w12/sidecars/camera-sidecar.js` verbatim; `StudioPanelRegistry` strictly reuses its existing **5 slots** (`left-rail`, `right-dock`, `inspector-section`, `stage-overlay`, `workspace-mode`) inside Wave 12.5's 8-mode topbar and direct split-workspaces (zero topbar bloat).

---

## 2. Verified Baseline Inventory (`HEAD e9d1cd1`, `v1.12.1`)

Every metric and symbol below is verified directly against the repository at `v1.12.1`:

| Layer | Verified Shipped Inventory | Wave 13 Delta (`W13-M1` → `W13-M10`) |
|---|---|---|
| Barrel (`src/index.js`) | **`88` browser-safe modules** (`711` named exports; `visited.size >= 89`) | Untouched in `W13-M1` (`88`); grows `+13` to **`101` modules** (`visited.size >= 102`) by `W13-M10`. |
| Character Kinematics | `StickCharacterRig` (`STICK_POSE_BONE_KEYS` = `10`, `STICK_BONE_GROUPS` = `11` groups: `all`, `spine`, `head`, `upperBody`, `lowerBody`, `armL`, `armR`, `arms`, `legL`, `legR`, `legs`, `STICK_PROP_SOCKETS` = `16`, `_solveJoints`, `solveTwoBoneIK`), `stick-kinematics.js`, `PoseActionLibrary` | Extended (never replaced) by `CharacterRig3D`, `MotionStateMachine`, `MotionRetargeter`, `ProceduralLocomotion`, `PhysicalInteraction`, `CharacterBehavior`. |
| 3D Pure-Canvas2D | `Camera3D`, `Viewport3D` (`collectDrawItems` contract at `src/primitives/camera-3d.js:1474,1853`), `Mesh3D` | `CharacterRig3D` implements `collectDrawItems` for unified Painter's-sorted 2D+3D staging inside `Viewport3D`. |
| Physics & FX | `SpringRibbon`, `PhysicsWorld2D`, `SimTrace`, `Particles`, `ImpactFrameFX`, `ShutterMotionBlur`, `MultiPlaneMedia`, `ArchivalMedia` | Reused directly by `PhysicalInteraction`, `FluidSim2D`, `ClothMesh2D`, `SoftBody2D`, `VoronoiFracture2D`, and `CompositorPipeline`. |
| Core Runtime | `Stage` (`_grainTiles` 8-tile deterministic buffer at `src/core/stage.js:652,822`), `Timeline` | `CompositorPipeline` reuses `Stage._grainTiles`; `src/core/procedural-graph.js` stays strictly acyclic with injected operators. |
| Audio | `FOLEY_PRESETS = 28`, `computeSpatialPan` (`src/audio/spatial.js`) | Edge-triggered state-machine Foley cues, footstep/impact cues, and multi-actor spatialized panning. |
| Sidecars (`src/studio/w12/sidecars/`) | `camera-sidecar.js` (`fremion.camera/v1`), `motion-sidecar.js` (`fremion.motion/v2`), `layout-guides-eval.js` (`fremion.workspace/v1`), `design-tokens-eval.js` (`fremion.design-system/v1`) | **`W13-M1`** adds `sidecar-pipeline.js`; **`W13-M6`** adds `compositor-sidecar.js` (`fremion.compositor/v1`); **`W13-M8`** adds `graph-sidecar.js` (`fremion.graph/v1`). |
| Studio Shell & Slots (`StudioPanelRegistry`) | Wave 12.5 8-mode topbar (`Home \| Sequence \| Board \| Stage \| Character \| Camera \| Preview \| Render`, `More ▾`, `Alt+1..8`) + direct split-workspaces (`ADR-064`–`ADR-066`); `5` slots: `left-rail`, `right-dock`, `inspector-section`, `stage-overlay`, `workspace-mode` | Strictly reused; Wave 13 mounts into existing workspaces/tabs & 5 slots (zero new slot types, zero topbar bloat). |
| MCP Server (`bin/fremion-mcp.js`) | `v1.12.1`, **`8` resources / `34` tools**; non-destructive guard `_assertAgentNonDestructiveSeams` (`src/studio/w12/motion-sidecar-store.js:607`) | Untouched in `W13-M1` (`8/34`); evolves to **`10` resources / `46` tools** by `W13-M9` with 403 non-destructive agent guards. |

### 2.1 Exact Barrel Growth Map (`88` → `101` Modules, `visited.size >= 102`)

All `13` new browser-safe modules added across `W13-M2` → `W13-M8` (Node-only `VideoMotionExtractor` and `VideoPlateIO` stay under `src/render/` and are **never** imported by `src/index.js`):

1. `src/primitives/character-rig-3d.js` (`W13-M2`, Pillar 1) — `89`
2. `src/primitives/motion-state-machine.js` (`W13-M3`, Pillar 2) — `90`
3. `src/primitives/motion-retargeter.js` (`W13-M4`, Pillar 3) — `91`
4. `src/primitives/procedural-locomotion.js` (`W13-M5`, Pillar 4) — `92`
5. `src/primitives/physical-interaction.js` (`W13-M5`, Pillar 4) — `93`
6. `src/primitives/character-behavior.js` (`W13-M5`, Pillar 4) — `94`
7. `src/director/choreography-director.js` (`W13-M5`, Pillar 4) — `95`
8. `src/primitives/compositor-pipeline.js` (`W13-M6`, Pillar 5) — `96`
9. `src/primitives/planar-tracker.js` (`W13-M6`, Pillar 5) — `97`
10. `src/core/procedural-graph.js` (`W13-M7`, Pillar 6) — `98`
11. `src/sim/fluid-sim-2d.js` (`W13-M7`, Pillar 6) — `99`
12. `src/sim/cloth-soft-voronoi.js` (`W13-M7`, Pillar 6) — `100`
13. `src/primitives/procedural-graph-node.js` (`W13-M8`, Pillar 6) — `101`

---

## 3. Seven-Pillar Master Architecture

### Pillar 1 — Unified 2D+3D Character Rig (`CharacterRig3D`, `W13-M2` / `ADR-068`)
- **Right-Handed 2D↔3D Coordinate Bridge:**
  - Maps 2D `StickCharacterRig` plane coordinates `(x2, y2)` with depth offset `depthY` and uniform world scale `s` into `Camera3D` Z-up right-handed coordinates via:
    `(x3, y3, z3) = (x2 · s, depthY · s, -y2 · s)`
  - Screen-space inverse maps seamlessly for `pinNodeTo3D` KaTeX callouts and direct Studio gizmo drags.
- **`spaceBlend ∈ [0, 1]` Morph:** Smoothly scales lateral shoulder/hip width and limb depth torsion from pure 2D flat Alan Becker profile (`spaceBlend = 0`) to full volumetric 3D actor (`spaceBlend = 1`) with zero silhouette popping or bone-length drift.
- **`RIG_ARCHETYPES`:** Built-in parametric proportions — `classic_stick`, `athletic_hero`, `chibi_compact` — preserving the `10` bone keys and `16` prop sockets of `StickCharacterRig`.
- **3D Anatomical Joint Constraints:**
  - `hinge` (elbows/knees: strict planar flexion, zero backward hyperextension)
  - `ball` (shoulders/hips: swing-twist decomposition with elliptical cone + axial twist clamps)
  - `spine` (pelvis→torso→head coupled twist/bend limits)
- **Solver Stack:** Exact clamped analytical 2-bone law-of-cosines IK (zero NaNs at coincident/over-extended targets) with deterministic constrained **FABRIK / CCD fallback** for multi-link spine/reach chains (`maxIterations` bounded, strict residual tolerance).
- **Unified Depth Integration:** Implements `CharacterRig3D.collectDrawItems(renderCtx, items)` (called by `Viewport3D.collectSortedDrawItems`) so actors interleave accurately behind/in front of `Mesh3D` props, `ParametricSurface3D`, and `ThreeDAxes` using Painter's sort + `layerBias`.

### Pillar 2 — Rive-Inspired Deterministic State Machine (`MotionStateMachine`, `W13-M3` / `ADR-069`)
- **Seek-Safe Pre-Baked Transition Tape:** Compiles the state graph (`states`, `transitions`, `params`, timeline event impulses) into an immutable integer-frame tape evaluated via **O(log K) binary search**. Seeking `0 → 1800 → 120 → 1800` produces bit-identical poses and transition blends with zero accumulated `dt` state.
- **Zero-`eval` Recursive-Descent Guard AST Parser:** Compiles transition guard expressions (`speed > 0.4 && grounded && !isHolding`, typed literals, comparisons, `&&`, `||`, `!`, parentheses) into pure AST evaluators. Rejects arbitrary identifiers, property traversal (`__proto__`, `constructor`, `prototype`), and unsafe syntax loudly (`SyntaxError`/`RangeError`).
- **1D / 2D Blend Trees:** Deterministic linear / barycentric interpolation across motion clips parameterized by continuous inputs (e.g., locomotion `speed`, `slopeAngle`, `aimX`, `aimY`).
- **Layered Bone Blending:** Evaluates layered stacks masked by shipped `STICK_BONE_GROUPS` (`all`, `spine`, `head`, `upperBody`, `lowerBody`, `armL`, `armR`, `arms`, `legL`, `legR`, `legs`) in `'override'` or `'additive'` mode (e.g., waving or aiming `armR` cleanly over a `legs` run cycle).
- **Edge-Triggered Foley Cues:** Pre-baked state entry/exit/foot-plant transitions emit deterministic `AudioEventGraph` cues using shipped `FOLEY_PRESETS` (`28` presets) without duplicate triggers on repeated seeks.
- **Backward-Compatible `fremion.motion/v2`:** Strictly additive optional fields on `stateMachine` (blend trees, layer masks, trigger definitions, seed) — all existing `v1.12.1` `fremion.motion/v2` files remain 100% valid unchanged.

### Pillar 3 — Video-to-Motion Pipeline (`MotionRetargeter` + `VideoMotionExtractor`, `W13-M4` / `ADR-070`)
- **Split Browser/Node Architecture:**
  - `src/primitives/motion-retargeter.js` (**browser-safe**): accepts MediaPipe Holistic/Pose **33-landmark JSON**, generic 2D/3D keypoint JSON streams, or extracted silhouette contours; zero ML/Python/WASM runtime dependencies.
  - `src/render/video-motion-extractor.js` (**Node-only**): invokes local FFmpeg to extract bounded RGBA frame strips and computes deterministic silhouette masks, foreground centroids, principal axes, and velocity envelopes without touching `src/index.js`.
- **Deterministic Signal Filtering:**
  - **One-Euro adaptive low-pass filter** evaluated deterministically across the frame stream (jitter suppression at rest, crisp tracking on fast gestures).
  - **Savitzky-Golay `w5` / `w7` / `w9` exact integer-rational convolution kernels** (zero floating-kernel drift across OSes).
- **Bone Retargeting & Constraint Solver:** Converts filtered landmark vectors into local FK bone angles matching `StickCharacterRig._solveJoints`, clamps every angle through `clampPoseToConstraints()` (`HARD_JOINT_LIMITS`), detects **foot-contact windows** and locks grounded feet against floor drift (`0.00 px` skate inside locked windows).
- **Adaptive Keyframe Compression:** **Douglas-Peucker simplification** capped at `<= 512` keyframes per layer (`MAX_KEYFRAMES_PER_LAYER`), emitting human-editable `fremion.motion/v2` JSON with full provenance in `retargetSource`.

### Pillar 4 — Procedural Locomotion, Physical Interaction, Behavior & Choreography (`W13-M5` / `ADR-071`)
- **`ProceduralLocomotion` (`src/primitives/procedural-locomotion.js`):**
  - Arc-length parameterized gait phase `φ(s) = s / strideLength` eliminating foot skating during accelerations, turns, pauses, and speed ramps.
  - Automatic stride-length/lift adaptation, torso lean proportional to signed acceleration, head stabilization, and anti-skate `footLock` world pinning.
- **`PhysicalInteraction` (`src/primitives/physical-interaction.js`):**
  - **`PropGripTimeline`** with **O(log K)** interval lookup supporting `grab`, `release`, `throw` (ballistic arc), `push`, and `pull` handoffs across the `16` `STICK_PROP_SOCKETS`.
  - Live execution of shipped `physicsBindings` (`'follow' | 'cloth' | 'rigid' | 'spring' | 'contact'`) coupled cleanly to `SpringRibbon` and `PhysicsWorld2D` / `SimTrace`.
- **`CharacterBehavior` (`src/primitives/character-behavior.js`):**
  - Live execution of shipped `behaviorIntent` (`mood`, `focusTargetId`, `energy`, `notes`) — deterministic gaze/look-at tracking, anticipation/hesitation beats, breathing idle harmonics, and personality timing multipliers.
- **`ChoreographyDirector` (`src/director/choreography-director.js`):**
  - Multi-actor blocking along `beat`/`chapter` timelines, collision-free personal-space separation, sightline framing, weight-transfer call-and-response beats, and automatic stereo **spatialized Foley** via `computeSpatialPan()`.

### Pillar 5 — VFX Compositing, Rotoscoping, Planar Tracking & Match-Move (`W13-M6` / `ADR-072`)
- **Modules:**
  - `src/primitives/compositor-pipeline.js` (browser-safe)
  - `src/primitives/planar-tracker.js` (browser-safe)
  - `src/studio/w12/sidecars/compositor-sidecar.js` (`fremion.compositor/v1`, browser-safe)
  - `src/render/video-plate-io.js` (Node-only bounded FFmpeg frame-accurate plate decoder/cache)
- **Multi-Pass Layer Compositor:** Explicit deterministic render-pass stack with blend modes (`normal`, `multiply`, `screen`, `overlay`, `add`, `darken`, `lighten`), matte routing (alpha/luma/inverted), and premultiplied-safe alpha compositing.
- **Animated Bézier `RotoscopeMask` + Cross-OS Pure-JS Blur:**
  - Keyframed cubic Bézier contours with feathering and garbage mattes.
  - **Mandatory pure-JS 2-pass separable box-blur** over `Uint8ClampedArray` / `Float32Array` alpha buffers. **`ctx.filter` is strictly BANNED** across all compositor/FX paths because Canvas2D GPU/CPU blur kernels diverge across Windows/macOS/Linux.
- **NCC Pyramid Planar Tracker & Homography Warp:**
  - Multi-scale Normalized Cross-Correlation (`NCC`) coarse-to-fine 2D feature tracker.
  - **Hartley-normalized Direct Linear Transform (`DLT`)** solving exact `3×3` planar homography (well-conditioned isotropic scaling/centering before SVD/eigen solve).
  - **`12×12` / `8×8` projective subdivided quad warp** with **`0.5px` edge bleed** eliminating affine swimming and inter-triangle hairline seams on pure Canvas2D.
- **Match-Move Export → Shipped `fremion.camera/v1`:** Exports solved camera motion directly into actual `src/studio/w12/sidecars/camera-sidecar.js` `camera3d` keys:
  `{ controlMode, pos3d, target3d, up3d, fovDeg, near, far, orbit: { azimuthDeg, elevationDeg, distance } }` (zero incompatible schema forks).
- **Color Grading & Film Texture:** 3-way **Lift / Gamma / Gain** grading (pure-JS typed-array LUT/pass respecting Obsidian editorial defaults), controlled highlight **halation**, and deterministic film grain reusing **`Stage._grainTiles`** (8 seeded tiles).

### Pillar 6 — Procedural Graph Engine & Bounded Pre-Baked Simulations (`W13-M7`–`W13-M8` / `ADR-073`–`ADR-074`)
- **`ProceduralGraphEngine` (`src/core/procedural-graph.js`):**
  - Pure DAG node-network evaluator (Kahn topological sort, explicit cycle rejection, typed port contracts, content-addressed memo cache invalidated solely on upstream parameter/frame change).
  - **Strictly Acyclic Dependency-Injection Rule:** `src/core/procedural-graph.js` NEVER statically imports `src/primitives/*`, `src/sim/*`, or `src/studio/*`. Higher-layer operators register via explicit operator maps / dependency injection.
- **`FluidSim2D` (`src/sim/fluid-sim-2d.js`):**
  - Bounded Eulerian **Stable Fluids** solver (semi-Lagrangian advection, vorticity confinement, divergence projection via **20-iteration damped Jacobi ping-pong** on pre-allocated `Float32Array` buffers).
  - **Seek-Invariance Checkpoints:** Periodic deterministic checkpoints every **30 frames** (budget **`128 KB`** per compressed/bounded checkpoint band) for instant random-access scrubbing without OOM.
- **`ClothMesh2D`, `SoftBody2D`, `VoronoiFracture2D` (`src/sim/cloth-soft-voronoi.js`):**
  - Mass-spring/XPBD `ClothMesh2D` (pinning, wind field, actor collider capsules) and pressure-preserving `SoftBody2D`.
  - **`VoronoiFracture2D`**: exact ear-clipped convex **Sutherland-Hodgman** clipping producing watertight deterministic shards with seeded angular impulses and synced impact Foley cues.
- **Graph Scene Integration (`W13-M8` / `ADR-074`):**
  - `ProceduralGraphNode` (`src/primitives/procedural-graph-node.js`) mounting evaluated geometry/particles/fluid/fracture layers directly inside `Stage` + `VisualAuditor` bounds.
  - `src/studio/w12/sidecars/graph-sidecar.js` (`fremion.graph/v1`) hashed into `computeSceneCacheKey()`.
  - Reusable sub-graph asset format **`.fremion-graph.json`** with typed exposed input/output ports and strict schema/prototype-pollution validation.

### Pillar 7 — Studio UI, MCP Evolution (`8/34` → `10/46`), Unified Sidecar Pipeline, Flagship & Release (`W13-M8`–`W13-M10` / `ADR-074`–`ADR-076`)
- **Studio UI (Wave 12.5 8-Mode Topbar & Existing 5 Slots Only — Zero Topbar Bloat):** Wave 13 Studio controls integrate cleanly into Wave 12.5's shipped 8-mode topbar and direct split-workspaces (`ADR-064`–`ADR-066`) — placing State Machine, Video-to-Motion Retargeting, Locomotion/Grip/Behavior inside the `Character` workspace's **`Wave 13 (v2)`** tab, Match-Move/3D projection inside the `Camera` workspace, Compositor/Rotoscope/Planar Tracker/Procedural Graph controls inside `Stage` overlays and existing right-dock/inspector sections — strictly reusing `StudioPanelRegistry`'s shipped **5 slots** (`left-rail`, `right-dock`, `inspector-section`, `stage-overlay`, `workspace-mode`).
- **Canonical Sidecar Evaluation Order (`src/studio/w12/sidecars/sidecar-pipeline.js` — shipped in `W13-M1`):**
  ```
  timings → content → designSystem → layout → workspace → motion → graph → camera (afterRestore re-applies motion + graph) → compositor
  ```
  Identical across Headless Chrome/FFmpeg rendering, `mixSceneAudioToWav()`, `src/studio/server.js` `mixSceneSegmentPcm()`, `VisualAuditor` (`runVisualAudit()`; synchronous `visual-auditor.js:applySidecarsToScene` supports `timings` + `layout` and throws loudly on W11/W12/W13 sidecars), `bin/fremion.js`, and partially in Browser Studio UI (`src/studio/ui/studio.js`: `renderCurrentFrame()` for `graph`/`compositor` & `applyTimelineMetaUpdate()`; `_loadActiveSceneImpl()` & Undo/Redo retain direct `applyContentSidecar()` [10 sites] & `applyLayoutToStage()` [44 sites]).
- **MCP Evolution (`8/34` → `10/46` in `W13-M9` / `ADR-075`):**
  - Adds **`2` resources** (`fremion://compositor`, `fremion://graph`) and **`12` tools** (compositor/roto/track + procedural graph/state-machine/retarget authoring & validation).
  - Enforces non-destructive agent mutations via **`_assertAgentNonDestructiveSeams` HTTP `403` guards** (extending the shipped pattern at `src/studio/w12/motion-sidecar-store.js:607`) so agents cannot silently delete human masks, state machines, retarget provenance, or graphs.
- **Flagship Showcase & Verification (`W13-M10` / `ADR-076`):**
  - `scenes/wave13-alan-becker-vfx/` combining `CharacterRig3D` + `MotionStateMachine` + `ProceduralLocomotion` + `PhysicalInteraction` + `CompositorPipeline` + `FluidSim2D`/`VoronoiFracture2D` + spatialized Foley + `-14 LUFS` mastering.
  - Auto-discovered Tier 4 opaque-box E2E **`S22`** (`test/e2e/tier4/s22-wave13-alan-becker-vfx.e2e.mjs`).
  - Final `v1.13.0` parity across `package.json`, `package-lock.json`, `desktop/FremionStudioLauncher.cs`, `bin/fremion-mcp.js`, rebuilt `< 200 KB` `dist/fremion-studio.exe`.

---

## 4. Ten-Milestone Execution DAG (`W13-M1` → `W13-M10`)

```
W13-M1 ─► W13-M2 ─► W13-M3 ─► W13-M4 ─► W13-M5 ─┐
                                                 ├─► W13-M8 ─► W13-M9 ─► W13-M10
W13-M1 ─► W13-M6 ───────────────────────────────┘
W13-M1 ─► W13-M7 ───────────────────────────────┘
```

| Milestone | ADR | Pillar(s) | Primary Deliverables | Barrel | MCP | Status |
|---|---|---|---|---|---|---|
| **`W13-M1`** | [ADR-067](adr/067-wave13-alan-becker-vfx-architecture.md) | Foundation | `WAVE13_DEEP_RESEARCH.md`, `ADR-067`, `WAVE13_VISION.md` §4.2 sync, `ROADMAP.md`, browser-safe `sidecar-pipeline.js`, unified `headless-renderer.js` (`mixSceneAudioToWav`, `renderSceneToMp4`, 3 harness sites), `src/studio/server.js` (`mixSceneSegmentPcm`, `validateLayoutSidecar`), `src/qa/visual-auditor.js`, `bin/fremion.js`, `test/w13m1.sidecar-parity-foundation.test.js`, `.github/workflows/ci.yml` | `88` | `8/34` | **Completed** |
| **`W13-M2`** | [ADR-068](adr/068-wave13-character-rig-3d.md) | Pillar 1 | `src/primitives/character-rig-3d.js` (`CharacterRig3D`, `RIG_ARCHETYPES`, `spaceBlend`, 3D hinge/ball/spine constraints, IK + FABRIK/CCD, `CharacterRig3D.collectDrawItems` called by `Viewport3D.collectSortedDrawItems`) | `89` | `8/34` | **Completed** |
| **`W13-M3`** | [ADR-069](adr/069-wave13-motion-state-machine.md) | Pillar 2 | `src/primitives/motion-state-machine.js` (pre-baked O(log K) tape, zero-`eval` guard AST, 1D/2D blend trees, `STICK_BONE_GROUPS` layers, edge-triggered Foley, additive `fremion.motion/v2`) | `90` | `8/34` | **Completed** |
| **`W13-M4`** | [ADR-070](adr/070-wave13-video-to-motion-pipeline.md) | Pillar 3 | `src/primitives/motion-retargeter.js` (33-landmark MediaPipe/generic JSON, One-Euro + Savitzky-Golay `w5/w7/w9`, foot lock, Douglas-Peucker `<= 512`), Node-only `src/render/video-motion-extractor.js` | `91` | `8/34` | **Completed** |
| **`W13-M5`** | [ADR-071](adr/071-wave13-locomotion-interaction-choreography.md) | Pillar 4 | `procedural-locomotion.js` (`φ(s)=s/strideLength`), `physical-interaction.js` (`PropGripTimeline`, `physicsBindings`), `character-behavior.js` (`behaviorIntent`), `choreography-director.js` (multi-actor blocking + spatial Foley) | `95` | `8/34` | **Completed** |
| **`W13-M6`** | [ADR-072](adr/072-wave13-compositor-roto-planar-tracking.md) | Pillar 5 | `compositor-pipeline.js` (pure-JS separable box-blur, Lift/Gamma/Gain, halation, `Stage._grainTiles`), `planar-tracker.js` (NCC pyramid, Hartley DLT homography, `12×12`/`8×8` quad warp w/ `0.5px` bleed, `fremion.camera/v1` export), `compositor-sidecar.js` (`fremion.compositor/v1`), Node-only `video-plate-io.js` | `97` | `8/34` | **Completed** |
| **`W13-M7`** | [ADR-073](adr/073-wave13-procedural-graph-fluid-cloth-voronoi.md) | Pillar 6 | Acyclic `src/core/procedural-graph.js` (injected operators), `src/sim/fluid-sim-2d.js` (Stable Fluids, 20-iter Jacobi, 30-frame `128 KB` checkpoints), `src/sim/cloth-soft-voronoi.js` (`ClothMesh2D`, `SoftBody2D`, Sutherland-Hodgman `VoronoiFracture2D`) | `100` | `8/34` | **Completed** |
| **`W13-M8`** | [ADR-074](adr/074-wave13-graph-node-studio-ui.md) | Pillars 6–7 | `src/primitives/procedural-graph-node.js`, `src/studio/w12/sidecars/graph-sidecar.js` (`fremion.graph/v1`, `.fremion-graph.json`), `compositor`/`graph` stores & routes, Wave 13 VFX/Graph panel in existing `'right-dock'` slot, `Character` `Wave 13 (v2)` summary strip, partial `sidecar-pipeline.js` Studio migration (`renderCurrentFrame()` & `applyTimelineMetaUpdate()`; zero topbar bloat) | `101` | `8/34` | **Completed** |
| **`W13-M9`** | [ADR-075](adr/075-wave13-mcp-evolution-agent-guards.md) | Pillar 7 | MCP evolution **`8/34` → `10/46`** (`fremion://compositor`, `fremion://graph`, 12 tools; version stays `1.12.1` until `W13-M10`), `_assertAgentNonDestructiveSeams` HTTP `403` guards on Wave 13 `stateMachine`/compositor/graph stores, atomic update of 7 MCP test files (6 matrix + `w13m8`), `test/w13m9.mcp-agent-guards.test.js` | `101` | `10/46` | **Completed** |
| **`W13-M10`** | [ADR-076](adr/076-wave13-flagship-showcase-release-v1-13-0.md) | Pillar 7 | Flagship `scenes/wave13-alan-becker-vfx/`, Tier 4 E2E `S22`, `test/w13m10.flagship-wave13.test.js`, `v1.13.0` version parity, rebuilt `< 200 KB` `dist/fremion-studio.exe`, docs sync | `101` | `10/46` | **Completed** |

---

## 5. MCP Test-Impact Matrix (All 6 Files — Updated Atomically in `W13-M9`)

When `W13-M9` bumps `bin/fremion-mcp.js` from `8/34` to `10/46` (version remains `v1.12.1` in `W13-M9`, then `W13-M10` bumps version `v1.12.1` → `v1.13.0`), these **exact 6 test files** assert counts/versions and MUST update together in the same milestone (untouched in `W13-M1`–`W13-M8`):

| # | Test File | Verified Assertion Site(s) (`v1.12.1`) | `W13-M9` Action |
|---|---|---|---|
| 1 | `test/w10m1.collab-mcp.test.js` | `L898` (`toolsList.result.tools.length === 34`), `L917` (`resList.result.resources.length === 8`) | Update tool/resource expectations to `10/46` + preserve all legacy tool checks. |
| 2 | `test/w11m1.board-core-mcp.test.js` | `L1525` (`version === '1.12.1'`), `L1526` (`MCP_RESOURCES.length === 8`), `L1530` (`MCP_TOOLS.length === 34`), `L1712`, `L1714` | Update to `10/46` and target version (`v1.13.0` in `W13-M10`). |
| 3 | `test/w12m2.project-manager.test.js` | `L873-877` (`version === '1.12.1'`, `MCP_RESOURCES.length === 8`, `MCP_TOOLS.length === 34`) | Update to `10/46` and keep `fremion://projects` + 6 `studio_project_*` checks intact. |
| 4 | `test/w12m7.character-motion.test.js` | `L507-510` (`version === '1.12.1'`, `MCP_RESOURCES.length === 8`, `MCP_TOOLS.length === 34`, 6 `studio_character_*` tools) | Update to `10/46` and keep all `studio_character_*` checks intact. |
| 5 | `test/e2e/tier4/s20-wave11-board-authoring.e2e.mjs` | `L314` (`version === '1.12.1'`), `L320` (`resUris.length === 8`), `L327` (`toolNames.length === 34`) | Update to `10/46` and verify `fremion://board` + `studio_board_*` unchanged. |
| 6 | `test/e2e/tier4/s21-wave12-creative-suite.e2e.mjs` | `L4`, `L297`, `L390`, `L435` (`version === '1.12.1'`), `L440` (`resUris.length === 8`), `L447` (`toolNames.length === 34`) | Update to `10/46` and verify all 12 Wave 12 systems unchanged. |

---

## 6. Risk & Mitigation Register

| Risk ID | Risk Description | Severity | Mitigation Enforced by Architecture |
|---|---|---|---|
| **R1** | Cross-OS pixel nondeterminism from Canvas2D `ctx.filter` blurs/color ops | Critical | Ban `ctx.filter` in `CompositorPipeline`; enforce pure-JS 2-pass separable box-blur and typed-array Lift/Gamma/Gain LUTs verified via SSIM + bit-identical dual renders. |
| **R2** | Memory / CPU exhaustion on `i3-7020U` / `7.9 GB RAM` during fluid, fracture, or video-plate passes | High | Bound `FluidSim2D` grid + 20-iter Jacobi ping-pong + 30-frame `128 KB` checkpoints; decode video plates bounded frame-by-frame in Node-only `VideoPlateIO`; retain queue-depth-1 CDP capture & `--recycle-every`. |
| **R3** | Core layer cyclic imports if `procedural-graph.js` imports primitives/sims | High | Strictly acyclic `src/core/procedural-graph.js` with injected operator registries only; verified by static import checks and `test/index.barrel.test.js`. |
| **R4** | `fremion.motion/v2` or `fremion.camera/v1` breaking regressions on Wave 12 projects | High | Additive optional fields only on `fremion.motion/v2`; match-move exports verbatim into shipped `fremion.camera/v1` `camera3d` keys; `WAVE13_VISION.md` §4.2 synced in `W13-M1`. |
| **R5** | Sidecar divergence across Studio, Headless Render, Audio Mix & `VisualAuditor` | High | Eliminated in `W13-M1` across Headless Chrome/FFmpeg, `mixSceneAudioToWav()`, `src/studio/server.js` `mixSceneSegmentPcm()`, `VisualAuditor`, and `bin/fremion.js` via `src/studio/w12/sidecars/sidecar-pipeline.js` (`SIDECAR_EVAL_ORDER`); partially migrated in Browser Studio UI (`src/studio/ui/studio.js`) in `W13-M8` (`renderCurrentFrame()` & `applyTimelineMetaUpdate()`; direct `applyContentSidecar()`/`applyLayoutToStage()` remain in `_loadActiveSceneImpl()` & Undo/Redo). |
| **R6** | Untrusted guard expressions or `.fremion-graph.json` payloads enabling code execution or prototype pollution | Critical | Zero-`eval` recursive-descent guard AST parser; strict plain-object allowlists rejecting `__proto__`, `constructor`, `prototype`; containment checks reusing `path-guard.js` & `board-store.js`. |
| **R7** | AI agents destructively overwriting human masks, state machines, or retarget provenance | High | Reuse `_assertAgentNonDestructiveSeams` HTTP `403` guards on all new Wave 13 mutating sidecar endpoints; keep full-replace/delete gated behind `verifyHumanMutation`. |
| **R8** | Scope creep into general-purpose NLE, WebGL/Three.js, or bundled ML runtimes | High | Enforce bounded R5 Gate G6 amendment (`ADR-067`): live-action + procedural educational compositing only; reject multi-track NLEs, WebGL/Three.js, Python/ONNX/MediaPipe runtimes, and third-party plugin ecosystems. |
| **R9** | `CharacterRig3D` / `camera3d` gimbal lock or projective quad swimming | Medium | Swing-twist cone clamps + pole-safe `Camera3D.lookAt` seeding (`theta = 0` when horizontal norm `<= 1e-12`); Hartley-normalized DLT homography + `12×12`/`8×8` subdivided quad warp with `0.5px` bleed. |
| **R10** | Stale Hyper-Render cache chunks after editing `graph` or `compositor` sidecars | Medium | Hash SHA-256 digests of `graph` (`W13-M8`) and `compositor` (`W13-M6`) sidecars into `computeSceneCacheKey()` alongside existing 7 sidecar digests. |

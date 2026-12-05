# ADR-014: AI Director v2 Continuous 2D Spatial World, Visual Momentum & 60s Cinema Showcase

**Status:** Accepted  
**Wave:** Wave 4 — Milestone 5 (`W4-M5`: AI Director v2 + Flagship 60s Cinema Showcase)  
**Target File(s):**
- New browser-safe Director v2 spatial module:
  - `src/director/spatial-world.js` (`SPATIAL_LAYOUT_PRESETS`, `DEFAULT_SPATIAL_OPTIONS`, `SpatialWorld`, `CameraJourney`, `briefToSpatialWorld`, `briefToSpatialExcalidraw`, `directorV2SceneModule`, `runDirectorV2Pipeline`)
- Targeted pipeline, bridge, QA & barrel integrations:
  - `src/director/director-pipeline.js` (re-export `spatial-world.js` symbols, `validateDirectorBrief` optional `spatialZone` / `allowStaticHold` fields, `repairSceneBlueprint` `visual-momentum` & `spatialWorld` handling, `DirectorPipeline.prototype.toSpatialWorld` / `toDirectorV2Scene` / `runV2`)
  - `src/bridge/excalidraw-codec.js` (`worldFrame` / `spatialZone` frame-origin preservation in `excalidrawToSceneSpec`, `sceneToExcalidraw`, and `generateSceneModule`; `appState.fremionSpatialWorld` round-trip)
  - `src/qa/visual-auditor.js` (`DEFAULT_MOMENTUM_OPTIONS`, `auditVisualMomentum`, off-screen `spatialZone` viewport culling in `auditSceneGeometry`, `metrics.maxStaticHoldSec`, `SpatialWorldMod` imports inside `buildSceneObjectWrapperSource()`)
  - `src/index.js` (re-export `* from './director/spatial-world.js'`)
- Flagship 60-second (`3,600` frames @ `1080p60`) showcase:
  - `scenes/wave4-cinema-showcase/scene.js`
  - `scenes/wave4-cinema-showcase/director-brief.json`
  - `scenes/wave4-cinema-showcase/storyboard.excalidraw`
- Verification suites:
  - `test/director.spatial-world.test.js`
  - `test/qa.visual-momentum.test.js`
  - `test/index.barrel.test.js` (module count update)
  - `test/e2e/tier4/s12-wave4-cinema-showcase.e2e.mjs` (or Tier 1 + Tier 4 showcase E2E suite)

**Dependencies:**
- `src/core/{prng,palette,easing,node,camera,stage,timeline,composition,choreography}.js`
- `src/primitives/{vector-path,math-expr,text-node,axes,annotations,motion-fx,table,timeline-ruler,particles,vector-field-2d,stick-character-rig,ink-stroke,transform-matching-math,code-block,contour-morph,cinema-optics}.js`
- `src/audio/{foley,spatial,reverb,loudness,offline-mixer,webaudio-player,voiceover-adapter}.js`
- `src/bridge/excalidraw-codec.js`, `src/director/director-pipeline.js`, `src/qa/visual-auditor.js`

---

## 1. Context & Problem Statement

Fremion `W4-M1` through `W4-M4` ([ADR-010](010-hyper-render-engine.md)–[ADR-013](013-generator-dsl-studio-v2.md)) deliver chunked hyper-rendering, cinema optics/morph primitives (`InkStroke`, `TransformMatchingMath`, `CodeBlock`, `MorphShape`, `ImpactFrameFX`, `ShutterMotionBlur`, `ZoomedLens`, `ShowPassingFlash`, `fpsStep`, `TransitionSeries`), broadcast `-14 LUFS` spatial audio with `28` Foley presets + convolution reverb, and the Voice-Locked Generator Choreography DSL (`src/core/choreography.js`).

Direct inspection of `src/director/director-pipeline.js`, `src/bridge/excalidraw-codec.js`, `src/core/camera.js`, and `src/qa/visual-auditor.js` exposes three remaining architectural gaps before Fremion reaches full *3Blue1Brown / Median-Lab / Alan Becker* cinema-scale production (`WAVE4_DEEP_RESEARCH.md` §6):

1. **Single-Origin Slide Stacking (`src/director/director-pipeline.js:452-792`):**
   - Director v1 (`briefToExcalidraw`) creates a single `1920x1080` `frame_shot_1` at `(0, 0)` and places every beat at the exact same screen center, fading each beat out before the next beat enters. Scenes lack a continuous 2D spatial canvas where ideas occupy distinct non-overlapping geographic regions connected by purposeful camera pans, logarithmic zooms, and overview pullbacks (`CameraJourney`).
2. **Unenforced Visual Momentum (`src/qa/visual-auditor.js`):**
   - `validateDirectorBrief()` rejects `beat.end - beat.start > 8.0`, yet `VisualAuditor` has no runtime frame/timeline detector for monotonous static holds. A hand-authored scene or generated scene with idle gaps (`> 4.0s` warning, `> 8.0s` error) currently passes `runVisualAudit()` unnoticed.
3. **No End-to-End 60s Multi-Wave Flagship Proof (`scenes/`):**
   - Existing showcases (`scenes/wave1-physics-math/`, `scenes/wave2-stem/`, `scenes/wave3-multidomain/`) run `12s–14s` (`720–840` frames) and predate Wave 4 cinema optics, `TransformMatchingMath`, `CodeBlock` Patience Diff, `InkStroke`, `MorphShape`, `12fps` `fpsStep`, `room` reverb, `-14 LUFS` mastering, `CameraJourney`, and `waitUntil` choreography.

---

## 2. Subtle Codebase Nuances Uncovered & Resolved by Design

Line-by-line inspection of `src/director/director-pipeline.js`, `src/bridge/excalidraw-codec.js`, `src/core/camera.js`, `src/core/stage.js`, `src/qa/visual-auditor.js`, and `src/primitives/*` surfaced **seven critical integration nuances** that this ADR resolves upfront:

| # | Observed Codebase Fact | Architectural Solution in ADR-014 |
|---|---|---|
| **1** | **Excalidraw `frame` Groups Reset Origin to `(0, 0)` (`src/bridge/excalidraw-codec.js:605-644` & `2247-2257`):** `excalidrawToSceneSpec()` computes `stageOffsetX = el.x + fw * 0.5 - W * 0.5` and `stageOffsetY = el.y + fh * 0.5 - H * 0.5` into `props`, but sets the emitted `Group`'s `x: 0, y: 0` while centering child coordinates relative to `shotOriginX/Y`! Placing multiple spatial `frame` elements across a 2D plane would collapse all zones on top of `(0, 0)` in `generateSceneModule()`. | When a `frame` carries `customData.fremion.worldFrame === true`, `excalidrawToSceneSpec()` preserves `x: stageOffsetX, y: stageOffsetY` on the `Group` node (leaving legacy single-frame / non-`worldFrame` behavior `x: 0, y: 0` 100% unchanged for Wave 1–3 tests) and `sceneToExcalidraw()` restores `fx = node.x + stageWidth * 0.5 - fw * 0.5`. |
| **2** | **`VisualAuditor` Flags Off-Camera Spatial Zones as `clipping` (`src/qa/visual-auditor.js:761-850`):** `auditSceneGeometry()` evaluates `node.getScreenBounds(stage.camera, W, H, t)` on **every** node with `effectiveVisible && effectiveOpacity > 0.15` and emits `severity: 'error'` `clipping` + `safe-margin` for any box outside `[0, W] x [0, H]`. In a 2D `SpatialWorld`, zones parked outside the camera's current viewport at `(x: -2400)` would fail Pass 1 and trigger `repairSceneBlueprint()` to drag them back into `[-840, +840]`! | When a node carries `meta.spatialZone != null` (with `meta.allowOffscreen !== false`) or `opts.spatialWorld === true`, `auditSceneGeometry()` computes `intersectionArea(screenBounds, viewportRect)`. Nodes **100% outside** `[0, W] x [0, H]` (`onScreenArea === 0`) are off-camera in the spatial world and skipped for `clipping` / `safe-margin` / `overlap` / `negative-space` / `accent-budget` / Pass-2 `contrast` on that frame. Any node **partially** intersecting the viewport (`onScreenArea > 0`) still undergoes full strict clipping and safe-margin enforcement! |
| **3** | **Linear `Timeline.to(camera, { zoom })` vs. Logarithmic Zoom (`src/core/camera.js:58-63`, `src/core/timeline.js:85-88`):** `Timeline.to` interpolates numbers linearly, which makes wide zoom transitions (`0.25 -> 1.4`) stall at high zoom and snap at low zoom. | `CameraJourney.schedule(timeline)` drives camera waypoints via deterministic `timeline.action(start, dur, fn, { target: camera, persist: true })` computing true logarithmic zoom `Math.exp(lerp(Math.log(z0), Math.log(z1), eased))` + optional quadratic Bezier `pathArc` pan curves, and binds subtle sinusoidal `camera.driftAmp` (`<= 6px`) during holds—remaining 100% seek-invariant under `Timeline.bake()` (`camera.captureInitialState()`). |
| **4** | **`CodeBlock` Mid-Diff Color Explosion (`src/qa/visual-auditor.js:573-582` & `src/primitives/code-block.js:28-61`):** During `0 < diffProgress < 1`, `collectNodeChromaticColors()` collects **both** `theme.keyword` (`#60A5FA`), `theme.focusBarColor` (`#EAB308`), `theme.diffAddColor` (`#14B8A6`), AND `theme.diffDelColor` (`#F87171`). Combined with `TimelineRuler` (`#EAB308`), `obsidianEditorial` emits up to **4 chromatic hues** mid-diff (`accent-budget` error)! | In multi-element shots containing `TimelineRuler` (`#EAB308`), configure `CodeBlock` with `theme: 'obsidianAmber'` (sharing `#EAB308` for keywords & focus bar) or a custom theme mapping `diffAddColor: PALETTE.accentTeal` (or `#60A5FA`) and `diffDelColor: PALETTE.inkMuted` (or `#EAB308`), keeping total simultaneous chromatic hues strictly `<= 2` at every frame including `diffProgress = 0.5`. |
| **5** | **`ZoomedLens` & `ShutterMotionBlur` Canvas2D-Only Boundary (`src/primitives/cinema-optics.js`):** `ZoomedLens` magnifies `stage.root` Canvas2D vector nodes inside `ctx.clip()` (never `#fm-math-layer` DOM KaTeX nodes), and `ShutterMotionBlur` sub-samples Canvas2D children via `timeline.evaluateTime(tSub)`. | Keep `#fm-math-layer` (`MathExpr` / `TransformMatchingMath`) outside `ShutterMotionBlur` wrappers, and aim `ZoomedLens` exclusively at Canvas2D geometry (`Axes` curves, tangent vectors, `VectorPath` intersections). |
| **6** | **Visual Momentum Backwards Compatibility on Short Unit Fixtures (`test/qa.visual-auditor.test.js:55-76`):** Existing Pass-1 unit tests construct short `1s–2s` `Timeline`s with zero tweens to test `overlap`/`clipping`. | `auditVisualMomentum()` flags static holds only when `holdSec > 4.0` (warning) or `holdSec > 8.0` (error), and skips when `timeline == null` (e.g., Studio `auditSceneGeometry(stage, { frame })` shorthand) or `opts.checkMomentum === false`. Thus all `<= 4.0s` unit fixtures automatically pass with zero false positives. |
| **7** | **`MockSilentVoiceAdapter.synthesize` Node `outputDir` Requirement (`src/audio/voiceover-adapter.js:87-89` & `1216-1313`):** In Node, `validateSynthesisRequest()` requires a non-empty `outputDir` (to write silent WAVs), whereas in browsers (`!IS_NODE`) it returns a `data:audio/wav;base64,...` URI. Additionally, `loadLocalVoiceoverAdapter({ fallbackToMock: true })` may return either a `MockSilentVoiceAdapter` or an external local adapter. | Tracked showcase scenes remain 100% browser-safe (zero static `node:*` imports) by creating a deterministic per-run temp directory via dynamic `await import('node:os')` / `await import('node:path')` only inside `if (IS_NODE)` (or honoring `ctx.props.voiceoverDir`), defaulting to `MockSilentVoiceAdapter`, and invoking `loadLocalVoiceoverAdapter({ fallbackToMock: true })` only when explicitly requested via `props.useLocalVoiceover === true` or `FREMION_USE_LOCAL_TTS=1`. |

---

## 3. Part 1: Continuous 2D Spatial World & `CameraJourney` (`src/director/spatial-world.js`)

### 3.1 Public Exports & Schemas

```js
export const SPATIAL_LAYOUT_PRESETS = Object.freeze([
  'serpentine',
  'horizontal-strip',
  'grid',
  'spiral',
]);

export const DEFAULT_SPATIAL_OPTIONS = Object.freeze({
  layout: 'serpentine',
  zoneWidth: 1920,
  zoneHeight: 1080,
  gutterX: 640,          // >= 480px prevents adjacent zone bleed at zoom >= 0.85
  gutterY: 420,          // >= 360px prevents vertical viewport overlap
  columns: 3,            // used by 'serpentine' and 'grid'
  transitionRatio: 0.28, // fraction of beat allocated to camera flight (clamped [0.15, 0.45])
  minTransitionSec: 0.45,
  maxTransitionSec: 1.40,
  dwellDriftAmp: 5.0,    // subtle Camera breathing drift during holds (px)
  dwellDriftSpeed: 0.42,
  ease: 'power3.inOut',
  panSfx: 'whoosh',
  pathArcRatio: 0.12,    // subtle curved camera flight arc (fraction of travel distance)
  overviewZoomMin: 0.12,
  overviewZoomMax: 0.45,
  autoTransformMath: true,
  useTransitionSeries: false,
  includeOverviewOutro: true,
});

export class SpatialWorld { ... }
export class CameraJourney { ... }
export function briefToSpatialWorld(briefOrJson, options = {}) { ... }
export function briefToSpatialExcalidraw(briefOrJson, options = {}) { ... }
export function directorV2SceneModule(briefOrJson, options = {}) { ... }
export async function runDirectorV2Pipeline(briefOrJson, options = {}) { ... }
```

### 3.2 `SpatialWorld` Zoning & Non-Overlapping Packing Algorithm

Each `SpatialZone` represents one coherent visual stage region on the infinite 2D canvas:

```ts
interface SpatialZone {
  id: string;                 // NFC normalized unique zone ID (e.g. "zone_01_paradox")
  index: number;
  label: string;              // NFC chapter/section label
  chapterId: string | null;
  beatIds: string[];          // Beats staged inside this zone
  x: number;                  // Zone center X in world coords
  y: number;                  // Zone center Y in world coords
  width: number;              // Nominal bounding width (default 1920)
  height: number;             // Nominal bounding height (default 1080)
  zoom: number;               // Ideal close-up camera zoom (default 1.0)
  padding: number;            // Safe framing padding (>= 140 when TimelineRuler active)
  accentColor: string | null; // <= 1 zone focal hue (alongside global ruler #EAB308)
  latex?: string | null;
  transformFromZoneId?: string | null;
}
```

#### Deterministic Non-Overlapping Placement (`SpatialWorld.autoPlaceZones`)
Given $N$ logical zones grouped from `brief.beats` (either 1 zone per chapter or 1 zone per beat group when `beats.length <= 8`, configurable via `groupBy: 'chapter' | 'beat' | 'auto'`):
- Pitch distances: $\Delta X = \text{zoneWidth} + \text{gutterX}$ (`2560px` default), $\Delta Y = \text{zoneHeight} + \text{gutterY}$ (`1500px` default).
- **Layout Strategies (centered around `(0, 0)`):**
  1. **`'serpentine'` (default):** Flows left-to-right on even rows ($r = 0, 2, \dots$), steps down $\Delta Y$, and reverses right-to-left on odd rows ($r = 1, 3, \dots$) with `cols = clamp(Math.ceil(Math.sqrt(N)), 2, opts.columns)` so consecutive zones are always physically adjacent and camera flights never cross unrelated zones unnecessarily!
  2. **`'horizontal-strip'`:** Single row $y = 0$, $x_i = (i - \frac{N-1}{2}) \Delta X$.
  3. **`'grid'`:** Standard row-major grid of `cols` columns centered at `(0, 0)`.
  4. **`'spiral'`:** Deterministic Ulam-style rectangular spiral `(0,0) -> (+1,0) -> (+1,+1) -> (0,+1) -> (-1,+1) -> (-1,0) ...` scaled by $(\Delta X, \Delta Y)$.
- **Invariant Check:** `SpatialWorld.addZone()` validates `Number.isFinite(x, y, width > 0, height > 0)` and throws `RangeError` if a manually placed zone's expanded box overlaps any existing zone by more than `0` px (unless `opts.allowZoneOverlap === true`), guaranteeing clean spatial separation.

#### `SpatialWorld.computeOverviewCamera(opts)`
Computes the bounding rectangle `[minX, maxX] x [minY, maxY]` of all active zones (`x ± width/2`, `y ± height/2`), adds `padding = Math.max(LAYOUT.safeX, LAYOUT.rulerHeight, opts.padding ?? 140)`, and derives:
$$\text{overviewZoom} = \operatorname{clamp}\!\left(\min\left(\frac{W - 2\,\text{pad}}{B_w},\; \frac{H - \text{pad}_{\text{top}} - \text{pad}_{\text{bot}}}{B_h}\right),\; \text{overviewZoomMin},\; \text{overviewZoomMax}\right)$$
centered at $((minX + maxX)/2,\; (minY + maxY)/2)$ with `pad_bot = Math.max(LAYOUT.rulerHeight, pad)` so the entire 2D spatial world sits cleanly above `TimelineRuler` (`y <= 948`).

### 3.3 `CameraJourney` Logarithmic Zoom, Curved Pan & Dwell Drift

```ts
interface CameraWaypoint {
  id: string;
  zoneId?: string;
  at: number;            // Start time (seconds >= 0)
  flightDuration: number;// Travel duration from previous waypoint (>= 0; 0 for initial frame 0)
  dwellDuration: number; // Hold duration at target before next flight (>= 0)
  x: number;
  y: number;
  zoom: number;          // > 0.05
  rotation?: number;     // radians (default 0)
  ease?: string | Function;
  pathArc?: number;      // perpendicular quadratic Bezier bulge (px) during flight
  driftAmp?: number;     // subtle Camera breathing amplitude during dwell (default 5.0)
  driftSpeed?: number;   // rad/s (default 0.42)
  dwellZoomDelta?: number; // gentle slow push-in (e.g. +0.03) during long dwells
  sfx?: string | object | null;
}
```

#### Mathematical Interpolation (`CameraJourney.evaluateAt(t)` & `schedule(timeline)`)
1. **Validation (Law 2):** Rejects non-finite coordinates, `zoom <= 0.05` or `> 10`, overlapping waypoint windows (`wp[i].at < wp[i-1].at`), or unknown easing strings (`resolveEasing()` throws).
2. **Flight Segment (`u in [0, 1]` over `[wp.at, wp.at + wp.flightDuration]`):**
   - Eased progress: $e = E(u)$.
   - **Logarithmic Zoom:**
     $$z(u) = \exp\!\big(\operatorname{lerp}(\ln z_{\text{prev}},\; \ln z_{\text{next}},\; e)\big)$$
   - **Curved Pan Arc (`pathArc`):** Given displacement $\vec{d} = (x_1 - x_0,\; y_1 - y_0)$ and unit normal $\vec{n} = (-d_y / \|\vec{d}\|,\; d_x / \|\vec{d}\|)$ (for $\|\vec{d}\| > 1$):
     $$\vec{P}(u) = (1 - e)^2 \vec{P}_0 + 2(1 - e)e\left(\frac{\vec{P}_0 + \vec{P}_1}{2} + \text{pathArc}\cdot \vec{n}\right) + e^2 \vec{P}_1$$
   - **Dwell Drift Ramp:** Smoothly attenuates `driftAmp` toward `0` during rapid flights (`1 - sin(pi * u)`) so fast pans remain crisp while settled holds breathe organically.
3. **Dwell Segment (`[wp.at + wp.flightDuration, next.at]`):**
   - Applies optional gentle logarithmic micro-push (`zoom -> zoom * (1 + dwellZoomDelta * dwellProgress)`) and sets `camera.driftAmp = wp.driftAmp`, `camera.driftSpeed = wp.driftSpeed`.
   - Because `Camera.getTransformMatrix(W, H, t, parallax)` (`src/core/camera.js:70-71`) evaluates `dx = driftAmp * sin(t * driftSpeed)` deterministically from `t`, every frame during the dwell exhibits smooth organic motion while staying 100% seek-invariant!
4. **Seek-Invariant Timeline Compilation (`schedule(timeline)`):**
   - Registers each waypoint transition and dwell via `timeline.action(start, dur, fn, { target: camera, persist: true, label: wp.id, sfx: wp.sfx })`.
   - Never mutates `camera` outside `Timeline._ops` replay, ensuring `comp.evaluate(0 -> 2400 -> 300 -> 2400)` yields bit-identical transforms.

### 3.4 `briefToSpatialWorld` & `directorV2SceneModule` Codegen

1. **Automated `TransformMatchingMath` Insertion:**
   - When `opts.autoTransformMath !== false`, `briefToSpatialWorld()` inspects adjacent beats `b[k], b[k+1]` that share a zone (or connect algebraically) and both carry valid `latex` (extracted via `beat.latex` or safe formula rules):
     - If normalized LaTeX tokens share `>= 2` symbols (`x`, `=`, `dx`, `\Delta`, etc.) and `latexA !== latexB`, marks beat `b[k+1]` as a `TransformMatchingMath` morph (`source: b[k].latex`, `target: b[k+1].latex`, `pathArc: 0.45`) instead of fading `b[k]` out and popping `b[k+1]` in!
2. **Optional `TransitionSeries` Bridge:**
   - When `opts.useTransitionSeries === true` (or on explicit `beat.transition` specs), groups chapter containers into `ctx.createTransitionSeries({ timeline })` using `TRANSITION_PRESETS` (`'crossfade'`, `'wipe'`, `'slide'`, `'zoomThrough'`).
   - By default (`useTransitionSeries: false`), continuous camera flights across `SpatialWorld` zones preserve uninterrupted spatial geography (preferred for *3Blue1Brown* / *Median-Lab* continuous canvas style).
3. **`directorV2SceneModule(briefOrJson, options)` Output:**
   - Emits 100% browser-safe ESM (`zero node:*`, `zero Math.random()`, `zero Georgia`, `.normalize('NFC')`).
   - Instantiates `SpatialWorld` zone `Group`s (`meta: { spatialZone: zone.id }`) positioned at `(zone.x, zone.y)` across the continuous 2D canvas, wires `CameraJourney.schedule(timeline)`, mounts `TimelineRuler` in `stage.hud`, attaches `MockSilentVoiceAdapter` (with optional `opts.voiceover === 'local-optional'` generating a guarded `loadLocalVoiceoverAdapter({ fallbackToMock: true })` loader), and uses `timeline.choreograph(...)` when `opts.useChoreography !== false`.

---

## 4. Part 2: Visual Momentum Rule (`src/qa/visual-auditor.js` + `src/director/director-pipeline.js`)

### 4.1 Exact Rule & API Specification (`src/qa/visual-auditor.js`)

```js
export const DEFAULT_MOMENTUM_OPTIONS = Object.freeze({
  warnHoldSec: 4.0,
  errorHoldSec: 8.0,
  sampleIntervalSec: 0.5,
  minPropEpsilon: 1e-4,
  minCameraDeltaPx: 1.5,
  minZoomDelta: 0.004,
  minRotDelta: 0.002,
});

export function auditVisualMomentum(stage, timeline, options = {}) { ... }
```

#### Detection Algorithm (`auditVisualMomentum`)
1. **Scope & Preconditions:**
   - Requires valid `stage` (`stage.root`) and `timeline` (`typeof timeline.evaluateFrame === 'function'`).
   - Computes `durationSec = Math.max(0, Number(options.durationSec ?? timeline.getDuration?.() ?? 0))` and `fps = stage.fps || timeline.fps || LAYOUT.fps || 60`.
   - If `durationSec <= warnHoldSec`, returns `{ passed: true, maxStaticHoldSec: durationSec, staticIntervals: [], violations: [] }` immediately (zero overhead or false positives on short fixtures!).
2. **State Snapshot Isolation:**
   - Ensures `timeline.bake()` has been called so `timeline._resetAllTargets()` is armed; restores `timeline.evaluateFrame(0)` (or `opts.restoreFrame`) in a `finally` block so probing never leaves `stage` dirty.
3. **Probe Sampling (`t_0, t_1, ..., t_M` at `sampleIntervalSec` step `0.5s`):**
   - At each integer frame `f_k = Math.round(t_k * fps)`:
     1. Evaluates `timeline.evaluateFrame(f_k)` and `opts.evaluateFrame?.(f_k)`.
     2. Captures **Camera State**: `{ x: cam.x, y: cam.y, zoom: cam.zoom, rotation: cam.rotation, shakeTrauma: cam.shakeTrauma, driftActive: (cam.driftAmp ?? 0) > 0.5 && (cam.driftSpeed ?? 0) > 0 }`.
     3. Captures **Active Node Visual Signatures** across `stage.root` (and `stage.hud` excluding `TimelineRuler` playhead, since a running `TimelineRuler` tick alone MUST NOT mask a frozen main stage!):
        - Collects every node with `effectiveVisible && effectiveOpacity > 0.01` and `!node.meta?.isBackdrop` (unless `node.type === 'VectorField2D' || node.type === 'WaveOptics' || node.type === 'Particles'` where `isBackdrop` is false or animates continuously).
        - Signature tracks: world position `(x, y)`, `(scaleX, scaleY)`, `rotation`, `opacity`, `drawProgress`, `revealProgress`, `morphProgress`, `progress`, `diffProgress`, `streamProgress`, `routeProgress`, `headIndex`, `sliceY`, `yaw`, `pitch`, `color`, `fill`, `text`, `latex`, and `StickCharacterRig` joint angles/positions.
        - Checks whether any non-`TimelineRuler` `timeline.action` (`op.start <= t_k <= op.end` and `!op.meta?.staticHold`) is actively mutating visual state or driving a physics/field callback (requires `Timeline.action()` to preserve `meta: opts.meta ? { ...opts.meta } : undefined` on the stored action entry).
        - Checks whether **all** active foreground nodes (or the active `brief.beats` entry at `t_k`) carry `allowStaticHold === true`.
4. **Interval Change Classification (`k - 1 -> k`):**
   - Frame `k` exhibits **visual momentum** if ANY of the following holds:
     - Active foreground node ID set changed (enter/exit/swap);
     - Any tracked node property changed by `> minPropEpsilon`;
     - Camera moved (`|Δx| >= minCameraDeltaPx`, `|Δy| >= minCameraDeltaPx`, `|Δzoom| >= minZoomDelta`, `|Δrot| >= minRotDelta`, `shakeTrauma > 0.01`, or `driftActive === true`);
     - An active non-exempt `timeline.action` covers `[t_{k-1}, t_k]`.
   - Otherwise the interval `[t_{k-1}, t_k]` is **static** (unless `allowStaticHold === true`, in which case it is marked `justified: true` and does not trigger warnings/errors).
5. **Violation Thresholds:**
   - Merge contiguous un-justified static intervals into `{ startSec, endSec, holdSec, nodeIds }`.
   - `holdSec > errorHoldSec` (`8.0s`): emit `{ frame: Math.round(startSec * fps), severity: 'error', rule: 'visual-momentum', nodeIds, details: { startSec, endSec, holdSec, thresholdWarn: 4.0, thresholdError: 8.0 } }`.
   - `holdSec > warnHoldSec` (`4.0s`): emit `{ frame: Math.round(startSec * fps), severity: 'warning', rule: 'visual-momentum', nodeIds, details: { startSec, endSec, holdSec, thresholdWarn: 4.0, thresholdError: 8.0 } }`.

#### Integration into `auditSceneGeometry` & `runVisualAudit`
- `auditSceneGeometry(stage, timelineOrOpts, frames, options)`:
  - Evaluates visual momentum ONLY when `timeline` is present, `options.checkMomentum !== false`, and caller is NOT inside `runVisualAudit`'s per-frame screenshot loop (`options.skipMomentum !== true`): invokes `auditVisualMomentum(stage, timeline, { ...options, restoreFrame: frames[frames.length - 1] })` once (or `runVisualAudit` calls `auditVisualMomentum` ONCE after the frame screenshot loop, restoring `timeline.evaluateFrame(0)` cleanly in `finally`), appends `'visual-momentum'` violations once without duplication, and preserves `metrics.maxStaticHoldSec` cleanly in `auditRenderedFrames()` and `runVisualAudit()`.
- `auditSceneGeometry(stage, { frame })` (Studio v2 single-frame shorthand when `timeline === null`): sets `metrics.maxStaticHoldSec = 0` without error.
- `director-pipeline.js` (`repairSceneBlueprint`):
  - Adds a **Priority 6 (`visual-momentum`)** deterministic handler: when `rule === 'visual-momentum'` error/warning is present, injects subtle `Camera` dwell breathing (`camera.driftAmp = 5`, `camera.driftSpeed = 0.42`) or subtle `1.0 -> 1.03` logarithmic camera push across the static span, updating `blueprint.camera` / `blueprint.spatialWorld` cleanly so closed-loop self-repair resolves monotonous holds without altering composition geometry.

---

## 5. Part 3: `ExcalidrawCodec` & `VisualAuditor` Spatial World Rules

### 5.1 `src/bridge/excalidraw-codec.js` Rules

1. **`worldFrame` Group Coordinates:**
   - In `excalidrawToSceneSpec()` (`excalidraw-codec.js:605-644`), if `el.type === 'frame'` and `cw.worldFrame === true`:
     - Set the emitted `Group` blueprint node's `x: cx, y: cy` (instead of `0, 0`), where `cx = roundPx(el.x + fw * 0.5 - stageWidth * 0.5)` and `cy = roundPx(el.y + fh * 0.5 - stageHeight * 0.5)`.
     - Child elements with `frameId === el.id` continue storing coordinates relative to `shotOriginX/Y`, so `Group.x/y + child.x/y` places every node at its exact world-space coordinate!
   - In `sceneToExcalidraw()` (`excalidraw-codec.js:1360-1410`):
     - Include `|| cwMeta?.worldFrame === true` alongside `exMeta?.type === 'frame'` so programmatic `SpatialWorld` `Group`s emit Excalidraw `frame` elements.
     - Because `computeNodeCanvasBox` / `transformLocalPointsToExcalidraw` already resolve `Group.x/y` in the world matrix, `worldFrame` groups MUST pass `nextOffset = { frameId: exId, dx: 0, dy: 0 }` (zero double-offset!), while reconstructing the Excalidraw frame rect at `fx = node.x + stageWidth * 0.5 - fw * 0.5`, `fy = node.y + stageHeight * 0.5 - fh * 0.5`.
2. **Spatial World Metadata (`appState.fremionSpatialWorld`):**
   - `normalizeExcalidrawDocument()` and `excalidrawToSceneSpec()` preserve `appState.fremionSpatialWorld` (NFC-normalized) onto `blueprint.spatialWorld`.
   - `generateSceneModule()` emits `CameraJourney` setup whenever `blueprint.spatialWorld?.waypoints?.length > 0`, and tags each zone's `Group` / nodes with `meta: { spatialZone: zoneId }`.

### 5.2 `src/qa/visual-auditor.js` Rules

1. **Off-Screen Spatial Zone Culling (`auditSceneGeometry`):**
   - Helper `isCompletelyOffscreen(bounds, W, H)`: returns `bounds.x + bounds.width <= -0.5 || bounds.y + bounds.height <= -0.5 || bounds.x >= W + 0.5 || bounds.y >= H + 0.5`.
   - When `entry.meta?.spatialZone != null && entry.meta?.allowOffscreen !== false` (or `opts.spatialWorld === true`) AND `isCompletelyOffscreen(b, W, H)` is `true`:
     - Skip `clipping`, `safe-margin`, `overlap`, `negative-space`, and `accent-budget` for `entry` at that frame, and exclude `entry` from `geometryPerFrame[i].nodes` so Pass 2 (`auditRenderedFrames`) also does not run `measureBoxContrast` on off-screen zones!
   - If `isCompletelyOffscreen(b, W, H)` is `false` (even 1px intersects `[0, W] x [0, H]`), **all** Pass 1 & Pass 2 rules apply strictly so partially clipped nodes at viewport borders always fail loudly!
2. **`buildSceneObjectWrapperSource` (`src/qa/visual-auditor.js:1511-1575`):**
   - Import `* as ChoreographyMod from '/src/core/choreography.js'` (per ADR-013) and `* as SpatialWorldMod from '/src/director/spatial-world.js'`, destructuring `{ SPATIAL_LAYOUT_PRESETS, DEFAULT_SPATIAL_OPTIONS, SpatialWorld, CameraJourney, briefToSpatialWorld, briefToSpatialExcalidraw, directorV2SceneModule, runDirectorV2Pipeline }`.

---

## 6. Part 4: 60-Second Flagship Cinema Showcase (`scenes/wave4-cinema-showcase/`)

### 6.1 Files & Privacy-Safe Voiceover Contract

- `scenes/wave4-cinema-showcase/scene.js` (`1920x1080`, `fps: 60`, **`durationInFrames: 3600`** = `60.0s`)
- `scenes/wave4-cinema-showcase/director-brief.json` (validated `DirectorBrief` with `24` beats across `5` chapters, every beat `1.8s–3.2s <= 8.0s`, `.normalize('NFC')`, `accentBudget: ['#EAB308', '#60A5FA']`)
- `scenes/wave4-cinema-showcase/storyboard.excalidraw` (Excalidraw v2 spatial board with `5` `worldFrame` zone frames + `appState.fremionSpatialWorld`)

**Privacy & Determinism Compliance:**
- Default tracked voiceover pipeline uses `MockSilentVoiceAdapter` (`wordsPerMinuteVi: 185`).
- Clean optional local override via `loadLocalVoiceoverAdapter({ fallbackToMock: true })` (from `src/audio/voiceover-adapter.js`) when `ctx.props?.useLocalVoiceover === true` or (in Node) `process.env?.FREMION_USE_LOCAL_TTS === '1'`.
- In Node (`IS_NODE`), `MockSilentVoiceAdapter.synthesize` writes deterministic silent `.wav` files to `ctx.props?.voiceoverDir` or an ephemeral temp dir resolved via dynamic `import('node:os')` + `import('node:path')` inside `if (IS_NODE)` (zero top-level static `node:*` imports -> 100% browser-safe!).
- **Zero** private local TTS tool names, personal usernames/paths, or personal voice identifiers anywhere in tracked files.

### 6.2 Continuous 2D Spatial World Map & 60-Second Storyboard (`0.0s – 60.0s`)

The 5 zones form a serpentine 2D Spatial World centered at `(0, 0)`:
- **Zone 1 (`(-2560, -750)`, `0.0s–11.5s`, Frames `0–690`) — Act I: Nghịch Lý `0/0` & Bút Mực Vector**
  - **0–10s Hook:** Opens frame `0` on `TransformMatchingMath` (`\frac{(x+h)^2 - x^2}{h} \to \frac{0}{0}`) + amber/gold `CrossOut` (`PALETTE.accentAmber`, keeping active palette strictly within `['#EAB308', '#60A5FA']` alongside mounted `TimelineRuler` so `accent-budget` is never exceeded!) + `ImpactFrameFX` (`durationFrames: 2`, `insetMargin: 6`, `parallax: 0`) at `t = 1.6s`.
  - **Ink & Math Morph:** `InkStroke` (`mode: 'ink'` tapered pointer + `mode: 'highlighter'` `#EAB308` sweep) and `ShowPassingFlash` across a parabolic `VectorPath`, while `TransformMatchingMath` (`pathArc: 0.48`) flies matching tokens into `2x + h \to 2x`.
  - **Audio:** `subDrop`, `impact`, `penSweep`, `highlighter`, `chime`, `shutterSnap`.
- **Zone 2 (`(0, -750)`, `11.5s–24.0s`, Frames `690–1440`) — Act II: Tiếp Tuyến Tức Thời & Kính Lúp (`Axes` + `ZoomedLens`)**
  - **Camera Flight (`11.2s–12.2s`):** `CameraJourney` pans right (`-2560 -> 0`) with logarithmic zoom (`1.0 -> 1.08`) and curved `pathArc`.
  - **Visuals:** `Axes` / `NumberPlane` plotting $y = x^2$ (`#60A5FA`), animated secant line converging to tangent slope `#EAB308`, `areaUnderCurve`, and **`ZoomedLens`** (mounted on `stage.root` with `parallax: 1` and world-space `sourceX`/`sourceY` converted via `axes.c2pWorld(1.2, 1.44)` — keeping `zoom: 1.0` during the Zone 2 lens inspection so lens sub-render and reticle match 1:1 without targeting DOM `#fm-math-layer`!).
  - **Audio:** `whooshSharp`, `tick` (staggered), `pen`, `uiConfirm`, `chime`.
- **Zone 3 (`(+2560, -750)`, `24.0s–36.0s`, Frames `1440–2160`) — Act III: Trường Véctơ Xoáy & Biến Hình Hình Học (`VectorField2D` + `MorphShape`)**
  - **Camera Flight (`23.7s–24.8s`):** `CameraJourney` glides right (`0 -> +2560`) with `ShutterMotionBlur` accent.
  - **Visuals:** `VectorField2D` (`curl` monochrome/capped backdrop `<= 0.45`, RK4 streamlines in `#60A5FA`) paired with `MorphShape` (`contour-morph` smooth closed-contour morph from circle to 4-lobed flux rotor to tangent wave envelope in `#EAB308` / `#FFFFFF`).
  - **Audio:** `whoosh`, `riser`, `tensionPulse`, `spark`, `ping`.
- **Zone 4 (`(+1280, +750)`, `36.0s–48.0s`, Frames `2160–2880`) — Act IV: Thuật Toán Sai Phân & Diễn Hoạt `12fps` (`CodeBlock` + `StickCharacterRig` + `ShutterMotionBlur`)**
  - **Camera Flight (`35.6s–36.8s`):** `CameraJourney` sweeps diagonally down-left (`(+2560, -750) -> (+1280, +750)`).
  - **Visuals:** `CodeBlock` (`theme: { ...CODE_THEMES.obsidianAmber, diffAddColor: PALETTE.accentSlate, diffDelColor: PALETTE.inkMuted }` so keyword/diff/focus stay strictly `<= 2` chromatic hues mid-diff alongside `TimelineRuler` `#EAB308`!) morphing via Patience Diff (`patienceDiff`) from forward difference `(f(x+h)-f(x))/h` to central difference `(f(x+h)-f(x-h))/(2h)` with Vietnamese `.normalize('NFC')` comments and `focusLines` bar.
  - **Character (`fpsStep: 12`):** `StickCharacterRig` (`fpsStep: 12`, `showAccentBand: true`, `accentColor: PALETTE.accentAmber`) wrapped inside `ShutterMotionBlur` (`shutterAngle: 180`, `samples: 7`) performs `jumpTo` (`arcMove` + `squashStretch`) to land beside the central-difference formula at `42.5s`, while `Camera` glides smoothly at `60fps`!
  - **Audio:** `typewriter` (staggered), `relay`, `latch`, `whooshSharp`, `impact`, `uiConfirm`.
- **Zone 5 & Macro Overview Finale (`(-1280, +750)` -> Overview `(0, 0)`, `48.0s–60.0s`, Frames `2880–3600`) — Act V: Hợp Nhất Tri Thức & Toàn Cảnh Không Gian (`TransitionSeries` + `TransformMatchingMath` + `CameraJourney` Pullback)**
  - **48.0s–53.5s (Zone 5 Close-Up):** Zone 4 remains a world zone on `stage.root` (NOT suppressed by `TransitionSeries` `visible = false`!) while an internal `TransitionSeries` (`zoomThrough` / `crossfade`) bridges Zone 5's entry overlay cleanly into Act V (`(-1280, +750)`), where `TransformMatchingMath` unifies derivative, curl, and numerical stability ($O(h^2)$) with `Particles` burst and `hitStop`.
  - **53.5s–60.0s (Macro Spatial Pullback):** `CameraJourney` executes a smooth logarithmic zoom-out (`1.0 -> 0.24`, centered so all 5 zone title beacons fit comfortably inside `[120..1800] x [80..948]` above `TimelineRuler`), dimming dense secondary labels (`opacity -> 0.12`) so **negative space remains `>= 0.65`**, **accents remain `<= 2` (`#EAB308`, `#60A5FA`)**, and the audience sees the entire 2D spatial journey from `0/0` to numerical code in one continuous frame!

### 6.3 Broadcast Soundscape & Voice-Locked Choreography

- **Choreography DSL (`timeline.choreograph`):** Uses `waitUntil` anchored on Vietnamese NFC tokens from `VoiceoverResult.wordTimings`, `chain` for beat transitions, `all` for parallel math + ink + camera motion, and `sequence` for staggered highlights.
- **Audio Graph:**
  - `timeline.autoSpatialPan = true` (`maxAutoPan: 0.72`) panning Foley cues automatically from each node's `Camera.worldToScreen()` X coordinate.
  - `timeline.setReverb('room')` (`REVERB_PRESETS`: `room` convolution IR).
  - Subtle ducked ambient bed (`assets/sfx/ambient_pad.mp3`, `volume: 0.14`, `duckTo: 0.28`, `fadeIn: 0.8`, `fadeOut: 1.2`).
  - Render mastering: ITU-R BS.1770-4 **`-14.0 LUFS`**, **`-1.0 dBTP`** 4× oversampled true-peak limiter (`--lufs -14 --true-peak -1`).

---

## 7. Loud Error Conditions & Constitutional Compliance

- **Loud Errors (`Law 2`):**
  - `SpatialWorld.addZone()` throws `TypeError` on non-object specs and `RangeError` on non-finite/non-positive dimensions or overlapping zone boxes (when `allowZoneOverlap !== true`).
  - `CameraJourney.addWaypoint()` throws `RangeError` on `zoom <= 0.05`, negative durations, or non-monotonic `at` timestamps, and throws `Error` via `resolveEasing()` on unknown easing names.
  - `auditVisualMomentum()` throws `TypeError` on invalid `stage` or `timeline`, and emits `severity: 'error'` `'visual-momentum'` violations on un-justified static holds `> 8.0s` (`warning` for `> 4.0s`).
  - `briefToSpatialWorld()` / `directorV2SceneModule()` propagate `DirectorValidationError` on invalid `DirectorBrief` schemas.
- **Browser Safety & Barrel (`Law 1 & Law 6`):**
  - `src/director/spatial-world.js`, `src/director/director-pipeline.js`, `src/qa/visual-auditor.js`, and `scenes/wave4-cinema-showcase/scene.js` contain **zero** top-level static `node:*` imports, **zero** `Math.random()`, **zero** `Date.now()`, and **zero** `Georgia`.
  - `src/index.js` re-exports `* from './director/spatial-world.js'` (`test/index.barrel.test.js` updated cleanly to `46` modules post-W4-M4 + W4-M5).

---

## 8. Explicit Verification & Test Plan (Pre-Push Gate)

### 8.1 Syntax & Unit / Integration Tests (`node --test`)
1. Syntax check across all modified/added `.js` and `.mjs` files:
   ```bash
   node --check src/director/spatial-world.js src/director/director-pipeline.js src/bridge/excalidraw-codec.js src/qa/visual-auditor.js src/index.js scenes/wave4-cinema-showcase/scene.js
   ```
2. **`test/director.spatial-world.test.js` (New):**
   - Verify `SpatialWorld` (`serpentine`, `horizontal-strip`, `grid`, `spiral`) zero-overlap placement, `computeOverviewCamera()` safe bounds, and `RangeError` on overlapping manual zones / invalid dimensions.
   - Verify `CameraJourney` logarithmic zoom midpoint ($\sqrt{z_0 z_1}$ at $e = 0.5$), Bezier pan arc, dwell drift, seek-invariance (`0 -> 1800 -> 120 -> 1800`), and loud errors on `zoom <= 0.05` / rewound `at`.
   - Verify `briefToSpatialWorld`, `briefToSpatialExcalidraw` (`worldFrame: true` round-trip via `excalidrawToSceneSpec`), `directorV2SceneModule` (automated `TransformMatchingMath` insertion + NFC strings + zero `Math.random`/`Georgia`), and `runDirectorV2Pipeline` self-repair loop.
3. **`test/qa.visual-momentum.test.js` (New):**
   - Verify `auditVisualMomentum()` passes when `holdSec <= 4.0`, warns when `4.0 < holdSec <= 8.0`, errors when `holdSec > 8.0`, passes when `Camera` pans/zooms or `driftAmp > 0` or `allowStaticHold: true`, and still flags `TimelineRuler`-only motion if the main stage is frozen `> 8.0s`!
   - Verify `auditSceneGeometry()` off-screen `spatialZone` culling (`onScreenArea === 0` skipped, partial edge clipping `onScreenArea > 0` still flagged!).
4. **`test/index.barrel.test.js`:**
   - Update module count assertion (`46` including `choreography.js` & `spatial-world.js`) and assert 100% browser-safe static dependency graph.
5. **Full Unit & Integration Suite:**
   ```bash
   npm test
   ```
   Must pass 100% with 0 Chrome/temp leaks.

### 8.2 Flagship 60s Showcase QA, Chunked Render & Post-Render Verification
1. **Pre-Render Visual Audit (Chrome CDP Dual-Layer + Visual Momentum):**
   ```bash
   node bin/fremion.js audit scenes/wave4-cinema-showcase/scene.js
   ```
   Must pass (`passed: true`, `0` error violations, `minContrast >= 4.5`, `minNegativeSpaceRatio >= 0.60`, `maxOverlapAreaPx <= 4`, `maxStaticHoldSec <= 8.0`).
2. **60-Second (`3,600` frames) Chunked Hyper-Render (`1080p60` + Broadcast Mastering):**
   ```bash
   node bin/fremion.js render scenes/wave4-cinema-showcase/scene.js --out scenes/wave4-cinema-showcase/output.mp4 --format jpeg --quality 94 --chunks --chunk-frames 180 --concurrency 2 --reverb room --lufs -14 --true-peak -1
   ```
   Verify `ffprobe`: `1920x1080`, `60/1` fps, `h264`, `aac`, `48000Hz` stereo, duration `60.0s ± 0.1s`, A/V sync delta `<= 0.1s`, and integrated loudness `-14.0 LUFS ± 0.5 LU` / true peak `<= -1.0 dBTP`.
3. **Post-Render MP4 Keyframe Audit:**
   ```bash
   node bin/fremion.js audit scenes/wave4-cinema-showcase/scene.js --mp4 scenes/wave4-cinema-showcase/output.mp4
   ```
   Must pass 100% on real FFmpeg-extracted MP4 keyframes.

### 8.3 Opaque-Box E2E Suite (`npm run test:e2e`)
- Add `test/e2e/tier4/s12-wave4-cinema-showcase.e2e.mjs` verifying `scenes/wave4-cinema-showcase/{scene.js,director-brief.json,storyboard.excalidraw}`, chunked render / deterministic thumbnail equality, `ffprobe` & `48kHz` WAV non-silent / zero-clipping checks, `audit` + `audit --mp4`, and Browser Studio v2 live playback/scrubbing with zero console errors.
- Run full E2E suite prior to push:
  ```bash
  npm run test:e2e
  ```

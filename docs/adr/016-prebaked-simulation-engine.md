# ADR-016: Pre-Baked Simulation Engine & Hyper-Render v2 (`W5-M2`)

**Status:** Accepted  
**Wave:** Wave 5 — Milestone 2 (`W5-M2`: Hyper-Render v2 & Pre-Baked Simulation Core)  
**Parent Research:** [`../WAVE5_DEEP_RESEARCH.md`](../WAVE5_DEEP_RESEARCH.md)  
**Target File(s):**
- **Wave 2A (Trace Core):**
  - `src/sim/sim-trace.js` (`SimTrace`, `SIM_EVENT_TYPES`, `SIM_PITCH_SCALES`, `DEFAULT_EVENT_PRESET_MAP`, `shortestAngleDelta`, `lerpAngle`)
  - `test/sim.sim-trace.test.js`
- **Wave 2B (Domain Simulation & Live Data Nodes):**
  - `src/sim/physics-world-2d.js` (`PhysicsWorld2D`, `createNewtonsCradle`, `createPendulum`, `createInclinedPlane`)
  - `src/sim/agent-sim-2d.js` (`AgentSim2D`)
  - `src/primitives/live-histogram.js` (`LiveHistogram`, `KdePlot`, `StackedAreaSeries`)
  - `src/sim/algo-trace.js` (`AlgoTrace`)
  - `src/sim/neural-net-viz.js` (`NeuralNetViz`)
- **Wave 2C (Barrel, QA, Hyper-Render v2 & Integration):**
  - `src/index.js` & `test/index.barrel.test.js` (`49 -> 55` browser-safe modules, `EXPECTED_MODULE_DIRS` includes `'sim'`)
  - `src/qa/visual-auditor.js` (type registries, `collectNodeChromaticColors`, `getAuditSubBounds`, `buildSceneObjectWrapperSource` imports)
  - `src/render/headless-renderer.js` & `src/render/cdp-client.js` (`isDynamicNode` parity, `HeadlessExperimental.beginFrame`, `--proxy` scale capture)
  - `bin/fremion.js` (`--proxy <scale>` CLI flag)

**Dependencies:**
- `W5-M1` (`ADR-015`: `Node.isTimeDependent`, `Node.getAnalyticalBounds()`, `Node.captureInitialState()`, `ShutterMotionBlur` sub-frame evaluation, `resolveSceneMetadata()`)
- `src/core/{prng,palette,easing,node,timeline,camera,stage}.js`
- `src/audio/{foley,spatial,offline-mixer,webaudio-player}.js`

---

## 1. Context & Architectural Invariants

Fremion's Constitutional Law 1 requires **100% integer-frame & chaos-seek determinism**: evaluating frame `0 -> 1500 -> 120 -> 500 -> 1500` in any order must produce bit-identical visual output and bit-identical audio events across both Node (`OfflineMixer`) and Headless Chrome (`headless-renderer.js` / Browser Studio).

Traditional frame-stepping simulation loops (`step(dt)` mutated inside `draw()` or `evaluate()`) fail chaos-seek determinism and create severe performance, memory, and cross-runtime divergence hazards:

1. **Forward-Dependency Failure:** Jumping directly from frame `0` to frame `1500` cannot step 1500 frames lazily per seek without breaking `O(1)` Studio scrubbing and `ShutterMotionBlur` sub-frame sampling.
2. **`Node.captureInitialState()` & `ShutterMotionBlur` Cloning Hazard:** `Timeline.bake()` invokes `Node.captureInitialState()` (`src/core/node.js:241-258`) and `ShutterMotionBlur` invokes `snapshotNodeHierarchyStates()` (`src/primitives/cinema-optics.js:29-66`), both of which run `deepClone()` over every non-`_`-prefixed enumerable own property on every `Node`. Storing a multi-megabyte `Float32Array` trace on an enumerable property (`this.trace`) would duplicate megabytes on every `bake()` and every blurred frame!
   - **Mandatory Contract:** Every simulation node stores its baked `SimTrace` on `this._trace` (skipped by `k.startsWith('_')`) and exposes a **non-enumerable prototype getter** `get trace() { return this._trace; }` (standard ES6 class getter). `Object.entries(node)` never touches `_trace` or `trace`.
3. **Hyper-Render Dedup & Momentum Blindness:** Any simulation node whose `draw(ctx, t)` reads from `_trace` without mutating public properties would look static to `computeStaticStateKey()` unless `this.isTimeDependent = true` is set on the `Node` constructor.
   - **Mandatory Contract:** `PhysicsWorld2D`, `AgentSim2D`, `AlgoTrace`, `NeuralNetViz`, `LiveHistogram`, `KdePlot`, and `StackedAreaSeries` all set `this.isTimeDependent = true` by default so Hyper-Render static-frame deduplication never freezes dynamic simulations and `VisualAuditor.auditVisualMomentum()` tracks continuous motion automatically.
4. **Node-vs-Chrome Collider Invariance Trap (`Law 1 + Law 5`):** Audio mixing (`mixSceneAudioToWav` in `src/render/headless-renderer.js:1094`) executes `scene.setup()` in **Node** (`typeof document === 'undefined'`), whereas video capture executes `scene.setup()` in **Headless Chrome** where KaTeX/webfont DOM reflow alters `getBoundingClientRect()`. If `PhysicsWorld2D.addColliderFromNode(node)` read DOM bounds, Node and Chrome would bake divergent collision trajectories and desynchronize `trace.bindSfx()` audio from rendered bounces!
   - **Mandatory Contract:** `PhysicsWorld2D.addColliderFromNode(node, opts)` MUST read **strictly** `node.getAnalyticalBounds()` + `node.getWorldMatrix()` (never `getBoundingClientRect()` or `_domElement`), guaranteeing bit-identical collider geometry in Node and Chrome.

---

## 2. `src/sim/sim-trace.js` (`SimTrace`) Contract

### 2.1 Data Layout & Immutability

`SimTrace` stores pre-baked frame-indexed entity state in a flat row-major `Float32Array` plus optional `Int32Array` discrete metadata and an immutable chronological array of `SimEvent` objects:

$$\text{offset}(\text{frame}, \text{entity}, \text{channel}) = \text{frame} \cdot (E \cdot S) + \text{entity} \cdot S + \text{channel}$$

where $F = \text{frameCount} \ge 1$, $E = \text{entityCount} \ge 0$, and $S = \text{stride} \ge 1$.

- **Fields (frozen via `Object.freeze(this)`):**
  - `fps` (`number > 0`, default `LAYOUT.fps = 60`)
  - `durationInFrames` (`integer >= 1`)
  - `frameCount` (`integer >= 1`; must equal `durationInFrames` when both are supplied)
  - `entityCount` (`integer >= 0`, default `1`)
  - `stride` (`integer >= 1`)
  - `channels` (`Object.freeze(string[])`, each `.normalize('NFC').trim()`, unique non-empty names; defaults to `['ch0', ..., 'ch{stride-1}']` when omitted)
  - `angleChannels` (`Object.freeze(string[])`; auto-detects `'angle'`, `'rotation'`, `'theta'`, `'heading'`, `'phi'` unless `opts.angleChannels` explicitly overrides or `false` opts out)
  - `discreteChannels` (`Object.freeze(string[])`)
  - `metaStride` (`integer >= 0`; `0` when `metaData === null`)
  - `seed` (`uint32`, default `1337`)
  - `durationSec` (`frameCount / fps`)
  - Getters on prototype (non-enumerable): `data` (`Float32Array`, defensive copy of input), `metaData` (`Int32Array | null`, defensive copy), `events` (`Object.freeze(Array<Readonly<SimEvent>>)`).
- **`SimEvent` Normalized Schema:**
  - `SIM_EVENT_TYPES`: `'collision' | 'bounce' | 'merge' | 'swap' | 'converge' | 'pivot' | 'visit' | 'epoch'`
  - Normalized fields: `type` (`.normalize('NFC')`), `frame` (integer `>= 0`), `time` (finite `>= 0`, `frame / fps` if omitted), optional finite spatial/audio scalars (`x`, `y`, `vx`, `vy`, `magnitude`, `impulse`, `speed`, `intensity`, `value`, `pitch`, `pitchValue`, `volume`, `pan`, `duration`, `reverb`), optional entity/step indices (`entityA`, `entityB`, `entityId`, `pitchStep`, `pitchIndex`, `step`, `rank`, `level`), optional NFC strings (`label`, `preset`).
  - Sorted deterministically by `(a.time - b.time) || (a.frame - b.frame) || (a._idx - b._idx)`.

### 2.2 O(1) Frame & Sub-Frame Interpolation (`sampleAtFrame`, `sampleAtTime`)

1. **`sampleAtFrame(frame, opts = {})`:**
   - Rejects non-number / non-finite `frame` (`RangeError`).
   - Clamps `f = clamp(Math.round(frame), 0, frameCount - 1)`.
   - Reads O(1) slice at `offset = f * entityCount * stride` (`Float32Array.prototype.slice()` by default for immutability, `subarray()` when `opts.view === true`, or copies into `opts.out`).
   - Returns `{ frame: f, frame0: f, frame1: f, alpha: 0, time: f / fps, entityCount, stride, channels, values, metaValues, get(entityIdx, channel), getEntity(entityIdx) }`.
2. **`sampleAtTime(tSub, opts = {})`:**
   - Rejects non-number / non-finite `tSub` (`RangeError`).
   - Clamps continuous frame position $u = \operatorname{clamp}(t_{\text{sub}} \cdot \text{fps},\; 0,\; \text{frameCount} - 1)$:
     $$f_0 = \lfloor u \rfloor, \quad f_1 = \min(\text{frameCount} - 1,\; \lceil u \rceil), \quad \alpha = \begin{cases} 0 & f_1 = f_0 \\ u - f_0 & f_1 > f_0 \end{cases}$$
   - For each entity $e$ and channel $c$:
     - **Angle channel** (`shortestAngleDelta(v_0, v_1)`):
       $$\Delta\theta = \bigl((v_1 - v_0) \bmod 2\pi\bigr) \in (-\pi, \pi], \qquad v(\alpha) = v_0 + \alpha \cdot \Delta\theta$$
     - **Discrete channel:** $v(\alpha) = (\alpha \ge 0.5 ? v_1 : v_0)$
     - **Linear channel:** $v(\alpha) = v_0 + (v_1 - v_0)\,\alpha$
   - Enables real sub-frame smear when a simulation node is wrapped in `ShutterMotionBlur`.

### 2.3 Browser-Safe 64-Bit Hash (`computeHash()`)

Zero `node:crypto` imports. Computes canonical **64-bit FNV-1a** (`offset = 0xcbf29ce484222325n`, `prime = 0x100000001b3n`) over:
1. Header fields (`fps`, `durationInFrames`, `frameCount`, `entityCount`, `stride`, `metaStride`, `seed`, `channels`, angle/discrete masks).
2. Little-endian IEEE-754 bits of `data` via `DataView.getUint32(i * 4, true)` (`-0` canonicalized to `+0`) and `metaData`.
3. Every normalized `SimEvent` in chronological order.
Returns a 16-character lowercase hex string for chaos-seek invariance assertions.

### 2.4 Audio Binding (`bindSfx(timeline, opts = {})`)

Maps `SimTrace.events` onto `timeline.sfx(cue, eventTime, sfxOpts)`:
- **Filtering:** `types` / `eventTypes` (optional `Array` / `Set`) and `threshold` (`|magnitude| >= threshold`).
- **Cooldown Deduplication:** `minIntervalSec` (`>= 0`, default `0.04`) grouped by `cooldownScope`: `'type'` (default), `'global'`, or `'entity'`.
- **Preset Mapping (`DEFAULT_EVENT_PRESET_MAP`):**
  `collision -> 'impact'`, `bounce -> 'pop'`, `merge -> 'chime'`, `swap -> 'tick'`, `converge -> 'uiConfirm'`, `pivot -> 'click'`, `visit -> 'tick'`, `epoch -> 'ping'` (validated via `resolveFoleyPreset()` / `isFoleyPreset()`).
- **Magnitude Volume Scaling:**
  $$u = \operatorname{clamp}\!\left(\frac{|m| - m_{\min}}{m_{\max} - m_{\min}},\, 0,\, 1\right), \quad \text{vol} = \operatorname{lerp}(\text{minVolume},\, \text{maxVolume},\, \phi(u))$$
  where $\phi \in \{\text{linear}, \text{sqrt}, \text{quadratic}\}$ or any canonical easing name from `resolveEasing()`.
- **Harmonic / Step Pitch Mapping (`SIM_PITCH_SCALES`):**
  Supports `'none'`, `'fixed'`, `'pentatonic'` (`[0, 2, 4, 7, 9]`), `'major'` (`[0, 2, 4, 5, 7, 9, 11]`), `'minor'` (`[0, 2, 3, 5, 7, 8, 10]`), `'chromatic'` (`[0..11]`), `'linear'`, `'magnitude'`, or custom `pitchFn(ev, idx)`.
  Scale degree index $k$ maps without octave-boundary duplicates to:
  $$\text{pitch} = \operatorname{clamp}\!\left(\text{basePitch} \cdot 2^{\left(\text{scale}[k \bmod L] + 12\lfloor k / L \rfloor\right)/12},\; \text{minPitch},\; \text{maxPitch}\right)$$
- **Spatial Panning (`SpatialPan`):**
  Constructs a spatial proxy implementing `getWorldPosition()`, `getWorldBounds()`, `getScreenBounds(camera, w, h, t)`, and `getEffectiveParallax()`, transforming `(ev.x, ev.y)` by `opts.node.getWorldMatrix()` when `opts.node` is supplied. If `opts.camera` is provided without timeline animations (or without `opts.camera` registered on `timeline`), computes `pan` directly via `computeSpatialPan()`; otherwise attaches `target: proxy` so `Timeline.bake()` (`_resolveSpatialPanEvents`) evaluates animated `opts.node`/`camera` poses at `eventTime` across `OfflineMixer` and `WebAudioPlayer` identically.

---

## 3. `src/sim/physics-world-2d.js` (`PhysicsWorld2D extends Node`)

### 3.1 Solver & Determinism

- **Algorithm:** Deterministic `Mulberry32` XPBD (Extended Position-Based Dynamics) / semi-implicit Euler + sequential impulse restitution/friction solver with `substeps >= 4` (default `8`, `dtSub = 1 / (fps * substeps)`).
- **Zero Runtime State Drift:** `bake(durationInFrames)` runs the complete simulation deterministically from `(seed, gravity, bodies, constraints, colliders)` in `setup()` (or lazily on first `evaluateFrame` if `autoBake !== false`), emitting an immutable `SimTrace` stored on `this._trace` (`get trace()`).
- **Channels (`stride = 6`):** `['x', 'y', 'angle', 'vx', 'vy', 'omega']`, `angleChannels: ['angle']`.
- **Entities & Shapes:**
  - `circle`: `{ id, shape: 'circle', radius, x, y, vx, vy, angle, omega, mass, restitution, friction, isStatic, color, stroke }`
  - `box`: `{ id, shape: 'box', width, height, x, y, vx, vy, angle, omega, mass, restitution, friction, isStatic, color, stroke }` (oriented bounding box SAT collision + impulse torque $\tau = r \times J$)
  - `wall` / `ramp`: static segment/box (`mass = 0`, `invMass = 0`, `invInertia = 0`)
- **Constraints / Joints:**
  - `distance`: XPBD compliance $\alpha / \Delta t^2$ position projection between `bodyA` and `bodyB` (or world anchor).
  - `pin`: hard/compliant anchor fixing body point to world `(ax, ay)`.
  - `spring`: damped Hookean force $\mathbf{F} = -k(\|\mathbf{d}\| - L_0)\hat{\mathbf{d}} - c(\mathbf{v}_{\text{rel}} \cdot \hat{\mathbf{d}})\hat{\mathbf{d}}$.
- **Events:** Impacts exceeding `minImpulse` (default `12`) emit `'collision'` or `'bounce'` `SimEvent`s with `{ frame, time, x, y, magnitude, entityA, entityB }`.

### 3.2 Node-Invariant Collider Binding & Methods

- **`addColliderFromNode(node, opts = {})`:**
  - Validates `node` has `getAnalyticalBounds()` and `getWorldMatrix()`.
  - Transforms `node.getAnalyticalBounds()` corners by `node.getWorldMatrix()` (converting relative to `this.getWorldMatrix()` if nested) to construct a static oriented `box` collider. **Never reads browser DOM `getBoundingClientRect()`.**
- **Methods:**
  - `getEntityWorldPosition(id, frame)`: looks up entity index by `id` in `this._trace.sampleAtFrame(frame)` and transforms `(x, y)` via `this.getWorldMatrix()`.
  - `getLocalBounds()`: tight axis-aligned box enclosing arena `bounds` (`width x height`) or all bodies across the trace.
  - `getAuditSubBounds(frame)`: returns per-body screen/world boxes (for `VisualAuditor` sub-bounds checks).
  - `draw(ctx, t, stage)`: reads `this._trace.sampleAtTime(t)` when `t` falls between frames (`ShutterMotionBlur` compatible!) or `sampleAtFrame(Math.round(t * fps))`, rendering clean Obsidian Editorial shapes (`#F5F5F7` / `#FFFFFF` strokes, `#101014` fills, `<= 2` accents, optional velocity vectors / constraint rods).
- **Factory Presets:**
  - `createNewtonsCradle({ count = 5, radius = 24, length = 220, releaseAngle = 0.55, ... })`
  - `createPendulum({ count = 1 | 2, lengths, masses, angles, ... })` (single or chaotic double pendulum)
  - `createInclinedPlane({ angleDeg = 25, length = 560, bodies, ... })`

---

## 4. `src/sim/agent-sim-2d.js` & `src/primitives/live-histogram.js`

### 4.1 `AgentSim2D extends Node` (`src/sim/agent-sim-2d.js`)

- **Population Cap & Spatial Hash Grid:** `N` validated as integer in `[1, 500]` (throws `RangeError` if `N < 1` or `N > 500`). Uses a deterministic spatial hash grid (`cellSize >= interactionRadius`) rebuilt per baked frame with `Mulberry32` (`createPrng(deriveSeed(seed, ...))`).
- **Arena & Modes (`mode`):**
  - `'epidemic'` (SIR: `0 = susceptible`, `1 = infected`, `2 = recovered`; infection radius + `infectionProb` + `recoveryFrames`)
  - `'brownian'` (2D bounded random walk / diffusion with elastic wall reflection + RMS displacement `value`)
  - `'market'` (buyer/seller or wealth-exchange agents exchanging `value` on spatial encounter; emits `'merge'` / `'epoch'`)
  - `'evolution'` (replicator-type trait fitness competition across discrete strategies `0..K-1`)
- **`SimTrace` Layout:**
  - `channels = ['x', 'y', 'vx', 'vy', 'value']` (`stride = 5`), `entityCount = N`.
  - `metaData: Int32Array` (`metaStride = 1`) storing exact discrete integer `state` per agent per frame.
  - Emits `'converge'`, `'epoch'`, and `'merge'` `SimEvent`s.
- **Required Methods:**
  - `getStateCountsAtFrame(frame)` -> `{ total, counts: number[], ratios: number[], byLabel: Record<string, number> }`
  - `getAgentValuesAtFrame(frame)` -> `Float32Array` of length `N` (reading `'value'` channel)
  - `getEntityWorldPosition(idOrIdx, frame)` -> `{ x, y }` in world space
  - `getLocalBounds()`, `getAuditSubBounds()`

### 4.2 `src/primitives/live-histogram.js` (`LiveHistogram`, `KdePlot`, `StackedAreaSeries`)

All three extend `Node`, set `isTimeDependent = true`, render purely in Canvas2D, normalize labels with `.normalize('NFC')`, and enforce the Obsidian monochrome ramp (`#FFFFFF`, `#F5F5F7`, `#A1A1AA`, `#52525B`, `#27272A`) + at most 2 chromatic accents (`#EAB308`, `#60A5FA`):

- **Declarative Binding:** Each accepts either `source: AgentSim2D` (or any object exposing `getAgentValuesAtFrame` / `getStateCountsAtFrame`) OR a custom frame-indexed callback `dataFn(frame, t)` (with `frame` derived deterministically from `t * (stage?.fps ?? fps)`).
- **`LiveHistogram`:** Fixed-domain `[minVal, maxVal]` binning (`bins` integer in `[2, 128]`) with animated bar heights, crisp `#27272A` gridlines, optional mean/median marker (`#EAB308`), and exact `getLocalBounds()`.
- **`KdePlot`:** Continuous Gaussian Kernel Density Estimate over `samples` points (`>= 16`):
  $$\hat{f}(x) = \frac{1}{n h \sqrt{2\pi}} \sum_{i=1}^{n} \exp\!\left(-\frac{(x - x_i)^2}{2 h^2}\right)$$
  with Silverman's rule-of-thumb bandwidth $h = \max\!\bigl(10^{-4},\; 1.06\,\hat{\sigma}\,n^{-1/5}\bigr)$ (or explicit `bandwidth > 0`), rendered as a smooth stroked curve + subtle translucent fill (`<= 0.25` alpha).
- **`StackedAreaSeries`:** Multi-series cumulative area bands over `[0, durationInFrames - 1]` (consuming `AgentSim2D.getStateCountsAtFrame(f)` up to the current `frame` cursor), with monotonic playhead hairline and clean legend labels.

---

## 5. `src/sim/algo-trace.js` (`AlgoTrace extends Node`)

Pre-bakes discrete algorithmic execution steps into `SimTrace` for deterministic `O(1)` scrubbed visualization and harmonic SFX:

- **Supported Algorithms (`algorithm`):**
  1. **Sorting (`'quicksort' | 'mergesort' | 'heapsort' | 'insertionsort'`):**
     - Input array `values` (length `2..64`, seeded or explicit).
     - Records per-step array permutation in `SimTrace` (`data` stores normalized values/y-positions; `metaData` stores active indices, pivot index, and sorted boundary mask).
     - Emits `'swap'` and `'pivot'` `SimEvent`s with `pitchStep` / `pitchValue` mapped to the moved element's rank so `trace.bindSfx(timeline, { pitchMode: 'pentatonic' })` produces musical ascending/descending sorting arpeggios!
  2. **Grid/Graph Pathfinding (`'bfs' | 'dfs' | 'dijkstra' | 'astar'`):**
     - Deterministic 2D grid (`cols x rows`, walls/weights) or weighted adjacency graph (`nodes`, `edges`, `start`, `goal`).
     - Pre-bakes frontier, visited set, parent pointers, `g/f` costs, and reconstructed shortest path per step into `SimTrace`.
     - Emits `'visit'`, `'pivot'` (frontier expansion), and `'converge'` (goal reached) `SimEvent`s.
  3. **Tree Visualization (`'binary-heap'`):**
     - Array-backed min/max binary heap insert + extract sequence rendered as a balanced tree with node circles, parent-child edges, active swap arc interpolation, and `'swap'` / `'pivot'` events.
- **Methods:** `getStepAtFrame(frame)`, `getEntityWorldPosition(id, frame)`, `getLocalBounds()`, `getAuditSubBounds()`.

---

## 6. `src/sim/neural-net-viz.js` (`NeuralNetViz extends Node`)

Composite pure-JS Multi-Layer Perceptron training visualizer inside a single `Node`:

- **Deterministic Initialization & Training (inside `bake()`):**
  - `layers`: integer array e.g. `[2, 6, 6, 1]` (`>= 2` layers, each `1..16` neurons).
  - `activation`: `'tanh' | 'relu' | 'sigmoid'` (throws `RangeError` on unknown activation).
  - Weight init via `Mulberry32` Gaussian: He init $\sigma = \sqrt{2 / n_{\text{in}}}$ for `'relu'`; Xavier init $\sigma = \sqrt{1 / n_{\text{in}}}$ for `'tanh'`/`'sigmoid'`.
  - Optimizer: SGD with momentum (`learningRate > 0`, `momentum in [0, 1)`).
  - Datasets (`dataset`): `'xor' | 'circle' | 'spiral' | 'linear'` (deterministic `Mulberry32` samples).
- **Pre-Baked `SimTrace`:**
  - Records per-frame/epoch flattened weights/biases + training loss + accuracy into `SimTrace.data`, emitting `'epoch'` and `'converge'` `SimEvent`s.
  - Precomputes or caches quantized 2D decision-boundary probability fields on `_boundaryCache` (skipped by `captureInitialState()`).
- **Composite Obsidian Render:**
  1. Left/Center panel: Decision-boundary heatmap (`<= 0.38` max opacity monochrome + `#60A5FA` / `#EAB308` ramp) + scatter data points.
  2. Top/Right panel: Network topology graph with edge thickness/polarity mapped to live weights.
  3. Bottom-Right panel: Live training loss curve drawn up to current frame (`<= 2` chromatic accents).
- **Methods:** `getLossAtFrame(frame)`, `getAccuracyAtFrame(frame)`, `getEntityWorldPosition(id, frame)`, `getLocalBounds()`, `getAuditSubBounds()`.

---

## 7. Hyper-Render v2 (`HeadlessExperimental.beginFrame` & `--proxy`)

Complementing the simulation core in `W5-M2`:
1. **`HeadlessExperimental.beginFrame` (`src/render/cdp-client.js`, `src/render/headless-renderer.js`):** Deterministic compositor frame stepping with explicit capability probe and graceful fallback to `requestAnimationFrame` when a platform Chromium build omits `HeadlessExperimental`.
2. **`--proxy <scale>` (`src/render/headless-renderer.js`, `bin/fremion.js`):** Scale-preserving CSS/viewport preview capture (`scale in (0, 1]`, e.g. `0.5`, `0.25`) preserving layout geometry (`1920x1080` logical coordinates) while capturing scaled framebuffers `>= 2x` faster.

---

## 8. Integration, Barrel (`W5-M2 Wave 2C`) & `VisualAuditor` Registry

### 8.1 Barrel & Module Count (`src/index.js` & `test/index.barrel.test.js`)

- `src/index.js` re-exports:
  - `./sim/sim-trace.js`
  - `./sim/physics-world-2d.js`
  - `./sim/agent-sim-2d.js`
  - `./sim/algo-trace.js`
  - `./sim/neural-net-viz.js`
  - `./primitives/live-histogram.js`
- `test/index.barrel.test.js` updates:
  - `EXPECTED_MODULE_DIRS = ['core', 'sim', 'primitives', 'audio', 'bridge', 'director', 'qa']`
  - `moduleCount`: `49 -> 55` (`+5` in `src/sim/`, `+1` in `src/primitives/`)
  - `visited.size >= 56` (`src/index.js` + `55` modules), 100% browser-safe (zero static `node:*`, `src/render/*`, `src/studio/*`, unseeded RNG, or banned fallback fonts).

### 8.2 `VisualAuditor` & `headless-renderer.js` Registry Updates

| Registry / Hook | Additions in `W5-M2` |
|---|---|
| `SAFE_MARGIN_ERROR_TYPES` (`visual-auditor.js`) | Add `'PhysicsWorld2D'`, `'AgentSim2D'`, `'AlgoTrace'`, `'NeuralNetViz'`, `'LiveHistogram'`, `'KdePlot'`, `'StackedAreaSeries'` |
| `collectNodeChromaticColors(node)` (`visual-auditor.js`) | Register accent/stroke/series color fields for all 7 simulation & histogram node types |
| `auditVisualMomentum` (`visual-auditor.js`) | Covered via `node.isTimeDependent === true` (plus fallback type whitelist if needed) |
| `buildSceneObjectWrapperSource` (`visual-auditor.js`) | Import `src/sim/{sim-trace,physics-world-2d,agent-sim-2d,algo-trace,neural-net-viz}.js` and `src/primitives/live-histogram.js` |
| `isDynamicNode(node)` (`headless-renderer.js`) | Already returns `true` for `node.isTimeDependent === true`; optionally list simulation class names for defensive parity |

---

## 9. Loud Error Conditions & Explicit Test Plan

### 9.1 Loud Error Conditions (`Law 2`)

- `SimTrace`:
  - `TypeError` on non-object options, non-`Float32Array` `data`, non-`Int32Array` `metaData`, non-Array `events`, non-Timeline `bindSfx` target, non-string/integer channel key.
  - `RangeError` on `fps <= 0` / non-finite, missing/invalid `durationInFrames` or `frameCount`, `frameCount !== durationInFrames`, `entityCount < 0`, `stride < 1`, duplicate/empty channel names, mismatched `data.length` / `metaData.length`, non-finite `sampleAtFrame` / `sampleAtTime` input, unknown channel name, unknown `pitchMode` / `cooldownScope` / Foley preset in `bindSfx()`, `minIntervalSec < 0`, `minVolume > maxVolume`, `maxMagnitude <= minMagnitude`.
- `PhysicsWorld2D`:
  - `RangeError` on `substeps < 4`, non-positive `mass` (for dynamic bodies) or `radius <= 0`, invalid preset config, `addColliderFromNode` on node without `getAnalyticalBounds()`.
- `AgentSim2D` & `live-histogram.js`:
  - `RangeError` on `agentCount < 1 || agentCount > 500`, unknown `mode`, `bins < 2 || bins > 128`, `bandwidth <= 0`, `minVal >= maxVal`.
- `AlgoTrace` & `NeuralNetViz`:
  - `RangeError` on unknown `algorithm` / `dataset` / `activation`, empty/oversized sorting array (`> 64`), disconnected/invalid graph start/goal, `layers.length < 2` or layer width `< 1`.

### 9.2 Explicit Test Plan (`W5-M2`)

1. **Wave 2A (`test/sim.sim-trace.test.js`):**
   - Buffer construction, immutability (`Object.isFrozen`), accessors (`readChannel`, `getChannelIndex`, `getFrameOffset`).
   - `sampleAtFrame` clamping & `out`/`view` modes; `sampleAtTime` linear interpolation, shortest-angle wrapping across `0 / 2π` and `-π / +π` boundaries, discrete channel stepping.
   - `computeHash()` 64-bit FNV-1a determinism across independent runs, `-0/+0` invariance, sensitivity to buffer/event changes, and chaos-seek invariance (`0 -> 50 -> 12 -> 50`).
   - `bindSfx()` event filtering, magnitude-to-volume scaling, harmonic pentatonic/major/linear/magnitude pitch mapping, `minIntervalSec` cooldown deduplication (`type` / `global` / `entity`), `SpatialPan` proxy target & direct `camera` stereo panning (`OfflineMixer` integration).
   - `_trace` + non-enumerable `get trace()` verification with `Node.captureInitialState()` (zero clone bloat) and `isTimeDependent = true`.
   - Exhaustive `TypeError`/`RangeError` validation and Law 1/4/6 browser-safety checks (zero `node:*`, zero unseeded RNG, zero wall-clock timers, zero banned fallback fonts).
2. **Wave 2B (`test/sim.*.test.js`):**
   - `test/sim.physics-world-2d.test.js`: XPBD/impulse energy & momentum sanity, `addColliderFromNode()` invariance between Node and simulated DOM reflow, chaos-seek `computeHash()` equality, `createNewtonsCradle` / `createPendulum` / `createInclinedPlane`, collision SFX spatial panning.
   - `test/sim.agent-sim-histogram.test.js`: `N <= 500` spatial hash SIR/Brownian/Market/Evolution determinism, `LiveHistogram` / `KdePlot` / `StackedAreaSeries` rendering & bounds.
   - `test/sim.algo-trace.test.js`: Quicksort/Mergesort/Heapsort/Insertionsort correctness + pentatonic swap SFX, BFS/DFS/Dijkstra/A\* shortest-path validity, binary-heap invariants.
   - `test/sim.neural-net-viz.test.js`: XOR/Circle/Spiral/Linear loss decrease & convergence, Xavier/He determinism, boundary opacity `<= 0.38`, `getAuditSubBounds()`.
3. **Wave 2C (Full Suite & E2E):**
   - `test/index.barrel.test.js`: passes with `55` modules (`visited.size >= 56`), zero collisions, 100% browser-safe.
   - `test/render.hyper-render-v2.test.js`: `beginFrame` + `--proxy` scale capture (`>= 2x` speedup).
   - `npm test` & `npm run test:e2e`: `100%` pass with zero Chrome/temp leaks.

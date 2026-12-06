# ADR-017: Kinetic Acting & Domain Primitive Craft Elevations (`W5-M3`)

**Status:** Accepted  
**Wave:** Wave 5 — Milestone 3 (`W5-M3`: Kinetic Acting & Domain Primitive Craft Elevations)  
**Parent Research:** [`../WAVE5_DEEP_RESEARCH.md`](../WAVE5_DEEP_RESEARCH.md)  
**Target File(s):**
- **Track 3A (Alan Becker & Rive Character Acting + Cloth + Motion FX):**
  - `src/primitives/stick-character-rig.js` (`STICK_BONE_GROUPS`, `STICK_PROP_SOCKETS`, `poseLayers`, `addPoseLayer`, `setPoseLayer`, `removePoseLayer`, `clearPoseLayers`, `evaluatePose`, `headLookAt`, `attachProp`, `getSocketWorldTransform`, `walkAlongCurve`, `anticipateAndStrike`, `enableSwingSmear`, `getNeckAnchorWorld`, `getShoulderAnchorWorld`)
  - `src/primitives/spring-ribbon.js` (**New:** `SpringRibbon`, `createVerletRibbon`)
  - `src/primitives/motion-fx.js` (`SwingSmear`, `SmearWedge`, `FeatheredHalo`)
- **Track 3B (Science & Math Domain Craft Elevations):**
  - `src/primitives/vector-field-2d.js` (deterministic LIC texture backdrop, advected particle ribbons, `computeLinearEigenmodes` + linear eigenmode/eigenvector overlays)
  - `src/primitives/molecule-2d.js` (2.5D radial depth shading, `resonanceBrackets` + `<->` arrows, `curvedArrows` alias with per-arrow `drawProgress` & `getAuditSubBounds()`)
  - `src/primitives/iso3d.js` (analytic plane/surface `intersections` + `slicePlanes` with depth occlusion, `shadingMode: 'smooth' | 'faceted' | 'wireframe'`, comprehensive singularity/pole NaN guards)
- **Track 3C (`MultiPlaneMedia`, Barrel, `VisualAuditor`, Hyper-Render & Integration Tests):**
  - `src/primitives/multi-plane-media.js` (**New:** `MultiPlaneMedia`)
  - `src/index.js` & `test/index.barrel.test.js` (`55 -> 57` browser-safe modules, `visited.size >= 58`)
  - `src/qa/visual-auditor.js` (`SAFE_MARGIN_ERROR_TYPES`, `TEXT_CONTRAST_TYPES` policy, `collectNodeChromaticColors`, `buildSceneObjectWrapperSource`)
  - `src/render/headless-renderer.js` (`isDynamicNode` parity for `SpringRibbon`, `VectorField2D` ribbons, animated `MultiPlaneMedia` & `SwingSmear`/`FeatheredHalo`)
  - `test/primitives.w5m3-integration.test.js`

**Dependencies:**
- `W5-M1` (`ADR-015`: `Node.isTimeDependent`, `Node.getAnalyticalBounds()`, `Node.captureInitialState()`, `Group.getLocalBounds()`, `RenderGate`, `layout.js`)
- `W5-M2` (`ADR-016`: `SimTrace`, `computeHash()`, `this._trace` + non-enumerable `get trace()` contract)
- `src/core/{prng,palette,easing,node,camera,stage,timeline,composition}.js`
- `src/primitives/{archival-media,vector-path,annotations,axes,text-node}.js`
- `src/audio/foley.js`

---

## 1. Context & Architectural Invariants

`W5-M2` established the pre-baked `SimTrace` snapshot core and Hyper-Render v2 deterministic compositor loop. However, [`docs/WAVE5_DEEP_RESEARCH.md`](../WAVE5_DEEP_RESEARCH.md#L46-L49) identified concrete craft ceilings across Fremion's character acting, motion FX, STEM visualization, and layered documentary media primitives compared to *Alan Becker*, *Rive*, *3Blue1Brown*, and *Veritasium*:

1. `StickCharacterRig` supports only flat single-pose assignment (`this.pose`) without Rive-style weighted bone-masked layer mixing, world gaze aiming (`headLookAt`), bone-tangent `PropSocket` transforms, non-skating arc-length curve walking, or pre-baked secondary Verlet cloth (`SpringRibbon`).
2. `motion-fx.js` offers ghost-copy `smearTrail` (`drawWithSmear`), but lacks crisp geometric swept angular/limb smear wedges (`SwingSmear` / `SmearWedge`) and soft Obsidian-safe radial luminous halos (`FeatheredHalo`).
3. `VectorField2D` renders RK4 streamlines and arrow grids, but lacks Line Integral Convolution (LIC) flow-texture backdrops, time-advected particle ribbons, and $2\times 2$ Jacobian linear eigenmode/eigenvector overlays.
4. `Molecule2D` lacks subtle 2.5D radial depth shading, resonance contributor `[ ... ]` brackets with `<->` arrows, per-arrow `drawProgress` on `curvedArrows`, and `getAuditSubBounds()`.
5. `Iso3D` (`src/primitives/iso3d.js`) supports only single-plane conic slices and flat faceted lighting, lacking multi-plane / analytic surface-plane intersection curves with occlusion, smooth camera-space shading ramps, and airtight pole/colinear/degenerate NaN guards.
6. `ArchivalMedia` renders single flat plates, lacking a camera-linked multi-plane depth parallax cutout stack (`MultiPlaneMedia`) honoring the exact `RenderGate` decode/failure contract.

### Mandatory Cross-Cutting Invariants (R5 `G1`–`G6`)

1. **Snapshot & `SimTrace` Isolation (Law 1 / `G3`):**
   - `Timeline.bake()` calls `Node.captureInitialState()` (`src/core/node.js:241-258`), which clones every enumerable non-`_`-prefixed property via `deepClone()` (skipping class instances like `Node` and skipping `_`-prefixed internal fields).
   - Therefore:
     - All pre-baked frame tables (`SpringRibbon._trace`), offscreen raster buffers (`VectorField2D._licCanvas`, `_licCache`), and attached/tracked `Node` references (`StickCharacterRig._headLookNode`, `_propAttachments`, `MultiPlaneMedia._planeMedias`, `MultiPlaneMedia._planeNodes`) MUST live on `_`-prefixed fields (with non-enumerable prototype getters where exposed publicly, e.g. `get trace()`, `get curvedArrows()`).
     - All animatable plain data (`poseLayers`, `headLookConfig`, `drawProgress`, `electronProgress`, `streamProgress`, `slicePlanes`, etc.) MUST remain plain JSON-safe objects/arrays/numbers so `resetToInitialState()` restores frame `0` cleanly on arbitrary backward seeks.
2. **Zero Runtime `dt` Accumulation (Law 1 / `G1`, `G3`):**
   - `SpringRibbon` pre-bakes Verlet cloth across `[0, durationInFrames - 1]` into `SimTrace` during `bake()` (or constructor/first evaluation when `autoBake !== false`) and reads `O(1)` frame/sub-frame samples in `draw(ctx, t, stage)`.
   - `VectorField2D` particle ribbons and `SwingSmear` derive positions strictly from integer `frame` / `t` + `Mulberry32` (`createPrng(deriveSeed(...))`). Zero `Math.random()`, `Date.now()`, or stateful frame-to-frame accumulators inside `draw()`.
3. **Obsidian Editorial Restraint & Bilingual NFC (Laws 3–5 / `G4`, `G5`):**
   - `#060608` base (`PALETTE.bg`), `<= 2` chromatic accents (`#EAB308`, `#60A5FA`, `#F87171`, `#14B8A6`), `>= 60%` negative space, `>= 4.5:1` text contrast and `>= 3.0:1` diagram contrast, zero banned fallback fonts, and `.normalize('NFC')` on all labels.
4. **100% Browser-Safe Barrel & Backwards Compatibility (Law 2, Law 6 / `G2`, `G6`):**
   - Zero static `node:*`, `src/render/*`, or `src/studio/*` imports anywhere in `src/primitives/*`.
   - Every existing constructor signature and Wave 1–4 test behavior remains 100% intact unless new `W5-M3` options are explicitly enabled.

---

## 2. Track 3A — Alan Becker & Rive Character Acting + Cloth + Motion FX

### 2.1 `src/primitives/stick-character-rig.js` Enhancements

#### 2.1.1 Exported Constants & Pose Key Space
```js
export const STICK_POSE_BONE_KEYS = Object.freeze([
  'torsoTilt', 'headTilt',
  'shoulderL', 'elbowL',
  'shoulderR', 'elbowR',
  'hipL', 'kneeL',
  'hipR', 'kneeR',
]);

export const STICK_BONE_GROUPS = Object.freeze({
  all: STICK_POSE_BONE_KEYS,
  spine: Object.freeze(['torsoTilt', 'headTilt']),
  head: Object.freeze(['headTilt']),
  upperBody: Object.freeze(['torsoTilt', 'headTilt', 'shoulderL', 'elbowL', 'shoulderR', 'elbowR']),
  lowerBody: Object.freeze(['hipL', 'kneeL', 'hipR', 'kneeR']),
  armL: Object.freeze(['shoulderL', 'elbowL']),
  armR: Object.freeze(['shoulderR', 'elbowR']),
  arms: Object.freeze(['shoulderL', 'elbowL', 'shoulderR', 'elbowR']),
  legL: Object.freeze(['hipL', 'kneeL']),
  legR: Object.freeze(['hipR', 'kneeR']),
  legs: Object.freeze(['hipL', 'kneeL', 'hipR', 'kneeR']),
});

export const STICK_PROP_SOCKETS = Object.freeze([
  'pelvis', 'torso', 'neck', 'head',
  'shoulderL', 'elbowL', 'handL',
  'shoulderR', 'elbowR', 'handR',
  'hipL', 'kneeL', 'footL',
  'hipR', 'kneeR', 'footR',
]);
```

#### 2.1.2 Rive-Style Layered `poseLayers` with Per-Bone Weight Masks
- **Constructor & Public Field:** `this.poseLayers = normalizePoseLayers(opts.poseLayers ?? [])` (plain array of plain objects, fully snapshot-safe across `captureInitialState()` / `resetToInitialState()`).
- **Layer Schema:**
  ```js
  {
    id: string,                          // NFC-normalized unique non-empty layer id
    pose: Record<string, number>,        // Preset name in STICK_POSES or partial FK angles
    weight: number,                      // Clamped/validated in [0, 1], default 1
    mode: 'override' | 'additive',       // Default 'override'
    mask: Record<string, number>,        // Normalized per-bone weight map { [boneKey]: [0..1] }
    order: number,                       // Finite sort order (default insertion index)
    enabled: boolean,                    // Default true
  }
  ```
- **Mask Normalization (`normalizeBoneMask(mask)`):**
  - `undefined` / `null` / `'all'` -> every bone in `STICK_POSE_BONE_KEYS` gets `1`.
  - `string` -> must match `STICK_BONE_GROUPS[mask]` (or single key in `STICK_POSE_BONE_KEYS`), else throws `RangeError`. Selected bones get `1`, others `0`.
  - `string[]` -> each item may be a bone key in `STICK_POSE_BONE_KEYS` or a group key in `STICK_BONE_GROUPS` (unknown item throws `RangeError`).
  - Plain object `{ [boneOrGroup]: number }` -> each value must be finite in `[0, 1]` (throws `RangeError` if `< 0`, `> 1`, or non-finite; unknown key throws `RangeError`). Group entries expand cleanly to member bones (if both group and specific bone are specified, specific bone wins).
- **Layer Evaluation (`evaluatePose(basePose = this.pose) -> Record<string, number>`):**
  1. Start with a copy of `basePose` (`normalizePoseInput(basePose, STICK_POSES.idle)`).
  2. Each layer's `pose` MUST be normalized via `normalizePartialPoseInput(layerSpec.pose)` (distinct from `normalizePoseInput(..., STICK_POSES.idle)`!): a preset string expands to `STICK_POSES[name]`, whereas a partial plain object retains **only** the explicitly provided bone keys in `STICK_POSE_BONE_KEYS` so omitted bones are never polluted with `idle` defaults in `'additive'` or `'all'`-mask layers.
  3. Filter `this.poseLayers` where `layer.enabled !== false && layer.weight > 0`, stably sorted by `(layer.order - b.order) || (idxA - idxB)`.
  4. For each layer and each bone key $b \in \text{STICK\_POSE\_BONE\_KEYS}$ present in `layer.pose`:
     $$w_b = \operatorname{clamp}(\text{layer.weight} \cdot \text{layer.mask}[b],\; 0,\; 1)$$
     - If $w_b \le 0$, leave $\theta_b$ unchanged.
     - If `layer.mode === 'override'`: $\theta_b \leftarrow \operatorname{lerp}(\theta_b,\; \theta^{\text{layer}}_b,\; w_b)$.
     - If `layer.mode === 'additive'`: $\theta_b \leftarrow \theta_b + w_b \cdot \theta^{\text{layer}}_b$.
  5. `_solveJoints()` calls `this.evaluatePose(this.pose)` without mutating `this.pose`, preserving clean separation between base pose/walk cycle and additive/masked layers during timeline tweens and backward seeks.
- **Public Methods:**
  - `addPoseLayer(layerSpec) -> this`: validates & appends (or rejects duplicate `id` with `Error`), re-syncs joints.
  - `setPoseLayer(id, patch = {}) -> this`: updates `weight`, `pose`, `mode`, `mask`, `order`, or `enabled` on existing layer (throws `RangeError`/`Error` if `id` not found), re-syncs joints. Supports timeline tweening via `rig.setPoseLayer('wave', { weight: p })` inside `timeline.action()` or direct mutation on `this.poseLayers[i].weight`.
  - `removePoseLayer(id) -> boolean`: removes layer by `id`, re-syncs joints, returns `true` if removed.
  - `clearPoseLayers() -> this`: clears `this.poseLayers = []`, re-syncs joints.

#### 2.1.3 `headLookAt(targetOrPoint, opts = {})`
- **Signature:** `headLookAt(targetOrPoint, opts = {}) -> this`
- **Behavior:**
  - Passing `null` or `false` clears head-look targeting (`this.headLookConfig = null; this._headLookNode = null;`).
  - Passing a `Node` (`typeof targetOrPoint.getWorldBounds === 'function' || typeof targetOrPoint.getWorldPosition === 'function'`) stores `this._headLookNode = targetOrPoint` (underscore-prefixed so `deepClone()` never corrupts it!) and stores plain-object `this.headLookConfig = { hasNodeTarget: true, fallbackPoint, weight, minTilt, maxTilt, space: 'world', offsetX, offsetY }`.
  - Passing `{ x, y }` validates finite numeric coordinates (`RangeError` otherwise) and stores `this.headLookConfig = { hasNodeTarget: false, point: { x, y }, weight, minTilt, maxTilt, space: opts.space ?? 'world', offsetX: 0, offsetY: 0 }`.
  - Options:
    - `weight`: finite in `[0, 1]` (default `1`).
    - `maxTilt`: positive finite radians (default `0.55`, ~`31.5°`); `minTilt`: finite `<= maxTilt` (default `-maxTilt`).
    - `space`: `'world' | 'local'` (default `'world'`).
- **Deterministic Gaze Math inside `_solveJoints()`:**
  1. Compute `spineAngle` and `torso` in rig-local space using the layered pose.
  2. Resolve look target in rig-local space (`worldToRigLocal(this, worldTarget)` when `space === 'world'`). If `this._headLookNode` is attached, compute world center `(wb.x + wb.width * 0.5 + offsetX, wb.y + wb.height * 0.5 + offsetY)` (falling back to `getWorldPosition()` if bounds are `0x0`).
  3. Compute vector $\Delta = (t_x - \text{torso}_x,\; t_y - \text{torso}_y)$. When $\|\Delta\| > 10^{-6}$:
     - Desired head angle $\theta_{\text{aim}} = \operatorname{atan2}(\Delta_y, \Delta_x)$.
     - Signed relative tilt from `spineAngle` wrapped to $(-\pi, \pi]$:
       $$\delta_{\text{raw}} = \operatorname{atan2}\bigl(\sin(\theta_{\text{aim}} - \text{spineAngle}),\; \cos(\theta_{\text{aim}} - \text{spineAngle})\bigr)$$
     - Clamp strictly within `[minTilt, maxTilt]`: $\delta_{\text{clamped}} = \operatorname{clamp}(\delta_{\text{raw}},\; \text{minTilt},\; \text{maxTilt})$.
     - Blend deterministically with layered `headTilt`:
       $$\text{headAngle} = \text{spineAngle} + \operatorname{lerp}\bigl(f \cdot \text{pose.headTilt},\; \delta_{\text{clamped}},\; \text{weight}\bigr)$$
  4. **Proportion Preservation:** `headDist = this.neckLength + this.headRadius` remains constant; `head = torso + headDist * (cos(headAngle), sin(headAngle))`. `headRadius` and `neckLength` are never distorted.

#### 2.1.4 Bone-Rotated `PropSocket` (`attachProp`, `detachProp`, `getSocketWorldTransform`)
- **Bone Segment Definition (`_getSocketLocalTransform(socketOrBone, pts)`):**
  Maps every socket in `STICK_PROP_SOCKETS` to `(originPt, parentPt, defaultAngle)`:
  - `'handL'` -> origin `pts.handL`, parent `pts.elbowL` (`atan2(handL.y - elbowL.y, handL.x - elbowL.x)`)
  - `'handR'` -> origin `pts.handR`, parent `pts.elbowR`
  - `'elbowL'` -> origin `pts.elbowL`, parent `pts.shoulderL`
  - `'elbowR'` -> origin `pts.elbowR`, parent `pts.shoulderR`
  - `'shoulderL'` / `'shoulderR'` -> origin `pts.shoulderL/R`, parent `pts.pelvis` (spine tangent)
  - `'footL'` -> origin `pts.footL`, parent `pts.kneeL`
  - `'footR'` -> origin `pts.footR`, parent `pts.kneeR`
  - `'kneeL'` / `'kneeR'` -> origin `pts.kneeL/R`, parent `pts.hipL/R`
  - `'hipL'` / `'hipR'` -> origin `pts.hipL/R`, parent `pts.pelvis`
  - `'torso'` -> origin `pts.torso`, parent `pts.pelvis`
  - `'neck'` -> origin midpoint of `pts.torso` and neck end `neckEnd`, tangent `pts.head - pts.torso`
  - `'head'` -> origin `pts.head`, tangent `pts.head - pts.torso`
  - `'pelvis'` -> origin `pts.pelvis`, tangent `pts.torso - pts.pelvis`
  - If `Math.hypot(origin.x - parent.x, origin.y - parent.y) < 1e-9`, falls back cleanly to `defaultAngle` (`0` or spine angle, never `NaN`).
  Unknown socket names throw `RangeError`.
- **`getSocketWorldTransform(socketOrBone, frame = null)`:**
  - Validates `socketOrBone ∈ STICK_PROP_SOCKETS`.
  - If `frame !== null && frame !== undefined`, validates finite `frame` (`RangeError`) and evaluates any stage/timeline hook if explicitly attached, or resolves current joint pose deterministically (`this._solveJoints()`).
  - Transforms local `(ox, oy)` and local unit tangent `(cos θ_local, sin θ_local)` via `m = this.getWorldMatrix()`:
    - World position: `transformPoint(m, ox, oy)`
    - World tangent vector: `(tx, ty) = (m[0]*cos + m[2]*sin, m[1]*cos + m[3]*sin)`, normalized safely (fallback `{ x: this.facing, y: 0 }` if singular zero-scale matrix -> zero NaNs!).
    - World rotation: `Math.atan2(ty, tx)`.
    - Returns `{ socket, x, y, rotation, tangentX, tangentY, normalX: -tangentY, normalY: tangentX, scaleX: Math.hypot(m[0], m[1]), scaleY: Math.hypot(m[2], m[3]), facing: this.facing }`.
- **`attachProp(socketOrBone, propNode, opts = {}) -> this` & `detachProp(propNode)`:**
  - Validates `socketOrBone` and `propNode` (`typeof propNode === 'object' && 'x' in propNode && 'y' in propNode`, else `TypeError`).
  - Stores binding in `this._propAttachments` (`Map<propNode, { socket, offsetX, offsetY, rotationOffset, inheritRotation, inheritFacing, space }>`, `_`-prefixed so `captureInitialState()` never wipes attachments).
  - `space`: `'child'` (if `propNode.parent === this`) or `'world'` (default if `propNode` is sibling/on stage; transforms via `invertMatrix(propNode.parent.getWorldMatrix())` when parented elsewhere).
  - `_syncPropAttachments()` runs inside `_syncJointNodes()` and `draw()` before rendering so `propNode.x`, `propNode.y`, `propNode.rotation` (and optional `scaleX` flip when `inheritFacing: true` and `facing === -1`) stay locked to the bone socket at every frame and seek.

#### 2.1.5 `walkAlongCurve(pathOrPoints, progress, opts = {})` (No Foot Skating!)
- **Signature:** `walkAlongCurve(pathOrPoints, progress, opts = {}) -> { x, y, tangentAngle, walkPhase, arcLength, totalLength }`
- **Input Normalization:**
  - Accepts:
    1. `VectorPath` instance (uses `getLength()` / `getPointAtLength(s)` or sampled polyline), OR
    2. Array of `>= 2` finite `{ x, y }` points (throws `RangeError` if `< 2` points or non-finite coordinates), OR
    3. Custom curve object `{ getLength(): number, getPointAtLength(s): { x, y, tangentAngle? } }`.
  - Validates `progress` is finite (`RangeError`), clamped to `[0, 1]` (or unwrapped when `opts.clampProgress === false`).
- **Arc-Length Parameterization & Stride Coupling:**
  - Precomputes cumulative Euclidean arc-length table $[0, s_1, \dots, s_M]$ ($L_{\text{total}} = s_M$). If $L_{\text{total}} < 10^{-6}$, returns stationary rest pose cleanly without `NaN`.
  - At $s = u \cdot L_{\text{total}}$, binary-searches $[s_k, s_{k+1}]$ to compute exact position `(px, py)` and unit tangent `(tx, ty)`, `tangentAngle = Math.atan2(ty, tx)`.
  - **Stride Length & Phase Coupling:**
    - `strideLength = opts.strideLength ?? 2 * (this.thighLength + this.shinLength) * 0.52` (validated `> 0`).
    - `walkPhase = (opts.phaseOffset ?? 0) + s / strideLength`.
    - Calls `this.walkCycle(walkPhase)` so each `strideLength` pixels of world travel advances `walkPhase` by `1.0` full gait cycle—locking ground-contact stride velocity to curve velocity (**zero foot skating**).
    - Applies `this.x = px + (opts.offsetX ?? 0)`, and when `opts.alignFeetToCurve !== false`, computes `pts = this._solveJoints()` and `lowestFootLocalY = Math.max(pts.footL.y, pts.footR.y)` (since Canvas `+y` is downward) to set `this.y = py - lowestFootLocalY * (this.scaleY ?? 1) + (opts.offsetY ?? 0)` (or `py + opts.footContactOffsetY` if explicitly provided) so the stance foot lands directly on the curve instead of dangling below pelvis `(0, 0)`. Also applies optional `facing = opts.autoFacing === false ? this.facing : (Math.abs(tx) > 1e-4 ? (tx >= 0 ? 1 : -1) : this.facing)`, and slope-aware lean (`this.pose.torsoTilt += clamp(-ty * (opts.slopeLean ?? 0.22), -0.35, 0.35)`).
- **Timeline Helper (`walkAlong(timeline, pathOrPoints, opts = {})`):**
  - Schedules `timeline.action((p) => this.walkAlongCurve(pathOrPoints, p, opts), ...)` with deterministic footstep `'tick'` SFX cues spaced at half-stride intervals (`walkPhase = 0.25, 0.75, ...`).

#### 2.1.6 Alan Becker 12-Principles Acting Macros, Swing Smear Hooks & Cloth Anchors
1. **`anticipateAndStrike(timeline, opts = {}) -> Timeline`:**
   - Validates `timeline` (`TypeError`) and `opts.ease` (`resolveEasing()`).
   - Composes 3 deterministic timeline phases around `startAt = opts.at ?? timeline.cursor`:
     - **Phase 1 — Anticipation (`anticipationDuration`, default `0.14s`):** transitions into `opts.anticipationPose ?? 'brace'` with `squashStretch(this, opts.anticipationSquash ?? 0.84, 'bottom', ...)` and subtle `'tick'` SFX.
     - **Phase 2 — Strike (`strikeDuration`, default `0.18s`):** snaps into `opts.strikePose ?? 'point'` (or optional `strikeIkTargets`) with `squashStretch(this, opts.strikeStretch ?? 1.14, 'bottom', ...)`, optional `SwingSmear` wedge activation (`opts.smearNode`), `'whoosh'`/`'impact'` SFX, and optional `hitStop(timeline, opts.hitStopFrames ?? 2)`.
     - **Phase 3 — Overshoot & Follow-Through (`settleDuration`, default `0.24s`):** damped sinusoidal overshoot (`1 + overshootAmp * exp(-6 * u) * sin(2π * 1.2 * u)`) settling into `opts.restPose ?? 'idle'`.
2. **Deterministic Swing Smear Hooks (`enableSwingSmear(opts = {})` / `getLimbArcSample(limbName, t, fps = 60)`):**
   - Computes angular sweep across `[t - windowSec, t]` deterministically by evaluating the rig's pose/timeline or finite-difference delta without any runtime state accumulation; feeds `SwingSmear` / `SmearWedge` directly.
3. **Secondary Cloth Attachment Anchors:**
   - `getNeckAnchorWorld(frame = null) -> { x, y, angle, rotation, facing }` (neck collar origin `(pts.torso + neckEnd) * 0.5` transformed via `this.getWorldMatrix()`, with `angle === rotation`).
   - `getShoulderAnchorWorld(side = 'back', frame = null) -> { x, y, angle, rotation, facing }` (`side ∈ {'L', 'R', 'back', 'front'}`, where `'back'` resolves to `'L'` when `this.facing >= 0` / back-drawn limb or trailing shoulder opposite `this.facing`, returning `angle === rotation`).

---

### 2.2 `src/primitives/spring-ribbon.js` (`SpringRibbon` & `createVerletRibbon`)

100% browser-safe pure-JS ESM extending `Node` (`idPrefix: 'spring_ribbon'`, `this.isTimeDependent = true`), adhering strictly to `ADR-016`'s `_trace` + non-enumerable `get trace()` contract.

#### 2.2.1 Constructor & Option Contract (`new SpringRibbon(opts = {})`)
| Option | Type | Default | Validation / Notes |
|---|---|---|---|
| `segments` | `integer` | `10` | Integer in `[2, 64]` (`RangeError` outside range). Chain has `N = segments + 1` particles. |
| `segmentLength` | `number` | `12` | Positive finite `> 0` (`RangeError`). |
| `durationInFrames` | `integer` | `180` | Integer `>= 1` (`RangeError`). |
| `fps` | `number` | `LAYOUT.fps` (`60`) | Positive finite `> 0` (`RangeError`). |
| `substeps` | `integer` | `4` | Integer `>= 1` (`RangeError`). |
| `stiffness` | `number` | `0.85` | Finite in `(0, 1]` constraint relaxation factor (iterations `constraintIters = 4`). |
| `damping` | `number` | `0.94` | Finite in `(0, 1]` Verlet velocity damping per frame. |
| `gravity` | `{ x, y }` | `{ x: 0, y: 420 }` | Finite components (`px/s^2`). |
| `wind` | `{ x, y } \| (frame, t, idx) => { x, y }` | `{ x: 0, y: 0 }` | Constant force or deterministic frame/node wind function (plus optional `turbulenceAmp` + `turbulenceFreq` via `Mulberry32` / `pseudoNoise`). |
| `drag` | `number` | `0.08` | Non-negative finite air drag opposing anchor velocity. |
| `anchor` | `object \| Function` | `{ x: 0, y: 0 }` | Accepts `{ rig, socket?, offsetX?, offsetY? }`, `{ x, y }`, or `(frame, t) => { x, y, vx?, vy? }`. |
| `startWidth` | `number` | `10` | Non-negative finite base width (`px`). |
| `endWidth` / `taperWidth` | `number` | `2` | Non-negative finite tip width (`px`). Supports optional `widthFn(u)` profile. |
| `color` | `string` | `PALETTE.accentAmber` | Fill color (Obsidian monochrome or single surgical accent). |
| `strokeColor` | `string \| null` | `null` | Optional crisp edge outline color. |
| `strokeWidth` | `number` | `0` | Non-negative finite outline width. |
| `seed` | `uint32` | `1337` | Seed for deterministic micro-turbulence (`createPrng`). |
| `autoBake` | `boolean` | `true` | Automatically bakes on construction (or lazily before first draw) if anchor is static/functional; call `bake()` explicitly after scheduling `StickCharacterRig` timeline motion! |

#### 2.2.2 Deterministic Pre-Baked Verlet Solver & `SimTrace` Layout
- **Trace Layout:** `SimTrace` with `entityCount = N` (`segments + 1`), `channels = ['x', 'y', 'vx', 'vy']` (`stride = 4`), `frameCount = durationInFrames`, `fps`, `seed`. Stored strictly on `this._trace` with prototype getter `get trace() { return this._trace; }`.
- **Snapshot Safety:** `this._anchorRig` / `this._anchorFn` / `this._trace` are all `_`-prefixed so `Node.captureInitialState()` never clones `SimTrace` or `StickCharacterRig` instances; `this.anchorPoint` holds plain fallback coordinates.
- **Per-Frame Verlet Step inside `bake(durationInFrames, opts = {})`:**
  - `bake()` is invoked during `setup()` (or constructor when `autoBake !== false` and no `timeline` is required). Lazy `autoBake` inside `draw()` MUST ONLY run for static/functional anchors and MUST NEVER call `timeline.evaluateFrame()`.
  - If `opts.timeline` is supplied alongside a `StickCharacterRig` anchor, `bake()` temporarily evaluates `opts.timeline.evaluateFrame(f)` for each frame `0 .. durationInFrames - 1` (and restores `timeline.evaluateFrame(0)` in `finally`) to record the exact world anchor `(ax, ay)` at every frame!
  - If `anchor` is `{ rig, socket }`, converts world anchor into `SpringRibbon`'s local coordinate space via `invertMatrix(this.getWorldMatrix())`.
  - Runs `substeps` Verlet integrations (`dtSub = 1 / (fps * substeps)`):
    1. Pin particle `0` strictly to interpolated anchor `(ax, ay)`.
    2. For particles `i = 1 .. N - 1`: Verlet integration with `damping`, `gravity`, `wind(frame, t, i)`, and deterministic `pseudoNoise` flutter.
    3. Repeat `constraintIters` (`4`) distance constraint projections enforcing `|p[i] - p[i-1]| = segmentLength` cleanly (guarding zero distance with deterministic rest-direction unit vector).
  - Writes exact positions/velocities into `SimTrace` so seeking `0 -> 120 -> 30 -> 120` reads O(1) pre-baked coordinates (`bit-identical`!).
- **Readout, Bounds & `VisualAuditor` Integration:**
  - `getPointAtFrame(frame, particleIndex = 0) -> { x, y, vx, vy }` and `getPointsAtFrame(frame) -> Array<{ x, y, vx, vy }>`: validate finite `frame` (`RangeError` on non-finite) and `particleIndex ∈ [0, segments]`, clamping `Math.round(frame)` to `[0, frameCount - 1]` and reading `O(1)` from `this._trace`.
  - `getLocalBounds(frame = null)`: computes tight AABB enclosing the ribbon centerline at `frame ?? this._currentFrame ?? 0` (updating `this._currentFrame` inside `draw()`) padded by `0.5 * max(startWidth, endWidth) + strokeWidth * 0.5`.
  - `getScreenBounds(camera, width, height, t = 0)`: overrides `Node.getScreenBounds` to evaluate `getLocalBounds(Math.round(t * this.fps))` before projecting through `camera` so `VisualAuditor.auditSceneGeometry` inspects frame-accurate moving cloth bounds even without calling `draw()`.
  - `getAuditSubBounds(frame = 0)`: returns world-space bounding boxes for ribbon segments (`{ id: `${this.id}_seg_${i}`, x, y, width, height }`) for `VisualAuditor`.

---

### 2.3 `src/primitives/motion-fx.js` Additions (`SwingSmear`, `SmearWedge`, `FeatheredHalo`)

#### 2.3.1 `SmearWedge` & `SwingSmear` (`extends Node`)
- **`SmearWedge` (`idPrefix: 'smear_wedge'`):**
  - Renders a crisp swept polygonal motion wedge for angular swings or linear translations without blur soup:
    - **Angular mode:** `{ mode: 'arc', center: { x, y }, radiusInner, radiusOuter, startAngle, endAngle, arcSegments = 20 }`
    - **Polygonal / Limb mode:** `{ mode: 'quad' | 'limb', p0Start, p0End, p1Start, p1End }` (sweeps between two bone endpoints from $t - \Delta t$ to $t$).
  - **Styling:** `color = PALETTE.inkPure`, `opacity = 0.55` (`clamp(opacity, 0, 1)`), `subArcs = 3` (weighted nested speed-arcs inside the wedge), `taperTail = true` (gradient fading smoothly from `opacity` at leading edge `endAngle` to `0` at trailing edge `startAngle`).
  - **Bounds:** Exact analytical AABB over all wedge boundary vertices and arc extrema (`getLocalBounds()`).
- **`SwingSmear` (`extends SmearWedge`, `idPrefix: 'swing_smear'`):**
  - Higher-level deterministic smear node optionally bound to a `StickCharacterRig` (`rig`, `limb: 'handL' | 'handR' | 'footL' | 'footR' | 'head'`, `pivotSocket`, `lookbackFrames = 2`, `timeline?`) or an explicit `angleFn(t)` / keyframed `startAngle` + `endAngle` + `drawProgress`.
  - When bound to a `sampleFn` or `rig` + `timeline`, sets `this.isTimeDependent = true` and probes `(t - dt, t)` deterministically via finite difference (zero runtime `dt` accumulation!).

#### 2.3.2 `FeatheredHalo` (`extends Node`)
- **`FeatheredHalo` (`idPrefix: 'feathered_halo'`):**
  - Soft multi-stop radial luminous glow / accent halo adhering strictly to `#060608` Obsidian editorial restraint:
    - `{ radius = 90, innerRadius = 0, feather = 0.75, color = PALETTE.accentAmber, opacity = 0.32, stops = null, pulseAmp = 0, pulseFreq = 0 }`
    - Clamps `opacity` in `[0, 0.55]` (`RangeError` on negative `radius` / `innerRadius >= radius`, `feather` in `[0, 1]`).
    - When `pulseAmp > 0 && pulseFreq > 0`, sets `this.isTimeDependent = true` and modulates radius/opacity smoothly via `Math.sin(2π * pulseFreq * t)` (100% seek-invariant).
  - **Draw:** Renders smooth multi-stop radial gradient (`createRadialGradient(0, 0, rIn, 0, 0, rOut)` falling off quadratically to `rgba(..., 0)` so no hard circle seam appears on `#060608`; graceful concentric-ring fallback on headless Node mock contexts).
  - **Bounds:** `{ x: -outerR, y: -outerR, width: 2 * outerR, height: 2 * outerR }`.

---

## 3. Track 3B — Science & Math Domain Craft Elevations

### 3.1 `src/primitives/vector-field-2d.js` Enhancements

#### 3.1.1 Deterministic Line Integral Convolution (LIC) Texture Backdrop
- **New Options (`VectorField2D` constructor):**
  - `showLic`: `boolean` (default `false`)
  - `licResolution`: `[cols, rows]` (default `[128, 80]`; each `>= 8`, integer, else `RangeError`)
  - `licKernelLength`: integer `>= 3` (default `15`, odd recommended)
  - `licStepSize`: positive finite `number | null` (default `null` -> auto `0.75 * min(dxCell, dyCell)`)
  - `licContrast`: finite in `[0, 1]` (default `0.35`)
  - `licOpacity`: finite in `[0, MAX_BACKDROP_OPACITY]` (`0.45`, default `0.24`)
  - `licSeed`: `uint32` (default `deriveSeed(this.seed, 'vector-field-lic')`)
- **Algorithm (`_ensureLicCache(evalT)`):**
  1. Cache key includes `evalT`, `width`, `height`, `xRange`, `yRange`, `licResolution`, `licKernelLength`, `licStepSize`, `licContrast`, `licOpacity`, `licSeed`, `singularities`. Stored strictly on `_licCache`, `_licCacheKey`, `_licCanvas`, `_licFnRef` (`_`-prefixed!).
  2. Generate deterministic white-noise grid $N[r, c] \in [0, 1]$ using `createPrng(this.licSeed)` (`Mulberry32`).
  3. For each pixel `(c, r)`, trace forward and backward `halfK = Math.floor(licKernelLength / 2)` normalized RK2/Euler steps along `this.sampleVector(x, y, evalT)` (halting cleanly at domain edges, stagnation `mag < minMagnitude`, or singularities—zero `NaN`s!), accumulating bilinearly sampled noise weighted by a symmetric Hann kernel $w_k = 0.5\bigl(1 + \cos(\pi k / (\text{halfK} + 1))\bigr)$.
  4. Contrast-stretch raw intensity around `0.5` by `licContrast` and map strictly onto subtle Obsidian monochrome (`#060608` -> `#27272A` / `#52525B` scaled by `licOpacity`) so foreground arrows, streamlines, and labels retain high legibility.
  5. Render into `this._licCanvas` (`drawImage` in browser, `fillRect` cell fallback in headless Node mock).

#### 3.1.2 Advected Particle Ribbons (Seek-Invariant)
- **New Options:**
  - `showParticleRibbons`: `boolean` (default `false`; when `true`, sets `this.isTimeDependent = true` so Hyper-Render dedup and `auditVisualMomentum()` never treat the field as static)
  - `particleCount`: integer in `[1, 500]` (default `48`, `RangeError` outside range)
  - `ribbonLength`: integer in `[2, 32]` (default `10`, `RangeError` outside range)
  - `particleSpeed`: finite `> 0` (default `1.0`, `RangeError` if `<= 0`)
  - `particleLifetime`: finite `> 0` (default `2.5` seconds, `RangeError` if `<= 0`)
  - `particleColor`: `string` (default `PALETTE.ink`)
  - `particleStrokeWidth`: non-negative finite `number` (default `1.6`)
  - `particleOpacity`: finite in `[0, 1]` (default `0.78`)
  - `particleSeed`: `uint32` (default `deriveSeed(this.seed, 'vector-field-particles')`)
- **Seek-Invariant Advection Math (`_computeParticleRibbons(evalT)`):**
  - Precomputes `particleCount` deterministic spawn coordinates $(x_{i,0}, y_{i,0}) \in [x_{\min}, x_{\max}] \times [y_{\min}, y_{\max}]$ and initial phase offsets $\phi_i \in [0, 1)$ via `createPrng(this.particleSeed)`, plus deterministic RK4 forward trajectory polylines (cached per `evalT` if field is time-varying, or once if field is autonomous).
  - At evaluation time `t`, particle $i$'s normalized lifecycle phase is:
    $$u_i(t) = \left(\phi_i + \frac{t \cdot \text{particleSpeed}}{\text{particleLifetime}}\right) \bmod 1$$
  - Draws the ribbon tail spanning `[max(0, u_i - tailSpan), u_i]` with quadratically rising alpha (`0 -> particleOpacity`) and crisp circular head dot (`1.1 * particleStrokeWidth`). Particles whose RK4 trajectory exits domain bounds or stagnates (`pts.length < 2`) terminate cleanly at the valid sub-arc with smooth boundary fade-out and zero `NaN`s. Seeking `0 -> 120 -> 30 -> 120` evaluates the closed-form modular phase $u_i(t)$ with zero `dt` state!

#### 3.1.3 Linear Eigenmode / Eigenvector Overlays (`computeLinearEigenmodes`)
- **Exported Pure Function:** `export function computeLinearEigenmodes(matrix)`
  - Accepts `[[a, b], [c, d]]` or flat `[a, b, c, d]` (throws `TypeError` on non-array, `RangeError` on non-finite entries).
  - Closed-form $2 \times 2$ analysis:
    $$\tau = a + d, \quad \delta = a d - b c, \quad \Delta = (a - d)^2 + 4bc$$
  - Returns `{ kind: 'real' | 'repeated' | 'complex' | 'zero', trace: τ, determinant: δ, discriminant: Δ, eigenvalues: [...], eigenvectors: [...] }`:
    - **`Δ < -1e-12` (`'complex'`):** returns complex conjugate pair `{ re: τ/2, im: ±sqrt(-Δ)/2 }` and `eigenvectors: []` (no NaNs!).
    - **`|a| + |b| + |c| + |d| < 1e-12` (`'zero'`):** returns `eigenvalues: [0, 0]`, fallback orthonormal basis `[{ x: 1, y: 0, lambda: 0, stability: 'neutral' }, { x: 0, y: 1, lambda: 0, stability: 'neutral' }]`.
    - **`|Δ| <= 1e-12` (`'repeated'`):** $\lambda = \tau / 2$; extracts eigenvector from largest-norm column of $A - \lambda I$ (valid via Cayley-Hamilton $(A-\lambda I)^2 = 0$, or `[1, 0]` if $A = \lambda I$ scalar multiple), zero division-by-zero!
    - **`Δ > 1e-12` (`'real'`):** $\lambda_{1,2} = \frac{\tau \pm \sqrt{\Delta}}{2}$ using numerically stable quadratic root ordering; for each $\lambda_k$, selects the larger-norm nullspace candidate between $(b,\; \lambda_k - a)$ and $(\lambda_k - d,\; c)$ and normalizes safely (with `[1, 0]` fallback if norm $< 10^{-12}$). Labels stability `'unstable'` ($\lambda > 10^{-9}$), `'stable'` ($\lambda < -10^{-9}$), or `'neutral'`.
- **Rendering & Numerical Jacobian Fallback on `VectorField2D`:**
  - Options: `showEigenmodes = Boolean(opts.showEigenmodes ?? (opts.jacobianMatrix != null))`, `jacobianMatrix = null`, `eigenOrigin = [0, 0]`, `eigenPosColor = PALETTE.accentAmber`, `eigenNegColor = PALETTE.accentSlate`, `eigenNeutralColor = PALETTE.inkMuted`, `eigenStrokeWidth = 2.2`, `showEigenLabels = true`.
  - When `showEigenmodes === true` and `jacobianMatrix === null`, `VectorField2D` computes the $2 \times 2$ Jacobian of `this.fn(x, y, evalT)` at `eigenOrigin` via central finite differences (`delta = this.fdEps * Math.max(1e-4, domainSpan)`), degrading safely without `NaN`s if any sample is non-finite.
  - Clips every real eigenvector line passing through `eigenOrigin` cleanly inside `[xMin, xMax] x [yMin, yMax]` via Liang-Barsky domain clipping (`clipExitToDomain`), draws directional stability arrows (outward for $\lambda > 0$, inward for $\lambda < 0$) and optional `.normalize('NFC')` eigenvalue tag ($\lambda_1, \lambda_2$).
- **Deterministic Layer Z-Order in `VectorField2D.draw()`:**
  1. Scalar Field Backdrop (`backdropMode !== 'none'`)
  2. LIC Texture Backdrop (`showLic`)
  3. Eigenmode / Eigenvector Overlays (`showEigenmodes`)
  4. RK4 Streamlines (`showStreamlines`)
  5. Advected Particle Ribbons (`showParticleRibbons`)
  6. Magnitude-Scaled Vector Arrows (`showArrows`)
  7. Domain Border Frame (`showBorder`)

---

### 3.2 `src/primitives/molecule-2d.js` Enhancements

1. **Subtle 2.5D Radial Depth Shading:**
   - Options: `depthShading = false` (boolean), `depthHighlightOpacity = 0.24` (clamped `[0, 0.5]`), `depthHighlightColor = PALETTE.inkPure`, `depthBaseColor = PALETTE.bgElevated`, `depthSphereRadius = null` (defaults to `Math.max(12, this.atomRadius * 0.85)`).
   - When `depthShading === true`, draws subtle matte-obsidian spherical discs at each atom (`x, y`) before atom labels using `createRadialGradient(x - 0.3*r, y - 0.3*r, 0.08*r, x, y, r)` transitioning from subtle `#27272A` / tinted rim highlight to `#101014` -> `#060608` (preserving Obsidian editorial restraint — never glossy candy spheres!). When `this._isLabelVisible(atom)` is false (e.g., skeletal carbon), draws a compact `0.38 * r` node sphere only if `opts.depthShadeSkeletal === true`.
2. **Resonance Contributor Brackets & `<->` Arrows (`resonanceBrackets`):**
   - Option `resonanceBrackets: Array<ResonanceBracketSpec>` (validated `Array.isArray`, else `TypeError`; default `[]`), plus `resonanceBracketColor = PALETTE.inkMuted`, `resonanceArrowColor = PALETTE.inkPure`, `resonanceBracketWidth = 2.0`.
   - Spec schema:
     ```js
     {
       id?: string,
       atomIds?: string[],                 // Atom IDs enclosed by this bracket (at least 1, validated in atomMap)
       bounds?: { x, y, width, height },   // Or explicit local box
       padding?: number,                   // Default 22
       lipLength?: number,                 // Default 12 (square bracket serif tips)
       color?: string,
       arrowTo?: string | number | { x, y }, // Optional target contributor bracket id/index or point for `<->` arrow
       arrowColor?: string,
       label?: string,                     // Normalized via .normalize('NFC')
     }
     ```
   - Renders crisp `[ ... ]` left/right square brackets around each contributor group and double-headed `<->` resonance arrows between contributor pairs (`arrowTo` or consecutive entries when `showResonanceArrows: true`). Included in `getLocalBounds()` and `getAuditSubBounds()`.
3. **Animated Curved Electron-Pushing Arrows (`curvedArrows` + Per-Arrow `drawProgress`):**
   - `curvedArrows`: accepted cleanly alongside `electronArrows` (`const rawArrows = safeOpts.curvedArrows ?? safeOpts.electronArrows ?? []`, throwing `TypeError` if both provided with conflicting non-array types or validating merged/aliased input cleanly), exposed via non-enumerable prototype getter `get curvedArrows() { return this.electronArrows; }` (never duplicated by `captureInitialState()`).
   - Arrow spec additions inside `normalizeArrowSpec`:
     - `drawProgress`: optional per-arrow override in `[0, 1]` (defaults to `null` -> falls back to `this.electronProgress`).
     - `barbs`: optional `1 | 2` alias for `electrons` (`1` = single-barbed fishhook radical arrow, `2` = double-barbed pair arrow), plus `headType: 'fishhook' | 'full'` (defaults to `electrons === 1 ? 'fishhook' : 'full'`).
     - `controlPoint` / `controlPoints`: optional explicit quadratic `{ x, y }` or cubic `[{ x, y }, { x, y }]` Bezier override (falls back to existing `curvature` quadratic-lifted cubic).
   - **Compound Sub-Bounds (`getAuditSubBounds(frame = 0)`):**
     - Returns world-space `{ id, kind, label?, x, y, width, height }` entries for every visible atom symbol/charge, active curved electron-pushing arrow (including arrowhead wings at active `drawProgress`), and resonance bracket/arrow—allowing `VisualAuditor` to catch clipped labels or offscreen mechanism arrows on large molecules.

---

### 3.3 `src/primitives/iso3d.js` Enhancements

*(Note: Actual repository file is `src/primitives/iso3d.js`, preserving all existing `CONIC_PRESETS`, `computeTorque`, and `Iso3D` exports.)*

1. **Smooth Camera-Space Shading Ramps (`shadingMode`):**
   - Add `VALID_SHADING_MODES = new Set(['faceted', 'smooth', 'wireframe'])`.
   - Option `shadingMode = 'faceted'` (throws `RangeError` if unknown; default `'faceted'` preserves 100% bit-identical legacy output).
   - Option `specularIntensity = 0.14` (clamped `[0, 0.25]` for Obsidian matte slate-silver restraint — zero plastic glare).
   - **`'wireframe'`:** renders crisp face outlines only (`this.stroke` / `this.rimColor` modulated by `ndotl`) with zero solid fill.
   - **`'smooth'`:** computes per-vertex smooth normals by averaging adjacent face normals (or exact analytic normals on `'cone'`, `'cylinder'`, `'doublecone'`, `'sphere'`), maps camera-space view cosine `ndotv` and light cosine `ndotl` (`light = normalizeVec3(-0.5, 0.7, 0.6)`) onto a subtle Obsidian monochrome ramp (`rgb(10,10,14)` .. `rgb(44,44,54)` + constrained Blinn-Phong rim highlight `<= specularIntensity`) and shades faces smoothly via linear edge-to-edge `createLinearGradient` aligned along projected normal direction (with deterministic solid cosine fallback on mock contexts lacking `createLinearGradient`).
   - Also adds optional `'sphere'` mesh builder (`buildSphereMesh(w, h, d, segments)`) for spherical/ellipsoidal surface-plane intersections.
2. **Analytic Plane/Surface Intersection Curves & Multi-Plane Cuts (`slicePlanes`, `intersections`):**
   - **`slicePlanes`:** array of cutting plane specs (`{ id?, sliceY?, sliceTilt?, sliceAzimuth?, sliceNormal?, sliceColor?, color?, sliceFill?, fill?, sliceCurveColor?, curveColor?, sliceCurveWidth?, curveWidth?, showSlicePlane?, showPlane?, samples? }`) supporting multiple simultaneous cross-sections on cones, double-cones, cylinders, boxes, prisms, and spheres.
   - **`intersections`:** array of analytic intersection specs (`{ id?, kind: 'plane-sphere' | 'plane-cylinder' | 'plane-cone' | 'plane-box' | 'custom', plane?: { normal, d }, samples?: 96, sampleFn?: (u) => {x,y,z}, closed?: boolean, color?, hiddenColor?, hiddenOpacity?: 0.28, hiddenDash?: [4, 4], strokeWidth?, depthOcclude?: true }`).
   - **Depth Occlusion (`_isPointOccludedByMesh(pt3d, rotatedVerts, mesh)`):**
     - Evaluates each intersection curve segment midpoint in rotated camera space (`rz`) against front-facing triangles/analytic surface depth at `(rx, ry)` (2D point-in-projected-polygon + barycentric `z` test).
     - Front segments draw solid (`ix.color`, `ix.strokeWidth`); occluded rear segments draw with `hiddenDash` and `hiddenOpacity` (`0.28`) when `depthOcclude !== false`.
   - Public method `getIntersections()` returns computed 3D/projected intersection branches cleanly for inspection & bounds (`getLocalBounds()` expands over all `slicePlanes` and `intersections`).
3. **Comprehensive Singularity / Pole NaN Guards:**
   - Guard all projections (`project(x, y, z)`): when `this.perspective > 0` and `this.perspective - rz < 1e-3`, clamp denominator strictly to `Math.max(1e-3, this.perspective - rz)`.
   - Guard all normalizations (`normalizeVec3(x, y, z)`): if `!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)` or `len < 1e-12`, return deterministic fallback `{ x: 0, y: 1, z: 0 }`.
   - Guard colinear up/reference vectors in `_getCuttingPlaneBasis()`, `buildSpinArcPoints3D()`, and `slicePlanes`: select orthogonal reference axis whenever `|dot| >= 0.9`, and verify post-cross-product length `>= 1e-12` before normalizing.
   - Guard conic denominators (`Math.abs(denom) < 1e-12`), `r = 0` (`width === 0 || height === 0 || depth === 0`), zero-area degenerate faces (`nLen < 1e-12`), and non-finite `yaw`/`pitch`/`roll` (`pitch = ±Math.PI / 2` gimbal lock safe). Every coordinate emitted by `project()`, `getConicSection()`, `getIntersections()`, `getLocalBounds()`, and `draw()` is guaranteed `Number.isFinite(...) === true`.

---

## 4. Track 3C — `MultiPlaneMedia`, Barrel, `VisualAuditor` & Integration Tests

### 4.1 `src/primitives/multi-plane-media.js` (`MultiPlaneMedia extends Node`)

100% browser-safe parallax cutout & documentary plane stack implementing the exact `ArchivalMedia` `RenderGate` media loading contract.

#### 4.1.1 Constructor & Plane Schema (`new MultiPlaneMedia(opts = {})`)
- Top-level options:
  - `width`: finite `> 0` (default `1280`, `RangeError` if `<= 0`)
  - `height`: finite `> 0` (default `720`, `RangeError` if `<= 0`)
  - `planes`: required/optional array of `PlaneSpec` (`TypeError` if provided and not an Array)
  - `strictOffline`: `boolean` (default `false`) — forwards to child `ArchivalMedia` instances; rejects remote `http://`/`https://`/`//` URLs loudly
  - `strictAsset`: `boolean` (default `false`) — forwards to child `ArchivalMedia` instances; verifies local Node filesystem readability via `process.getBuiltinModule('node:fs/promises')` and fails `RenderGate` loudly if missing
  - `renderGate`: `RenderGate | null` (default `null`) — registers every media plane automatically
  - `parallaxStrength`: finite `number` (default `1.0`) — global multiplier on per-plane depth parallax offset
  - `clipToBounds`: `boolean` (default `true`)
  - `showBorder`: `boolean` (default `false`), `borderColor`: `PALETTE.inkFaint`, `borderWidth`: `1`
- **`PlaneSpec` Schema:**
  ```js
  {
    id?: string,                   // Unique plane id (NFC normalized)
    src?: string,                  // Local image/SVG/data URL (loaded via ArchivalMedia + RenderGate)
    node?: Node,                   // Optional arbitrary Fremion Node plane (VectorPath, TextNode, Group, etc.)
    depth?: number,                // Finite z-depth (default 0; > 0 background/far, < 0 foreground/near)
    parallaxFactor?: number,       // Explicit camera parallax factor (default clamp(1 - depth * 0.25, 0.1, 2.0))
    x?: number,                    // Plane center x inside MultiPlaneMedia local space (default 0)
    y?: number,                    // Plane center y (default 0)
    width?: number,                // Explicit plane width (or natural probed width)
    height?: number,               // Explicit plane height (or natural probed height)
    opacity?: number,              // Clamped [0, 1] (default 1)
    blurPx?: number,               // Finite >= 0, clamped [0, 32] (default 0)
    mask?: {                       // Optional local clip mask on the plane
      type: 'rect' | 'circle' | 'ellipse',
      x?: number, y?: number, width?: number, height?: number, radius?: number, rx?: number, ry?: number,
    } | null,
    grayscale?: boolean,           // Forwarded to ArchivalMedia (default true)
    vignette?: boolean,            // Forwarded to ArchivalMedia (default false per cutout plane)
    kenBurns?: boolean,            // Forwarded to ArchivalMedia (default false)
    borderColor?: string,
    borderWidth?: number,
    visible?: boolean,             // Default true
  }
  ```
  - **Validation:** Every plane MUST specify valid `src`, `node`, or explicit positive dimensions (`RangeError`/`TypeError` on invalid `depth`, `opacity`, `blurPx < 0`, or unknown `mask.type`).
- **`RenderGate` & `Node.captureInitialState()` Parity (`whenReady()`, `registerWithRenderGate(renderGate)`, `_planeNodes`):**
  - `_planeMedias` holds internal `ArchivalMedia` instances for every `src` plane (`_`-prefixed!).
  - `_planeNodes` holds internal `Map<string, Node>` references for every `node` plane (`_`-prefixed!), while `this.planes` stores only plain JSON-safe metadata (`{ id, src?, hasNode, depth, ... }`) so `Node.captureInitialState()` / `deepClone()` (`src/core/node.js:114-115`) never drops `Node` plane references across backward seeks. Expose `getPlaneNode(idOrIndex)` for inspection, and forward `captureInitialState()`/`resetToInitialState()` onto `_planeNodes` entries not already attached to `stage`.
  - `whenReady()` returns `Promise.all(this._planeMedias.map((m) => m.whenReady())).then(() => this)`.
  - `registerWithRenderGate(renderGate)`: allocates a deterministic `RenderGate` handle (`multi_plane_${this.id}`), awaits `whenReady()`, and calls `renderGate.continueRender(handle)` on success or `renderGate.cancelRender(err)` on the first missing/corrupt plane asset (failing loudly before frame `0`!).
- **Camera-Linked Depth Parallax (`_computePlaneParallaxOffset(plane, stage)`):**
  - Uses `stage?.camera` (and `this._stage?.camera` during `getAuditSubBounds(frame)`): computes relative displacement `(1 - plane.parallaxFactor) * parallaxStrength * (camera.x, camera.y)` (inversely scaled by camera zoom when non-zero) so moving `camera` separates planes deterministically by depth while `MultiPlaneMedia` stays anchored in world space!
- **Time-Dependence Flag (`this.isTimeDependent`):**
  - `true` ONLY when at least one plane has `kenBurns === true` or an explicit time-animated depth/motion callback (`animateDepth` / `driftAmp > 0`); `false` for static cutout stacks so Hyper-Render static-frame dedup works at full speed.
- **Methods & Bounds:**
  - `alignPlanesToSafeArea(opts = {})`: clamps/repositions planes cleanly inside safe bounds (`safeX`, `safeY`, `rulerHeight`).
  - `getLocalBounds()`: returns `{ x: -width/2, y: -height/2, width, height }` when `clipToBounds: true`, or exact union of all visible plane boxes otherwise.
  - `getAuditSubBounds(frame = 0)`: returns world-space `{ id, kind: 'media-plane', depth, x, y, width, height }` for every visible plane so `VisualAuditor` verifies per-plane clipping & safe margins.

---

### 4.2 Barrel (`src/index.js`, `test/index.barrel.test.js`), `VisualAuditor` & `headless-renderer.js`

#### 4.2.1 `src/index.js` & `test/index.barrel.test.js` (`55 -> 57` Modules)
- Add browser-safe re-exports to `src/index.js`:
  ```js
  export * from './primitives/spring-ribbon.js';
  export * from './primitives/multi-plane-media.js';
  ```
- Update `test/index.barrel.test.js`:
  - `moduleCount`: `55 -> 57` (`+2` in `src/primitives/`).
  - `visited.size >= 58` (`src/index.js` + `57` modules).
  - Verify all new exported symbols (`STICK_POSE_BONE_KEYS`, `STICK_BONE_GROUPS`, `STICK_PROP_SOCKETS`, `SpringRibbon`, `createVerletRibbon`, `SwingSmear`, `SmearWedge`, `FeatheredHalo`, `computeLinearEigenmodes`, `MultiPlaneMedia`) are present, collision-free, and 100% browser-safe (zero static `node:*`, `src/render/*`, `src/studio/*`, `Math.random()`, or banned fallback fonts).

#### 4.2.2 `src/qa/visual-auditor.js` Registrations
| Registry / Hook | Exact `W5-M3` Specification |
|---|---|
| `SAFE_MARGIN_ERROR_TYPES` | Add `'SpringRibbon'`, `'MultiPlaneMedia'` (existing `Axes`/`TextNode`/`MathExpr`/etc. preserved; `SwingSmear`/`SmearWedge`/`FeatheredHalo` remain non-error kinetic FX types). |
| `TEXT_CONTRAST_TYPES` | Unchanged (`SpringRibbon`, `SwingSmear`, `SmearWedge`, `FeatheredHalo`, `MultiPlaneMedia` are non-text diagram/FX/media nodes subject to `>= 3.0:1`; embedded labels on `Molecule2D`, `VectorField2D`, `Iso3D` enforce `>= 4.5:1` monochrome ink tokens while preserving `3.0:1` tolerance on translucent LIC/orbital/2.5D shading). |
| `collectNodeChromaticColors(node)` | • `'StickCharacterRig'`: include `node.smearColor` (when swing smear active) alongside `stroke` / `accentColor`.<br>• `'SpringRibbon'`: register `node.color`, `node.strokeColor`.<br>• `'SwingSmear'` / `'SmearWedge'`: register `node.color`, `node.strokeColor`.<br>• `'FeatheredHalo'`: register `node.color`.<br>• `'VectorField2D'`: also register `node.particleColor` (`showParticleRibbons`), `node.eigenPosColor` & `node.eigenNegColor` & `node.eigenNeutralColor` (`showEigenmodes`).<br>• `'Molecule2D'`: also register `node.depthHighlightColor` & `node.depthBaseColor` (`depthShading`), `node.resonanceBracketColor` / `node.resonanceArrowColor` (`resonanceBrackets.length > 0`), per-bracket `color`/`arrowColor`, and `node.curvedArrows` alongside `node.electronArrows`.<br>• `'Iso3D'`: also register `node.slicePlanes` (`sliceColor`, `color`, `sliceFill`, `fill`, `sliceCurveColor`, `curveColor`) and `node.intersections` (`color`, `hiddenColor`).<br>• `'MultiPlaneMedia'`: register `node.borderColor` (if `borderWidth > 0`), each plane's `borderColor`, and recursively collect colors from any `node._planeNodes` entries. |
| `buildSceneObjectWrapperSource` | Add missing imports `/src/primitives/spring-ribbon.js`, `/src/primitives/multi-plane-media.js`, `/src/primitives/stick-character-rig.js`, `/src/primitives/vector-field-2d.js`, `/src/primitives/molecule-2d.js`; destructure `MotionFxMod` (`SwingSmear`, `SmearWedge`, `FeatheredHalo`), `SpringRibbonMod` (`SpringRibbon`, `createVerletRibbon`), `MultiPlaneMediaMod` (`MultiPlaneMedia`), `StickCharacterRigMod` (`StickCharacterRig`, `STICK_POSE_BONE_KEYS`, `STICK_BONE_GROUPS`, `STICK_PROP_SOCKETS`, `STICK_POSES`, `solveTwoBoneIK`), `VectorField2DMod` (`VectorField2D`, `integrateStreamlineRK4`, `sampleScalarOperator`, `computeLinearEigenmodes`), and `Molecule2DMod` (`Molecule2D`, `BOND_TYPES`, `ORBITAL_TYPES`, `createReactionCoordinatePlot`, `syncStoichiometry`). |
| `auditSceneGeometry` | Automatically inspects `getAuditSubBounds(frame)` on `SpringRibbon`, `Molecule2D`, and `MultiPlaneMedia`. |

#### 4.2.3 `src/render/headless-renderer.js` (`isDynamicNode`)
- `SpringRibbon` sets `this.isTimeDependent = true` in constructor (plus optional explicit class check in `isDynamicNode`).
- `VectorField2D` with `showParticleRibbons === true` sets `this.isTimeDependent = true` (plus `node.showParticleRibbons === true` check in `isDynamicNode`).
- `MultiPlaneMedia` sets `this.isTimeDependent = true` when any plane has `kenBurns` or animated depth/parallax, and `false` when static.
- `SwingSmear` / `FeatheredHalo` set `this.isTimeDependent = true` when driven by `sampleFn` or `pulseFreq > 0`, and `false` otherwise.

---

## 5. Loud Error Conditions (`Law 2`)

Every new constructor option, method, and helper MUST throw explicitly on invalid inputs—zero silent fallbacks or swallowed errors:

1. **`StickCharacterRig` (`src/primitives/stick-character-rig.js`):**
   - `TypeError`: non-object `layerSpec` in `addPoseLayer`/`setPoseLayer`, non-Node/non-point `targetOrPoint` in `headLookAt`, invalid `propNode` in `attachProp`, invalid `timeline` in `anticipateAndStrike`/`walkAlong`.
   - `RangeError`: unknown bone/group name or mask weight outside `[0, 1]` in `poseLayers`, unknown `mode` (not `'override' | 'additive'`), non-finite `weight` or outside `[0, 1]`, non-finite `maxTilt <= 0` or `minTilt > maxTilt` in `headLookAt`, unknown `socketOrBone` in `attachProp`/`getSocketWorldTransform`, `< 2` points or non-finite coordinates or `strideLength <= 0` in `walkAlongCurve`, non-finite `progress` in `walkAlongCurve`.
   - `Error`: duplicate `poseLayer` `id` in `addPoseLayer` or missing layer `id` in `setPoseLayer`.
2. **`SpringRibbon` (`src/primitives/spring-ribbon.js`):**
   - `TypeError`: non-object constructor opts, invalid `anchor` type, non-`Timeline` `opts.timeline` in `bake()`.
   - `RangeError`: `segments < 2 || segments > 64` or non-integer, `segmentLength <= 0`, `durationInFrames < 1`, `fps <= 0`, `substeps < 1`, `stiffness <= 0 || stiffness > 1`, `damping <= 0 || damping > 1`, `drag < 0`, `startWidth < 0`, `endWidth < 0`, non-finite `gravity` / `wind` / `frame` in `getPointAtFrame()`.
3. **`SwingSmear`, `SmearWedge`, `FeatheredHalo` (`src/primitives/motion-fx.js`):**
   - `TypeError`: non-object opts, invalid `mode`.
   - `RangeError`: unknown `SmearWedge` `mode`, `radiusOuter < radiusInner`, `radiusInner < 0`, non-finite angles/vertices, `FeatheredHalo` `radius <= 0`, `innerRadius < 0 || innerRadius >= radius`, `feather < 0 || feather > 1`, `opacity < 0 || opacity > 1`.
4. **`VectorField2D` (`src/primitives/vector-field-2d.js`):**
   - `TypeError`: non-array `jacobianMatrix` in `computeLinearEigenmodes()` or constructor.
   - `RangeError`: `licResolution` not `[cols >= 8, rows >= 8]`, `licKernelLength < 3`, `licStepSize <= 0`, `licContrast < 0 || licContrast > 1`, `licOpacity < 0 || licOpacity > 0.45`, `particleCount < 1 || particleCount > 500`, `ribbonLength < 2 || ribbonLength > 32`, `particleSpeed <= 0`, `particleLifetime <= 0`, non-finite `jacobianMatrix` entries or `eigenOrigin`.
5. **`Molecule2D` (`src/primitives/molecule-2d.js`):**
   - `TypeError`: non-array `resonanceBrackets` or `curvedArrows`, non-object bracket spec.
   - `RangeError`: unknown `atomIds` inside `resonanceBrackets`, missing both `atomIds` and `bounds`, `barbs` not `1 | 2`, unknown `headType`, per-arrow `drawProgress` non-finite.
6. **`Iso3D` (`src/primitives/iso3d.js`):**
   - `TypeError`: non-array `slicePlanes` or `intersections`, non-function `custom` `sampleFn`.
   - `RangeError`: unknown `shadingMode` (not `'faceted' | 'smooth' | 'wireframe'`), unknown intersection `kind`, zero-length plane `normal` in `slicePlanes`/`intersections`, `samples < 8`, non-finite `specularIntensity`.
7. **`MultiPlaneMedia` (`src/primitives/multi-plane-media.js`):**
   - `TypeError`: non-array `planes`, plane entry not an object or missing `src`/`node`/explicit dimensions.
   - `RangeError`: `width <= 0`, `height <= 0`, non-finite `depth`, `parallaxFactor`, `opacity < 0 || opacity > 1`, `blurPx < 0`, unknown `mask.type`.
   - `Error`: remote `http://`/`https://`/`//` URL when `strictOffline === true`; missing or corrupt local image asset canceling `RenderGate` and rejecting `whenReady()`.

---

## 6. Explicit Verification & Test Plan (`W5-M3`)

1. **Unit & Contract Tests (`test/`):**
   - **`test/primitives.stick-character-rig.test.js` (extend) & `test/primitives.spring-ribbon.test.js` (new):**
     - `poseLayers` override + additive blending with bone-group & per-bone masks, `captureInitialState()` / `resetToInitialState()` seek invariance.
     - `headLookAt(Node | {x,y})` clamped tilt bounds, zero head-proportion distortion, world-space tracking.
     - `attachProp` / `getSocketWorldTransform` world rotation & position across limb swings.
     - `walkAlongCurve` arc-length stride coupling (`walkPhase = s / strideLength`, zero foot skating on curved paths).
     - `anticipateAndStrike` 3-phase timing + SFX + `hitStop`, `SpringRibbon` pre-baked Verlet `SimTrace` seek invariance (`computeHash()` equality across `0 -> 150 -> 45 -> 150`), and `SwingSmear` / `SmearWedge` / `FeatheredHalo` bounds & draw calls.
   - **`test/primitives.vector-field-2d.test.js` (extend):**
     - Deterministic LIC texture pixel parity from identical `licSeed` and divergence on changed seed; monochrome `#060608` contrast restraint.
     - Advected particle ribbons (`isTimeDependent = true`, seek-invariant phase `u_i(t)`).
     - `computeLinearEigenmodes`: saddle, source, sink, center/complex (`Δ < 0`), repeated defective shear (`[[2, 1], [0, 2]]`), scalar multiple (`[[3, 0], [0, 3]]`), and zero matrix (`[[0, 0], [0, 0]]`)—asserting **zero `NaN`s** and Liang-Barsky domain clamping.
   - **`test/primitives.molecule-2d.test.js` (extend):**
     - 2.5D radial depth shading (gradient & Node mock fallback), resonance brackets + `<->` arrows, `curvedArrows` per-arrow `drawProgress` `[0..1]`, single-barbed fishhook vs double-barbed full heads, and `getAuditSubBounds()` world coordinates.
   - **`test/primitives.iso3d.test.js` (extend):**
     - Smooth camera-space shading vs faceted vs wireframe, multi-plane `slicePlanes`, analytic `intersections` with front/back occlusion dashing, and singularity stress suite (`width = height = depth = 0`, `pitch = ±Math.PI / 2`, zero-length normal, colinear up vector, degenerate zero-area face, `perspective === rz`) asserting **zero `NaN`/`Infinity` coordinates**.
   - **`test/primitives.multi-plane-media.test.js` (new):**
     - Camera-linked depth parallax separation, `mask` clipping, `alignPlanesToSafeArea()`, `isTimeDependent` false when static / true when animated, `RenderGate` success on bundled `assets/archival/*` and **loud `RenderGate.cancelRender()` failure** on missing asset when `strictAsset: true`, plus `strictOffline` URL rejection.
   - **`test/index.barrel.test.js`:**
     - Passes with **`57`** browser-safe modules (`visited.size >= 58`), zero symbol collisions, zero static `node:*`/`render`/`studio`/`Math.random`/banned fallback fonts.

2. **Headless Chrome CDP Integration Test (`test/primitives.w5m3-integration.test.js`):**
   - Constructs a multi-track W5-M3 showcase scene combining:
     - `MultiPlaneMedia` archival depth-parallax backdrop (`assets/archival/portrait-scholar-01.png` + cutout node, verified via `RenderGate`),
     - `StickCharacterRig` walking along a curve (`walkAlongCurve`) with `poseLayers` (`idle` + additive breathing + masked upper-body `point`), `headLookAt` aiming at a `Molecule2D` / `VectorField2D`, bone-rotated `PropSocket` prop, `SwingSmear` wedge, `FeatheredHalo`, and attached `SpringRibbon` scarf pre-baked via `SimTrace`,
     - `VectorField2D` with `showLic: true`, `showParticleRibbons: true`, and `showEigenmodes: true`,
     - `Molecule2D` with `depthShading: true`, `resonanceBrackets`, and animated `curvedArrows`,
     - `Iso3D` with `shadingMode: 'smooth'`, `slicePlanes`, and analytic `intersections`.
   - **Mandatory CDP Assertions (following `test/sim.w5m2-integration.test.js`):**
     1. **Chaos-Seek Pixel-Hash Invariance:** Launch Headless Chrome CDP (`launchCdpBrowser` + `startRenderHarnessServer`), evaluate & capture RGBA/PNG SHA-256 hashes in order **`0 -> 120 -> 30 -> 120`**, and assert `hash(frame120_first) === hash(frame120_afterBackwardSeek)` bit-identically!
     2. **Singularity Zero-NaN Audit:** Evaluate extreme/degenerate parameters on `Iso3D`, `VectorField2D`, `StickCharacterRig` IK/poseLayers, `SpringRibbon`, and `MultiPlaneMedia` in both Node and Chrome, asserting `0` `NaN`/`Infinity` values in geometry/bounds/pixels.
     3. **`VisualAuditor` Clean Pass:** Run `auditSceneGeometry()` and `runVisualAudit()` over the showcase scene and assert `passed: true` (`0` clipping/safe-margin/overlap/accent-budget/contrast errors, `0` Chrome/temp leaks), plus synthetic negative checks verifying `VisualAuditor` catches clipped `MultiPlaneMedia` planes / `Molecule2D` sub-bounds / `> 2` chromatic accents across new fields.
   - **Full Regression Gate:** `node --check`, `npm test` (`100%` pass), and `npm run test:e2e` (`100%` pass).

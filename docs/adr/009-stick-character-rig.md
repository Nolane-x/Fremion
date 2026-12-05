# ADR-009: `StickCharacterRig` — Minimal 2D FK/IK Joint Rig & Prop Interaction

**Status:** Accepted  
**Wave:** Wave 3 (Multi-Domain Thin Composition — Storytelling)  
**Target File(s):** `src/primitives/stick-character-rig.js`  
**Dependencies:**
- Wave 1 Core & Primitives: `src/core/node.js` (`Node`), `src/core/palette.js` (`PALETTE`), `src/core/easing.js` (`clamp`, `lerp`, `resolveEasing`), `src/primitives/motion-fx.js` (`squashStretch`, `arcMove`, `followThrough`, `hitStop`), `src/primitives/vector-path.js` (`VectorPath`)
- Audio & Cross-Cutting: `src/audio/foley.js` (`FOLEY_PRESETS`), `src/index.js`, `test/index.barrel.test.js`, `src/qa/visual-auditor.js`, `src/bridge/excalidraw-codec.js`

---

## 1. Context & Problem Statement

Alan Becker-style educational storytelling (*Animation vs. Math / Physics*) pairs minimalist 2D stick-figure actors with mathematical equations (`MathExpr`) and coordinate plots (`Axes`) so the character can walk, anticipate, jump along parabolic arcs, push equations across the obsidian void, or climb coordinate axes. Per R3.4 and R5 Gate `G6`, `StickCharacterRig` MUST be built purely from `Node` parent-child joints + `motion-fx` (`arcMove`, `squashStretch`, `followThrough`, `hitStop`) + clamped analytical 2-bone law-of-cosines IK—**strictly forbidding 3D rigs, skeletal mesh skinning, or physics engine dependencies**.

---

## 2. Comparative Architectural Analysis (Remotion vs. Manim vs. Alan Becker vs. Fremion)

| Dimension | Remotion | Manim | Alan Becker Animation | **Fremion `StickCharacterRig` Decision** |
|---|---|---|---|---|
| **Character Rig** | React SVG `<g>` hierarchy without built-in IK solver or motion FX. | Static `PiCreature` SVGs swapped frame-by-frame or ad-hoc `VGroup` lines. | Minimalist 2D stick-figure joints, clear line of action, anticipation, parabolic arcs, squash/stretch, follow-through. | **ADOPT** Hierarchical `Node` parent-child joints (`pelvis -> torso -> head/arms`, `pelvis -> legs`) + `motion-fx` + clamped analytical 2-bone IK; **REJECT** 3D/mesh rigging (`G2`, `G6`). |
| **Seek Determinism** | `interpolate()` / `spring()`. | Stateful `dt` animations. | Keyframe pose-to-pose on 24/60fps grid. | **ADOPT** Plain-object `pose` + `ikTargets` snapshotted by `Node.captureInitialState()` + deterministic `walkCycle(phase)` (`G3`). |

**Rationale:** Representing joints as real `Node` children inside `StickCharacterRig` while keeping `pose` (FK angles) and `ikTargets` as snapshotted plain objects gives 100% `Timeline.bake()` seek determinism, effortless `squashStretch` pivot scaling, and clean world-space interaction with `MathExpr` and `Axes`.

---

## 3. Exact API & Option Contracts

### 3.1 Module Exports (`src/primitives/stick-character-rig.js`)
```js
export const STICK_POSES = Object.freeze({
  idle:   { ... },
  push:   { ... },
  climb:  { ... },
  jump:   { ... },
  brace:  { ... },
  point:  { ... },
});

export class StickCharacterRig extends Node { ... }
export function solveTwoBoneIK(root, target, l1, l2, bendDir = 1, eps = 1e-4) { ... }
```

### 3.2 `new StickCharacterRig(opts = {})` Constructor Contract
Inherits all standard `Node` options (`idPrefix: 'stick_rig'`).

| Option | Type | Default | Description |
|---|---|---|---|
| `height` | `number` | `180` | Nominal standing height (px, `> 0`). |
| `headRadius` | `number` | `18` | Circle head radius (px, `> 0`). |
| `neckLength` | `number` | `8` | Neck segment length (px). |
| `torsoLength` | `number` | `56` | Pelvis-to-shoulder spine length (px, `> 0`). |
| `upperArmLength` | `number` | `34` | Upper arm bone length $L_1$ (`> 0`). |
| `forearmLength` | `number` | `32` | Forearm bone length $L_2$ (`> 0`). |
| `thighLength` | `number` | `42` | Thigh bone length $L_1$ (`> 0`). |
| `shinLength` | `number` | `40` | Shin bone length $L_2$ (`> 0`). |
| `stroke` | `string` | `PALETTE.inkPure` | Limb & head outline stroke (`#FFFFFF`). |
| `strokeWidth` | `number` | `3.5` | Stick-figure stroke width (px). |
| `headFill` | `string` | `PALETTE.bg` | Head interior fill (`#060608`). |
| `accentColor` | `string` | `PALETTE.accentAmber` | Optional scarf/band/contact highlight (`#EAB308`). |
| `showAccentBand` | `boolean` | `false` | Optional subtle headband/accent indicator (`<= 1` accent). |
| `jointRadius` | `number` | `0` | Optional subtle joint dot radius (`0` = seamless Alan Becker limbs). |
| `facing` | `1 \| -1` | `1` | Horizontal facing direction (`1` = right, `-1` = left). |
| `pose` | `string \| object` | `'idle'` | Initial preset name in `STICK_POSES` or partial FK angle overrides. |
| `ikTargets` | `object` | `{ handL: null, handR: null, footL: null, footR: null }` | Rig-local IK end-effector targets. |
| `bendDirs` | `object` | `{ armL: 1, armR: 1, legL: -1, legR: -1 }` | Elbow/knee bend polarity (`±1`, mirrored cleanly by `facing`). |
| `walkPhase` | `number` | `0` | Animatable cyclic gait phase (`0..1+`). |

### 3.3 Hierarchical `Node` Joint Tree & Animatable State
- **Real `Node` Child Hierarchy:**
  - `this.joints.pelvis` (`Node` attached to `this`)
    - `this.joints.torso` (`Node`, child of `pelvis`)
      - `this.joints.head` (`Node`, child of `torso`)
      - `this.joints.shoulderL -> elbowL -> handL` (`Node` chain)
      - `this.joints.shoulderR -> elbowR -> handR` (`Node` chain)
    - `this.joints.hipL -> kneeL -> footL` (`Node` chain)
    - `this.joints.hipR -> kneeR -> footR` (`Node` chain)
  - Joint children exist for genuine hierarchical transform propagation and `getJointPositions()`; `this.draw()` renders clean rounded-cap Alan Becker stick strokes/paths across resolved joint coordinates (`VectorPath`/Canvas2D paths) so internal joints never trigger sibling `overlap` warnings.
- **Snapshot-Safe Plain Objects:** `this.pose` (`{ torsoTilt, headTilt, shoulderL, elbowL, shoulderR, elbowR, hipL, kneeL, hipR, kneeR }`), `this.ikTargets`, `this.bendDirs`, and `this.walkPhase` are plain objects/numbers cloned automatically by `Node.captureInitialState()` / `resetToInitialState()`.

### 3.4 Public Methods
- **`setPose(poseNameOrPartial) -> this`**: Validates string names against `STICK_POSES` (throws `RangeError` if unknown!), merges FK angles, clears overridden `ikTargets` unless preserved, and updates joint nodes.
- **`setIkTarget(limbName, targetPtOrNull) -> this`**: Validates `limbName ∈ {'handL', 'handR', 'footL', 'footR'}` (throws `RangeError` if unknown) and updates `this.ikTargets[limbName]`.
- **`walkCycle(phase = this.walkPhase) -> this`**: Pure trigonometric gait driving counter-phase leg/arm swing (`Math.sin(2π * phase)`) and vertical pelvis bob (`Math.abs(Math.sin(2π * phase)) * 6`), 100% seek-invariant.
- **`jumpTo(timeline, targetPt, opts = {}) -> Timeline`**:
  - Schedules anticipation `squashStretch(this, 0.84, 'bottom', { timeline, ... })` -> `arcMove(timeline, this, p0, targetPt, arcHeight, { ease, sfx: 'whoosh' })` -> landing `squashStretch(this, 0.80, 'bottom', { timeline, ... })` + optional `hitStop(timeline, 2)` + `'impact'` SFX. Validates `opts.ease` via `resolveEasing()`.
- **`pushNode(timeline, targetNode, deltaX, opts = {}) -> Timeline`**:
  - Computes target world bounds via `targetNode.getWorldBounds()`, aligns rig adjacent to the pushed edge in `'push'` pose + hand IK locked onto `targetNode` edge, and animates `this.x` and `targetNode.x` synchronously (`+deltaX`) on `timeline` with `'whoosh'`/`'subDrop'` SFX.
- **`climbAxes(timeline, axesNode, xCoord, yStart, yEnd, opts = {}) -> Timeline`**:
  - Samples `axesNode.c2pWorld(xCoord, y)` deterministically along `[yStart, yEnd]`, alternating `handL`/`handR`/`footL`/`footR` IK rungs and rig pelvis motion via `timeline.action(...)` + `'tick'` SFX cues.
- **`getJointPositions() -> Record<string, { x, y }>`**: Solves FK + active `ikTargets` deterministically and returns rig-local coordinates for all 15 joints.
- **`getLocalBounds() -> { x, y, width, height }`**: Exact bounding rectangle enclosing all resolved joints + `headRadius` + `strokeWidth * 0.5`.

---

## 4. Exact Coordinate, Analytical 2-Bone IK & Bounds Specifications

1. **Clamped Analytical 2-Bone Law-of-Cosines IK (`solveTwoBoneIK(root, target, l1, l2, bendDir = 1, eps = 1e-4)`):**
   Given root $R = (x_0, y_0)$, target $T = (x_t, y_t)$, bone lengths $L_1 > 0$, $L_2 > 0$, bend polarity $s \in \{+1, -1\}$, and safety margin $\varepsilon = 10^{-4}$:
   $$\Delta = (x_t - x_0,\; y_t - y_0), \qquad d_{\text{raw}} = \sqrt{\Delta_x^2 + \Delta_y^2}$$
   Clamp reach distance strictly inside the non-singular open annulus $[d_{\min}, d_{\max}]$:
   $$d_{\min} = |L_1 - L_2| + \varepsilon, \qquad d_{\max} = L_1 + L_2 - \varepsilon$$
   $$d = \begin{cases} \frac{d_{\min} + d_{\max}}{2}, & d_{\min} \ge d_{\max} \\ \operatorname{clamp}(d_{\text{raw}},\; d_{\min},\; d_{\max}), & \text{otherwise} \end{cases}$$
   Base direction $\phi = (d_{\text{raw}} < 10^{-9}) \;?\; \frac{\pi}{2} : \operatorname{atan2}(\Delta_y, \Delta_x)$.
   Law-of-cosines upper-bone offset $\alpha$ and relative bend $\theta_{2,\text{rel}}$:
   $$\alpha = \arccos\!\left(\operatorname{clamp}\!\left(\frac{L_1^2 + d^2 - L_2^2}{2 L_1 d},\; -1,\; 1\right)\right), \qquad \theta_1 = \phi + s\,\alpha$$
   $$M = \left(x_0 + L_1 \cos\theta_1,\; y_0 + L_1 \sin\theta_1\right)$$
   $$\gamma = \arccos\!\left(\operatorname{clamp}\!\left(\frac{L_1^2 + L_2^2 - d^2}{2 L_1 L_2},\; -1,\; 1\right)\right), \qquad \theta_{2,\text{rel}} = -s\,(\pi - \gamma)$$
   $$E = \left(M_x + L_2 \cos(\theta_1 + \theta_{2,\text{rel}}),\; M_y + L_2 \sin(\theta_1 + \theta_{2,\text{rel}})\right)$$
   **Guaranteed Invariants:** $|M - R| = L_1$, $|E - M| = L_2$, exact $E = T$ whenever $d_{\text{raw}} \in [d_{\min}, d_{\max}]$, and zero `NaN`s at full extension ($d_{\text{raw}} \gg L_1 + L_2$) or zero-distance collapse ($T = R$).
2. **Exact Bounds (`getLocalBounds()`):**
   Runs `_solveJoints()` to obtain all 15 rig-local joint points `{ x, y }`:
   - Initialize `minX, minY = +Infinity`, `maxX, maxY = -Infinity`.
   - Expand over every joint point padded by `pad = strokeWidth * 0.5`.
   - Expand around `head` by `headRadius + pad`.
   - `getWorldBounds()` and `getScreenBounds()` transform all 4 corners of `getLocalBounds()` through `Node.getWorldMatrix()` (faithfully incorporating `squashStretch` `scaleX`/`scaleY` and `rotation`).

---

## 5. Edge Cases & Loud Error Conditions

- `RangeError`: unknown pose name in `setPose(string)` or `opts.pose`; unknown limb name in `setIkTarget(limbName, ...)`; `l1 <= 0` or `l2 <= 0` or non-finite coordinates in `solveTwoBoneIK`; `height <= 0` / `headRadius <= 0` / `torsoLength <= 0`.
- `TypeError`: missing/invalid `timeline`, `targetNode`, or `axesNode` (lacking `c2pWorld` / `getWorldBounds`) in `pushNode` / `climbAxes`.
- `Error`: unknown easing string in `jumpTo` / `pushNode` / `climbAxes` (via `resolveEasing()`).
- **Zero-Reach / Over-Reach:** Clamped annulus `[|L1 - L2| + eps, L1 + L2 - eps]` prevents `acos` domain errors (`NaN`) and bone-snap flipping when `target === root` or `dist > L1 + L2`.

---

## 6. `VisualAuditor`, `ExcalidrawCodec`, Serving & Barrel Compatibility Notes

- **Barrel (`src/index.js`, `test/index.barrel.test.js`):** Add `export * from './primitives/stick-character-rig.js';`; update module count (`32 -> 36`).
- **`VisualAuditor` (`src/qa/visual-auditor.js`):**
  - Add `else if (type === 'StickCharacterRig')` branch in `collectNodeChromaticColors` inspecting `stroke`, `headFill`, and `accentColor` (only when `showAccentBand === true`).
  - Note: joint children (`pelvis`, `torso`, `head`, etc.) have `getLocalBounds() = {0,0,0,0}` (or are skipped via `CONTAINER_ONLY_TYPES` / zero-area filter, and ancestor-descendant pairs never trigger `overlap`). Add joint container handling or ensure joint child nodes have `meta: { allowOverlap: true }` so they never emit spurious `overlap` warnings!
  - Add import + destructuring in `buildSceneObjectWrapperSource` (`lines 1333-1387`).
- **`ExcalidrawCodec` (`src/bridge/excalidraw-codec.js`):**
  - Exempt `StickCharacterRig` from child recursion in `sceneToExcalidraw` (`line 1572`) so internal joint `Node`s do not emit 15 duplicate Excalidraw rectangles; emit `new StickCharacterRig(...)` in `generateSceneModule`.

---

## 7. Verification Checklist (Constitutional Laws & R5 Entry Gates)

- [x] **Law 1 / G3 (Determinism & Seek-Invariance):** Pure FK + clamped analytical IK + `motion-fx`; `pose` & `ikTargets` snapshotted by `Node.captureInitialState()`; zero `Math.random()` or `dt` accumulators; `0 -> 500 -> 120 -> 500` seek-invariant.
- [x] **Law 2 (Zero Hollow Shells):** Throws on unknown pose/limb, invalid bone lengths, invalid `Axes`/`targetNode`, and unknown easing names.
- [x] **Law 3 / G4 (Obsidian Editorial & Visual QA):** Crisp `#FFFFFF` 3.5px stick silhouette on `#060608` + optional `#EAB308` accent (`<= 1`), exact joint+head `getLocalBounds()`, zero spurious joint overlap in `VisualAuditor`.
- [x] **Law 4 / G5 (Vietnamese NFC, Zero `Georgia`, KaTeX):** Interacts physically with `#fm-math-layer` `MathExpr` and `Axes`; zero `Georgia`.
- [x] **Law 5 / G5 (Motion-Coupled Audio):** `jumpTo`, `pushNode`, and `climbAxes` schedule `'whoosh'`, `'impact'`, `'subDrop'`, `'tick'` SFX on `Timeline`.
- [x] **Law 6 / G1, G2, G6 (Thin, Browser-Safe, Domain-Native):** Pure 2D `Node` joints + `motion-fx`; zero 3D rigs, zero mesh skinning, zero external physics/rigging libraries.

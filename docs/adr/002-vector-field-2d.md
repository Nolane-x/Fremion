# ADR-002: `VectorField2D` — Deterministic RK4 Streamlines, Arrows & Scalar Backdrops

**Status:** Accepted  
**Wave:** Wave 2 (STEM Extension)  
**Target File(s):** `src/primitives/vector-field-2d.js`  
**Dependencies:**
- Wave 1 Core & Primitives: `src/core/node.js` (`Node`), `src/core/palette.js` (`PALETTE`), `src/core/easing.js` (`clamp`, `lerp`, `resolveEasing`), `src/core/prng.js` (`createPrng`, `deriveSeed`), `src/primitives/vector-path.js` (`VectorPath`)
- Audio & Cross-Cutting: `src/audio/foley.js` (`FOLEY_PRESETS`), `src/index.js`, `test/index.barrel.test.js`, `src/qa/visual-auditor.js`, `src/bridge/excalidraw-codec.js`

---

## 1. Context & Problem Statement

Electromagnetism, fluid dynamics, and phase-portrait explainers require 2D vector field arrows, smooth field streamlines integrated through dipoles, sources, sinks, and vortices, and optional scalar potential / divergence / curl backdrops. All integration and animation must remain 100% deterministic under arbitrary timeline seeking (`0 -> 500 -> 120 -> 500`), strictly avoid WebGL shaders or stateful `dt` particle arrays, handle poles/singularities without `NaN` spikes, and preserve Obsidian `#060608` contrast with `<= 2` chromatic accents (`#60A5FA` / `#EAB308`).

---

## 2. Comparative Architectural Analysis (Remotion vs. Manim vs. Alan Becker vs. Fremion)

| Dimension | Remotion | Manim (`ArrowVectorField` / `StreamLines`) | Alan Becker Animation | **Fremion `VectorField2D` Decision** |
|---|---|---|---|---|
| **Streamline Integration & Seek** | WebGL/GLSL fragment shaders or React `useEffect` stateful particle arrays (break random frame seek). | Python RK4 spatial integration (`StreamLines`) animated with stateful `dt` `start_animation()` updaters. | Bold directional current strokes along field lines with crisp arrowheads. | **ADOPT** Manim-style RK4 spatial streamline integration; **REJECT** stateful `dt` updaters and WebGL (`G2`, `G3`). Animate streamline draw/phase purely from `streamProgress` / `streamPhase` / `t`. |
| **Scalar Field Backdrop** | Rainbow/viridis WebGL colormaps violating dark editorial hierarchy. | `ColorMapped` background grid squares. | Deep void background letting luminous current lines dominate. | **ADOPT** Obsidian `#060608` monochrome ramp + optional capped (`<= 0.45`, default `0.26`) `#60A5FA` / `#EAB308` diverging wash (`G4`). |
| **Seed Placement** | `Math.random()` jitter on mount. | NumPy deterministic seed grid. | Intentionally staged focal streamlines. | **ADOPT** Deterministic `'grid'` or `Mulberry32` (`createPrng(deriveSeed(seed, 'vf_seeds'))`) `'jittered'` seed layouts (`G3`, Law 1). |

**Rationale:** Evaluating RK4 streamlines deterministically from `(fn, timeEval ?? t, seedGrid)` and caching into `_`-prefixed structures keyed by field parameters guarantees identical streamlines and pixels regardless of seek history while avoiding browser WebGL context limits and `Math.random()` drift.

---

## 3. Exact API & Option Contracts

### 3.1 Module Exports (`src/primitives/vector-field-2d.js`)
```js
export class VectorField2D extends Node { ... }
export function integrateStreamlineRK4(fn, startX, startY, opts = {}) { ... }
export function sampleScalarOperator(fn, x, y, t = 0, mode = 'magnitude', fdEps = 1e-3, potentialFn = null) { ... }
```

### 3.2 `new VectorField2D(opts = {})` Constructor Contract
Inherits all standard `Node` options (`id, x, y, scaleX, scaleY, rotation, opacity, visible, parallax, zIndex, glowColor, glowBlur, blendMode, clipRect, meta`) with `idPrefix: 'vector_field'`.

| Option | Type | Default | Description |
|---|---|---|---|
| `fn` | `(x, y, t) => { vx, vy } \| [vx, vy]` | **Required** | Pure vector field evaluator (throws `TypeError` if not a function). |
| `potentialFn` | `((x, y, t) => number) \| null` | `null` | Scalar potential function (required if `backdropMode === 'potential'`). |
| `width` | `number` | `840` | Domain width in local px (`> 0`). |
| `height` | `number` | `520` | Domain height in local px (`> 0`). |
| `xRange` | `[number, number]` | `[-4, 4]` | Domain X bounds (`xMax > xMin`). |
| `yRange` | `[number, number]` | `[-2.5, 2.5]` | Domain Y bounds (`yMax > yMin`). |
| `seed` | `number` | `1337` | Base seed for `createPrng(deriveSeed(seed, 'vf_seeds'))` when `seedLayout === 'jittered'`. |
| `showArrows` | `boolean` | `true` | Render magnitude-scaled vector arrow grid. |
| `cols` / `rows` | `number` / `number` | `17` / `11` | Integer arrow grid resolution (`>= 1`). |
| `arrowScale` | `number` | `28` | Reference scale factor (`m_ref = 1 / (arrowScale / 28)` or explicit `maxMagnitudeRef`). |
| `minArrowLength` | `number` | `6` | Minimum arrow shaft length in px. |
| `maxArrowLength` | `number` | `34` | Maximum arrow shaft length in px. |
| `headSize` | `number` | `7` | Arrowhead size in px. |
| `arrowColor` | `string` | `PALETTE.ink` | Primary arrow stroke color (`#F5F5F7`). |
| `arrowWeakColor` | `string` | `PALETTE.inkDim` | Low-magnitude arrow color (`#52525B`). |
| `arrowStrongColor` | `string \| null` | `null` | Optional high-magnitude accent color. |
| `arrowStrokeWidth` | `number` | `1.6` | Arrow stroke width (px). |
| `showStreamlines` | `boolean` | `true` | Render RK4-integrated streamlines. |
| `streamSeeds` | `Array<[number, number] \| { x, y }> \| null` | `null` | Explicit seed coordinates; if `null`, auto-generates `streamGridCols x streamGridRows`. |
| `streamGridCols` / `streamGridRows` | `number` / `number` | `9` / `7` | Auto seed grid dimensions (`>= 1`). |
| `seedLayout` | `'grid' \| 'jittered'` | `'grid'` | Deterministic uniform or `Mulberry32`-jittered seed layout. |
| `stepSize` | `number` | `0.06` | RK4 domain integration step `h > 0`. |
| `maxSteps` | `number` | `140` | Maximum RK4 steps per direction (`>= 1`). |
| `direction` | `'both' \| 'forward' \| 'backward'` | `'both'` | RK4 integration direction from each seed. |
| `normalizeSteps` | `boolean` | `true` | Integrate along unit vector $\hat{V}$ (`true`) or raw $V$ (`false`). |
| `minMagnitude` | `number` | `1e-5` | Stagnation cutoff (`m < minMagnitude` terminates). |
| `maxMagnitude` | `number` | `1e5` | Blow-up cutoff (`m > maxMagnitude` terminates). |
| `singularityRadius` | `number` | `0` | Default exclusion radius around listed `singularities`. |
| `singularities` | `Array<{ x, y, radius? }>` | `[]` | Explicit pole coordinates terminating integration cleanly. |
| `streamColor` | `string` | `PALETTE.accentSlate` | Streamline stroke color (`#60A5FA`). |
| `streamStrokeWidth` | `number` | `1.8` | Streamline stroke width (px). |
| `streamProgress` | `number` | `1` | Animatable `[0, 1]` progressive reveal along streamline arc length. |
| `streamPhase` | `number` | `0` | Animatable dash-offset phase shift (px or normalized). |
| `streamDash` | `number[]` | `[]` | Optional dash array (e.g., `[10, 8]`). |
| `backdropMode` | `'none' \| 'potential' \| 'curl' \| 'divergence' \| 'magnitude'` | `'none'` | Scalar operator rendered beneath arrows/streamlines. |
| `backdropResolution` | `[number, number]` | `[64, 40]` | `[cols, rows]` discrete cell grid for backdrop. |
| `backdropOpacity` | `number` | `0.26` | Clamped to `[0, 0.45]` to protect `#060608` contrast. |
| `backdropScale` | `number \| null` | `null` | Normalization scale for `tanh(s / scale)`; auto-derived if `null`. |
| `monochromeBackdrop` | `boolean` | `false` | If `true`, maps signed scalar strictly onto `#060608 -> #27272A`. |
| `positiveColor` | `string` | `PALETTE.accentAmber` | Positive curl/divergence/potential wash (`#EAB308`). |
| `negativeColor` | `string` | `PALETTE.accentSlate` | Negative curl/divergence/potential wash (`#60A5FA`). |
| `fdEps` | `number` | `1e-3` | Central finite-difference relative step fraction. |
| `timeEval` | `number \| null` | `null` | Fixed field evaluation time; when `null`, uses frame `t` in `draw(ctx, t)`. |
| `clipToDomain` | `boolean` | `true` | Clips canvas drawing strictly to `[-width/2, width/2] x [-height/2, height/2]`. |
| `showBorder` | `boolean` | `true` | Draws 1px domain border frame. |
| `borderColor` | `string` | `PALETTE.inkFaint` | Border stroke color (`#27272A`). |

### 3.3 Public Methods
- **`c2p(x, y) -> { x, y }`** / **`p2c(px, py) -> { x, y }`**: Exact domain <-> local pixel transforms.
- **`sampleVector(x, y, t = 0) -> { vx, vy, magnitude, valid }`**: Normalizes tuple or `{ vx, vy }` return and checks finiteness + bounds.
- **`sampleScalar(x, y, t = 0, mode = this.backdropMode) -> number`**: Delegates to `sampleScalarOperator(...)`.
- **`computeStreamlines(t = 0) -> Array<Array<{ x, y, px, py, mag }>>`**: Evaluates & caches RK4 streamlines in `_streamCache` (invalidated cleanly when `timeEval`/`t` or field parameters change).
- **`animateStreamlines(timeline, opts = {}) -> Timeline`**:
  - `opts`: `{ start = 0, duration = 1.4, fromProgress = 0, toProgress = 1, phaseShift = 0, ease = 'power3.inOut', sfx = 'whoosh' }`.
  - Validates `opts.ease` via `resolveEasing(ease)` and schedules deterministic `streamProgress` (and optional `streamPhase`) tween + `'whoosh'` SFX.
- **`getLocalBounds()`, `draw(ctx, t, stage)`**: `captureInitialState()` / `resetToInitialState()` preserve all public scalar/array options cleanly while skipping `_`-prefixed caches.

---

## 4. Exact Coordinate, Analytical Math & Bounds Specifications

1. **Domain <-> Local Center-Origin Pixel Mapping:**
   $$p_x = -\frac{W}{2} + \frac{x - x_{\min}}{x_{\max} - x_{\min}} W, \qquad p_y = \frac{H}{2} - \frac{y - y_{\min}}{y_{\max} - y_{\min}} H$$
   $$x = x_{\min} + \frac{p_x + W/2}{W}(x_{\max} - x_{\min}), \qquad y = y_{\min} + \frac{H/2 - p_y}{H}(y_{\max} - y_{\min})$$
2. **4th-Order Runge-Kutta (`integrateStreamlineRK4`):**
   - Guard function $G(x, y)$ rejects `!Number.isFinite(vx) || !Number.isFinite(vy)`, $m < \text{minMagnitude}$, $m > \text{maxMagnitude}$, or $\exists s \in \text{singularities}: \hypot(x - s_x, y - s_y) < (s.\text{radius} ?? \text{singularityRadius})$.
   - Direction vector $\hat{V}(x, y) = \text{normalizeSteps} \;?\; (v_x/m, v_y/m) : (v_x, v_y)$.
   - Signed step $s \in \{+h, -h\}$ (`'forward'` uses $+h$, `'backward'` uses $-h$, `'both'` stitches reversed backward trace with forward trace at seed):
     $$k_1 = \hat{V}(x_n, y_n),\quad k_2 = \hat{V}(x_n + \tfrac{s}{2}k_{1x}, y_n + \tfrac{s}{2}k_{1y}),\quad k_3 = \hat{V}(x_n + \tfrac{s}{2}k_{2x}, y_n + \tfrac{s}{2}k_{2y}),\quad k_4 = \hat{V}(x_n + s k_{3x}, y_n + s k_{3y})$$
     $$(x_{n+1}, y_{n+1}) = (x_n, y_n) + \frac{s}{6}(k_1 + 2k_2 + 2k_3 + k_4)$$
   - Terminates cleanly on guard failure, out-of-domain exit (clipped to `[xMin, xMax] x [yMin, yMax]`), or 2-step stagnation $\hypot(x_{n+1} - x_{n-1}, y_{n+1} - y_{n-1}) < 0.25 |h|$.
3. **Magnitude-Scaled Arrow Geometry:**
   With domain sample magnitude $m = \hypot(v_x, v_y)$ and reference $m_{\text{ref}}$:
   $$u = \tanh(m / m_{\text{ref}}), \qquad L_{\text{px}} = \operatorname{lerp}(\text{minArrowLength}, \text{maxArrowLength}, u)$$
   $$\theta_{\text{px}} = \operatorname{atan2}\!\left(-v_y \frac{H}{y_{\max}-y_{\min}},\; v_x \frac{W}{x_{\max}-x_{\min}}\right)$$
   Arrow shaft centers on grid cell `(px, py)` spanning `[-L_px/2, +L_px/2]` along $\theta_{\text{px}}$, skipping zero-magnitude points ($m < \text{minMagnitude}$).
4. **Discrete Scalar Operators (`sampleScalarOperator`):**
   Step $\delta = \text{fdEps} \cdot \min(x_{\max} - x_{\min}, y_{\max} - y_{\min})$:
   - `'magnitude'`: $\hypot(F_x, F_y)$
   - `'divergence'`: $\frac{F_x(x+\delta, y) - F_x(x-\delta, y)}{2\delta} + \frac{F_y(x, y+\delta) - F_y(x, y-\delta)}{2\delta}$
   - `'curl'`: $\frac{F_y(x+\delta, y) - F_y(x-\delta, y)}{2\delta} - \frac{F_x(x, y+\delta) - F_x(x, y-\delta)}{2\delta}$
   - `'potential'`: `potentialFn(x, y, t)`
   Mapped via $u = \tanh(s / \text{scale}) \in [-1, 1]$ onto obsidian `#060608` -> `#27272A` (`monochromeBackdrop: true`) or `<= backdropOpacity` `#60A5FA` / `#EAB308` diverging wash.
5. **Exact Bounds (`getLocalBounds()`):**
   When `clipToDomain === true` (default): `{ x: -this.width * 0.5, y: -this.height * 0.5, width: this.width, height: this.height }`. When `clipToDomain === false`: union of domain rectangle and any out-of-bounds arrow/streamline pixel extrema. `getWorldBounds()` / `getScreenBounds()` apply exact `Node` affine corner projection.

---

## 5. Edge Cases & Loud Error Conditions

- `TypeError`: `typeof opts.fn !== 'function'`, or `streamSeeds` is defined and not an array.
- `RangeError`: `width <= 0`, `height <= 0`, `xRange[1] <= xRange[0]`, `yRange[1] <= yRange[0]`, `stepSize <= 0`, `maxSteps < 1` or non-finite, `cols < 1 || rows < 1`, `streamGridCols < 1 || streamGridRows < 1`, unknown `backdropMode` / `seedLayout` / `direction`, or `backdropMode === 'potential'` when `typeof potentialFn !== 'function'`.
- `Error`: unknown easing string in `animateStreamlines` (via `resolveEasing()`).
- **Singularity Safety:** Point charge/dipole $1/r^2$ or $1/r^3$ fields evaluating to `NaN`, `Infinity`, or `> maxMagnitude` near `r = 0` terminate the streamline cleanly at the previous valid point with zero `NaN` coordinates in any output array.

---

## 6. `VisualAuditor`, `ExcalidrawCodec`, Serving & Barrel Compatibility Notes

- **Barrel (`src/index.js`, `test/index.barrel.test.js`):** Add `export * from './primitives/vector-field-2d.js';`; update module count (`29 -> 32 -> 36`).
- **`VisualAuditor` (`src/qa/visual-auditor.js`):**
  - Add `'VectorField2D'` to `SAFE_MARGIN_ERROR_TYPES` (`lines 40-48`).
  - Add `else if (type === 'VectorField2D')` branch in `collectNodeChromaticColors` inspecting `arrowColor`, `arrowWeakColor`, `arrowStrongColor`, `streamColor`, `borderColor`, and `positiveColor`/`negativeColor` (only when `backdropMode !== 'none' && !monochromeBackdrop && (backdropOpacity ?? 0.26) > 0`).
  - Add import + destructuring in `buildSceneObjectWrapperSource` (`lines 1333-1387`).
- **`ExcalidrawCodec` (`src/bridge/excalidraw-codec.js`):** Export as atomic composite (`customData.fremion = { nodeType: 'VectorField2D', props: { width, height, xRange, yRange, backdropMode, ... } }`) and support `new VectorField2D(...)` in `generateSceneModule`.

---

## 7. Verification Checklist (Constitutional Laws & R5 Entry Gates)

- [x] **Law 1 / G3 (Determinism & Seek-Invariance):** Pure `(fn, timeEval ?? t, seed)` evaluation; `Mulberry32` only for `'jittered'` seeds; `_streamCache` & `_backdropCanvas` on `_`-prefixed fields; zero `dt` state; `0 -> 500 -> 120 -> 500` seek-invariant.
- [x] **Law 2 (Zero Hollow Shells):** Throws `TypeError`/`RangeError`/`Error` on missing `fn`, invalid domain/step/resolution/mode, missing `potentialFn`, and invalid easing.
- [x] **Law 3 / G4 (Obsidian Editorial & Visual QA):** `#060608` compatible backdrop (`backdropOpacity <= 0.45`), `<= 2` accents (`#60A5FA` / `#EAB308`), exact `getLocalBounds()`/`getWorldBounds()`/`getScreenBounds()`, registered in `VisualAuditor`.
- [x] **Law 4 / G5 (Vietnamese NFC, Zero `Georgia`, KaTeX):** Zero `Georgia`; no hardcoded English UI assumptions; optional external labels authored via NFC `TextNode` / `MathExpr`.
- [x] **Law 5 / G5 (Motion-Coupled Audio):** `animateStreamlines(timeline, opts)` binds deterministic `FOLEY_PRESETS` (`'whoosh'` / `'pen'`).
- [x] **Law 6 / G1, G2, G6 (Thin, Browser-Safe, Domain-Native):** Pure Canvas2D + JS ESM with zero WebGL/GLSL/Python dependencies.

# ADR-004: Expanded `Iso3D` — 2.5D Parametric Double-Cone Conics & Torque/Angular Momentum

**Status:** Accepted  
**Wave:** Wave 2 (STEM Extension)  
**Target File(s):** `src/primitives/iso3d.js`  
**Dependencies:**
- Wave 1 Core & Primitives: `src/core/node.js` (`Node`), `src/core/palette.js` (`PALETTE`, `TYPOGRAPHY`), `src/core/easing.js` (`clamp`, `resolveEasing`), `src/primitives/text-node.js` (`normalizeNfc`, `resolveFontFamily`)
- Audio & Cross-Cutting: `src/audio/foley.js` (`FOLEY_PRESETS`), `src/index.js`, `test/index.barrel.test.js`, `src/qa/visual-auditor.js`, `src/bridge/excalidraw-codec.js`

---

## 1. Context & Problem Statement

Wave 1 `src/primitives/iso3d.js` (`lines 1-589`) supports `'cube' | 'box' | 'cone' | 'cylinder' | 'pyramid' | 'prism' | 'plane'`, gimbal-safe $R_z(\text{roll}) \cdot R_x(\text{pitch}) \cdot R_y(\text{yaw})$ projection, Painter's depth sorting, and polygonal edge-slicing (`_computeSlicePolygon`). Wave 2 requires expanding `Iso3D`—**purely in 2.5D Canvas2D projection (never WebGL or Three.js)**—to support:
1. A parametric double-nappe cone (`'doublecone'` / `'double-cone'`) intersected by `#60A5FA` cutting planes yielding exact **circle**, **ellipse**, **parabola**, and **hyperbola** cross-sections (noting that single-centroid polygon sorting in Wave 1 `_computeSlicePolygon` at `iso3d.js:421-431` cannot correctly sort two disjoint hyperbola branches or open parabola arcs).
2. Rigid-body mechanics vectors in 3D: position arm $\vec{r}$, applied force $\vec{F}$, exact cross-product torque $\vec{\tau} = \vec{r} \times \vec{F}$, angular momentum $\vec{L}$, and right-hand-rule spin arcs.

---

## 2. Comparative Architectural Analysis (Remotion vs. Manim vs. Alan Becker vs. Fremion)

| Dimension | Remotion | Manim | Alan Becker Animation | **Fremion Expanded `Iso3D` Decision** |
|---|---|---|---|---|
| **3D Conic Sections** | `@remotion/three` (Three.js + WebGL context overhead). | OpenGL `Surface` + `Cone` + 3D plane intersection shaders. | Crisp 2.5D hand-drawn cones and glowing cross-section curves. | **REJECT** Three.js/WebGL (`G2`, Law 6). Compute **exact analytical 3D conic branches** $y(\theta) = d / (n_y + A\cos(\theta-\theta_a))$ and project via `R_z * R_x * R_y` to Canvas2D! |
| **Torque & Angular Momentum** | Three.js `ArrowHelper` meshes. | `Arrow3D` + `RightHandRule` mesh. | Dramatic 2.5D curved spin arrows + force push indicators. | **ADOPT** 2.5D projected 3D vector arrows ($\vec{r}, \vec{F}, \vec{\tau} = \vec{r} \times \vec{F}, \vec{L}$) + 3D right-hand-rule spin arc + Painter's depth sorting. |

**Rationale:** Analytical double-cone vs. plane intersection produces mathematically exact circle/ellipse/parabola/hyperbola curves at arbitrary sample resolution (`sliceSamples`), separates hyperbola upper/lower nappes cleanly into 2 branches, avoids WebGL driver/headless GPU issues on `i3-7020U`, and preserves 100% backward compatibility with Wave 1 `Iso3D`.

---

## 3. Exact API & Option Contracts (Backward-Compatible Expansion)

### 3.1 Module Exports (`src/primitives/iso3d.js`)
```js
export const CONIC_PRESETS = Object.freeze(['circle', 'ellipse', 'parabola', 'hyperbola']);
export function computeTorque(r, F) { ... }
export class Iso3D extends Node { ... }
```

### 3.2 Preserved Wave 1 Options + New Wave 2 Options
All Wave 1 options (`size`, `width`, `height`, `depth`, `shape`, `segments`, `yaw`, `pitch`, `roll`, `perspective`, `stroke`, `rimColor`, `fill`, `strokeWidth`, `backfaceCull`, `showSlice`, `sliceColor`, `sliceFill`, `sliceWidth`, `sliceY`, `sliceTilt`, `vertices`, `faces`, `closed`) remain intact with identical defaults.

| New Option | Type | Default | Description |
|---|---|---|---|
| `shape` | `string` | `'cube'` | Adds `'doublecone'` (alias `'double-cone'`) alongside existing Wave 1 shapes. |
| `conicPreset` | `'circle'\|'ellipse'\|'parabola'\|'hyperbola'\|null` | `null` | When set, auto-enables `showSlice = true` and configures canonical `sliceY` & `sliceTilt` for the cone/doublecone geometry. |
| `sliceAzimuth` | `number` | `0` | Azimuth rotation (radians) of the cutting plane normal around `Y` before tilting. |
| `sliceNormal` | `{ x, y, z } \| [x, y, z] \| null` | `null` | Explicit unit plane normal override; when `null`, derived from `sliceTilt` and `sliceAzimuth`. |
| `sliceCurveColor` | `string` | `this.sliceColor` | Stroke color for analytical conic curve (`#60A5FA`). |
| `sliceCurveWidth` | `number` | `2.6` | Stroke width (px) for the conic intersection curve. |
| `sliceSamples` | `number` | `96` | Angular sample count per conic branch (`>= 16`). |
| `showSlicePlane` | `boolean` | `this.showSlice` | Renders the translucent `#60A5FA` cutting plane quad enclosing the slice. |
| `slicePlaneSize` | `number \| null` | `null` | Cutting plane half-span factor; `null` defaults to `Math.max(width, depth) * 1.15`. |
| `vectors` | `Array<Vector3DSpec>` | `[]` | `{ id?, from?: Vec3, to?: Vec3, dir?: Vec3, color?, strokeWidth?, headSize?, label?, showSpinArc?, spinArcRadius? }`. Labels normalized via `.normalize('NFC')`. |
| `torqueSpec` | `TorqueSpec \| null` | `null` | `{ origin?: Vec3, r: Vec3, F: Vec3, L?: Vec3, rColor?: PALETTE.inkPure, fColor?: PALETTE.accentSlate, torqueColor?: PALETTE.accentAmber, lColor?: PALETTE.accentAmber, torqueScale?: 1, showSpinArc?: true, rLabel?: 'r', fLabel?: 'F', torqueLabel?: 'τ = r × F', lLabel?: 'L' }`. |
| `fontFamily` | `string` | `'sans'` | Resolved via `resolveFontFamily()` (zero `Georgia`) for vector labels. |
| `fontSize` | `number` | `18` | Vector label font size (px). |

### 3.3 Public Functions & Methods
- **`computeTorque(r, F) -> { x, y, z, magnitude }`**: Accepts `{ x, y, z }` or `[x, y, z]`; computes exact $\vec{\tau} = \vec{r} \times \vec{F}$.
- **`setConicPreset(preset, opts = {}) -> this`**: Updates `conicPreset`, `showSlice = true`, `sliceY`, `sliceTilt`, `sliceAzimuth`, and clears `_`-prefixed caches.
- **`getConicSection() -> ConicResult | null`**:
  Returns `{ kind: 'circle'|'ellipse'|'parabola'|'hyperbola'|'degenerate-point'|'degenerate-lines', branches: Array<Array<{ x, y, z }>>, planeCorners: Array<{ x, y, z }>, eccentricity: number }`.
- **`addVector(vecSpec) -> this`** / **`setTorqueSystem(spec) -> this`**: Mutates public `vectors` / `torqueSpec` cleanly.
- **`getResolvedVectors() -> Array<{ id, from, to, color, strokeWidth, headSize, label, showSpinArc, spinArcRadius }>`**: Combines explicit `this.vectors` and synthesized `torqueSpec` arrows ($\vec{r}$, $\vec{F}$, $\vec{\tau}$, $\vec{L}$).
- **`getLocalBounds()`, `draw(ctx, t, stage)`**: `captureInitialState()` / `resetToInitialState()` preserve all public options (`yaw, pitch, roll, sliceY, sliceTilt, conicPreset, vectors, torqueSpec`) cleanly.

---

## 4. Exact Coordinate, Analytical Math & Bounds Specifications

1. **Double-Nappe Cone Mesh (`buildDoubleConeMesh`):**
   Apex at origin `(0, 0, 0)`, upper circular/elliptical cap at $y = +H/2$ (`radiusX = w/2`, `radiusZ = d/2`), lower cap at $y = -H/2$. Side faces link cap perimeter rings `[i, next, apex]` with outward normals for Painter's depth sorting & rim shading.
2. **Unified Analytical Double-Cone vs. Plane Intersection (`getConicSection`):**
   Let cone slopes be $k_x = \frac{2 R_x}{H} = \frac{w}{H}$ and $k_z = \frac{2 R_z}{H} = \frac{d}{H}$. Any point on either nappe satisfies:
   $$x(\theta) = k_x y \cos\theta, \qquad z(\theta) = k_z y \sin\theta, \qquad y \in [-H/2, +H/2]$$
   Given unit cutting-plane normal $\mathbf{n} = (n_x, n_y, n_z)$ (`sliceNormal`, or $( -\sin\phi\sin\alpha,\; \cos\phi,\; \sin\phi\cos\alpha )$ from `sliceTilt` $\phi$, `sliceAzimuth` $\alpha$) and plane offset $d_{\text{plane}} = \text{sliceY} \cdot n_y$ (so plane equation is $\mathbf{n}\cdot\mathbf{p} = d_{\text{plane}}$):
   $$y(\theta) = \frac{d_{\text{plane}}}{D(\theta)}, \qquad D(\theta) = n_y + n_x k_x \cos\theta + n_z k_z \sin\theta = n_y + A\cos(\theta - \theta_a)$$
   where $A = \sqrt{(n_x k_x)^2 + (n_z k_z)^2}$ and $\theta_a = \operatorname{atan2}(n_z k_z, n_x k_x)$.
   - **Classification & Eccentricity ($d_{\text{plane}} \ne 0$, for $k_x = k_z = k$):** $e = \frac{\sin\phi_{\text{tilt}}}{\cos\theta_{\text{half}}} = \frac{\sqrt{n_x^2 + n_z^2}}{|n_y|}\cdot\text{slope}$ — or in unified denominator form (`A` vs `|n_y|`):
     - **Circle:** $A < 10^{-6}$ and $|k_x - k_z| < 10^{-6}$ ($e = 0$); 1 closed loop at $y = d_{\text{plane}}/n_y$ clipped to $|y| \le H/2$.
     - **Ellipse:** $|n_y| > A + 10^{-5}$ ($0 < e < 1$); 1 closed branch over $\theta \in [0, 2\pi)$ where $|y(\theta)| \le H/2$.
     - **Parabola:** $||n_y| - A| \le 10^{-5}$ ($e = 1$); 1 open branch over the contiguous angular interval where $D(\theta)$ has the sign of $d_{\text{plane}}$ and $|y(\theta)| \le H/2$, strictly skipping the single asymptote root $D(\theta) = 0$.
     - **Hyperbola:** $|n_y| < A - 10^{-5}$ ($e > 1$); **2 disjoint open branches**: upper nappe interval where $y(\theta) \in (0, +H/2]$ and lower nappe interval where $y(\theta) \in [-H/2, 0)$, computed analytically from the exact boundary roots $D(\theta) = \pm 2 d_{\text{plane}} / H$ so endpoints lie **precisely** on the cone rims $y = \pm H/2$ without overshoot!
   - **Single-Cone Geometry (`shape === 'cone'`):** Wave 1 `buildConeMesh` (`src/primitives/iso3d.js:114-140`) spans $y \in [-H/2, +H/2]$ with base radii $(R_x, R_z) = (w/2, d/2)$ at $y = -H/2$ and apex at $y = +H/2$ (full height $H$). Its single-cone slopes are therefore half the double-cone slopes: $k^{\text{single}}_x = R_x / H = w / (2H)$ and $k^{\text{single}}_z = R_z / H = d / (2H)$, with relative coordinate $y_{\text{rel}} = y - H/2 \in [-H, 0]$ satisfying $y_{\text{rel}}(\theta) = \frac{n_y(\text{sliceY} - H/2)}{n_y + n_x k^{\text{single}}_x\cos\theta + n_z k^{\text{single}}_z\sin\theta}$ clamped to $[-H, 0]$ ($y = y_{\text{rel}} + H/2 \in [-H/2, +H/2]$).
   - **Canonical `conicPreset` Parameters:** Let $(k_x, k_z)$ denote the active cone slopes—$(w/H, d/H)$ for `'doublecone'` or $(w/(2H), d/(2H))$ for `'cone'`—and $\alpha = \text{sliceAzimuth}$. From $\mathbf{n} = (-\sin\phi\sin\alpha,\; \cos\phi,\; \sin\phi\cos\alpha)$, we have $|n_y| = \cos\phi$ and $A = \sin\phi\,\operatorname{hypot}(k_x\sin\alpha,\; k_z\cos\alpha)$ for $\phi \in [0, \pi/2)$. Define the aspect- and azimuth-exact critical parabola tilt:
     $$\theta_{\text{crit}} = \operatorname{atan2}\!\left(1,\; \operatorname{hypot}(k_x \sin\alpha,\; k_z \cos\alpha)\right)$$
     - `'circle'`: `sliceTilt = 0`, `sliceY = H * 0.24` ($A = 0$; yields `'circle'` when $k_x = k_z$, or `'ellipse'` on elliptical cones).
     - `'ellipse'`: `sliceTilt = 0.48 * theta_crit`, `sliceY = H * 0.24` (strictly guarantees $|n_y| > A$, `kind === 'ellipse'`).
     - `'parabola'`: `sliceTilt = theta_crit`, `sliceY = H * 0.16` (guarantees $|n_y| === A$ identically across circular, tall, and elliptical cones for any `sliceAzimuth`, `kind === 'parabola'`).
     - `'hyperbola'`: `sliceTilt = Math.min(Math.PI * 0.495, Math.max(theta_crit * 1.45, (theta_crit + Math.PI * 0.5) * 0.5))`, `sliceY = H * 0.16` (guarantees $\theta_{\text{crit}} < \text{sliceTilt} < \pi/2 \implies |n_y| < A$, `kind === 'hyperbola'`, even on tall cones such as `40x400x40` where $\theta_{\text{crit}} \approx 1.4711 > 0.46\pi$).
3. **2.5D Torque ($\vec{\tau} = \vec{r} \times \vec{F}$) & Angular Momentum ($\vec{L}$):**
   - Cross product $\vec{\tau} = (r_y F_z - r_z F_y,\; r_z F_x - r_x F_z,\; r_x F_y - r_y F_x)$ scaled by `torqueScale`.
   - Each 3D vector `[from, to]` projects via `this.project(x, y, z)` to 2D `(p0, p1)` with arrowhead wings along unit 2D tangent $\hat{u}_{2D}$ and optional 3D right-hand-rule spin arc sampled on an orthonormal plane perpendicular to $\hat{\tau}$ (or $\hat{L}$).
4. **Exact Bounds (`getLocalBounds()`):**
   Union of: all projected mesh vertices, all `getConicSection()` projected branch points + `planeCorners`, and all `getResolvedVectors()` projected endpoints, arrowhead wings, spin arcs, and label boxes. `getWorldBounds()` and `getScreenBounds()` inherit exact `Node` affine projection.

---

## 5. Edge Cases & Loud Error Conditions

- `RangeError`: unknown `conicPreset`, zero-length or non-finite `sliceNormal`, `sliceSamples < 16`, or non-finite coordinates inside `vectors` / `torqueSpec`.
- `TypeError`: non-array `vectors` when defined, or `torqueSpec` missing `r` or `F`.
- **Degenerate Geometries:**
  - Collinear $\vec{r} \parallel \vec{F}$ ($\|\vec{\tau}\| < 10^{-9}$) renders no zero-length arrowhead and throws zero `NaN`s.
  - View-aligned vector ($\hypot(p_{1x} - p_{0x}, p_{1y} - p_{0y}) < 10^{-9}$) draws endpoint dot without dividing by zero.
  - Apex slice ($d_{\text{plane}} = 0$) returns `{ kind: 'degenerate-point' | 'degenerate-lines', branches: ... }` cleanly with zero `NaN`s.

---

## 6. `VisualAuditor`, `ExcalidrawCodec`, Serving & Barrel Compatibility Notes

- **Barrel (`src/index.js`, `test/index.barrel.test.js`):** Already re-exports `* from './primitives/iso3d.js'`; new exports `CONIC_PRESETS` and `computeTorque` propagate automatically with zero collisions.
- **`VisualAuditor` (`src/qa/visual-auditor.js`):**
  - Update `Iso3D` branch in `collectNodeChromaticColors` (`lines 409-416`) to inspect `node.sliceCurveColor`, `node.torqueSpec?.{rColor, fColor, torqueColor, lColor}`, and `node.vectors?.map(v => v.color)`.
  - Add `'Iso3D'` to `CANVAS_TEXT_TYPES` (`lines 2247-2254`) so scenes with vector labels preload Canvas fonts cleanly.
- **`ExcalidrawCodec` (`src/bridge/excalidraw-codec.js`):**
  - Preserve `shape: 'doublecone'`, `conicPreset`, `sliceAzimuth`, `torqueSpec`, and `vectors` inside `customData.fremion.props` and emit them in `generateSceneModule`.

---

## 7. Verification Checklist (Constitutional Laws & R5 Entry Gates)

- [x] **Law 1 / G3 (Determinism & Seek-Invariance):** Pure analytical projection & deterministic mesh/conic sampling; `captureInitialState()`/`resetToInitialState()` preserve all Euler angles, slice params, and vector specs.
- [x] **Law 2 (Zero Hollow Shells):** Throws on invalid `conicPreset`, zero `sliceNormal`, or invalid `torqueSpec`; exact analytical branches (no single-centroid polygon hack on hyperbolas).
- [x] **Law 3 / G4 (Obsidian Editorial & Visual QA):** `#060608` rim-shaded monochrome mesh + `#60A5FA` cutting plane/conic + `#EAB308` torque/angular momentum (`<= 2` accents); exact `getLocalBounds()`.
- [x] **Law 4 / G5 (Vietnamese NFC, Zero `Georgia`, KaTeX):** Vector labels normalized via `.normalize('NFC')`; `resolveFontFamily()` strips `Georgia`.
- [x] **Law 5 / G5 (Motion-Coupled Audio):** Animatable `yaw`, `pitch`, `sliceY`, `sliceTilt`, `torqueSpec` compose directly with `Timeline.to(..., { sfx })` cues.
- [x] **Law 6 / G1, G2, G6 (Thin, Browser-Safe, Domain-Native):** Pure 2.5D Canvas2D projection; strictly zero WebGL/Three.js; preserves 100% Wave 1 `Iso3D` compatibility.

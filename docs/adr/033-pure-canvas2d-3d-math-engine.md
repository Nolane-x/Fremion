# ADR-033: Pure Canvas2D 3D Mathematical Engine (`W8-M3`)

- **Status:** Accepted
- **Date:** 2026-12-15
- **Wave:** Wave 8 (Milestone 3)
- **Authors:** Fremion Core Team
- **Related:** `ADR-004`, `ADR-017`, `ADR-031`, `ADR-032`, [docs/ROADMAP.md](../ROADMAP.md)

---

## Context

Multivariable calculus, 3D linear algebra, differential geometry, dynamical systems (e.g. Lorenz attractors), and Platonic/Archimedean polyhedra require true 3D camera projection, depth-sorted surface-piercing geometry, parametric surfaces, tangent planes, and 3D-tracked KaTeX annotations. Under Fremion's Constitutional Law 6 (R5 Anti-Bloat Entry Gate `G2`), introducing WebGL, Three.js, or external 3D runtimes is strictly prohibited — both to avoid GPU driver non-determinism in headless Chrome and to keep `src/index.js` lightweight, 100% browser-safe, and bit-identical across operating systems.

Wave 8 Milestone 3 (`W8-M3`) delivers a pure Canvas2D deterministic 3D mathematical engine across three new browser-safe modules (`72 -> 75` barrel modules).

---

## Decision

### 1. `Camera3D`, 3D Math Primitives & `Viewport3D` (`src/primitives/camera-3d.js`)
- Export finite-validated, `-0 -> 0` normalized 3D vector & 3×3 matrix utilities: `normalizeVec3`, `vec3Add`, `vec3Sub`, `vec3Scale`, `vec3Dot`, `vec3Cross`, `vec3Length`, `vec3Normalize`, `vec3Lerp`, `normalizeMatrix3x3` (accepts 3×3 nested or 9-element flat arrays), `mat3MulVec3`, `mat3Mul`, `mat3Determinant`, `mat3Transpose`, `mat3Inverse`, `parseCssColor3D`, and `shadeColor3D` (two-sided Lambertian + Blinn-Phong specular shading preserving Obsidian contrast).
- `Camera3D` (right-handed Z-up Manim convention, `+z` UP):
  - Gimbal-safe orthonormal basis `getBasis(t)` using `right0 = [-sin(theta), cos(theta), 0]` and `up0 = [-cos(phi)*cos(theta), -cos(phi)*sin(theta), sin(phi)]` — strictly finite with zero pole singularity even at `phi = 0` or `phi = π`, followed by roll `gamma`.
  - Perspective (`focalLength / camDist`) and orthographic projection with `nearClip` visibility gating.
  - Pure-`t` ambient camera rotation (`ambientRotationRate`, `ambientAxis`, `ambientStartTime`, `ambientEndTime`) with ZERO `dt` accumulators for bit-identical chaos-seek invariance (`0 -> 500 -> 120 -> 500`).
  - Seek-invariant `moveCamera(timeline, cameraOrViewport, targets, opts)` supporting `phi`, `theta`, `gamma`, `zoom`, `distance`, `focalLength`, `scalePx`, and `target` (`[x, y, z]`) with optional foley SFX.
- `Viewport3D extends Node`:
  - Owns `camera3d` (with proxy getters/setters for `phi`, `theta`, `gamma`, `zoom`, `distance`, `focalLength`, `scalePx`, `targetX/Y/Z`, `ambientRotationRate`) and `objects3d` (`add3D`, `remove3D`, `clear3D`).
  - Deterministic Painter's sort (`collectSortedDrawItems(t)`): sorts atomic `'face' | 'segment' | 'point' | 'label'` items descending by `(depth - layerBias)` with monotonic `itemIndex` tie-breaking.
  - `pinNodeTo3D(node, pt3OrFn, opts)`: attaches a frame-pure priority-50 `Node` updater that projects static or time-varying 3D points through `Viewport3D.getWorldMatrix()` into `node.parent` local space (tracking `#fm-math-layer` KaTeX `MathExpr` and `TextNode` seamlessly through 3D camera orbits).
  - Overrides `captureInitialState()`, `resetToInitialState()`, `saveState()`, and `restoreState()` to snapshot/restore `camera3d` and all `objects3d`.

### 2. `ThreeDAxes`, `Vector3D`/`Arrow3D`, `Plane3D`, `TangentPlane3D` & `LinearTransform3D` (`src/primitives/three-d-axes.js`)
- `ThreeDAxes`: subdivided X/Y/Z axes (`axisSubdivisions = 16`) and per-cell subdivided XY grid so parametric surfaces cleanly pierce and occlude axes; NFC labels, 3D arrow cones, `c2p3(x, y, z)`, plus `plotSurface()`, `plotCurve3D()`, and `addVector()`.
- `Vector3D` & `Arrow3D`: subdivided shafts (`shaftSubdivisions = 20`) for accurate surface-piercing Painter's sort, true 3D faceted cone arrowheads (`headSegments = 8`), animatable `progress`, and NFC labels.
- `Plane3D` & `TangentPlane3D`: subdivided plane quads (`8x8` default for `Plane3D`, `6x6` for `TangentPlane3D`) plus live central-difference tangent basis (`ru`, `rv`, unit normal `n`) evaluated each frame from `(u0, v0)`.
- `decomposePolar3x3(matrix)` & `interpolateMatrix3x3(from, to, progress, mode)`:
  - Higham-scaled Newton polar iteration $R_{k+1} = \frac{1}{2}(\gamma_k R_k + \gamma_k^{-1} R_k^{-T})$ converging quadratically to `< 1e-12` for non-singular 3×3 matrices.
  - Pole-safe $SO(3)$ axis-angle extraction (handling near-$\pi$ rotations via largest-diagonal column of $R + I$) and Rodrigues reconstruction $R(p) = \exp(p \theta [\hat{u}]_\times)$, ensuring 180° 3D rotations like $R_z(\pi)$ rotate smoothly without collapsing through zero.
- `LinearTransform3D`: single `matrix` or sequential `matrices`, `'polar' | 'linear'` interpolation, transformed 3D parallelepiped (amber `det >= 0` / slate `det < 0`), faint unit reference wireframe, subdivided 3D lattice, and `<= 2` chromatic basis vectors ($\hat{i}$ amber, $\hat{j}$ slate, $\hat{k}$ monochrome white).

### 3. `ParametricSurface3D`, `ParametricCurve3D` (RK4) & `Polyhedron3D` (`src/primitives/surfaces-3d.js`)
- `SURFACE_PRESETS` (`saddle`, `paraboloid`, `torus`, `mobius`, `sphere`, `wave`) & `ParametricSurface3D`: cached 3D mesh grid (`28x28` default) projected once per frame for `< 25 ms/frame` steady-state 1080p performance; `'shaded' | 'wireframe' | 'checkerboard'` modes; `'height'` (Obsidian 2-hue `#60A5FA -> #A1A1AA -> #EAB308`), `'solid'`, and `'monochrome'` color modes; throwing/NaN point guard; animatable `progress`.
- `integrateOde3DRK4(rhsFn, y0, { steps, dt, burnIn })`, `CURVE_3D_PRESETS` (`lorenzAttractor`, `helix`, `trefoilKnot`) & `ParametricCurve3D`: deterministic RK4 solver with overflow/NaN guard, animatable `progress`, and optional depth opacity fade.
- `POLYHEDRON_PRESETS` (`tetrahedron`, `cube`/`hexahedron`, `octahedron`, `dodecahedron`, `icosahedron`, `truncatedIcosahedron`), `computePolyhedronTopology(vertices, faces)`, and `Polyhedron3D`: exact unit-sphere dual & $1/3$-edge-truncation constructions guaranteeing exact `(V, E, F)`, $V - E + F = 2$, planar faces, strictly outward face normals, animatable face `explode`, optional `pentagonFill` accent, and opaque backface culling.

### 4. Barrel, `VisualAuditor` & CI Integration
- Export all three new modules from `src/index.js` (`72 -> 75` browser-safe modules, `>= 76` static dependency graph files).
- Wire `Viewport3D` across all 6 `VisualAuditor` touchpoints: `SAFE_MARGIN_ERROR_TYPES`, `collectNodeChromaticColors` (inspecting all `objects3d` color fields), `CANVAS_TEXT_TYPES`, `TRACKED_NUMERIC_PROPS` (`phi`, `theta`, `gamma`, `explode`, `zoom`, `distance`, `targetX`, `targetY`, `targetZ`, `focalLength`, `scalePx`), `auditVisualMomentum` (recognizing `ambientRotationRate !== 0` and animated `objects3d` while still flagging truly static 3D viewports), and `buildSceneObjectWrapperSource` inline Chrome imports.
- Update `test/index.barrel.test.js` (`75` modules, `>= 76` static graph) and `.github/workflows/ci.yml` (`visited.size < 76` + `test/w8m3.three-d-engine.test.js` in `linux-integration`).

### 5. R5 Scope Gate Checklist (`G1`–`G6`)
- **G1 (Core Contract Purity):** Zero changes to core `Stage`, `Timeline`, `Node`, or `Camera` contracts.
- **G2 (Zero Heavy Dependencies):** Pure Canvas2D JS ESM — zero WebGL, zero Three.js, zero `node:*` in `src/index.js`.
- **G3 (Strict Determinism):** Pure-`t` ambient rotation and snapshot/restore verified bit-identical under chaos-seek (`0 -> 500 -> 120 -> 500`).
- **G4 (Visual QA Compliance):** `<= 2` chromatic accents enforced in `VisualAuditor`, WCAG contrast `>= 3.0:1` strokes & `>= 4.5:1` text verified in real Headless Chrome.
- **G5 (Audio & Bilingual NFC):** NFC-normalized labels and `moveCamera` foley SFX support.
- **G6 (Opaque-Box Verification):** Comprehensive unit, topology, polar decomposition, Painter's sort, `< 25 ms/frame` Chrome draw benchmark, and 2-pass `runVisualAudit` verification in `test/w8m3.three-d-engine.test.js`.

---

## Verification

- `node --check` on all new and modified `.js` files.
- `node --test test/w8m3.three-d-engine.test.js` (unit + Chrome CDP benchmark + 2-pass `runVisualAudit`).
- `node --test test/index.barrel.test.js test/primitives.iso3d.test.js test/qa.visual-auditor.test.js test/w7m1.ci-hygiene.test.js`.

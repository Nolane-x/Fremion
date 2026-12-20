# ADR-040: Pure-Canvas2D Indexed `Mesh3D` Engine & Secure Pure-JS `SvgMobject` (`W9-M4`)

- **Status:** Accepted
- **Date:** 2026-12-20
- **Wave:** Wave 9 (Milestone 4)
- **Authors:** Fremion Core Team
- **Related:** `ADR-033`, `ADR-037`, `ADR-038`, `ADR-039`, [docs/ROADMAP.md](../ROADMAP.md)

---

## Context

Educational STEM and visual explainer productions frequently need rich 3D geometric solids (extruded logos/diagrams, revolved surfaces, smooth subdivided surfaces, Wavefront `.obj` models, cel-shaded/fresnel/textured materials, and 3D shape morphs) alongside full vector SVG artwork whose constituent shapes can be addressed and animated individually (`Write`, `Create`, `LaggedStartMap`, `node.animate`) — all without violating Fremion's Constitutional Law #6 (zero WebGL, zero Three.js, zero external XML/SVG npm packages, 100% browser-safe & integer-frame deterministic).

Wave 9 Milestone 4 (`W9-M4`) adds two browser-safe pure-JS ESM modules (`85` barrel modules, `visited.size >= 86`):
1. `src/primitives/mesh-3d.js` — High-performance Pure-Canvas2D Indexed 3D Mesh Engine (`Material3D`, `Mesh3D`, Loop & Catmull-Clark subdivision, `extrude2D`, `revolve2D`, `deform`, `morph3D`, parametric factories, Wavefront `.obj` parser).
2. `src/primitives/svg-mobject.js` — Secure Pure-JS Full SVG Document Parser & Per-Path Animatable Mobject (`sanitizeSvgXml`, `parseSvgTransform`, `parseSvgDocument`, `SvgMobject` extending `Group`).

---

## Decision

### 1. Indexed `Mesh3D` & `Material3D` Engine (`src/primitives/mesh-3d.js`)
- **`Material3D` (`MATERIAL_SHADERS`, `PROCEDURAL_TEXTURES`):**
  - 6 validated shaders (`'flat'`, `'lambert'`, `'phong'`, `'toon'`, `'fresnel'`, `'wireframe'`), throwing `RangeError` on unknown shader names.
  - 4 deterministic procedural UV textures (`'checker'`, `'stripes'`, `'grid'`, `'noise'`) backed by `deriveSeed` / deterministic 2D lattice value noise (zero `Math.random()`).
  - Zero-allocation scalar shading path `_evaluateFaceColorScalar(...)` alongside public `evaluateFaceColor(normal, viewDir, lightDir, uvCenter, opts)`, `sampleTexture(u, v)`, `snapshotState()`, `restoreSnapshot()`, and `copy()`.
- **`Mesh3D` (100% `Viewport3D.add3D(...)` compatible):**
  - Compact `Float64Array` vertex storage (`[x0,y0,z0,...]`) with `getVertex`, `setVertex`, `getVertexCount`, `getVertices`, optional `Float64Array` per-vertex `uvs`, and validated indexed `faces` (`face.length >= 3`, bounds-checked, duplicate-checked).
  - Pre-allocated reusable `Float64Array` / `Uint8Array` scratch buffers (`_worldVerts`, `_projX`, `_projY`, `_projZ`, `_projVis`) in `collectDrawItems(renderCtx, out)` keeping steady-state 2,000-face projection & shading well under `< 25 ms/frame`.
  - Exact **Loop** (triangulated odd/even weights with boundary crease rules) and **Catmull-Clark** (face/edge/vertex points producing smooth all-quad manifold meshes) subdivision via `mesh.subdivide({ scheme, levels, maxFaces })`, enforcing `1 <= levels <= 4` and `maxFaces <= 12000`.
  - `mesh.deform(fn)` / `mesh.deformInPlace(fn)`, `Mesh3D.interpolate(meshA, meshB, alpha)`, and seek-invariant `morph3D(timeline, meshA, meshB, opts)` supporting both exact same-topology interpolation and deterministic ray-surface projection correspondence across different topologies.
  - 2D-to-3D generators: `extrude2D(pathOrPoints, opts)` (ear-clipping concave polygon triangulation, side quads, outward normals, optional quarter-circle bevel rings, UVs) and `revolve2D(profilePointsOrPath, opts)` (lathe with pole welding, optional end caps, UVs).
  - Watertight parametric factories (`Mesh3D.box`, `Mesh3D.sphere`, `Mesh3D.cylinder`, `Mesh3D.cone`, `Mesh3D.torus` + named helpers `create*Mesh`) and strict Wavefront `.obj` parser (`parseObjMesh` / `Mesh3D.fromOBJ` supporting `v`, `vt`, `vn`, `f` with `v/vt/vn`, `v//vn`, negative relative indices, `#` comments, `o`/`g` groups, and loud bounds/empty-mesh validation).

### 2. Secure Pure-JS Full SVG Parser & `SvgMobject` (`src/primitives/svg-mobject.js`)
- **Zero-Dependency Security Sanitizer (`sanitizeSvgXml`):**
  - Pure-JS XML/SVG tokenizer (zero `DOMParser` dependency — identical behavior in Node & Browser).
  - Loudly rejects `<!DOCTYPE` / `<!ENTITY` (XXE / Billion Laughs), `<script>` / `<iframe>` / `<object>` / `<embed>` / `<foreignObject>` / `<audio>` / `<video>`, inline `on*` event handlers (quoted and unquoted), `javascript:` / `vbscript:` / `data:text/html` URIs (after XML entity decoding), and ALL remote `http://` / `https://` / `//` / `ftp://` / `ws://` references in `href` / `xlink:href` / `src` / `url(...)`.
  - Enforces deterministic caps (`maxBytes = 2_000_000`, `maxNodes = 4000`, `maxUseDepth = 16`, `maxUseExpansions = 1000`) and `<use>` / gradient `href` cycle detection (`A -> B -> A` throws loudly).
  - Strips harmless `<?xml ...?>`, XML comments, `<metadata>`, `<title>`, and `<desc>`.
- **Full SVG Feature Coverage (`parseSvgTransform`, `parseSvgDocument`):**
  - Full SVG 1.1 transform list (`matrix`, `translate`, `scale`, `rotate(deg[,cx,cy])`, `skewX`, `skewY`) composed hierarchically down `<g>` / `<use>` / shapes and baked into exact cubic Bézier coordinates.
  - All 7 vector primitives (`<path>`, `<rect>` with `rx`/`ry`, `<circle>`, `<ellipse>`, `<line>`, `<polyline>`, `<polygon>`), `<defs>`/`<use>`, `<linearGradient>` & `<radialGradient>` (including `objectBoundingBox` / `userSpaceOnUse`, `stop-opacity`, and `href` inheritance) converted directly into Fremion's `linearGradient()` / `radialGradient()` descriptors, full presentation attribute + inline `style` inheritance, and `viewBox` fitting & centering.
- **`SvgMobject` (extends `Group`):**
  - Mounts every parsed leaf shape as an individually addressable `VectorPath` child (`getPaths()`, `getPath(idOrIndex)`, `getViewBox()`, isolated `copy(opts)`), seamlessly supporting `Write`, `Create`, `FadeIn`, `LaggedStartMap`, `node.animate`, `setColor`, and `setStroke`.

### 3. `VisualAuditor` & Barrel Integration
- `src/index.js` re-exports all public symbols from `mesh-3d.js` and `svg-mobject.js` with zero symbol collisions (`85` browser-safe modules, `visited.size >= 86`).
- `src/qa/visual-auditor.js` registers `SvgMobject` in `CONTAINER_ONLY_TYPES`, exempts sibling paths within the same `SvgMobject` from intra-illustration pairwise overlap while preserving external overlap/clipping/safe-margin/accent checks, accounts for `Mesh3D` material colors inside `Viewport3D` chromatic checks, and tracks `Mesh3D.position`/`scale` in `auditVisualMomentum`.

---

## Verification

- `node --check` on all new and modified `.js` files.
- Pure-Node unit suite `test/w9m4.mesh3d-svg.test.js` (CI-wired in `unit-matrix`) covering all 6 shaders, 4 procedural textures, Loop & Catmull-Clark subdivision & cap enforcement, `extrude2D`/`revolve2D`, `deform`/`morph3D` seek invariance, `.obj` parsing, `< 25 ms/frame` 2,000-face benchmark, full SVG parsing/transforms/gradients/animation, and all XXE/XSS/SSRF/cycle/DoS security vectors.
- Chrome integration suite `test/w9m4.mesh3d-svg.integration.test.js` (CI-wired in `linux-integration`, zero overlap with `unit-matrix`) verifying real Headless Chrome rendering, pixel-level shader/animation differences, and `runVisualAudit` (`0` errors).
- Regression verification across `test/w8m3.three-d-engine.test.js`, `test/index.barrel.test.js`, and `test/w7m1.ci-hygiene.test.js`.

# ADR-037: General Mobject Tree, Deep Copy Isolation, Unified `zIndex` (`local` | `global`), `setStyle` Inheritance + Canvas2D Gradients, 2D `reflect`, and Fluent Vector-Direction Layout (`W9-M1`)

- **Status:** Accepted
- **Date:** 2026-12-16
- **Wave:** Wave 9 (Milestone 1)
- **Authors:** Fremion Core Team
- **Related:** `ADR-015`, `ADR-029`, `ADR-031`, `ADR-033`, [docs/ROADMAP.md](../ROADMAP.md)

---

## Context

Wave 8 (`ADR-031`–`ADR-036`) established Fremion's reactive mathematical engine, pure Canvas2D 3D viewport, geometry booleans, graphs, calculus, and flagship showcase. To close the remaining ergonomic and scene-graph gaps between Manim's general `Mobject` tree and Fremion's core `Node`/`Group`/`Stage` primitives—without breaking Wave 1–8 bit-identical determinism or adding browser-unsafe modules—Wave 9 Milestone 1 (`W9-M1`) elevates the core scene graph directly across existing modules (`src/index.js` preserved at strictly `80` browser-safe ESM modules, zero circular imports, zero static `node:*` imports, zero `Georgia`).

---

## Decision

### 1. General Mobject Tree, Geometric Anchors, `setStyle` Inheritance, `reflect` & Deep Copy Isolation (`src/core/node.js` + Subclass Overrides)
- **Tree Operations on `Node`:**
  - `get submobjects()` & `getSubmobjects()` returning non-aliasing shallow copies of `this.children`.
  - `getFamily({ includeSelf = true, withPointsOnly = false } = {})` performing deterministic cycle-safe pre-order deduplicated traversal; `withPointsOnly: true` filters strictly to nodes carrying geometric segments/points.
  - `addToBack(...nodes)` prepending nodes in order before existing children, detaching from prior parents cleanly, and rejecting self/ancestor cycles with `RangeError`.
  - Variadic `remove(...nodes)` and `clear()` detaching `parent = null` and recursively clearing `_stage = null` (`_detachStage()`) across every removed subtree so `Scene.remove()` / `FadeOut(remover: true)` never leave dangling stage pointers.
- **Geometric Anchor Queries (`world = true` default):**
  - `getCenter`, `getEdgeCenter`, `getCorner`, and `getCriticalPoint` supporting both string directions (`'top'`, `'bottom'`, `'left'`, `'right'`, `'up'`, `'down'`, `'tl'`/`'ul'`, `'tr'`/`'ur'`, `'bl'`/`'dl'`, `'br'`/`'dr'`, `'center'`) and 2D numeric direction vectors (`[dx, dy]`, `{ x, y }`).
- **`zIndex` Safety & Cascading:**
  - Replace all unsafe `a.zIndex - b.zIndex` sorts in `src/core/node.js` and `src/core/stage.js` with finite-guarded `safeZIndex(a) - safeZIndex(b)`.
  - Add `Node.setZIndex(z, { family = true } = {})` validating finite `z` and propagating across `getFamily()`.
- **`setStyle` Inheritance & Convenience Chainables:**
  - `Node.setStyle(style, { family = true } = {})` validating and applying `fill`, `stroke`, `strokeWidth`, `opacity`, `fillOpacity`, `strokeOpacity`, `color`, `lineDash`, `lineCap`, `lineJoin`, `glowBlur`, and `glowColor` across `this` (and descendants when `family: true`), deep-cloning gradient descriptors and `lineDash` arrays per node so siblings never alias mutable state.
  - Convenience chainables: `setColor(color, opts)`, `setFill(fill, { opacity, family })`, `setStroke(stroke, { width, opacity, family })`, `setOpacity(opacity, { family })`.
- **2D Reflection (`reflectPoint2D`, `reflectNode`, `Node.prototype.reflect`, `VectorPath.prototype.reflect`):**
  - Export `reflectPoint2D(pt, pointOrLineA, maybeB)` from `src/core/node.js` and `reflectNode(node, pointOrLineA, maybeB)` from `src/core/layout.js` supporting axis strings (`'x' | 'y'`), two-point lines `(A, B)`, and single-point inversion.
  - `Node.prototype.reflect` applies exact affine reflection $F_\theta R(\phi) S(s_x, s_y) = R(2\theta - \phi) S(s_x, -s_y)$ for lines and $(-s_x, -s_y)$ for point inversion, guaranteeing exact double-reflection involution (`< 1e-6 px`).
  - `VectorPath.prototype.reflect` reflects cubic Bézier control points directly in local space while preserving positive `scaleX > 0 && scaleY > 0`.
- **Deep Copy & Subclass Isolation (`Node.copy(opts)` / `Node.deepCopy(opts)`):**
  - `copy({ deep = true, copyUpdaters = false, cloneSignals = false, id = null } = {})` and `deepCopy(opts)` create independent subclass instances with cleared `parent = null`, `_stage = null`, non-colliding IDs, optional updater cloning (independent `regOrder`), and configurable `Signal`/`ValueTracker` sharing (`cloneSignals: false`) vs cloning (`cloneSignals: true`).
  - Subclass overrides guarantee zero DOM, cache, or state aliasing:
    - `VectorPath.copy()` / `VectorPath.clone()` (`src/primitives/vector-path.js`): deep-clones `segments`, `subpathBreaks`, `closedSubpaths`, gradient `fill`/`stroke`, morph alignments, and `children` when `deep: true`.
    - `MathExpr.copy()` (`src/primitives/math-expr.js`): clones LaTeX/macros/parts/styles and resets all DOM handles (`_domElement`, `_contentElement`, `_partElements`, `_styledPartEls`, `_writeLeafEls`, `_fmClipWrappers`) to `null`/empty before re-preparing for the clone's ID.
    - `TextNode.copy()` (`src/primitives/text-node.js`): clones text, spans, gradient paints, and typography with cleared layout/measure caches.
    - `AlwaysRedraw.copy()` (`src/core/always-redraw.js`): clones `_builderFn`/`_keyFn` with `_hasBuiltOnce = false`, `_lastKey = undefined`, `_protectedChildren = null`, and empty `children` so the clone rebuilds independently on demand.
    - `Viewport3D.copy()` & `Camera3D.copy()` (`src/primitives/camera-3d.js`): deep-clones `camera3d` and `objects3d` cleanly while preserving intra-viewport references.

### 2. Fluent Vector-Direction Layout (`src/core/node.js` & `src/core/layout.js`)
- Zero circular ESM imports: `src/core/node.js` never imports `src/core/layout.js`; core spatial methods live directly on `Node` (`moveTo`, `shift`, `nextTo`, `alignTo`, `toEdge`, `toCorner`, `scaleAboutPoint`, `rotateAboutPoint`, `reflect`) and `Group` (`arrange`, `arrangeInGrid`), and `src/core/layout.js` delegates its standalone functions cleanly to them.
- Full support for both string directions and 2D numeric direction vectors (`[1, 0]`, `[-1, 0]`, `[0, -1]`, `[0, 1]`, `[-1, -1]`, `{ x, y }`) across `nextTo`, `alignTo`, `arrange`, `toEdge`, and `toCorner`.
- `arrangeInGrid` enhanced with `colAlignments`, `rowAlignments`, and `flowOrder: 'row' | 'col'` (default `'row'`).

### 3. Stage Unified `zIndexMode: 'local' | 'global'` (`src/core/stage.js`)
- Add validated `Stage` option `zIndexMode: 'local' | 'global'` (default `'local'` for 100% Wave 1–8 backward compatibility; throws `RangeError` on invalid values).
- Under `'global'`, flatten traversable descendants across transparent non-stacking-context containers (`Group`, `Stack`, `FlexRow`, `FlexCol`, `AlwaysRedraw`) while respecting stacking-context boundaries (`opacity < 1`, `clipRect`, `clipShape`, `blendMode !== 'source-over'`, `glowBlur > 0`, `ShutterMotionBlur`, `ZoomedLens`, custom `render()`).
- Sort deterministically by `(layerPass, parallax [world pass], safeZIndex, treeOrder)` identically across both Canvas2D `renderFrame()` and DOM `#fm-math-layer` `_syncMathLayer()`.

### 4. Serializable Canvas2D Gradients, Timeline Interpolation & `VisualAuditor` Parity
- Export `linearGradient`, `radialGradient`, `isGradientDescriptor`, and `resolveCanvasPaint` from `src/primitives/vector-path.js` with loud validation (`stops.length >= 2`, offsets in `[0, 1]`, valid CSS colors, `r0 >= 0`, `r1 > 0`, `units: 'objectBoundingBox' | 'userSpaceOnUse'`) and graceful fallback to first stop color on minimal mock contexts.
- Resolve gradient paints in `VectorPath.draw()` (plus `strokeOpacity` support) and `TextNode.draw()`.
- Support smooth, chaos-seek-invariant gradient-to-gradient and solid-to-gradient interpolation in `Timeline` (`src/core/timeline.js`), `blendColor()` / `indicate()` (`src/primitives/manim-animations.js`), and `morph()` (`src/primitives/vector-path.js`).
- Update `VisualAuditor.collectNodeChromaticColors()` (`src/qa/visual-auditor.js`) to extract and count every gradient stop color on both `fill` and `stroke` so gradients obey Obsidian's `<= 2` chromatic accent law.

---

## Verification

- `node --check` on all modified/new `.js` files (`src/core/{node,layout,always-redraw,stage,timeline}.js`, `src/primitives/{vector-path,text-node,math-expr,camera-3d,manim-animations}.js`, `src/qa/visual-auditor.js`, `test/w9m1.mobject-tree.test.js`, `test/index.barrel.test.js`).
- `node --test test/w9m1.mobject-tree.test.js` (pure-Node, zero Chrome, wired into `.github/workflows/ci.yml` `unit-matrix`).
- Regression suites: `test/index.barrel.test.js` (`80` browser-safe modules), `test/core.node.test.js`, `test/core.node-group-bounds.test.js`, `test/core.layout.test.js`, `test/core.stage.test.js`, `test/core.timeline.test.js`, `test/primitives.vector-path.test.js`, `test/qa.visual-auditor.test.js`, `test/w7m1.ci-hygiene.test.js`, `test/w8m1.reactivity-animations.test.js`.

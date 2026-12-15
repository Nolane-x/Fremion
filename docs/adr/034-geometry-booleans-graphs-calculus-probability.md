# ADR-034: `NumberLine`, `GeometryKit` (Planar-Arrangement 2D Booleans), `MathGraph`/`DiGraph`, `CalculusKit` & `SampleSpace` (`W8-M4`)

- **Status:** Accepted
- **Date:** 2026-12-15
- **Wave:** Wave 8 (Milestone 4)
- **Authors:** Fremion Core Team
- **Related:** `ADR-011`, `ADR-031`, `ADR-032`, `ADR-033`, [docs/ROADMAP.md](../ROADMAP.md)

---

## Context

Educational mathematics and computer science visualizations frequently require 1D number lines and probability intervals, Euclidean constructions with arbitrary-angle braces and robust 2D polygon boolean operations (Venn diagrams, geometric cutouts, symmetric differences), interactive graph theory with deterministic layouts and synchronized adjacency matrices, Fourier epicycle decomposition, live secant-to-tangent limit demonstrations, fractional-order Taylor polynomial approximations, and 3Blue1Brown-style Bayes conditional probability area partitions.

Wave 8 Milestone 4 (`W8-M4`) adds five 100% browser-safe, strictly deterministic pure-JS ESM modules (`75 -> 80` barrel modules, `>= 81` static dependency graph files) without introducing any external computational geometry or graph libraries (R5 Gate `G2`).

---

## Decision

### 1. `NumberLine` & `UnitInterval` (`src/primitives/number-line.js`)
- `NumberLine extends Node`: arbitrary-angle (`angle` rad) 1D mathematical axis supporting `'linear'` and `'log'` scales (`logBase`, `xRange: [min, max, step?]`), elongated ticks (`numbersWithElongatedTicks`, `longerTickMultiple`), exclusions/inclusions, custom `tickFormatter`, NFC labels, and a `<= 200` tick safety cap preventing infinite loops on tiny steps.
- Exact `n2p(val)` / `numberToPoint(val)` and `p2n(px, py)` / `pointToNumber(px, py)` projection along the rotated axis, exact rotated `getLocalBounds()`, and `{ attach: true | false }` helpers `addMarker(val, opts)` and `highlightInterval(a, b, opts)` (with hollow `openStart`/`openEnd` endpoint rings) compatible with `AlwaysRedraw`.
- `UnitInterval extends NumberLine`: specialized `[0, 1]` interval with step `0.2`, `decimalPlaces: 1`, elongated `[0, 0.5, 1]` ticks, and `includeTip: false`.

### 2. `GeometryKit` & Planar-Arrangement 2D Polygon Booleans (`src/primitives/geometry-kit.js`)
- **Pure Euclidean Solvers:** `computeCircumcircle(a, b, c)`, `computeIncircle(a, b, c)` (throwing `RangeError` on collinear/degenerate points), `computePerpendicularFoot(p, a, b)`, `computeLineIntersection(a1, a2, b1, b2, { segmentOnly })`, `polygonSignedArea(ring)`, and `pointInPolygon(pt, rings, { rule: 'evenodd' | 'nonzero' })`.
- **Euclidean Primitives:** `Angle`, `RightAngle`, `ArcBetweenPoints`, `Sector`, `Annulus` (2-subpath outer CCW + inner CW punching a clean hole with zero radial seam), `RegularPolygon`, `StarPolygon`, `DashedLine`, and `BraceBetweenPoints` (arbitrary-angle Manim curly brace with exact `getTip()` and NFC label).
- **Snapped Planar-Arrangement + Winding-Number 2D Polygon Booleans (`booleanUnion`, `booleanIntersection`, `booleanDifference`, `booleanExclusion`, `Cutout`):**
  1. Accepts closed `VectorPath`s (via `flattenPathToPolylines`, honoring `getLocalMatrix()` when `applyTransform !== false`), single rings, or multi-ring arrays.
  2. Finds all pairwise proper crossings, T-junctions, collinear overlaps, and endpoint contacts; splits and clusters vertices via a deterministic spatial hash grid (`snapTol`) with snap-rounding vertex-on-edge split passes and degree-1 pruning.
  3. Builds a planar half-edge arrangement sorted by outgoing `atan2`, traces minimal bounded faces (`next = sharpest left`), attaches negative-area hole cycles to their smallest strictly-enclosing positive face (guarded against floating-point ULP reverse-sum drift), and computes guaranteed strictly-interior probe points via widest horizontal-scanline midpoints across each face's outer + hole boundaries.
  4. Classifies faces against `(inA, inB)` for `union`, `intersection`, `difference`, and `exclusion`, dissolves internal edges shared by two kept faces, stitches boundary half-edges into maximal non-crossing simple loops (with clockwise pinch-vertex resolution), and returns a multi-subpath `VectorPath` with `meta.booleanOp`, `meta.booleanRings`, and `meta.booleanArea`.
  5. `Cutout(mainShape, holes, opts)` chains `booleanDifference` cleanly across one or more hole shapes (callable both directly and with `new`).

### 3. `MathGraph` & `DiGraph` with Live `MatrixNode` Sync (`src/primitives/math-graph.js`)
- `MathGraph extends Node` (undirected) and `DiGraph extends MathGraph` (directed, with arrowheads and symmetric quadratic curves on bidirectional `(u, v)` + `(v, u)` pairs).
- Six deterministic layouts: `'spring'` (Mulberry32 `createPrng(seed)` Fruchterman-Reingold + minimum-separation nudge), `'circular'`, `'tree'`, `'bipartite'`, `'grid'`, and `'custom'`.
- Six pure deterministic algorithms returning `{ ..., steps }`: `runBfs`, `runDfs`, `runDijkstra` (throws `RangeError` on negative weights), `runMst` (Kruskal's MST on undirected graphs), `runTopoSort` (Kahn's lexicographic toposort on `DiGraph`, throws `RangeError` on cycles), and `runGreedyColoring`.
- Seek-invariant Timeline animations (`animateTraversal`, `animateLayoutMorph`) and live `MatrixNode` sync (`toAdjacencyMatrix()`, `bindAdjacencyMatrix(matrixNode)` attaching a frame-pure priority-40 updater mapping active/visited edges to `matrixNode.cellHighlights`).

### 4. `CalculusKit` (`src/primitives/calculus-kit.js`)
- `computeDft2D(points, maxHarmonics)` & `FourierEpicycles`: exact signed-frequency complex DFT $c_k = \frac{1}{N} \sum_{n=0}^{N-1} z_n e^{-2\pi i k n / N}$ sorted descending by amplitude, with pure seek-invariant evaluation from `progress` and `numHarmonics`.
- `SecantSlopeGroup` & `createSecantSlopeGroup(axes, fn, opts)` (`{ attach: true | false }`): renders secant line, Δx/Δy dashed triangle, endpoints, and optional slope pill, smoothly converging to exact central-difference derivative when `|dx| < 1e-6` with zero `0/0` NaN.
- `computeTaylorCoeffs(fn, center, maxOrder, opts)` & `TaylorApproximation`: exact explicit `derivatives` or optimal-step Richardson central finite differences, with smooth continuous fractional `order` blending $P_{\lfloor o \rfloor}(x) \to P_{\lceil o \rceil}(x)$.

### 5. `SampleSpace` (`src/primitives/sample-space.js`)
- 3Blue1Brown-style unit probability square with plain JSON-cloneable hierarchical partition tree (`divideVertically`, `divideHorizontally`, `subdivide`, `setDivisionWeights`, seek-invariant `animateWeights`, animatable `divisionProgress`), exact `getTotalArea() === 1.0`, Obsidian 2-hue washes, NFC labels auto-sized/hidden when a leaf box is `< 38x24 px`, and query API (`getParts`, `getPart`, `getPartBounds`, `getPartArea`, `getTotalArea`).

### 6. Barrel, 6-Point `VisualAuditor` & CI Wiring
- Re-export all 5 modules from `src/index.js` (`75 -> 80` browser-safe modules, `>= 81` static graph files).
- Wire all W8-M4 classes across all 6 `VisualAuditor` touchpoints (`TEXT_CONTRAST_TYPES`, `SAFE_MARGIN_ERROR_TYPES`, `collectNodeChromaticColors`, `CANVAS_TEXT_TYPES`, `TRACKED_NUMERIC_PROPS` adding `dx`/`order`/`numHarmonics`/`divisionProgress`, and `buildSceneObjectWrapperSource`), plus `findAxesAncestor` support for `NumberLine`/`UnitInterval` and `SecantSlopeGroup` sibling-curve exemption on shared `Axes`.
- Update `test/index.barrel.test.js` (`80` modules, `>= 81` static graph) and `.github/workflows/ci.yml` (`visited.size < 81` + `test/w8m4.geometry-graphs-calculus.test.js` in `linux-integration`).

---

## Verification

- `node --check` on all new and modified `.js` files.
- `node --test test/w8m4.geometry-graphs-calculus.test.js` (including 120+ Mulberry32-seeded 2D polygon boolean Inclusion-Exclusion stress cases, chaos-seek invariance, live `MatrixNode` sync, DFT/Taylor precision, Bayes `SampleSpace` exact area sums, and 4 real Headless Chrome CDP 2-pass `runVisualAudit` showcases).
- `node --test test/index.barrel.test.js test/qa.visual-auditor.test.js test/w7m1.ci-hygiene.test.js test/w8m2.linear-complex-matrix.test.js`.

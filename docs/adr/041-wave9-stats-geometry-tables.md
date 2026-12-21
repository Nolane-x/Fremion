# ADR-041: Analytical Probability Distributions, Statistical Plots, Extended GeometryKit & KaTeX `MathTable` (`W9-M5`)

- **Status:** Accepted
- **Date:** 2026-12-20
- **Wave:** Wave 9 (Milestone 5)
- **Authors:** Fremion Core Team
- **Related:** `ADR-031`, `ADR-034`, `ADR-037`, `ADR-040`, [docs/ROADMAP.md](../ROADMAP.md)

---

## Context

Data-driven math, probability, statistics, calculus, and geometry explainers need high-precision analytical probability distributions (PDF/PMF, CDF, Quantiles), visual statistical plots (`DistributionPlot`, `BoxPlot`, `ViolinPlot`), sign-consistent area shading and gradient Riemann rectangles on `Axes`, extended Euclidean solvers (`computeConvexHull`, circle intersections, `reflectPoint`) with declarative seek-invariant geometry updaters (`bindMidpoint`, `bindPerpendicularFoot`, `bindCircumcircle`, `bindIncircle`, `bindLineIntersection`), and a true KaTeX `MathTable` mounting live `MathExpr` cells in `#fm-math-layer` — all 100% browser-safe, zero external dependencies, and integer-frame deterministic.

Wave 9 Milestone 5 (`W9-M5`) adds **1 new browser-safe module** (`src/primitives/stats-plots.js`, bringing the barrel from `85` → `86` modules, `visited.size >= 87`) and extends `src/primitives/axes.js`, `src/primitives/geometry-kit.js`, `src/primitives/table.js`, `src/index.js`, and `src/qa/visual-auditor.js`.

---

## Decision

### 1. Analytical Distributions & Statistical Plots (`src/primitives/stats-plots.js`)
- **Special Math (`< 1e-12` accuracy):**
  - `logGamma(z)` (Lanczos $g = 7, n = 9$ with reflection formula for $z < 0.5$).
  - `erf(x)` and `erfc(x)` (Cody rational Chebyshev approximation, `< 1e-14` relative error without tail cancellation).
  - `regularizedIncompleteGamma(a, x)` (series for $x < a + 1$, modified Lentz continued fraction for $x \ge a + 1$).
  - `regularizedIncompleteBeta(x, a, b)` (symmetry transform + modified Lentz continued fraction).
- **8 Exact Distributions (`DISTRIBUTION_NAMES`, `createDistribution`):**
  - Continuous: `normal` (Acklam rational quantile + Halley refinement), `studentT`, `chiSquare`, `exponential`, `beta`, `uniform`.
  - Discrete: `binomial` (log-gamma PMF & incomplete-beta CDF safe for large $n$), `poisson` (log-gamma PMF & incomplete-gamma CDF safe for large $\lambda$).
  - Loud `RangeError`/`TypeError` validation on unknown names, invalid parameters, or out-of-range probabilities.
- **Visual Primitives (extending `Group` with `revealProgress` & isolated `copy()`):**
  - `DistributionPlot`: renders continuous PDF/CDF curves or discrete PMF bars on an internal or external `Axes`, supports `shadedRegions` (including $-\infty / +\infty$ tails with exact `getRegionProbability(region)`), vertical reference `markers`, and NFC Vietnamese/English labels.
  - `computeBoxStats(values)` & `BoxPlot`: exact Tukey five-number summary (`min`, `q1`, `median`, `q3`, `max`, `iqr`, `mean`, 1.5×IQR whiskers, `outliers`, notch CI) supporting multi-series, `vertical` / `horizontal` orientation, `notched`, `showMean`, and `showOutliers`.
  - `ViolinPlot`: reuses `computeSilvermanBandwidth` and `evaluateKde` directly from `src/primitives/live-histogram.js` to render symmetric mirrored Gaussian KDE contours with optional embedded IQR box and median marker.

### 2. `Axes.getArea` & `Axes.getRiemannRectangles` (`src/primitives/axes.js`)
- `Axes.plot()` records `_fn` and `_xRange` on the returned `VectorPath` so `getArea()` and `getRiemannRectangles()` accept either a plotted curve or a raw function `fn(x)`.
- **`Axes.getArea(graphOrFn, opts)`:** supports `boundedGraph`, `splitSignColors`, bisected crossing-root partitioning (eliminating bowtie self-intersection artifacts between crossing curves), and exact Simpson-rule `.getExactArea()` (`{ signed, unsigned }`) preserved across `copy()`.
- **`Axes.getRiemannRectangles(graphOrFn, opts)`:** supports `dx` (validated `> 0`) or `count`, `inputSampleType` (`'left' | 'right' | 'center' | 'midpoint'`), `boundedGraph`, multi-stop `colors` array or `GradientDescriptor` interpolation, `widthScaleFactor`, and returns `RiemannGroup` with `.getRiemannSum()`.

### 3. Extended `GeometryKit` (`src/primitives/geometry-kit.js`)
- **Pure Solvers:** `computeConvexHull` (Andrew's monotone chain $O(n \log n)$ CCW, rejecting collinear/degenerate `< 3`-vertex inputs), `computeCircleLineIntersection` (`segmentOnly`, sorted along ray `p1 -> p2`), `computeCircleCircleIntersection` (deterministic `(x, y)` ordering, rejecting identical circles), and `reflectPoint` (point, axis `'x'`/`'y'`, or line).
- **Mobject Classes (extending `VectorPath`, preserving subclass identity in `copy()`):** `Polygon` (`getVertices`, `setVertices`, `getArea`, `getPerimeter`, `getCentroid`, `isConvex`), `ConvexHull` (`updateFromPoints`, accepting points or `Node`s), `Circumcircle` (`center`, `radius`, `getCenterPoint`, `setPoints`), and `Incircle`.
- **Declarative Seek-Invariant Geometry Updaters (`priority = opts.priority ?? 50`):** `bindMidpoint`, `bindPerpendicularFoot`, `bindCircumcircle`, `bindIncircle`, and `bindLineIntersection`. Each reads live anchor coordinates in target parent space on every frame evaluation, gracefully hides degenerate states (collinear points / parallel lines) while restoring visibility when valid, and returns `{ stop(), updater }`.

### 4. Enhanced `Table` & KaTeX `MathTable` (`src/primitives/table.js`)
- **Backward-Compatible `Table` Enhancements:** validated `colAligns` (`'left' | 'center' | 'right'`), `includeOuterLines`, `includeVerticalLines`, strict bounds-checked `getCell(row, col)`, `getHeaderCell(col)`, `getRow(row)`, `getCol(col)`, `clearHighlight(row, col)`, and isolated `copy(opts)`.
- **True KaTeX `MathTable` (extends `Group`):** renders crisp Obsidian rule grid & cell highlights on Canvas2D while mounting real `MathExpr` (or plain `{ text }` `TextNode`) children inside `#fm-math-layer` with column alignment, `getCell`/`getHeaderCell`/`getRow`/`getCol`/`getEntries`, and isolated `copy(opts)` that scopes `\htmlId`s with zero duplicate DOM IDs.

### 5. `VisualAuditor`, Barrel & CI Wiring
- `src/index.js` re-exports all public symbols with zero collisions (`86` browser-safe modules, `visited.size >= 87`).
- `src/qa/visual-auditor.js` updates all touchpoints (`TEXT_CONTRAST_TYPES`, `SAFE_MARGIN_ERROR_TYPES`, `CONTAINER_ONLY_TYPES`, `findAxesAncestor`, `collectNodeChromaticColors`, `buildSceneObjectWrapperSource`, `CANVAS_TEXT_TYPES`, and `walkSetupNodes` `hasMathExpr`).

---

## Verification

- `node --check` on all new and modified `.js` files.
- Pure-Node unit suite `test/w9m5.stats-geometry-tables.test.js` (CI-wired in `unit-matrix`) testing special functions, all 8 distributions, `DistributionPlot`, `BoxPlot`, `ViolinPlot`, `Axes.getArea` (crossing curves, zero bowties) & `getRiemannRectangles`, extended `GeometryKit` solvers/Mobjects/updaters (including seek invariance across degenerate frames), and `Table`/`MathTable` copy isolation & bounds validation.
- Chrome integration suite `test/w9m5.stats-geometry-tables.integration.test.js` (CI-wired in `linux-integration`, zero overlap with `unit-matrix`) verifying real Headless Chrome rendering, visible KaTeX `MathTable` cells with zero duplicate DOM IDs, distinct RGB pixels, and `runVisualAudit` (`0` errors).
- Regression verification across `test/primitives.table.test.js`, `test/w8m4.geometry-graphs-calculus.test.js`, `test/index.barrel.test.js`, and `test/w7m1.ci-hygiene.test.js`.

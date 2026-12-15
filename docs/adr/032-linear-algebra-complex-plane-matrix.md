# ADR-032: Linear Algebra v2, `ComplexPlane`, `MatrixNode`, `PolarPlane.plotPolarArea` & `Axes.plotContours` (`W8-M2`)

- **Status:** Accepted
- **Date:** 2026-12-15
- **Wave:** Wave 8 (Milestone 2)
- **Authors:** Fremion Core Team
- **Related:** `ADR-002`, `ADR-015`, `ADR-031`, [docs/ROADMAP.md](../ROADMAP.md)

---

## Context

Linear algebra, complex analysis, multivariable calculus, and polar integration are foundational pillars of 3Blue1Brown-caliber STEM explainers. Prior to `W8-M2`, Fremion provided `Axes`, `PolarPlane`, `LinearTransformGrid` v1 (single-matrix linear interpolation only), and `computeLinearEigenmodes` (`src/primitives/vector-field-2d.js`), but lacked:

1. Exact 2x2 polar decomposition (`M = R(theta) * S`) for singularity-free matrix interpolation (e.g., 180-degree rotation without collapsing through the zero matrix at `p = 0.5`), sequential matrix composition, live eigenvector/eigenline overlays, and orientation-aware determinant parallelograms.
2. A dedicated `ComplexPlane` with finite-validated complex arithmetic, pole-safe conformal grid warping (`z^2`, `z^3`, `e^z`, `1/z`, `z + 1/z`, Möbius transforms), and `{ attach: false }` `AlwaysRedraw`-safe complex curve/point/vector helpers.
3. A pure Canvas2D editorial `MatrixNode` with exact layout geometry, brackets (`square`, `round`, `pipes`, `double-pipes`, `curly`, `none`), augmented dividers, deterministic Gauss-Jordan RREF step generation, and seek-invariant dot-product & chained elementary row-operation animations.
4. Filled polar area regions (`PolarPlane.plotPolarArea`) and multi-level iso-contours (`Axes.plotContours`) compliant with Obsidian's strict `<= 2` chromatic accent budget.

Wave 8 Milestone 2 (`W8-M2`) delivers all four pillars across `72` browser-safe barrel modules (`70 -> 72`).

---

## Decision

### 1. `ComplexPlane` & Complex Arithmetic (`src/primitives/complex-plane.js`)
- Export finite-validated complex arithmetic: `normalizeComplex` (`{ re, im }`, `[re, im]`, finite number, or string `'2+3i'`, `'-i'`, `'i'`, `'3.5-0.25i'`, `'-4'`), `complexAdd`, `complexSub`, `complexMul`, `complexDiv` (overflow-safe Smith scaling, throws `RangeError` on division by zero), `complexPow` (exact binary exponentiation for integer powers + principal branch for real/complex powers), `complexExp`, `complexLog`, `complexSin`, `complexCos`, `complexAbs`, `complexArg`, `complexConj`, `formatComplexLabel` (NFC normalized, `-0 -> 0`), and `COMPLEX_MAPS` (`square`, `cube`, `exp`, `reciprocal`, `joukowsky`, `mobius(a, b, c, d)`).
- `ComplexPlane extends Axes`:
  - Imaginary y-axis ticks (`i`, `2i`, `-i`, `-2i`), `n2p`/`numberToPoint`, `p2n`/`pointToNumber`, optional polar reference circles/spokes (`showPolarGrid`, `polarRadiusStep`, `polarAngleStepDeg`).
  - Live conformal warping (`complexMapFn`, `mapProgress`, `showBackgroundGrid`, `transformedGridColor`, `gridSubdivisions`, `poleThreshold`, `maxMappedRadius`) with midpoint-checked pole-safe discontinuity splitting so `1/z`, Joukowsky, and Möbius poles never produce NaN spikes or viewport-spanning lines.
  - Seek-invariant `animateComplexMap(timeline, fnOrPreset, opts)` with overridden `captureInitialState()` / `resetToInitialState()` preserving initial function references across arbitrary seeks.
  - Plot helpers (`plotComplexCurve`, `plotComplexPoints`, `drawComplexVector`, `mapComplexPoint`) supporting `{ attach: true }` default and `{ attach: false }` for zero-leak `AlwaysRedraw` usage.

### 2. `MatrixNode` & Linear Algebra Animations (`src/primitives/matrix-node.js`)
- Export validated numeric helpers: `matrixMultiply`, `matrixDeterminant` (partial-pivoting Gaussian elimination), `matrixTranspose`, `matrixTrace`, and `computeRrefSteps` (deterministic Gauss-Jordan elimination returning `{ rref, steps, rank, pivots }`).
- `MatrixNode extends Node`:
  - Pure Canvas2D editorial renderer (`square`, `round`, `pipes`, `double-pipes`, `curly`, `none`), optional `augmentedCol` dashed divider, auto-measured or explicit `cellWidth >= 24`, NFC `rowLabels`/`colLabels`, live `cellHighlights`, `rowHighlights`, `colHighlights`, `rowXOffsets`, `rowYOffsets`, `cellOpacities`.
  - Exact query API: `getLocalBounds()`, `getBracketsBounds()`, `getEntries()`, `getRows()`, `getColumns()`, `getCellCenter(r, c)`, `getCellWorldCenter(r, c)`, `getRowBounds(r)`, `getColumnBounds(c)`, `getDeterminant()`, `cloneEntries()`.
- Seek-invariant timeline animations:
  - `animateMatrixDotProduct` & `animateMatrixMultiply`: row-major cell-by-cell sweep (`matA` row in amber `#EAB308`, `matB` col in slate `#60A5FA`, `matOut` cell reveal with per-cell `'tick'` foley cues).
  - `animateRowOperation` (`swap`, `scale`, `add`): pure chronological replay over `Timeline._resetAllTargets()`, enabling arbitrarily many chained RREF steps on the same `MatrixNode` with 100% seek invariance and zero mutation drift.

### 3. `LinearTransformGrid` v2, `PolarPlane.plotPolarArea` & `Axes.plotContours` (`src/primitives/axes.js`)
- Export `decomposePolar2x2(matrix)` (`M = R * S` with `||R*S - M|| < 1e-10` for `det > 0` and `det < 0`, clean singular fallback) and `interpolateMatrix2x2(fromMatrix, toMatrix, progress, mode = 'linear' | 'polar')`.
- Upgrade `LinearTransformGrid` (100% backward compatible):
  - Sequential composition `matrices: [M1, M2, ...]`, `interpolation: 'linear' | 'polar'`, `getComposedMatrix(stageCount)`, `getDeterminant(progress)`, `getEigenmodes()`.
  - Monochrome dashed eigenlines + scaled eigenvector arrows (`showEigenlines`, `showEigenvectors`) via `computeLinearEigenmodes` from `./vector-field-2d.js`.
  - Determinant unit-square parallelogram (`showDeterminantArea`, `showDeterminantLabel`): amber fill/stroke for `det >= 0`, slate fill/stroke + clipped diagonal hatch lines for `det < 0` (strictly 2-hue Obsidian compliance — zero 3rd crimson hue).
  - Custom deformed `vectors` (`addVector`) and `regions` (`addRegion`).
- Add `PolarPlane.plotPolarArea(rFn, opts)` supporting inner radius `rInnerFn`, `thetaRange`, `samples`, `{ attach: false }`.
- Add `Axes.plotContours(fn, opts)` supporting explicit `levels` array or integer auto-level count, monochrome (`#52525B -> #A1A1AA -> #F5F5F7`) or 2-hue Obsidian `'accent'`/`'cool-warm'` alpha-modulated `#60A5FA`/`#A1A1AA`/`#EAB308` ramp (at most 2 distinct chromatic `#rrggbb` hexes in `VisualAuditor`), optional midpoint `showLabels: true`, and `{ attach: false }`.

### 4. Barrel, `VisualAuditor` & CI Integration
- Re-export `./primitives/complex-plane.js` and `./primitives/matrix-node.js` in `src/index.js` (`70 -> 72` browser-safe modules).
- Register `ComplexPlane` and `MatrixNode` across all `VisualAuditor` touchpoints (`TEXT_CONTRAST_TYPES`, `SAFE_MARGIN_ERROR_TYPES`, `collectNodeChromaticColors`, `CANVAS_TEXT_TYPES`, inline Chrome wrapper imports) and extend `LinearTransformGrid` chromatic accounting.
- Update `test/index.barrel.test.js` (`72` modules, `>= 73` static graph files) and `.github/workflows/ci.yml` (`visited.size < 73` + `test/w8m2.linear-complex-matrix.test.js` in `linux-integration`).

### 5. R5 Scope Gate Checklist (`G1`–`G6`)
- **G1 (Core Contract Purity):** Zero breaking changes to `Axes`, `PolarPlane`, `LinearTransformGrid`, `Stage`, or `Timeline`.
- **G2 (Zero Heavy Dependencies):** Pure JS ESM (`72` browser-safe barrel modules, zero static `node:*`).
- **G3 (Strict Determinism):** Chaos-seek (`0 -> 200 -> 50 -> 200 -> 0`) verified bit-identical across `ComplexPlane`, `MatrixNode` chained RREF, `animateMatrixDotProduct`, and `LinearTransformGrid` v2.
- **G4 (Visual QA Compliance):** Strict `<= 2` chromatic accents (`#EAB308` + `#60A5FA`), monochrome eigenvectors, hatched slate negative determinants, and alpha-modulated 2-hue contours pass `runVisualAudit` with `0` errors.
- **G5 (Audio & Bilingual NFC):** NFC-normalized labels/entries and deterministic `'tick'`/`'click'`/`'whoosh'` foley cues.
- **G6 (Opaque-Box Verification):** Comprehensive unit + real Headless Chrome CDP + `runVisualAudit` suite in `test/w8m2.linear-complex-matrix.test.js`.

---

## Verification

- `node --check` on all new and modified `.js` files.
- `node --test test/w8m2.linear-complex-matrix.test.js`.
- `node --test test/index.barrel.test.js test/primitives.vector-field-2d.test.js test/primitives.annotations.test.js test/primitives.numeric-space-axes.test.js test/w8m1.reactivity-animations.test.js`.

# ADR-006: `DataSeries` — Monochrome Financial OHLC/Candlesticks, Yield, Equilibrium & Compounding

**Status:** Accepted  
**Wave:** Wave 3 (Multi-Domain Thin Composition — Finance & Economics)  
**Target File(s):** `src/primitives/data-series.js`  
**Dependencies:**
- Wave 1 Core & Primitives: `src/core/node.js` (`Node`), `src/core/palette.js` (`PALETTE`, `TYPOGRAPHY`), `src/core/easing.js` (`clamp`, `lerp`, `resolveEasing`), `src/primitives/axes.js` (`Axes`), `src/primitives/table.js` (`Table`), `src/primitives/math-expr.js` (`MathExpr`), `src/primitives/vector-path.js` (`VectorPath`), `src/primitives/text-node.js` (`normalizeNfc`, `resolveFontFamily`)
- Audio & Cross-Cutting: `src/audio/foley.js` (`FOLEY_PRESETS`), `src/index.js`, `test/index.barrel.test.js`, `src/qa/visual-auditor.js`, `src/bridge/excalidraw-codec.js`

---

## 1. Context & Problem Statement

Wave 3 Finance & Economics explainers require monochrome OHLC/candlestick charts, yield curves (normal vs. inverted), supply/demand equilibrium shifts, and compounding growth vs. linear baseline comparisons. Per R3.1 and R5 Entry Gates `G1`–`G6`, `DataSeries` must be implemented strictly as a **thin `Node` composition** over existing Wave 1 `Axes`, `Table`, `MathExpr`, and `VectorPath` primitives—using `#060608` obsidian hierarchy with `#EAB308` / `#F87171` surgical accents, zero external charting libraries, and exact bounds parity.

---

## 2. Comparative Architectural Analysis (Remotion vs. Manim vs. Alan Becker vs. Fremion)

| Dimension | Remotion | Manim | Alan Becker Animation | **Fremion `DataSeries` Decision** |
|---|---|---|---|---|
| **Charting & Coordinates** | React DOM/SVG (`recharts`, `d3-scale`) driven by `useCurrentFrame()`. | `Axes` + `VMobject` rectangles/paths + `ValueTracker` + `dt` updaters. | Kinetic emphasis on key breakpoints, smooth curve draws. | **ADOPT** Thin `Node` composition owning child `Axes` (`c2p`/`p2c`/asymptote-safe `plot`), optional child `Table`, and optional child `MathExpr`. |
| **Color & Density Discipline** | Often multi-hue dashboards or bright red/green candles on white. | Black canvas, custom strokes, no built-in editorial table layout. | Clean figure-ground isolation. | **ADOPT** Median-Lab `#FFFFFF`/`#A1A1AA` monochrome series + surgical `#EAB308` (breakout/equilibrium/compounding) & `#F87171` (bearish/inverted/contraction) (`G4`). |
| **Seek Determinism** | Frame-indexed `interpolate()`. | `dt` updaters drift on backward scrub. | Pose-to-pose keyframes. | **ADOPT** Pure frame-evaluated `drawProgress`, `shiftProgress`, and `highlightIndex` (`G3`). |

**Rationale:** Delegating coordinate transforms, grid ticks, asymptote clipping, tabular rules, and KaTeX typesetting to `Axes`, `Table`, and `MathExpr` avoids duplicating ~600 lines of axis/table/math code (`G1`, `G6`) while ensuring consistent typography and `VisualAuditor` bounds.

---

## 3. Exact API & Option Contracts

### 3.1 Module Exports (`src/primitives/data-series.js`)
*(Note: helper names are chosen to avoid any collision with existing `src/index.js` exports `Axes`, `NumberPlane`, `RiemannGroup`, `normalizeNfc`, etc.)*
```js
export const DATA_SERIES_MODES = Object.freeze([
  'candlestick',
  'ohlc',
  'yield-curve',
  'supply-demand',
  'compounding',
]);

export class DataSeries extends Node { ... }
export function computeOhlcStats(candles) { ... }
export function solveSupplyDemandEquilibrium(supply, demand) { ... }
export function evaluateCompounding(principal, rate, t, compoundingsPerPeriod = Infinity) { ... }
```

### 3.2 `new DataSeries(opts = {})` Constructor Contract
Inherits all standard `Node` options (`id, x, y, scaleX, scaleY, rotation, opacity, visible, parallax, zIndex, glowColor, glowBlur, blendMode, clipRect, meta`) with `idPrefix: 'data_series'`.

| Option | Type | Default | Description |
|---|---|---|---|
| `mode` | `'candlestick'\|'ohlc'\|'yield-curve'\|'supply-demand'\|'compounding'` | `'candlestick'` | Active domain visualization mode (throws `RangeError` if unknown). |
| `width` / `height` | `number` / `number` | `960` / `520` | Plot dimensions forwarded to composed child `this.axes`. |
| `xRange` / `yRange` | `[min, max, step?] \| null` | `null` (auto) | Auto-derived with `10%` vertical padding from `data` when omitted, else validated. |
| `xScale` / `yScale` | `'linear' \| 'log'` | `'linear'` | Passed directly to `Axes`. |
| `xLabel` / `yLabel` | `string` | `''` / `''` | Axis labels normalized via `.normalize('NFC')`. |
| `showGrid` | `boolean` | `true` | Passed to `Axes`. |
| `tickFormatter` | `((v, axis) => string) \| null` | `null` | Passed to `Axes`. |
| `data` | `Array \| object` | `[]` / mode default | Mode payload: candles (`[{ x?, label?, open, high, low, close, highlight? }]`), yield (`{ points, comparePoints? }`), supply-demand (`{ supply, demand, shiftedSupply?, shiftedDemand?, supplyLabel?, demandLabel?, showEquilibrium?, showSurplus? }`), or compounding (`{ principal, rate, years, compoundingsPerPeriod, compareRate?, showLinearBaseline? }`). |
| `bullColor` | `string` | `PALETTE.inkPure` | Hollow/bright bullish candle or rising series (`#FFFFFF`). |
| `bearColor` | `string` | `PALETTE.accentCoral` | Bearish candle color (`#F87171`; or `#52525B` for pure monochrome). |
| `wickColor` | `string` | `PALETTE.inkMuted` | High-low wick / OHLC stem stroke (`#A1A1AA`). |
| `curveColor` | `string` | `PALETTE.inkPure` | Primary curve stroke (`#FFFFFF`). |
| `secondaryColor` | `string` | `PALETTE.accentAmber` | Shifted curve, continuous compounding, equilibrium marker, or breakout highlight (`#EAB308`). |
| `negativeColor` | `string` | `PALETTE.accentCoral` | Inverted yield highlight or contraction shift (`#F87171`). |
| `accentColor` | `string` | `PALETTE.accentAmber` | Primary highlight accent (`#EAB308`). |
| `strokeWidth` | `number` | `2.5` | Curve/OHLC stroke width (px). |
| `drawProgress` | `number` | `1` | Animatable `[0, 1]` reveal progress for candles/curves. |
| `shiftProgress` | `number` | `0` | Animatable `[0, 1]` transition for `'supply-demand'` shift or `'yield-curve'` `comparePoints` morph. |
| `highlightIndex` | `number` | `-1` | Index of emphasized candle/point (`-1` = none). |
| `table` | `object \| null` | `null` | Optional `{ headers, rows, position?: 'right'\|'bottom', gap?: 40, ...tableOpts }` mounting child `this.table = new Table(...)` strictly outside `this.axes` bounds (`overlap === 0`). |
| `formula` | `object \| null` | `null` | Optional `{ latex, position?: 'top'\|'top-left'\|'top-right'\|'bottom', gap?: 20, insideAxes?: false, fontSize?: 30, color?: PALETTE.inkPure, renderGate? }` mounting child `this.formula = new MathExpr(...)` strictly outside `this.axes` bounds (`gap >= 16px`, `overlap === 0`; sets `meta: { allowOverlap: true }` only if caller explicitly passes `insideAxes: true`). |

### 3.3 Composed Children & Public Methods
- **`this.axes` (`Axes`)**: Child `Node` positioned at `(0, 0)` (or offset when `table.position === 'right'` so combined layout centers cleanly).
- **`this.table` (`Table | null`)**: Positioned at `axesRight + gap + tableW/2` (`'right'`) or `axesBottom + gap + tableH/2` (`'bottom'`).
- **`this.formula` (`MathExpr | null`)**: Positioned strictly outside `this.axes` bounds by default (`gap >= 16px`, e.g., at `axesTop - gap - formulaH/2` aligned to `'top' | 'top-left' | 'top-right'`, or `axesBottom + gap + formulaH/2` for `'bottom'`) so `VisualAuditor` sibling overlap against `this.axes` and `this.table` is `0` (setting `meta: { allowOverlap: true }` only if the caller explicitly requests `insideAxes: true`).
- **`c2p(x, y) -> { x, y }`** / **`p2c(px, py) -> { x, y }`**: Accounts for `this.axes.x`, `this.axes.y`.
- **`getEquilibrium(shiftProgress = this.shiftProgress) -> { q, p, px, py } | null`**: Solves active supply/demand intersection in domain & pixel space.
- **`getCandleBounds(index) -> { x, y, width, height, openY, closeY, highY, lowY, bullish } | null`**: Exact local bounds of candle `index`.
- **`getLocalBounds() -> { x, y, width, height }`**: Exact union of `this.axes`, `this.table`, and `this.formula`.
- **`attachSfxCues(timeline, opts = {}) -> Timeline`**: Validates `opts.ease` via `resolveEasing()`, schedules staggered `'tick'` cues for candles (`sfxPitchStep = 0.03`) or `'whoosh'`/`'chime'` on equilibrium shift / compounding intersection.

---

## 4. Exact Coordinate, Analytical Math & Bounds Specifications

1. **OHLC / Candlestick Slot Geometry:**
   Given $N \ge 1$ candles over `axes.width`:
   $$w_{\text{slot}} = \frac{\text{axes.width}}{\max(N, 1)}, \qquad w_{\text{body}} = \operatorname{clamp}(0.56\,w_{\text{slot}},\; 4,\; 28), \qquad w_{\text{tick}} = 0.5\,w_{\text{body}}$$
   At `drawProgress` $p \in [0, 1]$, candle $i$ activates with local reveal $r_i = \operatorname{clamp}(p N - i,\; 0,\; 1)$. Bullish (`close >= open`) draws hollow `#060608` fill + `bullColor` border; bearish (`close < open`) draws solid `bearColor` body.
2. **Supply / Demand Equilibrium (`solveSupplyDemandEquilibrium`):**
   Given linear functions $P_s(Q; u) = a_s(u) + b_s(u) Q$ and $P_d(Q; u) = a_d(u) + b_d(u) Q$ interpolated linearly by `shiftProgress` $u \in [0, 1]$ between initial `(supply, demand)` and `(shiftedSupply, shiftedDemand)` (or piecewise linear segments if point arrays are supplied):
   $$Q^*(u) = \frac{a_d(u) - a_s(u)}{b_s(u) - b_d(u)}, \qquad P^*(u) = a_s(u) + b_s(u) Q^*(u)$$
   Guarded by $|b_s(u) - b_d(u)| > 10^{-9}$ (returns `null` if parallel). Curves plot via `this.axes.plot()` with dashed monochrome drop-lines from $(Q^*, P^*)$ to axes.
3. **Compounding Growth (`evaluateCompounding`):**
   $$A(t) = \begin{cases} P e^{r t}, & n = \infty \\ P\left(1 + \dfrac{r}{n}\right)^{n t}, & 1 \le n < \infty \end{cases}, \qquad L(t) = P(1 + r t)$$
   Plotted via `Axes.plot()`, highlighting divergence $A(t) - L(t)$ with `secondaryColor` (`#EAB308`).
4. **Yield Curve:**
   Sorted `(maturity, yield)` pairs map through `Axes.c2p(m, y)`, interpolated by Catmull-Rom cubic Bézier `VectorPath`, and revealed progressively via `path.subcurve(0, clamp(drawProgress, 0, 1))`. If `comparePoints` is provided, point heights interpolate via `lerp(y0, y1, shiftProgress)`.
5. **Exact Bounds (`getLocalBounds()`):**
   Union of `this.axes.getLocalBounds()` shifted by `(this.axes.x, this.axes.y)`, `this.table.getLocalBounds()` shifted by `(this.table.x, this.table.y)` (if mounted), and `this.formula.getLocalBounds()` shifted by `(this.formula.x, this.formula.y)` (if mounted). `getWorldBounds()` and `getScreenBounds()` inherit `Node` affine projection.

---

## 5. Edge Cases & Loud Error Conditions

- `RangeError`: unknown `mode`; candle with non-finite `open/high/low/close`, `high < low`, `high < Math.max(open, close)`, or `low > Math.min(open, close)`; `evaluateCompounding` with `principal < 0`, `compoundingsPerPeriod <= 0`, or `1 + rate / compoundingsPerPeriod <= 0`; log `yScale` with non-positive values (thrown by `Axes`).
- `TypeError`: malformed `data` payload for the selected mode (e.g., non-array candles).
- `Error`: unknown easing preset in `attachSfxCues` (thrown by `resolveEasing()`).
- **Empty Data:** Empty array `[]` renders clean empty `Axes` with zero `NaN`s; `computeOhlcStats([])` returns `{ count: 0, minLow: null, maxHigh: null, startOpen: null, endClose: null, totalReturnPct: 0 }`.

---

## 6. `VisualAuditor`, `ExcalidrawCodec`, Serving & Barrel Compatibility Notes

- **Barrel (`src/index.js`, `test/index.barrel.test.js`):** Add `export * from './primitives/data-series.js';`; update module count (`32 -> 36` across Wave 2 + Wave 3). Exported names (`DataSeries`, `DATA_SERIES_MODES`, `computeOhlcStats`, `solveSupplyDemandEquilibrium`, `evaluateCompounding`) have zero collisions.
- **`VisualAuditor` (`src/qa/visual-auditor.js`):**
  - Add `'DataSeries'` to `SAFE_MARGIN_ERROR_TYPES` (`lines 40-48`) and `CANVAS_TEXT_TYPES` (`lines 2247-2254`).
  - Add `else if (type === 'DataSeries')` branch in `collectNodeChromaticColors` collecting `bullColor`, `bearColor`, `wickColor`, `curveColor`, `secondaryColor`, `negativeColor`, `accentColor`.
  - Note: internal `this.axes`, `this.table`, `this.formula` are children of `DataSeries` (ancestor-descendant pairs are exempted from overlap in `visual-auditor.js:707`), and `this.table`/`this.formula` are positioned outside `this.axes` (`gap >= 16px`) by default so sibling overlap between `axes`, `table`, and `formula` is `0` (while `insideAxes: true`, if explicitly requested by caller, sets `meta: { allowOverlap: true }` on `this.formula`).
  - Add import + destructuring in `buildSceneObjectWrapperSource` (`lines 1333-1387`).
- **`ExcalidrawCodec` (`src/bridge/excalidraw-codec.js`):**
  - Exempt `DataSeries` from child recursion in `sceneToExcalidraw` (`line 1572`, alongside `Axes`, `NumberPlane`, `WaveOptics`) so composed children do not duplicate Excalidraw elements; emit `new DataSeries(...)` in `generateSceneModule`.

---

## 7. Verification Checklist (Constitutional Laws & R5 Entry Gates)

- [x] **Law 1 / G3 (Determinism & Seek-Invariance):** Pure frame evaluation via `drawProgress`, `shiftProgress`, `highlightIndex`; zero `Math.random()` / `dt` state; `0 -> 500 -> 120 -> 500` seek-invariant.
- [x] **Law 2 (Zero Hollow Shells):** Strict validation of candle invariants, compounding rates, `mode`, and `resolveEasing()`.
- [x] **Law 3 / G4 (Obsidian Editorial & Visual QA):** `#060608` palette, monochrome base + `#EAB308`/`#F87171` surgical accents (`<= 2`), exact `getLocalBounds()`, `VisualAuditor` registration.
- [x] **Law 4 / G5 (Vietnamese NFC, Zero `Georgia`, KaTeX):** `.normalize('NFC')` on axis/table labels; KaTeX equations in `#fm-math-layer` via child `MathExpr`; zero `Georgia`.
- [x] **Law 5 / G5 (Motion-Coupled Audio):** `attachSfxCues` binds `'tick'` (staggered), `'whoosh'`, `'chime'`.
- [x] **Law 6 / G1, G2, G6 (Thin, Browser-Safe, Domain-Native):** Composes `Axes` + `Table` + `MathExpr` + `VectorPath`; zero external charting dependencies.

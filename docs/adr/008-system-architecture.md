# ADR-008: `SystemArchitecture` — Packet Pulses, FSM Diagrams, Memory/Turing Tapes & Big-O

**Status:** Accepted  
**Wave:** Wave 3 (Multi-Domain Thin Composition — Technology & Computer Science)  
**Target File(s):** `src/primitives/system-architecture.js`  
**Dependencies:**
- Wave 1 Core & Primitives: `src/core/node.js` (`Node`), `src/core/palette.js` (`PALETTE`, `TYPOGRAPHY`), `src/core/easing.js` (`clamp`, `lerp`, `resolveEasing`), `src/primitives/vector-path.js` (`VectorPath`, `cubicPointAt`, `cubicTangentAt`, `splitCubicAt`, `cubicBounds`), `src/primitives/axes.js` (`Axes`), `src/primitives/text-node.js` (`normalizeNfc`, `resolveFontFamily`)
- Audio & Cross-Cutting: `src/audio/foley.js` (`FOLEY_PRESETS`), `src/index.js`, `test/index.barrel.test.js`, `src/qa/visual-auditor.js`, `src/bridge/excalidraw-codec.js`

---

## 1. Context & Problem Statement

Technology and Computer Science explainers require four recurring idioms: (1) distributed system/pipeline node graphs with animated packet-flow pulse traces along curved connectors, (2) finite-state machine (FSM) diagrams with accepting double-rings, initial entry arrows, and clean teardrop self-loops, (3) `JetBrains Mono` memory arrays / Turing machine tapes with an animatable continuous `headIndex`, and (4) Big-O asymptotic complexity curves plotted via `Axes`. All four must execute identically in pure Node unit tests (no DOM `getPointAtLength`) and Browser/Chrome Canvas2D.

---

## 2. Comparative Architectural Analysis (Remotion vs. Manim vs. Alan Becker vs. Fremion)

| Dimension | Remotion | Manim | Alan Becker Animation | **Fremion `SystemArchitecture` Decision** |
|---|---|---|---|---|
| **Curved Connectors & Pulses** | HTML/CSS boxes + SVG `<path>` calling DOM `getTotalLength()` / `getPointAtLength()`. | `VMobject` graph edges + `MoveAlongPath` + `ShowPassingFlash`. | Tactile glowing packets with crisp arrival sparks. | **ADOPT** Pure-JS cubic Bézier math (`cubicPointAt`, `splitCubicAt`, `cubicBounds`) from `VectorPath`; **REJECT** DOM `getPointAtLength()` (`G1`, Node-test parity). |
| **FSM Self-Loops & Tapes** | Manual SVG `<path>` arc coordinates per state. | Custom `VGroup` polygons + `dt` updaters for tape head motion. | Bold state transitions and step-locked mechanical motion. | **ADOPT** Analytical teardrop self-loop cubic (`from === to`) + declarative `JetBrains Mono` tape with pure frame-evaluated `headIndex`. |
| **Big-O Curves** | External SVG chart libs. | `Axes.plot()` with manual factorial/log clipping. | Dramatic steep growth separation. | **ADOPT** Composed `Axes` (`asymptote-safe` `plot`) with built-in overflow-safe `BIG_O_FUNCTIONS` (`O(1)..O(n!)`). |

**Rationale:** Using `VectorPath` cubic math (`cubicPointAt`, `splitCubicAt`, `cubicBounds`) directly eliminates browser DOM measurement dependencies for connector pulses, guarantees exact `getLocalBounds()` across curved edges and self-loops, and reuses `Axes` for Big-O asymptotic plots.

---

## 3. Exact API & Option Contracts

### 3.1 Module Exports (`src/primitives/system-architecture.js`)
```js
export const SYSTEM_ARCH_MODES = Object.freeze(['architecture', 'fsm', 'tape', 'big-o']);
export const BIG_O_FUNCTIONS = Object.freeze({
  'O(1)': (n) => 1,
  'O(log n)': (n) => (n > 0 ? Math.log2(n) : NaN),
  'O(n)': (n) => n,
  'O(n log n)': (n) => (n > 0 ? n * Math.log2(n) : NaN),
  'O(n^2)': (n) => n * n,
  'O(2^n)': (n) => (n <= 1023 ? Math.pow(2, n) : Infinity),
  'O(n!)': (n) => ..., // iterative product up to 170, Infinity beyond
});

export class SystemArchitecture extends Node { ... }
export function buildConnectorCubic(fromPt, toPt, opts = {}) { ... }
export function evaluatePacketPulse(seg, progress, opts = {}) { ... }
```

### 3.2 `new SystemArchitecture(opts = {})` Constructor Contract
Inherits all standard `Node` options (`idPrefix: 'sys_arch'`).

| Option | Type | Default | Description |
|---|---|---|---|
| `mode` | `'architecture'\|'fsm'\|'tape'\|'big-o'` | `'architecture'` | Mode selector (throws `RangeError` if unknown). |
| `nodes` | `Array<ArchNodeSpec>` | `[]` | `[{ id, label, sublabel?, x, y, width?: 164, height?: 64, radius?: 44, shape?: 'rect'\|'circle'\|'pill', initial?: false, accepting?: false, active?: false, color? }]`. Labels normalized via `.normalize('NFC')`. |
| `edges` / `transitions` | `Array<EdgeSpec>` | `[]` | `[{ id?, from, to, label?, curvature?: 0, selfLoopAngle?: -Math.PI/2, loopRadius?: 40, dashed?: false, active?: false, drawProgress?: 1, color? }]`. |
| `packets` | `Array<PacketSpec>` | `[]` | `[{ id?, edgeId, progress?: null, tStart?: 0, duration?: 1.2, repeat?: false, period?: 1.6, trailLength?: 0.16, radius?: 5, color?: PALETTE.accentAmber }]`. |
| `activeNodeId` | `string \| null` | `null` | Highlighted node/state ID. |
| `activeEdgeId` | `string \| null` | `null` | Highlighted edge/transition ID. |
| `drawProgress` | `number` | `1` | Animatable `[0, 1]` progressive reveal for edges & curves. |
| `cells` | `Array<string\|number>` | `['_', '1', '0', '1', '_']` | (`'tape'` mode) cell contents normalized via `.normalize('NFC')`. |
| `cellWidth` / `cellHeight` | `number` / `number` | `68` / `68` | (`'tape'` mode) cell dimensions (`> 0`). |
| `showAddresses` | `boolean` | `true` | (`'tape'` mode) render hex/decimal address indices below cells. |
| `addressStart` | `number` | `0` | (`'tape'` mode) starting cell address. |
| `addressFormat` | `'hex' \| 'dec'` | `'hex'` | (`'tape'` mode) address display format. |
| `headIndex` | `number` | `0` | (`'tape'` mode) animatable float/int head position across `cells`. |
| `headState` | `string` | `'q0'` | (`'tape'` mode) state badge text (NFC normalized). |
| `headPosition` | `'top' \| 'bottom'` | `'top'` | (`'tape'` mode) read/write head placement relative to tape strip. |
| `headColor` | `string` | `PALETTE.accentAmber` | (`'tape'` mode) head pointer & active cell frame color (`#EAB308`). |
| `width` / `height` | `number` / `number` | `920` / `500` | (`'big-o'` mode) dimensions forwarded to child `this.axes`. |
| `xRange` / `yRange` | `[min, max, step?]` | `[1, 16, 3]` / `[0, 100, 20]` | (`'big-o'` mode) domain forwarded to child `this.axes`. |
| `xLabel` / `yLabel` | `string` | `'n'` / `'T(n)'` | (`'big-o'` mode) NFC labels. |
| `curves` | `Array<string\|CurveSpec>` | `['O(1)', 'O(log n)', 'O(n)', 'O(n log n)', 'O(n^2)']` | (`'big-o'` mode) keys in `BIG_O_FUNCTIONS` or `{ label, fn, color?, strokeWidth? }`. |
| `highlightCurve` | `string \| null` | `null` | (`'big-o'` mode) emphasized curve label. |
| `fontFamily` | `string` | `'mono'` (tape) / `'sans'` (arch/fsm) | Resolved via `resolveFontFamily()` (`JetBrains Mono` for `'tape'`; zero `Georgia`). |
| `fontSize` | `number` | `26` (tape) / `18` (arch) | Label font size (px). |
| `stroke` | `string` | `PALETTE.inkMuted` | Default node/cell border color (`#A1A1AA`). |
| `nodeFill` | `string` | `PALETTE.bgElevated` | Node/cell fill (`#101014`). |
| `textColor` | `string` | `PALETTE.inkPure` | Label text color (`#FFFFFF`). |
| `edgeColor` | `string` | `PALETTE.inkMuted` | Connector stroke color (`#A1A1AA`). |
| `activeColor` | `string` | `PALETTE.accentAmber` | Active node/edge/curve highlight (`#EAB308`). |
| `pulseColor` | `string` | `PALETTE.accentAmber` | Default packet pulse color (`#EAB308`). |
| `secondaryColor` | `string` | `PALETTE.accentSlate` | Secondary highlight/curve accent (`#60A5FA`). |

### 3.3 Public Methods
- **`getNodeById(id) -> ArchNodeSpec | null`**
- **`getEdgeSegment(edgeId) -> [P0, C1, C2, P1] | null`**
- **`getTapeCellPosition(index) -> { x, y, width, height }`**
- **`getLocalBounds() -> { x, y, width, height }`**: Exact bounding rectangle enclosing all mode geometry.
- **`attachSfxCues(timeline, opts = {}) -> Timeline`**: Validates `opts.ease` via `resolveEasing()`, schedules deterministic `'tick'` cues on tape head steps or `'click'`/`'whoosh'` cues on packet/FSM transitions.

---

## 4. Exact Coordinate, Analytical Math & Bounds Specifications

1. **Node Perimeter Anchoring (`from !== to` in `buildConnectorCubic`):**
   Given node centers $A, B$, $\Delta = B - A$, $L = \hypot(\Delta)$, unit chord $\hat{u} = \Delta / L$, normal $\hat{n} = (-u_y, u_x)$:
   - For `'circle'` of radius $R$: exit/entry offset along $\hat{u}$ is $R$.
   - For `'rect'` / `'pill'` of half-extents $(h_w, h_h) = (w/2, h/2)$: ray-AABB exit distance is:
     $$d_{\text{exit}}(\hat{u}) = \min\!\left(\frac{h_w}{\max(10^{-9}, |u_x|)},\; \frac{h_h}{\max(10^{-9}, |u_y|)}\right)$$
   - Anchors: $P_0 = A + d_A \hat{u}$, $P_1 = B - d_B \hat{u}$.
   - With quadratic curvature sagitta $\kappa$ (true curve midpoint deflection at $u = 0.5$): quadratic Bézier control point $M = \frac{P_0 + P_1}{2} + 2\kappa \hat{n}$, yielding exact degree-elevated cubic control points:
     $$C_1 = P_0 + \tfrac{2}{3}(M - P_0) \;\; \left(= P_0 + \tfrac{1}{3}(P_1-P_0) + \tfrac{4}{3}\kappa\hat{n}\right), \qquad C_2 = P_1 + \tfrac{2}{3}(M - P_1) \;\; \left(= P_1 + \tfrac{1}{3}(P_0-P_1) + \tfrac{4}{3}\kappa\hat{n}\right)$$
2. **FSM Teardrop Self-Loop (`from === to`):**
   For state center $C$, radius $R$ (or $\max(w, h)/2$ for rect), loop azimuth $\alpha = \text{selfLoopAngle}$ (default $-\pi/2$), loop radius $r_{\text{loop}}$:
   $$P_0 = C + R(\cos(\alpha - 0.42),\; \sin(\alpha - 0.42)), \qquad P_1 = C + R(\cos(\alpha + 0.42),\; \sin(\alpha + 0.42))$$
   $$d_{\text{ctrl}} = R + 2.2\,r_{\text{loop}}, \qquad C_1 = C + d_{\text{ctrl}}(\cos(\alpha - 0.55),\; \sin(\alpha - 0.55)), \qquad C_2 = C + d_{\text{ctrl}}(\cos(\alpha + 0.55),\; \sin(\alpha + 0.55))$$
   Zero chord-length singularity; exact arrival arrowhead tangent via `cubicTangentAt(seg, 1)`.
3. **Packet Pulse Evaluation (`evaluatePacketPulse`):**
   At frame time $t$:
   - If `packet.progress != null`: $u = \operatorname{clamp}(\text{packet.progress}, 0, 1)$.
   - Else if `packet.repeat`: if $t < t_{\text{start}}$, packet is inactive (`null`); else phase $u = \frac{(t - t_{\text{start}}) \bmod \text{period}}{\text{duration}}$ (visible iff $u \le 1$).
   - Else: $u = \frac{t - t_{\text{start}}}{\text{duration}}$ (visible iff $0 \le u \le 1$).
   Active head `cubicPointAt(seg, u)`, tangent `cubicTangentAt(seg, u)`, luminous tail via `splitCubicAt` over $[\max(0, u - \text{trailLength}), u]$.
4. **Memory / Turing Tape (`mode === 'tape'`):**
   $N = \text{cells.length}$ centered horizontally: cell $i$ center is $x_i = (i - \frac{N-1}{2}) w_{\text{cell}}$. Active head pointer slides smoothly to $x_{\text{head}} = (\text{headIndex} - \frac{N-1}{2}) w_{\text{cell}}$; cell nearest `Math.round(headIndex)` highlights with `headColor` (`#EAB308`).
5. **Big-O Asymptote & Overflow Safety (`mode === 'big-o'`):**
   - `O(log n)` and `O(n log n)` return `NaN` for $n \le 0$ so `Axes.plot()` lifts the pen cleanly at the vertical asymptote.
   - Per `src/primitives/axes.js:267,309,339`, `Axes.plot()` defaults `asymptoteThreshold` to `ySpan * 0.75` (dropping the `4! = 24 -> 5! = 120` step jump early at `n = 4.88, y = 24`) and rejects `!Number.isFinite(y)` in `_isValidY(y)` (dropping the clipped segment past IEEE-754 overflow `n > 170` or `n > 1023`). Therefore, in `'big-o'` mode `SystemArchitecture` MUST pass `{ clip: true, asymptoteThreshold: Infinity }` to `this.axes.plot(...)` and wrap monotonic growth evaluators so overflow (`!Number.isNaN(val) && (!Number.isFinite(val) || val > yMax * 4)`) clamps to a finite sentinel `> yMax` (e.g., `yMax + Math.max(1, ySpan * 0.5)`), allowing `O(2^n)` and `O(n!)` to interpolate and clip smoothly right up to `yMax`.
6. **Exact Bounds (`getLocalBounds()`):**
   - `'architecture'` / `'fsm'`: union of all node shapes (`x ± w/2`, `y ± h/2`, or `±r` + accepting ring), every edge cubic extrema via `cubicBounds(P0, C1, C2, P1)`, and edge label boxes.
   - `'tape'`: `x: [-N*cellWidth/2, +N*cellWidth/2]`, `y` spanning top/bottom head indicator (`±(cellHeight/2 + 44)`) and address row.
   - `'big-o'`: delegates directly to `this.axes.getLocalBounds()`.

---

## 5. Edge Cases & Loud Error Conditions

- `RangeError`: unknown `mode`; `cellWidth <= 0` or `cellHeight <= 0`; `width <= 0` or `height <= 0`; `packet.duration <= 0` or `packet.period <= 0`.
- `Error`: edge or packet referencing non-existent `from`/`to`/`edgeId`; unknown Big-O string key not in `BIG_O_FUNCTIONS`; unknown easing string passed to `attachSfxCues` (via `resolveEasing()`).
- **Empty Payloads:** `nodes: []` or `cells: []` returns `{ x: 0, y: 0, width: 0, height: 0 }` cleanly with zero `NaN`s.

---

## 6. `VisualAuditor`, `ExcalidrawCodec`, Serving & Barrel Compatibility Notes

- **Barrel (`src/index.js`, `test/index.barrel.test.js`):** Add `export * from './primitives/system-architecture.js';`; update module count (`32 -> 36`).
- **`VisualAuditor` (`src/qa/visual-auditor.js`):**
  - Add `'SystemArchitecture'` to `SAFE_MARGIN_ERROR_TYPES` and `CANVAS_TEXT_TYPES`.
  - Add `else if (type === 'SystemArchitecture')` branch in `collectNodeChromaticColors` inspecting `stroke`, `nodeFill`, `textColor`, `edgeColor`, `activeColor`, `pulseColor`, `secondaryColor`, `headColor`, and per-node/edge/packet/curve `color` overrides.
  - Add import + destructuring in `buildSceneObjectWrapperSource` (`lines 1333-1387`).
- **`ExcalidrawCodec` (`src/bridge/excalidraw-codec.js`):**
  - Exempt `SystemArchitecture` from child recursion in `sceneToExcalidraw` (`line 1572`, so `big-o` child `this.axes` does not emit duplicate elements); emit `new SystemArchitecture(...)` in `generateSceneModule`.

---

## 7. Verification Checklist (Constitutional Laws & R5 Entry Gates)

- [x] **Law 1 / G3 (Determinism & Seek-Invariance):** Closed-form `evaluatePacketPulse(seg, u)` & `headIndex` evaluation from frame `t`; zero `dt` state or `Math.random()`; `0 -> 500 -> 120 -> 500` seek-invariant.
- [x] **Law 2 (Zero Hollow Shells):** Throws on unknown `mode`/`Big-O` curve or dangling `from`/`to`/`edgeId`; overflow-safe `O(n!)`/`O(2^n)` and `O(log n)` asymptotes.
- [x] **Law 3 / G4 (Obsidian Editorial & Visual QA):** `#101014` nodes, `#A1A1AA` connectors, `#EAB308`/`#60A5FA` surgical accents (`<= 2`), exact `cubicBounds`-backed `getLocalBounds()`.
- [x] **Law 4 / G5 (Vietnamese NFC, Zero `Georgia`, KaTeX):** `TYPOGRAPHY.mono` (`JetBrains Mono`) for tapes; `.normalize('NFC')` on all labels; zero `Georgia`.
- [x] **Law 5 / G5 (Motion-Coupled Audio):** `attachSfxCues` binds `'tick'` (tape steps) and `'click'`/`'whoosh'` (packet/FSM transitions).
- [x] **Law 6 / G1, G2, G6 (Thin, Browser-Safe, Domain-Native):** Composes `Node`, `VectorPath`, `Axes`, `TextNode`; zero DOM `getPointAtLength()` or external diagramming packages.

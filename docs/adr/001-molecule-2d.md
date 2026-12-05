# ADR-001: `Molecule2D` — 2D Chemistry, Orbitals, Electron Arrows & Stoichiometry

**Status:** Accepted  
**Wave:** Wave 2 (STEM Extension)  
**Target File(s):** `src/primitives/molecule-2d.js`  
**Dependencies:**
- Wave 1 Core & Primitives: `src/core/node.js` (`Node`, `Group`), `src/core/palette.js` (`PALETTE`, `TYPOGRAPHY`), `src/core/easing.js` (`clamp`, `lerp`, `resolveEasing`), `src/primitives/vector-path.js` (`VectorPath`, `cubicPointAt`, `cubicTangentAt`, `cubicBounds`), `src/primitives/math-expr.js` (`MathExpr`), `src/primitives/text-node.js` (`normalizeNfc`, `resolveFontFamily`), `src/primitives/axes.js` (`Axes`), `src/primitives/annotations.js` (`HighlightBox`, `VectorArrow`), `src/primitives/motion-fx.js` (`squashStretch`)
- Audio & Cross-Cutting: `src/audio/foley.js` (`FOLEY_PRESETS`), `src/index.js`, `test/index.barrel.test.js`, `src/qa/visual-auditor.js`, `src/bridge/excalidraw-codec.js`

---

## 1. Context & Problem Statement

Wave 2 requires domain-native Chemistry and Molecular Kinetics visualization (`Molecule2D`): Lewis dot structures, skeletal bond graphs (`single`, `double`, `triple`, `wedge`, `dash`), hybrid atomic orbital lobes (`s`, `p`, `sp`, `sp2`, `sp3`), curved electron-pushing arrows (1e⁻ radical fishhook and 2e⁻ polar arrows), reaction coordinate energy diagrams, and stoichiometric equation balancing synchronized to `MathExpr.getPart()` token boxes. All of these must run strictly in 100% browser-safe Pure JS ESM with integer-frame seek invariance, Obsidian Editorial restraint (`#060608` base, `<= 2` chromatic accents), and NFC Vietnamese/bilingual fidelity.

---

## 2. Comparative Architectural Analysis (Remotion vs. Manim vs. Alan Becker vs. Fremion)

| Dimension | Remotion | Manim (CE / `manim-chemistry`) | Alan Becker Animation | **Fremion `Molecule2D` Decision** |
|---|---|---|---|---|
| **Molecular Graph & Bonds** | Static `<svg>` markup or external RDKit WASM / SmilesDrawer React components. | `VMobject`/`VGroup` reading `.mol`/`.svg` via Python parsers; animated with `Create()`. | High-contrast silhouettes, clean separation, anticipation before bond formation. | **ADOPT** Manim-style cubic Bézier `VectorPath` bonds + progressive draw; **REJECT** RDKit WASM, Python, or external chemistry libraries (`G2`, Law 6). |
| **Electron-Pushing Arrows** | CSS `stroke-dashoffset` or hand-coded SVG paths. | `CurvedArrow` + `ShowPassingFlash`/`Create`. | Dynamic arc traces with crisp arrival impact and directional energy. | **ADOPT** `VectorPath.subcurve(0, electronProgress)` (De Casteljau split) with 2e⁻ full arrowhead & 1e⁻ fishhook barb + `'whoosh'`/`'chime'` SFX. |
| **Stoichiometric Sync** | Manual React layout lacking sub-token bounding boxes. | External `latex` + `dvisvgm` + `TransformMatchingTex`. | Characters/props physically highlighting equation terms. | **ADOPT** `MathExpr.getPart(partId)` `#fm-math-layer` token rects + `#EAB308` `HighlightBox` + `squashStretch` + ascending `'tick'` cues (`G5`). |
| **Reaction Coordinate Plot** | Third-party chart packages (Recharts, Victory, D3). | `Axes.plot()` + `Dot` + stateful `dt` updater. | Clear anticipation climb to peak and snap down to product valley. | **ADOPT** `Axes` (`src/primitives/axes.js`) composition with closed-form bounded piecewise-Gaussian barrier $E(\xi)$ driven by integer-frame `reactionProgress`. |

**Rationale:** Rejecting RDKit/Python/TeXLive preserves `G2` (zero heavy deps) and browser-safe `src/index.js` purity. Reusing `VectorPath.subcurve`, `MathExpr.getPart()`, `Axes`, and `squashStretch` keeps `Molecule2D` deterministic across arbitrary timeline seeks (`0 -> 500 -> 120 -> 500`) and eliminates Canvas/CSS `stroke-dashoffset` rendering discrepancies.

---

## 3. Exact API & Option Contracts

### 3.1 Module Exports (`src/primitives/molecule-2d.js`)
```js
export const BOND_TYPES = Object.freeze(['single', 'double', 'triple', 'wedge', 'dash']);
export const ORBITAL_TYPES = Object.freeze(['s', 'p', 'sp', 'sp2', 'sp3']);

export class Molecule2D extends Node { ... }
export function createReactionCoordinatePlot(opts = {}) { ... }
export function syncStoichiometry(timeline, mathExpr, mappings, opts = {}) { ... }
```

### 3.2 `new Molecule2D(opts = {})` Constructor Contract
Inherits all standard `Node` options (`id, x, y, scaleX, scaleY, rotation, opacity, visible, parallax, zIndex, glowColor, glowBlur, blendMode, clipRect, meta`) with `idPrefix: 'molecule'`.

| Option | Type | Default | Description |
|---|---|---|---|
| `atoms` | `Array<AtomSpec>` | `[]` | `{ id, element, x, y, charge?, lonePairs?, hybridization?, orbitalAngle?, orbitalPhase?, showSymbol?, alwaysShow?, color? }`. `element` & string `charge` normalized via `.normalize('NFC')`. |
| `bonds` | `Array<BondSpec>` | `[]` | `{ id?, from, to, type?, order?, color?, strokeWidth?, aromatic? }`. `order` (`1|2|3`) maps to `'single'|'double'|'triple'` when `type` is omitted. |
| `orbitals` | `Array<OrbitalSpec>` | `[]` | `{ atomId, type, angle?, length?, width?, positiveColor?, negativeColor?, fillOpacity?, opacity? }`. Auto-synthesized if an atom specifies `hybridization`. |
| `electronArrows` | `Array<ArrowSpec>` | `[]` | `{ id?, from, to, electrons?: 1|2, curvature?, color?, strokeWidth?, headSize? }` where `from`/`to` accept `{ atomId }`, `{ bondId }`, or `{ x, y }`. |
| `bondLength` | `number` | `84` | Reference bond length in local px (`> 0`). |
| `bondSpacing` | `number` | `7` | Parallel offset spacing (px) for double/triple bonds. |
| `wedgeWidth` | `number` | `7` | Half-width (px) at the wide end of stereochemical wedges/dashes. |
| `dashCount` | `number` | `6` | Integer `>= 2` dashes for `'dash'` bonds. |
| `atomRadius` | `number` | `18` | Clearance trim radius (px) around visible atom labels. |
| `fontSize` | `number` | `24` | Atom/charge label font size (px). |
| `fontFamily` | `string` | `'sans'` | Resolved via `resolveFontFamily()` (`TYPOGRAPHY.sans`/`mono`; zero `Georgia`). |
| `lonePairRadius` | `number` | `22` | Radial distance from atom center to lone-pair dot pair. |
| `lonePairDotRadius` | `number` | `2.5` | Radius of each Lewis dot (px). |
| `lonePairSpread` | `number` | `7.5` | Tangential distance between the 2 dots in a pair (px). |
| `color` | `string` | `PALETTE.inkPure` | Atom label ink color. |
| `bondColor` | `string` | `PALETTE.ink` | Default bond stroke/wedge fill color. |
| `orbitalColor` | `string` | `PALETTE.accentSlate` | Positive-phase orbital lobe color (`#60A5FA`). |
| `orbitalNegColor` | `string` | `PALETTE.inkDim` | Negative-phase orbital lobe color (`#52525B`). |
| `arrowColor` | `string` | `PALETTE.accentAmber` | Electron-pushing curved arrow color (`#EAB308`). |
| `chargeColor` | `string` | `PALETTE.accentAmber` | Formal charge badge color. |
| `bondStrokeWidth` | `number` | `2.2` | Default bond stroke width (px). |
| `drawProgress` | `number` | `1` | Animatable `[0, 1]` progressive reveal for bonds & lone pairs. |
| `electronProgress` | `number` | `1` | Animatable `[0, 1]` progressive `VectorPath.subcurve` draw for `electronArrows`. |
| `orbitalOpacity` | `number` | `1` | Animatable `[0, 1]` multiplier for orbital lobes. |
| `showHydrogens` | `boolean` | `true` | When `false`, hides uncharged `'H'` atoms unless `alwaysShow: true`. |
| `labelMode` | `'all'|'heteroatoms'|'skeletal'` | `'heteroatoms'` | `'heteroatoms'` hides `'C'` with `>= 2` bonds unless `showSymbol === true`; `'skeletal'` hides `'C'` and implicit `'H'`. |

### 3.3 Public Methods & Helper Contracts
- **`getAtomPosition(atomId) -> { x, y } | null`**: Resolves atom local coordinates.
- **`getBondMidpoint(bondIdOrPair) -> { x, y, angle } | null`**: Accepts `bondId` string or `{ from, to }` pair.
- **`buildElectronArrowPath(arrowSpec) -> VectorPath`**: Constructs cubic Bézier `VectorPath` between resolved endpoints with curvature offset.
- **`getElectronArrowSubcurve(indexOrId, progress) -> VectorPath`**: Returns `buildElectronArrowPath(...).subcurve(0, clamp(progress, 0, 1))`.
- **`animateMechanism(timeline, opts = {}) -> Timeline`**:
  - `opts`: `{ start = 0, bondDuration = 0.8, arrowDuration = 0.6, arrowDelay = 0.1, ease = 'power3.inOut', bondSfx = 'pen', arrowSfx = 'whoosh', completeSfx = 'chime' }`.
  - Validates `opts.ease` via `resolveEasing(ease)`. Schedules `drawProgress: 0 -> 1` with `bondSfx`, then `electronProgress: 0 -> 1` with `arrowSfx`, and finishes with `completeSfx`.
- **`createReactionCoordinatePlot(opts = {})`**:
  - `opts`: `{ width = 760, height = 420, reactantEnergy = 0, activationEnergy = 1.0, productEnergy = -0.35, peakCoord = 0.5, sigma = 0.16, reactantLabel = 'Chất phản ứng', productLabel = 'Sản phẩm', transitionLabel = 'Trạng thái chuyển tiếp ‡', xLabel = 'Tiến trình phản ứng (ξ)', yLabel = 'Năng lượng tự do (G)', reactionProgress = 0, curveColor = PALETTE.inkPure, barrierColor = PALETTE.accentAmber, markerColor = PALETTE.accentAmber, showLabels = true }` (all text `.normalize('NFC')`).
  - Returns `{ group: Group, axes: Axes, curve: VectorPath, barrierArrow: VectorArrow, enthalpyArrow: VectorArrow, marker: Node, evaluateProgress(xi) -> { xi, energy, px, py } }`.
- **`syncStoichiometry(timeline, mathExpr, mappings, opts = {})`**:
  - `mappings`: `Array<{ partId: string, molecule?: Molecule2D, coefficient?: number, scalePulse?: number }>`.
  - `opts`: `{ start = 0, stepDelay = 0.28, holdDuration = 0.55, ease = 'back.out', highlightColor = PALETTE.accentAmber, sfx = 'tick', sfxPitchStep = 0.04, balancedSfx = 'chime', stage = null }`.
  - Returns `{ timeline, highlights: HighlightBox[], sfxCount: number }`.
- **Snapshot & Cache Invariant:** All animatable options (`atoms`, `bonds`, `orbitals`, `electronArrows`, `drawProgress`, `electronProgress`, `orbitalOpacity`) reside on public fields snapshotted by `Node.captureInitialState()`. Derived path/lobe geometry caches live exclusively on `_`-prefixed fields (e.g., `_cachedArrows`, `_cachedOrbitals`, `_lastDigest`).

---

## 4. Exact Coordinate, Analytical Math & Bounds Specifications

1. **Atom Label Clearance Trim:**
   Given atom centers $A=(x_A, y_A)$, $B=(x_B, y_B)$, $L = \hypot(x_B - x_A, y_B - y_A)$, unit vector $\hat{u} = (\frac{x_B - x_A}{L}, \frac{y_B - y_A}{L})$, normal $\hat{n} = (-u_y, u_x)$:
   $$r_A = \text{isLabelVisible}(A) ? \min(\text{atomRadius}, 0.38 L) : 0, \quad r_B = \text{isLabelVisible}(B) ? \min(\text{atomRadius}, 0.38 L) : 0$$
   $$P_A = A + r_A\hat{u}, \qquad P_B = B - r_B\hat{u}$$
   - `'double'`: lines at $\pm \frac{d}{2}\hat{n}$ ($d = \text{bondSpacing}$).
   - `'triple'`: lines at $\{-d, 0, +d\}\hat{n}$.
   - `'wedge'`: filled polygon $[P_A + 1.2\hat{n},\; P_A - 1.2\hat{n},\; P_B - w_{\text{wedge}}\hat{n},\; P_B + w_{\text{wedge}}\hat{n}]$.
   - `'dash'`: for $k = 0 \dots N-1$ ($N = \text{dashCount}$), $u_k = \frac{k}{N-1}$, $C_k = \operatorname{lerp}(P_A, P_B, u_k)$, half-width $w_k = \operatorname{lerp}(1.2, w_{\text{wedge}}, u_k)$, segment $[C_k - w_k\hat{n},\; C_k + w_k\hat{n}]$.
   - Progressive draw: active endpoint $P_{\text{end}}(p) = \operatorname{lerp}(P_A, P_B, \operatorname{clamp}(\text{drawProgress}, 0, 1))$.
2. **Deterministic Lewis Lone-Pair Placement:**
   Collect bond angles $\theta_j = \operatorname{atan2}(y_j - y_A, x_j - x_A)$. When `lonePairs` is an integer $m \in [1, 4]$, construct candidate directions rotated in $90^\circ$ increments from the angle opposite the vector sum $\sum_j (\cos\theta_j, \sin\theta_j)$ (or $\{0, \pi/2, \pi, 3\pi/2\}$ if $0$ bonds), and greedily pick the $m$ angles maximizing $\min_j |\operatorname{wrapAngle}(\theta - \theta_j)|$ in deterministic index order. Dots sit at $C \pm \frac{s_{\text{lp}}}{2}(-\sin\theta, \cos\theta)$ where $C = A + r_{\text{lp}}(\cos\theta, \sin\theta)$.
3. **Hybrid Orbital Cubic Bézier Lobes:**
   Canonical lobe along $+x$ with length $L$ and half-width $W = 0.38 L$:
   - Upper cubic: $[(0,0),\; (0.35 L, W),\; (L, 0.72 W),\; (L, 0)]$.
   - Lower cubic: $[(L,0),\; (L, -0.72 W),\; (0.35 L, -W),\; (0,0)]$.
   Rotated around atom center by $\phi + \theta_k$: `'s'` (circle $r = 0.55 L$), `'p'` ($0, \pi$ alternating phase), `'sp'` (major $L$ at $0$, minor $0.42 L$ at $\pi$), `'sp2'` ($0, 2\pi/3, 4\pi/3$), `'sp3'` (4 tetrahedral 2.5D angles with depth-scaled back-lobes).
4. **Curved Electron-Pushing Arrows via `VectorPath.subcurve`:**
   With $P_0, P_1$, chord $L = \hypot(P_1 - P_0)$, $\hat{n} = (-dy, dx)/\max(10^{-6}, L)$, quadratic control $Q = \frac{P_0 + P_1}{2} + 2\kappa\hat{n}$ converted exactly to cubic:
   $$C_1 = P_0 + \tfrac{2}{3}(Q - P_0), \qquad C_2 = P_1 + \tfrac{2}{3}(Q - P_1)$$
   At progress $p = \operatorname{clamp}(\text{electronProgress}, 0, 1)$, evaluate `arrowPath.subcurve(0, p)` (De Casteljau) and sample tip tangent via `cubicTangentAt(lastSeg, 1)`. `electrons === 2` draws symmetric arrowhead wings ($\pm 26^\circ$); `electrons === 1` (fishhook) draws a single wing on the `(Math.sign(curvature) || 1)` side so `curvature === 0` produces a deterministic barb side.
5. **Reaction Coordinate Energy Barrier (`createReactionCoordinatePlot`):**
   With Gaussian $g(\xi) = \exp\!\left(-\frac{(\xi - \xi^\ddagger)^2}{2\sigma^2}\right)$ ($\sigma > 0$, $\xi^\ddagger = \text{peakCoord} \in (0.05, 0.95)$), define the boundary-zeroed piecewise barrier shape:
   $$\hat{B}_L(\xi) = \frac{g(\xi) - g(0)}{1 - g(0)} \;\; (\xi \in [0, \xi^\ddagger]), \qquad \hat{B}_R(\xi) = \frac{g(\xi) - g(1)}{1 - g(1)} \;\; (\xi \in [\xi^\ddagger, 1])$$
   (falling back to local smoothstep $s^2(3 - 2s)$ if $1 - g(0) < 10^{-12}$ or $1 - g(1) < 10^{-12}$ at extreme $\sigma$), and:
   $$E(\xi) = \begin{cases} \operatorname{lerp}(E_r, E^\ddagger, \hat{B}_L(\xi)), & \xi \le \xi^\ddagger \\ \operatorname{lerp}(E_p, E^\ddagger, \hat{B}_R(\xi)), & \xi > \xi^\ddagger \end{cases}$$
   Guarantees exact endpoints $E(0) = E_r$, $E(1) = E_p$, $E(\xi^\ddagger) = E^\ddagger$, $C^1$-smooth peak ($E'(\xi^\ddagger{}^-) = E'(\xi^\ddagger{}^+) = 0$), and strictly $0 \le \hat{B}(\xi) \le 1$ (zero overshoot above $E^\ddagger$) across all valid `peakCoord` and `sigma > 0`.
6. **Exact Bounds (`getLocalBounds()`, `getWorldBounds()`, `getScreenBounds()`):**
   `getLocalBounds()` computes the exact axis-aligned union over: visible atom label/radius circles, lone-pair dot circles, bond endpoints/wedge corners, every orbital cubic via `cubicBounds()`, and every active `electronArrow` `subcurve(0, p)` cubic via `cubicBounds()` + arrowhead wing endpoints. `getWorldBounds()` and `getScreenBounds()` inherit `Node`'s 4-corner 2D affine matrix projection (`src/core/node.js:243-341`).

---

## 5. Edge Cases & Loud Error Conditions

- `TypeError`: non-array `opts.atoms`, `opts.bonds`, `opts.orbitals`, or `opts.electronArrows` when provided; missing/invalid `timeline` or `mathExpr` (lacking `getPart`) in `syncStoichiometry`.
- `Error`: bond, orbital, or electron arrow referencing unknown `atomId` / `bondId`; self-bond (`bond.from === bond.to`); unknown easing preset passed to `animateMechanism` or `syncStoichiometry` (thrown by `resolveEasing()`).
- `RangeError`: `bondLength <= 0`, `dashCount < 2` or non-integer, `electronArrow.electrons` not in `{1, 2}`, non-finite `atom.x`/`atom.y`, unknown `bond.type` / `orbital.type` / `labelMode`, or reaction coordinate `sigma <= 0` / `peakCoord` outside `(0.05, 0.95)` / `activationEnergy < Math.max(reactantEnergy, productEnergy)`.
- **Degenerate Geometry:** Coincident atoms ($L < 10^{-6}$) or zero-length electron arrow endpoints skip rendering that bond/arrow cleanly without `NaN` propagation; `subcurve(0, 0)` returns empty zero-NaN `VectorPath`.

---

## 6. `VisualAuditor`, `ExcalidrawCodec`, Serving & Barrel Compatibility Notes

- **Barrel (`src/index.js`, `test/index.barrel.test.js`):** Add `export * from './primitives/molecule-2d.js';` to `src/index.js`; update `test/index.barrel.test.js:56` module count (`29 -> 32` after Wave 2, `36` after Wave 3) and assert `Molecule2D`, `createReactionCoordinatePlot`, `syncStoichiometry` exports. Zero static `node:*`, `render`, or `studio` imports.
- **`VisualAuditor` (`src/qa/visual-auditor.js`):**
  - Add `'Molecule2D'` to `SAFE_MARGIN_ERROR_TYPES` (`lines 40-48`) and `CANVAS_TEXT_TYPES` (`lines 2247-2254`).
  - Add `else if (type === 'Molecule2D')` branch in `collectNodeChromaticColors` (`lines 368-444`) collecting `node.color`, `node.bondColor`, `node.orbitalColor`, `node.orbitalNegColor`, `node.arrowColor`, `node.chargeColor`, and per-item `atom.color`, `bond.color`, `orbital.positiveColor`/`negativeColor`, `arrow.color`.
  - Add `import * as Molecule2DMod from '/src/primitives/molecule-2d.js';` and destructuring to `buildSceneObjectWrapperSource` (`lines 1333-1387`).
  - Highlight boxes created by `syncStoichiometry` MUST set `meta: { allowOverlap: true }`.
- **`ExcalidrawCodec` (`src/bridge/excalidraw-codec.js`):**
  - Treat `Molecule2D` as an atomic composite in `sceneToExcalidraw` (preserving `customData.fremion = { nodeType: 'Molecule2D', props: { atoms, bonds, orbitals, electronArrows, ... } }`) and emit `new Molecule2D(...)` in `generateSceneModule`.

---

## 7. Verification Checklist (Constitutional Laws & R5 Entry Gates)

- [x] **Law 1 / G3 (Determinism & Seek-Invariance):** Pure integer-frame `drawProgress`, `electronProgress`, `orbitalOpacity`, `reactionProgress`; zero `Math.random()`, `Date.now()`, `dt` accumulators, or global counters; `_`-prefixed caches only; `0 -> 500 -> 120 -> 500` produces identical geometry & pixel hashes.
- [x] **Law 2 (Zero Hollow Shells):** Explicit `TypeError`/`RangeError`/`Error` on invalid atoms, bonds, orbitals, arrows, easing names, and reaction parameters.
- [x] **Law 3 / G4 (Obsidian Editorial & Visual QA):** `#060608` compatible monochrome ink + `#60A5FA`/`#EAB308` surgical accents (`<= 2`), exact `getLocalBounds()`/`getWorldBounds()`/`getScreenBounds()`, `VisualAuditor` color & margin registration.
- [x] **Law 4 / G5 (Vietnamese NFC, Zero `Georgia`, KaTeX):** `.normalize('NFC')` on all labels, `resolveFontFamily()` strips `Georgia`, stoichiometry equation rendered in `#fm-math-layer` via `MathExpr.getPart()`.
- [x] **Law 5 / G5 (Motion-Coupled Audio):** `animateMechanism` and `syncStoichiometry` emit deterministic `FOLEY_PRESETS` (`'pen'`, `'whoosh'`, `'tick'`, `'chime'`).
- [x] **Law 6 / G1, G2, G6 (Thin, Browser-Safe, Domain-Native):** Composes `Node`, `VectorPath`, `Axes`, `MathExpr`, `HighlightBox`, `squashStretch`; zero Python/RDKit/WASM dependencies; pure chemistry visualization scope.

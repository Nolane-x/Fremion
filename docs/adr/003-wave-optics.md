# ADR-003: `WaveOptics` — Analytical Fraunhofer Interference/Diffraction & Phasor Clocks

**Status:** Accepted  
**Wave:** Wave 2 (STEM Extension)  
**Target File(s):** `src/primitives/wave-optics.js`  
**Dependencies:**
- Wave 1 Core & Primitives: `src/core/node.js` (`Node`), `src/core/palette.js` (`PALETTE`, `TYPOGRAPHY`), `src/core/easing.js` (`clamp`, `resolveEasing`), `src/core/signal.js` (`Signal`, `Computed`), `src/primitives/axes.js` (`Axes`), `src/primitives/text-node.js` (`normalizeNfc`, `resolveFontFamily`)
- Audio & Cross-Cutting: `src/audio/foley.js` (`FOLEY_PRESETS`), `src/index.js`, `test/index.barrel.test.js`, `src/qa/visual-auditor.js`, `src/bridge/excalidraw-codec.js`

---

## 1. Context & Problem Statement

Wave optics and quantum interference explainers require synchronized multi-panel visualizations: (a) an aperture barrier with $N$ slits, (b) animated coherent traveling wavefronts & interfering wave envelopes, (c) an analytical Fraunhofer double/multi-slit interference + single-slit diffraction intensity profile $I(y)$ plotted via `Axes`, and (d) rotating phasor clocks whose vector sum $\|\vec{R}\|^2$ equals $I(y)$ identically. Reactivity across `wavelength`, `slitWidth`, `slitSeparation`, `screenY`, and `phase` must use Fremion's `Signal`/`Computed` reactive graph rather than stateful `dt` updaters.

---

## 2. Comparative Architectural Analysis (Remotion vs. Manim vs. Alan Becker vs. Fremion)

| Dimension | Remotion | Manim | Alan Becker Animation | **Fremion `WaveOptics` Decision** |
|---|---|---|---|---|
| **Intensity Profile** | React + SVG chart library without `Axes.c2p` parity. | `Axes.plot()` with `cos^2 * sinc^2`. | Clean silhouettes & bright nodal contrast. | **ADOPT** `Axes` (`src/primitives/axes.js`) plotting analytical Fraunhofer `cos^2 * sinc^2` with Taylor-series singularity guard $\operatorname{sinc}(0)=1$. |
| **Traveling Wavefronts** | CSS keyframes or SVG `stroke-dashoffset`. | `FunctionGraph` + `dt` updater (drifts on backward seek). | Pulsing rhythmic waves synchronized to impact. | **ADOPT** Pure integer-frame $t$-evaluated Huygens arcs and traveling envelope (`G3`). |
| **Phasor Clocks** | Manual React prop math. | `Vector` arrows + `ValueTracker` + `add_updater(dt)`. | Clear vector chain & resultant peak flash. | **ADOPT** Reactive `Signal`/`Computed` graph (`screenYSignal`, `phaseSignal`, `timeSignal` -> `phasorComputed`) with zero `dt` state (`G1`, `G3`). |

**Rationale:** Coupling `Signal`/`Computed` directly to `Axes` and Canvas2D phasor clocks keeps $\Delta\phi(y)$, $I(y)$, the screen cursor line, and the rotating phasor resultant mathematically locked across any arbitrary frame jump.

---

## 3. Exact API & Option Contracts

### 3.1 Module Exports (`src/primitives/wave-optics.js`)
```js
export class WaveOptics extends Node { ... }
export function sinc(u) { ... }
export function computeFraunhoferIntensity(y, params) { ... }
export function computePhasorVectors(params, t = 0) { ... }
```

### 3.2 `new WaveOptics(opts = {})` Constructor Contract
Inherits all standard `Node` options (`id, x, y, scaleX, scaleY, rotation, opacity, visible, parallax, zIndex, glowColor, glowBlur, blendMode, clipRect, meta`) with `idPrefix: 'wave_optics'`.

| Option | Type | Default | Description |
|---|---|---|---|
| `width` | `number` | `1240` | Total composite panel width (px, `> 0`). |
| `height` | `number` | `540` | Total composite panel height (px, `> 0`). |
| `showBarrier` | `boolean` | `true` | Draw $N$-slit opaque barrier plate. |
| `showWavefronts` | `boolean` | `true` | Draw traveling Huygens wavefront arcs & interference envelope. |
| `showIntensityPlot` | `boolean` | `true` | Render composed `Axes` intensity profile. |
| `showPhasorClock` | `boolean` | `true` | Render rotating phasor vector clock & resultant $\|\vec{R}\|$. |
| `showDiffractionEnvelope` | `boolean` | `true` | Overlay dashed $\operatorname{sinc}^2(\beta)$ single-slit envelope. |
| `plotOrientation` | `'vertical' \| 'horizontal'` | `'vertical'` | `'vertical'`: screen $y$ vertical, $I(y)$ horizontal; `'horizontal'`: screen $y$ horizontal. |
| `slitCount` | `number` | `2` | Integer $N \ge 1$. |
| `wavelength` | `number \| Signal` | `1.0` | $\lambda > 0$. |
| `slitWidth` | `number \| Signal` | `0.45` | Slit width $a \ge 0$ (`0` yields ideal point slits with $F_{\text{diff}} = 1$). |
| `slitSeparation` | `number \| Signal` | `2.2` | Center-to-center spacing $d > 0$ (required when `slitCount >= 2`). |
| `screenDistance` | `number` | `10` | Barrier-to-screen distance $L > 0$. |
| `yRange` | `[number, number]` | `[-12, 12]` | Observation screen coordinate range (`yMax > yMin`). |
| `approximation` | `'exact' \| 'small-angle'` | `'exact'` | Exact $\frac{y}{\sqrt{y^2+L^2}}$ vs paraxial $\frac{y}{L}$. |
| `frequency` | `number` | `1.0` | Angular/temporal frequency scaling $\omega = 2\pi f$ for traveling waves & phasors. |
| `phase` | `number \| Signal` | `0` | Reference phase offset (radians). |
| `screenY` | `number \| Signal` | `0` | Active probe coordinate $y$ on observation screen. |
| `samples` | `number` | `280` | Curve plot sample count (`>= 16`). |
| `barrierColor` | `string` | `PALETTE.inkMuted` | Barrier plate color (`#A1A1AA`). |
| `waveColor` | `string` | `PALETTE.inkMuted` | Monochrome wavefront arc stroke. |
| `envelopeColor` | `string` | `PALETTE.accentSlate` | Traveling envelope / constructive highlight (`#60A5FA`). |
| `intensityColor` | `string` | `PALETTE.accentSlate` | Intensity curve color (`#60A5FA`). |
| `diffractionEnvelopeColor` | `string` | `PALETTE.inkDim` | Dashed diffraction envelope stroke (`#52525B`). |
| `phasorPrimaryColor` | `string` | `PALETTE.inkPure` | Individual slit phasor arrows (`#FFFFFF`). |
| `phasorSecondaryColor` | `string` | `PALETTE.accentSlate` | Secondary tip-to-tail phasor chain (`#60A5FA`). |
| `phasorResultColor` | `string` | `PALETTE.accentAmber` | Resultant phasor $\vec{R}$ & active probe dot (`#EAB308`). |
| `fontFamily` | `string` | `'sans'` | Resolved via `resolveFontFamily()` (zero `Georgia`). |
| `labels` | `object` | `{}` | Optional `{ intensityTitle, phasorTitle, barrierLabel }` normalized via `.normalize('NFC')`. |

### 3.3 Reactive `Signal`/`Computed` Graph, Child `Axes` & Public Methods
- **Signals & Computeds Owned by `WaveOptics`:**
  - `this.wavelengthSignal`, `this.slitWidthSignal`, `this.slitSeparationSignal`, `this.screenYSignal`, `this.phaseSignal`, `this.timeSignal` (each wraps an incoming `Signal` directly if passed, or creates `new Signal(val)`).
  - `this.intensityComputed = new Computed(() => this.evaluateIntensity(this.screenYSignal.value))`
  - `this.phaseDeltaComputed = new Computed(() => this.evaluatePhaseDelta(this.screenYSignal.value))`
  - `this.phasorComputed = new Computed(() => this.getPhasorState(this.timeSignal.value))`
- **Child `Axes` (`this.axes`):**
  - Mounted as a child `Node` positioned in its dedicated sub-panel with `>= 24px` gutters from wavefronts and phasor clock so zero overlap occurs.
- **Public Methods:**
  - `evaluateIntensity(y = this.screenYSignal.value) -> { intensity, interference, diffraction, alpha, beta, sinTheta }`
  - `evaluatePhaseDelta(y = this.screenYSignal.value) -> number`
  - `getPhasorState(t = this.timeSignal.value) -> { phi0, deltaPhi, phasors: Array<{ index, x0, y0, x1, y1, vx, vy, angle, magnitude }>, resultant: { x, y, magnitude, angle }, intensity }`
  - `animateScreenScan(timeline, yFrom, yTo, opts = {}) -> Timeline`:
    - `opts`: `{ start = 0, duration = 1.6, ease = 'power3.inOut', sfx = 'whoosh', peakSfx = 'chime' }`.
    - Validates `opts.ease` via `resolveEasing(ease)` and animates `this.screenYSignal.value` from `yFrom` to `yTo` with deterministic SFX.
  - `getLocalBounds()`, `draw(ctx, t, stage)` (synchronizes `this.timeSignal.value = t` during frame render cleanly).

---

## 4. Exact Coordinate, Analytical Math & Bounds Specifications

1. **Singularity-Free `sinc(u)`:**
   $$\operatorname{sinc}(u) = \begin{cases} 1 - \dfrac{u^2}{6} + \dfrac{u^4}{120}, & |u| < 10^{-4} \\ \dfrac{\sin(u)}{u}, & \text{otherwise} \end{cases}$$
   Guarantees $\operatorname{sinc}(0) = 1$ with $O(u^6)$ accuracy and zero `0/0` `NaN`.
2. **Exact Fraunhofer Interference & Single-Slit Diffraction (`computeFraunhoferIntensity`):**
   $$\sin\theta = \begin{cases} \dfrac{y}{\sqrt{y^2 + L^2}}, & \text{approximation} = \text{'exact'} \\ \dfrac{y}{L}, & \text{approximation} = \text{'small-angle'} \end{cases}$$
   $$\beta = \frac{\pi a \sin\theta}{\lambda}, \qquad \alpha = \frac{\pi d \sin\theta}{\lambda}, \qquad \Delta\phi = 2\alpha$$
   $$F_{\text{diff}} = \begin{cases} 1, & a = 0 \\ \operatorname{sinc}^2(\beta), & a > 0 \end{cases}, \qquad F_{\text{int}} = \begin{cases} 1, & N = 1 \\ \cos^2(\alpha), & N = 2 \\ 1, & N > 2 \;\land\; |\sin\alpha| < 10^{-7} \\ \left(\dfrac{\sin(N\alpha)}{N\sin\alpha}\right)^2, & \text{otherwise} \end{cases}$$
   $$I(y) = F_{\text{int}} \cdot F_{\text{diff}} \in [0, 1]$$
3. **Rotating Phasor Clock & Conservation Identity (`computePhasorVectors`):**
   Let common amplitude $E_k = \frac{1}{N}\operatorname{sinc}(\beta)$, base phase $\phi_0 = -\omega t + \text{phase}$ ($\omega = 2\pi \cdot \text{frequency}$), and per-slit phase:
   $$\phi_k(t) = \phi_0 + \left(k - \frac{N - 1}{2}\right)\Delta\phi, \qquad k = 0, \dots, N-1$$
   $$\vec{e}_k = E_k(\cos\phi_k, \sin\phi_k), \qquad \vec{R} = \sum_{k=0}^{N-1} \vec{e}_k$$
   Tip-to-tail chaining places slit $k$ from $\sum_{j<k}\vec{e}_j$ to $\sum_{j\le k}\vec{e}_j$, and mathematically $\|\vec{R}\|^2 \equiv F_{\text{int}}\cdot F_{\text{diff}} \equiv I(y)$ identically for every $(y, t, N)$!
4. **Traveling Wave Envelope:**
   For barrier-to-screen wavefield, slit $k$ emits circular wavefronts at radii $r_{k,m}(t) = (m + (f t \bmod 1))\lambda_{\text{px}}$ plus a phase-coherent envelope $E_{\text{env}}(u, t) = \sum_k \frac{1}{N} \cos(k_{\text{wave}} r_k - \omega t + \text{phase})$ evaluated purely from frame time `t`.
5. **Exact Bounds (`getLocalBounds()`):**
   `{ x: -this.width * 0.5, y: -this.height * 0.5, width: this.width, height: this.height }` tightly bounding all sub-panels (barrier/wavefronts on left, `this.axes` in middle/right, phasor clock on right) with `>= 24px` gutters. `getWorldBounds()` / `getScreenBounds()` apply exact `Node` 2D affine projection.

---

## 5. Edge Cases & Loud Error Conditions

- `RangeError`: `wavelength <= 0`, `slitWidth < 0`, `slitSeparation <= 0` (when `slitCount >= 2`), `screenDistance <= 0`, `slitCount < 1` or non-integer, `width <= 0`, `height <= 0`, `yRange[1] <= yRange[0]`, `samples < 16`, or unknown `approximation` / `plotOrientation`.
- `TypeError`: non-numeric/non-`Signal` physics arguments evaluating to `NaN` or `Infinity`.
- `Error`: unknown easing string passed to `animateScreenScan` (thrown by `resolveEasing()`).
- **Removable Singularities:** $y = 0$, $a = 0$, and principal maxima $\alpha = m\pi$ ($m \in \mathbb{Z}$) return exact finite `1.0` without `NaN` or `Infinity`.

---

## 6. `VisualAuditor`, `ExcalidrawCodec`, Serving & Barrel Compatibility Notes

- **Barrel (`src/index.js`, `test/index.barrel.test.js`):** Add `export * from './primitives/wave-optics.js';`; update module count (`29 -> 32 -> 36`).
- **`VisualAuditor` (`src/qa/visual-auditor.js`):**
  - Add `'WaveOptics'` to `SAFE_MARGIN_ERROR_TYPES` (`lines 40-48`) and `CANVAS_TEXT_TYPES` (`lines 2247-2254`).
  - Add `else if (type === 'WaveOptics')` branch in `collectNodeChromaticColors` inspecting `barrierColor`, `waveColor`, `envelopeColor`, `intensityColor`, `diffractionEnvelopeColor`, `phasorPrimaryColor`, `phasorSecondaryColor`, `phasorResultColor`.
  - Add import + destructuring to `buildSceneObjectWrapperSource` (`lines 1333-1387`).
  - Note: child `this.axes` is a descendant of `WaveOptics` (ancestor-descendant pairs are exempted from `overlap` in `visual-auditor.js:707`).
- **`ExcalidrawCodec` (`src/bridge/excalidraw-codec.js`):**
  - Exempt `WaveOptics` from child recursion in `sceneToExcalidraw` (`line 1572`, matching `Axes`/`NumberPlane`) so `this.axes` does not emit duplicate Excalidraw shapes; serialize `customData.fremion = { nodeType: 'WaveOptics', props: { ... } }` and emit `new WaveOptics(...)` in `generateSceneModule`.

---

## 7. Verification Checklist (Constitutional Laws & R5 Entry Gates)

- [x] **Law 1 / G3 (Determinism & Seek-Invariance):** Pure `Signal`/`Computed` graph + integer-frame `t`; zero `dt` state or `Math.random()`; `0 -> 500 -> 120 -> 500` seek-invariant.
- [x] **Law 2 (Zero Hollow Shells):** Strict validation of all optical parameters & `resolveEasing`; exact `sinc(0)=1` and principal maxima formulas.
- [x] **Law 3 / G4 (Obsidian Editorial & Visual QA):** Monochrome wavefronts/barrier + `#60A5FA` / `#EAB308` surgical accents (`<= 2`), exact bounds & `VisualAuditor` registration.
- [x] **Law 4 / G5 (Vietnamese NFC, Zero `Georgia`, KaTeX):** `.normalize('NFC')` on labels, `resolveFontFamily()` strips `Georgia`, compatible with sibling `MathExpr` annotations.
- [x] **Law 5 / G5 (Motion-Coupled Audio):** `animateScreenScan` binds `'whoosh'` / `'chime'` deterministic SFX.
- [x] **Law 6 / G1, G2, G6 (Thin, Browser-Safe, Domain-Native):** Composes `Node`, `Signal`, `Computed`, `Axes`; zero external packages.

# ADR-011: Cinema Optics, Variable-Width Ink, Code Diff & Morph Core

**Status:** Accepted  
**Wave:** Wave 4 — Milestone 2 (`W4-M2`: Cinema Visual & Morph Core)  
**Target File(s):**
- New primitives:
  - `src/primitives/ink-stroke.js` (`InkStroke`, `computeVariableWidthStroke`)
  - `src/primitives/transform-matching-math.js` (`TransformMatchingMath`, `matchMathTokens`, `transformMatchingMath`)
  - `src/primitives/code-block.js` (`CodeBlock`, `tokenizeCode`, `patienceDiff`)
  - `src/primitives/contour-morph.js` (`MorphShape`, `flattenPathToPolylines`, `resampleRing`, `alignRingRotation`, `morphPaths`)
  - `src/primitives/cinema-optics.js` (`ImpactFrameFX`, `ShutterMotionBlur`, `ZoomedLens`, `ShowPassingFlash`, `TRANSITION_PRESETS`, `scheduleImpactFrames`, `showPassingFlash`)
- Targeted core/primitive integrations:
  - `src/core/node.js` (`fpsStep`, `fpsPhase`, `quantizeFrame`, `quantizeTime`)
  - `src/core/timeline.js` (per-target `fpsStep` evaluation in `evaluateTime`, applying both tweens & `op.duration === 0` `set()` using quantized `tEff`)
  - `src/core/composition.js` (`TransitionSeries` + `ctx.createTransitionSeries`)
  - `src/primitives/vector-path.js` (optional `mode: 'flubber'` in `VectorPath.setMorphTarget`)
  - `src/index.js`, `src/qa/visual-auditor.js`, `src/render/headless-renderer.js`, `src/bridge/excalidraw-codec.js`

**Dependencies:**
- `src/core/{prng,palette,easing,node,camera,stage,timeline,composition}.js`
- `src/primitives/{vector-path,math-expr,text-node,motion-fx}.js`
- `src/audio/foley.js` (`FOLEY_PRESETS`: `'whoosh'`, `'impact'`, `'subDrop'`, `'tick'`, `'click'`, `'pen'`, `'chime'`)
- `src/qa/visual-auditor.js`, `src/render/headless-renderer.js`, `src/bridge/excalidraw-codec.js`, `src/index.js`, `test/index.barrel.test.js`

---

## 1. Context & Problem Statement

Fremion Waves 1–3 established a deterministic 1080p60 dual-layer engine (`#fm-stage` Canvas2D + `#fm-math-layer` KaTeX DOM) and `W4-M1` ([ADR-010](010-hyper-render-engine.md)) unlocked high-throughput headless rendering. However, direct inspection of `src/core/` and `src/primitives/` reveals five expressive ceilings documented in [WAVE4_DEEP_RESEARCH.md](../WAVE4_DEEP_RESEARCH.md):

1. **Uniform geometric strokes (`VectorPath`):** Lacks variable-width pressure tapering, tip/tail nib shaping, translucent highlighter sweeps, and deterministic organic hand-drawn wobble (`perfect-freehand` / `Rough.js` feel).
2. **Wipe-only equation reveals (`MathExpr`):** `MathExpr.getPart()` already resolves per-token bounds across both browser DOM and Node `__renderToHTMLTree`, yet algebraic transformations cannot animate matched symbols along arcs (`Manim` `TransformMatchingTex` style) across `#fm-math-layer`.
3. **No CS/code visualization primitive:** `SystemArchitecture` handles diagrams/tapes, but there is no offline syntax-highlighted `CodeBlock` with `Motion Canvas`-style Patience Diff line morphing and line focus spotlights.
4. **Segment-splitting morph limitations (`alignPaths`):** `src/primitives/vector-path.js` (`alignPaths`) splits longest segments without arc-length resampling, winding normalization, or cyclic vertex rotation alignment—causing pinching/twisting on arbitrary closed polygons or SVG silhouettes (`flubber` gap).
5. **Missing cinema optics & stepped-framerate cadence:** `motion-fx.js` provides 5 kinetic helpers, but lacks Alan Becker impact frames (`ImpactFrameFX`), Remotion 180° shutter motion blur (`ShutterMotionBlur`), Manim `ZoomedLens` & `ShowPassingFlash`, Johnny Harris/Vox `12fps` stepped animation (`fpsStep`) inside a `60fps` composition, and overlapping `TransitionSeries`.

---

## 2. Comparative Architectural Analysis & Subtle Codebase Tradeoffs

| Deliverable | Reference Systems | **Fremion W4-M2 Decision & Tradeoff Mitigation** |
|---|---|---|
| **`InkStroke`** | `perfect-freehand` `getStroke` + `Rough.js` jitter | **ADOPT** pure-JS variable-width polygon ribbon (`computeVariableWidthStroke`), deterministic `Mulberry32` wobble (`wobbleSeed`), and `'ink' \| 'highlighter'` modes. **Obsidian `#060608` nuance:** on dark `#060608`, CSS/Canvas `'multiply'` vanishes into black; `'highlighter'` MUST default to `'source-over'` (alpha `0.28–0.42`) behind text or `'screen'` rather than `'multiply'`. |
| **`TransformMatchingMath`** | Manim `TransformMatchingTex` (`key_map`, `path_arc`, `isolate`) | **ADOPT** dual-mode `#fm-math-layer` token matching using `MathExpr.getPart()`. **Tradeoff:** KaTeX spans inside `\frac`/`\sqrt` use nested `.katex` CSS classes and `display: inline`; extracting raw spans breaks `\frac` scaling, whereas keeping `sourceExpr`/`targetExpr` as overlapping sibling `Node`s would trigger `VisualAuditor` `overlap` errors at `p = 0.5`. **Solution:** `TransformMatchingMath` owns internal `sourceExpr`/`targetExpr` (`_sourceExpr`, `_targetExpr` not pushed to `stage.root`), renders a unified `#fm-math-layer` DOM container, and applies deterministic CSS `translate`/`scale`/`opacity` per `[data-part]` / `[id]` span during `0 < progress < 1`—guaranteeing exact KaTeX layout at `p = 0` and `p = 1`, zero `<foreignObject>`, and exact Node headless bounds. |
| **`CodeBlock`** | Motion Canvas `Code` (Patience Diff) + Shiki Magic Move | **ADOPT** zero-network pure-JS tokenizer (`js`, `ts`, `py`) + Patience Diff (`patienceDiff`). **Obsidian Accent Budget nuance:** VS Code rainbow themes (5–7 hues) violate `VisualAuditor` `accent-budget` (`<= 2` chromatic hues/frame). **Solution:** default monochrome-editorial palette uses at most 1 chromatic hue (`#60A5FA` keywords) + `#FFFFFF`/`#A1A1AA`/`#52525B` hierarchy, reserving the 2nd chromatic slot for diff `+`/`-` or focus (`#EAB308` / `#14B8A6` / `#F87171`). |
| **`MorphShape` (`contour-morph`)** | `flubber` ring resampling + cyclic alignment | **ADOPT** uniform arc-length ring resampling, signed-area winding normalization, $O(N^2)$ minimum-cost cyclic rotation alignment, and multi-subpath centroid collapse/split. Keeps existing `VectorPath.alignPaths` intact for backward compatibility while exposing `mode: 'flubber'` opt-in. |
| **`ImpactFrameFX`** | Alan Becker 1–2 frame monochrome inversion + speed-lines | **ADOPT** integer-frame-quantized flash + radial speed-lines (`Mulberry32`). **`VisualAuditor` Pass 2 nuance:** `checkEdgeBleed()` checks the outer `4px` border and anchors to `[6,6,8,255]` if perimeter luminance `> 0.15` (`src/qa/visual-auditor.js:1007`). **Solution:** `ImpactFrameFX` defaults `insetMargin: 6` (keeping the outer `6px` border `#060608`) and sets `meta: { isBackdrop: true, allowOverlap: true, allowSafeMargin: true }`. |
| **`ShutterMotionBlur`** | Remotion `@remotion/motion-blur` (`180°` shutter) | **ADOPT** deterministic Canvas2D sub-frame temporal accumulation (`samples`, `shutterAngle`) + velocity-streaked directional fallback. **`Composition.evaluate` nuance:** `Composition.evaluate(frame)` throws `TypeError` on non-integers (`src/core/composition.js:326`). **Solution:** `ShutterMotionBlur` calls `timeline.evaluateTime(tSub)` directly inside an offscreen Canvas2D accumulation pass and **restores `timeline.evaluateFrame(frame)`** before `#fm-math-layer` sync. Canvas2D-only (no `<foreignObject>`). |
| **`ZoomedLens`** | Manim `ZoomedScene` inset window | **ADOPT** direct vector sub-render of `stage.root` (skipping `ZoomedLens` nodes to prevent recursion) inside a Canvas2D `clip()` path. **Tradeoff:** gives infinite crispness at any zoom without `getImageData` readback and works in Node mock contexts; DOM `#fm-math-layer` elements are not captured into Canvas2D (no `<foreignObject>`). |
| **`ShowPassingFlash`** | Manim `ShowPassingFlash` | **ADOPT** `VectorPath.subcurve(t0, t1, { byArcLength: true })` sliding window + optional glow + `meta: { allowOverlap: true }`. |
| **Per-Node `fpsStep`** | Johnny Harris / Vox `12fps` on `60fps` stage | **ADOPT** integer-frame quantization `quantizeFrame()` in `Node.render` **AND** `Timeline.evaluateTime`! **Critical discovery:** Quantizing only `t` in `Node.render` fails for `Timeline.to(rig, { x })` because `Timeline` mutates `rig.x` at `60fps` prior to `renderFrame`. Quantizing both `Timeline` tween/action evaluation for targets with `fpsStep > 0` and `Node.render(ctx, tEff)` ensures `StickCharacterRig` steps cleanly at `12fps` while `Camera` glides at `60fps`. |
| **`TransitionSeries`** | Remotion `<TransitionSeries>` | **ADOPT** `TransitionSeries extends Series` in `src/core/composition.js`. Because `Composition.evaluate` executes `ctx.timeline.evaluateFrame(frame)` **before** `ctx.series` (`src/core/composition.js:330-336`), `TransitionSeries.applyFrame(frame)` can cleanly compose multiplicative/additive transition deltas (`fade`, `wipe`, `slide`, `zoomThrough`) on top of intra-scene animations with 100% seek invariance. |

---

## 3. Exact Module Contracts & Algorithms

### 3.1 `src/primitives/ink-stroke.js` (`InkStroke`)

#### Exports
```js
export const INK_MODES = Object.freeze(['ink', 'highlighter']);
export function computeVariableWidthStroke(points, opts = {}) { ... } // returns { polygon, leftPoints, rightPoints, totalLength, lengths }
export class InkStroke extends Node { ... }
```

#### Constructor `new InkStroke(opts = {})`
Inherits `Node` (`idPrefix: 'ink_stroke'`).

| Option | Type | Default | Contract / Description |
|---|---|---|---|
| `points` | `Array<{ x, y, pressure? } \| [x, y, pressure?]>` | `[]` | Control polyline points in local coordinates. |
| `path` / `d` | `VectorPath \| string \| null` | `null` | Optional `VectorPath` or SVG `d` string flattened deterministically (`sampleCount`, default `64`) if `points` not provided. |
| `mode` | `'ink' \| 'highlighter'` | `'ink'` | `'ink'` = tapered pressure nib; `'highlighter'` = flat/chisel translucent marker stroke (`opacity` default `0.34`, `meta.allowOverlap` default `true`). |
| `color` | `string` | `PALETTE.inkPure` (ink) / `PALETTE.accentAmber` (highlighter) | Fill color of generated variable-width polygon. |
| `strokeColor` | `string \| null` | `null` | Optional crisp hairline edge around the ink polygon. |
| `strokeWidth` | `number` | `0` | Width of optional outer hairline (`>= 0`). |
| `size` | `number` | `10` (`ink`) / `28` (`highlighter`) | Nominal stroke diameter in px (`> 0`). |
| `thinning` | `number` | `0.55` (`ink`) / `0.08` (`highlighter`) | Velocity/pressure width modulation in `[-1, 1]`. |
| `smoothing` | `number` | `0.5` | Corner/radius smoothing `[0, 1]`. |
| `streamline` | `number` | `0.5` | Exponential moving-average point stabilization `[0, 1]`. |
| `taperStart` | `number \| boolean` | `true` (`ink`) / `false` (`highlighter`) | Taper distance in px (or `true` = `size * 2.2`, `false` = `0`). |
| `taperEnd` | `number \| boolean` | `true` (`ink`) / `false` (`highlighter`) | Tail taper distance in px (`true` = `size * 2.5`, `false` = `0`). |
| `capStart` / `capEnd` | `boolean` | `true` | Semicircular or chisel end caps when taper `=== 0`. |
| `wobble` | `number` | `0` | Deterministic normal-direction hand-drawn jitter amplitude in px (`>= 0`). |
| `wobbleFreq` | `number` | `0.08` | Spatial frequency (cycles/px) for deterministic 1D `pseudoNoise`. |
| `seed` | `number` | `opts.seed ?? 1337` | Seed for `createPrng(deriveSeed(seed, 'ink_stroke'))` / `pseudoNoise`. |
| `drawProgress` | `number` | `1` | Animatable reveal progress `[0, 1]` along normalized arc length. |
| `sampleCount` | `number` | `64` | Sub-samples when flattening `path`/`d` (`>= 2`). |

#### Core Algorithm (`computeVariableWidthStroke`)
1. **Input Stabilization (`streamline`):** Forward-pass EMA $q_i = \operatorname{lerp}(p_i, q_{i-1}, 1 - \text{streamline} \cdot 0.85)$ (for $i > 0$, $q_0 = p_0$). Zero `Math.random()`.
2. **Arc-Length Parameterization:** Compute cumulative arc lengths $s_0 = 0, s_i = s_{i-1} + \|q_i - q_{i-1}\|$, total length $L = s_{m-1}$.
3. **Subcurve Reveal (`drawProgress`):** Slice stabilized polyline strictly to $s \in [0, L \cdot \operatorname{clamp}(\text{drawProgress}, 0, 1)]$ with linear boundary interpolation so `drawProgress` animates smoothly without vertex popping.
4. **Deterministic Organic Wobble:** If `wobble > 0`, displace each vertex along unit normal $\vec{n}_i = (-t_y, t_x)$ by `wobble * pseudoNoise(deriveSeed(seed, 'ink_wobble'), s_i * wobbleFreq)`.
5. **Radius Function (`perfect-freehand` math):**
   - If explicit `pressure` is absent, infer virtual pressure from segment speed $v_i = \|q_i - q_{i-1}\|$ normalized against `size`: $p_i = \operatorname{clamp}(1 - v_i / (2.5 \cdot \text{size}), 0.15, 1.0)$, smoothed with `smoothing`.
   - Base half-width: $r_i = \frac{\text{size}}{2} \cdot (1 + \text{thinning} \cdot (p_i - 0.5))$.
   - Multiply by start/end taper envelopes: $\min(1, s_i / \text{taperStart})$ and $\min(1, (L_{\text{vis}} - s_i) / \text{taperEnd})$.
6. **Left/Right Offset Contour + Caps:** Compute miter-clamped normals at each interior point to emit `leftPoints` ($q_i + r_i \vec{n}_i$) and `rightPoints` ($q_i - r_i \vec{n}_i$), add rounded/chisel start & end caps, and return closed `polygon = [...leftPoints, ...endCap, ...rightPoints.reverse(), ...startCap]`.
7. **Bounds & Draw:** `getLocalBounds()` computes exact min/max across `polygon` (expanded by `strokeWidth * 0.5`). `draw(ctx)` fills `polygon` cleanly; highlighter mode clamps `globalAlpha *= opacity` (`0.34` default).

---

### 3.2 `src/primitives/transform-matching-math.js` (`TransformMatchingMath`)

#### Exports
```js
export function matchMathTokens(sourceExpr, targetExpr, opts = {}) { ... }
export class TransformMatchingMath extends Node { ... }
export function transformMatchingMath(timeline, sourceExpr, targetExpr, opts = {}) { ... }
```

#### Token Matching Algorithm (`matchMathTokens`)
1. Reads ordered part IDs from `sourceExpr.getPartIds()` and `targetExpr.getPartIds()` (plus `sourceExpr._partRegistry` / `targetExpr._partRegistry` aliases and normalized NFC inner text when available).
2. Resolution precedence for each source token $s$:
   - **Explicit `keyMap`:** If `opts.keyMap?.[s]` maps to an unmatched target ID $d$, pair `(s, d)`.
   - **Exact canonical/alias ID match:** If `targetExpr` has an unmatched part with the same `partId` (excluding auto-generated generic `fm_g0` unless `matchAutoGroupsByText: true`), pair `(s, d)`.
   - **Token content LCS fallback (`matchByText !== false`):** For remaining unmatched tokens, normalize inner token string via `.normalize('NFC').trim()` and run longest common subsequence (LCS) to pair identical symbols in order (e.g., `x`, `=`, `2`) without crossing matches unnecessarily.
3. Returns `{ matched: Array<{ srcId, dstId, srcPart, dstPart }>, exit: Array<{ srcId, srcPart }>, enter: Array<{ dstId, dstPart }> }`.

#### `new TransformMatchingMath(opts = {})` Constructor & State
Inherits `Node` (`idPrefix: 'tmath'`).

| Option | Type | Default | Description |
|---|---|---|---|
| `source` / `from` | `MathExpr \| string` | required | Source `MathExpr` or LaTeX string (constructed as internal `MathExpr` inheriting `fontSize`, `color`, `displayMode`, `macros`, `renderGate`). |
| `target` / `to` | `MathExpr \| string` | required | Target `MathExpr` or LaTeX string. |
| `progress` | `number` | `0` | Animatable morph progress `[0, 1]` (snapshot-safe via `Node.captureInitialState()`). |
| `keyMap` | `Record<string, string>` | `{}` | Explicit token mapping `{ srcPartId: dstPartId }`. |
| `pathArc` | `number` | `0` | Manim-style arc angle (radians) perpendicular to each matched token's chord (`0` = straight line; `> 0` curves upward/CCW, `< 0` curves downward/CW). |
| `transformMismatches` | `boolean` | `false` | If `true`, pairs unmatched residual tokens 1:1 by index instead of fade-out/fade-in. |
| `fadeScale` | `number` | `0.82` | Scale factor for entering/exiting tokens at `opacity = 0`. |
| `matchByText` | `boolean` | `true` | Enable NFC text LCS fallback for `{{ ... }}` groups. |
| `renderGate` | `RenderGate \| null` | `null` | Propagated to internal `_sourceExpr` & `_targetExpr`. |

#### `#fm-math-layer` Dual-Layer Integration & World/Screen Interpolation (Zero `foreignObject`)
- `_sourceExpr` and `_targetExpr` are owned internally (NOT added as separate `stage.root` children, preventing `VisualAuditor` sibling overlap errors).
- `getDomElement()` creates/returns `<div class="fm-math-node fm-tmath-node">` containing `_sourceHost` and `_targetHost` wrappers so `Stage._syncMathLayer(t)` mounts ONE DOM element into `#fm-math-layer` and applies `TransformMatchingMath`'s `worldMatrix`, `clipPath`, `opacity`, and `zIndex`.
- **Per-frame evaluation (`_syncDomTransform(p)`):**
  - `p <= 1e-6`: `_sourceHost` visible (`opacity: 1`), all part overrides cleared; `_targetHost` hidden (`visibility: hidden`, `opacity: 0`).
  - `p >= 1 - 1e-6`: `_targetHost` visible (`opacity: 1`), all part overrides cleared; `_sourceHost` hidden.
  - `0 < p < 1`:
    - Unmatched `exit` spans in `_sourceHost` fade `1 -> 0` and scale `1 -> fadeScale`; unmatched base wrapper fades `1 -> 0`.
    - Unmatched `enter` spans in `_targetHost` fade `0 -> 1` and scale `fadeScale -> 1`; unmatched base wrapper fades `0 -> 1`.
    - Matched pairs `(srcPart, dstPart)`:
      - Clear any prior-frame per-span inline `transform` on `srcEl` / `dstEl` (`style.transform = ''`, `display = ''`) BEFORE measuring `_sourceExpr.getPart(srcId).localBounds` and `_targetExpr.getPart(dstId).localBounds` (plus relative offset between `_sourceExpr` and `_targetExpr` in `TransformMatchingMath` local space!) so `MathExpr._getPartLocalBounds()` never reads back stale interpolated rects and preserves 100% seek-invariance.
      - Chord $\vec{d} = (c_{\text{dst},x} - c_{\text{src},x},\; c_{\text{dst},y} - c_{\text{src},y})$. If `Math.abs(pathArc) > 1e-4`, compute circular arc displacement:
        $$\vec{p}(p) = c_{\text{src}} + \frac{\sin(p \theta)}{\sin\theta}\,\frac{\vec{d}}{2} + \dots \quad\text{or Manim chord-normal offset } \vec{h}(p) = \frac{1 - \cos(p\theta/2)\dots}{} \rightarrow \text{exact circular arc}$$
        Using Manim's closed-form `rotate_vector` chord arc: let $M = \frac{c_{\text{src}} + c_{\text{dst}}}{2}$, $\alpha = \text{pathArc}$, center $O = M + \frac{1}{2\tan(\alpha/2)}(-d_y, d_x)$ (with linear limit as $\alpha \to 0$), and rotate $(c_{\text{src}} - O)$ by $p \cdot \alpha$!
      - Apply `display: inline-block; transform: translate(dx, dy) scale(sx, sy)` on `_sourceExpr`'s `srcEl` (scaling smoothly toward `dstBox.width / srcBox.width`, `dstBox.height / srcBox.height`) and cross-fade `_sourceExpr` `srcEl` opacity (`1 - p` or `1` when glyphs match) with `_targetExpr` `dstEl` at the exact same interpolated center (`0 -> 1`).
- **`getLocalBounds()` (Browser + Node Parity):**
  - At `p <= 1e-6`: `_sourceExpr.getLocalBounds()` (offset by `_sourceExpr.x, _sourceExpr.y`).
  - At `p >= 1 - 1e-6`: `_targetExpr.getLocalBounds()` (offset by `_targetExpr.x, _targetExpr.y`).
  - At `0 < p < 1`: exact enclosing bounding box of all interpolated matched token boxes + active entering/exiting boxes (computed identically from `getPart().localBounds` in Node headless and DOM!).
- **Timeline Helper:** `transformMatchingMath(timeline, sourceExpr, targetExpr, opts = {})` adds a `TransformMatchingMath` node (or drives an existing one), schedules `timeline.to(tmath, { progress: 1 }, { duration, ease, sfx: opts.sfx ?? 'chime', ... })`, and returns `{ node, timeline }`.

---

### 3.3 `src/primitives/code-block.js` (`CodeBlock`)

#### Exports
```js
export const CODE_LANGUAGES = Object.freeze(['javascript', 'js', 'typescript', 'ts', 'python', 'py', 'plain']);
export const CODE_THEMES = Object.freeze({ obsidianEditorial: { ... }, obsidianAmber: { ... } });
export function tokenizeCode(code, language = 'js') { ... } // returns Array<Array<{ type, text }>> per line
export function patienceDiff(linesA, linesB) { ... }      // returns Array<{ op: 'equal'|'delete'|'insert', oldIndex, newIndex, text }>
export class CodeBlock extends Node { ... }
```

#### Offline Deterministic Tokenizer (`tokenizeCode`)
- Normalizes `code` via `.normalize('NFC')`, splits on `\r?\n`.
- Zero network, zero regex catastrophic backtracking (single-pass scanner per line with multi-line block comment state `/* ... */` / Python `'''...'''` / `"""..."""` carried across lines).
- Token types: `'comment'`, `'string'`, `'keyword'`, `'number'`, `'type'`, `'operator'`, `'punctuation'`, `'plain'`.
- Languages:
  - `'javascript'` / `'js'`: ES2024 keywords (`const`, `let`, `var`, `function`, `async`, `await`, `return`, `if`, `else`, `for`, `while`, `class`, `extends`, `import`, `export`, `from`, `throw`, `try`, `catch`, `new`, `typeof`, `yield`, etc.), template literals `` `...` ``, single/double quotes, `//`, `/* */`, numeric literals.
  - `'typescript'` / `'ts'`: JS keywords + `interface`, `type`, `enum`, `implements`, `readonly`, `as`, `satisfies`, `keyof`, `unknown`, `never`, PascalCase type heuristics.
  - `'python'` / `'py'`: Python keywords (`def`, `class`, `async`, `await`, `return`, `yield`, `if`, `elif`, `else`, `for`, `while`, `in`, `not`, `and`, `or`, `is`, `import`, `from`, `as`, `with`, `try`, `except`, `raise`, `lambda`, `None`, `True`, `False`), `#` comments, `f"..."` / `r"..."` / triple-quoted strings, decorators `@name`.
  - `'plain'`: single `'plain'` token per line.
- Unknown language throws `RangeError` (Law 2: zero silent fallback).

#### Patience Diff Algorithm (`patienceDiff(linesA, linesB)`)
1. Normalize input line arrays (`normalize('NFC')`).
2. Recursively `diffSlice(aStart, aEnd, bStart, bEnd)`:
   - Trim common prefix & common suffix lines (`op: 'equal'`).
   - Count line frequencies in `linesA[aStart..aEnd]` and `linesB[bStart..bEnd]`.
   - Collect lines with frequency `=== 1` in both slices (`uniqueMatches`), sorted by `aIdx`.
   - Run **Patience Sorting / LCS** on `bIdx` values of `uniqueMatches` (binary search over tails + parent pointers, $O(U \log U)$).
   - If LCS anchors exist: recurse on gaps between consecutive anchors.
   - If no unique anchors exist in a sub-slice: run standard Myers/DP LCS over the remaining gap so even repeated lines (`}`, blank lines) align deterministically.
3. Emits ordered ops `{ op: 'equal' | 'delete' | 'insert', oldIndex, newIndex, text }`.

#### Obsidian Editorial Palette Discipline (`<= 2` Chromatic Hues)
Default `obsidianEditorial` token style (uses **1 chromatic hue** `#60A5FA` so the frame retains 1 free accent slot):
- `plain` / `operator`: `PALETTE.ink` (`#F5F5F7`)
- `punctuation`: `PALETTE.inkMuted` (`#A1A1AA`)
- `comment`: `PALETTE.inkDim` (`#52525B`, italic)
- `keyword`: `PALETTE.accentSlate` (`#60A5FA`, weight `600`)
- `type`: `PALETTE.inkPure` (`#FFFFFF`, weight `600`)
- `string` / `number`: `PALETTE.inkPure` (`#FFFFFF`) — or optional `stringColor: PALETTE.accentAmber` (`#EAB308`) when 2 accents are desired
- Diff accents (only active during diff/insertion/deletion): `diffAddColor: PALETTE.accentTeal` (`#14B8A6`) or `PALETTE.accentAmber`, `diffDelColor: PALETTE.accentCoral` (`#F87171`).
- Container backdrop: `bgColor: PALETTE.bgElevated` (`#101014`), `borderColor: PALETTE.inkFaint` (`#27272A`), `lineNumberColor: PALETTE.inkDim` (`#52525B`).

#### `new CodeBlock(opts = {})` Constructor & Methods
Inherits `Node` (`idPrefix: 'code_block'`).

| Option | Type | Default | Description |
|---|---|---|---|
| `code` | `string` | `''` | Source code string (`.normalize('NFC')`). |
| `nextCode` | `string \| null` | `null` | Optional target code for Patience Diff morphing. |
| `diffProgress` | `number` | `0` | Animatable diff progress `[0, 1]` when `nextCode != null`. |
| `language` | `string` | `'js'` | `'javascript' \| 'js' \| 'typescript' \| 'ts' \| 'python' \| 'py' \| 'plain'`. |
| `fontSize` | `number` | `24` | Monospace font size in px (`> 0`). |
| `lineHeight` | `number` | `1.5` | Line height multiplier (`> 0`). |
| `padding` | `number` | `28` | Inner card padding in px (`>= 0`). |
| `width` | `number \| null` | `null` | Explicit card width (auto-sized from longest line + gutter if `null`). |
| `showLineNumbers` | `boolean` | `true` | Render right-aligned `startLine..` gutter numbers. |
| `startLine` | `number` | `1` | Starting 1-based line number (`>= 1`). |
| `focusLines` | `number[] \| [number, number] \| Set<number> \| null` | `null` | 1-based lines to spotlight; non-focused lines dim to `dimOpacity`. |
| `dimOpacity` | `number` | `0.28` | Opacity multiplier for unfocused lines (`[0, 1]`). |
| `focusBarColor` | `string` | `PALETTE.accentAmber` | Left gutter spotlight indicator bar (`#EAB308`). |
| `borderRadius` | `number` | `10` | Rounded card corner radius (`>= 0`). |
| `revealProgress` | `number` | `1` | Progressive line/character reveal `[0, 1]`. |

**Methods:**
- `setCode(nextCode) -> this`
- `morphTo(timeline, nextCode, opts = {}) -> Timeline`: Sets `this.nextCode = normalizeNfc(nextCode)`, `this.diffProgress = 0`, precomputes Patience Diff ops, schedules `timeline.to(this, { diffProgress: 1 }, { duration: opts.duration ?? 0.8, ease: opts.ease ?? 'power3.inOut', sfx: opts.sfx ?? 'tick', ... })`.
- `focusOnLines(linesOrNull) -> this`: Updates `this.focusLines` (plain array/null so `Node.captureInitialState()` snapshots cleanly).
- `getLineBounds(lineNum) -> { x, y, width, height, localBounds, worldBounds, screenBounds } | null`: Exact bounds for 1-based line `lineNum` (compatible with `HighlightBox`, `Callout`, `VectorArrow`).
- `getLocalBounds() -> { x, y, width, height }`: Centered on node origin (`-w/2, -h/2, w, h`), smoothly interpolating height between `code` and `nextCode` across `diffProgress`.

---

### 3.4 `src/primitives/contour-morph.js` (`MorphShape` & Flubber Contour Morph)

#### Exports
```js
export function flattenPathToPolylines(input, opts = {}) { ... } // returns { rings: Array<Array<{x,y}>>, closed: boolean[] }
export function resampleRing(points, count = 128, closed = true) { ... }
export function alignRingRotation(ringA, ringB, opts = {}) { ... } // returns { ringA, ringB, offset, reversed, cost }
export function morphPaths(pathA, pathB, t, opts = {}) { ... } // returns VectorPath
export class MorphShape extends Node { ... }
```

#### Flubber-Grade Algorithm
1. **Normalization (`flattenPathToPolylines`):** Accepts `VectorPath`, SVG `d` string (`parseSvgPath`), `segments` array, or raw point arrays `[{ x, y }]` / `[[x, y]]`. Samples every cubic segment uniformly or adaptively (`samplesPerSegment`, default `12`) into polylines per subpath.
2. **Consistent Winding & Resampling (`resampleRing`):**
   - Computes signed shoelace area $A = \frac{1}{2}\sum (x_i y_{i+1} - x_{i+1} y_i)$ for closed rings. If `normalizeWinding !== false` and $A < 0$, reverses ring to CCW so shapes never turn inside-out during morph.
   - Resamples along exact cumulative arc length to `N` equidistant vertices (`default: 128`, clamped integer `>= 3`). Zero-length degenerate rings collapse safely to `N` copies of centroid `(cx, cy)` without `NaN`.
3. **Minimum-Cost Cyclic Vertex Rotation (`alignRingRotation`):**
   - Evaluates all `k = 0..N-1` cyclic shifts for closed rings (`ringB[(i + k) % N]`), computing $C(k) = \sum_{i=0}^{N-1} \left((A_{i,x} - B_{(i+k)\bmod N, x})^2 + (A_{i,y} - B_{(i+k)\bmod N, y})^2\right)$.
   - Selects minimum-cost `k*` (deterministic lowest-index tie-breaker). For open polylines (`closed === false`), compares forward vs reversed orientation (`k = 0` vs reversed) so open curves never wrap end-to-start.
4. **Multi-Subpath Topology Pairing (`morphPaths(pathA, pathB, t, opts)`):**
   - Sorts subpaths of A and B by bounding area descending; pairs `0..min(M, K)-1` 1:1.
   - Extra unmatched subpaths in A collapse to the centroid of the nearest matched ring in B; extra subpaths in B expand from the centroid of the nearest matched ring in A.
   - Interpolates vertices `lerpPt(a[i], b[i], t)` (and `stroke`, `fill`, `strokeWidth`, `fillOpacity`), returning a `VectorPath` (closed/open `lineSeg` or Catmull-Rom cubic approximation when `smooth: true`).
5. **`MorphShape` Node:**
   - Precomputes aligned rings once on construction / `setTargets(from, to)` (stored in plain arrays or lazily rebuilt from `fromPath`/`toPath` so `Node.captureInitialState()` remains 100% seek-safe).
   - Animatable properties: `morphProgress` (`0..1`), `drawProgress` (`0..1`), `stroke`, `fill`, `fillOpacity`, `strokeWidth`.
   - Optional bridge in `src/primitives/vector-path.js`: `VectorPath.setMorphTarget(targetPath, { mode = 'segment', samples = 128 } = {})` delegates to `flattenPathToPolylines`/`resampleRing`/`alignRingRotation` when `mode === 'flubber'`, preserving `'segment'` default 100% unchanged.

---

### 3.5 `src/primitives/cinema-optics.js` & `src/core/{node,timeline,composition}.js`

#### Exports (`src/primitives/cinema-optics.js`)
```js
export const TRANSITION_PRESETS = Object.freeze(['fade', 'crossfade', 'wipe', 'slide', 'zoomThrough']);
export class ImpactFrameFX extends Node { ... }
export class ShutterMotionBlur extends Node { ... }
export class ZoomedLens extends Node { ... }
export class ShowPassingFlash extends Node { ... }
export function scheduleImpactFrames(timeline, fxNode, opts = {}) { ... }
export function showPassingFlash(timeline, targetPath, opts = {}) { ... }
```

#### A. `ImpactFrameFX`
- **Constructor `new ImpactFrameFX(opts = {})`** (`idPrefix: 'impact_fx'`):
  - `startFrame`: non-negative integer (`0`)
  - `durationFrames`: integer `>= 1` (default `2`: frame 0 = bright white flash `#FFFFFF` + black speed-lines; frame 1 = deep obsidian `#060608` + crisp white radial speed-lines; optional frame 2 = subtle afterimage ring)
  - `origin`: `{ x, y }` world or screen focal origin (default `{ x: 0, y: 0 }`)
  - `rayCount`: integer `>= 0` (default `36`, generated via `createPrng(deriveSeed(seed, 'impact_rays'))`)
  - `innerRadius` (`90`), `outerRadius` (`1200`), `width` (`LAYOUT.width`), `height` (`LAYOUT.height`)
  - `insetMargin`: number `>= 0` (default `6` — keeps outer `4px` perimeter `#060608` clean for `VisualAuditor.checkEdgeBleed`)
  - `invertFlashColor` (`PALETTE.inkPure`), `darkFlashColor` (`PALETTE.bg`), `seed` (`1337`)
  - `meta`: `{ isBackdrop: true, allowOverlap: true, allowSafeMargin: true, ...opts.meta }`
  - `parallax`: `opts.parallax ?? 0` (screen-locked overlay by default, or world-locked if `parallax: 1`)
- **Evaluation:** Inside `draw(ctx, t, stage)`:
  - Computes exact integer frame `const frame = Math.round(t * (stage?.fps ?? LAYOUT.fps));`
  - Active iff `frame >= this.startFrame && frame < this.startFrame + this.durationFrames`. Outside that window, draws **nothing** (`0` pixels).
  - Inside window, `localIdx = frame - this.startFrame`: deterministic polarity inversion + seeded radial speed-line triangles converging on `origin`, clipped to `[-W/2 + insetMargin, -H/2 + insetMargin, W - 2*insetMargin, H - 2*insetMargin]`.
- **Helper `scheduleImpactFrames(timeline, fxNode, opts = {})`:** Sets `fxNode.startFrame = Math.round((opts.at ?? timeline.cursor) * timeline.fps)`, optionally invokes `hitStop(timeline, opts.hitStopFrames ?? 2, { at, shift: opts.shift })`, calls `timeline.impact(opts.camera, { ..., sfx: false })` if `opts.camera` provided (preventing double `'impact'` cues), and registers a single deterministic `timeline.sfx(opts.sfx ?? 'impact', { at })` (unless `opts.sfx === false`).

#### B. `ShutterMotionBlur`
- **Constructor `new ShutterMotionBlur(opts = {})`** (`idPrefix: 'shutter_blur'`):
  - `shutterAngle`: number in `(0, 360]` (default `180`, throws `RangeError` if `<= 0` or `> 360`)
  - `samples`: integer in `[1, 16]` (default `7`, throws `RangeError` if invalid)
  - `shutterPhase`: `'center' | 'trailing'` (default `'center'`)
  - `mode`: `'accumulation' | 'directional'` (default `'accumulation'`)
  - `timeline`: `Timeline | null` (required for `'accumulation'` when re-evaluating sub-frame timestamps; if omitted in Node/unit mode, falls back cleanly to `'directional'` velocity streak or passes through without crashing if `enabled === false`)
  - `targets`: `Node[]` (or child nodes added via `.add(...)` — overrides `Node.prototype.render(ctx, t, stage)` so children are drawn ONCE inside the blur pass rather than drawn twice blurred + unblurred!)
  - `enabled`: `boolean` (`true`)
- **Deterministic Sub-Frame Accumulation Algorithm (`mode === 'accumulation'`):**
  1. Given `t` and `fps = stage?.fps ?? this.timeline?.fps ?? LAYOUT.fps`:
     - Canonical integer frame: `const baseFrame = Math.round(t * fps);`
     - Shutter window: `const windowSec = (this.shutterAngle / 360) / fps;`
     - Sample timestamps `i = 0..samples-1`:
       - `'center'`: `t_i = t + ((i + 0.5) / samples - 0.5) * windowSec`
       - `'trailing'`: `t_i = t - (1 - (i + 0.5) / samples) * windowSec`
     - Guard: uses an internal `_evaluatingSubsample` re-entrancy boolean so nested `ShutterMotionBlur` calls never recurse.
  2. Allocates/reuses an offscreen `Canvas2D` / `OffscreenCanvas` (`W x H`) matching stage dimensions, renders each `t_i` inside screen-space stage transform (`stage.camera.applyTransform(scratchCtx, W, H, t_i, parallax)` + `target.render(scratchCtx, t_i, stage)`), and composites onto `ctx` using identity/saved transform reset (`ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.globalAlpha = 1 / samples; ctx.drawImage(scratchCanvas, 0, 0); ctx.restore();`) so camera/parent transforms are never applied twice!
  3. Inside `try { ... } finally { timeline.evaluateFrame(baseFrame); }`:
     - Guarantees all `Node`s and `Stage._syncMathLayer(t)` match canonical integer `baseFrame` even if an exception occurs!
- **Directional Velocity Mode (`mode === 'directional'`):**
  - Samples positions/rotations at `t - windowSec * 0.5` and `t + windowSec * 0.5` via `timeline.evaluateTime` (or `sampleDriverPositionAtTime`) + restores `baseFrame`, drawing `samples` evenly spaced translucent offsets along the displacement vector without needing an offscreen canvas!

#### C. `ZoomedLens`
- **Constructor `new ZoomedLens(opts = {})`** (`idPrefix: 'zoom_lens'`):
  - `sourceX` (`0`), `sourceY` (`0`): world-space focus center to magnify
  - `x` (`0`), `y` (`0`): inset window center on stage/HUD (`parallax` default `0` for HUD-pinned inset, or `1` for world-pinned)
  - `width` (`360`), `height` (`240`), `shape`: `'circle' | 'rounded'` (`'rounded'`), `borderRadius` (`16`)
  - `magnification`: number `> 0` (default `2.5`; throws `RangeError` if `<= 0`)
  - `borderColor` (`PALETTE.accentAmber`), `borderWidth` (`2`), `fillBg` (`PALETTE.bg`)
  - `showReticle` (`true`), `reticleColor` (`PALETTE.accentAmber`), `showTether` (`true`)
  - `sourceNodes` (`Node[] | null`): explicit list of world nodes to magnify; defaults to `stage.root.children` excluding `ZoomedLens` instances and nodes with `meta.skipInZoomLens === true`.
- **Rendering & Recursion Guard:**
  1. Inside `draw(ctx, t, stage)`: maintains re-entrancy guard `if (stage?._inZoomLensPass) return;`.
  2. Draws optional source reticle (`reticleW = width / magnification`, `reticleH = height / magnification`) in world space via `stage.camera` mapping and connecting tether line to lens frame.
  3. `ctx.save()`, creates rounded-rect or circle path centered at `(0, 0)` of size `width x height`, fills `fillBg` (`#060608`), `ctx.clip()`, scales by `magnification`, translates by `(-sourceX, -sourceY)`, sets `stage._inZoomLensPass = true`, renders `sourceNodes` (sorted by `zIndex`, skipping `ZoomedLens`), resets flag in `try/finally`, `ctx.restore()`, then strokes crisp lens border.
  4. `getLocalBounds()` returns `{ x: -width / 2, y: -height / 2, width, height }`.

#### D. `ShowPassingFlash`
- **Constructor `new ShowPassingFlash(opts = {})`** (`idPrefix: 'passing_flash'`):
  - `targetPath`: `VectorPath` instance or SVG `d` string or `segments`
  - `progress`: number `[0, 1]` (default `0`)
  - `flashWidth`: number in `(0, 1]` (default `0.22`)
  - `color`: `PALETTE.accentAmber`
  - `strokeWidth`: number (`(targetPath?.strokeWidth ?? 2) + 2.5`)
  - `glowBlur`: number (`12`)
  - `byArcLength`: `boolean` (`true`)
  - `meta`: `{ allowOverlap: true, ...opts.meta }`
- **Algorithm:** Maps `progress` across `[-flashWidth, 1]` so at `progress = 0` and `progress = 1` the visible window `[t0, t1] = [clamp(start, 0, 1), clamp(end, 0, 1)]` has zero length (clean entry/exit). Extracts `sub = path.subcurve(t0, t1, { byArcLength })` and renders sub-segments with optional tapered edge alpha. `getLocalBounds()` returns the subcurve's `getLocalBounds({ includeStroke: true })`.
- **Helper `showPassingFlash(timeline, targetPath, opts = {})`:** Creates/uses `ShowPassingFlash`, schedules `progress: 0 -> 1` on `timeline` with `opts.sfx ?? 'whoosh'`.

#### E. Per-Node `fpsStep` (`src/core/node.js` + `src/core/timeline.js`)
- **Pure Helpers (`src/core/node.js`):**
  ```js
  export function quantizeFrame(frame, compositionFps = 60, fpsStep = null, phaseFrames = 0) {
    if (!Number.isFinite(frame)) throw new TypeError(`quantizeFrame expects finite frame, got ${frame}`);
    const baseFrame = Math.round(frame);
    if (!fpsStep || !Number.isFinite(fpsStep) || fpsStep <= 0 || fpsStep >= compositionFps) {
      return baseFrame;
    }
    const phase = Math.round(phaseFrames || 0);
    const shifted = Math.max(0, baseFrame - phase);
    const bucket = Math.floor((shifted * fpsStep) / compositionFps);
    return Math.floor((bucket * compositionFps) / fpsStep) + phase;
  }

  export function quantizeTime(t, compositionFps = 60, fpsStep = null, phaseFrames = 0) {
    if (!Number.isFinite(t)) throw new TypeError(`quantizeTime expects finite t, got ${t}`);
    if (!fpsStep || !Number.isFinite(fpsStep) || fpsStep <= 0 || fpsStep >= compositionFps) {
      return t;
    }
    const frame = Math.round(t * compositionFps);
    return quantizeFrame(frame, compositionFps, fpsStep, phaseFrames) / compositionFps;
  }
  ```
- **`Node` Integration (`src/core/node.js`):**
  - Constructor: `this.fpsStep = opts.fpsStep ?? null;`, `this.fpsPhase = opts.fpsPhase ?? 0;` (plain snapshot-safe scalars). Throws `RangeError` if `fpsStep !== null && (!Number.isFinite(fpsStep) || fpsStep <= 0)`.
  - `Node.prototype.render(ctx, t, stage)`: resolves `tEff = quantizeTime(t, stage?.fps ?? LAYOUT.fps, this.fpsStep, this.fpsPhase)` and passes `tEff` into `this.draw(ctx, tEff, stage)`.
- **`Timeline` Integration (`src/core/timeline.js`):**
  - `Timeline.prototype.evaluateTime(t)`: evaluates each op using `tEff = op.target?.fpsStep > 0 && op.target.fpsStep < this.fps ? quantizeTime(t, this.fps, op.target.fpsStep, op.target.fpsPhase ?? 0) : t` **before** checking `if (tEff + TIME_EPS < op.start)` and `if (op.duration === 0 || tEff >= op.end - TIME_EPS)`! Crucially, since `this._ops` is sorted by `op.start`, targets with different `fpsStep` can have `tEff > t` or `tEff < t`, so `evaluateTime` uses `continue` rather than breaking early on quantized ops (`if (tEff + TIME_EPS < op.start) continue;` when `target.fpsStep > 0`), guaranteeing both tweens AND `Timeline.set()` (`op.duration === 0`) step strictly at the target's `fpsStep` cadence!
  - `Timeline.prototype.action(..., opts)` accepts optional `opts.target`: if `opts.target?.fpsStep > 0`, evaluates `op.fn` at quantized `tEff`.
  - Guarantees: `StickCharacterRig` with `fpsStep: 12` steps strictly every `5` integer frames (`0, 5, 10, ...`) on both FK/IK properties and `walkCycle`, while `Camera` (`fpsStep: null`) pans smoothly at `60fps`!

#### F. `TransitionSeries` (`src/core/composition.js`)
- **`export class TransitionSeries extends Series`** (registered via `ctx.createTransitionSeries(opts)` in `Composition.setup()`):
  - `add({ durationInFrames, playbackRate = 1, name, node = null, transition = null } = {})`:
    - `transition`: `{ type: 'fade' | 'crossfade' | 'wipe' | 'slide' | 'zoomThrough', durationInFrames: int >= 1, ease = 'power3.inOut', direction = 'left' | 'right' | 'up' | 'down', zoomScale = 1.35, sfx = 'whoosh' }`.
    - Validates `transition.type` against `TRANSITION_PRESETS` (throws `RangeError` if unknown!) and validates `transition.durationInFrames <= Math.min(prev.getDurationInParentFrames(), next.getDurationInParentFrames())` so transitions never underflow a sequence.
    - Sets `offset = -transition.durationInFrames` automatically so consecutive scenes overlap cleanly during the transition window!
    - Optional `sfx` registers a deterministic `Timeline` cue if `timeline` is passed to `TransitionSeries` constructor (`{ timeline }`).
  - **`applyFrame(frame)` (100% Seek-Invariant):**
    - First hides inactive sequences (`seq.node.visible = false`).
    - For active sequences, sets `seq.node.visible = true` and applies transition deltas strictly relative to the node's current (post-`Timeline`) state for any active transition window `[next.from, prevEnd)`:
      - `'fade'` / `'crossfade'`: `prev.node.opacity *= (1 - easedP)`, `next.node.opacity *= easedP`.
      - `'slide'`: shifts `prev.node.x`/`y` out and `next.node.x`/`y` in by `(W | H)` along `direction` (`left`/`right`/`up`/`down`).
      - `'wipe'`: computes node-local bounds from `next.node.getLocalBounds()`; if `width <= 0 || height <= 0` (such as a `Group` container inheriting `Node.getLocalBounds()`), falls back to the union of visible descendant world/local bounds or full stage bounds (`[-LAYOUT.width / 2, -LAYOUT.height / 2, LAYOUT.width, LAYOUT.height]`) before computing `next.node.clipRect` expanding `0 -> 100%` along `direction` (cleanly cleared outside window).
      - `'zoomThrough'`: scales `prev.node.scaleX/Y *= lerp(1, zoomScale, easedP)` + `opacity *= (1 - easedP)` while `next.node.scaleX/Y *= lerp(1 / zoomScale, 1, easedP)` + `opacity *= easedP`.

---

## 4. `VisualAuditor`, `HeadlessRenderer`, `ExcalidrawCodec` & Barrel Compatibility

1. **Barrel (`src/index.js`, `test/index.barrel.test.js`):**
   - Add `export * from ...` for `ink-stroke.js`, `transform-matching-math.js`, `code-block.js`, `contour-morph.js`, and `cinema-optics.js`.
   - Update `test/index.barrel.test.js` module count (`36 -> 41`), ensuring zero static `node:*`, `render`, `studio`, `Math.random()`, or `Georgia` anywhere in the static graph.
2. **`VisualAuditor` (`src/qa/visual-auditor.js`):**
   - Add `CodeBlock` and `TransformMatchingMath` to `TEXT_CONTRAST_TYPES` (`>= 4.5`) and `SAFE_MARGIN_ERROR_TYPES`.
   - Add `collectNodeChromaticColors(node)` branches for `InkStroke`, `TransformMatchingMath`, `CodeBlock`, `MorphShape`, `ImpactFrameFX`, `ZoomedLens`, `ShowPassingFlash` so accent budgets (`<= 2`) are audited faithfully.
   - Add W4-M2 imports & destructuring in `buildSceneObjectWrapperSource` (`lines 1450-1504`).
3. **Hyper-Render Dedup (`src/render/headless-renderer.js`):**
   - Add `ImpactFrameFX` and `ShutterMotionBlur` to `isDynamicNode(node)` (`lines 801-824`) so conservative static-frame dedup (`W4-M1`) never reuses a cached frame across impact flash boundaries or shutter sub-frame windows.
4. **`ExcalidrawCodec` (`src/bridge/excalidraw-codec.js`):**
   - Register `CodeBlock`, `TransformMatchingMath`, `MorphShape`, `ZoomedLens`, `ShowPassingFlash`, `ImpactFrameFX`, `ShutterMotionBlur` in BOTH `ATOMIC_COMPOSITE_TYPES` (suppress child recursion) AND `WAVE2_WAVE3_ATOMIC_TYPES` / `generateSceneModule()` (full atomic serialization, deserialization & roundtrip codegen via `customData.fremion`), and map `InkStroke` cleanly to Excalidraw `freedraw` elements (or atomic `customData.fremion` fallback).

---

## 5. Edge Cases & Loud Error Conditions

- `RangeError`:
  - Unknown `InkStroke.mode`, `CodeBlock.language`, `TransitionSeries` `transition.type` / invalid `direction`, `ShutterMotionBlur.mode` / `shutterAngle <= 0 || > 360` / `samples < 1 || > 16`, `ZoomedLens.magnification <= 0`, `Node.fpsStep <= 0`, `CodeBlock.startLine < 1`.
  - `TransitionSeries`: `transition.durationInFrames` exceeding either adjacent sequence's duration.
- `TypeError`:
  - Missing `source` or `target` in `TransformMatchingMath`, non-string `code` in `CodeBlock`, non-integer frame passed to `Composition.evaluate`, invalid easing via `resolveEasing()`.
- **Degenerate Geometry Guards:**
  - `InkStroke` with `0` or `1` point, coincident points, or `drawProgress <= 0` renders cleanly and returns `{ x: 0, y: 0, width: 0, height: 0 }` with zero `NaN`s.
  - `MorphShape` / `morphPaths` with empty paths or zero-area rings collapses safely to centroid without division by zero.
  - `ShowPassingFlash` at `progress = 0` or `progress = 1` produces zero-length subcurve and zero artifacts.
  - `ShutterMotionBlur` restores `timeline.evaluateFrame(baseFrame)` inside a `try/finally` block so even an exception during sub-sampling never leaves the scene graph mutated.

---

## 6. Constitutional Laws 1–6 & R5 Entry Gate Verification Checklist

- [x] **Law 1 / G3 (Integer-Frame Determinism & Seek-Invariance):** Zero `Math.random()`, `Date.now()`, `dt` accumulators, or global mutable counters. `InkStroke` wobble & `ImpactFrameFX` rays use `createPrng(deriveSeed(...))` / `pseudoNoise`; `ShutterMotionBlur` uses closed-form sub-sample offsets + `evaluateFrame(baseFrame)` restore; `fpsStep` quantizes strictly from integer `frame`; `0 -> 500 -> 120 -> 500` seek-invariant.
- [x] **Law 2 (Zero Hollow Shells):** Unknown `mode`, `language`, `transition.type`, `easing`, or invalid numeric bounds throw explicit `TypeError`/`RangeError`.
- [x] **Law 3 / G4 (Obsidian Editorial Restraint & Visual QA):** `#060608` base, monochrome-first `CodeBlock` (`<= 1` default syntax accent), `ImpactFrameFX` `insetMargin = 6` preserving 4px edge-bleed pass, exact `getLocalBounds()` on every node, `VisualAuditor` `collectNodeChromaticColors` + `buildSceneObjectWrapperSource` updated.
- [x] **Law 4 / G5 (Vietnamese NFC & KaTeX `#fm-math-layer`):** `CodeBlock`, `TransformMatchingMath`, and `InkStroke` normalize all text via `.normalize('NFC')`, use `TYPOGRAPHY.mono`/`TYPOGRAPHY.math` (zero `Georgia`), and `TransformMatchingMath` operates strictly inside `#fm-math-layer` DOM with zero `<svg><foreignObject>`.
- [x] **Law 5 / G5 (Motion-Coupled Audio Parity):** `scheduleImpactFrames`, `showPassingFlash`, `transformMatchingMath`, `CodeBlock.morphTo`, and `TransitionSeries` expose `Timeline` SFX hooks (`'impact'`, `'whoosh'`, `'chime'`, `'tick'`, `'pen'`).
- [x] **Law 6 / G1, G2, G6 (Zero-Bloat R5 Scope & Browser Safety):** Pure JS ESM, zero `node:*` / `src/render/*` / `src/studio/*` static imports in `src/index.js`, zero external libraries (`perfect-freehand`, `flubber`, `shiki`, WebGL, React, Vite all rejected in favor of thin pure-JS implementations).

---

## 7. Explicit W4-M2 Verification & Test Plan

### 7.1 Unit & Integration Tests (`node --test`)
1. `test/primitives.ink-stroke.test.js`: Variable-width polygon generation, `taperStart`/`taperEnd`, `drawProgress` `[0..1]`, `'highlighter'` mode (`meta.allowOverlap`), deterministic `wobble` per `seed` (bit-identical across runs), degenerate 0/1-point and coincident-point zero-`NaN` guards, exact `getLocalBounds()`.
2. `test/primitives.transform-matching-math.test.js`: `matchMathTokens` (`keyMap`, canonical `partId`, NFC text LCS fallback), `TransformMatchingMath` Node headless `getLocalBounds()` across `progress: 0 -> 0.5 -> 1`, `pathArc` trajectory curvature, mock-DOM `#fm-math-layer` span transforms + clean restoration at `0` and `1`, `0 -> 500 -> 120 -> 500` seek invariance.
3. `test/primitives.code-block.test.js`: Offline `tokenizeCode` (`js`, `ts`, `py`, `plain`, `RangeError` on unknown language), Vietnamese NFC string/comment handling, `patienceDiff` unique-anchor LCS alignment (insert/delete/reorder), `CodeBlock.getLineBounds()`, `focusLines` dimming, monochrome + `<= 2` accent budget compliance.
4. `test/primitives.contour-morph.test.js`: `resampleRing`, winding normalization, `alignRingRotation` cyclic minimum-cost rotation invariance (rotated square/star morphs without twisting), multi-subpath centroid collapse/split, `MorphShape` seek invariance & `VectorPath.setMorphTarget(..., { mode: 'flubber' })`.
5. `test/primitives.cinema-optics.test.js`: `ImpactFrameFX` exact integer `startFrame..startFrame+durationFrames` window + `insetMargin >= 6` perimeter guard; `ShutterMotionBlur` sub-frame evaluation + canonical `evaluateFrame(baseFrame)` state restoration; `ZoomedLens` recursion guard & magnification clip transform; `ShowPassingFlash` subcurve travel; `Node.fpsStep` (`12fps` quantization in `60fps` `Timeline` + `Stage` while `Camera` stays `60fps`); `TransitionSeries` (`fade`, `wipe`, `slide`, `zoomThrough`) seek invariance & invalid-type `RangeError`.
6. `test/core.composition.test.js` & `test/core.node.test.js` & `test/core.timeline.test.js`: Extended assertions for `TransitionSeries`, `quantizeFrame`/`quantizeTime`, and `Timeline` `fpsStep` target evaluation.
7. `test/index.barrel.test.js` & `test/qa.visual-auditor.test.js` & `test/render.hyper-render.test.js`: Updated module count (`41`), browser-safety graph check, `VisualAuditor` chromatic/contrast checks on W4-M2 nodes, and `isDynamicNode` coverage for `ImpactFrameFX` / `ShutterMotionBlur`.

### 7.2 Opaque-Box E2E Tests (`npm run test:e2e`, Real Chrome CDP + FFmpeg)
1. **Tier 1 (`test/e2e/tier1/w4-cinema-morph.e2e.mjs`):** Browser-live `TransformMatchingMath` (`#fm-math-layer` real KaTeX DOM `getBoundingClientRect` trajectories), `InkStroke`, `CodeBlock` Patience Diff, `MorphShape`, `ImpactFrameFX`, `ShutterMotionBlur`, `ZoomedLens`, `ShowPassingFlash`, `fpsStep: 12`, and `TransitionSeries`.
2. **Tier 2 (`test/e2e/tier2/w4-cinema-bounds.e2e.mjs`):** `VisualAuditor` Pass 1 + Pass 2 pixel audit across all W4-M2 primitives (including sampling right on an `ImpactFrameFX` frame to prove `checkEdgeBleed` passes with `insetMargin: 6`, `CodeBlock` WCAG `>= 4.5` contrast & `<= 2` accents, and `TransformMatchingMath` zero overlap at `p = 0.5`).
3. **Tier 3 / Tier 4 (`test/e2e/tier3/p6-w4m2-pipeline.e2e.mjs` & `test/e2e/tier4/s12-w4m2-cinema-showcase.e2e.mjs`):** Full `1080p60` MP4 render + `ffprobe` validation + `fremion audit --mp4` + dual-render determinism + `0 -> 300 -> 60 -> 300` seek parity.

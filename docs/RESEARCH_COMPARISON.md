# Deep Comparative Research: Remotion, Manim, Median-Lab Clockwork & Alan Becker

**Document Status:** Authoritative Research Synthesis (Milestone M1)  
**Sources Verified:** Context7 (`/remotion-dev/remotion`, `/manimcommunity/manim`, `/katex/katex`, `/excalidraw/excalidraw`), `median_lab_research.md`, Step 0 host/codebase survey (`Node v24.16.0`, `Chrome 158`, `FFmpeg 8.1.2`, `i3-7020U` / `7.9 GB RAM`, `fontTools` audit), and line-by-line inspection of the 7 prototype files in `e:\video-engine\`.

---

## 1. Executive Synthesis & 8-Dimension Comparative Matrix

Fremion Studio is not a clone of any single framework. Each reference system excels in one dimension and fails in another when applied to bilingual (Vietnamese/English) mathematical explainers on modest local Windows hardware:

| Dimension | Remotion | Manim (CE / 3b1b) | Median-Lab (`Clockwork`) | Alan Becker Animation | **Fremion Studio Verdict (`ADOPT` / `ADAPT` / `REJECT`)** |
|---|---|---|---|---|---|
| **1. Time & Determinism** | Integer `frame` (`useCurrentFrame()`), `fps`, `interpolate()`, closed-form `spring()`, `Sequence`/`Series`. | Play-loop advancing `dt` with stateful Mobject mutations + `ValueTracker` + `add_updater(mob, dt)` (can drift on seek). | Timeline cursor + `bake()` snapshot + `evaluate(t)` + script `beats`. | Pose-to-pose keyframes on 24/60fps grid with exact anticipation & hit-stop frames. | **ADOPT** Remotion's integer `frame` truth (`t = frame / fps`), `interpolate()`, `spring()`, `Sequence`/`Series`; **ADAPT** Clockwork `Timeline` (`bake/evaluate(frame)`) with pre-captured `from` baselines; **REJECT** Manim's stateful `dt` updaters (replace with pure `Signal`/`Computed`). |
| **2. Async Readiness** | `delayRender()` / `continueRender()` / `cancelRender()` blocks frame capture until fonts/assets settle. | Synchronous Python build prior to Cairo/OpenGL render. | Implicit browser load. | N/A (offline Flash/Animate). | **ADOPT** `RenderGate` (`delayRender`/`continueRender`/`cancelRender`) blocking capture until `document.fonts.ready`, bundled WOFF2 fonts, images, and audio decode complete. |
| **3. Scene Graph & Vector Geometry** | React DOM / CSS / SVG / Canvas components inside `<Composition>`. | `VMobject` cubic Bézier quadruples (`pointwise_become_partial`, `align_data`), `Axes.c2p`/`p2c`. | Canvas2D `Node`/`Group` (`BrushStroke`, `MathExpr`, `Plot2D`, `Iso3D`, `TimelineRuler`). | Tapered strokes, squash/stretch, arc paths, smear frames. | **ADOPT** Clockwork `Node`/`Group` Canvas2D hierarchy (fixed with scene-scoped IDs, full affine `getWorldBounds()`/`getScreenBounds()`, isolated `shadowBlur`/`blendMode`); **ADAPT** Manim cubic Bézier `VectorPath` (`subcurve` + `alignPaths`) & `Axes`; **REJECT** CSS `stroke-dashoffset`. |
| **4. Math & Bilingual Typography** | External HTML/KaTeX/MathJax in DOM. | External `latex` + `dvisvgm` compiling to SVG paths; `index_labels` / `TransformMatchingTex`. | Custom Canvas2D `MathExpr` parser (`getPart('yn')`). | Symbols drawn as physical props. | **REJECT** external TeXLive (`latex`+`dvisvgm`) & `<svg><foreignObject>` onto Canvas2D (tainting + font drop); **ADAPT** locally bundled `katex` (`trust: true`, `\htmlId`/`\htmlData`) inside camera-synced `#fm-math-layer` DOM + `.normalize('NFC')` Vietnamese (`@fontsource/be-vietnam-pro`, `@fontsource/inter`, `@fontsource/jetbrains-mono`; remove `Georgia`). |
| **5. Motion Language & Visual Grammar** | General web DOM; defaults easily degrade into PowerPoint card slides. | Exact math on black, but stiff uniform `smooth` rate-func; weak camera/weight energy. | Obsidian `#060608`, 95% monochrome, `>=60%` negative space, `<=2` surgical accents (`#EAB308`, `#60A5FA`), `power3.inOut`, trauma shake, `TimelineRuler`. | 12 Principles: squash & stretch, anticipation, staging, follow-through, arcs, timing, exaggeration, solid drawing, appeal. | **ADOPT** Median-Lab obsidian visual grammar + **ADAPT** all 12 Alan Becker principles into pure frame-evaluated JS helpers (`motion-fx.js`); **REJECT** PowerPoint card grids and multi-color AI slop. |
| **6. Audio & SFX Coupling** | `<Audio>` / `<Sequence>` mixed via FFmpeg during `renderMedia()`. | External audio files (`add_sound`) only. | **`AudioLayer` motion-coupled SFX**: every tween/action binds `sfx` cues; Procedural Foley + `.mp3`/`.wav` + BGM ducking. | Frame-accurate impacts, whooshes, ticks locked to visual peak frames. | **ADOPT** Clockwork motion-coupled `AudioEventGraph` (`48kHz` stereo) with Pure-JS `OfflineMixer` + `WavEncoder` sharing identical `Mulberry32` `generateFoleySamples()` math with Studio `WebAudioPlayer`, plus decoupled `VoiceoverAdapter`. |
| **7. Authoring & Collaboration** | Code-first JSX + Remotion Studio. | Code-first Python. | Storyboard in **Excalidraw** -> AI writes Clockwork code -> human tunes easing/timing. | Thumbnail -> Rough Keyframes -> In-betweens -> Polish. | **ADOPT** Dual-Mode Collaboration: Mode 1 Autonomous AI Director (`Brief -> Storyboard -> Code -> Visual QA`) + Mode 2 Bidirectional `.excalidraw` JSON v2 Bridge + interactive Browser Studio. |
| **8. Export Pipeline** | 300MB bundled Chromium + FFmpeg. | Cairo/OpenGL piped to FFmpeg. | Node + local Chrome via raw WebSocket CDP + local FFmpeg. | Flash SWF/MOV export. | **ADOPT** local system Chrome (`--headless=new`) via Node 24 native WebSocket CDP `Page.captureScreenshot({ format: 'png' })` piped backpressured (`queue depth = 1`) into local `ffmpeg` (`libx264 -preset fast -crf 18`) + `ffprobe`. **REJECT** 300MB Chromium downloads and `h264_nvenc`. |

---

## 2. Dimension-by-Dimension Deep Dives & Mathematical Justifications

### 2.1 Time, Interpolation, Springs & Timeline Determinism

#### Remotion Integer-Frame Clock vs. Manim Stateful `dt` Updaters
In Manim, `add_updater(mob, dt)` mutates a `Mobject` incrementally over frame steps $\Delta t$. If a viewer or interactive Studio scrubs backward from frame `600` to frame `120`, incremental `dt` state diverges unless the entire timeline is re-simulated from `0` or inverted. In contrast, Remotion computes every property as a pure function of integer `frame` (`t = frame / fps`).

Fremion Studio **adopts** Remotion's integer-frame purity (`frame ∈ [0, durationInFrames - 1]`, `fps = 60`), `Sequence` (`localFrame = parentFrame - from`), and `Series` (`next.from = prev.from + Math.round(prev.durationInFrames / playbackRate) + offset`), while **replacing** Manim's `ValueTracker + add_updater(dt)` with pure reactive `Signal` and `Computed` primitives evaluated deterministically inside `Timeline.evaluate(frame)`.

#### Exact `interpolate()` Specification
```js
interpolate(input, inputRange, outputRange, options = {})
// options: { extrapolateLeft: 'clamp', extrapolateRight: 'clamp', easing: (t) => t }
// Extrapolation modes: 'extend' | 'clamp' | 'identity' | 'wrap'
```
- **Validation:** Throw synchronously if `inputRange.length !== outputRange.length`, `inputRange.length < 2`, or `inputRange` is not strictly monotonically non-decreasing (`inputRange[i] < inputRange[i - 1]`).
- **Piecewise Mapping:** Locate segment `i` where `inputRange[i] <= input <= inputRange[i + 1]` (or extrapolate via left/right mode if outside `[inputRange[0], inputRange[last]]`), normalize `u = (input - x0) / (x1 - x0)`, apply `easing(u)`, and linearly interpolate `outputRange[i]` to `outputRange[i + 1]`.

#### Exact Analytical `spring()` ODE & Prototype Bug Analysis
The existing draft `src/core/easing.js:46-69` has three verified defects:
1. Line 50 hardcodes `const scale = 1.0;` regardless of `mass`, `stiffness`, `damping`, or `durationInFrames`.
2. Lines 61–64 execute the critically damped branch `1 - decay * (1 + omega0 * tau)` for *all* `zeta >= 1`, which is mathematically wrong for **overdamped** systems ($\zeta > 1$).
3. Lines 66–67 splice an artificial quadratic tail blend `lerp(val, 1, tail * tail)` for `t > 0.85`, distorting physical settling curves.

Additionally, `cubicBezier()` (`src/core/easing.js:31-38`) executes only 6 Newton-Raphson iterations and breaks early if `Math.abs(dx) < 1e-6`, without a binary bisection fallback on steep Bezier inflections; and `resolveEasing()` (`src/core/easing.js:138`) silently falls back to `'power3.inOut'` on unknown strings, hiding scene typos.

In `M2`, `src/core/easing.js` replaces this with Remotion-accurate analytical ODE evaluation across all three physical damping regimes, given natural frequency $\omega_0 = \sqrt{k / m}$ and damping ratio $\zeta = \frac{c}{2\sqrt{k \cdot m}}$ (where $m = \text{mass} > 0$, $k = \text{stiffness} > 0$, $c = \text{damping} > 0$; undamped $c \le 0$ throws when `durationInFrames` is omitted, and $T_{\text{rest}}$ search is capped at `maxSettleSec = 10`):

1. **Underdamped ($\zeta < 1$, outside critical band $|\zeta - 1| \ge 10^{-7}$)**, damped frequency $\omega_d = \omega_0 \sqrt{1 - \zeta^2}$:
   $$x(t) = 1 - e^{-\zeta \omega_0 t}\left(\cos(\omega_d t) + \frac{\zeta \omega_0}{\omega_d}\sin(\omega_d t)\right)$$
2. **Critically damped ($|\zeta - 1| < 10^{-7}$):** Snap directly to the critically damped formula to eliminate catastrophic cancellation in $\sqrt{\zeta^2 - 1}$ and $\gamma_1 - \gamma_2$ as $\zeta \to 1^\pm$:
   $$x(t) = 1 - e^{-\omega_0 t}(1 + \omega_0 t)$$
3. **Overdamped ($\zeta > 1$, outside critical band $|\zeta - 1| \ge 10^{-7}$)**, characteristic decay rates $\gamma_{1,2} = \omega_0\left(\zeta \pm \sqrt{\zeta^2 - 1}\right)$:
   $$x(t) = 1 - \frac{\gamma_1 e^{-\gamma_2 t} - \gamma_2 e^{-\gamma_1 t}}{\gamma_1 - \gamma_2}$$

**Signature Disambiguation & Remotion Order of Operations:**
- `spring({ frame, fps = 60, from = 0, to = 1, config, durationInFrames, delay = 0, reverse = false, durationRestThreshold = 0.005 })` is strictly the Remotion frame-accurate evaluator (throws if `frame` is omitted or non-finite), while `springEasing(config)` is a separate normalized `t ∈ [0, 1] -> [0, 1]` factory for `Timeline` / `resolveEasing`—eliminating any signature collision with the prototype `spring({ stiffness, damping })` helper.
1. **Natural Settling Horizon & Stretch:** Compute natural settle time $T_{\text{rest}}$ (capped at `maxSettleSec = 10`) after which $|x(t) - 1|$ remains $\le \text{durationRestThreshold}$ (default `0.005`). When `durationInFrames` is omitted, define the natural horizon as $T_{\text{rest}}$ (`round(T_rest * fps)` frames). When `durationInFrames != null` (guarded `>= 1`), scale local time $t_{\text{stretched}} = t \cdot (T_{\text{rest}} / (\text{durationInFrames} / \text{fps}))$.
2. **Normalized Stretch / Reverse:** When stretching or reversing (`durationInFrames != null || reverse`), normalize $x_{\text{norm}}(t) = x(t_{\text{stretched}}) / x(T_{\text{rest}})$ over $[0, x(T_{\text{rest}})]$, and if `reverse === true`, reflect time/progress across the active duration ($T_{\text{rest}}$ or `durationInFrames / fps`) so `reverse: true` starts cleanly at `1.0` (`to`) and settles at `0.0` (`from`) without a `~0.005` endpoint jump.
3. **Delay:** Evaluate at `localFrame = frame - delay`. If `localFrame <= 0`, return `from` directly (or `to` if `reverse`).
4. **Overshoot Clamping:** If `config.overshootClamping === true`, clamp normalized progress to $[0, 1]$ before mapping `from + (to - from) * progress`.

And for `cubicBezier(x1, y1, x2, y2)`, run up to 8 Newton-Raphson steps when $|\text{dx}| \ge 10^{-6}$, then seamlessly fall back to bracketed binary bisection on `[lo, hi]` with **`>= 22` iterations (canonically `26` iterations)** so $|x(t) - x_{\text{target}}| < 10^{-7}$ everywhere on $[0, 1]$, including extreme inflection curves such as `(0.999, 0, 0.001, 1)` and `(1, 0, 0, 1)`.

#### Timeline Baseline & Action Ordering Fix
Inspection of `src/core/timeline.js:298-347` revealed four determinism hazards:
- Only `_rootNodes` and `_cameras` were snapshotted (`lines 298-300`), leaving auxiliary objects (e.g., `Signal` instances) unreset across seeks.
- `lines 329-332` read `tw.target[k]` at evaluation time if `tw.from` was omitted: overlapping tweens on `(target, prop)` read mid-flight intermediate values (`from` drift), and non-numeric targets (strings like `'#EAB308'` or booleans) received `startVal = 0` (`line 332`) for `rawP < 0.5`.
- `lines 342-347` ran all `actions` *after* all `tweens` and passed `ac.easeFn(rawP)` instead of clamped steady-state `1` when `t >= ac.end && ac.persist`.
- `line 247` hardcoded `startTime + 0.016` in `impact()`, and `lines 286-293` omitted audio tracks in `getDuration()`.

**Fix:** `Timeline.bake()` automatically registers and snapshots *every* `tw.target` (including arrays/plain objects), resolves and freezes pre-captured `from` baselines per tween segment (using resolved preceding target state, never transient mid-flight values), holds `startVal` cleanly for non-numeric props when `rawP < 0.5` (never `0`), interleaves `actions` and `tweens` chronologically by `(start, insertionOrder)` (noting that because `Timeline.evaluate(frame)` resets all targets to initial state before every frame evaluation, `persist: true` invokes `ac.fn(1, t)` on **every** `evaluate(frame)` call where `t >= ac.end`, whereas `persist: false` only invokes `ac.fn` while `ac.start <= t <= ac.end`), uses `1 / this.fps` (or analytical decay) in `impact()`, and computes `getDuration()` across tweens, actions, beats, `sfxEvents`, `voiceTracks`, and finite `bgmTracks` (ignoring `bgm.end == null` on looping/open-ended BGM).

---

### 2.2 Async Readiness Gate (`RenderGate`)

**Adopt** Remotion's `delayRender(label)` / `continueRender(handle)` / `cancelRender(error)` model as `RenderGate`:
- Any asset loader (bundled WOFF2 `FontFace` / `document.fonts.ready`, KaTeX render passes, `ArchivalMedia` `HTMLImageElement.decode()`, WebAudio `decodeAudioData`) acquires a handle via `const h = ctx.delayRender('fonts')` and releases it via `ctx.continueRender(h)` (or fails loudly via `ctx.cancelRender(err)`).
- Headless capture (`src/render/headless-renderer.js`) and `VisualAuditor` await `RenderGate.waitForReady()` before capturing frame `0`, eliminating half-loaded font flashes (`FOUT`/`FOIT`) and blank image frames.

---

### 2.3 Scene Graph, Camera Log-Zoom & Manim Vector Primitives

#### Camera Log-Zoom & Shake Invariance (`src/core/camera.js`)
The prototype header (`camera.js:7`) claims logarithmic zoom, yet line 65 computes linear `z = Math.max(0.05, 1 + (this.zoom - 1) * parallax)` and lines 67–76 add shake `sx, sy` and drift `dx, dy` *after* `ctx.scale(z, z)`—amplifying camera shake `4x` in screen pixels when `zoom = 4`! Furthermore, `captureInitialState()` (`lines 38-48`) omits `shakeFreq`, `shakeMaxOffset`, `shakeMaxRot`, and `driftSpeed`.

**Canonical Mathematical Fix:**
1. **True Logarithmic/Exponential Parallax Zoom:**
   $$z(\text{parallax}) = \max\left(0.05,\; \text{zoom}^{\text{parallax}}\right) = \text{Math.pow}(\max(0.05, \text{this.zoom}),\; \text{parallax})$$
   Interpolating `logZoom` linearly (or using exponential curves on `zoom`) ensures `1x -> 2x -> 4x` traverses equal visual scale per second, and parallax planes (`0.25`, `1.0`) preserve natural depth ratios.
2. **Zoom-Invariant Screen-Space Shake & Drift:** Apply screen-space shake `(sx, sy)` and breathing drift `(dx, dy)` in post-scale screen pixels (before `ctx.scale(z, z)` or divided by `z`), so `shakeMaxOffset = 22` always means `<= 22px` on the `1920x1080` frame regardless of zoom magnification.
3. **Explicit Transform Utilities:** Provide `getTransformMatrix(width, height, t, parallax)`, `worldToScreen(wx, wy, width, height, t, parallax)`, `screenToWorld(sx, sy, width, height, t, parallax)`, and `focusOn(nodeOrBounds, { padding, maxZoom })` for both `Stage` Canvas2D rendering and `#fm-math-layer` CSS `matrix(...)` sync.

#### Scene Graph Affine Bounds & State Isolation (`src/core/node.js`)
Prototype `node.js` has four verified bugs: module-global `_nextId` (`line 7`), primitive-only `captureInitialState()` (`lines 76-86`), rotation/ancestor-scale-ignorant `getWorldPosition()`/`getWorldBounds()` (`lines 105-128`), and `shadowColor`/`shadowBlur`/`globalCompositeOperation` leaking from parents onto children (`lines 152-164`).

**Canonical Fix:**
- Replace `_nextId` with deterministic scene/stage-scoped counters (`stage.allocateId(prefix)`).
- Deep-clone plain objects, typed arrays, and nested arrays during `captureInitialState()`/`resetToInitialState()`.
- Compute exact 2D homogeneous affine matrix $M_{\text{world}} = M_{\text{parent}} \cdot T(x, y) \cdot R(\theta) \cdot S(s_x, s_y)$ and transform all 4 corners of `getLocalBounds()` to derive exact axis-aligned world bounds `getWorldBounds()` and screen bounds `getScreenBounds(camera, width, height, t)` (supporting `parallax === 0` HUD nodes).
- Wrap `this.draw(ctx, t, stage)` inside its own inner `ctx.save(); ... ctx.restore();` before iterating `this.children`, preventing parent `glowBlur` and `blendMode` from bleeding into child nodes.

#### Manim-Adapted `VectorPath` & `Axes` (`src/primitives/vector-path.js`, `src/primitives/axes.js`)
- **`VectorPath`:** Stores geometry as an array of cubic Bézier quadruples `[P0, C1, C2, P1]`. Progressive `Write`/`Create` animations use **analytical De Casteljau subdivision** (`subcurve(t0, t1)`): splitting any cubic segment at parameter $u \in [0, 1]$ via
  $$Q_0 = P_0,\quad Q_1 = (1-u)P_0 + uC_1,\quad R_2 = (1-u)C_2 + uP_1,\quad H = (1-u)C_1 + uC_2$$
  $$Q_2 = (1-u)Q_1 + uH,\quad R_1 = (1-u)H + uR_2,\quad Q_3 = R_0 = (1-u)Q_2 + uR_1$$
  This yields crisp progressive stroke drawing with exact round caps and tangents—far superior to fragile CSS `stroke-dashoffset`. For degenerate inputs, `subcurve(t0, t1)` clamps `t0, t1` to `[0, 1]` and returns an empty/single-point zero-length segment cleanly whenever `t1 <= t0` (preventing `(1 - t0)` zero-division and `NaN` control points on `t0 === t1`, such as `(0, 0)` or `(1, 1)`). Structural morphing uses `alignPaths(pathA, pathB)` to subdivide the shorter path at `u = 0.5` until segment counts match, then linearly interpolates control points.
- **`Axes` & `NumberPlane`:** Provides exact `c2p(x, y)` and `p2c(px, py)` conversions, asymptote-safe `plot(fn, { xRange, samples, asymptoteThreshold })` (lifting the pen via `moveTo` on `!Number.isFinite(y)` or excessive vertical jump), `areaUnderCurve(fn, a, b)`, `tangentLine(fn, x, dx)`, and `riemannRects(fn, a, b, n)`.

---

### 2.4 Math Rendering & Bilingual Vietnamese Typography

#### Why Dual-Layer Stage (`#fm-stage` + `#fm-math-layer`) Wins Over `<foreignObject>` and External TeX
1. **External LaTeX + `dvisvgm` (Manim): REJECTED.** Violates R5 Zero-Bloat by requiring a multi-gigabyte TeXLive/MiKTeX installation and invokes slow per-equation subprocesses.
2. **KaTeX inside `<svg><foreignObject>` -> `ctx.drawImage()`: REJECTED.** Verified Chromium behavior: `<foreignObject>` with external `@font-face` WOFF2 URLs drops web fonts inside SVG image contexts unless every font is base64-inlined per render, and taints Canvas2D (`SecurityError` on `getImageData` / `toDataURL`). Moreover, Context7 `/katex/katex` confirms KaTeX `output` only supports `'html' | 'mathml' | 'htmlAndMathml'`.
3. **Pure-JS Custom TeX Parser on Canvas2D: REJECTED for Wave 1.** Re-implementing TeX fraction/radical/integral/script kerning and Vietnamese `\text{}` metrics from scratch risks subtle typographic bugs.
4. **Taint-Free Dual-Layer Composited Stage (`<canvas id="fm-stage">` + `<div id="fm-math-layer">`): ADOPTED.**
   - `<canvas id="fm-stage" width="1920" height="1080">` draws obsidian background, radial bloom, deterministic seeded film grain, `VectorPath`, `Axes`, `Iso3D`, `Table`, `Particles`, `ArchivalMedia`, Alan Becker FX, and `TimelineRuler`.
   - `<div id="fm-math-layer">` overlays KaTeX-rendered DOM elements (`pointer-events: none`) transformed by the **exact same 2D affine matrix** as the Canvas2D camera and `Node` hierarchy.
   - **Per-Token Targeting (`expr.getPart(tokenId)`):** KaTeX is configured with `{ trust: true, strict: false }` (and `throwOnError: true` in audit/render), instrumenting named sub-expressions via `\htmlId{fm_tok_<nodeId>_<part>}{...}` / `\htmlData`. Querying `span.getBoundingClientRect()` inverse-mapped through the viewport scale returns pixel-accurate bounding boxes for Canvas2D `#EAB308` highlight boxes, `Underbrace`, `VectorArrow`, `CrossOut`, and `VisualAuditor` overlap/clipping checks.
   - **Zero-Taint Lossless Capture:** Chrome CDP `Page.captureScreenshot({ format: 'png' })` captures the unified composited browser frame (`#fm-stage` + `#fm-math-layer`) with all WOFF2 fonts intact.

#### Vietnamese Diacritics & Font Audit (`fontTools` Verification)
Step 0 `fontTools` testing against 134 Vietnamese diacritic codepoints (`ĂÂĐÊÔƠƯ...ậệỉộứỳ...`) in `C:\Windows\Fonts` proved:
- **`Georgia` (`georgia.ttf`) is MISSING 92 Vietnamese characters** (`Ơ, Ư, Ả, Ạ, Ắ`, etc.) and **MUST be removed** from `TYPOGRAPHY` in `src/core/palette.js:34`.
- `Inter`, `Be Vietnam Pro`, `JetBrains Mono`, and `STIX Two Math` are **not pre-installed** on Windows.
- `Segoe UI`, `Cambria Math`, `Arial`, `Times New Roman`, `Consolas`, and `Cascadia Code` have **0 missing Vietnamese glyphs** (with `Cambria Math` also having 0 missing math glyphs out of 41 tested).
- **Mandatory Solution:** Bundle `@fontsource/be-vietnam-pro`, `@fontsource/inter`, `@fontsource/jetbrains-mono` (OFL-1.1), and `katex` (MIT) WOFF2 assets locally under `assets/fonts/` and `assets/katex/`, serve them from `127.0.0.1`, normalize all text via `.normalize('NFC')`, and await `document.fonts.ready` inside `RenderGate`.

---

### 2.5 Motion Language: Alan Becker's 12 Principles in Pure Deterministic JS

Every principle from Alan Becker (*Animation vs. Math / Physics*) is formalized as pure frame-evaluated math in `src/primitives/motion-fx.js` and `src/core/easing.js`:

| # | Alan Becker Principle | Fremion Studio Deterministic Math / API |
|---|---|---|
| 1 | **Squash & Stretch** | `squashStretch(node, stretch)` preserves 2D area: $s_y = \text{clamp}(s, 0.05, 10)$, $s_x = 1 / s_y$, anchored at impact surface pivot. |
| 2 | **Anticipation** | `back.in` easing or composite `[0 -> -0.15Δ -> +1.0Δ]` windup over `[0, 0.22D, D]` with scale compression (`scaleY: 0.88, scaleX: 1.14`) and `"tick"`/`"windup"` SFX. |
| 3 | **Staging** | Median-Lab `>= 60%` negative space, `camera.focusOn(target)`, dimming inactive context to `opacity: 0.18`, `#EAB308` highlight box. |
| 4 | **Straight Ahead & Pose-to-Pose** | Pose-to-pose via `Timeline` keyframes & `beats`; Straight-ahead via deterministic `Mulberry32(seed)` / `Particles` / analytical ODE trajectories. |
| 5 | **Follow-Through & Overlapping Action** | `staggerTo` (`40–80ms` lag) + `followThrough(parentPos, frame, stiffness, damping)` damped spring on attached labels/tails/arrows. |
| 6 | **Slow In & Slow Out** | `power3.inOut`, `expo.out`, `cubicBezier(0.16, 1, 0.3, 1)` (`snappy`); raw `linear` banned for camera/subject motion. |
| 7 | **Arcs** | `arcMove(node, p0, p1, arcHeight)` evaluates quadratic Bézier $P(u) = (1-u)^2 P_0 + 2(1-u)u P_c + u^2 P_1$ rather than straight-line interpolation. |
| 8 | **Secondary Action** | Contact ripple rings, spark bursts, `#EAB308` glow pulses on hit, subtle `camera.driftAmp` breathing. |
| 9 | **Timing & Hit-Stop** | Beat-locked cadence (`0.18–0.30s` micro-snaps, `0.45–0.75s` reveals, `0.9–1.4s` camera moves) + `hitStop(frames = 2)` brief freeze at peak collision before rebound. |
| 10 | **Exaggeration** | `back.out` / underdamped `spring`, velocity-scaled `smearTrail` ghost echoes, and `camera.impact(trauma)`. |
| 11 | **Solid Drawing** | `Iso3D` wireframe/plane projection with depth sorting, back-face culling, `#FFFFFF` vs `#52525B` rim contrast, and parallax planes (`0.25`, `1.0`, `0`). |
| 12 | **Appeal** | `1–2px` crisp geometry, generous breathing room, deliberate focal hierarchy, zero visual noise. |

---

### 2.6 Audio, Export Pipeline & Hardware-Conscious Tradeoffs

1. **Pure-JS 48kHz `OfflineMixer` vs. Chrome `OfflineAudioContext`:**
   `architecture_research.md` initially considered `OfflineAudioContext` inside headless Chrome, whereas `PROJECT.md` settles on a **Pure-JS 48kHz stereo `OfflineMixer`** (`src/audio/offline-mixer.js` + `src/audio/wav-encoder.js` + FFmpeg-decoded `.mp3`/`.wav` cache in `src/audio/sample-bank.js`). Both `OfflineMixer` and Browser Studio's `WebAudioPlayer` (`AudioContext`) invoke the exact same deterministic `generateFoleySamples()` (`src/audio/foley.js`, `Mulberry32`-seeded `whoosh`, `impact`, `subDrop`, `tick`, `click`, `pen`, `chime`) and consume the identical `AudioEventGraph`. Benefits: audio unit tests execute in milliseconds in pure Node without launching Chrome, and WAV export has zero browser codec variance.
2. **CDP `Page.captureScreenshot` PNG Queue Depth 1 vs. Raw Canvas Readback:**
   Step 0 benchmarks on the local host (`Intel i3-7020U`, 2C/4T, `7.9 GB RAM`, no NVIDIA GPU) measured `Page.captureScreenshot({ format: 'png' })` at `122.9 ms/frame` (`~8.1 fps`) vs `canvas.toDataURL` at `78.0 ms/frame`, and `FFmpeg libx264 -preset fast` at `37 fps`. However, raw `<canvas>` readback cannot see `#fm-math-layer` KaTeX DOM elements, and `h264_nvenc` fails on this machine. Per `PROJECT.md` and Law 3 (Quality over Speed), Fremion Studio captures the composited dual-layer viewport via Chrome CDP **`Page.captureScreenshot({ format: 'png' })`** piped backpressured (`image2pipe` PNG, **queue depth = 1**) directly into `ffmpeg` (`libx264 -preset fast -crf 18 -pix_fmt yuv420p` + `mix.wav` `-c:a aac -b:a 192k`). Queue depth 1 keeps peak memory tiny within `7.9 GB RAM` while delivering lossless composited 1080p60 output (~3.7 min for a 30s 60fps video).

---

## 3. Summary Table: Existing Prototype Audit & M2 Remediation Plan

Verified directly against the **only 7 files** currently present in `e:\video-engine\`:

| Existing File | Verified Prototype Defects (Line-Level) | Canonical M2 Remediation |
|---|---|---|
| `package.json` | Missing `./bin/fremion.js` & `./test/*.test.js`; zero dependencies (`package.json:6-20`); `./test/*.test.js` glob omits nested `test/e2e/*.test.js`. | Add `katex`, `@fontsource/be-vietnam-pro`, `@fontsource/inter`, `@fontsource/jetbrains-mono`; expand test script / add `test:e2e` in M2/M7; implement `bin/fremion.js` in M6. |
| `src/core/palette.js` | `TYPOGRAPHY.math` (`line 34`) includes `Georgia` (missing 92 Vietnamese glyphs); `Inter`/`JetBrains Mono` absent on Windows. | Remove `Georgia`; prioritize bundled `"Be Vietnam Pro"`, `"Inter"`, `"JetBrains Mono"`, KaTeX fonts, and Windows Vietnamese-complete fallbacks (`"Segoe UI"`, `"Cambria Math"`, `"Cascadia Code"`). |
| `src/core/easing.js` | `cubicBezier` (`lines 31-38`) lacks bisection fallback; `spring` (`lines 50-67`) hardcodes `scale=1.0`, omits `zeta > 1` branch, splices `0.85` tail; `resolveEasing` (`line 138`) silently falls back on unknown strings; missing `interpolate()`. | Implement Newton+bisection `cubicBezier`; Remotion-accurate 3-regime analytical `spring` (`stretch -> reverse -> delay`, `overshootClamping`); multi-segment `interpolate()`; strict throwing `resolveEasing()`. |
| `src/core/camera.js` | `applyTransform` (`line 65`) uses linear `1 + (zoom - 1) * parallax` despite docstring claiming log-zoom (`line 7`); adds shake/drift after `scale(z, z)` (`lines 67-76`); `captureInitialState()` (`lines 38-48`) omits 4 shake/drift fields; missing `worldToScreen`/`screenToWorld`/`focusOn`. | Implement `Math.pow(Math.max(0.05, zoom), parallax)`, zoom-invariant screen-space shake/drift, complete snapshot, `getTransformMatrix()`, `worldToScreen()`, `screenToWorld()`, `focusOn()`. |
| `src/core/node.js` | Module-global `let _nextId = 1` (`line 7`); primitive-only `captureInitialState()` (`lines 76-86`); `getWorldPosition()`/`getWorldBounds()` (`lines 105-128`) ignore rotation & ancestor scale; `shadowBlur`/`blendMode` (`lines 139,152-164`) leak to children; missing `getScreenBounds()`. | Scene-scoped deterministic IDs; deep state snapshot; full 2D affine `getWorldMatrix()`/`getWorldPosition()`/`getWorldBounds()`/`getScreenBounds()`; inner `ctx.save()/restore()` isolating own `draw()` from children. |
| `src/core/stage.js` | `grainOpacity` & `_grainCanvas` (`lines 18,23`) are dead unrendered stubs; HUD inline `translate(W*0.5, H*0.5)` (`line 76`); no `#fm-math-layer` sync or `Composition` binding. | Implement deterministic `Mulberry32`-seeded `_grainCanvas` render pass; synchronize `#fm-math-layer` DOM transforms/opacity/clipRect; unify HUD bounds via `getScreenBounds()`. |
| `src/core/timeline.js` | Continuous float `t` (`line 312`); snapshots only `_rootNodes`/`_cameras` (`lines 298-300`); overlapping tween `from` drift & `0` fallback for strings (`lines 329-337`); `actions` always run after `tweens` (`lines 342-347`); hardcoded `0.016` in `impact()` (`line 247`); `getDuration()` omits audio (`lines 286-293`); legacy audio fields. | Integer `frame` evaluation (`t = frame / fps`); auto-snapshot all targets; pre-captured `from` baselines; hold `startVal` for discrete props; chronological interleaving of actions & tweens (with `persist: true` invoking `ac.fn(1, t)` on every evaluation past `ac.end`); `1 / fps` `impact()`; finite-audio-inclusive `getDuration()`; `toAudioEventGraph()` emitting canonical `AudioEventGraph`. |

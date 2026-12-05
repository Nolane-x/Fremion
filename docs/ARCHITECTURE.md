# Fremion Studio — Technical Architecture Specification

**Document Status:** Authoritative Technical Specification (Wave 1–3 Implemented)  
**Target Environment:** Node.js `>=22.0.0` (verified `v24.16.0`), Pure JS ESM (`"type": "module"`), Local Chrome (`--headless=new`, CDP 1.3), Local `ffmpeg`/`ffprobe` (`8.1.2`), `1920x1080` @ `60fps`, `48kHz` stereo audio

---

## 1. System Overview & Architectural Pillars

Fremion Studio (`e:\video-engine\`) is a deterministic, code-first 2D educational explainer video engine built in Pure JavaScript with zero heavy external runtimes (no Python, Manim, TeXLive, 300MB bundled Chromium, or React/Webpack build pipeline).

The architecture rests on five non-negotiable pillars:

1. **Canonical Integer-Frame Determinism (`1920x1080`, `60fps`):** Every visual state derives purely from integer `frame` (`t = frame / fps`, `frame ∈ [0, durationInFrames - 1]`), governed by `Composition`, `Sequence`/`Series`, `RenderGate`, pure `Signal`/`Computed`, and `Timeline.evaluate(frame)` with pre-captured `from` baselines.
2. **Taint-Free Dual-Layer Composited Stage (`#fm-stage` + `#fm-math-layer`):** `<canvas id="fm-stage" width="1920" height="1080">` renders obsidian backdrops, seeded grain, `VectorPath` (De Casteljau `subcurve` + `alignPaths`), `Axes`/`Plot2D`, `Iso3D`, `Table`, `Particles`, `ArchivalMedia`, Alan Becker kinetic FX, and `TimelineRuler`. `<div id="fm-math-layer">` overlays locally bundled KaTeX DOM equations (`trust: true` with `\htmlId`/`\htmlData` per-token targeting) synchronized to the exact Camera 2D affine matrix—yielding exact Vietnamese/LaTeX typography and `O(1)` per-token `getBoundingClientRect()` without `<foreignObject>` canvas tainting.
3. **Motion-Coupled 48kHz Audio Parity:** A single `AudioEventGraph` drives both Node's Pure-JS 48kHz `OfflineMixer` (`WavEncoder` 16-bit RIFF WAV + FFmpeg-decoded `.mp3`/`.wav` `SampleBank` + BGM sidechain ducking + `[-1, 1]` limiter clamp) and Browser Studio's live `WebAudioPlayer`, sharing identical `Mulberry32`-seeded `generateFoleySamples()` PCM math and a decoupled `VoiceoverAdapter` interface.
4. **Dual Collaboration Modes:** Autonomous Mode 1 (`DirectorBrief -> .excalidraw -> Scene ESM -> VisualAuditor -> MP4`) and Human-in-the-Loop Mode 2 (lossless bidirectional `.excalidraw` JSON v2 bridge + interactive Browser Studio).
5. **Hardware-Conscious 1080p60 Export & 2-Pass Visual QA:** Local system Chrome (`--headless=new`) controlled over Node 24 native `WebSocket` CDP captures the composited dual-layer viewport via `Page.captureScreenshot({ format: 'png' })` at **queue depth = 1** piped (`image2pipe`) into `ffmpeg` (`libx264 -preset fast -crf 18 -pix_fmt yuv420p` + `aac 192k`), verified by `ffprobe` and audited by `VisualAuditor` (Pass 1 geometry + Pass 2 pixel RGBA).

---

## 2. Canonical Repository Layout & Prototype Migration Map

### 2.1 Authoritative Directory Layout

```text
e:\video-engine\
├── package.json
├── bin\fremion.js
├── docs\
│   ├── NORTH_STAR.md
│   ├── RESEARCH_COMPARISON.md
│   ├── ARCHITECTURE.md
│   ├── ROADMAP.md
│   ├── AI_DIRECTOR_GUIDE.md
│   └── adr\                         # Wave 2–3 Architecture Decision Records (001–009)
├── assets\
│   ├── archival\                    # Offline archival plates (portrait-scholar-01.png, archival-grid-plate.png, archival-plate.svg)
│   ├── fonts\                       # Bundled offline WOFF2 (@fontsource/be-vietnam-pro, @fontsource/inter, @fontsource/jetbrains-mono)
│   ├── katex\                       # Bundled offline KaTeX CSS, JS & fonts (zero CDN)
│   ├── maps\                        # Offline GeoJSON borders (eurasia-silk-road.geojson, world-simplified.geojson)
│   └── sfx\                         # Real .wav/.mp3 audio fixtures/samples
├── src\
│   ├── index.js                     # 100% browser-safe public barrel (36 modules)
│   ├── core\                        # prng, palette, easing, signal, camera, node, composition, timeline, stage
│   ├── primitives\                  # Wave 1–3 primitives (vector-path..particles + molecule-2d, vector-field-2d, wave-optics, data-series, geo-map-2d, system-architecture, stick-character-rig)
│   ├── audio\                       # foley, sample-bank, wav-encoder, offline-mixer, webaudio-player, voiceover-adapter
│   ├── bridge\                      # excalidraw-codec
│   ├── director\                    # director-pipeline (incl. repairSceneBlueprint self-repair loop)
│   ├── qa\                          # visual-auditor
│   ├── render\                      # cdp-client, headless-renderer, ffmpeg-muxer
│   └── studio\                      # server.js, ui\ (index.html, studio.js, studio.css)
├── scenes\
│   ├── wave1-physics-math\          # Wave-1 sample video + storyboard.excalidraw + director-brief.json
│   ├── wave2-stem\                  # Wave-2 STEM flagship + storyboard.excalidraw + director-brief.json
│   └── wave3-multidomain\           # Wave-3 multi-domain flagship + storyboard.excalidraw + director-brief.json
└── test\
    ├── core.*.test.js
    ├── primitives.*.test.js
    ├── audio.*.test.js
    ├── bridge.*.test.js
    ├── director.*.test.js
    ├── qa.*.test.js
    ├── render.*.test.js
    ├── studio.*.test.js
    └── e2e\                         # Opaque-box E2E test suite (Tiers 1-4 + Tier 5)
```

### 2.2 Prototype Baseline & M2 Migration Map

Currently, `e:\video-engine\` contains **exactly 7 files**: `package.json` and `src/core/{palette,easing,camera,node,stage,timeline}.js`. No other `src/`, `bin/`, `assets/`, `scenes/`, or `test/` files exist yet. Every verified line-level defect in those 7 files must be resolved in Milestone `M2` (and `bin/fremion.js` in `M6`):

| Existing File | Verified Line-Level Defects | Canonical Target Fix |
|---|---|---|
| `package.json:6-20` | Zero `dependencies`; `./bin/fremion.js` & `./test/*.test.js` missing; `test` glob omits nested `test/e2e/*.test.js`. | Add `katex`, `@fontsource/be-vietnam-pro`, `@fontsource/inter`, `@fontsource/jetbrains-mono` in M2; update test script / add `test:e2e` for nested suites; implement `bin/fremion.js` in M6. |
| `src/core/palette.js:30-37` | `TYPOGRAPHY.math` (`line 34`) includes `Georgia` (verified missing 92 Vietnamese diacritic characters); `Inter`/`JetBrains Mono` absent from `C:\Windows\Fonts`. | Remove `Georgia` completely; prioritize bundled `"Be Vietnam Pro"`, `"Inter"`, `"JetBrains Mono"`, KaTeX fonts, and Windows Vietnamese-complete fallbacks (`"Segoe UI"`, `"Cambria Math"`, `"Cascadia Code"`). |
| `src/core/easing.js:31-68,135-139` | `cubicBezier` (`lines 31-38`) lacks bisection fallback when `dx < 1e-6`; `spring` (`lines 50-67`) hardcodes `scale=1.0`, evaluates critically damped formula for `zeta > 1` (overdamped bug), splices artificial `0.85` tail; `resolveEasing` (`line 138`) silently falls back on unknown strings; lacks `interpolate()`. | Add Newton+bisection `cubicBezier`; Remotion-accurate 3-regime analytical `spring` (`zeta < 1`, `zeta === 1`, `zeta > 1`, `stretch -> reverse -> delay`, `overshootClamping`); multi-segment `interpolate()`; strict throwing `resolveEasing()`. |
| `src/core/camera.js:7,38-48,65-76` | Docstring (`line 7`) promises log-zoom, but `line 65` computes linear `1 + (zoom - 1) * parallax`; `lines 67-76` add shake/drift after `ctx.scale(z, z)` (4x pixel amplification at 4x zoom); `captureInitialState()` (`lines 38-48`) omits `shakeFreq`, `shakeMaxOffset`, `shakeMaxRot`, `driftSpeed`; lacks transform/focus helpers. | Implement true log-zoom `Math.pow(Math.max(0.05, zoom), parallax)`; apply screen-space shake & drift before `ctx.scale(z, z)`; snapshot all camera fields; add `getTransformMatrix()`, `worldToScreen()`, `screenToWorld()`, `focusOn()`. |
| `src/core/node.js:7,76-86,105-128,139,152-164` | Module-global `let _nextId = 1` (`line 7`); primitive-only `captureInitialState()` (`lines 76-86`); `getWorldPosition()`/`getWorldBounds()` (`lines 105-128`) ignore rotation & ancestor scale; `shadowBlur`/`blendMode` (`lines 139,152-164`) leak onto children; missing `getScreenBounds()`. | Scene/stage-scoped deterministic IDs; deep clone for arrays/objects on snapshot/reset; full 2D affine `getWorldMatrix()`/`getWorldPosition()`/`getWorldBounds()`/`getScreenBounds()`; isolate `this.draw()` inside an inner `ctx.save()/restore()` prior to child recursion. |
| `src/core/stage.js:18,23,42-96` | `grainOpacity` & `_grainCanvas` (`lines 18,23`) are dead stubs never rendered; HUD uses inline `translate(W*0.5, H*0.5)` (`line 76`); lacks `#fm-math-layer` DOM transform sync and `Composition` binding. | Generate and composite deterministic `Mulberry32`-seeded `_grainCanvas`; synchronize `#fm-math-layer` CSS transform/opacity/clipRect; unify HUD screen bounds via `Node.getScreenBounds()`. |
| `src/core/timeline.js:28-349` | Float `t` (`line 312`); snapshots only `_rootNodes`/`_cameras` (`lines 298-300`); overlapping tween `from` drift & transient `0` on strings (`lines 329-337`); `actions` always run after `tweens` (`lines 342-347`); hardcoded `0.016` in `impact()` (`line 247`); `getDuration()` omits audio (`lines 286-293`); legacy audio keys (`id`/`src`/`gain`/`start`). | Integer `frame` evaluation (`t = frame / fps`); snapshot all tween targets; freeze pre-captured `from` baselines at `bake()` (with dirty-flag invalidation); hold `startVal` for non-numeric props before `rawP >= 0.5`; interleave `actions` and `tweens` chronologically (with `persist: true` passing `1` on every evaluation past `ac.end`); use `1 / fps` in `impact()`; include finite audio tails in `getDuration()`; emit canonical `AudioEventGraph` via `toAudioEventGraph()`. |

---

## 3. Deterministic Core Engine (`src/core/`)

All 9 modules under `src/core/`:

### 3.1 `src/core/prng.js`
- `createPrng(seed)` implementing **Mulberry32** (`seed >>> 0`), returning deterministic `[0, 1)` floats (`next()`), integer ranges (`int(min, max)`), Gaussian approximations (`gaussian()`), and deterministic sub-seed derivation `deriveSeed(baseSeed, labelString)` (FNV-1a hash mixing).
- `pseudoNoise(seed, x)` pure stateless 1D noise for trauma shake and organic drift without shared state.

### 3.2 `src/core/palette.js`
Authoritative frozen constants matching `PROJECT.md` and `VisualGrammar`:
```js
export const PALETTE = Object.freeze({
  bg: '#060608',
  bgDeep: '#020203',
  bgElevated: '#101014',
  bgSubtle: '#17171D',
  inkPure: '#FFFFFF',
  ink: '#F5F5F7',
  inkMuted: '#A1A1AA',
  inkDim: '#52525B',
  inkFaint: '#27272A',
  accentAmber: '#EAB308',
  accentAmberGlow: 'rgba(234, 179, 8, 0.32)',
  accentSlate: '#60A5FA',
  accentSlateGlow: 'rgba(96, 165, 250, 0.28)',
  accentCoral: '#F87171',
  accentTeal: '#14B8A6',
});

export const TYPOGRAPHY = Object.freeze({
  sans: '"Be Vietnam Pro", "Inter", "Segoe UI", -apple-system, BlinkMacSystemFont, "Helvetica Neue", Arial, sans-serif',
  math: '"KaTeX_Main", "Cambria Math", "Times New Roman", "Be Vietnam Pro", "Segoe UI", serif',
  mono: '"JetBrains Mono", "Cascadia Code", Consolas, "Courier New", monospace',
});

export const LAYOUT = Object.freeze({
  width: 1920,
  height: 1080,
  fps: 60,
  safeX: 120,
  safeY: 80,
  rulerHeight: 132,
});
```
> **Strict Rule:** `Georgia` is permanently excluded from `TYPOGRAPHY` because `fontTools` verified it lacks 92 Vietnamese diacritics (`Ơ, Ư, Ả, Ạ, Ắ...`).

### 3.3 `src/core/easing.js`
- `cubicBezier(x1, y1, x2, y2)`: Solves $B_x(t) = x$ with up to 8 Newton-Raphson iterations when $|B_x'(t)| \ge 10^{-6}$, falling back seamlessly to bracketed binary bisection (`[lo, hi]`, `>= 22` iterations—canonically `26` iterations), guaranteeing $|B_x(t) - x| < 10^{-7}$ even on extreme inflection curves such as `(0.999, 0, 0.001, 1)`.
- `interpolate(input, inputRange, outputRange, opts = {})`:
  - `opts`: `{ extrapolateLeft = 'clamp', extrapolateRight = 'clamp', easing = (t) => t }` where modes are `'extend' | 'clamp' | 'identity' | 'wrap'`.
  - Throws `Error` on mismatched range lengths, `< 2` points, or non-monotonic `inputRange`.
- `spring({ frame, fps = 60, from = 0, to = 1, config = {}, durationInFrames, delay = 0, reverse = false, durationRestThreshold = 0.005 })` vs. `springEasing(config = {})`:
  - **Signature Disambiguation:** `spring({ frame, ... })` is strictly the Remotion frame-accurate evaluator (throws if `frame` is missing or non-finite), whereas `springEasing(config)` is a separate normalized `t ∈ [0, 1] -> [0, 1]` factory for `Timeline` / `resolveEasing` (eliminating signature collision with the draft `spring({ stiffness, damping })` helper).
  - `config`: `{ mass = 1, stiffness = 100, damping = 10, overshootClamping = false }` (`mass > 0`, `stiffness > 0`, `damping > 0`).
  - Computes $\omega_0 = \sqrt{k / m}$, $\zeta = c / (2\sqrt{k m})$, and evaluates exact analytical solutions for $\zeta < 1$ (underdamped), $|\zeta - 1| < 10^{-7}$ (snapped directly to the critically damped formula $1 - e^{-\omega_0 t}(1 + \omega_0 t)$ to prevent $\sqrt{\zeta^2 - 1}$ / $\gamma_1 - \gamma_2$ cancellation), and $\zeta > 1$ (overdamped: $\gamma_{1,2} = \omega_0(\zeta \pm \sqrt{\zeta^2 - 1})$).
  - **Edge Guards & Normalization:** Requires `damping > 0` (throwing on undamped `damping <= 0` when `durationInFrames` is omitted, and capping natural settling-time $T_{\text{rest}}$ search at `maxSettleSec = 10`, where $T_{\text{rest}}$ is the time after which $|x(t) - 1|$ remains $\le \text{durationRestThreshold}$). When `durationInFrames` is omitted, defines the active horizon from natural $T_{\text{rest}}$. When stretching (`durationInFrames != null`) or reversing (`reverse === true`), normalizes $x(t)$ over $[0, x(T_{\text{rest}})]$ so `reverse: true` starts cleanly at `1.0` (`to`) and settles at `0.0` (`from`) without a `~0.005` endpoint jump.
  - Applies Remotion exact order of operations: **duration stretch -> reverse -> delay -> overshootClamping**. Returns `from` if `frame <= delay` (or `to` if `reverse`), and guards `durationInFrames >= 1`.
- `EASINGS` & `resolveEasing(ease)`: Includes `linear`, `power2/3/4.{in,out,inOut}`, `expo.{in,out,inOut}`, `sine.inOut`, `back.{in,out,inOut}`, `elastic.out`, `smooth`, `snappy`, `dramatic`, `spring` (`springEasing()`), `springGentle`, `springSnappy`. **Throws** `Error(\`Unknown easing preset: ${ease}\`)` on unknown strings.

### 3.4 `src/core/signal.js`
Replaces Manim's stateful `dt` updaters (`ValueTracker + add_updater`) with a pure frame-evaluated reactive dependency graph:
- `Signal(initialValue, { name })`: holds `.value` (animatable via `timeline.to(sig, { value: ... })` and snapshotted at `bake()`).
- `Computed(fn)`: tracks active `Signal`/`Computed` reads during evaluation, throws synchronously on cyclic dependency graphs, and evaluates purely for the current integer `frame`—zero `dt` drift across arbitrary backward/forward seeks.

### 3.5 `src/core/camera.js`
- Center-origin world `(0, 0)` mapping to `(width * 0.5, height * 0.5)`.
- **Logarithmic Parallax Zoom:** `z = Math.pow(Math.max(0.05, this.zoom), parallax)`.
- **Zoom-Invariant Shake & Drift:** Screen-space offsets `(sx, sy)` from `trauma^2 * shakeMaxOffset * pseudoNoise(...)` and `(dx, dy)` from `driftAmp` are applied in screen pixels *before* `ctx.scale(z, z)` (i.e., `translate(W/2 + sx + dx, H/2 + sy + dy) -> scale(z, z) -> rotate(rot * parallax + sr * parallax) -> translate(-x * parallax, -y * parallax)`).
- **Complete Snapshot:** `captureInitialState()` saves all 10 animatable fields (`x, y, zoom, rotation, shakeTrauma, shakeFreq, shakeMaxOffset, shakeMaxRot, driftAmp, driftSpeed`).
- **Methods:** `getTransformMatrix(width, height, t, parallax = 1)` (returning 6-element affine `[a, b, c, d, e, f]`), `worldToScreen(wx, wy, width, height, t, parallax = 1)`, `screenToWorld(sx, sy, width, height, t, parallax = 1)`, and `focusOn(targetOrBounds, { padding = 120, maxZoom = 3.0 })`.

### 3.6 `src/core/node.js`
- **Scene-Scoped Deterministic IDs:** `Node` accepts `opts.id`; if omitted, assigns IDs from a `Stage`/scene-scoped deterministic counter (never module-global `_nextId`).
- **Deep Initial State Snapshotting:** `captureInitialState()` and `resetToInitialState()` recursively clone primitives, arrays, typed arrays, and plain objects (styles, point arrays, highlight maps) while skipping internal `_` refs, `parent`, `children`, `meta`, and DOM handles.
- **Full 2D Affine Transforms & Exact Bounds:**
  - `getLocalMatrix()` builds $T(x, y) \cdot R(\theta) \cdot S(s_x, s_y)$.
  - `getWorldMatrix()` multiplies ancestor matrices top-down.
  - `getWorldPosition()` transforms local `(0, 0)` through `getWorldMatrix()` (respecting parent rotation and scale).
  - `getWorldBounds()` transforms all 4 corners of `getLocalBounds()` through `getWorldMatrix()` and returns the enclosing axis-aligned `{ x, y, width, height }`.
  - `getScreenBounds(camera, width = LAYOUT.width, height = LAYOUT.height, t = 0)` projects all 4 corners of `getLocalBounds()` through `camera.getTransformMatrix(width, height, t, effectiveParallax) * getWorldMatrix()` (supporting `parallax === 0` HUD nodes centered at `(width/2, height/2)`).
- **Render Isolation:** `render(ctx, t, stage)` transforms into local space, clips if `clipRect` is set, then wraps `blendMode`, `glowColor`/`glowBlur`, and `this.draw(ctx, t, stage)` inside an **inner `ctx.save()/restore()`** before recursing into `zIndex`-sorted `this.children`, preventing parent glow or composite mode leakage onto children.

### 3.7 `src/core/composition.js`
Implements **Interface Contract 1 (Composition / Scene Contract)**:
- **Composition Metadata:**
  - `id: string`
  - `width: 1920`, `height: 1080`, `fps: 60`
  - `durationInFrames: number` (positive integer; validated `fps > 0`, `durationInFrames >= 1`)
  - `defaultProps?: object`
  - `async setup(ctx)` where `ctx = { stage, camera, timeline, audio, assets, props, delayRender, continueRender, cancelRender }`
  - `evaluate(frame: number, ctx?: CompositionContext)` (optional pure per-frame hook invoked alongside `timeline.evaluate(frame)`; backward-compatible with 1-arg `evaluate(frame)` scenes while allowing multi-instance or concurrent test runs to read `ctx` without module-level mutable state)
- **`Sequence({ from, durationInFrames, name, node })` & `Series`:** Time-scope child visibility and local frame (`localFrame = frame - from`, active on `0 <= localFrame < durationInFrames`), with `Series` computing `next.from = prev.from + Math.round(prev.durationInFrames / playbackRate) + offset`.
- **`RenderGate`:** `delayRender(label, { timeoutMs = 30000 }) -> handle`, `continueRender(handle)`, `cancelRender(error)`, `waitForReady()`, with automatic barriers for `document.fonts.ready`, bundled `@fontsource/*` + KaTeX fonts, `ArchivalMedia` image decoding, and Studio/renderer audio buffers.

### 3.8 `src/core/timeline.js`
- **Integer-Frame Truth:** `evaluate(frameOrSeconds, opts)` canonically operates on integer `frame` (`evaluateFrame(frame)` computes `t = frame / this.fps`); `evaluate(t)` remains a thin deterministic helper.
- **`DirectorBrief` & Beat Normalization (`loadBeats(beatsOrBrief, chaptersMeta?)`):** Accepts both legacy beat arrays (`[{ id, start, end, text, chapter? }]`) and canonical `DirectorBrief` objects (`{ beats: [{ id, chapter, start, end, narration, ... }], chapters?: [{ id, title, startSec }] }`). Normalizes `text = (b.narration ?? b.text ?? '').normalize('NFC')`, and resolves `b.chapter` IDs against `chapters` metadata so each chapter title (e.g. `"NGHỊCH LÝ 0/0"`) registers **once** at `startSec` via `addChapter(ch.title, ch.startSec)` rather than overwriting or re-registering chapter IDs on every beat (falling back to inline `b.chapter` title registration once per distinct chapter when `chapters` metadata is absent).
- **Dirty-Flag `bake()` & Auto-Target Registration:** Any call to `to`, `set`, `staggerTo`, `impact`, `action` marks `_baked = false` and registers `tw.target` in `_targets`. `bake()` snapshots every registered node, camera, `Signal`, and auxiliary target, sorts tweens/actions chronologically, and **pre-computes resolved `from` baselines** per `(target, prop)` segment using virtual sequential state tracking—eliminating overlapping-tween `from` drift.
- **Typed Interpolation:** Numeric properties interpolate via `lerp(startVal, endVal, eased)`. Hex CSS colors (`#RRGGBB` / `rgba(...)`) interpolate per channel cleanly when both endpoints are colors; discrete non-numeric values (strings/booleans/enums) hold `startVal` for `rawP < 0.5` and switch to `endVal` at `rawP >= 0.5` (never transiently assigning `0`).
- **Chronological Interleaving & `persist: true`:** Tweens and `actions` execute in unified chronological `(start, _order)` order. Because `Timeline.evaluate(frame)` resets all registered targets to their initial state before evaluating each frame, `persist: true` invokes `ac.fn(1, t)` (with clamped eased progress `1`) on **every** `evaluate(frame)` call where `t >= ac.end` (whereas `persist: false` invokes `ac.fn` only while `ac.start <= t <= ac.end`).
- **Frame-Rate-Independent `impact()` & Audio-Inclusive `getDuration()`:** `impact()` steps decay from `startTime + 1 / this.fps`; `getDuration()` takes the maximum across `cursor`, `tweens`, `actions`, `beats`, `sfxEvents`, `voiceTracks`, and finite `bgmTracks` endpoints (`bgm.end != null` uses `bgm.end`, whereas `bgm.end == null` is ignored when `loop: true` so open-ended/looping BGM never produces `Infinity`/`NaN`, or uses `bgm.time + decodedDurationSec` when `loop: false` and finite decoded track length is known).
- **`toAudioEventGraph()`:** Emits the canonical **Interface Contract 2 `AudioEventGraph`** object (`{ durationSec, sampleRate: 48000, channels: 2, sfxEvents, voiceTracks, bgmTracks }`) and normalizes legacy `id`/`src`/`gain`/`start` calls into `{ time, preset, sampleId, volume, pitch, pan, seed }` / `{ time, audioPath, adapterResult, volume }` / `{ time, audioPath, volume, duckTo, loop, end?, fadeIn?, fadeOut? }`.

### 3.9 `src/core/stage.js`
- **6-Step Canvas2D Pass (`<canvas id="fm-stage" width="1920" height="1080">`):**
  1. Obsidian base fill (`PALETTE.bg = '#060608'`).
  2. Center atmospheric radial bloom (`radialGlow`).
  3. World-space nodes sorted by `(parallax, zIndex)` transformed via `camera.applyTransform(...)`.
  4. Screen-locked HUD (`parallax === 0`) centered cleanly via `getScreenBounds()` semantics.
  5. Cinematic radial vignette (`vignette`).
  6. **Deterministic Seeded Film Grain:** Lazily generates an offscreen tile using `Mulberry32(stageSeed)` and composites it at `grainOpacity` (`0.025`), eliminating the prototype's dead stub—plus optional Studio composition grid (`safeX: 120`, `safeY: 80`, `rulerHeight: 132`, rule of thirds, center crosshair).
- **Dual-Layer DOM Math Sync (`#fm-math-layer`):** After Canvas2D render, `Stage` iterates mounted `MathExpr` nodes in world/HUD order and updates each KaTeX DOM element (`position: absolute; left: 0; top: 0; transform-origin: 0 0;`), composing the 2D affine matrix `M = camera.getTransformMatrix(W, H, t, effectiveParallax) * node.getWorldMatrix()` with a center-origin offset `translate(-w/2, -h/2)` (equivalently `transform: matrix(a, b, c, d, e, f) translate(-50%, -50%)`) so rotated/scaled KaTeX DOM boxes align pixel-for-pixel with Canvas2D `Node` pivots. `Stage` also syncs `opacity`, `visibility`, `zIndex`, and converts node-local center-origin `clipRect` `{ x, y, width, height }` into top-left CSS `clip-path: inset(top right bottom left)` (where `top = h/2 + clipRect.y`, `left = w/2 + clipRect.x`, `right = w/2 - (clipRect.x + clipRect.width)`, `bottom = h/2 - (clipRect.y + clipRect.height)`, or via a clipped ancestor wrapper with `overflow: hidden`) in the same frame pass.

---

## 4. Taint-Free Dual-Layer Stage & Vietnamese/KaTeX Typography

### 4.1 Why `<canvas id="fm-stage">` + `<div id="fm-math-layer">`
Rendering KaTeX HTML inside `<svg><foreignObject>` and drawing onto `<canvas>` taints Canvas2D (`SecurityError`) or drops external `@font-face` WOFF2 files in Chromium, and KaTeX does not emit pure SVG `<path>` equations (`output` is strictly `'html' | 'mathml' | 'htmlAndMathml'`). Separating `<canvas id="fm-stage">` (bottom layer) and `<div id="fm-math-layer">` (top layer, `position: relative` or `position: absolute; left: 0; top: 0; pointer-events: none; width: 1920px; height: 1080px; overflow: hidden`, with each mounted math element set to `position: absolute; left: 0; top: 0; transform-origin: 0 0;` and `transform: matrix(a, b, c, d, e, f) translate(-50%, -50%)` for center-pivot parity with Canvas2D `Node`s plus top-left CSS `clip-path: inset(...)` / clipped wrapper `overflow: hidden` when `clipRect` is active) delivers:
- Zero Canvas tainting;
- Sub-millisecond KaTeX equation layout with full Unicode Vietnamese `\text{...}`;
- Exact `O(1)` sub-token DOM bounding boxes (`expr.getPart('yn')`) via `getBoundingClientRect()` inverse-mapped by viewport scale into screen/world coordinates so Canvas2D `HighlightBox`, `Underbrace`, `VectorArrow`, and `CrossOut` lock onto exact symbols;
- Lossless composited capture in Headless Chrome via CDP `Page.captureScreenshot({ format: 'png' })`.

### 4.2 KaTeX Instrumentation & Vietnamese NFC Policy
- **Bundled Zero-Network Assets:** `npm install` pulls `katex`, `@fontsource/be-vietnam-pro`, `@fontsource/inter`, and `@fontsource/jetbrains-mono`. Build/setup copies or maps WOFF2 + CSS assets under `assets/katex/` and `assets/fonts/` served strictly from `http://127.0.0.1:<port>/assets/...`.
- **KaTeX Configuration:**
  `katex.render(latex.normalize('NFC'), el, { displayMode, trust: true, strict: false, throwOnError: auditOrRenderMode, macros })`.
  Tokens wrapped in `\htmlId{fm_tok_<nodeId>_<partId>}{...}` or `\htmlData{part=<partId>}{...}` register automatically in `MathExpr._partElements`.
- **Vietnamese NFC Normalization:** All text inputs in `TextNode`, `MathExpr`, `Table`, `TimelineRuler`, `DirectorBrief`, and `.excalidraw` import run `.normalize('NFC')` before rendering or font shaping so combining diacritics (`ă â đ ê ô ơ ư` + 5 tones) never split or drift.

---

## 5. Domain-Native Primitives & Kinetic FX (`src/primitives/`)

Every primitive extends `Node` and implements exact `getLocalBounds()`, `getWorldBounds()`, `getScreenBounds()`, and `captureInitialState()`:

| Module | Exports & Core Capabilities |
|---|---|
| `vector-path.js` | `VectorPath` (Manim `VMobject` cubic Bézier quadruples `[P0, C1, C2, P1]`, SVG `d` parser, `drawProgress` / `subcurve(t0, t1)` via exact De Casteljau splitting with `[0, 1]` clamping and a degenerate `t1 <= t0` guard returning an empty/single-point zero-length segment with zero `NaN` control points, `alignPaths(a, b)` structural subdivision, `morph(a, b, alpha)`). |
| `math-expr.js` | `MathExpr` (KaTeX DOM mount inside `#fm-math-layer`, NFC normalization, `\htmlId`/`\htmlData` token instrumentation, `getPart(partId)` returning real `getBoundingClientRect()` screen/world rects inside Chrome DOM, `revealProgress` horizontal/token reveal; explicit Node-estimated fallback bounds are reserved strictly for headless-free Node unit tests). |
| `text-node.js` | `TextNode` (NFC Vietnamese/English Canvas2D text, configurable `fontFamily` from `TYPOGRAPHY`, uppercase tracking `0.15em–0.25em`, multiline wrap, `wordReveal` / `charReveal`, exact measured `getLocalBounds()`). |
| `axes.js` | `Axes`, `NumberPlane` (`xRange`, `yRange`, `c2p(x, y)`, `p2c(px, py)`, asymptote-safe `plot(fn, { samples, asymptoteThreshold })`, `areaUnderCurve(fn, a, b)`, `tangentLine(fn, x, dx)`, `riemannRects(fn, a, b, n)`). |
| `iso3d.js` | `Iso3D` (lightweight 2.5D orthographic/perspective wireframe & plane projection, painter's depth sort, back-face culling, rim shading `#FFFFFF`/`#52525B`, `#60A5FA` plane-slice overlay — zero WebGL). |
| `annotations.js` | `HighlightBox` (`#EAB308` 1px frame + subtle glow), `Underbrace`, `VectorArrow` (curved/straight with progressive head), `CrossOut` (`#F87171` animated X), `Callout` (anchored leader line + label). |
| `motion-fx.js` | Pure frame-evaluated Alan Becker kinetic helpers: `squashStretch(node, stretch, anchor)`, `arcMove(timeline, node, p0, p1, arcHeight, opts)`, `smearTrail(node, velocity, opts)`, `followThrough(target, driver, opts)`, `hitStop(timeline, frames, opts)`. |
| `table.js` | `Table` (1px `#27272A`/`#52525B` Median-Lab obsidian rule grid, header tracking, cell highlight hooks, row stagger support). |
| `timeline-ruler.js` | `TimelineRuler` (persistent bottom HUD `parallax = 0` occupying `LAYOUT.rulerHeight = 132px`, era/chapter ticks, smooth playhead dot `#EAB308`, active era label). |
| `archival-media.js` | `ArchivalMedia` (loads local image with `RenderGate` decode wait, grayscale/desaturation luminance matrix, radial dark vignette blend into `#060608`, slow Ken Burns pan/zoom). |
| `particles.js` | `Particles` (`Mulberry32(seed)` deterministic starfield/ambient dust/impact sparks evaluated purely from `(seed, frame)`, zero stateful particle array mutation across seeks). |

---

## 6. Motion-Coupled Audio & Voiceover Architecture (`src/audio/`)

### 6.1 Interface Contract 2: `AudioEventGraph` & `VoiceoverAdapter`

```ts
interface AudioEventGraph {
  durationSec: number;
  sampleRate: 48000;
  channels: 2;
  sfxEvents: Array<{
    time: number;
    preset: 'whoosh' | 'impact' | 'subDrop' | 'tick' | 'click' | 'pen' | 'chime' | 'sample';
    sampleId?: string;
    volume: number;
    pitch: number;
    pan: number;       // -1.0 (L) .. +1.0 (R)
    seed: number;
  }>;
  voiceTracks: Array<{
    time: number;
    audioPath?: string;
    adapterResult?: { audioPath: string; durationSec: number; sampleRate: number; wordTimings?: Array<{ word: string; start: number; end: number }> };
    volume: number;
  }>;
  bgmTracks: Array<{
    time: number;
    audioPath: string;
    volume: number;
    duckTo: number;    // e.g. 0.28 relative multiplier during active voiceover
    loop: boolean;
    end?: number | null; // optional explicit stop timestamp (sec); null/undefined = open-ended
    fadeIn?: number;     // optional fade-in duration (sec)
    fadeOut?: number;    // optional fade-out duration (sec)
  }>;
}

interface VoiceoverAdapter {
  readonly id: string;
  synthesize(req: {
    text: string;
    language: 'vi' | 'en';
    voiceId?: string;
    speed?: number;
    outputDir: string;
  }): Promise<{
    audioPath: string;
    durationSec: number;
    sampleRate: number;
    wordTimings?: Array<{ word: string; start: number; end: number }>;
  }>;
  listVoices?(): Promise<Array<{ id: string; name: string; language: string }>>;
}
```

### 6.2 Audio Modules & Dual-Runtime Parity (`src/audio/`)
1. `foley.js`: Exports `generateFoleySamples({ preset, sampleRate = 48000, pitch = 1, volume = 0.75, pan = 0, seed = 1 }) -> { left: Float32Array, right: Float32Array }` using `Mulberry32(seed)` (never `Math.random()`). Implements all 7 deterministic presets: `whoosh`, `impact`, `subDrop`, `tick`, `click`, `pen`, `chime`.
2. `sample-bank.js`: Loads `.mp3`/`.wav`/`.ogg` files from `assets/sfx/` or scene directories. In Node, decodes via `ffmpeg -i <file> -f f32le -ac 2 -ar 48000 pipe:1` and caches stereo `Float32Array` buffers; in Browser Studio, decodes via `AudioContext.decodeAudioData()`. Supports deterministic linear resampling for `pitch` shift and constant-power stereo `pan`.
3. `offline-mixer.js`: Pure-JS 48kHz stereo mixer consuming `AudioEventGraph`. Sums `sfxEvents` (`generateFoleySamples` or `SampleBank`), `voiceTracks`, and `bgmTracks` (with loop tiling, fade-in/fade-out, and automatic BGM sidechain ducking envelope `1.0 -> duckTo` across `[voiceStart - 0.12, voiceEnd + 0.25]`), then applies a soft-knee master limiter and hard clamp `[-1.0, 1.0]`.
4. `wav-encoder.js`: Encodes mixed stereo `Float32Array` L/R channels into standard 44-byte header 16-bit PCM RIFF `.wav` (`48000 Hz`, 2 channels).
5. `webaudio-player.js`: Browser Studio player consuming the exact same `AudioEventGraph` and `generateFoleySamples()` PCM math—creating `AudioBuffer`s on demand, scheduling ahead cleanly during playback, and firing single-shot SFX on timeline scrub/inspect.
6. `voiceover-adapter.js`: Defines `VoiceoverAdapter` validation + three built-in implementations:
   - `FileAudioVoiceAdapter` (maps pre-recorded `.wav`/`.mp3` files + optional timestamp JSON),
   - `MockSilentVoiceAdapter` (generates deterministic silent WAV of calibrated duration for automated tests & offline scaffolding),
   - `HttpTtsAdapter` (POSTs synthesis payload to user's self-hosted AI TTS endpoint and writes returned audio into `outputDir`).

---

## 7. Bidirectional `.excalidraw` v2 Bridge & AI Director (`src/bridge/`, `src/director/`)

### 7.1 Interface Contract 3: `ExcalidrawCodec` (`src/bridge/excalidraw-codec.js`)
- `sceneToExcalidraw(stage, timeline, options?: { frame?: number, includeMeta?: boolean }) -> ExcalidrawV2Json`
- `excalidrawToSceneSpec(excalidrawJson) -> SceneBlueprint`
- `generateSceneModule(blueprint) -> string`

**Transform & Normalization Rules:**
- **Envelope:** `{ type: 'excalidraw', version: 2, source: 'fremion-studio', elements: [...], appState: { gridSize: null, viewBackgroundColor: '#060608', theme: 'dark' }, files: {} }`.
- **Validation & Filtering:** Reject if `type !== 'excalidraw'`. Skip any element with `isDeleted: true`. Normalize legacy `boundElementIds` -> `boundElements` and `strokeSharpness` -> `roundness`.
- **Coordinate, Angle & Opacity Mapping:**
  - Excalidraw top-left `(x, y, width, height)` <-> Fremion center-origin `(cx = x + width / 2 - stageWidth / 2, cy = y + height / 2 - stageHeight / 2)` (with `frame` shot origin offsets when nested inside an Excalidraw `frame` element).
  - `opacity`: Excalidraw `0..100` <-> Fremion `0..1`.
  - `angle`: radians preserved around center pivot.
- **Element Mapping:**
  - `frame` -> Shot/Chapter viewport container.
  - `rectangle | ellipse | diamond` -> geometric shape node, or `HighlightBox` if `strokeColor === '#eab308'` / `customData?.fremion?.nodeType === 'HighlightBox'`.
  - `text` -> `MathExpr` if wrapped in `$...$`/`$$...$$` or `customData?.fremion?.nodeType === 'MathExpr'`, else NFC-normalized `TextNode` (respecting `containerId` shape binding).
  - `line | arrow` -> `VectorArrow` / `VectorPath` preserving `startBinding`/`endBinding` element links.
  - `freedraw` -> `VectorPath` Catmull-Rom / cubic Bézier smooth stroke.
  - `image` -> `ArchivalMedia` resolving `files[fileId]`.
- **Round-Trip Choreography (`customData.fremion`):** Stores `{ nodeType, nodeId, beatId, enterAt, duration, ease, sfx, latex, props }` when `includeMeta !== false`, allowing humans to reposition/resize/recolor in Excalidraw while preserving animation bindings on re-import, and `generateSceneModule(blueprint)` emits clean deterministic ESM scene code.

### 7.2 AI Director Pipeline (`src/director/director-pipeline.js`)
Orchestrates Mode 1 (`Topic / Script -> DirectorBrief -> Storyboard (.excalidraw v2) -> Scene Code (ESM) -> 2-Pass VisualAuditor -> Repair / Render`), enforcing Median-Lab grammar, Vietnamese ~180–195 WPM beat pacing, `0–10s` paradox hook, `<= 8s` max static hold, and motion-coupled SFX cues. Full schemas and operational checklists live in `docs/AI_DIRECTOR_GUIDE.md`.

---

## 8. Automated 2-Pass Visual QA (`src/qa/visual-auditor.js`)

Implements **Interface Contract 4 (`VisualAuditReport`)**:

- `auditSceneGeometry(stage, timeline, frames[]) -> GeometryAuditResult`
- `auditRenderedFrames(framePngPathsOrBuffers, geometryPerFrame) -> VisualAuditReport`

```ts
interface VisualAuditReport {
  passed: boolean;
  sampledFrames: number[];
  violations: Array<{
    frame: number;
    severity: 'error' | 'warning';
    rule: 'overlap' | 'clipping' | 'safe-margin' | 'contrast' | 'negative-space' | 'accent-budget';
    nodeIds: string[];
    details: Record<string, any>;
  }>;
  metrics: {
    minContrast: number;
    minNegativeSpaceRatio: number;
    maxOverlapAreaPx: number;
  };
}
```

### 8.1 Pass 1 — Geometry Audit (World + Screen + `#fm-math-layer` Bounds)
**Execution Mode:** In `fremion audit` and full scene verification, Pass 1 `auditSceneGeometry(stage, timeline, frames[])` **MUST execute inside headless Chrome DOM** (with `Stage`, `#fm-math-layer`, and `RenderGate.waitForReady()`) so `MathExpr` and `expr.getPart()` report real browser-measured `getBoundingClientRect()` bounds. Explicit Node-estimated fallback bounding boxes (when `document` is absent) are reserved **only** for fast, headless-free Node unit tests (`node --test`).
1. **`clipping` (`error`):** Any visible opaque (`opacity > 0.15`) non-backdrop node whose `getScreenBounds()` extends outside `[0, 1920] x [0, 1080]`.
2. **`safe-margin` (`error` for text/math, `warning` for geometric accents):** Primary text/math/plot nodes violating `safeX = 120`, `safeY = 80`, or intersecting bottom `rulerHeight = 132` (`y > 1080 - 132 = 948`) while `TimelineRuler` is visible.
3. **`overlap` (`error`):** Pairwise bounding-box intersection area `> 4 px²` between active visible sibling/non-parent nodes (`opacity > 0.15`), unless either node opts out via `meta.allowOverlap: true` (e.g., `HighlightBox` or `ArchivalMedia` backdrop).
4. **`negative-space` (`error` if `< 0.55`, `warning` if `< 0.60`):** Union coverage of active foreground bounding boxes must leave `>= 60%` open obsidian canvas.
5. **`accent-budget` (`error`):** Distinct chromatic accent hues active in a single sampled frame exceeds `2` (outside the monochrome ramp).

### 8.2 Pass 2 — Pixel RGBA Audit (Extracted Keyframe PNGs)
Decodes captured/extracted `1920x1080` PNG RGBA buffers in pure JS (`zlib.inflateSync` PNG chunk parser — zero extra dependencies):
1. **`contrast` (`error`):** Computes WCAG 2.1 relative luminance contrast ratio $CR = (L_1 + 0.05) / (L_2 + 0.05)$ between foreground bounding box peak pixels (`opacity >= 0.8`) and local neighborhood background pixels. Enforces **$CR \ge 4.5$** for `TextNode`/`MathExpr` and **$CR \ge 3.0$** for strokes/axes/diagrams.
2. **4px Edge-Bleed Check (reported under `rule: 'clipping'`):** Scans the outer `4px` frame perimeter (`x < 4 || x >= 1916 || y < 4 || y >= 1076`) for unexpected high-luminance foreground pixels (`luminance > 0.15`, excluding intentional vignette/grain/full-bleed backdrop nodes), emitting `{ rule: 'clipping', severity: 'error', details: { check: 'edge-bleed', borderPx: 4, ... } }`.

---

## 9. Interactive Browser Studio, Headless Renderer & CLI (`src/studio/`, `src/render/`, `bin/fremion.js`)

### 9.1 Interface Contract 5: CLI (`bin/fremion.js`)
- `fremion new <name>` — scaffolds a new deterministic scene + `.excalidraw` template.
- `fremion studio <scenePath> [--port 4173]` — launches `src/studio/server.js` serving local Studio SPA, bundled fonts/KaTeX, scene ESM, audio assets, and Excalidraw import/export API.
- `fremion render <scenePath> --out <out.mp4> [--fps 60] [--width 1920] [--height 1080]` — runs `headless-renderer.js` + `offline-mixer.js` + `ffmpeg-muxer.js` + `ffprobe` verification.
- `fremion audit <scenePath> [--mp4 <rendered.mp4>] [--out <report.json>]` — launches headless Chrome DOM for Pass 1 `auditSceneGeometry` (real `#fm-math-layer` `getBoundingClientRect()` bounds) + runs Pass 2 pixel RGBA audit on rendered/extracted keyframe PNGs, exiting non-zero if `report.passed === false`.
- `fremion storyboard <input.excalidraw|brief.json> --out <scene.js|out.excalidraw>` — runs bidirectional Excalidraw codec / AI Director brief conversion.
- `fremion thumbnail <scenePath> --frame <N> --out <thumb.png>` — renders single deterministic keyframe PNG via headless CDP.

### 9.2 Browser Studio (`src/studio/`)
- `server.js`: Zero-dependency `node:http` server bound to `127.0.0.1` serving `ui/{index.html,studio.js,studio.css}`, `/assets/fonts/*`, `/assets/katex/*`, `/assets/sfx/*`, scene modules, and JSON endpoints (`/api/scene`, `/api/excalidraw/import`, `/api/excalidraw/export`).
- `ui/`: Displays the scaled Dual-Layer Stage (`#fm-stage` + `#fm-math-layer`), frame-accurate scrubber (`0..durationInFrames - 1`), play/pause (`60fps` clock mapped to integer frames), `WebAudioPlayer` live SFX/voice/BGM playback, chapter/beat timeline markers, safe-grid & `rulerHeight` overlay toggle, node bounds inspector, and Excalidraw import/export buttons — operating with **zero console or runtime errors**.

### 9.3 Headless Chrome CDP + FFmpeg 1080p60 Pipeline (`src/render/`)
1. `cdp-client.js`: Minimal CDP client over Node 24 native `WebSocket` launching local Chrome (`--headless=new --disable-gpu --remote-debugging-port=0 --window-size=1920,1080`), managing `Page.enable`, `Page.navigate`, `Runtime.evaluate`, and `Page.captureScreenshot`.
2. `headless-renderer.js`:
   - Starts local HTTP server on `127.0.0.1`, navigates Chrome to the headless render harness URL, and awaits `RenderGate.waitForReady()` (`document.fonts.ready`, bundled WOFF2 faces, KaTeX, images).
   - Steps integer `frame = 0 .. durationInFrames - 1`, calls `window.__fremionRenderFrame(frame)`, awaits microtask/paint settle, captures `Page.captureScreenshot({ format: 'png' })`, and writes the PNG buffer to FFmpeg stdin with **strict backpressure (queue depth = 1)** so memory stays flat within `7.9 GB RAM`.
   - Runs `OfflineMixer` + `WavEncoder` in parallel/sequence to produce `mix.wav` (`48kHz` stereo).
3. `ffmpeg-muxer.js`:
   - Spawns `ffmpeg`:
     `-y -f image2pipe -vcodec png -r <fps> -i pipe:0 -i <mix.wav> -c:v libx264 -preset fast -crf 18 -pix_fmt yuv420p -c:a aac -b:a 192k -shortest -movflags +faststart <out.mp4>`
   - Runs `ffprobe -v error -show_streams -show_format -of json <out.mp4>` asserting `width === 1920`, `height === 1080`, `r_frame_rate === '60/1'`, valid `h264` + `aac` streams, and `|videoDuration - audioDuration| <= 0.1s`.

---

## 10. Global Architectural Invariants Checklist

Engineers and QA agents verifying `M2`–`M7` must enforce these invariants unconditionally:
1. No `Math.random()` or module-global mutable counters (`_nextId`) anywhere in `src/`.
2. `Georgia` never appears in `TYPOGRAPHY` or any font CSS; all Vietnamese strings pass `.normalize('NFC')`.
3. Zero external network/CDN fetches during Studio, Render, or Audio mixing.
4. `Node.getWorldBounds()` and `Node.getScreenBounds()` reflect full 2D affine rotation + ancestor scale; parent `glowBlur`/`blendMode` never leaks to children.
5. `Timeline.bake()` snapshots all targets and pre-captures `from` baselines; `getDuration()` accounts for audio tracks.
6. `OfflineMixer` and `WebAudioPlayer` share `AudioEventGraph` and `generateFoleySamples()` with `[-1, 1]` PCM clamping.
7. Headless capture uses Dual-Layer `Page.captureScreenshot({ format: 'png' })` with queue depth `= 1`, never `<svg><foreignObject>` onto Canvas2D.
8. `VisualAuditor` enforces all 6 `rule` values (`'overlap' | 'clipping' | 'safe-margin' | 'contrast' | 'negative-space' | 'accent-budget'`) with 4px edge-bleed mapped to `'clipping'`.

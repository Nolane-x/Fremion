# Fremion v3.0 (Wave 5) — Deep Research Synthesis, Hostile Audit & Six-Milestone Architecture

> **Status:** Authoritative Wave 5 Research & Architecture Specification  
> **Baseline:** Fremion v2.0 (commit [`5298b30`](../AGENTS.md), Wave 1–4 shipped: `46` browser-safe modules in [`src/index.js`](../src/index.js), `352` unit tests, `260` opaque-box E2E tests)  
> **Governance:** Controlled Scope Progression (R5) — Zero Hollow Shells, Contract-Locked Core, Anti-Bloat Entry Gates (`G1`–`G6`)  
> **Privacy Rule:** Spoken narration interfaces strictly through the generic [`VoiceoverAdapter`](../src/audio/voiceover-adapter.js) contract (`MockSilentVoiceAdapter`, `FileAudioVoiceAdapter`, `HttpTtsAdapter`); zero private local TTS tool names, personal filesystem paths, or personal voice identifiers appear anywhere in docs, source, or tests.

---

## 1. Executive Thesis: From Feature-Complete v2.0 to Cinema-Faithful v3.0

At commit `5298b30`, Fremion v2.0 delivers the full Wave 1–4 stack: pure-JS integer-frame determinism, dual-layer Canvas2D (`#fm-stage`) + KaTeX DOM (`#fm-math-layer`) rendering, offline Vietnamese NFC fonts (`@fontsource/be-vietnam-pro`, `@fontsource/inter`, `@fontsource/jetbrains-mono`), 28 procedural Foley presets with ITU-R BS.1770-4 `-14.0 LUFS` mastering, chunked CDP/JPEG hyper-rendering, bidirectional Excalidraw v2 bridging, Voice-Locked Generator Choreography, and AI Director v2 continuous 2D `SpatialWorld` (`scenes/wave4-cinema-showcase/`).

However, a **hostile line-by-line code inspection and real-frame visual/runtime audit** of `5298b30` proves that several flagship Wave 4 cinema features degrade silently or fail on real nested scenes, while missing layout, simulation, QA, and authoring primitives keep Fremion below the visual and kinetic ceiling of *3Blue1Brown*, *Alan Becker*, *Motion Canvas*, *Remotion v4*, *Rive*, *Median-Lab*, *Primer*, and *Veritasium*.

Wave 5 (**Fremion v3.0**) closes every verified visual/runtime defect first (`W5-M1`), then executes five tightly scoped, R5-gated engineering milestones (`W5-M2` → `W5-M6`, `ADR-015` → `ADR-020`).

---

## 2. Hostile Visual & Runtime Audit of Fremion v2.0 (`5298b30`)

### 2.1 Six Flagship Cinema & Runtime Defects (Verified File & Line Citations)

| # | Defect & Subsystem | Exact File & Line Citation (`5298b30`) | Root Cause & Observed Failure Mode |
|---|---|---|---|
| **1** | **`ZoomedLens` renders an empty black box on nested `SpatialWorld` zones** | [`src/primitives/cinema-optics.js:763-771`](../src/primitives/cinema-optics.js#L763-L771); [`scenes/wave4-cinema-showcase/scene.js:658-682`](../scenes/wave4-cinema-showcase/scene.js#L658-L682) | Inside `draw()`, `ZoomedLens` scales and translates by `(-this.sourceX, -this.sourceY)` and calls `src.render(ctx, t, stage)` directly on each node in `sourceNodes`. When `src` is a nested `Group` (e.g., `z2CanvasLayer` inside `zone2` at `(0, -750)`), `src.render()` only applies `src`'s own local matrix and **ignores `src.parent.getWorldMatrix()`**! Meanwhile `this.sourceX/Y` came from `z2Axes.c2pWorld(1.2, 1.44)` (`y ≈ -644`), so `z2CanvasLayer` renders at local `(0, 0)`—hundreds of pixels outside the clipped lens viewport—leaving an empty `#060608` rectangle. |
| **2** | **`InkStroke` / `Highlighter` & Voiceover 2.6× beat overlap pushes `waitUntil('2x')` past zone exit** | [`scenes/wave4-cinema-showcase/scene.js:57-86,1039-1051`](../scenes/wave4-cinema-showcase/scene.js#L57-L86) | `VOICE_BEATS` assigns `2.25s–2.40s` slots (`beat_01: 0.15..2.4`, `beat_02: 2.4..4.8`, `beat_03: 4.8..7.2`), yet Vietnamese `MockSilentVoiceAdapter` at `185 wpm` generates `5.5s–6.5s` audio per beat (`~2.6×` overflow). Because `Timeline` has no overlap validator and `waitUntil('2x', { beatId: 'beat_03' })` resolves against synthesized word timings, `beat_03` overflows to **`t = 10.962s`**, firing `z1Ink` and `z1Highlighter` **after** `wp_02` camera flight begins and `zone1` fades to `opacity: 0.12` at `10.85s`! |
| **3** | **`ShutterMotionBlur` loses ~34% brightness, collapses `12fps` `fpsStep` blur, and bypasses `Composition.evaluate()`** | [`src/primitives/cinema-optics.js:485-545`](../src/primitives/cinema-optics.js#L485-L545) | **(a)** Subframe compositing sets `ctx.globalAlpha *= outerOpacity / N` (`L519`, `L531`) via repeated `source-over` onto the destination. For `N = 7`, even a completely static white stroke dims to $1 - (1 - 1/7)^7 = 0.6600$ (**34.0% luminance loss**). **(b)** When wrapping a `12fps` child (`z4Rig` with `fpsStep: 12`), all 7 subsamples inside a `1/60s` (`180°`) shutter window quantize to the same `12fps` bucket—yielding **zero motion blur** on `12fps` characters unless `fpsStepMode` supports `'pre-quantize'` / `'substep-velocity'`. **(c)** Subsampling invokes `this._timeline.evaluateTime(ti)` (`L488`) and bypasses custom `Composition.evaluate(frame, ctx)` hooks. |
| **4** | **`TransformMatchingMath` produces `matchedPairs = []` on untagged LaTeX & suffers `0.75` mid-flight opacity dip** | [`src/primitives/transform-matching-math.js:246-247,736-788`](../src/primitives/transform-matching-math.js#L246-L247) | **(a)** `matchMathTokens()` reads `sourceExpr.getPartIds()` and `targetExpr.getPartIds()`. Standard LaTeX strings without `\htmlId`/`\htmlData`/`{{...}}` (such as `z1Tmath`, `z5Tmath` in `scenes/wave4-cinema-showcase/scene.js:415-416,961-962`, and `directorV2SceneModule` auto-transforms) yield `[]` -> `matchedPairs = []`, degenerating into a plain crossfade with **zero symbol flight**! **(b)** At `0 < p < 1`, `_sourceHost.style.opacity = 1 - p` and `_targetHost.style.opacity = p` (`L737, L739`); at `p = 0.5`, composited opacity of two overlapping hosts drops to $0.5 + 0.5(1 - 0.5) = \mathbf{0.75}$ (25% mid-flight dim). |
| **5** | **`ImpactFrameFX` (`parallax: 0`) renders underneath `parallax: 1` world text and leaves `#fm-math-layer` un-inverted** | [`src/core/stage.js:368-371,409`](../src/core/stage.js#L368-L371); [`src/primitives/cinema-optics.js:164-228`](../src/primitives/cinema-optics.js#L164-L228) | `Stage.renderFrame()` sorts `root.children` by `(a.parallax ?? 1) - (b.parallax ?? 1)` (`L368-371`). Therefore `ImpactFrameFX` (`parallax: 0`) draws **first**, before all `parallax: 1` world nodes paint right over it, and DOM `#fm-math-layer` (`_syncMathLayer` at `L409`) never inverts—leaving white equations invisible or un-inverted during a bright impact flash. |
| **6** | **`CodeBlock` Patience Diff collides deleted/inserted lines at same `y` and fails WCAG contrast on `#52525B` comments** | [`src/primitives/code-block.js:1118-1121,1279-1311`](../src/primitives/code-block.js#L1118-L1121); [`src/primitives/code-block.js:36,53`](../src/primitives/code-block.js#L36) | **(a)** During `0 < diffProgress < 1`, `delete` uses `y = topY + op.oldIndex * lh` (`L1282`) and `insert` uses `y = topY + op.newIndex * lh` (`L1298`) simultaneously with only `±18px` horizontal `dx` (`L1281, L1297`), causing deleted and inserted tokens on replaced lines (`oldIndex === newIndex`) to visually collide on top of each other. **(b)** `CODE_THEMES.*.comment` defaults to `PALETTE.inkDim` (`#52525B`), which has a contrast ratio of **`2.46:1`** on `PALETTE.bgElevated` (`#101014`) and drops to **`1.20:1`** at default `dimOpacity = 0.28` (`L1120`)—failing WCAG 2.1 AA (`4.5:1`). |

### 2.2 Additional Critical Engine, Toolchain, Director, QA & Asset Gaps (`5298b30`)

1. **Toolchain Discovery (`src/render/ffmpeg-muxer.js:50-57`, `src/qa/visual-auditor.js:2790`, `src/audio/sample-bank.js:162-165`):** `discoverMediaBinary()` only checks `LOCALAPPDATA\Microsoft\WinGet\Links\ffmpeg.exe`, missing portable WinGet package layouts under `LOCALAPPDATA\Microsoft\WinGet\Packages\Gyan.FFmpeg*\...\bin\` when WinGet shims are absent from non-login `PATH`—and `VisualAuditor.extractMp4Frames` / `SampleBank.decodeWithFfmpegNode` lack standard/WinGet fallback entirely, causing `14 / 352` unit test failures in clean Windows shells.
2. **Static Dedup & Cache Key Blind Spots (`src/render/headless-renderer.js:802-917,1364-1424`):**
   - `isDynamicNode()` (`L802-829`) only whitelists 5 class names and `Object.hasOwn(node, 'draw')`. Any node holding simulation state on `_`-prefixed caches or custom time-varying callbacks without a canonical **`node.isTimeDependent`** flag gets frozen by static-frame dedup.
   - `computeSceneCacheKey()` (`L1364-1424`) hardcodes `engineVersion: 'w4-m1'` and explicitly skips engine dependencies (`!isPathInside(path.join(repoRoot, 'src'), depResolved)` at `L1415`) and offline `assets/**` files—serving stale cached video chunks after engine or asset edits!
3. **Core Determinism, Grain, Hierarchy & Loader Gaps:**
   - **Frozen Film Grain (`src/core/stage.js:208-269`):** `_ensureGrainTile()` computes a single static `grainSize x grainSize` tile stamped identically at every frame (`_renderFilmGrain`), turning film grain into static screen dirt instead of subtle 24fps cinema grain.
   - **Group Bounds & Inherited `fpsStep` (`src/core/node.js:403-405,432-436`):** `Group.getLocalBounds()` inherits `Node`'s `{ x: 0, y: 0, width: 0, height: 0 }` stub instead of computing its visible children's transformed union; and `Node.render()` only checks `this.fpsStep` (`L404`), ignoring ancestor `Group` `fpsStep` inheritance.
   - **`Timeline.bake()` Action→Tween Baseline Blindness (`src/core/timeline.js:1252-1274`):** `bake()` walks only `this.tweens` when computing `virtualState` (`_resolvedFrom`), ignoring preceding `timeline.action()` / `set()` mutations on the same target properties.
   - **Missing Declarative Layout Engine:** No `Stack`, `FlexRow`, `FlexCol`, `nextTo`, `alignTo`, `arrange`, `arrangeInGrid`, `fitIntoSafeArea`, or `fitText` primitives exist in `src/core/`, forcing brittle hand-coded pixel offsets across scenes and director codegen.
   - **Missing Dynamic Metadata (`calculateMetadata`) Across All 4 Loaders:** `src/core/composition.js`, `src/render/headless-renderer.js:189`, `src/studio/server.js:184`, and `bin/fremion.js:253` require static top-level `durationInFrames` integers and cannot run an async `calculateMetadata({ defaultProps, props })` hook (e.g., to size `durationInFrames` to synthesized `VoiceoverAdapter` duration or pre-baked simulation ticks).
   - **Node vs Chrome `MathExpr` DOM Bounds Divergence Trap:** In headless Node layout (`_ensureNodeMetrics` using KaTeX `__renderToHTMLTree` heuristics in `src/primitives/math-expr.js:950-1119`), `MathExpr.getLocalBounds()` can diverge by `3–14%` from real Chromium DOM `getBoundingClientRect()` after `document.fonts.ready`. Any declarative layout or pre-baked physics computed only in `setup()` before fonts settle risks subtle drift unless `Node.getAnalyticalBounds()` and a post-`RenderGate` `stage.relayout()` pass are first-class contracts.
4. **Director, Assets & Primitive Craft Ceilings:**
   - **Hollow `useTransitionSeries` Shell (`src/director/spatial-world.js:1946-1968`):** `directorV2SceneModule()` with `useTransitionSeries: true` instantiates empty `tr_overlay_${zone.id}` `Group`s (`meta: { isBackdrop: true }`) that draw zero pixels while advancing `TransitionSeries` frames.
   - **Thin `assets/` Corpus:** Only 1 low-res archival portrait (`assets/archival/portrait-scholar-01.png`), 2 simplified GeoJSON files (`assets/maps/`), 1 ambient BGM loop (`assets/sfx/ambient_pad.mp3`), and zero editorial display serif or hand-drawn sketch fonts under `assets/fonts/`.
   - **Primitive Ceilings:** `VectorField2D` lacks Line Integral Convolution (LIC), advected particle trails, and linear eigenmode overlays; `Molecule2D` lacks subtle 2.5D depth shading, resonance brackets, and animated arrow progression; `Iso3D` lacks analytic curve intersections and smooth camera-space shading ramps; `StickCharacterRig` lacks Rive-style additive/layered pose blending with bone masks, weighted smear wedges, and secondary Verlet/spring cloth physics (scarf/cape); `GeoMap2D` lacks multi-tier administrative polygons and `fitBounds` camera framing.
5. **QA & Studio v2 Gaps:**
   - **`VisualAuditor` Blind Spots (`src/qa/visual-auditor.js`):** Spatial pans between zones can clip departing/arriving labels unless scenes manually cross-dim (`scene.js:1141-1157`), yet there is no transition-aware pan window check; compound primitives (`Axes` + labels, `CodeBlock` lines, `Table` cells, `Molecule2D` atoms) lack sub-bounds inspection; and there is no `AudioAuditor` (LUFS / true-peak / voiceover overlap), `SimAuditor` (energy conservation / NaN / seek-invariance), or `AssetAuditor` (missing/corrupt font/media/SVG verification).
   - **Studio & Render Velocity (`src/studio/ui/studio.js`, `src/render/cdp-client.js`, `bin/fremion.js`):** Studio lacks direct-manipulation stage gizmos (drag/rotate/scale/waypoint handles synced back to code/Excalidraw); `render` / `studio` lacks scale-preserving `--proxy` capture (`0.5×` / `0.25×` CSS-scaled stage); and `cdp-client.js` still awaits `requestAnimationFrame` instead of `HeadlessExperimental.beginFrame`.

---

## 3. World-Class Benchmark Synthesis (`ADOPT` / `ADAPT` / `REJECT`)

| Reference System | Best-in-Class Mechanism Analyzed | Fremion Wave 5 Verdict (`ADOPT` / `ADAPT` / `REJECT`) |
|---|---|---|
| **Remotion v4** (`remotion-dev/remotion`) | • `calculateMetadata({ props, defaultProps })` resolving dynamic `durationInFrames`, `width`, `height`, `fps`, `props`.<br>• Scale-preserving `--scale` proxy rendering & `fitText()` binary-search overflow fitting.<br>• `HeadlessExperimental` deterministic frame stepping. | **ADOPT:** `resolveSceneMetadata()` (`calculateMetadata`) across all 4 loaders; `fitText()` in `core/layout.js`; `--proxy` / `scale` rendering; `beginFrame` CDP clock control.<br>**REJECT:** React reconciliation, Webpack/Rspack bundle step, Chromium binary download. |
| **Manim / ManimGL** (`3b1b/manim`) | • Declarative spatial combinators: `next_to`, `align_to`, `arrange`, `arrange_in_grid`.<br>• `TracedPath`, `Homotopy` / `apply_pointwise_function`, `DecimalNumber` / `Variable`, `PolarPlane`, `LinearTransformGrid` (`apply_matrix`), `MathTex` auto-isolation & `TransformMatchingTex`. | **ADOPT:** All spatial combinators (`nextTo`, `alignTo`, `arrange`, `arrangeInGrid`), `TracedPath`, `GridWarp` / `applyPointwiseFunction`, `DecimalNumber`/`Variable`/`Odometer`, `plotParametric`/`plotImplicit`/`PolarPlane`/`LinearTransformGrid`, and LaTeX auto-tokenization.<br>**REJECT:** Python, Cairo, OpenGL shaders, TeXLive, `dt` updaters. |
| **Motion Canvas** (`motion-canvas/motion-canvas`) | • Flexbox layout container tree (`Layout` / `Row` / `Col` with `gap`, `padding`, `justifyContent`, `alignItems`) recalculating reactively via Signals.<br>• Generator choreography + reactive layout relayout. | **ADOPT:** `Stack`, `FlexRow`, `FlexCol` pure-JS layout containers in `src/core/layout.js` + `stage.relayout()` post-font settle.<br>**REJECT:** Vite/TypeScript requirement and DOM-coupled layout engine. |
| **Rive** (`rive-app/rive`) | • Layered animation state mixing (base walk + additive breathing + masked wave/point on upper body bones).<br>• Feathering & crisp vector ribbons. | **ADOPT:** Layered pose blending + per-bone weight masks on `StickCharacterRig` (`poseLayers`).<br>**REJECT:** Proprietary `.riv` binary format. |
| **Alan Becker** | • 12 principles of animation, weighted motion smear wedges along swing arcs, anticipation/overshoot/follow-through, secondary cloth/cape drag reacting deterministically to torso velocity. | **ADOPT:** Weighted smear wedges and deterministic pre-baked/analytical secondary cloth ribbon physics in `StickCharacterRig` + `motion-fx.js`. |
| **Median-Lab / Primer / Veritasium** | • Editorial typography cards & serif callouts on `#060608`.<br>• Pre-baked XPBD physics, agent populations, sorting/graph algorithm traces, and live MLP backprop visualizations tied to `SimHistogram`.<br>• Procedural tension/retention pacing curve scoring. | **ADOPT:** Pre-baked `SimWorld` snapshot architecture (`setup()` bake + O(1) frame lookup -> 100% seek-invariant!), `PhysicsWorld2D`, `NeuralNetViz`, `AlgoTrace`, `SimHistogram`, procedural tension/momentum score in `Director v2.5` + `VisualAuditor`. |

---

## 4. Fremion v3.0 — Six-Milestone Wave 5 Architecture (`W5-M1` → `W5-M6`)

```mermaid
flowchart TB
    subgraph W5_Foundation["W5-M1 (ADR-015): Cinema Polish, Layout & Metadata"]
        M1_FIX["Fix 6 Cinema/Audit Defects + WinGet FFmpeg<br/>+ isTimeDependent + Cache Fingerprint + Grain + Group Bounds"]
        M1_LAY["Declarative Layout & Metadata<br/>layout.js (Stack/FlexRow/FlexCol/nextTo/fitText)<br/>resolveSceneMetadata (calculateMetadata) + stage.relayout()"]
        M1_PRIM["Math & Space Primitives<br/>DecimalNumber/Variable/Odometer + MathDerivation<br/>TracedPath/GridWarp + PolarPlane/LinearTransformGrid"]
    end

    subgraph W5_Sim["W5-M2 (ADR-016): Hyper-Render v2 & Pre-Baked Sim Core"]
        M2_CDP["HeadlessExperimental.beginFrame + --proxy Scale Capture"]
        M2_SIM["SimWorld Pre-Baked Snapshot Core (100% Seek-Invariant)<br/>PhysicsWorld2D (XPBD) + NeuralNetViz + AlgoTrace + SimHistogram"]
    end

    subgraph W5_Craft["W5-M3 (ADR-017) & W5-M4 (ADR-018): Craft Ceilings & Editorial Media"]
        M3_CRAFT["VectorField2D (LIC/Particles) + Molecule2D (Resonance/2.5D)<br/>Iso3D (Analytic Cuts) + StickCharacterRig (Pose Masks/Cloth/Smear)"]
        M4_MEDIA["Editorial Display Serif & Sketch Fonts + Hi-Res Archival/GeoJSON<br/>Multi-BGM Stems + Procedural Tension Score + Voice Timing Guard"]
    end

    subgraph W5_QA_Studio["W5-M5 (ADR-019) & W5-M6 (ADR-020): Full QA & Studio v3"]
        M5_QA["AudioAuditor + SimAuditor + AssetAuditor<br/>Compound Sub-Bounds + Spatial-Pan Transition Audit + Retention Score"]
        M6_STUDIO["Browser Studio v3 Direct Gizmos (Drag/Rotate/Scale/Waypoints)<br/>+ Proxy Scrubbing + 90s Wave 5 Flagship Showcase"]
    end

    W5_Foundation --> W5_Sim
    W5_Foundation --> W5_Craft
    W5_Sim --> W5_QA_Studio
    W5_Craft --> W5_QA_Studio
```

### Milestone Matrix (`ADR-015` → `ADR-020`)

| Milestone | ADR | Core Scope & Deliverables | Dependencies | Primary Exit Criteria |
|---|---|---|---|---|
| **`W5-M1`** | [ADR-015](adr/015-cinema-polish-layout-metadata.md) | **Cinema Polish, Declarative Layout & Dynamic Metadata:** Resolve all 6 audit defects (`ZoomedLens`, `ShutterMotionBlur`, `TransformMatchingMath` auto-tokenize & opacity, `ImpactFrameFX` overlay & world invert, `CodeBlock` phased diff & WCAG contrast, `wave4-cinema-showcase` VO overlap); WinGet FFmpeg discovery (`ffmpeg-muxer.js`, `visual-auditor.js`, `sample-bank.js`); `isTimeDependent` + cache fingerprint (`src/` + `assets/`); 24fps animated grain; `Group.getLocalBounds()` + inherited `fpsStep`; `Timeline.bake()` action->tween baselines + `validateVoiceoverSchedule()`; `src/core/layout.js`; `resolveSceneMetadata()`; `numeric-readout.js`; `space-warp.js`; `axes.js` expansions; `spatial-world.js` `TransitionSeries` fix; `VisualAuditor` & `49`-module barrel. | Wave 4 (`5298b30`) | `npm test` (`100%` pass, `0` FFmpeg misses), `wave4-cinema-showcase` audited clean & visually re-verified across all 5 zones, `node --check` & `npm run test:e2e` pass. |
| **`W5-M2`** | `ADR-016` | **Hyper-Render v2 & Pre-Baked Simulation Core:** `HeadlessExperimental.beginFrame` deterministic compositor stepping in `cdp-client.js`; `--proxy <scale>` CSS-scaled preview capture; `SimWorld` snapshot baker (`src/sim/sim-world.js`), `PhysicsWorld2D` (XPBD constraints/collisions/springs), `NeuralNetViz` (forward/backprop + loss curves), `AlgoTrace` (A\*/Dijkstra/Sort step trace + `SimHistogram`). | `W5-M1` | Bit-identical seek-invariance (`0 -> 1500 -> 120 -> 1500`) across all `SimWorld` nodes; `>= 2×` faster proxy render & verified `beginFrame` fallback. |
| **`W5-M3`** | `ADR-017` | **Domain Primitive Craft Elevations:** `VectorField2D` LIC texture & advected particle ribbons; `Molecule2D` 2.5D shaded spheres, resonance brackets & curved arrow drawProgress; `Iso3D` analytic intersection curves & camera-space ramp; `StickCharacterRig` Rive-style layered pose blending with bone masks, weighted smear wedges & deterministic secondary cloth physics. | `W5-M1` | All new options strictly bounded, `VisualAuditor` accent/contrast compliant, zero NaNs at singularities. |
| **`W5-M4`** | `ADR-018` | **Editorial Media Pack, Offline Cartography & Procedural Soundscapes:** Bundled offline display serif & sketch fonts (NFC Vietnamese verified); upgraded archival portrait/document plates & multi-tier GeoJSON maps with `GeoMap2D.fitBounds()`; multi-stem BGM + procedural tension/drone audio beds; `VoiceoverAdapter` word-timing alignment & overlap auto-slack helpers. | `W5-M1` | Zero network calls, `RenderGate` font/media verification, `<= -14.0 LUFS` / `-1.0 dBTP` parity across `OfflineMixer` & `WebAudioPlayer`. |
| **`W5-M5`** | `ADR-019` | **Full-Stack Automated QA & Director v2.5:** `AudioAuditor` (LUFS, true-peak, clipping, VO beat overlap), `SimAuditor` (energy/conservation sanity, NaN guard, seek invariance), `AssetAuditor` (offline asset integrity & NFC glyph coverage); `VisualAuditor` compound sub-bounds & spatial-pan transition window audit; `Director v2.5` procedural tension/retention score. | `W5-M2`, `W5-M3`, `W5-M4` | Synthetic violation suites catch 100% of injected audio, sim, asset, and sub-bounds regressions. |
| **`W5-M6`** | `ADR-020` | **Browser Studio v3 Direct Gizmos & Wave 5 Flagship Production:** Interactive on-stage transform gizmos (drag, scale, rotate, `CameraJourney` waypoint handles) persisting edits cleanly to blueprint/Excalidraw JSON; proxy live scrubbing; 90-second (`5,400` frames @ `1080p60`) multi-domain Wave 5 flagship showcase combining XPBD physics, MLP, `GeoMap2D`, `StickCharacterRig` cloth, `MathDerivation`, and `-14 LUFS` procedural score. | `W5-M5` | Studio v3 E2E with 0 console errors; 90s MP4 passes `ffprobe`, `VisualAuditor`, `AudioAuditor`, `SimAuditor`, and dual-render determinism. |

---

## 5. R5 Anti-Bloat Verification (`G1`–`G6`)

Every Wave 5 milestone (`W5-M1` → `W5-M6`) is locked to the six R5 anti-bloat gates from [`docs/ROADMAP.md`](ROADMAP.md#L70-L81):

| R5 Gate | Wave 5 Compliance Proof Across `W5-M1` → `W5-M6` |
|---|---|
| **G1. Core Contract Purity** | Preserves integer-frame `Composition.evaluate(frame, ctx)`, `Node.getLocalBounds/getWorldBounds/getScreenBounds`, `Timeline.bake()` seek invariance, and `VoiceoverAdapter` abstractions. Simulation worlds pre-bake deterministically in `setup()` (`0` runtime `dt` state). |
| **G2. Zero Heavy Dependencies** | Pure JS ESM on `Node >= 22`, Canvas2D + KaTeX DOM, Chrome CDP, and FFmpeg only. Zero WebGL/Three.js, Python/Manim, TeXLive, React/Vite/Webpack, or Whisper/TTS binaries inside the repository. |
| **G3. Seek-Invariance Determinism** | Every new primitive (`DecimalNumber`, `Odometer`, `TracedPath`, `GridWarp`, `SimWorld`, `StickCharacterRig` cloth/pose layers, 24fps quantized `Stage` grain) derives strictly from integer `frame` + `Mulberry32` seeds and passes `0 -> 500 -> 120 -> 500` equality checks. |
| **G4. Visual QA Compliance** | All new primitives implement exact `getLocalBounds()` (plus `getAnalyticalBounds()` where DOM font reflow applies), register chromatic fields in `VisualAuditor.collectNodeChromaticColors()`, maintain `#060608` Obsidian Editorial restraint (`<= 2` accents, `>= 60%` negative space, `>= 4.5:1` WCAG contrast), and enforce `Group` child union bounds. |
| **G5. Audio & Bilingual Support** | All text/labels/code comments/captions run `.normalize('NFC')`, zero `Georgia`, `validateVoiceoverSchedule()` prevents beat collisions, and kinetic actions bind deterministic `FOLEY_PRESETS` cues on `Timeline` / `AudioEventGraph`. |
| **G6. Non-Goal Justification** | No NLE multi-track timeline bloat, no color-grading LUT suites, no 3D PBR engines, and no bundled private TTS code—every module serves deterministic educational explanation and autonomous AI-directed video production. |

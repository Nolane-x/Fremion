# Fremion Studio — Multi-Phase Development Roadmap (Wave 1 → Wave 4)

**Document Status:** Wave 1 (`M1`–`M7`), Wave 2, Wave 3, and Wave 4 (`W4-M1`–`W4-M5`) Shipped & Verified  
**Governance:** Controlled Scope Progression (R5) — Zero Hollow Shells, Contract-Locked Core, Anti-Bloat Entry Gates  
**Architecture Decision Records:** See [docs/adr/README.md](adr/README.md) (`001`–`014`) for locked contracts covering Wave 2, Wave 3 & Wave 4.

---

## 1. Roadmap Architecture & Contract Stability

Fremion Studio scales across four sequential **Waves**:

- **Wave 1 (`M1`–`M7`, Completed):** Establishes the immutable core contracts (`Composition`, `AudioEventGraph` & `VoiceoverAdapter`, `ExcalidrawCodec`, `VisualAuditReport`, `CLI & Studio`), bundles offline Vietnamese/KaTeX fonts, implements domain-native Math/Physics primitives, ships Studio + Headless 1080p60 MP4 export + 2-pass `VisualAuditor`, and proves the entire pipeline end-to-end with `scenes/wave1-physics-math/`.
- **Wave 2 (Completed — Chemistry, Wave Optics, 3D Conics & Autonomous Self-Repair):** Adds specialized STEM visualization modules (`Molecule2D`, `VectorField2D`, `WaveOptics`, expanded `Iso3D`), closes the automated AI Director self-repair loop (`repairSceneBlueprint()` in `src/director/director-pipeline.js`) atop Wave 1 contracts, and ships `scenes/wave2-stem/`.
- **Wave 3 (Completed — Controlled Multi-Domain Extension):** Extends into Finance/Economics (`DataSeries`), History/Documentary (`GeoMap2D` + offline GeoJSON/archival plates under `assets/maps/` & `assets/archival/`), Technology/CS (`SystemArchitecture`), and Storytelling (`StickCharacterRig`) strictly as thin domain modules composing Wave 1–2 primitives—satisfying all 6 mandatory R5 anti-bloat checks and shipping `scenes/wave3-multidomain/`.
- **Wave 4 (Completed — Hyper-Cinema & Director v2, `W4-M1`–`W4-M5`):** Delivers the Hyper-Render chunked CDP/JPEG/resume engine (`ADR-010`), Cinema Optics, variable-width `InkStroke`, Patience Diff `CodeBlock`, Flubber contour morphing & `12fps` `fpsStep` (`ADR-011`), Broadcast Audio with 28 Foley presets, spatial panning, convolution reverb & ITU-R BS.1770-4 `-14 LUFS` mastering (`ADR-012`), Voice-Locked Generator Choreography DSL & Browser Studio v2 (`ADR-013`), and AI Director v2 Continuous 2D `SpatialWorld` + `CameraJourney` + `auditVisualMomentum` + 60-second showcase `scenes/wave4-cinema-showcase/` (`ADR-014`).

**Dependency DAG:** `M1 -> M2 -> { M3, M4 } -> M5 -> M6 -> M7 -> Wave 2 -> Wave 3 -> Wave 4`.

---

## 2. Wave 1 — Deep Foundation + Math/Physics 1080p60 Pilot (`M1`–`M7`)

Wave 1 maps 1:1 to Milestones `M1`–`M7` and Features `F1`–`F20` defined in `PROJECT.md`:

| Milestone | Features | Exact Deliverables | Dependencies | Exit Criteria |
|---|---|---|---|---|
| **M1** — Architecture, Research & North-Star Docs | `F1` | `docs/NORTH_STAR.md`, `docs/RESEARCH_COMPARISON.md`, `docs/ARCHITECTURE.md`, `docs/ROADMAP.md`, `docs/AI_DIRECTOR_GUIDE.md` | None | All 5 docs complete, zero `TBD` placeholders, 100% consistent with `PROJECT.md` paths/contracts/tokens, zero edits outside `docs/`. |
| **M2** — Determinism Core & Bundled Offline Fonts | `F2`–`F7` | `package.json` deps (`katex`, `@fontsource/be-vietnam-pro`, `@fontsource/inter`, `@fontsource/jetbrains-mono`), `assets/fonts/`, `assets/katex/`, `src/core/{prng,palette,easing,signal,composition,camera,node,stage,timeline}.js`, `test/core.*.test.js` | `M1` | All 7 prototype bugs resolved (`Georgia` removed, Newton+bisection `cubicBezier`, 3-regime `spring`, `interpolate`, strict `resolveEasing`, log-zoom `Camera` + zoom-invariant shake, scene-scoped IDs + affine `Node` bounds + glow isolation, seeded Stage grain + `#fm-math-layer` sync, pre-captured `from` baselines + integer `frame` `Timeline`); `node --test` core + determinism suite passes 100%; test glob updated for nested suites. |
| **M3** — Primitives, KaTeX/VN Math, Plots & Kinetic FX | `F8`–`F11` | `src/primitives/{vector-path,math-expr,text-node,axes,iso3d,annotations,motion-fx,table,timeline-ruler,archival-media,particles}.js`, `test/primitives.*.test.js` | `M2` | De Casteljau `VectorPath.subcurve` & `alignPaths`; KaTeX `\htmlId`/`\htmlData` `MathExpr.getPart()`; NFC Vietnamese `TextNode`; asymptote-safe `Axes.plot()`/`c2p`/`p2c`/`riemannRects`; `Iso3D`; `Table`; annotations; `TimelineRuler`; `ArchivalMedia`; seeded `Particles`; Alan Becker FX (`squashStretch`, `arcMove`, `smearTrail`, `followThrough`, `hitStop`); exact bounds tests pass. |
| **M4** — Motion-Coupled Audio, Foley & Voiceover Adapter | `F12`–`F14` | `src/audio/{foley,sample-bank,wav-encoder,offline-mixer,webaudio-player,voiceover-adapter}.js`, `assets/sfx/` `.wav`/`.mp3` fixtures, `test/audio.*.test.js` | `M2` | Pure-JS 48kHz stereo `OfflineMixer` emits valid 16-bit RIFF WAV clamped `[-1, 1]` with BGM sidechain ducking; `ProceduralFoley` (`whoosh`, `impact`, `subDrop`, `tick`, `click`, `pen`, `chime`) bit-identical per seed; FFmpeg-decoded `.mp3`/`.wav` `SampleBank`; `VoiceoverAdapter` contract tests pass for `FileAudio`, `MockSilent`, and `HttpTts` adapters. |
| **M5** — Bidirectional Excalidraw Bridge, AI Director & Visual QA | `F15`–`F17` | `src/bridge/excalidraw-codec.js`, `src/director/director-pipeline.js`, `src/qa/visual-auditor.js`, `test/{bridge,director,qa}.*.test.js` | `M3`, `M4` | Round-trip `.excalidraw` JSON v2 codec passes geometry + `customData.fremion` + `isDeleted` + legacy normalization tests; `generateSceneModule()` emits runnable ESM; `director-pipeline` generates valid Brief -> Storyboard -> Scene; `VisualAuditor` Pass 1 + Pass 2 detects synthetic `overlap`, `clipping` (incl. 4px edge bleed), `safe-margin`, `contrast`, `negative-space`, and `accent-budget` violations. |
| **M6** — Interactive Browser Studio, Headless 1080p60 Renderer & CLI | `F18`–`F19` | `src/index.js`, `src/studio/{server.js,ui/{index.html,studio.js,studio.css}}`, `src/render/{cdp-client,headless-renderer,ffmpeg-muxer}.js`, `bin/fremion.js`, `test/{studio,render,cli}.*.test.js` | `M3`, `M4`, `M5` | All 6 CLI commands (`new`, `studio`, `render`, `audit`, `storyboard`, `thumbnail`) verified; Studio runs with 0 console errors (playback, scrubber, live WebAudio, safe-grid, Excalidraw sync); Chrome CDP `Page.captureScreenshot` queue-depth-1 + FFmpeg muxer produces valid `1920x1080` `60fps` MP4 verified by `ffprobe`. |
| **M7** — Wave-1 Math/Physics Pilot & E2E Tiers 1–5 | `F20` | `scenes/wave1-physics-math/` (complete scene ESM, `director-brief.json`, `storyboard.excalidraw`, audio/SFX/VoiceoverAdapter integration, rendered 1080p60 MP4), `test/e2e/*.test.js` | `M6` | Pilot MP4 passes `ffprobe` (`1920x1080`, `60/1` fps, valid H.264 + AAC, audio/video duration sync `<= 0.1s`); `VisualAuditor` passes with 0 `error` violations on extracted keyframe PNGs; dual-render determinism verified; opaque-box E2E Tiers 1–5 pass 100%. |

---

## 3. Wave 2 — Chemistry, Wave Optics, 3D Conics & Autonomous AI Director Loop

Once `M7` locks Wave 1 stability, Wave 2 expands STEM expressive power strictly atop Wave 1 core modules (`Node`, `VectorPath`, `MathExpr`, `Axes`, `AudioEventGraph`):

1. **`Molecule2D` (Chemistry & Molecular Kinetics):**
   - Lewis dot structures, skeletal bond graphs (single/double/triple/wedge/dash), hybrid orbital lobes, curved electron-pushing arrows (`VectorPath.subcurve`), reaction coordinate energy plots (`Axes`), and stoichiometric balancing choreography synced to `MathExpr.getPart()`.
2. **`VectorField2D` (Electromagnetism & Fluid Dynamics):**
   - Deterministic RK4-integrated field streamlines, magnitude-scaled vector arrows, scalar potential / curl / divergence heat backdrops tuned to Median-Lab monochrome + surgical `#60A5FA` / `#EAB308` contrast.
3. **`WaveOptics` (Quantum & Wave Physics):**
   - Analytical double-slit interference & diffraction intensity profiles (`Axes`), animated traveling wave envelopes, and synchronized rotating phasor clocks (`Signal`/`Computed`).
4. **`Iso3D` Expansion (Conic Sections & Rigid-Body Mechanics):**
   - Parametric 3D cone + intersecting `#60A5FA` cutting planes producing exact ellipse/parabola/hyperbola cross-sections, plus torque/angular momentum vectors—implemented purely in 2.5D Canvas2D projection (never WebGL).
5. **Autonomous AI Director Self-Repair Loop:**
   - Multi-turn automated orchestration in `src/director/director-pipeline.js`: when `VisualAuditor` flags `overlap`, `clipping`, `safe-margin`, `negative-space`, or `contrast` violations, the pipeline applies deterministic layout/camera adjustments (`camera.focusOn`, reposition, font-scale clamp, or node dim), regenerates scene parameters, and re-audits until `passed === true` or max iterations escalate to human review.

---

## 4. Wave 3 — Controlled Multi-Domain Expansion

Wave 3 extends Fremion Studio beyond STEM into four adjacent educational genres **without altering core engine invariants**:

1. **Finance & Economics (`DataSeries`):**
   - Monochrome candlestick & OHLC charts, yield curves, supply/demand equilibrium shifts, and compounding growth curves built over `Axes` + `Table` + `MathExpr`, highlighting breakouts or paradoxes strictly with `#EAB308` / `#F87171`.
2. **History & Documentary (`ArchivalMedia` + `GeoMap2D`):**
   - High-contrast grayscale vignette portraits, simplified GeoJSON/SVG monochrome borders, animated trade/migration routes (`VectorPath.subcurve`), and era progression anchored by `TimelineRuler`.
3. **Technology & Computer Science (`SystemArchitecture`):**
   - Packet-flow pulse traces along curved connectors, finite-state machine diagrams, `JetBrains Mono` memory/Turing tapes, and Big-O complexity curves (`Axes`).
4. **Storytelling (`StickCharacterRig`):**
   - Minimal Alan Becker-inspired 2D FK/IK stick-figure actor built purely from `Node` parent-child joints + `arcMove` + `squashStretch` + `followThrough` so characters can physically push equations or climb axes—explicitly forbidding heavy 3D/mesh rigging.

---

## 5. R5 Anti-Bloat Entry Gates (Mandatory for All Wave 2 & Wave 3 Features)

Before any Wave 2 or Wave 3 module enters implementation, it must pass **all six** R5 architectural gates:

| Gate | Requirement | Rejection Criterion |
|---|---|---|
| **G1. Core Contract Purity** | Composes `Composition`, `Node`, `Timeline`, `AudioEventGraph`, `ExcalidrawCodec`, and `VisualAuditor` without breaking existing signatures. | Requires modifying integer-frame evaluation or introducing `dt` accumulation state. |
| **G2. Zero Heavy Dependencies** | Pure JS ESM using only existing Node `>=22`, Canvas2D/KaTeX DOM, Chrome CDP, and FFmpeg. | Pulls in Python, TeXLive, WebGL/Three.js, React/Webpack, or a bundled browser binary. |
| **G3. Seek-Invariance Determinism** | Passes randomized seek-order pixel/geometry hash test (`0 -> 500 -> 120 -> 500`). | Depends on `Math.random()`, wall-clock time, or mutable global counters. |
| **G4. Visual QA Compliance** | Implements exact `getLocalBounds()`/`getWorldBounds()`/`getScreenBounds()` and obeys `#060608` + `<=2` accents + `>=60%` negative space. | Renders opaque unmeasured canvas blobs or decorative multi-color cards. |
| **G5. Audio & Bilingual Support** | Exposes `Timeline` SFX hooks and supports `.normalize('NFC')` Vietnamese + KaTeX math. | Hardcodes English-only ASCII assumptions or silent uncoupled impacts. |
| **G6. Non-Goal Justification** | Explicitly proves it is domain-native educational visualization, not NLE/3D/AI-slop creep. | Mimics general-purpose NLE timelines, LUT grading, or viral template generators. |

---

## 6. Hardware & Environment Risk Matrix

| Verified Host Risk | Empirical Constraint | Engine Mitigation Built Into Roadmap |
|---|---|---|
| **CPU & RAM Ceiling (`i3-7020U`, `7.9 GB RAM`, no NVIDIA GPU)** | `h264_nvenc` fails; `Page.captureScreenshot` runs at `122.9 ms/frame`; large in-flight buffers risk OOM. | Enforce **PNG `image2pipe` queue depth = 1** in `headless-renderer.js`; encode via `libx264 -preset fast -crf 18` (`37 fps`); accept offline render latency to preserve dual-layer compositing fidelity. |
| **Missing Host Fonts & Broken `Georgia` Diacritics** | `Inter`, `Be Vietnam Pro`, `JetBrains Mono`, `STIX Two Math` absent in `C:\Windows\Fonts`; `Georgia` misses 92 Vietnamese chars. | Remove `Georgia` in `M2`; bundle `@fontsource/be-vietnam-pro`, `@fontsource/inter`, `@fontsource/jetbrains-mono`, and `katex` locally under `assets/`; gate capture with `RenderGate` + `document.fonts.ready`. |
| **KaTeX `<foreignObject>` Canvas Tainting** | `<svg><foreignObject>` taints `<canvas>` or drops `@font-face` WOFF2s. | Dual-Layer Stage (`#fm-stage` + `#fm-math-layer`) captured via CDP `Page.captureScreenshot({ format: 'png' })`. |
| **Test Runner Glob Exclusion** | Prototype `package.json:16` (`node --test ./test/*.test.js`) skips `test/e2e/*.test.js`. | Expand test scripts in `M2`/`M7` (`node --test "./test/**/*.test.js"` or explicit `test:e2e`). |

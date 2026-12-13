# Fremion Studio — Multi-Phase Development Roadmap (Wave 1 → Wave 7)

**Document Status:** Wave 1 (`M1`–`M7`), Wave 2, Wave 3, Wave 4 (`W4-M1`–`W4-M5`), Wave 5 (`W5-M1`–`W5-M6`), Wave 6 (`W6-M1`–`W6-M5`), and **Wave 7 Milestones 1–3 (`W7-M1`–`W7-M3`)** Shipped & Verified; `W7-M4`–`W7-M5` Planned  
**Governance:** Controlled Scope Progression (R5) — Zero Hollow Shells, Contract-Locked Core, Anti-Bloat Entry Gates  
**Architecture Decision Records:** See [docs/adr/README.md](adr/README.md) (`001`–`028`) for locked contracts covering Wave 2 → Wave 7; Wave 6 (`ADR-021`–`ADR-025`) specified in [docs/WAVE6_DEEP_RESEARCH.md](WAVE6_DEEP_RESEARCH.md).

---

## 1. Roadmap Architecture & Contract Stability

Fremion Studio scales across seven sequential **Waves**:

- **Wave 1 (`M1`–`M7`, Completed):** Establishes the immutable core contracts (`Composition`, `AudioEventGraph` & `VoiceoverAdapter`, `ExcalidrawCodec`, `VisualAuditReport`, `CLI & Studio`), bundles offline Vietnamese/KaTeX fonts, implements domain-native Math/Physics primitives, ships Studio + Headless 1080p60 MP4 export + 2-pass `VisualAuditor`, and proves the entire pipeline end-to-end with `scenes/wave1-physics-math/`.
- **Wave 2 (Completed — Chemistry, Wave Optics, 3D Conics & Autonomous Self-Repair):** Adds specialized STEM visualization modules (`Molecule2D`, `VectorField2D`, `WaveOptics`, expanded `Iso3D`), closes the automated AI Director self-repair loop (`repairSceneBlueprint()` in `src/director/director-pipeline.js`) atop Wave 1 contracts, and ships `scenes/wave2-stem/`.
- **Wave 3 (Completed — Controlled Multi-Domain Extension):** Extends into Finance/Economics (`DataSeries`), History/Documentary (`GeoMap2D` + offline GeoJSON/archival plates under `assets/maps/` & `assets/archival/`), Technology/CS (`SystemArchitecture`), and Storytelling (`StickCharacterRig`) strictly as thin domain modules composing Wave 1–2 primitives—satisfying all 6 mandatory R5 anti-bloat checks and shipping `scenes/wave3-multidomain/`.
- **Wave 4 (Completed — Hyper-Cinema & Director v2, `W4-M1`–`W4-M5`):** Delivers the Hyper-Render chunked CDP/JPEG/resume engine (`ADR-010`), Cinema Optics, variable-width `InkStroke`, Patience Diff `CodeBlock`, Flubber contour morphing & `12fps` `fpsStep` (`ADR-011`), Broadcast Audio with 28 Foley presets, spatial panning, convolution reverb & ITU-R BS.1770-4 `-14 LUFS` mastering (`ADR-012`), Voice-Locked Generator Choreography DSL & Browser Studio v2 (`ADR-013`), and AI Director v2 Continuous 2D `SpatialWorld` + `CameraJourney` + `auditVisualMomentum` + 60-second showcase `scenes/wave4-cinema-showcase/` (`ADR-014`).
- **Wave 5 (Completed — Cinema Polish, Pre-Baked Simulations, Offline Media & QA Suite v2, `W5-M1`–`W5-M6`):** Resolves Wave 4 runtime/optics defects and WinGet FFmpeg discovery (`ADR-015`), adds declarative `layout.js` + `resolveSceneMetadata()` + `SimWorld` pre-baked XPBD/Agent/Algo/NN engine (`ADR-016`), elevates `StickCharacterRig` pose layers / `SpringRibbon` & domain craft (`ADR-017`), adds `AssetRegistry` SHA-256 verification + offline fonts/cartography/`AmbientScore` (`ADR-018`), ships `AudioAuditor`/`SimAuditor`/`AssetAuditor` + Browser Studio v3 direct gizmos (`ADR-019`), and proves 90s production in `scenes/wave5-living-explainer/` (`ADR-020`). See [docs/WAVE5_DEEP_RESEARCH.md](WAVE5_DEEP_RESEARCH.md).
- **Wave 6 (Completed — Lightweight Desktop Studio `.exe`, High-FPS Character Kinematics & Alan Becker Library, `W6-M1`–`W6-M5`):** Adds resilient chunk worker recycling (`--recycle-every`, `--cdp-timeout`) & `OfflineMixer` peak-safety alignment (`ADR-021`), a `< 200 KB` `csc.exe` Windows Desktop Studio launcher (`dist/fremion-studio.exe`) + cross-platform `--desktop` mode (`ADR-022`), selectable `12–60fps` character kinematics with Cubic Hermite/Catmull-Rom splines, anti-skate `footLock` IK & expression grammar (`ADR-023`), `>= 32` offline poses & `>= 18` Alan Becker actions under `assets/poses/` & `assets/actions/` (`ADR-024`), and Browser Studio v4 Character Director UI + 60fps showcase (`ADR-025`). See [docs/WAVE6_DEEP_RESEARCH.md](WAVE6_DEEP_RESEARCH.md).
- **Wave 7 (In Progress — Cross-Platform Hardening, Realistic Cartography, Cinema Maps, Release Engineering & Authoring Ergonomics, `W7-M1`–`W7-M5`):** Hardens cross-OS CI (`ubuntu`/`windows`/`macos`), `.gitattributes` LF/binary asset integrity, Linux CI Chrome sandboxing & macOS/Linux browser discovery (`ADR-026`, `W7-M1`); ships the zero-dependency TopoJSON v1 decoder, Public Domain Natural Earth offline world (`110m`/`50m`) & high-detail Vietnam Sovereignty Atlas (`ADR-027`, `W7-M2`); upgrades `GeoMap2D` v2 with `naturalEarth`/`equalEarth`/3D `orthographic` globe projections, curved graticules, `evenodd` polygon holes, bounded LRU `Path2D` caching, zoomed Hoàng Sa & Trường Sa editorial inset panels, choropleth `featureStyles`, Pole-of-Inaccessibility collision-free labels, cartographic chrome, deterministic `flyTo()`/`rotateGlobe()`, and `VisualAuditor` chromatic accounting (`ADR-028`, `W7-M3`); followed by Director v3 multi-character choreography & reusable templates (`W7-M4`), and release packaging / diagnostics / benchmark regression gates (`W7-M5`).

**Dependency DAG:** `M1 -> M2 -> { M3, M4 } -> M5 -> M6 -> M7 -> Wave 2 -> Wave 3 -> Wave 4 -> Wave 5 -> Wave 6 -> Wave 7`.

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

## 5. Wave 5 (Completed) — Cinema Polish, Simulations, Offline Media & QA v2 (`W5-M1` → `W5-M6`)

| Milestone | ADR | Status | Core Deliverables | Exit Verification |
|---|---|---|---|---|
| **`W5-M1`** | [ADR-015](adr/015-cinema-polish-layout-metadata.md) | **Completed** | 6 cinema/audit defect fixes (`ZoomedLens`, `ShutterMotionBlur`, `TransformMatchingMath`, `ImpactFrameFX`, `CodeBlock`, VO overlap), WinGet FFmpeg discovery, `src/core/layout.js`, `resolveSceneMetadata()`, `numeric-readout.js`, `space-warp.js` | `npm test`, `wave4-cinema-showcase` audit & E2E pass. |
| **`W5-M2`** | [ADR-016](adr/016-prebaked-simulation-engine.md) | **Completed** | `HeadlessExperimental.beginFrame`, `--proxy` scale capture, `SimWorld` pre-baked `PhysicsWorld2D` / `AgentSim2D` / `AlgoTrace` / `NeuralNetViz` / `LiveHistogram` | Bit-identical seek-invariance (`0 -> 1500 -> 120 -> 1500`) across all sim nodes. |
| **`W5-M3`** | [ADR-017](adr/017-kinetic-acting-visual-craft.md) | **Completed** | `StickCharacterRig` pose layers & `SwingSmear`, `SpringRibbon`, `VectorField2D` LIC/eigenmodes, `Molecule2D` 2.5D shading, `Iso3D` slices, `MultiPlaneMedia` | VisualAuditor accent/contrast compliance & zero singularity NaNs. |
| **`W5-M4`** | [ADR-018](adr/018-editorial-media-soundscapes.md) | **Completed** | `AssetRegistry` (`assets/manifest.json` SHA-256), offline Vietnamese serif/sketch fonts, 72 SVG icons, `GeoMap2D.fitBounds()`, `AmbientScore`, `EditorialKit`, `SubtitleTrack` | Zero network requests & `RenderGate` font/media verification. |
| **`W5-M5`** | [ADR-019](adr/019-automated-qa-studio-v3.md) | **Completed** | `AudioAuditor`, `SimAuditor`, `AssetAuditor`, compound sub-bounds & spatial-pan window audit, Browser Studio v3 (`StageGizmo`, `DopeSheet`, `SpatialMinimap`) | Synthetic violation suites & Studio v3 E2E pass (`0` console errors). |
| **`W5-M6`** | [ADR-020](adr/020-wave5-flagship-living-explainer.md) | **Completed** | 90-second (`5,400`-frame @ `1080p60`) flagship living explainer (`scenes/wave5-living-explainer/`), voice ducking regression fix | `ffprobe`, `VisualAuditor`, `AudioAuditor`, `SimAuditor`, `AssetAuditor`, and dual-render determinism pass. |

---

## 6. Wave 6 (Completed) — Desktop Studio `.exe`, High-FPS Character Kinematics & Alan Becker Library (`W6-M1` → `W6-M5`)

Full research, tooling probe, and R5 gate analysis are specified in [docs/WAVE6_DEEP_RESEARCH.md](WAVE6_DEEP_RESEARCH.md):

| Milestone | ADR | Status | Core Deliverables | Dependencies | Primary Exit Criteria |
|---|---|---|---|---|---|
| **`W6-M1`** | [ADR-021](adr/021-resilient-render-audio-peak.md) | **Completed** | **Resilient Chunked Rendering & Audio Peak Safety:** `--recycle-every <N>` (default `8`) worker browser recycling in `src/render/headless-renderer.js`; `--cdp-timeout <ms>` wired to `launchCdpBrowser()`; `OfflineMixer` default true-peak `<= -1.0 dBTP` safety alignment across CLI & API. | `W5-M6` | Zero Chrome CDP timeout/heap stalls across 30+ chunk renders; zero temp/Chrome slot leaks; `<= -1.0 dBTP` peak safety verified across API & CLI. |
| **`W6-M2`** | [ADR-022](adr/022-desktop-studio-exe.md) | **Completed** | **Lightweight Windows Desktop Studio `.exe` & `--desktop` Mode:** `< 200 KB` `dist/fremion-studio.exe` (`desktop/FremionStudioLauncher.cs` + `scripts/build-studio-exe.mjs` via built-in `csc.exe` + custom Obsidian `.ico`); isolated Edge/Chrome `--app=` window; `GET /api/health` (plus optional `/api/desktop/health`), `POST /api/desktop/open-scene`, `POST /api/desktop/shutdown` with loopback + timing-safe `--desktop-token`; cross-platform `fremion studio [scenePath] --desktop`. | `W5-M6` | `.exe` `< 200 KB`, zero Electron/SEA bloat, `403` on missing/bad token, zero orphan Chrome/Edge/Node processes on window close. |
| **`W6-M3`** | [ADR-023](adr/023-high-fps-character-kinematics.md) | **Completed** | **High-FPS (`12–60fps`) Character Kinematics, Splines & Expressive Rig:** `characterFps: 12 \| 24 \| 30 \| 45 \| 60` cadence selector; Cubic Hermite & Centripetal Catmull-Rom spline evaluators; anti-skate `footLock` world pinning via `solveTwoBoneIK`; volume-preserving squash/stretch (`scaleX * scaleY === 1`); velocity-threshold `autoSwingSmear`; 7 Obsidian head expressions (`neutral`..`thinking`). | `W5-M6` | `12/24/30/45/60` seek invariance (`0 -> 500 -> 120 -> 500`), `0.00 px` foot drift inside `footLock` windows, zero IK NaNs, browser-safe `src/index.js`. |
| **`W6-M4`** | [ADR-024](adr/024-alan-becker-pose-action-library.md) | **Completed** | **Offline Alan Becker Pose (`>= 32`) & Action (`>= 18`) Library:** `assets/poses/*.json` (`fremion.pose/v1`) & `assets/actions/*.json` (`fremion.action/v1`) registered in `assets/manifest.json` with SHA-256 digests; `ASSET_CATEGORIES` (`'pose'`, `'action'`), `manifest-verifier.js` & `AssetAuditor` updated; `src/primitives/stick-action-library.js` compiler + deterministic `FOLEY_PRESETS` cues. | `W6-M3` | `AssetRegistry.verifyAll()` passes 100% SHA-256 checks for all `>= 32` poses and `>= 18` actions; `AssetAuditor` + `AudioAuditor` clean. |
| **`W6-M5`** | [ADR-025](adr/025-studio-v4-character-showcase.md) | **Completed** | **Studio v4 Character Director UI & 60fps Showcase:** Live `characterFps` toggle (`12..60`), searchable Pose/Action Library drawer (`character-panel.js`), interactive `StageGizmo` IK handles (`handL/R`, `footL/R`, `headLookAt`), `DopeSheet` action clips row, Desktop `"Open Scene…"` button, and `scenes/wave6-character-showcase/`. | `W6-M1`, `W6-M2`, `W6-M4` | Studio v4 E2E passes with `0` console errors; 60fps showcase passes `--chunks --recycle-every 8` render, `ffprobe`, full QA suite, and dual-render determinism. |

---

## 7. Wave 7 (In Progress) — Cross-Platform Hardening, Release Engineering & Authoring Ergonomics (`W7-M1` → `W7-M5`)

| Milestone | ADR | Status | Core Deliverables | Dependencies | Primary Exit Criteria |
|---|---|---|---|---|---|
| **`W7-M1`** | [ADR-026](adr/026-ci-cross-platform-hardening.md) | **Completed** | **Cross-Platform CI, `.gitattributes` & Browser Launcher Hardening:** `.gitattributes` LF/binary policy preserving `assets/manifest.json` SHA-256 digests; opt-in Linux CI sandbox flags (`--no-sandbox`, `--disable-dev-shm-usage`) across all 4 Chrome launchers; `google-chrome-stable` (Linux) and Edge/Chromium (macOS) browser discovery across all 3 helpers; 3-job `.github/workflows/ci.yml` (`unit-matrix` Ubuntu/Windows/macOS + Node 22/24, `linux-integration`, `windows-desktop` `< 200 KB` `.exe`); refreshed `README.md`; `test/w7m1.ci-hygiene.test.js`. | `W6-M5` | All 3 CI jobs green across Linux/macOS/Windows; `verifyAssetManifestDisk()` & `verifyFontVietnameseNfcCoverage()` (`hasGeorgia === false`) pass 100%; `test/w7m1.ci-hygiene.test.js` passes pure-Node. |
| **`W7-M2`** | [ADR-027](adr/027-realistic-offline-world-vietnam-atlas.md) | **Completed** | **Realistic Offline World & Vietnam Sovereignty Atlas:** Zero-dependency browser-safe TopoJSON v1 decoder (`src/primitives/geo-topo.js`, `67` barrel modules); reproducible Natural Earth builder (`scripts/build-map-atlas.mjs`); `< 1.0 MB` offline `assets/maps/` (`world-countries-110m.topojson`, `world-countries-50m.topojson`, `vietnam-sovereignty-hd.topojson` + upgraded legacy GeoJSONs); all 6 `.topojson` engine touchpoints; `GeoMap2D` `island`/`archipelago`/`parentCode` rendering; `AssetAuditor` Vietnam Sovereignty QA rule; upgraded `wave5-living-explainer`, `wave3-multidomain`, and AI Director presets. | `W7-M1` | All `.topojson`/`.geojson` assets SHA-256 verified (`< 1.0 MB`), Vietnam mainland `>= 300` verts + named coastal islands + `>= 14` Hoàng Sa + `>= 20` Trường Sa (zero solid boxes), `AssetAuditor` catches missing/hidden archipelagos, and Chrome CDP + `VisualAuditor` pass cleanly. |
| **`W7-M3`** | [ADR-028](adr/028-geomap-v2-cinema-cartography.md) | **Completed** | **Cinema-Grade `GeoMap2D` v2 Cartography Engine:** Editorial projections module (`src/primitives/geo-projections.js`, `68` barrel modules) supporting `equirectangular`, `mercator`, `naturalEarth`, `equalEarth`, and 3D rotating `orthographic` globe with exact horizon-limb clipping; curved graticules & Obsidian boundary rims; `evenodd` polygon holes & antimeridian ring safety; bounded LRU viewport cache (`<= 4` viewports) + fast `Path2D`/polyline renderer; zoomed **Hoàng Sa & Trường Sa** inset panels (`insets` + `createVietnamSovereigntyInsets()`); choropleth `featureStyles` & collision-free Pole-of-Inaccessibility labels; scale bar, compass rose & graticule ticks; seek-invariant `flyTo()` & `rotateGlobe()`; `VisualAuditor` chromatic accounting for `marker.ringColor`, `featureStyles`, and `insets`. | `W7-M2` | All 5 projections `< 1e-6` round-trip accuracy, bounded `O(1)` cache across 200+ frame animations, seek invariance (`0 -> 500 -> 120 -> 500`), Hoàng Sa/Trường Sa insets + `baseAlpha` scaling, `VisualAuditor` chromatic checks, and `< 50ms` steady-state 1:50m world Chrome render pass cleanly. |
| **`W7-M4`** | TBD | **Planned** | **Director v3 Multi-Character & Reusable Scene Templates:** Multi-actor `StickCharacterRig` interaction presets, dialogue/beat synchronization templates, and expanded `fremion new --template <stem\|explainer\|character>` scaffolds. | `W7-M2` | Generated scaffolds pass `audit --full` out of the box with `0` errors and `<= 2` chromatic accents. |
| **`W7-M5`** | TBD | **Planned** | **Release Packaging, Determinism Benchmarks & Versioned Checksums:** Automated release workflow publishing signed checksums, Windows `fremion-studio.exe` `< 200 KB` release artifacts, and render/audio performance regression guards. | `W7-M3`, `W7-M4` | Tag release artifacts verified end-to-end with zero R5 anti-bloat regressions. |

---

## 8. R5 Anti-Bloat Entry Gates (Mandatory for All Wave 2 → Wave 7 Features)

Before any Wave 2–7 module enters implementation, it must pass **all six** R5 architectural gates:

| Gate | Requirement | Rejection Criterion |
|---|---|---|
| **G1. Core Contract Purity** | Composes `Composition`, `Node`, `Timeline`, `AudioEventGraph`, `ExcalidrawCodec`, and `VisualAuditor` without breaking existing signatures. | Requires modifying integer-frame evaluation or introducing `dt` accumulation state. |
| **G2. Zero Heavy Dependencies** | Pure JS ESM using only existing Node `>=22`, Canvas2D/KaTeX DOM, Chrome CDP, and FFmpeg. | Pulls in Python, TeXLive, WebGL/Three.js, React/Webpack, or a bundled browser binary. |
| **G3. Seek-Invariance Determinism** | Passes randomized seek-order pixel/geometry hash test (`0 -> 500 -> 120 -> 500`). | Depends on `Math.random()`, wall-clock time, or mutable global counters. |
| **G4. Visual QA Compliance** | Implements exact `getLocalBounds()`/`getWorldBounds()`/`getScreenBounds()` and obeys `#060608` + `<=2` accents + `>=60%` negative space. | Renders opaque unmeasured canvas blobs or decorative multi-color cards. |
| **G5. Audio & Bilingual Support** | Exposes `Timeline` SFX hooks and supports `.normalize('NFC')` Vietnamese + KaTeX math. | Hardcodes English-only ASCII assumptions or silent uncoupled impacts. |
| **G6. Non-Goal Justification** | Explicitly proves it is domain-native educational visualization, not NLE/3D/AI-slop creep. | Mimics general-purpose NLE timelines, LUT grading, or viral template generators. |

---

## 9. Hardware & Environment Risk Matrix

| Verified Host Risk | Empirical Constraint | Engine Mitigation Built Into Roadmap |
|---|---|---|
| **CPU & RAM Ceiling (`i3-7020U`, `7.9 GB RAM`, no NVIDIA GPU)** | `h264_nvenc` fails; `Page.captureScreenshot` runs at `122.9 ms/frame`; large in-flight buffers risk OOM. | Enforce **PNG `image2pipe` queue depth = 1** in `headless-renderer.js`; encode via `libx264 -preset fast -crf 18` (`37 fps`); accept offline render latency to preserve dual-layer compositing fidelity. |
| **Long-Render Chrome CDP Fatigue (`90s–300s`, `30–100+` chunks)** | Single Chrome session processing `30+` chunks (`26+ min`) accumulates heap/GPU pressure and risks hitting the `45_000 ms` `commandTimeoutMs` limit. | Add `--recycle-every <N>` (default `8` chunks per Chrome session) and `--cdp-timeout <ms>` in `W6-M1`, releasing Chrome slots (`47911–47913`) cleanly between batches. |
| **Desktop App Packaging Bloat on Windows** | Electron (`~150 MB+`) and Node SEA (`~90 MB` `node.exe`) violate R5 Gate `G2` and complicate dynamic scene ESM + `assets/katex/` loading. | Compile `< 200 KB` native C# launcher (`dist/fremion-studio.exe`) via built-in `csc.exe` (`W6-M2`), spawning `node bin/fremion.js studio --port 0 --desktop-token` + isolated Edge/Chrome `--app=` window with deterministic teardown. |
| **Missing Host Fonts & Broken `Georgia` Diacritics** | `Inter`, `Be Vietnam Pro`, `JetBrains Mono`, `STIX Two Math` absent in `C:\Windows\Fonts`; `Georgia` misses 92 Vietnamese chars. | Remove `Georgia` in `M2`; bundle `@fontsource/be-vietnam-pro`, `@fontsource/inter`, `@fontsource/jetbrains-mono`, and `katex` locally under `assets/`; gate capture with `RenderGate` + `document.fonts.ready`. |
| **KaTeX `<foreignObject>` Canvas Tainting** | `<svg><foreignObject>` taints `<canvas>` or drops `@font-face` WOFF2s. | Dual-Layer Stage (`#fm-stage` + `#fm-math-layer`) captured via CDP `Page.captureScreenshot({ format: 'png' })`. |
| **Test Runner Glob Exclusion** | Prototype `package.json:16` (`node --test ./test/*.test.js`) skips `test/e2e/*.test.js`. | Expand test scripts in `M2`/`M7` (`node --test "./test/**/*.test.js"` or explicit `test:e2e`). |

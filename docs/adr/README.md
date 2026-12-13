# Fremion Architecture Decision Records (ADRs) — Wave 2 → Wave 7

**Status:** Authoritative Design Specifications (Milestone M1)  
**Parent Research:** [`../RESEARCH_COMPARISON.md`](../RESEARCH_COMPARISON.md)  
**Roadmap & Entry Gates:** [`../ROADMAP.md`](../ROADMAP.md)  
**Core Technical Specification:** [`../ARCHITECTURE.md`](../ARCHITECTURE.md)  
**Operating Laws:** [`../../AGENTS.md`](../../AGENTS.md)

---

## 1. ADR Index

| ADR | Title | Wave | Target File(s) | Status |
|---|---|---|---|---|
| [ADR-001](./001-molecule-2d.md) | `Molecule2D` — 2D Chemistry, Orbitals, Electron Arrows & Stoichiometry | Wave 2 | `src/primitives/molecule-2d.js` | Accepted |
| [ADR-002](./002-vector-field-2d.md) | `VectorField2D` — Deterministic RK4 Streamlines, Arrows & Scalar Backdrops | Wave 2 | `src/primitives/vector-field-2d.js` | Accepted |
| [ADR-003](./003-wave-optics.md) | `WaveOptics` — Analytical Fraunhofer Interference/Diffraction & Phasor Clocks | Wave 2 | `src/primitives/wave-optics.js` | Accepted |
| [ADR-004](./004-iso3d-conics-torque.md) | Expanded `Iso3D` — 2.5D Parametric Double-Cone Conics & Torque/Angular Momentum | Wave 2 | `src/primitives/iso3d.js` | Accepted |
| [ADR-005](./005-director-self-repair-loop.md) | Autonomous AI Director Self-Repair Loop | Wave 2 | `src/director/director-pipeline.js` | Accepted |
| [ADR-006](./006-data-series.md) | `DataSeries` — Monochrome Financial OHLC/Candlesticks, Yield, Equilibrium & Compounding | Wave 3 | `src/primitives/data-series.js` | Accepted |
| [ADR-007](./007-geo-map-2d-archival-assets.md) | `GeoMap2D` + `ArchivalMedia` + Offline `assets/` Cartography & Documentary Plates | Wave 3 | `src/primitives/geo-map-2d.js`, `src/primitives/archival-media.js`, `assets/maps/`, `assets/archival/` | Accepted |
| [ADR-008](./008-system-architecture.md) | `SystemArchitecture` — Packet Pulses, FSM Diagrams, Memory/Turing Tapes & Big-O | Wave 3 | `src/primitives/system-architecture.js` | Accepted |
| [ADR-009](./009-stick-character-rig.md) | `StickCharacterRig` — Minimal 2D FK/IK Joint Rig & Prop Interaction | Wave 3 | `src/primitives/stick-character-rig.js` | Accepted |
| [ADR-010](./010-hyper-render-engine.md) | Hyper-Render Engine — Dual-Format Capture, Pipelined Muxing, Dedup & Chunked Render | Wave 4 (M1) | `src/render/cdp-client.js`, `src/render/ffmpeg-muxer.js`, `src/render/headless-renderer.js`, `bin/fremion.js` | Accepted |
| [ADR-011](./011-cinema-optics-ink-morph.md) | Cinema Optics, Variable-Width Ink, Code Diff & Morph Core | Wave 4 (M2) | `src/primitives/{ink-stroke,transform-matching-math,code-block,contour-morph,cinema-optics}.js`, `src/core/{node,timeline,composition}.js` | Accepted |
| [ADR-012](./012-broadcast-audio-spatial-soundscape.md) | Broadcast Audio, 24+ Procedural Foley, Auto-Spatial Panning, Convolution Reverb & ITU-R BS.1770-4 Mastering | Wave 4 (M3) | `src/audio/{foley,spatial,reverb,loudness,wav-encoder,offline-mixer,webaudio-player}.js`, `src/core/timeline.js`, `src/render/headless-renderer.js`, `bin/fremion.js` | Accepted |
| [ADR-013](./013-generator-dsl-studio-v2.md) | Voice-Locked Generator Choreography DSL & Browser Studio v2 | Wave 4 (M4) | `src/core/choreography.js`, `src/core/{timeline,easing}.js`, `src/qa/visual-auditor.js`, `src/studio/{server,ui/*}.js`, `src/index.js` | Accepted |
| [ADR-014](./014-director-v2-cinema-showcase.md) | AI Director v2 Continuous 2D Spatial World, Visual Momentum & 60s Cinema Showcase | Wave 4 (M5) | `src/director/spatial-world.js`, `src/director/director-pipeline.js`, `src/bridge/excalidraw-codec.js`, `src/qa/visual-auditor.js`, `scenes/wave4-cinema-showcase/*`, `src/index.js` | Accepted |
| [ADR-015](./015-cinema-polish-layout-metadata.md) | Cinema Polish, Declarative Layout & Dynamic Metadata (`W5-M1`) | Wave 5 (M1) | `src/render/{ffmpeg-muxer,headless-renderer}.js`, `src/audio/sample-bank.js`, `src/core/{node,stage,timeline,composition,layout}.js`, `src/primitives/{cinema-optics,transform-matching-math,code-block,numeric-readout,space-warp,axes}.js`, `src/director/spatial-world.js`, `src/qa/visual-auditor.js`, `src/studio/server.js`, `bin/fremion.js`, `scenes/wave4-cinema-showcase/*`, `src/index.js` | Accepted |
| [ADR-016](./016-prebaked-simulation-engine.md) | Pre-Baked Simulation Engine & Hyper-Render v2 (`W5-M2`) | Wave 5 (M2) | `src/sim/{sim-trace,physics-world-2d,agent-sim-2d,algo-trace,neural-net-viz}.js`, `src/primitives/live-histogram.js`, `src/render/{cdp-client,headless-renderer}.js`, `bin/fremion.js`, `src/qa/visual-auditor.js`, `src/index.js` | Accepted |
| [ADR-017](./017-kinetic-acting-visual-craft.md) | Kinetic Acting & Domain Primitive Craft Elevations (`W5-M3`) | Wave 5 (M3) | `src/primitives/{stick-character-rig,spring-ribbon,motion-fx,vector-field-2d,molecule-2d,iso3d,multi-plane-media}.js`, `src/qa/visual-auditor.js`, `src/render/headless-renderer.js`, `src/index.js` | Accepted |
| [ADR-018](./018-editorial-media-soundscapes.md) | Editorial Media Pack, Offline Asset Registry, Cartography & Procedural Soundscapes (`W5-M4`) | Wave 5 (M4) | `src/core/{asset-registry,composition,palette,timeline}.js`, `src/assets/manifest-verifier.js`, `src/primitives/{editorial-kit,subtitle-track,geo-map-2d,text-node}.js`, `src/audio/{ambient-score,offline-mixer,webaudio-player,voiceover-adapter}.js`, `src/director/{director-pipeline,spatial-world}.js`, `src/bridge/excalidraw-codec.js`, `src/qa/visual-auditor.js`, `src/render/headless-renderer.js`, `src/studio/server.js`, `src/index.js`, `assets/` | Accepted |
| [ADR-019](./019-automated-qa-studio-v3.md) | Full-Stack Automated QA Suite v2 & Browser Studio v3 (`W5-M5`) | Wave 5 (M5) | `src/qa/{audio-auditor,sim-auditor,asset-auditor,visual-auditor}.js`, `src/audio/webaudio-player.js`, `src/studio/server.js`, `src/studio/ui/{index.html,studio.js,studio.css,stage-gizmo.js,dope-sheet.js,spatial-minimap.js}`, `bin/fremion.js`, `src/render/headless-renderer.js`, `src/index.js` | Accepted |
| [ADR-020](./020-wave5-flagship-living-explainer.md) | Wave 5 90-Second Flagship Living Explainer (`W5-M6`) | Wave 5 (M6) | `scenes/wave5-living-explainer/{scene.js,director-brief.json,captions.vtt,scene.timings.json,scene.layout.json}`, `test/w5m6.living-explainer.test.js`, `test/e2e/tier4/s13-wave5-living-explainer.e2e.mjs` | Accepted |
| [ADR-021](./021-resilient-render-audio-peak.md) | Resilient Chunked Rendering & `OfflineMixer` True-Peak Safety (`W6-M1`) | Wave 6 (M1) | `src/render/{cdp-client,headless-renderer}.js`, `src/audio/offline-mixer.js`, `bin/fremion.js`, `test/w6m1.render-resilience.test.js` | Accepted |
| [ADR-022](./022-desktop-studio-exe.md) | Lightweight Windows Desktop Studio `.exe` & `--desktop` Mode (`W6-M2`) | Wave 6 (M2) | `desktop/FremionStudioLauncher.cs`, `scripts/build-studio-exe.mjs`, `src/studio/{desktop-launcher,server}.js`, `src/studio/ui/{index.html,studio.js}`, `bin/fremion.js`, `test/w6m2.desktop-studio.test.js` | Accepted |
| [ADR-023](./023-high-fps-character-kinematics.md) | High-FPS (`12–60fps`) Character Kinematics, Splines, Foot-Lock IK & Expressive Face Grammar (`W6-M3`) | Wave 6 (M3) | `src/core/{easing,timeline}.js`, `src/primitives/{stick-kinematics,stick-character-rig,motion-fx}.js`, `src/qa/visual-auditor.js`, `src/index.js`, `test/w6m3.character-kinematics.test.js` | Accepted |
| [ADR-024](./024-alan-becker-pose-action-library.md) | Offline Alan Becker Pose (`32`) & Action (`18`) Asset Library (`W6-M4`) | Wave 6 (M4) | `assets/{poses,actions,manifest.json}`, `src/core/asset-registry.js`, `src/assets/manifest-verifier.js`, `src/qa/asset-auditor.js`, `src/primitives/stick-action-library.js`, `src/index.js`, `test/w6m4.pose-action-library.test.js` | Accepted |
| [ADR-025](./025-studio-v4-character-showcase.md) | Browser Studio v4 Character Director UI & 60fps Flagship Showcase (`W6-M5`) | Wave 6 (M5) | `src/studio/server.js`, `src/studio/ui/{index.html,studio.css,studio.js,character-panel.js,stage-gizmo.js,dope-sheet.js}`, `scenes/wave6-character-showcase/{director-brief.json,scene.js}`, `test/w6m5.studio-v4.test.js`, `test/e2e/tier4/s15-wave6-character.e2e.mjs` | Accepted |
| [ADR-026](./026-ci-cross-platform-hardening.md) | Cross-Platform CI, `.gitattributes` & Browser Launcher Hardening (`W7-M1`) | Wave 7 (M1) | `.gitattributes`, `.github/workflows/ci.yml`, `src/render/cdp-client.js`, `src/qa/visual-auditor.js`, `src/studio/desktop-launcher.js`, `test/e2e/lib/{cdp-browser,toolchain}.mjs`, `README.md`, `test/w7m1.ci-hygiene.test.js` | Accepted |

---

## 2. Shared Constitutional & Cross-Cutting Conventions

Every ADR in this directory conforms to the Wave 1 baseline verified across `src/core/`, `src/primitives/`, `src/audio/`, `src/qa/`, `src/bridge/`, `src/studio/`, and `src/render/`:

1. **Integer-Frame & State Snapshot Invariant (Law 1 / G3):**
   - Visual evaluation derives purely from integer `frame` (`t = frame / fps`, canonical `fps = 60`, `1920x1080`) or reactive `Signal`/`Computed` nodes evaluated on `frame`.
   - `Timeline.bake()` invokes `Node.captureInitialState()` (`src/core/node.js:200-229`), which deep-clones non-`_`-prefixed plain objects, arrays, and typed arrays while skipping `_`-prefixed internal properties, `parent`, `children`, `meta`, DOM handles, and functions. Every new primitive stores animatable parameters on public fields and stores derived caches (path segments, RK4 streamlines, offscreen heatmaps, projection buffers) strictly on `_`-prefixed fields invalidated cleanly on parameter changes.
   - Zero `Math.random()`, `Date.now()`, wall-clock timers, `dt` accumulators, or module-global `_nextId` counters; all stochastic behavior uses `createPrng(seed)` / `deriveSeed()` (`Mulberry32`).
2. **Loud Failures & Zero Hollow Shells (Law 2):**
   - Every invalid constructor option, unknown mode/preset, degenerate geometry specification, or unknown easing string (`resolveEasing` in `src/core/easing.js:382-386`) throws `TypeError`, `RangeError`, or `Error` explicitly. Missing offline assets fail loudly via `RenderGate.cancelRender(err)`.
3. **Obsidian Editorial Visual Grammar & `VisualAuditor` Parity (Law 3 / G4):**
   - Canvas base `#060608` (`PALETTE.bg`), monochrome foreground hierarchy (`#FFFFFF`, `#F5F5F7`, `#A1A1AA`, `#52525B`, `#27272A`), `<= 2` chromatic accents per shot (`#EAB308`, `#60A5FA`, `#F87171`, `#14B8A6`), and `>= 60%` unobstructed negative space.
   - `VisualAuditor.auditSceneGeometry` (`src/qa/visual-auditor.js:599`) filters active foreground nodes by `effectiveVisible && effectiveOpacity > 0.15`. Dimmed context in layouts and AI Director self-repairs MUST use `opacity <= 0.15` (canonically `0.12`) or `0` to be excluded from foreground overlap/negative-space area calculations.
   - Custom accent color properties on Wave 2/3 primitives MUST be registered in `collectNodeChromaticColors()` (`src/qa/visual-auditor.js:368-444`), new primary diagram/plot/text nodes added to `SAFE_MARGIN_ERROR_TYPES` / `CANVAS_TEXT_TYPES`, and `buildSceneObjectWrapperSource` updated with imports.
4. **Vietnamese NFC, Zero `Georgia`, KaTeX `#fm-math-layer` & Motion-Coupled Audio (Laws 4–5 / G5):**
   - All user-facing strings pass `.normalize('NFC')`, fonts resolve via `TYPOGRAPHY` / `resolveFontFamily()` (zero `Georgia`), KaTeX equations render exclusively in `#fm-math-layer` via `MathExpr`, and significant motion binds deterministic `FOLEY_PRESETS` cues (`'whoosh'`, `'impact'`, `'subDrop'`, `'tick'`, `'click'`, `'pen'`, `'chime'`) on `Timeline` / `AudioEventGraph`. Spoken narration stays strictly on `VoiceoverAdapter` (R4).
5. **Browser-Safe Barrel & Asset Serving Parity (Law 6 / G1, G2, G6):**
   - All primitives under `src/primitives/` remain 100% browser-safe ESM (zero static `node:*`, `src/render/*`, or `src/studio/*` imports), re-exported collision-free from `src/index.js`.
   - `test/index.barrel.test.js` updates its module completeness count from `29` (Wave 1) to `32` (Wave 2: `+3` new primitive files) and `36` (Wave 3: `+4` new primitive files), preserving 100% browser-safe static graph checks.
   - `src/studio/server.js`, `src/render/headless-renderer.js`, and `src/qa/visual-auditor.js` add `.geojson` MIME type and `DATA_EXTS` (`'.json'`, `'.geojson'`) rewriting/serving for zero-network offline `assets/maps/` and `assets/archival/` delivery.

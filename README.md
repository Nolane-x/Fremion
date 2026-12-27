# Fremion

**A deterministic, code-first 2D educational & explainer video engine in Pure JavaScript** — uniting **3Blue1Brown/Manim** mathematical mastery (reactivity, polar linear algebra, pole-safe complex planes, pure Canvas2D 3D surfaces/attractors/polyhedra, Fourier/Taylor/Dijkstra/Bayes & planar-arrangement 2D booleans), integer-frame reproducibility (**Remotion**), kinetic physical weight (`12–60fps` **Alan Becker** 2D+3D unified character kinematics, Rive-inspired state machines, procedural locomotion, physical interaction, choreography & retargeting), pure-JS VFX compositing/rotoscoping/planar tracking & acyclic procedural simulation graphs (`FluidSim2D`, `ClothMesh2D`, `SoftBody2D`, `VoronoiFracture2D`), cinema-grade offline cartography (**Natural Earth** world & **Vietnam Sovereignty Atlas** with **Quần đảo Hoàng Sa** & **Quần đảo Trường Sa**), and obsidian editorial restraint with motion-coupled broadcast audio (**Median-Lab**), complete with **Fremion Studio v1.13.0 (Wave 13 — Alan Becker 2D+3D & VFX Graph + Wave 12.5 12-System Creative Suite)** (bilingual `VI`/`EN`, **8-mode production switcher** `Home | Sequence | Board | Stage | Character | Camera | Preview | Render` with responsive `More ▾` ARIA menu at `<= 1180px`, `Alt+1..8`, Left Utility Rail quick-access hub incl. **VFX/Graph** panel, **Obsidian Editorial Ledger Project Home**, direct non-blocking workspaces for **Sequence**, **Character** w/ degree (`°`) joint controls & **`Wave 13 (v2)`** tab, **Camera** & **Render** FIFO Queue & Split-Wipe Compare, Infinite Storyboard Canvas, Direct Timeline/Content Authoring, Object & Layer Workspace, Asset Manager v2, Workspace Customization with 6 built-in presets, Composition Guides, Reusable Components, Design System Manager, `Ctrl+K` Command Palette, **Human + AI Co-Creation** via zero-dependency **MCP server `fremion mcp`**, **`46` tools & `10` resources** incl. `fremion://compositor`, `fremion://graph`, `fremion://projects`, `fremion://character-motion` & `fremion://board`), a **Cross-Platform Desktop Installer** (`fremion studio install` for Windows `< 200 KB` `.exe`, macOS `.app`, Linux XDG) + **Offline Web PWA**, bidirectional **Excalidraw v2** storyboards, an autonomous **AI Director v5**, and a **4-Auditor Automated QA Suite**.

> Zero Python · Zero Manim/TeXLive · Zero WebGL/Three.js · Zero 300 MB Chromium / Electron downloads · Zero React/Webpack build bloat · **`101` browser-safe ESM modules** (expanded from `66` in Wave 6, `68` in Wave 7, `80` in Wave 8, and `88` in Wave 12.5) · `252` SHA-256 verified offline assets (expanded from `249` in Wave 6) · 6/6 Multi-OS CI · Resilient 1080p60 MP4 export via local Chrome/Edge CDP + FFmpeg.

---

## Visual Showcase (Real 1080p60 Rendered Output)

### Wave 1 — Math & Physics (`scenes/wave1-physics-math/`)
Generated directly from [scenes/wave1-physics-math/scene.js](scenes/wave1-physics-math/scene.js) (`1920×1080 @ 60fps`, `14.0s` / `840` frames, `fremion render`, `minContrast = 6.599`, `minNegativeSpace = 84.24%`, `maxOverlapPx = 0`):

| Chapter 1 — Paradox Hook (`0:01`) | Chapter 2 — 3D Volume Proof (`0:05`) |
| :---: | :---: |
| ![Hook Frame](docs/assets/01-hook.png) | ![Geometry Frame](docs/assets/02-geometry.png) |
| **Chapter 2 — Per-Token KaTeX Proof (`0:09`)** | **Chapter 3 — Tangent Slope QED (`0:13`)** |
| ![Proof Frame](docs/assets/03-proof.png) | ![Outro Frame](docs/assets/04-outro.png) |

### Wave 2 STEM & Wave 3 Multi-Domain (`scenes/wave2-stem/`, `scenes/wave3-multidomain/`)
Generated directly from [scenes/wave2-stem/scene.js](scenes/wave2-stem/scene.js) (`minContrast = 6.515`, `minNegativeSpace = 78.89%`, `maxOverlapPx = 0`) and [scenes/wave3-multidomain/scene.js](scenes/wave3-multidomain/scene.js) (`minContrast = 4.594`, `minNegativeSpace = 81.94%`, `maxOverlapPx = 0`):

| Wave 2 — SN2 Reaction & Energy Barrier | Wave 2 — 3D Conic & Torque Vectors |
| :---: | :---: |
| ![SN2 Molecule & Energy](docs/assets/wave2-stem-molecule.png) | ![Double-Cone Conic & Torque](docs/assets/wave2-stem-conics.png) |
| **Wave 3 — Offline Silk Road Map & Archival Portrait** | **Wave 3 — Pure 2D Stick Character Rig** |
| ![GeoMap2D & ArchivalMedia](docs/assets/wave3-hist-geomap.png) | ![StickCharacterRig & Math](docs/assets/wave3-story-rig.png) |

### Wave 4 → Wave 13 Flagship Showcases & Capabilities
- **Wave 4 — Hyper-Cinema & AI Director v2 ([scenes/wave4-cinema-showcase/](scenes/wave4-cinema-showcase/scene.js)):** `60s` (`3,600` frames @ `1080p60`) continuous 2D `SpatialWorld` canvas combining `TransformMatchingMath`, variable-width `InkStroke`, `ZoomedLens`, `VectorField2D`, Flubber `MorphShape`, Patience Diff `CodeBlock`, `TransitionSeries`, voice-locked generator choreography (`timeline.choreograph`), and ITU-R BS.1770-4 `-14 LUFS` spatial audio + convolution reverb.
- **Wave 5 — 90-Second Living Explainer ([scenes/wave5-living-explainer/](scenes/wave5-living-explainer/scene.js)):** `90s` (`5,400` frames @ `1080p60`) pre-baked simulation showcase (`PhysicsWorld2D`, `AgentSim2D`, `AlgoTrace`, `NeuralNetViz`, `LiveHistogram`), offline SHA-256 `AssetRegistry`, `GeoMap2D.fitBounds()`, `EditorialKit`, `SubtitleTrack`, and `AmbientScore`, verified by all 4 automated QA auditors (`VisualAuditor`, `AudioAuditor`, `SimAuditor`, `AssetAuditor`).
- **Wave 6 — 60fps Alan Becker Character Showcase ([scenes/wave6-character-showcase/](scenes/wave6-character-showcase/scene.js)):** `30s` (`1,800` frames @ `1080p60`) 4-act kinetic showcase contrasting `12fps` vs `60fps` `characterFps` cadences, anti-skate `footLock` 2-bone IK interacting with `#fm-math-layer` KaTeX equations, `PhysicsWorld2D` + `VectorField2D` choreography, `32` offline poses & `18` Alan Becker action clips, and resilient chunked rendering (`--chunks --recycle-every 8 --cdp-timeout 45000`).
- **Wave 7 — Bilingual Documentary World & Vietnam Sovereignty Atlas ([scenes/wave7-vietnam-world-atlas/](scenes/wave7-vietnam-world-atlas/scene.js)):** `45s` (`2,700` frames @ `1080p60`) 4-act flagship cartography showcase combining a 3D rotating `orthographic` Earth globe (`world-countries-50m.topojson`) with circular `Node.clipShape` aperture reveals (Canvas2D + `#fm-math-layer` CSS `clip-path`), Asia-Pacific `naturalEarth` SLERP maritime trade routes with a 60fps Alan Becker stick narrator (`footLock`), high-detail **`vietnam-sovereignty-hd.topojson`** (`1:10m` S-curve mainland, 8-region choropleth, collision-free Pole-of-Inaccessibility labels, rivers, cities, Phú Quốc & Côn Đảo) with dedicated zoomed **`createVietnamSovereigntyInsets()`** panels for **Quần đảo Hoàng Sa** (`15` named islands/reefs) & **Quần đảo Trường Sa** (`21` named islands/atolls) and `flyTo()` glides, inline rich-text Vietnamese spans (`TextNode` `richText: true`), and `-14.0 LUFS / <= -1.0 dBTP` broadcast mastering.
- **Wave 8 — 3Blue1Brown-Caliber Manim Masterpiece ([scenes/wave8-manim-masterpiece/](scenes/wave8-manim-masterpiece/scene.js), [`output.mp4`](scenes/wave8-manim-masterpiece/output.mp4)):** `55s` (`3,300` frames @ `1080p60`) 5-act bilingual Vietnamese/Math showcase uniting `ValueTracker` (`det_t`, `theta_z`) + `AlwaysRedraw`, `LinearTransformGrid` v2 (polar decomposition, eigenvectors, determinant area), `TransformMatchingMath` v2 & `MathExpr` v2 (`substringsToIsolate`, `write`, `indicatePart`, `circumscribePart`), `MatrixNode` dot-product & Gauss–Jordan RREF, `ComplexPlane` conformal maps (`w = z²`, pole-safe `w = 1/z`) & Euler's Identity, dual pure-Canvas2D `Viewport3D` (`saddle` + gliding `TangentPlane3D` + `pinNodeTo3D` KaTeX, RK4 `lorenzAttractor` + orbiting/exploding `truncatedIcosahedron` $V - E + F = 2$), `FourierEpicycles`, `TaylorApproximation` + `SecantSlopeGroup`, `DiGraph` Dijkstra live-synced to `MatrixNode`, 3Blue1Brown `SampleSpace` Bayes + `UnitInterval`, Euclidean circumcircle + planar-arrangement 2D booleans/`Cutout(2 holes)`, and `-14.0 LUFS / <= -1.0 dBTP` broadcast mastering (`0` `AudioAuditor` warnings, `0` errors across all `3,300` frames).
- **Wave 9 — Full Manim CE v0.22.1 Parity, Extensibility & Tutorials ([scenes/examples/manim/](scenes/examples/manim/)):** Delivers general Mobject tree operations & gradients (`W9-M1`), first-class `Animation` hierarchy + `node.animate` + `Scene` lifecycle + `--section`/`--start-frame`/`--end-frame` partial rendering (`W9-M2`), `MovingCamera`/`MultiCamera` + `Camera3D` parity (`W9-M3`), pure-Canvas2D indexed `Mesh3D` (Loop/Catmull-Clark subdivision, `extrude2D`, `revolve2D`, shaders/textures) & pure-JS `SvgMobject` (`W9-M4`), analytical probability distributions + `DistributionPlot`/`BoxPlot`/`ViolinPlot` + `Axes.getArea`/`getRiemannRectangles` + reactive `GeometryKit` + KaTeX `MathTable` (`W9-M5`), and extensible `PluginRegistry` + Manim CE ergonomics layer (`Circle`, `Square`, `VGroup`, `MathTex`, `MarkupText`, `BulletedList`, `Title`, `Paragraph`, `rateFuncs`) + 6 QA-audited tutorial scenes + pure-JS Visual Regression Harness (`W9-M6`). See [Manim CE v0.22.1 Parity Matrix](docs/MANIM_PARITY_MATRIX.md) (120/120 verified) & [Migration Guide](docs/MANIM_MIGRATION_GUIDE.md).
- **Wave 10 — Human + AI Co-Creation, Studio UI v7, MCP Server, Cross-Platform Installer & Web PWA ([docs/STUDIO_GUIDE.md](docs/STUDIO_GUIDE.md)):** Delivers atomic `CollabStore` + local session auto-discovery + pure-Node stdio **MCP server** (`fremion mcp`, 18 tools & 5 resources in v1.10, expanded to 22 tools & 6 resources in v1.11, `W10-M1`), **Studio UI v7** 5-zone Obsidian NLE workspace with bilingual `VI`/`EN` and `Ctrl+K` Command Palette (`W10-M2`), interactive **AI Co-Op** (live presence, Canvas & Timeline Review Pins `P`, Before → After diff preview/approve/reject/undo, thread & Copy MCP Config, `W10-M3`), **Project Hub**, hierarchical **Scene Outliner**, searchable **Asset/Foley/Pose Browser**, and **Unified Export Center** (`W10-M4`), **Official Cross-Platform Studio Installer** (`fremion studio install|status|uninstall` for Windows `< 200 KB` `fremion-studio.exe`, macOS `.app`, Linux XDG), **Offline Web PWA** (`manifest.webmanifest` + deterministic icons), and reproducible release packager (`npm run package:studio-release`, `W10-M5`), verified end-to-end by Tier 4 opaque-box E2E `S19` (`W10-M6`, `ADR-048`).
- **Wave 11 (`v1.11.0`) — Infinite Storyboard Canvas (`board.excalidraw`), Direct Timeline CRUD, Direct Stage Authoring & Render Parity ([docs/STUDIO_GUIDE.md](docs/STUDIO_GUIDE.md)):** Adds Excalidraw v2 `BoardStore` + shared pure-Canvas2D `board-renderer.js` + `9` `/api/board/*` routes (incl. Headless Chrome `GET /api/board/capture.png`) + MCP `fremion://board` (`6` resources) & `studio_board_{get,draw,capture_png,compile}` (`22` tools, `W11-M1`), full-bleed `Board` ↔ `Stage` Infinite Storyboard Canvas UI with 10-tool Obsidian rail, Vietnamese IME text editing, AI draft approval pill & strictly 1-way `Compile -> Scene` modal (`W11-M2`), browser-safe `<scene>.content.json` sidecar + `beat`/`chapter`/`marker` CRUD + Studio ↔ Headless Chrome/FFmpeg render parity keeping `scene.js` byte-identical (`W11-M3`), direct `TimelineEditor` CRUD UI (`W11-M4`), and `ContentEditor` (`+ Node` 9-kind modal w/ live safe KaTeX preview, Inspector tier badges incl. `imperative-guarded` amber banner + 1-click AI Co-Op jump, 28-preset Foley SFX cue editor & non-destructive Hide/Restore, `W11-M5`), verified end-to-end by Tier 4 opaque-box E2E `S20` (`W11-M6`, `ADR-054`).
- **Wave 12 (`v1.12.0`) — Complete 12-System Creative Suite, MCP `8/34`, `< 200 KB` Desktop EXE & Wave 13 Seams ([docs/STUDIO_GUIDE.md](docs/STUDIO_GUIDE.md), [docs/WAVE13_VISION.md](docs/WAVE13_VISION.md)):** Unifies all **12 Creative Systems** via modular `src/studio/w12/`, browser-safe `src/studio/w12/sidecars/`, and `src/studio/ui/w12/` + `w12.css` with zero new runtime dependencies and `src/index.js` untouched (`88` modules): **(12)** Project Manager & **Obsidian Editorial Ledger** Home (`fremion.project/v1`, crash-recovery journal, checkpoints/diff/restore, integrity/relink, deterministic POSIX USTAR `.tar.gz`, MCP `fremion://projects` + 6 `studio_project_*`), **(7)** Sequence & Shot Manager (`fremion.sequence/v1`, render plan & continuity audit), **(11)** Preview & Playback Theater (A/B split-wipe, Loop I/O, quality/aspect/guides), **(1)** Object & Layer Workspace + **(8)** Visual Composition & Layout Tools (`fremion.workspace/v1`), **(2)** Asset Manager v2 (`/api/assets/v2`), **(9)** Reusable Components (`fremion.components/v1`), **(10)** Design System Manager (`fremion.design-system/v1`, `$token.*`, strict banned-font `400` guard), **(3)** Camera Director (`fremion.camera/v1` + Wave 13 `projection`/`framing.focalMm`/`camera3d.orbit` seams), **(4)** Character Motion Designer (`fremion.motion/v2` + Wave 13 `space`/`stateMachine`/`retargetSource`/`behaviorIntent`/`physicsBindings`/`jointConstraints` seams + MCP `fremion://character-motion` + 6 `studio_character_*` incl. `studio_character_capture_preview`), **(5)** Render Manager (`fremion.render-queue/v1` FIFO queue, 8 built-in presets, `Range` streaming & SHA-256 Compare), and **(6)** Workspace Customization (`fremion.workspace-layouts/v1`, 6 built-in presets, custom CRUD, dock float/reorder & `Ctrl+K` instant switch) — verified end-to-end by Tier 4 opaque-box E2E **`S21`** (`W12-M9`, `ADR-063`), with rebuilt `< 200 KB` `dist/fremion-studio.exe`.
- **Wave 12.5 (`v1.12.1`) — Studio UX Overhaul & Direct Workspaces ([ADR-064](docs/adr/064-wave12-5-studio-topbar-navigation-rail.md), [ADR-065](docs/adr/065-wave12-5-direct-workspaces-character-camera-sequence-render.md), [ADR-066](docs/adr/066-wave12-5-ux-overhaul-release-v1-12-1.md)):** Promotes all **8 canonical production-flow workspaces** into the topbar switcher (`Home | Sequence | Board | Stage | Character | Camera | Preview | Render`) with physical-relocation **`More ▾` responsive ARIA menu** at `<= 1180px`, conflict-free **`Alt+1..8`** shortcuts, a 4-icon **Left Utility Rail quick-access hub** (`Media`, `Templates`, `Style`, `Layout`), non-blocking **split/full workspaces** for `Character`, `Camera`, `Sequence`, and `Render` (live `Space`/`Ctrl+K`, auto-framing on desktop & `zoom = 1` on `<= 960px`), **10 bilingual joint labels** with primary **degree (`°`) inputs** round-tripping to `.motion.json` radians, human-friendly override status badges, empty-rig sample CTA, eager loading for project/selected Asset Manager thumbnails, `test/w12_5.studio-ux-overhaul.test.js` in CI, and rebuilt `< 200 KB` `dist/fremion-studio.exe` (`v1.12.1`).
- **Wave 13 (`v1.13.0`) — Alan Becker 2D+3D World, State Machines, Video-to-Motion, VFX Compositing & Procedural Graph ([scenes/wave13-alan-becker-vfx/](scenes/wave13-alan-becker-vfx/scene.js), [`output.mp4`](scenes/wave13-alan-becker-vfx/output.mp4), [docs/WAVE13_DEEP_RESEARCH.md](docs/WAVE13_DEEP_RESEARCH.md)):** Delivers **7 deterministic pillars** expanding `src/index.js` from `88` → **`101` browser-safe modules** (`ADR-067`–`ADR-076`): unified `CharacterRig3D` (`spaceBlend: 0 → 1`, `RIG_ARCHETYPES`, 3D hinge/ball/spine constraints, IK + FABRIK/CCD, Painter's-sort `collectDrawItems`), Rive-inspired `MotionStateMachine` (O(log K) pre-baked tape, zero-`eval` guard AST, 1D/2D blend trees, `STICK_BONE_GROUPS` layers, edge-triggered Foley), split browser/Node Video-to-Motion (`MotionRetargeter` + `video-motion-extractor.js`), `ProceduralLocomotion` (`φ(s) = s / strideLength`), `PropGripTimeline` & `PhysicsBindingSolver`, `CharacterBehavior`, `ChoreographyDirector` + spatial stereo Foley, pure-JS `CompositorPipeline` (zero `ctx.filter`, separable box-blur, Lift/Gamma/Gain, halation, `Stage._grainTiles`) + `PlanarTracker` (NCC pyramid, Hartley DLT, `fremion.camera/v1` export) + `compositor-sidecar.js`, strictly acyclic `ProceduralGraphEngine` (`./prng.js` only) + `FluidSim2D` (`transparentBg: true`, 30-frame `128 KB` checkpoints) + `ClothMesh2D` + `SoftBody2D` + `VoronoiFracture2D` + `ProceduralGraphNode` + `graph-sidecar.js`, Studio UI VFX/Graph panel & `Character` `Wave 13 (v2)` tab, MCP evolution **`8/34` → `10/46`** with HTTP `403` agent non-destructive guards, flagship `scenes/wave13-alan-becker-vfx/` (`20s`, `1,200` frames @ `1080p60`, `-14.0 LUFS`), Tier 4 E2E **`S22`**, and rebuilt `< 200 KB` `dist/fremion-studio.exe` (`v1.13.0`).

---

## Why Fremion?

General-purpose programmatic video tools often turn into lifeless PowerPoint slide decks when driven by AI, while mathematical renderers can feel stiff and lack motion-coupled sound. Fremion locks seven non-negotiable pillars across **`101` browser-safe ESM modules**:

1. **Wave 8 Manim Mastery & Pure Canvas2D 3D Math (Zero WebGL):** Reactive `ValueTracker`, deterministic `AlwaysRedraw`, global-priority updaters, `MathExpr` v2 (`substringsToIsolate`, `write`), `TransformMatchingMath` v2 (`indicatePart`, `circumscribePart`), `LinearTransformGrid` v2 (polar decomposition, eigenvectors, determinant area), pole-safe `ComplexPlane`, `MatrixNode` (dot-product & Gauss–Jordan RREF), pure Canvas2D `Camera3D`/`Viewport3D`/`ThreeDAxes`/`ParametricSurface3D`/`TangentPlane3D`/RK4 `ParametricCurve3D`/`Polyhedron3D`/`pinNodeTo3D`, `NumberLine`/`UnitInterval`, `GeometryKit` (snapped planar-arrangement 2D booleans & `Cutout`), `MathGraph`/`DiGraph` (Dijkstra + live adjacency matrix sync), `CalculusKit` (`FourierEpicycles`, `TaylorApproximation`, `SecantSlopeGroup`), and 3Blue1Brown `SampleSpace`.
2. **Integer-Frame & Pre-Baked Simulation Determinism:** Every frame (`t = frame / fps`, `60fps`), every pre-baked simulation (`SimTrace`, `PhysicsWorld2D`, `AgentSim2D`, `AlgoTrace`, `NeuralNetViz`), and every `48kHz` audio sample is a pure function of integer `frame`, `Mulberry32` PRNG seeds, `Signal`/`Computed` DAGs, and `RenderGate` async barriers. Seeking `0 → 1800 → 450 → 2850 → 450` produces byte-identical frames.
3. **Real Natural Earth Cartography & `GeoMap2D` v2 Cinema Maps:** Zero-dependency browser-safe TopoJSON v1 decoder (`geo-topo.js`) + 5 geodesic projections (`geo-projections.js`: `equirectangular`, `mercator`, `naturalEarth`, `equalEarth`, 3D rotating `orthographic` globe with horizon-limb clipping), curved graticules, `evenodd` polygon holes, bounded LRU `Path2D` caching, zoomed **Hoàng Sa & Trường Sa** editorial inset panels (`createVietnamSovereigntyInsets()`), choropleth `featureStyles`, collision-free Pole-of-Inaccessibility labels, scale bar/compass rose/graticule ticks, deterministic `flyTo()`/`rotateGlobe()`, and automated Vietnam Sovereignty QA inside `AssetAuditor`.
4. **Taint-Free Dual-Layer Stage, Inline Rich-Text, `Node.clipShape` & `252` Verified Offline Assets:** `<canvas id="fm-stage">` renders obsidian geometry while camera-synced `<div id="fm-math-layer">` renders locally bundled KaTeX + CSS `clip-path` + 5 Vietnamese-complete WOFF2 editorial font families (`Be Vietnam Pro`, `Inter`, `JetBrains Mono`, `Newsreader`, `Playpen Sans`, zero `Georgia`) backed by `assets/manifest.json` (`252` SHA-256 verified offline files: `88` fonts, `72` SVG icons, `23` KaTeX assets, `32` poses, `18` actions, `6` archival plates, `8` maps, `5` SFX).
5. **High-FPS (`12–60fps`) Character Kinematics & Alan Becker Library:** `StickCharacterRig` + `stick-kinematics.js` + `stick-action-library.js` support selectable `12 | 24 | 30 | 45 | 60` `characterFps` cadences, Cubic Hermite & Centripetal Catmull-Rom splines, anti-skate `footLock` world pinning via `solveTwoBoneIK`, volume-preserving squash/stretch, velocity-triggered `SwingSmear`, `7` Obsidian expressions, and `32` offline poses + `18` composable Alan Becker actions.
6. **Motion-Coupled 48kHz Broadcast Audio Parity:** A single `AudioEventGraph` drives both Node's Pure-JS `OfflineMixer` + `WavEncoder` (28 procedural `FOLEY_PRESETS`, `AmbientScore`, FFmpeg-decoded `SampleBank`, auto-spatial panning, convolution reverb, BGM sidechain ducking, and ITU-R BS.1770-4 `-14 LUFS` / `<= -1.0 dBTP` true-peak safety mastering) and Browser Studio's live `WebAudioPlayer`, alongside pluggable `VoiceoverAdapter`s.
7. **Studio v7 Creator Loop, Human-AI Co-Creation, AI Director v5, Cross-Platform Desktop & `< 200 KB` Windows `.exe`:** Author visually in **Browser Studio v7** (5-zone Obsidian NLE, `AI Co-Op` MCP presence/review pins/proposal diffs, `Project Hub`, Scene Outliner, Asset/Foley Browser, Unified Export Center, VI/EN `i18n`, `Ctrl+K` Command Palette, `#fm-tracker-panel` `ValueTracker` live sliders, `AlwaysRedraw` `REACTIVE` badges, `Viewport3D` `#fm-orbit-gizmo` + sidecar persistence, In-App Render + Cancel, Full 4-Auditor QA, bounded Undo/Redo `Ctrl+Z`/`Ctrl+Y`, Character Director UI, `StageGizmo` IK handles, `DopeSheet`, `SpatialMinimap`, Excalidraw v2 Wave 8 + `SimWorld` round-trip) or launch natively with `fremion studio install` / `fremion studio --desktop` / `dist/fremion-studio.exe` (`< 200 KB` native C# launcher, zero Electron bloat) and Web PWA. Generate full scenes automatically with **AI Director v5** (4 STEM Manim presets & 7 Manim shot archetypes) and validate via `fremion audit --full`.

---

## Architecture Overview

```mermaid
flowchart LR
    subgraph Authoring["Authoring & Interactive Direction"]
        BRIEF["AI Director v5<br/>Topic → STEM Manim Archetypes + Layout + SimWorld + GeoMap2D v2"]
        EXCAL["HITL Mode<br/>Bidirectional .excalidraw v2 + Wave 8 & SimWorld Round-Trip"]
        STUDIO["Browser Studio v7 & --desktop<br/>AI Co-Op MCP, Project Hub, ValueTrackers, Orbit Gizmo, <200KB .exe"]
    end
    subgraph Core["Fremion Deterministic Core (101 Browser-Safe Modules)"]
        TIMELINE["Timeline, Choreography, Reactivity & SimWorld<br/>Integer frame + ValueTracker/AlwaysRedraw + 12-60fps Kinematics"]
        STAGE["Dual-Layer Stage + Pure Canvas2D 3D + GeoMap2D v2<br/>#fm-stage Canvas2D + #fm-math-layer KaTeX + 252 SHA-256 Assets"]
        AUDIO["AudioEventGraph<br/>28 Foley + AmbientScore + Spatial/Reverb + -14 LUFS / -1 dBTP"]
    end
    subgraph Delivery["4-Auditor QA & Resilient Export"]
        QA["Automated QA Suite v2 (--full)<br/>Visual + Audio + Sim + Asset (incl. Vietnam Sovereignty QA)"]
        EXPORT["Resilient 1080p60 Export<br/>Chunked Chrome CDP (--recycle-every, --cdp-timeout) + FFmpeg"]
    end

    BRIEF --> EXCAL
    EXCAL --> TIMELINE
    STUDIO --> TIMELINE
    TIMELINE --> STAGE
    TIMELINE --> AUDIO
    STAGE --> QA
    AUDIO --> QA
    STAGE --> STUDIO
    AUDIO --> STUDIO
    QA --> EXPORT
    AUDIO --> EXPORT
```

---

## Requirements

- **Node.js `>= 22.0.0`** (CI-verified on Node `22` & `24`, Pure JS ESM)
- **Google Chrome**, **Chromium**, or **Microsoft Edge** (for Headless CDP rendering, Browser Studio, `--desktop` mode, and DOM `VisualAuditor`; auto-discovered across Linux, macOS, and Windows)
- **FFmpeg & ffprobe** on `PATH` (for H.264/AAC MP4 muxing, `.mp3`/`.wav` decoding, and media probing; auto-discovered including WinGet packages on Windows)
- **Windows Desktop `.exe` build (optional, Windows only):** Built-in .NET Framework `csc.exe` (`npm run build:studio-exe` produces `< 200 KB` `dist/fremion-studio.exe`)

```bash
git clone https://github.com/Nolane-x/Fremion.git
cd Fremion
npm install
```

---

## CLI & Quick Start

Fremion ships 7 CLI subcommands via `bin/fremion.js` (also mapped in `npm run ...`):

```bash
# 1. Interactive Browser Studio v7 (AI Co-Op, Project Hub, Outliner, Asset Browser, Export Center, VI/EN, Ctrl+K)
node bin/fremion.js studio scenes/wave8-manim-masterpiece/scene.js --port 4173

# 2. Install Desktop Studio cross-platform (Windows .exe/.lnk, macOS .app, Linux XDG) & check status
node bin/fremion.js studio install
node bin/fremion.js studio status

# 3. Launch isolated Desktop Studio app window
node bin/fremion.js studio scenes/wave8-manim-masterpiece/scene.js --desktop

# 4. Run zero-dependency Human+AI MCP server over stdio
node bin/fremion.js mcp

# 5. Build lightweight < 200 KB Windows Desktop Studio launcher (Windows only)
npm run build:studio-exe

# 6. Resilient 1920x1080 @ 60fps chunked MP4 render with worker recycling & CDP timeout control
node bin/fremion.js render scenes/wave8-manim-masterpiece/scene.js \
  --out scenes/wave8-manim-masterpiece/output.mp4 \
  --crf 22 --concurrency 1 --chunks --chunk-frames 180 --recycle-every 8 --cdp-timeout 45000

# 7. Full 4-auditor QA suite (VisualAuditor + AudioAuditor + SimAuditor + AssetAuditor)
node bin/fremion.js audit scenes/wave8-manim-masterpiece/scene.js --full
node bin/fremion.js audit scenes/wave8-manim-masterpiece/scene.js --full --mp4 scenes/wave8-manim-masterpiece/output.mp4

# 8. Bidirectional Excalidraw v2 storyboard conversion (with PhysicsWorld2D SimWorld & rich-text preservation)
node bin/fremion.js storyboard scenes/wave1-physics-math/scene.js --out scenes/wave1-physics-math/storyboard.excalidraw
node bin/fremion.js storyboard scenes/wave1-physics-math/storyboard.excalidraw --out generated-scene.js

# 9. Capture a deterministic keyframe PNG at integer frame N
node bin/fremion.js thumbnail scenes/wave7-vietnam-world-atlas/scene.js --frame 1920 --out thumb.png

# 10. Scaffold a new Fremion scene project
node bin/fremion.js new my-explainer-video
```

---

## Pluggable Voiceover Interface (`VoiceoverAdapter`)

Spoken narration enters strictly through `VoiceoverAdapter` (`src/audio/voiceover-adapter.js`), keeping your timeline and audio mixer decoupled from any TTS provider:

- **`MockSilentVoiceAdapter`** — deterministic calibrated silent WAV / in-memory PCM + word timings for rapid authoring & tests
- **`FileAudioVoiceAdapter`** — maps pre-recorded `.wav`/`.mp3` narration clips + optional timestamp JSON
- **`HttpTtsAdapter`** — connects to your own self-hosted or custom-trained AI TTS HTTP service
- **`CommandTtsAdapter`** — bridges any local CLI speech synthesizer cleanly via explicit argv arrays ([Voiceover Integration Guide](docs/VOICEOVER_INTEGRATION.md))

---

## Verification & 6/6 Multi-OS CI

GitHub Actions (`.github/workflows/ci.yml`) continuously verifies Fremion across **3 jobs (6/6 matrix runs)**:
- **`unit-matrix`** (`ubuntu-latest` Node 22 & 24, `windows-latest` Node 22, `macos-latest` Node 22): `node --check` syntax across `src/`, `bin/`, `scenes/`, `scripts/`, `test/`; constitutional determinism / zero-`Georgia` / browser-safe `src/index.js` / privacy checks; `252`-asset SHA-256 & Vietnamese WOFF2 cmap coverage checks; and all pure-Node unit suites (including Wave 9 `w9m1`–`w9m6`, Wave 10 `w10m1`/`w10m5`, Wave 11 `w11m1`/`w11m3`, Wave 12 `w12m2`–`w12m8`, and Wave 13 `w13m1`–`w13m10`).
- **`linux-integration`** (`ubuntu-latest` Node 22, `CI=true`): Chrome + FFmpeg integration suites covering cartography (`GeoMap2D` v2 & Natural Earth / Vietnam Sovereignty Atlas), resilient chunked rendering, 60fps character kinematics, pose/action library, Studio v3/v4/v5/v6/v7 (`w10m2`–`w10m4`), Wave 9 parity (`w9m2`–`w9m6`), Wave 11 (`w11m2`, `w11m4`, `w11m5`), Wave 12 (`w12m2`–`w12m8` UI/CDP suites), Wave 13 (`w13m2`, `w13m4`, `w13m6`, `w13m8` Chrome/FFmpeg integration suites), AI Director v4/v5, Excalidraw Wave 8 + `SimWorld` round-trip, the Wave 7 Flagship Atlas Showcase (`test/w7m5.flagship-atlas.test.js`), and the Wave 8 Flagship Manim Masterpiece (`test/w8m6.flagship-manim.test.js`).
- **`windows-desktop`** (`windows-latest` Node 22): builds `dist/fremion-studio.exe`, asserts `< 200 KB`, and executes `test/w6m2.desktop-studio.test.js`.

```bash
# Full local unit & integration suite
npm test

# Wave 8 Flagship Manim + CI Hygiene + Browser-Safe Barrel verification
node --test test/w8m6.flagship-manim.test.js test/w7m1.ci-hygiene.test.js test/index.barrel.test.js

# Opaque-box E2E harness self-tests
node test/e2e/harness.self.mjs

# Full 4-tier opaque-box E2E verification (including Tier 4 S16 Wave 7 Atlas, S17 Wave 8 Manim, S18 Wave 9 Parity, S19 Wave 10 Studio Co-Op, S20 Wave 11 Board/Authoring, S21 Wave 12 Creative Suite & S22 Wave 13 Alan Becker/VFX)
npm run test:e2e
```

---

## Documentation

- [North-Star Goal & Constitutional Laws](docs/NORTH_STAR.md)
- [Deep Research Comparison (Remotion, Manim, Median-Lab Clockwork, Alan Becker)](docs/RESEARCH_COMPARISON.md)
- [Technical Architecture Specification & Interface Contracts](docs/ARCHITECTURE.md)
- [Fremion Studio v1.13.0 (Wave 13 VFX/Graph + 12-System Creative Suite), Cross-Platform Installer & Human+AI MCP Guide (`VI`/`EN`)](docs/STUDIO_GUIDE.md)
- [Architecture Decision Records (`ADR-001` → `ADR-076`)](docs/adr/README.md)
- [Wave 13 Deep Research & Master Architecture Blueprint](docs/WAVE13_DEEP_RESEARCH.md)
- [Wave 12 Deep Research & 12-System Creative Suite Blueprint](docs/WAVE12_DEEP_RESEARCH.md)
- [Wave 13 Forward Vision (2D+3D Unified Acting, State Machines & VFX Graph)](docs/WAVE13_VISION.md)
- [Manim CE v0.22.1 Authoritative Parity Matrix (120/120 Verified)](docs/MANIM_PARITY_MATRIX.md)
- [Manim CE (Python) → Fremion (JS ESM) Migration Guide](docs/MANIM_MIGRATION_GUIDE.md)
- [Runnable Manim-Style Tutorials (`01`–`06`)](scenes/examples/manim/)
- [AI Director & Human-in-the-Loop Authoring Guide](docs/AI_DIRECTOR_GUIDE.md)
- [Multi-Phase Development Roadmap (Wave 1 → Wave 13)](docs/ROADMAP.md)
- [AI Agent Operating Manual](AGENTS.md) & [Contributing Guide](CONTRIBUTING.md)

## License

[MIT](LICENSE) © 2026 [Nolane-x](https://github.com/Nolane-x)

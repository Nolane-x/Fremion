# Fremion

**A deterministic, code-first 2D educational & explainer video engine in Pure JavaScript** — uniting mathematical precision (**Manim**), integer-frame reproducibility (**Remotion**), kinetic physical weight (`12–60fps` **Alan Becker** character kinematics & pose/action library), cinema-grade offline cartography (**Natural Earth** world & **Vietnam Sovereignty Atlas** with **Quần đảo Hoàng Sa** & **Quần đảo Trường Sa**), and obsidian editorial restraint with motion-coupled broadcast audio (**Median-Lab**), complete with an interactive **Browser Studio v5** Creator Loop, a `< 200 KB` **Windows Desktop Studio `.exe`** & cross-platform `--desktop` mode, bidirectional **Excalidraw v2** (`SimWorld` + rich-text) storyboards, an autonomous **AI Director v4**, and a **4-Auditor Automated QA Suite**.

> Zero Python · Zero Manim/TeXLive · Zero 300 MB Chromium / Electron downloads · Zero React/Webpack build bloat · `68` browser-safe ESM modules (expanded from `66` in Wave 6 with `geo-topo.js` & `geo-projections.js`) · `252` SHA-256 verified offline assets (expanded from `249` in Wave 6 with offline Natural Earth & Vietnam Sovereignty TopoJSON atlases) · 6/6 Multi-OS CI · Resilient 1080p60 MP4 export via local Chrome/Edge CDP + FFmpeg.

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

### Wave 4 → Wave 7 Flagship Showcases
- **Wave 4 — Hyper-Cinema & AI Director v2 ([scenes/wave4-cinema-showcase/](scenes/wave4-cinema-showcase/scene.js)):** `60s` (`3,600` frames @ `1080p60`) continuous 2D `SpatialWorld` canvas combining `TransformMatchingMath`, variable-width `InkStroke`, `ZoomedLens`, `VectorField2D`, Flubber `MorphShape`, Patience Diff `CodeBlock`, `TransitionSeries`, voice-locked generator choreography (`timeline.choreograph`), and ITU-R BS.1770-4 `-14 LUFS` spatial audio + convolution reverb.
- **Wave 5 — 90-Second Living Explainer ([scenes/wave5-living-explainer/](scenes/wave5-living-explainer/scene.js)):** `90s` (`5,400` frames @ `1080p60`) pre-baked simulation showcase (`PhysicsWorld2D`, `AgentSim2D`, `AlgoTrace`, `NeuralNetViz`, `LiveHistogram`), offline SHA-256 `AssetRegistry`, `GeoMap2D.fitBounds()`, `EditorialKit`, `SubtitleTrack`, and `AmbientScore`, verified by all 4 automated QA auditors (`VisualAuditor`, `AudioAuditor`, `SimAuditor`, `AssetAuditor`).
- **Wave 6 — 60fps Alan Becker Character Showcase ([scenes/wave6-character-showcase/](scenes/wave6-character-showcase/scene.js)):** `30s` (`1,800` frames @ `1080p60`) 4-act kinetic showcase contrasting `12fps` vs `60fps` `characterFps` cadences, anti-skate `footLock` 2-bone IK interacting with `#fm-math-layer` KaTeX equations, `PhysicsWorld2D` + `VectorField2D` choreography, `32` offline poses & `18` Alan Becker action clips, and resilient chunked rendering (`--chunks --recycle-every 8 --cdp-timeout 45000`).
- **Wave 7 — Bilingual Documentary World & Vietnam Sovereignty Atlas ([scenes/wave7-vietnam-world-atlas/](scenes/wave7-vietnam-world-atlas/scene.js)):** `45s` (`2,700` frames @ `1080p60`) 4-act flagship cartography showcase combining a 3D rotating `orthographic` Earth globe (`world-countries-50m.topojson`) with circular `Node.clipShape` aperture reveals (Canvas2D + `#fm-math-layer` CSS `clip-path`), Asia-Pacific `naturalEarth` SLERP maritime trade routes with a 60fps Alan Becker stick narrator (`footLock`), high-detail **`vietnam-sovereignty-hd.topojson`** (`1:10m` S-curve mainland, 8-region choropleth, collision-free Pole-of-Inaccessibility labels, rivers, cities, Phú Quốc & Côn Đảo) with dedicated zoomed **`createVietnamSovereigntyInsets()`** panels for **Quần đảo Hoàng Sa** (`15` named islands/reefs) & **Quần đảo Trường Sa** (`21` named islands/atolls) and `flyTo()` glides, inline rich-text Vietnamese spans (`TextNode` `richText: true`), and `-14.0 LUFS / <= -1.0 dBTP` broadcast mastering.

---

## Why Fremion?

General-purpose programmatic video tools often turn into lifeless PowerPoint slide decks when driven by AI, while mathematical renderers can feel stiff and lack motion-coupled sound. Fremion locks six non-negotiable pillars across **`68` browser-safe ESM modules**:

1. **Integer-Frame & Pre-Baked Simulation Determinism:** Every frame (`t = frame / fps`, `60fps`), every pre-baked simulation (`SimTrace`, `PhysicsWorld2D`, `AgentSim2D`, `AlgoTrace`, `NeuralNetViz`), and every `48kHz` audio sample is a pure function of integer `frame`, `Mulberry32` PRNG seeds, `Signal`/`Computed` DAGs, and `RenderGate` async barriers. Seeking `0 → 1500 → 300 → 2400 → 300` produces byte-identical frames.
2. **Real Natural Earth Cartography & `GeoMap2D` v2 Cinema Maps:** Zero-dependency browser-safe TopoJSON v1 decoder (`geo-topo.js`) + 5 geodesic projections (`geo-projections.js`: `equirectangular`, `mercator`, `naturalEarth`, `equalEarth`, 3D rotating `orthographic` globe with horizon-limb clipping), curved graticules, `evenodd` polygon holes, bounded LRU `Path2D` caching, zoomed **Hoàng Sa & Trường Sa** editorial inset panels (`createVietnamSovereigntyInsets()`), choropleth `featureStyles`, collision-free Pole-of-Inaccessibility labels, scale bar/compass rose/graticule ticks, deterministic `flyTo()`/`rotateGlobe()`, and automated Vietnam Sovereignty QA inside `AssetAuditor`.
3. **Taint-Free Dual-Layer Stage, Inline Rich-Text, `Node.clipShape` & `252` Verified Offline Assets:** `<canvas id="fm-stage">` renders obsidian geometry (`VectorPath`, `InkStroke`, `MorphShape`, `TextNode` inline rich-text spans `**bold**` / `*italic*` / `==amber==` / `~slate~` / `` `mono` ``, non-rectangular `Node.clipShape` `circle`/`roundedRect`/`polygon`, `Axes`/`NumberPlane`/`PolarPlane`, `Iso3D`, `Molecule2D`, `VectorField2D`, `WaveOptics`, `DataSeries`, `GeoMap2D`, `SystemArchitecture`, `CodeBlock`, `EditorialKit`, `SubtitleTrack`, `MultiPlaneMedia`, `SpringRibbon`, `Particles`) while camera-synced `<div id="fm-math-layer">` renders locally bundled KaTeX + CSS `clip-path` + 5 Vietnamese-complete WOFF2 editorial font families (`Be Vietnam Pro`, `Inter`, `JetBrains Mono`, `Newsreader`, `Playpen Sans`, zero `Georgia`) backed by `assets/manifest.json` (`252` SHA-256 verified offline files: `88` fonts, `72` SVG icons, `23` KaTeX assets, `32` poses, `18` actions, `6` archival plates, `8` maps, `5` SFX).
4. **High-FPS (`12–60fps`) Character Kinematics & Alan Becker Library:** `StickCharacterRig` + `stick-kinematics.js` + `stick-action-library.js` support selectable `12 | 24 | 30 | 45 | 60` `characterFps` cadences, Cubic Hermite & Centripetal Catmull-Rom splines, anti-skate `footLock` world pinning via `solveTwoBoneIK`, volume-preserving squash/stretch, velocity-triggered `SwingSmear`, `7` Obsidian expressions, and `32` offline poses + `18` composable Alan Becker actions.
5. **Motion-Coupled 48kHz Broadcast Audio Parity:** A single `AudioEventGraph` drives both Node's Pure-JS `OfflineMixer` + `WavEncoder` (28 procedural `FOLEY_PRESETS`, `AmbientScore`, FFmpeg-decoded `SampleBank`, auto-spatial panning, convolution reverb, BGM sidechain ducking, and ITU-R BS.1770-4 `-14 LUFS` / `<= -1.0 dBTP` true-peak safety mastering) and Browser Studio's live `WebAudioPlayer`, alongside pluggable `VoiceoverAdapter`s.
6. **Studio v5 Creator Loop, AI Director v4, `< 200 KB` Windows Desktop `.exe` & 4-Auditor Automated QA:** Author visually in **Browser Studio v5** (Scene Switcher `GET /api/scenes`, In-App Render + Cancel `POST /api/render`, Full 4-Auditor QA `POST /api/audit` + overlay, bounded Undo/Redo `Ctrl+Z`/`Ctrl+Y`, Character Director UI, `StageGizmo` IK handles, `DopeSheet`, `SpatialMinimap`, Safe Grid, Excalidraw v2 `SimWorld` round-trip) or launch natively with `fremion studio --desktop` / `dist/fremion-studio.exe` (`< 200 KB` native C# launcher, zero Electron bloat). Generate full scenes automatically with **AI Director v4** (`core/layout.js`, `SimWorld`, 60fps `StickActionLibrary`, `GeoMap2D` v2 Vietnam insets & global projections, `TextNode` rich-text) and validate via `fremion audit --full`.

---

## Architecture Overview

```mermaid
flowchart LR
    subgraph Authoring["Authoring & Interactive Direction"]
        BRIEF["AI Director v4<br/>Topic → Layout + SimWorld + GeoMap2D v2 + 60fps Rig"]
        EXCAL["HITL Mode<br/>Bidirectional .excalidraw v2 + SimWorld Round-Trip"]
        STUDIO["Browser Studio v5 & --desktop<br/>Scene Switcher, In-App Render, 4-Auditor QA, Undo/Redo, <200KB .exe"]
    end
    subgraph Core["Fremion Deterministic Core (68 Browser-Safe Modules)"]
        TIMELINE["Timeline, Choreography & SimWorld<br/>Integer frame + 12-60fps Kinematics + 32 Poses / 18 Actions"]
        STAGE["Dual-Layer Stage + GeoMap2D v2 + AssetRegistry<br/>#fm-stage Canvas2D + #fm-math-layer KaTeX + clipShape + 252 SHA-256 Assets"]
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

Fremion ships 6 CLI subcommands via `bin/fremion.js` (also mapped in `npm run ...`):

```bash
# 1. Interactive Browser Studio v5 (Scene Switcher, In-App Render, 4-Auditor QA, Undo/Redo, Character Director)
node bin/fremion.js studio scenes/wave7-vietnam-world-atlas/scene.js --port 4173

# 2. Launch isolated Desktop Studio app window (cross-platform Edge/Chrome --app= mode)
node bin/fremion.js studio scenes/wave7-vietnam-world-atlas/scene.js --desktop

# 3. Build lightweight < 200 KB Windows Desktop Studio launcher (Windows only)
npm run build:studio-exe

# 4. Resilient 1920x1080 @ 60fps chunked MP4 render with worker recycling & CDP timeout control
node bin/fremion.js render scenes/wave7-vietnam-world-atlas/scene.js \
  --out scenes/wave7-vietnam-world-atlas/output.mp4 \
  --crf 22 --concurrency 1 --chunks --chunk-frames 180 --recycle-every 8 --cdp-timeout 45000

# 5. Full 4-auditor QA suite (VisualAuditor + AudioAuditor + SimAuditor + AssetAuditor incl. Vietnam Sovereignty QA)
node bin/fremion.js audit scenes/wave7-vietnam-world-atlas/scene.js --full
node bin/fremion.js audit scenes/wave7-vietnam-world-atlas/scene.js --full --mp4 scenes/wave7-vietnam-world-atlas/output.mp4

# 6. Bidirectional Excalidraw v2 storyboard conversion (with PhysicsWorld2D SimWorld & rich-text preservation)
node bin/fremion.js storyboard scenes/wave1-physics-math/scene.js --out scenes/wave1-physics-math/storyboard.excalidraw
node bin/fremion.js storyboard scenes/wave1-physics-math/storyboard.excalidraw --out generated-scene.js

# 7. Capture a deterministic keyframe PNG at integer frame N
node bin/fremion.js thumbnail scenes/wave7-vietnam-world-atlas/scene.js --frame 1920 --out thumb.png

# 8. Scaffold a new Fremion scene project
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
- **`unit-matrix`** (`ubuntu-latest` Node 22 & 24, `windows-latest` Node 22, `macos-latest` Node 22): `node --check` syntax across `src/`, `bin/`, `scenes/`, `scripts/`, `test/`; constitutional determinism / zero-`Georgia` / browser-safe `src/index.js` / privacy checks; `252`-asset SHA-256 & Vietnamese WOFF2 cmap coverage checks; and all pure-Node unit suites.
- **`linux-integration`** (`ubuntu-latest` Node 22, `CI=true`): Chrome + FFmpeg integration suites covering cartography (`GeoMap2D` v2 & Natural Earth / Vietnam Sovereignty Atlas), resilient chunked rendering, 60fps character kinematics, pose/action library, Studio v3/v4/v5, AI Director v4, Excalidraw `SimWorld` round-trip, and the Wave 7 Flagship Atlas Showcase (`test/w7m5.flagship-atlas.test.js`).
- **`windows-desktop`** (`windows-latest` Node 22): builds `dist/fremion-studio.exe`, asserts `< 200 KB`, and executes `test/w6m2.desktop-studio.test.js`.

```bash
# Full local unit & integration suite
npm test

# Wave 7 Flagship Atlas + CI Hygiene + Browser-Safe Barrel verification
node --test test/w7m5.flagship-atlas.test.js test/w7m1.ci-hygiene.test.js test/index.barrel.test.js

# Opaque-box E2E harness self-tests
node test/e2e/harness.self.mjs

# Full 4-tier opaque-box E2E verification (including Tier 4 S16 Wave 7 Atlas)
npm run test:e2e
```

---

## Documentation

- [North-Star Goal & Constitutional Laws](docs/NORTH_STAR.md)
- [Deep Research Comparison (Remotion, Manim, Median-Lab Clockwork, Alan Becker)](docs/RESEARCH_COMPARISON.md)
- [Technical Architecture Specification & Interface Contracts](docs/ARCHITECTURE.md)
- [Architecture Decision Records (`ADR-001` → `ADR-030`)](docs/adr/README.md)
- [AI Director & Human-in-the-Loop Authoring Guide](docs/AI_DIRECTOR_GUIDE.md)
- [Multi-Phase Development Roadmap (Wave 1 → Wave 7)](docs/ROADMAP.md)
- [AI Agent Operating Manual](AGENTS.md) & [Contributing Guide](CONTRIBUTING.md)

## License

[MIT](LICENSE) © 2026 [Nolane-x](https://github.com/Nolane-x)

# Fremion

**A deterministic, code-first 2D educational & explainer video engine in Pure JavaScript** — uniting mathematical precision (**Manim**), integer-frame reproducibility (**Remotion**), kinetic physical weight (`12–60fps` **Alan Becker** character kinematics & pose/action library), and obsidian editorial restraint with motion-coupled broadcast audio (**Median-Lab**), complete with an interactive **Browser Studio v4**, a `< 200 KB` **Windows Desktop Studio `.exe`** & cross-platform `--desktop` mode, bidirectional **Excalidraw v2** storyboards, an autonomous **AI Director v2**, and a **4-Auditor Automated QA Suite**.

> Zero Python · Zero Manim/TeXLive · Zero 300 MB Chromium / Electron downloads · Zero React/Webpack build bloat · `66` browser-safe ESM modules · `249` SHA-256 verified offline assets (fonts, KaTeX, icons, maps, poses, actions, SFX) · Resilient 1080p60 MP4 export via local Chrome/Edge CDP + FFmpeg.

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

### Wave 4, Wave 5 & Wave 6 Flagship Showcases
- **Wave 4 — Hyper-Cinema & AI Director v2 ([scenes/wave4-cinema-showcase/](scenes/wave4-cinema-showcase/scene.js)):** `60s` (`3,600` frames @ `1080p60`) continuous 2D `SpatialWorld` canvas combining `TransformMatchingMath`, variable-width `InkStroke`, `ZoomedLens`, `VectorField2D`, Flubber `MorphShape`, Patience Diff `CodeBlock`, `TransitionSeries`, voice-locked generator choreography (`timeline.choreograph`), and ITU-R BS.1770-4 `-14 LUFS` spatial audio + convolution reverb.
- **Wave 5 — 90-Second Living Explainer ([scenes/wave5-living-explainer/](scenes/wave5-living-explainer/scene.js)):** `90s` (`5,400` frames @ `1080p60`) pre-baked simulation showcase (`PhysicsWorld2D`, `AgentSim2D`, `AlgoTrace`, `NeuralNetViz`, `LiveHistogram`), offline SHA-256 `AssetRegistry`, `GeoMap2D.fitBounds()`, `EditorialKit`, `SubtitleTrack`, and `AmbientScore`, verified by all 4 automated QA auditors (`VisualAuditor`, `AudioAuditor`, `SimAuditor`, `AssetAuditor`).
- **Wave 6 — 60fps Alan Becker Character Showcase ([scenes/wave6-character-showcase/](scenes/wave6-character-showcase/scene.js)):** `30s` (`1,800` frames @ `1080p60`) 4-act kinetic showcase contrasting `12fps` vs `60fps` `characterFps` cadences, anti-skate `footLock` 2-bone IK interacting with `#fm-math-layer` KaTeX equations, `PhysicsWorld2D` + `VectorField2D` choreography, `32` offline poses & `18` Alan Becker action clips, and resilient chunked rendering (`--chunks --recycle-every 8 --cdp-timeout 45000`).

---

## Why Fremion?

General-purpose programmatic video tools often turn into lifeless PowerPoint slide decks when driven by AI, while mathematical renderers can feel stiff and lack motion-coupled sound. Fremion locks five non-negotiable pillars across **`66` browser-safe ESM modules**:

1. **Integer-Frame & Pre-Baked Simulation Determinism:** Every frame (`t = frame / fps`, `60fps`), every pre-baked simulation (`SimTrace`, `PhysicsWorld2D`, `AgentSim2D`, `AlgoTrace`, `NeuralNetViz`), and every `48kHz` audio sample is a pure function of integer `frame`, `Mulberry32` PRNG seeds, `Signal`/`Computed` DAGs, and `RenderGate` async barriers. Seeking `0 → 500 → 120 → 500` produces byte-identical frames.
2. **Taint-Free Dual-Layer Composited Stage & `249` Verified Offline Assets:** `<canvas id="fm-stage">` renders obsidian geometry (`VectorPath`, `InkStroke`, `MorphShape`, `Axes`/`NumberPlane`/`PolarPlane`, `Iso3D`, `Molecule2D`, `VectorField2D`, `WaveOptics`, `DataSeries`, `GeoMap2D`, `SystemArchitecture`, `CodeBlock`, `EditorialKit`, `SubtitleTrack`, `MultiPlaneMedia`, `SpringRibbon`, `Particles`) while camera-synced `<div id="fm-math-layer">` renders locally bundled KaTeX + 5 Vietnamese-complete WOFF2 editorial font families (`Be Vietnam Pro`, `Inter`, `JetBrains Mono`, `Newsreader`, `Playpen Sans`, zero `Georgia`) backed by `assets/manifest.json` (`249` SHA-256 verified offline files: `88` fonts, `72` SVG icons, `23` KaTeX assets, `32` poses, `18` actions, `6` archival plates, `5` maps, `5` SFX).
3. **High-FPS (`12–60fps`) Character Kinematics & Alan Becker Library:** `StickCharacterRig` + `stick-kinematics.js` + `stick-action-library.js` support selectable `12 | 24 | 30 | 45 | 60` `characterFps` cadences, Cubic Hermite & Centripetal Catmull-Rom splines, anti-skate `footLock` world pinning via `solveTwoBoneIK`, volume-preserving squash/stretch, velocity-triggered `SwingSmear`, `7` Obsidian expressions, and `32` offline poses + `18` composable Alan Becker actions.
4. **Motion-Coupled 48kHz Broadcast Audio Parity:** A single `AudioEventGraph` drives both Node's Pure-JS `OfflineMixer` + `WavEncoder` (28 procedural `FOLEY_PRESETS`, `AmbientScore`, FFmpeg-decoded `SampleBank`, auto-spatial panning, convolution reverb, BGM sidechain ducking, and ITU-R BS.1770-4 `-14 LUFS` / `<= -1.0 dBTP` true-peak safety mastering) and Browser Studio's live `WebAudioPlayer`, alongside pluggable `VoiceoverAdapter`s.
5. **Studio v4, `< 200 KB` Windows Desktop `.exe` & 4-Auditor Automated QA:** Author visually in **Browser Studio v4** (Character Director UI, live `characterFps` toggle, searchable Pose/Action Library drawer, `StageGizmo` 2-bone IK handles, `DopeSheet` action/footLock/expression tracks, `SpatialMinimap`, Safe Grid, Excalidraw v2 sync) or launch natively with `fremion studio --desktop` / `dist/fremion-studio.exe` (`< 200 KB` native C# launcher, zero Electron bloat). Validate every scene automatically with `VisualAuditor`, `AudioAuditor`, `SimAuditor`, and `AssetAuditor` (`fremion audit --full`).

---

## Architecture Overview

```mermaid
flowchart LR
    subgraph Authoring["Authoring & Interactive Direction"]
        BRIEF["AI Director v2<br/>Topic → SpatialWorld → Scene ESM"]
        EXCAL["HITL Mode<br/>Bidirectional .excalidraw v2"]
        STUDIO["Browser Studio v4 & --desktop<br/>Character Director UI, IK Gizmos, DopeSheet, <200KB .exe"]
    end
    subgraph Core["Fremion Deterministic Core (66 Browser-Safe Modules)"]
        TIMELINE["Timeline, Choreography & SimWorld<br/>Integer frame + 12-60fps Kinematics + 32 Poses / 18 Actions"]
        STAGE["Dual-Layer Stage + AssetRegistry<br/>#fm-stage Canvas2D + #fm-math-layer KaTeX + 249 SHA-256 Assets"]
        AUDIO["AudioEventGraph<br/>28 Foley + AmbientScore + Spatial/Reverb + -14 LUFS / -1 dBTP"]
    end
    subgraph Delivery["4-Auditor QA & Resilient Export"]
        QA["Automated QA Suite v2 (--full)<br/>Visual + Audio + Sim + Asset Auditors"]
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
# 1. Interactive Browser Studio v4 (Character Director UI, IK Gizmos, DopeSheet, Live WebAudio)
node bin/fremion.js studio scenes/wave6-character-showcase/scene.js --port 4173

# 2. Launch isolated Desktop Studio app window (cross-platform Edge/Chrome --app= mode)
node bin/fremion.js studio scenes/wave6-character-showcase/scene.js --desktop

# 3. Build lightweight < 200 KB Windows Desktop Studio launcher (Windows only)
npm run build:studio-exe

# 4. Resilient 1920x1080 @ 60fps chunked MP4 render with worker recycling & CDP timeout control
node bin/fremion.js render scenes/wave6-character-showcase/scene.js \
  --out scenes/wave6-character-showcase/output.mp4 \
  --chunks --recycle-every 8 --cdp-timeout 45000

# 5. Full 4-auditor QA suite (VisualAuditor + AudioAuditor + SimAuditor + AssetAuditor)
node bin/fremion.js audit scenes/wave6-character-showcase/scene.js --full
node bin/fremion.js audit scenes/wave6-character-showcase/scene.js --mp4 scenes/wave6-character-showcase/output.mp4

# 6. Bidirectional Excalidraw v2 storyboard conversion
node bin/fremion.js storyboard scenes/wave1-physics-math/scene.js --out scenes/wave1-physics-math/storyboard.excalidraw
node bin/fremion.js storyboard scenes/wave1-physics-math/storyboard.excalidraw --out generated-scene.js

# 7. Capture a deterministic keyframe PNG at integer frame N
node bin/fremion.js thumbnail scenes/wave6-character-showcase/scene.js --frame 180 --out thumb.png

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

## Verification & Cross-Platform CI

GitHub Actions (`.github/workflows/ci.yml`) continuously verifies Fremion across **3 jobs**:
- **`unit-matrix`** (`ubuntu-latest` Node 22 & 24, `windows-latest` Node 22, `macos-latest` Node 22): `node --check` syntax across `src/`, `bin/`, `scenes/`, `scripts/`, `test/`; constitutional determinism / zero-`Georgia` / browser-safe `src/index.js` / privacy checks; `249`-asset SHA-256 & Vietnamese WOFF2 cmap coverage checks; and all pure-Node unit suites.
- **`linux-integration`** (`ubuntu-latest` Node 22, `CI=true`): Chrome + FFmpeg integration suites covering cartography, resilient chunked rendering, 60fps character kinematics, pose/action library, and Browser Studio v3/v4.
- **`windows-desktop`** (`windows-latest` Node 22): builds `dist/fremion-studio.exe`, asserts `< 200 KB`, and executes `test/w6m2.desktop-studio.test.js`.

```bash
# Full local unit & integration suite
npm test

# Pure-Node CI hygiene & cross-platform launcher checks
node --test test/w7m1.ci-hygiene.test.js

# Opaque-box E2E harness self-tests
node test/e2e/harness.self.mjs

# Full 4-tier opaque-box E2E verification
npm run test:e2e
```

---

## Documentation

- [North-Star Goal & Constitutional Laws](docs/NORTH_STAR.md)
- [Deep Research Comparison (Remotion, Manim, Median-Lab Clockwork, Alan Becker)](docs/RESEARCH_COMPARISON.md)
- [Technical Architecture Specification & Interface Contracts](docs/ARCHITECTURE.md)
- [Architecture Decision Records (`ADR-001` → `ADR-026`)](docs/adr/README.md)
- [AI Director & Human-in-the-Loop Authoring Guide](docs/AI_DIRECTOR_GUIDE.md)
- [Multi-Phase Development Roadmap (Wave 1 → Wave 7)](docs/ROADMAP.md)
- [AI Agent Operating Manual](AGENTS.md) & [Contributing Guide](CONTRIBUTING.md)

## License

[MIT](LICENSE) © 2026 [Nolane-x](https://github.com/Nolane-x)

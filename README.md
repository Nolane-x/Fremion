# Fremion

**A deterministic, code-first 2D educational & explainer video engine in Pure JavaScript** — uniting mathematical precision (**Manim**), integer-frame reproducibility (**Remotion**), kinetic physical weight (**Alan Becker**), and obsidian editorial restraint with motion-coupled audio (**Median-Lab**), complete with an interactive **Browser Studio**, bidirectional **Excalidraw v2** storyboards, an autonomous **AI Director**, and an automated **2-Pass Visual QA Auditor**.

> Zero Python · Zero Manim/TeXLive · Zero 300 MB Chromium downloads · Zero React/Webpack build bloat · 100% offline fonts & KaTeX · 1080p60 MP4 export via local Chrome CDP + FFmpeg.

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

### Wave 4 — Hyper-Cinema & AI Director v2 (`scenes/wave4-cinema-showcase/`)
60-second (`3,600` frames @ `1920×1080`, `60fps`) continuous 2D spatial canvas showcase combining `TransformMatchingMath`, variable-width `InkStroke`, `ZoomedLens`, `VectorField2D`, Flubber `MorphShape`, Patience Diff `CodeBlock`, `12fps` `StickCharacterRig` with `ShutterMotionBlur`, `TransitionSeries`, voice-locked generator choreography (`timeline.choreograph`), ITU-R BS.1770-4 `-14 LUFS` spatial audio + `room` convolution reverb, and Hyper-Render chunked export.

---

## Why Fremion?

General-purpose programmatic video tools often turn into lifeless PowerPoint slide decks when driven by AI, while mathematical renderers can feel stiff and lack motion-coupled sound. Fremion locks four non-negotiable pillars into a single focused engine for STEM & conceptual explainers:

1. **Integer-Frame Determinism:** Every frame (`t = frame / fps`, `60fps`) and every `48kHz` audio sample is a pure function of integer `frame`, `Mulberry32` PRNG seeds, `Signal`/`Computed` DAGs, and `RenderGate` async barriers. Seeking `0 → 500 → 120 → 500` produces byte-identical frames.
2. **Taint-Free Dual-Layer Composited Stage:** `<canvas id="fm-stage">` renders obsidian geometry (`VectorPath` De Casteljau `subcurve`/`alignPaths`/`morph`, asymptote-safe `Axes`/`Plot2D`, 2.5D Canvas2D `Iso3D` with parametric conic sections & torque vectors, `Molecule2D`, `VectorField2D`, `WaveOptics`, `DataSeries`, `GeoMap2D`, `SystemArchitecture`, `StickCharacterRig`, `Table`, `TimelineRuler`, `ArchivalMedia`, `Particles`, and Alan Becker `motion-fx`) while camera-synced `<div id="fm-math-layer">` renders locally bundled KaTeX + NFC Vietnamese typography (`Be Vietnam Pro`, `Inter`, `JetBrains Mono`) with exact per-token `expr.getPart()` bounding boxes.
3. **Motion-Coupled 48kHz Audio Parity:** A single `AudioEventGraph` drives both Node's Pure-JS `OfflineMixer` + `WavEncoder` (with FFmpeg-decoded `.mp3`/`.wav` `SampleBank`, BGM sidechain ducking, and soft-knee limiting) and Browser Studio's live `WebAudioPlayer`, alongside a clean pluggable `VoiceoverAdapter` (`MockSilentVoiceAdapter`, `FileAudioVoiceAdapter`, `HttpTtsAdapter`).
4. **Obsidian Editorial Discipline & Automated Visual QA:** Enforces `#060608` negative space (`>= 60%`), `<= 2` surgical accent hues (`#EAB308`, `#60A5FA`, `#F87171`, `#14B8A6`), zero `Math.random()`, zero `Georgia` font fallback, an automated 2-pass `VisualAuditor` (Chrome DOM geometry + Pure-JS PNG RGBA WCAG 2.1 contrast & 4px edge-bleed checks), and an autonomous AI Director self-repair loop (`repairSceneBlueprint()`).

---

## Architecture Overview

```mermaid
flowchart LR
    subgraph Authoring["Dual Authoring Modes"]
        BRIEF["AI Director Mode 1<br/>Topic → DirectorBrief → Scene ESM"]
        EXCAL["HITL Mode 2<br/>Bidirectional .excalidraw v2"]
    end
    subgraph Core["Fremion Deterministic Core"]
        TIMELINE["Timeline & Beats<br/>Integer frame + Signal/Computed"]
        STAGE["Dual-Layer Stage<br/>#fm-stage Canvas2D + #fm-math-layer KaTeX"]
        AUDIO["AudioEventGraph<br/>Procedural Foley + SampleBank + VoiceoverAdapter"]
    end
    subgraph Delivery["QA, Preview & Export"]
        QA["2-Pass VisualAuditor<br/>Chrome DOM Bounds + PNG RGBA Contrast"]
        STUDIO["Browser Studio<br/>Live WebAudio, Scrubber, Safe Grid, SSE"]
        EXPORT["Headless 1080p60 Export<br/>Chrome CDP (queue depth 1) + 48kHz WAV + FFmpeg"]
    end

    BRIEF --> EXCAL
    EXCAL --> TIMELINE
    TIMELINE --> STAGE
    TIMELINE --> AUDIO
    STAGE --> QA
    STAGE --> STUDIO
    AUDIO --> STUDIO
    QA --> EXPORT
    AUDIO --> EXPORT
```

---

## Requirements

- **Node.js `>= 22.0.0`** (verified on `v24.16.0`, Pure JS ESM)
- **Google Chrome** or **Microsoft Edge** (for Headless CDP rendering, Browser Studio, and DOM `VisualAuditor`)
- **FFmpeg & ffprobe** on `PATH` (for H.264/AAC MP4 muxing, `.mp3`/`.wav` decoding, and media probing)

```bash
git clone https://github.com/Nolane-x/Fremion.git
cd Fremion
npm install
```

---

## CLI & Quick Start

Fremion ships 6 CLI subcommands via `bin/fremion.js` (also mapped in `npm run ...`):

```bash
# 1. Interactive Browser Studio (scrubber, live WebAudio SFX, Safe Grid, Excalidraw import/export)
node bin/fremion.js studio scenes/wave1-physics-math/scene.js --port 4173

# 2. Export deterministic 1920x1080 @ 60fps MP4 (Chrome CDP + 48kHz OfflineMixer + FFmpeg + ffprobe)
node bin/fremion.js render scenes/wave1-physics-math/scene.js --out scenes/wave1-physics-math/output.mp4

# 3. Run automated 2-pass VisualAuditor QA (Chrome DOM geometry + extracted PNG RGBA contrast/edge-bleed)
node bin/fremion.js audit scenes/wave1-physics-math/scene.js --mp4 scenes/wave1-physics-math/output.mp4

# 4. Bidirectional Excalidraw v2 / DirectorBrief conversion
node bin/fremion.js storyboard scenes/wave1-physics-math/scene.js --out scenes/wave1-physics-math/storyboard.excalidraw
node bin/fremion.js storyboard scenes/wave1-physics-math/storyboard.excalidraw --out generated-scene.js

# 5. Capture a deterministic keyframe PNG at integer frame N
node bin/fremion.js thumbnail scenes/wave1-physics-math/scene.js --frame 60 --out thumb.png

# 6. Scaffold a new Fremion scene project
node bin/fremion.js new my-explainer-video
```

---

## Pluggable Voiceover Interface (`VoiceoverAdapter`)

Spoken narration enters strictly through `VoiceoverAdapter` (`src/audio/voiceover-adapter.js`), keeping your timeline and audio mixer decoupled from any TTS provider:

- **`MockSilentVoiceAdapter`** — deterministic calibrated silent WAV + word timings for rapid authoring & tests
- **`FileAudioVoiceAdapter`** — maps pre-recorded `.wav`/`.mp3` narration clips + optional timestamp JSON
- **`HttpTtsAdapter`** — connects to your own self-hosted or custom-trained AI TTS HTTP service
- **`CommandTtsAdapter`** — bridges any local CLI speech synthesizer cleanly via explicit argv arrays ([Voiceover Integration Guide](docs/VOICEOVER_INTEGRATION.md))

---

## Verification & Test Suite

```bash
# Unit & integration tests (352 tests across Core, Primitives, Audio, Bridge, Director, QA, Studio, Render, CLI)
npm test

# Opaque-box E2E harness self-tests (19 tests)
node test/e2e/harness.self.mjs

# Full 4-tier opaque-box E2E verification (260 tests across Wave 1–4, Tiers 1–4)
npm run test:e2e
```

---

## Documentation

- [North-Star Goal & Constitutional Laws](docs/NORTH_STAR.md)
- [Deep Research Comparison (Remotion, Manim, Median-Lab Clockwork, Alan Becker)](docs/RESEARCH_COMPARISON.md)
- [Technical Architecture Specification & Interface Contracts](docs/ARCHITECTURE.md)
- [AI Director & Human-in-the-Loop Authoring Guide](docs/AI_DIRECTOR_GUIDE.md)
- [Multi-Phase Development Roadmap (Wave 1 → Wave 4)](docs/ROADMAP.md)
- [AI Agent Operating Manual](AGENTS.md) & [Contributing Guide](CONTRIBUTING.md)

## License

[MIT](LICENSE) © 2026 [Nolane-x](https://github.com/Nolane-x)

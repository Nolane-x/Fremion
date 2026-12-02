# Fremion Studio — North-Star Goal & Constitutional Principles

**Document Status:** Authoritative Constitutional Specification (Milestone M1)  
**Repository:** `e:\video-engine\`  
**Target Runtime:** Pure JavaScript ESM (`Node >= 22.0.0`), Canvas2D + KaTeX DOM Dual-Layer Stage, WebAudio / 48kHz Pure-JS OfflineMixer, Local Chrome CDP + FFmpeg (`1920x1080`, `60fps`)

---

## 1. Enduring North-Star Goal

> **Build Fremion Studio: a deterministic, code-first 2D educational/explainer video engine in Pure JavaScript where mathematical precision (Manim), frame-accurate reproducibility (Remotion), kinetic soul (Alan Becker), and obsidian editorial restraint (Median-Lab Clockwork) converge — empowering both an AI Director and a Human Creator (via bidirectional `.excalidraw` sketches & interactive Browser Studio) to produce 1080p60 motion-coupled explainers with full Vietnamese/English/KaTeX fidelity and zero AI slop.**

### Why These Four Pillars Are Non-Negotiable

Fremion Studio rejects the false trade-off between mathematical rigor and expressive animation:

1. **Mathematical & Symbolic Precision (Manim):** Complex ideas in mathematics, physics, chemistry, and computer science require exact coordinate transforms (`c2p`/`p2c`), continuous Bézier curve subdivision (`subcurve`), structural path alignment (`alignPaths`), asymptote-safe function plotting, and per-token equation targeting (`expr.getPart('yn')`). Approximate slide boxes cannot explain calculus or physics honestly.
2. **Canonical Frame Determinism (Remotion):** Every visual pixel and audio sample must be reproducible on random seek, scrub, headless batch render, or re-render months later. Driving state from an integer `frame` (`t = frame / fps`) with async readiness barriers (`RenderGate`) guarantees zero scrub drift and bit-exact correspondence between Browser Studio and headless MP4 export.
3. **Kinetic Soul & Physical Weight (Alan Becker):** Precision without weight feels dead and robotic. Anticipation wind-ups, volume-preserving squash-and-stretch ($s_x \cdot s_y = 1$), parabolic arcs, smear trails, follow-through lag, and 1–3 frame hit-stops transform abstract symbols into physical actors that guide viewer attention effortlessly.
4. **Obsidian Editorial Restraint & Motion-Coupled Audio (Median-Lab Clockwork):** Visual authority comes from subtraction, not decoration. An obsidian canvas (`#060608`), 95% monochrome hierarchy, `>= 60%` negative space, at most 2 surgical accents (`#EAB308`, `#60A5FA`), crisp `1–2px` strokes, and motion-coupled sound effects (`AudioEventGraph`) create unmistakable editorial craft—eliminating the "AI PowerPoint slide" failure mode.

---

## 2. The Seven Constitutional Laws

Every line of engine code, primitive, storyboard bridge, AI prompt, and QA rule in Milestones `M2`–`M7` and Waves 2–3 must obey these seven laws:

### Law 1 — Canonical Integer-Frame & Sample Determinism
- **Frame Truth:** All timeline evaluation derives strictly from an integer frame index `frame ∈ [0, durationInFrames - 1]` with canonical `fps = 60` (`t = frame / fps`). Seeking `0 → 500 → 120 → 500` must produce byte-identical Canvas2D/DOM/audio output.
- **No Stateful `dt` Drift:** Manim-style stateful `dt` accumulation updaters and `requestAnimationFrame` delta timers are forbidden in core evaluation. Derived values use pure `Signal`/`Computed` graphs evaluated fresh at `frame`.
- **No Unseeded Randomness or Global Mutable Counters:** `Math.random()` is forbidden inside scene rendering, camera shake, grain, particles, and procedural foley; all stochastic effects derive from `Mulberry32(seed)`. Module-global mutable counters (such as `let _nextId = 1` in the `src/core/node.js:7` prototype) are forbidden; IDs must be scene-scoped or explicitly seeded.
- **Deep Baseline Isolation:** `Timeline.bake()` snapshots initial primitive, array, and nested style properties on all targets and pre-captures tween `from` baselines so overlapping tweens and arbitrary seeks never corrupt state.

### Law 2 — Zero Hollow Shells, Zero Dead Stubs, Zero Silent Fallbacks
- Every exported module, class field, CLI subcommand, and configuration option in the main pipeline must have a complete, tested implementation—never a decorative stub.
- **Lessons enforced from the M1 prototype audit:**
  - `src/core/stage.js:18,23` declared `grainOpacity` and `_grainCanvas` without ever generating or drawing film grain. In `M2+`, every declared stage feature executes cleanly.
  - `src/core/easing.js:138` silently masked typos in easing names by returning `'power3.inOut'`. In `M2+`, `resolveEasing()` must throw an explicit error on unknown preset names.
- All interface contracts (`Composition`, `AudioEventGraph`, `VoiceoverAdapter`, `ExcalidrawCodec`, `VisualAuditReport`, `CLI`) must be backed by real behavior and real automated tests.

### Law 3 — Quality-Over-Speed Craft
- Fremion Studio is engineered for **high-craft educational explainers**, not rapid-fire mass video spam.
- We invest complexity where craft requires it—De Casteljau cubic Bézier splitting (`subcurve`), rotation- and ancestor-scale-aware 2D affine `getWorldBounds()`/`getScreenBounds()`, analytical underdamped/critically damped/overdamped `spring()` ODEs, and 2-pass geometry+pixel `VisualAuditor`—and we accept measured offline render times on modest hardware (`i3-7020U` / `7.9 GB RAM`) rather than cutting corners on compositing accuracy.

### Law 4 — Obsidian Editorial Restraint (Zero AI Slop)
- **Color Budget:** Base canvas `#060608` (`PALETTE.bg`), elevated surfaces `#101014`/`#17171D`, monochrome ink ramp `#FFFFFF` / `#F5F5F7` / `#A1A1AA` / `#52525B` / `#27272A` covering `>= 95%` of visual hierarchy, and **at most 2 surgical accent hues per shot** (`#EAB308` amber focus, `#60A5FA` slate 3D/secondary curve, `#F87171` coral error/cross-out, `#14B8A6` teal convergence).
- **Spatial Restraint:** Maintain **`>= 60%` negative space** (`VisualAuditor` enforces strict spatial thresholds) inside the `1920x1080` frame, respecting `safeX: 120`, `safeY: 80`, and `rulerHeight: 132` whenever `TimelineRuler` is active.
- **Explicit Bans:** PowerPoint card grids, multi-color neon gradients, decorative drop shadows on every container, bouncing TikTok captions, and static frames held longer than `8.0s` without camera/visual progression.

### Law 5 — Motion-Coupled Audio Parity
- Sound is an integral structural layer of motion, not an afterthought. Every significant tween, stagger, reveal, or camera impact can bind directly to deterministic cues in `AudioEventGraph` (`sfxEvents`, `voiceTracks`, `bgmTracks`, `48kHz` stereo).
- **Exact Dual-Runtime Parity:** `src/audio/foley.js` (`generateFoleySamples`) and `AudioEventGraph` drive both:
  1. **Node `OfflineMixer` + `WavEncoder`** (`48kHz` stereo PCM + FFmpeg-decoded `.mp3`/`.wav` `SampleBank` + BGM sidechain ducking `1.0 -> 0.28` + soft limiter clamp `[-1, 1]`) for headless MP4 export, and
  2. **Browser Studio `WebAudioPlayer`** (`AudioContext` + `AudioBuffer`) for real-time interactive scrubbing and playback.
- **Clean Voiceover Decoupling:** Narration enters strictly via `VoiceoverAdapter`, enabling silent mocks, pre-recorded `.wav`/`.mp3` tracks, or external self-hosted AI TTS services to plug in without changing the timeline or mixer.

### Law 6 — First-Class Bilingual (Vietnamese NFC + English) & KaTeX Math Fidelity
- Vietnamese educational explainers require flawless diacritic rendering across all vowels and tone marks (`ă â đ ê ô ơ ư` + 5 tone marks).
- **Mandatory Normalization:** Every user-facing string in `TextNode`, `MathExpr` (`\text{}`), `TimelineRuler`, `Table`, and `DirectorBrief` is normalized via `.normalize('NFC')` prior to layout or rendering.
- **Offline Font Sovereignty & `Georgia` Removal:** Because host inspection proved `Georgia` is missing **92 Vietnamese diacritic characters** and `Inter`/`Be Vietnam Pro`/`JetBrains Mono` are absent from `C:\Windows\Fonts`, Fremion Studio:
  1. Explicitly **removes `Georgia`** from `TYPOGRAPHY.math` and all font stacks;
  2. Bundles `@fontsource/be-vietnam-pro`, `@fontsource/inter`, `@fontsource/jetbrains-mono`, and `katex` (MIT/OFL-1.1) locally under `assets/fonts/` and `assets/katex/` served over `127.0.0.1` (zero CDN/network dependency);
  3. Falls back only to verified 100% Vietnamese-complete system fonts (`Segoe UI`, `Cambria Math`, `Cascadia Code`) on Windows;
  4. Uses the **Taint-Free Dual-Layer Stage** (`<canvas id="fm-stage">` + `<div id="fm-math-layer">`) so KaTeX renders equations in `<1ms` with full Vietnamese `\text{}` support and `O(1)` per-token `getBoundingClientRect()` targeting without `<foreignObject>` canvas tainting.

### Law 7 — Zero-Bloat Local-First Architecture
- **Minimal Runtime Footprint:** Pure JavaScript ESM (`"type": "module"`) on Node `>=22` (verified on `v24.16.0`), using native `WebSocket` and `node --test`.
- **Host Tool Leverage:** Uses already-installed system Chrome (`--headless=new` via CDP) and local `ffmpeg`/`ffprobe` (`libx264 -preset fast -crf 18 -pix_fmt yuv420p`, `aac -b:a 192k`) with **PNG capture queue depth 1** to fit safely within `Intel i3-7020U` / `7.9 GB RAM`. Zero 300MB Puppeteer Chromium downloads, zero Python/Manim/TeXLive runtime requirements, zero React/Webpack build bloat.

---

## 3. Explicit Non-Goals & Scope Guardrails (R5 Discipline)

To prevent the codebase from inflating into an unmaintainable monolith, Fremion Studio explicitly refuses the following:

| Non-Goal | What Is Rejected | What We Build Instead |
|---|---|---|
| **General-Purpose NLE** | Multi-track drag-and-drop video/audio editor, LUT color grading, green-screen chroma keying, keyframe curve-graph GUI bloat | Code-first deterministic `Timeline` + bidirectional `.excalidraw` v2 storyboards + focused Browser Studio (viewport, scrubber, live WebAudio, safe-grid, inspector) |
| **Full 3D WebGL / Blender Engine** | Shaders, PBR lighting, skeletal 3D meshes, Three.js dependency, heavy GPU pipelines | Lightweight 2.5D orthographic/isometric projection (`Iso3D`) in Canvas2D for geometric proofs, conic sections, and physics diagrams |
| **Heavy External Runtimes** | Python/Cairo/Manim CE, MiKTeX/TeXLive (`latex`+`dvisvgm`), bundled 300MB Chromium, React/Webpack toolchain | Pure JS ESM + bundled `katex` / `@fontsource/*` WOFF2 + system Chrome CDP + local `ffmpeg`/`ffprobe` |
| **Viral "AI Slop" Generators** | Multi-color gradients, 4-card slide grids, animated emoji stickers, auto-bouncing karaoke captions over gameplay | Median-Lab obsidian monochrome discipline enforced by `AI_DIRECTOR_GUIDE.md` and automated 2-pass `VisualAuditor` |
| **Uncontrolled Domain Sprawl** | Implementing finance, history, CS, and character rigging before the Math/Physics foundation is bulletproof | **Wave 1** locks Math/Physics + core contracts (`M1`–`M7`); **Waves 2–3** add domain packs only after passing strict `ROADMAP.md` R5 entry gates |

---

## 4. Machine-Verifiable Quality Gates (`M1`–`M7` & E2E Tiers)

No milestone is complete until its objective exit gate passes under strict QA verification:

| Milestone | Scope | Objective Pass/Fail Exit Gate |
|---|---|---|
| **M1** | Architecture, Research & North-Star Docs | All 5 docs in `docs/` complete, zero `TBD`/placeholder markers, 100% consistent with `PROJECT.md` contracts/paths/constants, and zero edits outside `docs/`. |
| **M2** | Determinism Core & Bundled Offline Fonts | `assets/fonts/` + `assets/katex/` bundled locally; `Georgia` absent from `TYPOGRAPHY`; all 9 `src/core/*.js` modules implemented with every prototype bug resolved; `node --test` core & seek-invariance determinism tests pass 100%; `document.fonts.ready` loads all bundled WOFF2 faces with 0 missing Vietnamese/KaTeX glyphs. |
| **M3** | Primitives, KaTeX/VN Math, Plots & Kinetic FX | All 11 `src/primitives/*.js` modules implemented with exact `getLocalBounds()`/`getWorldBounds()`/`getScreenBounds()`; `VectorPath` (`subcurve`/`alignPaths`), `MathExpr` (`getPart()`), NFC `TextNode`, asymptote-safe `Axes`/`Plot2D`, `Iso3D`, `Table`, annotations, `TimelineRuler`, `ArchivalMedia`, `Particles`, and Alan Becker FX pass unit & bounds tests. |
| **M4** | Motion-Coupled Audio, Foley & Voiceover Adapter | All 6 `src/audio/*.js` modules + `assets/sfx/` fixtures implemented; `OfflineMixer` produces valid 48kHz stereo 16-bit RIFF WAV clamped `[-1, 1]` with BGM sidechain ducking; `ProceduralFoley` is bit-identical per seed; `VoiceoverAdapter` contract tests verify `FileAudioVoiceAdapter`, `MockSilentVoiceAdapter`, and `HttpTtsAdapter`. |
| **M5** | Bidirectional Excalidraw Bridge, AI Director & Visual QA | `excalidraw-codec.js` passes round-trip fidelity tests (`isDeleted` skip, legacy normalization, center <-> top-left mapping, `customData.fremion`); `director-pipeline.js` generates valid Brief -> `.excalidraw` -> Scene ESM; `visual-auditor.js` Pass 1 + Pass 2 catches synthetic overlap, clipping, 4px edge-bleed, WCAG contrast (`< 4.5:1` / `< 3.0:1`), negative-space (`< 60%`), and accent-budget (`> 2`) violations. |
| **M6** | Interactive Browser Studio, Headless Renderer & CLI | All 6 `bin/fremion.js` commands work; Browser Studio loads, scrubs, plays live WebAudio, toggles safe-grid, and syncs Excalidraw with **0 console/page errors**; `fremion render` exports `1920x1080`, `60fps` H.264/AAC MP4 verified by `ffprobe` (`width=1920`, `height=1080`, `r_frame_rate=60/1`, video+audio duration delta `<= 0.1s`). |
| **M7** | Wave-1 Math/Physics Pilot & E2E Tiers 1–5 | Complete flagship scene in `scenes/wave1-physics-math/` (Vietnamese NFC + English + KaTeX + `Plot2D` + Alan Becker FX + Procedural Foley + real `.wav`/`.mp3` + `VoiceoverAdapter` + `.excalidraw` storyboard) renders to 1080p60 MP4, passes `ffprobe`, passes 2-pass `VisualAuditor` (`0` errors on extracted keyframe PNGs), passes dual-render determinism check, and passes opaque-box E2E Tiers 1–5. |

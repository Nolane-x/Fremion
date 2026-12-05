# Fremion Studio — AI Director & Human-in-the-Loop Authoring Guide

**Document Status:** Authoritative Playbook & Contract Specification (Wave 1–3 Implemented)  
**Primary Modules:** `src/director/director-pipeline.js`, `src/bridge/excalidraw-codec.js`, `src/qa/visual-auditor.js`, `src/studio/server.js`, `bin/fremion.js`

---

## 1. Dual Collaboration Modes

Fremion Studio supports both autonomous AI production and direct human creative direction over the exact same deterministic artifacts:

### Mode 1 — Autonomous AI Director Pipeline
```text
Topic / Script
   │
   ▼
DirectorBrief JSON (validated schema, beats, chapter pacing, accentBudget)
   │
   ▼
Storyboard (.excalidraw v2 JSON via excalidraw-codec.js)
   │
   ▼
Fremion Scene Module (ESM .js exporting Composition contract)
   │
   ▼
2-Pass VisualAuditor (Pass 1 Geometry + Pass 2 Keyframe Pixel RGBA)
   │   ├── violations[severity='error'].length > 0 ──▶ repairSceneBlueprint() Loop (maxIterations / stagnation guard)
   │   └── passed === true
   ▼
1080p60 MP4 Export (Chrome CDP PNG queue depth 1 + 48kHz OfflineMixer + FFmpeg + ffprobe)
```

### Mode 2 — Human-in-the-Loop Workflow (Median-Lab Standard)
1. **Sketch / Edit Storyboard:** Human creator draws or refines shots inside Excalidraw (`.excalidraw` v2), or exports an AI-generated scene with `fremion storyboard <scene.js> --out storyboard.excalidraw`.
2. **Bidirectional Import:** `excalidrawToSceneSpec(json)` + `generateSceneModule(blueprint)` converts human spatial layout, arrows, frames, freedraw sketches, and `$...$` math blocks into deterministic Fremion scene code while preserving `element.customData.fremion` choreography.
3. **Interactive Browser Studio (`fremion studio <scenePath> --port 4173`):** Human creator scrubs frame-by-frame (`0..durationInFrames - 1`), auditions live WebAudio SFX/voiceover/BGM, toggles `safeX`/`safeY`/`rulerHeight` safe-grid overlays, inspects affine bounds, and tunes easing (`power3.inOut`, `spring`, `expo.out`) or beat timings.
4. **Automated Gate & Export:** Run `fremion audit <scenePath>` and `fremion render <scenePath> --out out.mp4` to produce `ffprobe`-verified `1920x1080` `60fps` output.

---

## 2. Authoritative Schemas & Interface Contracts

### 2.1 `DirectorBrief` JSON Schema (`director-brief.json`)
Every AI Director run begins by generating a strictly typed `DirectorBrief` JSON artifact (all text `.normalize('NFC')`):

```json
{
  "id": "derivative-geometry-vi",
  "title": "Vì Sao Đạo Hàm Là Độ Dốc Tiếp Tuyến?",
  "language": "vi",
  "fps": 60,
  "width": 1920,
  "height": 1080,
  "hookParadox": "Khi hai điểm tiến sát về 0, phân số 0/0 bỗng trở thành một con số chính xác.",
  "accentBudget": ["#EAB308", "#60A5FA"],
  "chapters": [
    { "id": "ch_01", "title": "NGHỊCH LÝ 0/0", "startSec": 0.0 },
    { "id": "ch_02", "title": "CÁT TUYẾN HỘI TỤ", "startSec": 18.0 },
    { "id": "ch_03", "title": "Ý NGHĨA VẬT LÝ", "startSec": 42.0 }
  ],
  "beats": [
    {
      "id": "beat_01",
      "chapter": "ch_01",
      "start": 0.0,
      "end": 2.8,
      "narration": "Nếu bạn chia quãng đường bằng không cho thời gian bằng không, toán học sụp đổ.",
      "visualIntent": "Center equation f'(x) = 0/0 with coral cross-out over #060608 void",
      "camera": { "x": 0, "y": 0, "zoom": 1.0, "focusNodeId": "eq_paradox" },
      "nodes": ["eq_paradox", "cross_paradox"],
      "sfx": ["subDrop", "whoosh"]
    }
  ]
}
```

**Schema Constraints & `Timeline.loadBeats()` Normalization:**
- `fps` must be `60`; `width: 1920`, `height: 1080`.
- `accentBudget.length <= 2` (chosen strictly from `PALETTE.accentAmber`, `PALETTE.accentSlate`, `PALETTE.accentCoral`, `PALETTE.accentTeal`).
- `beats` must be chronologically ordered, non-overlapping, with `duration = end - start` typically `1.8s–3.5s` (1 concise idea per beat).
- Every heavy visual impact or reveal beat must specify at least one `sfx` cue.
- **`Timeline.loadBeats(beatsOrBrief)` Compatibility:** `Timeline.loadBeats()` accepts both legacy `{ text, chapter, start, end }` arrays and canonical `DirectorBrief` objects (`{ beats, chapters }`), normalizing `narration ?? text` (with `.normalize('NFC')`) and resolving `beat.chapter` IDs against `brief.chapters` (`{ id, title, startSec }`) so chapter titles (e.g., `"NGHỊCH LÝ 0/0"`) register **once** at `startSec` rather than overwriting on every beat.

### 2.2 Bidirectional `.excalidraw` JSON v2 Envelope & Mapping (`src/bridge/excalidraw-codec.js`)

**Functions (Interface Contract 3):**
- `sceneToExcalidraw(stage, timeline, options?: { frame?: number, includeMeta?: boolean }) -> ExcalidrawV2Json`
- `excalidrawToSceneSpec(excalidrawJson) -> SceneBlueprint`
- `generateSceneModule(blueprint) -> string`

**Canonical Envelope:**
```json
{
  "type": "excalidraw",
  "version": 2,
  "source": "fremion-studio",
  "elements": [],
  "appState": {
    "gridSize": null,
    "viewBackgroundColor": "#060608",
    "theme": "dark"
  },
  "files": {}
}
```

**Exact Mapping & Normalization Rules:**
1. **Validation & Cleanup:** Reject inputs where `type !== 'excalidraw'`. Filter out any element with `isDeleted === true`. Normalize legacy v1 fields (`boundElementIds` -> `boundElements`, `strokeSharpness` -> `roundness`).
2. **Coordinate, Opacity & Angle Transforms:**
   - Excalidraw top-left `(x, y, width, height)` <-> Fremion center-origin `(cx, cy)`:
     `cx = (x + width / 2) - shotOriginX`, `cy = (y + height / 2) - shotOriginY` (where `shotOrigin` is the enclosing `frame` center or `(960, 540)` for full-canvas boards).
   - `opacity`: Excalidraw `0..100` <-> Fremion `0..1`.
   - `angle`: radians preserved identically around center pivot.
3. **Element Type Mapping:**
   - `"frame"` -> Shot / Chapter container (`1920x1080` or camera focus region).
   - `"rectangle" | "ellipse" | "diamond"` -> Geometric `VectorPath` node, or `HighlightBox` if `strokeColor.toLowerCase() === '#eab308'` or `customData?.fremion?.nodeType === 'HighlightBox'`.
   - `"text"` -> `MathExpr` if wrapped in `$...$` / `$$...$$` or `customData?.fremion?.nodeType === 'MathExpr'`; otherwise `.normalize('NFC')` `TextNode`. Respect `containerId` to bind text centered inside its parent shape.
   - `"line" | "arrow"` -> `VectorArrow` / `VectorPath` preserving `startBinding.elementId` and `endBinding.elementId`.
   - `"freedraw"` -> Smooth spline `VectorPath`.
   - `"image"` -> `ArchivalMedia` resolved from `files[element.fileId]`.
4. **Round-Trip Choreography (`element.customData.fremion`):**
   ```json
   {
     "nodeType": "MathExpr",
     "nodeId": "eq_euler",
     "beatId": "beat_04",
     "enterAt": 8.4,
     "duration": 0.65,
     "ease": "power3.inOut",
     "sfx": "chime",
     "latex": "e^{i\\pi} + 1 = 0",
     "props": { "displayMode": true }
   }
   ```

### 2.3 Scene Composition Contract (`src/core/composition.js`)
Generated or hand-written scene modules export:
```js
export default {
  id: 'wave1-derivative-geometry',
  width: 1920,
  height: 1080,
  fps: 60,
  durationInFrames: 3600,
  defaultProps: {},
  async setup(ctx) {
    // ctx: { stage, camera, timeline, audio, assets, props, delayRender, continueRender, cancelRender }
  },
  evaluate(frame, ctx) {
    // Optional pure per-frame hook called alongside timeline.evaluate(frame)
    // `ctx` is optional (backward-compatible with 1-arg evaluate(frame) scenes) for multi-instance isolation
  }
};
```

---

## 3. Median-Lab Visual Grammar Specification

AI Directors and human storyboarders must obey the exact frozen tokens in `src/core/palette.js`:

### 3.1 Color & Surface Discipline (`PALETTE`)
- **Canvas Surfaces:** `#060608` (`bg`), `#020203` (`bgDeep`), `#101014` (`bgElevated`), `#17171D` (`bgSubtle`) paired with subtle center radial bloom (`radialGlow: 0.08`), vignette (`0.42`), and deterministic seeded grain (`grainOpacity: 0.025`).
- **Monochrome Hierarchy (`>= 95%` of foreground pixels):** `#FFFFFF` (`inkPure`), `#F5F5F7` (`ink`), `#A1A1AA` (`inkMuted`), `#52525B` (`inkDim`), `#27272A` (`inkFaint`).
- **Surgical Accent Budget (`<= 2` accent hues per shot):**
  - `#EAB308` (`accentAmber`) — primary proof focus box (`HighlightBox`), active playhead dot, key insight variable.
  - `#60A5FA` (`accentSlate`) — geometric 3D cutting plane (`Iso3D`), secondary plot curve, tangent line.
  - `#F87171` (`accentCoral`) — counterexample, error highlight, or `CrossOut` only.
  - `#14B8A6` (`accentTeal`) — verified limit convergence or proof QED state.

### 3.2 Spatial Budget & Safe Zones (`LAYOUT`)
- **Canvas:** `1920x1080`, `fps: 60`.
- **Safe Margins:** `safeX: 120` (active horizontal band `[120, 1800]`), `safeY: 80` (active vertical band `[80, 1000]`).
- **Bottom Ruler Zone:** `rulerHeight: 132`. Whenever `TimelineRuler` is mounted in HUD (`parallax = 0`), world/foreground content must remain above `y = 1080 - 132 = 948` (screen center-origin `y <= 408`) to avoid colliding with era ticks.
- **Negative Space Rule:** Maintain **`>= 60%` unobstructed obsidian negative space** in every keyframe. Reveal only the nodes referenced by the current beat; dim inactive historical context to `opacity: 0.18`.

### 3.3 Dual Typography & Crisp Line Work (`TYPOGRAPHY`)
- **Sans-Serif Headers & Labels (`Be Vietnam Pro` / `Inter` / fallback `Segoe UI`):** Uppercase chapter titles and era labels use tracking `0.15em–0.25em`.
- **Mathematical Equations (`KaTeX_Main` / fallback `Cambria Math`):** Rendered inside `#fm-math-layer` with `\htmlId`/`\htmlData` per-token hooks (`expr.getPart('dx')`).
- **Technical Monospace (`JetBrains Mono` / fallback `Cascadia Code`):** Coordinates, binary/memory values, numerical readouts.
- **Forbidden Font:** **`Georgia` MUST NEVER appear** anywhere in scene styles or CSS (missing 92 Vietnamese diacritics). All text must be normalized via `.normalize('NFC')`.
- **Strokes:** Crisp `1px–2px` lines, animated dashed force/flux trajectories, `Underbrace` simplifications, `1px` `#27272A` obsidian `Table` grids, and grayscale desaturated `ArchivalMedia` portraits blended cleanly into `#060608`.

---

## 4. Vietnamese & Bilingual Narration Pacing Rules

1. **Speech Rate & Beat Length:** Calibrate Vietnamese voiceover pacing to **~180–195 words per minute (~3.0–3.25 words/sec)**. Each `beat` carries **1 crisp idea** spanning **2.0–3.0 seconds** (6–10 Vietnamese words per beat).
2. **0–10s Paradox Hook (Zero Throat-Clearing):** Begin frame `0` directly inside a striking visual paradox, contradiction, or dynamic geometric transformation. Never open with *"Xin chào các bạn, hôm nay chúng ta sẽ..."* or static logo splash screens.
3. **Visual Momentum (`<= 8.0s` Static Hold Cap):** Never hold a completely static frame longer than `8.0 seconds`; target a purposeful visual beat (reveal, token highlight, camera drift/focus shift, or curve trace) every `1.5s–3.0s`.
4. **Chapter Density:** Use explicit chapter markers on `TimelineRuler` and `Timeline.chapters` (~6 chapters for a 9-minute explainer; 3–4 tight chapters for a 60–90s Wave-1 pilot).

---

## 5. Motion-Coupled Audio & Voiceover Discipline

1. **Motion-Coupled SFX (`sfxEvents`):** Every major tween (`to`, `staggerTo`, `impact`, `action`) binds an explicit SFX cue (`whoosh`, `impact`, `subDrop`, `tick`, `click`, `pen`, `chime`, or `.wav`/`.mp3` sample ID). Staggered list/row/token reveals apply `sfxPitchStep: 0.03..0.05` so sequences ascend musically.
2. **Voiceover Integration (`VoiceoverAdapter`):** Spoken narration enters strictly via `VoiceoverAdapter.synthesize(...)` (`FileAudioVoiceAdapter`, `MockSilentVoiceAdapter`, or `HttpTtsAdapter`), outputting `48kHz` audio + optional `wordTimings` to lock `Timeline.loadBeats(brief)`.
3. **BGM Sidechain Ducking (`bgmTracks`):** Background music plays subtly (`volume: 0.12–0.16`) with optional `end?: number | null`, `fadeIn?: number`, `fadeOut?: number` alongside `{ time, audioPath, volume, duckTo, loop }` (open-ended `end: null` ignored by `Timeline.getDuration()` when `loop: true`), and automatically ducks (`1.0 -> duckTo = 0.28`) across `[voiceStart - 0.12s, voiceEnd + 0.25s]` with soft limiter protection clamped to `[-1, 1]`.

---

## 6. Automated `VisualAuditor` & Anti-Slop Rejection Checklist

Before any AI Director or human render is accepted, `fremion audit` executes **Interface Contract 4 (`VisualAuditReport`)** (running Pass 1 `auditSceneGeometry` inside headless Chrome DOM so `#fm-math-layer` and `MathExpr.getPart()` report real `getBoundingClientRect()` bounds):

- **Pass 1 (Geometry):**
  - `clipping`: Zero visible foreground bounds outside `[0, 1920] x [0, 1080]`.
  - `safe-margin`: Text/math/plots inside `safeX=120`, `safeY=80`, and above active `rulerHeight=132`.
  - `overlap`: Pairwise foreground intersection area `<= 4 px²` unless `meta.allowOverlap: true`.
  - `negative-space`: Open obsidian area `>= 60%` (`warning` below `0.60`, `error` below `0.55`).
  - `accent-budget`: Distinct chromatic accent hues `<= 2` per frame.
- **Pass 2 (Pixel RGBA on Keyframes):**
  - `contrast`: WCAG 2.1 ratio $CR \ge 4.5$ for text/equations (`opacity >= 0.8`), $CR \ge 3.0$ for strokes/diagrams.
  - `clipping` (`check: 'edge-bleed'`): Outer `4px` perimeter free of unintended high-luminance foreground cutoffs.

### The 10 Hard Anti-Slop Rejection Rules
An AI Director output MUST be rejected and repaired if ANY of the following occur:
1. Rounded-rectangle "PowerPoint card grids" or 3-column icon bullet slides.
2. Neon purple/cyan gradients or glowing drop shadows applied indiscriminately to text blocks.
3. More than `2` chromatic accent colors in the same shot.
4. Decomposed NFD Vietnamese strings (missing `.normalize('NFC')`) or `Georgia` font fallback.
5. Simultaneous clutter violating `< 60%` negative space (showing future/past elements at full opacity instead of dimming to `0.18` or hiding).
6. Static holds exceeding `8.0s` without camera/visual progression.
7. Silent heavy camera impacts or major reveals with zero motion-coupled SFX cues.
8. `<svg><foreignObject>` KaTeX hacks onto `<canvas>` instead of `#fm-math-layer`.
9. Unbounded plots crossing vertical asymptotes (`1/x` spike artifacts) or zero-scale `squashStretch` singularities.
10. Hollow stub modules, unimplemented options, or `Math.random()` inside scene evaluation.

# ADR-020: 90-Second Flagship Living Explainer Showcase (`W5-M6`)

- **Status:** Accepted
- **Date:** 2026-12-07
- **Milestone:** Wave 5 Milestone 6 (`W5-M6`)
- **Supersedes / Extends:** [ADR-014](014-director-v2-cinema-showcase.md), [ADR-016](016-prebaked-simulation-engine.md), [ADR-017](017-kinetic-acting-visual-craft.md), [ADR-018](018-editorial-media-soundscapes.md), [ADR-019](019-automated-qa-studio-v3.md)
- **Target Deliverables:**
  - `scenes/wave5-living-explainer/scene.js`
  - `scenes/wave5-living-explainer/director-brief.json`
  - `scenes/wave5-living-explainer/captions.vtt`
  - `scenes/wave5-living-explainer/scene.timings.json`
  - `scenes/wave5-living-explainer/scene.layout.json`
  - `test/w5m6.living-explainer.test.js`
  - `test/e2e/tier4/s13-wave5-living-explainer.e2e.mjs`

---

## 1. Context & Problem Statement

Waves 1–5 established deterministic rendering (`Stage`, `Timeline`, `Camera`, `#fm-math-layer`), pre-baked `SimTrace` engines (`W5-M2`), kinetic acting & scientific primitives (`W5-M3`), offline editorial/cartographic media & adaptive audio (`W5-M4`), and automated 4-auditor QA + Studio v3 (`W5-M5`). Until now, no single production scene has exercised all Wave 5 subsystems together across a multi-act, 90-second (`5,400` frames @ `1920x1080`, `60fps`) educational narrative.

Prior showcase specs (such as the 60s `wave4-cinema-showcase`) relied on 5 sequential chapters without pre-baked physics/ABM/algorithm/neural-network simulations, kinetic character acting, 2.5D resonance chemistry, real GeoJSON cartography, WebVTT word-synced Vietnamese subtitles, or `--full` 4-auditor verification. Meanwhile, naive integration of long-form scenes commonly hits four traps:

1. **Simulation Global-Time Clamping:** `Stage.render` passes global `t = frame / fps` to `node.draw(ctx, t, stage)`. Because `AgentSim2D`, `AlgoTrace`, and `NeuralNetViz` sample `trace.sampleAtTime(t)` directly, a 15-second (`900`-frame) or 8-second (`480`-frame) simulation mounted in Act IV (`t = 45..60s`) or Act V (`t = 60..75s`) will clamp at its final frame unless explicitly driven by local act time and `SimTrace.bindSfx(..., { timeOffset })`.
2. **Telemetry & Layout Collisions:** Mounting `TimelineRuler` (`y = 948..1080`), `SubtitleTrack` (`y = 866..936`), `SourceWatermark` (top-right), and multi-panel visuals without strict vertical ceilings (`y <= 948` screen / `localY <= +305` above subtitles) triggers `VisualAuditor` safe-margin, ruler-overlap, or text-overlap errors.
3. **Monotonous Retention Pacing:** Uniform `3.0s` beats yield `beatDurationCv = 0 < 0.08`, penalizing `scoreRetentionPacing(brief)` (`0..100` integer scale).
4. **Offline Asset & Browser-Safety Drift:** Referencing unverified GeoJSON region IDs, banned fallback fonts, or non-browser-safe `node:*` imports in `scene.js` violates `AssetAuditor` and R5 Gate `G1`–`G6`.

This ADR specifies **«Từ Dao Động Đến Trí Tuệ»** (*From Oscillations & Flows to Emergent Intelligence*): a cohesive, 90-second, 6-act Vietnamese educational living explainer uniting all Wave 5 pillars under Constitutional Laws 1–6 (`AGENTS.md`).

---

## 2. Constitutional & R5 Compliance Contracts

Every file in `scenes/wave5-living-explainer/` MUST obey:

- **Determinism (Law 1):** Strict integer-frame evaluation (`fps = 60`, `width = 1920`, `height = 1080`, `durationInFrames = 5400`). Zero `Math.random()`, `Date.now()`, `requestAnimationFrame` deltas, or module-global `_nextId` counters. Seeded PRNG uses `createPrng(seed)` and `deriveSeed(baseSeed, label)` (root seed `1337`).
- **Zero Hollow Shells / Browser Safety (Laws 2 & 6):** Top-level imports in `scenes/wave5-living-explainer/scene.js` come exclusively from `../../src/index.js` (zero static `node:*`, `src/render/*`, or `src/studio/*` imports). Unrecognized easings/presets/assets fail loudly via `RenderGate`.
- **Obsidian Editorial Restraint (Law 3):**
  - Canvas base `#060608` (`PALETTE.bg`), `>= 95%` monochrome hierarchy (`#FFFFFF`, `#F5F5F7`, `#A1A1AA`, `#52525B`, `#27272A`), `>= 60%` unobstructed negative space per frame.
  - Strict chromatic budget: **`<= 2` chromatic accent hues per shot** (`#EAB308` Amber primary + `#60A5FA` Blue secondary in Acts I, II, IV, V, VI; `#EAB308` Amber + `#14B8A6` Teal in Act III).
  - Safe margins: `LAYOUT.safeX = 120`, `LAYOUT.safeY = 80`, `LAYOUT.rulerHeight = 132` (`screenY <= 948` while `TimelineRuler` is mounted).
  - Maximum continuous static hold: `<= 3.6s` (strictly `< 8.0s` constitutional cap); varied beat durations (`2.4s–3.6s`, `beatDurationCv >= 0.12`).
- **Vietnamese NFC & KaTeX (Law 4):** All Vietnamese copy, `.vtt` cues, `director-brief.json` beats, labels, and code annotations are `.normalize('NFC')`. Font stacks use strictly bundled offline assets (`Be Vietnam Pro`, `Inter`, `JetBrains Mono`, `Newsreader`, `Playpen Sans`, plus `katex` via `#fm-math-layer`); the legacy banned serif fallback is strictly prohibited everywhere.
- **Audio & Mastering Parity (Law 5):** Motion cues (`timeline.to`, `staggerTo`, `scheduleImpactFrames`, `SimTrace.bindSfx`) share seeded `generateFoleySamples()` PCM math across `OfflineMixer` and `WebAudioPlayer`. Spoken narration routes through `MockSilentVoiceAdapter` (`wordsPerMinuteVi: 380`, `inMemoryOnly: true` when no `voiceoverDir` is supplied, `autoSlackVoiceoverSchedule`), mastered to `-14.0 LUFS` (`truePeak <= -1.0 dBTP`).

---

## 3. Verified Exports & Offline Asset Inventory

All primitives, helpers, and asset references below are verified against `src/index.js` and `assets/manifest.json`:

### 3.1 Verified Browser-Safe Engine APIs (`src/index.js`)
- **Core & Composition:** `Stage`, `Timeline`, `Camera`, `Group`, `RenderGate`, `Composition`, `PALETTE`, `LAYOUT`, `TYPOGRAPHY`, `createPrng`, `deriveSeed`, `scheduleImpactFrames`
- **Director & World:** `SpatialWorld`, `CameraJourney`, `validateDirectorBrief`, `scoreRetentionPacing`, `DOMAIN_PRESETS`
- **Simulations (`SimTrace`):** `PhysicsWorld2D`, `createNewtonsCradle`, `AgentSim2D`, `AlgoTrace`, `NeuralNetViz`, `SimTrace`
- **Kinetic Acting & Craft:** `StickCharacterRig`, `SpringRibbon`, `SwingSmear`, `SmearWedge`, `FeatheredHalo`, `VectorField2D`, `computeLinearEigenmodes`, `TracedPath`, `Molecule2D`, `Iso3D`
- **Editorial, Cartographic & Typography:** `GeoMap2D`, `ArchivalMedia`, `MultiPlaneMedia`, `EditorialCallout`, `LowerThird`, `CitationBadge`, `SourceWatermark`, `SvgIcon`, `SubtitleTrack`, `parseVtt`, `formatVtt`, `StackedAreaSeries`, `CodeBlock`, `patienceDiff`, `Odometer`, `DecimalNumber`, `MathExpr`, `MathDerivation`, `TransformMatchingMath`, `Particles`, `ImpactFrameFX`, `TimelineRuler`
- **Audio & Voiceover:** `AmbientScore`, `FOLEY_PRESETS`, `MockSilentVoiceAdapter`, `autoSlackVoiceoverSchedule`

### 3.2 Verified Offline Asset IDs (`assets/manifest.json`)
- **Fonts (`assets/fonts/`):**
  - `font/be-vietnam-pro-400`, `font/be-vietnam-pro-600`, `font/be-vietnam-pro-700`
  - `font/inter-400`, `font/inter-600`, `font/inter-700`
  - `font/jetbrains-mono-400`, `font/jetbrains-mono-600`
  - `font/newsreader-400`, `font/newsreader-600`
  - `font/playpen-sans-400`, `font/playpen-sans-600`
  - `katex/*` (CSS + WOFF2 math fonts for `#fm-math-layer`)
- **Icons (`assets/icons/`, 1.5px stroke monochrome):**
  - `icon/pendulum`, `icon/book-open`, `icon/axis-xy`, `icon/molecule`, `icon/compass`, `icon/map-pin`, `icon/neural-net`
- **Archival Media (`assets/archival/`):**
  - `archival/engraved-parchment-obsidian-hd` (`../../assets/archival/engraved-parchment-obsidian-hd.png`)
  - `archival/manuscript-diagram-plate-hd` (`../../assets/archival/manuscript-diagram-plate-hd.png`)
  - `archival/scholar-silhouette-plate-hd` (`../../assets/archival/scholar-silhouette-plate-hd.png`)
- **Cartography (`assets/maps/vietnam-regions-provinces.geojson`):**
  - `map/vietnam-regions-provinces` — verified feature IDs used in Act IV: `vn_dbsh` (Đồng bằng sông Hồng), `vn_dong_nam_bo` (Đông Nam Bộ), `vn_dbscl` (Đồng bằng sông Cửu Long).

---

## 4. Spatial Geography & Persistent HUD Contract

### 4.1 Serpentine `SpatialWorld` Topology (`3 × 2` Grid)
`SpatialWorld` arranges 6 `1920×1080` zones (`gutterX: 680`, `gutterY: 720`, pitch `ΔX = 2600`, `ΔY = 1800`) connected by deterministic serpentine dashed paths and zone beacons:

| Act | Zone ID | Time Window (`s`) | Frame Range (`60fps`) | World Center `(x, y)` | Camera Transition | Chromatic Budget (`<= 2`) |
|---|---|---|---|---|---|---|
| **I** | `act1_oscillation` | `0.00 – 15.00s` | `0 – 899` | `(-2600, -900)` | Initial dwell (`zoom: 1.0`) | `#EAB308`, `#60A5FA` |
| **II** | `act2_flow` | `15.00 – 30.00s` | `900 – 1799` | `(0, -900)` | Glide `14.6–16.0s` (`easeInOutCubic`) | `#EAB308`, `#60A5FA` |
| **III** | `act3_chemistry` | `30.00 – 45.00s` | `1800 – 2699` | `(+2600, -900)` | Glide `29.6–31.0s` (`easeInOutCubic`) | `#EAB308`, `#14B8A6` |
| **IV** | `act4_society` | `45.00 – 60.00s` | `2700 – 3599` | `(+2600, +900)` | Vertical drop `44.6–46.0s` | `#EAB308`, `#60A5FA` |
| **V** | `act5_intelligence` | `60.00 – 75.00s` | `3600 – 4499` | `(0, +900)` | Reverse pan `59.6–61.0s` | `#EAB308`, `#60A5FA` |
| **VI** | `act6_synthesis` | `75.00 – 83.00s` | `4500 – 4979` | `(-2600, +900)` | Reverse pan `74.6–76.0s` | `#EAB308`, `#60A5FA` |
| **VI (Out)** | `overview_all` | `83.00 – 90.00s` | `4980 – 5399` | `(0, +40)` (`zoom: 0.225`) | Logarithmic zoom pullback `83.0–85.2s` | `#EAB308`, `#60A5FA` |

- **Overview Safe-Ceiling Proof (`zoom = 0.225` at `(0, +40)`):**
  - World X extent `[-3560, +3560]` maps to screen `[960 - 801, 960 + 801] = [159, 1761] ⊂ [120, 1800]`.
  - World Y extent `[-1440, +1440]` around camera `y = +40` maps to screen `[540 - 1480×0.225, 540 + 1400×0.225] = [207, 855] ⊂ [80, 948]` — **strictly above `TimelineRuler` (`y = 948`) and clear of `SubtitleTrack`**.

### 4.2 Persistent Screen-Locked HUD & Local Safe Zones
All persistent HUD primitives sit on `stage.hud` (`parallax: 0`):
- **`TimelineRuler` (`bottom`, `y: 948..1080`):** 6 labeled Vietnamese act markers (`I. Dao Động`, `II. Trường Dòng`, `III. Phản Ứng`, `IV. Lan Truyền`, `V. Trí Tuệ`, `VI. Hợp Nhất`), playhead accent `#EAB308`.
- **`SubtitleTrack` (`bottom-center`, `screenX: 410..1510`, `screenY: 866..936`, center-origin `y: +326..+396`):** 2-line max Vietnamese NFC caption block with `#FFFFFF` active word highlight / `#A1A1AA` upcoming tokens, reading directly from an inline VTT string exported alongside `captions.vtt` (so both Node unit tests and Chrome CDP renders work identically with zero `fetch()` network requests).
- **`SourceWatermark` (`top-right`, `screenX: 1520..1780`, `screenY: 88..126`, center-origin `x: +560..+820, y: -452..-414`):** Monochrome `>= 4.5:1` contrast badge (`FREMION · ĐẠI SỐ ĐẾN TRÍ TUỆ`).
- **World-Space Safe Envelope per Act (relative to zone center):**
  - `localX ∈ [-820, +820]`, `localY ∈ [-360, +305]` (leaves `>= 55px` clearance below `SourceWatermark` and `>= 21px` clearance above 2-line `SubtitleTrack`).

---

## 5. Local-Act Simulation Helper (`mountLocalSim`)

Because `PhysicsWorld2D`, `SpringRibbon`, `AgentSim2D`, `AlgoTrace`, and `NeuralNetViz` pass global `t` into `trace.sampleAtTime(t)` inside `draw(ctx, t, stage)`, scenes that mount baked sub-duration simulations in later acts MUST wrap local time cleanly instead of inflating every trace to `5,400` frames:

```js
export function mountLocalSim(simNode, startSec, fps = 60) {
  const startFrame = Math.round(startSec * fps);
  const origDraw = simNode.draw.bind(simNode);
  simNode.draw = (ctx, t = 0, stage = null) =>
    origDraw(ctx, Math.max(0, t - startSec), stage);
  if (typeof simNode.getAuditSubBounds === 'function') {
    const origSub = simNode.getAuditSubBounds.bind(simNode);
    simNode.getAuditSubBounds = (frame = 0, opts = {}) =>
      origSub(Math.max(0, frame - startFrame), opts);
  }
  return simNode;
}
```

And every simulation's SFX graph MUST be bound with `simNode.bindSfx(timeline, { timeOffset: startSec, autoPan: true, ... })` so audio cues align 1:1 with visual state transitions.

---

## 6. Six-Act Architecture & Collision-Free Scene Specification

Each act contains 5 voice/visual beats (`30` beats total across `90.0s`) with varied durations (`2.4s – 3.6s`, `beatDurationCv >= 0.12`, zero static holds `> 3.6s`):

### Act I — `act1_oscillation`: Dao Động & Cộng Hưởng (`0.0s – 15.0s`, Frames `0 – 899`)
- **Theme:** Energy conservation and coupled momentum transfer from a deterministic pendulum/Newton's cradle to human kinetic timing.
- **Spatial Placement (Zone Center `(-2600, -900)`):**
  - **Left Physics Stage (`localX: -720..-240, localY: -260..+160`):** `PhysicsWorld2D` (`a1_physics`, `createNewtonsCradle({ count: 5, releaseCount: 1, radius: 22, length: 190, restitution: 1.0, durationInFrames: 900, seed: deriveSeed(1337, 'act1_cradle') })`) + `addColliderFromNode(a1_plate)`. `bindSfx(timeline, { timeOffset: 0, types: ['collision', 'bounce'], presetMap: { collision: 'impact', bounce: 'tick' }, autoPan: true })`.
  - **Center-Left Character (`localX: -215..-65, localY: -30..+175`):** `StickCharacterRig` (`a1_rig`, `height: 190`, `showAccentBand: true`, `headLookAt` tracking lead bob) executing `walkAlongCurve` (`0.6–3.4s`) -> `anticipateAndStrike` (`3.8–5.6s`) -> `poseLayers` (`speaking` additive + `pointing` weighted).
  - **Attached Kinetic Accessories (`meta: { allowOverlap: true }`):** `SpringRibbon` (`a1_scarf`, `segments: 10`, pinned to neck/shoulder joint, `durationInFrames: 900`), `PropSocket` baton (`a1_wand`, `attachProp`), `SwingSmear` (`a1_smear`, `limb: 'handR'`), `FeatheredHalo` (`a1_halo`) pulsing on impact bob.
  - **Right Column (Non-Overlapping Vertical Stack, `localX: +40..+740`):**
    - `EditorialCallout` (`a1_callout`, `x: +390, y: -225, width: 640`, `icon: 'pendulum'`, `kickerColor: '#D4D4D8'`).
    - `MathExpr` (`a1_eq`, `x: +390, y: -25`, `#fm-math-layer`, `\ddot{\theta} + \frac{g}{L}\sin\theta = 0`).
    - `DecimalNumber` (`a1_energy`, `x: +210, y: +125`, `#EAB308`, `E = 1.000 J`) + `CitationBadge` (`a1_cite`, `x: +545, y: +125`, `icon: 'book-open'`, `Huygens · 1673`).
- **Beat Cadence (`5` beats = `15.0s`):** `2.6s`, `3.2s`, `2.8s`, `3.6s`, `2.8s`.

### Act II — `act2_flow`: Trường Vector & Giá Trị Riêng (`15.0s – 30.0s`, Frames `900 – 1799`)
- **Theme:** Continuous phase-space flows, Line Integral Convolution (LIC), eigenmodes, and 3D analytic conic sections.
- **Spatial Placement (Zone Center `(0, -900)`):**
  - **Header Anchor (`localX: -720, localY: -340`):** `SvgIcon` (`a2_icon`, `icon/axis-xy`, `size: 28`) + NFC label (`Không gian pha 2D`).
  - **Left Flow Stage (`localX: -730..-90, localY: -290..+190`):** `VectorField2D` (`a2_vfield`, `x: -410, y: -35, width: 620, height: 460`, `showLic: true`, `showParticleRibbons: true`, `showEigenmodes: true`, `monochromeBackdrop: true`, `computeLinearEigenmodes` spiral sink, `particleColor: '#EAB308'`, `eigenPosColor: '#60A5FA'`, `eigenNegColor: '#EAB308'`, `streamColor: '#60A5FA'`) + overlaid `TracedPath` (`a2_orbit`, `meta: { allowOverlap: true }`).
  - **Right 3D + Equation Stack (`localX: +40..+720`):**
    - `Iso3D` (`a2_iso`, `x: +380, y: -150, shape: 'cone', size: 205, shadingMode: 'smooth'`, `slicePlanes: [{ id: 's1', sliceY: 0.15, sliceTilt: 0.35, sliceColor: '#EAB308' }]`, `intersections: [{ id: 'ix1', kind: 'plane-cone', plane: { normal: [0.3, 0.88, 0.36], d: 0.1 }, color: '#60A5FA', hiddenColor: '#52525B', strokeWidth: 2.2 }]`).
    - `TransformMatchingMath` (`a2_tmath`, `x: +380, y: +150`, `#fm-math-layer`, `\dot{\mathbf{x}} = \mathbf{A}\mathbf{x}` morphing to `\mathbf{A}\mathbf{v}_i = \lambda_i\mathbf{v}_i`, plus mid-Act-II `ping` SFX at `24.5s`).
- **Beat Cadence (`5` beats = `15.0s`):** `3.0s`, `2.5s`, `3.4s`, `2.7s`, `3.4s`.

### Act III — `act3_chemistry`: Cộng Hưởng Phân Tử (`30.0s – 45.0s`, Frames `1800 – 2699`)
- **Theme:** Discrete geometric symmetries and electron-pushing dynamics inside conjugated aromatic molecules.
- **Spatial Placement (Zone Center `(+2600, -900)`, Accents `#EAB308` + `#14B8A6`):**
  - **Left Molecule Stage (`localX: -700..-80, localY: -280..+200`):** `Molecule2D` (`a3_mol`, `x: -390, y: -40, width: 620, height: 480`, `depthShading: true`, `resonanceBrackets: [...]`, `curvedArrows: [...]` with staggered `drawProgress` `0 -> 1` in `evaluate()`, `#14B8A6` pi-delocalization + `#EAB308` active electron arrow) + `FeatheredHalo` (`a3_halo`, `meta: { allowOverlap: true }`).
  - **Right Editorial + Derivation Stack (`localX: +40..+740`):**
    - `EditorialCallout` (`a3_callout`, `x: +390, y: -205, width: 640`, `icon: 'molecule'`, accent `#14B8A6`, `kickerColor: '#D4D4D8'`).
    - `MathDerivation` (`a3_deriv`, `x: +390, y: +75`, `#fm-math-layer`, 3-line Boltzmann/resonance free-energy steps `\Delta G = \Delta H - T\Delta S`).
- **Beat Cadence (`5` beats = `15.0s`):** `2.6s`, `3.5s`, `2.9s`, `2.6s`, `3.4s`.

### Act IV — `act4_society`: Bản Đồ & Lan Truyền Tác Nhân (`45.0s – 60.0s`, Frames `2700 – 3599`)
- **Theme:** Coupling local microscopic rules to macroscopic geographic contagion across Vietnam.
- **Spatial Placement (Zone Center `(+2600, +900)`, Accents `#EAB308` + `#60A5FA`):**
  - **Persistent Left Cartographic Stage (`localX: -700..-100, localY: -295..+225`):** `GeoMap2D` (`a4_vietnam_map`, `x: -400, y: -45, width: 580, height: 490`, `src: '../../assets/maps/vietnam-regions-provinces.geojson'`, `layers: ['region', 'river', 'city']`, `autoFitBounds: true`, `highlightRegions: ['vn_dbsh', 'vn_dong_nam_bo', 'vn_dbscl']`, `#60A5FA` highlight / `#EAB308` pulse markers).
  - **Right Stage Phase A (`45.0s – 51.8s`, Frames `2700 – 3107`):**
    - `MultiPlaneMedia` (`a4_mpm`, `x: +380, y: -150, width: 580, height: 230`, `parallaxStrength: 0.012`, `strictAsset: true`, `strictOffline: true`, 3 planes from `engraved-parchment-obsidian-hd.png`, `manuscript-diagram-plate-hd.png`, `scholar-silhouette-plate-hd.png`).
    - `LowerThird` (`a4_lower_third`, `x: +380, y: +70, width: 560`, `icon: 'map-pin'`) + `CitationBadge` (`a4_cite`, `x: +380, y: +195`, `icon: 'compass'`, `Việt Nam · 3 vùng trọng điểm`).
    - At `t = 51.1s – 51.55s`, `a4_mpm`, `a4_lower_third`, and `a4_cite` fade to `opacity: 0` (`visible = false` at `t >= 51.52s`) before Phase B nodes mount.
  - **Right Stage Phase B (`52.0s – 60.0s`, Frames `3120 – 3599`):**
    - `AgentSim2D` (`a4_agents`, `x: +380, y: -140, width: 580, height: 265`, `mode: 'sir'`, `agentCount: 180`, `durationInFrames: 480`, `seed: deriveSeed(1337, 'act4_sir')`, `primaryColor: '#F5F5F7'`, `accentColor: '#EAB308'`, `secondaryAccentColor: '#60A5FA'`, `mutedColor: '#52525B'`, `stateColors: ['#60A5FA', '#EAB308', '#A1A1AA']`, `stateLabels: ['Khỏe', 'Nhiễm', 'Hồi phục']`, wrapped via `mountLocalSim(a4_agents, 52.0)` + `bindSfx(timeline, { timeOffset: 52.0 })`).
    - `StackedAreaSeries` (`a4_stacked`, `x: +380, y: +135, width: 580, height: 185`, `labels: ['Khỏe', 'Nhiễm', 'Hồi phục']`, `colors: ['#60A5FA', '#EAB308', '#A1A1AA']`, `normalize: true`, `showPlayhead: true`, zero overlap with `AgentSim2D` or `SubtitleTrack`).
- **Beat Cadence (`5` beats = `15.0s`):** `3.2s`, `3.6s`, `2.4s`, `3.2s`, `2.6s`.

### Act V — `act5_intelligence`: Thuật Toán & Mạng Nơ-Ron (`60.0s – 75.0s`, Frames `3600 – 4499`)
- **Theme:** Deterministic graph search (`A*`) contrasted with gradient-based representation learning on non-linear manifolds.
- **Spatial Placement (Zone Center `(0, +900)`, Accents `#EAB308` + `#60A5FA`):**
  - **Left Search & Code Column (`localX: -730..-90`):**
    - `AlgoTrace` (`a5_astar`, `x: -410, y: -155, width: 640, height: 350`, `algorithm: 'astar'`, `cols: 8, rows: 4`, `durationInFrames: 900`, `framesPerStep: 10`, `seed: deriveSeed(1337, 'act5_astar')`, `accentColor: '#EAB308'`, `secondaryColor: '#60A5FA'`, wrapped via `mountLocalSim(a5_astar, 60.0)` + `bindSfx(timeline, { timeOffset: 60.0, pitchMode: 'pentatonic' })`).
    - `CodeBlock` (`a5_code`, `x: -410, y: +135, width: 640`, 4-line Vietnamese/JS heuristic block transitioning via `patienceDiff` at `66.2s`, `#EAB308`/`#60A5FA` highlights).
  - **Right Neural Column (`localX: +70..+730`):**
    - `SvgIcon` (`a5_nn_icon`, `x: +100, y: -275`, `icon: 'neural-net'`, `size: 28`) + `MathExpr` (`a5_loss_eq`, `x: +425, y: -265`, `#fm-math-layer`, `\theta_{t+1} = \theta_t - \eta\nabla_\theta\mathcal{L}`).
    - `NeuralNetViz` (`a5_nn`, `x: +400, y: +45, width: 640, height: 370`, `dataset: 'spiral'`, `layers: [2, 6, 6, 1]`, `activation: 'tanh'`, `optimizer: 'adam'`, `durationInFrames: 900`, `stepsPerFrame: 4`, `heatmapAlpha: 0.36`, `seed: deriveSeed(1337, 'act5_nn')`, `positiveColor: '#60A5FA'`, `negativeColor: '#EAB308'`, wrapped via `mountLocalSim(a5_nn, 60.0)` + `bindSfx(timeline, { timeOffset: 60.0 })`).
- **Beat Cadence (`5` beats = `15.0s`):** `2.8s`, `3.4s`, `2.5s`, `3.5s`, `2.8s`.

### Act VI — `act6_synthesis`: Hợp Nhất Tất Định (`75.0s – 90.0s`, Frames `4500 – 5399`)
- **Theme:** Unifying differential equations, vector flows, molecular kinetics, social contagion, and neural gradients under deterministic integer-frame evaluation, pulling back to reveal the complete 6-world serpentine atlas.
- **Spatial Placement (Zone Center `(-2600, +900)` -> Overview `(0, +40, zoom: 0.225)`):**
  - **Close-Up Synthesis (`75.0s – 83.0s`, Frames `4500 – 4979`):**
    - `ArchivalMedia` (`a6_archival`, `x: -430, y: -45, width: 540, height: 400`, `src: '../../assets/archival/manuscript-diagram-plate-hd.png'`, `grayscale: true`, `vignette: true`, `vignetteStrength: 0.32`, `strictAsset: true`, `strictOffline: true`, `renderGate: ctx.renderGate`).
    - `TransformMatchingMath` (`a6_unified_eq`, `x: +360, y: -150`, `#fm-math-layer`, `\mathbf{S}_{n+1} = \Phi(\mathbf{S}_n, \Delta t)`) + `Odometer` (`a6_frame_counter`, `x: +360, y: +110`, `integerDigits: 4`, `#EAB308`, counting `0000` -> `5400`).
    - Impact climax at `t = 80.5s`: `scheduleImpactFrames(timeline, a6_impact, { at: 80.5, durationFrames: 4, hitStopFrames: 4, sfx: { preset: 'impact', volume: 0.32 } })` + `ImpactFrameFX` (`startFrame: 4830, durationFrames: 4`) + `Particles` (`a6_particles`, `count: 42`, `#EAB308`, `meta: { allowOverlap: true }`).
  - **Overview Pullback (`83.0s – 90.0s`, Frames `4980 – 5399`):**
    - `CameraJourney` glides smoothly (`83.0s – 85.2s`, `easeInOutCubic`) to `(0, +40, zoom: 0.225)` and holds a gentle final synthesis dwell (`85.2s – 90.0s`, accompanied by final animated zone beacon pulses & `Odometer` completion so no static visual freeze exceeds `3.6s`).
- **Beat Cadence (`5` beats = `15.0s`):** `2.8s`, `2.6s`, `3.1s`, `3.5s`, `3.0s`.

---

## 7. Audio Score, Foley & Voiceover Mastering Spec

1. **`AmbientScore`:** Deterministic harmonic bed across `90.0s` (`bpm: 84`, `seed: deriveSeed(1337, 'ambient')`), modulating tension curve smoothly across Acts I–VI: `0.25` (Act I curiosity) -> `0.45` (Act II flow) -> `0.55` (Act III molecular) -> `0.78` (Act IV epidemic surge) -> `0.88` (Act V optimization climb) -> `0.40` (Act VI serene synthesis resolve).
2. **`FOLEY_PRESETS` & `SimTrace.bindSfx`:**
   - Camera glides between acts trigger subtle `whoosh` cues with `autoPan` matching trajectory direction.
   - `PhysicsWorld2D` collisions (`impact` / `tick`), `AgentSim2D` infection bursts (`chime` / `ping` throttled), `AlgoTrace` node expansions & path completion (`pentatonic` mode), `NeuralNetViz` epoch milestones, and `scheduleImpactFrames` climax (`subDrop` + `impact`) use deterministic `Mulberry32` synthesis with spatial `pan` and `reverb: 'studioHall'`.
3. **Voiceover (`MockSilentVoiceAdapter` + `autoSlackVoiceoverSchedule`):**
   - `30` calibrated Vietnamese NFC beats matching `director-brief.json` and `captions.vtt`, paced at `380` Vietnamese syllables/min (`wordsPerMinuteVi: 380`, ~190 compound words/min, `beatDurationCv >= 0.12`, no beat `> 3.6s`, `truncCount: 0`, `inMemoryOnly: true` when no `voiceoverDir` is supplied), mastered via `--lufs -14 --true-peak -1`.

---

## 8. Sidecar, Render & Automated QA Contracts

### 8.1 Sidecar Files (`scenes/wave5-living-explainer/`)
- **`director-brief.json`:** Schema-valid (`validateDirectorBrief`) brief with `domain: 'mathematics'`, `totalDurationSec: 90`, `30` NFC beats (`CV >= 0.12`, `maxStaticHoldSec <= 3.6`), and `scoreRetentionPacing(brief) >= 85` (Grade `B` threshold `>= 75`, target Grade `A >= 88` on the `0..100` integer scale).
- **`captions.vtt`:** Companion WebVTT file (`WEBVTT`) storing identical NFC Vietnamese cues & inline `<HH:MM:SS.mmm>` word timestamps; `scene.js` embeds the same VTT string via `SubtitleTrack({ vtt, ... })` so zero runtime network/disk fetch is needed inside headless Chrome.
- **`scene.timings.json` & `scene.layout.json`:** Studio v3 timing and spatial layout override sidecars validated by `validateTimingsSidecar` / `validateLayoutSidecar`, matching `resolveSidecarPath('scenes/wave5-living-explainer/scene.js', 'timings' | 'layout')`.

### 8.2 Render & Export Contract
```bash
node bin/fremion.js render scenes/wave5-living-explainer/scene.js \
  --out scenes/wave5-living-explainer/output.mp4 \
  --crf 22 --concurrency 1 --chunks --chunk-frames 180
```
- **Target Artifact:** `1920x1080`, `60.0 fps`, exact `90.0s` (`5,400` frames), `H.264 yuv420p` + `AAC 48kHz stereo`, file size **`< 45 MB`**.
- **Proxy Fast-Iteration Check:** `--proxy 0.5 --format jpeg --quality 80` renders identical `SimTrace` positions at half resolution for layout/timing review.

### 8.3 Full 4-Auditor & E2E Acceptance Gates
Running:
```bash
node bin/fremion.js audit scenes/wave5-living-explainer/scene.js --full --mp4 scenes/wave5-living-explainer/output.mp4
```
MUST pass with `0` errors across all four auditors:
1. **`VisualAuditor`:** `negativeSpaceRatio >= 0.60`, `0` unintended node overlaps (`meta: { allowOverlap: true }` strictly scoped to attached scarf/wand/smear/halo/orbit/particles), `0` safe-margin or `TimelineRuler` (`y > 948`) breaches, `contrastRatio >= 4.5:1` on text, `<= 2` chromatic accent hues per shot, and `0` `spatial-pan-midflight-occlusion` / `spatial-pan-landing-clip` / `spatial-pan-dangling-label` violations.
2. **`AudioAuditor`:** `0` sample clipping, integrated loudness `-14.0 +/- 1.5 LUFS`, true peak `<= -1.0 dBTP`, motion-cue parity verified, `0` silent gaps `> 8s`.
3. **`SimAuditor`:** `0` `NaN`/`Infinity` trace samples, all channel/coord/conservation bounds satisfied, identical `SimTrace.computeHash()` across consecutive bakes.
4. **`AssetAuditor`:** 100% SHA-256 verified offline assets from `assets/manifest.json`, `0` remote URLs, `0` banned font references, 100% NFC glyph coverage across bundled WOFF2 fonts.

### 8.4 Test Targets
- **`test/w5m6.living-explainer.test.js`:** Deterministic unit/integration suite validating `Composition.fromScene` (`5,400` frames, `60fps`), `director-brief.json` (`validateDirectorBrief` + `scoreRetentionPacing >= 85`), `SimTrace.computeHash()` invariance across two fresh setups, `mountLocalSim` local-frame offset behavior in Acts IV & V, zero banned strings/remote URLs, and full headless 4-auditor `--full` pass.
- **`test/e2e/tier4/s13-wave5-living-explainer.e2e.mjs`:** Opaque-box Studio + CLI E2E test launching `fremion` CLI/Studio on `scenes/wave5-living-explainer/scene.js`, checking `#fm-math-layer` KaTeX rendering, `SpatialMinimap` 6-zone navigation, `DopeSheet` scrubbing across Acts I–VI, zero console/page errors, and zero Chrome/temp leaks.

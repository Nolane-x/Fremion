# ADR-019: Full-Stack Automated QA Suite v2 & Browser Studio v3 (`W5-M5`)

- **Status:** Accepted
- **Wave:** Wave 5 — Milestone 5 (`W5-M5`)
- **Parent Research:** [WAVE5_DEEP_RESEARCH.md](../WAVE5_DEEP_RESEARCH.md) (§4 Milestone Matrix / `W5-M5`)
- **Target File(s):**
  - **Track 5A (QA Suite v2):** `src/qa/audio-auditor.js`, `src/qa/sim-auditor.js`, `src/qa/asset-auditor.js`, `src/qa/visual-auditor.js`
  - **Track 5B (Studio v3 & Preview Parity):** `src/audio/webaudio-player.js`, `src/studio/server.js`, `src/studio/ui/{index.html,studio.js,studio.css,stage-gizmo.js,dope-sheet.js,spatial-minimap.js}`
  - **Track 5C (CLI, Headless Renderer & Barrel):** `bin/fremion.js`, `src/render/headless-renderer.js`, `src/index.js`, `test/index.barrel.test.js`, `test/w5m5.integration.test.js`
- **Dependencies:** [ADR-012](./012-broadcast-audio-spatial-soundscape.md) (Broadcast Audio & Spatial Soundscape), [ADR-013](./013-generator-dsl-studio-v2.md) (Generator DSL & Studio v2), [ADR-014](./014-director-v2-cinema-showcase.md) (`SpatialWorld` & `CameraJourney`), [ADR-015](./015-cinema-polish-layout-metadata.md) (Cinema Polish & Layout Metadata), [ADR-016](./016-prebaked-simulation-engine.md) (`SimTrace` & Sim nodes), [ADR-017](./017-kinetic-acting-visual-craft.md) (Kinetic Acting & Visual Craft), [ADR-018](./018-editorial-media-soundscapes.md) (`AssetRegistry`, `manifest-verifier.js`, `OfflineMixer`, `measureLoudnessLufs`, `measureTruePeak`, `applyTruePeakLimiter`, `masterAudioBuffer`, `VoiceoverAdapter`), [ROADMAP.md](../ROADMAP.md) (R5 Entry Gates G1–G6)

---

## 1. Context, Codebase Audit & R5 Architectural Invariants

Wave 5 Milestones 1 through 4 expanded Fremion across three major pillars: pre-baked deterministic simulation (`SimTrace`, `PhysicsWorld2D`, `AgentSim2D`, `AlgoTrace`, `NeuralNetViz`), continuous 2D spatial camera choreography (`SpatialWorld`, `CameraJourney`), and offline media/soundscape mastering (`AssetRegistry`, `manifest-verifier.js`, `AmbientScore`, `OfflineMixer`, `loudness.js`, `ArchivalMedia`, `MultiPlaneMedia`, `GeoMap2D`).

A codebase audit of the current `W5-M4` baseline identifies five concrete verification and authoring gaps that `W5-M5` closes:

1. **QA coverage stops at geometry and pixels:** `src/qa/visual-auditor.js` runs Pass 1 (`auditSceneGeometry`, `auditVisualMomentum`) and Pass 2 (`auditCanvasPixels`, `auditRenderedFrames`), but no automated gate verifies rendered audio loudness/peaks/VO overlaps/A-V sync, simulation numeric stability/conservation/seek-invariance, or offline asset integrity and Vietnamese NFC font coverage.
2. **Visual audit blind spots on compound nodes and `CameraJourney` flights:** Twelve primitives and sim nodes now implement `getAuditSubBounds(frame, opts)`, and `auditSceneGeometry()` maps sub-bounds (`[L1617-1668]`), checks clipping and safe margins, and skips sibling sub-bounds from the same parent in pairwise overlap (`[L1829-1876]`). However, it lacks a dedicated compound sub-bound analyzer (`auditCompoundSubBounds`) to catch non-intentional intra-component collisions (e.g., overlapping labels/panels inside cards or HUDs) without false-positiving on intentionally overlapping geometry (`SpringRibbon` segments, `PhysicsWorld2D` bodies/colliders, `Molecule2D` atom-charge/arrow overlays). Likewise, `CameraJourney` camera flights move elements dynamically across frame borders during `flightDuration`, requiring `auditSpatialPanWindows` to distinguish transient mid-flight crossings from stationary hold/landing margin violations.
3. **Browser Studio preview loudness mismatch:** `OfflineMixer` applies ITU-R BS.1770-4 loudness normalization (`DEFAULT_TARGET_LUFS = -14.0`, `DEFAULT_TRUE_PEAK_DB = -1.0`, `DEFAULT_MIXER_CEILING = 0.985`), whereas `src/audio/webaudio-player.js` routes `masterGain` directly to `ctx.destination` without preview loudness normalization or peak limiting.
4. **Authoring latency & Studio v2 missing spatial/layout controls:** `src/studio/server.js` supports timeline marker/easing patches and Excalidraw round-trips, but lacks `<scene>.layout.json` / `<scene>.timings.json` sidecar persistence, CSRF protection on new mutating endpoints, debounced `fs.watch` hot-reload, direct canvas `StageGizmo` manipulation, a `DopeSheet` strip, a `SpatialWorld` minimap, and proxy-resolution live scrubbing.
5. **CLI orchestration gap:** `bin/fremion.js audit` currently executes only visual QA; `render` and `audit` do not yet accept `--timings <path>` or auto-apply `<scene>.layout.json` / `<scene>.timings.json` sidecars with cache invalidation in `src/render/headless-renderer.js`.

### 1.1 Disjoint Track Ownership & Zero-Conflict Boundaries

To enable parallel execution across three disjoint implementation tracks with zero merge conflicts:

| Track | Exclusively Owned Files | Strictly Forbidden Files |
| :--- | :--- | :--- |
| **Track 5A — QA Suite v2** | `src/qa/audio-auditor.js`, `src/qa/sim-auditor.js`, `src/qa/asset-auditor.js`, `src/qa/visual-auditor.js` (+ unit tests in `test/qa.w5m5.test.js`) | `src/studio/*`, `src/audio/*`, `bin/fremion.js`, `src/render/*`, `src/index.js` |
| **Track 5B — Studio v3 & Preview Parity** | `src/audio/webaudio-player.js`, `src/studio/server.js`, `src/studio/ui/{index.html,studio.js,studio.css,stage-gizmo.js,dope-sheet.js,spatial-minimap.js}` (+ unit tests in `test/studio.v3.test.js`) | `src/qa/*`, `bin/fremion.js`, `src/render/*`, `src/index.js` |
| **Track 5C — CLI, Renderer & Barrel** | `bin/fremion.js`, `src/render/headless-renderer.js`, `src/index.js`, `test/index.barrel.test.js`, `test/w5m5.integration.test.js` | Track 5A / Track 5B internals (consumes public exports only) |

### 1.2 Shared Constitutional Invariants

- **100% Browser-Safe Core Barrel (`src/index.js`):** All three new QA modules (`src/qa/audio-auditor.js`, `src/qa/sim-auditor.js`, `src/qa/asset-auditor.js`) MUST contain zero static `node:*` imports, zero imports from `src/render/*` or `src/studio/*`, and zero static imports of `src/assets/manifest-verifier.js` (checked explicitly by `test/index.barrel.test.js`). Any optional Node-only disk verification inside `src/qa/asset-auditor.js` MUST be dynamically gated at runtime via `typeof process !== 'undefined' && Boolean(process.versions?.node)` using `await import('../assets/manifest-verifier.js')` or `process.getBuiltinModule?.('node:fs/promises')`.
- **Determinism & Loud Failures:** Zero `Math.random()`, zero `Date.now()`, zero wall-clock `dt` accumulators in `src/`, `bin/`, or `scenes/`. Malformed inputs throw `TypeError` or `RangeError` loudly rather than coercing silently.
- **Vietnamese NFC & Editorial Typography:** All user-facing strings use `.normalize('NFC')`. Bundled fonts (`@fontsource/be-vietnam-pro`, `@fontsource/inter`, `@fontsource/jetbrains-mono`, `katex`) remain offline under `assets/`; no legacy serif fallback lacking Vietnamese diacritics may ever appear in CSS, UI, or docs.
- **Voiceover & Privacy Hygiene:** Narration routes strictly through `VoiceoverAdapter` abstractions (`MockSilentVoiceAdapter`, `FileAudioVoiceAdapter`, `HttpTtsAdapter`). Zero local machine paths or private external tool identifiers.

---

## 2. Track 5A — Full-Stack Automated QA Suite v2 (`src/qa/*`)

All QA auditors return a standardized, JSON-serializable report envelope so `bin/fremion.js audit --full` and Browser Studio can aggregate results uniformly:

```ts
interface QaAuditReport {
  auditor: 'audio' | 'sim' | 'asset' | 'visual';
  passed: boolean;           // true iff errors.length === 0
  errors: QaViolation[];     // severity: 'error'
  warnings: QaViolation[];   // severity: 'warning'
  metrics: Record<string, unknown>;
}
```

### 2.1 `src/qa/audio-auditor.js` (100% Browser-Safe)

Exports `AudioAuditor`, `auditAudioMix(buffersOrSamples, graph, opts)`, and `auditAudioGraph(timelineOrGraph, opts)`.

#### Inputs & Validation (`TypeError` / `RangeError`)
- `buffersOrSamples`: Accepts either `{ left: Float32Array, right?: Float32Array, sampleRate?: number, durationSec?: number }` (matching `OfflineMixer.mix()` output), `{ samples: Float32Array, sampleRate?: number }`, or a multi-channel `Float32Array` buffer object.
  - Non-object / `null` / missing typed arrays throw `TypeError`.
  - Mismatched `left.length !== right.length`, non-finite `sampleRate <= 0`, or invalid finite numeric options (`targetLufs`, `lufsTolerance`, `maxTruePeakDb`, `avSyncToleranceSec`) throw `RangeError`.
- `graph` (optional in `auditAudioMix`, required in `auditAudioGraph`): Either a `Timeline` instance (`timeline.fps`, `timeline.getDuration()`, `timeline.voiceTracks`, `timeline.beats`, `timeline.bgmTracks`, `timeline.ambientScores`) or a serialized `AudioEventGraph` returned by `timeline.toAudioEventGraph()` (`{ durationSec, sampleRate, channels, sfxEvents, voiceTracks, bgmTracks, ambientScores, reverb? }`, optionally augmented via `opts.beats` / `graph.beats` since `toAudioEventGraph()` omits `beats`, `voiceTracks[].durationSec`, and `voiceTracks[].beatId`). Invalid shapes throw `TypeError`.

#### Audited Rules & Thresholds

| Check | Metric / API Used | Pass / Warn / Error Rule |
| :--- | :--- | :--- |
| **Dead-Air / Silent Mix** | `measureLoudnessLufs(stereo, { sampleRate })` | If mix is digital silence (`lufs === -Infinity` or RMS `<= 1e-7`) and `!opts.allowSilence`, emit `'error'` (`audio-silent-mix`). |
| **Integrated Loudness** | `measureLoudnessLufs(stereo, { sampleRate })` | Target `targetLufs = -14.0` (`DEFAULT_TARGET_LUFS`), tolerance `lufsTolerance = 1.0` LU. Deviation `> lufsTolerance` when non-silent emits `'error'` (`audio-lufs-out-of-range`) unless `opts.strictLoudness === false` (downgrades to `'warning'`). |
| **True Peak Headroom** | `measureTruePeak(stereo, { sampleRate })` (unconditional 4x sinc oversampling) | `truePeakDb > -0.3` emits `'error'` (`audio-true-peak-severe`); `-1.0 < truePeakDb <= -0.3` (above `DEFAULT_TRUE_PEAK_DB = -1.0`) emits `'warning'` (`audio-true-peak-hot`) or `'error'` if `opts.strictTruePeak === true`. |
| **Int16 Clipping** | Sample peak `max(abs(L), abs(R))` | Any sample `>= 1.0` (or `NaN`/`Infinity`) emits `'error'` (`audio-sample-clipping` / `audio-non-finite-sample`). |
| **VO Beat Overlaps** | `validateVoiceoverSchedule(voiceTracks, beats, opts)` (when `Timeline` or `opts.beats` + `durationSec` are supplied), plus direct `[startSec, startSec + durationSec]` interval checks | Any overlap or insufficient breathing gap flagged by `validateVoiceoverSchedule` emits `'error'` (`audio-vo-overlap`); plain graphs without `beats` or `durationSec` skip beat-grid validation cleanly without false failures. |
| **Ambient / BGM Clipping Risk** | Summed concurrent active `bgmTracks` + `ambientScores` + `sfxEvents` gain per time slice | Peak concurrent bed gain `> 1.25` without ducking or negative/non-finite gain emits `'warning'` (`audio-bed-clipping-risk`) / `'error'` (`audio-invalid-gain`). |
| **A/V Duration Sync** | `avSyncDelta = actualDurationSec - expectedDurationSec` | When `expectedDurationSec` (or `timeline.getDuration()`) is provided and `Math.abs(avSyncDelta) > avSyncToleranceSec` (default `0.10`s), emits `'error'` (`audio-av-sync-drift`). |

`AudioAuditor` wraps these in a configurable class instance (`new AudioAuditor(defaultOpts)` with `.auditMix(...)`, `.auditGraph(...)`, `.audit(buffersOrSamples, graph, opts)`).

---

### 2.2 `src/qa/sim-auditor.js` (100% Browser-Safe)

Exports `SimAuditor` and `auditSimulations(stageOrNodes, opts)`.

#### Node Discovery
Walks `Stage` recursively starting from `stage.root` and `stage.hud` (including nested `.children` and compound child containers such as `MultiPlaneMedia._planeNodes`) or an array/iterable of `Node` instances and selects every simulation/trace-backed node:
- Built-in types: `PhysicsWorld2D`, `AgentSim2D`, `AlgoTrace`, `NeuralNetViz`, `SpringRibbon`.
- Duck-typed custom nodes exposing `.trace instanceof SimTrace` or `.getTrace?.()` returning a `SimTrace`-compatible object (`{ frameCount, entityCount, stride, channels, data, validate(), sampleAtFrame(), computeHash() }`).
- Passing `null`/non-object or non-iterable `stageOrNodes` throws `TypeError`. If zero sim nodes exist and `opts.requireSimNodes === true`, emit `'error'`; otherwise pass cleanly with `metrics.simNodeCount = 0`.

#### Audited Rules & Checks

1. **Numeric Integrity (`trace.validate()`):**
   - Calls `trace.validate()` across the entire baked `Float32Array` buffer (`frameCount * entityCount * stride`).
   - Any `nonFiniteCount > 0` (`NaN`, `±Infinity`) emits `'error'` (`sim-non-finite-trace`) citing `firstNonFinite` (`{ frame, entity, channel, value }`).
2. **Physical, Population & Channel Bounds:**
   - Validates finite world coordinates against configurable bounds (`opts.maxCoord = 1e5`), finite/positive masses or radii where present in metadata/channels, and `NaN`-free `events`.
   - **Probability / Normalized Channels:** Any channel matching explicit probability/normalized semantics (e.g., `NeuralNetViz` `accuracy` / `p0..pK`, channels whose metadata declares `range: [0, 1]`, or explicit `opts.channelBounds[channelName] = [min, max]`) must stay within `[min - epsilon, max + epsilon]` (`epsilon = opts.tolerance ?? 1e-4`), otherwise emitting `'error'` (`sim-channel-out-of-bounds`). Node-specific sentinel values (such as `AlgoTrace` graph mode storing `-1` for unreachable `gCost`/`fCost`, `state` in `[0, 4]`, or heap `present` in `{0, 1}`) are respected cleanly and not misflagged.
   - **Conservation Laws (configurable tolerances):**
     - `AgentSim2D` (`mode === 'market'`): Sums wealth channel **`'value'`** (`AGENT_SIM_CHANNELS = ['x', 'y', 'vx', 'vy', 'value']`) across all entities at frame `0` (`W0`) and every sampled frame (`Wt`). If `Math.abs(Wt - W0) > Math.max(1e-3, W0 * (opts.conservationTolerance ?? 1e-4))`, emits `'error'` (`sim-conservation-violation`).
     - Custom conservation invariants via `opts.conserveChannels` (`string[]`) or `node.auditConservation?.()` hook.
3. **Deterministic Seek-Invariance (`SimTrace.computeHash()`):**
   - Verifies exact seek invariance using the `0 -> N -> M -> N` pattern (`M > N`, default `N = Math.floor(frameCount * 0.25)`, `M = Math.min(frameCount - 1, Math.floor(frameCount * 0.85))`):
     - Samples `trace.sampleAtFrame(0)`, `trace.sampleAtFrame(N)`, `trace.sampleAtFrame(M)`, then `trace.sampleAtFrame(N)` again.
     - Re-verifies sampled Float32 vectors at `N` match bit-for-bit (`Object.is` / exact equality) AND `trace.computeHash()` matches before and after non-monotonic seeking (plus `node.bake?.()` hash stability when `opts.verifyRebake === true`, verifying two independent `bake()` calls with the same seed yield identical `computeHash()`).
     - Any mismatch emits `'error'` (`sim-seek-non-deterministic` / `sim-rebake-non-deterministic`).

---

### 2.3 `src/qa/asset-auditor.js` (100% Browser-Safe)

Exports `AssetAuditor` and `auditAssets(opts)`.

#### Browser-Safe Design Guarantee
`src/qa/asset-auditor.js` MUST NEVER statically import `node:*` modules or `../assets/manifest-verifier.js`.
- **Stage / Registry Inspection (runs identically in Browser & Node):**
  - Accepts `opts = { stage, manifest, registry, assetsDir, rootDir, checkDisk, checkFonts, fontCssPath, woff2Dir, allowRemoteUrls }`. Invalid non-object `opts` throws `TypeError`.
  - Traverses `stage` nodes (`ArchivalMedia`, `MultiPlaneMedia`, `GeoMap2D`, `SvgIcon`, `TextNode`, `Font` declarations, and any `src` / `assetId` / `imageSrc` / `svgSrc` / `topoSrc` / `audioSrc` / `fontFamily` props).
  - **Remote URL Ban:** Rejects any asset reference matching `/^(?:https?:|wss?:|ftp:|\/\/)/i` (unless explicitly opted out in non-strict dev mode, disallowed by default) with `'error'` (`asset-remote-url-forbidden`), including `data:` SVG scripts or remote CSS `@font-face` URLs.
  - **Manifest & SHA-256 Registry Verification:** Uses `AssetRegistry` (`manifest` or `registry` instance) to verify every referenced local asset or `assetId` exists in the manifest, has valid metadata (`validateAssetManifest`), and passes `registry.verifyAll()` / `verifyAsset()` when digest verification is available in the current runtime. Missing or mismatched assets emit `'error'` (`asset-missing-manifest-entry` / `asset-checksum-mismatch`).
- **Lazy Node-Only Disk & Vietnamese Font Verification (guarded at runtime):**
  - Only when `opts.checkDisk !== false` in a Node environment (`typeof process !== 'undefined' && Boolean(process.versions?.node)`):
    - Dynamically loads `../assets/manifest-verifier.js` via `await import('../assets/manifest-verifier.js')` (or `process.getBuiltinModule?.('node:fs/promises')` for direct local file existence & non-empty byte checks on node `src` paths).
    - Runs `verifyAssetManifestDisk(rootDir, { manifestPath })` when a disk manifest exists, catching missing files, corrupt/zero-byte media files, and SHA-256 drift.
    - Runs `verifyFontVietnameseNfcCoverage(fontCssPath, woff2Dir)` when `opts.checkFonts !== false` (verifying `VIETNAMESE_NFC_CHARS` 134 codepoints across bundled editorial WOFF2 faces), plus rejects any font stack referencing banned legacy serif fonts lacking Vietnamese diacritics (`asset-font-missing-vietnamese-nfc` / `asset-banned-font`).

---

### 2.4 `src/qa/visual-auditor.js` Upgrades

Extends `src/qa/visual-auditor.js` with two exported functions and integrates both into `auditSceneGeometry()` and `runVisualAudit()` without breaking existing Wave 1–4 passing scenes.

#### A. `auditCompoundSubBounds(nodesAtFrame, frame, options)`
- Inspects every visible node exposing `getAuditSubBounds(frame, options)` (`Array<{ id, kind?, x, y, width, height, text?, contrast?, ... }>` — note several simulation/chart nodes emit sub-bounds without a `kind` field).
- **Checks performed on each sub-bound:**
  1. **Geometry validity:** Non-finite or negative `width`/`height` throws or emits `'error'` (`subbound-invalid-geometry`).
  2. **Viewport clipping:** Checks `[ -0.5, width + 0.5 ] x [ -0.5, height + 0.5 ]` unless node/sub-bound is `clipExempt` or in an active `CameraJourney` pan window.
  3. **Safe-margin containment:** Applies `SAFE_MARGIN_ERROR_TYPES` / `LAYOUT` safe margins (`safeX = 120`, `safeY = 80`, `rulerHeight = 132` when `TimelineRuler` is mounted) to label/text/card sub-bounds, keeping existing `EditorialCallout` / `SubtitleTrack` rules intact.
  4. **Intentional Intra-Component Overlap Whitelist:** Compound primitives intentionally stack or connect adjacent sub-elements. Pairwise intra-node overlap between sub-bounds `(A, B)` is **skipped** when:
     - The owning node is a continuous simulation, particle, chart, or multi-plane node whose sub-bounds naturally overlap (`AgentSim2D`, `PhysicsWorld2D`, `SpringRibbon`, `LiveHistogram`, `KdePlot`, `StackedAreaSeries`, `AlgoTrace`, `MultiPlaneMedia`), OR
     - Either `A.kind` or `B.kind` belongs to structural/graphical kinds actually emitted by compound primitives (`'ribbon-segment'`, `'body'`, `'collider'`, `'media-plane'`, `'atom-charge'`, `'curved-arrow'`, `'resonance-bracket'`, `'resonance-arrow'`, `'domain'`, `'smear-wedge'`, `'halo'`, `'container'`, `'frame'`, `'border'`), OR
     - Either `A.allowOverlap === true` or `B.allowOverlap === true`, OR
     - `A` completely contains `B` (or vice-versa) and the outer bound is a structural backdrop/panel/domain enclosing an inner label/icon (e.g., node box or `VectorField2D` `'domain'` enclosing `'eigen-label'`).
     - Otherwise, overlapping sibling text/label/icon/panel sub-bounds (`kind ∈ {'text', 'label', 'icon', 'panel', 'card', 'atom-label', 'eigen-label'}`, or `NeuralNetViz` top-level panels `heatmap` / `topology` / `loss-curve`) with intersection area `> 4 px^2` and `minOverlapDim > 2 px` emit `'error'` (`compound-subbound-overlap`), catching broken layouts like colliding card headers/KPI badges while keeping all Wave 1–4 scenes 100% green.

#### B. `auditSpatialPanWindows(stage, journeyOrTimeline, frames, options)`
- Discovers `CameraJourney` flight/dwell windows from `options.journey`, `stage?.meta?.cameraJourney` / `stage?.meta?.fremionSpatialWorld?.waypoints`, OR by reconstructing `${wp.id}_flight` and `${wp.id}_dwell` actions targeting the `Camera` node on `timeline.actions` (since `CameraJourney.schedule(timeline, camera)` writes timeline actions rather than attaching `.journey` onto `stage` or `timeline`). If none exist, returns `{ active: false, windows: [], errors: [], warnings: [] }`.
- Derives deterministic flight and dwell windows from `journey.waypoints`:
  - **Flight window `i`:** `[wp.at, wp.at + wp.flightDuration]` (when `wp.flightDuration > 0`) — continuous pan/zoom between camera targets.
  - **Stationary dwell / landing window `i`:** `[wp.at + wp.flightDuration, next ? next.at : wp.at + wp.flightDuration + (wp.dwellDuration ?? 0)]` (plus final landing frame).
- **Transition-aware margin rule:**
  - During an **active flight window**, world-space nodes sliding across screen edges (`edgeCross` during pan) are **suppressed** from stationary `safe-margin` / viewport-clip errors provided they stay outside the landing safe-zone only transiently while moving (`flightGrace`), whereas text clipped mid-canvas behind an unintended foreground box is still flagged.
  - During a **dwell / stationary hold or landing frame**, any visible text/label/title (`SAFE_MARGIN_ERROR_TYPES` or `TEXT_CONTRAST_TYPES`) that belongs to the departing/arriving shot yet remains partially cropped or parked outside `LAYOUT.safeX` / `LAYOUT.safeY` emits `'error'` (`spatial-pan-dangling-label` / `spatial-pan-landing-clip`).

---

## 3. Track 5B — Browser Studio v3 (`src/audio/webaudio-player.js`, `src/studio/*`)

### 3.1 `src/audio/webaudio-player.js` Peak Limiter & `-14 LUFS` Preview Mastering Parity

Adds mastering preview parity to `WebAudioPlayer` so Browser Studio live playback matches `OfflineMixer` (`-14.0 LUFS`, ceiling `<= -1.0 dBTP`) without audible clipping or distortion:

- **Constructor & Option Contract:**
  - `new WebAudioPlayer({ masteringPreview = true, targetLufs = DEFAULT_TARGET_LUFS, truePeakDb = DEFAULT_TRUE_PEAK_DB, limiter = true, ...rest })` (accepts `masteringPreview: boolean` and `limiter: boolean | LimiterOptions`; default enabled with safe fallback when WebAudio `DynamicsCompressorNode` is unavailable in minimal mocks).
  - Throws `RangeError` if `targetLufs` (`[-60, 0]`) or `truePeakDb` (`[-20, 0]`) is non-finite or out of range.
- **Audio Graph Topology (`init()`):**
  - When `limiter` / `masteringPreview` is enabled:
    `sources / _dryBus / _wetBus -> [preMasterGain (LUFS trim)] -> [DynamicsCompressorNode (limiter stage)] -> [ceilingGain (<= 10^(truePeakDb/20))] -> [masterGain (volume & mute)] -> ctx.destination` (routing all buses ahead of `masterGain` so `setMasterVolume()` and `setMuted()` continue controlling final output level).
  - **Limiter Node Parameters (matching `OfflineMixer` brick-wall / soft-knee behavior):**
    - `threshold.value`: `Math.max(-24, Math.min(-0.5, truePeakDb))` (default `-1.0` dB).
    - `knee.value`: `0.0` (hard limiting above threshold, or `3.0` when `limiter.softKnee` specified).
    - `ratio.value`: `20` (brick-wall ceiling).
    - `attack.value`: `0.001` (1 ms fast attack).
    - `release.value`: `0.05` (50 ms transparent release).
  - **LUFS Trim Gain:** When `prepareGraph(graphOrTimeline)` or pre-decoded `AudioBuffer`s are loaded, estimates integrated LUFS via `measureLoudnessLufs()` on rendered mono/stereo channels (or pre-computed graph gain estimate from active tracks), sets `preMasterGain` to `10^((targetLufs - measuredLufs) / 20)` clamped safely to `[0.1, 4.0]`, and exposes `.getMasteringState()` (`{ enabled, targetLufs, truePeakDb, measuredLufs, makeupGainDb, limiterActive }`) and `.setMasteringPreview(opts)` for tests & Studio UI telemetry.

### 3.2 `src/studio/server.js` Sidecars, CSRF Security & `fs.watch` Hot-Reload

#### A. CSRF Protection & Backward Compatibility
- On startup, `startStudioServer()` generates a cryptographically strong per-session secret token using `node:crypto` `randomBytes(24).toString('hex')` (`csrfToken`, strictly non-visual security secret, never exposed to scene evaluation).
- **Token Delivery:**
  - Injected into served `index.html` as `<meta name="fremion-csrf-token" content="<token>">`.
  - Returned in `GET /api/scene` JSON payload as `csrfToken`.
- **Origin/Host + Token Verification (`_verifyMutationRequest(req, { requireCsrf })`):**
  - **Host / Origin Check:** Validates `req.headers.host` is loopback (`127.0.0.1:<port>`, `localhost:<port>`, `[::1]:<port>`). Whenever an `Origin` header is present, it MUST parse to `http://127.0.0.1:<port>` or `http://localhost:<port>` (or matching loopback host), rejecting cross-origin requests with `403 Forbidden`.
  - **Strict CSRF on new v3 mutating routes (`POST /api/layout`, `POST /api/timings`):** Requires BOTH valid loopback `Host`/`Origin` (if `Origin` present) AND exact constant-time (`crypto.timingSafeEqual`) match of header `X-Fremion-Token` against `csrfToken`; missing or mismatched token returns `403 Forbidden` (`{ ok: false, error: 'Invalid or missing CSRF token' }`).
  - **Backward Compatibility on v1/v2 endpoints:** Existing Studio v2 mutating endpoints (`POST /api/timeline/markers`, `POST /api/timeline/easing`, `POST /api/excalidraw/import`; note `GET /api/timeline/patch` is read-only) continue accepting requests without `X-Fremion-Token` when `Origin` is absent (e.g., Node `fetch` in `test/studio.v2.test.js` and `test/studio.server-ui.test.js`), while STILL rejecting cross-origin `Origin` headers with `403`. Studio UI v3 sends `X-Fremion-Token` on all mutating `POST` requests.

#### B. `<scene>.layout.json` & `<scene>.timings.json` Sidecars
- **Canonical Sidecar Naming & Path Containment:**
  - Given canonical `scenePath` inside `sceneDir = path.dirname(realScenePath)`, strip final extension (`.js` / `.mjs`) to `<stem>`:
    - Layout sidecar: `<stem>.layout.json` (e.g., `demo.scene.js` -> `demo.scene.layout.json`, `scene.js` -> `scene.layout.json`).
    - Timings sidecar: `<stem>.timings.json` (e.g., `demo.scene.js` -> `demo.scene.timings.json`).
  - Helper `resolveSidecarPath(scenePath, kind)` enforces strict canonical containment inside `sceneDir`:
    - Rejects null bytes (`\0`), `..` segments, custom untrusted `path` overrides outside `sceneDir`, or symlinks escaping `fs.realpathSync(sceneDir)` with HTTP `400` / `403`.
- **Sidecar Schemas & Validation:**
  - **`<scene>.layout.json` (`version: 1`):**
    ```json
    {
      "version": 1,
      "nodes": {
        "<nodeId>": { "x": 960, "y": 540, "scaleX": 1, "scaleY": 1, "rotation": 0 }
      },
      "waypoints": {
        "<waypointId>": { "x": 1920, "y": 1080, "zoom": 1.15 }
      }
    }
    ```
    Unknown top-level types or non-finite numeric fields return `400 Bad Request`.
  - **`<scene>.timings.json` (`version: 1`):** Matches `timeline.exportTimings()` / `timeline.loadTimings()` schema (`{ version, markers, voiceTracks, tweens, beats, ... }`). Validated before write.
- **Endpoints & Atomic Persistence:**
  - `GET /api/layout`, `POST /api/layout`: Reads/validates/atomically writes (`write temp -> rename`) `<stem>.layout.json`, marks internal write timestamp/suppression window so `fs.watch` does not echo-loop, applies layout transforms to live `stage` nodes & `CameraJourney` waypoint actions, and broadcasts SSE `sidecar-updated`.
  - `GET /api/timings`, `POST /api/timings`: Reads/validates/atomically writes `<stem>.timings.json` cleanly via `timeline.loadTimings()`, broadcasting SSE `sidecar-updated`.
  - `GET /api/scene`: Includes `layoutSidecar` and `timingsSidecar` state (plus `spatialWorld` summary: zones, `CameraJourney` waypoints) in metadata so Studio UI & scene bootstrap hydrate sidecar transforms deterministically.
  - Serves new UI scripts (`/stage-gizmo.js`, `/dope-sheet.js`, `/spatial-minimap.js`) as static local ESM routes matching `test/studio.v2.test.js` offline hygiene.

#### C. `fs.watch` Debounced Hot-Reload & Zero Handle Leaks
- Watches `scenePath` and `sceneDir` (filtered strictly to `path.basename(scenePath)`, `path.basename(layoutPath)`, `path.basename(timingsPath)`) using `fs.watch(sceneDir, { persistent: false }, handler)` (or file-level watcher with fallback).
- **Deterministic Debounce:** Coalesces rapid OS save events (e.g., atomic `rename` or editor save pairs) with a single `debounceMs = 80` `setTimeout` (`timer.unref?.()`), ignores self-initiated atomic sidecar writes via an in-memory suppress set/token, re-validates via `reload()`, and broadcasts SSE event `scene-reloaded` (`{ reason, file, timestamp: null, generation }` — note: monotonic integer `generation` counter instead of wall-clock `Date.now()`!).
- **Strict Cleanup on `srv.close()`:** `close()` clears any pending debounce `setTimeout`, closes every active `FSWatcher` (`watcher.close()`), closes every open SSE response stream, and stops the HTTP server, guaranteeing **0 open handles** (`process._getActiveHandles()` / Node test runner exit).

### 3.3 `src/studio/ui/*` Interactive Workbench v3

All new UI modules load strictly locally (zero CDN/external URLs, zero legacy non-Vietnamese serif fallbacks, `#060608` Obsidian Editorial tokens, responsive `@media (max-width: 960px)` layout safe at both `1280x720` and `800x600`, zero console errors or warnings), and `studio.js` handles `scene-reloaded` and `sidecar-updated` SSE events alongside `scene-updated` to refresh sidecar transforms and timeline cues cleanly.

1. **`StageGizmo` (`src/studio/ui/stage-gizmo.js`):**
   - Renders a non-intrusive SVG/Canvas pointer overlay aligned strictly in logical `1920x1080` stage coordinates (accounting for CSS scale & proxy scale factor cleanly!).
   - Supports clicking stage nodes to select (`id`), dragging center handle (`x`, `y`), corner scale handles (`scaleX`, `scaleY`), rotation handle (`rotation`), AND dragging `CameraJourney` waypoint handles when a waypoint is active.
   - Displays crisp coordinate readout inside inspector (`x`, `y`, `scale`, `rot`) with `Escape` cancel / `Snap` toggle (`10px` grid), committing edits via `POST /api/layout` (with `X-Fremion-Token`) to `<scene>.layout.json`.
2. **`DopeSheet` (`src/studio/ui/dope-sheet.js`):**
   - Interactive horizontal strip synchronized with `#frame-scrubber`, `timeline` cues, `AudioEventGraph` beats, and `CameraJourney` flight/dwell blocks.
   - Renders compact per-track rows (tweens/keyframes, VO beats, camera waypoints) with click-to-seek and drag-to-nudge beat/marker timings (posting via `POST /api/timings` -> `<scene>.timings.json`).
   - Collapsible / compact height so `800x600` viewports maintain unobstructed `#fm-stage` and `#frame-scrubber` visibility without horizontal overflow.
3. **`SpatialWorld` Minimap (`src/studio/ui/spatial-minimap.js`):**
   - Compact `<canvas>` overview inside the Studio sidebar/drawer (automatically collapsed or compact-docked under `<= 960px` width) displaying all `SpatialWorld` zones, the active `Camera` viewport rectangle at current frame, and the `CameraJourney` Bezier path + numbered waypoint nodes.
   - Clicking any zone or waypoint immediately seeks the Studio scrubber to that waypoint's arrival/dwell frame (`wp.at + wp.flightDuration`).
4. **Proxy Live Scrubbing Toggle (`1.0x` / `0.5x` / `0.25x`):**
   - Toolbar selector (`#proxy-scale-select` or segmented toggle) scaling the `<canvas>` backing buffer (`1920x1080` -> `960x540` -> `480x270`) and setting deterministic DPR scaling during interactive scrub while preserving CSS box geometry (`100%` container fit), exact `1920x1080` logical coordinates for `#fm-math-layer` and `StageGizmo`, and exporting/auditing always at canonical full resolution.

---

## 4. Track 5C — Unified CLI (`bin/fremion.js`), `HeadlessRenderer` & 64-Module Barrel

### 4.1 `bin/fremion.js` Upgrades
- **`fremion audit <scene> --full [--mp4 <video>] [--out <json>] [--timings <path>]`:**
  - Without `--full`: preserves existing fast visual audit behavior cleanly.
  - With `--full`: runs all four QA auditors against the loaded scene (and `--mp4` when supplied):
    1. `runVisualAudit` (`VisualAuditor`, including Pass 1, `auditCompoundSubBounds`, `auditSpatialPanWindows`, and Pass 2 CDP/MP4 checks).
    2. `auditSimulations` (`SimAuditor` across all stage sim/trace nodes).
    3. `auditAssets` (`AssetAuditor` with local Node disk & Vietnamese NFC font coverage checks).
    4. `auditAudioGraph` + (when `--mp4` or audio mix is rendered/provided via `OfflineMixer`) `auditAudioMix` (`AudioAuditor`).
  - Writes unified JSON report when `--out <json>` is given (`visual`, `audio`, `sim`, `asset`, `passed`), prints structured summary to stdout/stderr, and exits with non-zero exit code (`1`) if ANY auditor reports `errors.length > 0`.
- **`--timings <path>` Flag & Sidecar Auto-Application (`render` & `audit`):**
  - Both `fremion render <scene> [--timings <path>]` and `fremion audit <scene> [--timings <path>]`:
    - Auto-detect `<stem>.layout.json` and `<stem>.timings.json` adjacent to `<scene>` (canonical containment check inside scene directory).
    - Explicit `--timings <path>` overrides `<stem>.timings.json` (throws clear error if explicit file is missing or malformed JSON).
    - Applies sidecars deterministically after `setup(stage, timeline, ...)` (`applyLayoutSidecar(stage, timeline, layout)` updating matching `stage` node transforms and `Camera` waypoint actions + `timeline.loadTimings(timings)`) prior to frame evaluation, audio mixing, or visual QA, passing resolved `layoutSidecar` / `timingsSidecar` payloads into both Node evaluation and Headless Chrome harnesses (`renderSceneToMp4()` and `runVisualAudit()`).

### 4.2 `src/render/headless-renderer.js` Upgrades
- Adds sidecar loading/application helpers (`applySidecarsToScene(stage, timeline, opts)`) shared cleanly by `mixSceneAudioToWav()`, `initializeHarnessInPage()`, and `renderSceneToMp4()` so Chrome CDP frame renders and Node audio mixes see identical sidecar transforms and timings.
- Bumps `computeSceneCacheKey()` `engineVersion` from `'w5-m4'` to `'w5-m5'` and folds SHA-256 hashes of active `layout` and `timings` sidecar payloads into the chunk cache key so editing `<scene>.layout.json` or `<scene>.timings.json` deterministically invalidates stale render chunks without requiring edits to `<scene>.js`.

### 4.3 `src/index.js`, `test/index.barrel.test.js` & `test/w5m5.integration.test.js`
- **`src/index.js`:** Exports `AudioAuditor`, `auditAudioMix`, `auditAudioGraph` from `./qa/audio-auditor.js`, `SimAuditor`, `auditSimulations` from `./qa/sim-auditor.js`, and `AssetAuditor`, `auditAssets` from `./qa/asset-auditor.js`.
- **`test/index.barrel.test.js`:**
  - Updates `moduleCount` expectation from `61` to `64`.
  - Updates transitive browser-safe graph expectation from `visited.size >= 62` to `visited.size >= 65`.
  - Preserves all zero-bloat static assertions (zero `node:*`, zero `src/render/*`, zero `src/studio/*`, zero `manifest-verifier.js`, zero `Math.random`, zero disallowed legacy serif font names).
- **`test/w5m5.integration.test.js` (Opaque-Box End-to-End Test):**
  - Verifies `fremion audit <scene> --full --out <report.json>` end-to-end (including intentional failure fixture for loudness/NaN/remote-URL rejection and clean pass on compliant scene).
  - Verifies `fremion render <scene> --timings <path>` + `<stem>.layout.json` produces visibly & deterministically updated frames matching sidecar transforms and invalidates `'w5-m5'` chunk cache.
  - Verifies Browser Studio v3 via Chrome CDP at both `1280x720` and `800x600`:
    - `0` console errors and `0` console warnings.
    - `StageGizmo`, `DopeSheet`, `SpatialWorld` minimap, and proxy scrubbing (`1.0x`/`0.5x`/`0.25x`) operational.
    - CSRF validation blocks missing/bad `X-Fremion-Token` and bad `Origin` with `403`, blocks `..` / `\0` path traversal with `400`/`403`, and saves `<stem>.layout.json` / `<stem>.timings.json` cleanly when authorized.
    - `fs.watch` fires `scene-reloaded` SSE on edit and `srv.close()` leaks `0` watchers/timers/sockets/Chrome processes.

---

## 5. R5 Anti-Bloat Entry Gates (`G1`–`G6`) & Verification Plan

| Gate | Requirement | `W5-M5` Compliance |
| :--- | :--- | :--- |
| **G1** | Zero new external runtime binaries (`ffmpeg`/system Chrome only) | Pure ESM Node/Browser code; no new packages or native deps. |
| **G2** | `src/index.js` 100% browser-safe (`0` static `node:*`, `render/`, `studio/`, `manifest-verifier.js`) | `AudioAuditor`, `SimAuditor`, `AssetAuditor` all use browser-safe APIs; Node disk verification inside `AssetAuditor` uses guarded dynamic `import()` / `process.getBuiltinModule?.()`. |
| **G3** | Strict determinism (`Mulberry32`, integer frames, seek invariance) | `SimAuditor` enforces `0 -> N -> M -> N` `SimTrace.computeHash()` equality; `fs.watch` uses monotonic `generation` counter; cache key uses sidecar SHA-256 + `'w5-m5'`. |
| **G4** | Loud failures (`TypeError`/`RangeError`, `RenderGate`, HTTP `400`/`403`) | Malformed audio buffers, non-finite traces, remote URLs, CSRF violations, and path traversal fail loudly with typed errors / `4xx` responses. |
| **G5** | Editorial Obsidian `#060608` restraint & Vietnamese NFC parity | `AssetAuditor` verifies bundled offline WOFF2 NFC glyph coverage (`134` chars); Studio v3 UI preserves `#060608` editorial tokens and `800x600` responsiveness. |
| **G6** | Zero-leak test hygiene (`0` Chrome processes, temp dirs, `FSWatcher`s, timers) | `srv.close()` closes every `FSWatcher`, debounce timer, and SSE stream cleanly; verified in `test/w5m5.integration.test.js`. |

### Required Verification Commands (Upon Implementation)
1. `node --check` on all new/modified `.js` files across `src/qa/`, `src/audio/`, `src/studio/`, `src/render/`, `bin/`, and `test/`.
2. `npm test` — 100% pass across all unit & integration tests (including `test/index.barrel.test.js`, `test/studio.v2.test.js`, `test/studio.server-ui.test.js`, `test/qa.w5m5.test.js`, `test/studio.v3.test.js`, `test/w5m5.integration.test.js`) with 0 leaked handles/processes.
3. `npm run test:e2e` — opaque-box CLI & Studio CDP E2E verification.
4. `node bin/fremion.js audit scenes/wave4-cinema-showcase/scene.js --full` — confirms Wave 1–4 showcase remains 100% passing under QA Suite v2.

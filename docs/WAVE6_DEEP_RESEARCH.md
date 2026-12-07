# Fremion v3.5 (Wave 6) — Deep Research & Architecture Specification: Lightweight Desktop Studio `.exe`, High-FPS Character Kinematics (`30–60fps`) & Alan Becker Pose/Action Library

> **Status:** Authoritative Wave 6 Research & Architecture Specification  
> **Baseline:** Fremion v3.0 (commit [`e04189e`](../AGENTS.md), Wave 1–5 shipped: `64` browser-safe modules in [`src/index.js`](../src/index.js), `4` automated QA auditors, Browser Studio v3, 90s `scenes/wave5-living-explainer/` 1080p60 showcase)  
> **Governance:** Controlled Scope Progression (R5) — Zero Hollow Shells, Contract-Locked Core, Anti-Bloat Entry Gates (`G1`–`G6`)  
> **Privacy Rule:** Spoken narration interfaces strictly through [`VoiceoverAdapter`](../src/audio/voiceover-adapter.js) (`MockSilentVoiceAdapter`, `FileAudioVoiceAdapter`, `HttpTtsAdapter`); zero private local TTS names, personal filesystem paths, or personal voice identifiers appear anywhere in docs, source, or tests.

---

## 1. Executive Summary & Wave 5 Retrospect

### 1.1 Verified Wave 5 Outcomes (`W5-M1` → `W5-M6`, `e04189e`)

Across Wave 5 (`ADR-015` → `ADR-020`), Fremion evolved from a cinema-capable prototype into a full-stack deterministic 2D video engine:

- **Core & Primitives (`64` Browser-Safe Modules):** Pure-JS declarative layout (`Stack`, `FlexRow`, `FlexCol`, `nextTo`, `fitText`), dynamic `resolveSceneMetadata()` (`calculateMetadata`), pre-baked seek-invariant simulation core (`SimWorld` / `PhysicsWorld2D` / `AgentSim2D` / `AlgoTrace` / `NeuralNetViz`), and craft upgrades across `VectorField2D`, `Molecule2D`, `Iso3D`, `GeoMap2D`, `EditorialKit`, `AmbientScore`, and `StickCharacterRig` (`poseLayers`, `normalizeBoneMask`, `SwingSmear`, `SpringRibbon`).
- **Offline Assets & Full-Stack QA:** `AssetRegistry` (`assets/manifest.json`) with SHA-256 verification and zero-network guarantees (`src/core/asset-registry.js`), paired with `VisualAuditor`, `AudioAuditor` (ITU-R BS.1770-4 `-14.0 LUFS` / `-1.0 dBTP`), `SimAuditor`, and `AssetAuditor`.
- **Browser Studio v3 & 90s Production Proof:** Interactive SVG `StageGizmoController`, `DopeSheetController`, `SpatialMinimapController`, CSS-scaled `--proxy` scrubbing, and the 90-second (`5,400`-frame @ `1080p60`) flagship explainer in `scenes/wave5-living-explainer/`.

### 1.2 Empirical Wave 5 Findings Driving Wave 6

Real-world production of the 90-second Wave 5 showcase and subsequent creator-workflow evaluation surfaced four concrete engineering ceilings:

1. **Long-Render Single-Worker Chrome CDP Fatigue (`src/render/headless-renderer.js:2497-2592`, `src/render/cdp-client.js:440-499`):**
   - In `renderSceneToMp4(..., { chunks: true })`, `runWorker()` opens **one** Chromium session via `withSceneCdpHarness()` and loops `while (true)` across every remaining chunk in `pendingJobs`.
   - For a `90s`–`300s` `1080p60` render (`30`–`100+` chunks at `chunkFrames = 180`), a single browser instance stays resident for `26+` minutes, accumulating Skia/DOM heap pressure and risking the fixed `45_000 ms` (`45s`) `commandTimeoutMs` failure late in long exports.
2. **12fps Stepped Cadence vs. Expressive `30–60fps` Character Acting (`src/primitives/stick-character-rig.js`, `src/core/node.js:9-32`):**
   - `StickCharacterRig` currently interpolates poses linearly inside `anticipateAndStrike()` (`L2184-2190`), steps `walkCycle()` via pure `Math.sin` without ankle pinning (`footL`/`footR` skate horizontally whenever root translation eases independently of stride), lacks facial expression grammar, and relies on manual `fpsStep = 12` quantization for stepped character feel.
   - Educational explainers running at `60fps` need selectable per-rig / per-clip cadence (`characterFps: 12 | 24 | 30 | 45 | 60`, defaulting to `60` for new expressive clips), C¹-smooth **Cubic Hermite / Catmull-Rom** spline evaluation, **anti-skate foot-contact pinning**, **volume-preserving squash & stretch**, and **reusable Alan Becker pose/action assets**.
3. **Terminal-Only Studio UX Friction on Windows (`bin/fremion.js:529-574`):**
   - Running `node bin/fremion.js studio <scene.js>` forces creators into a terminal window, manual browser tab copying, and `Ctrl+C` cleanup—while standard Electron packaging (`~150 MB+`) violates R5 Gate `G2`.
4. **`OfflineMixer` Programmatic vs. CLI Mastering Divergence (`src/audio/offline-mixer.js:149-151,551-583`, `bin/fremion.js:734-740`):**
   - `cmdRender` defaults to ITU-R BS.1770-4 `-14.0 LUFS / -1.0 dBTP` mastering unless `--no-mastering` is passed, whereas `OfflineMixer` and `mixSceneAudioToWav()` (`src/render/headless-renderer.js:1461`) default to `mastering: false` with a `0.985` (`-0.13 dBFS`) sample limiter—causing programmatic renders to exceed `-1.0 dBTP` (`0.89125`) true-peak thresholds in `AudioAuditor`.

Wave 6 (**Fremion v3.5**) resolves all four through five disjoint, R5-gated milestones (`W6-M1` → `W6-M5`, `ADR-021` → `ADR-025`).

---

## 2. Track 1: Lightweight Windows Desktop Studio `.exe` (`< 200 KB`)

### 2.1 Verified Host Tooling Baseline

Empirical probe of the Windows build/runtime environment establishes:

| Capability | Verified Status | Architectural Implication |
|---|---|---|
| **Node Runtime** | `v24.16.0` (`--experimental-sea-config` supported; `--build-sea` absent) | Node SEA requires copying/injecting into a `~90 MB` `node.exe` binary per executable. |
| **Built-in Framework Compiler** | `C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe` present; `.NET 10.0.404` SDK present | Zero-dependency native C# compilation of a `< 200 KB` WinForms/Win32 launcher `.exe` works on stock Windows without npm native addons. |
| **System Browser & WebView2** | EdgeWebView2 Runtime (`C:\Program Files (x86)\Microsoft\EdgeWebView\Application`), `msedge.exe`, `chrome.exe` present | Full Chromium rendering (`Canvas2D`, `WebAudio`, `#fm-math-layer` KaTeX DOM, `SVG`) is already installed on the OS. |

### 2.2 Desktop Packaging Architecture Comparison

| Dimension | Electron (`electron-builder`) | Node SEA (`--experimental-sea-config`) | Native `csc.exe` Launcher (`dist/fremion-studio.exe`) |
|---|---|---|---|
| **Artifact Footprint** | `~150–220 MB` (duplicate Chromium + Node) | `~90 MB` (embedded `node.exe`) | **`< 200 KB`** single PE binary |
| **Cold Launch Overhead** | High (unpack + dual runtime boot) | Medium (`node.exe` + external asset extraction) | **Minimal** (`< 400 ms` to server bind + window open) |
| **ESM Scene & `assets/katex/` Loading** | Requires ASAR unpack rules | Fragile (`import()` of local `scene.js` + `/assets/` paths need external FS resolution) | **Native** — delegates directly to workspace `node bin/fremion.js studio` |
| **Dual-Layer `#fm-math-layer` + `WebAudio` Parity** | Chromium-based | Requires external browser anyway | **100% Identical** to Browser Studio & Headless CDP (`Edge` / `Chrome` `--app=`) |
| **R5 Gate `G2` Compliance** | **FAIL** (bundles Chromium + heavy npm tree) | **BORDERLINE** (`~90 MB` binary bloat) | **PASS** (`0` npm dependencies, `0` bundled browsers) |

### 2.3 Recommended Native Launcher & `--desktop` Protocol

```mermaid
sequenceDiagram
    participant User as User / CLI
    participant Exe as dist/fremion-studio.exe (<200 KB C#)
    participant Node as node bin/fremion.js studio --port 0 --desktop-token
    participant Browser as Edge/Chrome --app=<url> (--user-data-dir=temp)

    User->>Exe: Double-click .exe (or fremion studio --desktop)
    Exe->>Exe: Locate workspace root + node.exe + generate 256-bit desktopToken
    Exe->>Node: Spawn hidden (CreateNoWindow = true), bind 127.0.0.1:0
    Node-->>Exe: stdout: http://127.0.0.1:<port>
    Exe->>Node: Poll GET /api/health (x-fremion-desktop-token when set)
    Node-->>Exe: 200 { ok: true, mode, scenePath, version }
    Exe->>Browser: Launch --app=http://127.0.0.1:<port>/?desktop=1 --user-data-dir=<temp> --window-size=1440,900
    Browser->>Node: User clicks "Open Scene..." -> POST /api/desktop/open-scene
    Node->>Node: Invoke native OS OpenFileDialog helper (or validate supplied scenePath)
    Node-->>Browser: validateStudioScene() + hot-swap + SSE scene-updated
    User->>Browser: Close window
    Exe->>Node: POST /api/desktop/shutdown (desktopToken + csrfToken)
    Node->>Node: srv.close() + exit(0)
    Exe->>Exe: Delete temp --user-data-dir + verify 0 orphan PIDs
```

1. **Deterministic Build (`scripts/build-studio-exe.mjs` + `npm run build:studio-exe`):**
   - Synthesizes a multi-resolution Obsidian `.ico` (`16x16`, `32x32`, `48x48`, `256x256` RGBA BMP/PNG frames: `#060608` ground, `#F5F5F7` `FM` monogram, `#EAB308` accent bar) in pure JS with zero npm packages.
   - Compiles `desktop/FremionStudioLauncher.cs` via `C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe` (`/target:winexe /optimize+ /win32icon:... /out:dist/fremion-studio.exe`) linking only standard `.NET` system assemblies (`System.dll`, `System.Windows.Forms.dll`, `System.Drawing.dll`, `System.Net.Http.dll`).
2. **Window Host Strategy (`--app=` Primary + Optional WebView2 Host):**
   - **Primary Host:** Launches `msedge.exe` or `chrome.exe` with `--app=<url>`, `--user-data-dir=<osTemp>/fremion-desktop-<pid>`, `--window-size=1440,900`, `--no-first-run`, `--no-default-browser-check`, `--disable-extensions`. This eliminates browser tabs, address bar, and bookmark chrome while guaranteeing **identical** Canvas2D, KaTeX `#fm-math-layer`, SVG `StageGizmo`, and `WebAudio` behavior to headless rendering.
   - **Optional WebView2 Host Path:** Because EdgeWebView2 Runtime is verified present (`C:\Program Files (x86)\Microsoft\EdgeWebView\Application`), `FremionStudioLauncher.cs` documents a clean `--host=webview2` extension point for embedded HWND hosting if a future release supplies managed WebView2 interop—without introducing NuGet dependencies in Wave 6.
3. **Cross-Platform CLI `--desktop` Mode (`bin/fremion.js` + `src/studio/desktop-launcher.js`):**
   - `node bin/fremion.js studio [scenePath] --desktop` runs the exact same isolated `--app=` window + `/api/health` polling + clean teardown workflow across Windows, macOS, and Linux, using `discoverChromeBinary()` (`src/render/cdp-client.js:39-101`).
   - Because `cmdStudio` (`bin/fremion.js:531`) currently marks `scenePath` as `required: true`, `W6-M2` makes `scenePath` optional when `--desktop` (or launcher mode) is passed, opening a clean default/sample scene or prompting via the native OS Open File dialog.
4. **Security & Zero-Orphan Teardown (`src/studio/server.js`):**
   - Binds strictly to `127.0.0.1` (`port 0` when auto-allocated).
   - Readiness endpoint `GET /api/health` (plus optional `GET /api/desktop/health` alias) reports `{ ok: true, mode, scenePath, version }`; desktop control endpoints (`POST /api/desktop/open-scene`, `POST /api/desktop/shutdown`) verify `Host`/`Origin` loopback parity (`_verifyMutationRequest` at `src/studio/server.js:1500-1546`) AND constant-time `crypto.timingSafeEqual` against `--desktop-token` (`x-fremion-desktop-token`).
   - `POST /api/desktop/open-scene` accepts an explicit `{ scenePath }` OR (when omitted) invokes a zero-dependency native OS Open File dialog helper (`FremionStudioLauncher.exe --pick-scene` / hidden STA `.NET` `OpenFileDialog` on Windows, `osascript` on macOS, `zenity`/`kdialog` on Linux; returning `{ ok: true, cancelled: true }` on cancel). On selection, it validates regular-file `.js`/`.mjs` existence and `setup(ctx)` contract via `validateStudioScene()` before swapping `activeState` and broadcasting `scene-updated` over SSE.
   - `POST /api/desktop/shutdown` closes watchers, SSE streams, and HTTP connections cleanly (`server.closeAllConnections?.()`), followed by temp `--user-data-dir` removal and PID-tree verification (`0` orphan Chrome/Edge/Node processes).

---

## 3. Track 2: `30–45–60fps` 2D Character Kinematics, Analytical IK & Alan Becker Action Craft

### 3.1 Open-Source Character Rigging Benchmark (`ADOPT` / `ADAPT` / `REJECT`)

| Reference Project | Core Architectural Strength | Fremion Wave 6 Verdict |
|---|---|---|
| **`vallahrich/stickman-mcp`** | Strict versioned JSON animation contract (`stickman.animation/v1`) separating character state, keyframe poses, and action clips. | **ADOPT:** Versioned `fremion.pose/v1` and `fremion.action/v1` JSON schemas with strict runtime validation.<br>**REJECT:** External MCP runtime / server dependency. |
| **`namuan/sticky-fig`** | Concise declarative stick-figure pose & facial expression DSL (`excited`, `thinking`, `shocked`). | **ADOPT:** Minimal geometric expression grammar (`neutral`, `curious`, `focused`, `excited`, `shocked`, `proud`, `thinking`) + declarative pose shorthand.<br>**REJECT:** Static SVG-only export. |
| **`UXCentury/open-bone`**, **`jaisurya-dev-art/rigby2d`**, **`iamgatz/Bone-2D`** | Hierarchical 2D bone trees, analytical IK constraints, weighted pose layers, and reusable pose libraries. | **ADOPT:** Already present 15-joint hierarchy + `poseLayers` (`src/primitives/stick-character-rig.js:668-762`), extended with C¹ spline keyframes and foot-contact pinning.<br>**REJECT:** Binary project formats and heavy GUI editors. |
| **`filippocalippo/StykAnimate-App`** | Pivot/StickNodes joint handle ergonomics and direct pose manipulation on canvas. | **ADOPT:** Direct SVG IK/joint handles inside Browser Studio `StageGizmoController` (`handL`, `handR`, `footL`, `footR`, `headLookAt`).<br>**REJECT:** Desktop-only legacy runtime. |

### 3.2 High-FPS (`12 | 24 | 30 | 45 | 60 fps`) Kinematics & Spline Architecture

Currently, `StickCharacterRig` (`src/primitives/stick-character-rig.js`) supports `Node.fpsStep` quantization (`src/core/node.js:9-32`) and linear pose blending (`lerp`). Wave 6 upgrades character motion into a cinema-grade `60fps` system while preserving `12fps` stepped cadence as an intentional artistic choice:

1. **Selectable Character Cadence (`characterFps: 12 | 24 | 30 | 45 | 60`):**
   - `StickCharacterRig` accepts `characterFps` (validated against `12 | 24 | 30 | 45 | 60`, defaulting to `60` for new Wave 6 action clips while keeping explicit `fpsStep` overrides 100% backward-compatible).
   - When `characterFps < sceneFps`, evaluation quantizes deterministically using integer frame arithmetic (`quantizeFrame(frame, sceneFps, characterFps)` equivalent to `Math.floor(t * characterFps) / characterFps` without floating-point boundary drift) so both `12fps` ("on fives") and `30/45/60fps` modes remain 100% seek-invariant.
2. **Cubic Hermite & Centripetal Catmull-Rom Spline Interpolation:**
   - Add pure-JS deterministic spline evaluators (`evaluateCubicHermite`, `evaluateCatmullRom`) in `src/core/easing.js` / `src/primitives/stick-kinematics.js`:
     $$H(u) = (2u^3 - 3u^2 + 1)p_0 + (u^3 - 2u^2 + u)m_0 + (-2u^3 + 3u^2)p_1 + (u^3 - u^2)m_1$$
   - Centripetal Catmull-Rom ($\alpha = 0.5$) computes tangent slopes $m_0, m_1$ automatically from chord lengths $d_i = \|P_{i+1} - P_i\|^{0.5}$, guaranteeing **zero cusps, zero self-intersections, and C¹ velocity continuity** across joint angles, root `(x, y)` arcs, and IK effector paths at `30/45/60fps`.
3. **Analytical 2-Bone IK + Ground-Plane Clamp & Foot-Contact Pinning (`footLock`):**
   - `solveTwoBoneIK()` (`src/primitives/stick-character-rig.js:554-609`) already computes exact clamped law-of-cosines solutions with zero NaNs. Wave 6 adds:
     - Explicit `kneeBend` / `elbowBend` options alongside `bendDirs`.
     - Optional ground-plane constraint (`groundY`, `groundSpace: 'world' | 'local'`) preventing ankle penetration below floor surfaces.
     - **Deterministic `footLock` Pinning Windows (`{ left: [[t0, t1], ...], right: [[t0, t1], ...] }`):** During any locked window $[t_0, t_1]$, the planted foot's world coordinate at touchdown $t_0$ is held stationary while the pelvis translates forward along the motion curve; the leg joint chain (`hip -> knee -> foot`) solves via `solveTwoBoneIK()` to reach that exact world pin, completely eliminating stride foot-skating!
4. **Volume-Preserving Squash & Stretch + Anticipation / Overshoot / Follow-Through:**
   - Action playback supports native `squashCurve` keyframes enforced through `scaleX * scaleY === 1` (`squashStretch` invariant from `src/primitives/motion-fx.js:138-166`) anchored at `'bottom'` during ground contact and `'center'` while airborne, plus deterministic `SpringRibbon` / headband tail drag reacting to torso velocity.
5. **Velocity-Driven Auto-`SwingSmear` & Expressive Face Grammar:**
   - **Auto-Smear Coupling:** `enableSwingSmear({ autoThresholdRadPerSec, ... })` computes deterministic lookback limb angular/tip velocity (`getLimbArcSample` at `src/primitives/stick-character-rig.js:2395-2506`) and activates `SwingSmear` / `SmearWedge` only on frames exceeding the threshold—so fast strikes at `60fps` smear crisply without smearing slow idle holds.
   - **Obsidian Editorial Expression Grammar:** `StickCharacterRig` supports `expression: 'neutral' | 'curious' | 'focused' | 'excited' | 'shocked' | 'proud' | 'thinking'` (plus optional `eyeLookOffset` coupled to `headLookAt`). Expressions draw minimal `#060608` / `#F5F5F7` / single-accent geometric eyes, brows, and mouth arcs inside the head circle (`draw()` at `L2693-2703`)—preserving clean Alan Becker readability without cartoon clutter.

---

## 4. Track 3: Offline Pose & Action Asset Library (`AssetRegistry` Verified)

### 4.1 Directory Layout & Versioned Schemas

Wave 6 expands the offline `assets/` corpus with a reusable character library verified by `AssetRegistry` (`src/core/asset-registry.js`) and `AssetAuditor` (`src/qa/asset-auditor.js`):

1. **`assets/poses/*.json` (`>= 32` Parametric Poses — Schema `fremion.pose/v1`):**
   - Categories: **Stance & Idle** (`idle_relaxed`, `idle_alert`, `ready_stance`, `lean_back_chill`), **Locomotion Phases** (`walk_contact_a`, `walk_pass_a`, `run_drive`, `run_flight`), **Explain & Present** (`point_board`, `present_two_hand`, `explain_open`, `eureka_up`, `salute_nod`), **Physical Interaction** (`push_heavy`, `pull_rope`, `lift_overhead`, `climb_reach`, `balance_beam`), **Alan Becker Kinetic Extremes** (`crouch_anticipate`, `dash_lean`, `uppercut_strike`, `kick_extend`, `air_tuck`, `superhero_land`, `wall_brace`, `dodge_matrix`), **Emotion & Beat Holds** (`think_chin`, `curious_tilt`, `shock_recoil`, `proud_hips`, `celebrate_arms`, `exhausted_slump`).
   - Each pose JSON defines `{ schema: "fremion.pose/v1", id, name, category, tags, bones: { torsoTilt, headTilt, shoulderL, elbowL, shoulderR, elbowR, hipL, kneeL, hipR, kneeR }, expression, squash? }`, validated strictly with finite numeric bounds.
2. **`assets/actions/*.json` (`>= 18` Choreographed Multi-Beat Actions — Schema `fremion.action/v1`):**
   - Library clips: `walk_cycle_60`, `sprint_dash_60`, `hero_leap_land`, `push_equation`, `climb_axis_rungs`, `point_and_explain`, `double_take_shock`, `think_to_eureka`, `anticipation_strike`, `backflip_settle`, `slide_stop_skid`, `celebrate_jump`, `wave_greeting`, `lift_and_place`, `dodge_and_counter`, `pace_while_thinking`, `dramatic_reveal_turn`, `drop_in_landing`.
   - Each action JSON specifies:
     - `defaultFps` (`60` default, supporting `12 | 24 | 30 | 45 | 60`), `durationSec`, `interpolation` (`"hermite"` | `"catmull-rom"`).
     - `keyframes`: time-normalized `[0..1]` beats referencing pose presets or explicit bone angles + root offsets + squash/stretch + `expression`.
     - `footLock`: `{ left: [[u0, u1], ...], right: [[u0, u1], ...] }` for anti-skate ground pinning.
     - `smear`: optional `{ limb, autoThresholdRadPerSec, subArcs }`.
     - `sfx`: deterministic `FOLEY_PRESETS` cue timestamps (`tick`, `whoosh`, `impact`, `subDrop`, `chime`).
3. **`AssetRegistry`, `manifest-verifier` & `AssetAuditor` Integration (`src/core/asset-registry.js:9`, `src/assets/manifest-verifier.js:212-254`, `src/qa/asset-auditor.js:58`):**
   - Extend `ASSET_CATEGORIES` in `src/core/asset-registry.js` with `'pose'` and `'action'`.
   - Extend `classifyCategory()`, `buildAssetId()`, and `generateAssetManifest()` in `src/assets/manifest-verifier.js` to index `assets/poses/*.json` (`pose/<stem>`) and `assets/actions/*.json` (`action/<stem>`), and update `ASSET_CATEGORY_PREFIX_RE` in `src/qa/asset-auditor.js:58` to recognize `pose/` and `action/`.
   - Register every `.json` under `assets/poses/` and `assets/actions/` in `assets/manifest.json` with exact `bytes`, `mimeType: "application/json"`, and `sha256`.
   - Add browser-safe `PoseActionLibrary` / `playCharacterAction()` in `src/primitives/stick-action-library.js` (re-exported via `src/index.js`, updating `test/index.barrel.test.js` module count `64 -> 65 -> 66`) so scenes load poses/actions strictly offline via `AssetRegistry` with `RenderGate` readiness and zero network requests.

---

## 5. Track 4: Resilient Chunked Rendering, Audio Peak Safety & Studio v4 UI

### 5.1 Resilient Chunked Rendering (`--recycle-every`, `--cdp-timeout`)

To permanently eliminate the 26-minute CDP session fatigue / `45s` timeout observed on long Wave 5 renders:

- **`--recycle-every <chunks>` (`src/render/headless-renderer.js`, `bin/fremion.js`):**
  - Default `recycleEvery = 8` when `--chunks` is enabled (`0` disables recycling for legacy single-session tests).
  - Inside `renderSceneToMp4`'s `runWorker()` (`L2497-2592`), workers process batches of up to `recycleEvery` jobs from `pendingJobs` inside each `withSceneCdpHarness(...)` scope, then cleanly close Chrome + release the Chrome slot (`CHROME_SLOT_PORTS`) + remove temp profile dirs before spawning a fresh Chrome worker for the next batch of `recycleEvery` chunks.
  - Because every chunk already writes an atomic `<chunk>.mp4` + `<chunk>.meta.json` under `.fremion-cache/<sceneCacheKey>/`, recycling between batches adds only `~1.5s` per `8` chunks (`~0.5%` overhead on a `90s` render) while bounding Chromium heap growth and guaranteeing zero stale renderer state.
- **`--cdp-timeout <ms>` (`src/render/cdp-client.js:440,798`, `src/render/headless-renderer.js`, `bin/fremion.js`):**
  - Wires CLI `--cdp-timeout <ms>` and `renderSceneToMp4({ cdpTimeoutMs })` into `withSceneCdpHarness()` -> `launchCdpBrowser({ commandTimeoutMs })` (default `45_000`, valid integer `>= 5_000`), and adds `stats.chunksRecycled` + `stats.workerSessions` to the render summary.

### 5.2 `OfflineMixer` Default Mastering & Peak Safety Alignment

- In `src/audio/offline-mixer.js:149-151,551-583`, direct programmatic `new OfflineMixer().mix(...)` and `mixSceneAudioToWav()` (`src/render/headless-renderer.js:1461`) default to `mastering: false` and apply only a sample-domain `applyMasterLimiter` (`ceiling: 0.985`, `-0.13 dBFS`), which can still fail `AudioAuditor`'s `-1.0 dBTP` (`0.89125`) 4x oversampled true-peak rule when `OfflineMixer` is used outside `bin/fremion.js cmdRender`.
- Wave 6 (`W6-M1`) standardizes `peakSafe` / mastering documentation and adds a strict `truePeakCeilingDb` guard (`-1.0 dBTP` via `applyTruePeakLimiter` from `src/audio/loudness.js:470` when `peakSafe !== false` even if LUFS normalization is disabled with `--no-mastering`), while preserving explicit `peakSafe: false` opt-out for legacy sample-limiter tests—ensuring **zero** unintentional true-peak clipping across both programmatic API calls and CLI renders.

### 5.3 Browser Studio v4 — Character Director UI

Extending Browser Studio v3 (`src/studio/ui/{index.html,studio.js,studio.css,stage-gizmo.js,dope-sheet.js}`):

1. **Live `characterFps` Cadence Toggle (`12 / 24 / 30 / 45 / 60 fps`):** Inspector selector bound to the active `StickCharacterRig`, letting directors preview twos/threes vs. 60fps fluid splines live in Studio without editing scene code.
2. **Searchable Pose & Action Library Drawer (`character-panel.js`):** Fetches offline `assets/poses/` and `assets/actions/` from `/assets/` (via `AssetRegistry`), filters by category/tag (`NFC`-normalized), and applies poses or schedules actions onto the selected rig/timeline.
3. **Interactive `StageGizmo` IK Handles (`stage-gizmo.js`):** When a `StickCharacterRig` is selected, renders SVG target handles for `handL`, `handR`, `footL`, `footR`, and `headLookAt` in logical stage coordinates, updating `rig.setIkTarget()` live and persisting layout overrides.
4. **`DopeSheet` Action Clips Row (`dope-sheet.js`):** Displays multi-beat Alan Becker action blocks, `footLock` contact ticks, and expression markers with click-to-seek and drag-to-nudge timing sync.
5. **Desktop Open Scene Action:** Toolbar button `"Open Scene…"` visible/enabled in `--desktop` mode calling `POST /api/desktop/open-scene` with `x-fremion-desktop-token` + `x-fremion-token`.

---

## 6. R5 Anti-Bloat Entry Gates (`G1`–`G6`) Compliance Matrix

Every proposed Wave 6 capability is checked against the six mandatory R5 gates in [`docs/ROADMAP.md`](ROADMAP.md#L99-L110):

| R5 Gate | Desktop `.exe` & `--desktop` (`W6-M2`) | `30–60fps` Splines & IK (`W6-M3`) | Pose/Action Library (`W6-M4`) | Chunk Recycling & Peak Safety (`W6-M1`) | Studio v4 Character UI (`W6-M5`) |
|---|---|---|---|---|---|
| **G1. Core Contract Purity** | Zero changes to `Composition`, `Node`, `Timeline`, or `VisualAuditor` contracts; launcher wraps existing `fremion studio`. | Additive `characterFps`, `footLock`, `expression`, and spline evaluators; existing `12fps` `fpsStep` & `setPose` unchanged. | Pure additive schemas (`fremion.pose/v1`, `fremion.action/v1`) and `ASSET_CATEGORIES` values (`pose`, `action`). | Preserves chunk metadata/cache-key schema; adds optional `recycleEvery` & `cdpTimeoutMs` with safe defaults. | Extends existing `StageGizmoController` & `DopeSheetController` via additive UI hooks. |
| **G2. Zero Heavy Dependencies** | `< 200 KB` `.exe` compiled with built-in Windows `csc.exe` + system Edge/Chrome/WebView2; **zero** Electron, **zero** `~90 MB` SEA binary, **zero** npm deps. | 100% pure JS ESM math (`evaluateCubicHermite`, `evaluateCatmullRom`, `solveTwoBoneIK`). | Static JSON files under `assets/` + pure ESM `stick-action-library.js`. | Uses existing Node 24 + Chrome CDP + FFmpeg only. | 100% pure browser ESM + CSS/SVG; zero React/Vite/Webpack. |
| **G3. Seek-Invariance Determinism** | Studio UI & server reload preserve deterministic frame scrubbing. | Spline evaluation, quantized `characterFps`, and `footLock` world pins compute purely from integer `frame` + initial snapshots (`0 -> 500 -> 120 -> 500` identical). | Pose/action compilation registers deterministic `Timeline` actions + `resetToInitialState()` snapshots. | Chunk boundary recycling produces bit-identical per-chunk `.mp4` frames verified by dual-render determinism. | UI scrubbing and gizmo previews invoke `comp.evaluate(frame)` identically to headless render. |
| **G4. Visual QA Compliance** | Launcher window defaults `1440×900` preserving stage aspect & safe-grid inspection. | Facial vectors & smear wedges respect `#060608` palette, `<= 2` accents, and exact `getLocalBounds()`. | Poses/actions use `StickCharacterRig` bounds and `VisualAuditor` accent checks. | Zero visual changes; prevents stale/corrupt frames on long renders. | Character panel respects Obsidian `#060608` / `#101014` Studio design tokens. |
| **G5. Audio & Bilingual Support** | Full NFC title/scene path handling (`--desktop` + WinForms UTF-8/UTF-16 interop). | Actions auto-bind `FOLEY_PRESETS` (`tick`, `whoosh`, `impact`, `subDrop`); zero silent heavy impacts. | Every action JSON carries deterministic `sfx` cues; all metadata normalized `.normalize('NFC')`. | `OfflineMixer` true-peak safety guarantees `-1.0 dBTP` headroom across CLI & API. | Live `WebAudioPlayer` playback stays sample-accurate with `OfflineMixer`. |
| **G6. Non-Goal Justification** | Strictly a lightweight host for Fremion Studio (not a general IDE or NLE). | Focused 2D stick-figure educational acting (explicitly no 3D meshes, skeletal FBX, or physics ragdolls). | Curated educational/Alan Becker gesture library (not generic mocap). | Production reliability for `90s–300s` explainers. | Focused 2D character directing inside existing Studio workspace. |

---

## 7. Wave 6 Milestone Matrix (`W6-M1` → `W6-M5`, `ADR-021` → `ADR-025`)

```mermaid
flowchart LR
    W5["Wave 5 Baseline (e04189e)"] --> M1["W6-M1 (ADR-021)<br/>Chunk Recycle + CDP Timeout<br/>+ OfflineMixer Peak Safety"]
    W5 --> M2["W6-M2 (ADR-022)<br/>Desktop Studio .exe (<200KB)<br/>+ CLI --desktop Mode"]
    W5 --> M3["W6-M3 (ADR-023)<br/>30-60fps Spline Kinematics<br/>+ FootLock IK + Expressions"]
    M3 --> M4["W6-M4 (ADR-024)<br/>32+ Poses & 18+ Actions<br/>+ AssetRegistry SHA-256"]
    M2 --> M5["W6-M5 (ADR-025)<br/>Studio v4 Character UI<br/>+ 60fps Showcase Scene"]
    M1 --> M5
    M4 --> M5
```

| Milestone | ADR | Disjoint Target Files | CLI / API Specification | Test Targets & Host Constraints |
|---|---|---|---|---|
| **`W6-M1`** — Resilient Chunked Rendering & Audio Peak Safety | `ADR-021` | `src/render/headless-renderer.js` (`parseRenderOptions`, `withSceneCdpHarness`, `renderSceneToMp4`), `src/render/cdp-client.js`, `src/audio/offline-mixer.js`, `bin/fremion.js` (`cmdRender`), `test/w6m1.render-resilience.test.js` | • CLI: `fremion render ... --recycle-every <N>` (default `8`, `0` = off) & `--cdp-timeout <ms>` (default `45000`).<br>• API: `renderSceneToMp4({ recycleEvery, cdpTimeoutMs })` returning `stats.chunksRecycled`, `stats.workerSessions`.<br>• Audio: `OfflineMixer({ peakSafe: true })` enforces 4x true-peak `<= -1.0 dBTP` even when `mastering: false` (explicit `peakSafe: false` opt-out preserved). | • Unit tests verify worker recycle batching, zero temp-dir/Chrome slot leaks, custom `commandTimeoutMs`, and `<= -1.0 dBTP` true-peak safety.<br>• Host constraint: Windows Chrome 3-slot semaphore (`47911–47913`) must release cleanly between recycled batches. |
| **`W6-M2`** — Lightweight Windows Desktop Studio `.exe` & `--desktop` | `ADR-022` | `desktop/FremionStudioLauncher.cs`, `scripts/build-studio-exe.mjs`, `package.json`, `src/studio/desktop-launcher.js`, `src/studio/server.js` (`/api/health`, `/api/desktop/*`), `bin/fremion.js` (`cmdStudio` optional `scenePath` under `--desktop`), `test/w6m2.desktop-studio.test.js`, `test/e2e/tier4/s14-desktop-studio.e2e.mjs` | • Build: `npm run build:studio-exe` emits `< 200 KB` `dist/fremion-studio.exe` via `csc.exe` + generated Obsidian `.ico`.<br>• CLI: `fremion studio [scenePath] --desktop` & `--desktop-token <hex>`.<br>• Server API: `GET /api/health` (plus optional `/api/desktop/health` alias), `POST /api/desktop/open-scene`, `POST /api/desktop/shutdown` (timing-safe token + loopback `Host`/`Origin`). | • Unit + E2E tests verify token enforcement (`403` on missing/bad token), `--desktop` isolated profile launch, clean `POST /api/desktop/shutdown`, `0` orphan processes, and `dist/fremion-studio.exe` size `< 200 KB` on Windows (`csc.exe` gated in CI/local Windows check). |
| **`W6-M3`** — High-FPS (`12–60fps`) Kinematics, Splines, Foot-Lock & Expressions | `ADR-023` | `src/core/easing.js`, `src/primitives/stick-kinematics.js`, `src/primitives/stick-character-rig.js`, `src/qa/visual-auditor.js`, `src/index.js` (`stick-kinematics` export), `test/index.barrel.test.js` (`64 -> 65`), `test/w6m3.character-kinematics.test.js` | • `StickCharacterRig({ characterFps: 12\|24\|30\|45\|60, expression, groundY })`.<br>• Pure splines `evaluateCubicHermite`, `evaluateCatmullRom`.<br>• `footLock` pinning windows solving leg IK to stationary world foot pins.<br>• `enableSwingSmear({ autoThresholdRadPerSec })` + 7 facial expressions. | • Unit tests verify `12/24/30/45/60` quantization seek invariance, `0.00 px` foot drift inside `footLock` windows, `scaleX * scaleY === 1`, zero NaNs at coincident/over-extended IK targets, and `VisualAuditor` accent compliance.<br>• Preserve 100% browser-safe `src/index.js`. |
| **`W6-M4`** — Offline Alan Becker Pose (`>= 32`) & Action (`>= 18`) Library | `ADR-024` | `assets/poses/*.json`, `assets/actions/*.json`, `assets/manifest.json`, `src/core/asset-registry.js`, `src/assets/manifest-verifier.js`, `src/primitives/stick-action-library.js`, `src/qa/asset-auditor.js`, `src/index.js` (`stick-action-library` export), `test/index.barrel.test.js` (`65 -> 66`), `test/w6m4.pose-action-library.test.js` | • `ASSET_CATEGORIES` extended with `'pose'`, `'action'` (plus `manifest-verifier.js` & `ASSET_CATEGORY_PREFIX_RE`).<br>• `loadPosePreset()`, `loadActionClip()`, `playCharacterAction(rig, timeline, actionIdOrObj, opts)`.<br>• Strict schema validation (`fremion.pose/v1`, `fremion.action/v1`) + NFC tags + deterministic `FOLEY_PRESETS` cues. | • `AssetRegistry.verifyAll()` passes 100% SHA-256 checks for all `>= 32` poses and `>= 18` actions.<br>• `AssetAuditor` + `AudioAuditor` verify zero remote URLs, finite bone bounds, and coupled SFX cues. |
| **`W6-M5`** — Studio v4 Character Director UI & 60fps Showcase | `ADR-025` | `src/studio/server.js` (`/character-panel.js` static route whitelist), `src/studio/ui/{index.html,studio.js,studio.css,stage-gizmo.js,dope-sheet.js,character-panel.js}`, `scenes/wave6-character-showcase/{scene.js,director-brief.json}`, `test/w6m5.studio-v4.test.js`, `test/e2e/tier4/s15-wave6-character.e2e.mjs` | • Studio v4 UI: `characterFps` cadence toggle (`12..60`), searchable Pose/Action drawer, SVG IK handles (`handL/R`, `footL/R`, `headLookAt`), `DopeSheet` action row, `"Open Scene…"` desktop button.<br>• Showcase scene demonstrating 60fps vs 12fps side-by-side acting, foot-locked curve walking, equation pushing, and `-14 LUFS` audio. | • Studio v4 E2E passes with `0` console errors; showcase renders with `--chunks --recycle-every 8` and passes `ffprobe`, `VisualAuditor`, `AudioAuditor`, `AssetAuditor`, and dual-render determinism. |

---

## 8. Verification Checklist for Docs & Subsequent Implementation Waves

- All internal links in `docs/WAVE6_DEEP_RESEARCH.md` and `docs/ROADMAP.md` resolve on disk.
- Zero private local TTS names, personal OS usernames/paths, or banned font references appear in Wave 6 specifications.
- Every Wave 6 implementation milestone (`W6-M1` → `W6-M5`) creates its corresponding ADR (`docs/adr/021-*.md` → `025-*.md`) and runs `node --check`, `npm test`, `node bin/fremion.js audit`, and `npm run test:e2e`.

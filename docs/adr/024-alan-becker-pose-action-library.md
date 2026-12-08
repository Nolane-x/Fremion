# ADR-024: Offline Alan Becker Pose (`32`) & Action (`18`) Asset Library (`W6-M4`)

- **Status:** Accepted
- **Wave:** Wave 6 — Milestone 4 (`W6-M4`)
- **Parent Research:** [WAVE6_DEEP_RESEARCH.md](../WAVE6_DEEP_RESEARCH.md) (§4.1 & §7 `W6-M4`)
- **Target File(s):**
  - `assets/poses/*.json` (`32` parametric poses, schema `fremion.pose/v1`)
  - `assets/actions/*.json` (`18` choreographed action clips, schema `fremion.action/v1`)
  - `assets/manifest.json` (SHA-256 & byte-length entries for all `pose/*` and `action/*` assets)
  - `src/core/asset-registry.js` (`ASSET_CATEGORIES` extended with `'pose'` and `'action'`)
  - `src/assets/manifest-verifier.js` (`classifyCategory`, `buildAssetId`, deterministic pose/action metadata in `generateAssetManifest`)
  - `src/qa/asset-auditor.js` (`ASSET_CATEGORY_PREFIX_RE`, `poseId`/`actionId`/`poseAssetId`/`actionAssetId`/`_appliedAssetIds` offline & traversal checks)
  - `src/primitives/stick-action-library.js` (**New:** `POSE_SCHEMA_VERSION`, `ACTION_SCHEMA_VERSION`, `validatePosePreset`, `validateActionClip`, `PoseActionLibrary`, `loadPosePreset`, `loadActionClip`, `applyPosePreset`, `playCharacterAction`, `sequenceCharacterActions`)
  - `src/index.js` (`stick-action-library.js` barrel re-export)
  - `test/index.barrel.test.js` (`65 -> 66` browser-safe modules)
  - `test/w5m4.assets-cartography.test.js` (`ASSET_CATEGORIES` assertion updated)
  - `test/w6m4.pose-action-library.test.js`
- **Dependencies:** [ADR-018](./018-editorial-media-soundscapes.md) (`AssetRegistry` & `manifest-verifier`), [ADR-019](./019-automated-qa-studio-v3.md) (`AssetAuditor`), [ADR-023](./023-high-fps-character-kinematics.md) (`StickCharacterRig`, `stick-kinematics.js`), [ROADMAP.md](../ROADMAP.md) (R5 Entry Gates `G1`–`G6`)

---

## 1. Context & Problem Statement

Wave 6 Milestone 3 (`ADR-023`) introduced selectable `12–60fps` character kinematics, $C^1$ Cubic Hermite / Centripetal Catmull-Rom pose tracks (`evaluatePoseTrack`), analytical `footLock` pinning, volume-preserving squash & stretch, velocity-gated `SwingSmear`, and 7 Obsidian geometric facial expressions. However, scene authors and Browser Studio still lacked a curated, reusable, SHA-256-verified library of Alan Becker-caliber stances, locomotion cycles, explanation gestures, physical interactions, and kinetic extremes—along with a deterministic compiler to apply, loop, and crossfade clips onto `StickCharacterRig` + `Timeline` + `AudioEventGraph`.

---

## 2. Architectural Decisions

### 2.1 Versioned Asset Schemas (`fremion.pose/v1` & `fremion.action/v1`)

1. **`assets/poses/*.json` (`32` Poses — `fremion.pose/v1`):**
   - Covers 6 categories: **Stance & Idle** (`4`), **Locomotion** (`4`), **Explain & Present** (`5`), **Physical Interaction** (`5`), **Alan Becker Kinetic Extremes** (`8`), and **Emotion & Beat Holds** (`6`).
   - Exact schema: `{ schema: "fremion.pose/v1", id, name, category, tags, license, bones: { torsoTilt, headTilt, shoulderL, elbowL, shoulderR, elbowR, hipL, kneeL, hipR, kneeR }, expression, squash? }`.
   - `validatePosePreset()` rejects non-plain objects, prototype-pollution keys (`__proto__`, `constructor`, `prototype`), unknown keys, invalid schema versions, non-finite/out-of-bounds angles, invalid `CHARACTER_EXPRESSIONS`, and invalid `squash`, while NFC-normalizing all strings (`name`, `category`, `tags`).

2. **`assets/actions/*.json` (`18` Actions — `fremion.action/v1`):**
   - Multi-beat (`>= 3` keyframes) clips (`walk_cycle_60`, `sprint_dash_60`, `hero_leap_land`, `push_equation`, `climb_axis_rungs`, `point_and_explain`, `double_take_shock`, `think_to_eureka`, `anticipation_strike`, `backflip_settle`, `slide_stop_skid`, `celebrate_jump`, `wave_greeting`, `lift_and_place`, `dodge_and_counter`, `pace_while_thinking`, `dramatic_reveal_turn`, `drop_in_landing`).
   - Specifies `defaultFps: 60` (`VALID_CHARACTER_FPS`), `durationSec > 0`, `interpolation` (`"catmull-rom"` | `"hermite"`), monotonic normalized `keyframes[i].t` in `[0..1]` referencing `pose/<stem>` (`poseId`) with optional `bones` overrides, `offsetX`/`offsetY`, `squash`, `facing` (`1` | `-1`), and `expression`.
   - Normalized `footLock` (`{ left: [[u0, u1], ...], right: [[u0, u1], ...] }` strictly in `[0..1]`), optional `smear` (`enabled`, `limb`, `autoThresholdRadPerSec`, `duration`, `angleDelta`, `opacity`), and deterministic `sfx` cues validated strictly against canonical `FOLEY_PRESETS`.

### 2.2 Browser-Safe Offline Loading, `AssetRegistry` & `AssetAuditor` Integration

- **`ASSET_CATEGORIES` (`src/core/asset-registry.js`):** Extended to `['font', 'icon', 'archival', 'map', 'sfx', 'katex', 'pose', 'action']`.
- **`manifest-verifier.js`:** `classifyCategory()` maps `assets/poses/*` -> `'pose'` and `assets/actions/*` -> `'action'`; `buildAssetId()` emits `pose/<stem>` and `action/<stem>`; `generateAssetManifest()` emits deterministic `license: 'MIT'`, `tags`, `name`, `poseCategory`/`actionCategory`, `defaultFps`, and `durationSec` metadata into `assets/manifest.json`.
- **`PoseActionLibrary` (`src/primitives/stick-action-library.js`):**
  - 100% browser-safe pure ESM (zero static `node:*`, `src/render/*`, `src/studio/*`, or `manifest-verifier.js` imports).
  - Enforces `strictOffline: true`, resolves assets exclusively through `AssetRegistry` (with guarded dynamic `node:fs/promises` fallback only inside Node runtime), integrates with `RenderGate`, supports optional SHA-256 verification (`loadAll({ verifySha256: true })`), and exposes NFC-normalized `listPoses({ category, tag, query })` and `listActions({ category, tag, query })`.
- **`AssetAuditor` (`src/qa/asset-auditor.js`):**
  - `ASSET_CATEGORY_PREFIX_RE` updated with `pose|action`.
  - Collects `poseId`, `actionId`, `poseAssetId`, `actionAssetId`, and `rig._appliedAssetIds` across `Stage` and `Timeline` targets, rejecting remote URLs, path traversal, unmanifested IDs, and SHA-256 mismatches.

### 2.3 Deterministic Action Compilation (`playCharacterAction` & `sequenceCharacterActions`)

- `applyPosePreset(rig, poseOrId, opts)` applies normalized bones, expression, and volume-preserving squash while recording `'pose/<id>'` in `rig._appliedAssetIds`.
- `playCharacterAction(rig, timeline, actionOrId, opts)` validates cached action/pose references loudly, applies `characterFps`, expands `loopCount` with seamless C¹ seam merging, scales normalized `footLock` windows into timeline seconds, schedules deterministic `timeline.sfx(...)` cues (unless `muteSfx: true`), configures velocity-gated `enableSwingSmear(...)` and optional `SpringRibbon` coupling, and compiles cleanly via `rig.playPoseTrack(...)`.
- `sequenceCharacterActions(rig, timeline, entries, opts)` compiles multi-clip sequences into a single seek-invariant `Timeline` action with smooth $C^1$ Hermite `crossfadeSec` transitions, cumulative root translation, partitioned `footLock` windows, and coupled `FOLEY_PRESETS` cues.

---

## 3. R5 Anti-Bloat Entry Gates (`G1`–`G6`)

- **G1 (Core Contract Purity):** Pure additive schemas and `AssetRegistry` categories; zero changes to `Composition`, `Node`, `Timeline`, or `VisualAuditor` contracts.
- **G2 (Zero Heavy Dependencies):** Static JSON assets + pure ESM `stick-action-library.js` (`65 -> 66` barrel modules in `src/index.js`).
- **G3 (Seek-Invariance Determinism):** All `playCharacterAction` and `sequenceCharacterActions` evaluations are purely frame/time-derived (`0 -> 240 -> 45 -> 180 -> 0 -> 240` identical) and cleanly isolate `Timeline.bake()` sibling targets.
- **G4 (Visual QA Compliance):** All 32 poses and 18 actions render within `StickCharacterRig` bounds and pass Chrome CDP + `VisualAuditor` checks.
- **G5 (Audio & Bilingual Support):** NFC-normalized Vietnamese/English names and tags; deterministic `FOLEY_PRESETS` cues mastered cleanly `<= -1.0 dBTP` via `OfflineMixer`.
- **G6 (Non-Goal Justification):** Curated 2D educational & Alan Becker acting library (no generic 3D mocap or skeletal retargeting bloat).

# ADR-070: Split Browser/Node Video-to-Motion Pipeline (`MotionRetargeter` + `VideoMotionExtractor`, `W13-M4`)

- **Status:** Accepted
- **Date:** 2026-12-26
- **Wave / Milestone:** Wave 13 — Milestone 4 (`W13-M4`, Pillar 3)
- **Supersedes / Extends:** `ADR-067` (`W13-M1`), `ADR-068` (`W13-M2`), `ADR-069` (`W13-M3`), `ADR-061` (`W12-M7` / `fremion.motion/v2`)
- **Companion Docs:** [../WAVE13_DEEP_RESEARCH.md](../WAVE13_DEEP_RESEARCH.md), [../ROADMAP.md](../ROADMAP.md)
- **Target Files (`W13-M4`):** `src/primitives/motion-retargeter.js`, `src/render/video-motion-extractor.js`, `src/index.js`, `src/qa/visual-auditor.js`, `test/index.barrel.test.js`, `test/w13m4.video-to-motion.test.js`, `test/w13m4.video-to-motion.integration.test.js`, `.github/workflows/ci.yml`, `docs/adr/{070-wave13-video-to-motion-pipeline,README}.md`, `docs/{ROADMAP,WAVE13_DEEP_RESEARCH}.md`

---

## 1. Context & Problem Statement

Before `W13-M4`, `fremion.motion/v2` carried a passive `retargetSource` provenance seam (`kind: 'video-pose'`, `sourceRef`, `confidenceMin`, `fps`, `mapping`), with no deterministic landmark retargeter, signal-smoothing pipeline, foot-contact anti-skate lock, adaptive keyframe compressor, or bounded FFmpeg video silhouette extractor. Introducing Python, MediaPipe native runtimes, ONNX, or WASM models would violate R5 Gate G2 (zero heavy runtime dependencies) and cross-OS determinism.

---

## 2. Decisions

1. **Split Browser/Node Architecture (`90 -> 91` barrel modules, `visited.size >= 92`):**
   - `src/primitives/motion-retargeter.js` is 100% browser-safe pure JS ESM (zero `node:*`, `src/studio/*`, `src/render/*`, ML/Python/WASM/ONNX, `Math.random`, `Date.now`, `performance.now`, or `Georgia`).
   - `src/render/video-motion-extractor.js` is strictly Node-only (reuses `discoverFfmpegBinary` and `discoverFfprobeBinary` from `src/render/ffmpeg-muxer.js`, with a local abortable `ffprobe` `spawn` helper so `ffmpeg-muxer.js` remains untouched) and is **never** imported by `src/index.js` or `src/primitives/*`.

2. **Deterministic Signal Conditioning:**
   - `MEDIAPIPE_POSE_33_NAMES` (indices `0..32`), `DEFAULT_MEDIAPIPE_BONE_MAPPING` (validated verbatim against `validateRetargetSource()`), `RETARGET_MAX_KEYFRAMES = 512`, and local frozen mirrors `RETARGET_HARD_JOINT_LIMITS` / `RETARGET_DEFAULT_JOINT_CONSTRAINTS`.
   - `filterOneEuroSeries`: fixed-`dt = 1 / fps` One-Euro adaptive low-pass filter over scalar `number[]` or `{ x, y, z? }[]` preserving metadata with zero mutation.
   - `applySavitzkyGolay`: exact integer-rational convolution kernels `w5` (`[-3,12,17,12,-3]/35`), `w7` (`[-2,3,6,7,6,3,-2]/21`), and `w9` (`[-21,14,39,54,59,54,39,14,-21]/231`) with deterministic edge clamping, preserving polynomials up to degree 2/3 on interior samples.

3. **Occlusion Gap Interpolation, Exact FK Retargeting & Anti-Skate Locking:**
   - `fillOcclusionGaps`: requires strictly ascending frame indices, linearly interpolates missing / low-confidence entries using frame-index spacing, holds leading/trailing edges, emits `confidence: 0` (omitting misleading `visibility`) when original coordinates are non-finite, and sanitizes all-missing entries to explicit `confidence: 0, interpolated: false` with non-finite coordinates replaced by `null`.
   - `detectFootContactWindows` & `lockFootContacts`: velocity + floor-proximity detector with scale-aware defaults (`trackSpan > 2 || maxAbsCoord > 2` selects pixel-scale `velocityThreshold = 2.0` px/frame and `floorTolerance = Math.max(2.0, (maxY - minY) * 0.12)`; normalized coordinates use `velocityThreshold = Math.max(1e-4, trackSpan * 0.015)` and `floorTolerance = Math.max(1e-3, (maxY - minY) * 0.12)`) returning frozen `{ startFrame, endFrame, anchorX, anchorY }` windows and pinning grounded feet to exact `(anchorX, anchorY)` (`0.00 px` skate) with optional smooth outside-window release blend.
   - `retargetLandmarksToPose`: exact inversion of `StickCharacterRig._solveJoints()` FK equations (`spineAngle = -PI/2 + f * torsoTilt`, `headAngle = spineAngle + f * headTilt`, `upperArmAngle = PI/2 - f * shoulder`, `forearmAngle = upperArmAngle - f * elbow`, `thighAngle = PI/2 - f * hip`, `shinAngle = thighAngle + f * knee`), supporting MediaPipe 33-landmark arrays, generic 2D/3D keypoint objects, validated `fallbackPose`, and custom `opts.mapping` resolution before canonical fallbacks (excluding fallback keys explicitly remapped to a different target), clamped through `clampPoseToHardLimits()`.
   - Contiguous-run smoothing & unwrapping: `retargetPoseStreamToMotion()` and `retargetSilhouetteStreamToMotion()` partition non-uniform streams into contiguous integer-frame runs (`frame[i] - frame[i - 1] === 1`), running One-Euro (fresh filter state per run, honoring explicit `oneEuro.fps`) and Savitzky-Golay independently per run; silhouette streams also unwrap `principalAxisRad` modulo `π` within each run and store `opts.mapping` strictly as validated provenance metadata. `footLock` tries the alternate knee sign when clamping breaks reach under tight `jointConstraints` and emits residual diagnostics via non-enumerable `FOOT_LOCK_DIAGNOSTICS_SYMBOL` and optional `onFootLockDiagnostic` callback.

4. **Adaptive Keyframe Compression & `fremion.motion/v2` Emission:**
   - `simplifyKeyframesDouglasPeucker`: iterative stack-based multi-channel (10-bone L-infinity) Ramer-Douglas-Peucker simplification over non-negative integer frames preserving endpoints, tightening epsilon via binary search and falling back to minimum-error interior decimation on identical-epsilon ties so output is guaranteed `<= maxKeyframes <= 512`.
   - `retargetPoseStreamToMotion` and `retargetSilhouetteStreamToMotion` validate all options up-front via shared `validateRetargetSidecarOptions()` (including `oneEuro`, `footLock`, and nested fields) and emit validated `fremion.motion/v2` documents passing `validateMotionSidecar()` verbatim, normalizing Unicode to NFC with UTF-16-bounded code-point-safe slicing (never splitting surrogate pairs even after `validateMotionSidecar()` `.slice()` checks), snapping `character.fps` to `VALID_CHARACTER_FPS` while recording exact `retargetSource.fps`, and rounding bone angles safely inside `HARD_JOINT_LIMITS` (preventing `Math.PI` rounding overflow to `3.1416`).

5. **Bounded Streaming FFmpeg Silhouette Extractor (`src/render/video-motion-extractor.js`):**
   - Enforces plain-object `opts`, strict boolean `darkForeground`, `maxWidth <= 320` (default `160`), `maxHeight <= 180` (default `90`), `maxFrames <= 600` (default `300`), `targetFps ∈ [1, 60]`, `probeTimeoutMs ∈ [1, 120_000]`, and pre-probe `backgroundRgba` buffer length `>= 16` bytes (plus post-probe `>= outW * outH * 4` bytes).
   - `extractVideoToMotionSidecar()` runs `validateRetargetSidecarOptions()` before touching disk or spawning `ffprobe`/`ffmpeg`.
   - Rejects missing files, directories, symlinks, zero-byte/corrupt media, and out-of-range `startSec` loudly; uses an abortable local `ffprobe` spawn helper and streams `rawvideo rgba` frames incrementally from `stdout` (holding `< 1` partial frame in RAM) with border-median auto-background estimation, alpha-aware background subtraction when `backgroundRgba` includes alpha, UTF-8 byte-capped `stderr` (`<= 8192` bytes, trimming incomplete trailing multi-byte sequences before decoding), and safe `'error'` listeners on `stdout`/`stderr`.
   - Terminates child `ffprobe`/`ffmpeg` cleanly on `AbortSignal`, timeout, frame cap, or fatal error with zero orphan processes.

6. **VisualAuditor Wrapper Parity:**
   - Imports `/src/primitives/motion-retargeter.js` in `buildSceneObjectWrapperSource` with zero static `studio`/`render` imports and zero new named exports.

---

## 3. Consequences

- **Positive:** Fully deterministic, dependency-free video-to-motion workflow producing human-editable `fremion.motion/v2` sidecars with exact `StickCharacterRig` FK fidelity and safe bounded memory usage on `i3-7020U` / `7.9 GB RAM`.
- **Trade-offs:** Silhouette extraction captures aggregate centroid, principal-axis tilt, and stride-energy motion rather than full 33-joint monocular pose inference; full 33-landmark pose JSON (e.g., MediaPipe exported externally) feeds directly into `retargetPoseStreamToMotion()`.
- **Verification:** Verified by `test/w13m4.video-to-motion.test.js` (`unit-matrix`), `test/w13m4.video-to-motion.integration.test.js` (`linux-integration` with real FFmpeg `lavfi` synthesis), `test/index.barrel.test.js` (`91` modules, `visited.size >= 92`), `test/w7m1.ci-hygiene.test.js`, `test/w12m7.character-motion.test.js`, `test/w13m1.sidecar-parity-foundation.test.js`, `test/w13m2.character-rig-3d.test.js`, and `test/w13m3.motion-state-machine.test.js`.

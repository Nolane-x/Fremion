# ADR-023: High-FPS (`12–60fps`) Character Kinematics, Splines, Foot-Lock IK & Expressive Face Grammar (`W6-M3`)

- **Status:** Accepted
- **Wave:** Wave 6 — Milestone 3 (`W6-M3`)
- **Parent Research:** [WAVE6_DEEP_RESEARCH.md](../WAVE6_DEEP_RESEARCH.md) (§3 Track 2 & §7 `W6-M3`)
- **Target File(s):**
  - `src/core/easing.js` (`evaluateCubicHermite`, `evaluateCatmullRom`)
  - `src/core/timeline.js` (additive `onTimelineEvaluate(t, this)` second argument)
  - `src/primitives/stick-kinematics.js` (**New:** `VALID_CHARACTER_FPS`, `CHARACTER_EXPRESSIONS`, `validateCharacterFps`, `validateCharacterExpression`, `quantizeCharacterFrame`, `quantizeCharacterTime`, `evaluateCubicHermite`, `evaluateCatmullRom`, `evaluatePoseTrack`, `computeVolumePreservingScale`, `clampGroundY`, `normalizeFootLockConfig`, `solveFootLockTargets`)
  - `src/primitives/stick-character-rig.js` (`characterFps`, `setCharacterFps`, `solveTwoBoneIK` `kneeBend`/`elbowBend`/`groundY`, `groundY`/`groundSpace`/`setGroundY`, `footLock`/`setFootLock`/`clearFootLock`, `expression`/`setExpression`/`eyeLookOffset`/`setEyeLookOffset`, `enableSwingSmear({ autoThresholdRadPerSec })`, `playPoseTrack`, `getAuditSubBounds`)
  - `src/primitives/motion-fx.js` (`SwingSmear` optional `autoThresholdRadPerSec`)
  - `src/qa/visual-auditor.js` (`StickCharacterRig` expression/smear accent collection & `StickKinematicsMod` wrapper import)
  - `src/index.js` (`stick-kinematics.js` barrel re-export)
  - `test/index.barrel.test.js` (`64 -> 65` browser-safe modules)
  - `test/w6m3.character-kinematics.test.js`
- **Dependencies:** [ADR-009](./009-stick-character-rig.md) (`StickCharacterRig`), [ADR-017](./017-kinetic-acting-visual-craft.md) (`poseLayers`, `SwingSmear`, `SpringRibbon`), [ROADMAP.md](../ROADMAP.md) (R5 Entry Gates `G1`–`G6`)

---

## 1. Context & Problem Statement

`StickCharacterRig` (`ADR-009`, `ADR-017`) previously relied on linear pose blending (`lerp`) in acting macros, pure sinusoidal `walkCycle()` stepping without world-space ankle pinning, manual `fpsStep` cadence stepping, and featureless head circles. For `60fps` educational explainers (and intentional `12 / 24 / 30 / 45 / 60 fps` character cadence contrast), linear joint interpolation causes velocity kinks, root translation decouples from stride contact (foot skating), and unconstrained limbs lack ground clamping or velocity-gated smear wedges.

---

## 2. Architectural Decisions

### 2.1 Selectable Character Cadence (`12 | 24 | 30 | 45 | 60 fps`) & Integer-Safe Quantization (`src/primitives/stick-kinematics.js`)

- **`VALID_CHARACTER_FPS = Object.freeze([12, 24, 30, 45, 60])`**
- **`validateCharacterFps(fps)`**: Rejects non-number values with `TypeError` and non-finite or unsupported values with `RangeError`.
- **Integer-Safe Quantization:**
  - `quantizeCharacterFrame(frame, sceneFps = 60, characterFps = 60)`: Computes bucket index via `Math.floor((baseFrame * characterFps) / sceneFps + 1e-9)` when `characterFps < sceneFps`, returning the canonical first scene frame of that bucket so `q(q(f)) === q(f)` and floating-point boundary drift (e.g. `(5/60) * 24 === 1.9999999998`) never mis-quantizes.
  - `quantizeCharacterTime(t, characterFps = 60, sceneFps = 60)`: Snaps near-exact `sceneFps` frame multiples before computing `bucket / characterFps` (`Math.floor(t * characterFps) / characterFps` without float drift).
- **`StickCharacterRig` Integration:**
  - Constructor accepts optional `characterFps` (validated via `validateCharacterFps`; defaults to `60` without overriding omitted `fpsStep`, preserving 100% backward compatibility with legacy `fpsStep` rigs and parent-group `fpsStep` inheritance).
  - `setCharacterFps(fps)` validates and updates both `this.characterFps` and `this.fpsStep`.

### 2.2 Cubic Hermite & Centripetal Catmull-Rom Splines (`src/core/easing.js`, `src/primitives/stick-kinematics.js`)

- **`evaluateCubicHermite(p0, m0, p1, m1, u)`**:
  $$H(u) = (2u^3 - 3u^2 + 1)p_0 + (u^3 - 2u^2 + u)m_0 + (-2u^3 + 3u^2)p_1 + (u^3 - u^2)m_1$$
  Supports scalars, `{ x, y }` points, and plain numeric pose objects.
- **`evaluateCatmullRom(points, u, { alpha = 0.5, closed = false, parameterize = 'uniform', eps = 1e-6 })`**:
  Implements the Barry–Goldman centripetal ($\alpha = 0.5$ default) Catmull-Rom pyramid using chord increments $d_i = \max(\epsilon, \|P_{i+1} - P_i\|^\alpha)$ with safe zero-distance guards on duplicate points, guaranteeing zero cusps/loops/overshoots and finite output.
- **`evaluatePoseTrack(keyframes, u, { interpolation = 'catmull-rom', alpha = 0.5 })`**:
  Computes $C^1$-continuous trajectories across bone angles, root `(x, y)` offsets, volume-preserving `squash` (`scaleX * scaleY === 1`), `eyeLookOffset`, and discrete `expression` / `facing` holds.

### 2.3 Volume-Preserving Squash & Stretch, Ground Clamp & `footLock` Pinning IK

- **`computeVolumePreservingScale(squashRatio, bounds?, opts?)`**:
  Clamps `squashRatio` safely against `0 / NaN / Infinity` (`[minScale=0.05, maxScale=20]`) and enforces `scaleX * scaleY === 1` cleanly.
- **Extended `solveTwoBoneIK(root, target, l1, l2, bendDirOrOpts = 1, eps = 1e-4)`**:
  Accepts either numeric `bendDir` or `{ bendDir, kneeBend, elbowBend, eps, groundY }` while preserving 100% existing signature compatibility and zero-NaN clamping.
- **`groundY` & `groundSpace` (`'world' | 'local'`)**:
  `clampGroundY` prevents ankles from penetrating below `groundY` (`y <= groundY` in Canvas2D `+Y` down) and re-solves leg IK (`hip -> knee -> foot`) when FK or IK would cross below the floor.
- **Anti-Skate `footLock` Windows (`{ left: [[t0, t1], ...], right: [[t0, t1], ...] }`)**:
  During any active window `[t0, t1]`, the planted ankle's world coordinate at touchdown `t0` (either explicit pin or deterministically sampled from `Timeline` / touchdown state without forward-only drift) is held fixed within `<= 0.01 px` while pelvis `(x, y)` translates forward and `solveTwoBoneIK()` bends the hip/knee to reach that world pin.

### 2.4 Velocity-Threshold Auto-`SwingSmear` & Obsidian Expression Grammar

- **`enableSwingSmear({ autoThresholdRadPerSec, ... })`**:
  Computes deterministic finite-difference lookback angular velocity (`|sweep| / dt` between `t - dt` and `t`) with zero mutable state across backward seeks, suppressing smear rendering below `autoThresholdRadPerSec`.
- **7 Minimal Geometric Expressions (`CHARACTER_EXPRESSIONS`)**:
  `neutral | curious | focused | excited | shocked | proud | thinking`, validated loudly (`TypeError` / `RangeError`) and rendered strictly inside the head circle using `#060608` / `#F5F5F7` / optional `expressionColor` (`showExpression` defaults to `false` unless `expression` or `showExpression: true` is supplied, preserving pixel-identical legacy tests).
- **`eyeLookOffset: { x, y }`** coupled with `headLookAt` tilts eye/pupil placement cleanly inside the head boundary.

---

## 3. R5 Anti-Bloat Entry Gates (`G1`–`G6`)

- **G1 (Core Contract Purity):** Additive `evaluateCubicHermite` / `evaluateCatmullRom` and 2nd argument `(t, timeline)` on `onTimelineEvaluate`; existing `StickCharacterRig` defaults and `fpsStep` untouched.
- **G2 (Zero Heavy Dependencies):** Pure browser-safe ESM (`64 -> 65` barrel modules in `src/index.js`); zero `node:*`, WebGL, or external deps.
- **G3 (Seek-Invariance Determinism):** All spline tracks, `characterFps` quantization (`12 | 24 | 30 | 45 | 60`), `footLock` world pins, and `autoThresholdRadPerSec` smears are 100% seek-invariant (`0 -> 500 -> 120 -> 500 -> 120`).
- **G4 (Visual QA Compliance):** Expressions remain inside `headRadius` (`getLocalBounds()` exact), obey `#060608` contrast & `<= 2` accent budget, and register with `VisualAuditor`.
- **G5 (Audio & Bilingual Support):** NFC-normalized strings and deterministic `FOLEY_PRESETS` compatibility preserved.
- **G6 (Non-Goal Justification):** Strictly focused 2D educational stick-figure kinematics (zero 3D skeletons, FBX, or ragdoll physics).

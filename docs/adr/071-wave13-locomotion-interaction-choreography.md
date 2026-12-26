# ADR-071: Procedural Locomotion, Physical Interaction, Character Behavior & Multi-Actor Choreography (`W13-M5`)

- **Status:** Accepted
- **Date:** 2026-12-26
- **Wave / Milestone:** Wave 13 — Milestone 5 (`W13-M5`, Pillar 4)
- **Supersedes / Extends:** `ADR-067` (`W13-M1`), `ADR-068` (`W13-M2`), `ADR-069` (`W13-M3`), `ADR-070` (`W13-M4`), `ADR-061` (`W12-M7` / `fremion.motion/v2`)
- **Companion Docs:** [../WAVE13_DEEP_RESEARCH.md](../WAVE13_DEEP_RESEARCH.md), [../WAVE13_VISION.md](../WAVE13_VISION.md), [../ROADMAP.md](../ROADMAP.md)
- **Target Files (`W13-M5`):** `src/primitives/procedural-locomotion.js`, `src/primitives/physical-interaction.js`, `src/primitives/character-behavior.js`, `src/director/choreography-director.js`, `src/index.js`, `src/qa/visual-auditor.js`, `test/index.barrel.test.js`, `test/w13m5.locomotion-choreography.test.js`, `.github/workflows/ci.yml`, `docs/adr/{071-wave13-locomotion-interaction-choreography,README}.md`, `docs/{ROADMAP,WAVE13_DEEP_RESEARCH}.md`

---

## 1. Context & Problem Statement

Before `W13-M5`, Fremion could stage 2D `StickCharacterRig` and 3D `CharacterRig3D` actors, compile `MotionStateMachine` graphs, and retarget motion streams into `fremion.motion/v2`, but `behaviorIntent` and `physicsBindings` remained passive validated metadata. Scenes lacked arc-length parameterized anti-skate locomotion, socket-based prop grip/throw timelines, live behavior/gaze/breathing execution, and collision-free multi-actor choreography with stereo spatialized Foley across mixed 2D+3D casts.

---

## 2. Decisions

1. **Four Browser-Safe Pure-JS ESM Modules (`91 -> 95` barrel modules, `visited.size >= 96`):**
   - Zero `node:*`, zero `src/render/*`, zero `src/studio/*`, zero new runtime dependencies, zero `Math.random()`/`Date.now()`/`performance.now()`, zero `Georgia`, zero external URLs, zero `innerHTML`, zero `ctx.filter`, and strict `.normalize('NFC')` on user-facing strings.
   - Strict plain-object own-key validation rejecting `__proto__`, `constructor`, `prototype`, non-enumerable own keys, non-plain objects, `NaN`/`Infinity`, and unknown enums/sockets/moods/presets loudly.
   - Seamless dual support for both `StickCharacterRig` (2D) and `CharacterRig3D` (3D) without assuming `CharacterRig3D` exposes `.x`, `.y`, or `.getWorldPosition()`.

2. **`src/primitives/procedural-locomotion.js` (`ProceduralLocomotion` / `bakeLocomotionPlan`):**
   - Integrates cumulative arc length `s(frame)` via exact chord / 4-substep composite Simpson quadrature on `pathFn` / `catmull-rom` waypoints, computing continuous gait phase `φ` (exact `s / strideLength` when fixed stride; monotonic `ds / midStride(v)` integral when speed-adaptive across `walk` / `brisk` / `run`).
   - Window-smoothed finite-difference acceleration torso lean (exact `0` on constant speed/pause) with opposing `headStabilization ∈ [0, 1]`.
   - Grounded anti-skate `footLock` stance windows (`stanceDuty ∈ [0.4, 0.85]`) pinning each planted foot to constant window anchor coordinates (midpoint `groundArr` on ramps, `0.00 px` drift inside stance), cycloid swing arcs, sticky pause facing hysteresis (pre-baked deterministically), 2D defaults (`hipHeight = 72`, `pelvisBobAmp = 4`, `minStride = 42`, `baseStride = 76`, `maxStride = 96`, `maxFootReach = 82`, dynamically clamping defaulted `maxStride` against slope-aware `0.98 * maxFootReach` margin), and meter-scaled 3D defaults (`hipHeight = 1.2`, `pelvisBobAmp = 0.05`, `hipWidth3D = 0.28`, `minStride = 0.45`, `baseStride = 0.85`, `maxStride = 1.35`, `walkSpeed = 1.1`, `briskSpeed = 1.9`, `runSpeed = 2.8`, `maxLift = 0.28`, `maxFootReach = 1.3666667`, `leanGain = 0.055`, `pauseSpeedEps = 1e-3`).
   - `applyToRig` supports `ikOffset` translation (preserving `footLock` under personal-space separation), clears stale `footL`/`footR` IK targets when `useIk === false`, and un-applies the unrotated plan lateral offset before rotating the full rig `hipWidth3D` offset by `rig.rotation`.
   - Emits WeakMap-deduped (update-by-ID on `preset`/`volume`/`pan`/`pitch`/`label` changes) speed-scaled, stereo-panned foot-plant Foley cues validated through `resolveFoleyPreset()` (`'tick'` / `'click'` / `'impact'` defaults; `'step'` is not a valid shipped preset).

3. **`src/primitives/physical-interaction.js` (`PropGripTimeline` / `PhysicsBindingSolver`):**
   - `PropGripTimeline` performs O(log K) binary-search evaluation across `'grab'`, `'release'`, `'throw'` (exact analytic ballistic arc with unbounded closed-form geometric bounce series for `0 < r < 1` and periodic elastic rebound for `r = 1`, zero-gravity floor clamping, underground upward-throw continuity, and `C0`-continuous Coulomb sliding friction starting at `settleTime` with static/kinetic horizontal drive support and 4th-order RK4 with static-capture for oblique 3D horizontal drive), `'push'`, and `'pull'` handoffs over all `16` `STICK_PROP_SOCKETS`, scaling 2D↔3D socket/prop bridges via `worldToPxScale`, and rejecting overlapping intervals, conflicting `handoffTo`, duplicate explicit event IDs, and forbidden keys (including `evaluatePropState` and `bodyIds` values) loudly.
   - Emits nested-WeakMap-deduped interaction cues (updating in-place by ID on changed `preset`/`volume`/`pan`/`pitch`/`label`) including attenuated multi-bounce impact cues (up to `32` bounces above velocity threshold, with impact positions evaluated directly from the throw's ballistic equation and frames clamped strictly before the next event) and giver-attributed release cues on same-frame `handoffTo` (falling back to the prior event when release omits `actorId`/`position`).
   - `PhysicsBindingSolver` validates and executes `fremion.motion/v2` `physicsBindings` (`<= 32` bindings, schema-matched without importing `src/studio/*`) across all 5 modes: `'follow'`, `'spring'` (exact closed-form underdamped/critically-damped/overdamped analytic segments using un-clamped `assertRawFinite` inputs, cancellation-free underdamped `expm1`/`sin^2(u/2)` form, cancellation-free overdamped Laplace convolution for tiny stiffness, and Taylor guard for tiny `dt`), `'cloth'` (coupled to pre-baked `SpringRibbon` with monotonic `clamp(stiffness / 120, 0.05, 1)`, full signed gravity, 3D `{ x, y, z, vx, vy, vz }` points), `'rigid'` (coupled to `PhysicsWorld2D` / `SimTrace` rejecting short traces loudly and preserving signed `{ x: gx, y: -gz }` 3D gravity), and `'contact'` (exact floor clamp with volume-preserving squash/stretch `squashX * squashY === 1`). Locked keys (`id`, `anchor`, `fps`, `durationInFrames`, `seed`, `stiffness`, `damping`) are rejected in `ribbonOpts`/`bodySpecs`.

4. **`src/primitives/character-behavior.js` (`CharacterBehavior` / `evaluateBehaviorAtFrame`):**
   - Executes `behaviorIntent` (`{ mood, focusTargetId, energy, notes }`), mapping all moods (plus aliases `calm`, `happy`, `hesitant`) exclusively onto shipped `CHARACTER_EXPRESSIONS`. `normalizeBehaviorIntent` preserves `motion-sidecar.js:validateBehaviorIntent` compatibility (`mood: ''` -> `'neutral'`), while `resolveBehaviorExpression('')` throws strictly.
   - Computes 2D/3D gaze/look-at tracking with `worldToPxScale` unit normalization, rig-local `buildEulerMat3(rig.rotation)` frame transformation, facing-aware continuous behind-head `neckTwist3D`, geometry-aligned `headAbduction3D` sign (`rotX(abd)` tilts `+Z` toward `-Y`), softened 2D rear-target pitch, `Mulberry32`-seeded breathing idle harmonics, and personality-scaled anticipation/hesitation beats (`evaluateAnticipationBeat`, `scheduleReactionBeat`). Because `CharacterRig3D` has no `eyeLookOffset` property, 3D gaze drives head/neck orientation only.
   - Idempotent `applyBehaviorToRig` resets `mode: 'additive'`, `mask: 'upperBody'`, `order: 90` on pre-existing `'__behavior_intent'` pose layers on 2D `StickCharacterRig`, and tracks only written upper-body/delta bones per-bone in WeakMaps for both `usePoseLayer: false` and `CharacterRig3D` so independent lower-body locomotion updates never cause drift.

5. **`src/director/choreography-director.js` (`ChoreographyDirector`):**
   - Orchestrates `>= 1` mixed 2D+3D actors along non-overlapping `beat` / `chapter` timelines (rejecting overlapping intervals, duplicate explicit cue IDs, and `locomotion.space !== actor.space` loudly) with iterative personal-space repulsion (`resolvePersonalSpaceSeparation` on 2D `(x, y)` or 3D horizontal `(x3, y3)` preserving `z3`, pure-3D default `minSeparation = 110 / worldToPxScale`), unified pixel-space sightlines in mixed 2D+3D casts (scaling 3D object `focusTarget` to px in mixed/2D casts and 2D object `focusTarget` to m in pure-3D casts) with lagged `reactionDelayFrames`, `beat.focusTarget` injection in `applyAtFrame`, `ikOffset`-preserving locomotion separation, call-and-response weight transfers, and `resolveActorAudioTarget()` projecting `CharacterRig3D` coordinates (via optional `Viewport3D` / `camera3d` or `world3DToRig2D` + `worldToPxScale`) into `computeSpatialPan()`.
   - `bindAudioCues` (and `applyAtFrame` fallback for virtual rigless actors) samples prop interactions strictly through a pure `actorSampler` backed by pre-baked `this._frames` converted into `propTimeline.space` via `worldToPxScale`, ensuring call-order-invariant stereo panning and full support for virtual rigless actors.
   - Uses unsigned 32-bit seed range `[0, 0xFFFFFFFF]` matching `deriveSeed()` / `Mulberry32`, rejects `FORBIDDEN_KEYS` / own `Symbol` keys / duplicate NFC-normalized keys (including `propsById` `Map`s), constructs keyed dictionaries with `Object.create(null)`, and dedupes bound Foley cues via nested `WeakMap`.

6. **`VisualAuditor` & Non-Scope Guards:**
   - `src/qa/visual-auditor.js` adds only the 4 dynamic `import * as ...` lines inside `buildSceneObjectWrapperSource`, keeping `15` runtime exports (`14` named + `default`) and `0` static `studio`/`render` imports.
   - `src/studio/*`, `package.json`, `package-lock.json`, `desktop/*`, `bin/fremion-mcp.js` (`8/34`, `v1.12.1`), and `dist/` remain untouched.

---

## 3. Consequences

- **Positive:** Complete Pillar 4 acting, locomotion, prop physics, and multi-actor choreography stack ready for `W13-M8` Studio wiring and `W13-M10` flagship showcase with strict chaos-seek bit-identity.
- **Trade-offs:** 3D personal-space separation operates on the horizontal ground plane `(x3, y3)` while preserving vertical `z3` height (checking `dz` so vertically stacked actors do not falsely collide) rather than full 3D volumetric capsule sweeps; in mixed 2D+3D casts, 3D coordinates are scaled by `worldToPxScale` relative to the canonical `rig2DToWorld3D` bridge.
- **Verification:** Verified by `test/w13m5.locomotion-choreography.test.js` (`unit-matrix`), `test/index.barrel.test.js` (`95` modules, `visited.size >= 96`), `test/w7m1.ci-hygiene.test.js`, `test/w13m1.sidecar-parity-foundation.test.js`, `test/w13m2.character-rig-3d.test.js`, `test/w13m3.motion-state-machine.test.js`, `test/w13m4.video-to-motion.test.js`, and `test/w8m5.ecosystem-studio-director.test.js`.

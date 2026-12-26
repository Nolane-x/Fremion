# ADR-069: Rive-Inspired Deterministic `MotionStateMachine` (`W13-M3`)

- **Status:** Accepted
- **Date:** 2026-12-26
- **Wave / Milestone:** Wave 13 — Milestone 3 (`W13-M3`, Pillar 2)
- **Supersedes / Extends:** `ADR-067` (`W13-M1`), `ADR-068` (`W13-M2` / `CharacterRig3D`), `ADR-061` (`W12-M7` / `fremion.motion/v2`)
- **Companion Docs:** [../WAVE13_DEEP_RESEARCH.md](../WAVE13_DEEP_RESEARCH.md), [../ROADMAP.md](../ROADMAP.md)
- **Target Files (`W13-M3`):** `src/primitives/motion-state-machine.js`, `src/index.js`, `src/studio/w12/sidecars/motion-sidecar.js`, `src/qa/visual-auditor.js`, `test/index.barrel.test.js`, `test/w13m3.motion-state-machine.test.js`, `.github/workflows/ci.yml`, `docs/adr/{069-wave13-motion-state-machine,README}.md`, `docs/{ROADMAP,WAVE13_DEEP_RESEARCH}.md`

---

## 1. Context & Problem Statement

Before `W13-M3`, Fremion's character motion sidecar (`fremion.motion/v2`) carried a passive `stateMachine` schema seam validated strictly for structure and round-trip storage, without an executable runtime evaluator, guard expression parser, blend tree engine, layered bone-group stack, or seek-safe edge-triggered Foley binding. Scenes needing state-driven acting across both 2D `StickCharacterRig` and 3D `CharacterRig3D` had to hand-author every crossfade keyframe manually.

---

## 2. Decisions

1. **Browser-Safe `src/primitives/motion-state-machine.js` (`89 -> 90` barrel modules, `visited.size >= 91`):**
   - Pure JS ESM with zero `node:*`, `src/studio/*`, `src/render/*`, `eval` / `new Function` / `Function(`, `Math.random()`, `Date.now()`, `performance.now()`, or `Georgia`.
   - Normalizes all user-facing strings via `.normalize('NFC')` and fails loudly with `TypeError`, `RangeError`, or `SyntaxError` on invalid inputs.

2. **Zero-`eval` Recursive-Descent Guard AST Parser & Evaluator:**
   - `parseGuardExpression`, `evaluateGuardAst`, and `compileGuardExpression` support boolean/number/NFC-string literals, identifiers, unary `!`/`-`/`+`, binary precedence (`||` → `&&` → `== != === !==` → `< <= > >=` → `+ -` → `* / %`), and parentheses.
   - Enforces max length (`<= 256`), max AST depth (`<= 32`), strict rejection of `FORBIDDEN_GUARD_IDENTIFIERS` (`__proto__`, `constructor`, `prototype`, `globalThis`, `window`, `document`, `process`, `Function`, `eval`, `this`), dot/bracket access, function calls, assignments, bitwise ops, and division/modulo by zero (`RangeError`).
   - Reads strictly via `Object.hasOwn(env, name)` (zero prototype chain traversal).

3. **Deterministic 1D/2D Blend Trees & Layered Bone Blending:**
   - `evaluateBlendTree1D`: sorted threshold stops, boundary clamping, linear interpolation.
   - `evaluateBlendTree2D`: exact triangle barycentric coordinates for non-degenerate 3-node containing triangles, exact `1.0` coincident node weight, smooth IDW fallback for general/outside/collinear layouts, and exact unit weight partition (`sum(weights) === 1`).
   - `blendMotionLayers`: supports `override` and `additive` modes across all 11 shipped `STICK_BONE_GROUPS`, optional `pose3d` channels, and anatomical clamping via `clampPose3D`.

4. **Seek-Safe Pre-Baked Integer-Frame Tape & Edge-Triggered Foley:**
   - `MotionStateMachine.bake()` simulates integer frames `0 .. durationFrames - 1` once into frozen segments, handling scheduled `setParam`/`trigger` events (triggers clear at end of frame), wildcard `from: '*'`, `(priority desc, index asc)` ordering, `hasExitTime`/`exitTime`, `interruptible`, `maxTransitionsPerFrame` loop bounding, and frozen `fromParams` snapshots so crossfades out of blend trees remain continuous when parameters change on transition frames.
   - `evaluateAtFrame()` runs pure O(log K) binary search over baked segments (bit-identical under arbitrary chaos seeking).
   - `bindAudioCues()` validates all Foley presets via `resolveFoleyPreset`, generates deterministic `deriveSeed` keys, and dedupes via `WeakMap` across repeated calls onto `Timeline` or `createTimelineAudioBridge`.
   - `applyToRig()` and `bindToRig()` drive both 2D `StickCharacterRig` and 3D `CharacterRig3D` (`applyToRig()` explicitly zeroes `pose3d` when a state omits it and restores each rig's snapshotted `showExpression` to prevent seek leaks; `bindToRig()` forwards `startTime` into `bindAudioCues()`, which also attaches spatial `target` directly onto `addSfx()` payloads).

5. **Backward-Compatible Additive `fremion.motion/v2` Integration:**
   - `validateStateMachine` extends `SM_KEYS`, `SM_STATE_KEYS`, and `SM_TRANS_KEYS` additively, attaches optional Wave 13 fields **only** when explicitly present in input (preserving `assert.deepEqual` parity for every Wave 12 sidecar), allows `from: '*'`, and validates guard expressions via `parseGuardExpression` and Foley presets via `resolveFoleyPreset`.
   - `evaluateMotionCharacterAtFrame` lazily builds and caches a `MotionStateMachine` in a bounded LRU `Map` (max `64` entries) keyed by deterministic canonical JSON signature of `{ sm, sceneFps, durationFrames, jointConstraints, clips, basePose }` strictly when `stateMachine.enabled === true && stateMachine.states.length > 0`, deriving `durationFrames` from `opts.durationFrames ?? stage?.durationInFrames ?? stage?.timeline?.durationInFrames ?? stage?.meta?.durationFrames` before 600-frame bucket fallback. It tracks `hasExplicitPose` / `hasExplicitExpression` so empty states preserve `charDoc.basePose` / Step 1 clips / `charDoc.expression`, skips clips with `enabled === false` or `weight <= 0`, throws loudly on unresolved non-null `clipId`/`actionId`, and applies state-machine output before explicit keyframe layers override. Legacy `enabled !== true` stays completely untouched. `evaluateMotionCharacterAtFrame` / `applyMotionSidecar` remain 2D `StickCharacterRig` evaluators in `W13-M3` (standalone `MotionStateMachine.applyToRig(rig3d, frame)` already supports 3D `CharacterRig3D`; 3D sidecar `pose3d` bridging follows in later Wave 13 work).
   - Wired into `src/qa/visual-auditor.js` (`buildSceneObjectWrapperSource`) with zero static `studio`/`render` imports and zero new named exports.

---

## 3. Consequences

- **Positive:** Fully deterministic, seek-safe, zero-`eval` state machines shared across 2D `StickCharacterRig`, 3D `CharacterRig3D`, Browser Studio sidecars, and Headless renders without adding dependencies or breaking any Wave 12 sidecar or agent `403` guard.
- **Trade-offs:** State machine baking runs forward across `durationFrames` whenever canonical inputs change; bounded LRU `Map` (`64`-entry) signature caching plus stage `durationInFrames` derivation amortizes repeated `applyMotionSidecar()` / frame evaluation to O(log K) binary search per frame without thrashing.
- **Verification:** Verified by `test/w13m3.motion-state-machine.test.js`, `test/index.barrel.test.js` (`90` modules, `visited.size >= 91`), `test/w7m1.ci-hygiene.test.js`, `test/w12m7.character-motion.test.js`, `test/w12m7.character-motion-ui.test.js`, `test/w13m1.sidecar-parity-foundation.test.js`, `test/w13m2.character-rig-3d.test.js`, `test/qa.visual-auditor.test.js`, and CI `unit-matrix`.

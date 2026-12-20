# ADR-038: First-Class Manim `Animation` Hierarchy, Composition, `node.animate` Builder, `Scene` Lifecycle & Partial/Section CLI Rendering (`W9-M2`)

- **Status:** Accepted
- **Date:** 2026-12-19
- **Wave:** Wave 9 (Milestone 2)
- **Authors:** Fremion Core Team
- **Related:** `ADR-010`, `ADR-015`, `ADR-031`, `ADR-037`, [docs/ROADMAP.md](../ROADMAP.md)

---

## Context

Wave 9 Milestone 1 (`ADR-037`) brought general Manim `Mobject` tree semantics, deep copy isolation, unified `zIndex`, `setStyle` inheritance, and serializable gradients to Fremion's core scene graph. To achieve first-class Manim authoring ergonomics—where authors compose `Animation` objects (`FadeIn`, `FadeOut`, `Rotate`, `MoveAlongPath`, `MoveToTarget`, `ApplyFunction`, `ChangeSpeed`, `Write`, `Unwrite`, `Transform`, `ReplacementTransform`, `TransformMatchingTex`, `AnimationGroup`, `LaggedStart`, `LaggedStartMap`, `Succession`), chain `node.animate.<method>(...)` builders, author `class MyScene extends Scene { construct() { ... } }`, and render partial frame ranges or named sections directly from the CLI—while preserving Fremion's Constitutional integer-frame seek-invariance and 100% browser-safe barrel contract, Wave 9 Milestone 2 (`W9-M2`) adds two browser-safe core modules (`src/core/animation.js`, `src/core/scene.js`) and extends partial/section CLI rendering (`82` browser-safe barrel modules, `visited.size >= 83`).

---

## Decision

### 1. First-Class `Animation` Hierarchy & `node.animate` Builder (`src/core/animation.js`)
- **Zero Circular Core Imports:** `Node._registerAnimateFactory()` in `src/core/node.js` binds the `Node.prototype.animate` getter without `node.js` importing `animation.js`. `Node.prototype.generateTarget({ copy = true } = {})` stores an isolated copy on `this.target` for `MoveToTarget`. `Node` tracks transient per-frame animation flags `_animUpdatersSuspended`, `_suspendedAtTime`, and `_animWarpedTime` (reset cleanly in `Node.resetToInitialState()` without clobbering manual `suspendUpdaters()`/`_updatersSuspended`), and `AlwaysRedraw.onTimelineEvaluate()` guards manual `_updatersSuspended` before checking transient `_animUpdatersSuspended` so `suspendMobjectUpdating: true` remains 100% seek-invariant.
- **`Animation` Base Contract:** Supports `runTime`/`duration`, `rateFunc`/`ease` (strictly resolved via `resolveEasing`), `lagRatio`, `remover`, `introducer`, `suspendMobjectUpdating`, `name`, `audio`, and deterministic seek-safe `begin()`, `interpolate()`, `interpolateMobject()`, `interpolateSubmobject()`, `finish()`, `schedule(timeline, startTime, ctx)`, `getRunTime()`, and `getTotalDuration()`.
- **Core Animations:** `Wait`, `FadeIn`, `FadeOut`, `Rotate`, `MoveAlongPath` (`VectorPath`, polyline array, or parametric function with optional `rotateAlongPath`), `MoveToTarget`, `ApplyFunction` (node-transform or pointwise `VectorPath`), and `ChangeSpeed` (exact closed-form analytical integral for piecewise-linear speed $v(\alpha) > 0$, strictly monotonic bijective $\alpha(u)$ with zero drift).
- **Composition Classes:** `AnimationGroup`, `LaggedStart` (default `lagRatio = 0.05`), `LaggedStartMap` (unpacks `Node`/`Group` children or arrays, instantiating Animation classes or factories), and `Succession` (`lagRatio = 1` with deterministic same-target sequential state handoff).
- **Write/Unwrite & Transform Parity:** `Write`, `Unwrite`, `Transform` (in-place morph keeping `source`), `ReplacementTransform` (morph then swap visibility cleanly on forward/backward scrub), `TransformFromCopy`, `FadeTransform`, `TransformMatchingShapes`, and `TransformMatchingTex` (`TransformMatchingMath` wrapper with `keyMap` and `transformMismatches`).
- **Full `manim-animations.js` Class Parity (Zero Barrel Collisions):** `Create`, `Uncreate`, `DrawBorderThenFill`, `GrowFromCenter`, `GrowFromPoint`, `GrowFromEdge`, `GrowArrow`, `SpinInFromNothing`, `SpiralIn`, `ShrinkToCenter`, `AddTextLetterByLetter`, `ShowIncreasingSubsets`, `Indicate`, `Circumscribe`, `Wiggle`, `FocusOn`, `Flash`, `Broadcast`, `ApplyWave`, `Swap`, `CyclicReplace`, `Restore`, `Homotopy`, `ComplexHomotopy`, and `ShowPassingFlashAnim` (avoiding collision with the `ShowPassingFlash` node primitive).
- **`node.animate` & `overrideAnimation`:** Callable and chainable `AnimateBuilder` proxy (`node.animate.shift(...).scale(...).setColor(...)` and `node.animate({ runTime, rateFunc }).toEdge(...).rotate(...)`) that never mutates the live node at builder creation time and supports class-scoped `overrideAnimation(TargetClass, methodName, customFactory)`.

### 2. First-Class `Scene` Class Lifecycle & `defineScene` (`src/core/scene.js`)
- **`Scene` Lifecycle:** Constructor works standalone or with Fremion runtime context (`{ stage, timeline, audio, camera, props, renderGate, fps, width, height }`), running `setup()` → `construct()` → `teardown()` → `finalizeSections()`.
- **Deterministic Mid-Timeline Graph Ops:** `add`, `remove`, `clear`, `bringToFront`, `bringToBack`, and `addSound` preserve exact visibility windows on arbitrary forward/backward frame seeks via chronological `Timeline.set` ops when `this.time > 0`.
- **Playback & Sections:** `play(...anims, opts)` (parallel grouping, option overrides, auto-mount of unmounted targets, cursor advance), `wait(duration, opts)`, `nextSection(name, opts)`, `finalizeSections()`, `getSections()`, `getSection(nameOrIndex)`, and `resolveSceneSection(sections, nameOrIndex)`.
- **`defineScene` & Direct Subclass Export:** `defineScene(SceneClassOrFactory, meta)` produces a standard Fremion scene definition with dry-run `calculateMetadata()` automatically deriving exact `durationInFrames` and `sections`. `normalizeSceneModule()` in `src/core/composition.js` also allows exporting a raw `export default class MyScene extends Scene {}` across `resolveSceneMetadata`, `Composition.fromScene`, `headless-renderer.js`, `visual-auditor.js`, `studio/server.js`, and `bin/fremion.js`.

### 3. Partial & Section CLI Rendering (`bin/fremion.js` & `src/render/headless-renderer.js`)
- Extend `fremion render` and `renderSceneToMp4()` with `--start-frame <n>` (`startFrame`), `--end-frame <n>` (`endFrame`), and `--section <nameOrIndex>` (`section`), returning `resolvedRange` and `section` metadata.
- Loud conflict and bounds validation: reject combining `--section` with `--range`/`--start-frame`/`--end-frame`, reject combining `--range` with `--start-frame`/`--end-frame`, allow `--start-frame` or `--end-frame` alone, and reject out-of-bounds/negative/non-integer frames or unknown sections.
- Preserves exact frame-for-frame pixel determinism and audio slice parity between full renders (`0..N`) and split/section renders (`0..K`, `(K+1)..N`).

---

## Verification

- `node --check` on all new and modified `.js` files.
- Pure-Node unit suite: `test/w9m2.animation-scene.test.js` (CI-wired into `.github/workflows/ci.yml` `unit-matrix`), `test/index.barrel.test.js` (`82` browser-safe modules, `visited.size >= 83`), `test/w7m1.ci-hygiene.test.js`.
- Chrome/FFmpeg integration suite: `test/w9m2.section-render.integration.test.js` (CI-wired into `.github/workflows/ci.yml` `linux-integration`, zero overlap with `unit-matrix`) proving full render, `--section intro`/`--section morph`, `--start-frame`/`--end-frame`, pixel-level frame determinism, FFprobe A/V parity, and `fremion audit` clean (`0` errors) with zero Chrome/temp leaks.

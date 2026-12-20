# ADR-039: Multi-Camera System, Reactive Camera Tracking, `#fm-math-layer` Per-Viewport Clipping & `Camera3D` Parity (`W9-M3`)

- **Status:** Accepted
- **Date:** 2026-12-20
- **Wave:** Wave 9 (Milestone 3)
- **Authors:** Fremion Core Team
- **Related:** `ADR-010`, `ADR-031`, `ADR-033`, `ADR-037`, `ADR-038`, [docs/ROADMAP.md](../ROADMAP.md)

---

## Context

Educational STEM and documentary explainers frequently require simultaneous perspectives (split-screen comparison, Picture-in-Picture detail insets, 2×2 quad views), reactive cameras that follow moving mathematical objects or dynamically fit a group of mobjects (`MovingCamera.trackNode`, `autoZoom`, `computeFit`, `fitNodes`), locked framing cameras (`StaticCamera`), and ergonomic Manim `ThreeDScene` camera controls (`setCameraOrientation`, `lookAt`, `shortestArc`, `beginAmbientCameraRotation`, `begin3DillusionCameraRotation`).

Wave 9 Milestone 3 (`W9-M3`) delivers a unified, 100% browser-safe, integer-frame deterministic Multi-Camera subsystem (`src/core/multi-camera.js`, `83` browser-safe barrel modules, `visited.size >= 84`), full dual-layer Canvas2D + `#fm-math-layer` per-viewport clipping with zero duplicate DOM `id`s, Hyper-Render multi-viewport dedup safety, Browser Studio parity, and `Camera3D` orientation/illusion parity with zero regressions on Wave 1–9 suites.

---

## Decision

### 1. Multi-Camera Core (`src/core/multi-camera.js`)
- **Zero Circular Core Imports:** `src/core/multi-camera.js` imports only `palette.js`, `camera.js`, and `node.js`. `Stage` imports `isMultiCamera` from `./multi-camera.js` with zero cycles.
- **`MovingCamera` (extends `Camera`):**
  - `frameWidth` / `frameHeight` getters and setters (`width / zoom`, `height / zoom`) with strict positive-finite validation.
  - `saveState()` / `restore()` (`restoreState()` alias, `getSavedState()`) throwing loudly if called prior to `saveState()`.
  - Frame-pure reactive updater lifecycle (`addUpdater`, `removeUpdater`, `clearUpdaters`, `suspendUpdaters`, `resumeUpdaters`, `hasUpdaters`, `_runUpdaters`, `evaluateUpdaters`) matching `Node.addUpdater` conventions with default `priority = 100`.
  - Deterministic `trackNode(node, opts)` (`offset`, `bounds`, `autoZoom`, `followRotation`, `priority`, returning `{ stop(), updater }`), `stopTracking()`, `computeFit(nodes, opts)`, `fitNodes(nodes, opts)`, and `autoZoom(nodes, opts)`.
- **`StaticCamera` (extends `Camera`):** Locked framing camera (`locked = true`, `setLocked(bool)`) immune to shake/drift and throwing on `focusOn()` while locked.
- **`CameraViewport`:** Pixel (`'px'`) or `'normalized'` sub-viewport with strict bounds validation, `resolveRect(stageWidth, stageHeight)`, `visible`, `zIndex`, `bg`, `borderColor`, `borderWidth`, `borderRadius`, NFC `label`, `includeHud`, and optional per-viewport `nodeFilter(node)` predicate.
- **`MultiCamera`:** `isMultiCamera = true`, viewport registry (`addViewport`, `removeViewport`, `getViewport`, `getViewports`, `getOrderedViewports`, `setActiveViewport`, `getActiveViewport`, `getActiveCamera`), presets (`splitHorizontal`, `splitVertical`, `pictureInPicture`, `quadGrid`), and single-camera proxy parity (`x`, `y`, `zoom`, `rotation`, `getTransformMatrix`, `applyTransform`, `worldToScreen`, `screenToWorld`, `focusOn`, `captureInitialState`, `resetToInitialState`, `copy`).

### 2. Dual-Layer `Stage`, `Timeline`, `Scene`, `Studio` & Hyper-Render Integration
- **`Stage.setCamera(camera)` & Multi-Viewport `renderFrame()`:** Renders each visible viewport in stable `(zIndex, insertionOrder)` order clipped to `resolveRect(W, H)` (with rounded-rect clipping when `borderRadius > 0`), translated to `(rect.x, rect.y)`, respecting `zIndexMode: 'local' | 'global'`, `vp.nodeFilter`, `vp.includeHud`, crisp viewport borders, and NFC corner labels rendered via bundled `TYPOGRAPHY.sans` (zero `Georgia`).
- **Per-Viewport `#fm-math-layer` Clipping & Zero Duplicate DOM `id`s:** `Stage._syncMathLayer()` mounts one clipped `.fm-vp-math-layer` (`overflow: hidden`, `border-radius`, exact viewport `left`/`top`/`width`/`height`) per visible viewport. The first visible viewport mounts the canonical `MathExpr` / `TransformMatchingMath` / `MathDerivation` DOM element; secondary viewports clone it with every `[id]` attribute re-scoped (`fm_vp_${vpIdx}_${safeVpId}_${origId}`) so **zero duplicate DOM `id`s** ever exist in `document`. Stale viewport containers and clones are pruned cleanly on viewport changes or `setCamera()` back to single-camera mode.
- **Deterministic Camera Updater Pass (`Timeline` & `Studio`):** `Timeline._collectAllCameras()` discovers registered cameras, stage cameras, and all `vp.camera` instances inside `MultiCamera`, snapshots/resets all of them in `bake()`/`_resetAllTargets()`, excludes cameras from the node-updater pass, and executes camera updaters AFTER node updaters and `onTimelineEvaluate()` in ascending `(priority, regOrder, camIdx, localOrder)` order. `src/studio/ui/studio.js` mirrors this exact pass in `runNodeUpdaters()`.
- **Hyper-Render Dedup (`src/render/headless-renderer.js`):** `computeStaticStateKey()` explicitly serializes all `MultiCamera` viewports (rect, style, `nodeFilter` tag, and every viewport camera's `{ x, y, zoom, rotation, shakeTrauma, driftAmp }`) and returns `null` whenever any visible viewport camera has `driftAmp > 0`, `shakeTrauma > 0`, or active updaters — guaranteeing zero false static-frame freezes when a secondary/PiP camera moves.
- **`Scene.setCamera(camera)` & `VisualAuditor`:** `Scene.setCamera()` atomically updates `stage.setCamera()`, `scene.camera`, and `timeline.registerCamera()`. `VisualAuditor.captureCameraMomentumState()` tracks all visible viewport cameras so secondary/PiP camera movement counts as active visual momentum.

### 3. `Camera3D` Parity (`src/primitives/camera-3d.js`)
- `setCameraOrientation({ phi, theta, gamma, zoom, distance, focalDistance, focalLength, target, frameCenter })` (atomic validation before mutation; `focalDistance` getter/setter alias for `focalLength`).
- `lookAt(target, { eye, up, gamma })`: exact pole-safe spherical inversion placing `getBasis().camPos === eye` and `project(target) === (0, 0)` to `< 1e-6`, rejecting `eye === target` or `dist <= nearClip`.
- `moveCamera(..., { shortestArc = false })`: validates boolean `shortestArc`, preserves `false` default for multi-revolution spin compatibility, and performs exact shortest-arc angular interpolation for `theta`/`phi`/`gamma` when `shortestArc: true`, plus `frameCenter`/`focalDistance` aliases.
- `beginAmbientCameraRotation({ rate, about, at })` / `stopAmbientCameraRotation(at)` and deterministic, zero-discontinuity `begin3DillusionCameraRotation({ rate, originPhi, originTheta, amplitudePhi, amplitudeTheta, at })` / `stop3DillusionCameraRotation(at)` with full `snapshotState()`, `restoreSnapshot()`, `copy()`, and `Viewport3D` proxy support.

---

## Verification

- `node --check` on all new and modified `.js` files.
- Pure-Node unit suite: `test/w9m3.multi-camera.test.js` (CI-wired into `.github/workflows/ci.yml` `unit-matrix`), `test/index.barrel.test.js` (`83` browser-safe modules, `visited.size >= 84`), `test/w7m1.ci-hygiene.test.js`.
- Chrome integration suite: `test/w9m3.multi-camera.integration.test.js` (CI-wired into `.github/workflows/ci.yml` `linux-integration`, zero overlap with `unit-matrix`) proving real Headless Chrome split-screen & PiP rendering with Canvas2D + KaTeX `MathExpr` (`\htmlId`), zero duplicate DOM `id`s in `#fm-math-layer`, distinct clipped viewport RGB pixels, and Hyper-Render dedup safety when only the PiP camera moves.
- Backward-compatibility verification on `test/w8m3.three-d-engine.test.js`.

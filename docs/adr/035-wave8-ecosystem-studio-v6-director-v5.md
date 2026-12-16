# ADR-035: Wave 8 Ecosystem Integration — `ExcalidrawCodec` Round-Trip, AI Director v5 STEM Manim Archetypes & Browser Studio v6 (`W8-M5`)

- **Status:** Accepted
- **Date:** 2026-12-15
- **Wave:** Wave 8 (Milestone 5)
- **Authors:** Fremion Core Team
- **Related:** `ADR-019`, `ADR-025`, `ADR-029`, `ADR-031`, `ADR-032`, `ADR-033`, `ADR-034`, [docs/ROADMAP.md](../ROADMAP.md)

---

## Context

Wave 8 Milestones `W8-M1` through `W8-M4` introduced Fremion's full Manim-grade mathematical runtime: reactive `ValueTracker` / `AlwaysRedraw`, `LinearTransformGrid` v2, `ComplexPlane`, `MatrixNode`, the pure Canvas2D 3D engine (`Camera3D`, `Viewport3D`, `ThreeDAxes`, `Vector3D`, `Plane3D`, `TangentPlane3D`, `LinearTransform3D`, `ParametricSurface3D`, `ParametricCurve3D`, `Polyhedron3D`, `pinNodeTo3D`), `NumberLine` / `UnitInterval`, `GeometryKit`, `MathGraph` / `DiGraph`, `FourierEpicycles`, and `SampleSpace`.

Before building the Wave 8 Flagship Showcase (`W8-M6`), these primitives must be first-class citizens across all three creator surfaces—bidirectional Excalidraw storyboards (`ExcalidrawCodec`), automated brief compilation (`AI Director v5`), and interactive authoring (`Browser Studio v6`)—without increasing the browser-safe barrel footprint (`src/index.js` remains strictly `80` browser-safe modules, zero static `node:*` imports, zero WebGL/Three.js, zero `Georgia`).

---

## Decision

### 1. Bidirectional `ExcalidrawCodec` Wave 8 Round-Trip (`src/bridge/excalidraw-codec.js`)
- Register all Wave 8 visual primitives (`LinearTransformGrid`, `ComplexPlane`, `MatrixNode`, `Viewport3D`, `NumberLine`, `UnitInterval`, `MathGraph`, `DiGraph`, `SampleSpace`, `Angle`, `RightAngle`, `ArcBetweenPoints`, `Sector`, `Annulus`, `RegularPolygon`, `StarPolygon`, `DashedLine`, `BraceBetweenPoints`, `FourierEpicycles`) in `ATOMIC_COMPOSITE_TYPES`, `WAVE2_WAVE3_ATOMIC_TYPES`, `INTRINSIC_SIZED_ATOMIC_TYPES` (where intrinsic-sized), and `WAVE8_OFFCENTER_BOUNDS_TYPES`.
- Serialize and deserialize deep Wave 8 state deterministically in `sceneToExcalidraw()` → `excalidrawToSceneSpec()` → `generateSceneModule()`, including:
  - `Viewport3D.camera3d` + declarative `objects3d` (`ThreeDAxes`, `Vector3D`, `Arrow3D`, `Plane3D`, `TangentPlane3D`, `LinearTransform3D`, `ParametricSurface3D`, `ParametricCurve3D`, `Polyhedron3D`).
  - `ComplexPlane` conformal `COMPLEX_MAPS` preset detection and `mapProgress`.
  - `SampleSpace` hierarchical `tree` serialization and reconstruction.
  - Deferred scene bindings via `customData.fremion`: `moveCamera`, `pinTo3D` (`viewport.pinNodeTo3D(...)`), `syncMatrixNodeId` (`graph.bindAdjacencyMatrix(matrix)`), `animateTraversal` (`graph.runBfs`/`runDfs`/`runDijkstra`/`runMst`/`runTopoSort`/`runGreedyColoring` → `graph.animateTraversal(...)`, throwing `ExcalidrawCodecError` on unknown algorithm names), and `animateProgress`.
- Guarantee `< 0.05px` coordinate fidelity, deterministic output across repeated serialization, and `0` `auditSceneGeometry` errors on generated modules.

### 2. AI Director v5 STEM Manim Presets & Shot Archetypes (`src/director/director-pipeline.js`)
- Add 4 STEM Manim domain presets to `DOMAIN_PRESETS` (preserving all existing presets):
  - `'linear-algebra-3b1b'`
  - `'complex-analysis'`
  - `'calculus-3d'`
  - `'graph-probability'`
- Export `MANIM_SHOT_ARCHETYPES` with strict validation in `validateDirectorBrief()` (throwing `DirectorValidationError` on unknown `archetype` values):
  1. `manim_linear_transform` (`LinearTransformGrid` v2 polar decomposition + `MatrixNode` + KaTeX determinant)
  2. `manim_complex_map` (`ComplexPlane` conformal map animation + KaTeX mapping formula)
  3. `manim_surface_3d` (`Viewport3D` + `ThreeDAxes` + `ParametricSurface3D` + `TangentPlane3D` + `moveCamera` + high-contrast 3D-pinned `\hat{n}` KaTeX label)
  4. `manim_polyhedron_3d` (`Viewport3D` + `Polyhedron3D` + `moveCamera` + Euler characteristic $V - E + F = 2$)
  5. `manim_graph_algo` (`DiGraph` or undirected `MathGraph` for `mst`/`directed: false` + live `bindAdjacencyMatrix(MatrixNode)` + deterministic traversal animation across `bfs`/`dfs`/`dijkstra`/`mst`/`topo`/`greedyColoring`)
  6. `manim_bayes_space` (`SampleSpace` Bayes partition + `UnitInterval` + Bayes theorem KaTeX)
  7. `manim_fourier_taylor` (`FourierEpicycles` animated harmonics + Fourier series KaTeX)
- Every generated scene compiles via `briefToExcalidraw` → `briefToSceneBlueprint` → `briefToSceneModule` with Obsidian restraint (`<= 2` accents, zero `Georgia`, NFC Vietnamese) and passes real Headless Chrome 2-pass `runVisualAudit` with `0` errors across every beat.

### 3. `VisualAuditor` Parity & `camera3d` Sidecar Contract (`src/qa/visual-auditor.js`, `src/studio/server.js`, `src/render/headless-renderer.js`)
- Add `RiemannGroup` to `buildSceneObjectWrapperSource` in `src/qa/visual-auditor.js` for scene-object audit parity.
- Extend `validateLayoutSidecar()`, `applyLayoutSidecar()`, `applySidecarsToScene()`, `captureStageLayoutSnapshot()`, `restoreStageLayoutSnapshot()`, `POST /api/sidecar` (alongside `/api/layout`), and headless renderer sidecar application with strictly validated `nodes[id].camera3d` overrides (`phi`, `theta`, `gamma`, finite `zoom > 0`, finite `distance > 0`; invalid values throw `RangeError` / HTTP `400`).

### 4. Browser Studio v6 Reactive Inspector & 3D Orbital Gizmo (`src/core/{stage,composition,signal}.js`, `src/studio/ui/{index.html,studio.css,studio.js,stage-gizmo.js}`)
- **Tracker Registration & Discovery:** Add `Stage.registerTracker(name, tracker)` / `Stage.getTrackers()`, preserve `ctx.setupResult` in `Composition.setup()`, and preserve optional validated `{ min, max, step, meta }` bounds on `ValueTracker`. Studio v6 discovers trackers across `stage.getTrackers()`, `ctx.setupResult.trackers`, scene/stage metadata, node properties, and `timeline` tween targets.
- **`ValueTracker` Live Inspector (`#fm-tracker-panel`):** Renders live range sliders, numeric inputs, per-tracker `Reset`, and `Reset All`. Scrubbing overrides the tracker value live, re-runs frame-pure `Node` updaters and `AlwaysRedraw.onTimelineEvaluate()`, redraws canvas + `#fm-math-layer` immediately, and cleanly restores Timeline control on Reset.
- **`AlwaysRedraw` `REACTIVE` Badge & Ephemeral Child Protection:** Marks `AlwaysRedraw` rows with `.fm-badge-reactive` (`REACTIVE`), child count, and `key:cached`/`key:frame` status (reading `_keyFn`/`_builderFn`); clicking or dragging any ephemeral auto-child routes selection cleanly to the enclosing `AlwaysRedraw` parent to prevent broken sidecar overrides on transient children.
- **`Viewport3D` Orbital Gizmo (`#fm-orbit-gizmo`):** Selecting a `Viewport3D` mounts a floating orbital orientation widget with live projected `X` (`#EAB308`), `Y` (`#60A5FA`), `Z` (`#FFFFFF`) axes, direct pointer-drag orbiting (`φ`/`θ`), numeric `φ / θ / γ / zoom` controls, `Reset`, full bounded Undo/Redo (`Ctrl+Z`/`Ctrl+Y`), and durable persistence via `POST /api/sidecar` → `*.layout.json`.

---

## Verification

- `node --check` on all 12 modified/new `.js` files (`src/bridge/excalidraw-codec.js`, `src/core/{composition,signal,stage}.js`, `src/director/director-pipeline.js`, `src/qa/visual-auditor.js`, `src/render/headless-renderer.js`, `src/studio/{server.js,ui/stage-gizmo.js,ui/studio.js}`, `test/w8m5.ecosystem-studio-director.test.js`).
- `node --test test/w8m5.ecosystem-studio-director.test.js` (`10/10` passing, `0` failures):
  - Part 1: Full Wave 8 `ExcalidrawCodec` round-trip (`< 0.05px` fidelity, deterministic, `0` `auditSceneGeometry` errors).
  - Part 2: All 4 STEM Manim presets & all 7 Manim shot archetypes validated, compiled to ESM, and passing real Headless Chrome 2-pass `runVisualAudit` (`0` errors across all beats).
  - Part 3: `RiemannGroup` `runVisualAudit` wrapper parity & `applySidecarsToScene` `camera3d` validation/application.
  - Part 4: Real Headless Chrome CDP Browser Studio v6 E2E (`ValueTracker` live scrubbing + reset, `AlwaysRedraw` `REACTIVE` badge + child routing, `Viewport3D` `#fm-orbit-gizmo` live drag + `Ctrl+Z`/`Ctrl+Y` Undo/Redo + `/api/sidecar` persistence + fresh `Composition` `applySidecarsToScene`, `0` Chrome console errors).
- Regression suites: `test/index.barrel.test.js` (`80` browser-safe modules), `test/bridge.excalidraw-codec.test.js`, `test/director.spatial-world.test.js`, `test/studio.v3.test.js`, `test/w6m5.studio-v4.test.js`, `test/w7m4.editorial-studio-director.test.js`, `test/w7m1.ci-hygiene.test.js`.
- CI wired: `test/w8m5.ecosystem-studio-director.test.js` added to `.github/workflows/ci.yml` (`linux-integration`).

# ADR-073: Acyclic Procedural Graph Engine & Bounded Pre-Baked Simulations (`W13-M7`)

- **Status:** Accepted
- **Date:** 2026-12-27
- **Wave / Milestone:** Wave 13 — Milestone 7 (`W13-M7`, Pillar 6A)
- **Extends:** [ADR-067](./067-wave13-alan-becker-vfx-architecture.md) (§2.4 strictly acyclic `src/core/procedural-graph.js` rule)
- **Companion Docs:** [../WAVE13_DEEP_RESEARCH.md](../WAVE13_DEEP_RESEARCH.md), [../ROADMAP.md](../ROADMAP.md)
- **Target Files (`W13-M7`):** `src/core/procedural-graph.js`, `src/sim/fluid-sim-2d.js`, `src/sim/cloth-soft-voronoi.js`, `src/index.js`, `src/qa/visual-auditor.js`, `test/w13m7.procedural-graph-sims.test.js`, `test/index.barrel.test.js`, `.github/workflows/ci.yml`, `docs/adr/{073-wave13-procedural-graph-fluid-cloth-voronoi,README}.md`, `docs/{ROADMAP,WAVE13_DEEP_RESEARCH}.md`

---

## 1. Context

Wave 13 Pillar 6 requires a deterministic, browser-safe procedural DAG evaluator plus bounded 2D fluid, cloth, soft-body, and fracture simulations that scrub bit-identically on low-RAM hardware (`i3-7020U` / `7.9 GB RAM`, Risk **R2**) without introducing circular core imports (Risk **R3**) or prototype-pollution / code-execution sinks (Risk **R6**).

## 2. Decisions

1. **Strictly Acyclic `src/core/procedural-graph.js` (Barrel #98):**
   - Contains **zero static imports** from `src/primitives/*`, `src/sim/*`, `src/render/*`, `src/studio/*`, or `node:*` (imports only `deriveSeed` from `./prng.js`).
   - All node operators register exclusively through injected operator maps / `registerOperator(name, def)`.
   - Exports `GRAPH_PORT_TYPES`, `GRAPH_SCHEMA_VERSION` (`fremion.graph/v1`), `GRAPH_LIMITS`, `isGraphTypeCompatible`, `validateProceduralGraphSpec`, `topologicalSortGraph`, `validateSubGraphAsset`, `instantiateSubGraph`, `ProceduralGraphEngine`, and `createProceduralGraph`.
   - Enforces Kahn topological sort with strict code-unit tie-breaking (zero `localeCompare`), explicit cycle detection listing cycle nodes/path, typed port contracts, single-edge enforcement on non-array inputs, bounded LRU 64-bit FNV-1a content-addressed memoization (`maxMemoEntries: 2048`), selective `invalidateNode(id)`, and `.fremion-graph.json` sub-graph validation with recursion/depth guards.

2. **Bounded Eulerian `FluidSim2D` (`src/sim/fluid-sim-2d.js`, Barrel #99):**
   - Pre-allocated `Float32Array` ping-pong buffers implementing Stam Stable Fluids (seeded emitters/impulses, vorticity confinement, 20-iteration damped Jacobi divergence-free projection with free-slip tangential and no-penetration normal velocity walls plus zero-gradient Neumann scalar/pressure boundaries, semi-Lagrangian backtrace advection, dissipation & finite clamps).
   - Lossless `Float32Array` (`u`, `v`, `density`) checkpoints every `FLUID_CHECKPOINT_INTERVAL = 30` frames enforcing `3 * 4 * nx * ny <= FLUID_CHECKPOINT_BUDGET_BYTES` (`131,072` bytes = `128 KB`). Square grids up to `104×104` (`129,792` B) and non-square grids such as `128×64` (`98,304` B) are accepted; `105×105` (`132,300` B) and `128×128` (`196,608` B) are rejected loudly with `RangeError`.
   - Note: `104×104` is mathematically `129,792 B <= 131,072 B` (within the exact `128 KB` per-checkpoint budget). At the maximum `maxCheckpoints: 256` cap, aggregate checkpoint RAM reaches `256 × 129,792 B = 33,226,752 B` (`~31.7 MiB`, excluding the 10 active ping-pong scratch buffers).
   - Includes `evaluateAtFrame`, `getStateHash`, `measureDivergence`, `sampleVelocity`, `sampleDensity`, `getCheckpointStats`, and pure-JS Obsidian `renderToRgbaBuffer` (zero `ctx.filter`).

3. **Pre-Baked `ClothMesh2D`, `SoftBody2D`, and `VoronoiFracture2D` (`src/sim/cloth-soft-voronoi.js`, Barrel #100):**
   - `ClothMesh2D`: bounded `(cols × rows)` XPBD structural/shear/bend cloth with `0.00 px` pinned vertices, harmonic/seeded turbulence wind, and circle/capsule collider projection.
   - `SoftBody2D`: closed polygon ring XPBD solver with exact analytical signed-area gas-pressure constraint and anti-inversion guard.
   - `VoronoiFracture2D`: exact convex Sutherland-Hodgman half-plane Voronoi clipping (watertight shards conserving base polygon area `< 1e-6` relative error), exact ear-clipping triangulation (`triangulatePolygonEarClip`), deterministic post-`fractureFrame` linear + seeded angular motion with floor bounces, and deduped `FOLEY_PRESETS` / `computeSpatialPan` audio cues (`buildFractureAudioCues`).

4. **Strict Input Hygiene:**
   - All three modules enforce plain-object checks (`Object.prototype` or `null`), reject `__proto__`/`constructor`/`prototype`, non-enumerable own keys, Symbol keys, duplicate NFC/NFD keys, `NaN`/`Infinity`, normalize `-0` to `0`, and normalize user-facing strings via `.normalize('NFC')`.

## 3. Verification

- Pure-Node unit & adversarial suite: `test/w13m7.procedural-graph-sims.test.js` (wired into CI `unit-matrix`).
- Browser-safe barrel completeness: `100` modules, `visited.size >= 101` (`test/index.barrel.test.js` + `.github/workflows/ci.yml`).
- `src/qa/visual-auditor.js` adds only 3 dynamic `import * as` lines inside `buildSceneObjectWrapperSource`, keeping `15` runtime exports and `0` static `studio`/`render` imports.
- Scene node (`ProceduralGraphNode`), `graph-sidecar.js` (`fremion.graph/v1`), and Studio UI integration remain scheduled for `W13-M8` (`ADR-074`).

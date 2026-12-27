# ADR-076: Wave 13 Flagship Showcase (`scenes/wave13-alan-becker-vfx/`), Tier 4 E2E `S22`, `v1.13.0` Release Parity & `< 200 KB` Desktop EXE (`W13-M10`)

- **Status:** Accepted (`W13-M10`)
- **Date:** 2026-12-27
- **Wave / Milestone:** Wave 13 Milestone 10 (`W13-M10` / Pillar 7)
- **Barrel Impact:** Unchanged (`101` browser-safe modules, `visited.size >= 102`; `src/index.js` untouched)
- **MCP Impact:** Unchanged (`10` resources / `46` tools); `MCP_SERVER_INFO.version` bumped `'1.12.1'` → `'1.13.0'`
- **Release Target:** `v1.13.0`

## Context

Milestones `W13-M1` through `W13-M9` (`ADR-067`–`ADR-075`) completed all seven Wave 13 deterministic pillars: unified sidecar parity foundation (`sidecar-pipeline.js`), unified 2D+3D character rig (`CharacterRig3D`), Rive-inspired deterministic `MotionStateMachine`, split browser/Node Video-to-Motion (`MotionRetargeter` + `video-motion-extractor.js`), procedural locomotion / prop grip / physics bindings / behavior / choreography, pure-JS VFX compositing + NCC/Hartley DLT planar tracking (`compositor-sidecar.js` + `video-plate-io.js`), strictly acyclic `ProceduralGraphEngine` + bounded `FluidSim2D` / `ClothMesh2D` / `SoftBody2D` / `VoronoiFracture2D`, `ProceduralGraphNode` + `graph-sidecar.js` + Studio UI integration, and MCP evolution (`8/34` → `10/46`) with HTTP `403` non-destructive agent guards.

`W13-M10` delivers the cohesive flagship showcase proving all seven pillars working together end-to-end, locks Tier 4 opaque-box verification (`S22`) and pure-Node CI gating (`test/w13m10.flagship-wave13.test.js`), bumps version parity to `v1.13.0`, rebuilds and locally verifies the `< 200 KB` Windows Desktop Studio `.exe` and cross-platform release archives, and synchronizes repository documentation.

## Decision

1. **Flagship Showcase `scenes/wave13-alan-becker-vfx/` (`20s`, `1,200` frames @ `1920×1080`, `60fps`):**
   - `director-brief.json`: 3-chapter Vietnamese editorial brief (`#EAB308` amber & `#60A5FA` slate-blue accents, `#060608` Obsidian canvas).
   - `captions.vtt`: strictly NFC-normalized Vietnamese + math captions aligned to the 3 acts.
   - `scene.graph.json` (`fremion.graph/v1`): valid acyclic ambient corner signal graph (`waveSine` → `polygonRing` + bounded `fluidSim2D` with `transparentBg: true`), applied via `applyGraphSidecar`.
   - `scene.compositor.json` (`fremion.compositor/v1`): subtle Obsidian-safe grade/halation (`intensity: 0.14`)/grain (`opacity: 0.02`, `Stage._grainTiles`), applied via `applyCompositorSidecar`.
   - `scene.js` (100% browser-safe pure ESM):
     - **Act 1 (`0.0s–6.5s`):** `Viewport3D` + `Camera3D` + `ThreeDAxes` + `Mesh3D` slate-blue depth pillar + `CharacterRig3D` morphing smoothly `spaceBlend: 0 → 1` driven by `ProceduralLocomotion` (`φ(s) = s / strideLength`, anti-skate `footLock`, footstep Foley) and `CharacterBehavior` (mood `curious → proud`, gaze, breathing).
     - **Act 2 (`6.5s–13.5s`):** Two 2D `StickCharacterRig` actors orchestrated by paired `MotionStateMachine` instances (zero-`eval` guard AST `speed > 0.4 && grounded`, 1D blend tree, `STICK_BONE_GROUPS.upperBody` layer, catcher raise-arms anticipation), pre-baked `PropGripTimeline` (`grab` → exact analytic ballistic `throw` → zero-jump catch at `actor_b`'s raised `handL` → bouncing `throw` drop), `PhysicsBindingSolver` (`spring` follower synced to exact baked orb path), and `ChoreographyDirector` (personal-space separation, sightlines, stereo `computeSpatialPan()` Foley).
     - **Act 3 (`13.5s–20.0s`):** `retargetPoseStreamToMotion` (33-landmark synthetic stream → FK summary), `trackPlanarQuad` (deterministic 2-frame synthetic quad solve) + `exportMatchMoveToCameraSidecar` (`fremion.camera/v1`), `ProceduralGraphNode` (`fluidSim2D` `transparentBg: true` slate-blue vortex driven by a `waveSine` → `exposure` DAG edge + waving `clothMesh2D` + delayed Act 3A drop/squash `softBody2D` + `voronoiFracture2D` shatter — all contained within `600×380` with zero overlap and synced via `deriveSeed(a3GraphSeed, 'node:voronoi_shatter')` to `VoronoiFracture2D.buildFractureAudioCues`), KaTeX equations via `#fm-math-layer` (`MathExpr`), Obsidian Editorial Finale card, `AmbientScore`, and `MockSilentVoiceAdapter` (`-14.0 LUFS` mastering).
2. **Tier 4 E2E `S22` & Pure-Node CI Suite:**
   - `test/e2e/tier4/s22-wave13-alan-becker-vfx.e2e.mjs`: auto-discovered Tier 4 opaque-box suite verifying CLI `fremion audit --full --out <report.json>` (`Full QA audit PASSED`, `sidecars.graphApplied === true`, `sidecars.compositorApplied === true`, `0` errors across all 4 auditors), isolated `startStudioServer` + real stdio `bin/fremion-mcp.js` (`version === '1.13.0'`, `10` resources, `46` tools, `studio_graph_validate_asset`, `studio_compositor_add_layer`, HTTP `403` agent guard), dual-render bit-identical `fremion thumbnail` (`diffPixels === 0, ssim === 1.0`) + Act 1 vs Act 3 progression (`ssim < 0.99`), and section MP4 render (`--start-frame 0 --end-frame 30`) + `ffprobe`.
   - `test/w13m10.flagship-wave13.test.js` (wired into `.github/workflows/ci.yml` `unit-matrix`): pure-Node verification of flagship assets/sidecars/invariants, `v1.13.0` version parity, `101`-module `src/index.js` barrel, acyclic `src/core/procedural-graph.js` (`./prng.js` only), and `15`-export `src/qa/visual-auditor.js` (`0` static `studio`/`render` imports).
3. **`v1.13.0` Version Parity Across All 11 Exact Files:**
   - `package.json`, `package-lock.json`, `desktop/FremionStudioLauncher.cs`, `bin/fremion-mcp.js`, `test/e2e/tier4/s20-wave11-board-authoring.e2e.mjs`, `test/e2e/tier4/s21-wave12-creative-suite.e2e.mjs`, `test/w11m1.board-core-mcp.test.js`, `test/w12m2.project-manager.test.js`, `test/w12m7.character-motion.test.js`, `test/w13m8.graph-node-studio-ui.test.js`, and `test/w13m9.mcp-agent-guards.test.js`.
   - `docs/WAVE13_DEEP_RESEARCH.md` retains its historical `v1.12.1` baseline line intact (`test/w13m1.sidecar-parity-foundation.test.js`).
4. **Desktop Launcher & Cross-Platform Release Artifacts:**
   - Rebuilt `dist/fremion-studio.exe` (`42,496` bytes, `< 204,800` bytes budget, `sha256=0d372f8ff7d2b0f7926cd4cd60c357f584e1261f8fd9f4fc00925442e4bd5584`).
   - Re-installed locally via `fremion studio install --force --json` and verified healthy via `fremion studio status --json` (`version: "1.13.0"`, `healthy: true`, `hashOk: true`, `issues: []`).
   - Packaged cross-platform release artifacts (`fremion-studio-win-x64.exe`, `fremion-studio-macos-app.tar.gz`, `fremion-studio-linux-xdg.tar.gz`, `SHA256SUMS.txt`) into untracked `dist/release/`.
5. **Documentation Sync:**
   - Updated `docs/adr/README.md`, `docs/ROADMAP.md`, `docs/WAVE13_DEEP_RESEARCH.md`, `docs/STUDIO_GUIDE.md`, and `README.md`.

## Consequences

- Wave 13 (`W13-M1` → `W13-M10`, `ADR-067` → `ADR-076`) reaches full release parity at `v1.13.0` with zero new runtime dependencies, `101` browser-safe barrel modules, `10` MCP resources / `46` tools, and complete opaque-box E2E + rendered MP4 verification.
- `dist/` remains untracked, and the 5 pre-existing untracked files under `scenes/` remain untouched.

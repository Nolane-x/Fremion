# ADR-068: Unified 2D+3D Character Rig (`CharacterRig3D`) (`W13-M2`)

- **Status:** Accepted
- **Date:** 2026-12-26
- **Wave / Milestone:** Wave 13 — Milestone 2 (`W13-M2`, Pillar 1)
- **Supersedes / Extends:** `ADR-067` (`W13-M1`), `ADR-009` (`StickCharacterRig`), `ADR-023` (`stick-kinematics.js`), `ADR-033` (`Camera3D` / `Viewport3D`)
- **Companion Docs:** [../WAVE13_DEEP_RESEARCH.md](../WAVE13_DEEP_RESEARCH.md), [../ROADMAP.md](../ROADMAP.md)
- **Target Files (`W13-M2`):** `src/primitives/character-rig-3d.js`, `src/index.js`, `src/qa/visual-auditor.js`, `test/index.barrel.test.js`, `test/w13m2.character-rig-3d.test.js`, `test/w13m2.character-rig-3d.integration.test.js`, `.github/workflows/ci.yml`, `docs/adr/{068-wave13-character-rig-3d,README}.md`, `docs/{ROADMAP,WAVE13_DEEP_RESEARCH}.md`

---

## 1. Context & Problem Statement

Before `W13-M2`, Fremion maintained a clean separation between its 2D Alan Becker stick actor (`StickCharacterRig`, `src/primitives/stick-character-rig.js`) and its pure-Canvas2D 3D scene engine (`Camera3D` / `Viewport3D` / `Mesh3D`). Characters could not stand inside a 3D `Viewport3D`, morph smoothly from flat 2D profile into volumetric 3D form, bend in 3D space with anatomical joint limits, or interleave behind and in front of `Mesh3D` props under Painter's depth sorting.

---

## 2. Decisions

1. **Browser-Safe `src/primitives/character-rig-3d.js` (`88 -> 89` barrel modules, `visited.size >= 90`):**
   - Pure JS ESM with zero `node:*`, `src/studio/*`, `src/render/*`, WebGL/Three.js, `Math.random()`, `Date.now()`, `performance.now()`, `Georgia`, or `ctx.filter`.
   - Preserves all 10 `STICK_POSE_BONE_KEYS`, all 16 `STICK_PROP_SOCKETS`, `VALID_CHARACTER_FPS`, and canonical `CHARACTER_EXPRESSIONS` (`neutral`, `curious`, `focused`, `excited`, `shocked`, `proud`, `thinking`) via existing `stick-character-rig.js` and `stick-kinematics.js` imports.
   - Duplicates `HARD_JOINT_LIMITS` and `DEFAULT_JOINT_CONSTRAINTS` numerical bounds from `motion-sidecar.js` into `HARD_JOINT_LIMITS_3D` / `DEFAULT_JOINT_CONSTRAINTS_3D` (adding `abductionMin`, `abductionMax`, `coneX`, `coneZ`) so `src/primitives/` never statically imports `src/studio/*`.
   - Defaults `accentColor` to shipped `PALETTE.accentAmber` (`#EAB308`).

2. **Right-Handed 2D↔3D Coordinate Bridge:**
   - `rig2DToWorld3D(pt2, opts)` maps `(x2, y2, depthY)` with uniform `scale > 0`, `origin3d`, and Euler `rotation` (`Rz(yaw) * Ry(roll) * Rx(pitch)`; numeric input maps to yaw around vertical `+Z`) into `Camera3D` right-handed Z-up `[x2 * s, depthY * s, -y2 * s]`.
   - `world3DToRig2D(pt3, opts)` computes the exact orthogonal transpose inverse with `< 1e-9` round-trip error.

3. **Anatomical 3D Joint Constraint Engine & IK Solvers:**
   - `enforceJointConstraint3D(boneKey, angles, constraint)` & `clampPose3D(pose, pose3d, constraints)` enforce:
     - `hinge` (elbows/knees): strict planar flexion, zero lateral sway (`abduction = 0`), clamped twist.
     - `ball` (shoulders/hips): swing-twist decomposition with smooth radial projection onto the elliptical cone `(swingX / coneX)^2 + (swingZ / coneZ)^2 <= 1` and clamped twist.
     - `spine` (torso/head): coupled bend/lateral-tilt cone clamp plus bend-dependent twist limit reduction.
   - `solveTwoBoneIK3D(root, target, l1, l2, poleVector, opts)` provides exact clamped analytical law-of-cosines IK in the pole plane with deterministic orthogonal fallback for missing/collinear pole vectors, zero-NaN coincident/over-extended clamping, and optional `groundZ` floor clamp.
   - `solveFabrikChain3D(points, target, opts)` provides deterministic bounded-iteration `FABRIK` (default) and `CCD` multi-link chain solving with optional angular cone limits (`maxAngleRad`), `groundZ` clamp, and preserved segment lengths (`< 1e-5`).

4. **`CharacterRig3D` `spaceBlend ∈ [0, 1]`, Bridge & Painter's-Sort Integration:**
   - Three frozen parametric `RIG_ARCHETYPES`: `classic_stick`, `athletic_hero`, `chibi_compact`.
   - `spaceBlend ∈ [0, 1]` morphs shoulder/hip lateral width, 3D abduction/twist activation, and head rendering (`flat` disc -> lat-lon `lambert`/`toon` shaded facets) while preserving exact constant bone lengths (`< 1e-9` drift).
   - `fromStickCharacterRig` and `syncFromStickRig` migrate 2D `StickCharacterRig` actors seamlessly into 3D space.
   - `collectDrawItems(renderCtx, out)` emits near-plane-clipped atomic `face`, `segment`, and `point` items carrying accurate camera-space depth so actors cleanly interleave both in front of AND behind `Mesh3D` geometry.
   - All 16 `STICK_PROP_SOCKETS` resolve via `getSocketWorld3D` / `getSocketScreen2D` for `Viewport3D.pinNodeTo3D` (e.g., tracking `#fm-math-layer` KaTeX `MathExpr` callouts).
   - Wired inside `src/qa/visual-auditor.js` (`collectNodeChromaticColors`, numeric `objects3dState` incl. `solveSkeleton(tSample)` momentum hash, and `buildSceneObjectWrapperSource`) with zero static `studio`/`render` imports and zero new named exports.

---

## 3. Consequences

- **Positive:** Seamless 2D-to-3D Alan Becker storytelling inside existing pure-Canvas2D `Viewport3D` with zero WebGL dependencies, full Painter's-sort occlusion with `Mesh3D`, seek-invariant pure evaluation (`evaluateAtTime`), and strict anatomical safety.
- **Trade-offs:** Head facet shading adds bounded quad items (`headSegments = 10` default -> up to ~200 quads) per actor; `HARD_JOINT_LIMITS_3D` keeps limits synchronized by convention with `motion-sidecar.js` to preserve browser-safe layering without cross-importing `src/studio/*`.
- **Verification:** Verified by pure-Node `test/w13m2.character-rig-3d.test.js`, real Headless Chrome CDP `test/w13m2.character-rig-3d.integration.test.js` (RGB occlusion, `runVisualAudit()` `0` errors, bit-identical dual-render PNGs), `test/index.barrel.test.js` (`89` modules, `visited.size >= 90`), and CI `unit-matrix` + `linux-integration`.

# ADR-061: Wave 12 System 4 — Character Motion Designer (`fremion.motion/v2`), MCP Co-Creation (`8/34`) & Wave 13 Seams (`W12-M7`)

- **Status:** Accepted
- **Date:** 2026-12-26
- **Wave / Milestone:** Wave 12 / `W12-M7`
- **Depends On:** `ADR-055`, `ADR-060`
- **Related Docs:** [WAVE12_DEEP_RESEARCH.md](../WAVE12_DEEP_RESEARCH.md) · [WAVE13_VISION.md](../WAVE13_VISION.md) · [ADR-009](./009-stick-character-rig.md) · [ADR-023](./023-high-fps-character-kinematics.md) · [ADR-024](./024-alan-becker-pose-action-library.md)

---

## 1. Context

Wave 12 System 4 introduces a non-destructive, deterministic **Character Motion Designer** layered over `StickCharacterRig` (15 hierarchical joints, 10 `STICK_POSE_BONE_KEYS`, 4 IK limbs, 16 `STICK_PROP_SOCKETS`, `CHARACTER_EXPRESSIONS`, and `VALID_CHARACTER_FPS`) with full Studio/Headless render parity, MCP co-creation tools, and lossless **Wave 13** forward-compatible seams (`space`, `jointConstraints`, `stateMachine`, `retargetSource`, `behaviorIntent`, `physicsBindings`).

---

## 2. Decision

1. **Browser-Safe Sidecar Evaluator (`src/studio/w12/sidecars/motion-sidecar.js`):**
   - Zero `node:*` imports; validates `<stem>.motion.json` (`schema: 'fremion.motion/v2'`) recursively against unknown keys and prototype pollution keys (`__proto__`, `constructor`, `prototype`).
   - Enforces anatomical `jointConstraints` via `clampPoseToConstraints()` across FK editing, analytical 2-bone IK solving (`solveRigIkWithConstraints()`), layer blending, clip playback, and frame evaluation — preventing inverted knees/elbows.
   - Provides pure deterministic `mirrorPoseLR()` (falling back cleanly to `STICK_POSES.idle` on partial poses), `override`/`additive` bone-group layer blending, keyframe interpolation via core `resolveEasing()` (selecting the arriving keyframe `k1` at interior discrete boundaries `qFrame === k1.frame` / `rawU >= 1`), action clip evaluation (`speed`, `trimIn`, `trimOut`, `loop`, `reverse`, `blendInFrames`, `blendOutFrames`), clip helpers (`duplicateClip`, `reverseClip`, `stretchClip`, `trimClip`), `mergeMotionPatch()` merging `characters[]` by `rigId` and `poses[]` by `id`, and WeakMap-backed base snapshot/restore (`applyMotionSidecar` / `restoreStageMotionBaseIfActive`) that always validates incoming docs, preserves scene-authored `headLookConfig`, `showExpression`, and non-overridden `ikTargets`, and never permanently mutates `_initialState`.
   - Validates and preserves Wave 13 seams losslessly matching `docs/WAVE13_VISION.md` §4.1 verbatim (`space: '2d' | '2.5d' | '3d'`, `jointConstraints: { [boneKey]: { minAngle, maxAngle, twistLimit, rule } }`, `stateMachine: { id, states[], transitions[], params }`, `retargetSource: { kind, sourceRef, confidenceMin, fps, mapping }`, `behaviorIntent: { mood, focusTargetId, energy, notes }`, `physicsBindings: [{ socket, targetId, mode, stiffness, damping, seed }]` checked against all 16 `STICK_PROP_SOCKETS`) without executing deferred Wave 13 ML/state-machine solvers.

2. **Node Store & Routes (`src/studio/w12/motion-sidecar-store.js`, `src/studio/w12/motion-routes.js`):**
   - Reuses `src/studio/w12/path-guard.js` for cross-OS containment, Windows reserved-name and extended/device prefix rejection, `win32`/`darwin` case-folding, outermost-alias canonicalization, intermediate symlink walk, hardlink rejection, and post-canonicalization validation.
   - Reuses `withSuppressedSidecarWrite` (with `<stem>.motion.json` registered in `server.js` `armWatchersForScene` `watchNames`) so external edits hot-reload while `/api/motion*` writes emit SSE `'motion-updated'` and zero `'scene-reloaded'`.
   - Supports both project-scoped poses (`<stem>.motion.json` `poses[]`) and personal workspace poses (`<workspaceRoot>/.fremion-library/poses.json`) validated with `path-guard.js`; calls `_resolve(scenePath)` before touching personal pose disk, clamps saved pose joints to `HARD_JOINT_LIMITS`, validates strict allowed keys & bone names on every mutator, and rejects ambiguous omitted `rigId`/`layerId` targets with `409`.
   - Auth matrix: `GET` & `preview.png` (concurrency-guarded mutex returning `503` when busy) → `verifyCollabRead`; non-destructive `PATCH`/`POST` → `verifyCreatorMutation` passing `actorType` into every mutating store method (blocking agent pose overwrites in both scopes, constraint edits/clamping, keyframe wipes/overwrites, layer/clip mode/boneGroup/actionId/reverse/trim changes & weight zeroing, and Wave 13 seam shrinking/clearing); destructive `PUT`/`DELETE` → `verifyHumanMutation`; unsupported verbs on known routes return `405`. Enforces `If-Match` / `expectedSeq` optimistic locking (`409` on mismatch).

3. **Headless Render Parity (`src/render/headless-renderer.js`):**
   - Extends `resolveSidecarPath` with `'motion'`, resolves/validates `<stem>.motion.json` in `resolveSceneSidecars`, hashes `cameraSidecarSha256` and `motionSidecarSha256` inside chunked & standard `computeSceneCacheKey`, applies `applyMotionSidecar` in `applySidecarsToScene`, `initializeHarnessInPage`, and per-frame in `window.__fremionRenderFrame` (re-applied inside camera `afterRestore` so windowed camera `follow` sampling never drops motion state), and isolates `realSrcRoot`/`realAssetsRoot` canonicalization checks in `mapResolvedPathToHttp`.

4. **MCP Co-Creation (`bin/fremion-mcp.js`):**
   - Adds resource `fremion://character-motion` (`8` resources total) and 6 tools (`34` tools total): `studio_character_get_rig`, `studio_character_set_pose`, `studio_character_add_keyframe`, `studio_character_apply_action`, `studio_character_save_pose`, `studio_character_capture_preview` (verifying `PNG_MAGIC` bytes).
   - Preserves `MCP_SERVER_INFO.version = '1.11.0'` and leaves `src/index.js`, `package.json`, and `package-lock.json` untouched until `W12-M9`.

5. **Studio UI & Interactive Stage Rig/IK/FK Overlay (`src/studio/ui/w12/motion-rig-panel.js`):**
   - Accessible from `Ctrl+K` Command Palette and `#character-director-section` (zero `.fm-toolbar` bloat).
   - 4-tab Obsidian Editorial modal (`Pose & Rig`, `Motion Layers`, `Actions & Poses`, `Wave 13 (v2)`) with single-row header at `800×600`, `flex: 1 1 auto; min-height: 0;` scroll body, `_loadSeq` stale-response guards, mutation-queued disabled submits, preserved form drafts, `Tab`/`Shift+Tab` focus trap, IME-guarded `Escape`, inline confirmations restoring focus to trigger buttons on Cancel/`Escape`, `<fieldset><legend>` + visible `<label htmlFor>`, fully localized enum labels with 1:1 VI/EN NFC copy, and `>= 11px` font floor.
   - Interactive SVG overlay registered/unregistered via `panelRegistry`, projected through `getScreenCTM().inverse()` and live `stage.camera` (including `MultiCamera` active sub-camera and rig `parallax`), drawing 15 joints, skeleton edges, legible IK labels at `800×600`, and 4 draggable constrained IK limb handles (`handL`, `handR`, `footL`, `footR`) with click-without-drag `> 1px` threshold, `ev.button !== 0` guard, `contextmenu` suppression, and `pointercancel` rollback.

---

## 3. Verification

- `test/w12m7.character-motion.test.js` (`unit-matrix`): schema, clamping, `mirrorPoseLR`, `override`/`additive` blending, clip ops, forward/backward seek determinism, Wave 13 round-trip, `path-guard`, `If-Match`/`expectedSeq`, agent auth, `withSuppressedSidecarWrite`, `motionSidecarSha256` cache invalidation, and MCP `8/34` contract.
- `test/w12m7.character-motion-ui.test.js` (`linux-integration`): Headless Chrome CDP UI verification across VI/EN and `1440×900` / `1280×720` / `800×600`, interactive Stage IK drag, FK slider, Mirror L↔R, layers/clips/poses/Wave 13 tabs, live HTTP auth & `fs.watch` zero-reload check, and real `captureSceneFrames` baseline vs `.motion.json` pixel-diff + repeat SHA-256 parity.

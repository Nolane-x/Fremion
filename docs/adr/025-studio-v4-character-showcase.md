# ADR-025: Browser Studio v4 Character Director UI & 60fps Flagship Showcase (`W6-M5`)

- **Status:** Accepted
- **Date:** 2026-12-08
- **Wave:** Wave 6 (Milestone 5)
- **Authors:** Fremion Core Team
- **Related:** `ADR-021`, `ADR-022`, `ADR-023`, `ADR-024`, [docs/WAVE6_DEEP_RESEARCH.md](../WAVE6_DEEP_RESEARCH.md)

---

## Context

Wave 6 introduced `VectorField2D` (`W6-M1`), the `--desktop` Studio launcher and security boundary (`W6-M2`), 12–60fps `StickCharacterRig` kinematics with cubic/Hermite curves, foot-lock IK, and expressive face grammar (`W6-M3`), and the offline `32`-pose / `18`-action `PoseActionLibrary` with SHA-256 manifest verification (`W6-M4`).

To complete Wave 6 (`W6-M5`), authors and directors need:
1. A Browser Studio v4 **Character Director UI** inside the existing Studio workspace to inspect rigs, toggle live `characterFps` (`12..60`), switch expressions, search/filter the offline Pose & Action Library in NFC-normalized Vietnamese/English, apply poses, preview or schedule actions, manipulate 2-bone IK limbs and `headLookAt` directly on the stage via `StageGizmo`, and inspect/nudge character action clips, `footLock` contact ticks, and expression beats in `DopeSheet`.
2. A canonical **30-second (`1,800`-frame @ `1920x1080`, `60fps`) 4-act flagship showcase** (`scenes/wave6-character-showcase/`) demonstrating side-by-side `12fps` vs `60fps` cadence contrast, `footLock` interaction with crisp `#fm-math-layer` KaTeX equations, `PhysicsWorld2D` + `VectorField2D` kinetic choreography, and full `-14.0 LUFS` / `<= -1.0 dBTP` offline audio mastering.

---

## Decision

### 1. Browser Studio v4 Character Director UI (`src/studio/`)
- **Static Whitelist & Offline Assets (`src/studio/server.js`):**
  - Whitelist `/character-panel.js` alongside existing UI modules under the loopback Studio HTTP server (`src/studio/server.js`).
  - Serve `/assets/manifest.json`, `/assets/poses/*.json`, and `/assets/actions/*.json` with `application/json; charset=utf-8` so Studio loads the entire Pose & Action Library offline with zero external network requests.
  - Preserve 100% of `ADR-022` (`W6-M2`) security invariants: loopback `Host`/`Origin` validation, `timingSafeEqual` `--desktop-token`, CSRF tokens on mutating endpoints, SSE reload cleanup, and `#open-scene-btn` ("Open Scene…") integration in `--desktop` mode.
- **Character Director Panel (`src/studio/ui/character-panel.js`):**
  - Pure browser ESM importing only from `/src/index.js`, keeping `src/index.js` untouched at `66` browser-safe modules.
  - Recursively traverses `stage.root`, `stage.hud`, and child groups via `detectStickCharacterRigs(stage)` to discover top-level and nested `StickCharacterRig` nodes.
  - Provides rig selection, live `characterFps` cadence toggle (`12 | 24 | 30 | 45 | 60`), `CHARACTER_EXPRESSIONS` selector, category filter, `.normalize('NFC')` text search, scrollable Pose & Action library cards (`Apply Pose`, `Preview Action`, `Schedule Action`), and `Clear IK`.
  - Uses XSS-safe DOM APIs (`textContent`, never raw unescaped `innerHTML` with metadata/tags), zero `Math.random()` / `Date.now()`, zero `Georgia`, and clean `destroy()` / `refresh()` lifecycle teardown across SSE reloads.
- **Interactive StageGizmo Character IK Handles (`src/studio/ui/stage-gizmo.js`):**
  - When a `StickCharacterRig` is selected, renders logical `1920x1080` SVG IK handles for `ik-handL`, `ik-handR`, `ik-footL`, `ik-footR`, and `ik-headLookAt`.
  - Maps pointer drags into rig-local IK coordinates via `invertMatrix(rig.getWorldMatrix())` (supporting snap-to-grid and `Escape` rollback), invoking `rig.setIkTarget(limb, localPt)` or `rig.headLookAt(worldPt)` and emitting `onPreviewCharacterIk` / `onCommitCharacterIk`.
- **DopeSheet Character Actions Track (`src/studio/ui/dope-sheet.js`):**
  - Extends `setData({ ..., characterActions })` to render an `'Actions'` (`data-track="character-actions"`) row displaying action clips (`[data-ds-char-action]`), `footLock` stance ticks (`[data-ds-footlock]`), and expression beat indicators (`[data-ds-expression]`) when character actions are present, with click-to-seek (`onSeek`) and drag-to-nudge (`kind: 'characterAction'`).

### 2. 60fps Flagship Showcase (`scenes/wave6-character-showcase/`)
- Author `director-brief.json` and `scene.js` at `1920x1080`, `fps: 60`, `durationInFrames: 1800` (`30.0s`, 10 chunks @ `180` frames/chunk for `--recycle-every 8` multi-chunk verification).
- Enforce Obsidian Editorial Discipline (`#060608` canvas, `>= 60%` negative space, `<= 2` chromatic accents per shot `#EAB308` & `#60A5FA`, `LAYOUT.safeX = 120`, `LAYOUT.safeY = 80`, `TimelineRuler` `y <= 948`, `.normalize('NFC')`, `#fm-math-layer` KaTeX rendering, zero external URLs):
  - **Act 1 (`0.0s–7.5s`):** Side-by-side `12fps` vs `60fps` Cadence Duel (`walk_cycle_60` -> `anticipation_strike` with `SpringRibbon` & `SwingSmear`).
  - **Act 2 (`7.5s–15.5s`):** `footLock` walk-in (`<= 0.01 px` skate) interacting with KaTeX equation via `push_equation` and `think_to_eureka`.
  - **Act 3 (`15.5s–23.5s`):** `PhysicsWorld2D` + `VectorField2D` kinetic sequence (`hero_leap_land`, `dodge_and_counter`, `backflip_settle`) with `SwingSmear`, `SpringRibbon`, and `ImpactFrameFX`.
  - **Act 4 (`23.5s–30.0s`):** Victory & Editorial Outro (`celebrate_jump`, `proud_hips`, `salute_nod`, `EditorialCallout`, `CitationBadge`, `SubtitleTrack`, `AmbientScore`, `MockSilentVoiceAdapter` with `inMemoryOnly: true`, and `FOLEY_PRESETS` mastered to `-14.0 LUFS`, `<= -1.0 dBTP`).

### 3. R5 Scope Gate Checklist (`G1`–`G6`)
- **G1 (Zero Bloat):** Pure browser ESM UI + deterministic Node HTTP handlers; zero new npm dependencies or bundled binaries.
- **G2 (Browser-Safe Core):** `src/index.js` untouched at `66` browser-safe modules.
- **G3 (Strict Determinism):** Integer-frame evaluation, seek-invariance across arbitrary jumps, seeded `Mulberry32` foley/particles, zero `Math.random()` / `Date.now()`.
- **G4 (Security & Offline Privacy):** Loopback Host/Origin checks, `timingSafeEqual` `--desktop-token`, CSRF protection, SHA-256 verified offline assets, `0` external network requests.
- **G5 (QA Parity):** Showcase passes `audit --full` (`VisualAuditor`, `AudioAuditor`, `SimAuditor`, `AssetAuditor`).
- **G6 (Opaque-Box Verification):** Dedicated unit/integration suite (`test/w6m5.studio-v4.test.js`) and headless Chromium E2E test (`test/e2e/tier4/s15-wave6-character.e2e.mjs`).

---

## Consequences

- **Positive:** Directors can author, preview, pose, IK-adjust, and timing-nudge high-FPS stick characters interactively in Browser Studio v4 with zero cloud dependencies, backed by a full 30s 1080p60 showcase.
- **Trade-offs / Constraints:** Character overrides applied in Studio UI are live preview/session overrides layered on top of deterministic `comp.evaluate(frame)` evaluation until persisted by scene/timings save flows; `DopeSheet` omits the `'Actions'` track row when `characterActions` is empty so legacy scenes retain their 3-track layout.

---

## Verification

- `node --check` on all new/modified `.js`/`.mjs` files.
- Targeted unit/integration run: `node --test --test-concurrency=1 test/w6m5.studio-v4.test.js test/w6m2.desktop-studio.test.js test/w6m4.pose-action-library.test.js test/index.barrel.test.js`.
- Tier 4 Chromium E2E: `node ./test/e2e/run-e2e.mjs --tier 4 --filter s15`.
- Full scene audit: `node bin/fremion.js audit scenes/wave6-character-showcase/scene.js --full`.

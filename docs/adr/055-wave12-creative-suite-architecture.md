# ADR-055: Wave 12 Milestone 1 — Complete 12-System Creative Suite Architecture & Wave 13 Seams (`W12-M1`)

- **Status:** Accepted
- **Date:** 2026-12-25
- **Wave / Milestone:** Wave 12 — Milestone 1 (`W12-M1`, Architecture & Blueprint Lock)
- **Supersedes / Extends:** `ADR-054` (`W11-M6`, `v1.11.0`)
- **Companion Docs:** [../WAVE12_DEEP_RESEARCH.md](../WAVE12_DEEP_RESEARCH.md), [../WAVE13_VISION.md](../WAVE13_VISION.md)
- **Target Files (W12-M1):** `docs/WAVE12_DEEP_RESEARCH.md`, `docs/WAVE13_VISION.md`, `docs/adr/055-wave12-creative-suite-architecture.md`, `docs/adr/README.md`, `docs/ROADMAP.md`

---

## 1. Context & Problem Statement

At `v1.11.0` (`ADR-054`), Fremion Studio has proven its deterministic Stage + Infinite Storyboard Canvas + Direct Timeline/Content authoring stack, backed by pure-Node stdio MCP (`6` resources / `22` tools) and Tier 4 E2E `S14`/`S19`/`S20`.

However, growing the Studio into a **Complete 12-System Creative Suite (`v1.12.0`)** — Project Launcher Home & History, Object/Layer Workspace, Asset & Media Manager, Camera Director, Character Motion Designer, Render Manager, Workspace Customization, Sequence & Shot Manager, Visual Composition & Layout Tools, Reusable Components, Design System Manager, and Preview/Playback Theater — introduces severe architectural risks if handled ad hoc:
1. **`src/studio/server.js` (`7,329` newline-lines) and `src/studio/ui/studio.js` (`6,380` newline-lines)** are already large single files; appending 12 subsystems directly would degrade maintainability and testability.
2. **Breaking `validateLayoutSidecar` (`allowedTop@L441`) or `fremion studio` CLI guards (`test/w6m2.desktop-studio.test.js:537-539`)** would regress Wave 5–11 contracts.
3. **Render Divergence:** Any new visual/camera/motion/design-token sidecar not shared identically between Studio and Headless Chrome/FFmpeg (and not hashed into `computeSceneCacheKey@L2379`) would violate integer-frame determinism.
4. **Wave 13 Dead Ends:** Locking `fremion.motion/v2` or `fremion.camera/v1` purely to 2D presets would force breaking rewrites when Wave 13 adds unified 2D+3D acting, state machines, video-to-motion retargeting, anatomical joint constraints, VFX compositing, and procedural node graphs.
5. **Security & Hygiene Creep:** Project bundles, asset imports, dynamic font tokens (`Georgia`), and new UI modules under `src/studio/ui/w12/` need explicit containment, archive, CSP, and recursive static-hygiene gates from day one.

---

## 2. Decisions

### 2.1 Modular Directory Layout (Zero Monolith Growth)
All Wave 12 implementation files MUST live in isolated, dedicated directories:
- `src/studio/w12/*.js` — Node-side route dispatcher (`router.js`) and persistence stores (`project-store.js`, `asset-index-store.js`, `render-queue-store.js`, `workspace-layout-store.js`, `sequence-store.js`, `component-store.js`, `design-system-store.js`).
- `src/studio/w12/sidecars/*.js` — **100% browser-safe ESM** sidecar validators and evaluators (`object-workspace.js`, `camera-sidecar.js`, `motion-sidecar.js`, `layout-guides-eval.js`, `design-tokens-eval.js`). Zero `node:*` imports.
- `src/studio/ui/w12/*.js` + `src/studio/ui/w12.css` — **100% browser-safe ESM** UI controllers and Obsidian Editorial styling (zero `Georgia`, zero unsafe DOM HTML-string sinks, NFC Vietnamese/English).
- `src/studio/server.js` and `src/studio/ui/studio.js` receive minimal thin delegation hooks only. `src/index.js` remains untouched (`88` browser-safe barrel modules).

### 2.2 Project Launcher Home Landing Contract (`Obsidian Editorial Ledger`)
- Opening Studio with `--desktop`, `--home`, or `/?view=home` lands on the **Obsidian Editorial Ledger** Project Launcher Home (`#060608`, `max-width: 1320px`, `border-radius: 0`, hairline `#242429`/`#32323A`, `Newsreader` masthead from bundled 24 WOFF2 files, chronological ruled project index, 5-template strip, `#8F8F98` on `#18181F` `5.51:1` replacing `#71717A` `3.65:1`).
- Launching with `--scene <path>` continues landing directly on **`Stage`**.
- Bare CLI invocation `fremion studio` (without `--desktop`, `--home`, or `<scenePath>`) **continues failing non-zero** matching `test/w6m2.desktop-studio.test.js:537-539`.
- `#workspace-mode-toggle` (`Home` | `Stage` | `Board`) extends the 10 verified `workspaceMode` sites in `src/studio/ui/studio.js` (`L287`, `L450`, `L811`, `L869`, `L2622`, `L3736`, `L4915`, `L5274`, `L5459`, `L5667`) and MUST stay strictly **single-line** across `1440×900`, `1280×720`, and `800×600` in both `VI` and `EN`.

### 2.3 Browser-Safe Sidecar Render Parity & `computeSceneCacheKey`
- Every render-affecting Wave 12 sidecar (`<stem>.workspace.json`, `<stem>.camera.json`, `<stem>.motion.json`, `design-system.json`) is evaluated identically by Studio preview and Headless Chrome/FFmpeg.
- `computeSceneCacheKey()` (`src/render/headless-renderer.js:2379`) MUST incorporate canonical SHA-256 digests of all active render-affecting sidecars so edits never hit stale cached chunks.
- All sidecar mutations preserve `scene.js` byte-for-byte.

### 2.4 Additive `<stem>.workspace.json` Preserving `validateLayoutSidecar`
- `validateLayoutSidecar` (`src/studio/server.js:437`, `allowedTop` at `L441`: `version`, `nodes`, `waypoints`) remains **strictly unchanged**.
- Layer visibility, lock, solo, groups, blend mode, opacity multiplier, color tag, and collapse states persist additively inside `<stem>.workspace.json` (`fremion.workspace/v1`).

### 2.5 `StudioPanelRegistry` 5-Slot Reuse
- All Wave 12 panels, modes, overlays, and inspector sections register strictly through the existing 5 slots in `src/studio/ui/panel-registry.js` (`181` newline-lines): `left-rail`, `right-dock`, `inspector-section`, `stage-overlay`, and `workspace-mode`. Zero new registry slot types are added.

### 2.6 Staged MCP Evolution
- Baseline (`v1.11.0`): **`6` resources / `22` tools** (`bin/fremion-mcp.js`, `1,160` newline-lines)
- **`W12-M2` (`ADR-056`):** **`7` resources / `28` tools** (`+ fremion://projects`, `+ 6 studio_project_*` tools)
- **`W12-M7` (`ADR-061`):** **`8` resources / `34` tools** (`+ fremion://character`, `+ 6 studio_character_*` tools)
- Related exact resource/tool count assertions (`w10m1:898,913`, `w11m1:1525-1528,1710-1712`, `s20:314,320,325`) update atomically with each milestone (`s19` asserts tool behavior only, not exact counts).

### 2.7 Wave 13 Forward-Compatible Seams (Zero Premature Implementation)
- `<stem>.camera.json` (`fremion.camera/v1`) carries validated round-trip fields: `space`, `projection`, `lens`, `orbit` aligned with `Camera3D`.
- `<stem>.motion.json` (`fremion.motion/v2`) carries validated round-trip seams: `space`, `stateMachine`, `retargetSource`, `behaviorIntent`, `physicsBindings`, and `jointConstraints` (audited against `STICK_POSE_BONE_KEYS` = 10 keys and `STICK_PROP_SOCKETS` = 16 sockets in `src/primitives/stick-character-rig.js` during `W12-M7`).
- Runtime Wave 13 solvers (video-to-motion ML, Rive state-machine runtime, VFX node graph, fluid/cloth/destruction) remain explicitly out of scope for Wave 12 (see [../WAVE13_VISION.md](../WAVE13_VISION.md)).

### 2.8 Security, Deterministic Archive, CSP & Recursive Hygiene Gates
- All filesystem operations reuse `board-store.js:canonicalizePath` (`L126`) for strict containment and reject symlinks, hardlinks, traversal, drive prefixes, and NUL bytes.
- Deterministic POSIX USTAR `.tar.gz` project packager strictly rejects POSIX typeflags **`'1'`, `'2'`, `'3'`, `'4'`, `'6'`**.
- `design-system-store.js` and `design-tokens-eval.js` strictly reject **`Georgia`** (HTTP `400`). In `W12-M8`, either register both modules in `.github/workflows/ci.yml` `GEORGIA_VALIDATOR_ALLOWLIST` (`L84-L88`, checked at `L388-L390`) or reuse an allowlisted validator helper (e.g., `src/studio/content-sidecar.js`).
- `W12-M2` evaluates adding `Content-Security-Policy` to `GET /` (`src/studio/server.js:3411-3433`, currently unset unlike `/__board-capture.html` at `L6517`) once KaTeX/WebAudio/data-URI compatibility is proven in Headless Chrome.
- A **recursive UI hygiene test** covering `src/studio/ui/w12/**`, `src/studio/w12/sidecars/**`, and `src/studio/ui/w12.css` is mandatory (existing `w7m4:590` and `w11m4:162` use non-recursive `fs.readdir(uiDir)`) alongside explicit `.github/workflows/ci.yml` registration (`unit-matrix` for pure-Node tests, `linux-integration` for Chrome/Studio tests, zero overlap per `w7m1.ci-hygiene.test.js`).

---

## 3. R5 Anti-Bloat & Constitutional Verification

- Pure JS ESM (`Node >= 22`), **zero new runtime dependencies**, zero packages copied from non-green sources (`axe-core`, `pa11y`, `swapy`, `ariakit`, `gsap`, `tokens-studio`, `tldraw`).
- `W12-M1` modifies **documentation only** — zero edits to `src/`, `bin/`, `test/`, or `package.json`.
- Zero personal home path leaks, zero non-deterministic PRNG calls (deterministic Mulberry32 PRNG only), zero external URLs (beyond existing repo URL), zero `Georgia`, clean NFC Vietnamese, and all verified via `test/w7m1.ci-hygiene.test.js` and `test/index.barrel.test.js`.

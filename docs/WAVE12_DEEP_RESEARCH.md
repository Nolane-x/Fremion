# Wave 12 Deep Research & Engineering Blueprint — Fremion Studio Complete 12-System Creative Suite (`v1.12.0`)

- **Status:** Accepted Architecture Blueprint (`W12-M1`, `ADR-055`)
- **Date:** 2026-12-25
- **Target Release:** `v1.12.0` (`W12-M1` → `W12-M9`, `ADR-055` → `ADR-063`)
- **Repository:** `https://github.com/Nolane-x/Fremion`
- **Forward Compatibility Spec:** [WAVE13_VISION.md](WAVE13_VISION.md)
- **Primary ADR:** [ADR-055](adr/055-wave12-creative-suite-architecture.md)
- **Operating Laws:** [AGENTS.md](../AGENTS.md) · [ROADMAP.md](ROADMAP.md) · [ARCHITECTURE.md](ARCHITECTURE.md)

---

## 1. Executive Summary

Wave 11 (`v1.11.0`, `ADR-049`–`ADR-054`) delivered the Infinite Storyboard Canvas (`board.excalidraw`), browser-safe content sidecar (`<scene>.content.json`), direct Timeline CRUD (`beat`/`chapter`/`marker`), Stage node authoring (`ContentEditor`), and Tier 4 E2E `S20`.

**Wave 12 (`v1.12.0`)** elevates Fremion Studio from a single-scene Stage + Storyboard tool into a **Complete 12-System Deterministic Creative Suite** — zero new runtime dependencies, pure JS ESM (`Node >= 22`), full browser/headless render parity, strict `scene.js` non-destructiveness, and explicit forward-compatible seams for **Wave 13** (2D+3D Alan Becker acting, Rive-style state machines, video-to-motion retargeting, anatomical constraints, Fusion-class VFX compositing, and procedural node graphs).

Key architectural commitments:
1. **Modular Directory Topology (Zero Monolith Growth):** All new server stores live under `src/studio/w12/`, all browser-safe sidecar evaluators live under `src/studio/w12/sidecars/`, and all UI controllers/styles live under `src/studio/ui/w12/` + `src/studio/ui/w12.css`. `src/studio/server.js` and `src/studio/ui/studio.js` receive minimal thin delegation hooks only.
2. **Flagship Project Launcher Home (`Obsidian Editorial Ledger`):** Launching with `--desktop`, `--home`, or `/?view=home` opens the new Obsidian Editorial Ledger home surface instead of jumping straight into a blank canvas, while `--scene <path>` continues launching directly into `Stage`.
3. **Full Sidecar Render Parity & Cache Safety:** Every render-affecting sidecar (`<stem>.workspace.json`, `<stem>.camera.json`, `<stem>.motion.json`, `design-system.json`) is pure browser-safe ESM, applied identically in Studio and Headless Chrome/FFmpeg, and hashed inside `computeSceneCacheKey()`.
4. **Strict Zero-Bloat / R5 Discipline:** Zero runtime npm packages added; `src/index.js` remains untouched (`88` browser-safe barrel modules); existing `validateLayoutSidecar` `allowedTop` stays unchanged; all UI copy uses NFC Vietnamese/English with zero `Georgia`.

---

## 2. Verified Codebase Baseline & Exact Extension Seams

All metrics below are verified directly against the current repository state at `v1.11.0`:

| Surface | Verified Metric / Location | Wave 12 Extension Seam |
|---|---|---|
| `src/studio/server.js` | `7,329` newline-terminated lines (`7,330` split-lines) | Thin router delegation to `src/studio/w12/router.js`; keep core HTTP/SSE/CSRF helpers unchanged. |
| `resolveSidecarPath` | `src/studio/server.js:261` | Extend allowed sidecar kinds for `workspace`, `camera`, `motion` via helper wrapper without altering existing `layout`/`timings`/`content` path resolution. |
| `validateLayoutSidecar` | `src/studio/server.js:437` (`allowedTop` at `L441`: `version`, `nodes`, `waypoints`) | **DO NOT modify `allowedTop`.** Layer visibility, lock, solo, group, and blend metadata live additively in `<stem>.workspace.json`. |
| `GET /` HTML bootstrap | `src/studio/server.js:3411-3433` | Inject CSRF/desktop meta tags as today; evaluate CSP header separately (see §7.4 — `GET /` currently does **not** set `Content-Security-Policy`, whereas `/__board-capture.html` at `server.js:6517` does). |
| `src/studio/ui/studio.js` | `6,380` newline-terminated lines (`6,381` split-lines) | **10 `workspaceMode` sites:** `L287`, `L450`, `L811`, `L869`, `L2622` (`setWorkspaceMode` starts `L2620`), `L3736`, `L4915`, `L5274`, `L5459`, `L5667` (DOM ref at `L108`, keydown listener at `L5453`). Extend `'stage' \| 'board'` to `'home' \| 'stage' \| 'board'` cleanly with centralized mode predicates. |
| `src/studio/ui/panel-registry.js` | `181` newline-terminated lines (`182` split-lines), **5 slots** | Reuse existing `VALID_PANEL_SLOTS` (`left-rail`, `right-dock`, `inspector-section`, `stage-overlay`, `workspace-mode`). Zero new slot primitives required. |
| `src/studio/board-store.js` | `2,120` newline-terminated lines; `canonicalizePath` at `L126` | Reuse `canonicalizePath()` for Windows/POSIX symlink-safe containment checks across all `src/studio/w12/*.js` stores. |
| `src/studio/content-sidecar.js` | `1,592` newline-terminated lines | Pattern reference for strict validation, NFC normalization, and seek-safe browser-safe sidecar application. |
| `src/render/headless-renderer.js` | `3,190` newline-terminated lines; `computeSceneCacheKey` at `L2379` (called at `L2890`) | Include SHA-256 digests of active `workspace`, `camera`, `motion`, and `design-system` sidecars in cache key computation so changed sidecars never serve stale chunks. |
| `bin/fremion-mcp.js` | `1,160` newline-terminated lines; **6 resources / 22 tools** | Grow cleanly to **7 / 28** in `W12-M2` (`fremion://projects` + `studio_project_*`) and **8 / 34** in `W12-M7` (`fremion://character` + `studio_character_*`). |
| `src/primitives/stick-character-rig.js` | `3,852` newline-terminated lines; `STICK_POSE_BONE_KEYS` (`L51-L57`, **10 keys**), `STICK_PROP_SOCKETS` (`L75-L81`, **16 sockets**) | Target for full line-level joint-constraint and socket audit during `W12-M7` before locking `fremion.motion/v2` constraint schemas. |
| `assets/fonts/files/` | **87 `.woff2` files** including **24 `Newsreader`** files | Offline editorial serif display masthead (`Newsreader`) + `Be Vietnam Pro` + `Inter` + `JetBrains Mono` already bundled locally — zero network fonts needed. |
| `src/studio/ui/` | 23 existing files (see directory layout) | Add `src/studio/ui/w12/` + `src/studio/ui/w12.css`; keep existing controllers untouched except tiny integration hooks. |

---

## 3. Complete 12-System Functional Architecture

Each system maps to a dedicated, pure-ESM backend store (if persisted), an optional browser-safe sidecar evaluator (if render-affecting), and a lazy-mounted UI module registered through `StudioPanelRegistry`.

### 3.1 Object & Layer Workspace (`W12-M3`)
- **Modules:** `src/studio/w12/sidecars/object-workspace.js` (browser-safe), `src/studio/ui/w12/layer-workspace-panel.js`
- **Persistence:** `<stem>.workspace.json` (`fremion.workspace/v1`) — strictly additive beside `<stem>.layout.json`, leaving `validateLayoutSidecar` `allowedTop@L441` intact.
- **Capabilities:** Hierarchical layer tree, visibility (`visible`), edit lock (`locked`), isolate/solo (`solo`), logical group folders (`groups`), deterministic blend mode (`normal`, `multiply`, `screen`, `overlay`, `lighten`, `darken`), layer opacity multiplier, color-tag swatches (monochrome + 2 active Obsidian accents), z-order reorder synced to `Stage` (`zIndexMode`), multi-select bulk actions, search/filter by kind/tier/tag, non-destructive hide/restore preserving `scene.js`.
- **Render Parity:** Headless renderer and Studio apply `<stem>.workspace.json` deterministically before frame capture; `computeSceneCacheKey()` hashes its canonical JSON.

### 3.2 Asset & Media Manager (`W12-M4`)
- **Modules:** `src/studio/w12/asset-index-store.js`, `src/studio/ui/w12/asset-browser-v2.js`
- **Persistence:** `<projectRoot>/assets.index.json` (`fremion.asset-index/v1`)
- **Capabilities:** Project-scoped searchable media library unifying offline `assets/` manifest items and user media (`.png`, `.jpg`, `.webp`, `.svg`, `.wav`, `.mp3`, `.json`, `.geojson`, `.topojson`); SHA-256 content fingerprinting; tags/collections; usage back-references (which scenes/sequences reference each asset); missing/moved relink detection; safe containment-checked import; instant WebAudio Foley preview (`generateFoleySamples`) and SVG/image thumbnail preview; drag-to-Stage insertion writing to `<stem>.content.json`.

### 3.3 Camera Director Workspace (`W12-M6`)
- **Modules:** `src/studio/w12/sidecars/camera-sidecar.js` (browser-safe), `src/studio/ui/w12/camera-panel.js`
- **Persistence:** `<stem>.camera.json` (`fremion.camera/v1`)
- **Capabilities:** Non-destructive camera keyframe track (`x`, `y`, `zoom` log-interpolated, `rotation`, `easing`), shake impulses (seeded Mulberry32, zoom-invariant), focus target binding (`followNodeId`), composition safe-frame overlay toggle, multi-camera viewport overrides (`MovingCamera` / `CameraViewport` presets), deterministic keyframe preview scrubbing, and **Wave 13 forward-compatible 3D camera fields**: `space: '2d' | '2.5d' | '3d'`, `projection: 'perspective' | 'orthographic'`, `lens: { fovDeg, near, far }`, `orbit: { theta, phi, gamma, distance, target }`.
- **Render Parity:** Applied identically in Studio and Headless Chrome/FFmpeg; hashed in `computeSceneCacheKey()`.

### 3.4 Character Motion Designer (`W12-M7`)
- **Modules:** `src/studio/w12/sidecars/motion-sidecar.js` (browser-safe), `src/studio/ui/w12/motion-rig-panel.js`
- **Persistence:** `<stem>.motion.json` (`fremion.motion/v2`)
- **Capabilities:** Per-character timeline tracks layered over `StickCharacterRig` (`STICK_POSE_BONE_KEYS` = 10 keys, `STICK_PROP_SOCKETS` = 16 sockets, to be line-audited during `W12-M7`), pose/action library clip insertion from `assets/poses/` & `assets/actions/`, bone-group weighting & additive/override blend modes, anti-skate `footLock` window editor, `characterFps` (`12 | 24 | 30 | 45 | 60`) selector, expression track (`neutral`..`thinking`), motion-coupled `FOLEY_PRESETS` cue binding, and **Wave 13 forward-compatible seams** (`space`, `stateMachine`, `retargetSource`, `behaviorIntent`, `physicsBindings`, `jointConstraints`).
- **MCP Surface:** `fremion://character` resource + 6 `studio_character_*` tools (`get`, `list_clips`, `set_keyframes`, `add_clip`, `set_constraints`, `validate`).

### 3.5 Render Manager (`W12-M5`)
- **Modules:** `src/studio/w12/render-queue-store.js`, `src/studio/ui/w12/render-queue-panel.js`
- **Persistence:** `<projectRoot>/render-queue.json` (`fremion.render-queue/v1`)
- **Capabilities:** Persistent FIFO job queue supporting single scene, frame range, named section, and full sequence exports; presets (`1080p60 Master`, `1080p30 Standard`, `720p30 Proxy`, `PNG Stills`); explicit status machine (`queued`, `running`, `completed`, `failed`, `cancelled`); real per-job progress, chunk recycle parameters (`--recycle-every`, `--cdp-timeout`), retry/requeue, cancel, log tail, output `ffprobe` summary, and post-render audit trigger (`fremion audit --mp4`). Only one heavy Chrome/FFmpeg encode runs at a time to respect host RAM/CPU ceilings.

### 3.6 Workspace Customization (`W12-M3`)
- **Modules:** `src/studio/w12/workspace-layout-store.js`, `src/studio/ui/w12/dock-layout-manager.js`
- **Persistence:** `<projectRoot>/workspace-layouts.json` (`fremion.workspace-layouts/v1`)
- **Capabilities:** Resizable split-pane sizes, left-rail/right-dock collapse states, active tab preferences, floating panel coordinates clamped to viewport, and **6 built-in presets** + user-saved custom layouts:
  1. `editorial-default` — Balanced 5-zone NLE workspace (default)
  2. `storyboard-focus` — Maximized `Board` canvas, slim rail
  3. `animation-director` — Expanded Timeline/DopeSheet + Motion/Camera dock
  4. `composition-review` — Wide Stage + Guides + Theater controls + QA drawer
  5. `design-tokens` — Split Stage + Design System & Component Library
  6. `render-ops` — Compact Stage preview + full Render Queue & Sequence view
- Persisted cleanly across sessions with 1-click Reset to Preset and strict schema validation.

### 3.7 Sequence & Shot Manager (`W12-M5`)
- **Modules:** `src/studio/w12/sequence-store.js`, `src/studio/ui/w12/sequence-panel.js`
- **Persistence:** `<projectRoot>/sequence.json` (`fremion.sequence/v1`)
- **Capabilities:** Multi-scene film/episode assembly ordering independent `scene.js` files into ordered shots (`shotId`, `scenePath`, `label`, `inFrame`, `outFrame`, `transition`, `notes`, `status: 'draft' | 'review' | 'approved' | 'locked'`); shot duration rollup & total runtime readout; jump-to-shot loading directly in Studio; duplicate/reorder/trim non-destructively; hand-off straight to Render Manager for multi-shot export concatenation.

### 3.8 Visual Composition & Layout Tools (`W12-M4`)
- **Modules:** `src/studio/w12/sidecars/layout-guides-eval.js` (browser-safe), `src/studio/ui/w12/composition-guides.js`
- **Persistence:** Stored in workspace UI preferences (overlay-only, never baked into final MP4 unless explicitly requested for QA captures).
- **Capabilities:** Non-destructive Stage overlay toggles for: Title/Action Safe Margins (`LAYOUT.safeX = 120`, `LAYOUT.safeY = 80`), `TimelineRuler` Keep-Out Band (`y <= 948`), Rule of Thirds, Golden Ratio / Phi Grid, Diagonal Armature, Center Crosshairs, Custom Baseline/Column Snap Grid, Smart Alignment Guides & live pixel spacing measurement between selected nodes, and Negative-Space Readout (`>= 60%` target indicator matching `VisualAuditor`).

### 3.9 Reusable Components & Templates (`W12-M8`)
- **Modules:** `src/studio/w12/component-store.js`, `src/studio/ui/w12/component-library-panel.js`
- **Persistence:** `<projectRoot>/components/*.component.json` (`fremion.component/v1`)
- **Capabilities:** Save any studio-authored node group, annotation callout, lower-third, equation block, or shot fragment as a parameterized reusable component with typed `props` schema (NFC strings, colors bound to design tokens, numbers, enums), deterministic preview thumbnail metadata, category tags, instantiate-into-`<stem>.content.json` with token binding, and safe unlink/detach editing without corrupting source templates.

### 3.10 Design System & Style Manager (`W12-M8`)
- **Modules:** `src/studio/w12/design-system-store.js`, `src/studio/w12/sidecars/design-tokens-eval.js` (browser-safe), `src/studio/ui/w12/design-system-panel.js`
- **Persistence:** `<projectRoot>/design-system.json` (`fremion.design-system/v1`)
- **Capabilities:** Canonical Obsidian Editorial design tokens covering `palette` (enforcing monochrome base + `<= 2` active accents), `typography` (bundled offline families only — **strictly rejects `Georgia` on validation** with HTTP `400` and explicit error message), `spacing`, `stroke`, `radii`, `motion` (`easings`, default durations), and WCAG contrast checker badges computed deterministically against surface tokens.
- **Render Parity:** `design-tokens-eval.js` resolves token references (`$token.palette.accentPrimary`) identically in Studio and Headless Chrome/FFmpeg; hashed in `computeSceneCacheKey()`.

### 3.11 Preview & Playback Workspace (`W12-M6`)
- **Modules:** `src/studio/ui/w12/preview-theater.js`
- **Persistence:** Ephemeral viewport state + project-level playback preferences inside `workspace-layouts.json`.
- **Capabilities:**
  - **A/B Split-Wipe Comparison:** Scrubbable vertical divider comparing current live Stage frame against a saved checkpoint capture, previous render frame, or un-sidecarred baseline.
  - **Theater / Fullscreen Mode:** Distraction-free chrome-collapsed `#060608` viewing mode (`Esc` exits cleanly, preserves focus restoration).
  - **Loop In / Out Markers:** Dedicated `[I]` / `[O]` loop bracket decoupled from permanent timeline markers.
  - **Quality & Aspect Preview:** `100%`, `75%`, `50%` proxy preview scale + `16:9` / `9:16` / `1:1` crop-safe frame preview guides.
  - **A/V Sync Diagnostics:** Frame-locked readout comparing playhead frame time vs `WebAudioPlayer` clock delta and LUFS/true-peak readout.
  - **Jump-to-Edit:** Click any overlay issue, marker, or A/B difference region to jump directly to the owning Inspector/Timeline/Motion/Camera control.

### 3.12 Project History & Management (`W12-M2`)
- **Modules:** `src/studio/w12/project-store.js`, `src/studio/ui/w12/project-home.js`
- **Persistence:** `<projectRoot>/fremion.project.json` (`fremion.project/v1`) + `.fremion/journal.ndjson` + `.fremion/checkpoints/<id>/`
- **Capabilities:**
  - **Flagship Project Launcher Home** (`/?view=home`, `--desktop`, `--home`): Obsidian Editorial Ledger (full contract in §5).
  - **Autosave & Crash-Recovery Journal:** Append-only journal tracking pending uncommitted edits with monotonic integer `seq`; detects unclean shutdown on reopen and offers deterministic 1-click Recover or Discard.
  - **Named Checkpoints, Diff & Restore:** Snapshot all project sidecars + `scene.js` digest (never mutating `scene.js` unless explicitly restoring a checkpoint), inspect structured JSON diff across sidecars/scenes, and restore safely with automatic pre-restore backup checkpoint.
  - **Integrity & Relink:** Verify SHA-256 of tracked assets, sidecars, and scene files; report missing/moved/corrupted entries with guided relink or read-only safe-open.
  - **Deterministic POSIX USTAR `.tar.gz` Packager:** Export/import portable project bundles with zero-timestamp / sorted-path / normalized-mode deterministic archives, strictly **rejecting POSIX typeflags `'1'` (hardlink), `'2'` (symlink), `'3'` (char dev), `'4'` (block dev), and `'6'` (FIFO)** as well as path traversal (`..`, absolute paths, drive prefixes, NUL bytes).
  - **MCP Surface:** `fremion://projects` resource + 6 `studio_project_*` tools (`list`, `get`, `create`, `checkpoint_create`, `checkpoint_diff`, `checkpoint_restore`).

---

## 4. Nolane UI V12.1 Reference Persistence Record

Design research for Wave 12 persisted and verified under Nolane UI V12.1:

- **Reference Fingerprint:** `4b263820b14c200bfe3e8d5f112bf380fe4b20e4b437354a9daf684c654e3363`
- **Pack Composition (12 total):**
  - **7 Inferred Packs:** product intent modeling, information architecture, obsidian color/contrast verification, typography & legibility floor, responsive layout adaptation, accessible focus/keyboard composites, and interaction feedback/state continuity.
  - **5 Manual Wave 12 Packs:** project launcher editorial ledger, NLE dock/workspace customization, timeline/motion keyframe authoring, asset/component catalog browsing, and A/B preview/theater inspection.
- **License Posture (Design Reference Only — Strictly ZERO Runtime Dependencies):**
  - **Permissive-First Design-Reference Sources (`MIT` / `Apache-2.0`):** Studied interaction patterns and architectural idioms only (zero packages copied or installed into `node_modules`).
  - **Explicitly Avoided Non-Green / Unsuitable Packages:** `axe-core`, `pa11y`, `swapy`, `ariakit`, `gsap`, `tokens-studio`, and `tldraw` — excluded from runtime, devDependencies, and vendored assets to preserve Fremion's zero-bloat pure-JS ESM mandate (R5 Gate `G2`), deterministic frame evaluation, and clean permissive licensing.

---

## 5. Flagship Project Launcher Home — Design Contract

### 5.1 Divergent Concept Evaluation (3 Explored → 1 Selected)

| Concept | Aesthetic & Spatial Model | Strengths | Rejection / Selection Rationale |
|---|---|---|---|
| **A. Card-Grid Dashboard** | Rounded bento cards, thumbnail grid, sidebar metrics | Familiar SaaS look | **Rejected.** Violates Obsidian Editorial Restraint (Law 3: banned PowerPoint card grids, cluttered density, weak hierarchy, `< 60%` negative space). |
| **B. Command-First Blank Prompt** | Centered search box + minimal recent text list | Fast keyboard start | **Rejected.** Weak visual orientation for multi-scene/asset projects and no template affordance or integrity status visibility. |
| **C. Obsidian Editorial Ledger *(Selected)*** | `Newsreader` serif masthead + chronological hairline-ruled project index + 5-template editorial strip on `#060608` | Quiet flagship craft, `>= 65%` breathing room, immediate scan of status/runtime/modified/integrity, native Vietnamese diacritics via bundled `Newsreader` (24 WOFF2) & `Be Vietnam Pro` | **Selected.** Unmistakably Fremion — editorial precision over decorative UI chrome. |

### 5.2 Visual Tokens & Geometry Contract
- **Canvas Base:** `#060608` (`PALETTE.bg`)
- **Elevated Row / Popover Surface:** `#18181F`
- **Container Measure:** `max-width: 1320px`, centered with responsive horizontal padding
- **Border Radius:** `0px` (`border-radius: 0`) across ledger rows, template strip items, buttons, and hairline badges
- **Structural Hairlines:** `#242429` (subtle dividers) and `#32323A` (focus/active ledger borders)
- **Color Budget:** `>= 95%` monochrome hierarchy, `<= 2` chromatic accents (`#EAB308` amber primary/active, `#60A5FA` blue informational/selected), `>= 60%` unobstructed negative space
- **Typography:**
  - Display masthead: `Newsreader` (24 offline WOFF2 files in `assets/fonts/files/`)
  - UI & Vietnamese prose: `Be Vietnam Pro` / `Inter` (`.normalize('NFC')`, **zero `Georgia`**)
  - Counts, durations, SHAs, paths: `JetBrains Mono` (`tabular-nums`)
- **Structure:**
  1. Compact top bar with `#workspace-mode-toggle` (`Home` | `Stage` | `Board` — guaranteed **single-line** without wrap/clip across `1440×900`, `1280×720`, and `800×600` in both `VI` and `EN`)
  2. Editorial Masthead (`Newsreader` title + primary `New Project` / `Open Project` hairline actions + crash-recovery banner only when journal is dirty)
  3. Chronological Ruled Project Index (single-column hairline rows: title, template/genre, shot count, runtime, integrity dot, last checkpoint, quick Open / Checkpoint / Archive)
  4. 5-Template Strip (`blank`, `manim_proof`, `calculus_riemann`, `multi_camera`, `mesh_3d` — reusing existing `/api/project/create` template identifiers)

### 5.3 Verified WCAG AA Contrast Table

All values computed via exact WCAG 2.1 relative-luminance formula against deployed Obsidian surfaces:

| Token Pair (Foreground / Background) | Exact Ratio | WCAG AA Normal (`>= 4.5:1`) | Role |
|---|---|---|---|
| `#F5F5F7` on `#060608` | **`18.59:1`** | Pass (AAA) | Primary masthead, project titles |
| `#A1A1AA` on `#060608` | **`7.90:1`** | Pass (AAA) | Secondary prose, subtitles, column headers |
| `#A1A1AA` on `#18181F` | **`6.89:1`** | Pass (AA/AAA) | Secondary labels inside elevated panels/rows |
| `#EAB308` on `#060608` | **`10.56:1`** | Pass (AAA) | Primary editorial accent, active indicators |
| `#60A5FA` on `#060608` | **`7.96:1`** | Pass (AAA) | Info/AI/sync accent, links, active selections |
| `#8F8F98` on `#18181F` | **`5.51:1`** | Pass (AA) | Muted metadata inside elevated panels (**replaces `--fm-ink-dim: #71717a` in `studio.css:21` on `--fm-bg-subtle: #18181f` in `studio.css:16`**) |
| `#71717A` on `#18181F` | **`3.65:1`** | **FAIL** | **Banned** on `#18181F` text surfaces (`src/studio/ui/studio.css:16,21`) — use `#8F8F98` instead |

### 5.4 Motion & Responsive Guarantees
- Honor `@media (prefers-reduced-motion: reduce)` by disabling non-essential hover slides, fade transitions, and split-wipe inertia animations while preserving instant functional state changes.
- Verify `#workspace-mode-toggle` stays strictly single-line (`height` / client-rect line count = 1, zero horizontal overflow) at `1440×900`, `1280×720`, and `800×600` in both **`VI`** and **`EN`** locales.
- Keyboard-first ledger traversal (`ArrowUp`/`ArrowDown`, `Enter` open, `Ctrl+K` Command Palette, `Escape` return to previous surface with focus restoration).

---

## 6. Exact JSON Schema Contracts

All Wave 12 JSON artifacts obey five universal invariants:
1. All user-facing strings normalized via `.normalize('NFC')`.
2. Prototype-safe parsing & merging (reject `__proto__`, `constructor`, `prototype` keys).
3. Monotonic integer `seq` counter incremented on every committed mutation (never wall-clock tie-breaking).
4. Atomic temp-file write + rename (reuse `board-store.js` / `collab-store.js` pattern).
5. Strict `schema` version tag + `unknown top-level key` rejection (HTTP `400`).

| File | `schema` Tag | Core Top-Level Keys |
|---|---|---|
| `fremion.project.json` | `'fremion.project/v1'` | `schema`, `seq`, `projectId`, `title`, `locale`, `defaultScene`, `scenes[]`, `activePresetId`, `designSystemPath`, `sequencePath`, `assetIndexPath`, `renderQueuePath`, `createdSeq`, `updatedSeq` |
| `<stem>.workspace.json` | `'fremion.workspace/v1'` | `schema`, `seq`, `layers` (keyed by `nodeId`: `{ visible, locked, solo, groupId, blendMode, opacity, colorTag, collapsed }`), `groups[]` (`{ id, name, parentId, visible, locked, collapsed }`), `selectionPreset` |
| `assets.index.json` | `'fremion.asset-index/v1'` | `schema`, `seq`, `assets[]` (`{ id, relPath, sha256, kind, mime, bytes, tags[], collection, refs[], status: 'ok'\|'missing'\|'modified' }`), `collections[]` |
| `<stem>.camera.json` | `'fremion.camera/v1'` | `schema`, `seq`, `space` (`'2d'\|'2.5d'\|'3d'`), `projection` (`'perspective'\|'orthographic'`), `lens` (`{ fovDeg, near, far }`), `keyframes[]` (`{ id, frame, x, y, zoom, rotation, easing, followNodeId, orbit }`), `shakes[]` (`{ id, frame, durationFrames, amplitude, seed }`), `viewportOverrides` |
| `<stem>.motion.json` | `'fremion.motion/v2'` | `schema`, `seq`, `characters` (keyed by `nodeId`: `{ space, characterFps, baseRig, tracks[], clips[], footLocks[], expressions[], sfxCues[], jointConstraints, stateMachine, retargetSource, behaviorIntent, physicsBindings }`) |
| `render-queue.json` | `'fremion.render-queue/v1'` | `schema`, `seq`, `jobs[]` (`{ id, targetType: 'scene'\|'range'\|'section'\|'sequence', targetRef, presetId, outRelPath, status, progress, attempts, recycleEvery, cdpTimeoutMs, error, probeSummary, auditSummary }`) |
| `workspace-layouts.json` | `'fremion.workspace-layouts/v1'` | `schema`, `seq`, `activeLayoutId`, `presets[]` (6 built-in immutable IDs + user custom entries: `{ id, name, builtIn, panes, collapsed, activeTabs, guides }`) |
| `sequence.json` | `'fremion.sequence/v1'` | `schema`, `seq`, `title`, `fps`, `shots[]` (`{ id, scenePath, label, inFrame, outFrame, transition, status, notes }`) |
| `components/<id>.component.json` | `'fremion.component/v1'` | `schema`, `seq`, `id`, `name`, `category`, `tags[]`, `propsSchema[]`, `nodes[]`, `tokenBindings`, `previewMeta` |
| `design-system.json` | `'fremion.design-system/v1'` | `schema`, `seq`, `name`, `palette`, `typography` (rejects `Georgia`), `spacing`, `stroke`, `radii`, `motion`, `contrastPolicies` |

---

## 7. Modular File Map, MCP Evolution & Security Guardrails

### 7.1 Modular File Map (New Files Only)

```text
src/studio/w12/
  router.js                    # Thin HTTP/SSE route dispatcher mounted by server.js
  project-store.js             # fremion.project.json, journal, checkpoints, diff, relink, POSIX USTAR packager
  asset-index-store.js         # assets.index.json indexing, SHA-256 integrity, relink
  render-queue-store.js        # Persistent FIFO queue & single-worker runner orchestration
  workspace-layout-store.js    # 6 built-in presets + custom layouts
  sequence-store.js            # Multi-scene shot order, trim & rollup
  component-store.js           # Reusable parameterized components CRUD
  design-system-store.js       # Tokens CRUD + Georgia rejection + WCAG check
  sidecars/                    # 100% browser-safe ESM (zero node:* imports!)
    object-workspace.js        # <stem>.workspace.json validator & Stage applier
    camera-sidecar.js          # <stem>.camera.json validator & seek-safe applier (incl. 3D seams)
    motion-sidecar.js          # <stem>.motion.json (v2) validator & rig evaluator (incl. W13 seams)
    layout-guides-eval.js      # Pure geometry evaluator for thirds/phi/safe-margins/snap
    design-tokens-eval.js      # Pure $token.* resolver shared by Studio & headless render

src/studio/ui/w12/             # 100% browser-safe ESM, NFC, zero unsafe DOM sinks
  project-home.js              # Obsidian Editorial Ledger Project Launcher Home
  layer-workspace-panel.js     # Object & Layer Workspace panel
  dock-layout-manager.js       # Preset switcher & persisted split-pane persistence
  asset-browser-v2.js          # Project-wide searchable asset & relink browser
  composition-guides.js        # Stage overlay guides, spacing readout, snap lines
  sequence-panel.js            # Multi-shot Sequence Manager
  render-queue-panel.js        # Persistent Render Queue panel
  camera-panel.js              # Camera Director keyframe & 3D-seam inspector
  preview-theater.js           # A/B split-wipe, Theater/Fullscreen, Loop I/O, A/V sync
  motion-rig-panel.js          # Character Motion Designer panel
  component-library-panel.js   # Reusable Components & Templates browser
  design-system-panel.js       # Design System & Token editor

src/studio/ui/w12.css          # Obsidian Editorial Ledger + W12 panel styles (zero Georgia, AA checked)
```

### 7.2 MCP Evolution Table

| Milestone | Resources | Tools | Additions |
|---|---|---|---|
| Baseline (`v1.11.0`) | **`6`** | **`22`** | `fremion://{scene,collab/*,assets,board}` + Wave 10/11 tools |
| **`W12-M2`** | **`7`** | **`28`** | `+1` resource (`fremion://projects`), `+6` tools (`studio_project_{list,get,create,checkpoint_create,checkpoint_diff,checkpoint_restore}`) |
| **`W12-M7`** | **`8`** | **`34`** | `+1` resource (`fremion://character`), `+6` tools (`studio_character_{get,list_clips,set_keyframes,add_clip,set_constraints,validate}`) |

### 7.3 Security Guardrails
1. **Path Containment:** Every filesystem read/write resolves through `board-store.js:canonicalizePath()` (`L126`) and rejects escapes outside the authorized project/scenes root, absolute paths, drive-letter prefixes, and NUL bytes.
2. **Symlink & Hardlink Rejection:** Both asset import and bundle extraction/import reject symlinks and hardlinks.
3. **Deterministic POSIX USTAR `.tar.gz` Packager:** Writes sorted relative paths with deterministic uid/gid/mtime/uname/gname and strictly rejects typeflags **`'1'`** (hardlink), **`'2'`** (symlink), **`'3'`** (character device), **`'4'`** (block device), and **`'6'`** (FIFO) on read/import, enforcing per-entry and total decompressed byte caps.
4. **Loopback / CSRF / Token Enforcement:** All mutating `/api/w12/*` routes reuse existing Studio `_verifyHostAndOrigin` + CSRF checks and MCP `agentToken` / `desktopToken` boundaries.
5. **Prototype Pollution & XSS Prevention:** Reject `__proto__`, `constructor`, `prototype` in all JSON validators; render all UI strings via `textContent` / safe DOM builders (zero unsafe HTML injection sinks); preserve `fremionKatexTrust` for KaTeX previews.
6. **Design Token Hygiene & `GEORGIA_VALIDATOR_ALLOWLIST`:** `design-system-store.js` and `design-tokens-eval.js` explicitly reject `Georgia` anywhere in font families (HTTP `400`). Because `.github/workflows/ci.yml:388-390` throws `Unauthorized Georgia reference` on any file outside `GEORGIA_VALIDATOR_ALLOWLIST` (`ci.yml:84-88`, currently `src/assets/manifest-verifier.js`, `src/qa/asset-auditor.js`, and `src/studio/content-sidecar.js`), `W12-M8` MUST either register those two modules in `GEORGIA_VALIDATOR_ALLOWLIST` or reuse an allowlisted validator helper.

### 7.4 CSP Evaluation Note (`GET /`, `server.js:3411-3433`)
During baseline verification, `GET /` (`src/studio/server.js:3411-3433`) emits `Cache-Control: no-store` and `X-Content-Type-Options: nosniff`, **without** a `Content-Security-Policy` header (unlike `/__board-capture.html` at `src/studio/server.js:6517`, which sets `default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'`).
- **Wave 12 Policy:** Evaluate adding an equivalent CSP header to `GET /` during `W12-M2` after verifying compatibility with KaTeX inline styles, `#fm-math-layer`, data-URI icons/thumbnails, and WebAudio blob/data loading inside Headless Chrome (`s14`, `s19`, `s20`, and `w10m2`–`w11m5`).

### 7.5 Recursive UI Hygiene Test Requirement
Existing UI hygiene tests — `test/w7m4.editorial-studio-director.test.js:590` and `test/w11m4.timeline-crud-ui.test.js:162` — use **non-recursive** `fs.readdir(uiDir)`, so subdirectories under `src/studio/ui/w12/**` are blind to them. Existing CI checks must therefore be accompanied by a **recursive hygiene test** scanning `src/studio/ui/w12/**` and `src/studio/w12/sidecars/**` (and `src/studio/ui/w12.css`) asserting:
- Zero `node:*` imports in browser-safe directories
- Zero non-deterministic PRNG calls (must use deterministic Mulberry32 PRNG) / wall-clock timers (`Date.now`) / `Georgia` font references
- Zero personal home path leaks
- Zero external `http(s)://` URLs
- Zero unsafe DOM HTML-string sinks

---

## 8. Backward-Compatibility Test Impact Matrix

| Existing Test / CI File | Exact Lines / Scope | Impact & Mitigation |
|---|---|---|
| `test/w6m2.desktop-studio.test.js` | `L381-L412` (`desktopMode` `/api/health`, `/api/scene`, token meta, `403` guards) & `L537-L539` (CLI `fremion studio` without `--desktop`/`--home`/`<scenePath>` must exit non-zero) | Preserve `/api/health` + `/api/scene` fields and keep bare `fremion studio` failing with `scenePath\|missing`. Only `--desktop`, `--home`, or `/?view=home` opens Home. |
| `test/e2e/tier4/s14-desktop-studio.e2e.mjs` | Desktop launcher boot, token isolation, clean shutdown | Keep `--scene` launch opening `Stage` directly; verify Home mode separately when launched with `--desktop` without `--scene`. |
| `test/e2e/tier4/s19-wave10-studio-coop.e2e.mjs` | Wave 10 MCP + Co-Op + PWA + ProjectHub/Export Center E2E | Does **not** assert exact MCP `resources`/`tools` lengths, `serverInfo.version`, or `Board`/`Stage` controls (checks `studio_status`, `studio_set_presence`, `studio_add_annotation`, `studio_propose_patch`, PWA manifest/icons). Preserve those tool contracts and `#new-scene-modal` / `#export-center-modal`. |
| `test/e2e/tier4/s20-wave11-board-authoring.e2e.mjs` | Wave 11 Board + Timeline + Content E2E (`fremion render --no-dedup`) | Update only exact resource/tool count assertions if bumped (`W12-M2`/`W12-M7`); preserve `Board`↔`Stage` toggle, `scene.js` SHA-256 invariance, and render parity. |
| `test/w10m1.collab-mcp.test.js` | MCP server contract (`resources/list` `L913`, `tools/list` `L898`) | Update exact counts atomically in `W12-M2` (`7/28`) and `W12-M7` (`8/34`). |
| `test/w11m1.board-core-mcp.test.js` | Board core + MCP version (`L1525`) & resource/tool counts (`L1526, L1528, L1710, L1712`) | Bump version assertion at `W12-M9` (`1.12.0`); sync counts with `W12-M2`/`W12-M7`. |
| `test/w11m2.board-canvas.test.js` | `#workspace-mode-toggle` (`Board`↔`Stage`) & `sameLine` (`L526`) responsive overflow | Ensure 3-segment `#workspace-mode-toggle` (`Home`\|`Stage`\|`Board`) stays single-line across `1440×900`, `1280×720`, `800×600` VI/EN. |
| `test/index.barrel.test.js` | `88` browser-safe barrel modules | Keep `src/index.js` untouched — zero churn required. |
| `test/w7m1.ci-hygiene.test.js` | `.gitattributes`, CI job layout, manifest SHA-256, zero `Georgia`, zero `unit-matrix`/`linux-integration` overlap | Register new pure-Node Wave 12 tests in `unit-matrix` (must not call `startStudioServer`/Chrome/FFmpeg APIs) and Chrome/Studio tests in `linux-integration`; keep zero personal paths and zero `Georgia`. |
| `test/studio.v2.test.js` / `test/studio.v3.test.js` | Legacy Studio v2/v3 UI contracts | Preserve DOM IDs, transport controls, and Stage canvas semantics. |
| `test/w6m5.studio-v4.test.js` | Character Director UI (`characterFps`, IK gizmo, Pose/Action drawer) | Layer `motion-rig-panel.js` cleanly over existing rig without removing v4 controls. |
| `.github/workflows/ci.yml` | `L84-L88`/`L388-L390` (`GEORGIA_VALIDATOR_ALLOWLIST`), `L393-L425` (browser-safe graph `visited.size >= 89`), `L427-L461` (privacy scan; step ends `L466`), `L504-L567` (`unit-matrix` test list), `L626-L645` (`linux-integration` list tail) | Privacy scan already walks `src`, `bin`, `docs`, `test`, `.github` recursively. Add pure-Node Wave 12 tests to `unit-matrix` and Chrome/Studio tests to `linux-integration`; handle `GEORGIA_VALIDATOR_ALLOWLIST` in `W12-M8`. |

---

## 9. 9-Milestone Dependency DAG (`W12-M1` → `W12-M9`, `ADR-055` → `ADR-063`)

```text
W12-M1 (ADR-055: Blueprint, Wave 13 Vision & Contract Lock)
   │
   ▼
W12-M2 (ADR-056: Project Store, Checkpoints, USTAR Packager, Home Ledger & MCP 7/28)
   │
   ├──► W12-M3 (ADR-057: Object & Layer Workspace + Workspace Customization 6 Presets)
   │       │
   │       ├──► W12-M4 (ADR-058: Asset & Media Manager v2 + Composition & Layout Guides)
   │       │       │
   │       │       ├──► W12-M5 (ADR-059: Sequence & Shot Manager + Render Queue Manager)
   │       │       └──► W12-M8 (ADR-062: Reusable Components & Design System Manager)
   │       │
   │       └──► W12-M6 (ADR-060: Camera Director Workspace + Preview/Theater/A-B Wipe)
   │               │
   │               └──► W12-M7 (ADR-061: Character Motion Designer v2 + MCP 8/34 + W13 Seams)
   │
   ▼
W12-M9 (ADR-063: Tier 4 E2E S21, Full Responsive Audit, Docs Sync & v1.12.0 Release)
```

| Milestone | ADR | Systems Covered | Key Exit Gate |
|---|---|---|---|
| **`W12-M1`** | `ADR-055` | Deep Research, Wave 13 Vision, Architecture Lock | Docs hygiene (`w7m1`), zero code edits, zero personal paths. |
| **`W12-M2`** | `ADR-056` | #12 Project History & Launcher Home (`Obsidian Editorial Ledger`), MCP `7/28`, CSP evaluation | Checkpoints/diff/restore, USTAR rejects `'1','2','3','4','6'`, dirty-journal recovery, AA contrast & single-line toggle at `1440`/`1280`/`800`. |
| **`W12-M3`** | `ADR-057` | #1 Object & Layer Workspace (`<stem>.workspace.json`), #6 Workspace Customization (6 presets) | `validateLayoutSidecar` `allowedTop@L441` intact, `computeSceneCacheKey` parity, preset persistence. |
| **`W12-M4`** | `ADR-058` | #2 Asset & Media Manager (`assets.index.json`), #8 Visual Composition & Layout Tools | SHA-256 index/relink, drag-to-Stage, safe-margin/thirds/phi/negative-space overlays. |
| **`W12-M5`** | `ADR-059` | #7 Sequence & Shot Manager (`sequence.json`), #5 Render Manager (`render-queue.json`) | Multi-shot assembly, single-worker FIFO queue, retry/cancel, `ffprobe` summary. |
| **`W12-M6`** | `ADR-060` | #3 Camera Director (`<stem>.camera.json`), #11 Preview & Playback (`preview-theater.js`) | Seek-safe camera keyframes + W13 3D seams, A/B split-wipe, Theater/Fullscreen, Loop I/O. |
| **`W12-M7`** | `ADR-061` | #4 Character Motion Designer (`<stem>.motion.json` `fremion.motion/v2`), MCP `8/34` | Audit `STICK_POSE_BONE_KEYS`/`STICK_PROP_SOCKETS`, W13 seams (`space`/`stateMachine`/`retargetSource`/`behaviorIntent`/`physicsBindings`), seek invariance. |
| **`W12-M8`** | `ADR-062` | #9 Reusable Components (`components/`), #10 Design System (`design-system.json`) | Token resolution render parity, `Georgia` rejected (`400`), component instantiation & detach. |
| **`W12-M9`** | `ADR-063` | Tier 4 E2E `S21`, full 12-system visual audit, `v1.12.0` version parity & docs sync | `S21` + `S14`/`S19`/`S20` green, recursive UI hygiene test green, `dist/` untracked, zero Chrome/temp leaks. |

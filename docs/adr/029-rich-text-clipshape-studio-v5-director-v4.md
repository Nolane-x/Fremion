# ADR-029: Inline Rich-Text Spans, Non-Rectangular `Node.clipShape`, Studio v5 Creator Loop, AI Director v4 & Excalidraw `SimWorld` Round-Trip (`W7-M4`)

- **Status:** Accepted
- **Date:** 2026-12-14
- **Wave / Milestone:** Wave 7 — Milestone 4 (`W7-M4`)
- **Authoritative Laws:** `AGENTS.md` (Laws 1–6), R5 Zero-Bloat Entry Gates (`docs/ROADMAP.md`)

---

## 1. Context & Problem Statement

After completing Cross-Platform CI Hardening (`ADR-026`), the Offline World & Vietnam Sovereignty Atlas (`ADR-027`), and Cinema `GeoMap2D` v2 Cartography (`ADR-028`), five high-leverage creator and editorial gaps remained across Fremion's authoring loop:

1. **Single-Style `TextNode`:** Highlighting a single formula symbol, key phrase, or muted citation inline required splitting text into multiple manually-aligned `TextNode` instances, complicating line wrapping and Vietnamese NFC typography.
2. **Rectangular-Only Clipping (`Node.clipRect`):** Nodes and KaTeX `#fm-math-layer` overlays could only clip to axis-aligned rectangles, preventing circular portrait/lens reveals, rounded editorial card masks, and polygonal architectural cutouts with Canvas2D + DOM parity.
3. **Studio v4 Missing In-App Creator Loop:** Switching between workspace scenes, triggering headless thumbnail/MP4 exports with live progress/cancel, running the full 4-auditor QA suite (`Visual`, `Audio`, `Sim`, `Asset`), and undoing/redoing direct-manipulation edits (`Ctrl+Z`/`Ctrl+Y`) still required leaving Studio for the CLI or manually reloading.
4. **AI Director v3 Missing Waves 5–7 Primitives:** Generated Director scenes did not yet leverage `core/layout.js` combinators (`nextTo`, `alignTo`, `fitIntoSafeArea`), Wave 5 `PhysicsWorld2D` simulations, Wave 6 60fps `StickCharacterRig` + `PoseActionLibrary`, Wave 7 `GeoMap2D` v2 projections & Hoàng Sa / Trường Sa insets, or `TextNode({ richText: true })`.
5. **Excalidraw `SimWorld` Round-Trip Gap:** Exporting a scene containing `PhysicsWorld2D` to `.excalidraw` and re-importing via `excalidrawToSceneSpec()` -> `generateSceneModule()` did not preserve world physics parameters, bodies, colliders, or constraints.

---

## 2. Decisions

### 2.1 `TextNode` Inline Rich-Text Spans (`src/primitives/text-node.js`, `src/qa/visual-auditor.js`)
- Export `parseRichTextSpans(text, opts?)` from `src/primitives/text-node.js` and re-export via `src/index.js`.
- Support **both**:
  - Explicit structured `spans: [{ text, color, weight, italic, underline, bg, fontFamily }]`, and
  - Opt-in inline markup (`richText: true`) supporting `**bold**`, `*italic*`, `==amber==`, `~slate~`, `` `mono` ``, and backslash escapes (`\*`, `\=`, `\~`, `` \` ``).
- Plain-text `TextNode` (`richText: false` and `spans: null`) retains 100% backwards-compatible behavior.
- Enforce `.normalize('NFC')` on all span text, grapheme-safe wrapping (`Intl.Segmenter`) across mixed-style inline runs under `maxWidth`, deterministic `wordReveal` and `charReveal`, exact `getLocalBounds()`, `captureInitialState()`/`resetToInitialState()` preservation of `spans`, and `baseAlpha = ctx.globalAlpha` multiplication across fill, background pill, and underline passes.
- Extend `VisualAuditor` (`src/qa/visual-auditor.js`) to include styled `spans[].color` and `spans[].bg` in chromatic accent-budget accounting (`<= 2` hues per shot) and per-span WCAG 2.1 contrast verification (`>= 4.5`).

### 2.2 Non-Rectangular `Node.clipShape` (`src/core/node.js`, `src/core/stage.js`)
- Add own enumerable `clipShape` property on `Node` alongside existing `clipRect`:
  - `{ type: 'circle', cx, cy, r }`
  - `{ type: 'roundedRect', x, y, width, height, radius }`
  - `{ type: 'polygon', points: [[x, y], ...] }`
- Export `normalizeClipShape(cs)` with strict `TypeError` / `RangeError` validation on unknown `type`, non-finite or negative dimensions/radius, or polygons with `< 3` points.
- Preserve `clipShape` cleanly across `captureInitialState()` / `resetToInitialState()`.
- Apply `clipShape` as a Canvas2D clip path inside `Node.render()` **and** synchronize matching CSS `clip-path` (`circle(...)`, `inset(... round ...)`, `polygon(...)`) onto `#fm-math-layer` DOM elements in `Stage._syncMathLayer()`, including ancestor `Group.clipShape` propagation and polygon-clipped intersections with `clipRect` or non-uniform transforms.

### 2.3 Browser & Desktop Studio v5 Creator Loop (`src/studio/server.js`, `src/studio/ui/*`)
All mutating Studio v5 endpoints require strict loopback `Host`/`Origin` validation + timing-safe `X-Fremion-Token` CSRF header (and timing-safe `X-Fremion-Desktop-Token` when `desktopMode: true`):

- **Scene Switcher (`GET /api/scenes`, `POST /api/scene/select`):**
  - Lists valid `.js`/`.mjs` scenes strictly under `<repoRoot>/scenes/` with realpath containment preventing traversal or symlink escape.
  - Switches active scene cleanly, bumps `sceneEpoch`, and broadcasts SSE `scene-switched`.
  - Adds compact Obsidian `<select id="scene-switcher">` in the Studio toolbar.
- **In-App Render Export (`POST /api/render`, `GET /api/render/status`, `POST /api/render/cancel`):**
  - Supports `mode: 'thumbnail' | 'mp4'` (`frame`, `outPath`, `crf`, `proxy`, `chunks`, `chunkFrames`, `recycleEvery`).
  - Strictly validates `outPath` containment inside workspace root (rejecting traversal, UNC paths, and outside/symlink-escaping paths with `400`/`403`).
  - Enforces a single-active-job lock (`409` if busy), streams SSE `render-progress` / `render-complete` / `render-error` / `render-cancelled`, cancels deterministically via `killPidTreeAsync`, and cleans up any active render child on `studio.close()` (zero orphans).
- **Full 4-Auditor QA (`POST /api/audit` + `qa-overlay.js`):**
  - Runs all 4 server-side auditors (`Visual`, `Audio`, `Sim`, `Asset` including Vietnam Sovereignty QA) under a bounded single-active lock (`409` if busy) and displays structured PASS/FAIL pills and violations in `#qa-full-report` via XSS-safe DOM builders (`renderFullAuditReport`).
- **Bounded Undo / Redo Stack (`Ctrl+Z` / `Ctrl+Y` / `Ctrl+Shift+Z`):**
  - Bounded `maxHistory = 50` transaction history in `studio.js` with `#undo-btn` / `#redo-btn` covering `StageGizmo` node/waypoint/IK drags, `DopeSheet` keyframe/action nudges, and `CharacterPanel` pose/FPS/expression edits, capturing pristine base scene coordinates so undoing the first edit restores original layout accurately.
  - Zero `Date.now()`, zero `Math.random()`, zero non-bundled fonts across `src/studio/ui/*`.

### 2.4 AI Director v4 & Excalidraw `SimWorld` Round-Trip (`src/director/*`, `src/bridge/excalidraw-codec.js`)
- Export `directorV4SceneModule()` and `runDirectorV4Pipeline()` (plus `DirectorPipeline.prototype.toDirectorV4Scene()` and `runV4()`).
- Emit declarative `core/layout.js` combinators (`nextTo`, `alignTo`, `fitIntoSafeArea`), Wave 5 `PhysicsWorld2D` / factory simulations (`createPendulum`, `createNewtonsCradle`, `createInclinedPlane`), Wave 6 `StickCharacterRig` (`characterFps: 60`) + `PoseActionLibrary` + `playCharacterAction`, Wave 7 `GeoMap2D` v2 (`vietnam-sovereignty-hd.topojson` + `createVietnamSovereigntyInsets()` for Vietnam topics; `world-countries-110m.topojson` with `naturalEarth`/`orthographic` for global topics), and Wave 7 `TextNode({ richText: true })`.
- Extend `src/bridge/excalidraw-codec.js` to preserve `PhysicsWorld2D` / `SimWorld` parameters, bodies, colliders, and constraints (plus `TextNode` `richText` / `spans`) across `sceneToExcalidraw()` -> `excalidrawToSceneSpec()` -> `generateSceneModule()` round-trips.

---

## 3. R5 Anti-Bloat & Constitutional Compliance

| Law / Gate | Verification |
|---|---|
| **Law 1 (Determinism)** | Zero `Math.random()`, zero `Date.now()` in `src/`, `src/studio/ui/*`, and generated Director v4 scenes; deterministic `deriveSeed()` for physics simulations. |
| **Law 2 (Loud Errors)** | `normalizeClipShape` throws `TypeError`/`RangeError` on invalid shapes; Studio endpoints reject missing CSRF/desktop tokens (`403`), traversal/outside paths (`400`/`403`), and concurrent jobs (`409`). |
| **Law 3 (Obsidian Restraint)** | `VisualAuditor` accounts for inline span colors/backgrounds in accent budget (`<= 2`) and WCAG contrast (`>= 4.5`); Studio v5 toolbar preserves compact `#060608` chrome. |
| **Law 4 (NFC & KaTeX)** | Rich-text spans normalize all text to NFC; `Node.clipShape` mirrors Canvas2D onto `#fm-math-layer` CSS `clip-path`. |
| **Law 6 / R5 (Browser-Safe)** | `src/index.js` remains 100% browser-safe (`68` barrel modules, zero static `node:*`/`src/render/*`/`src/studio/*` imports, zero new dependencies). |

---

## 4. Verification Criteria

- `test/w7m4.editorial-studio-director.test.js` wired into `.github/workflows/ci.yml` (`linux-integration`), covering:
  - `TextNode` inline markup & structured `spans` wrapping, reveals, `getLocalBounds()`, `resetToInitialState()`, `baseAlpha`, `VisualAuditor` chromatic & contrast checks, and Headless Chrome CDP rendering.
  - `Node.clipShape` (`circle`, `roundedRect`, `polygon`) Canvas2D + validation + Headless Chrome CDP `#fm-math-layer` CSS `clip-path` verification.
  - Studio v5 Scene Switcher, Thumbnail Export & MP4 Cancel (with security rejection + zero orphans), Full 4-Auditor QA UI, and Undo/Redo (`Ctrl+Z`/`Ctrl+Y`) in real Headless Chrome (`0` console errors).
  - AI Director v4 runnable Vietnam + Physics + Character and Global (`orthographic`/`naturalEarth`) scenes passing `VisualAuditor` + `AssetAuditor` (including Vietnam Sovereignty QA).
  - Excalidraw `PhysicsWorld2D` (`SimWorld`) + rich-text round-trip preserving exact physics configuration and deterministic frame output.

# ADR-051: Content Sidecar Core (`<scene>.content.json`), Timeline CRUD & Headless Render Parity (`W11-M3`)

**Status:** Accepted  
**Wave:** Wave 11 (Milestone 3)  
**Target Files:** `src/studio/content-sidecar.js`, `src/core/timeline.js`, `src/studio/collab-store.js`, `src/studio/server.js`, `src/studio/ui/studio.js`, `src/render/headless-renderer.js`, `src/qa/visual-auditor.js`, `bin/fremion.js`, `test/w11m3.content-sidecar-timings.test.js`, `test/w11m3.content-render.integration.test.js`, `.github/workflows/ci.yml`

---

## 1. Context & Problem

In Waves 1–10, Studio supported non-destructive spatial overrides (`<stem>.layout.json`) and timing overrides (`<stem>.timings.json`), while adding, deleting, or editing scene content (`TextNode`, `MathExpr`, shapes, arrows, images, SVGs, characters, Foley cues) required editing `scene.js` directly. Furthermore, `Timeline.loadTimings()` could only mutate existing beats/chapters and lacked full declarative add/rename/edit/delete CRUD.

## 2. Decision

1. **Browser-Safe Content Sidecar Core (`src/studio/content-sidecar.js`):**
   - Non-destructive `<sceneDir>/<stem>.content.json` (`version: 1`) with `addedNodes`, `nodeOverrides`, `deletedNodeIds`, and `sfxCues`.
   - Zero `node:*` imports, zero unseeded RNG, zero `Date.now()`, zero `Georgia`, zero unsafe DOM sinks, strict `.normalize('NFC')` on all strings, and shared identically between Browser Studio, Studio HTTP server, and Headless Chrome render (`src/index.js` remains untouched at 88 modules).
   - Backs all 9 `addedNodes` kinds with real Fremion primitives: `text` (`TextNode`), `math` (`MathExpr`), `rect` (`VectorPath.rect`), `circle` (`VectorPath.circle`), `line` (`VectorPath.line`), `arrow` (`VectorArrow`), `image` (`ArchivalMedia`), `svg` (`SvgMobject` sanitized via `sanitizeSvgXml`), and `character` (`StickCharacterRig`).
   - Enforces strict validation: plain-object & prototype-pollution checks, caps (`addedNodes <= 200`, `sfxCues <= 200`, `deletedNodeIds <= 500`, `nodeOverrides <= 500`, `text/latex <= 8000`, `svgXml <= 200_000`), unique IDs, `resolveEasing` validation, `FOLEY_PRESETS` validation, `VALID_CHARACTER_FPS` validation, and strict local-only media path validation (`/assets/...` or `/__scene_dir/...`).
   - Classifies every node via `analyzeNodeEditability(node, contentSidecar)` into `'studio-added'`, `'sidecar-editable'`, or `'imperative-guarded'` (guarding `AlwaysRedraw`, `Viewport3D`, `Mesh3D`, custom procedural updaters, and `Signal`-bound props with `warningKey: 'content.imperativeWarning'`).
   - `applyContentSidecar(stage, timeline, sidecar, opts)` is 100% idempotent & seek-safe: restores prior overrides/deletes from an internal backup map, detaches prior studio-added nodes, strips prior `_fmContentSidecar`-tagged tweens/actions/sfxEvents, mounts fresh nodes, hides `deletedNodeIds` non-destructively (preserving hand-written `scene.js` references), and wires deterministic `enterAt`/`enterDuration`/`exitAt`/`exitDuration`/`ease` tweens and `Mulberry32`-seeded Foley cues.

2. **Full `beat`/`chapter`/`marker` CRUD in `Timeline.loadTimings()` & `validateTimingsSidecar()`:**
   - Backward-compatible with all existing `.timings.json` files.
   - Supports declarative `deletedMarkers`/`deletedBeats`/`deletedChapters`, `replaceMarkers`/`replaceBeats`/`replaceChapters`, rename via `previousName`/`previousId`/`previousTitle`, frame or second inputs (`timeSec`/`frame`, `startSec`/`startFrame`, `durationSec`/`endSec`), marker `color`/`note`, beat `label`/`ease` (validated via `resolveEasing`), and full upsert (creating new beats/chapters/markers not present in `scene.js`).
   - Studio captures `baseTimingsSnapshot` on scene load so Undo/Redo of beat/chapter/marker add/rename/delete restores cleanly and re-applies `contentSidecar` + `layoutSidecar`.

3. **Studio Server, `CollabStore` & Headless Render Parity:**
   - Extends `resolveSidecarPath` with `'content'` plus `canonicalizePath`, Windows reserved basename, and NTFS ADS checks.
   - Adds `GET /api/content`, `POST /api/content` (creator/agentToken auth, atomic write + retry, `CollabStore` undo/redo target `'content'` with rollback, SSE `sidecar-updated` `{ kind: 'content' }`), `contentSidecar` + `editability` in `GET /api/scene`, `/content-sidecar.js` shim re-exporting `/src/studio/content-sidecar.js` (single browser ESM identity), and `fs.watch` monitoring of `<stem>.content.json`.
   - Extends `resolveSceneSidecars`, `applySidecarsToScene`, `initializeHarnessInPage`, `mixSceneAudioToWav`, `captureSceneFrames`, `renderSceneToMp4`, `computeSceneCacheKey`, `visual-auditor.js`, and `bin/fremion.js` so `fremion render` and `fremion audit` apply sidecars in canonical order (`timings` → `content` → `layout`) with original `scene.js` untouched byte-for-byte.
   - **Partial auto-discovery semantics:** `resolveSceneSidecars()` resolves `layout`, `timings`, and `content` independently — absent sidecars yield `{ source: 'none', data: null }`, an explicit path/object overrides only that kind without disabling auto-discovery for the others, and passing `false` disables auto-discovery only for that kind.

## 3. Consequences

- **Positive:** Creators and AI agents can add/override/delete nodes, schedule Foley cues, and perform full beat/chapter/marker CRUD with Undo/Redo and exact Studio ↔ Headless MP4 parity without ever mutating `scene.js`.
- **Negative / Risk:** `svg` nodes referencing external `.svg` files rely on preloaded `contentSvgXmlBySrc` in Node/browser for full `SvgMobject` vector decomposition; Node/Studio preloaders enforce URL-decoded containment, `stat.size <= 200_000` bytes, and fail loudly on missing/invalid/oversized `.svg` assets. `computeSceneCacheKey()` hashes preloaded SVG XML bytes so external SVG edits invalidate cached renders.

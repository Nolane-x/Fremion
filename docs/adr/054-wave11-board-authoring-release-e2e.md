# ADR-054: Wave 11 Milestone 6 — Tier 4 E2E `S20`, Responsive Visual Audit, Documentation Sync & `v1.11.0` Version Parity (`W11-M6`)

- **Status:** Accepted
- **Date:** 2026-12-23
- **Wave / Milestone:** Wave 11 — Milestone 6 (`W11-M6`, Final Wave 11 Completion)
- **Supersedes / Extends:** `ADR-049` (`W11-M1`), `ADR-050` (`W11-M2`), `ADR-051` (`W11-M3`), `ADR-052` (`W11-M4`), `ADR-053` (`W11-M5`)
- **Target Files:** `test/e2e/tier4/s20-wave11-board-authoring.e2e.mjs`, `src/studio/ui/{timeline-editor,waveform,content-editor}.js`, `src/studio/ui/studio.css`, `package.json`, `package-lock.json`, `desktop/FremionStudioLauncher.cs`, `bin/fremion-mcp.js`, `test/w11m1.board-core-mcp.test.js`, `docs/STUDIO_GUIDE.md`, `docs/adr/054-wave11-board-authoring-release-e2e.md`, `docs/adr/README.md`, `docs/ROADMAP.md`, `README.md`

---

## 1. Context & Problem Statement

Milestones `W11-M1` through `W11-M5` delivered the complete Wave 11 Infinite Storyboard & Direct Studio Authoring suite:
1. **Board Core, Renderer, REST/SSE & MCP (`W11-M1`, `ADR-049`):** Atomic Excalidraw v2 `<sceneDir>/board.excalidraw`, shared pure-Canvas2D `board-renderer.js`, `9` `/api/board/*` routes (incl. Headless Chrome `GET /api/board/capture.png`), and MCP `fremion://board` (`6` resources) + `studio_board_{get,draw,capture_png,compile}` (`22` tools).
2. **Infinite Storyboard Canvas UI (`W11-M2`, `ADR-050`):** Segmented `Board` ↔ `Stage` mode toggle, 10-tool Obsidian rail, pan/zoom/snap-to-grid, IME-safe Vietnamese NFC inline text editor, AI draft acceptance pill, live SSE `board-updated`, and strictly 1-way `Compile -> Scene` modal.
3. **Content Sidecar Core & Render Parity (`W11-M3`, `ADR-051`):** Browser-safe `<scene>.content.json` supporting all 9 primitive kinds, `analyzeNodeEditability`, `beat`/`chapter`/`marker` CRUD in `Timeline.loadTimings()`, `CollabStore` Undo/Redo, and identical Studio ↔ Headless Chrome/FFmpeg render parity preserving `scene.js` byte-for-byte.
4. **Direct Timeline CRUD UI (`W11-M4`, `ADR-052`):** `TimelineEditorController` (`+ Beat`, `+ Chapter`, `+ Marker`), bidirectional `timeSec`↔`frame` and `durationSec`↔`endSec` sync, real `EASINGS` dropdown, Obsidian color swatches, and non-destructive `deleted*` persistence.
5. **Direct Stage Node Authoring & Inspector Content Editor (`W11-M5`, `ADR-053`):** `ContentEditorController` (`+ Node` modal covering all 9 kinds with live safe `fremionKatexTrust` KaTeX preview, Inspector tier badges incl. `imperative-guarded` amber banner + 1-click **Open AI Co-Op**, 28-preset Foley SFX cue editor with audition, and non-destructive Hide/Restore).

To close Wave 11 at release parity (`v1.11.0`), Fremion required:
- Auto-discovered **Tier 4 opaque-box E2E scenario `S20`** validating BOTH Wave 11 flows end-to-end with real stdio MCP, real Studio HTTP/SSE, real Headless Chrome CDP, and real `fremion render` FFmpeg MP4 + `ffprobe`.
- Responsive visual design verification with programmatic assertions across `1440×900`, `1280×720`, and `800×600` (`VI` & `EN`) and saved PNG captures at `1440×900` and `800×600`.
- Version parity (`1.11.0`) across `package.json`, `package-lock.json`, `desktop/FremionStudioLauncher.cs`, and `bin/fremion-mcp.js` plus complete bilingual documentation sync.

---

## 2. Decisions & Changes

### 2.1 Tier 4 Opaque-Box E2E `S20` (`test/e2e/tier4/s20-wave11-board-authoring.e2e.mjs`)
- **Flow A — Infinite Storyboard Canvas (`Board` ↔ `Stage`, strictly 1-way):**
  - Boots a real `startStudioServer()` on an isolated temporary scene under `scenes/_s20_w11_<pid>_<nonce>/` and spawns real stdio `bin/fremion-mcp.js --url ... --agent-token ...`.
  - Verifies `initialize` (`version: '1.11.0'`), `resources/list` (`6` incl. `fremion://board`), and `tools/list` (`22` incl. `studio_board_{get,draw,capture_png,compile}`).
  - Sketches a 16:9 frame (`"Cảnh 1 — Đạo hàm"`), amber rectangle, and Vietnamese NFC text via `studio_board_draw` (`draft: true`).
  - Opens real Headless Chrome CDP (`1440×900`), switches to **`Board`** (`#mode-board-btn`), asserts live `#board-draft-badge >= 1`, performs a synthetic PointerEvent drag sequence to add a human rectangle (persisted to `board.excalidraw`), and clicks **`#board-accept-drafts-btn`** (`draftCount === 0`).
  - Verifies `studio_board_get` includes both human and AI elements, `studio_board_capture_png` returns valid base64 `image/png` (`\x89PNG\r\n\x1a\n` + IHDR `960×540`), and `studio_board_compile` emits runnable `compiled.js` (strictly 1-way, `node --check` green, original `scene.js` SHA-256 unchanged), which opens cleanly in **`Stage`** with `0` console errors/warnings.
- **Flow B — Direct Video Authoring in Studio UI + Real `fremion render` Parity:**
  - Switches back to original `scene.js` (recording `origSceneSha256`).
  - Uses `TimelineEditor` to create Vietnamese NFC `marker`, `chapter`, and `beat` entries -> verifies `scene.timings.json`.
  - Uses `ContentEditor` (`+ Node` & `#inspector-content-section`) to add Vietnamese NFC `Text` (`"Đạo hàm trực quan"`), `KaTeX Math` (`"\\frac{d}{dx}x^2 = 2x"`), and a `chime` Foley SFX cue at `0.4s` -> verifies `scene.content.json`.
  - Verifies top-bar `#undo-btn` removes the `chime` cue on disk and `#redo-btn` restores it cleanly.
  - Runs real CLI `node bin/fremion.js render <scenePath> --out <tmpOut.mp4> --no-dedup` (note: `bin/fremion.js` uses `--no-dedup`, not `--no-cache`).
  - Probes MP4 via `ffprobe` (`1920×1080`, `h264`, `aac`, `48000 Hz`, `2` channels), extracts frame `60` to confirm non-black rendered content pixels, extracts PCM audio around `[0.35s, 0.95s]` to confirm non-silent RMS around the `chime` cue, and asserts `sha256(scene.js) === origSceneSha256`.
  - Guarantees full cleanup of `scenes/_s20_w11_...`, MCP child process, Studio server, and session registry inside `finally` + process exit handler.

### 2.2 Visual Audit & Live-Authoring Bug Fixes
- **`src/studio/ui/timeline-editor.js`:** Anchored `#timeline-editor-panel` and `#timeline-crud-popover` above `#stage-transport-bar` across desktop and narrow viewports so Play/Pause/Time/LUFS/DopeSheet remain unobstructed when open, clamped top clearance against the live `header.fm-toolbar` bottom edge so wrapped topbar controls stay unobstructed at `800×600`, and capped drawer height to `200px` on short viewports (`<= 680px`).
- **`src/studio/ui/waveform.js` & `src/studio/ui/studio.css`:** Added ellipsis truncation (`overflow: hidden; text-overflow: ellipsis; max-width: 180px`) and `_fitMarkerOverlaps()` so adjacent `beat`/`chapter`/`marker` chips on short timelines (`2.0s`) never collide horizontally (leaving full `title` tooltip & `textContent` intact, and leaving `.fm-wf-review-pin` untouched).
- **`src/studio/ui/content-editor.js`:** Added `_sfxDirty` / `_sfxDraftNodeId` draft preservation so background `refresh()` or SSE `sidecar-updated` events never wipe user-selected Foley SFX preset/time/volume/pan fields back to defaults (`whoosh` / `0s`) before clicking Add SFX.

### 2.3 Version Parity (`v1.11.0`) & Documentation Sync
- Bumped version from `1.10.0` to `1.11.0` in `package.json`, `package-lock.json` (root & `packages[""]`), `desktop/FremionStudioLauncher.cs`, and `bin/fremion-mcp.js`, updating the version assertion in `test/w11m1.board-core-mcp.test.js`.
- Synchronized `docs/STUDIO_GUIDE.md` (`VI`/`EN`), `docs/ROADMAP.md` (`Wave 1 → Wave 11`, `W11-M1`–`W11-M6` Completed), `docs/adr/README.md` (`ADR-054`), and `README.md` (preserving all `test/w7m1.ci-hygiene.test.js` historical checks and zero personal paths).
- `src/index.js` remains untouched (`88` browser-safe ESM modules); `dist/` stays untracked.

---

## 3. R5 Anti-Bloat & Constitutional Verification

- Pure JS ESM (`Node >= 22`), zero new dependencies, zero `Math.random()`/`Date.now()`/`Georgia`/unsafe DOM sinks, strict `.normalize('NFC')`, zero personal user paths.
- Visual audit screenshots captured in scratch directory via `FREMION_S20_SCREENSHOT_DIR` at `1440×900` and `800×600` (`VI` & `EN`) for both `Board` and `Stage` authoring layouts, while programmatic overflow/clearance/chip-bounds assertions run across all three viewports (`1440×900`, `1280×720`, `800×600`).

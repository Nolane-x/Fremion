# ADR-049: Wave 11 Milestone 1 — Storyboard Board Core (`board.excalidraw`), Shared Pure-Canvas2D Renderer, REST/SSE Endpoints & MCP Tools (`W11-M1`)

- **Status:** Accepted
- **Date:** 2026-12-22
- **Wave / Milestone:** Wave 11 — Milestone 1 (`W11-M1`)
- **Supersedes / Extends:** `ADR-043` (`W10-M1`), `ADR-048` (`W10-M6`)
- **Target Files:** `src/studio/board-store.js`, `src/studio/ui/board-renderer.js`, `src/studio/server.js`, `bin/fremion-mcp.js`, `test/w11m1.board-core-mcp.test.js`, `test/w10m1.collab-mcp.test.js`, `.github/workflows/ci.yml`, `docs/adr/{049-wave11-board-core-mcp-codec,README}.md`, `docs/ROADMAP.md`

---

## 1. Context & Problem Statement

Before Wave 11, Fremion Studio supported bidirectional Excalidraw export/import (`src/bridge/excalidraw-codec.js`) only as transient in-memory scene transforms, without a dedicated persistent storyboard board file, shared Canvas2D storyboard renderer, AI draft review metadata, or MCP tools for collaborative human + AI pre-production sketching.

Wave 11 introduces a **strictly 1-way** collaborative Excalidraw v2 storyboard workflow (`board.excalidraw` -> `scenes/<out>.js`) so humans and AI agents can ideate 16:9 shot frames together without corrupting live `scene.js` code or `CollabStore` undo history.

---

## 2. Decisions & Architecture

### 2.1 `BoardStore` (`src/studio/board-store.js`)
- Manages `<sceneDir>/board.excalidraw` strictly independent from `scene.js` and `CollabStore` with its own max-100 Undo/Redo stack (`canUndo`, `canRedo`).
- Canonical empty document shape:
  `{ type: 'excalidraw', version: 2, source: 'fremion-studio', elements: [], appState: { viewBackgroundColor: '#060608', gridSize: 20, fremionBoard: { version: 1, seq: 0, frameWidth: 1920, frameHeight: 1080 } }, files: {} }`.
- Strict validation across all 9 Excalidraw element types (`frame`, `rectangle`, `ellipse`, `diamond`, `text`, `line`, `arrow`, `freedraw`, `image`):
  - Finite geometry (`x`, `y`, `width >= 0`, `height >= 0`, `angle`, `opacity 0..100`, `strokeWidth`, `fontSize`)
  - Non-empty finite `points` arrays on `line`, `arrow`, and `freedraw`
  - Bounds limits: max `5000` elements, max nesting depth `24`, max text length `4000`, max points `10000`, max pressures `10000`, max `groupIds` `64`, max `boundElements` `128`, finite coordinates `[-1e6, 1e6]` (`width`/`height` `[0, 1e6]`), safe-integer counter cap `Number.MAX_SAFE_INTEGER - 1_000_000`, raster-only `files` allowlist (`image/png`, `image/jpeg`, `image/webp`) with matching `data:image/<mime>;base64,` prefix (`<= 64` files, `<= 4M` chars/file, `<= 8M` chars total), and arbitrary `customData` string cap `8000` chars.
  - Plain-object checks and forbidden prototype keys (`__proto__`, `constructor`, `prototype`), plus immutable element `type` on updates, batch duplicate-id checks, and dangling-reference scrubbing on delete.
  - Recursive `.normalize('NFC')` normalization on all strings including `customData`, `name`, `text`, `originalText`, `authorName`, and `note`, with code-point-safe truncation.
- Preserves `element.customData.fremion` and normalizes `element.customData.fremionBoard = { author: 'agent' | 'human', draft: boolean, authorName: string, note: string, frameIndex: number | null, accent?: 'blue' | 'amber' }`.
- Zero `Math.random()` and zero `Date.now()`: deterministic `id`, `seed`, `version`, and `versionNonce` derived via `deriveSeed` / `createPrng` (`src/core/prng.js`), store-scoped monotonic `seq`, and ASCII code-unit frame sorting.
- Windows-safe containment rejecting null bytes, `..`, **any** symbolic link (including intra-directory), hardlinks (`nlink > 1`), whitespace, trailing-dot/trailing-space NTFS segments, Windows reserved basenames (`CON`, `PRN`, `AUX`, `NUL`, `COM1-9`, `LPT1-9`), and NTFS alternate data streams (`:`).
- Atomic temp-file write + rename with Windows `EPERM`/`EBUSY`/`EACCES` retry + serialized promise write queue, plus atomic `switchScene` resolution and explicit degraded read-only `loadError` state when a selected scene's `board.excalidraw` is corrupted (never silently wiped; recovered only via valid `saveDocument(..., { recover: true })`).
- Public API: `load()`, `getSnapshot()`, `saveDocument()`, `addFrame16x9()`, `upsertElements()`, `deleteElements()`, `acceptDrafts()`, `undo()`, `redo()`, `canUndo`, `canRedo`, `isCorrupted`, and strictly 1-way `compileBoardToScene()` invoking `normalizeExcalidrawDocument` -> `excalidrawToSceneSpec` -> `generateSceneModule` into a validated `.js` path under workspace `scenes/` (refusing empty boards, refusing overwrite unless `overwrite: true`, enforcing `includeDrafts`, surfacing `draftCount`/`compiledDraftIds`/`warning`, and failing loudly if `src/index.js` is missing).

### 2.2 Shared Pure-Canvas2D Renderer (`src/studio/ui/board-renderer.js`)
- 100% browser-safe ESM (zero `node:*`, zero `Math.random`/`Date.now`/`Georgia`/unsafe DOM sinks/external URLs).
- Shared between future interactive Studio UI (`W11-M2`) and headless PNG capture (`GET /api/board/capture.png`).
- Exports `BOARD_THEME`, `resolveFrameList(doc)`, `computeFrameBounds(doc, frameRef)`, `computeBoardBounds(doc)`, and `renderBoardCanvas(ctx, doc, options)`.
- Renders Obsidian `#060608` ground, dot grid, 16:9 frame cards (`#0E0E12`, `#N` index badge, NFC title, scaled dashed `120×80` safe margin), all 9 element types, center rotation, AI draft dashed highlight + compact `AI` badge pill, and optional `selectedIds`/`hoverId` overlay hooks.
- `computeFrameBounds(doc, frameRef)` matches frame `id` or 0-based numeric index and returns `null` cleanly when missing (zero silent fallback).

### 2.3 Studio HTTP REST/SSE Endpoints & Headless PNG Capture (`src/studio/server.js`)
- Serves `/board-renderer.js` with `X-Content-Type-Options: nosniff` and `Cache-Control: no-store`.
- Instantiates `BoardStore` and re-binds cleanly on `/api/scene/select`, `/api/project/create` (`select: true`), and `/api/desktop/open-scene` without swallowing corruption errors (exposes `boardError: string | null` on responses & SSE payloads, returning HTTP `500` `{ ok: false, error, corrupted: true }` on `GET /api/board` when degraded).
- Adds 8 board API endpoints (all existing 37 `/api/*` endpoints preserved untouched) and enforces strict **human-vs-agent trust boundary** via `_verifyHumanMutation(req)` (rejects `agentToken` with HTTP `403`):
  - `GET /api/board` (host/origin read check; `500` with `corrupted: true` when degraded)
  - `POST /api/board/save` (**human-only** `_verifyHumanMutation`, supports `{ board, recover }` with strict allowed-key check, SSE `board-updated`)
  - `POST /api/board/draw` (creator/agent auth; when authenticated via `agentToken`, rejects `author: 'human'`, `draft: false`, `addFrame.draft: false`, and per-element `customData.fremionBoard.{author:'human'|draft:false}` with HTTP `403`, and forces `{ forceAuthor: 'agent', forceDraft: true }` in `BoardStore`; SSE `board-updated`)
  - `POST /api/board/undo` & `POST /api/board/redo` (**human-only** `_verifyHumanMutation`, SSE `board-updated`)
  - `POST /api/board/accept-drafts` (**human-only** `_verifyHumanMutation`, SSE `board-updated`)
  - `POST /api/board/compile` (creator/agent auth; `agentToken` allowed **only** when `overwrite !== true`, rejecting `overwrite: true` with HTTP `403`; enforces empty-board guard & `includeDrafts`, surfaces `draftCount`/`compiledDraftIds`/`warning`; 1-way compile under `scenes/`, SSE `board-updated` `reason: 'compile'`)
  - `GET /api/board/capture.png?frame=<all|frameId|index>&width=<160..3840>&height=<90..2160>` (host/origin check; `400` on invalid dimensions, `404` on unknown frame, `500` on degraded board, `503` when capture already active; strict CSP on `/__board-capture.html`; strips `files` from CDP payload; `launchCdpBrowser` with `slotWaitTimeoutMs: 15000` and client-abort browser teardown; fails loudly on Chrome error with zero fake PNG fallback).

### 2.4 MCP Server Expansion (`bin/fremion-mcp.js`)
- Preserves `MCP_SERVER_INFO.version` at `'1.10.0'` (release bump reserved for `W11-M6`).
- Validates `tools/call` arguments strictly against every tool's declared `inputSchema` (returning JSON-RPC `-32602` on type/enum/range/required/additionalProperties violations — zero silent `Boolean()` coercion).
- Verifies binary PNG responses have `Content-Type: image/png` and valid PNG magic bytes (`\x89PNG\r\n\x1a\n`).
- Adds resource `fremion://board` (`5 -> 6` resources).
- Adds 4 tools (`18 -> 22` tools): `studio_board_get`, `studio_board_draw` (`draft` defaults to `true`), `studio_board_capture_png` (returns MCP `image` base64 PNG block + text metadata), and `studio_board_compile`.

---

## 3. R5 Anti-Bloat & Constitutional Verification

- `src/index.js` untouched (`88` browser-safe ESM modules preserved).
- Zero new npm dependencies; zero Electron/WebGL/React/Webpack.
- Pure-Node test suite `test/w11m1.board-core-mcp.test.js` wired into `.github/workflows/ci.yml` `unit-matrix` (aliasing `startStudioServer` cleanly).
- Real Headless Chrome `GET /api/board/capture.png?frame=all` and `?frame=0` verified externally for valid PNG bytes and zero orphan browser leaks.

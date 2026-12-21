# ADR-043: Human + AI Co-Creation Core (`CollabStore`), Session Auto-Discovery, REST/SSE Collab Endpoints & Pure-Node MCP Server (`W10-M1`)

- **Status:** Accepted
- **Date:** 2026-12-21
- **Wave:** Wave 10 (Milestone 1)
- **Authors:** Fremion Core Team
- **Related:** `ADR-013`, `ADR-019`, `ADR-022`, `ADR-029`, `ADR-035`, `ADR-042`, [docs/ROADMAP.md](../ROADMAP.md)

---

## Context

Through Wave 9 (`W9-M6`), Fremion Browser & Desktop Studio (`src/studio/server.js`) provided single-user creator tools (gizmos, dope sheet, live `ValueTracker` inspector, 3D orbital gizmo, Scene Switcher, in-app render, 4-auditor QA) and ephemeral client-side undo/redo (`50` entries). However, external AI agents (such as Claude Desktop, Cursor, or CLI assistants over MCP) lacked:
1. A persistent, per-scene collaboration sidecar (`<scene>.collab.json`) tracking transactional server-side undo/redo, frame- and world-pinned review annotations, a structured AI patch proposal queue, a shared Human ↔ AI thread, and live agent presence.
2. Secure local session auto-discovery (`~/.fremion/studio-sessions.json`) so an external MCP server can locate the active Studio instance and authenticate via `X-Fremion-Agent-Token`.
3. REST/SSE endpoints for collaboration, automated geometry repair proposals, live playhead seek, live frame PNG snapshots, asset/template discovery, and project scaffolding.
4. A zero-dependency pure-Node stdio JSON-RPC 2.0 Model Context Protocol server (`bin/fremion-mcp.js`, wired as `fremion mcp`).

---

## Decision

### 1. `src/studio/collab-store.js` (`CollabStore`)
- Persists `<sceneDir>/<sceneBase>.collab.json` (`version: 1`) via serialized atomic temp-write + rename, while supporting in-memory operation when `scenePath === null`.
- Uses an instance-scoped deterministic `seq` counter (zero `Math.random()`, zero module-global `_nextId`).
- Manages:
  - **Transactional Undo/Redo (`history`, max `100`):** `recordHistory()`, `getHistory()`, `undo(applyCb)`, `redo(applyCb)` with redo truncation on new edits and automatic cursor/disk rollback if applying or saving fails.
  - **Review Pins (`annotations[]`):** `addAnnotation()`, `listAnnotations()`, `getAnnotation()`, `updateAnnotation()`, `replyAnnotation()`, `deleteAnnotation()` with strict category/status/NFC/coordinate validation.
  - **AI Proposals (`proposals[]`):** `createProposal()`, `listProposals()`, `getProposal()`, `markProposalStatus()` enforcing `pending -> approved | rejected | superseded` state transitions and strict schema validation for `layout`, `timings`, and `annotation` patches.
  - **Shared Thread (`messages[]`, capped at `500`):** `postMessage()`, `listMessages({ limit, sinceSeq })`.
  - **Live Presence (`presence[]`):** `updatePresence()`, `removePresence()`, `getActivePresence(nowMs, ttlMs = 30_000)`.
- Rejects corrupted JSON, unknown keys, non-finite numbers, oversized text (`> 2000` chars), and prototype-pollution keys (`__proto__`, `constructor`, `prototype`).

### 2. `src/studio/session-discovery.js`
- Manages `~/.fremion/studio-sessions.json` (overridable via `opts.registryPath` or `FREMION_SESSION_REGISTRY`).
- Exports `registerStudioSession`, `unregisterStudioSession`, `listStudioSessions`, `discoverStudioSession`, `resolveRegistryPath`, and `isPidAlive`.
- Writes atomically with `0o600` file mode on POSIX, prunes dead PIDs cleanly via `process.kill(pid, 0)`, and removes the registry file when empty.

### 3. `src/studio/server.js` & `src/studio/collab-helpers.js`
- Generates a per-server `agentToken` (`randomBytes(32).toString('hex')` or validated `options.agentToken`) never exposed on `/api/health`, `/api/desktop/health`, `/api/desktop/platform`, `/api/scene`, or `/api/collab/state`.
- Registers live Studio sessions on listen (unless `options.disableSessionRegistry === true`) and unregisters cleanly on `close()`.
- Adds routes enforcing loopback `Host`/`Origin`, `1 MB` collab payload limit, timing-safe `X-Fremion-Agent-Token` OR CSRF+`desktopToken` auth, and strict `scenes/` path containment:
  - `GET /api/collab/state`, `GET /api/collab/history`, `POST /api/collab/undo`, `POST /api/collab/redo`
  - `GET/POST /api/collab/annotations`, `PATCH/DELETE /api/collab/annotations/:id`, `POST /api/collab/annotations/:id/reply`
  - `GET/POST /api/collab/proposals`, `POST /api/collab/proposals/:id/approve`, `POST /api/collab/proposals/:id/reject`
  - `GET/POST /api/collab/messages`, `POST /api/collab/presence`, `DELETE /api/collab/presence/:id`
  - `POST /api/collab/auto-repair` (runs `auditSceneGeometry` and emits concrete `layout` proposals, optionally auto-applying them)
  - `POST /api/collab/seek` (broadcasts `collab-seek` SSE)
  - `GET /api/collab/frame.png?frame=N` (renders frame PNG via `renderSceneThumbnail`)
  - `GET /api/assets` (workspace fonts, Foley presets, poses/actions, maps/archival/icons, templates/tutorials)
  - `POST /api/project/create` (scaffolds runnable ESM from 5 Obsidian templates: `blank`, `manim_proof`, `calculus_riemann`, `multi_camera`, `mesh_3d`)
  - `GET /api/desktop/platform`
- Hooks `POST /api/layout`, `POST /api/sidecar`, and `POST /api/timings` to record undo/redo snapshots in `CollabStore` while preserving 100% existing response shapes.

### 4. `bin/fremion-mcp.js` & `bin/fremion.js` (`fremion mcp`)
- Pure-Node stdio JSON-RPC 2.0 MCP server (`protocolVersion: '2024-11-05'`) supporting `initialize`, `notifications/initialized`, `ping`, `tools/list` (18 Studio tools), `tools/call` (with base64 PNG `image` block on `studio_capture_frame`), `resources/list`, and `resources/read` (`fremion://scene`, `fremion://collab/state`, `fremion://collab/annotations`, `fremion://collab/proposals`, `fremion://assets`).

---

## R5 Scope Gate Checklist (`G1`–`G6`)
- **G1 (Core Contract Purity):** Zero changes to `src/index.js` (`88` browser-safe barrel modules intact); zero breaking changes to existing `/api/*` endpoints.
- **G2 (Zero Heavy Dependencies):** Pure Node `>= 22` ESM — zero npm packages, zero Electron, zero React/Webpack.
- **G3 (Seek-Invariance Determinism):** Monotonic instance `seq` counter in `CollabStore`, zero `Math.random()`, zero `Date.now()` in `src/studio/ui/*`.
- **G4 (Visual QA Compliance):** All 5 project templates render `#060608` Obsidian editorial compositions with `TimelineRuler` and pass `auditSceneGeometry` (`0` errors).
- **G5 (Audio & Bilingual Support):** NFC normalization across all collab strings, annotations, proposals, messages, and templates.
- **G6 (Non-Goal Justification):** Strictly local-first Human + AI co-creation infrastructure; no cloud sync or remote telemetry.

---

## Verification
- `node --check` on all new and modified `.js` files.
- `test/w10m1.collab-mcp.test.js` covering `CollabStore`, `session-discovery`, Studio HTTP collab/assets/templates/auto-repair/undo-redo/SSE/security routes, and live stdio JSON-RPC 2.0 `bin/fremion-mcp.js` E2E.
- `test/studio.server-ui.test.js`, `test/studio.v2.test.js`, `test/studio.v3.test.js`, `test/w6m2.desktop-studio.test.js`, `test/index.barrel.test.js`, `test/w7m1.ci-hygiene.test.js`.

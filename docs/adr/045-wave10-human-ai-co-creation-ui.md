# ADR-045: Interactive Human + AI Co-Creation UI, Live Presence, Canvas Review Pins, Proposal Diff Preview & MCP Config (`W10-M3`)

- **Status:** Accepted
- **Date:** 2026-12-22
- **Wave:** Wave 10 (Milestone 3)
- **Authors:** Fremion Core Team
- **Related:** `ADR-013`, `ADR-019`, `ADR-043`, `ADR-044`, [docs/ROADMAP.md](../ROADMAP.md)

---

## Context

`W10-M1` (`ADR-043`) introduced `CollabStore`, REST/SSE endpoints (`/api/collab/*`), and the pure-Node MCP server (`bin/fremion-mcp.js`). `W10-M2` (`ADR-044`) established the 5-zone Obsidian Editorial NLE workspace (`i18n.js`, `command-palette.js`, `panel-registry.js`, `#pin-overlay` hook, and the `AI Co-Op` right-dock tab). However, creators still lacked an interactive UI to:
1. See live human & AI agent presence, jump directly to an agent's active frame/node, and copy the MCP configuration snippet in one click.
2. Drop spatially anchored, frame-stamped review pins directly on the Stage canvas (`#pin-overlay` + `P` mode) and spot them across the timeline (`#waveform-marker-track`).
3. Inspect structured Before → After diffs for AI layout/timings/annotation proposals, preview pending layout proposals live on the Stage **without mutating disk**, approve or reject proposals with optional notes, and trigger Auto-Fix QA.
4. Exchange messages in a shared Human ↔ AI thread (`Ctrl+Enter`) and traverse server-side `CollabStore` undo/redo history synchronized with the top-bar `#undo-btn` / `#redo-btn`.

---

## Decision

### 1. `src/studio/ui/collab-panel.js` — `CollabPanelController`
- Pure browser ESM registered cleanly in `StudioPanelRegistry` (`collab-panel` in `right-dock`, `stage-pin-overlay` in `stage-overlay`) and served from `src/studio/server.js` (`/collab-panel.js`, `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`).
- Zero `Math.random()`, zero `Date.now()` (scrubbed human presence updates debounced via `performance.now()` + `requestAnimationFrame`), zero `Georgia`, zero external `http(s)://` URLs, and zero unsafe DOM sinks (`innerHTML`, `outerHTML`, `insertAdjacentHTML`, `eval`, `new Function`).
- **Live Presence Strip:** Renders clickable collaborator chips (`human` / `agent`, status badge, `f{activeFrame}`, optional `activeNodeId`). Clicking jumps the playhead to `activeFrame` and selects `activeNodeId`. Top-bar `#collab-presence-pill` excludes the tab's own `selfId` so solo + 1 AI reads cleanly as `1 AI`.
- **1-Click Copy MCP Config (`#collab-copy-mcp-btn`):** Copies `{ "mcpServers": { "fremion-studio": { "command": "node", "args": ["bin/fremion-mcp.js"] } } }` via `navigator.clipboard.writeText`, falling back automatically to an accessible copyable `<pre>` popover (`#collab-mcp-popover`) in restricted/headless contexts.
- **4 Crisp Accessible Sub-Tabs (`role="tablist"`, `ArrowLeft`/`ArrowRight`/`Home`/`End`):**
  1. **Proposals (`Đề xuất` / `Proposals`):** Filterable (`All`, `Pending`, `Decided`) proposal cards with author/target/status badges, rationale, **structured Before → After property diff table** (`buildProposalDiffRows`, caching pre-preview rows so previewing never masks the true delta), non-destructive **Live Stage Preview** toggle (`#collab-preview-banner`), one-click **Approve** / **Reject** (with optional note), and top **Auto-Fix QA** action (`POST /api/collab/auto-repair`).
  2. **Review Pins (`Ghim` / `Pins`):** Filterable (`All`, `Open`, `Resolved`) numbered pin cards with category badge, clickable frame badge (`f{N} · {t}s`), node tag, Vietnamese NFC text, inline threaded replies, `Resolve`/`Reopen`, and `Delete`.
  3. **Shared Thread (`Trao đổi` / `Thread`):** Chronological Human / AI Agent / System message stream with clickable frame/node refs and bottom composer (`Ctrl+Enter` to submit).
  4. **History (`Lịch sử` / `History`):** Server-side `CollabStore` undo/redo entries with `Current` cursor badge and direct Undo/Redo buttons synchronized with top-bar `#undo-btn` / `#redo-btn`.

### 2. Interactive Canvas Review Pins (`#pin-overlay`) & Timeline Pin Dots
- Clicking `#review-pin-mode-btn` or pressing `P` toggles Pin Drop Mode (`data-pin-mode="true"`, crosshair cursor, `Escape` cancels).
- Pointer events pass through `#pin-overlay` when Pin Drop Mode is off, while rendered numbered pin markers (`.fm-canvas-pin`) remain clickable at all times.
- Clicking in Pin Drop Mode converts screen coordinates to Stage world coordinates via `stage.camera.screenToWorld(...)`, hit-tests the top visible node under the cursor, and opens an anchored Obsidian Pin Composer popover (`#pin-composer-popover`) with category select, note textarea, `Save Pin`, and `Cancel` (`Ctrl+Enter` submits, `Escape` closes).
- Pins within `±15` frames of the playhead render on `#pin-overlay` (exact vs translucent nearby), and all pins render as clickable tick dots (`.fm-wf-review-pin`) inside `#waveform-marker-track` via `WaveformStripController`'s `onMarkersRendered` hook.
- SSE `collab-seek` events jump the playhead live and show a calm status toast (`status.agentSeek`).

### 3. Localization (`i18n.js`) & Command Palette (`studio.js`)
- Added full bilingual Vietnamese (NFC) & English keys for all Co-Op controls, sub-tabs, categories, statuses, diffs, preview banner, composer, history drawer, and MCP config dialog.
- Added Command Palette commands: `Drop Review Pin (P)`, `Open Proposals Queue`, `Open Review Pins`, `Open AI Thread`, `Copy MCP Config`, `Undo Server Collab Edit`, and `Redo Server Collab Edit`.

---

## Verification

- Syntax check (`node --check`) on `src/studio/ui/{collab-panel,studio,i18n,waveform}.js` and `src/studio/server.js`.
- Live Headless Chrome CDP integration suite `test/w10m3.collab-ui.test.js` registered in `.github/workflows/ci.yml` (`linux-integration`).
- Regression runs across `w10m2`, `w10m1`, `studio.server-ui`, `studio.v2`, `studio.v3`, `index.barrel`, and `w7m1.ci-hygiene`.

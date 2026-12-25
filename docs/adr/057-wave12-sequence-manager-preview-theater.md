# ADR-057: Wave 12 Milestone 3 — System 7 Sequence & Shot Manager + System 11 Preview & Playback Theater (`W12-M3`)

- **Status:** Accepted
- **Date:** 2026-12-25
- **Wave / Milestone:** Wave 12 — Milestone 3 (`W12-M3`)
- **Extends:** `ADR-055` (`W12-M1`), `ADR-056` (`W12-M2`)
- **Note on Milestone Order:** `ADR-055` drafted `W12-M3` as Object/Layer + Workspace Customization; the authoritative `W12-M3` contract assigns System 7 (**Sequence & Shot Manager**) and System 11 (**Preview & Playback Workspace**) to this milestone.
- **Target Files:** `src/studio/w12/{sequence-store,sequence-routes}.js`, `src/studio/ui/w12/{sequence-panel,preview-theater}.js`, `src/studio/ui/w12.css`, `src/studio/server.js`, `src/studio/ui/{index.html,studio.js,i18n.js,w12/project-home.js}`, `test/{w12m3.sequence-store,w12m3.sequence-preview-ui}.test.js`, `.github/workflows/ci.yml`

---

## 1. Context & Problem Statement

After `W12-M2` delivered Project Management and the Obsidian Editorial Ledger Home, creators still worked primarily on a single `scene.js` at a time with no multi-shot sequence assembly, no chapter/act organization, no continuity auditing across shots, no deterministic render-plan frame math for multi-shot playback, and no dedicated distraction-free cinema preview / A-B split-wipe comparison surface.

---

## 2. Decisions

### 2.1 System 7 — Sequence & Shot Manager (`src/studio/w12/sequence-store.js`)
- Persists `'fremion.sequence/v1'` at `projects/<slug>/sequence.json` with monotonic integer `seq`, strict `.normalize('NFC')`, prototype-safe `parseSafeJson()`, and strict allowlisted keys.
- **Chapters / Acts (`chapters[]`):** `id`, `title`, `color` (Obsidian allowlist: `#EAB308`, `#60A5FA`, `#F87171`, `#14B8A6`, `#A1A1AA`, `#F5F5F7`), `order`, `collapsed`, `notes`.
- **Shots (`shots[]`):** `id`, `title`, `sceneRelPath` (strict relative containment inside project dir, zero traversal/symlinks/hardlinks), `chapterId`, `order`, `durationFrames >= 1`, `inFrame >= 0`, `outFrame > inFrame`, positive finite `fps`, `transitionIn` (`cut|fade|dipToBlack|wipe`, `durationFrames >= 0`), `status` (`idea|draft|animating|review|approved|rendered`), `tags[]`, `notes`, `goal`, `thumbnailHint`, `templateUsed`.
- **Template Scaffolding with Rollback:** `addShot(..., { scaffoldTemplate, shotSlug })` writes a runnable scene inside `projects/<slug>/scenes/<shotSlug>.js` via `buildTemplateSceneSource()` with a dynamic workspace-relative `src/index.js` import. Any subsequent validation/write failure unlinks the newly scaffolded file cleanly.
- **Batch Updates (`applyBatchToShots`):** Multi-select updates for `status`, `transitionIn`, `chapterId`, `tagsAdd`, `tagsRemove`, and `applyTemplate`.
- **Continuity Auditor (`auditSequenceContinuity`):** Computes `{ ok, score, issues[] }` checking 9 issue types: `empty-sequence`, `missing-scene`, `invalid-frame-range`, `transition-exceeds-shot`, `transition-overlap-exceeds-prev`, `fps-mismatch`, `uncompiled-board-draft`, `orphan-scene`, and `broken-asset-ref`.
- **Render Plan (`computeSequenceRenderPlan` / `buildSequenceRenderPlan`):** Computes exact monotonic global offsets (`startFrame`, `endFrame`, `overlapFrames`, `totalFrames`, `totalDurationSec`, `fps`, `chapters[]`, `shots[]`) shared by System 11 preview playback and future `W12-M8` Render Manager concatenation.
- **Standalone Fallback:** `GET /api/sequence/active` returns the active project's sequence when the active scene lives under `projects/<slug>/`, or a synthesized read-only single-scene sequence when viewing a legacy standalone scene.

### 2.2 Route Authorization Matrix (`src/studio/w12/sequence-routes.js`)

| Route | Auth Guard | `agentToken` Allowed? | Notes |
|---|---|---|---|
| `GET /api/sequence/active` | `verifyCollabRead` | Yes | Active project sequence or read-only standalone fallback |
| `GET /api/projects/:id/sequence` | `verifyCollabRead` | Yes | Full sequence + unassigned scenes + renderPlan |
| `GET /api/projects/:id/sequence/continuity` | `verifyCollabRead` | Yes | 9-check continuity audit report |
| `GET /api/projects/:id/sequence/render-plan` | `verifyCollabRead` | Yes | Monotonic frame offset plan |
| `PUT /api/projects/:id/sequence` | `verifyCreatorMutation` | Yes | Validated full sequence replace |
| `POST /api/projects/:id/sequence/shots` | `verifyCreatorMutation` | Yes | Add shot / scaffold template scene |
| `PATCH /api/projects/:id/sequence/shots/:shotId` | `verifyCreatorMutation` | Yes | Update shot metadata/timing/transition |
| `POST /api/projects/:id/sequence/shots/:shotId/duplicate` | `verifyCreatorMutation` | Yes | Duplicate shot inline |
| `POST /api/projects/:id/sequence/shots/reorder` | `verifyCreatorMutation` | Yes | Reorder shots atomically |
| `POST /api/projects/:id/sequence/chapters` | `verifyCreatorMutation` | Yes | Add chapter/act |
| `PATCH /api/projects/:id/sequence/chapters/:chapterId` | `verifyCreatorMutation` | Yes | Update chapter / collapse |
| `POST /api/projects/:id/sequence/batch` | `verifyCreatorMutation` | Yes | Batch update selected shots |
| `POST /api/projects/:id/sequence/shots/:shotId/delete` | `verifyHumanMutation` | **No (`403`)** | Destructive removal requires human auth |
| `POST /api/projects/:id/sequence/chapters/:chapterId/delete` | `verifyHumanMutation` | **No (`403`)** | Unassigns shots to `null`, requires human auth |

Every mutating endpoint broadcasts live SSE `sequence-updated`.

### 2.3 System 11 — Preview & Playback Theater (`src/studio/ui/w12/preview-theater.js`)
- Registered via `StudioPanelRegistry` `'workspace-mode'` slot (`id: 'workspace-preview'`, `order: 30`), with `#mode-preview-btn` inside `#workspace-mode-toggle`.
- All 4 mode tabs (`Dự án`/`Home`, `Sân khấu`/`Stage`, `Bảng vẽ`/`Board`, `Xem`/`Preview`) stay strictly on one line across `1440×900`, `1280×720`, and `800×600` in both `VI` and `EN`, preserving `boardLabel === 'Board'` (`w11m2`).
- Mirrors `#fm-stage` (`drawImage`) and `#fm-math-layer` (`cloneNode(true)`) with zero duplicate rendering engines and zero unsafe DOM sinks.
- Supports Theater/Fullscreen (`F` + CSS fallback), Precision Transport (`Space`, `←/→ ±1f`, `Shift+←/→ ±10f`, `J`/`K`/`L`, `Home`/`End`, editable timecode/frame input), In/Out loop (`I`/`O`), Scope selector (`Scene` | `Shot` | `Sequence`), Quality (`0.5x` | `0.75x` | `1.0x`) + fidelity note, Aspect & Safe-Zone overlays (`16:9`, `9:16`, `1:1`, `4:5`, `Editorial`/`Title-Action`), A/V Sync bar (waveform mirror, LUFS/dBTP, peak, marker ticks), A/B Split-Wipe comparison (`Capture A`, draggable divider + accessible range input `0%–100%`, `Clear A`), and 1-click **Edit at this frame** handoff back to `Stage`.

### 2.4 Constraints Preserved
- `src/index.js`, `package.json`, and `package-lock.json` remain untouched (`1.11.0`).
- Zero new runtime dependencies, zero `Math.random(`, zero `Date.now(`, zero `Georgia`, zero external URLs, zero inline `style` strings, zero unsafe DOM sinks, 1:1 `vi`/`en` parity.

---

## 3. Verification
- Pure-Node unit & security test suite: `test/w12m3.sequence-store.test.js` (CI `unit-matrix`).
- Headless Chrome CDP integration & responsive screenshot suite: `test/w12m3.sequence-preview-ui.test.js` (CI `linux-integration`).
- Regression suites: `w12m2`, `w11m2`, `w7m1`, `index.barrel`, `studio.v2`, `studio.v3`, `w6m5`, plus Tier 4 E2E `S14`, `S19`, `S20`.

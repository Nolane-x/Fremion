# ADR-058: Wave 12 Milestone 4 — Object & Layer Workspace + Visual Composition & Layout Tools (`W12-M4`)

- **Status:** Accepted
- **Date:** 2026-12-25
- **Wave / Milestone:** Wave 12 — Milestone 4 (`W12-M4`, Systems 1 & 8)
- **Extends:** `ADR-055` (`W12-M1`), `ADR-056` (`W12-M2`), `ADR-057` (`W12-M3`)
- **Target Files:**
  - `src/studio/w12/sidecars/layout-guides-eval.js` (100% browser-safe pure ESM)
  - `src/studio/w12/workspace-sidecar-store.js`
  - `src/studio/w12/workspace-routes.js`
  - `src/studio/ui/w12/object-workspace.js`
  - `src/studio/ui/w12/composition-guides.js`
  - `src/studio/ui/w12.css`, `src/studio/ui/i18n.js`
  - Thin delegation hooks in `src/studio/server.js`, `src/studio/ui/studio.js`
  - `test/w12m4.workspace-layout-tools.test.js`, `test/w12m4.object-layout-ui.test.js`
  - `.github/workflows/ci.yml`

---

## 1. Context & Problem Statement

After `W12-M2` (Project Home & History) and `W12-M3` (Sequence Manager & Preview Theater), Studio creators still lacked:
1. **System 1 — Object & Layer Workspace:** synchronized multi-selection across Stage/Outliner/Inspector, Stage marquee drag selection, nested non-cyclic groups, named Selection Sets, Lock/Hide/Solo-Isolate/Focus/Z-order state, editability tier badges, batch multi-object edits preserving relative deltas, and an accessible keyboard-navigable context menu.
2. **System 8 — Visual Composition & Layout Tools:** toggleable Stage rulers (`px` | `%`) with drag-to-create guides, smart-guide snapping with equal-spacing readouts, align/distribute/exact-gap/auto-arrange solvers, safe zones & aspect crop masks, reusable layout grid presets, 9-point pivot/anchor matrix with proportional multi-node group transform, and Stage viewport zoom/pan controls.

At the same time, Wave 10/11 contracts must stay untouched:
- `validateLayoutSidecar` `allowedTop` (`version`, `nodes`, `waypoints`) remains strictly unchanged.
- `#left-outliner-list` (`role="tree"`, direct `role="none"` children, `role="presentation"` chevrons, `aria-level`/`aria-setsize`/`aria-posinset`, `ArrowDown`/`End`/`Home`, `.is-hidden-node` `opacity: 1`, 0 DOM mutations on identical frame scrub) stays intact.
- `#new-scene-modal [data-template-id]` and `.fm-toolbar` single-row height (`<= 56px` across `1440×900`, `1280×720`, `800×600` VI & EN) stay intact.
- `src/index.js`, `package.json`, and `package-lock.json` remain untouched (`1.11.0` until `W12-M9`).

---

## 2. Decisions

### 2.1 Additive `<stem>.workspace.json` (`fremion.workspace/v1`)
All System 1 & System 8 metadata persists additively beside the active scene file as `<stem>.workspace.json`:
- `schema`: `'fremion.workspace/v1'`
- `seq`: monotonic non-negative integer incremented on every committed mutation
- `groups[]`: `{ id, name, parentGroupId, memberNodeIds[], collapsed, locked, hidden, order }` (nested groups validated by iterative DFS cycle detector `hasGroupCycle()`)
- `nodeStates`: `{ [nodeId]: { locked?, hidden?, zOrder?, label?, pivot?: { x, y, preset } } }`
- `selectionSets[]`: `{ id, name, nodeIds[] }`
- `guides`: `{ unit: 'px' | '%', locked: boolean, items: [{ id, axis: 'x'|'y', pos }] }`
- `layoutGrid`: `{ preset, visible, snapToGrid, snapToGuides, snapToObjects, gridStep }`
- `safeZones`: `{ editorial, titleSafe, actionSafe, rulerReserve, aspectCrop }`

### 2.2 Pure Browser-Safe Geometry Evaluator (`src/studio/w12/sidecars/layout-guides-eval.js`)
Served via the existing `/src/` static handler with zero `node:*` imports. Exports deterministic solvers for:
- `computeAlignDeltas` (`left`, `centerH`, `right`, `top`, `middleV`, `bottom` × `canvas`, `selection`, `keyObject`)
- `computeDistributeDeltas` (equal span distribution or exact fixed-gap spacing along `h`/`v`)
- `computeGridArrangeDeltas` (`row`, `column`, `grid`)
- `computeGroupTransform` (proportional scale/move/rotate around 9-point pivot preset or custom coordinate)
- `computeSmartGuides` (center/edge/guide/safe snapping + equal-spacing pill detection)
- `computeSafeZoneRects` (`editorial` `120×80`, `titleSafe` `90%`, `actionSafe` `93%`, `rulerReserve` `y <= 948`, aspect crop `16:9`/`9:16`/`1:1`/`4:5`)
- `computeLayoutGridLines` (`none`, `thirds`, `golden`, `columns12`, `split50`, `split6040`, `mathStage`)
- `validateWorkspaceSidecar`, `mergeWorkspacePatch`, `hasGroupCycle`

### 2.3 Auth Matrix (`/api/workspace`)
| Method | Route | Auth Gate | Behavior |
|---|---|---|---|
| `GET` | `/api/workspace` | `verifyCollabRead` | Returns validated `<stem>.workspace.json` (or default `seq: 0`) |
| `PUT` | `/api/workspace` | `verifyCreatorMutation` | Full validated replace; supports `If-Match` / `expectedSeq` (`409` conflict); emits SSE `workspace-updated` |
| `PATCH` | `/api/workspace` | `verifyCreatorMutation` | Validated partial merge; supports `If-Match` / `expectedSeq` (`409` conflict); emits SSE `workspace-updated` |
| `DELETE` | `/api/workspace` | `verifyHumanMutation` | Destructive reset to default sidecar (`seq + 1`); supports `If-Match` (`409`); emits SSE `workspace-updated` |

### 2.4 Security & Containment
- `resolveWorkspaceSidecarPath()` reuses `board-store.js:canonicalizePath()` and `project-store.js:parseSafeJson()`.
- Rejects path traversal, null bytes, drive-relative paths, NTFS ADS, Windows reserved names, trailing dots/spaces, case-insensitive `.fremion/` and manifest collisions (`fremion.project.json`, `sequence.json`), any symlink (intermediate or final), and hardlinks (`nlink > 1`).
- Atomic temp-file write + `fsync` + rename serialized on `sharedStoreQueues`.
- Prototype pollution keys (`__proto__`, `constructor`, `prototype`) rejected across all nested validators.

### 2.5 Non-Destructive UI Integration
- `ObjectWorkspaceController` mounts `#w12-outliner-toolbar` cleanly **above** `#left-outliner-list` (leaving tree ARIA ownership and 0-mutation frame scrub untouched) and registers `#w12-batch-inspector-section` and `#w12-isolate-banner` in `StudioPanelRegistry`.
- `CompositionGuidesController` mounts `#w12-composition-overlay` SVG inside `#stage-scale-box`, toggleable rulers (`#w12-rulers-layer`, off by default) and `#w12-viewport-zoom-bar` inside `#stage-viewport`, and registers collapsible `#w12-layout-inspector-section` in `StudioPanelRegistry`.
- Zero inline `style` strings (`style: '...'` or `el.style.prop = ...`); dynamic geometry strictly uses CSS custom properties via `style.setProperty`.
- Full 1:1 `vi` / `en` parity in `src/studio/ui/i18n.js`, NFC normalized, zero `Georgia`, `>= 11px` font floor, `#8F8F98`+ secondary ink, and `prefers-reduced-motion: reduce`.

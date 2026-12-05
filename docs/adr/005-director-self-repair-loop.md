# ADR-005: Autonomous AI Director Self-Repair Loop

**Status:** Accepted  
**Wave:** Wave 2 (Autonomous Orchestration)  
**Target File(s):** `src/director/director-pipeline.js`  
**Dependencies:**
- Wave 1 Core & Pipeline: `src/core/palette.js` (`PALETTE`, `LAYOUT`), `src/core/prng.js` (`deriveSeed`), `src/core/composition.js` (`Composition`), `src/bridge/excalidraw-codec.js` (`excalidrawToSceneSpec`, `generateSceneModule`), `src/qa/visual-auditor.js` (`auditSceneGeometry`, `runVisualAudit`)
- Cross-Cutting: `src/index.js`, `test/director.director-pipeline.test.js`

---

## 1. Context & Problem Statement

In Wave 1 (`src/director/director-pipeline.js:851-897`), `runDirectorPipeline` executes a single pass (`validateDirectorBrief -> briefToExcalidraw -> excalidrawToSceneSpec -> generateSceneModule -> VisualAuditor`) and returns `{ brief, storyboard, blueprint, sceneSource, auditReport }` without attempting automated layout remediation when `VisualAuditor` detects errors. Wave 2 requires closing this autonomous feedback loop: when `VisualAuditor` flags `overlap`, `clipping`, `safe-margin`, `negative-space`, or `contrast` (or `accent-budget`) violations, `DirectorPipeline` must apply deterministic layout/camera repairs, regenerate scene source, and re-audit up to `maxIterations`, either achieving `passed === true` or escalating cleanly with a structured `escalationReport`.

---

## 2. Comparative Architectural Analysis (Remotion vs. Manim vs. Alan Becker vs. Fremion)

| Dimension | Remotion | Manim | Alan Becker Animation | **Fremion Self-Repair Loop Decision** |
|---|---|---|---|---|
| **Automated QA & Layout Repair** | No built-in geometry/RGBA audit or automated layout repair; human inspects Studio manually. | No automated overlap/margin/contrast audit; author tunes `.shift()` / `.scale()` manually. | Manual thumbnail & silhouette readability passes. | **ADOPT** automated 2-pass `VisualAuditor` closed-loop remediation driving deterministic `SceneBlueprint` & `camera` repairs (`G1`, `G3`, `G4`). |
| **Termination & Determinism** | N/A | N/A | N/A | **ADOPT** deterministic violation-priority repair table + `deriveSeed` blueprint fingerprint anti-stall guard + bounded `maxIterations` clean escalation. |

**Rationale:** Mutating the structured `SceneBlueprint` (and `blueprint.camera`) before re-emitting ESM via `generateSceneModule` makes every repair step inspectable, serializable into `repairHistory`, and 100% reproducible across both fast Node `auditMode: 'geometry'` runs and full Chrome CDP `runVisualAudit` runs.

---

## 3. Exact API & Option Contracts

### 3.1 Module Exports (`src/director/director-pipeline.js`)
Preserves all existing Wave 1 exports (`DirectorValidationError`, `DirectorPipeline`, `validateDirectorBrief`, `briefToExcalidraw`, `briefToSceneBlueprint`, `briefToSceneModule`, `generateDirectorScene`, `runDirectorPipeline`) and adds:
```js
export const DEFAULT_REPAIR_OPTIONS = Object.freeze({
  selfRepair: true,
  maxIterations: 4,
  minFontSize: 18,
  dimOpacity: 0.12,
  minNodeGap: 16,
  safeX: LAYOUT.safeX,       // 120
  safeY: LAYOUT.safeY,       // 80
  rulerHeight: LAYOUT.rulerHeight, // 132
  minCameraZoom: 0.35,
  maxCameraZoom: 1.0,
});

export function repairSceneBlueprint(blueprint, auditReport, opts = {}) { ... }
```

### 3.2 `runDirectorPipeline(briefOrJson, options = {})` & `DirectorPipeline` Options
| Option | Type | Default | Description |
|---|---|---|---|
| `selfRepair` | `boolean` | `true` (when `opts.audit !== false`) | Enable multi-turn repair loop on `auditReport.passed === false`. |
| `maxIterations` | `number` | `4` | Integer `>= 1` total audit-repair cycles (throws `RangeError` if `< 1` or non-finite). |
| `auditMode` | `'geometry' \| 'full'` | `'full'` (or `'geometry'` when `!isNodeRuntime()`) | Selects Node `auditSceneGeometry` vs Chrome CDP `runVisualAudit`. |
| `auditFn` | `async (ctx) => VisualAuditReport` | `null` | Optional deterministic audit injector for unit/synthetic-violation testing (`ctx = { blueprint, sceneSource, storyboard, brief, iteration, opts }`). |
| `minFontSize` | `number` | `18` | Lower bound (px) when clamping `fontSize` (`> 0`). |
| `dimOpacity` | `number` | `0.12` | Opacity assigned to dimmed off-beat/non-focal nodes (`<= 0.15` so `VisualAuditor` at `visual-auditor.js:599` excludes them from `negative-space` coverage!). |
| `minNodeGap` | `number` | `16` | Minimum vertical/horizontal separation (px) when resolving `overlap`. |
| `safeX`, `safeY`, `rulerHeight` | `number` | `120, 80, 132` | Safe-area bounds passed to both `VisualAuditor` and `repairSceneBlueprint`. |
| `onRepairIteration` | `(entry) => void` | `null` | Optional progress hook invoked after each iteration. |

### 3.3 Return Contract
```js
{
  brief,
  storyboard,
  blueprint,         // final (possibly repaired) SceneBlueprint
  sceneSource,       // final generated ESM scene source
  auditReport,       // final VisualAuditReport
  passed,            // Boolean(auditReport ? auditReport.passed : true)
  escalated,         // true iff !passed after maxIterations or anti-stall termination
  iterations,        // integer count of audit evaluations performed (>= 1 when audit !== false)
  repairHistory,     // Array<{ iteration, violationsBefore, adjustments, passedAfter, fingerprint }>
  escalationReport,  // null | { reason, iterationsRun, maxIterations, remainingViolations, recommendedActions }
}
```
`DirectorPipeline.prototype.run(briefOrJson, options)` forwards `this.defaultOptions` identically.

---

## 4. Deterministic Violation-to-Adjustment Precedence & Math

Let `safeMinX = -W/2 + safeX`, `safeMaxX = W/2 - safeX`, `safeMinY = -H/2 + safeY`, and `safeMaxY = H/2 - (hasTimelineRuler ? rulerHeight : safeY)` (in center-origin coordinates: `[-840, +840] x [-460, +408]` with ruler active).

At each iteration `iter = 0 .. maxIterations - 1`:
1. Generate `sceneSource = generateSceneModule(currentBlueprint, opts)` and evaluate `auditReport` via `auditFn` (if provided) or `VisualAuditor`.
2. If `auditReport.passed === true`: record final history entry and return `{ passed: true, escalated: false, escalationReport: null, ... }`.
3. If `iter === maxIterations - 1`: return `{ passed: false, escalated: true, escalationReport: { reason: 'max-iterations-exceeded', ... } }`.
4. Otherwise invoke `repairSceneBlueprint(currentBlueprint, auditReport, opts)` which clones `currentBlueprint` immutably and applies deterministic repairs across `violations.filter(v => v.severity === 'error')` (and `negative-space` warnings if needed to clear error thresholds) in strict precedence order:
   - **Priority 1 — `accent-budget`:** Keep only the first `2` unique chromatic hues from `brief.accentBudget` (or active frame hues). Reassign excess chromatic nodes' `color`/`strokeColor`/`stroke` to `PALETTE.ink` (`#F5F5F7`) or `PALETTE.inkMuted` (`#A1A1AA`).
   - **Priority 2 — `contrast`:** Set offending foreground `color` -> `PALETTE.inkPure` (`#FFFFFF`), `stroke`/`strokeColor` -> `PALETTE.ink` (`#F5F5F7`), raise active `targetOpacity` -> `1.0`, and darken high-luminance `fill` -> `PALETTE.bgElevated` (`#101014`) or `'transparent'`.
   - **Priority 3 — `clipping` & `safe-margin`:**
     - Extract offending screen bounds from real `VisualAuditor` violation fields—`v.details?.bounds` (`clipping`, `safe-margin`, `contrast` at `visual-auditor.js:655,682,1213`), `v.details?.boxA`/`v.details?.boxB` (`overlap` at `lines 732-733`), or `auditReport.geometryPerFrame?.[i]?.nodes` `.screenBounds` (`line 825`)—converted to center-origin, falling back to blueprint `(x, y, width, height)`.
     - If `width > safeW` or `height > safeH`: scale `fontSize` proportionally (`Math.max(minFontSize, Math.floor(fontSize * ratio))`) or scale `width`/`height` proportionally (`>= 0.5x`).
     - Clamp node center `(x, y)` into `[safeMinX + w/2, safeMaxX - w/2] x [safeMinY + h/2, safeMaxY - h/2]` when `w <= safeW` and `h <= safeH`; if `w > safeW` (`safeMinX + w/2 > safeMaxX - w/2`), center horizontally at `(safeMinX + safeMaxX) * 0.5` (and likewise center vertically at `(safeMinY + safeMaxY) * 0.5` when `h > safeH`) before invoking `camera.focusOn(...)`.
     - If `>= 2` nodes still exceed the safe box or a node hits `minFontSize` while still overflowing, populate `currentBlueprint.camera = { focusBounds: unionBounds, padding: Math.max(safeX, safeY, rulerHeight), minZoom: 0.35, maxZoom: 1.0 }` so `generateSceneModule` emits `ctx.camera.focusOn(...)`!
   - **Priority 4 — `overlap`:**
     - For `HighlightBox` / `CrossOut` / backdrop nodes (`isOverlayAnnotation`): set `meta.allowOverlap = true`.
     - Otherwise sort pair `(A, B)` deterministically by `(centerY, centerX, id)`: compute vertical shift $\Delta y = \frac{\text{overlapH} + \text{minNodeGap}}{2}$; move upper node `y -= dy` and lower node `y += dy` clamped to `[safeMinY, safeMaxY]`. If vertical clamp saturates, shift horizontally by $\Delta x = \frac{\text{overlapW} + \text{minNodeGap}}{2}$ or apply `0.86x` `fontSize` clamp (`>= minFontSize`).
   - **Priority 5 — `negative-space`:**
     - First dim non-focal / off-beat nodes (nodes not referenced by the violation's active focal beat, excluding `TimelineRuler`) to `opacity = dimOpacity` (`0.12 <= 0.15`) and tighten prior beats' `exitAt` so inactive nodes drop to `<= 0.15` before the next beat enters.
     - Note: `AI_DIRECTOR_GUIDE.md:175` cites `0.18` for human styling, whereas `VisualAuditor` (`src/qa/visual-auditor.js:599`) enforces `effectiveOpacity > 0.15` for foreground inclusion; therefore automated repair MUST use `dimOpacity <= 0.15` (`0.12`)!
     - If active focal nodes alone still exceed `40%` area (`negativeSpaceRatio < 0.60`), apply `0.88x` scale/font clamp (`>= minFontSize`) or zoom out `currentBlueprint.camera.zoom = Math.max(minCameraZoom, (currentBlueprint.camera?.zoom ?? 1) * 0.88)`.
5. **Anti-Stall Fingerprint Guard:** Compute deterministic structural fingerprint using `deriveSeed(1337, canonicalBlueprintJson)`. If `nextFingerprint === prevFingerprint` while `!auditReport.passed`, exit immediately with `escalated: true, reason: 'no-op-repair-stalled'` rather than wasting remaining iterations.

---

## 5. Edge Cases & Loud Error Conditions

- `RangeError`: `maxIterations < 1` or non-integer/non-finite; `minFontSize <= 0`; `dimOpacity < 0 || dimOpacity > 0.15` (prevents silent no-op `negative-space` repairs!).
- `TypeError`: non-function `auditFn` when provided; invalid `blueprint` passed to `repairSceneBlueprint`.
- **Clean Escalation:** When `maxIterations` exhausts or repair stalls (e.g., an unrepairable hard-coded custom node or persistent external `auditFn` failure), `runDirectorPipeline` MUST NOT throw an unhandled error or loop infinitely; it returns `{ passed: false, escalated: true, escalationReport: { reason, iterationsRun, maxIterations, remainingViolations, recommendedActions }, repairHistory }`.
- **Self-Repair Disabled (`selfRepair: false` or `audit: false`):** Preserves Wave 1 single-pass return shape augmented with `passed`, `escalated: false`, `iterations`, `repairHistory: []`, `escalationReport: null`.

---

## 6. `VisualAuditor`, `ExcalidrawCodec`, Serving & Barrel Compatibility Notes

- **Barrel (`src/index.js`):** Already re-exports `* from './director/director-pipeline.js'`; new exports `repairSceneBlueprint` and `DEFAULT_REPAIR_OPTIONS` expose automatically.
- **`ExcalidrawCodec` (`src/bridge/excalidraw-codec.js`):**
  - Update `generateSceneModule(blueprint, opts)` (`lines 1672-1944`) to read `blueprint.camera` (`{ focusBounds, padding, minZoom, maxZoom, x, y, zoom }`) and emit `ctx.camera.focusOn(focusBounds, ...)` or `ctx.camera.x/y/zoom` inside `setup(ctx)` so camera self-repairs actually execute in the regenerated ESM scene!
  - Propagate `node.meta.allowOverlap` and `node.opacity` / `node.dimOpacity` cleanly into generated node options.
- **`VisualAuditor` (`src/qa/visual-auditor.js`):** Zero threshold relaxation permitted—self-repair adapts the scene to pass the unmodified Pass 1 + Pass 2 `VisualAuditor` rules.

---

## 7. Verification Checklist (Constitutional Laws & R5 Entry Gates)

- [x] **Law 1 / G3 (Determinism & Seek-Invariance):** Deterministic rule precedence, sorted node IDs, `deriveSeed` fingerprint anti-stall guard; zero `Math.random()` or wall-clock retries.
- [x] **Law 2 (Zero Hollow Shells):** Real `SceneBlueprint` & `camera` mutations re-audited by `VisualAuditor`; loud `RangeError`/`TypeError` on invalid loop bounds; clean structured escalation.
- [x] **Law 3 / G4 (Obsidian Editorial & Visual QA):** Repairs all 6 `VisualAuditor` rule types (`overlap`, `clipping`, `safe-margin`, `contrast`, `negative-space`, `accent-budget`) while preserving `#060608`, `<= 2` accents, and `dimOpacity <= 0.15`.
- [x] **Law 4 / G5 (Vietnamese NFC, Zero `Georgia`, KaTeX):** Preserves `.normalize('NFC')` text and `MathExpr` `#fm-math-layer` tokens across blueprint clones.
- [x] **Law 5 / G5 (Motion-Coupled Audio):** Preserves all beat `sfx` cues and `Timeline` bindings across repair regenerations.
- [x] **Law 6 / G1, G2, G6 (Thin, Browser-Safe, Domain-Native):** Pure JS ESM, zero LLM API calls or external dependencies required for deterministic repair.

# ADR-031: Manim Reactivity, Animation Library & `MathExpr` / `TransformMatchingMath` v2 (`W8-M1`)

- **Status:** Accepted
- **Date:** 2026-12-14
- **Wave:** Wave 8 (Milestone 1)
- **Authors:** Fremion Core Team
- **Related:** `ADR-011`, `ADR-013`, `ADR-015`, `ADR-030`, [docs/ROADMAP.md](../ROADMAP.md)

---

## Context

Fremion's core deterministic architecture (`Stage`, `Timeline`, `Signal`/`Computed`, `VectorPath`, `MathExpr`, `TransformMatchingMath`, `Axes`) already supports integer-frame playback, dual-layer KaTeX rendering, and 60fps headless rendering. However, authoring Manim-style mathematical explainers (live tangent lines, dynamic Riemann sums, attention callouts, letter-by-letter writing, part-level LaTeX coloring, and shape-matching morphs) required boilerplate `timeline.action()` callbacks and manual DOM/child cleanup.

Wave 8 Milestone 1 (`W8-M1`) delivers first-class Manim ergonomics—reactive `ValueTracker`, deterministic `AlwaysRedraw`, frame-pure global-priority `Node` updaters, Manim rate functions, layout/path ergonomics, a full Manim animation library, and `MathExpr` / `TransformMatchingMath` v2—while strictly upholding all 6 Constitutional Laws (integer-frame determinism, zero silent fallbacks, Obsidian restraint, Vietnamese NFC + KaTeX `#fm-math-layer`, motion-coupled audio parity, and 100% browser-safe `src/index.js`).

---

## Decision

### 1. Manim Rate Functions (`src/core/easing.js`)
- Export `thereAndBack`, `thereAndBackWithPause`, `rushInto`, `rushFrom`, `runningStart`, `doubleSmooth`, `wiggleRate`, `lingering`, `notQuiteThere`, and factory `squishRateFunc(fn, alphaStart, alphaEnd)`.
- Register all 9 named functions in `EASINGS` with `_easeSpec` metadata; extend `describeEasing()` for `squish` and `notQuiteThere` wrappers; throw `RangeError`/`TypeError` on non-finite or out-of-range inputs.

### 2. Reactive `ValueTracker` (`src/core/signal.js`)
- Export `ValueTracker extends Signal` (`getValue()`, `setValue(v)`, `incrementValue(dv)`, `animateTo(timeline, targetValue, opts)` supporting `at`/`duration`/`ease`/`sfx`/`advance`/`from`) and convenience factory `valueTracker(initial, opts)`.
- Enforce strict finite-number validation (`RangeError` on `NaN`/`Infinity`) and full `captureInitialState()` / `resetToInitialState()` seek invariance.

### 3. Frame-Pure Global-Priority Updaters & Save/Restore State (`src/core/node.js`, `src/core/stage.js`, `src/core/timeline.js`, `src/primitives/space-warp.js`)
- Add `addUpdater(fn, { priority = 0, id = null })`, `removeUpdater(fnOrId)`, `clearUpdaters()`, `suspendUpdaters()`, `resumeUpdaters()`, `saveState()`, `getSavedState()`, and `restoreState()` on `Node` (throwing loudly if `restoreState()` is called without a saved state).
- Use stage-scoped `stage.allocateUpdaterOrder()` (zero module-global counters) so `Timeline._evaluateOpsAt(t)` collects all active `(node, updater)` pairs across `_rootNodes` and `_targets`, stably sorts globally by `(priority, regOrder, treeIdx, localOrder)`, and executes them **before** `onTimelineEvaluate()` so `AlwaysRedraw` observes updated values on the exact same frame.
- Fix `snapshotTimelineState` / `restoreTimelineState` in `src/primitives/space-warp.js` to explicitly save and restore `Signal._value` (including `ValueTracker`) and `AlwaysRedraw` rebuild snapshots, with re-entrancy protection in `TracedPath.sampleAt()`.

### 4. Deterministic `AlwaysRedraw` & Zero-Leak `#fm-math-layer` Pruning (`src/core/always-redraw.js`, `src/core/stage.js`, `src/primitives/axes.js`)
- Add `AlwaysRedraw extends Node` and `alwaysRedraw(builderFn, opts)`:
  - **Law 1 ID Determinism Safeguard:** Resets `_localChildSeq = 0` on every rebuild and recursively stamps auto-named children `${this.id}__c${i}` with `_explicitId = true` **before** attaching `_stage`, completely bypassing `stage.allocateId()` so chaos seeks (`0 -> 500 -> 120 -> 500`) yield bit-identical node IDs and geometry.
  - Supports optional `keyFn(t, frame, node)` memoization to skip redundant rebuilds.
  - Eagerly builds its initial child (`ensureBuilt()`) so `RenderGate` and `VisualAuditor` `walkSetupNodes()` detect nested `MathExpr` / font-using nodes before frame 0.
- Track Fremion-created `#fm-math-layer` DOM elements in `Stage._managedMathEls` (`WeakSet`) and prune detached/unvisited managed elements (unwrapping `_fmClipWrappers`) at the end of `Stage._syncMathLayer()`, yielding **0 DOM leaks** across 120+ frames of `AlwaysRedraw` returning `MathExpr` without ever modifying foreign DOM nodes.
- Add `{ attach: true }` (`attach: false` skips `this.add()`) to `Axes.plot`, `areaUnderCurve`, `tangentLine`, `riemannRects`, `plotParametric`, `plotImplicit`, and `PolarPlane.plotPolar`.

### 5. Manim Ergonomics (`src/core/layout.js`, `src/primitives/vector-path.js`, `src/core/choreography.js`)
- `layout.js`: `toEdge`, `toCorner`, `moveTo`, `shift`, `scaleAboutPoint`, `rotateAboutPoint`.
- `vector-path.js`: `getPointAt`, `getTangentAt`, `clone`, `become`, `applyFunction(fn, { subdivideSteps })`, `applyMatrix`.
- `choreography.js`: Dual-mode `animationGroup`, `laggedStart`, `laggedStartMap`, and `succession` supporting both imperative `Timeline` calls and yielded generator choreography effects (re-exported identically from `manim-animations.js` with zero barrel collisions).

### 6. Manim Animation Library (`src/primitives/manim-animations.js`)
- Attention FX primitives (`meta.allowOverlap: true`, `baseAlpha * ...` opacity respect): `CircumscribeRing`, `FlashBurst`, `FocusRing`, `BroadcastRipple`.
- Attention FX animations (with deterministic `FOLEY_PRESETS` binding): `indicate`, `circumscribe`, `wiggle`, `focusOn`, `flash`, `broadcast`, `applyWave`.
- Creation / Destruction: `create`, `uncreate`, `drawBorderThenFill`, `growFromCenter`, `growFromPoint`, `growFromEdge`, `growArrow`, `spinInFromNothing`, `spiralIn`, `shrinkToCenter`, `addTextLetterByLetter` (Vietnamese grapheme-safe via `Intl.Segmenter`), `showIncreasingSubsets`.
- Transforms & Homotopy: `replacementTransform`, `transformFromCopy`, `fadeTransform`, `transformMatchingShapes` (subpath topology matching), `swap`, `cyclicReplace`, `restore`, `homotopy`, `complexHomotopy`.

### 7. `MathExpr` v2, `TransformMatchingMath` v2 & QA Integration
- `MathExpr`: `substringsToIsolate` (right-to-left non-overlapping longest-first `\htmlData` wrapping preserving Vietnamese NFC `\text{...}`), snapshot-safe `partColors` / `setColorByTex(pattern, color)`, `partStyles` / `setPartStyle(pattern, style)`, and `revealMode: 'write'` (staggered per-leaf-span progressive sweep with subtle lead highlight).
- `TransformMatchingMath`: structural KaTeX element spatial cross-interpolation (`.frac-line`, `.sqrt-sign`, delimiters) via `matchStructuralElements()`, plus `indicatePart(timeline, mathExpr, selector, opts)` and `circumscribePart(timeline, mathExpr, selector, opts)`.
- `VisualAuditor` & `StageGizmo`: account for `MathExpr.partColors` / `partStyles` and new FX primitives in `collectNodeChromaticColors()`, add `'AlwaysRedraw'` to `CONTAINER_ONLY_TYPES` / `CONTAINER_SKIP_TYPES`, call `ensureBuilt()` inside `walkSetupNodes()`, and wire `always-redraw.js` + `manim-animations.js` into `buildSceneObjectWrapperSource()`.

### 8. R5 Scope Gate Checklist (`G1`–`G6`)
- **G1 (Core Contract Purity):** Zero breaking changes to existing Wave 1–7 signatures; `Axes` `{ attach: true }` defaults preserve 100% backwards compatibility.
- **G2 (Zero Heavy Dependencies):** Pure JS ESM (`70` browser-safe barrel modules in `src/index.js`, zero static `node:*`).
- **G3 (Strict Determinism):** Chaos-seek (`0 -> 500 -> 120 -> 500`) verified bit-identical for `AlwaysRedraw`, `ValueTracker`, updaters, `TracedPath`, and all Manim animations.
- **G4 (Visual QA Compliance):** `VisualAuditor` enforces `<= 2` chromatic accents including `MathExpr.partColors`/`partStyles`; transient overlays set `meta.allowOverlap: true`.
- **G5 (Audio & Bilingual NFC):** All animations bind `FOLEY_PRESETS`; `addTextLetterByLetter` and `MathExpr.substringsToIsolate` preserve NFC Vietnamese graphemes.
- **G6 (Opaque-Box Verification):** Dedicated unit + real Headless Chrome CDP integration suite `test/w8m1.reactivity-animations.test.js` wired into `.github/workflows/ci.yml` (`linux-integration`).

---

## Verification

- `node --check` on all new and modified `.js` files.
- `node --test test/w8m1.reactivity-animations.test.js test/w7m1.ci-hygiene.test.js test/index.barrel.test.js test/core.stage.test.js test/core.node.test.js test/primitives.axes.test.js test/primitives.math-expr.test.js test/primitives.vector-path.test.js`.

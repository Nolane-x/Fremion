# ADR-015: Cinema Polish, Declarative Layout & Dynamic Metadata (`W5-M1`)

**Status:** Accepted  
**Wave:** Wave 5 — Milestone 1 (`W5-M1`: Cinema Polish, Layout & Metadata)  
**Parent Research:** [`../WAVE5_DEEP_RESEARCH.md`](../WAVE5_DEEP_RESEARCH.md)  
**Target File(s):**
- Toolchain, audio & QA infrastructure:
  - `src/render/ffmpeg-muxer.js` (WinGet `Packages\Gyan.FFmpeg*\...\bin\` binary auto-discovery)
  - `src/audio/sample-bank.js` (lazy Node `discoverFfmpegBinary()` fallback when `ffmpeg` is absent from PATH)
  - `src/render/headless-renderer.js` (`isTimeDependent` in `isDynamicNode()`, `computeSceneCacheKey()` `'w5-m1'` + `src/` + `assets/` fingerprint, `resolveSceneMetadata()`, `dedupGrain` handling in `computeStaticStateKey()`)
  - `src/studio/server.js` (`resolveSceneMetadata()` integration)
  - `bin/fremion.js` (`resolveSceneMetadata()` integration across `render`, `audit`, `thumbnail`, `storyboard`)
  - `src/qa/visual-auditor.js` (`CONTAINER_ONLY_TYPES`, `TEXT_CONTRAST_TYPES`, `SAFE_MARGIN_ERROR_TYPES`, `DOM_MATH_TYPES`, `collectNodeChromaticColors`, `isTimeDependent` momentum hook, `resolveSceneMetadata()` in `runVisualAudit`, WinGet FFmpeg fallback in `extractMp4Frames`, `buildSceneObjectWrapperSource` imports)
- Core determinism, hierarchy, layout & metadata:
  - `src/core/node.js` (`isTimeDependent`, `getAnalyticalBounds()`, `Group.getLocalBounds()` child union, ancestor `getEffectiveFpsStep()`)
  - `src/core/stage.js` (24fps deterministic animated film grain `grainFps`, `stage.relayout()`, `ImpactFrameFX` DOM `#fm-math-layer` invert coordination)
  - `src/core/timeline.js` (`Timeline.bake()` action->tween baseline evaluation, `validateVoiceoverSchedule()`, `checkVoiceoverOverlaps()`)
  - `src/core/composition.js` (`resolveSceneMetadata()` async `calculateMetadata`, `Composition` post-`RenderGate` `stage.relayout()` hook)
  - `src/core/layout.js` (**New:** `nextTo`, `alignTo`, `arrange`, `arrangeInGrid`, `fitIntoSafeArea`, `fitText`, `Stack`, `FlexRow`, `FlexCol`)
- Cinema optics, math morph, code diff & new `W5-M1` primitives:
  - `src/primitives/cinema-optics.js` (`ZoomedLens` ancestor `getWorldMatrix()`, `ShutterMotionBlur` linear accumulation buffer `alpha_i = 1/(i+1)` + `fpsStepMode` + `Composition.evaluate`, `ImpactFrameFX` post-world overlay pass + `#fm-math-layer` invert coordination)
  - `src/primitives/transform-matching-math.js` (`autoInstrumentLatex()` tokenizer for untagged LaTeX, zero mid-flight matched-token opacity dip, multi-step `MathDerivation`)
  - `src/primitives/code-block.js` (phased diff replace transition `[0, 0.45]` -> `[0.45, 1.0]`, WCAG `>= 4.5:1` contrast floor on dimmed comments & unfocused lines)
  - `src/primitives/numeric-readout.js` (**New:** `DecimalNumber`, `Variable`, `Odometer`)
  - `src/primitives/space-warp.js` (**New:** `TracedPath`, `GridWarp`, `applyPointwiseFunction`)
  - `src/primitives/axes.js` (`plotParametric`, `plotImplicit`, `PolarPlane`, `LinearTransformGrid`)
- Director, barrel & showcase repair:
  - `src/director/spatial-world.js` (replace `useTransitionSeries` hollow shell with real zone/transition composition)
  - `src/index.js` & `test/index.barrel.test.js` (`46 -> 49` browser-safe modules)
  - `scenes/wave4-cinema-showcase/scene.js` & `director-brief.json` (repair VO beat overlap, `ZoomedLens`, `TransformMatchingMath`, `ImpactFrameFX`, `CodeBlock`, `ShutterMotionBlur` & re-verify rendered frames)

**Dependencies:**
- Wave 4 baseline commit `5298b30` (`ADR-010`–`ADR-014`)
- Bundled offline fonts & KaTeX (`assets/fonts/`, `assets/katex/`)
- `src/core/{prng,palette,easing,signal,camera,node,stage,timeline,choreography,composition}.js`

---

## 1. Context & Problem Statement

Hostile inspection and real-frame rendering of Fremion v2.0 (`5298b30`) documented in [`docs/WAVE5_DEEP_RESEARCH.md`](../WAVE5_DEEP_RESEARCH.md#L20-L53) established six flagship defects plus core engine, toolchain, and authoring gaps:

1. `ZoomedLens` ignores ancestor `getWorldMatrix()`, rendering an empty black box on nested `SpatialWorld` zones.
2. `scenes/wave4-cinema-showcase/` packs `5.5s–6.5s` of synthesized Vietnamese speech into `2.25s–2.4s` slots, pushing `waitUntil('2x')` to `10.962s` after Zone 1 fades out (`10.85s`), with zero `Timeline` overlap guard.
3. `ShutterMotionBlur` dims static regions by ~34% (`1 - (1 - 1/7)^7 = 0.660`), collapses `12fps` `fpsStep` targets to zero blur, and bypasses `Composition.evaluate()`.
4. `TransformMatchingMath` produces `matchedPairs = []` on untagged LaTeX strings and dips matched tokens to `0.75` opacity at `p = 0.5`.
5. `ImpactFrameFX` (`parallax: 0`) sorts underneath `parallax: 1` world content and fails to invert DOM `#fm-math-layer` equations.
6. `CodeBlock` Patience Diff collides deleted/inserted lines at the same `y` with `±18px` offset and drops comment contrast (`#52525B` on `#101014` = `2.46:1`; `1.20:1` at default `dimOpacity = 0.28`).
7. Toolchain/core omissions: WinGet FFmpeg discovery failure (`14/352` test failures), `isDynamicNode` missing `isTimeDependent`, stale `computeSceneCacheKey()` ignoring `src/` & `assets/`, static film grain, zero `Group.getLocalBounds()`, non-inherited `fpsStep`, `Timeline.bake()` ignoring preceding `action()` baselines, missing declarative layout (`layout.js`) & `calculateMetadata`, Node vs Chrome `MathExpr` bounds divergence, hollow `useTransitionSeries` shell in `spatial-world.js`, and missing `DecimalNumber` / `TracedPath` / `GridWarp` / `PolarPlane` / `LinearTransformGrid` primitives.

`W5-M1` resolves every one of these defects under strict backwards compatibility and R5 zero-bloat constraints.

---

## 2. Core Infrastructure, Toolchain & Metadata Contracts

### 2.1 WinGet FFmpeg Auto-Discovery (`src/render/ffmpeg-muxer.js`, `src/qa/visual-auditor.js`, `src/audio/sample-bank.js`)

In `discoverMediaBinary(name, envKey, explicitPath)` (`src/render/ffmpeg-muxer.js:18-76`), after checking `explicitPath`, `process.env[envKey]`, `PATH`, and `LOCALAPPDATA\Microsoft\WinGet\Links\${name}.exe`:
- On `process.platform === 'win32'`, when `LOCALAPPDATA` is non-empty, scan `path.join(localAppData, 'Microsoft', 'WinGet', 'Packages')` (bounded 2-level directory scan, deterministic lexicographical descending sort so newest `Gyan.FFmpeg*` / `FFmpeg*` package wins):
  - Match directories starting with `Gyan.FFmpeg` (case-insensitive), then any directory containing `ffmpeg` in its name.
  - Probe `<pkgDir>\**\bin\${name}.exe` (depth `<= 2` inside package dir, e.g. `Gyan.FFmpeg.Shared_*\ffmpeg-*-full_build-shared\bin\ffmpeg.exe`) via `assertExecutableFile()`.
- Also check `ProgramFiles\Gyan\FFmpeg\bin\${name}.exe` and `C:\ProgramData\chocolatey\lib\ffmpeg\tools\ffmpeg\bin\${name}.exe`.
- Failure when none exist remains loud (`throw new Error(...)`).
- **Sibling Discovery Parity (prevents `sample-bank.js` ENOENT & `audit --mp4` misses):**
  - `src/qa/visual-auditor.js:2790` (`extractMp4Frames`): fall back to the same WinGet/standard FFmpeg discovery (via dynamic `import('../render/ffmpeg-muxer.js')` inside Node runtime or matching WinGet scan in `resolveBinaryExecutable`) so `fremion audit --mp4` works identically without `PATH` shims.
  - `src/audio/sample-bank.js:162-165` (`decodeWithFfmpegNode`): when `options.ffmpegPath` is omitted and bare `'ffmpeg'` is not on `PATH`, lazily invoke `discoverFfmpegBinary()` via dynamic `import('../render/ffmpeg-muxer.js')` inside Node runtime (resolving the `5/14` audio test `ENOENT` failures while preserving 100% browser-safety of `src/index.js`).

### 2.2 Static Dedup `isTimeDependent` & Cache Fingerprinting (`src/render/headless-renderer.js`)

1. **`isDynamicNode(node)` (`headless-renderer.js:802-829`):**
   - Return `true` immediately if `node.isTimeDependent === true` (first-class canonical flag on `Node`, checked before constructor whitelists).
   - Also recognize `'DecimalNumber'`, `'Variable'`, `'Odometer'` (when bound to a `Signal`/`Computed`), `'TracedPath'`, `'GridWarp'`, `'MathDerivation'` (when `progress` or nested curves animate), and `'ZoomedLens'` (when source nodes animate).
2. **`computeStaticStateKey(frame)` (`headless-renderer.js:844-917`):**
   - Preserve Hyper-Render static-hold deduplication (`capturedFrames === 1` on true static scenes such as `test/render.hyper-render.test.js:183-189`) by keeping `grainBucket` excluded by default when `renderOpts.dedupGrain !== true`: during genuinely static holds, freezing grain avoids re-capturing 24 frames/sec of identical scene geometry, whereas any active motion/tween/dynamic node triggers full 24fps grain evaluation. When `renderOpts.dedupGrain === true` is explicitly passed, include `grainBucket: (ctx.stage.grainOpacity > 0 && ctx.stage.grainFps > 0) ? quantizeFrame(frame, targetFps, ctx.stage.grainFps, ctx.stage.grainPhase ?? 0) : 0` inside `stageState` so intra-bucket frames dedup while cross-bucket frames re-capture.
3. **`computeSceneCacheKey(sceneDef, params, props)` (`headless-renderer.js:1364-1424`):**
   - Bump `engineVersion: 'w5-m1'`.
   - Remove the `!isPathInside(path.join(repoRoot, 'src'), depResolved)` exclusion (`L1415`) so all reachable `src/**/*.js` modules imported by the scene (transitively through `src/index.js`) are hashed into the SHA-256 cache key.
   - Scan referenced local offline asset paths inside scene/module sources (e.g., `assets/**/*.{woff2,css,js,mjs,svg,png,jpg,jpeg,webp,geojson,json,wav,mp3}` or strings matching `assets/...`) and hash `(posixRelPath, size, mtimeMs, contentHash)` for each existing file inside `REPO_ROOT/assets` or `sceneDef.sceneDir`. Missing assets still fail loudly at render/load time.

### 2.3 `Node` Contracts (`src/core/node.js`)

1. **`isTimeDependent` (`boolean`, default `false`):**
   - Added on `Node` constructor (`this.isTimeDependent = Boolean(opts.isTimeDependent ?? false)`).
   - Preserved in `captureInitialState()` / `resetToInitialState()`.
2. **`getAnalyticalBounds()`:**
   - Default method on `Node`: returns `this.getLocalBounds()`.
   - Subclasses whose DOM bounds depend on asynchronous browser font layout (`TextNode`, `MathExpr`, `TransformMatchingMath`, `MathDerivation`) implement `getAnalyticalBounds()` returning deterministic metric estimates independent of DOM `getBoundingClientRect()`, enabling `stage.relayout()` and layout diagnostics to measure Node vs Chrome divergence explicitly.
3. **`Group.getLocalBounds()` (`src/core/node.js:432-436`):**
   - Override `Group.prototype.getLocalBounds()` to compute the exact axis-aligned union of all visible children (`child.visible !== false`) transformed by `child.getLocalMatrix()`:
     - For each child with finite non-zero bounds `(lb.width > 0 || lb.height > 0)` (or recursive non-empty `Group` child): transform the 4 corners `(lx, ly)`, `(lx+lw, ly)`, `(lx+lw, ly+lh)`, `(lx, ly+lh)` via `child.getLocalMatrix()` and accumulate `[minX, minY, maxX, maxY]`.
     - If no visible children have non-zero bounds, return `{ x: 0, y: 0, width: 0, height: 0 }`.
4. **Ancestor `getEffectiveFpsStep()` & `getEffectiveFpsPhase()` (`src/core/node.js`):**
   - Walk `curr = this` up `curr.parent`: the nearest ancestor (starting at `this`) with `curr.fpsStep != null` supplies `(fpsStep, fpsPhase)`.
   - `Node.render(ctx, t, stage)` (`L402-405`) uses `this.getEffectiveFpsStep()` and `this.getEffectiveFpsPhase()`. Thus setting `fpsStep: 12` on a `Group` quantizes all descendants cleanly.

### 2.4 Animated 24fps Film Grain & `stage.relayout()` (`src/core/stage.js`)

1. **24fps Deterministic Animated Film Grain:**
   - Add `this.grainFps = opts.grainFps ?? 24` (`0` or `null` restores static single-tile behavior for backwards-compatible tests if explicitly opted out; positive finite number enables quantized animated grain) and `this.grainPhase = opts.grainPhase ?? 0`.
   - Maintain a deterministic ring of `K = 8` pre-generated `grainSize x grainSize` tiles (`_ensureGrainTiles()`, with `_ensureGrainTile()` and `this._grainPixels` preserved as tile `0` aliases for backwards compatibility with `test/core.stage.test.js:99-103`) seeded via `deriveSeed(this.seed, 'stage_grain_' + slot)` from `bucket = quantizeFrame(frame, this.fps, this.grainFps, this.grainPhase)`.
   - Inside `_renderFilmGrain(ctx, W, H, t, frameOpt)` (passing `options.frame ?? Math.round((t ?? 0) * this.fps)` from `renderFrame`): compute `frame = Number.isInteger(frameOpt) ? frameOpt : Math.round((t ?? 0) * this.fps)`, select `bucket = this.grainFps > 0 ? quantizeFrame(frame, this.fps, this.grainFps, this.grainPhase) : 0`, pick tile `bucket % 8` with deterministic PRNG-derived sub-tile translation `(dx, dy)` inside `[0, grainSize)`, and stamp via `ctx.translate` / `pattern.setTransform` (purely `frame`/`t`-derived -> 100% seek-invariant `0 -> 500 -> 120 -> 500`!).
2. **`stage.relayout()`:**
   - Walks `stage.root` and `stage.hud` bottom-up (children before parents) or topological layout pass: invokes `node.relayout?.(stage)` on `Stack`, `FlexRow`, `FlexCol`, and declarative constraint records registered via `stage.registerLayoutPass(fn)` / `layout.js`.
   - Called automatically by `Composition.setup()` after `RenderGate.waitForReady()` settles fonts/DOM bounds, and callable manually anytime on `Stage`.
3. **`Stage` DOM `#fm-math-layer` Invert Coordination:**
   - Exposes `stage.setMathInvert(active, opts)` (or reads active `ImpactFrameFX` state during `renderFrame()`): applies `filter: invert(1)` (or crisp `#060608` dark ink on `#FFFFFF` flash frame) on `#fm-math-layer` exclusively on frames where an `ImpactFrameFX` is in its bright invert phase (`localIdx === 0`), and clears `layer.style.filter = ''` on all other frames.

### 2.5 `Timeline.bake()` Action->Tween Baselines & Voiceover Overlap Guard (`src/core/timeline.js`)

1. **Action->Tween Baseline Evaluation (`src/core/timeline.js:1252-1274`):**
   - Currently `bake()` iterates only `this.tweens`, missing any `timeline.action(...)` or `set()` callback that mutated `tw.target[k]` earlier on the timeline.
   - New algorithm in `bake()`:
     - Walk `this._ops` in chronological `(start, _order)` order (`tweens` and `actions` interleaved).
     - Track `virtualState` (`Map<target, Record<prop, val>>`) and `lastActionEndByTarget` (`Map<target, number>`).
     - When encountering an `action` whose `op.target` is known (or multi-target `op.meta?.targets`): if a subsequent `tween` starts at or after `op.end` on the same `target` and does NOT specify an explicit `tw.from[k]`, evaluate `op.fn(1, ...)` deterministically on the target after restoring prior virtual state (or replay `_evaluateOpsAt(tw.start - 1e-7)` for targets touched by preceding actions), capture the resulting property value as `tw._resolvedFrom[k]`, and immediately reset targets before proceeding.
     - Re-verify `_resetAllTargets()` at the end of `bake()` so initial state remains pristine.
2. **Voiceover Schedule Overlap Validation (`validateVoiceoverSchedule()` / `checkVoiceoverOverlaps()`):**
   - Add `checkVoiceoverOverlaps(opts = {})` and `validateVoiceoverSchedule(opts = {})` on `Timeline` (plus standalone exported helper `validateVoiceoverSchedule(voiceTracks, beats, opts)`):
     - Sorts `this.voiceTracks` by `time` (`start = track.time`, `end = track.time + track.durationSec`).
     - Detects two classes of defects:
       1. **Track-to-Track Collision:** `track[i].end - track[i+1].time > toleranceSec` (`default toleranceSec = 0.05`).
       2. **Beat-Slot Overflow:** when `track.beatId` maps to a registered `beat` in `this.beats` and `track.time + track.durationSec > beat.end + toleranceSec` (e.g., `wave4-cinema-showcase` `2.6×` overflow).
     - Returns `{ valid: boolean, overlaps: Array<{ type: 'track-overlap' | 'beat-overflow', beatId, nextBeatId?, start, end, limitEnd, overflowSec }> }`.
     - `validateVoiceoverSchedule({ strict: true })` throws `RangeError` with exact beat IDs and overflow seconds when `valid === false` (default `strict` configurable; `Composition` / `VisualAuditor` surfaces overlaps clearly).

### 2.6 Async `calculateMetadata` (`resolveSceneMetadata`) Across All 4 Loaders

**Contract (`src/core/composition.js`):**
```js
export async function resolveSceneMetadata(rawDef, opts = {})
```
- Accepts a raw scene module/object (`{ id, width, height, fps, durationInFrames, defaultProps, calculateMetadata, setup, evaluate }`) and `opts = { props, scenePath }`.
- **Execution:**
  1. Merge `mergedProps = { ...(rawDef.defaultProps ?? {}), ...(opts.props ?? {}) }`.
  2. If `typeof rawDef.calculateMetadata === 'function'`:
     - Invoke `const meta = await rawDef.calculateMetadata({ defaultProps: rawDef.defaultProps ?? {}, props: mergedProps, width: rawDef.width ?? LAYOUT.width, height: rawDef.height ?? LAYOUT.height, fps: rawDef.fps ?? LAYOUT.fps, durationInFrames: rawDef.durationInFrames })`.
     - Validate returned plain object (`meta != null && typeof meta === 'object'`).
     - Override `width`, `height`, `fps`, `durationInFrames`, and `props` (`{ ...mergedProps, ...(meta.props ?? {}) }`) when provided.
  3. Validate final `width` (even integer `> 0` or finite `> 0` per loader), `height > 0`, `fps > 0`, and `durationInFrames` (integer `>= 1`; if `rawDef.calculateMetadata` is absent, static `durationInFrames` remains required as before!).
  4. Return normalized `{ id, width, height, fps, durationInFrames, defaultProps, props, hasDynamicMetadata }`.
- **All 4 Loaders + `VisualAuditor` Wired Identically:**
  1. `src/core/composition.js`: `Composition.fromScene(sceneDef, opts)` / `Composition.setup()` uses `resolveSceneMetadata`.
  2. `src/render/headless-renderer.js` (`loadSceneDefinition` + `renderScene` / `renderFrames` / `captureThumbnail`): calls `await resolveSceneMetadata(rawDef, { props: options.props, scenePath: absPath })` BEFORE `computeSceneCacheKey()`, Chrome launch, or `AudioEventGraph` allocation!
  3. `src/studio/server.js` (`loadSceneModule`): calls `await resolveSceneMetadata(rawDef, { props, scenePath })` so Browser Studio automatically resizes frame scrubber & ruler duration.
  4. `bin/fremion.js` (`loadSceneFile`): calls `await resolveSceneMetadata(rawDef, { props, scenePath })` for `render`, `audit`, `thumbnail`, `storyboard`.
  5. `src/qa/visual-auditor.js` (`runVisualAudit`): resolves `calculateMetadata` on both file paths and inline scene objects before `selectSampledFrames()`.
- **Node vs Chrome `MathExpr` Bounds Divergence Mitigation:**
  - When `calculateMetadata` or `setup()` uses declarative layout (`layout.js`) around `MathExpr` nodes:
    - In Node (`typeof document === 'undefined'`), `MathExpr.getLocalBounds()` uses `_ensureNodeMetrics()` (`__renderToHTMLTree`), which may differ slightly from Chromium's post-font `getBoundingClientRect()`.
    - In Chromium (`setup()` -> `RenderGate.waitForReady()` -> `stage.relayout()`), `MathExpr.invalidateBounds()` fires on font load (`src/primitives/math-expr.js:1216`) and `stage.relayout()` re-runs declarative constraints (`nextTo`, `alignTo`, `Stack`) using real browser `getBoundingClientRect()` pixels **before frame 0 is ever captured**!
    - `VisualAuditor` and `layout.js` also expose `getAnalyticalBounds()` for deterministic pre-render layout sanity checks.

---

## 3. Cinema Optics, Math Morph & Code Diff Repairs

### 3.1 `src/primitives/cinema-optics.js`

#### 3.1.1 `ZoomedLens` Ancestor `getWorldMatrix()` Fix (`L755-777`)
**Root Cause:** `ZoomedLens.draw()` sets `ctx.scale(mag, mag); ctx.translate(-sourceX, -sourceY)` and calls `src.render(ctx, t, stage)`. Calling `src.render()` directly only applies `src`'s local matrix, omitting `src.parent.getWorldMatrix()`.

**Exact Contract:**
- Inside the clipped lens sub-render pass (`src/primitives/cinema-optics.js:763-775`):
  - Keep `ctx.scale(this.magnification, this.magnification); ctx.translate(-this.sourceX, -this.sourceY);` so the lens origin is anchored at world-space `(this.sourceX, this.sourceY)`.
  - For each `src` in `candidates`:
    - Resolve ancestor visibility & cumulative opacity along `src.parent` up to `stage.root` (`ancestorVisible`, `ancestorOpacity`). Skip `src` if `!ancestorVisible || ancestorOpacity <= 0.001`, and multiply `ctx.globalAlpha *= ancestorOpacity` when `ancestorOpacity < 1` so dimmed/hidden `SpatialWorld` zones behave consistently inside the lens.
    - If `src.parent && src.parent.id !== 'stage_root' && src.parent.id !== 'stage_hud'`:
      - Compute `const pm = src.parent.getWorldMatrix();`
      - Wrap `src.render(ctx, t, stage)` in `ctx.save(); ctx.transform(pm[0], pm[1], pm[2], pm[3], pm[4], pm[5]); src.render(ctx, t, stage); ctx.restore();`.
    - When `src` is a child of `stage.root`, `stage_root` has identity matrix `[1,0,0,1,0,0]`, so `src.render()` directly applies `src.x, src.y` in world space; when `src` is a deeply nested node (`zone2 -> z2CanvasLayer -> z2Axes`), `src.parent.getWorldMatrix()` supplies the exact cumulative matrix of `zone2 * z2CanvasLayer`, placing `z2Axes` at `(-240, -730)` matching `z2Axes.c2pWorld(1.2, 1.44)`.
    - If `src.getEffectiveParallax() !== 1` and `stage?.camera`, adjust from `src`'s parallax space into world space (`invertMatrix(worldCamMat) * srcCamMat`) so mixed-parallax `sourceNodes` align accurately inside the lens.
    - Backwards compatibility: if `src.parent` is `null` or `stage_root` with `opacity === 1`, `pm` is identity and all existing flat-root `ZoomedLens` tests remain 100% bit-identical.

#### 3.1.2 `ShutterMotionBlur` Linear Accumulation, `fpsStepMode` & `Composition.evaluate` (`L272-613`)
1. **Linear Accumulation Buffer (`alpha_i = 1 / (i + 1)`):**
   - Allocate two scratch canvases (`_subCanvas` for single-sample render at full `1.0` opacity, and `_accumCanvas` for progressive linear averaging) whenever `canCompositeFullStage` is true.
   - For each sample index $i \in \{0, \dots, N-1\}$:
     - Clear `_subCanvas`, render targets at `ti` into `_subCanvas` at full `1.0` opacity.
     - On `_accumCanvas`: set `accumCtx.globalCompositeOperation = 'source-over'` and `accumCtx.globalAlpha = 1 / (i + 1)` and draw `_subCanvas` (`accumCtx.drawImage(_subCanvas, 0, 0)`).
     - Mathematical proof (premultiplied Canvas2D `source-over`):
       $$\alpha_i = \frac{1}{i + 1} \implies C_{\text{accum}}^{(i)} = \left(1 - \frac{1}{i+1}\right) C_{\text{accum}}^{(i-1)} + \frac{1}{i+1} C_i = \frac{1}{i+1}\sum_{k=0}^{i} C_k$$
       After $N$ samples, $C_{\text{accum}}^{(N-1)} = \frac{1}{N}\sum_{k=0}^{N-1} C_k$ and $A_{\text{accum}}^{(N-1)} = \frac{1}{N}\sum_{k=0}^{N-1} A_k$, yielding **0% brightness loss** on static pixels (`1.000` instead of `0.660`!).
     - Composite `_accumCanvas` onto destination `ctx` once with `ctx.globalAlpha *= outerOpacity`.
     - **Existing Unit Test Update:** `test/primitives.cinema-optics.test.js:382-387` previously asserted `mainRec` received 5 direct `drawImage` calls at `alpha = 0.2` (testing the legacy `1/N` dim bug). Update that test to assert `mainRec` receives `1` `setTransform` + `1` `drawImage` at `outerOpacity` (`1.0`), while the `_accumCanvas` scratch context receives `5` `drawImage` calls with progressive weights `1, 1/2, 1/3, 1/4, 1/5`.
   - When `canCompositeFullStage` is `false` (Node mock contexts without `drawImage`), apply `alpha_i = 1 / (i + 1)` progressively or retain normalized fallback so mock tests observe exact call structure without dim accumulation bugs.
2. **`fpsStepMode` (`'quantized' | 'pre-quantize' | 'substep-velocity'`, default `'substep-velocity'`):**
   - When a target has `fpsStep > 0` (`12fps`), pure quantized evaluation freezes all 7 subsamples inside `1/60s` to the identical `12fps` bucket.
   - `'substep-velocity'` (default): temporarily suspends `fpsStep` on target(s) ONLY while probing unquantized `timeline.evaluateTime(t ± dt)` to compute instantaneous velocity `v = (p(t + dt) - p(t - dt)) / (2 * dt)` (avoiding zero-velocity plateaus inside a `12fps` bucket), restores `fpsStep` immediately, and renders the crisp quantized `12fps` pose smeared across `(this.shutterAngle / 360) / fps * v` offsets—preserving `12fps` stepped cadence while visibly smearing rapid jumps!
   - `'pre-quantize'`: temporarily suspends target `fpsStep` during full subsample evaluation, restoring `fpsStep` in `finally`.
   - `'quantized'`: preserves legacy quantized behavior.
3. **`Composition.evaluate()` Propagation:**
   - Optional `opts.composition` (or `stage?._composition` / `opts.evaluate`): during accumulation subsampling at `ti`, if a custom `evaluate` callback or `Composition` exists, invoke `evaluateSubsample(ti)` in addition to `timeline.evaluateTime(ti)`, restoring base `frame` cleanly in `finally`.

#### 3.1.3 `ImpactFrameFX` Overlay Pass & `#fm-math-layer` Invert (`L93-229` & `stage.js`)
- `ImpactFrameFX` adds `overlay: opts.overlay ?? true` and `invertWorld: opts.invertWorld ?? true` (alongside `parallax: opts.parallax ?? 0`).
- In `Stage.renderFrame()` (`src/core/stage.js:367-409`):
  - World nodes (`root.children` where `!node.overlay`) render first, followed by HUD nodes (`hud.children` where `!node.overlay`).
  - Nodes with `overlay === true` render in a dedicated **post-world, pre-grain screen overlay pass** (above `parallax: 1` world nodes, below `TimelineRuler` when `insetMargin >= 6` / `zIndex < ruler.zIndex`).
- **World-Preserving Contrast Inversion inside `ImpactFrameFX.draw()`:**
  - Painting an opaque `source-over` `#FFFFFF` / `#060608` `fillRect` post-world would erase all Canvas2D world nodes. Therefore:
    - On `localIdx === 0` (bright invert flash): when `this.invertWorld && this.blendMode === 'source-over'`, draw `ctx.fillStyle = bgFill` (`this.invertFlashColor`, `#FFFFFF`) with `ctx.globalCompositeOperation = 'difference'` across `[rx, ry, rw, rh]` (inverting `#060608` -> `#F9F9F7` and `#FFFFFF` Canvas2D world text/strokes -> `#000000` without hiding them!), then restore `source-over` to draw `rayFill` (`this.darkFlashColor`) radial speed-lines cleanly on top.
    - On `localIdx >= 1` (dark recovery flash): draw `bgFill` (`this.darkFlashColor`) with `ctx.globalCompositeOperation = 'destination-over'` (behind already-rendered Canvas2D world nodes) and draw `rayFill` (`this.invertFlashColor`) radial speed-lines with `source-over` above world nodes—preserving `test/primitives.cinema-optics.test.js:308-324` (`bg0[5] === PALETTE.inkPure`, `bg1[5] === PALETTE.bg`, `rays1.length === 8`) while keeping world text legible on every frame.
  - Simultaneously, during `isActiveAtTime(t, stage)` on the bright invert frame (`localIdx === 0`), `Stage._syncMathLayer(t)` sets `filter: invert(1)` on `#fm-math-layer` so KaTeX DOM equations invert synchronously with the Canvas2D flash and revert cleanly (`''`) on all other frames!

### 3.2 `src/primitives/transform-matching-math.js`

1. **`autoInstrumentLatex(latex, exprId)` Tokenizer:**
   - When `source` or `target` contains zero explicit `\htmlId`, `\htmlData`, or `{{...}}` groups (i.e. `expr.getPartIds().length === 0`), automatically instrument leaf LaTeX tokens before KaTeX rendering using a deterministic lexer that respects LaTeX commands (`\frac`, `\sqrt`, `\lim`, `\vec`, `\nabla`, `\times`, `\mathcal`, `\text`, Greek letters, operators `+ - = \to \longrightarrow \leftrightarrow`, delimiters `( ) [ ]`, subscripts/superscripts `^ _`, digits, and single-letter variables) while keeping structural commands intact (wrapping leaf atomic tokens in `\htmlData{part=auto_<idx>}{...}`).
   - Controlled by `opts.autoTokenize ?? true` (set `false` to opt out for legacy explicit-only behavior).
   - Guarantees `matchMathTokens()` finds real `matchedPairs` on plain LaTeX strings like `'\\frac{(x+h)^2 - x^2}{h}' -> '\\frac{2xh + h^2}{h} = 2x + h'`.
2. **Eliminate `0.75` Mid-Flight Opacity Dip (`_syncDomTransform`, `L736-788`):**
   - During `0 < p < 1`: keep `_sourceHost.style.opacity = '1'` and `_targetHost.style.opacity = '1'`.
   - Apply opacity **per token**:
     - `exitItems`: `srcEl.style.opacity = String(normZero(1 - p))`.
     - `enterItems`: `dstEl.style.opacity = String(normZero(p))`.
     - `matchedPairs`:
       - When normalized token text matches (`srcText === dstText`): show `srcEl.style.opacity = p < 0.5 ? '1' : '0'` and `dstEl.style.opacity = p < 0.5 ? '0' : '1'` while continuously interpolating `translate` & `scale` along `evalPathArcPoint`. **Result:** combined opacity of every matched symbol is **strictly `1.000`** across the entire flight `[0, 1]` with zero double-draw thickening and zero `0.75` dip!
       - When `transformMismatches: true` and `srcText !== dstText`: crossfade with boosted trigonometric curves `srcOpacity = clamp(Math.cos(p * Math.PI * 0.5) * 1.15, 0, 1)` and `dstOpacity = clamp(Math.sin(p * Math.PI * 0.5) * 1.15, 0, 1)` (`>= 0.967` combined peak opacity instead of `0.75`).
   - Also clear per-element `opacity` inside `clearSpanInlineOverrides()` (`L432-440`) and `snapshotSpanStyles()` (`L412-420`) so seek invariance remains exact.
3. **Multi-Step `MathDerivation` Class:**
   - Export `class MathDerivation extends Node`:
     - Accepts `steps: Array<string | { latex, keyMap?, pathArc?, pauseSec?, morphDurationSec?, label? }>`, `stepIndex` / `progress`, `fontSize`, `color`, `displayMode`, `autoTokenize`.
     - Automatically builds a chain of `TransformMatchingMath` transitions (`step[k] -> step[k+1]`) sharing unified `#fm-math-layer` DOM containment and deterministic `schedule(timeline, opts)` (`at`, `stepDuration`, `holdDuration`, `ease`, `sfx`).
     - Supports `getStepCount()`, `getStepProgress()`, `getLocalBounds()`, `getAnalyticalBounds()`, and full seek-invariance.

### 3.3 `src/primitives/code-block.js`

1. **Phased Diff Replace Transition (`[0, 0.45]` -> `[0.45, 1.0]`):**
   - Replace overlapping simultaneous `delete` + `insert` draws (`L1279-1311`) with clean two-phase transitions when `diffMode: 'phased'` (default; `'simultaneous'` opt-in for backwards compatibility):
     - **Phase 1 (`p in [0, 0.45]`, normalized `u1 = clamp(p / 0.45, 0, 1)`):** `delete` lines slide subtly left (`dx = -lerp(0, 18, ease(u1))`) and fade out (`alpha = 1 - u1`); `equal` lines remain at `oldIndex * lh`.
     - **Phase 2 (`p in [0.45, 1.0]`, normalized `u2 = clamp((p - 0.45) / 0.55, 0, 1)`):** `equal` lines glide smoothly from `oldIndex * lh` to `newIndex * lh` (`y = topY + lerp(oldIndex * lh, newIndex * lh, u2)`), while `insert` lines slide in cleanly from `dx = lerp(18, 0, u2)` and fade in (`alpha = u2`) at `newIndex * lh`.
   - **Result:** Deleted and inserted lines NEVER collide on the same `y` coordinate at any frame `p in [0, 1]`.
   - **Existing Unit Test Update:** `test/primitives.math-code-diff.test.js:570-572` previously asserted both `accentCoral` and `accentTeal` simultaneously at `p = 0.5`. Update that test to verify `diffMode: 'phased'` (`accentCoral` at `p = 0.25`, `accentTeal` at `p = 0.75`, zero overlap at `p = 0.5`) and verify `diffMode: 'simultaneous'` preserves legacy `p = 0.5` dual-bar behavior.
2. **WCAG `>= 4.5:1` Contrast Floor on Comments & Dimmed Lines:**
   - Update `CODE_THEMES.obsidianEditorial` and `CODE_THEMES.obsidianAmber` `comment` and `lineNumberColor` from `PALETTE.inkDim` (`#52525B`, `2.46:1` on `#101014`, `1.20:1` at default `dimOpacity = 0.28`) to `PALETTE.inkMuted` (`#A1A1AA`, `7.41:1` on `#101014`).
   - In `_drawLine()`, when `isFocused === false` and `dimOpacity > 0` (with `enforceContrast !== false`), clamp `effectiveAlpha` against `theme.bgColor` to `minAlphaForContrast(fgHex, bgHex, 4.5)` (e.g., for `#A1A1AA` on `#101014`, `0.75` yields `4.62:1`; for `#F5F5F7` on `#101014`, `0.55` yields `5.79:1`, while staying strictly `< 1.0` so unfocused lines remain visibly dimmer than focused lines per `test/primitives.math-code-diff.test.js:522`). Passing `dimOpacity === 0` (hidden) or `enforceContrast: false` opts out cleanly.

---

## 4. Declarative Layout & New `W5-M1` Primitives

### 4.1 `src/core/layout.js` (Pure-JS Declarative Layout Engine)

Exports:
- **Spatial Combinators (Manim-style, operating via `getLocalBounds()` / `getWorldBounds()` / `getAnalyticalBounds()`):**
  - `nextTo(node, target, direction = 'right', { buff = 24, align = 'center' } = {})` (`direction` in `'left' | 'right' | 'up' | 'down'`; mutates `node.x, node.y` deterministically relative to `target` in shared parent/world space; throws `RangeError` on invalid direction).
  - `alignTo(node, target, edge = 'left')` (`edge` in `'left' | 'right' | 'top' | 'bottom' | 'centerX' | 'centerY'`).
  - `arrange(nodes, { direction = 'right', buff = 24, align = 'center', center = true } = {})`.
  - `arrangeInGrid(nodes, { cols = 2, rows = null, buffX = 28, buffY = 24, alignX = 'center', alignY = 'center', center = true } = {})`.
  - `fitIntoSafeArea(node, { width = LAYOUT.width, height = LAYOUT.height, safeX = LAYOUT.safeX, safeY = LAYOUT.safeY, rulerHeight = LAYOUT.rulerHeight, hasTimelineRuler = true, padding = 0 } = {})` — computes uniform scale & center clamp so `node` fits strictly inside `[safeX, W - safeX] x [safeY, maxBottom]`.
  - `fitText(textNode, { maxWidth, maxHeight = Infinity, minFontSize = 14, maxFontSize = null } = {})` — deterministic binary search (`12` iterations) adjusting `textNode.fontSize` so `textNode.getLocalBounds()` fits inside `(maxWidth, maxHeight)` without overflowing.
- **Flexbox-Style Layout Containers (Motion Canvas-inspired, extending `Group`):**
  - `class Stack extends Group`: `{ direction = 'column' | 'row', gap = 24, padding = 0, align = 'center' | 'start' | 'end' | 'stretch', justify = 'center' | 'start' | 'end' | 'space-between', width = null, height = null }`.
  - `class FlexRow extends Stack` (default `direction: 'row'`).
  - `class FlexCol extends Stack` (default `direction: 'column'`).
  - Implements `relayout(stage)` (recomputes child `(x, y)` from child `getLocalBounds()` and updates cached bounds) and `getLocalBounds()` (returns padded layout bounds). Registered automatically with `stage.relayout()` so post-font `MathExpr` reflow re-packs stacks cleanly before capture!

### 4.2 `src/primitives/numeric-readout.js`

Exports: `DecimalNumber`, `Variable`, `Odometer` (all extending `Node`, 100% Canvas2D + `TYPOGRAPHY.mono` / `TYPOGRAPHY.sans`, `.normalize('NFC')`, tabular numerals `font-variant-numeric: tabular-nums` / fixed advance widths):
- **`DecimalNumber`:** `{ value = 0, decimals = 2, prefix = '', suffix = '', unit = '', fontSize = 36, fontFamily = 'mono', color = PALETTE.inkPure, prefixColor, unitColor, showSign = false, grouping = false, formatFn = null }`.
  - Reads reactive `Signal`/`Computed` if `value` is a signal (`typeof value.get === 'function'`), evaluating cleanly from integer `frame`!
  - Fixed-width digit advance table (`_digitAdvance`) prevents horizontal jitter as digits count.
- **`Variable`:** `{ name = 'x', value = 0, decimals = 2, separator = ' = ', labelColor = PALETTE.inkMuted, valueColor = PALETTE.accentAmber, ... }`.
  - Renders `<name><separator><DecimalNumber>` with live `value` or reactive `Signal`.
- **`Odometer`:** `{ value = 0, integerDigits = 4, decimals = 0, fontSize = 44, color = PALETTE.inkPure, slotHeight = null, clipDigits = true }`.
  - Computes continuous fractional digit wheel offsets (`Math.floor(v / 10^k)` + fractional interpolation of rolling digits) deterministically from `this.value` (no `dt` velocity state!).

### 4.3 `src/primitives/space-warp.js`

Exports: `TracedPath`, `GridWarp`, `applyPointwiseFunction`:
- **`TracedPath` (`extends Node`):**
  - Deterministically samples a trajectory `samplePointFn(t)` (or bound `targetNode` position history evaluated via `timeline` or `sampleCount` steps over `[startTime, t]`) into a smoothed polyline with optional tapered width and fading tail (`tailDuration` or `fadeTail: boolean`), `stroke`, `strokeWidth`, `maxPoints` (`>= 2`).
  - Marked `isTimeDependent: true` by default so static-frame dedup never freezes a growing trace.
  - Seek-invariant: sampling `[startTime, t]` at fixed step `dt = 1 / sampleFps` (`sampleFps = 60`) produces identical paths whether rendered forward `0 -> 300` or jumped `0 -> 300 -> 60 -> 300`.
- **`applyPointwiseFunction(points, fn, alpha = 1)`:**
  - Pure helper warping 2D points `(x, y)` smoothly toward `fn(x, y, alpha)` (`lerp(p, fn(p), alpha)`), validating finite outputs (non-finite / singular points break subpaths cleanly instead of emitting `NaN`).
- **`GridWarp` (`extends Node`):**
  - Renders a subdivided 2D coordinate grid (`xRange`, `yRange`, `cols`, `rows`, `subdivisions = 16`, `gridColor = PALETTE.inkFaint`, `accentColor = PALETTE.accentSlate`) deformed smoothly via `warpFn(x, y, progress)` (`progress in [0, 1]`), with exact `getLocalBounds()` across all warped vertices.

### 4.4 `src/primitives/axes.js` Additions

Extend `src/primitives/axes.js` cleanly without breaking any existing `Axes` or `NumberPlane` signatures:
- **`Axes.prototype.plotParametric(fn, opts)`:** Samples $t \in [tMin, tMax]$ (`(t) => [x, y]` or `{ x, y }`), applies asymptote/jump guards (`maxStepJump`), and returns a `VectorPath` parented/compatible with `Axes`.
- **`Axes.prototype.plotImplicit(fn, opts)`:** Pure-JS **Marching Squares** contour extractor on a deterministic `(cols, rows)` grid (`default 72x48`) solving $f(x, y) = 0$ with linear edge interpolation, returning a `VectorPath` with clean disconnected contours.
- **`class PolarPlane extends Node`:** Concentric radial rings (`rMax`, `rStep`), angular spokes (`angleStepDeg`, labels in radians/degrees), `polarToPixel(r, theta)`, `plotPolar(rFn, opts)`.
- **`class LinearTransformGrid extends Node`:** Renders background unit grid + transformed basis grid under $2 \times 2$ matrix `matrix = [a, b, c, d]` interpolated cleanly via `progress in [0, 1]` from identity `I` to `M`, plus optional $\hat{\imath}$ (`basisIColor`, default `PALETTE.accentAmber`) and $\hat{\jmath}$ (`basisJColor`, default `PALETTE.accentSlate`) basis vectors.

### 4.5 `src/director/spatial-world.js` (`useTransitionSeries` Fix)

Replace the hollow `trOverlay_${zone.id}` empty `Group` shell (`src/director/spatial-world.js:1946-1968`) with real `TransitionSeries` wiring when `useTransitionSeries === true`:
- Attach each zone's actual content `Group` (`zoneGroupVars[i]`)—or dedicated non-empty transition frame card + `CameraJourney` handoff—directly into `transitionSeries.add({ durationInFrames, node: zoneGroup, transition: { type, durationInFrames: transitionFrames } })` with `opacity`/`clip`/`slide` managed by `TransitionSeries`, rather than creating invisible empty backdrop groups.

---

## 5. `VisualAuditor` Registry, Barrel (`49` Modules) & Showcase Repair

### 5.1 `src/qa/visual-auditor.js` Additions

| Registry / Hook | Additions in `W5-M1` |
|---|---|
| `CONTAINER_ONLY_TYPES` | Add `'Stack'`, `'FlexRow'`, `'FlexCol'` |
| `TEXT_CONTRAST_TYPES` | Add `'MathDerivation'`, `'DecimalNumber'`, `'Variable'`, `'Odometer'` |
| `SAFE_MARGIN_ERROR_TYPES` | Add `'MathDerivation'`, `'DecimalNumber'`, `'Variable'`, `'Odometer'`, `'PolarPlane'`, `'LinearTransformGrid'` |
| `DOM_MATH_TYPES` | Add `'MathDerivation'` |
| `collectNodeChromaticColors(node)` | Register `'MathDerivation'`, `'DecimalNumber'`, `'Variable'`, `'Odometer'`, `'TracedPath'`, `'GridWarp'`, `'PolarPlane'`, `'LinearTransformGrid'` |
| `auditVisualMomentum` | Treat `node.isTimeDependent === true` as continuous momentum (`CONTINUOUS_MOMENTUM_TYPES` parity) |
| `runVisualAudit` & `buildSceneObjectWrapperSource` | Resolve `calculateMetadata` via `resolveSceneMetadata()`; import `layout.js`, `numeric-readout.js`, and `space-warp.js` inside `buildSceneObjectWrapperSource()` |

### 5.2 Barrel & Count (`src/index.js` & `test/index.barrel.test.js`)

- Export `* from './core/layout.js'`, `* from './primitives/numeric-readout.js'`, and `* from './primitives/space-warp.js'` in `src/index.js`.
- Update `test/index.barrel.test.js` module count from `46` to **`49`** (`46 + 3` new browser-safe modules), asserting zero static `node:*`, `src/render/*`, `src/studio/*`, `Math.random()`, or `Georgia`.

### 5.3 `scenes/wave4-cinema-showcase/` Repair & Visual Verification

1. **Voiceover Alignment:** Shorten or pace `VOICE_BEATS` Vietnamese text / slot durations so `timeline.validateVoiceoverSchedule()` reports **0 beat overflows** and **0 track overlaps** (`waitUntil('2x')` fires cleanly inside Zone 1 dwell before `10.85s`).
2. **Optics & Math Repairs:**
   - Zone 1 `z1Tmath` & Zone 5 `z5Tmath`: auto-tokenized by `TransformMatchingMath` (`matchedPairs.length >= 6`, zero `0.75` mid-flight dip); `z1Impact` renders above world text and inverts `#fm-math-layer` on frame `localIdx === 0`.
   - Zone 2 `z2Lens`: renders magnified secant/tangent & `Axes` grid cleanly via ancestor `getWorldMatrix()`.
   - Zone 4 `z4Code` & `z4RigBlur`: `CodeBlock` uses phased diff (`[0, 0.45]` -> `[0.45, 1.0]`) and WCAG `>= 4.5:1` comment contrast; `ShutterMotionBlur` preserves 100% peak brightness (`alpha_i = 1/(i+1)`) and smears `12fps` `z4Rig` jumps (`fpsStepMode: 'substep-velocity'`).
3. **Visual Verification:** Re-audit `scenes/wave4-cinema-showcase/scene.js`, re-render showcase MP4 / representative zone keyframes, and inspect rendered PNG frames across all 5 zones.

---

## 6. Loud Error Conditions & Backwards-Compatibility Guarantees

- **Loud Errors (`Law 2`):**
  - `resolveSceneMetadata()` throws `TypeError` on non-object `calculateMetadata` return values and `RangeError` on invalid `width`, `height`, `fps`, or non-integer/non-positive `durationInFrames`.
  - `Timeline.validateVoiceoverSchedule({ strict: true })` throws `RangeError` listing exact colliding `beatId`s and overflow seconds.
  - `layout.js` combinators throw `TypeError` on null/non-Node targets and `RangeError` on unknown `direction` / `edge` / `align` / `justify` tokens or `maxWidth <= 0` in `fitText()`.
  - `DecimalNumber`, `Variable`, `Odometer`, `TracedPath`, `GridWarp`, `PolarPlane`, `LinearTransformGrid` throw `RangeError`/`TypeError` on non-finite dimensions, `samples < 2`, or singular matrix/domain inputs.
- **Backwards Compatibility:**
  - Scenes without `calculateMetadata` retain exact Wave 1–4 static `durationInFrames` contract.
  - `Stage` defaults `grainFps: 24`, while passing `grainFps: 0` reproduces legacy static grain tile if needed.
  - `CodeBlock` defaults `diffMode: 'phased'`, while `diffMode: 'simultaneous'` preserves legacy single-phase testing if explicitly requested.
  - `ShutterMotionBlur` defaults `fpsStepMode: 'substep-velocity'`, while `fpsStepMode: 'quantized'` preserves legacy quantized-only subsampling.

---

## 7. Explicit Verification & Test Plan

1. **Syntax & Barrel Checks:**
   - `node --check` on all modified/added `.js`/`.mjs` files.
   - `test/index.barrel.test.js`: passes with `49` browser-safe modules and `0` collisions.
2. **Targeted Unit & Integration Suites (`test/`):**
   - `test/render.ffmpeg-muxer.test.js`: WinGet `Packages\Gyan.FFmpeg*\...\bin\` discovery mocks + `visual-auditor.js` / `sample-bank.js` FFmpeg parity + live `ffmpeg` / `ffprobe` resolution (`0` skips/failures).
   - `test/render.cache-dedup.test.js`: `isTimeDependent` bypasses dedup; `computeSceneCacheKey()` invalidates on `src/` & `assets/` edits; static holds preserve `capturedFrames === 1` while `dedupGrain: true` keys `1/24s` grain buckets.
   - `test/core.node-group-bounds.test.js`: `Group.getLocalBounds()` child union, ancestor `getEffectiveFpsStep()`, `Timeline.bake()` action->tween baseline resolution, `validateVoiceoverSchedule()` collision detection.
   - `test/core.layout.test.js`: `nextTo`, `alignTo`, `arrange`, `arrangeInGrid`, `fitIntoSafeArea`, `fitText`, `Stack`, `FlexRow`, `FlexCol`, and `stage.relayout()` post-`RenderGate` reflow.
   - `test/core.metadata.test.js`: `resolveSceneMetadata()` (`calculateMetadata`) parity across `Composition`, `headless-renderer`, `studio/server`, `bin/fremion.js`, and `VisualAuditor`.
   - `test/primitives.cinema-optics.test.js`: `ZoomedLens` nested `Group` (`parent.getWorldMatrix()` + ancestor opacity/visibility), `ShutterMotionBlur` 100% static luminance preservation (`alpha_i = 1/(i+1)`, updated single-pass `mainRec` composite assertion) + `fpsStepMode: 'substep-velocity'`, `ImpactFrameFX` post-world overlay + `difference` world invert + `#fm-math-layer` invert flag.
   - `test/primitives.transform-matching-math.test.js`: untagged LaTeX `autoInstrumentLatex` non-empty `matchedPairs`, zero `0.75` mid-flight dip (`opacity === 1` on identical tokens), and `MathDerivation` multi-step transitions.
   - `test/primitives.code-block.test.js` & `test/primitives.math-code-diff.test.js`: phased diff `[0, 0.45]` -> `[0.45, 1.0]` zero collision (`p = 0.25` / `p = 0.75` + `diffMode: 'simultaneous'` `p = 0.5`) + WCAG `>= 4.5:1` contrast on comments/dimmed lines (`dimOpacity` alpha clamp).
   - `test/primitives.numeric-space-axes.test.js`: `DecimalNumber`, `Variable`, `Odometer`, `TracedPath`, `GridWarp`, `applyPointwiseFunction`, `plotParametric`, `plotImplicit`, `PolarPlane`, `LinearTransformGrid` bounds & seek invariance (`0 -> 500 -> 120 -> 500`).
   - `test/director.spatial-world.test.js`: non-hollow `useTransitionSeries` verification.
3. **Full Test & Visual QA Gates:**
   - `npm test` passes `100%` (0 FFmpeg discovery failures, 0 Chrome/temp leaks).
   - `node bin/fremion.js audit scenes/wave4-cinema-showcase/scene.js` passes (`passed: true`, `0` errors, `0` VO overlaps).
   - Render & inspect keyframes across all 5 zones of `scenes/wave4-cinema-showcase/` (`ZoomedLens`, `InkStroke`, `TransformMatchingMath`, `ImpactFrameFX`, `CodeBlock`, `ShutterMotionBlur`).
   - `npm run test:e2e` passes `100%`.

# ADR-013: Voice-Locked Generator Choreography DSL & Browser Studio v2

**Status:** Accepted  
**Wave:** Wave 4 — Milestone 4 (`W4-M4`: Voice-Locked Choreography & Browser Studio v2)  
**Target File(s):**
- New browser-safe core module:
  - `src/core/choreography.js` (`CHOREO_EFFECT`, `all`, `chain`, `sequence`, `waitFor`, `waitUntil`, `runChoreography`, `normalizeCueText`, `resolveCueTimestamp`)
- Targeted core, QA & barrel integrations:
  - `src/core/timeline.js` (`markers` registry: `addMarker`, `updateMarker`, `getMarker`, `hasMarker`, `removeMarker`, `listMarkers`; `shiftAfter`; `choreograph`, `recompileChoreographies`; `setTweenEasing`; `exportTimings`, `loadTimings`; `addVoice` `wordTimings` preservation; `_compileChoreographies()` inside `bake()`)
  - `src/core/easing.js` (`describeEasing`, `_easeSpec` metadata on `cubicBezier` / `springEasing` / `EASINGS`, `resolveEasing` support for `'cubic-bezier(...)'`, `'spring(...)'`, and structured descriptor objects)
  - `src/qa/visual-auditor.js` (`auditSceneGeometry(stage, { frame })` shorthand overload, browser-safe `auditCanvasPixels()`, and `ChoreographyMod` imports inside `buildSceneObjectWrapperSource()`)
  - `src/index.js` (re-export `* from './core/choreography.js'`)
- Browser Studio v2 server & UI:
  - `src/studio/server.js` (explicit static routes for `/waveform.js`, `/curve-editor.js`, `/qa-overlay.js`; `GET /api/audio-peaks`, `POST /api/timeline/markers`, `POST /api/timeline/easing`, `GET /api/timeline/patch`, extended `buildScenePayload()` with `markers`, `wordTimings`, `tweens`)
  - `src/studio/ui/waveform.js` (pure-JS browser-safe `computeWaveformPeaks` & `WaveformStripController`)
  - `src/studio/ui/curve-editor.js` (browser-safe `CurveEditorPopover` for `cubicBezier` & `spring` presets/parameters)
  - `src/studio/ui/qa-overlay.js` (browser-safe `drawVisualAuditOverlay` + inspector QA summary formatter)
  - `src/studio/ui/index.html`, `src/studio/ui/studio.css`, `src/studio/ui/studio.js`

**Dependencies:**
- `src/core/{prng,palette,easing,node,camera,stage,timeline,composition}.js`
- `src/audio/{offline-mixer,webaudio-player,voiceover-adapter}.js`
- `src/qa/visual-auditor.js`
- `test/{core.timeline,core.easing,qa.visual-auditor,studio.server-ui,index.barrel}.test.js`

---

## 1. Context & Problem Statement

Fremion Waves 1–3 and `W4-M1..M3` ([ADR-010](010-hyper-render-engine.md)–[ADR-012](012-broadcast-audio-spatial-soundscape.md)) provide a deterministic 1080p60 rendering pipeline, expressive cinema/morph primitives, and `-14 LUFS` spatial audio. Direct inspection of `src/core/timeline.js`, `src/core/easing.js`, `src/audio/voiceover-adapter.js`, `src/studio/*`, and `src/qa/visual-auditor.js` exposes two remaining authoring bottlenecks for 5–15 minute productions:

1. **Fragile Imperative Timing (`src/core/timeline.js`):**
   - Scenes currently hardcode seconds (`{ at: 3.15 }`) or manually manage `timeline.cursor` / `atBeat()`. Changing narration cadence or swapping a `VoiceoverAdapter` track forces manual cascading edits across dozens of downstream tweens.
   - `Timeline` maintains `beats` and `chapters`, but has no first-class named marker registry (`addMarker` / `shiftAfter`), no `waitUntil(cueOrWord)` resolution against `VoiceoverResult.wordTimings`, and no declarative generator combinators (`all`, `chain`, `sequence`, `waitFor`, `waitUntil`) that compile cleanly down to flat `Timeline` ops.
   - `Timeline.addVoice(track)` (`src/core/timeline.js:372-389`) drops `track.wordTimings` unless nested under `track.adapterResult.wordTimings`.

2. **Passive Browser Studio v1 (`src/studio/server.js`, `src/studio/ui/*`):**
   - Studio v1 renders the Dual-Layer Stage (`#fm-stage` + `#fm-math-layer`) and static chapter/beat chips, but lacks an **Audio Waveform Canvas**, **draggable Timeline Markers with optional Ripple-Shift**, an interactive **Cubic-Bezier / Spring Curve Editor** (blocked also by `resolveEasing()` in `src/core/easing.js:382-386` rejecting `'cubic-bezier(...)'` and `'spring(...)'`), and a **Live `VisualAuditor` Overlay** on the active frame.

---

## 2. Subtle Codebase Nuances Uncovered & Resolved by Design

Line-by-line reading of `src/core/*`, `src/studio/*`, `src/qa/visual-auditor.js`, and `test/*` revealed **seven non-obvious constraints**:

| # | Observed Codebase Fact | Architectural Solution in ADR-013 |
|---|---|---|
| **1** | `Timeline.to()` (`src/core/timeline.js:413`) reads `this.cursor` synchronously at call time. If `choreograph(gen)` deferred execution until `bake()`, a subsequent `timeline.to(b, ...)` in `setup()` would read stale `cursor`; conversely, if `bake()` re-executed already-compiled choreographies without clearing prior ops, repeated `bake()` calls would duplicate tweens. Furthermore, evaluating `c.to(a), c.to(b)` eagerly as arguments to `all(...)` would advance the cursor before `all()` forked! | `c.to()`, `c.set()`, `c.staggerTo()`, `c.action()`, `c.impact()`, and `c.sfx()` return **lazy single-yield Generators** (zero immediate mutation until consumed by the runner). `Timeline.choreograph(gen, opts)` compiles eagerly by default (advancing `this.cursor` immediately) unless `opts.defer === true` (compiled in `Timeline.bake()`), tags all emitted ops (`tweens`, `actions`, `sfxEvents`, `chapters`) with deterministic `_choreoId` + stable `_choreoKey` (`"${choreoId}:${localIdx}"`), and marks `entry.compiled = true` so repeated `bake()` is idempotent. `recompileChoreographies()` strips `_choreoId` ops/chapters cleanly while preserving non-choreo `cursor` and tween easings keyed by `_choreoKey` / `order`. |
| **2** | `test/studio.server-ui.test.js:158-166` (`assertCleanPage`) fails if **any** HTTP response has status `>= 400`, or if **any** console warning/error or failed request occurs at load time. Scenes using `MockSilentVoiceAdapter` or zero audio tracks must not 404 on waveform fetch. | `GET /api/audio-peaks` returns HTTP `200` with a deterministic zeroed envelope (`hasAudio: false`) for silent/audio-free scenes (or unresolvable optional preview audio), reserving `400` strictly for malformed query params (e.g. `buckets=-5`). |
| **3** | `test/studio.server-ui.test.js:228-235` asserts zero `https?://` and zero `Georgia` in `index.html` and `studio.css`. Also `:521-556` asserts `input` + `change` at the same frame triggers **only 1** `#frame-readout` mutation, `:640-658` verifies clean responsive fit at both `1280x720` and `800x600`, and `src/studio/server.js:681-695` only serves an explicit whitelist of `/ui/` files. | All Studio v2 UI modules are local ESM served via explicit contained routes (`/ui/*.js` or `/waveform.js`, `/curve-editor.js`, `/qa-overlay.js`) in `server.js`, zero external URLs, zero `Georgia`. `#curve-editor-popover` is a floating popover (`hidden` by default) so `800x600` stage layout is unaffected. Waveform canvas scrubbing routes through the existing single-render `seekToFrame()` guard (`if (clamped !== state.currentFrame)`). |
| **4** | `Timeline.prototype.shiftAfter` in a scene using `choreograph()` must not double-shift ops that are about to be regenerated by `recompileChoreographies()`. | Ops emitted by `choreograph()` carry `_choreoId != null`. `shiftAfter()` shifts non-choreography ops (`_choreoId == null`), beats, chapters, and markers (and extends `durationOverride` if shifted past original end when `durationOverride != null`); if `_choreographies.length > 0`, `updateMarker(..., { ripple: true })` shifts markers/beats/chapters + non-choreo ops and then runs `recompileChoreographies()` + `bake()` so `waitUntil(...)` branches re-lock accurately without stale `_order` drift. |
| **5** | `src/core/easing.js:382-386` (`resolveEasing`) only accepts functions or exact keys in `EASINGS`. Passing `'cubic-bezier(0.2, 0.8, 0.2, 1)'` or `{ type: 'spring', stiffness: 300, damping: 20 }` throws `Unknown easing preset`. | Extend `resolveEasing()` to parse CSS-style `'cubic-bezier(...)'` / `'cubicBezier(...)'`, `'spring(...)'`, and descriptor objects checking `ease.kind ?? ease.type` (`'cubicBezier' \| 'spring'`), rejecting empty/whitespace numeric captures, and attach `_easeSpec` metadata to `cubicBezier()`, `springEasing()`, and `EASINGS` entries while still throwing loudly on unknown strings! |
| **6** | `test/qa.visual-auditor.test.js:63` explicitly asserts `auditSceneGeometry(stage, null, [0])` throws `TypeError`, while Studio v2 needs `auditSceneGeometry(stage, { frame })` on an already-evaluated live Stage without re-evaluating `Timeline`. | `auditSceneGeometry(stage, timelineOrOpts, frames, options)` detects a plain options object containing `frame` / `frames` / `timeline` as `timelineOrOpts` and audits `stage` at `frame` directly (validating `frame`/`frames` via `normalizeFramesInput` so negative/non-integer throws `RangeError`); passing `null`, `undefined`, primitives, or an invalid object without `frame`/`frames`/`timeline` still throws `TypeError`. |
| **7** | `src/studio/ui/index.html` links `/studio.css` (served from `src/studio/ui/studio.css`, NOT `style.css`), and `test/index.barrel.test.js:56` asserts exact module count (`44` post-W4-M3). | ADR-013 targets the real files (`src/studio/ui/studio.css`, `src/studio/ui/index.html`, `src/studio/ui/studio.js`) and specifies updating `test/index.barrel.test.js` module count (`44 -> 45`) when `src/core/choreography.js` is added to `src/index.js`. |

---

## 3. Part 1: Voice-Locked Generator Choreography DSL (`src/core/choreography.js`)

### 3.1 Public Exports & Signatures (`src/core/choreography.js`)

```js
export const CHOREO_EFFECT = Symbol.for('fremion.choreo.effect');

export function normalizeCueText(text) { ... }
export function resolveCueTimestamp(timeline, cueOrWord, opts = {}) { ... }

export function* waitFor(durationSec) { ... }
export function* waitUntil(cueOrWord, opts = {}) { ... }
export function* all(...tasks) { ... }
export function* chain(...tasks) { ... }
export function* sequence(stepSec, ...tasks) { ... }

export function runChoreography(timeline, generatorFn, opts = {}) { ... }
```

Every top-level export is 100% pure ESM, browser-safe (zero `node:*`, zero `Math.random()`, zero wall-clock timers), and re-exported from `src/index.js`.

### 3.2 Task Protocol & `ChoreoContext` (`c`)

When `runChoreography(timeline, generatorFn, opts)` executes `generatorFn(c)`, `c` is a lightweight scoped choreography handle bound to `timeline` and the active branch's virtual cursor:

```ts
interface ChoreoContext {
  readonly timeline: Timeline;
  readonly time: number;        // Current branch virtual cursor (seconds >= 0)
  readonly fps: number;         // timeline.fps

  // Lazy single-yield generator task builders (safe inside yield* AND all/chain/sequence)
  to(target: object, props: Record<string, any>, opts?: TweenOpts): Generator;
  set(target: object, props: Record<string, any>, opts?: SetOpts): Generator;
  staggerTo(targets: object[], propsOrFn: object | ((t: object, i: number) => object), opts?: StaggerOpts): Generator;
  action(startOrFn: number | Function, durationOrOpts?: number | object, maybeFn?: Function, maybeOpts?: object): Generator;
  impact(camera: object, opts?: ImpactOpts): Generator;
  sfx(cue: string | object, timeOrOpts?: number | object, maybeOpts?: object): Generator;

  // Semantic timing helpers
  marker(name: string, opts?: { offset?: number; locked?: boolean; metadata?: object }): Generator;
  chapter(title: string, opts?: { offset?: number }): Generator;
  waitFor(durationSec: number): Generator;
  waitUntil(cueOrWord: string | RegExp, opts?: WaitUntilOpts): Generator;
  all(...tasks: ChoreoTask[]): Generator;
  chain(...tasks: ChoreoTask[]): Generator;
  sequence(stepSec: number, ...tasks: ChoreoTask[]): Generator;
}
```

#### Accepted `ChoreoTask` Variants
`all()`, `chain()`, `sequence()`, and `runChoreography()` normalize any task element deterministically:
1. **Generator / Iterator object** (`task && typeof task.next === 'function'`): stepped eagerly until `done === true`, handling nested `CHOREO_EFFECT` objects and recursive sub-generators (`yield*`).
2. **Function / GeneratorFunction** (`typeof task === 'function'`): invoked once with the branch's `ChoreoContext` (`const res = task(branchCtx)`). If `res` is a Generator/Iterator, it is stepped as (1); if `res` is `undefined` or `timeline` (imperative `() => timeline.to(...)` wrapper), any cursor delta is preserved.
3. **Throw `TypeError`** for anything else (`null`, numbers, plain objects without `CHOREO_EFFECT` or `.next`, Promises/thenables). Async `Promise`s are explicitly rejected (`TypeError: Choreography tasks must be synchronous generators; async generators/Promises violate deterministic baking`) so frame evaluation never depends on microtask race timing!

### 3.3 Combinator & Cursor Semantics

Let `cursor` be the active branch's local time in seconds (initialized to `Math.max(0, opts.at ?? timeline.cursor)` at root):

1. **`waitFor(durationSec)`:**
   - Validates `typeof durationSec === 'number' && Number.isFinite(durationSec) && durationSec >= 0` (`TypeError` if non-number/non-finite; `RangeError` if `< 0`).
   - Advances `cursor += durationSec`. Returns `cursor`.

2. **`waitUntil(cueOrWord, opts = {})`:**
   - Resolves `{ time: targetTime, matchedText, source, trackIndex }` via `resolveCueTimestamp(timeline, cueOrWord, { ...opts, currentCursor: cursor })`.
   - Validates `offset = opts.offset ?? 0` is finite (`TypeError` otherwise); computes `desired = Math.max(0, targetTime + offset)`.
   - **Monotonicity:**
     - If `desired < cursor - 1e-9`:
       - If `opts.strict === true`: throw `RangeError(\`waitUntil("${String(cueOrWord)}") resolved at ${desired.toFixed(4)}s before current cursor ${cursor.toFixed(4)}s\`)`.
       - Else if `opts.allowRewind === true`: `cursor = desired`.
       - Else (default): `cursor` stays at `cursor` (monotonic clamp `Math.max(cursor, desired)`).
     - Else: `cursor = desired`.
   - Returns `cursor`.

3. **`chain(...tasks)`:**
   - Runs `tasks[0..n-1]` sequentially in left-to-right order, threading `cursor` from each task into the next.
   - Empty `chain()` leaves `cursor` unchanged.

4. **`all(...tasks)`:**
   - Captures `forkStart = cursor`.
   - For each `task` in `tasks` (left-to-right for deterministic `_opSeq` ordering):
     - Runs `task` in an isolated child runner whose initial cursor is `forkStart`, yielding `branchEnd`.
   - Advances parent cursor to `Math.max(forkStart, ...branchEnds)`.

5. **`sequence(stepSec, ...tasks)`:**
   - Validates `typeof stepSec === 'number' && Number.isFinite(stepSec) && stepSec >= 0` (`TypeError` / `RangeError`).
   - Captures `seqStart = cursor`.
   - For index `i = 0..tasks.length - 1`:
     - Runs `tasks[i]` in an isolated child runner initialized to `seqStart + i * stepSec`, yielding `branchEnd`.
   - Advances parent cursor to `Math.max(seqStart, ...branchEnds)`.

6. **Op Effects (`c.to`, `c.set`, `c.staggerTo`, `c.action`, `c.impact`, `c.sfx`):**
   - When executed by the runner at branch `cursor`:
     - Temporarily binds `timeline._activeChoreoId = choreoId` and sets `startTime = opts.at !== undefined ? opts.at : cursor`.
     - Delegates to the real `timeline.to / set / staggerTo / action / impact / sfx` (passing `{ ...opts, at: startTime, advance: false }`) so **every validation, `normalizeTweenProps`, `resolveEasing`, `deriveSeed`, and `AudioEventGraph` rule** is shared with zero duplication!
     - Advances branch `cursor` using exact `Timeline` advancement parity:
       - `to`: advances `cursor = Math.max(cursor, startTime + duration)` when `opts.advance !== undefined ? opts.advance : (opts.at === undefined)`.
       - `staggerTo`: advances to `baseStart + Math.max(0, targets.length - 1) * stagger + duration` when `opts.advance !== false && opts.at === undefined`.
       - `action`: matches exact `Timeline.action` semantics — advances `cursor = Math.max(cursor, startTime + duration)` when `opts.advance !== undefined ? opts.advance : !hasExplicitStart` (where 4-arg `(start, duration, fn, opts)` counts as `hasExplicitStart = true`!).
       - `set`, `impact`, `sfx` (`(cue, timeOrOpts, maybeOpts)`): does **not** advance `cursor` unless `opts.advance === true` (for `sfx`, advances by `opts.duration ?? 0` if `opts.advance === true`).

### 3.4 `waitUntil` Cue & Vietnamese NFC `wordTimings` Resolution

#### Normalization (`normalizeCueText(text)`)
1. Convert to string and apply `.normalize('NFC').trim()`.
2. If `ignorePunctuation !== false`: strip leading/trailing Unicode punctuation/symbols (`/^[\p{P}\p{S}]+|[\p{P}\p{S}]+$/gu`).
3. Collapse internal whitespace to single ASCII space `' '`.
4. Unless `caseSensitive === true`: `.toLocaleLowerCase('vi')`.
5. **Preserve Vietnamese diacritics strictly:** Never strip tone/diacritic marks (`"ma"` $\neq$ `"mà"` $\neq$ `"má"` $\neq$ `"mả"` $\neq$ `"mã"` $\neq$ `"mạ"`), while NFD vs NFC inputs (`"đạo"` vs `"đ\u0323ao..."` / `"a\u0300"`) match identically after `.normalize('NFC')`.

#### Resolution Precedence (`resolveCueTimestamp(timeline, cueOrWord, opts)`)
Validates `cueOrWord` is a non-empty `string` (after NFC + trim) or `RegExp` (throws `TypeError` otherwise). Validates `source` in `['auto', 'marker', 'beat', 'chapter', 'voice']` and `edge` in `['start', 'end']` (`RangeError` otherwise).

When `source === 'auto'`, searches in strict deterministic order:
1. **Timeline Markers (`timeline.markers`):** Exact NFC key lookup `timeline.markers.get(rawNfc)` -> `marker.time`.
2. **Timeline Beats (`timeline.beats`):** Exact NFC key lookup `timeline.beats.get(rawNfc)` -> `edge === 'end' ? beat.end : beat.start`.
3. **Timeline Chapters (`timeline.chapters`):** First chapter with `ch.title === rawNfc` -> `ch.time`.
4. **Voiceover `wordTimings` (`timeline.voiceTracks`):**
   - Sorts `voiceTracks` chronologically by `(track.time, trackIdx)` without mutating `timeline.voiceTracks`.
   - Filters tracks by `opts.trackIndex` (if finite integer) and `opts.beatId` (if specified: matches `track.beatId === beatId` or overlaps `[beat.start, beat.end]`).
   - Reads `timings = track.wordTimings ?? track.adapterResult?.wordTimings ?? []`.
   - **Single-token or `RegExp` match:** For `RegExp`, pre-strip `g` and `y` flags (`new RegExp(cueOrWord.source, cueOrWord.flags.replace(/[gy]/g, ''))`) so `.test()` never mutates `lastIndex` across tokens! For each token `wt` with normalized text `tok`, tests `tok === queryTok` (or `safeRe.test(rawWordNfc)`). Global timestamp: `track.time + (edge === 'end' ? wt.end : wt.start)`.
   - **Multi-word phrase match:** If string `query` splits into `k > 1` whitespace-delimited tokens `[q_0, ..., q_{k-1}]`, scans contiguous normalized tokens `[i .. i + k - 1]` inside a single `voiceTrack`. Global timestamp: `track.time + (edge === 'end' ? timings[i + k - 1].end : timings[i].start)`.
   - **Occurrence / Cursor Disambiguation across all collected voice matches `M`:**
     - If `M.length === 0`: not found.
     - If `opts.occurrence !== undefined`: validates positive integer `>= 1`; returns `M[occurrence - 1]` or throws `RangeError` if `occurrence > M.length`.
     - Else if `opts.after !== undefined`: picks first `m` in `M` with `m.time >= opts.after - 1e-9`; throws `RangeError` if none.
     - Else (`auto`): picks first `m` in `M` with `m.time >= (opts.currentCursor ?? 0) - 1e-9`; if all occurrences precede `currentCursor`, falls back to `M[0]` (which `waitUntil` then clamps to `currentCursor`, or rejects if `opts.strict === true`).

If no source yields a match, `resolveCueTimestamp` throws `Error(\`waitUntil could not resolve cue or voice word "${String(cueOrWord)}" (source=${source})\`)` (Law 2: zero silent fallback).

### 3.5 Eager Flattening, `Timeline.bake()`, & `O(ops)` Seek-Invariance

```
setup(ctx)
  ├── timeline.addVoice({ time: 0, adapterResult })   // provides wordTimings
  ├── timeline.addMarker('hook_end', 2.4)             // explicit marker
  └── timeline.choreograph(function* (c) { ... })     // eagerly unwound -> standard tweens/actions/sfx
        │
        ▼
timeline.bake()
  1. _compileChoreographies()  // unwinds any entry with compiled === false (idempotent!)
  2. _resetAllTargets()
  3. captureInitialState() / _plainSnapshots
  4. Sort tweens, actions, sfxEvents -> build flat _ops[]
  5. Precompute _resolvedFrom baselines
        │
        ▼
Runtime Seeking: comp.evaluate(0 -> 500 -> 120 -> 500)
  └── Calls timeline.evaluateFrame(frame) -> loops over flat _ops[] ONLY!
      ZERO generator invocations, ZERO iterator state, 100% O(ops) seek-invariance.
```

#### `Timeline` Additions (`src/core/timeline.js`)
- Constructor initializes:
  - `this.markers = new Map();`
  - `this._choreographies = [];`
  - `this._choreoSeq = 0;`
  - `this._activeChoreoId = null;`
- **`addVoice(track)`:** Preserves `wordTimings` from `track.wordTimings ?? track.adapterResult?.wordTimings` (NFC-normalized copies `{ word, start, end }`) and optional `beatId: track.beatId != null ? String(track.beatId).normalize('NFC') : undefined`.
- **Markers API:**
  - `addMarker(name, time = this.cursor, meta = {})` -> validates non-empty string `name` (NFC), finite `time >= 0`; stores `{ name, time, locked: Boolean(meta.locked), source: meta.source ?? 'manual', metadata: meta.metadata ? deepClone(meta.metadata) : undefined }`; sets `this._baked = false`; returns `this`.
  - `updateMarker(name, newTime, opts = {})` -> validates existing marker (throws `RangeError` if unknown unless `opts.upsert === true`), finite `newTime >= 0`. If `opts.ripple === true`, computes `delta = newTime - prevTime` and invokes `this.shiftAfter(prevTime, delta, { excludeMarker: normName, recompile: false })` before setting `marker.time = newTime`. If `this._choreographies.length > 0 && opts.recompile !== false`, calls `this.recompileChoreographies()`. Sets `this._baked = false`; returns `this`.
  - `getMarker(name)`, `hasMarker(name)`, `removeMarker(name)`, `listMarkers()` (sorted by `time` then `name`).
- **`shiftAfter(pivotTimeSec, deltaSec, opts = {})`:**
  - Validates finite `pivotTimeSec >= 0` and finite `deltaSec`.
  - Computes `eps = opts.eps ?? TIME_EPS`, `includeChoreoOps = opts.includeChoreoOps ?? (this._choreographies.length === 0)`.
  - Clamps or rejects negative shifted timestamps: if `pivotTimeSec + deltaSec < -TIME_EPS`, throws `RangeError('shiftAfter cannot shift events before t = 0')`.
  - Shifts all items starting `>= pivotTimeSec - eps`:
    - `tweens` & `actions`: if `op._choreoId == null || includeChoreoOps`, shift `op.start += deltaSec`, `op.end += deltaSec`.
    - `sfxEvents`: if `ev._choreoId == null || includeChoreoOps`, shift `ev.time += deltaSec`.
    - `markers`: for each marker `!== opts.excludeMarker`, if `!marker.locked && marker.time >= pivotTimeSec - eps`, `marker.time = Math.max(0, marker.time + deltaSec)`.
    - `beats`: if `beat.start >= pivotTimeSec - eps`, `beat.start += deltaSec; beat.end += deltaSec`; else if `beat.end > pivotTimeSec + eps` (`opts.stretchActiveBeat`), optionally keeps `beat.start` and stretches `beat.end`.
    - `chapters`: if `ch.time >= pivotTimeSec - eps` and (`ch._choreoId == null || includeChoreoOps`), `ch.time = Math.max(0, ch.time + deltaSec)`.
    - `voiceTracks` & `bgmTracks`: if `opts.shiftAudio !== false` and `tr.time >= pivotTimeSec - eps`, `tr.time = Math.max(0, tr.time + deltaSec); tr.start = tr.time`.
  - Updates `this.cursor = this.cursor >= pivotTimeSec - eps ? Math.max(0, this.cursor + deltaSec) : this.cursor`.
  - If `this.durationOverride != null && opts.extendDuration !== false`, expands `this.durationOverride = Math.max(this.durationOverride, computedMaxEnd)` whenever shifted events push past original `durationOverride`.
  - If `opts.recompile === true && this._choreographies.length > 0`, calls `this.recompileChoreographies()`.
  - Sets `this._baked = false`; returns `this`.
- **`choreograph(generatorFn, opts = {})`:**
  - Validates `typeof generatorFn === 'function'`.
  - Registers `{ id: this._choreoSeq++, generatorFn, opts: { ...opts }, startCursor: opts.at ?? this.cursor, compiled: false, endCursor: null }` in `this._choreographies`.
  - If `opts.defer !== true`: runs `runChoreography` immediately under `_choreoId = entry.id` (assigning deterministic `_choreoKey = "${entry.id}:${localIdx}"` on each emitted op and preserving any `_easeSpec`/`easeFn` override from `_choreoEasingOverrides`), sets `entry.compiled = true`, advances `this.cursor` (unless `opts.advance === false || opts.at !== undefined`).
  - Sets `this._baked = false`; returns `this`.
- **`recompileChoreographies()`:**
  - Filters out all `tweens`, `actions`, `sfxEvents`, and `chapters` where `item._choreoId != null` (preserving non-choreography ops and existing `tween.easeFn`/`_choreoKey` overrides stored in `this._choreoEasingOverrides`).
  - Saves `preCursor = this.cursor`, resets `entry.compiled = false` on all `_choreographies`, runs `this._compileChoreographies()`, and preserves non-choreo cursor deltas cleanly (or restores `Math.max(preCursor, lastChoreoEnd)` when imperative post-choreo ops exist). Sets `this._baked = false`; returns `this`.
- **`setTweenEasing(orderOrKeyOrIndex, easeSpecOrStr)` & `exportTimings()` / `loadTimings(patch)`:**
  - `setTweenEasing` resolves `easeFn = resolveEasing(easeSpecOrStr)` and `easeSpec = describeEasing(easeFn, easeSpecOrStr)`, looks up matching tween by `_choreoKey` OR `order` (`_order`), records override in `_choreoEasingOverrides` when `_choreoKey != null` so `recompileChoreographies()` preserves easing edits across ripple drags, updates tween, sets `this._baked = false`, returns `this`.
  - `exportTimings()` returns serializable JSON `{ version: 1, fps: this.fps, markers: [...], beats: [...], chapters: [...], tweens: [{ order, choreoKey, label, start, end, easeName, easeSpec }] }`.
  - `loadTimings(patch)` deterministically applies marker timestamps, beat/chapter overrides, and tween easings from a `.timings.json` object, recompiles choreographies if present, and calls `this.bake()`.

---

## 4. Part 2: Easing Metadata & Browser Studio v2

### 4.1 `src/core/easing.js` Upgrades (Curve Editor Compatibility)

1. **`cubicBezier(x1, y1, x2, y2)` & `springEasing(config)`:**
   - Attach read-only metadata property `_easeSpec` (via `Object.defineProperty(fn, '_easeSpec', { value: Object.freeze(...), enumerable: false })`):
     - `cubicBezier`: `{ kind: 'cubicBezier', x1, y1, x2, y2 }`
     - `springEasing`: `{ kind: 'spring', mass, stiffness, damping, overshootClamping, durationRestThreshold }`
   - Tag `EASINGS` presets (`linear`, `power2.*`, `power3.*`, `power4.*`, `expo.*`, `sine.inOut`, `back.*`, `elastic.out`, `smooth`, `snappy`, `dramatic`, `spring`, `springGentle`, `springSnappy`) with `{ kind: 'preset', name, ... }` (preserving cubic-bezier coordinates on `smooth`/`snappy`/`dramatic` and spring parameters on `spring*`).

2. **`resolveEasing(ease)`:**
   - `typeof ease === 'function'` -> returns `ease` unchanged.
   - `typeof ease === 'string'`:
     - Exact preset in `EASINGS` -> returns `EASINGS[ease]`.
     - `/^cubic-?[bB]ezier\(\s*([^,]+)\s*,\s*([^,]+)\s*,\s*([^,]+)\s*,\s*([^)]+)\s*\)$/` -> validates every capture matches strict numeric `/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/` (rejecting empty/whitespace captures!), parses 4 finite numbers `(x1, y1, x2, y2)`, and returns `cubicBezier(x1, y1, x2, y2)` (throws `RangeError` if `x1`/`x2` out of `[0, 1]` or non-finite!).
     - `/^spring\(\s*([^,]+)\s*,\s*([^,)]+)(?:\s*,\s*([^)]+))?\s*\)$/` -> strict numeric check on every capture, parses `(stiffness, damping, mass = 1)` and returns `springEasing({ stiffness, damping, mass })` (throws `RangeError` on `<= 0` or non-finite!).
     - Anything else -> throws `Error(\`Unknown easing preset: ${String(ease)}\`)` (preserves Law 2 & existing tests!).
   - Plain object `ease`:
     - Checks `const kind = ease.kind ?? ease.type;`:
     - `kind === 'cubicBezier'` -> `cubicBezier(ease.x1, ease.y1, ease.x2, ease.y2)`
     - `kind === 'spring'` -> `springEasing(ease)`
     - `kind === 'preset' && typeof ease.name === 'string'` -> delegates to preset lookup!
     - Invalid object -> throws `TypeError` / `Error`.

3. **`export function describeEasing(easeOrFn, rawInput = null)`:**
   - Returns `{ kind: 'preset' | 'cubicBezier' | 'spring' | 'custom', name, x1?, y1?, x2?, y2?, stiffness?, damping?, mass?, overshootClamping? }` for Studio serialization.

### 4.2 Audio Waveform Canvas (`src/studio/server.js` + `src/studio/ui/waveform.js`)

#### Server Endpoint: `GET /api/audio-peaks`
- Query params:
  - `buckets`: integer in `[16, 4096]` (default `480`). Non-integer or out-of-range throws HTTP `400` JSON `{ error }`.
  - `mode`: `'mix' | 'split'` (default `'split'`). Unknown mode throws HTTP `400`.
- Computation & Caching:
  - Cached on `activeState.peakCache` keyed by `${activeState.version}:${buckets}:${mode}`.
  - Uses `OfflineMixer` in Node to render `activeState.compCtx.timeline.toAudioEventGraph()` (with `mastering: false` for fast raw peak inspection; `sampleRate: 24000` or `48000` depending on source) when the timeline has `sfxEvents.length > 0 || voiceTracks.length > 0 || bgmTracks.length > 0`.
  - For `'split'` mode, also computes `voiceRms` from `voiceTracks` alone so the UI distinguishes dialogue density from BGM/SFX!
  - **Silent / Unresolvable Audio Safe Contract:** If the timeline has zero audio cues (or if a referenced local preview file fails to decode in Studio preview), catches safely and returns HTTP `200` with `{ ok: true, hasAudio: false, buckets, durationSec, sampleRate: 48000, min: Array(buckets).fill(0), max: Array(buckets).fill(0), rms: Array(buckets).fill(0), voiceRms: Array(buckets).fill(0) }` so `assertCleanPage` never observes `>= 400` responses on load.
- Pure-JS Peak Helper (`computeWaveformPeaks(stereoBuffer, bucketCount)` exported in `src/studio/ui/waveform.js`):
  - Shared exact math between Node (`/api/audio-peaks`) and Browser client (`WebAudioPlayer` decoded buffer fallback if ever used standalone):
    - For bucket `b = 0..B-1`, `i0 = Math.floor((b * N) / B)`, `i1 = Math.max(i0 + 1, Math.floor(((b + 1) * N) / B))`.
    - Computes mono-summed `s = 0.5 * (L[i] + R[i])`, tracks `min`, `max`, and `rms = Math.sqrt(sumSq / count)`, rounded to 4 decimals.

#### Studio UI (`#waveform-canvas` inside `.fm-timeline-bar`)
- Layout in `src/studio/ui/index.html`:
  - `.fm-waveform-wrap` directly above `.fm-scrubber-row`, containing:
    - `<canvas id="waveform-canvas" class="fm-waveform-canvas" aria-label="Audio waveform"></canvas>` (`height: 44px`, width tracked via `ResizeObserver` * `devicePixelRatio`)
    - `<div id="waveform-marker-track" class="fm-waveform-marker-track" aria-label="Draggable timeline markers"></div>` (`height: 22px`)
- Interaction:
  - `pointerdown` / `pointermove` on `#waveform-canvas` maps `(clientX - rect.left) / rect.width` to `clampInt(Math.round(u * maxFrame), 0, maxFrame)` and calls `pausePlayback()` + `seekToFrame(targetFrame)` (guarded so identical frame does not re-render!).
  - Visual style (Obsidian Editorial): `#060608` track, `#27272A` baseline, `#52525B` peak envelope, `#60A5FA` (`alpha 0.35`) voiceover energy overlay, `#EAB308` played progress tint + `1.5px` playhead line.

### 4.3 Interactive Draggable Timeline Markers & Ripple-Shift

#### Server Routes (`src/studio/server.js`)
- `POST /api/timeline/markers`:
  - Body: `{ markerName, time, ripple?: boolean, durationSec?: number }` (or `{ markers: { [name]: time }, ripplePivot?: ... }`).
  - Validates finite `time >= 0` (`400` if invalid, `404` if no active scene loaded), updates `activeState.compCtx.timeline.updateMarker(markerName, time, { ripple, upsert: true })` + `bake()`, clears `activeState.peakCache`, updates cached node payload/version, broadcasts `timeline-updated` SSE, and returns `{ ok: true, version, durationSec, markers, beats, chapters, tweens, patch: timeline.exportTimings() }`.
  - **Client SSE & Audio Cache Rule (`src/studio/ui/studio.js`):** When marker ripple-drag mutates `state.compCtx.timeline`, invalidate `state.audioPreparedVersion = null` and re-fetch `/api/audio-peaks`; the `timeline-updated` SSE handler refreshes metadata/peaks only without calling `loadActiveScene()` (avoiding reload of unedited disk source over live interactive Studio tweaks).
- `POST /api/timeline/easing`:
  - Body: `{ order?: number, choreoKey?: string, ease: string | object }` (`400` on missing/invalid body or malformed easing, `404` if tween order/key not found or no active scene).
  - Calls `timeline.setTweenEasing(choreoKey ?? order, ease)` + `bake()`, updates cached node payload/version, broadcasts `timeline-updated` SSE, and returns `{ ok: true, version, tween, tweens, patch: timeline.exportTimings() }`.
- `GET /api/timeline/patch`:
  - Returns `{ ok: true, sceneId, patch: activeState.compCtx.timeline.exportTimings() }`.
- **Static UI Routes (`src/studio/server.js`):** Explicitly whitelist & serve `/waveform.js`, `/curve-editor.js`, and `/qa-overlay.js` alongside `/studio.js` and `/studio.css` (zero 404s under `assertCleanPage`).

#### Studio UI Controls
- Toolbar additions in `.fm-controls`:
  - `<button id="ripple-mode-btn" data-action="toggle-ripple" type="button" class="fm-btn" aria-pressed="false">Ripple</button>`
  - `<button id="export-timings-btn" data-action="export-timings" type="button" class="fm-btn">Export Timings</button>`
- Draggable Marker Pills inside `#waveform-marker-track`:
  - Renders `timeline.listMarkers()` (`[data-marker-name="..."]`) plus beat/chapter indicators (`[data-beat-id="..."]`, `[data-chapter="..."]` preserved for `test/studio.server-ui.test.js` compatibility!).
  - Dragging a marker pill:
    - Computes `rawTime = clamp(u * durationSec, 0, durationSec)` snapped to integer frame `Math.round(rawTime * fps) / fps` (disabled if `marker.locked`).
    - Effective ripple = `e.shiftKey ? !state.rippleMode : state.rippleMode`.
    - During drag (`pointermove`): updates local `timeline.updateMarker(name, snappedTime, { ripple: effectiveRipple })`, re-renders current frame & marker positions immediately at 60fps.
    - On `pointerup`: posts `POST /api/timeline/markers` so server state and `GET /api/timeline/patch` stay synchronized, and updates status banner (`"Marker 'hook_end' -> 2.40s (ripple=on)"`).
- **Determinism Guarantee:** Exporting `<sceneId>.timings.json` via `#export-timings-btn` produces a pure deterministic JSON artifact consumable by `timeline.loadTimings(patch)` in headless CLI render & `VisualAuditor` — zero non-deterministic mutation of scene source files.

### 4.4 Cubic-Bezier & Spring Curve Editor Popover (`src/studio/ui/curve-editor.js`)

- Toolbar trigger: `<button id="curve-editor-btn" data-action="toggle-curve-editor" type="button" class="fm-btn" aria-pressed="false">Curve Editor</button>`
- Floating Popover (`<section id="curve-editor-popover" class="fm-popover" hidden aria-label="Easing Curve Editor">`):
  - **Target Tween Selector (`#curve-tween-select`):** Populated from `timeline.tweens` (`order`, `label`, `start..end`, `easeName`, `easeSpec`).
  - **Mode Tabs:** `Preset` | `Cubic-Bezier` | `Spring`
  - **Interactive Plot (`<svg id="curve-editor-svg" viewBox="0 0 240 240">`):**
    - Maps domain `u in [0, 1]` -> `x in [24, 216]`, codomain `y in [-0.35, 1.35]` -> `y in [216, 24]` so overshoot curves (`back.out`, underdamped `spring`) never clip.
    - Samples `resolveEasing(currentSpec)` at `N = 64` points (`u = i / 64`) to render the live curve polyline (`#EAB308`), plus diagonal `y = u` reference (`#27272A`).
    - In **Cubic-Bezier** mode: draggable handle circles `P1(x1, y1)` (`#EAB308`) and `P2(x2, y2)` (`#60A5FA`), clamping `x1, x2` to `[0, 1]` and `y1, y2` to `[-2, 3]`, synced with 4 numeric inputs.
    - In **Spring** mode: sliders + numeric inputs for `stiffness` (`40..800`), `damping` (`4..80`), `mass` (`0.2..5.0`), `overshootClamping` checkbox, plus analytical settling time badge.
  - **Live Stage Preview:** Every handle drag / slider change calls `timeline.setTweenEasing(selectedOrder, nextEase)` + `renderCurrentFrame()`, plus `POST /api/timeline/easing` on commit (`pointerup`/`change`) and displays a copyable JS snippet (`cubicBezier(0.22, 1, 0.36, 1)` or `springEasing({ stiffness: 280, damping: 20, mass: 1 })`).

### 4.5 Live `VisualAuditor` Overlay (`src/qa/visual-auditor.js` + `src/studio/ui/qa-overlay.js`)

#### Browser-Safe `VisualAuditor` Extensions (`src/qa/visual-auditor.js`)
1. **`auditSceneGeometry(stage, timelineOrOpts, frames = [0], options = {})` Overload:**
   - Preserves existing `(stage, timeline, frames, options)` signature and `TypeError` when `timelineOrOpts` is `null` or invalid.
   - When `timelineOrOpts` is a plain object containing `frame` (integer `>= 0`) or `frames` or `timeline`:
     - Uses `tl = timelineOrOpts.timeline ?? null` (if provided, evaluates `tl.evaluateFrame(f)`).
     - If `tl === null` (live Studio frame already evaluated on `stage`), audits `stage.root` & `stage.hud` at `frame = timelineOrOpts.frame` (`t = frame / (stage.fps || LAYOUT.fps)`), syncing `stage._syncMathLayer(t)` and executing all 5 Pass-1 geometry rules (`clipping`, `safe-margin`, `overlap`, `negative-space`, `accent-budget`).
2. **`export function auditCanvasPixels(canvasOrRgba, geometryFrame = null, options = {})`:**
   - **100% browser-safe** (zero `node:*` imports, zero PNG/zlib dependency).
   - Accepts a `HTMLCanvasElement`, `CanvasRenderingContext2D`, or `{ width, height, rgbaBuffer }`.
   - Runs `checkEdgeBleed({ width, height, rgbaBuffer }, options.edgeMarginPx ?? 4, ...)` and per-node WCAG 2.1 contrast (`measureBoxContrast` for Canvas2D nodes; ring background sampling + `computeContrastRatio(alphaPremulColor, ringBgRgba)` scaling `fgRgba` alpha by `node.opacity ?? 1` for DOM `#fm-math-layer` `MathExpr` / `TransformMatchingMath` nodes).
   - Returns `{ passed, edgeBleed, minContrast, violations }`.
3. **`buildSceneObjectWrapperSource` (`src/qa/visual-auditor.js:1511-1575`):**
   - Add `import * as ChoreographyMod from '/src/core/choreography.js';`, destructure `{ CHOREO_EFFECT, all, chain, sequence, waitFor, waitUntil, runChoreography }`, and also include `{ cubicBezier, spring, springEasing, describeEasing }` in the `EasingMod` destructuring so inline `runVisualAudit(sceneObj)` scenes can use both Choreography DSL and Studio v2 easings directly.

#### Studio UI Overlay (`#qa-overlay-btn` + `#qa-overlay`)
- Toolbar button: `<button id="qa-overlay-btn" data-action="toggle-qa-overlay" type="button" class="fm-btn" aria-pressed="false">QA Audit</button>`
- Canvas overlay stacked inside `#stage-scale-box` (`<canvas id="qa-overlay" width="1920" height="1080" aria-hidden="true"></canvas>`, `pointer-events: none`, scaled identically to `#fm-stage`) + Inspector section `#qa-summary` (`PASS`/`FAIL` badge, negative space %, active accent swatches `N/2`, violation rows).
- When `state.showQaOverlay === true`, `renderCurrentFrame()` runs:
  1. `const geo = auditSceneGeometry(compCtx.stage, { frame });`
  2. Optional pixel pass `const px = auditCanvasPixels(dom.canvas, geo.geometryPerFrame[0]);` (gated/displayed cleanly; if `getImageData` fails with `SecurityError`, reports `pixelAudit: 'unavailable'` in `#qa-summary` without swallowing errors silently).
  3. Draws safe-margin bounds (`#EAB308` dashed), error bounding boxes (`#F87171`), warning boxes (`#EAB308`), pairwise overlap intersection fills, and contrast labels directly on `#qa-overlay`.

---

## 5. Loud Error Conditions & Constitutional Compliance

- **Loud Errors (`Law 2`):**
  - `waitFor(d)` throws `TypeError` on non-number/non-finite `d`, `RangeError` on `d < 0`.
  - `sequence(step, ...)` throws `TypeError`/`RangeError` on invalid `step`.
  - `waitUntil(cue, opts)` throws `TypeError` on empty/non-string/non-RegExp `cue`, `RangeError` on invalid `source`/`edge`/`occurrence` or `strict: true` past cursor, and `Error` when cue/word cannot be resolved in markers, beats, chapters, or `wordTimings`.
  - `all` / `chain` / `sequence` / `runChoreography` throw `TypeError` on non-task inputs or async `Promise`/thenable tasks.
  - `resolveEasing` throws `RangeError` on malformed `cubic-bezier(...)` (`x` outside `[0, 1]`) or `spring(...)` (`<= 0`) and `Error` on unknown preset strings.
  - Studio API routes return `400` on invalid query/JSON params (`buckets <= 0`, non-finite marker time) and `422` on schema/evaluation errors.
- **Browser Safety & Determinism (`Law 1 & Law 6`):**
  - `src/core/choreography.js`, `src/core/timeline.js`, `src/core/easing.js`, and `src/qa/visual-auditor.js` remain 100% free of static `node:*` imports, `Math.random()`, `Date.now()`, and `Georgia`.
  - `src/index.js` re-exports `* from './core/choreography.js'` (`45` public barrel modules).
- **Privacy Compliance:**
  - Zero private local TTS tool names, personal usernames/paths, or personal voice identifiers anywhere in `src/`, `docs/`, or test fixtures.

---

## 6. Explicit Verification & Test Plan

### 6.1 Unit & Integration Tests (`node --test`)
1. `test/core.choreography.test.js` (New):
   - Verify `all`, `chain`, `sequence`, `waitFor`, `waitUntil` cursor propagation, nested combinations, and lazy `c.to`/`c.set`/`c.staggerTo`/`c.action`/`c.impact`/`c.sfx` branching.
   - Verify Vietnamese NFC/NFD `wordTimings` matching (`"đạo hàm"` NFC vs NFD, punctuation stripping `"hàm,"`, diacritic sensitivity `"ma"` vs `"mà"`, multi-word phrases, `edge: 'end'`, `occurrence`, `strict: true`).
   - Verify `Timeline.choreograph()` eager/deferred compilation, idempotent multi-`bake()`, `shiftAfter()` + `recompileChoreographies()`, and `0 -> 500 -> 120 -> 500` frame evaluation invariance (`_evalCount` executes zero generators!).
   - Verify all loud errors (`TypeError` on Promises/invalid tasks, `RangeError` on negative `waitFor`, `Error` on missing `waitUntil` cue).
2. `test/core.timeline.test.js` & `test/core.easing.test.js`:
   - Test `addMarker`, `updateMarker(..., { ripple: true })`, `shiftAfter`, `exportTimings` / `loadTimings`, `addVoice` `wordTimings` preservation, and `setTweenEasing`.
   - Test `resolveEasing` for `'cubic-bezier(...)'`, `'spring(...)'`, descriptor objects, `describeEasing`, and loud errors on malformed inputs while preserving existing error behavior.
3. `test/qa.visual-auditor.test.js`:
   - Test `auditSceneGeometry(stage, { frame })` shorthand AND confirm `auditSceneGeometry(stage, null, [0])` still throws `TypeError`.
   - Test browser-safe `auditCanvasPixels()` on synthetic RGBA buffers for edge-bleed and contrast pass/fail + `MathExpr` ring-background contrast.
4. `test/index.barrel.test.js`:
   - Update module count assertion `44 -> 45` and assert all `choreography.js` exports + 100% browser-safe static dependency graph.
5. `test/studio.server-ui.test.js` (Extended):
   - HTTP routes: `GET /api/audio-peaks` (200 with peaks on audio scene, 200 zeroed envelope on silent scene, 400 on invalid `buckets`), `POST /api/timeline/markers` (with `ripple: true/false`), `POST /api/timeline/easing`, `GET /api/timeline/patch`.
   - Headless Chrome CDP (`1280x720`, `800x600`, `1-frame` scene, **0 console errors/warnings, 0 HTTP >= 400**):
     - Waveform `<canvas>` non-empty pixel draw + click scrub updates `#frame-scrubber`.
     - Draggable marker pill pointer drag (`ripple` off & on) updates frame/marker readout and re-renders Stage deterministically.
     - Curve Editor popover open, Bezier `P1`/`P2` drag & Spring stiffness adjustment updates stage preview live without breaking `800x600` layout.
     - Live `VisualAuditor` overlay toggle renders bounding boxes / violation badges and updates `#qa-summary`.

### 6.2 Opaque-Box E2E & Full Regression (`npm test` + `npm run test:e2e`)
- Add `test/e2e/tier1/w4-choreography-studio.e2e.mjs`:
  - Author a scene using `VoiceoverResult.wordTimings` (Vietnamese NFC), `timeline.choreograph` (`all`, `chain`, `sequence`, `waitFor`, `waitUntil`), and `cubicBezier` / `spring` easings.
  - Render via `renderSceneToMp4` and verify `ffprobe` + `audit` + dual-run `0 -> 500 -> 120 -> 500` seek parity.
  - Launch Studio server against the scene, verify waveform peaks, marker drag + `.timings.json` export roundtrip through `timeline.loadTimings()`, curve editor preview, and Live QA overlay in real Headless Chrome CDP.

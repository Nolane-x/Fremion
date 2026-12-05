# ADR-012: Broadcast Audio, 24+ Procedural Foley, Auto-Spatial Panning, Convolution Reverb & ITU-R BS.1770-4 Mastering

**Status:** Accepted  
**Wave:** Wave 4 — Milestone 3 (`W4-M3`: Broadcast Audio & Auto-Spatial Soundscape)  
**Target File(s):**
- New pure-JS browser-safe audio modules:
  - `src/audio/spatial.js` (`DEFAULT_MAX_AUTO_PAN`, `computeSpatialPan`, `resolveEventSpatialPan`)
  - `src/audio/reverb.js` (`REVERB_PRESETS`, `REVERB_PRESET_CONFIGS`, `generateImpulseResponse`, `convolveStereo`, `applyConvolutionReverb`)
  - `src/audio/loudness.js` (`DEFAULT_TARGET_LUFS`, `DEFAULT_TRUE_PEAK_DB`, `K_WEIGHTING_48K`, `computeKWeightingCoeffs`, `applyKWeighting`, `measureLoudnessLufs`, `measureTruePeak`, `applyTruePeakLimiter`, `masterAudioBuffer`)
- Targeted audio & core integrations:
  - `src/audio/foley.js` (expanded from 7 to 28 deterministic presets + `FOLEY_CORE_PRESETS`, `FOLEY_CATEGORIES`, `listFoleyPresets`)
  - `src/audio/wav-encoder.js` (optional `truePeakDb` / `mastering` hooks while preserving `softLimitSample`, `applyMasterLimiter`, `encodeWav`, `decodeWav` backward compatibility)
  - `src/audio/offline-mixer.js` (reverb send/return bus, `mastering` pipeline integration, spatial graph compatibility)
  - `src/audio/webaudio-player.js` (`ConvolverNode` with `normalize = false` + mock-`AudioContext` pure-JS fallback, optional master `DynamicsCompressorNode` / gain calibration, identical `generateFoleySamples` parity)
  - `src/core/timeline.js` (auto-spatial pan binding on `to`, `set`, `staggerTo`, `sfx`, `_explicitPan` preservation, `bake()` spatial resolution without frame-state corruption, `reverb` graph serialization in `toAudioEventGraph()`)
  - `src/render/headless-renderer.js` & `bin/fremion.js` (optional broadcast mastering `--lufs` / `--true-peak` / `--no-mastering` flags & `renderSceneToMp4` mastering option)
  - `src/index.js` (re-export all new `src/audio/*` public symbols)

**Dependencies:**
- `src/core/{prng,easing,palette,camera,node,timeline,composition}.js`
- `src/audio/{foley,sample-bank,wav-encoder,offline-mixer,webaudio-player,voiceover-adapter}.js`
- `test/{audio.foley,audio.offline-mixer,audio.wav-encoder,audio.webaudio-player,core.timeline,index.barrel}.test.js`

---

## 1. Context & Problem Statement

Fremion Waves 1–3 established a deterministic 48kHz stereo audio layer (`foley.js`, `sample-bank.js`, `wav-encoder.js`, `offline-mixer.js`, `webaudio-player.js`, and `voiceover-adapter.js`). Direct line-by-line inspection of `src/audio/` and `src/core/timeline.js` reveals four architectural gaps preventing broadcast-grade YouTube/cinema production (`WAVE4_DEEP_RESEARCH.md` §4.3):

1. **Limited procedural Foley vocabulary (`src/audio/foley.js`):** Only 7 presets (`whoosh`, `impact`, `subDrop`, `tick`, `click`, `pen`, `chime`) exist today. Documentary, chalk/ink pedagogy, code walkthroughs, and kinetic animation require tactile writing (`chalkStroke`, `chalkErase`, `penSweep`, `paperRustle`, `highlighter`), mechanical optics (`shutterSnap`, `relay`, `latch`, `typewriter`), cinema tension (`whooshSharp`, `boom`, `riser`, `sweepDown`, `tensionPulse`), UI signals (`uiConfirm`, `uiError`, `pop`, `spark`), and telemetry (`glitch`, `staticPop`, `ping`).
2. **Manual stereo panning (`src/core/timeline.js`):** `normalizeSfx()` hardcodes `pan: clamp(sfx.pan ?? 0, -1, 1)` at registration time—erasing whether `pan` was explicitly authored or omitted, and ignoring where a target `Node` is actually projected on screen through `Camera.worldToScreen()` at the moment the cue fires.
3. **Dry flat mix (`src/audio/offline-mixer.js` & `src/audio/webaudio-player.js`):** No deterministic room impulse response generator or convolution reverb bus exists to seat dry procedural Foley and sampled cues in shared acoustic space with identical Node and Browser Studio response.
4. **No ITU-R BS.1770-4 loudness mastering (`src/audio/wav-encoder.js` & `src/audio/offline-mixer.js`):** `OfflineMixer` only applies a `1×` sample-domain `tanh` soft-knee limiter (`ceiling = 0.985`), without K-weighted integrated loudness normalization (`-14.0 LUFS`) or `4×` oversampled inter-sample true-peak limiting (`<= -1.0 dBTP`).

---

## 2. Subtle Codebase & DSP Integration Nuances (Resolved by Design)

Reading `src/audio/*`, `src/core/*`, and `test/audio.*.test.js` identified **six non-obvious constraints** that this ADR resolves explicitly:

| # | Observed Codebase Fact | Architectural Solution in ADR-012 |
|---|---|---|
| **1** | `test/audio.foley.test.js:31` and `test/e2e/tier1/f5-audio-voiceover.e2e.mjs:91` assert exact equality on `FOLEY_PRESETS` (`['whoosh', 'impact', 'subDrop', 'tick', 'click', 'pen', 'chime']`), and `test/audio.foley.test.js:51-52` asserts `left[0] === 0 && left[length - 1] === 0`. | Export `FOLEY_CORE_PRESETS` (exact 7 original presets in original order) and expand `FOLEY_PRESETS` to 28 presets (preserving the 7 core entries as indices `0..6` with **bit-identical** PCM output). Every preset passes `applyEdgeEnvelope` so index `0` and `length - 1` equal `0`. Update the two exact-array assertions in W4-M3 test sweep to verify `FOLEY_CORE_PRESETS` + `FOLEY_PRESETS.length >= 24`. |
| **2** | `test/audio.offline-mixer.test.js:140` asserts `probed.peak > 0.9` on 10× stacked impacts (`-1.0 dBTP` is `0.89125 < 0.9`!), `:193` asserts exact `mixed.left[9600] === 0.25` on a constant DC BGM clip (which K-weighting high-pass rejects as `-Infinity LUFS`!), and `:230` asserts `mixedNan.left[1000] > 0.45`. | `OfflineMixer` defaults `mastering: false` (preserving 100% backward compatibility with all Wave 1–3 tests). Broadcast mastering (`{ targetLufs: -14.0, truePeakDb: -1.0 }`) is activated explicitly via `mastering: true \| { ... }` on `OfflineMixer` / `mixAudioGraph`, or enabled by default in `renderSceneToMp4` (`opts.mastering !== false`) / CLI `--lufs` / `--true-peak`. Furthermore, `masterAudioBuffer` enforces a silence/DC floor (`minLufsGate = -70.0`) so `-Infinity LUFS` signals never trigger division-by-zero or gain explosion. |
| **3** | `WebAudioPlayer` tests (`test/audio.webaudio-player.test.js` & `f5-audio-voiceover.e2e.mjs`) inject minimal `createMockAudioContext()` objects that only implement `createGain()`, `createBuffer()`, and `createBufferSource()` — **not** `createConvolver()`, `createBiquadFilter()`, or `createDynamicsCompressor()`. | `WebAudioPlayer` only constructs a `ConvolverNode` lazily when reverb is actually active on the graph (`graph.reverb` with `preset !== 'none'` or event `reverb > 0`). If `typeof ctx.createConvolver === 'function'`, it uses `ConvolverNode` with **`convolver.normalize = false`** (critical: Web Audio's default `normalize = true` alters IR gain non-deterministically relative to Node); if `createConvolver` is absent (minimal mock context), it falls back cleanly to pure-JS `convolveStereo()` on the send buffer so both real browsers and mocks match `OfflineMixer`. |
| **4** | `test/audio.webaudio-player.test.js:159-161` asserts `impactBuf.getChannelData(0)` is bit-identical to `generateFoleySamples()`. | `WebAudioPlayer` keeps dry event `AudioBuffer`s un-convolved and untouched, routing wet reverb through a parallel send/return bus (`source -> dryGain -> masterGain` and `source -> sendGain -> convolver -> wetGain -> masterGain`). |
| **5** | `Timeline.normalizeSfx()` (`src/core/timeline.js:113,131`) previously coerced missing `sfx.pan` to `0`, erasing whether `pan` was explicit (`{ pan: 0 }`) or omitted. Calling `evaluateTime()` inside `toAudioEventGraph()` after `comp.evaluate(frame)` would mutate node positions if not restored. | Track `_explicitPan: boolean` and `_spatialTarget` on internal `Timeline` SFX records. Resolve `_resolvedPan` inside `Timeline.bake()` (using `evaluateTime(ev.time)` followed by `this._resetAllTargets()`), and if `toAudioEventGraph()` is invoked unbaked, snapshot & restore targets around resolution so `toAudioEventGraph()` never corrupts evaluated scene state. |
| **6** | `OfflineMixer` uses smooth cosine `computeSidechainDuckGain`, whereas `WebAudioPlayer` uses `linearRampToValueAtTime` (verified by `test/audio.webaudio-player.test.js:171-180`). Meanwhile `sample-bank.js` (`transformStereoBuffer`) uses `cos(pan * PI/2)` balance while `foley.js` uses equal-power `cos((pan+1)*PI/4)` / `sin((pan+1)*PI/4)` with exact `0` at hard-L/R (`±1`). | Preserve `foley.js` hard-L/R equal-power panning and `sample-bank.js` stereo-preserving balance untouched; keep `WebAudioPlayer`'s linear duck ramps so existing unit contracts remain green while Foley PCM, spatial pan values, and convolution IRs match 100%. |

---

## 3. Exact Module Contracts & DSP Specifications

### 3.1 `src/audio/foley.js` — 28 Procedural Sound Presets

#### Exports
```js
export const FOLEY_CORE_PRESETS = Object.freeze([
  'whoosh', 'impact', 'subDrop', 'tick', 'click', 'pen', 'chime',
]);

export const FOLEY_PRESETS = Object.freeze([
  // 7 Core (indices 0..6 preserved)
  'whoosh', 'impact', 'subDrop', 'tick', 'click', 'pen', 'chime',
  // Motion & Cinema (4 new)
  'whooshSharp', 'boom', 'riser', 'sweepDown',
  // Tactile Writing, Paper & Ink (5 new)
  'penSweep', 'chalkStroke', 'chalkErase', 'paperRustle', 'highlighter',
  // Mechanical & Optical (4 new)
  'shutterSnap', 'relay', 'latch', 'typewriter',
  // UI, Data & Editorial (4 new)
  'uiConfirm', 'uiError', 'pop', 'spark',
  // Glitch, Telemetry & Stingers (4 new)
  'glitch', 'staticPop', 'ping', 'tensionPulse',
]); // 28 canonical presets

export const FOLEY_CATEGORIES = Object.freeze({
  motion: ['whoosh', 'whooshSharp', 'impact', 'subDrop', 'boom', 'riser', 'sweepDown'],
  tactile: ['pen', 'penSweep', 'chalkStroke', 'chalkErase', 'paperRustle', 'highlighter'],
  mechanical: ['tick', 'click', 'shutterSnap', 'relay', 'latch', 'typewriter'],
  ui: ['chime', 'uiConfirm', 'uiError', 'pop', 'spark'],
  telemetry: ['glitch', 'staticPop', 'ping', 'tensionPulse'],
});

export const FOLEY_ALIASES = Object.freeze({
  chalk: 'pen',
  reveal: 'chime',
  subdrop: 'subDrop',
  sub_drop: 'subDrop',
  whoosh_sharp: 'whooshSharp',
  sweep_down: 'sweepDown',
  sub_boom: 'boom',
  pen_sweep: 'penSweep',
  chalk_stroke: 'chalkStroke',
  chalk_erase: 'chalkErase',
  paper_rustle: 'paperRustle',
  paper: 'paperRustle',
  shutter_snap: 'shutterSnap',
  shutter: 'shutterSnap',
  ui_confirm: 'uiConfirm',
  confirm: 'uiConfirm',
  ui_error: 'uiError',
  error: 'uiError',
  static_pop: 'staticPop',
  static: 'staticPop',
  tension_pulse: 'tensionPulse',
});

export const FOLEY_DEFAULT_DURATIONS = Object.freeze({
  whoosh: 0.36, impact: 0.42, subDrop: 0.85, tick: 0.045, click: 0.035, pen: 0.22, chime: 0.75,
  whooshSharp: 0.22, boom: 1.15, riser: 1.40, sweepDown: 0.48,
  penSweep: 0.38, chalkStroke: 0.28, chalkErase: 0.45, paperRustle: 0.34, highlighter: 0.32,
  shutterSnap: 0.095, relay: 0.065, latch: 0.110, typewriter: 0.080,
  uiConfirm: 0.24, uiError: 0.28, pop: 0.055, spark: 0.18,
  glitch: 0.16, staticPop: 0.075, ping: 0.55, tensionPulse: 0.60,
});

export function resolveFoleyPreset(name) { ... }
export function isFoleyPreset(name) { ... }
export function listFoleyPresets(category = null) { ... }
export function generateFoleySamples(presetOrOpts, maybeParams = {}, maybeSampleRate = 48000) { ... }
```

#### Synthesis Invariants & DSP Recipes
Every synthesizer `synth*(n, sr, pitch, prng)` operates purely on `createPrng(deriveSeed(seed, preset))` (`Mulberry32`), clamps all instantaneous frequencies `< 0.46 * sr`, finishes with `applyEdgeEnvelope(mono, attackSec, releaseSec, sr)` (ensuring `mono[0] === 0` and `mono[n - 1] === 0`), and calls `normalizePeak(mono, targetPeak)` (`0.84..0.94`):

| Preset | Duration | Deterministic DSP Math (`Mulberry32` + SVF / Modal / Envelope) |
|---|---|---|
| `whoosh`..`chime` (7 core) | Existing | **100% bit-identical** to Wave 1–3 implementations (`foley.js:111-292`). |
| `whooshSharp` | `0.22s` | High-Q (`Q = 2.8`) SVF bandpass sweep `(450 + 2950 * sin(pi*u)^0.9) * pitch` + crisp `180Hz` body, envelope `u^0.45 * (1 - u)^2.2`. |
| `boom` | `1.15s` | Sub-sine `f(t) = (28 + 38 * exp(-t / 0.11)) * pitch` (`exp(-t / 0.48)`), 1-pole LP rumble (`180Hz` cutoff), and `tanh(1.3 * x)` harmonic saturation. |
| `riser` | `1.40s` | SVF bandpass sweep `(180 + 3620 * u^2.2) * pitch` (`Q = 2.4`), dual detuned oscillators (`110 -> 440Hz`), accelerating pulse tremolo `0.65 + 0.35 * sin(2*pi * (4*u + 7*u^2) * dur)`, exponential rise `u^1.6`. |
| `sweepDown` | `0.48s` | SVF bandpass descending `3200 -> 160Hz` (`exp(-u * 3)`) + sine glide `220 -> 55Hz`. |
| `penSweep` | `0.38s` | Felt-marker SVF sweep `1600 -> 2800Hz` (`Q = 1.9`) + LP paper friction (`lp = 0.94*lp + 0.06*noise`) modulated by `sin(pi*u)^0.75`. |
| `chalkStroke` | `0.28s` | Dual SVF mineral resonances (`3100Hz` Q=4.5 + `5400Hz` Q=5.0) gated by seeded micro-stutter `0.35 + 0.65 * max(0, sin(2*pi * fStutter * t + ph))` (`fStutter in [65, 95]Hz`) + `420Hz` slate body tap. |
| `chalkErase` | `0.45s` | Broad dual-band felt brush (`950Hz` Q=1.1 + `2600Hz` Q=1.4) shaped by bidirectional double-pass brush envelope `sin(2*pi*u)^2` + soft attack/release. |
| `paperRustle` | `0.34s` | Cascade of 1-pole HP (`x - lp`) + dual SVF (`2200Hz` Q=1.8, `4800Hz` Q=2.2) with seeded sparse burst amplitude modulation (`lpBurst`). |
| `highlighter` | `0.32s` | Warm mid-band (`1250Hz`, Q=2.4) + subtle harmonic squeak (`2950Hz * pitch`, amp `0.08`) under smooth cosine arch `sin(pi*u)^0.8`. |
| `shutterSnap` | `0.095s` | Dual-curtain transient: primary curtain at `t = 0` (`2800Hz` SVF + `1450Hz` damped ring) + secondary curtain at `t1 = 0.028s` (`2100Hz` SVF + `920Hz` body thump, amp `0.72`). |
| `relay` | `0.065s` | Electromagnetic coil drop `900 -> 320Hz` (`t < 0.015s`) + `3800Hz` metallic contact ping + bounce tap at `t = 0.012s`. |
| `latch` | `0.110s` | Detent body thud (`190Hz * pitch`, `exp(-t/0.014)`) followed at `t = 0.022s` by crisp pawl modal pair (`2600Hz`, `5100Hz`). |
| `typewriter` | `0.080s` | Platen thud (`480Hz`, `exp(-t/0.010)`) + typebar ring (`3200Hz`, `exp(-t/0.008)`) + spring return tick at `t = 0.032s` (amp `0.38`). |
| `uiConfirm` | `0.24s` | Two-note ascending fifth (`523.25Hz` at `t=0`, `783.99Hz` at `t=0.065s`, scaled by `pitch`) pure sine + `2×` soft overtone (`0.14` amp). |
| `uiError` | `0.28s` | Restrained editorial double-tap (`330Hz` at `t=0`, `233.08Hz` at `t=0.075s`, scaled by `pitch`) damped sine (`exp(-t_local/0.055)`). |
| `pop` | `0.055s` | Upward pitch-chirp sine `(280 + 400 * (1 - exp(-t/0.006))) * pitch` with `exp(-t/0.011)` decay. |
| `spark` | `0.18s` | HF noise sweep (`4200 -> 1400Hz` SVF Q=2.5) + FM metallic ping `sin(2*pi*1760*t + 1.4*sin(2*pi*880*t)*exp(-t/0.02))`. |
| `glitch` | `0.16s` | Deterministic `Mulberry32` sample-and-hold stutter (`holdSamples = prng.int(8, 48)`), `1200Hz * pitch` ring-mod burst, and `tanh(1.6 * x)`. |
| `staticPop` | `0.075s` | Seeded sparse impulses (`prng.next() < 0.018 ? prng.float(-1, 1) : 0`) filtered through `3200Hz` SVF + `180Hz` subtle thump. |
| `ping` | `0.55s` | Sonar sine `1320Hz * pitch` + `2640Hz * pitch` shimmer (`0.12` amp) with `exp(-t/0.16)` tail. |
| `tensionPulse` | `0.60s` | Editorial heartbeat double-thump (`t = 0` amp `1.0`, `t = 0.18s` amp `0.68`) at `68Hz * pitch` + `136Hz` second harmonic (`0.22` amp). |

#### Loud Error Conditions (`foley.js`)
- `generateFoleySamples`: throws `RangeError` on unknown `preset`, non-finite/non-positive `sampleRate`, or invalid `duration <= 0`.
- `listFoleyPresets(category)`: returns `FOLEY_PRESETS` copy if `category == null`, or throws `RangeError` on unknown `category`.

---

### 3.2 `src/audio/spatial.js` + `src/core/timeline.js` — Auto-Spatial Stereo Panning

#### Exports (`src/audio/spatial.js`)
```js
export const DEFAULT_MAX_AUTO_PAN = 0.85;

/**
 * Project a Node or { x, y } point through Camera.worldToScreen() / getScreenBounds()
 * and map horizontal screen position to stereo pan in [-maxPan, maxPan].
 */
export function computeSpatialPan(target, camera = null, opts = {}) { ... }

/**
 * Resolve effective pan for an SFX event, honoring explicit numeric `pan` overrides.
 */
export function resolveEventSpatialPan(ev, camera = null, opts = {}) { ... }
```

#### Exact Spatial Math (`computeSpatialPan`)
Given `target`, `camera`, and `opts = { width = LAYOUT.width, height = LAYOUT.height, t = 0, maxPan = DEFAULT_MAX_AUTO_PAN }`:
1. Validate `width` (`> 0`, finite) and `maxPan` (`(0, 1]`, finite) — throw `RangeError` otherwise.
2. If `target == null`, return `0`.
3. Determine horizontal screen center `screenX`:
   - If `typeof target.getScreenBounds === 'function'`:
     `const b = target.getScreenBounds(camera, width, height, t);`
     If `b && Number.isFinite(b.x) && Number.isFinite(b.width) && (b.width > 0 || b.height > 0)`:
     `screenX = b.x + b.width * 0.5;`
   - Else if `typeof target.getWorldPosition === 'function'`:
     `const wp = target.getWorldPosition();`
     `const parallax = typeof target.getEffectiveParallax === 'function' ? target.getEffectiveParallax() : (target.parallax ?? 1);`
     `screenX = camera ? camera.worldToScreen(wp.x, wp.y, width, height, t, parallax).x : width * 0.5 + wp.x;`
   - Else if `Number.isFinite(target.x)`:
     `const wy = Number.isFinite(target.y) ? target.y : 0;`
     `const parallax = target.parallax ?? 1;`
     `screenX = camera ? camera.worldToScreen(target.x, wy, width, height, t, parallax).x : width * 0.5 + target.x;`
   - Else return `0`.
4. Map `screenX` to normalized stereo pan:
   $$\text{pan} = \operatorname{clamp}\!\left(\frac{\text{screenX} - W / 2}{W / 2},\; -\text{maxPan},\; +\text{maxPan}\right)$$
   If `!Number.isFinite(pan)`, return `0`.

*Sanity examples at `W = 1920`, `maxPan = 0.85` (center camera `x = 0, zoom = 1`):*
- Center (`screenX = 960`, world `x = 0`) $\rightarrow \text{pan} = 0$.
- Left third (`screenX = 320`, world `x = -640`) $\rightarrow \text{pan} = -0.6667$.
- Far right (`screenX = 1920`, world `x = +960`) $\rightarrow \text{pan} = +0.85$ (never hard-panned `±1.0` automatically so mono/headphone listening retains center energy).

#### `Timeline` Wiring (`src/core/timeline.js`)
1. `new Timeline(opts = {})` adds:
   - `this.width = opts.width ?? LAYOUT.width;`
   - `this.height = opts.height ?? LAYOUT.height;`
   - `this.autoSpatialPan = opts.autoSpatialPan ?? true;`
   - `this.maxAutoPan = clamp(opts.maxAutoPan ?? DEFAULT_MAX_AUTO_PAN, 0, 1);`
   - `this.reverb = opts.reverb ?? null;` (`setReverb(config)` helper sets/validates graph-level reverb config and marks `this._baked = false`).
2. `normalizeSfx(sfx, startTime, duration, label, fallbackSeed, spatialTarget = null)`:
   - Detects explicit override: `const hasExplicitPan = typeof sfx === 'object' && sfx !== null && sfx.pan !== undefined && sfx.pan !== null;`
   - Stores:
     - `pan: hasExplicitPan ? clamp(Number.isFinite(sfx.pan) ? sfx.pan : 0, -1, 1) : 0`
     - `_explicitPan: hasExplicitPan`
     - `_spatialTarget: (typeof sfx === 'object' && sfx?.target !== undefined) ? sfx.target : spatialTarget`
     - `_autoPan: typeof sfx === 'object' && sfx?.autoPan !== undefined ? Boolean(sfx.autoPan) : true`
     - `_panAt: typeof sfx === 'object' && sfx?.panAt ? sfx.panAt : 'event'` (`'event' | 'mid' | 'end'`)
     - `reverb: typeof sfx === 'object' && Number.isFinite(sfx?.reverb) ? clamp(sfx.reverb, 0, 1) : undefined`
     - `_tweenStart: startTime`, `_tweenDuration: duration` (for `'mid'`/`'end'` evaluation).
3. Target binding across `Timeline` methods:
   - `to(target, props, opts)`: passes `opts.autoPan === false ? null : target` into `normalizeSfx`.
   - `set(target, props, opts)`: passes `opts.autoPan === false ? null : target` into `normalizeSfx`.
   - `staggerTo(targets, ...)`: delegates per target to `to()`, binding each item's own `target` automatically.
   - `impact(camera, opts)`: passes `spatialTarget = null` unless `opts.sfx?.target` is explicitly supplied (camera shake itself stays centered at `pan = 0`).
   - `sfx(cue, time)`: binds `cue?.target ?? null`.
4. **Zero-Side-Effect Resolution in `Timeline.bake()` & `toAudioEventGraph()`:**
   - Inside `Timeline.bake()`, after precomputing `_ops` and `_resolvedFrom`, call `this._resolveSpatialPanEvents()` **before** the final `this._resetAllTargets()`!
   - `_resolveSpatialPanEvents()`:
     - Selects `const cam = this._cameras.values().next().value ?? null;`
     - For each `ev` in `this.sfxEvents`:
       - If `ev._explicitPan || !this.autoSpatialPan || !ev._autoPan || !ev._spatialTarget`: `ev._resolvedPan = ev.pan;`
       - Else compute `sampleTime = ev._panAt === 'mid' ? ev._tweenStart + ev._tweenDuration * 0.5 : ev._panAt === 'end' ? ev._tweenStart + ev._tweenDuration : ev.time;`
       - Call `this._evaluateOpsAt(sampleTime)` (internal body of `evaluateTime` without recursive `bake()`), then compute `ev._resolvedPan = computeSpatialPan(ev._spatialTarget, cam, { width: this.width, height: this.height, t: sampleTime, maxPan: this.maxAutoPan })`.
     - Finally `this._resetAllTargets()` restores clean t=0 state!
   - In `Timeline.toAudioEventGraph()`:
     - If `!this._baked`, calls `this.bake()`.
     - Emits `pan: ev._explicitPan ? ev.pan : (ev._resolvedPan ?? ev.pan)` in `sfxEvents`, plus `reverb: ev.reverb` when defined and `reverb: this.reverb` at graph root when defined.
     - Note: Calling `toAudioEventGraph()` after `comp.evaluate(frame)` never mutates any live node because `this._baked` is already `true`!

---

### 3.3 `src/audio/reverb.js` — Deterministic Room Reverb Convolution & WebAudio Parity

#### Exports (`src/audio/reverb.js`)
```js
export const REVERB_PRESETS = Object.freeze(['none', 'studio', 'room', 'hall', 'plate']);

export const REVERB_PRESET_CONFIGS = Object.freeze({
  none:   { durationSec: 0,    decay: 1,   preDelaySec: 0,     dampingHz: 20000, earlyReflections: 0,  stereoWidth: 0,    defaultWet: 0 },
  studio: { durationSec: 0.28, decay: 3.8, preDelaySec: 0.008, dampingHz: 6500,  earlyReflections: 6,  stereoWidth: 0.45, defaultWet: 0.14 },
  room:   { durationSec: 0.55, decay: 3.0, preDelaySec: 0.014, dampingHz: 5200,  earlyReflections: 8,  stereoWidth: 0.65, defaultWet: 0.18 },
  hall:   { durationSec: 1.25, decay: 2.2, preDelaySec: 0.024, dampingHz: 4200,  earlyReflections: 12, stereoWidth: 0.85, defaultWet: 0.24 },
  plate:  { durationSec: 0.85, decay: 2.8, preDelaySec: 0.004, dampingHz: 7800,  earlyReflections: 4,  stereoWidth: 0.75, defaultWet: 0.20 },
});

export function generateImpulseResponse(opts = {}) { ... }
// Returns { left: Float32Array, right: Float32Array, sampleRate, channels: 2, preset, durationSec, decay, seed }

export function convolveStereo(dry, ir, opts = {}) { ... }
// Returns { left: Float32Array, right: Float32Array, sampleRate, channels: 2 }

export function applyConvolutionReverb(input, opts = {}) { ... }
// Returns { left: Float32Array, right: Float32Array, sampleRate, channels: 2, ir }
```

#### Impulse Response Generation (`generateImpulseResponse`)
1. **Validation (Loud Errors):**
   - `preset` (default `'room'`): if not in `REVERB_PRESETS`, throw `RangeError(\`Unknown reverb preset: ${preset}\`)`.
   - `sampleRate` (default `48000`): if `!Number.isFinite(sampleRate) || sampleRate <= 0`, throw `RangeError`. Clamp `[8000, 192000]` after validation or require valid finite rate.
   - `durationSec` (if defined): if `!Number.isFinite(durationSec) || durationSec < 0 || durationSec > 10`, throw `RangeError`.
   - `decay` (if defined): if `!Number.isFinite(decay) || decay <= 0`, throw `RangeError`.
2. **Preset `'none'` or `durationSec === 0`:** Returns `{ left: new Float32Array(1), right: new Float32Array(1), sampleRate, channels: 2, preset, durationSec: 0, decay, seed }` (single `[0]` sample; convolution bypasses cleanly).
3. **Deterministic Synthesis (`Mulberry32`):**
   - `prng = createPrng(deriveSeed(seed >>> 0, \`reverb_ir_${preset}\`))`.
   - `totalSamples = Math.max(1, Math.round(dur * sampleRate))`.
   - `preDelaySamples = Math.min(totalSamples - 1, Math.round(preDelaySec * sampleRate))`.
   - **Late Diffusion Tail (`i >= preDelaySamples`):**
     - Normalized tail coordinate $u = (i - \text{preDelaySamples}) / \max(1, \text{totalSamples} - 1 - \text{preDelaySamples})$.
     - Exponential decay envelope $e(u) = \exp(-\text{decay} \cdot u)$ multiplied by `2ms` cosine attack ramp and `15ms` cosine tail fade-out (ensuring exact `0` at `totalSamples - 1`).
     - Mid/Side Gaussian noise (`m = prng.gaussian(0, 1)`, `s = prng.gaussian(0, 1)`):
       `rawL = m + stereoWidth * s`, `rawR = m - stereoWidth * s`.
     - 1-pole low-pass air damping filter per channel:
       $a = \exp(-2\pi \cdot f_{\text{damp}} / f_s)$, $y[n] = (1 - a)x[n] + a\,y[n - 1]$.
   - **Early Reflections (`earlyReflections` taps):**
     - Deterministic taps distributed across `[max(1, floor(preDelaySamples * 0.4)), min(totalSamples - 1, round(0.06 * sampleRate))]` with decaying tap gain `0.55 * (1 - k / (K + 1))` and seeded L/R stereo jitter.
   - **L2 Energy Normalization:**
     - Compute $E = \sqrt{\frac{1}{2}\sum_{i=0}^{N-1} (h_L[i]^2 + h_R[i]^2)}$.
     - Scale $h_L, h_R$ by `TARGET_IR_RMS_ENERGY / E` (`TARGET_IR_RMS_ENERGY = 0.35`) so every preset produces consistent calibrated wet loudness regardless of duration or damping.

#### Deterministic Partitioned Overlap-Add FFT Convolution (`convolveStereo`)
- Uses **Uniformly Partitioned Overlap-Add (UPOLS)** with fixed block size $B = 2048$ and radix-2 FFT size $N = 4096$:
  - Precomputes `cos`/`sin` twiddle tables of size $N/2$ in `Float64Array` (zero external deps, deterministic IEEE-754 arithmetic).
  - Splits IR channel $h$ into $P = \lceil M / B \rceil$ zero-padded FFT spectra $H_0 \dots H_{P-1}$ of length $N$.
  - Maintains a circular frequency-domain delay line (FDL) of the last $P$ input block spectra $X_{k}, X_{k-1}, \dots, X_{k-P+1}$.
  - For each input block $k$ of length $B$ (zero-padded to $N$):
    1. Forward FFT $X_k = \operatorname{FFT}(x_k)$.
    2. Frequency-domain MAC: $Y_k[\omega] = \sum_{p=0}^{P-1} X_{k-p}[\omega] \cdot H_p[\omega]$.
    3. Inverse FFT $y_k = \operatorname{IFFT}(Y_k)$ and overlap-add $y_k[0..N-1]$ into output buffer at offset $k \cdot B$.
- Truncates to `dry.left.length` by default (or `dry.left.length + ir.left.length - 1` when `opts.preserveTail === true`).
- Complexity: $O(L \cdot (\log N + P))$ — processes 60 seconds of 48kHz stereo (`2.88M` samples) with a `0.55s` IR (`P = 13`) in `< 100ms` in Node.js!

#### `OfflineMixer` & `WebAudioPlayer` Send/Return Reverb Bus Parity
- **Graph Schema Extension (`AudioEventGraph`):**
  - Optional `graph.reverb`: `{ preset: 'studio' | 'room' | 'hall' | 'plate' | 'none', wet?: number, dry?: number, durationSec?: number, decay?: number, seed?: number }`
  - Optional `sfxEvents[i].reverb` / `voiceTracks[i].reverb` / `bgmTracks[i].reverb`: send amount in `[0, 1]` (defaults: when `graph.reverb` is active with `preset !== 'none'`, SFX send defaults to `1.0` unless overridden, while Voice/BGM send defaults to `0.0` so narration stays dry and intelligible unless explicitly routed!).
- **`OfflineMixer` Implementation:**
  - Accumulates `(dryL, dryR)` as today, and when `graph.reverb?.preset && graph.reverb.preset !== 'none'` (or any event specifies `reverb > 0`), additionally accumulates `(sendL, sendR)` weighted by `eventSend`.
  - Generates `ir = generateImpulseResponse({ ...graph.reverb, sampleRate })`, computes `wetBuf = convolveStereo({ left: sendL, right: sendR, sampleRate }, ir)`, and combines:
    `mixL[i] = dryL[i] * dryGain + wetBuf.left[i] * wetGain` (default `dryGain = graph.reverb?.dry ?? 1.0`, `wetGain = graph.reverb?.wet ?? presetConfig.defaultWet`).
- **`WebAudioPlayer` Parity:**
  - Only initializes reverb bus when `graph.reverb?.preset && graph.reverb.preset !== 'none'` or an event has `reverb > 0`.
  - If `typeof this.ctx.createConvolver === 'function'`:
    - Creates `convolver = ctx.createConvolver()`, **sets `convolver.normalize = false`** (mandatory so Web Audio does not apply its built-in RMS/gain rescaling!), assigns `convolver.buffer = populateAudioBuffer(ctx, ir)`.
    - Connects `dryBus -> masterGain` (`dryGain`) and `sendBus -> convolver -> wetBus -> masterGain` (`wetGain`).
    - Routes each source via `source -> srcDryGain -> dryBus` and (if `eventSend > 0`) `source -> srcSendGain -> sendBus`.
  - If `typeof this.ctx.createConvolver !== 'function'` (e.g., headless mock `AudioContext` in tests):
    - Falls back cleanly to pure-JS `applyConvolutionReverb` on individual active cues using the exact same `ir` and `dry`/`wet` gains, preserving zero-crash compatibility with existing minimal mocks!

---

### 3.4 `src/audio/loudness.js` & `src/audio/wav-encoder.js` — ITU-R BS.1770-4 Mastering (`-14 LUFS`, `-1.0 dBTP`)

#### Exports (`src/audio/loudness.js`)
```js
export const DEFAULT_TARGET_LUFS = -14.0;
export const DEFAULT_TRUE_PEAK_DB = -1.0;

export const K_WEIGHTING_48K = Object.freeze({
  stage1: Object.freeze({
    b0: 1.53512485958697, b1: -2.69169618940638, b2: 1.19839281085285,
    a0: 1.0,              a1: -1.69065929318241, a2: 0.73248077421585,
  }),
  stage2: Object.freeze({
    b0: 1.0, b1: -2.0,              b2: 1.0,
    a0: 1.0, a1: -1.99004745483398, a2: 0.99007225036621,
  }),
});

export function computeKWeightingCoeffs(sampleRate = 48000) { ... }
export function applyKWeighting(input, opts = {}) { ... }
export function measureLoudnessLufs(input, opts = {}) { ... }
export function measureTruePeak(input, opts = {}) { ... }
export function applyTruePeakLimiter(input, opts = {}) { ... }
export function masterAudioBuffer(input, opts = {}) { ... }
```

#### 1. ITU-R BS.1770-4 2-Stage K-Weighting Filter
- **At `sampleRate === 48000`:** Uses `K_WEIGHTING_48K` exact IEEE-754 coefficients above.
- **At general `sampleRate != 48000`** (validated finite `> 0`, throws `RangeError` otherwise):
  - **Stage 1 (Pre-filter High-Shelf):** Analog prototype parameters `f0 = 1681.974450955533 Hz`, `G = 3.999843853973347 dB`, `Q = 0.7071752369554196`:
    $$V_h = 10^{G/20},\quad V_b = V_h^{0.4996667741545416},\quad K = \tan\!\left(\frac{\pi f_0}{f_s}\right),\quad a_0 = 1 + \frac{K}{Q} + K^2$$
    $$b_0 = \frac{V_h + V_b \frac{K}{Q} + K^2}{a_0},\quad b_1 = \frac{2(K^2 - V_h)}{a_0},\quad b_2 = \frac{V_h - V_b \frac{K}{Q} + K^2}{a_0}$$
    $$a_1 = \frac{2(K^2 - 1)}{a_0},\quad a_2 = \frac{1 - \frac{K}{Q} + K^2}{a_0}$$
  - **Stage 2 (RLB High-Pass):** Analog prototype parameters `f0 = 38.13547087602444 Hz`, `Q = 0.5003270373238773`:
    $$K = \tan\!\left(\frac{\pi f_0}{f_s}\right),\quad a_0 = 1 + \frac{K}{Q} + K^2$$
    $$b_0 = 1.0,\quad b_1 = -2.0,\quad b_2 = 1.0,\quad a_1 = \frac{2(K^2 - 1)}{a_0},\quad a_2 = \frac{1 - \frac{K}{Q} + K^2}{a_0}$$
- **Filtering Topology:** Direct Form II Transposed (`Float64` state `z1, z2`) applied sequentially Stage 1 $\rightarrow$ Stage 2 per channel, sanitizing non-finite input samples to `0`.

#### 2. 400ms Gated Integrated Loudness (`measureLoudnessLufs`)
- Window size $N_g = \max(1, \operatorname{round}(0.400 \cdot f_s))$ (`19200` at 48kHz); hop size $N_{\text{hop}} = \max(1, \operatorname{round}(0.100 \cdot f_s))$ (`4800` at 48kHz, 75% overlap).
- If `totalFrames < N_g`, evaluates 1 block over `[0, totalFrames)` so short SFX/test buffers produce valid measurements.
- For each block $j$ starting at $k = j \cdot N_{\text{hop}}$:
  $$z_{j,c} = \frac{1}{N_g} \sum_{n=k}^{k+N_g-1} y_c[n]^2,\qquad l_j = -0.691 + 10 \log_{10}\!\left(z_{j,L} + z_{j,R}\right)$$
  (where for mono input `z_{j,R}` is omitted — i.e., `G_L = 1` without artificially doubling mono power `+3 dB`, OR explicitly accepts `channels = 1` vs `2`: for mono `sum = z_{j,L}`, for stereo `sum = z_{j,L} + z_{j,R}`).
- **Double-Stage Gating (ITU-R BS.1770-4 §3):**
  1. **Absolute Gate ($\Gamma_a = -70.0\text{ LKFS}$):** $J_a = \{ j : l_j > -70.0 \}$. If $|J_a| = 0$, return `integratedLufs = -Infinity`.
  2. **Relative Gate ($\Gamma_r = L_a - 10.0$):**
     $$L_a = -0.691 + 10 \log_{10}\!\left(\frac{1}{|J_a|}\sum_{j \in J_a} \sum_c z_{j,c}\right),\qquad J_r = \{ j \in J_a : l_j > L_a - 10.0 \}$$
     If $|J_r| = 0$, return `integratedLufs = -Infinity`.
  3. **Integrated Loudness:**
     $$L_K = -0.691 + 10 \log_{10}\!\left(\frac{1}{|J_r|}\sum_{j \in J_r} \sum_c z_{j,c}\right)$$
- Returns:
  ```js
  {
    integratedLufs,   // number (or -Infinity if silent)
    ungatedLufs,      // number (or -Infinity)
    momentaryMaxLufs, // max l_j across blocks
    samplePeak,       // linear 1x peak
    samplePeakDbfs,   // 20 * log10(samplePeak)
    truePeak,         // 4x oversampled linear true peak
    truePeakDbtp,     // 20 * log10(truePeak)
    blockCount,
    gatedBlockCount,
    sampleRate,
  }
  ```

#### 3. 4× Oversampled True-Peak Meter & Limiter (`measureTruePeak`, `applyTruePeakLimiter`)
- **4× Polyphase Windowed-Sinc / BS.1770-4 Annex 2 Interpolator:**
  - Uses a 48-tap 4× oversampling low-pass FIR filter decomposed into 4 polyphase branches of 12 taps each (`phases p = 0, 1, 2, 3`):
    - Phase `p = 0`: exact original sample $x[n]$ (unit impulse at tap index `5`).
    - Phases `p = 1, 2, 3`: 12-tap Blackman-Harris / Kaiser ($\beta = 6.5$) windowed-sinc kernel centered at fractional offset $+p/4$, each branch normalized so $\sum_{m=0}^{11} c_p[m] = 1.0$.
  - Zero-pads boundaries (`x[i] = 0` for `i < 0` or `i >= len`), evaluating $|x_{4\times}[4n + p]|$ for all $n \in [0, N-1], p \in \{0..3\}$ to capture inter-sample peaks (e.g., `fs/4` sine phase-shifted by $\pi/4$ whose `1×` peak is $1/\sqrt{2} \approx -3.01\text{ dBFS}$ while its `4×` true peak is $1.0 = 0\text{ dBTP}$).
- **Coupled Stereo Lookahead True-Peak Limiter (`applyTruePeakLimiter`):**
  - Target linear ceiling: $C = 10^{\text{truePeakDb} / 20}$ (for `-1.0 dBTP`, $C \approx 0.8912509381$).
  - Soft-knee threshold $T = C \cdot 10^{-\text{kneeDb} / 20}$ (default `kneeDb = 1.5`, so $T \approx 0.7498$).
  - **Algorithm:**
    1. Measure `4×` per-frame true-peak envelope $e[n] = \max_{p \in \{0..3\}} \max(|x_{L,4\times}[4n+p]|, |x_{R,4\times}[4n+p]|)$.
    2. Compute instantaneous desired stereo-linked gain $g_{\text{req}}[n]$:
       - If $e[n] \le T$: $g_{\text{req}}[n] = 1.0$.
       - If $e[n] > T$: smooth soft-knee compression $e_{\text{comp}} = T + (C - T) \tanh\!\left(\frac{e[n] - T}{C - T}\right)$ capped strictly $\le C \cdot 0.999$, yielding $g_{\text{req}}[n] = e_{\text{comp}} / e[n]$.
    3. **Deterministic Lookahead + Attack/Release Smoothing:**
       - Backward lookahead minimum-hold over `lookaheadSamples = round(0.002 * sr)` (plus FIR half-support `6` samples) so gain dips smoothly *before* the inter-sample peak arrives (`g_la[n] = min_{k in [n, n + L]} g_req[k]`).
       - Forward exponential release (`tauRelease = 0.050s`, `aRel = exp(-1 / (tauRelease * sr))`): $g[n] = \min(g_{\text{la}}[n],\; g_{\text{la}}[n] + (g[n-1] - g_{\text{la}}[n]) \cdot a_{\text{rel}})$ with symmetrical `0.8ms` attack smoothing bounded $\le g_{\text{la}}[n]$.
    4. Apply coupled gain: `outL[n] = xL[n] * g[n]`, `outR[n] = xR[n] * g[n]` (preserving exact L/R stereo panning image!).
    5. **Verify-and-Trim Safeguard (up to 2 passes):** Re-run `measureTruePeak` on `(outL, outR)`. If localized gain modulation causes any residual `4×` inter-sample peak $> C$, apply a smooth localized ceiling trim `min(1, C * 0.999 / localPeak)` so `measureTruePeak(out).truePeak <= C` (`<= -1.0 dBTP`) is **mathematically guaranteed**.

#### 4. Mastering Pipeline (`masterAudioBuffer`) & `OfflineMixer` / `wav-encoder.js` Integration
- **`masterAudioBuffer(input, opts = {})`:**
  - Defaults: `targetLufs = -14.0`, `truePeakDb = -1.0`, `maxGainDb = 24.0`, `minLufsGate = -70.0`, `inPlace = false`.
  - Validates finite `targetLufs` (`<= 0`, `> -70`), `truePeakDb` (`<= 0`, `>= -30`), `maxGainDb` (`>= 0`) — throws `RangeError` on invalid bounds.
  - Steps:
    1. `before = measureLoudnessLufs(input)`.
    2. If `!Number.isFinite(before.integratedLufs) || before.integratedLufs <= minLufsGate`, `appliedGainDb = 0` (silent or DC-only buffer is not amplified).
    3. Else `appliedGainDb = clamp(targetLufs - before.integratedLufs, -60, maxGainDb)`; scale L/R by `Math.pow(10, appliedGainDb / 20)`.
    4. Run `applyTruePeakLimiter({ left, right, sampleRate }, { truePeakDb, inPlace: true })`.
    5. `after = measureLoudnessLufs({ left, right, sampleRate })`.
    6. Return `{ left, right, sampleRate, channels: 2, appliedGainDb, before, after }`.
- **`OfflineMixer` (`src/audio/offline-mixer.js`):**
  - Constructor accepts `mastering: opts.mastering ?? false` (`false` default preserves 100% Wave 1–3 test compatibility; `true` resolves to `{ targetLufs: -14.0, truePeakDb: -1.0 }`; object merges overrides).
  - `mix(graphOrTimeline, opts = {})`:
    - Step 4: If `mastering` is enabled (`opts.mastering ?? this.mastering`), runs `masterAudioBuffer({ left: mixLeft, right: mixRight, sampleRate }, { ...masterCfg, inPlace: true })` and encodes WAV with `applyLimiter: false, ceiling: DEFAULT_MIXER_CEILING` (since `truePeakDb <= -1.0 dBTP` $\approx 0.8913 < 0.985$ guarantees zero Int16 clipping!).
    - Otherwise runs existing `applyMasterLimiter(..., { threshold, ceiling })` unchanged.
    - Attaches `loudness: masteringReport` (`{ appliedGainDb, before, after }` or `null`) on the returned mix result.
- **`wav-encoder.js` (`encodeWav`):**
  - Preserves existing signature `encodeWav(input, opts = {})`. Adds optional `opts.mastering` (boolean or `{ targetLufs, truePeakDb }`) which delegates to `masterAudioBuffer` when explicitly enabled while keeping `applyLimiter: true`, `threshold = 0.85`, `ceiling = 1.0` defaults untouched.
- **Headless Render & CLI (`src/render/headless-renderer.js`, `bin/fremion.js`):**
  - `mixSceneAudioToWav` / `renderSceneToMp4` supports `mastering: opts.mastering ?? false` (`false` default preserves Wave 1–3 render/test compatibility; passing `mastering: true`, `--mastering`, `--lufs <dB>`, or `--true-peak <dB>` activates `{ targetLufs: -14.0, truePeakDb: -1.0 }` broadcast mastering), and CLI `fremion render` exposes `--lufs <dB>`, `--true-peak <dB>`, `--reverb <preset>`, `--mastering`, and `--no-mastering`.

---

## 4. Constitutional Laws 1–6 & Browser-Safety Checklist

- [x] **Law 1 (Determinism):** Zero `Math.random()`, `Date.now()`, or global counters across `src/audio/{foley,spatial,reverb,loudness}.js`. All Foley synthesis & Reverb IR generation derive strictly from `createPrng(deriveSeed(...))` (`Mulberry32`). FFT convolution and BS.1770-4 biquads are 100% pure IEEE-754 deterministic.
- [x] **Law 2 (Loud Failures):** Unknown Foley preset / category, unknown reverb preset, invalid `durationSec`/`decay`/`sampleRate`/`maxPan`/`targetLufs`/`truePeakDb` throw explicit `RangeError` or `TypeError`.
- [x] **Law 5 (`OfflineMixer` <-> `WebAudioPlayer` Parity):** Both consume identical `AudioEventGraph` (`sfxEvents` with resolved spatial `pan` and `reverb` send, `reverb` room config), invoke identical `generateFoleySamples()` PCM math, and share identical IR energy via `ConvolverNode.normalize = false` (or pure-JS `convolveStereo` fallback in minimal mock contexts).
- [x] **Law 6 (Browser-Safe ESM & Barrel):** `src/audio/{spatial,reverb,loudness}.js` contain **zero** `node:*` imports, **zero** `src/render/*` or `src/studio/*` imports, and are re-exported cleanly via `src/index.js`.
- [x] **Privacy Boundary:** Zero hardcoded personal paths, personal voice IDs, or private external TTS engine names anywhere in `src/audio/` or `docs/adr/012-broadcast-audio-spatial-soundscape.md`.

---

## 5. Explicit W4-M3 Verification & Test Plan

### 5.1 Unit & Integration Tests (`node --test`)
1. `test/audio.foley.test.js`:
   - Update exact 7-preset check to assert `FOLEY_CORE_PRESETS` (7 items) + `FOLEY_PRESETS.length >= 24` (`28` presets), `FOLEY_CATEGORIES`, `listFoleyPresets()`, and all new `FOLEY_ALIASES`.
   - Loop over all 28 presets verifying non-silence (`rms > 1e-3`), zero-click boundary envelopes (`left[0] === 0 && left[length - 1] === 0`), `Mulberry32` determinism across seeds, pitch monotonicity, and zero `Math.random()` / static `node:*` imports across `src/audio/*`.
2. `test/audio.spatial.test.js`:
   - `computeSpatialPan` at left edge, center, right edge, zoomed/panned `Camera`, HUD (`parallax: 0`), `VectorPath` with non-zero local bounds, and `maxPan = 0.85` clamping.
   - `Timeline.to`, `Timeline.staggerTo`, and `Timeline.sfx` auto-panning end-to-end into `toAudioEventGraph()` AND `OfflineMixer` stereo channel balance (`rms(L) > rms(R)` for left nodes, `rms(R) > rms(L)` for right nodes).
   - Verify explicit `pan: 0` / `pan: -0.5` overrides are never clobbered by auto-spatial panning, and `toAudioEventGraph()` preserves prior `Timeline.evaluate()` target state.
3. `test/audio.reverb.test.js`:
   - `generateImpulseResponse` determinism per `seed` & `preset` (`studio`, `room`, `hall`, `plate`, `none`), `RangeError` on invalid preset/duration/decay.
   - `convolveStereo` UPOLS FFT impulse invariance (convolving unit impulse `[1, 0, ...]` returns exact IR `h[n]` within `< 1e-6` float tolerance!) and `applyConvolutionReverb` energy conservation.
   - `OfflineMixer` <-> `WebAudioPlayer` reverb parity test (both with `createConvolver` mock checking `normalize === false` and without `createConvolver` verifying pure-JS fallback).
4. `test/audio.loudness.test.js`:
   - `computeKWeightingCoeffs(48000)` matches exact `K_WEIGHTING_48K` constants; 1 kHz full-scale stereo sine measures ITU-R BS.1770-4 gated loudness `~0.00 LUFS` within `±0.05 LU` (Stage 1 K-weighting shelf adds `+0.69 dB` at 1 kHz, canceling the `-0.691` offset; a `100 Hz` `0 dBFS` stereo sine reads `~-0.69 LUFS`); 400ms gating ignores quiet `-75 LUFS` pauses when louder speech exists; DC signal returns `-Infinity LUFS` without `NaN`.
   - `measureTruePeak` detects inter-sample `+3.0 dB` overshoot on a `45°`-shifted `12kHz` (`fs/4`) sine (`samplePeak = 0.707`, `truePeak >= 0.99`).
   - `masterAudioBuffer` normalizes speech/SFX mixtures to `-14.0 ± 0.15 LUFS` and enforces `truePeakDbtp <= -1.0 dBTP` (`<= 0.8913` linear) with `0` Int16 clipping.
5. `test/audio.offline-mixer.test.js` & `test/audio.webaudio-player.test.js` & `test/index.barrel.test.js`:
   - Verify existing Wave 1–3 tests remain 100% green with default `mastering: false`; add explicit `mastering: true` test on `OfflineMixer` verifying `-14 LUFS` & `-1.0 dBTP` WAV output.
   - Update `test/index.barrel.test.js` expected module count (`+3` audio modules) and assert browser-safety static graph passes 100%.

### 5.2 Opaque-Box E2E Verification (`npm run test:e2e`)
1. Update `test/e2e/tier1/f5-audio-voiceover.e2e.mjs:91-94` to assert `FOLEY_CORE_PRESETS` and `FOLEY_PRESETS.length >= 24`, testing all 28 presets through `OfflineMixer` + `WebAudioPlayer`.
2. Add `test/e2e/tier1/w4-broadcast-audio.e2e.mjs` (or extend `f5`):
   - Render a multi-node animated scene with left/right `Timeline.staggerTo` spatial SFX, `room` convolution reverb, voiceover ducking, and `mastering: { targetLufs: -14.0, truePeakDb: -1.0 }` to WAV & MP4 (`renderSceneToMp4`).
   - Demux audio from MP4 via FFmpeg to 48kHz WAV (`probeMp4` + `parseWav`), verify `measureLoudnessLufs` hits `-14.0 ± 0.5 LUFS` (accounting for AAC encode tolerance) and `measureTruePeak <= -0.95 dBTP` with `clippingCount === 0`, left/right channel spatial separation matches world X coordinates, and dual-run WAV outputs are byte-identical (`assertBufferEqualDeterministic`).

# ADR-021: Resilient Chunked Rendering & `OfflineMixer` True-Peak Safety (`W6-M1`)

- **Status:** Accepted
- **Wave:** Wave 6 — Milestone 1 (`W6-M1`)
- **Parent Research:** [WAVE6_DEEP_RESEARCH.md](../WAVE6_DEEP_RESEARCH.md) (§1.2, §5.1, §5.2, §7 `W6-M1`)
- **Target File(s):**
  - `src/render/cdp-client.js` (`validateCdpTimeoutMs`, `launchCdpBrowser`)
  - `src/render/headless-renderer.js` (`validateRenderOptions` / `parseRenderOptions`, `withSceneCdpHarness`, `mixSceneAudioToWav`, `renderSceneToMp4`)
  - `src/audio/offline-mixer.js` (`OfflineMixer`, `mixAudioGraph`)
  - `bin/fremion.js` (`cmdRender`, `USAGE_TEXT`)
  - `test/w6m1.render-resilience.test.js`, `test/audio.offline-mixer.test.js`
- **Dependencies:** [ADR-010](./010-hyper-render-engine.md) (Hyper-Render Engine), [ADR-012](./012-broadcast-audio-spatial-soundscape.md) (Broadcast Audio & `OfflineMixer`), [ADR-018](./018-editorial-media-soundscapes.md) (`loudness.js` ITU-R BS.1770-4 & 4x True-Peak Limiter), [ROADMAP.md](../ROADMAP.md) (R5 Entry Gates `G1`–`G6`)

---

## 1. Context & Problem Statement

Production rendering of the 90-second (`5,400`-frame @ `1080p60`) Wave 5 showcase (`scenes/wave5-living-explainer/`) and subsequent audio QA audits exposed two reliability ceilings:

1. **Single-Session Chrome CDP Fatigue & Unconfigurable Timeout (`src/render/headless-renderer.js`, `src/render/cdp-client.js`):**
   - In `renderSceneToMp4(..., { chunks: true })`, each worker inside `runWorker()` previously opened a single `withSceneCdpHarness(...)` browser instance for the entire `while (true)` loop over `pendingJobs`. On `30`–`100+` chunk renders (`90s`–`300s`), keeping one Chromium renderer resident accumulates Skia/DOM heap pressure and risks late failures under the hardcoded `45_000 ms` (`45s`) `commandTimeoutMs` inside `attachCdpClient()`.
   - Neither `bin/fremion.js render` nor `renderSceneToMp4()` exposed `--recycle-every` (`recycleEvery`) or `--cdp-timeout` (`cdpTimeoutMs`), and `launchCdpBrowser({ commandTimeoutMs })` did not validate invalid timeout inputs loudly.
2. **`OfflineMixer` Programmatic vs. CLI True-Peak Divergence (`src/audio/offline-mixer.js`):**
   - `bin/fremion.js cmdRender` enables ITU-R BS.1770-4 mastering (`-14.0 LUFS / -1.0 dBTP`) unless `--no-mastering` is passed, whereas `new OfflineMixer()` and `mixSceneAudioToWav()` default to `mastering: false` and previously fell back to `applyMasterLimiter({ threshold: 0.85, ceiling: 0.985 })`.
   - Because `0.985` corresponds to `-0.13 dBFS` sample peak (and even higher 4x oversampled inter-sample peaks), hot mixes produced by `OfflineMixer.mix()` or `--no-mastering` renders could trigger `AudioAuditor`'s `audio-true-peak-hot` (`> -1.0 dBTP`) / `audio-true-peak-severe` (`> -0.3 dBTP`) violations.

---

## 2. Architectural Decisions

### 2.1 Batch-Recycled Chrome Workers (`--recycle-every`, `recycleEvery`)

- **Option & CLI Contract:**
  - `bin/fremion.js render` adds `--recycle-every <N>` (strict integer `>= 0`; invalid values exit non-zero via `CliUsageError`). In CLI `render`, `--resume` implicitly enables `chunks = true`, so `--recycle-every` applies whenever `--chunks` or `--resume` is active.
  - `validateRenderOptions()` (also exported as `parseRenderOptions`) validates `recycleEvery` as an integer `>= 0` (`RangeError` on negative, float, `NaN`, `Infinity`, or non-number), defaulting to `8` when `chunks: true` and `0` when `chunks: false` (`0` explicitly disables batch recycling for legacy single-session behavior). In the programmatic `renderSceneToMp4()` API, `resume: true` requires `chunks: true` for chunked rendering and batch recycling to apply.
- **Concurrency-Safe Batch Loop (`renderSceneToMp4`):**
  - Inside `runWorker()`, `pendingJobs` coordination uses a shared `nextJobIdx` counter. Before launching a `withSceneCdpHarness(...)` session, each worker atomically reserves `firstJobIdx = nextJobIdx++` (exiting immediately if `firstJobIdx >= pendingJobs.length` so idle sessions are never spawned under `concurrency > 1`).
  - Within each `withSceneCdpHarness(...)` scope, the worker renders up to `batchLimit = recycleEvery > 0 ? recycleEvery : Infinity` chunks (`firstJobIdx`, then `nextJobIdx++`), closes Chrome, removes the temporary `--user-data-dir`, and releases the `CHROME_SLOT_PORTS` (`47911–47913`) semaphore before looping to the next batch.
- **Render Stats Extensions:**
  - `stats.workerSessions`: total Chrome CDP sessions opened for rendering (`1` for non-chunked renders; `0` when all chunks hit cache on `--resume`).
  - `stats.chunksRecycled`: number of batch-recycle transitions where a worker closed one completed session to open the next session.

### 2.2 Configurable & Validated CDP Command Timeout (`--cdp-timeout`, `cdpTimeoutMs`)

- `src/render/cdp-client.js` exports `DEFAULT_CDP_COMMAND_TIMEOUT_MS = 45_000`, `MIN_CDP_COMMAND_TIMEOUT_MS = 5_000`, `MAX_CDP_COMMAND_TIMEOUT_MS = 2_147_483_647`, and `validateCdpTimeoutMs(value, name)`.
- `launchCdpBrowser({ commandTimeoutMs })` validates `commandTimeoutMs` (finite integer in `[5_000, 2_147_483_647]`, throwing `RangeError` otherwise), passes it to `attachCdpClient(pageWs, commandTimeoutMs)` so `Runtime.evaluate`, `Page.captureScreenshot`, and `HeadlessExperimental.beginFrame` honor it uniformly, and exposes `client.commandTimeoutMs` on the returned handle.
- `bin/fremion.js render` adds `--cdp-timeout <ms>` (strict integer in `[5000, 2147483647]`), wired through `validateRenderOptions()` / `renderSceneToMp4({ cdpTimeoutMs })` and `captureSceneFrames()` / `renderSceneThumbnail()` into `withSceneCdpHarness()` -> `launchCdpBrowser({ commandTimeoutMs })`.

### 2.3 `OfflineMixer` Default True-Peak Safety (`peakSafe`)

- `OfflineMixer` constructor and `.mix(graphOrTimeline, opts)` accept `peakSafe` (boolean; non-boolean values (including `null`) throw `TypeError`; `undefined` defaults to `true`). Both constructor and `.mix()` also validate `sampleRate` upfront (`Number.isFinite(sampleRate) && sampleRate > 0`, throwing `RangeError` on `0`, `-1`, `NaN`, `Infinity`, or non-number while defaulting `undefined` to `48000`).
- When `mastering` is disabled (`false`):
  - **`peakSafe: true` (default):** runs `applyTruePeakLimiter(..., { truePeakDb: DEFAULT_TRUE_PEAK_DB, inPlace: true })` from `src/audio/loudness.js` (preceded by `applyMasterLimiter` only if an explicit `ceiling < 0.89125` was requested), guaranteeing 4x oversampled true peak `<= -1.0 dBTP` (`<= 0.89125`) and zero Int16 clipping across both direct API calls and `--no-mastering` CLI renders, while leaving signals with true peak `<= -1.5 dB` (`~0.750` soft-knee threshold) bit-untouched.
  - **`peakSafe: false` (explicit legacy opt-out):** preserves legacy sample-domain `applyMasterLimiter({ threshold, ceiling: 0.985, inPlace: true })` behavior.
- `mixSceneAudioToWav()` and `renderSceneToMp4()` validate and forward `peakSafe` (default `true`), and `computeSceneCacheKey()` preserves existing cache keys for default `peakSafe: true` while differentiating `peakSafe: false`.

---

## 3. R5 Anti-Bloat Entry Gates (`G1`–`G6`)

- **G1 (Core Contract Purity):** Zero changes to `Composition`, `Node`, `Timeline`, or `src/index.js` barrel contracts (`src/index.js` remains 100% browser-safe).
- **G2 (Zero Heavy Dependencies):** Pure Node 24 + existing Chrome CDP + FFmpeg; zero new dependencies.
- **G3 (Seek-Invariance Determinism):** Chunk boundary recycling produces bit-identical MP4 video frames compared to `recycleEvery: 0` (`single-session`).
- **G4 (Visual QA Compliance):** Zero visual rendering alterations.
- **G5 (Audio & Bilingual Support):** `peakSafe: true` enforces `-1.0 dBTP` broadcast headroom even when `--no-mastering` is specified.
- **G6 (Non-Goal Justification):** Surgical reliability fix for long `90s–300s` renders and programmatic audio mixing.

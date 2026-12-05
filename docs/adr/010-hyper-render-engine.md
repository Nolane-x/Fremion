# ADR-010: Hyper-Render Engine — Dual-Format Capture, Pipelined Muxing, Conservative Dedup & Chunked Resumable Rendering

**Status:** Accepted  
**Wave:** Wave 4 — Milestone 1 (Hyper-Render Engine & Privacy Hardening)  
**Target File(s):** `src/render/cdp-client.js`, `src/render/ffmpeg-muxer.js`, `src/render/headless-renderer.js`, `bin/fremion.js`, `.gitignore`  
**Dependencies:**
- Wave 1 Render & Audio Pipeline: `src/render/cdp-client.js`, `src/render/ffmpeg-muxer.js`, `src/render/headless-renderer.js`, `src/audio/offline-mixer.js`, `src/qa/visual-auditor.js`, `src/core/composition.js`, `src/core/stage.js`

---

## 1. Context & Problem Statement

In Waves 1–3, headless rendering (`renderSceneToMp4`) operated as a serial single-frame loop:
1. Full-canvas procedural grain + `Page.captureScreenshot({ format: 'png', optimizeForSpeed: true })` produced ~`1.36–1.50 MB` PNG payloads (`~1.9 MB` Base64 JSON over CDP WebSocket) every frame.
2. `__fremionRenderFrame` re-awaited `document.fonts.ready` and forced synchronous `#fm-math-layer` layout reflow + `requestAnimationFrame` unconditionally every frame.
3. Frame capture and FFmpeg `stdin` encoding executed strictly sequentially (`await captureScreenshot` then `await mux.writeFrame`), leaving Chrome idle while `libx264` encoded and vice versa.
4. No content-addressed chunked render or `--resume` existed, so a crash or interruption on a 60s (`3,600` frames) render lost all progress; nor did `--range start:end` exist for surgical scene inspection.
5. Local personal voice assets and custom TTS hooks must remain cleanly outside version control via `.gitignore` while keeping public `VoiceoverAdapter` extension points.

---

## 2. Comparative Architectural Analysis

| Dimension | Remotion | Revideo / Motion Canvas | **Fremion W4-M1 Decision** |
|---|---|---|---|
| **Intermediate Capture Format** | `jpeg` (`80..95`) default or `png` lossless option into FFmpeg `image2pipe`. | PNG / WebM headless compositor frames. | **ADOPT** dual-format `captureScreenshot({ format, quality })` (`'jpeg'` quality `94` default for `renderSceneToMp4`; `'png'` lossless preserved for thumbnails/audit/explicit `--format png`). |
| **Capture / Encode Concurrency** | Concurrent browser workers + shared FFmpeg pipeline. | Worker pool + chunk concat. | **ADOPT** write-behind single-frame pipelining (`pendingWrite`) + bounded chunked concurrency (`1..3`, matching `CHROME_SLOT_PORTS`). |
| **Static Hold Dedup** | None / re-renders every frame. | Frame cache per scene. | **ADOPT** conservative opt-in state-key dedup with strict opt-out for dynamic hooks, time-varying shaders/optics, `TimelineRuler`, `Particles`, `Camera` drift/shake, etc. |
| **Crash Recovery & Slicing** | Lambda / Cloud chunked distributed render + `--frames`. | Worker range slicing. | **ADOPT** deterministic SHA-256 content-addressed disk chunk cache (`.fremion-cache/<hash>/chunk_XXXX.mp4`), `--resume`, `--range start:end` with exact WAV slice parity. |

---

## 3. Exact API & Option Contracts

### 3.1 `src/render/cdp-client.js`
- `captureScreenshot(shotOpts = {})`:
  - `format`: `'png' | 'jpeg'` (default `'png'`). Any other value throws `RangeError`.
  - `quality`: optional integer `1..100` (defaults to `94` when `format === 'jpeg'`; rejected or ignored for `'png'` — if passed with `'jpeg'`, non-integer or `< 1` or `> 100` throws `RangeError`).
  - Forwards `{ format: 'jpeg', quality, optimizeForSpeed: true, ... }` to Chrome CDP `Page.captureScreenshot`.

### 3.2 `src/render/ffmpeg-muxer.js`
- `validateImageFormat(imageFormat)`: accepts `'png' | 'jpeg'`, throws `RangeError` otherwise; maps `'jpeg'` -> FFmpeg `-vcodec mjpeg`, `'png'` -> FFmpeg `-vcodec png`.
- `startFfmpegMux({ outPath, fps, mixWavPath, width, height, crf = 18, preset = 'fast', imageFormat = 'png', ... })`:
  - Adds `imageFormat` support cleanly while keeping `'png'` default for full backward compatibility.
- `startFfmpegVideoOnlyMux({ outPath, fps, width, height, crf = 18, preset = 'fast', imageFormat = 'png', ffmpegPath, ffprobePath })`:
  - Encodes video-only chunk `.mp4` via atomic `.tmp-<pid>.mp4` staging + `renameWithRetry`, returning `{ writeFrame, finish, abort }` + `verifyMuxedMp4` (`requireAudio: false`).
- `concatMp4Chunks({ chunkPaths, outPath, mixWavPath = null, fps, expectedFrames = null, ffmpegPath, ffprobePath, maxAvSyncDeltaSec = 0.1 })`:
  - Validates non-empty `chunkPaths`, writes single-quote-escaped FFmpeg concat manifest (`file '...'`) inside temporary directory, remuxes `-c:v copy` video + optional AAC audio (`-c:a aac -b:a 192k -ar 48000 -ac 2`), validates via `verifyMuxedMp4`, and cleans temp files deterministically.

### 3.3 `src/render/headless-renderer.js` (`renderSceneToMp4`)
Additional options (all backward-compatible):
- `imageFormat = 'jpeg'` (`'jpeg' | 'png'`)
- `jpegQuality = 94` (`1..100` integer when `imageFormat === 'jpeg'`)
- `dedupStaticFrames = true` (boolean)
- `range = null` (`{ start: int >= 0, end: int >= start }` inclusive frame range; slices audio WAV proportionally to exact `end - start + 1` frames)
- `chunks = false` (boolean — enables content-addressed chunked render)
- `chunkFrames = 180` (positive integer `>= 1`)
- `resume = false` (boolean — reuses valid SHA-256-matched cached chunks when `chunks: true`)
- `cacheDir = '.fremion-cache'` (string)
- `concurrency = 1` (integer clamped/validated to `1..CHROME_SLOT_PORTS.length` = `1..3`)

Return payload extends existing contract:
```js
{
  outPath, width, height, fps, durationInFrames, probe,
  stats: {
    imageFormat,
    dedupEnabled,
    capturedFrames,
    reusedFrames,
    totalFrames,
    chunksTotal,
    chunksCached,
    chunksRendered,
    range: { start, end },
    elapsedMs,
  }
}
```

### 3.4 Conservative Static-Frame Dedup Safety Rules
`computeStaticStateKey(...)` computes a deterministic serialized signature ONLY when ALL active nodes and hooks are provably static across consecutive frames:
- Scene defines no custom `evaluate(frame, ctx)` hook (or no per-frame side-effect hook),
- `Timeline` has no active keyframes transitioning between `prevFrame` and `frame` and no camera `driftAmp > 0` or `shakeTrauma > 0`,
- No mounted `TimelineRuler`, `Particles`, `WaveOptics`, `ArchivalMedia` with `kenBurns: true`, `VectorField2D` with time-varying `fn(x, y, t)` (`fn.length >= 3`), or `SystemArchitecture` with `packets.length > 0`.
Whenever ANY dynamic condition holds, `stateKey` evaluates to `null` and Chrome renders + captures the frame cleanly (zero false positives).

### 3.5 CLI Flags (`bin/fremion.js` -> `fremion render`)
- `--format png|jpeg` (default `jpeg`)
- `--quality 1..100` (default `94`)
- `--chunks` (boolean flag)
- `--chunk-frames <n>` (default `180`)
- `--resume` (boolean flag)
- `--cache-dir <path>` (default `.fremion-cache`)
- `--concurrency 1..3` (default `1`)
- `--range <start>:<end>` (inclusive `0`-indexed frame range)
- `--no-dedup` (boolean flag disabling `dedupStaticFrames`)

### 3.6 Privacy & Local Voiceover Boundaries (`.gitignore`)
- `.gitignore` excludes `.fremion-cache/`, `.fremion.local.json`, `.fremion-tts/`, and `local-voices/` so users may hook private TTS servers or voice packs locally without risking accidental git leaks.

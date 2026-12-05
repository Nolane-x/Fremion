# Voiceover Integration Guide

Fremion decouples spoken narration from scene rendering and offline audio mixing through the `VoiceoverAdapter` contract in [`src/audio/voiceover-adapter.js`](../src/audio/voiceover-adapter.js) (re-exported from [`src/index.js`](../src/index.js)).

Any local CLI tool, Python script, self-hosted HTTP TTS server, or pre-recorded audio manifest can be wired into Fremion without committing machine-specific paths, API keys, or personal voice assets to git.

---

## 1. Local Configuration via `.fremion.local.json` (Gitignored)

Fremion ignores `.fremion.local.json`, `.fremion-tts/`, and `local-voices/` in `.gitignore`. Keep all machine-specific paths, credentials, and helper scripts inside those ignored locations.

Load the active local adapter in Node scripts with `loadLocalVoiceoverAdapter()`:

```js
import { loadLocalVoiceoverAdapter } from './src/index.js';

// Resolves opts.configPath -> process.env.FREMION_TTS_CONFIG -> ./.fremion.local.json
const voiceAdapter = await loadLocalVoiceoverAdapter({
  // Optional: set true in CI or demos when a local TTS engine is absent
  fallbackToMock: false,
});

const result = await voiceAdapter.synthesize({
  text: 'Định lý cơ bản của giải tích'.normalize('NFC'),
  language: 'vi',
  voiceId: 'narrator-vi',
  speed: 1.0,
  outputDir: '.fremion-cache/voiceover',
});
```

### Resolution & Fallback Behavior

1. Path lookup order: `opts.configPath` -> `process.env.FREMION_TTS_CONFIG` -> `.fremion.local.json` (resolved against `opts.cwd ?? process.cwd()`).
2. Relative `cwd`, `baseDir`, `manifest`, and path-qualified `command` values inside the JSON file are resolved relative to the directory containing the config file.
3. If the config file does not exist (`ENOENT`):
   - When `fallbackToMock: true`, `loadLocalVoiceoverAdapter()` returns a `MockSilentVoiceAdapter`.
   - Otherwise, it throws a `VoiceoverAdapterError` pointing to `.fremion.local.json` and this guide.

---

## 2. Built-in Adapter Config Formats (`createVoiceoverAdapterFromConfig`)

You can also construct any built-in adapter programmatically with `createVoiceoverAdapterFromConfig(config, { baseDir })`.

### A. `command` (`CommandTtsAdapter`) — Local CLI / Python / Binary TTS

Runs an external executable directly with `child_process.spawn(..., { shell: false, windowsHide: true })`. Arguments are never passed through a shell, preventing shell-injection and quoting issues with Unicode/Vietnamese text.

Example `.fremion.local.json`:

```json
{
  "type": "command",
  "id": "local-cli-tts",
  "command": "python",
  "args": [
    ".fremion-tts/synthesize.py",
    "--text", "{{text}}",
    "--voice", "{{voice}}",
    "--language", "{{language}}",
    "--speed", "{{speed}}",
    "--out", "{{outPath}}",
    "--timings", "{{timingsPath}}"
  ],
  "cwd": ".",
  "defaultVoice": "narrator-vi",
  "timeoutMs": 60000,
  "defaultSampleRate": 48000,
  "voices": [
    { "id": "narrator-vi", "name": "Vietnamese Narrator", "language": "vi" }
  ]
}
```

#### Supported Argument Template Tokens

| Token | Value |
| --- | --- |
| `{{text}}` | NFC-normalized input text (`req.text.normalize('NFC')`) |
| `{{voice}}` | `req.voiceId ?? defaultVoice ?? ''` |
| `{{language}}` | Target language code (e.g. `"vi"`, `"en"`) |
| `{{speed}}` | Numeric playback speed string (e.g. `"1"`, `"1.15"`) |
| `{{outPath}}` | Deterministic output WAV path (`<outputDir>/cmd-<language>-<hash>.wav`) |
| `{{timingsPath}}` | Optional JSON timings path (`<outputDir>/cmd-<language>-<hash>.timings.json`) |

#### Optional Word Timings Sidecar

If your CLI tool writes `{{timingsPath}}`, `CommandTtsAdapter` reads and validates it, attaches `wordTimings` to the returned `VoiceoverResult`, and deletes the temporary `.timings.json` file in a `finally` block. Accepted formats:

```json
[
  { "word": "Xin", "start": 0.0, "end": 0.25 },
  { "word": "chào", "start": 0.25, "end": 0.55 }
]
```

Or wrapped in an object: `{ "wordTimings": [ ... ] }`.

---

### B. `http` (`HttpTtsAdapter`) — Local or Remote HTTP TTS Service

```json
{
  "type": "http",
  "id": "local-http-tts",
  "endpoint": "http://127.0.0.1:8080/v1/synthesize",
  "voicesEndpoint": "http://127.0.0.1:8080/v1/voices",
  "apiKey": "optional-bearer-token",
  "timeoutMs": 15000,
  "maxRetries": 2
}
```

`HttpTtsAdapter` sends `POST` JSON `{ text, language, voiceId, speed, beatId? }` and accepts either binary audio (`audio/wav`, `audio/mpeg`, etc.) or JSON `{ audioBase64, format?, durationSec?, sampleRate?, wordTimings? }`.

---

### C. `file` (`FileAudioVoiceAdapter`) — Pre-Recorded Audio Manifest

```json
{
  "type": "file",
  "id": "studio-recordings",
  "baseDir": "./local-voices",
  "manifest": {
    "beat_intro": {
      "audioPath": "intro.wav",
      "timestampsPath": "intro.timings.json"
    }
  }
}
```

`manifest` can also be a relative path string to a JSON manifest file when loaded via `loadLocalVoiceoverAdapter()`.

---

### D. `mock` (`MockSilentVoiceAdapter`) — Deterministic Silent Placeholder

```json
{
  "type": "mock",
  "id": "mock-silent",
  "sampleRate": 48000,
  "wordsPerMinuteVi": 185,
  "wordsPerMinuteEn": 165
}
```

Emits deterministic silent 48 kHz WAV audio and calibrated `wordTimings` without external tools.

---

## 3. Custom Programmatic `VoiceoverAdapter`

Any object or `VoiceoverAdapter` subclass matching the contract works directly with `Timeline.addVoice()` and `OfflineMixer`:

```js
import { assertVoiceoverAdapter, assertVoiceoverResult } from './src/index.js';

export const customAdapter = assertVoiceoverAdapter({
  id: 'my-custom-tts',
  async listVoices() {
    return [{ id: 'custom-vi', name: 'Custom VI', language: 'vi' }];
  },
  async synthesize(req) {
    const text = String(req.text ?? '').normalize('NFC');
    // Generate WAV file at audioPath...
    return assertVoiceoverResult({
      audioPath,
      durationSec,
      sampleRate: 48000,
      wordTimings: [{ word: text, start: 0, end: durationSec }],
    });
  },
});
```

---

## 4. Browser-Safety & Determinism Rules

- `src/index.js` and `src/audio/voiceover-adapter.js` contain **zero** top-level static `node:*` imports. Node APIs (`node:child_process`, `node:fs/promises`, `node:path`) are loaded lazily inside async methods.
- All user-facing text is normalized to Unicode `NFC` via `.normalize('NFC')`.
- Deterministic file hashing uses `deriveSeed` (`Mulberry32`) — never `Math.random()`.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Timeline } from '../src/core/timeline.js';
import { decodeWav, encodeWav } from '../src/audio/wav-encoder.js';
import { mixAudioGraph } from '../src/audio/offline-mixer.js';
import {
  VoiceoverAdapterError,
  assertVoiceoverAdapter,
  assertVoiceoverResult,
  MockSilentVoiceAdapter,
  FileAudioVoiceAdapter,
  HttpTtsAdapter,
} from '../src/audio/voiceover-adapter.js';
import { parseWavBuffer } from './e2e/lib/media-probe.mjs';

const SFX_DIR = path.resolve(import.meta.dirname, '../assets/sfx');

test('MockSilentVoiceAdapter normalizes NFC Vietnamese, calibrates speed duration, and emits valid 48kHz WAV + wordTimings', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fm-vo-mock-'));
  try {
    const adapter = assertVoiceoverAdapter(new MockSilentVoiceAdapter());
    const voices = await adapter.listVoices();
    assert.ok(voices.length >= 2);

    const nfcText = 'Phương trình bậc hai có hai nghiệm phân biệt';
    const nfdText = nfcText.normalize('NFD');

    const r1 = await adapter.synthesize({
      text: nfcText,
      language: 'vi',
      voiceId: 'mock-vi-north-1',
      speed: 1.0,
      outputDir: tmpDir,
    });
    const r2 = await adapter.synthesize({
      text: nfdText,
      language: 'vi',
      voiceId: 'mock-vi-north-1',
      speed: 1.0,
      outputDir: tmpDir,
    });
    const rFast = await adapter.synthesize({
      text: nfcText,
      language: 'vi',
      voiceId: 'mock-vi-north-1',
      speed: 2.0,
      outputDir: tmpDir,
    });

    assertVoiceoverResult(r1);
    assert.equal(r1.audioPath, r2.audioPath, 'NFD and NFC inputs must normalize deterministically');
    assert.equal(r1.durationSec, r2.durationSec);
    assert.equal(r1.sampleRate, 48000);
    assert.equal(r1.wordTimings.length, 9);
    assert.equal(r1.wordTimings[0].word, 'Phương');
    assert.ok(rFast.durationSec < r1.durationSec, 'speed=2.0 must shorten duration');

    const probed = parseWavBuffer(await fs.readFile(r1.audioPath));
    assert.equal(probed.sampleRate, 48000);
    assert.equal(probed.channels, 2);
    assert.equal(probed.clippingCount, 0);

    // inMemoryOnly mode skips disk writes and returns inline silent PCM
    const memAdapter = assertVoiceoverAdapter(new MockSilentVoiceAdapter({ inMemoryOnly: true, wordsPerMinuteVi: 380 }));
    const memRes = await memAdapter.synthesize({
      text: nfcText,
      language: 'vi',
      speed: 1.0,
    });
    assertVoiceoverResult(memRes);
    assert.ok(memRes.audioPath.startsWith('inline://mock-silent/'));
    assert.ok(memRes.pcm?.left instanceof Float32Array);
    assert.equal(memRes.pcm.sampleRate, 48000);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('FileAudioVoiceAdapter resolves manifest entries, reads wordTimings JSON, and rejects missing files cleanly', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fm-vo-file-'));
  try {
    const tsPath = path.join(tmpDir, 'beat1.json');
    await fs.writeFile(
      tsPath,
      JSON.stringify([{ word: 'Định', start: 0, end: 0.3 }, { word: 'lý', start: 0.3, end: 0.6 }])
    );

    const adapter = assertVoiceoverAdapter(
      new FileAudioVoiceAdapter({
        baseDir: SFX_DIR,
        manifest: {
          beat_1: {
            audioPath: 'chime_harmonic.wav',
            timestampsPath: tsPath,
          },
          beat_missing: {
            audioPath: 'does_not_exist.wav',
          },
        },
      })
    );

    const res = await adapter.synthesize({
      beatId: 'beat_1',
      text: 'Định lý',
      language: 'vi',
      outputDir: tmpDir,
    });
    assertVoiceoverResult(res);
    assert.ok(Math.abs(res.durationSec - 0.85) < 1e-4);
    assert.equal(res.sampleRate, 48000);
    assert.equal(res.wordTimings.length, 2);

    await assert.rejects(
      () =>
        adapter.synthesize({
          beatId: 'beat_missing',
          text: 'missing',
          language: 'vi',
          outputDir: tmpDir,
        }),
      (err) => err instanceof VoiceoverAdapterError && err.retryable === false
    );
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('HttpTtsAdapter handles binary WAV, JSON+base64, transient 503 retries, 400 fail-fast, and timeout errors', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fm-vo-http-'));
  let mode = 'wav';
  let hits = 0;

  const tone = Float32Array.from({ length: 24000 }, (_, i) => 0.3 * Math.sin((2 * Math.PI * 330 * i) / 48000));
  const sampleWav = Buffer.from(encodeWav({ left: tone, right: tone, sampleRate: 48000 }));

  const server = http.createServer(async (req, res) => {
    hits += 1;
    // drain body
    for await (const _chunk of req) { /* noop */ }

    if (mode === 'wav') {
      res.writeHead(200, { 'content-type': 'audio/wav' });
      res.end(sampleWav);
      return;
    }
    if (mode === 'json') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          audioBase64: sampleWav.toString('base64'),
          format: 'wav',
          wordTimings: [{ word: 'Toán', start: 0, end: 0.25 }, { word: 'học', start: 0.25, end: 0.5 }],
        })
      );
      return;
    }
    if (mode === 'retry-then-ok') {
      if (hits === 1) {
        res.writeHead(503, { 'content-type': 'text/plain' });
        res.end('Service busy');
        return;
      }
      res.writeHead(200, { 'content-type': 'audio/wav' });
      res.end(sampleWav);
      return;
    }
    if (mode === 'bad-request') {
      res.writeHead(400, { 'content-type': 'text/plain' });
      res.end('Invalid voiceId');
      return;
    }
    if (mode === 'timeout') {
      setTimeout(() => {
        if (!res.writableEnded) {
          res.writeHead(200);
          res.end(sampleWav);
        }
      }, 600);
    }
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const endpoint = `http://127.0.0.1:${addr.port}/tts`;

  try {
    const adapter = assertVoiceoverAdapter(
      new HttpTtsAdapter({
        endpoint,
        timeoutMs: 2500,
        maxRetries: 2,
        retryDelayMs: 10,
      })
    );

    // 1. Binary WAV
    mode = 'wav';
    hits = 0;
    const binRes = await adapter.synthesize({ text: 'Xin chào', language: 'vi', outputDir: tmpDir });
    assertVoiceoverResult(binRes);
    assert.ok(Math.abs(binRes.durationSec - 0.5) < 1e-4);
    assert.equal(hits, 1);

    // 2. JSON + base64
    mode = 'json';
    hits = 0;
    const jsonRes = await adapter.synthesize({ text: 'Toán học', language: 'vi', outputDir: tmpDir });
    assertVoiceoverResult(jsonRes);
    assert.equal(jsonRes.wordTimings.length, 2);

    // 3. Transient 503 retry -> success
    mode = 'retry-then-ok';
    hits = 0;
    const retryRes = await adapter.synthesize({ text: 'Thử lại', language: 'vi', outputDir: tmpDir });
    assertVoiceoverResult(retryRes);
    assert.equal(hits, 2);

    // 4. 400 fail-fast (no retry)
    mode = 'bad-request';
    hits = 0;
    await assert.rejects(
      () => adapter.synthesize({ text: 'Lỗi', language: 'vi', outputDir: tmpDir }),
      (err) =>
        err instanceof VoiceoverAdapterError &&
        err.status === 400 &&
        err.attempts === 1 &&
        err.retryable === false
    );
    assert.equal(hits, 1);

    // 5. Timeout -> dedicated tight-timeout adapter retries until exhausted
    const timeoutAdapter = assertVoiceoverAdapter(
      new HttpTtsAdapter({
        endpoint,
        timeoutMs: 200,
        maxRetries: 2,
        retryDelayMs: 10,
      })
    );
    mode = 'timeout';
    hits = 0;
    await assert.rejects(
      () => timeoutAdapter.synthesize({ text: 'Quá hạn', language: 'vi', outputDir: tmpDir }),
      (err) =>
        err instanceof VoiceoverAdapterError &&
        err.retryable === true &&
        err.attempts === 3
    );
    assert.equal(hits, 3);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('Custom plain ESM module VoiceoverAdapter plugs cleanly into Timeline and OfflineMixer', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fm-vo-custom-'));
  try {
    // Plain module-style object matching test/e2e/lib/fixtures.mjs pattern
    const customModuleAdapter = assertVoiceoverAdapter({
      id: 'custom-user-tts',
      async listVoices() {
        return [{ id: 'custom-vi', name: 'Custom VI', language: 'vi' }];
      },
      async synthesize({ text, outputDir }) {
        const sr = 48000;
        const dur = 0.6;
        const n = Math.round(sr * dur);
        const tone = Float32Array.from({ length: n }, (_, i) => 0.25 * Math.sin((2 * Math.PI * 360 * i) / sr));
        const audioPath = path.join(outputDir, 'custom.wav');
        await fs.writeFile(audioPath, encodeWav({ left: tone, right: tone, sampleRate: sr }));
        return { audioPath, durationSec: dur, sampleRate: sr, wordTimings: [{ word: text, start: 0, end: dur }] };
      },
    });

    const voResult = await customModuleAdapter.synthesize({
      text: 'Đạo hàm',
      language: 'vi',
      outputDir: tmpDir,
    });
    assertVoiceoverResult(voResult);

    const tl = new Timeline({ fps: 60, duration: 1.2 });
    tl.addVoice({ time: 0.2, adapterResult: voResult, volume: 0.9 });
    const mixed = await mixAudioGraph(tl);
    const decoded = decodeWav(mixed.wavBytes);
    assert.ok(Math.abs(decoded.durationSec - 1.2) < 1e-4);
    assert.equal(decoded.left[0], 0);
    let sumSq = 0;
    const s0 = Math.round(0.25 * 48000);
    const s1 = Math.round(0.75 * 48000);
    for (let i = s0; i < s1; i++) sumSq += decoded.left[i] * decoded.left[i];
    const activeRms = Math.sqrt(sumSq / (s1 - s0));
    assert.ok(activeRms > 0.1, `Expected audible voice RMS > 0.1, got ${activeRms}`);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('HttpTtsAdapter honors 429 Retry-After, fails fast on malformed JSON/contract errors, and wraps listVoices errors', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fm-vo-resiliency-'));
  let mode = '429-retry-after';
  let hits = 0;

  const tone = Float32Array.from({ length: 12000 }, (_, i) => 0.25 * Math.sin((2 * Math.PI * 330 * i) / 48000));
  const sampleWav = Buffer.from(encodeWav({ left: tone, right: tone, sampleRate: 48000 }));

  const server = http.createServer(async (req, res) => {
    hits += 1;
    for await (const _chunk of req) { /* noop */ }

    if (req.url === '/voices') {
      if (mode === 'voices-malformed') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end('{"voices": [BROKEN');
        return;
      }
      if (mode === 'voices-timeout') {
        setTimeout(() => {
          if (!res.writableEnded) {
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end('[]');
          }
        }, 400);
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify([{ id: 'v1', name: 'Voice 1', language: 'vi' }]));
      return;
    }

    if (mode === '429-retry-after') {
      if (hits === 1) {
        res.writeHead(429, { 'content-type': 'text/plain', 'retry-after': '1' });
        res.end('Rate limited');
        return;
      }
      res.writeHead(200, { 'content-type': 'audio/wav' });
      res.end(sampleWav);
      return;
    }

    if (mode === '429-capped') {
      if (hits === 1) {
        res.writeHead(429, { 'content-type': 'text/plain', 'retry-after': '120' });
        res.end('Long rate limit');
        return;
      }
      res.writeHead(200, { 'content-type': 'audio/wav' });
      res.end(sampleWav);
      return;
    }

    if (mode === 'malformed-json') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"audioBase64": INVALID');
      return;
    }

    if (mode === 'invalid-contract') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          audioBase64: sampleWav.toString('base64'),
          durationSec: 0.25,
          sampleRate: 48000,
          wordTimings: [{ word: 'bad', start: 0.5, end: 0.1 }],
        })
      );
    }
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    const adapter = assertVoiceoverAdapter(
      new HttpTtsAdapter({
        endpoint: `${baseUrl}/tts`,
        voicesEndpoint: `${baseUrl}/voices`,
        timeoutMs: 2500,
        maxRetries: 2,
        retryDelayMs: 10,
      })
    );

    // 1. 429 Retry-After: 1 must wait ~1s before retrying
    mode = '429-retry-after';
    hits = 0;
    const t0 = performance.now();
    const res429 = await adapter.synthesize({ text: 'Giới hạn', language: 'vi', outputDir: tmpDir });
    const elapsedMs = performance.now() - t0;
    assertVoiceoverResult(res429);
    assert.equal(hits, 2);
    assert.ok(elapsedMs >= 900, `Expected Retry-After: 1 delay >= 900ms, got ${elapsedMs.toFixed(1)}ms`);

    // 2. 429 Retry-After respects maxRetryAfterMs cap
    const cappedAdapter = new HttpTtsAdapter({
      endpoint: `${baseUrl}/tts`,
      timeoutMs: 2500,
      maxRetries: 1,
      retryDelayMs: 10,
      maxRetryAfterMs: 120,
    });
    mode = '429-capped';
    hits = 0;
    const tCap0 = performance.now();
    const resCapped = await cappedAdapter.synthesize({ text: 'Capped', language: 'vi', outputDir: tmpDir });
    const capElapsed = performance.now() - tCap0;
    assertVoiceoverResult(resCapped);
    assert.equal(hits, 2);
    assert.ok(capElapsed >= 90 && capElapsed < 1000, `Expected capped Retry-After ~120ms, got ${capElapsed.toFixed(1)}ms`);

    // 3. Malformed JSON on 200 OK must fail fast (1 attempt, retryable: false)
    mode = 'malformed-json';
    hits = 0;
    await assert.rejects(
      () => adapter.synthesize({ text: 'JSON lỗi', language: 'vi', outputDir: tmpDir }),
      (err) =>
        err instanceof VoiceoverAdapterError &&
        err.status === 200 &&
        err.attempts === 1 &&
        err.retryable === false &&
        err.cause instanceof SyntaxError
    );
    assert.equal(hits, 1);

    // 4. assertVoiceoverResult validation error on 200 OK must fail fast (1 attempt, retryable: false)
    mode = 'invalid-contract';
    hits = 0;
    await assert.rejects(
      () => adapter.synthesize({ text: 'Sai hợp đồng', language: 'vi', outputDir: tmpDir }),
      (err) =>
        err instanceof VoiceoverAdapterError &&
        err.status === 200 &&
        err.attempts === 1 &&
        err.retryable === false &&
        err.cause instanceof TypeError
    );
    assert.equal(hits, 1);

    // 5. listVoices() wraps malformed JSON SyntaxError in VoiceoverAdapterError
    mode = 'voices-malformed';
    await assert.rejects(
      () => adapter.listVoices(),
      (err) =>
        err instanceof VoiceoverAdapterError &&
        err.adapterId === 'http-tts' &&
        err.status === 200 &&
        err.attempts === 1 &&
        err.retryable === false &&
        err.cause instanceof SyntaxError
    );

    // 6. listVoices() wraps AbortError timeout in VoiceoverAdapterError
    const shortVoicesAdapter = new HttpTtsAdapter({
      endpoint: `${baseUrl}/tts`,
      voicesEndpoint: `${baseUrl}/voices`,
      timeoutMs: 80,
    });
    mode = 'voices-timeout';
    await assert.rejects(
      () => shortVoicesAdapter.listVoices(),
      (err) =>
        err instanceof VoiceoverAdapterError &&
        err.adapterId === 'http-tts' &&
        err.status === null &&
        err.attempts === 1 &&
        err.retryable === true
    );
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('voiceover-adapter.js obeys browser-safety invariants and null/primitive constructor options', async () => {
  const srcPath = path.resolve(import.meta.dirname, '../src/audio/voiceover-adapter.js');
  const code = await fs.readFile(srcPath, 'utf8');

  assert.equal(/^import\s+[\s\S]*?from\s+['"]node:/m.test(code), false, 'Must not contain top-level static node:* imports');
  assert.equal(/\bMath\.random\s*\(/.test(code), false, 'Must not use Math.random()');
  assert.equal(/\bGeorgia\b/i.test(code), false, 'Must not reference Georgia font');

  for (const opts of [null, undefined, 42, 'bad']) {
    const err = new VoiceoverAdapterError('adapter failure', opts);
    assert.equal(err.name, 'VoiceoverAdapterError');
    assert.equal(err.message, 'adapter failure');
    assert.equal(err.adapterId, 'unknown');
    assert.equal(err.status, null);
    assert.equal(err.attempts, 1);
    assert.equal(err.retryable, false);

    const mock = new MockSilentVoiceAdapter(opts);
    assert.equal(mock.id, 'mock-silent');
    assert.equal(mock.sampleRate, 48000);

    const fileAdapter = new FileAudioVoiceAdapter(opts);
    assert.equal(fileAdapter.id, 'file-audio');
    assert.deepEqual(fileAdapter.voices, []);

    assert.throws(
      () => new HttpTtsAdapter(opts),
      (e) => e instanceof TypeError && /endpoint URL string/.test(e.message),
      `Expected HttpTtsAdapter(${String(opts)}) to throw TypeError(/endpoint URL string/)`,
    );
  }
});

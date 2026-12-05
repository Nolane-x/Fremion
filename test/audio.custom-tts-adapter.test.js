import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  CommandTtsAdapter,
  FileAudioVoiceAdapter,
  HttpTtsAdapter,
  MockSilentVoiceAdapter,
  VoiceoverAdapterError,
  assertVoiceoverAdapter,
  assertVoiceoverResult,
  createVoiceoverAdapterFromConfig,
  loadLocalVoiceoverAdapter,
} from '../src/index.js';
import { parseWavBuffer } from './e2e/lib/media-probe.mjs';

const SYNTH_HELPER_SOURCE = `
import fs from 'node:fs/promises';
import path from 'node:path';

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k.startsWith('--')) {
      out[k.slice(2)] = argv[i + 1];
      i += 1;
    }
  }
  return out;
}

function buildSineWav(durationSec = 0.4, sampleRate = 48000) {
  const numChannels = 2;
  const bitsPerSample = 16;
  const totalFrames = Math.max(1, Math.round(durationSec * sampleRate));
  const dataSize = totalFrames * numChannels * (bitsPerSample / 8);
  const buf = Buffer.alloc(44 + dataSize);

  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(numChannels, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * numChannels * (bitsPerSample / 8), 28);
  buf.writeUInt16LE(numChannels * (bitsPerSample / 8), 32);
  buf.writeUInt16LE(bitsPerSample, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(dataSize, 40);

  for (let i = 0; i < totalFrames; i++) {
    const sample = Math.round(0.25 * 32767 * Math.sin((2 * Math.PI * 320 * i) / sampleRate));
    const offset = 44 + i * 4;
    buf.writeInt16LE(sample, offset);
    buf.writeInt16LE(sample, offset + 2);
  }
  return buf;
}

const args = parseArgs(process.argv.slice(2));
const mode = process.env.SYNTH_MODE || 'ok';

if (mode === 'fail') {
  console.error('synthetic command failure');
  process.exit(2);
}

if (mode === 'timeout') {
  setTimeout(() => {}, 10000);
} else if (mode === 'no-output') {
  process.exit(0);
} else {
  if (args.echoArgs) {
    await fs.writeFile(args.echoArgs, JSON.stringify(args), 'utf8');
  }
  await fs.mkdir(path.dirname(args.out), { recursive: true });
  await fs.writeFile(args.out, buildSineWav(0.4, 48000));

  if (mode === 'ok-timings' && args.timings) {
    const words = String(args.text || '').trim().split(/\\s+/).filter(Boolean);
    const step = words.length > 0 ? 0.4 / words.length : 0.4;
    const timings = words.map((word, idx) => ({
      word,
      start: Number((idx * step).toFixed(4)),
      end: Number(((idx + 1) * step).toFixed(4)),
    }));
    await fs.writeFile(args.timings, JSON.stringify({ wordTimings: timings }), 'utf8');
  }
}
`;

test('CommandTtsAdapter constructor validates options strictly', () => {
  for (const bad of [null, undefined, {}, { command: '' }, { command: '   ' }, { command: 123 }]) {
    assert.throws(() => new CommandTtsAdapter(bad), TypeError);
  }
  assert.throws(() => new CommandTtsAdapter({ command: 'node', args: 'bad' }), TypeError);
  assert.throws(() => new CommandTtsAdapter({ command: 'node', args: ['ok', 42] }), TypeError);
  assert.throws(() => new CommandTtsAdapter({ command: 'node', timeoutMs: 0 }), RangeError);
  assert.throws(() => new CommandTtsAdapter({ command: 'node', timeoutMs: -5 }), RangeError);
  assert.throws(() => new CommandTtsAdapter({ command: 'node', defaultSampleRate: 0 }), RangeError);
});

test('CommandTtsAdapter synthesizes deterministic WAV, normalizes NFC, resists shell injection, and cleans timings.json', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fm-cmd-tts-'));
  const helperPath = path.join(tmpDir, 'synth-helper.mjs');
  const argsCapturePath = path.join(tmpDir, 'captured-args.json');
  const outDir = path.join(tmpDir, 'out');
  await fs.writeFile(helperPath, SYNTH_HELPER_SOURCE, 'utf8');

  try {
    const adapter = assertVoiceoverAdapter(
      new CommandTtsAdapter({
        id: 'synthetic-cli',
        command: process.execPath,
        args: [
          helperPath,
          '--text',
          '{{text}}',
          '--voice',
          '{{voice}}',
          '--language',
          '{{language}}',
          '--speed',
          '{{speed}}',
          '--out',
          '{{outPath}}',
          '--timings',
          '{{timingsPath}}',
          '--echoArgs',
          argsCapturePath,
        ],
        defaultVoice: 'vi-standard-1',
        voices: [{ id: 'vi-standard-1', name: 'Standard VI', language: 'vi' }],
        env: { SYNTH_MODE: 'ok-timings' },
        timeoutMs: 5000,
      })
    );

    const voices = await adapter.listVoices();
    assert.equal(voices.length, 1);
    assert.equal(voices[0].id, 'vi-standard-1');

    const nfcText = 'Phương trình bậc hai & | $(echo unsafe)';
    const nfdText = nfcText.normalize('NFD');

    const resNfc = await adapter.synthesize({
      text: nfcText,
      language: 'vi',
      speed: 1.0,
      outputDir: outDir,
    });
    const capturedNfc = JSON.parse(await fs.readFile(argsCapturePath, 'utf8'));

    const resNfd = await adapter.synthesize({
      text: nfdText,
      language: 'vi',
      speed: 1.0,
      outputDir: outDir,
    });
    const capturedNfd = JSON.parse(await fs.readFile(argsCapturePath, 'utf8'));

    assertVoiceoverResult(resNfc);
    assertVoiceoverResult(resNfd);
    assert.equal(resNfc.audioPath, resNfd.audioPath, 'NFD and NFC inputs must hash identically');
    assert.match(path.basename(resNfc.audioPath), /^cmd-vi-[0-9a-f]{8}\.wav$/);
    assert.equal(capturedNfc.text, nfcText);
    assert.equal(capturedNfd.text, nfcText, 'CommandTtsAdapter must normalize text to NFC before passing to CLI');
    assert.equal(capturedNfc.voice, 'vi-standard-1');
    assert.equal(capturedNfc.language, 'vi');
    assert.equal(capturedNfc.speed, '1');
    assert.ok(Array.isArray(resNfc.wordTimings) && resNfc.wordTimings.length === 8);

    const wavProbe = parseWavBuffer(await fs.readFile(resNfc.audioPath));
    assert.equal(wavProbe.sampleRate, 48000);
    assert.equal(wavProbe.channels, 2);
    assert.ok(Math.abs(resNfc.durationSec - 0.4) < 1e-4);

    // Ensure temporary timings file was cleaned up in finally
    await assert.rejects(() => fs.access(capturedNfc.timings), { code: 'ENOENT' });
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('CommandTtsAdapter fails loudly on non-zero exit, timeout, missing output, and spawn ENOENT', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fm-cmd-err-'));
  const helperPath = path.join(tmpDir, 'synth-helper.mjs');
  const outDir = path.join(tmpDir, 'out');
  await fs.writeFile(helperPath, SYNTH_HELPER_SOURCE, 'utf8');

  try {
    const failAdapter = new CommandTtsAdapter({
      command: process.execPath,
      args: [helperPath, '--out', '{{outPath}}'],
      env: { SYNTH_MODE: 'fail' },
    });
    await assert.rejects(
      () => failAdapter.synthesize({ text: 'Lỗi', language: 'vi', outputDir: outDir }),
      (err) =>
        err instanceof VoiceoverAdapterError &&
        err.status === 2 &&
        err.retryable === false &&
        /synthetic command failure/.test(err.message)
    );

    const timeoutAdapter = new CommandTtsAdapter({
      command: process.execPath,
      args: [helperPath, '--out', '{{outPath}}'],
      env: { SYNTH_MODE: 'timeout' },
      timeoutMs: 120,
    });
    await assert.rejects(
      () => timeoutAdapter.synthesize({ text: 'Quá hạn', language: 'vi', outputDir: outDir }),
      (err) =>
        err instanceof VoiceoverAdapterError &&
        err.retryable === true &&
        /timed out/.test(err.message)
    );

    const noOutputAdapter = new CommandTtsAdapter({
      command: process.execPath,
      args: [helperPath, '--out', '{{outPath}}'],
      env: { SYNTH_MODE: 'no-output' },
    });
    await assert.rejects(
      () => noOutputAdapter.synthesize({ text: 'Thiếu file', language: 'vi', outputDir: outDir }),
      (err) =>
        err instanceof VoiceoverAdapterError &&
        err.retryable === false &&
        /did not produce output audio file/.test(err.message)
    );

    const missingBinAdapter = new CommandTtsAdapter({
      command: path.join(tmpDir, 'does-not-exist-tts-binary'),
      args: ['--out', '{{outPath}}'],
    });
    await assert.rejects(
      () => missingBinAdapter.synthesize({ text: 'Missing', language: 'en', outputDir: outDir }),
      (err) =>
        err instanceof VoiceoverAdapterError &&
        err.retryable === false &&
        /failed to spawn/.test(err.message)
    );
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('createVoiceoverAdapterFromConfig instantiates mock, file, http, command and rejects unknown types', async () => {
  const tmpBase = path.join(os.tmpdir(), 'fm-cfg-base');

  const mockAdapter = createVoiceoverAdapterFromConfig({ type: 'mock', id: 'm1' });
  assert.ok(mockAdapter instanceof MockSilentVoiceAdapter);
  assert.equal(mockAdapter.id, 'm1');

  const fileAdapter = createVoiceoverAdapterFromConfig(
    {
      type: 'file',
      baseDir: 'voices',
      manifest: {
        beat_1: { audioPath: 'intro.wav', timestampsPath: 'intro.json' },
      },
    },
    { baseDir: tmpBase }
  );
  assert.ok(fileAdapter instanceof FileAudioVoiceAdapter);
  assert.equal(fileAdapter.baseDir, path.join(tmpBase, 'voices'));
  assert.equal(fileAdapter.manifest.beat_1.audioPath, path.join(tmpBase, 'voices', 'intro.wav'));
  assert.equal(fileAdapter.manifest.beat_1.timestampsPath, path.join(tmpBase, 'voices', 'intro.json'));

  const httpAdapter = createVoiceoverAdapterFromConfig({
    type: 'http',
    endpoint: 'http://127.0.0.1:8080/tts',
  });
  assert.ok(httpAdapter instanceof HttpTtsAdapter);

  const cmdAdapter = createVoiceoverAdapterFromConfig(
    {
      type: 'command',
      command: './scripts/tts.mjs',
      cwd: 'tools',
      args: ['--out', '{{outPath}}'],
    },
    { baseDir: tmpBase }
  );
  assert.ok(cmdAdapter instanceof CommandTtsAdapter);
  assert.equal(cmdAdapter.command, path.join(tmpBase, 'scripts', 'tts.mjs'));
  assert.equal(cmdAdapter.cwd, path.join(tmpBase, 'tools'));

  assert.throws(() => createVoiceoverAdapterFromConfig(null), TypeError);
  assert.throws(() => createVoiceoverAdapterFromConfig({}), TypeError);
  assert.throws(() => createVoiceoverAdapterFromConfig({ type: 'unknown-driver' }), RangeError);
});

test('loadLocalVoiceoverAdapter loads config, handles missing config errors, and supports fallbackToMock', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fm-local-cfg-'));
  const helperPath = path.join(tmpDir, 'synth-helper.mjs');
  const configPath = path.join(tmpDir, '.fremion.local.json');
  const missingPath = path.join(tmpDir, 'missing.local.json');
  const outDir = path.join(tmpDir, 'out');
  await fs.writeFile(helperPath, SYNTH_HELPER_SOURCE, 'utf8');

  try {
    // 1. Missing config throws actionable VoiceoverAdapterError
    await assert.rejects(
      () => loadLocalVoiceoverAdapter({ configPath: missingPath }),
      (err) =>
        err instanceof VoiceoverAdapterError &&
        err.retryable === false &&
        /VOICEOVER_INTEGRATION\.md/.test(err.message) &&
        /\.fremion\.local\.json/.test(err.message)
    );

    // 2. fallbackToMock: true returns MockSilentVoiceAdapter when missing
    const fallbackAdapter = await loadLocalVoiceoverAdapter({
      configPath: missingPath,
      fallbackToMock: true,
    });
    assert.ok(fallbackAdapter instanceof MockSilentVoiceAdapter);

    // 3. Valid local JSON config resolves relative cwd and runs end-to-end
    await fs.writeFile(
      configPath,
      JSON.stringify({
        type: 'command',
        id: 'local-test-cmd',
        command: process.execPath,
        cwd: '.',
        args: ['synth-helper.mjs', '--text', '{{text}}', '--out', '{{outPath}}'],
      }),
      'utf8'
    );

    const loaded = await loadLocalVoiceoverAdapter({ configPath });
    assert.ok(loaded instanceof CommandTtsAdapter);
    assert.equal(loaded.cwd, tmpDir);

    const res = await loaded.synthesize({
      text: 'Tích phân xác định',
      language: 'vi',
      outputDir: outDir,
    });
    assertVoiceoverResult(res);

    // 4. Respects FREMION_TTS_CONFIG env var
    const prevEnv = process.env.FREMION_TTS_CONFIG;
    try {
      process.env.FREMION_TTS_CONFIG = configPath;
      const envLoaded = await loadLocalVoiceoverAdapter();
      assert.ok(envLoaded instanceof CommandTtsAdapter);
      assert.equal(envLoaded.id, 'local-test-cmd');
    } finally {
      if (prevEnv === undefined) {
        delete process.env.FREMION_TTS_CONFIG;
      } else {
        process.env.FREMION_TTS_CONFIG = prevEnv;
      }
    }

    // 5. Rejects null / non-object JSON config cleanly with VoiceoverAdapterError
    const nullCfgPath = path.join(tmpDir, 'null.local.json');
    await fs.writeFile(nullCfgPath, 'null', 'utf8');
    await assert.rejects(
      () => loadLocalVoiceoverAdapter({ configPath: nullCfgPath }),
      (err) => err instanceof VoiceoverAdapterError && /JSON object/.test(err.message)
    );

    // 6. Rejects whitespace-only outputDir wrapped cleanly in VoiceoverAdapterError
    await assert.rejects(
      () => loaded.synthesize({ text: 'Test', language: 'vi', outputDir: '   ' }),
      (err) => err instanceof VoiceoverAdapterError && err.cause instanceof TypeError
    );
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

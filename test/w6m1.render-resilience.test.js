import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { measureTruePeak } from '../src/audio/loudness.js';
import { OfflineMixer, mixAudioGraph } from '../src/audio/offline-mixer.js';
import { decodeWav } from '../src/audio/wav-encoder.js';
import { auditAudioMix } from '../src/qa/audio-auditor.js';
import {
  MAX_CDP_COMMAND_TIMEOUT_MS,
  createBeginFrameController,
  createPageNavigator,
  launchCdpBrowser,
  validateCdpTimeoutMs,
} from '../src/render/cdp-client.js';
import { discoverFfmpegBinary, verifyMuxedMp4 } from '../src/render/ffmpeg-muxer.js';
import {
  closeSceneHarnessResources,
  parseRenderOptions,
  renderSceneToMp4,
  validateRenderOptions,
} from '../src/render/headless-renderer.js';
import { parseWavBuffer } from './e2e/lib/media-probe.mjs';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const CLI_PATH = path.join(REPO_ROOT, 'bin', 'fremion.js');
const INDEX_URL = pathToFileURL(path.join(REPO_ROOT, 'src', 'index.js')).href;

async function withTempDir(prefix, fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  try {
    return await fn(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 150 });
  }
}

async function countOrphanBrowserProcesses(marker) {
  if (!marker) return 0;
  if (process.platform === 'win32') {
    try {
      const ps = [
        '$m = $env:_FM_MARKER',
        '@(Get-CimInstance Win32_Process -Filter "Name=\'chrome.exe\' OR Name=\'msedge.exe\' OR Name=\'ffmpeg.exe\' OR Name=\'ffprobe.exe\'" -Property ProcessId,CommandLine -ErrorAction SilentlyContinue |',
        '  Where-Object { $_.CommandLine -and $_.CommandLine.IndexOf($m, [System.StringComparison]::OrdinalIgnoreCase) -ge 0 }).Count',
      ].join('\n');
      const { stdout } = await execFileAsync(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', ps],
        { env: { ...process.env, _FM_MARKER: marker }, windowsHide: true, timeout: 15_000 },
      );
      const count = Number.parseInt(String(stdout).trim(), 10);
      return Number.isFinite(count) ? count : 0;
    } catch {
      return 0;
    }
  }
  try {
    const { stdout } = await execFileAsync('ps', ['-eo', 'pid,args'], { timeout: 10_000 });
    return String(stdout)
      .split(/\r?\n/)
      .filter((line) => line.includes(marker) && /(?:chrome|chromium|msedge|ffmpeg|ffprobe)/i.test(line))
      .length;
  } catch {
    return 0;
  }
}

async function extractPngFrame(ffmpegPath, mp4Path, frameIndex, outPngPath) {
  await execFileAsync(
    ffmpegPath,
    [
      '-y',
      '-hide_banner',
      '-loglevel',
      'error',
      '-i',
      mp4Path,
      '-vf',
      `select='eq(n\\,${frameIndex})'`,
      '-vframes',
      '1',
      outPngPath,
    ],
    { windowsHide: true, timeout: 30_000 },
  );
  return fs.readFile(outPngPath);
}

function makeAnimatedChunkSceneSource({
  id = 'w6m1-chunk-scene',
  durationInFrames = 30,
  hotAudio = false,
  throwOnFrame = null,
} = {}) {
  const audioSetup = hotAudio
    ? `  for (let i = 0; i < 8; i++) {
    ctx.timeline.sfx({ preset: 'impact', volume: 1.5, seed: 200 + i }, 0.12);
  }`
    : `  ctx.timeline.sfx({ preset: 'chime', volume: 0.55, seed: 42 }, 0.05);`;
  const throwBlock = Number.isInteger(throwOnFrame)
    ? `\nexport function evaluate(frame) {\n  if (frame === ${throwOnFrame}) throw new Error('Simulated recycled batch failure at ' + frame);\n}\n`
    : '';

  return `import { PALETTE, TextNode } from ${JSON.stringify(INDEX_URL)};

export const id = ${JSON.stringify(id)};
export const width = 640;
export const height = 360;
export const fps = 30;
export const durationInFrames = ${durationInFrames};

export function setup(ctx) {
  const label = new TextNode({
    id: 'w6m1_label',
    text: 'Kiểm thử W6-M1'.normalize('NFC'),
    x: -100,
    y: 0,
    fontSize: 36,
    color: PALETTE.inkPure,
    opacity: 1,
    renderGate: ctx.renderGate,
  });
  ctx.stage.add(label);
  ctx.timeline.to(label, { x: 100 }, { at: 0, duration: ${durationInFrames / 30}, ease: 'linear' });
${audioSetup}
}
${throwBlock}`;
}

test('W6-M1 option validation rejects invalid recycleEvery, cdpTimeoutMs, and peakSafe loudly (API + CLI)', async () => {
  const base = { outPath: 'out.mp4' };

  const defNonChunk = parseRenderOptions(base);
  assert.equal(defNonChunk.recycleEvery, 0);
  assert.equal(defNonChunk.cdpTimeoutMs, 45_000);
  assert.equal(defNonChunk.peakSafe, true);

  const defChunk = validateRenderOptions({ ...base, chunks: true });
  assert.equal(defChunk.recycleEvery, 8);
  assert.equal(defChunk.cdpTimeoutMs, 45_000);
  assert.equal(defChunk.peakSafe, true);

  assert.equal(parseRenderOptions({ ...base, chunks: true, recycleEvery: 0 }).recycleEvery, 0);
  assert.equal(parseRenderOptions({ ...base, chunks: true, recycleEvery: 3 }).recycleEvery, 3);
  assert.equal(parseRenderOptions({ ...base, cdpTimeoutMs: 5000 }).cdpTimeoutMs, 5000);
  assert.equal(parseRenderOptions({ ...base, cdpTimeoutMs: 12000 }).cdpTimeoutMs, 12000);
  assert.equal(parseRenderOptions({ ...base, peakSafe: false }).peakSafe, false);

  for (const badRecycle of [-1, -100, 1.5, Number.NaN, Infinity, -Infinity, 'abc', '8', null, {}]) {
    assert.throws(
      () => parseRenderOptions({ ...base, chunks: true, recycleEvery: badRecycle }),
      RangeError,
      `Expected RangeError for recycleEvery=${String(badRecycle)}`,
    );
  }

  for (const badTimeout of [
    0,
    -1,
    1000,
    4999,
    5000.5,
    MAX_CDP_COMMAND_TIMEOUT_MS + 1,
    Number.NaN,
    Infinity,
    -Infinity,
    'bad',
    '12000',
    null,
    {},
  ]) {
    assert.throws(
      () => parseRenderOptions({ ...base, cdpTimeoutMs: badTimeout }),
      RangeError,
      `Expected RangeError for parseRenderOptions cdpTimeoutMs=${String(badTimeout)}`,
    );
    assert.throws(
      () => validateCdpTimeoutMs(badTimeout),
      RangeError,
      `Expected RangeError for validateCdpTimeoutMs(${String(badTimeout)})`,
    );
    await assert.rejects(
      () => launchCdpBrowser({ commandTimeoutMs: badTimeout }),
      RangeError,
      `Expected RangeError for launchCdpBrowser({ commandTimeoutMs: ${String(badTimeout)} })`,
    );
  }

  for (const badPeakSafe of ['true', 'false', 1, 0, null, {}]) {
    assert.throws(
      () => parseRenderOptions({ ...base, peakSafe: badPeakSafe }),
      TypeError,
      `Expected TypeError for parseRenderOptions peakSafe=${String(badPeakSafe)}`,
    );
    assert.throws(
      () => new OfflineMixer({ peakSafe: badPeakSafe }),
      TypeError,
      `Expected TypeError for OfflineMixer peakSafe=${String(badPeakSafe)}`,
    );
  }

  // CLI --help and invalid CLI flag rejections leave zero partial outputs
  const { stdout: helpOut } = await execFileAsync(process.execPath, [CLI_PATH, '--help'], {
    windowsHide: true,
    timeout: 10_000,
  });
  assert.match(helpOut, /--recycle-every/);
  assert.match(helpOut, /--cdp-timeout/);

  await withTempDir('fm-w6m1-cli-val-', async (dir) => {
    const scenePath = path.join(dir, 'scene.mjs');
    await fs.writeFile(scenePath, makeAnimatedChunkSceneSource({ durationInFrames: 10 }), 'utf8');
    const neverOut = path.join(dir, 'never.mp4');

    for (const [label, extraArgs] of [
      ['neg-recycle', ['--recycle-every', '-1']],
      ['float-recycle', ['--recycle-every', '1.5']],
      ['str-recycle', ['--recycle-every', 'abc']],
      ['low-timeout', ['--cdp-timeout', '1000']],
      ['edge-low-timeout', ['--cdp-timeout', '4999']],
      ['overflow-timeout', ['--cdp-timeout', String(MAX_CDP_COMMAND_TIMEOUT_MS + 1)]],
      ['float-timeout', ['--cdp-timeout', '5000.5']],
      ['str-timeout', ['--cdp-timeout', 'bad']],
    ]) {
      await assert.rejects(
        () => execFileAsync(
          process.execPath,
          [CLI_PATH, 'render', scenePath, '--out', neverOut, ...extraArgs],
          { windowsHide: true, timeout: 15_000 },
        ),
        (err) => {
          assert.notEqual(err.code, 0, `${label}: expected non-zero exit code`);
          assert.match(String(err.stderr || err.message), /recycle-every|cdp-timeout/i);
          return true;
        },
      );
      await assert.rejects(() => fs.access(neverOut), { code: 'ENOENT' });
    }
  });
});

test('W6-M1 chunk worker recycling renders bit-identical frames vs recycleEvery=0 with zero temp/Chrome leaks', async () => {
  await withTempDir('fm-w6m1-recycle-', async (dir) => {
    const scenePath = path.join(dir, 'recycle-scene.mjs');
    await fs.writeFile(scenePath, makeAnimatedChunkSceneSource({ durationInFrames: 30 }), 'utf8');

    const markerWs = `fm-w6m1-ws-${process.pid}-`;
    const markerHr = `fm-w6m1-hr-${process.pid}-`;
    const beforeTmp = new Set(await fs.readdir(os.tmpdir()));

    const outRecycled = path.join(dir, 'recycled.mp4');
    const resRecycled = await renderSceneToMp4(scenePath, {
      outPath: outRecycled,
      chunks: true,
      chunkFrames: 10,
      recycleEvery: 2,
      cdpTimeoutMs: 15_000,
      resume: false,
      concurrency: 1,
      cacheDir: path.join(dir, 'cache-recycled'),
      workspacePrefix: markerWs,
      tempPrefix: markerHr,
    });

    assert.equal(resRecycled.probe.nbFrames, 30);
    assert.equal(resRecycled.stats.chunksTotal, 3);
    assert.equal(resRecycled.stats.chunksRendered, 3);
    assert.ok(resRecycled.stats.workerSessions >= 2, `Expected workerSessions >= 2, got ${resRecycled.stats.workerSessions}`);
    assert.ok(resRecycled.stats.chunksRecycled >= 1, `Expected chunksRecycled >= 1, got ${resRecycled.stats.chunksRecycled}`);
    assert.equal(resRecycled.stats.workerSessions, 2);
    assert.equal(resRecycled.stats.chunksRecycled, 1);

    const outSingle = path.join(dir, 'single-session.mp4');
    const resSingle = await renderSceneToMp4(scenePath, {
      outPath: outSingle,
      chunks: true,
      chunkFrames: 10,
      recycleEvery: 0,
      resume: false,
      concurrency: 1,
      cacheDir: path.join(dir, 'cache-single'),
      workspacePrefix: markerWs,
      tempPrefix: markerHr,
    });

    assert.equal(resSingle.probe.nbFrames, 30);
    assert.equal(resSingle.stats.workerSessions, 1);
    assert.equal(resSingle.stats.chunksRecycled, 0);

    await verifyMuxedMp4(outRecycled, { width: 640, height: 360, fps: 30 });
    await verifyMuxedMp4(outSingle, { width: 640, height: 360, fps: 30 });

    const ffmpegPath = await discoverFfmpegBinary();
    for (const fIdx of [0, 10, 15, 20, 29]) {
      const frameA = await extractPngFrame(ffmpegPath, outRecycled, fIdx, path.join(dir, `rec-${fIdx}.png`));
      const frameB = await extractPngFrame(ffmpegPath, outSingle, fIdx, path.join(dir, `sng-${fIdx}.png`));
      assert.equal(
        Buffer.compare(frameA, frameB),
        0,
        `Frame ${fIdx} must be bit-identical between recycleEvery=2 and recycleEvery=0`,
      );
    }

    // Concurrent multi-worker recycling (4 chunks, concurrency=2, recycleEvery=2)
    const outConcurrent = path.join(dir, 'concurrent.mp4');
    const resConcurrent = await renderSceneToMp4(scenePath, {
      outPath: outConcurrent,
      chunks: true,
      chunkFrames: 8,
      recycleEvery: 2,
      resume: false,
      concurrency: 2,
      cacheDir: path.join(dir, 'cache-concurrent'),
      workspacePrefix: markerWs,
      tempPrefix: markerHr,
    });
    assert.equal(resConcurrent.probe.nbFrames, 30);
    assert.equal(resConcurrent.stats.chunksTotal, 4);
    assert.equal(resConcurrent.stats.chunksRendered, 4);
    assert.ok(resConcurrent.stats.workerSessions >= 2);
    await verifyMuxedMp4(outConcurrent, { width: 640, height: 360, fps: 30 });

    // CLI --recycle-every + --cdp-timeout integration
    const outCli = path.join(dir, 'cli-recycled.mp4');
    const { stdout: cliStdout } = await execFileAsync(
      process.execPath,
      [
        CLI_PATH,
        'render',
        scenePath,
        '--out',
        outCli,
        '--chunks',
        '--chunk-frames',
        '10',
        '--recycle-every',
        '2',
        '--cdp-timeout',
        '12000',
        '--cache-dir',
        path.join(dir, 'cache-cli'),
      ],
      { cwd: REPO_ROOT, windowsHide: true, timeout: 180_000 },
    );
    assert.match(cliStdout, /sessions=2/);
    assert.match(cliStdout, /recycled=1/);
    await verifyMuxedMp4(outCli, { width: 640, height: 360, fps: 30 });

    const afterTmp = await fs.readdir(os.tmpdir());
    const leakedDirs = afterTmp.filter(
      (name) => !beforeTmp.has(name) && (name.startsWith(markerWs) || name.startsWith(markerHr)),
    );
    assert.deepEqual(leakedDirs, [], `Leaked temp dirs found: ${leakedDirs}`);

    const orphanCount = await countOrphanBrowserProcesses(markerWs);
    assert.equal(orphanCount, 0, `Expected 0 orphan Chrome/FFmpeg processes for marker ${markerWs}`);
  });
});

test('W6-M1 forwards and enforces cdpTimeoutMs on real Chrome CDP commands with clean teardown', async () => {
  const markerWs = `fm-w6m1-timeout-${process.pid}-`;
  const cdp = await launchCdpBrowser({
    width: 320,
    height: 180,
    commandTimeoutMs: 5_000,
    workspacePrefix: markerWs,
  });

  try {
    assert.equal(cdp.commandTimeoutMs, 5_000);
    assert.equal(await cdp.evaluate(() => 21 + 21), 42);

    await assert.rejects(
      () => cdp.evaluate(() => new Promise(() => {})),
      /CDP Runtime\.evaluate timed out after 5000ms/,
    );
  } finally {
    await cdp.close();
  }

  // Page.captureScreenshot also honors commandTimeoutMs without retrying timeouts 3x
  const cdpShot = await launchCdpBrowser({
    width: 320,
    height: 180,
    commandTimeoutMs: 5_000,
    workspacePrefix: markerWs,
  });
  try {
    await cdpShot.evaluate(() => {
      setTimeout(() => {
        while (true) {}
      }, 5);
    });
    // Wait until the renderer main thread has deterministically entered the infinite loop
    // so fast runners cannot complete Page.captureScreenshot before the 5ms timer fires.
    await new Promise((r) => setTimeout(r, 80));
    const t0 = performance.now();
    await assert.rejects(
      () => cdpShot.captureScreenshot({ format: 'png' }),
      /CDP Page\.captureScreenshot timed out after 5000ms/,
    );
    const elapsed = performance.now() - t0;
    assert.ok(elapsed < 10_000, `Timeout should fail in ~5s without 3x retry, took ${Math.round(elapsed)}ms`);
  } finally {
    await cdpShot.close();
  }

  const orphanCount = await countOrphanBrowserProcesses(markerWs);
  assert.equal(orphanCount, 0, 'Expected 0 orphan Chrome processes after timed-out CDP session close');
});

test('W6-M1 cleans up cleanly on mid-batch #2 error (and concurrent worker failure) and supports --no-mastering MP4 true-peak safety', async () => {
  await withTempDir('fm-w6m1-err-audio-', async (dir) => {
    const markerWs = `fm-w6m1-errws-${process.pid}-`;
    const markerHr = `fm-w6m1-errhr-${process.pid}-`;
    const beforeTmp = new Set(await fs.readdir(os.tmpdir()));

    // 1. Mid-batch #2 failure (recycleEvery=2, chunkFrames=10, fail at frame 22 in chunk 3)
    const failScene = path.join(dir, 'fail-batch2.mjs');
    await fs.writeFile(
      failScene,
      makeAnimatedChunkSceneSource({ durationInFrames: 30, throwOnFrame: 22 }),
      'utf8',
    );
    const cacheFail = path.join(dir, 'cache-fail');
    const failOut = path.join(dir, 'should-not-exist.mp4');

    await assert.rejects(
      () => renderSceneToMp4(failScene, {
        outPath: failOut,
        chunks: true,
        chunkFrames: 10,
        recycleEvery: 2,
        concurrency: 1,
        cacheDir: cacheFail,
        workspacePrefix: markerWs,
        tempPrefix: markerHr,
      }),
      /Simulated recycled batch failure at 22/,
    );
    await assert.rejects(() => fs.access(failOut), { code: 'ENOENT' });

    const cacheBuckets = await fs.readdir(cacheFail);
    assert.equal(cacheBuckets.length, 1);
    const cachedFiles = (await fs.readdir(path.join(cacheFail, cacheBuckets[0]))).sort();
    assert.deepEqual(cachedFiles, [
      'chunk_000000_000009.meta.json',
      'chunk_000000_000009.mp4',
      'chunk_000010_000019.meta.json',
      'chunk_000010_000019.mp4',
    ]);

    // 2. Concurrent worker failure drains all workers cleanly (0 temp dirs & 0 orphan Chrome)
    const concFailOut = path.join(dir, 'conc-fail.mp4');
    await assert.rejects(
      () => renderSceneToMp4(failScene, {
        outPath: concFailOut,
        chunks: true,
        chunkFrames: 8,
        recycleEvery: 1,
        concurrency: 2,
        cacheDir: path.join(dir, 'cache-conc-fail'),
        workspacePrefix: markerWs,
        tempPrefix: markerHr,
      }),
      /Simulated recycled batch failure at 22/,
    );
    await assert.rejects(() => fs.access(concFailOut), { code: 'ENOENT' });

    // 3. Hot audio rendered via CLI --no-mastering stays peak-safe in demuxed AAC audio
    const hotScene = path.join(dir, 'hot-audio.mjs');
    await fs.writeFile(hotScene, makeAnimatedChunkSceneSource({ durationInFrames: 30, hotAudio: true }), 'utf8');
    const hotMp4 = path.join(dir, 'hot-no-mastering.mp4');
    await execFileAsync(
      process.execPath,
      [CLI_PATH, 'render', hotScene, '--out', hotMp4, '--no-mastering'],
      { cwd: REPO_ROOT, windowsHide: true, timeout: 120_000 },
    );

    const ffmpegPath = await discoverFfmpegBinary();
    const demuxWav = path.join(dir, 'hot-demux.wav');
    await execFileAsync(
      ffmpegPath,
      ['-y', '-i', hotMp4, '-vn', '-acodec', 'pcm_f32le', '-ar', '48000', '-ac', '2', demuxWav],
      { windowsHide: true, timeout: 60_000 },
    );
    const decoded = decodeWav(await fs.readFile(demuxWav));
    const tp = measureTruePeak(decoded);
    assert.ok(
      tp.truePeakDbtp <= -0.8,
      `Expected --no-mastering demuxed AAC truePeakDbtp <= -0.8 dBTP (from -1.0 dBTP WAV), got ${tp.truePeakDbtp}`,
    );

    const afterTmp = await fs.readdir(os.tmpdir());
    const leakedDirs = afterTmp.filter(
      (name) => !beforeTmp.has(name) && (name.startsWith(markerWs) || name.startsWith(markerHr)),
    );
    assert.deepEqual(leakedDirs, [], `Leaked temp dirs after failure: ${leakedDirs}`);
    assert.equal(await countOrphanBrowserProcesses(markerWs), 0);
  });
});

test('W6-M1 OfflineMixer enforces <= -1.0 dBTP true-peak safety by default even when mastering=false, and honors peakSafe=false opt-out', async () => {
  const sr = 48_000;
  // 45-deg phase-shifted fs/4 (12 kHz) sine at amplitude 0.94:
  // sample peak is 0.94 * sqrt(2)/2 ~= 0.665 (below 0.85 sample limiter!),
  // while 4x inter-sample true peak is ~0.94 (-0.54 dBTP > -1.0 dBTP)!
  const len = Math.round(0.4 * sr);
  const left = new Float32Array(len);
  const right = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    const s = 0.94 * Math.sin((2 * Math.PI * 12_000 * i) / sr + Math.PI / 4);
    left[i] = s;
    right[i] = s;
  }

  const graph = {
    durationSec: 0.4,
    sampleRate: sr,
    sfxEvents: [],
    voiceTracks: [{ time: 0, durationSec: 0.4, pcm: { left, right, sampleRate: sr }, volume: 1.0 }],
    bgmTracks: [],
  };

  // 1. Default OfflineMixer (mastering: false, implicit peakSafe: true) catches inter-sample overshoot <= -1.0 dBTP
  const defaultMixer = new OfflineMixer({ sampleRate: sr });
  assert.equal(defaultMixer.mastering, false);
  assert.equal(defaultMixer.peakSafe, true);
  const safeMix = await defaultMixer.mix(graph);
  assert.equal(safeMix.loudness, null);

  const safeWavTp = measureTruePeak(decodeWav(safeMix.wavBytes));
  assert.ok(
    safeWavTp.truePeakDbtp <= -1.0 + 1e-3,
    `Expected default OfflineMixer truePeakDbtp <= -1.0 dBTP, got ${safeWavTp.truePeakDbtp}`,
  );
  assert.equal(parseWavBuffer(safeMix.wavBytes).clippingCount, 0);

  // 2. Explicit peakSafe: false opt-out preserves legacy sample-domain limiter only
  const legacyMixer = new OfflineMixer({ sampleRate: sr, peakSafe: false });
  assert.equal(legacyMixer.peakSafe, false);
  const legacyMix = await legacyMixer.mix(graph);
  const legacyWavTp = measureTruePeak(decodeWav(legacyMix.wavBytes));
  assert.ok(
    legacyWavTp.truePeakDbtp > -0.7,
    `Expected peakSafe: false to preserve legacy inter-sample true peak (~-0.54 dBTP), got ${legacyWavTp.truePeakDbtp}`,
  );

  // 3. Per-call .mix(..., { peakSafe }) overrides constructor setting cleanly
  const overrideOff = await defaultMixer.mix(graph, { peakSafe: false });
  assert.ok(measureTruePeak(decodeWav(overrideOff.wavBytes)).truePeakDbtp > -0.7);

  const overrideOn = await legacyMixer.mix(graph, { peakSafe: true });
  assert.ok(measureTruePeak(decodeWav(overrideOn.wavBytes)).truePeakDbtp <= -1.0 + 1e-3);

  // 4. Hot concurrent transient via mixAudioGraph default (mastering: false) passes AudioAuditor true-peak check
  const hotTransientGraph = {
    durationSec: 1.0,
    sampleRate: sr,
    sfxEvents: Array.from({ length: 10 }, (_, i) => ({
      time: 0.1,
      preset: 'impact',
      volume: 1.5,
      seed: 300 + i,
    })),
    voiceTracks: [],
    bgmTracks: [],
  };
  const hotSafe = await mixAudioGraph(hotTransientGraph);
  const audioAudit = auditAudioMix(decodeWav(hotSafe.wavBytes), null, {
    strictLoudness: false,
    strictTruePeak: true,
  });
  assert.equal(
    audioAudit.passed,
    true,
    `Expected default mixAudioGraph to pass strictTruePeak AudioAuditor, got ${JSON.stringify(audioAudit.errors)}`,
  );
});

test('W6-M1 remediation: beginFrame timeout fails fast without screenshot fallback, navigate defaults timeout without unhandledRejection, and OfflineMixer validates sampleRate', async () => {
  // 1a. createBeginFrameController.probe() rethrows timeout immediately without fallback
  let probeFallbackCalls = 0;
  const probeTimeoutCtrl = createBeginFrameController(
    async (method) => {
      if (method === 'HeadlessExperimental.enable') return {};
      if (method === 'HeadlessExperimental.beginFrame') {
        throw new Error('CDP HeadlessExperimental.beginFrame timed out after 5000ms');
      }
      throw new Error(`Unexpected ${method}`);
    },
    async () => {
      probeFallbackCalls++;
      return Buffer.from('FALLBACK');
    },
  );
  await assert.rejects(() => probeTimeoutCtrl.probe(), /timed out after 5000ms/);
  await assert.rejects(() => probeTimeoutCtrl.beginFrame({ fallback: true }), /timed out after 5000ms/);
  assert.equal(probeFallbackCalls, 0);

  // 1b. HeadlessExperimental.enable timeout also fails fast instead of being swallowed
  let enableFallbackCalls = 0;
  const enableTimeoutCtrl = createBeginFrameController(
    async (method) => {
      if (method === 'HeadlessExperimental.enable') {
        throw new Error('CDP HeadlessExperimental.enable timed out after 5000ms');
      }
      throw new Error(`Unexpected ${method}`);
    },
    async () => {
      enableFallbackCalls++;
      return Buffer.from('FALLBACK');
    },
  );
  await assert.rejects(() => enableTimeoutCtrl.probe(), /timed out after 5000ms/);
  assert.equal(enableFallbackCalls, 0);

  // 1c. Mid-stream beginFrame() timeout rethrows immediately even when fallback: true
  let midFallbackCalls = 0;
  let bfCalls = 0;
  const bfTimeoutCtrl = createBeginFrameController(
    async (method, params) => {
      if (method === 'HeadlessExperimental.enable') return {};
      if (method === 'HeadlessExperimental.beginFrame') {
        if (params.noDisplayUpdates) return { hasDamage: false };
        bfCalls++;
        throw new Error('CDP HeadlessExperimental.beginFrame timed out after 5000ms');
      }
      throw new Error(`Unexpected ${method}`);
    },
    async () => {
      midFallbackCalls++;
      return Buffer.from('FALLBACK');
    },
  );
  assert.deepEqual(await bfTimeoutCtrl.probe(), { supported: true, reason: null });
  await assert.rejects(() => bfTimeoutCtrl.beginFrame({ fallback: true }), /timed out after 5000ms/);
  assert.equal(bfCalls, 1);
  assert.equal(midFallbackCalls, 0);

  // 2a. createPageNavigator defaults timeout to commandTimeoutMs and honors explicit navOpts.timeoutMs
  const noopCdp = {
    send: async () => ({}),
    on: () => () => {},
  };
  const navDefault = createPageNavigator(noopCdp, 35);
  await assert.rejects(
    () => navDefault('http://127.0.0.1/slow'),
    /Navigation to "http:\/\/127\.0\.0\.1\/slow" timed out after 35ms/,
  );
  await assert.rejects(
    () => navDefault('http://127.0.0.1/explicit', { timeoutMs: 20 }),
    /Navigation to "http:\/\/127\.0\.0\.1\/explicit" timed out after 20ms/,
  );
  for (const badNavTimeout of [null, 0, -5, Number.NaN, Infinity, '20']) {
    await assert.rejects(
      () => navDefault('http://127.0.0.1/invalid-timeout', { timeoutMs: badNavTimeout }),
      RangeError,
    );
  }

  // 2b. Slow Page.navigate (both rejecting and resolving AFTER loadPromise timer fires) emits zero unhandledRejection
  const unhandled = [];
  const onUnhandled = (reason) => unhandled.push(reason);
  process.on('unhandledRejection', onUnhandled);
  try {
    const slowRejectCdp = {
      send: async () => {
        await new Promise((r) => setTimeout(r, 70));
        throw new Error('CDP Page.navigate timed out after 70ms');
      },
      on: () => () => {},
    };
    const navSlowReject = createPageNavigator(slowRejectCdp, 45_000);
    await assert.rejects(
      () => navSlowReject('http://127.0.0.1/hang', { timeoutMs: 15 }),
      /CDP Page\.navigate timed out after 70ms/,
    );

    const slowResolveCdp = {
      send: async () => {
        await new Promise((r) => setTimeout(r, 70));
        return {};
      },
      on: () => () => {},
    };
    const navSlowResolve = createPageNavigator(slowResolveCdp, 45_000);
    await assert.rejects(
      () => navSlowResolve('http://127.0.0.1/hang-resolve', { timeoutMs: 15 }),
      /Navigation to "http:\/\/127\.0\.0\.1\/hang-resolve" timed out after 15ms/,
    );

    await new Promise((r) => setTimeout(r, 30));
    assert.deepEqual(unhandled, [], 'Expected zero unhandledRejection events on slow Page.navigate');
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }

  // 3. OfflineMixer rejects invalid sampleRate in constructor & .mix(), and rejects peakSafe: null upfront
  for (const badSr of [0, -1, Number.NaN, Infinity, -Infinity, null, '48000']) {
    assert.throws(() => new OfflineMixer({ sampleRate: badSr }), RangeError);
  }
  const validMixer = new OfflineMixer();
  assert.equal(validMixer.sampleRate, 48_000);
  for (const badSr of [0, -1, Number.NaN, Infinity]) {
    await assert.rejects(
      () => validMixer.mix({ durationSec: 0.1, sfxEvents: [], voiceTracks: [], bgmTracks: [] }, { sampleRate: badSr }),
      RangeError,
    );
  }
  await assert.rejects(
    () => validMixer.mix({ durationSec: 0.1, sfxEvents: [], voiceTracks: [], bgmTracks: [] }, { peakSafe: null }),
    TypeError,
  );

  // 4. closeSceneHarnessResources always closes harnessServer even if cdp.close() throws, without masking primaryError
  {
    let serverClosed = 0;
    await assert.rejects(
      () => closeSceneHarnessResources(
        { close: async () => { throw new Error('cdp-close-fail'); } },
        { close: async () => { serverClosed++; } },
        null,
      ),
      /cdp-close-fail/,
    );
    assert.equal(serverClosed, 1);
  }
  {
    let serverClosed = 0;
    await closeSceneHarnessResources(
      { close: async () => { throw new Error('cdp-close-fail'); } },
      { close: async () => { serverClosed++; } },
      new Error('primary-fail'),
    );
    assert.equal(serverClosed, 1);
  }
  {
    let serverClosed = 0;
    await assert.rejects(
      () => closeSceneHarnessResources(
        { close: async () => { throw new Error('cdp-close-fail'); } },
        { close: async () => { serverClosed++; throw new Error('server-close-fail'); } },
        null,
      ),
      /cdp-close-fail/,
    );
    assert.equal(serverClosed, 1);
  }
  {
    let serverClosed = 0;
    await assert.rejects(
      () => closeSceneHarnessResources(
        { close: async () => {} },
        { close: async () => { serverClosed++; throw new Error('server-close-fail'); } },
        null,
      ),
      /server-close-fail/,
    );
    assert.equal(serverClosed, 1);
  }
  {
    let serverClosed = 0;
    await closeSceneHarnessResources(
      { close: async () => { throw new Error('cdp-close-fail'); } },
      { close: async () => { serverClosed++; throw new Error('server-close-fail'); } },
      new Error('primary-fail'),
    );
    assert.equal(serverClosed, 1);
  }
});

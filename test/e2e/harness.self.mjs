import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

import {
  assertBufferEqualDeterministic,
  assertNoEdgeBleed,
  assertValidMp4,
  assertValidWav,
  assertWcagContrast,
  assertZeroConsoleErrors,
} from './lib/assert-e2e.mjs';
import { createBrowserClient, withPage } from './lib/cdp-browser.mjs';
import { createCli, removeWorkspace, runFremion, startStudio, withWorkspace } from './lib/cli.mjs';
import {
  createMockVoiceoverAdapter,
  makeFremionSceneSource,
  makeDirectorBrief,
  makeMalformedExcalidraw,
  makePngBuffer,
  makeVoiceoverAdapterSource,
  makeValidExcalidraw,
  makeWavBuffer,
  writeFremionScene,
  writeVoiceoverAdapter,
} from './lib/fixtures.mjs';
import {
  analyzePng,
  analyzePngBuffer,
  checkEdgeBleed,
  computeContrastRatio,
  extractKeyframes,
  parsePng,
  parsePngBuffer,
  parseWav,
  parseWavBuffer,
  probeMp4,
} from './lib/media-probe.mjs';
import { requireToolchain, resolveToolchain } from './lib/toolchain.mjs';
import { discoverTests, main as runE2eMain, parseCliArgs, runSuite } from './run-e2e.mjs';

const execFileAsync = promisify(execFile);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');

const tempRoots = [];
async function makeTestDir(sub) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), `fremion-e2e-self-${sub}-`));
  tempRoots.push(dir);
  return dir;
}

after(async () => {
  const settled = await Promise.allSettled(tempRoots.map((dir) => removeWorkspace(dir)));
  const failures = settled.filter((r) => r.status === 'rejected');
  if (failures.length > 0) {
    throw new AggregateError(
      failures.map((f) => f.reason),
      `Failed to clean up ${failures.length} temporary test directory(ies)`,
    );
  }
});

describe('E1 Toolchain Discovery (toolchain.mjs)', () => {
  it('discovers real node (>=22), ffmpeg, ffprobe, and chrome/edge on host', async () => {
    const tc = await resolveToolchain();
    assert.equal(tc.node.ok, true);
    assert.ok(tc.node.major >= 22);
    assert.equal(tc.ffmpeg.ok, true, tc.ffmpeg.error);
    assert.ok(tc.ffmpeg.version && tc.ffmpeg.version.length > 0);
    assert.equal(tc.ffprobe.ok, true, tc.ffprobe.error);
    assert.ok(tc.ffprobe.version && tc.ffprobe.version.length > 0);
    assert.equal(tc.browser.ok, true, tc.browser.error);
    assert.ok(['chrome', 'edge'].includes(tc.browser.kind));
    assert.ok(tc.browser.version && tc.browser.version.length > 0);

    requireToolchain(tc, ['node', 'ffmpeg', 'ffprobe', 'browser']);
  });

  it('respects FREMION_CHROME_PATH > CHROME_PATH > PATH > standard path precedence and FFMPEG_PATH/FFPROBE_PATH overrides', async () => {
    const existing = new Set([
      'C:\\custom\\chrome-cw.exe',
      'C:\\custom\\chrome-std.exe',
      'C:\\custom\\ffmpeg.exe',
      'C:\\custom\\ffprobe.exe',
      'C:\\path\\msedge.exe',
      'C:\\altpath\\ffmpeg.cmd',
    ]);
    const accessFn = async (p) => {
      if (!existing.has(p)) {
        const err = new Error(`ENOENT: ${p}`);
        err.code = 'ENOENT';
        throw err;
      }
    };
    const execFn = async (cmd) => {
      if (cmd === 'where.exe' || cmd === 'which') {
        throw new Error(`locator subprocess ${cmd} must not be invoked`);
      }
      if (cmd === 'powershell.exe') return { stdout: '158.0.0.1\r\n', stderr: '' };
      if (cmd === 'C:\\custom\\ffmpeg.exe') return { stdout: 'ffmpeg version custom-1\n', stderr: '' };
      if (cmd === 'C:\\custom\\ffprobe.exe') return { stdout: 'ffprobe version custom-1\n', stderr: '' };
      if (cmd === 'C:\\altpath\\ffmpeg.cmd') return { stdout: 'ffmpeg version cmd-1\n', stderr: '' };
      throw new Error(`unexpected exec: ${cmd}`);
    };

    const tc1 = await resolveToolchain({
      platform: 'win32',
      env: {
        FREMION_CHROME_PATH: 'C:\\custom\\chrome-cw.exe',
        CHROME_PATH: 'C:\\custom\\chrome-std.exe',
        FFMPEG_PATH: 'C:\\custom\\ffmpeg.exe',
        FFPROBE_PATH: 'C:\\custom\\ffprobe.exe',
      },
      accessFn,
      execFn,
    });
    assert.equal(tc1.browser.path, 'C:\\custom\\chrome-cw.exe');
    assert.equal(tc1.browser.source, 'env:FREMION_CHROME_PATH');
    assert.equal(tc1.ffmpeg.path, 'C:\\custom\\ffmpeg.exe');
    assert.equal(tc1.ffprobe.path, 'C:\\custom\\ffprobe.exe');

    const tc2 = await resolveToolchain({
      platform: 'win32',
      env: { CHROME_PATH: 'C:\\custom\\chrome-std.exe' },
      accessFn,
      execFn,
    });
    assert.equal(tc2.browser.path, 'C:\\custom\\chrome-std.exe');
    assert.equal(tc2.browser.source, 'env:CHROME_PATH');

    const tc3 = await resolveToolchain({
      platform: 'win32',
      env: { PATH: 'C:\\path' },
      accessFn,
      execFn,
    });
    assert.equal(tc3.browser.path, 'C:\\path\\msedge.exe');
    assert.equal(tc3.browser.kind, 'edge');
    assert.equal(tc3.browser.source, 'path');

    const tcPathext = await resolveToolchain({
      platform: 'win32',
      env: { PATH: 'C:\\altpath;C:\\path', PATHEXT: '.COM;.CMD;.EXE' },
      accessFn,
      execFn,
    });
    assert.equal(tcPathext.ffmpeg.ok, true);
    assert.equal(tcPathext.ffmpeg.path, 'C:\\altpath\\ffmpeg.cmd');
    assert.equal(tcPathext.ffmpeg.source, 'path');
    assert.equal(tcPathext.browser.path, 'C:\\path\\msedge.exe');

    const tcCasePath = await resolveToolchain({
      platform: 'win32',
      env: { Path: 'C:\\path' },
      accessFn,
      execFn,
    });
    assert.equal(tcCasePath.browser.ok, true);
    assert.equal(tcCasePath.browser.path, 'C:\\path\\msedge.exe');
    assert.equal(tcCasePath.browser.source, 'path');

    const tcNoPath = await resolveToolchain({
      platform: 'win32',
      env: {},
      accessFn,
      execFn,
    });
    assert.equal(tcNoPath.ffmpeg.ok, false);
    assert.equal(tcNoPath.ffmpeg.path, null);
    assert.equal(tcNoPath.ffprobe.ok, false);
    assert.equal(tcNoPath.ffprobe.path, null);
    assert.equal(tcNoPath.browser.ok, false);
    assert.equal(tcNoPath.browser.path, null);

    const tcBrokenOverride = await resolveToolchain({
      platform: 'win32',
      env: {
        PATH: 'C:\\path',
        FFMPEG_PATH: 'C:\\missing\\ffmpeg.exe',
        FREMION_CHROME_PATH: 'C:\\missing\\chrome.exe',
      },
      accessFn,
      execFn,
    });
    assert.equal(tcBrokenOverride.ffmpeg.ok, false);
    assert.equal(tcBrokenOverride.ffmpeg.source, 'env');
    assert.equal(tcBrokenOverride.browser.ok, false);
    assert.equal(tcBrokenOverride.browser.source, 'env:FREMION_CHROME_PATH');
    assert.throws(
      () => requireToolchain(tcBrokenOverride, ['ffmpeg', 'browser']),
      /FFMPEG_PATH.*FREMION_CHROME_PATH/,
    );
  });

  it('rejects directory paths in FFMPEG_PATH, FFPROBE_PATH, FREMION_CHROME_PATH, and CHROME_PATH', async () => {
    const dir = await makeTestDir('tc-dir');
    const tcDir = await resolveToolchain({
      env: {
        FFMPEG_PATH: dir,
        FFPROBE_PATH: dir,
        FREMION_CHROME_PATH: dir,
        CHROME_PATH: dir,
      },
    });
    assert.equal(tcDir.ffmpeg.ok, false);
    assert.equal(tcDir.ffprobe.ok, false);
    assert.equal(tcDir.browser.ok, false);
  });
});

describe('E1 Media Probe (media-probe.mjs)', () => {
  it('probes ffmpeg-synthesized 1080p60 MP4 with 48kHz stereo AAC and validates via assertValidMp4', async () => {
    const dir = await makeTestDir('mp4');
    const tc = await resolveToolchain();
    const mp4Path = path.join(dir, 'synth-1080p60.mp4');

    await execFileAsync(tc.ffmpeg.path, [
      '-y',
      '-hide_banner',
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      'color=c=#060608:s=1920x1080:r=60:d=0.5',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:sample_rate=48000:duration=0.5',
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-ar',
      '48000',
      '-ac',
      '2',
      '-shortest',
      mp4Path,
    ]);

    const probe = await probeMp4(mp4Path, { ffprobePath: tc.ffprobe.path });
    assertValidMp4(probe, { expectedDurationSec: 0.5 });
    assert.equal(probe.resolution, '1920x1080');
  });

  it('extracts deterministic keyframes across multi-GOP stream (ascending, out-of-order/duplicate, seconds, out-of-range error)', async () => {
    const dir = await makeTestDir('keyframes');
    const tc = await resolveToolchain();
    const gopMp4 = path.join(dir, 'gop-testsrc2.mp4');

    await execFileAsync(tc.ffmpeg.path, [
      '-y',
      '-hide_banner',
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=320x180:rate=60:duration=1.0',
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-g',
      '20',
      '-pix_fmt',
      'yuv420p',
      gopMp4,
    ]);

    const outFramesDir = path.join(dir, 'frames');
    const ordered = await extractKeyframes(gopMp4, [30, 0, 30, 45], outFramesDir, {
      ffmpegPath: tc.ffmpeg.path,
    });
    assert.equal(ordered.length, 4);
    assert.ok(ordered[0].endsWith('frame_000030.png'));
    assert.ok(ordered[1].endsWith('frame_000000.png'));
    assert.equal(ordered[2], ordered[0]);
    assert.ok(ordered[3].endsWith('frame_000045.png'));

    const parsedF45 = await parsePng(ordered[3]);
    assert.equal(parsedF45.width, 320);
    assert.equal(parsedF45.height, 180);
    assert.equal(parsedF45.colorType, 2);
    assert.equal(parsedF45.rgbaBuffer.length, 320 * 180 * 4);

    const outSecDir = path.join(dir, 'seconds');
    const secPngs = await extractKeyframes(gopMp4, { seconds: [0, 0.5] }, outSecDir, {
      ffmpegPath: tc.ffmpeg.path,
    });
    assert.equal(secPngs.length, 2);

    const frame30Buf = await fs.readFile(ordered[0]);
    const sec05Buf = await fs.readFile(secPngs[1]);
    assertBufferEqualDeterministic(frame30Buf, sec05Buf, 'frame30 vs 0.5s PNG');

    await assert.rejects(
      () => extractKeyframes(gopMp4, [999], path.join(dir, 'oob'), { ffmpegPath: tc.ffmpeg.path }),
      /out of range|emitted 0/i,
    );
  });

  it('decodes pure-JS PNGs across colorType 2 & 6, multi-IDAT, and all 5 filters (0..4)', () => {
    const rects = [
      { x: 4, y: 4, width: 12, height: 10, rgba: [245, 245, 247, 255] },
      { x: 20, y: 8, width: 8, height: 12, rgba: [234, 179, 8, 255] },
    ];

    for (const colorType of [2, 6]) {
      for (const filterMode of [0, 1, 2, 3, 4, 'mixed']) {
        const pngBuf = makePngBuffer({
          width: 40,
          height: 30,
          colorType,
          bgRgba: [6, 6, 8, 255],
          rects,
          filterMode,
          maxIdatSize: 64,
        });
        const decoded = parsePngBuffer(pngBuf);
        assert.equal(decoded.width, 40);
        assert.equal(decoded.height, 30);
        assert.equal(decoded.colorType, colorType);

        const analysis = analyzePngBuffer(pngBuf);
        assert.deepEqual(analysis.getPixel(0, 0), [6, 6, 8, 255]);
        assert.deepEqual(analysis.getPixel(5, 5), [245, 245, 247, 255]);
        assert.deepEqual(analysis.getPixel(22, 10), [234, 179, 8, 255]);
      }
    }
  });

  it('checks edge bleed (positive & negative) and WCAG 2.1 contrast including anti-aliased glyph padding', () => {
    const cleanPng = makePngBuffer({
      width: 64,
      height: 64,
      colorType: 6,
      bgRgba: [6, 6, 8, 255],
      rects: [
        { x: 16, y: 20, width: 32, height: 4, rgba: [245, 245, 247, 255] },
        { x: 16, y: 30, width: 24, height: 3, rgba: [234, 179, 8, 255] },
      ],
    });
    const cleanAnalysis = analyzePngBuffer(cleanPng);
    const cleanBleed = cleanAnalysis.checkEdgeBleed(4);
    assertNoEdgeBleed(cleanBleed);

    const contrastText = cleanAnalysis.computeContrast(
      { x: 12, y: 16, width: 40, height: 12 },
      { x: 0, y: 0, width: 10, height: 10 },
    );
    assertWcagContrast(contrastText, 18.0, 'ink #F5F5F7 on #060608 inside padded box');

    // Verify minStrongDist prevents large near-background grid/grain boxes from diluting thin crisp strokes
    const gridDilutedPng = makePngBuffer({
      width: 64,
      height: 64,
      colorType: 6,
      bgRgba: [6, 6, 8, 255],
      rects: [
        { x: 8, y: 8, width: 48, height: 48, rgba: [24, 24, 28, 255] },
        { x: 20, y: 30, width: 24, height: 2, rgba: [234, 179, 8, 255] },
      ],
    });
    const gridContrast = analyzePngBuffer(gridDilutedPng).computeContrast(
      { x: 8, y: 8, width: 48, height: 48 },
      { x: 0, y: 0, width: 8, height: 8 },
    );
    assertWcagContrast(gridContrast, 9.0, 'strong stroke contrast isolated from grid/grain noise');

    const bleedingPng = makePngBuffer({
      width: 64,
      height: 64,
      colorType: 6,
      bgRgba: [6, 6, 8, 255],
      rects: [{ x: 1, y: 20, width: 20, height: 10, rgba: [245, 245, 247, 255] }],
    });
    const bleedResult = checkEdgeBleed(bleedingPng, 4);
    assert.equal(bleedResult.passed, false);
    assert.ok(bleedResult.bleedCount > 0);
    assert.ok(bleedResult.edges.left > 0);

    assert.ok(computeContrastRatio('#F5F5F7', '#060608') > 18);
    assert.ok(computeContrastRatio('#EAB308', '#060608') > 10);
    assert.ok(computeContrastRatio('#27272A', '#060608') < 1.5);
    assert.ok(computeContrastRatio([245, 245, 247, 128], '#060608') < 8);
  });

  it('ignores transparent [255,255,255,0] edge pixels in checkEdgeBleed and rejects NaN/empty clampBox coordinates', () => {
    const transparentEdgePng = makePngBuffer({
      width: 64,
      height: 64,
      colorType: 6,
      bgRgba: [6, 6, 8, 255],
      rects: [{ x: 0, y: 10, width: 2, height: 2, rgba: [255, 255, 255, 0] }],
    });
    const transparentBleed = checkEdgeBleed(transparentEdgePng, 4);
    assert.equal(transparentBleed.passed, true);
    assert.equal(transparentBleed.bleedCount, 0);

    const semiTransparentEdgePng = makePngBuffer({
      width: 64,
      height: 64,
      colorType: 6,
      bgRgba: [6, 6, 8, 255],
      rects: [{ x: 0, y: 10, width: 1, height: 1, rgba: [255, 255, 255, 128] }],
    });
    const semiBleed = checkEdgeBleed(semiTransparentEdgePng, 4);
    assert.equal(semiBleed.passed, false);
    assert.equal(semiBleed.bleedCount, 1);

    const analysis = analyzePngBuffer(transparentEdgePng);
    assert.throws(
      () => analysis.computeContrast({ x: NaN, y: 10, width: 20, height: 20 }, { x: 0, y: 0, width: 10, height: 10 }),
      RangeError,
    );
    assert.throws(
      () => analysis.computeContrast({ x: NaN, y: 10, width: 20, height: 20 }),
      RangeError,
    );
    assert.throws(
      () => analysis.computeContrast({ x: 10, y: 10, width: 0, height: 20 }, { x: 0, y: 0, width: 10, height: 10 }),
      RangeError,
    );
  });

  it('parses ffmpeg WAV (with LIST subchunk) and pure-JS PCM16/24/32 + Float32 WAVs with JUNK/LIST/fact chunks and clipping detection', async () => {
    const dir = await makeTestDir('wav');
    const tc = await resolveToolchain();
    const ffmpegWav = path.join(dir, 'ffmpeg-synth.wav');

    await execFileAsync(tc.ffmpeg.path, [
      '-y',
      '-hide_banner',
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:sample_rate=48000:duration=0.1',
      '-ac',
      '2',
      '-c:a',
      'pcm_s16le',
      ffmpegWav,
    ]);

    const parsedFfmpeg = await parseWav(ffmpegWav);
    assertValidWav(parsedFfmpeg, { minDurationSec: 0.09, maxDurationSec: 0.11 });
    assert.ok(parsedFfmpeg.chunks.some((c) => c.id === 'LIST'));

    for (const spec of [
      { audioFormat: 1, bitsPerSample: 16 },
      { audioFormat: 1, bitsPerSample: 24 },
      { audioFormat: 1, bitsPerSample: 32 },
      { audioFormat: 3, bitsPerSample: 32 },
    ]) {
      const buf = makeWavBuffer({
        ...spec,
        sampleRate: 48000,
        channels: 2,
        durationSec: 0.05,
        amplitude: 0.25,
        extraChunks: [
          { id: 'JUNK', data: 'pad-before-fmt', position: 'beforeFmt' },
          { id: 'LIST', data: 'INFO-metadata', position: 'beforeData' },
          { id: 'fact', data: Buffer.from([1, 2, 3, 4]), position: 'beforeData' },
        ],
      });
      const parsed = parseWavBuffer(buf);
      assertValidWav(parsed, {
        bitsPerSample: spec.bitsPerSample,
        minDurationSec: 0.04,
      });
      assert.deepEqual(
        parsed.chunks.map((c) => c.id),
        ['JUNK', 'fmt ', 'LIST', 'fact', 'data'],
      );
    }

    const clippedBuf = makeWavBuffer({
      audioFormat: 1,
      bitsPerSample: 16,
      durationSec: 0.05,
      amplitude: 1.0,
    });
    const clippedParsed = parseWavBuffer(clippedBuf);
    assert.ok(clippedParsed.clippingCount > 0);
  });
});

describe('E1 Fixtures & Assertions (fixtures.mjs, assert-e2e.mjs)', () => {
  it('builds valid/malformed Excalidraw v2, DirectorBrief, Fremion scene, and VoiceoverAdapter passing node --check', async () => {
    const dir = await makeTestDir('fixtures');

    const exValid = makeValidExcalidraw({ includeDeleted: true, includeLegacy: true });
    assert.equal(exValid.type, 'excalidraw');
    assert.equal(exValid.version, 2);
    const viNode = exValid.elements.find((e) => e.id === 'txt_title_vi');
    assert.equal(viNode.text, viNode.text.normalize('NFC'));
    const mathNode = exValid.elements.find((e) => e.id === 'eq_integral');
    assert.equal(mathNode.customData.fremion.nodeType, 'MathExpr');
    assert.ok(exValid.elements.some((e) => e.isDeleted === true));
    assert.ok(exValid.elements.some((e) => Array.isArray(e.boundElementIds)));

    for (const kind of ['wrong-type', 'missing-elements', 'invalid-json-text', 'null', 'bad-version', 'corrupt-element']) {
      const bad = makeMalformedExcalidraw(kind);
      assert.notDeepEqual(bad, exValid);
    }

    const brief = makeDirectorBrief({ language: 'vi' });
    assert.equal(brief.fps, 60);
    assert.equal(brief.width, 1920);
    assert.equal(brief.height, 1080);
    assert.ok(brief.accentBudget.length <= 2);
    assert.ok(brief.beats.length >= 2);

    const sceneSrc = makeFremionSceneSource({ repoRoot: REPO_ROOT, withDelayRender: true, withVoiceover: true });
    assert.match(sceneSrc, /export const durationInFrames = 120/);
    assert.match(sceneSrc, /export async function setup\(ctx\)/);
    const scenePath = await writeFremionScene(dir, { repoRoot: REPO_ROOT });
    await execFileAsync(process.execPath, ['--check', scenePath]);

    const adapterSrc = makeVoiceoverAdapterSource();
    assert.match(adapterSrc, /export async function synthesize/);
    const adapterPath = await writeVoiceoverAdapter(dir);
    await execFileAsync(process.execPath, ['--check', adapterPath]);

    const mockAdapter = createMockVoiceoverAdapter();
    const voices = await mockAdapter.listVoices();
    assert.ok(voices.length >= 2);
    const voOut = await mockAdapter.synthesize({
      text: 'Đạo hàm của hàm số tại một điểm',
      language: 'vi',
      outputDir: path.join(dir, 'vo'),
    });
    const parsedVo = await parseWav(voOut.audioPath);
    assertValidWav(parsedVo, { sampleRate: 48000, channels: 2, bitsPerSample: 16 });
    assert.ok(Array.isArray(voOut.wordTimings) && voOut.wordTimings.length === 8);

    // Regression (Item 5): repeated synthesize() calls on generated adapter do not clobber WAVs
    const adapterMod = await import(pathToFileURL(adapterPath).href);
    const voOutDir = path.join(dir, 'vo-source');
    const vo1 = await adapterMod.synthesize({
      text: 'Một hai ba',
      language: 'vi',
      voiceId: 'vi-north-1',
      outputDir: voOutDir,
    });
    const vo2 = await adapterMod.synthesize({
      text: 'Bốn năm sáu',
      language: 'vi',
      voiceId: 'vi-north-1',
      outputDir: voOutDir,
    });
    assert.notEqual(vo1.audioPath, vo2.audioPath);
    await fs.access(vo1.audioPath);
    await fs.access(vo2.audioPath);
    assertValidWav(await parseWav(vo1.audioPath), { sampleRate: 48000, channels: 2, bitsPerSample: 16 });
    assertValidWav(await parseWav(vo2.audioPath), { sampleRate: 48000, channels: 2, bitsPerSample: 16 });

    // Regression (Item 2): makeFremionSceneSource uses Timeline.to(target, props, opts) signature
    const coreDir = path.join(dir, 'scene-core');
    await fs.mkdir(coreDir, { recursive: true });
    const shimPath = path.join(coreDir, 'index-shim.mjs');
    const paletteUrl = pathToFileURL(path.join(REPO_ROOT, 'src', 'core', 'palette.js')).href;
    const nodeUrl = pathToFileURL(path.join(REPO_ROOT, 'src', 'core', 'node.js')).href;
    const stageUrl = pathToFileURL(path.join(REPO_ROOT, 'src', 'core', 'stage.js')).href;
    const timelineUrl = pathToFileURL(path.join(REPO_ROOT, 'src', 'core', 'timeline.js')).href;

    await fs.writeFile(
      shimPath,
      `export { PALETTE } from ${JSON.stringify(paletteUrl)};
import { Node } from ${JSON.stringify(nodeUrl)};
export class TextNode extends Node { constructor(opts = {}) { super(opts); this.text = opts.text ?? ''; } }
export class MathExpr extends Node { constructor(opts = {}) { super(opts); this.latex = opts.latex ?? ''; } }
`,
      'utf8',
    );
    const liveScenePath = await writeFremionScene(coreDir, {
      fileName: 'live-scene.mjs',
      importFrom: pathToFileURL(shimPath).href,
    });
    const [{ Stage }, { Timeline }, liveScene] = await Promise.all([
      import(stageUrl),
      import(timelineUrl),
      import(pathToFileURL(liveScenePath).href),
    ]);
    const stage = new Stage();
    const timeline = new Timeline({ fps: 60 });
    await liveScene.setup({
      stage,
      timeline,
      audio: null,
      props: liveScene.defaultProps,
      delayRender: () => null,
      continueRender: () => {},
    });
    assert.equal(timeline.tweens.length, 2);
    assert.equal(timeline.tweens[0].target.id, 'heading');
    assert.equal(timeline.tweens[0].start, 0);
    assert.equal(timeline.tweens[0].duration, 0.5);
    assert.equal(timeline.tweens[0].easeName, 'expo.out');
    assert.equal(timeline.tweens[1].target.id, 'equation');
    assert.equal(timeline.tweens[1].start, 0.4);
    assert.equal(timeline.tweens[1].duration, 0.65);
    assert.equal(timeline.tweens[1].easeName, 'power3.inOut');
  });

  it('validates positive, negative, and forgotten-await TypeError guards on all assert-e2e helpers', () => {
    const goodProbe = {
      width: 1920,
      height: 1080,
      fps: 60,
      hasVideo: true,
      hasAudio: true,
      videoCodec: 'h264',
      audioCodec: 'aac',
      sampleRate: 48000,
      channels: 2,
      duration: 2.0,
      videoDuration: 2.0,
      audioDuration: 2.01,
      avSyncDelta: 0.01,
    };
    assertValidMp4(goodProbe);
    assert.throws(() => assertValidMp4('file.mp4'), TypeError);
    assert.throws(() => assertValidMp4({ ...goodProbe, width: 1280 }), /width=1920/);

    const goodWav = {
      sampleRate: 48000,
      channels: 2,
      bitsPerSample: 16,
      durationSec: 0.5,
      peak: 0.4,
      rms: 0.2,
      clippingCount: 0,
    };
    assertValidWav(goodWav);
    assert.throws(() => assertValidWav('file.wav'), TypeError);
    assert.throws(() => assertValidWav({ ...goodWav, peak: 0, rms: 0 }), /non-silent/i);

    assertWcagContrast(12.3, 4.5);
    assertWcagContrast({ ratio: 5.1 }, 4.5);
    assert.throws(() => assertWcagContrast(2.5, 4.5), /below minimum/);

    assertNoEdgeBleed({ passed: true, bleedCount: 0, marginPx: 4, maxDelta: 2, edges: { top: 0, right: 0, bottom: 0, left: 0 } });
    assert.throws(
      () => assertNoEdgeBleed({ passed: false, bleedCount: 12, marginPx: 4, maxDelta: 200, edges: { top: 12, right: 0, bottom: 0, left: 0 } }),
      /Edge bleed detected/,
    );

    assertZeroConsoleErrors({ consoleErrors: [], pageErrors: [], requestFailures: [] });
    assert.throws(
      () => assertZeroConsoleErrors({ consoleErrors: [{ text: 'boom' }], pageErrors: [], requestFailures: [] }),
      /consoleErrors/,
    );

    const a = Buffer.from([1, 2, 3, 4]);
    const b = Buffer.from([1, 2, 3, 4]);
    const c = Buffer.from([1, 2, 9, 4]);
    assertBufferEqualDeterministic(a, b);
    assert.throws(() => assertBufferEqualDeterministic(a, c), /first differing byte offset=2/);

    const backing = new Uint8Array([99, 1, 2, 3, 4, 88]);
    const u8View = backing.subarray(1, 5);
    const u8Other = new Uint8Array([1, 2, 3, 4]);
    assertBufferEqualDeterministic(u8View, u8Other, 'Uint8Array view parity');
    assertBufferEqualDeterministic(u8View, a, 'Uint8Array vs Buffer parity');
    assert.throws(() => assertBufferEqualDeterministic(u8View, c, 'Uint8Array mismatch'), /first differing byte offset=2/);
    assert.throws(() => assertBufferEqualDeterministic('not-bytes', b), /Buffer or Uint8Array/);
  });
});

async function countChromeMatchingUserDataDir(userDataDir) {
  if (process.platform !== 'win32') return 0;
  const psScript = [
    '$cimProcs = @(Get-CimInstance Win32_Process -Filter "Name=\'chrome.exe\' OR Name=\'msedge.exe\'" |',
    '  Where-Object { $_.CommandLine -and $_.CommandLine.IndexOf($env:_FM_DIR, [System.StringComparison]::OrdinalIgnoreCase) -ge 0 })',
    '$alive = 0',
    'foreach ($cp in $cimProcs) {',
    '  $gp = $null',
    '  try {',
    '    $gp = Get-Process -Id $cp.ProcessId -ErrorAction Stop',
    '    if (-not $gp.HasExited) { $alive++ }',
    '  } catch {} finally {',
    '    if ($null -ne $gp) { $gp.Dispose() }',
    '  }',
    '}',
    '$alive',
  ].join('\n');
  const { stdout } = await execFileAsync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', psScript],
    {
      env: { ...process.env, _FM_DIR: userDataDir },
      timeout: 15_000,
      windowsHide: true,
    },
  );
  return Number(String(stdout || '0').trim()) || 0;
}

describe('E1 Headless Chrome CDP Client (cdp-browser.mjs)', () => {
  it('captures console errors/warnings, uncaught exceptions, HTTP 404 failures, evaluates, clicks, screenshots, and cleans profile + process', async () => {
    const server = http.createServer((req, res) => {
      if (req.url === '/') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html>
<html>
  <body style="margin:0;background:#060608;color:#F5F5F7;">
    <button id="btn" style="width:120px;height:40px;" onclick="document.body.dataset.clicked='yes'">Go</button>
    <img src="/missing.png" />
    <script>
      console.warn('probe-warn');
      console.error('probe-error');
      setTimeout(() => { throw new Error('probe-uncaught'); }, 20);
    </script>
  </body>
</html>`);
        return;
      }
      if (req.url === '/smooth') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html>
<html style="scroll-behavior:smooth;">
  <head><link rel="icon" href="data:," /></head>
  <body style="margin:0;background:#060608;color:#F5F5F7;">
    <div style="height:2600px;"></div>
    <button id="smooth-btn" style="width:140px;height:44px;" onclick="document.body.dataset.smoothClicked='yes'">Smooth Click</button>
  </body>
</html>`);
        return;
      }
      res.writeHead(404);
      res.end('Not Found');
    });

    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;
    const baseUrl = `http://127.0.0.1:${port}/`;

    let capturedProfileDir = null;
    try {
      const tc = await resolveToolchain();
      const browser = createBrowserClient(tc);

      await browser.withPage(baseUrl, async (page) => {
        capturedProfileDir = page.userDataDir;
        await page.waitForSelector('#btn', { visible: true });
        const settleDeadline = Date.now() + 1000;
        while (
          Date.now() < settleDeadline &&
          (page.pageErrors.length === 0 ||
            page.consoleErrors.length === 0 ||
            page.consoleWarnings.length === 0 ||
            page.requestFailures.length === 0)
        ) {
          await new Promise((r) => setTimeout(r, 25));
        }

        const evalVal = await page.evaluate((a, b) => a + b, 20, 22);
        assert.equal(evalVal, 42);

        await page.click('#btn');
        const clicked = await page.evaluate(() => document.body.dataset.clicked);
        assert.equal(clicked, 'yes');

        const pngBuf = await page.screenshot();
        const parsed = parsePngBuffer(pngBuf);
        assert.equal(parsed.width, 1920);
        assert.equal(parsed.height, 1080);

        assert.ok(page.consoleWarnings.some((w) => w.text.includes('probe-warn')));
        assert.ok(page.consoleErrors.some((e) => e.text.includes('probe-error')));
        assert.ok(page.pageErrors.some((e) => e.message.includes('probe-uncaught')));
        assert.ok(
          page.requestFailures.some((r) => String(r.url).includes('/missing.png') && r.status === 404),
        );
        assert.throws(() => page.assertClean(), /consoleErrors/);
      });

      await assert.rejects(() => fs.access(capturedProfileDir), { code: 'ENOENT' });
      const aliveCount = await countChromeMatchingUserDataDir(capturedProfileDir);
      assert.equal(aliveCount, 0);

      let errProfileDir = null;
      await assert.rejects(
        () =>
          withPage(baseUrl, async (page) => {
            errProfileDir = page.userDataDir;
            throw new Error('intentional-failure');
          }),
        /intentional-failure/,
      );
      await assert.rejects(() => fs.access(errProfileDir), { code: 'ENOENT' });
      assert.equal(await countChromeMatchingUserDataDir(errProfileDir), 0);

      // Regression (Item 3): click() succeeds on offscreen elements when CSS scroll-behavior: smooth is active
      await browser.withPage(`http://127.0.0.1:${port}/smooth`, async (page) => {
        await page.click('#smooth-btn');
        const smoothClicked = await page.evaluate(() => document.body.dataset.smoothClicked);
        assert.equal(smoothClicked, 'yes');
        page.assertClean();
      });
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});

describe('E1 CLI & Workspace Lifecycle (cli.mjs)', () => {
  it('manages workspace cleanup on normal/error return and preserves when keepArtifacts=true', async () => {
    let normalDir;
    await withWorkspace(async (dir) => {
      normalDir = dir;
      await fs.writeFile(path.join(dir, 'a.txt'), 'ok');
    });
    await assert.rejects(() => fs.access(normalDir), { code: 'ENOENT' });

    let errorDir;
    await assert.rejects(
      () =>
        withWorkspace(async (dir) => {
          errorDir = dir;
          throw new Error('boom');
        }),
      /boom/,
    );
    await assert.rejects(() => fs.access(errorDir), { code: 'ENOENT' });

    let keptDir;
    try {
      await withWorkspace(
        async (dir) => {
          keptDir = dir;
        },
        { keepArtifacts: true },
      );
      await fs.access(keptDir);
    } finally {
      if (keptDir) await removeWorkspace(keptDir);
    }
  });

  it('kills parent and grandchild processes via killProcessTree when runFremion times out', async () => {
    const dir = await makeTestDir('timeout');
    const pidFile = path.join(dir, 'grandchild.pid');
    const mockBin = path.join(dir, 'hang-bin.mjs');

    await fs.writeFile(
      mockBin,
      `import { spawn } from 'node:child_process';
import fs from 'node:fs';
const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
fs.writeFileSync(${JSON.stringify(pidFile)}, String(child.pid));
setInterval(() => {}, 1000);
`,
    );

    await assert.rejects(
      () => runFremion([], { fremionBin: mockBin, timeoutMs: 1500, repoRoot: dir }),
      /timed out after 1500ms/,
    );

    const grandchildPid = Number((await fs.readFile(pidFile, 'utf8')).trim());
    assert.ok(grandchildPid > 0);
    let stillAlive = true;
    try {
      process.kill(grandchildPid, 0);
    } catch {
      stillAlive = false;
    }
    assert.equal(stillAlive, false, `Expected grandchild PID ${grandchildPid} to be terminated`);
  });

  it('starts Studio HTTP server, reports baseUrl + logs, and terminates cleanly on stop()', async () => {
    const dir = await makeTestDir('studio');
    const mockStudioBin = path.join(dir, 'studio-bin.mjs');
    await fs.writeFile(
      mockStudioBin,
      `import http from 'node:http';
const args = process.argv.slice(2);
const portIdx = args.indexOf('--port');
const port = Number(args[portIdx + 1]);
const server = http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/plain' });
  res.end('studio-ok');
});
server.listen(port, '127.0.0.1', () => {
  console.log(\`Studio listening at http://127.0.0.1:\${port}/\`);
});
`,
    );

    const cli = createCli(dir, { fremionBin: mockStudioBin });
    const studio = await cli.startStudio('scene.js', { timeoutMs: 5000 });
    try {
      const res = await fetch(studio.baseUrl);
      assert.equal(res.status, 200);
      assert.equal(await res.text(), 'studio-ok');
      assert.match(studio.getLogs().stdout, /Studio listening/);
    } finally {
      await studio.stop();
    }

    let alive = true;
    try {
      process.kill(studio.pid, 0);
    } catch {
      alive = false;
    }
    assert.equal(alive, false, 'Expected Studio server PID to be terminated after stop()');
  });
});

describe('E1 Runner & NODE_TEST_CONTEXT Guard (run-e2e.mjs)', () => {
  it('parses CLI flags accurately and rejects invalid --tier values', () => {
    const parsed = parseCliArgs([
      '--tier',
      '1,3',
      '--filter',
      'katex',
      '--scene',
      'custom/scene.js',
      '--report',
      'out/report.json',
      '--keep-artifacts',
      '--list',
    ]);
    assert.deepEqual(parsed.tiers, [1, 3]);
    assert.equal(parsed.filter, 'katex');
    assert.equal(parsed.scene, 'custom/scene.js');
    assert.equal(parsed.report, 'out/report.json');
    assert.equal(parsed.keepArtifacts, true);
    assert.equal(parsed.list, true);

    assert.throws(() => parseCliArgs(['--tier', '9']), /Invalid tier/);
    assert.throws(() => parseCliArgs(['--unknown-flag']), /Unknown CLI argument/);
  });

  it('guards CLI entrypoint under NODE_TEST_CONTEXT so node --test exits 0 without running E2E', async () => {
    const cleanEnv = { ...process.env };
    delete cleanEnv.NODE_TEST_CONTEXT;

    const testRunnerRes = await execFileAsync(
      process.execPath,
      ['--test', path.join(__dirname, 'run-e2e.mjs')],
      {
        cwd: REPO_ROOT,
        env: cleanEnv,
        windowsHide: true,
      },
    );
    assert.equal(testRunnerRes.stderr, '');
    assert.doesNotMatch(testRunnerRes.stdout, /\[e2e\] FAIL/);

    const directWithContextRes = await execFileAsync(
      process.execPath,
      [path.join(__dirname, 'run-e2e.mjs')],
      {
        cwd: REPO_ROOT,
        env: { ...cleanEnv, NODE_TEST_CONTEXT: 'child-v8' },
        windowsHide: true,
      },
    );
    assert.equal(directWithContextRes.stdout, '');
    assert.equal(directWithContextRes.stderr, '');
  });

  it('discovers and executes isolated tier modules, writes --report, cleans up tempDir, and fails loudly on failures or 0 tests', async () => {
    const dir = await makeTestDir('runner');
    const e2eRoot = path.join(dir, 'e2e');
    const tier1 = path.join(e2eRoot, 'tier1');
    const tier2 = path.join(e2eRoot, 'tier2');
    await fs.mkdir(tier1, { recursive: true });
    await fs.mkdir(tier2, { recursive: true });

    const markerFile = path.join(dir, 'ran-list-check.txt');
    await fs.writeFile(
      path.join(tier1, 'sample.e2e.mjs'),
      `import fs from 'node:fs/promises';
export const tests = [
  {
    id: 'T1-PASS',
    tier: 1,
    feature: 'F1',
    name: 'Passing synthetic test verifying ctx shape',
    async run(ctx) {
      await fs.writeFile(${JSON.stringify(markerFile)}, 'ran');
      if (!ctx.repoRoot || !ctx.tempDir || !ctx.runTempDir || !ctx.toolchain || !ctx.cli || !ctx.mediaProbe || !ctx.browser || !ctx.fixtures || !ctx.assert || !ctx.targetScenePath) {
        throw new Error('Missing ctx property');
      }
      if (typeof ctx.mediaProbe.parsePng !== 'function' || typeof ctx.mediaProbe.parseWav !== 'function') {
        throw new Error('Missing mediaProbe methods');
      }
    },
  },
];
`,
    );

    await fs.writeFile(
      path.join(tier2, 'fail.e2e.mjs'),
      `export const tests = [
  {
    id: 'T2-FAIL',
    tier: 2,
    feature: 'F2',
    name: 'Failing synthetic test',
    async run() {
      throw new Error('intentional-test-failure');
    },
  },
];
`,
    );

    const discovered = await discoverTests(e2eRoot, { tiers: [1, 2] });
    assert.equal(discovered.length, 2);

    const listLines = [];
    const listCode = await runE2eMain(['--tier', '1', '--list'], {
      e2eRoot,
      stdout: (l) => listLines.push(l),
      stderr: () => {},
    });
    assert.equal(listCode, 0);
    assert.ok(listLines.some((l) => l.includes('T1-PASS')));
    await assert.rejects(() => fs.access(markerFile), { code: 'ENOENT' });

    const reportPath = path.join(dir, 'reports', 'e2e.json');
    const passRes = await runSuite({
      e2eRoot,
      repoRoot: REPO_ROOT,
      tiers: [1],
      report: reportPath,
      stdout: () => {},
      stderr: () => {},
    });
    assert.equal(passRes.exitCode, 0);
    assert.equal(passRes.report.summary.total, 1);
    assert.equal(passRes.report.summary.passed, 1);
    assert.equal(passRes.report.summary.failed, 0);
    const writtenReport = JSON.parse(await fs.readFile(reportPath, 'utf8'));
    assert.equal(writtenReport.results[0].id, 'T1-PASS');
    assert.equal(writtenReport.results[0].status, 'passed');

    const failRes = await runSuite({
      e2eRoot,
      repoRoot: REPO_ROOT,
      tiers: [2],
      stdout: () => {},
      stderr: () => {},
    });
    assert.equal(failRes.exitCode, 1);
    assert.equal(failRes.report.summary.failed, 1);

    const emptyRes = await runSuite({
      e2eRoot,
      repoRoot: REPO_ROOT,
      tiers: [1],
      filter: 'does-not-match-anything',
      stdout: () => {},
      stderr: () => {},
    });
    assert.equal(emptyRes.exitCode, 1);
    assert.equal(emptyRes.report.summary.total, 0);

    // Regression (Item 9): distinct test IDs differing only in punctuation get distinct tempDirs
    const collisionRoot = path.join(dir, 'collision-e2e');
    const collisionTier1 = path.join(collisionRoot, 'tier1');
    await fs.mkdir(collisionTier1, { recursive: true });
    const seenTempDirsFile = path.join(dir, 'seen-tempdirs.json');
    await fs.writeFile(
      path.join(collisionTier1, 'punct.e2e.mjs'),
      `import fs from 'node:fs/promises';
import path from 'node:path';
const seen = [];
export const tests = [
  {
    id: 'F1:A',
    tier: 1,
    feature: 'F1',
    name: 'Punctuation ID colon',
    async run(ctx) {
      seen.push(ctx.tempDir);
      await fs.writeFile(path.join(ctx.tempDir, 'marker.txt'), 'F1:A');
    },
  },
  {
    id: 'F1/A',
    tier: 1,
    feature: 'F1',
    name: 'Punctuation ID slash',
    async run(ctx) {
      seen.push(ctx.tempDir);
      const existing = await fs.readdir(ctx.tempDir);
      if (existing.length > 0) {
        throw new Error('Collision: ctx.tempDir not clean: ' + existing.join(','));
      }
      await fs.writeFile(${JSON.stringify(seenTempDirsFile)}, JSON.stringify(seen));
    },
  },
];
`,
      'utf8',
    );
    const collisionRes = await runSuite({
      e2eRoot: collisionRoot,
      repoRoot: REPO_ROOT,
      tiers: [1],
      stdout: () => {},
      stderr: () => {},
    });
    assert.equal(collisionRes.exitCode, 0);
    assert.equal(collisionRes.report.summary.passed, 2);
    const seenTempDirs = JSON.parse(await fs.readFile(seenTempDirsFile, 'utf8'));
    assert.equal(seenTempDirs.length, 2);
    assert.notEqual(seenTempDirs[0], seenTempDirs[1]);
  });

  it('enforces npm test isolation: harness.self.mjs naming and zero *.test.{js,mjs,cjs} files under test/e2e/', async () => {
    assert.equal(path.basename(__filename), 'harness.self.mjs');

    const testFiles = [];
    async function walk(dir) {
      const entries = await fs.readdir(dir, { withFileTypes: true });
      for (const entry of entries) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          await walk(full);
        } else if (/\.test\.[cm]?js$/i.test(entry.name)) {
          testFiles.push(full);
        }
      }
    }
    await walk(__dirname);
    assert.deepEqual(testFiles, []);
  });
});

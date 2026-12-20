import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

import {
  captureSceneFrames,
  renderSceneToMp4,
} from '../src/render/headless-renderer.js';
import {
  discoverFfmpegBinary,
  probeMedia,
} from '../src/render/ffmpeg-muxer.js';
import { parsePngBuffer } from '../src/qa/visual-auditor.js';
import { startStudioServer } from '../src/studio/server.js';

const execFileAsync = promisify(execFile);
const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const INDEX_URL = pathToFileURL(path.join(REPO_ROOT, 'src', 'index.js')).href;
const CLI_PATH = path.join(REPO_ROOT, 'bin', 'fremion.js');

async function extractMp4FramePng(ffmpegPath, mp4Path, frameIndex, outPngPath) {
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
      `select=eq(n\\,${frameIndex})`,
      '-vframes',
      '1',
      outPngPath,
    ],
    { windowsHide: true, timeout: 60_000 },
  );
  return fs.readFile(outPngPath);
}

function computeRgbaMae(pngBufA, pngBufB) {
  const a = parsePngBuffer(pngBufA);
  const b = parsePngBuffer(pngBufB);
  assert.equal(a.width, b.width, 'Extracted frame width mismatch');
  assert.equal(a.height, b.height, 'Extracted frame height mismatch');
  const pxA = a.rgbaBuffer;
  const pxB = b.rgbaBuffer;
  assert.equal(pxA.length, pxB.length);
  let sumDiff = 0;
  for (let i = 0; i < pxA.length; i++) {
    sumDiff += Math.abs(pxA[i] - pxB[i]);
  }
  return sumDiff / pxA.length;
}

test('W9-M2 Integration: defineScene with named sections renders full, --section, --start-frame/--end-frame with exact pixel determinism, audio parity & clean fremion audit', { timeout: 360_000 }, async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fremion-w9m2-sec-'));
  const scenePath = path.join(tmpDir, 'sections-scene.js');

  const sceneSource = `import {
  Scene,
  defineScene,
  PALETTE,
  VectorPath,
  TextNode,
  FadeIn,
  ReplacementTransform,
} from ${JSON.stringify(INDEX_URL)};

class TwoSectionScene extends Scene {
  construct() {
    const title = new TextNode({
      id: 'sec_title',
      text: 'Biến đổi hình học xác định',
      x: 0,
      y: -280,
      fontSize: 44,
      fontFamily: 'sans',
      color: PALETTE.inkPure,
    });

    const circle = VectorPath.circle(95, {
      id: 'sec_circle',
      x: -220,
      y: 40,
      stroke: PALETTE.inkPure,
      fill: PALETTE.ink,
      fillOpacity: 0.14,
      strokeWidth: 3,
    });

    const square = VectorPath.rect(-95, -95, 190, 190, {
      id: 'sec_square',
      x: 220,
      y: 40,
      stroke: PALETTE.accentAmber,
      fill: PALETTE.accentAmber,
      fillOpacity: 0.14,
      strokeWidth: 3,
    });

    // Section 0: intro (0.0s -> 0.5s, frames 0..14 @ 30fps)
    this.nextSection('intro');
    this.add(title);
    this.addSound('chime');
    this.play(new FadeIn(circle, { shift: [0, 30], runTime: 0.5, rateFunc: 'power2.out' }));

    // Section 1: morph (0.5s -> 1.0s, frames 15..29 @ 30fps)
    this.nextSection('morph');
    this.addSound('whoosh');
    this.play(new ReplacementTransform(circle, square, { runTime: 0.5, rateFunc: 'power3.inOut' }));
  }
}

export default defineScene(TwoSectionScene, {
  id: 'w9m2_two_sections',
  width: 1920,
  height: 1080,
  fps: 30,
});
`;

  try {
    await fs.writeFile(scenePath, sceneSource, 'utf8');

    // 1. Verify `fremion audit` passes with 0 error violations on defineScene()
    const auditRes = await execFileAsync(process.execPath, [CLI_PATH, 'audit', scenePath], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      timeout: 120_000,
    });
    assert.match(auditRes.stdout, /Visual audit PASSED/, `Expected clean audit, got: ${auditRes.stdout}`);

    // 1b. Verify Studio /api/scene forwards resolved sections metadata ([L3])
    const studio = await startStudioServer(scenePath, { port: 0, host: '127.0.0.1' });
    try {
      const apiRes = await fetch(`${studio.url}/api/scene`);
      assert.equal(apiRes.status, 200);
      const apiPayload = await apiRes.json();
      assert.equal(Array.isArray(apiPayload.sections), true, '/api/scene must return sections array');
      assert.deepEqual(
        apiPayload.sections.map((s) => [s.name, s.startFrame, s.endFrame]),
        [['intro', 0, 14], ['morph', 15, 29]],
        '/api/scene sections must match scene section boundaries',
      );
    } finally {
      await studio.close();
    }

    // 2. Exact byte-for-byte Chrome CDP PNG determinism check across full vs split frame lists
    const fullCaps = await captureSceneFrames(scenePath, {
      frames: [0, 7, 14, 15, 22, 29],
    });
    const splitCapsA = await captureSceneFrames(scenePath, {
      frames: [0, 7, 14],
    });
    const splitCapsB = await captureSceneFrames(scenePath, {
      frames: [15, 22, 29],
    });
    for (let i = 0; i < 3; i++) {
      assert.equal(
        Buffer.compare(fullCaps[i].buffer, splitCapsA[i].buffer),
        0,
        `Exact Chrome PNG pixel mismatch for intro frame ${fullCaps[i].frame}`,
      );
      assert.equal(
        Buffer.compare(fullCaps[i + 3].buffer, splitCapsB[i].buffer),
        0,
        `Exact Chrome PNG pixel mismatch for morph frame ${fullCaps[i + 3].frame}`,
      );
    }

    // 3. Render full MP4 (0..29), section MP4s (--section intro / --section morph), and partial MP4s (--start-frame/--end-frame)
    const fullMp4 = path.join(tmpDir, 'full.mp4');
    const introMp4 = path.join(tmpDir, 'intro.mp4');
    const morphMp4 = path.join(tmpDir, 'morph.mp4');
    const partAMp4 = path.join(tmpDir, 'partA.mp4');
    const partBMp4 = path.join(tmpDir, 'partB.mp4');

    const fullRes = await renderSceneToMp4(scenePath, {
      outPath: fullMp4,
      proxy: 0.25,
      imageFormat: 'png',
      crf: 14,
      dedupStaticFrames: false,
      mastering: false,
    });
    assert.equal(fullRes.durationInFrames, 30);
    assert.deepEqual(fullRes.resolvedRange, { start: 0, end: 29 });
    assert.equal(fullRes.section, null);

    // Render section 'intro' via CLI `--section intro`
    await execFileAsync(
      process.execPath,
      [
        CLI_PATH, 'render', scenePath,
        '--out', introMp4,
        '--section', 'intro',
        '--proxy', '0.25',
        '--format', 'png',
        '--crf', '14',
        '--no-dedup',
        '--no-mastering',
      ],
      { cwd: REPO_ROOT, encoding: 'utf8', timeout: 120_000 },
    );

    // Render section 'morph' via renderSceneToMp4({ section: 'morph' })
    const morphRes = await renderSceneToMp4(scenePath, {
      outPath: morphMp4,
      section: 'morph',
      proxy: 0.25,
      imageFormat: 'png',
      crf: 14,
      dedupStaticFrames: false,
      mastering: false,
    });
    assert.equal(morphRes.durationInFrames, 15);
    assert.deepEqual(morphRes.resolvedRange, { start: 15, end: 29 });
    assert.equal(morphRes.section?.name, 'morph');

    // Render partial ranges via CLI `--start-frame` / `--end-frame`
    await execFileAsync(
      process.execPath,
      [
        CLI_PATH, 'render', scenePath,
        '--out', partAMp4,
        '--start-frame', '0',
        '--end-frame', '14',
        '--proxy', '0.25',
        '--format', 'png',
        '--crf', '14',
        '--no-dedup',
        '--no-mastering',
      ],
      { cwd: REPO_ROOT, encoding: 'utf8', timeout: 120_000 },
    );
    await execFileAsync(
      process.execPath,
      [
        CLI_PATH, 'render', scenePath,
        '--out', partBMp4,
        '--start-frame', '15',
        '--end-frame', '29',
        '--proxy', '0.25',
        '--format', 'png',
        '--crf', '14',
        '--no-dedup',
        '--no-mastering',
      ],
      { cwd: REPO_ROOT, encoding: 'utf8', timeout: 120_000 },
    );

    // 4. Verify FFprobe metadata & audio/video duration parity across all 5 MP4s
    const [pFull, pIntro, pMorph, pPartA, pPartB] = await Promise.all([
      probeMedia(fullMp4),
      probeMedia(introMp4),
      probeMedia(morphMp4),
      probeMedia(partAMp4),
      probeMedia(partBMp4),
    ]);
    assert.equal(pFull.nbFrames, 30);
    assert.equal(pIntro.nbFrames, 15);
    assert.equal(pMorph.nbFrames, 15);
    assert.equal(pPartA.nbFrames, 15);
    assert.equal(pPartB.nbFrames, 15);
    for (const [label, probe] of [
      ['full', pFull],
      ['intro', pIntro],
      ['morph', pMorph],
      ['partA', pPartA],
      ['partB', pPartB],
    ]) {
      assert.equal(probe.hasVideo, true, `${label} must have video stream`);
      assert.equal(probe.hasAudio, true, `${label} must have audio stream`);
      assert.ok(
        probe.avSyncDelta <= 0.1,
        `${label} A/V sync delta ${probe.avSyncDelta}s exceeds 0.1s`,
      );
    }

    // 5. Extract frames from MP4s and verify pixel parity between full render and section/partial renders
    const ffmpegPath = await discoverFfmpegBinary();
    const [fullF7, introF7, partAF7, fullF22, morphF7, partBF7] = await Promise.all([
      extractMp4FramePng(ffmpegPath, fullMp4, 7, path.join(tmpDir, 'full_7.png')),
      extractMp4FramePng(ffmpegPath, introMp4, 7, path.join(tmpDir, 'intro_7.png')),
      extractMp4FramePng(ffmpegPath, partAMp4, 7, path.join(tmpDir, 'partA_7.png')),
      extractMp4FramePng(ffmpegPath, fullMp4, 22, path.join(tmpDir, 'full_22.png')),
      extractMp4FramePng(ffmpegPath, morphMp4, 7, path.join(tmpDir, 'morph_7.png')),
      extractMp4FramePng(ffmpegPath, partBMp4, 7, path.join(tmpDir, 'partB_7.png')),
    ]);

    // Section render and equivalent --start-frame/--end-frame render must match identically
    assert.equal(computeRgbaMae(introF7, partAF7), 0, '--section intro must match --start-frame 0 --end-frame 14 identically');
    assert.equal(computeRgbaMae(morphF7, partBF7), 0, '--section morph must match --start-frame 15 --end-frame 29 identically');
    // Full render frame vs split render frame must match within H.264 GOP quantization tolerance (< 1.5/255)
    assert.ok(computeRgbaMae(fullF7, introF7) < 1.5, 'Full frame 7 vs intro frame 7 pixel parity');
    assert.ok(computeRgbaMae(fullF22, morphF7) < 1.5, 'Full frame 22 vs morph frame 7 pixel parity');
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true, maxRetries: 15, retryDelay: 150 });
  }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { promisify } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { parsePngBuffer } from '../src/qa/visual-auditor.js';
import { discoverFfmpegBinary, probeMedia, verifyMuxedMp4 } from '../src/render/ffmpeg-muxer.js';
import {
  captureSceneFrames,
  loadSceneDefinition,
  renderSceneThumbnail,
  renderSceneToMp4,
  startRenderHarnessServer,
} from '../src/render/headless-renderer.js';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

function makeSolidTestPng(width, height, r, g, b, a = 255) {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    crcTable[n] = c >>> 0;
  }
  const chunk = (type, data) => {
    const len = Buffer.allocUnsafe(4);
    len.writeUInt32BE(data.length, 0);
    const t = Buffer.from(type, 'ascii');
    const body = Buffer.concat([t, data]);
    let crc = 0xffffffff;
    for (let i = 0; i < body.length; i++) crc = crcTable[(crc ^ body[i]) & 0xff] ^ (crc >>> 8);
    const crcBuf = Buffer.allocUnsafe(4);
    crcBuf.writeUInt32BE((crc ^ 0xffffffff) >>> 0, 0);
    return Buffer.concat([len, t, data, crcBuf]);
  };
  const ihdr = Buffer.allocUnsafe(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const rowStride = 1 + width * 4;
  const raw = Buffer.allocUnsafe(height * rowStride);
  for (let y = 0; y < height; y++) {
    const row = y * rowStride;
    raw[row] = 0;
    for (let x = 0; x < width; x++) {
      const px = row + 1 + x * 4;
      raw[px] = r;
      raw[px + 1] = g;
      raw[px + 2] = b;
      raw[px + 3] = a;
    }
  }
  return Buffer.concat([signature, chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

function srcFileUrl(relPath) {
  return pathToFileURL(path.join(REPO_ROOT, relPath)).href;
}

function makeRichTestSceneSource({
  id = 'hr-test-scene',
  durationInFrames = 30,
  width = 1920,
  height = 1080,
  fps = 60,
  helperImport = null,
  throwOnFrame = null,
} = {}) {
  const helperImportLine = helperImport ? `import { helperTag } from ${JSON.stringify(helperImport)};` : '';
  const helperExpr = helperImport ? ` + ' ' + helperTag` : '';
  const throwBlock = Number.isInteger(throwOnFrame)
    ? `if (frame === ${throwOnFrame}) { throw new Error('Simulated frame evaluation failure at ' + frame); }`
    : '';

  return `import { PALETTE, TextNode, MathExpr } from ${JSON.stringify(srcFileUrl('src/index.js'))};
${helperImportLine}

export const id = ${JSON.stringify(id)};
export const width = ${width};
export const height = ${height};
export const fps = ${fps};
export const durationInFrames = ${durationInFrames};
export const defaultProps = {
  title: 'Đạo hàm tại điểm uốn'.normalize('NFC'),
  latex: "\\\\frac{d}{dx}\\\\left(x^3 - 3x\\\\right) = 3x^2 - 3",
};

export async function setup(ctx) {
  const { stage, timeline, audio, props } = ctx;
  const heading = new TextNode({
    id: 'heading',
    text: (String(props?.title ?? defaultProps.title)${helperExpr}).normalize('NFC'),
    x: 0,
    y: -120,
    fontSize: 44,
    color: PALETTE.inkPure,
    opacity: 1,
  });

  const equation = new MathExpr({
    id: 'equation',
    latex: props?.latex ?? defaultProps.latex,
    x: 0,
    y: 40,
    fontSize: 40,
    color: PALETTE.accentAmber,
    opacity: 1,
  });

  stage.add(heading, equation);

  timeline.to(heading, { y: -110 }, { at: 0, duration: 0.4, ease: 'power3.out' });
  timeline.to(equation, { scaleX: 1.04, scaleY: 1.04 }, { at: 0.1, duration: 0.4, ease: 'power2.out' });

  if (audio && typeof audio.addSfx === 'function') {
    audio.addSfx({ time: 0.05, preset: 'chime', volume: 0.65, seed: 7 });
    audio.addSfx({ time: 0.25, sampleId: 'assets/sfx/clock_tick.wav', volume: 0.55 });
  }
  if (audio && typeof audio.addBgm === 'function') {
    audio.addBgm({
      time: 0,
      audioPath: 'assets/sfx/ambient_pad.mp3',
      volume: 0.18,
      fadeIn: 0.1,
      fadeOut: 0.15,
      loop: true,
    });
  }
}

export function evaluate(frame) {
  ${throwBlock}
  return { frame };
}
`;
}

async function extractPngFrameFromMp4(ffmpegPath, mp4Path, frameIndex, outPngPath) {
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
    { windowsHide: true, timeout: 30_000 },
  );
  return fs.readFile(outPngPath);
}

function countBrightPixels(png) {
  let count = 0;
  let yellowCount = 0;
  const data = png.rgbaBuffer;
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    if (r > 40 || g > 40 || b > 40) {
      count++;
    }
    if (r > 170 && g > 130 && b < 90) {
      yellowCount++;
    }
  }
  return { count, yellowCount };
}

test('headless-renderer.js obeys Math.random() and Georgia prohibitions', async () => {
  const code = await fs.readFile(path.join(REPO_ROOT, 'src/render/headless-renderer.js'), 'utf8');
  assert.equal(/\bMath\.random\s*\(/.test(code), false, 'src/render/headless-renderer.js must not use Math.random()');
  assert.equal(/\bGeorgia\b/.test(code), false, 'src/render/headless-renderer.js must not reference Georgia');
});

test('loadSceneDefinition supports default-export-only wrappers and rejects invalid contracts before I/O', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fm-hr-load-'));
  try {
    const baseScenePath = path.join(tmpDir, 'base-scene.js');
    await fs.writeFile(baseScenePath, makeRichTestSceneSource({ id: 'base-scene', durationInFrames: 24 }), 'utf8');

    const wrapperPath = path.join(tmpDir, 'wrapper-scene.js');
    await fs.writeFile(
      wrapperPath,
      `import * as base from ${JSON.stringify(pathToFileURL(baseScenePath).href)};
export default {
  ...base,
  id: 'wrapped-default-only',
  durationInFrames: 18,
};
`,
      'utf8',
    );

    const loaded = await loadSceneDefinition(wrapperPath);
    assert.equal(loaded.id, 'wrapped-default-only');
    assert.equal(loaded.durationInFrames, 18);
    assert.equal(loaded.width, 1920);
    assert.equal(loaded.height, 1080);
    assert.equal(loaded.fps, 60);
    assert.equal(typeof loaded.setup, 'function');

    // Missing file
    await assert.rejects(
      () => loadSceneDefinition(path.join(tmpDir, 'does-not-exist.js')),
      { code: 'ENOENT' },
    );

    // Missing setup()
    const noSetupPath = path.join(tmpDir, 'no-setup.js');
    await fs.writeFile(noSetupPath, 'export const durationInFrames = 10;\n', 'utf8');
    await assert.rejects(() => loadSceneDefinition(noSetupPath), /setup/i);

    // Invalid durationInFrames
    const badDurPath = path.join(tmpDir, 'bad-dur.js');
    await fs.writeFile(
      badDurPath,
      'export const durationInFrames = 0;\nexport function setup() {}\n',
      'utf8',
    );
    await assert.rejects(() => loadSceneDefinition(badDurPath), /durationInFrames/i);

    // Odd dimensions & bad fps (via overrides and via scene)
    const outMp4 = path.join(tmpDir, 'never-created.mp4');
    await assert.rejects(
      () => renderSceneToMp4(wrapperPath, { outPath: outMp4, width: 1281, height: 720, fps: 30 }),
      /even|odd|yuv420p/i,
    );
    await assert.rejects(
      () => renderSceneToMp4(wrapperPath, { outPath: outMp4, width: 1280, height: 720, fps: 0 }),
      /fps|positive/i,
    );
    await assert.rejects(() => fs.access(outMp4), { code: 'ENOENT' });
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('startRenderHarnessServer rewrites imports, serves local assets with MIME types, and rejects path traversal', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fm-hr-srv-'));
  const siblingDir = path.join(tmpDir, 'sibling-lib');
  const sceneDir = path.join(tmpDir, 'scene-dir');
  await fs.mkdir(siblingDir, { recursive: true });
  await fs.mkdir(sceneDir, { recursive: true });

  try {
    const helperPath = path.join(siblingDir, 'helper.mjs');
    await fs.writeFile(helperPath, `export const helperTag = 'Hợp lệ'.normalize('NFC');\n`, 'utf8');

    const scenePath = path.join(sceneDir, 'scene.js');
    await fs.writeFile(
      scenePath,
      makeRichTestSceneSource({
        id: 'srv-scene',
        durationInFrames: 10,
        helperImport: pathToFileURL(helperPath).href,
      }),
      'utf8',
    );

    const sceneDef = await loadSceneDefinition(scenePath);
    const srv = await startRenderHarnessServer({ sceneDef });
    try {
      const htmlRes = await fetch(`${srv.baseUrl}/__render_harness.html`);
      assert.equal(htmlRes.status, 200);
      const html = await htmlRes.text();
      assert.match(html, /<canvas id="fm-stage" width="1920" height="1080">/);
      assert.match(html, /<div id="fm-math-layer"><\/div>/);
      assert.match(html, /\/assets\/fonts\/fonts\.css/);
      assert.match(html, /\/assets\/katex\/katex\.min\.css/);
      assert.match(html, /<link rel="icon" href="data:,">/);

      const favRes = await fetch(`${srv.baseUrl}/favicon.ico`);
      assert.equal(favRes.status, 204);

      const sceneRes = await fetch(`${srv.baseUrl}/__render_scene.js`);
      assert.equal(sceneRes.status, 200);
      assert.match(sceneRes.headers.get('content-type') || '', /javascript/i);
      const rewrittenScene = await sceneRes.text();
      assert.match(rewrittenScene, /\/src\/index\.js/);
      assert.match(rewrittenScene, /\/__render_dep\/[a-f0-9]+\/helper\.mjs/);

      const depMatch = rewrittenScene.match(/\/__render_dep\/[a-f0-9]+\/helper\.mjs/);
      assert.ok(depMatch, 'Expected whitelisted dep route in rewritten scene');
      const depRes = await fetch(`${srv.baseUrl}${depMatch[0]}`);
      assert.equal(depRes.status, 200);
      assert.match(await depRes.text(), /helperTag/);

      const cssRes = await fetch(`${srv.baseUrl}/assets/fonts/fonts.css`);
      assert.equal(cssRes.status, 200);
      assert.match(cssRes.headers.get('content-type') || '', /text\/css/i);

      const woffRes = await fetch(`${srv.baseUrl}/assets/katex/fonts/KaTeX_Main-Regular.woff2`);
      assert.equal(woffRes.status, 200);
      assert.equal(woffRes.headers.get('content-type'), 'font/woff2');

      const wavRes = await fetch(`${srv.baseUrl}/assets/sfx/clock_tick.wav`);
      assert.equal(wavRes.status, 200);
      assert.equal(wavRes.headers.get('content-type'), 'audio/wav');

      const mp3Res = await fetch(`${srv.baseUrl}/assets/sfx/ambient_pad.mp3`);
      assert.equal(mp3Res.status, 200);
      assert.equal(mp3Res.headers.get('content-type'), 'audio/mpeg');

      const srcRes = await fetch(`${srv.baseUrl}/src/index.js`);
      assert.equal(srcRes.status, 200);
      assert.match(srcRes.headers.get('content-type') || '', /javascript/i);

      // Traversal rejection
      for (const badPath of ['/assets/../package.json', '/src/../package.json', '/__scene_dir/../sibling-lib/helper.mjs']) {
        const travRes = await fetch(`${srv.baseUrl}${badPath}`);
        assert.ok(travRes.status === 403 || travRes.status === 404, `Expected 403/404 for ${badPath}, got ${travRes.status}`);
      }
    } finally {
      await srv.close();
    }
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('renderSceneThumbnail validates frame bounds without partial files and captures valid edge frames', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fm-hr-thumb-'));
  try {
    const scenePath = path.join(tmpDir, 'thumb-scene.js');
    await fs.writeFile(
      scenePath,
      makeRichTestSceneSource({ id: 'thumb-scene', durationInFrames: 15, width: 1280, height: 720, fps: 30 }),
      'utf8',
    );

    // Out-of-bounds checks before creating files
    for (const badFrame of [-1, 15, 99, 1.5, Number.NaN, null]) {
      const badOut = path.join(tmpDir, 'nested', `bad-${String(badFrame)}.png`);
      await assert.rejects(
        () => renderSceneThumbnail(scenePath, { frame: badFrame, outPath: badOut }),
        /out of bounds|frame/i,
      );
      await assert.rejects(() => fs.access(badOut), { code: 'ENOENT' });
    }

    const out0 = path.join(tmpDir, 'thumb-0.png');
    const res0 = await renderSceneThumbnail(scenePath, { frame: 0, outPath: out0 });
    assert.equal(res0.frame, 0);
    assert.equal(res0.width, 1280);
    assert.equal(res0.height, 720);
    const png0 = parsePngBuffer(await fs.readFile(out0));
    assert.equal(png0.width, 1280);
    assert.equal(png0.height, 720);
    const stats0 = countBrightPixels(png0);
    assert.ok(stats0.count > 1000, `Expected visible pixels at frame 0, got ${stats0.count}`);
    assert.ok(stats0.yellowCount > 200, `Expected visible KaTeX yellow pixels at frame 0, got ${stats0.yellowCount}`);

    const outLast = path.join(tmpDir, 'thumb-14.png');
    const resLast = await renderSceneThumbnail(scenePath, { frame: 14, outPath: outLast });
    assert.equal(resLast.frame, 14);
    const pngLast = parsePngBuffer(await fs.readFile(outLast));
    assert.equal(pngLast.width, 1280);
    assert.equal(pngLast.height, 720);

    const captured = await captureSceneFrames(scenePath, { frames: [0, 14] });
    assert.equal(captured.length, 2);
    assert.equal(captured[0].frame, 0);
    assert.equal(captured[1].frame, 14);
    assert.deepEqual(captured[0].buffer, await fs.readFile(out0));
    assert.deepEqual(captured[1].buffer, await fs.readFile(outLast));
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('renderSceneToMp4 renders 1280x720@30fps with KaTeX, Vietnamese NFC, SFX + BGM, A/V sync <= 0.1s, and deterministic dual render', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fm-hr-mp4-'));
  const siblingDir = path.join(tmpDir, 'shared');
  await fs.mkdir(siblingDir, { recursive: true });

  try {
    const helperPath = path.join(siblingDir, 'tag.mjs');
    await fs.writeFile(helperPath, `export const helperTag = '(M6)'.normalize('NFC');\n`, 'utf8');

    const scenePath = path.join(tmpDir, 'katex-vn-audio.js');
    await fs.writeFile(
      scenePath,
      makeRichTestSceneSource({
        id: 'katex-vn-audio',
        durationInFrames: 15,
        width: 1920,
        height: 1080,
        fps: 60,
        helperImport: pathToFileURL(helperPath).href,
      }),
      'utf8',
    );

    const outA = path.join(tmpDir, 'render-720p30-a.mp4');
    const outB = path.join(tmpDir, 'render-720p30-b.mp4');
    const progressFrames = [];

    const resA = await renderSceneToMp4(scenePath, {
      outPath: outA,
      width: 1280,
      height: 720,
      fps: 30,
      preset: 'fast',
      crf: 18,
      onProgress: ({ frame }) => progressFrames.push(frame),
    });

    assert.equal(resA.outPath, outA);
    assert.equal(resA.width, 1280);
    assert.equal(resA.height, 720);
    assert.equal(resA.fps, 30);
    assert.equal(resA.durationInFrames, 15);
    assert.deepEqual(progressFrames, Array.from({ length: 15 }, (_, i) => i));

    const probeA = await verifyMuxedMp4(outA, {
      width: 1280,
      height: 720,
      fps: 30,
      maxAvSyncDeltaSec: 0.1,
    });
    assert.ok(probeA.avSyncDelta <= 0.1, `avSyncDelta=${probeA.avSyncDelta}`);

    // Dual-render determinism check
    await renderSceneToMp4(scenePath, {
      outPath: outB,
      width: 1280,
      height: 720,
      fps: 30,
      preset: 'fast',
      crf: 18,
    });

    const ffmpegPath = await discoverFfmpegBinary();
    for (const fIdx of [0, 7, 14]) {
      const kfA = await extractPngFrameFromMp4(ffmpegPath, outA, fIdx, path.join(tmpDir, `kf-a-${fIdx}.png`));
      const kfB = await extractPngFrameFromMp4(ffmpegPath, outB, fIdx, path.join(tmpDir, `kf-b-${fIdx}.png`));
      assert.ok(Buffer.compare(kfA, kfB) === 0, `Keyframe ${fIdx} must be byte-identical across consecutive renders`);
      const parsedKf = parsePngBuffer(kfA);
      assert.equal(parsedKf.width, 1280);
      assert.equal(parsedKf.height, 720);
      const kfStats = countBrightPixels(parsedKf);
      assert.ok(kfStats.count > 1000, `Expected visible rendered text/math at keyframe ${fIdx}`);
      assert.ok(kfStats.yellowCount > 200, `Expected visible KaTeX yellow pixels at keyframe ${fIdx}`);
    }

    // Default 1920x1080 @ 60fps fast scene render
    const fast1080ScenePath = path.join(tmpDir, 'fast-1080p60.js');
    await fs.writeFile(
      fast1080ScenePath,
      makeRichTestSceneSource({
        id: 'fast-1080p60',
        durationInFrames: 10,
        width: 1920,
        height: 1080,
        fps: 60,
      }),
      'utf8',
    );
    const out1080 = path.join(tmpDir, 'render-1080p60.mp4');
    const res1080 = await renderSceneToMp4(fast1080ScenePath, {
      outPath: out1080,
      preset: 'fast',
      crf: 18,
    });
    assert.equal(res1080.width, 1920);
    assert.equal(res1080.height, 1080);
    assert.equal(res1080.fps, 60);
    const probe1080 = await probeMedia(out1080);
    assert.equal(probe1080.resolution, '1920x1080');
    assert.ok(Math.abs(probe1080.fps - 60) <= 0.05, `Expected fps ~60, got ${probe1080.fps}`);
    assert.equal(probe1080.videoCodec, 'h264');
    assert.equal(probe1080.audioCodec, 'aac');
    assert.equal(probe1080.sampleRate, 48000);
    assert.equal(probe1080.channels, 2);
    assert.ok(probe1080.avSyncDelta <= 0.1, `1080p60 avSyncDelta=${probe1080.avSyncDelta}`);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('renderSceneToMp4 cleans up temp dirs, Chrome, and FFmpeg on frame error leaving zero partial MP4', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fm-hr-err-'));
  try {
    const badScenePath = path.join(tmpDir, 'fail-frame2.js');
    await fs.writeFile(
      badScenePath,
      makeRichTestSceneSource({
        id: 'fail-frame2',
        durationInFrames: 10,
        width: 640,
        height: 360,
        fps: 30,
        throwOnFrame: 2,
      }),
      'utf8',
    );

    const beforeTmpEntries = new Set(await fs.readdir(os.tmpdir()));
    const failedOut = path.join(tmpDir, 'should-not-exist.mp4');
    const errHrPrefix = `fremion-errtest-hr-${process.pid}-`;
    const errCdpPrefix = `fremion-errtest-cdp-${process.pid}-`;

    await assert.rejects(
      () => renderSceneToMp4(badScenePath, {
        outPath: failedOut,
        tempPrefix: errHrPrefix,
        workspacePrefix: errCdpPrefix,
      }),
      /Simulated frame evaluation failure at 2/i,
    );

    await assert.rejects(() => fs.access(failedOut), { code: 'ENOENT' });
    const mp4Leftovers = (await fs.readdir(tmpDir)).filter((f) => f.includes('.mp4'));
    assert.deepEqual(mp4Leftovers, [], `No partial/staging MP4 files should remain, found: ${mp4Leftovers}`);

    const afterTmpEntries = await fs.readdir(os.tmpdir());
    const leakedTempDirs = afterTmpEntries.filter(
      (name) => !beforeTmpEntries.has(name) && (name.startsWith(errHrPrefix) || name.startsWith(errCdpPrefix)),
    );
    assert.deepEqual(leakedTempDirs, [], `Leaked temp directories in os.tmpdir(): ${leakedTempDirs}`);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('headless-renderer rewrites relative ./ and ../ ArchivalMedia images safely, serves .webp/.gif MIME types, and renders in Chrome without 404', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fm-hr-relimg-'));
  const sceneDir = path.join(tmpDir, 'scene-pkg');
  const subDir = path.join(sceneDir, 'sub');
  const outsideDir = path.join(tmpDir, 'outside');
  await fs.mkdir(subDir, { recursive: true });
  await fs.mkdir(outsideDir, { recursive: true });

  try {
    const rootImg = path.join(sceneDir, 'local-img.png');
    const sharedImg = path.join(sceneDir, 'shared-img.png');
    const webpImg = path.join(sceneDir, 'sample.webp');
    const gifImg = path.join(sceneDir, 'sample.gif');
    const outsideImg = path.join(outsideDir, 'secret.png');

    await fs.writeFile(rootImg, makeSolidTestPng(180, 120, 235, 195, 50));
    await fs.writeFile(sharedImg, makeSolidTestPng(180, 120, 96, 165, 250));
    await fs.writeFile(webpImg, Buffer.from('RIFF\x00\x00\x00\x00WEBPVP8 ', 'latin1'));
    await fs.writeFile(gifImg, Buffer.from('GIF89a', 'ascii'));
    await fs.writeFile(outsideImg, makeSolidTestPng(64, 64, 255, 0, 0));

    await fs.writeFile(
      path.join(subDir, 'media-part.mjs'),
      `import { ArchivalMedia } from ${JSON.stringify(srcFileUrl('src/index.js'))};
export function createSharedMedia(renderGate) {
  return new ArchivalMedia({
    id: 'shared_media',
    src: '../shared-img.png',
    x: 160,
    y: 0,
    width: 180,
    height: 120,
    grayscale: false,
    vignette: false,
    renderGate,
  });
}
`,
      'utf8',
    );

    const scenePath = path.join(sceneDir, 'scene.js');
    await fs.writeFile(
      scenePath,
      `import { ArchivalMedia, TextNode } from ${JSON.stringify(srcFileUrl('src/index.js'))};
import { createSharedMedia } from './sub/media-part.mjs';

// Do not rewrite commented image './commented.png' or commented import './commented.js'
/* Block comment: const x = '../secret.png'; import '../fake.mjs'; */
const NON_IMPORT_JS_TEXT = './not-an-import.js';
const OUTSIDE_REF = '../../outside/secret.png';

export const id = 'rel-archival-scene';
export const width = 640;
export const height = 360;
export const fps = 30;
export const durationInFrames = 3;

export async function setup(ctx) {
  const rootMedia = new ArchivalMedia({
    id: 'root_media',
    src: './local-img.png',
    x: -160,
    y: 0,
    width: 180,
    height: 120,
    grayscale: false,
    vignette: false,
    renderGate: ctx.renderGate,
  });
  const sharedMedia = createSharedMedia(ctx.renderGate);
  const label = new TextNode({
    id: 'lbl',
    text: NON_IMPORT_JS_TEXT,
    x: 0,
    y: -130,
    fontSize: 18,
    opacity: 1,
  });
  ctx.stage.add(rootMedia, sharedMedia, label);
}

export function evaluate(frame) {
  return { frame, outside: OUTSIDE_REF };
}
`,
      'utf8',
    );

    const sceneDef = await loadSceneDefinition(scenePath);
    const srv = await startRenderHarnessServer({ sceneDef });
    try {
      const rewritten = await (await fetch(`${srv.baseUrl}/__render_scene.js`)).text();
      assert.match(rewritten, /"\/__scene_dir\/sub\/media-part\.mjs"/);
      assert.match(rewritten, /"\/__scene_dir\/local-img\.png"/);
      assert.ok(rewritten.includes("'./commented.png'"), 'Single-line comment must remain intact');
      assert.ok(rewritten.includes("'../secret.png'"), 'Block comment must remain intact');
      assert.ok(rewritten.includes("'./not-an-import.js'"), 'Non-import .js string must not be rewritten');
      assert.ok(rewritten.includes("'../../outside/secret.png'"), 'Outside image path must not be mapped');

      const subText = await (await fetch(`${srv.baseUrl}/__scene_dir/sub/media-part.mjs`)).text();
      assert.match(subText, /"\/__scene_dir\/shared-img\.png"/);

      const webpRes = await fetch(`${srv.baseUrl}/__scene_dir/sample.webp`);
      assert.equal(webpRes.status, 200);
      assert.equal(webpRes.headers.get('content-type'), 'image/webp');

      const gifRes = await fetch(`${srv.baseUrl}/__scene_dir/sample.gif`);
      assert.equal(gifRes.status, 200);
      assert.equal(gifRes.headers.get('content-type'), 'image/gif');
    } finally {
      await srv.close();
    }

    const outThumb = path.join(tmpDir, 'rel-media-thumb.png');
    await renderSceneThumbnail(scenePath, { frame: 0, outPath: outThumb });
    const png = parsePngBuffer(await fs.readFile(outThumb));
    assert.equal(png.width, 640);
    assert.equal(png.height, 360);
    const stats = countBrightPixels(png);
    assert.ok(stats.count > 10_000, `Expected both ArchivalMedia images to render bright pixels, got ${stats.count}`);
    assert.ok(stats.yellowCount > 2_000, `Expected yellow root ArchivalMedia pixels, got ${stats.yellowCount}`);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

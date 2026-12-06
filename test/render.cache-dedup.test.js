import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { quantizeFrame } from '../src/core/node.js';
import {
  computeSceneCacheKey,
  renderSceneToMp4,
} from '../src/render/headless-renderer.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const INDEX_URL = pathToFileURL(path.join(REPO_ROOT, 'src', 'index.js')).href;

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

async function withTempDir(prefix, fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  try {
    return await fn(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 150 });
  }
}

test('isTimeDependent and W5-M1 dynamic nodes bypass static-frame deduplication', async () => {
  await withTempDir('fm-cache-dyn-', async (dir) => {
    // 1. Custom Node subclass using prototype draw() + isTimeDependent: true
    const timeDepPath = path.join(dir, 'time-dep-scene.mjs');
    await fs.writeFile(
      timeDepPath,
      `import { Node, PALETTE } from ${JSON.stringify(INDEX_URL)};
class PulseDot extends Node {
  draw(ctx, t) {
    ctx.fillStyle = PALETTE.accentAmber;
    ctx.beginPath();
    ctx.arc(Math.cos(t * 6) * 40, 0, 14, 0, Math.PI * 2);
    ctx.fill();
  }
}
export const id = 'time-dep-custom';
export const width = 320;
export const height = 180;
export const fps = 30;
export const durationInFrames = 8;
export function setup(ctx) {
  ctx.stage.add(new PulseDot({ id: 'pulse', isTimeDependent: true }));
}
`,
      'utf8',
    );
    const timeDepRes = await renderSceneToMp4(timeDepPath, {
      outPath: path.join(dir, 'time-dep.mp4'),
      dedupStaticFrames: true,
    });
    assert.equal(timeDepRes.stats.capturedFrames, 8);
    assert.equal(timeDepRes.stats.reusedFrames, 0);

    // 2. W5-M1 dynamic primitives: Signal-bound DecimalNumber, TracedPath, GridWarp, MathDerivation, ZoomedLens, LinearTransformGrid
    const primCases = [
      [
        'signal-decimal',
        `const s = new Signal(1.25);
         ctx.stage.add(new DecimalNumber({ id: 'dn_sig', value: s, fontSize: 32 }));`,
      ],
      [
        'traced-path',
        `ctx.stage.add(new TracedPath({ id: 'tp', samplePointFn: (t) => ({ x: t * 40, y: 0 }), stroke: PALETTE.accentSlate }));`,
      ],
      [
        'grid-warp',
        `ctx.stage.add(new GridWarp({ id: 'gw', width: 200, height: 120, warpFn: (x, y) => ({ x, y }) }));`,
      ],
      [
        'math-derivation',
        `ctx.stage.add(new MathDerivation({ id: 'md', steps: ['x^2', '2x'], fontSize: 28, renderGate: ctx.renderGate }));`,
      ],
      [
        'zoomed-lens',
        `const dot = new TextNode({ id: 'src_txt', text: 'A', x: 0, y: 0, fontSize: 24, color: PALETTE.inkPure });
         ctx.stage.add(dot, new ZoomedLens({ id: 'zl', x: 60, y: 0, sourceX: 0, sourceY: 0, width: 80, height: 80, sourceNodes: [dot] }));`,
      ],
      [
        'linear-transform-grid',
        `ctx.stage.add(new LinearTransformGrid({ id: 'ltg', width: 200, height: 120, matrix: [1.2, 0.2, 0, 0.9] }));`,
      ],
    ];

    for (const [name, body] of primCases) {
      const pScene = path.join(dir, `${name}.mjs`);
      await fs.writeFile(
        pScene,
        `import {
  PALETTE, Signal, TextNode, DecimalNumber, TracedPath, GridWarp, MathDerivation, ZoomedLens, LinearTransformGrid,
} from ${JSON.stringify(INDEX_URL)};
export const id = ${JSON.stringify(name)};
export const width = 320;
export const height = 180;
export const fps = 30;
export const durationInFrames = 6;
export function setup(ctx) {
${body}
}
`,
        'utf8',
      );
      const res = await renderSceneToMp4(pScene, {
        outPath: path.join(dir, `${name}.mp4`),
        dedupStaticFrames: true,
      });
      assert.equal(res.stats.capturedFrames, 6, `${name} must capture all 6 frames`);
      assert.equal(res.stats.reusedFrames, 0, `${name} must reuse 0 frames`);
    }
  });
});

test('static hold preserves capturedFrames === 1 by default while dedupGrain: true keys 1/24s grain buckets', async () => {
  await withTempDir('fm-cache-grain-', async (dir) => {
    const scenePath = path.join(dir, 'grain-static.mjs');
    await fs.writeFile(
      scenePath,
      `import { PALETTE, TextNode } from ${JSON.stringify(INDEX_URL)};
export const id = 'grain-static';
export const width = 320;
export const height = 180;
export const fps = 60;
export const durationInFrames = 15;
export function setup(ctx) {
  ctx.stage.grainOpacity = 0.04;
  ctx.stage.grainFps = 24;
  ctx.stage.add(new TextNode({ id: 'lbl', text: 'Tĩnh', fontSize: 32, color: PALETTE.inkPure }));
}
`,
      'utf8',
    );

    await assert.rejects(
      () => renderSceneToMp4(scenePath, { outPath: path.join(dir, 'bad.mp4'), dedupGrain: 'yes' }),
      TypeError,
    );

    const defaultRes = await renderSceneToMp4(scenePath, {
      outPath: path.join(dir, 'default.mp4'),
      dedupStaticFrames: true,
    });
    assert.equal(defaultRes.stats.capturedFrames, 1);
    assert.equal(defaultRes.stats.reusedFrames, 14);
    assert.equal(defaultRes.probe.nbFrames, 15);

    const expectedBuckets = new Set();
    for (let f = 0; f < 15; f++) {
      expectedBuckets.add(quantizeFrame(f, 60, 24, 0));
    }
    const grainRes = await renderSceneToMp4(scenePath, {
      outPath: path.join(dir, 'grain-dedup.mp4'),
      dedupStaticFrames: true,
      dedupGrain: true,
    });
    assert.equal(grainRes.stats.capturedFrames, expectedBuckets.size);
    assert.equal(grainRes.stats.reusedFrames, 15 - expectedBuckets.size);
    assert.equal(grainRes.probe.nbFrames, 15);
  });
});

test('computeSceneCacheKey invalidates on reachable src/ and referenced assets/ edits and chunk resume rebuilds cleanly', async () => {
  await withTempDir('fm-cache-key-', async (dir) => {
    // 1. Isolated synthetic repoRoot testing src/ and assets/ fingerprinting
    const fakeRepo = path.join(dir, 'fake-repo');
    const srcSub = path.join(fakeRepo, 'src', 'core');
    const assetsSfx = path.join(fakeRepo, 'assets', 'sfx');
    const sceneDir = path.join(dir, 'scene-pkg');
    await fs.mkdir(srcSub, { recursive: true });
    await fs.mkdir(assetsSfx, { recursive: true });
    await fs.mkdir(sceneDir, { recursive: true });

    const depPath = path.join(srcSub, 'helper.js');
    const indexPath = path.join(fakeRepo, 'src', 'index.js');
    const assetWav = path.join(assetsSfx, 'tone.wav');
    const localPng = path.join(sceneDir, 'local.png');
    const scenePath = path.join(sceneDir, 'scene.js');

    await fs.writeFile(depPath, 'export const TAG = "v1";\n', 'utf8');
    await fs.writeFile(indexPath, 'export * from "./core/helper.js";\n', 'utf8');
    await fs.writeFile(assetWav, Buffer.from('RIFF_V1_AUDIO'));
    await fs.writeFile(localPng, makeSolidTestPng(32, 32, 200, 160, 40));
    await fs.writeFile(
      scenePath,
      `import { TAG } from ${JSON.stringify(pathToFileURL(indexPath).href)};
export const id = 'cache-test';
export const width = 640;
export const height = 360;
export const fps = 30;
export const durationInFrames = 8;
export function setup(ctx) {
  const sfx = 'assets/sfx/tone.wav';
  const img = './local.png';
  const missing = 'assets/does-not-exist.png';
  return { TAG, sfx, img, missing, ctx };
}
`,
      'utf8',
    );

    const sceneDef = {
      id: 'cache-test',
      width: 640,
      height: 360,
      fps: 30,
      durationInFrames: 8,
      scenePath,
      sceneDir,
    };
    const params = {
      crf: 18,
      preset: 'fast',
      imageFormat: 'jpeg',
      jpegQuality: 94,
      dedupStaticFrames: true,
      dedupGrain: false,
      mastering: false,
      reverb: null,
    };

    const key1 = await computeSceneCacheKey(sceneDef, params, { a: 1 }, { repoRoot: fakeRepo });
    const key1Repeat = await computeSceneCacheKey(sceneDef, params, { a: 1 }, { repoRoot: fakeRepo });
    assert.equal(key1.length, 24);
    assert.equal(key1, key1Repeat);

    // Edit reachable src/ dependency -> key MUST change
    await fs.writeFile(depPath, 'export const TAG = "v2";\n', 'utf8');
    const keyAfterSrcEdit = await computeSceneCacheKey(sceneDef, params, { a: 1 }, { repoRoot: fakeRepo });
    assert.notEqual(keyAfterSrcEdit, key1, 'Editing reachable src/ file must invalidate computeSceneCacheKey');

    // Edit referenced assets/ file -> key MUST change
    await fs.writeFile(assetWav, Buffer.from('RIFF_V2_AUDIO_CHANGED'));
    const keyAfterAssetEdit = await computeSceneCacheKey(sceneDef, params, { a: 1 }, { repoRoot: fakeRepo });
    assert.notEqual(keyAfterAssetEdit, keyAfterSrcEdit, 'Editing referenced assets/ file must invalidate computeSceneCacheKey');

    // Edit scene-local asset -> key MUST change
    await fs.writeFile(localPng, makeSolidTestPng(32, 32, 96, 165, 250));
    const keyAfterLocalEdit = await computeSceneCacheKey(sceneDef, params, { a: 1 }, { repoRoot: fakeRepo });
    assert.notEqual(keyAfterLocalEdit, keyAfterAssetEdit, 'Editing scene-dir local asset must invalidate computeSceneCacheKey');

    // 2. Real chunked render + resume + local asset invalidation end-to-end
    const realSceneDir = path.join(dir, 'real-render-pkg');
    const cacheDir = path.join(dir, 'real-cache');
    await fs.mkdir(realSceneDir, { recursive: true });
    const realImg = path.join(realSceneDir, 'patch.png');
    await fs.writeFile(realImg, makeSolidTestPng(120, 80, 234, 179, 8));
    const realScenePath = path.join(realSceneDir, 'scene.mjs');
    await fs.writeFile(
      realScenePath,
      `import { ArchivalMedia } from ${JSON.stringify(INDEX_URL)};
export const id = 'asset-invalidation-render';
export const width = 320;
export const height = 180;
export const fps = 30;
export const durationInFrames = 8;
export function setup(ctx) {
  const m = new ArchivalMedia({
    id: 'patch',
    src: './patch.png',
    x: 0,
    y: 0,
    width: 120,
    height: 80,
    grayscale: false,
    vignette: false,
    renderGate: ctx.renderGate,
  });
  ctx.stage.add(m);
  ctx.timeline.to(m, { x: 20 }, { at: 0, duration: 0.25 });
}
`,
      'utf8',
    );

    const r1 = await renderSceneToMp4(realScenePath, {
      outPath: path.join(dir, 'r1.mp4'),
      chunks: true,
      chunkFrames: 4,
      resume: true,
      cacheDir,
    });
    assert.equal(r1.stats.chunksTotal, 2);
    assert.equal(r1.stats.chunksCached, 0);
    assert.equal(r1.stats.chunksRendered, 2);

    const r2 = await renderSceneToMp4(realScenePath, {
      outPath: path.join(dir, 'r2.mp4'),
      chunks: true,
      chunkFrames: 4,
      resume: true,
      cacheDir,
    });
    assert.equal(r2.stats.chunksCached, 2);
    assert.equal(r2.stats.chunksRendered, 0);

    await fs.writeFile(realImg, makeSolidTestPng(120, 80, 96, 165, 250));
    const r3 = await renderSceneToMp4(realScenePath, {
      outPath: path.join(dir, 'r3.mp4'),
      chunks: true,
      chunkFrames: 4,
      resume: true,
      cacheDir,
    });
    assert.equal(r3.stats.chunksCached, 0, 'Modifying referenced local image must invalidate chunk cache');
    assert.equal(r3.stats.chunksRendered, 2);
  });
});

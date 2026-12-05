import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import {
  concatMp4Chunks,
  startFfmpegVideoOnlyMux,
  validateImageFormat,
  verifyMuxedMp4,
} from '../src/render/ffmpeg-muxer.js';
import { launchCdpBrowser } from '../src/render/cdp-client.js';
import { renderSceneToMp4 } from '../src/render/headless-renderer.js';

const execFileAsync = promisify(execFile);

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(TEST_DIR, '..');
const CLI_PATH = path.join(REPO_ROOT, 'bin', 'fremion.js');

async function makeTempWorkspace(prefix = 'fremion-hyper-test-') {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix));
}

async function writeSceneModule(dir, name, code) {
  const scenePath = path.join(dir, name);
  await fs.writeFile(scenePath, code, 'utf8');
  return scenePath;
}

describe('W4-M1 Hyper-Render Engine', () => {
  it('validates imageFormat, FFmpeg video-only mux, and concatMp4Chunks contracts', async () => {
    assert.equal(validateImageFormat('png'), 'png');
    assert.equal(validateImageFormat('jpeg'), 'mjpeg');
    assert.throws(() => validateImageFormat('webp'), RangeError);
    assert.throws(() => validateImageFormat('bmp'), RangeError);

    const tmp = await makeTempWorkspace();
    const indexHref = `file:///${path.join(REPO_ROOT, 'src', 'index.js').replace(/\\/g, '/')}`;
    try {
      const dummyScene = await writeSceneModule(
        tmp,
        'dummy.js',
        `import { PALETTE, TextNode } from '${indexHref}';
export const id = 'DummyValidation';
export const width = 640;
export const height = 360;
export const fps = 30;
export const durationInFrames = 10;
export function setup(ctx) {
  ctx.stage.add(new TextNode({ text: 'OK', color: PALETTE.inkPure, fontSize: 40 }));
}`,
      );

      await assert.rejects(
        () => renderSceneToMp4(dummyScene, { outPath: path.join(tmp, 'a.mp4'), imageFormat: 'webp' }),
        RangeError,
      );
      await assert.rejects(
        () => renderSceneToMp4(dummyScene, { outPath: path.join(tmp, 'a.mp4'), jpegQuality: 101 }),
        RangeError,
      );
      await assert.rejects(
        () => renderSceneToMp4(dummyScene, { outPath: path.join(tmp, 'a.mp4'), jpegQuality: 0 }),
        RangeError,
      );
      await assert.rejects(
        () => renderSceneToMp4(dummyScene, { outPath: path.join(tmp, 'a.mp4'), imageFormat: 'png', jpegQuality: 90 }),
        RangeError,
      );
      await assert.rejects(
        () => renderSceneToMp4(dummyScene, { outPath: path.join(tmp, 'a.mp4'), chunkFrames: 0 }),
        RangeError,
      );
      await assert.rejects(
        () => renderSceneToMp4(dummyScene, { outPath: path.join(tmp, 'a.mp4'), concurrency: 4 }),
        RangeError,
      );
      await assert.rejects(
        () => renderSceneToMp4(dummyScene, { outPath: path.join(tmp, 'a.mp4'), concurrency: 0 }),
        RangeError,
      );
      await assert.rejects(
        () => renderSceneToMp4(dummyScene, { outPath: path.join(tmp, 'a.mp4'), range: { start: 5, end: 2 } }),
        RangeError,
      );
      await assert.rejects(
        () => renderSceneToMp4(dummyScene, { outPath: path.join(tmp, 'a.mp4'), range: { start: 0, end: 10 } }),
        RangeError,
      );

      await assert.rejects(() => startFfmpegVideoOnlyMux({}), TypeError);
      await assert.rejects(() => concatMp4Chunks({ chunkPaths: [], outPath: path.join(tmp, 'x.mp4') }), RangeError);
      await assert.rejects(
        () => concatMp4Chunks({ chunkPaths: [path.join(tmp, 'missing.mp4')], outPath: path.join(tmp, 'x.mp4') }),
        /ENOENT|no such file/i,
      );
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });

  it('rejects invalid captureScreenshot format and quality via real CDP wrapper', async () => {
    const cdp = await launchCdpBrowser({ width: 320, height: 180 });
    try {
      await assert.rejects(() => cdp.captureScreenshot({ format: 'webp' }), RangeError);
      await assert.rejects(() => cdp.captureScreenshot({ format: 'jpeg', quality: 0 }), RangeError);
      await assert.rejects(() => cdp.captureScreenshot({ format: 'jpeg', quality: 105 }), RangeError);
      await assert.rejects(() => cdp.captureScreenshot({ format: 'png', quality: 90 }), RangeError);

      const jpgBuf = await cdp.captureScreenshot({ format: 'jpeg', quality: 94 });
      assert.equal(jpgBuf[0], 0xff);
      assert.equal(jpgBuf[1], 0xd8);
    } finally {
      await cdp.close();
    }
  });

  it('renders valid MP4s with both jpeg (default) and png formats', async () => {
    const tmp = await makeTempWorkspace();
    const indexHref = `file:///${path.join(REPO_ROOT, 'src', 'index.js').replace(/\\/g, '/')}`;
    try {
      const scenePath = await writeSceneModule(
        tmp,
        'dual-format.js',
        `import { PALETTE, TextNode } from '${indexHref}';
export const id = 'DualFormatTest';
export const width = 640;
export const height = 360;
export const fps = 30;
export const durationInFrames = 12;
export function setup(ctx) {
  const t = new TextNode({ text: 'Tiếng Việt Chuẩn', color: PALETTE.inkPure, fontSize: 44 });
  ctx.stage.add(t);
  ctx.timeline.to(t, { y: 40 }, 0.35, { at: 0, sfx: 'tick' });
}`,
      );

      const jpgOut = path.join(tmp, 'out-jpeg.mp4');
      const pngOut = path.join(tmp, 'out-png.mp4');

      const resJpg = await renderSceneToMp4(scenePath, { outPath: jpgOut, dedupStaticFrames: false });
      assert.equal(resJpg.stats.imageFormat, 'jpeg');
      assert.equal(resJpg.stats.capturedFrames, 12);
      assert.equal(resJpg.stats.reusedFrames, 0);
      assert.equal(resJpg.probe.nbFrames, 12);

      const resPng = await renderSceneToMp4(scenePath, {
        outPath: pngOut,
        imageFormat: 'png',
        dedupStaticFrames: false,
      });
      assert.equal(resPng.stats.imageFormat, 'png');
      assert.equal(resPng.stats.capturedFrames, 12);
      assert.equal(resPng.probe.nbFrames, 12);
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });

  it('deduplicates true static holds while strictly avoiding false positives on dynamic scenes', async () => {
    const tmp = await makeTempWorkspace();
    const indexHref = `file:///${path.join(REPO_ROOT, 'src', 'index.js').replace(/\\/g, '/')}`;
    try {
      const staticScene = await writeSceneModule(
        tmp,
        'static-hold.js',
        `import { PALETTE, TextNode } from '${indexHref}';
export const id = 'StaticHold';
export const width = 640;
export const height = 360;
export const fps = 30;
export const durationInFrames = 24;
export function setup(ctx) {
  ctx.stage.add(new TextNode({ text: 'Static Hold', color: PALETTE.inkPure, fontSize: 42 }));
}`,
      );

      const staticRes = await renderSceneToMp4(staticScene, {
        outPath: path.join(tmp, 'static.mp4'),
      });
      assert.equal(staticRes.stats.dedupEnabled, true);
      assert.equal(staticRes.stats.capturedFrames, 1);
      assert.equal(staticRes.stats.reusedFrames, 23);
      assert.equal(staticRes.probe.nbFrames, 24);

      // Opt-out check 1: TimelineRuler mounted
      const rulerScene = await writeSceneModule(
        tmp,
        'ruler-scene.js',
        `import { PALETTE, TextNode, TimelineRuler } from '${indexHref}';
export const id = 'RulerScene';
export const width = 640;
export const height = 360;
export const fps = 30;
export const durationInFrames = 8;
export function setup(ctx) {
  ctx.stage.add(new TextNode({ text: 'Ruler', color: PALETTE.inkPure, fontSize: 42 }));
  ctx.stage.addHud(new TimelineRuler({ width: 640, height: 360, duration: 8 / 30 }));
}`,
      );
      const rulerRes = await renderSceneToMp4(rulerScene, {
        outPath: path.join(tmp, 'ruler.mp4'),
      });
      assert.equal(rulerRes.stats.reusedFrames, 0);
      assert.equal(rulerRes.stats.capturedFrames, 8);

      // Opt-out check 2: custom evaluate(frame, ctx) hook
      const evalScene = await writeSceneModule(
        tmp,
        'eval-scene.js',
        `import { PALETTE, TextNode } from '${indexHref}';
export const id = 'EvalScene';
export const width = 640;
export const height = 360;
export const fps = 30;
export const durationInFrames = 8;
let label;
export function setup(ctx) {
  label = new TextNode({ text: 'f0', color: PALETTE.inkPure, fontSize: 42 });
  ctx.stage.add(label);
}
export function evaluate(frame) {
  label.x = frame * 4;
}`,
      );
      const evalRes = await renderSceneToMp4(evalScene, {
        outPath: path.join(tmp, 'eval.mp4'),
      });
      assert.equal(evalRes.stats.reusedFrames, 0);
      assert.equal(evalRes.stats.capturedFrames, 8);

      // Opt-out check 3: Camera breathing driftAmp > 0
      const driftScene = await writeSceneModule(
        tmp,
        'drift-scene.js',
        `import { PALETTE, TextNode } from '${indexHref}';
export const id = 'DriftScene';
export const width = 640;
export const height = 360;
export const fps = 30;
export const durationInFrames = 8;
export function setup(ctx) {
  ctx.camera.driftAmp = 6;
  ctx.stage.add(new TextNode({ text: 'Drift', color: PALETTE.inkPure, fontSize: 42 }));
}`,
      );
      const driftRes = await renderSceneToMp4(driftScene, {
        outPath: path.join(tmp, 'drift.mp4'),
      });
      assert.equal(driftRes.stats.reusedFrames, 0);
      assert.equal(driftRes.stats.capturedFrames, 8);
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });

  it('supports content-addressed chunked render, parallel workers, --resume cache hits, and corruption recovery', async () => {
    const tmp = await makeTempWorkspace();
    const indexHref = `file:///${path.join(REPO_ROOT, 'src', 'index.js').replace(/\\/g, '/')}`;
    const cacheDir = path.join(tmp, 'cache');
    try {
      const scenePath = await writeSceneModule(
        tmp,
        'chunk-scene.js',
        `import { PALETTE, TextNode } from '${indexHref}';
export const id = 'ChunkScene';
export const width = 640;
export const height = 360;
export const fps = 30;
export const durationInFrames = 24;
export function setup(ctx) {
  const n = new TextNode({ text: 'Chunked Render', color: PALETTE.inkPure, fontSize: 40 });
  ctx.stage.add(n);
  ctx.timeline.to(n, { x: 120 }, 0.75, { at: 0, sfx: 'whoosh' });
}`,
      );

      // First run: 3 chunks (0..7, 8..15, 16..23) across concurrency=2
      const firstOut = path.join(tmp, 'chunk-first.mp4');
      const r1 = await renderSceneToMp4(scenePath, {
        outPath: firstOut,
        chunks: true,
        chunkFrames: 8,
        resume: false,
        concurrency: 2,
        cacheDir,
      });
      assert.equal(r1.durationInFrames, 24);
      assert.equal(r1.probe.nbFrames, 24);
      assert.equal(r1.stats.chunksTotal, 3);
      assert.equal(r1.stats.chunksCached, 0);
      assert.equal(r1.stats.chunksRendered, 3);

      // Second run: full resume hit (0 frames captured)
      const secondOut = path.join(tmp, 'chunk-resumed.mp4');
      const r2 = await renderSceneToMp4(scenePath, {
        outPath: secondOut,
        chunks: true,
        chunkFrames: 8,
        resume: true,
        concurrency: 2,
        cacheDir,
      });
      assert.equal(r2.probe.nbFrames, 24);
      assert.equal(r2.stats.chunksTotal, 3);
      assert.equal(r2.stats.chunksCached, 3);
      assert.equal(r2.stats.chunksRendered, 0);
      assert.equal(r2.stats.capturedFrames, 0);

      // Corrupt chunk 1 (frames 8..15) and verify automatic targeted rebuild
      const hashDirs = await fs.readdir(cacheDir);
      assert.equal(hashDirs.length, 1);
      const chunk1Path = path.join(cacheDir, hashDirs[0], 'chunk_000008_000015.mp4');
      await fs.writeFile(chunk1Path, Buffer.from('corrupted-mp4-bytes'));

      const thirdOut = path.join(tmp, 'chunk-recovered.mp4');
      const r3 = await renderSceneToMp4(scenePath, {
        outPath: thirdOut,
        chunks: true,
        chunkFrames: 8,
        resume: true,
        concurrency: 1,
        cacheDir,
      });
      assert.equal(r3.probe.nbFrames, 24);
      assert.equal(r3.stats.chunksTotal, 3);
      assert.equal(r3.stats.chunksCached, 2);
      assert.equal(r3.stats.chunksRendered, 1);
      await verifyMuxedMp4(thirdOut, { width: 640, height: 360, fps: 30 });

      // Editing the scene invalidates the SHA-256 cache key cleanly
      const origSource = await fs.readFile(scenePath, 'utf8');
      await fs.writeFile(scenePath, `${origSource}\n// edited scene\n`, 'utf8');
      const r4 = await renderSceneToMp4(scenePath, {
        outPath: path.join(tmp, 'chunk-invalidated.mp4'),
        chunks: true,
        chunkFrames: 8,
        resume: true,
        cacheDir,
      });
      assert.equal(r4.stats.chunksCached, 0);
      assert.equal(r4.stats.chunksRendered, 3);
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });

  it('slices audio WAV and video frames accurately with range option and CLI flags', async () => {
    const tmp = await makeTempWorkspace();
    const indexHref = `file:///${path.join(REPO_ROOT, 'src', 'index.js').replace(/\\/g, '/')}`;
    const cacheDir = path.join(tmp, 'cli-cache');
    try {
      const scenePath = await writeSceneModule(
        tmp,
        'range-scene.js',
        `import { PALETTE, TextNode } from '${indexHref}';
export const id = 'RangeScene';
export const width = 640;
export const height = 360;
export const fps = 30;
export const durationInFrames = 30;
export function setup(ctx) {
  const n = new TextNode({ text: 'Range Slice', color: PALETTE.inkPure, fontSize: 40 });
  ctx.stage.add(n);
  ctx.timeline.to(n, { x: 180 }, 0.9, { at: 0, sfx: 'impact' });
  ctx.timeline.sfx('tick', { at: 0.5 });
}`,
      );

      const rangeOut = path.join(tmp, 'cli-range.mp4');
      const { stdout } = await execFileAsync(
        process.execPath,
        [
          CLI_PATH,
          'render',
          scenePath,
          '--out',
          rangeOut,
          '--format',
          'jpeg',
          '--quality',
          '90',
          '--chunks',
          '--chunk-frames',
          '8',
          '--resume',
          '--cache-dir',
          cacheDir,
          '--range',
          '15:29',
          '--no-dedup',
        ],
        { cwd: REPO_ROOT, windowsHide: true },
      );

      assert.match(stdout, /15 frames/);
      assert.match(stdout, /format=jpeg/);
      const probe = await verifyMuxedMp4(rangeOut, { width: 640, height: 360, fps: 30 });
      assert.equal(probe.nbFrames, 15);
      assert.ok(Math.abs(probe.videoDuration - 0.5) < 0.08, `Expected ~0.5s video, got ${probe.videoDuration}`);
      assert.ok(Math.abs(probe.audioDuration - 0.5) < 0.08, `Expected ~0.5s audio, got ${probe.audioDuration}`);

      // Invalid CLI flags fail cleanly
      await assert.rejects(
        () => execFileAsync(
          process.execPath,
          [CLI_PATH, 'render', scenePath, '--out', path.join(tmp, 'bad.mp4'), '--range', '10:5'],
          { cwd: REPO_ROOT, windowsHide: true },
        ),
      );
      await assert.rejects(
        () => execFileAsync(
          process.execPath,
          [CLI_PATH, 'render', scenePath, '--out', path.join(tmp, 'bad.mp4'), '--concurrency', '9'],
          { cwd: REPO_ROOT, windowsHide: true },
        ),
      );
      await assert.rejects(
        () => execFileAsync(
          process.execPath,
          [CLI_PATH, 'render', scenePath, '--out', path.join(tmp, 'bad.mp4'), '--format', 'png', '--quality', '90'],
          { cwd: REPO_ROOT, windowsHide: true },
        ),
      );
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });
});

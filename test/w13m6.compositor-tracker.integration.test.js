/**
 * W13-M6 (ADR-072): Node + real local FFmpeg + Headless Chrome integration test.
 *
 * Verifies:
 * 1. Bounded FFmpeg VideoPlateCache probing, frame-accurate decoding, LRU hit/eviction,
 *    seek invariance, AbortSignal cancellation, and symlink/null-byte rejection.
 * 2. Planar quad NCC pyramid tracking across real FFmpeg-decoded panning frames and
 *    export into validated `fremion.camera/v1`.
 * 3. Headless Chrome Canvas2D execution of CompositorPipeline (RotoscopeMask + Lift/Gamma/Gain
 *    + halation + Stage._grainTiles) with zero console errors and bit-identical dual-frame PNG hashes.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import { pathToFileURL } from 'node:url';
import {
  HARD_MAX_TOTAL_DECODE_BYTES,
  VideoPlateCache,
  probeVideoPlate,
  decodeVideoPlateFrames,
  decodeVideoPlateFrame,
} from '../src/render/video-plate-io.js';
import { renderSceneToMp4 } from '../src/render/headless-renderer.js';
import { runVisualAudit } from '../src/qa/visual-auditor.js';
import { createDefaultCompositorSidecar } from '../src/studio/w12/sidecars/compositor-sidecar.js';
import { discoverFfmpegBinary } from '../src/render/ffmpeg-muxer.js';
import { trackPlanarQuad, exportMatchMoveToCameraSidecar } from '../src/primitives/planar-tracker.js';
import { validateCameraSidecar } from '../src/studio/w12/sidecars/camera-sidecar.js';
import { resolveToolchain } from './e2e/lib/toolchain.mjs';
import { withPage } from './e2e/lib/cdp-browser.mjs';

const execFileAsync = promisify(execFile);

const ROOT = path.resolve(import.meta.dirname, '..');

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

async function startStaticServer(repoRoot) {
  const rootResolved = path.resolve(repoRoot);
  const server = http.createServer(async (req, res) => {
    try {
      const urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
      if (urlPath === '/favicon.ico') {
        res.writeHead(204);
        res.end();
        return;
      }
      if (urlPath === '/__w13m6.html') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html>
<html><head><meta charset="utf-8"><style>
html,body{margin:0;padding:0;background:#060608;overflow:hidden;}
#fm-stage{width:320px;height:180px;display:block;}
</style></head>
<body><canvas id="fm-stage" width="320" height="180"></canvas></body></html>`);
        return;
      }
      const full = path.resolve(rootResolved, urlPath.replace(/^\/+/, ''));
      if (!full.startsWith(rootResolved + path.sep)) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }
      const data = await fs.readFile(full);
      const ext = path.extname(full).toLowerCase();
      const mime = ext === '.js' ? 'application/javascript; charset=utf-8' : 'application/octet-stream';
      res.writeHead(200, { 'content-type': mime });
      res.end(data);
    } catch {
      res.writeHead(404);
      res.end('Not found');
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

function generateDeterministicPanningMp4(ffmpegPath, outPath, { width = 160, height = 96, frames = 10, fps = 10 } = {}) {
  // Rich high-contrast deterministic checkerboard scrolling horizontally by +2 px/frame.
  const raw = Buffer.alloc(width * height * frames * 4);
  for (let f = 0; f < frames; f += 1) {
    const ox = f * 2;
    const fOff = f * width * height * 4;
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const sx = x - ox;
        const checker = ((Math.floor(sx / 8) + Math.floor(y / 8)) & 1) === 0;
        const wave = 128 + 80 * Math.sin(sx * 0.25) * Math.cos(y * 0.22);
        const lum = Math.max(0, Math.min(255, Math.round(checker ? wave * 0.9 + 25 : wave * 0.45)));
        const idx = fOff + (y * width + x) * 4;
        raw[idx] = lum;
        raw[idx + 1] = lum;
        raw[idx + 2] = Math.min(255, lum + 15);
        raw[idx + 3] = 255;
      }
    }
  }
  execFileSync(ffmpegPath, [
    '-y',
    '-hide_banner',
    '-loglevel', 'error',
    '-f', 'rawvideo',
    '-pix_fmt', 'rgba',
    '-s', `${width}x${height}`,
    '-r', String(fps),
    '-i', 'pipe:0',
    '-c:v', 'libx264',
    '-pix_fmt', 'yuv420p',
    '-g', '1',
    '-crf', '10',
    outPath,
  ], { input: raw, windowsHide: true, timeout: 20_000 });
}

test('VideoPlateCache decodes bounded FFmpeg plate, enforces LRU + path guards + abort, and tracks planar quad to fremion.camera/v1', async (t) => {
  let ffmpegPath;
  try {
    ffmpegPath = await discoverFfmpegBinary();
  } catch (err) {
    t.skip(`FFmpeg unavailable: ${err.message}`);
    return;
  }

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fm-w13m6-int-'));
  try {
    const mp4Path = path.join(tmpDir, 'pan_plate.mp4');
    generateDeterministicPanningMp4(ffmpegPath, mp4Path, { width: 160, height: 96, frames: 10, fps: 10 });

    // Path safety, H2 signal validation, M2/M15 UNC & encoded/ADS/reserved instant rejections, M16 ctor/binary/cap guards
    await assert.rejects(() => probeVideoPlate(`${mp4Path}\0.mp4`), /null byte/i);
    await assert.rejects(() => probeVideoPlate(`${mp4Path}%00.mp4`), /null byte/i);
    await assert.rejects(() => probeVideoPlate(`${tmpDir}/%2e%2e/pan_plate.mp4`), /encoded traversal/i);
    await assert.rejects(() => probeVideoPlate(`${tmpDir}/.%2e/pan_plate.mp4`), /encoded traversal/i);
    await assert.rejects(() => probeVideoPlate(`${tmpDir}/%252e%252e/pan_plate.mp4`), /encoded traversal/i);
    await assert.rejects(() => probeVideoPlate(`${tmpDir}/a%2fb.mp4`), /encoded traversal/i);
    await assert.rejects(() => probeVideoPlate(`${tmpDir}/a%5cb.mp4`), /encoded traversal/i);
    await assert.rejects(() => probeVideoPlate('   \\\\?\\C:\\a.mp4'), /extended or device/i);
    const uncStart = Date.now();
    await assert.rejects(() => probeVideoPlate('\\\\127.0.0.1\\nonexistent_share\\plate.mp4'), /UNC/i);
    await assert.rejects(() => probeVideoPlate('//127.0.0.1/nonexistent_share/plate.mp4'), /UNC/i);
    assert.ok(Date.now() - uncStart < 500, 'UNC rejection must return immediately without touching network');
    await assert.rejects(() => probeVideoPlate(path.join(tmpDir, 'CON.mp4')), /reserved/i);
    await assert.rejects(() => probeVideoPlate(`${mp4Path}:ads`), /alternate data stream|illegal character/i);
    await assert.rejects(() => probeVideoPlate(`${mp4Path}.`), /trailing dot/i);
    await assert.rejects(() => probeVideoPlate(`${mp4Path} `), /trailing dot or space/i);
    await assert.rejects(() => decodeVideoPlateFrame(mp4Path, 0, JSON.parse('{"__proto__":{"p":1}}')), RangeError);

    // H2: invalid AbortSignal rejected upfront before spawn (zero leaked child processes)
    await assert.rejects(() => probeVideoPlate(mp4Path, { signal: { aborted: false } }), TypeError);
    await assert.rejects(() => decodeVideoPlateFrames(mp4Path, { signal: { aborted: false } }), TypeError);

    // M16: ctor videoPath validation, non-string ffprobePath/ffmpegPath, total RGBA byte cap
    assert.throws(() => new VideoPlateCache(''), TypeError);
    assert.throws(() => new VideoPlateCache(123), TypeError);
    await assert.rejects(() => probeVideoPlate(mp4Path, { ffprobePath: 123 }), TypeError);
    await assert.rejects(() => decodeVideoPlateFrames(mp4Path, { ffmpegPath: 123 }), TypeError);
    assert.throws(() => new VideoPlateCache(mp4Path, { ffprobePath: 123 }), TypeError);
    assert.ok(HARD_MAX_TOTAL_DECODE_BYTES === 512 * 1024 * 1024);
    const hdMp4 = path.join(tmpDir, 'hd_1080p.mp4');
    execFileSync(ffmpegPath, [
      '-y', '-hide_banner', '-loglevel', 'error',
      '-f', 'lavfi', '-i', 'color=c=black:size=1920x1080:rate=30:duration=0.1',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'ultrafast',
      hdMp4,
    ], { windowsHide: true, timeout: 15_000 });
    await assert.rejects(
      () => decodeVideoPlateFrames(hdMp4, { maxWidth: 1920, maxHeight: 1080, maxFrames: 100 }),
      /exceeds cap/i,
    );

    // Hardlink rejection (remove hardlink immediately so mp4Path returns to nlink === 1)
    const hardlinkPath = path.join(tmpDir, 'hardlink.mp4');
    await fs.link(mp4Path, hardlinkPath);
    try {
      await assert.rejects(() => probeVideoPlate(hardlinkPath), /hardlink/i);
    } finally {
      await fs.unlink(hardlinkPath);
    }

    // Symlink rejection (when OS permits symlink creation without admin)
    const linkPath = path.join(tmpDir, 'link.mp4');
    let symlinkCreated = false;
    try {
      await fs.symlink(mp4Path, linkPath);
      symlinkCreated = true;
    } catch {
      symlinkCreated = false;
    }
    if (symlinkCreated) {
      await assert.rejects(() => probeVideoPlate(linkPath), /symlink/i);
    }

    // AbortSignal cancellation (L14: must NOT mutate caller's signal.reason.name)
    const ac = new AbortController();
    const customReason = new Error('Cancelled immediately');
    customReason.name = 'CustomCallerReason';
    ac.abort(customReason);
    await assert.rejects(() => probeVideoPlate(mp4Path, { signal: ac.signal }), (err) => err?.name === 'AbortError' && err.cause === customReason);
    assert.equal(customReason.name, 'CustomCallerReason');

    // Probe & LRU cache verification
    const probe = await probeVideoPlate(mp4Path);
    assert.equal(probe.width, 160);
    assert.equal(probe.height, 96);
    assert.ok(probe.frameCount >= 10);

    const cache = new VideoPlateCache(mp4Path, { maxCachedFrames: 2, maxWidth: 160, maxHeight: 96 });
    try {
      // M16: init validation + coalesced concurrent getFrame(0) -> misses === 1
      await assert.rejects(() => cache.init('bad'), TypeError);
      await assert.rejects(() => cache.init({ signal: { aborted: false } }), TypeError);
      await assert.rejects(() => cache.getFrame(0, { signal: { aborted: false } }), TypeError);
      const [coalA, coalB] = await Promise.all([cache.getFrame(0), cache.getFrame(0)]);
      assert.equal(cache.stats.misses, 1);
      assert.equal(sha256(coalA.rgba), sha256(coalB.rgba));
      const f0a = coalA;
      const f1 = await cache.getFrame(1);
      const f0b = await cache.getFrame(0); // LRU hit -> moves 0 to MRU
      assert.equal(cache.stats.hits, 1);
      assert.equal(cache.stats.misses, 2);
      assert.equal(sha256(f0a.rgba), sha256(f0b.rgba));
      await cache.getFrame(2); // Evicts frame 1 (LRU), keeps 0 and 2
      assert.equal(cache.stats.evictions, 1);
      assert.equal(cache.has(1), false);
      assert.equal(cache.has(0), true);
      assert.equal(cache.has(2), true);
      assert.equal(f1.width, 160);
      // clone: true isolates cached buffer, clear() empties cache, close() rejects further reads
      const f0Clone = await cache.getFrame(0, { clone: true });
      f0Clone.rgba[0] = (f0Clone.rgba[0] + 50) & 255;
      const f0Again = await cache.getFrame(0);
      assert.notEqual(f0Again.rgba[0], f0Clone.rgba[0]);
      cache.clear();
      assert.equal(cache.has(0), false);
    } finally {
      cache.close();
    }
    await assert.rejects(() => cache.getFrame(0), /closed/i);
    // L8: has() rejects when cache is closed
    assert.throws(() => cache.has(0), /closed/i);

    // Decode 4 contiguous frames and run planar quad tracking -> fremion.camera/v1
    const seq = await decodeVideoPlateFrames(mp4Path, { startFrame: 0, maxFrames: 4, maxWidth: 160, maxHeight: 96 });
    assert.equal(seq.frames.length, 4);
    const trk = trackPlanarQuad(
      seq.frames.map((f) => ({ data: f.rgba, width: f.width, height: f.height })),
      [{ x: 32, y: 20 }, { x: 112, y: 20 }, { x: 112, y: 76 }, { x: 32, y: 76 }],
      { gridSize: 4, levels: 2, halfWin: 6, searchRadius: 6, seed: 42 },
    );
    assert.equal(trk.frames.length, 4);
    assert.equal(trk.frames[3].valid, true);
    assert.ok(Math.abs((trk.quads[3][0].x - 32) - 6) < 1.5, `Expected ~+6px shift by frame 3, got ${trk.quads[3][0].x - 32}`);
    const camDoc = exportMatchMoveToCameraSidecar(trk, { cameraId: 'cam_plate', projection: 'perspective3d' });
    const validatedCam = validateCameraSidecar(camDoc);
    assert.equal(validatedCam.cameras[0].keyframes.length, 4);

    // Long-GOP H.264 with B-frames non-zero startFrame accuracy + live mid-decode AbortSignal + decodeTimeoutMs
    const longGopPath = path.join(tmpDir, 'longgop.mp4');
    const lgW = 64;
    const lgH = 48;
    const lgN = 60;
    const lgRaw = Buffer.alloc(lgW * lgH * lgN * 4);
    for (let f = 0; f < lgN; f += 1) {
      const r = (f * 4) & 255;
      const g = ((f * 7) + 40) & 255;
      const b = (255 - f * 3) & 255;
      const off = f * lgW * lgH * 4;
      for (let i = 0; i < lgW * lgH; i += 1) {
        lgRaw[off + i * 4] = r;
        lgRaw[off + i * 4 + 1] = g;
        lgRaw[off + i * 4 + 2] = b;
        lgRaw[off + i * 4 + 3] = 255;
      }
    }
    execFileSync(ffmpegPath, [
      '-y', '-hide_banner', '-loglevel', 'error',
      '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${lgW}x${lgH}`, '-r', '30', '-i', 'pipe:0',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-g', '30', '-bf', '2', '-crf', '0',
      longGopPath,
    ], { input: lgRaw, windowsHide: true, timeout: 20_000 });
    const lgSeq = await decodeVideoPlateFrames(longGopPath, { startFrame: 17, maxFrames: 5, maxWidth: lgW, maxHeight: lgH });
    assert.equal(lgSeq.frames.length, 5);
    for (let k = 0; k < 5; k += 1) {
      const f = 17 + k;
      const px = lgSeq.frames[k].rgba;
      const cIdx = (24 * lgW + 32) * 4;
      assert.ok(Math.abs(px[cIdx] - ((f * 4) & 255)) <= 6);
      assert.ok(Math.abs(px[cIdx + 1] - (((f * 7) + 40) & 255)) <= 6);
      assert.ok(Math.abs(px[cIdx + 2] - ((255 - f * 3) & 255)) <= 6);
    }

    const bigMp4 = path.join(tmpDir, 'big.mp4');
    execFileSync(ffmpegPath, [
      '-y', '-hide_banner', '-loglevel', 'error',
      '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30:duration=12',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-g', '30', '-preset', 'ultrafast',
      bigMp4,
    ], { windowsHide: true, timeout: 30_000 });
    // L9: resilient mid-decode abort & timeout using high startFrame (forces multi-hundred frame decode, tiny RAM)
    const bigCache = new VideoPlateCache(bigMp4, { maxWidth: 640, maxHeight: 360, maxCachedFrames: 2 });
    await bigCache.init();
    const midAc = new AbortController();
    const abortTimer = setTimeout(() => midAc.abort(new Error('mid-decode abort')), 15);
    try {
      await assert.rejects(
        () => bigCache.getFrame(340, { signal: midAc.signal }),
        (err) => err?.name === 'AbortError',
      );
    } finally {
      clearTimeout(abortTimer);
    }
    // M3/M16: 2-waiter partial abort (waiter A aborts, waiter B still resolves) + sole-waiter abort followed by waiter C + close() during init()
    const partialCache = new VideoPlateCache(bigMp4, { maxWidth: 640, maxHeight: 360, maxCachedFrames: 2 });
    try {
      await partialCache.init();
      const acA = new AbortController();
      const pA = partialCache.getFrame(330, { signal: acA.signal });
      const pB = partialCache.getFrame(330);
      await new Promise((r) => setTimeout(r, 10));
      acA.abort(new Error('waiter A cancelled'));
      await assert.rejects(() => pA, (err) => err?.name === 'AbortError');
      const frameB = await pB;
      assert.equal(frameB.frame, 330);
      assert.equal(frameB.width, 640);

      // Sole waiter aborts while decode is actively in-flight; synchronous waiter C must NOT join doomed aborted entry
      const acSolo = new AbortController();
      const pSolo = partialCache.getFrame(335, { signal: acSolo.signal });
      await new Promise((r) => setTimeout(r, 10));
      acSolo.abort(new Error('solo cancelled'));
      const pC = partialCache.getFrame(335);
      await assert.rejects(() => pSolo, (err) => err?.name === 'AbortError');
      const frameC = await pC;
      assert.equal(frameC.frame, 335);
    } finally {
      partialCache.close();
    }
    const initCloseCache = new VideoPlateCache(bigMp4, { maxWidth: 640, maxHeight: 360 });
    const initPromise = initCloseCache.init();
    initCloseCache.close();
    await assert.rejects(() => initPromise, /closed|abort/i);

    // M3: close() aborts in-flight getFrame() decode immediately
    const inflightPromise = bigCache.getFrame(350);
    setTimeout(() => bigCache.close(), 15);
    await assert.rejects(() => inflightPromise, /closed|abort/i);
    const timeoutCache = new VideoPlateCache(bigMp4, { maxWidth: 640, maxHeight: 360, decodeTimeoutMs: 1 });
    try {
      await assert.rejects(() => timeoutCache.getFrame(340), /timed out/i);
    } finally {
      timeoutCache.close();
    }
    await assert.rejects(
      () => decodeVideoPlateFrames(bigMp4, { startFrame: 300, maxFrames: 5, maxWidth: 640, maxHeight: 360, decodeTimeoutMs: 1 }),
      /timed out/i,
    );
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('CompositorPipeline renders rotoscope mask + grade + halation + Stage grain deterministically in Headless Chrome', async (t) => {
  const tc = await resolveToolchain();
  if (!tc.browser.ok) {
    t.skip(`Chrome/Edge unavailable: ${tc.browser.error}`);
    return;
  }

  const srv = await startStaticServer(ROOT);
  try {
    const result = await withPage(`${srv.baseUrl}/__w13m6.html`, async (page) => {
      const renderOnce = async () => page.evaluate(async () => {
        const { Stage } = await import('/src/core/stage.js');
        const { RotoscopeMask, CompositorPipeline } = await import('/src/primitives/compositor-pipeline.js');

        const W = 320;
        const H = 180;
        const stage = new Stage({ width: W, height: H, seed: 2026, grainSize: 64, grainOpacity: 0.04, grainFps: 24 });
        stage._ensureGrainTiles();

        const bg = new Uint8ClampedArray(W * H * 4);
        const fg = new Uint8ClampedArray(W * H * 4);
        for (let i = 0; i < W * H; i += 1) {
          const idx = i * 4;
          bg[idx] = 12; bg[idx + 1] = 12; bg[idx + 2] = 16; bg[idx + 3] = 255;
          fg[idx] = 234; fg[idx + 1] = 179; fg[idx + 2] = 8; fg[idx + 3] = 255;
        }

        const mask = new RotoscopeMask({
          id: 'mask_card',
          featherPx: 4,
          featherPasses: 2,
          supersample: 2,
          keyframes: [
            {
              frame: 0,
              controlPoints: [
                { x: 80, y: 40 }, { x: 240, y: 40 }, { x: 240, y: 140 }, { x: 80, y: 140 },
              ],
            },
            {
              frame: 60,
              controlPoints: [
                { x: 100, y: 50 }, { x: 260, y: 50 }, { x: 260, y: 150 }, { x: 100, y: 150 },
              ],
            },
          ],
        });

        const pipe = new CompositorPipeline({
          width: W,
          height: H,
          layers: [
            { pixels: bg, blendMode: 'normal', opacity: 1 },
            { pixels: fg, blendMode: 'screen', opacity: 0.9, matteMode: 'alpha', matte: mask },
          ],
          colorGrade: { enabled: true, lift: [0.01, 0.01, 0.02], gamma: [1.0, 1.0, 1.0], gain: [1.02, 1.0, 0.98], saturation: 1.0 },
          halation: { enabled: true, threshold: 0.65, radius: 3, intensity: 0.25, passes: 2 },
          grain: { enabled: true, opacity: 0.04, grainSize: 64, grainFps: 24, seed: 2026 },
          seed: 2026,
        });

        const ctx = document.getElementById('fm-stage').getContext('2d');
        const img = pipe.renderToCanvasCtx(ctx, 30, { stage });
        const pxInside = Array.from(ctx.getImageData(180, 100, 1, 1).data);
        const pxOutside = Array.from(ctx.getImageData(10, 10, 1, 1).data);
        // Hash raw framebuffer bytes directly inside page for cross-seek determinism
        let h = 0x811c9dc5;
        for (let i = 0; i < img.data.length; i += 1) {
          h ^= img.data[i];
          h = Math.imul(h, 0x01000193);
        }
        return { fnv: (h >>> 0).toString(16), pxInside, pxOutside };
      });

      const a = await renderOnce();
      const pngA = await page.screenshot();
      const b = await renderOnce();
      const pngB = await page.screenshot();
      page.assertClean();
      return { a, b, pngHashA: sha256(pngA), pngHashB: sha256(pngB) };
    }, { toolchain: tc, disableGpu: true });

    assert.equal(result.a.fnv, result.b.fnv, 'Dual frame buffer hashes must be bit-identical');
    assert.equal(result.pngHashA, result.pngHashB, 'Dual Chrome PNG captures must be bit-identical');
    assert.ok(result.a.pxInside[0] > result.a.pxOutside[0] + 100, 'Masked warm accent foreground must be visible inside roto region');
  } finally {
    await srv.close();
  }
});

test('renderSceneToMp4 auto-discovers <stem>.compositor.json and applies _compositorState across frames', async (t) => {
  const tc = await resolveToolchain();
  if (!tc.browser.ok) {
    t.skip(`Chrome/Edge unavailable: ${tc.browser.error}`);
    return;
  }
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fm-w13m6-mp4-'));
  try {
    const repoIndexUrl = pathToFileURL(path.join(ROOT, 'src', 'index.js')).href;
    const scenePath = path.join(tmpDir, 'comp_scene.js');
    const compPath = path.join(tmpDir, 'comp_scene.compositor.json');
    const outMp4 = path.join(tmpDir, 'out.mp4');
    await fs.writeFile(scenePath, `
      import { Stage, TextNode } from ${JSON.stringify(repoIndexUrl)};
      export const id = 'comp_scene';
      export const width = 320;
      export const height = 180;
      export const fps = 10;
      export const durationInFrames = 6;
      export function setup() {
        const stage = new Stage({ width, height, fps, seed: 7, grainOpacity: 0 });
        const node = new TextNode({ id: 't1', text: 'Xin chào', fontSize: 28, color: '#F5F5F7', x: 160, y: 90, align: 'center' });
        stage.add(node);
        return { stage };
      }
      export function render(frame, ctx) {
        if (!ctx.stage._compositorState || ctx.stage._compositorState.frame !== frame) {
          throw new Error('Missing or stale _compositorState at frame ' + frame);
        }
        const expectedActive = frame <= 2 ? 1 : 0;
        if (ctx.stage._compositorState.activeLayers.length !== expectedActive) {
          throw new Error('Unexpected activeLayers count at frame ' + frame);
        }
      }
    `, 'utf8');
    const doc = createDefaultCompositorSidecar(1);
    doc.enabled = true;
    doc.layers = [{
      id: 'l_plate',
      name: 'Plate',
      kind: 'solid',
      enabled: true,
      startFrame: 0,
      endFrame: 2,
      opacity: 1,
      blendMode: 'normal',
      matteMode: 'none',
      color: '#060608',
      zIndex: 0,
    }];
    await fs.writeFile(compPath, JSON.stringify(doc), 'utf8');
    const res = await renderSceneToMp4(scenePath, { outPath: outMp4, crf: 24, preset: 'ultrafast' });
    const st = await fs.stat(outMp4);
    assert.ok(st.size > 500);
    // Dedup must NOT collapse frame 3 into frame 0 when compositor activeLayers changes between frame 2 and 3
    assert.ok(res.stats.capturedFrames >= 2, `Expected >= 2 captured frames across layer window boundary, got ${res.stats.capturedFrames}`);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('H1/M1: live CLI `fremion audit --full` and VisualAuditor support <stem>.compositor.json, compositorPath, and inline compositorSidecar', async (t) => {
  const tc = await resolveToolchain();
  if (!tc.browser.ok) {
    t.skip(`Chrome/Edge unavailable: ${tc.browser.error}`);
    return;
  }
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fm-w13m6-h1m1-'));
  try {
    const repoIndexUrl = pathToFileURL(path.join(ROOT, 'src', 'index.js')).href;
    const cliPath = path.join(ROOT, 'bin', 'fremion.js');
    const scenePath = path.join(tmpDir, 'audit_comp.js');
    const compPath = path.join(tmpDir, 'audit_comp.compositor.json');
    const customCompPath = path.join(tmpDir, 'custom.compositor.json');
    const reportPath = path.join(tmpDir, 'report.json');
    await fs.writeFile(scenePath, `
      import { Stage, TextNode } from ${JSON.stringify(repoIndexUrl)};
      export const id = 'audit_comp';
      export const width = 1920;
      export const height = 1080;
      export const fps = 60;
      export const durationInFrames = 60;
      export function setup({ timeline } = {}) {
        const stage = new Stage({ width, height, fps, seed: 7, grainOpacity: 0 });
        const node = new TextNode({ id: 't1', text: 'Xin chào', fontSize: 48, color: '#F5F5F7', x: 960, y: 540, align: 'center' });
        stage.add(node);
        if (timeline && typeof timeline.sfx === 'function') {
          timeline.sfx({ preset: 'impact', volume: 0.72 }, 0.1);
        }
        return { stage };
      }
      export function render(frame, ctx) {
        if (frame > 0 && (!ctx.stage._compositorState || !ctx.stage._compositorState.enabled)) {
          throw new Error('Missing _compositorState at frame ' + frame);
        }
      }
    `, 'utf8');
    const doc = createDefaultCompositorSidecar(1);
    doc.enabled = true;
    doc.layers = [{
      id: 'l_main',
      name: 'Main',
      kind: 'solid',
      enabled: true,
      startFrame: 0,
      endFrame: 60,
      opacity: 1,
      blendMode: 'normal',
      matteMode: 'none',
      color: '#060608',
      zIndex: 0,
    }];
    await fs.writeFile(compPath, JSON.stringify(doc), 'utf8');
    const customDoc = { ...doc, seq: 2 };
    await fs.writeFile(customCompPath, JSON.stringify(customDoc), 'utf8');

    // Live CLI `node bin/fremion.js audit <demo.js> --full` must NOT throw missing applyCompositor hook
    const cliFull = await execFileAsync(process.execPath, [cliPath, 'audit', scenePath, '--full', '--out', reportPath], {
      cwd: ROOT,
      timeout: 120_000,
    });
    assert.ok(cliFull.stdout.includes('PASSED') || cliFull.stdout.includes('Full QA audit'));
    const report = JSON.parse(await fs.readFile(reportPath, 'utf8'));
    assert.equal(report.sidecars.compositorApplied, true);
    assert.equal(report.visual.passed, true);

    // VisualAuditor with explicit compositorPath
    const vaPathRes = await runVisualAudit(scenePath, { compositorPath: customCompPath, sampleCount: 2 });
    assert.equal(vaPathRes.passed, true);

    // VisualAuditor with inline compositorSidecar on scene object
    const inlineScene = {
      id: 'inline_comp',
      width: 640,
      height: 360,
      fps: 30,
      durationInFrames: 10,
      moduleSource: `
        import { Stage, TextNode } from '/src/index.js';
        export const id = 'inline_comp';
        export const width = 640;
        export const height = 360;
        export const fps = 30;
        export const durationInFrames = 10;
        export function setup() {
          const stage = new Stage({ width, height, fps, seed: 1, grainOpacity: 0 });
          stage.add(new TextNode({ id: 't1', text: 'OK', fontSize: 32, color: '#F5F5F7', x: 320, y: 180, align: 'center' }));
          return { stage };
        }
        export function render(frame, ctx) {
          if (frame > 0 && (!ctx.stage._compositorState || ctx.stage._compositorState.activeLayers.length !== 1)) {
            throw new Error('Inline compositorSidecar not applied at frame ' + frame);
          }
        }
      `,
    };
    const vaInlineRes = await runVisualAudit(inlineScene, { compositorSidecar: doc, sampleCount: 2 });
    assert.equal(vaInlineRes.passed, true);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

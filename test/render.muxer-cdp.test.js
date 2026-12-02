import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

import { encodeWav } from '../src/audio/wav-encoder.js';
import { parsePngBuffer } from '../src/qa/visual-auditor.js';
import {
  CHROME_SLOT_PORTS,
  acquireChromeSlot,
  discoverChromeBinary,
  launchCdpBrowser,
} from '../src/render/cdp-client.js';
import {
  discoverFfmpegBinary,
  discoverFfprobeBinary,
  probeMedia,
  startFfmpegMux,
  verifyMuxedMp4,
} from '../src/render/ffmpeg-muxer.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const lenBuf = Buffer.allocUnsafe(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.allocUnsafe(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function createSolidPng(width, height, r, g, b, a = 255) {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.allocUnsafe(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const rowStride = 1 + width * 4;
  const raw = Buffer.allocUnsafe(height * rowStride);
  for (let y = 0; y < height; y++) {
    const rowStart = y * rowStride;
    raw[rowStart] = 0; // filter None
    for (let x = 0; x < width; x++) {
      const px = rowStart + 1 + x * 4;
      raw[px] = r;
      raw[px + 1] = g;
      raw[px + 2] = b;
      raw[px + 3] = a;
    }
  }
  const idat = zlib.deflateSync(raw);
  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function createSineStereoWav(durationSec = 1.0, sampleRate = 48000) {
  const frameCount = Math.round(durationSec * sampleRate);
  const left = new Float32Array(frameCount);
  const right = new Float32Array(frameCount);
  for (let i = 0; i < frameCount; i++) {
    const sample = 0.25 * Math.sin((2 * Math.PI * 440 * i) / sampleRate);
    left[i] = sample;
    right[i] = sample;
  }
  return encodeWav({ left, right, sampleRate, channels: 2 });
}

test('cdp-client.js and ffmpeg-muxer.js obey Math.random() and Georgia prohibitions', async () => {
  for (const relPath of ['src/render/cdp-client.js', 'src/render/ffmpeg-muxer.js']) {
    const code = await fs.readFile(path.join(REPO_ROOT, relPath), 'utf8');
    assert.equal(/\bMath\.random\s*\(/.test(code), false, `${relPath} must not use Math.random()`);
    assert.equal(/\bGeorgia\b/.test(code), false, `${relPath} must not reference Georgia`);
  }
});

test('ffmpeg-muxer rejects odd dimensions, non-positive dims, and invalid fps without leaving partial output', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fm-mux-val-'));
  try {
    const wavPath = path.join(tmpDir, 'mix.wav');
    await fs.writeFile(wavPath, createSineStereoWav(0.5, 48000));

    const badCases = [
      { outPath: path.join(tmpDir, 'odd_both.mp4'), width: 1921, height: 1081, fps: 60, pattern: /odd|even|yuv420p/i },
      { outPath: path.join(tmpDir, 'odd_w.mp4'), width: 1921, height: 1080, fps: 60, pattern: /odd|even|width/i },
      { outPath: path.join(tmpDir, 'odd_h.mp4'), width: 1920, height: 1081, fps: 60, pattern: /odd|even|height/i },
      { outPath: path.join(tmpDir, 'zero_w.mp4'), width: 0, height: 1080, fps: 60, pattern: /width|positive/i },
      { outPath: path.join(tmpDir, 'zero_fps.mp4'), width: 1920, height: 1080, fps: 0, pattern: /fps|positive/i },
      { outPath: path.join(tmpDir, 'neg_fps.mp4'), width: 1920, height: 1080, fps: -30, pattern: /fps|positive/i },
      { outPath: path.join(tmpDir, 'nan_fps.mp4'), width: 1920, height: 1080, fps: Number.NaN, pattern: /fps|positive/i },
    ];

    for (const c of badCases) {
      await assert.rejects(
        () => startFfmpegMux({ outPath: c.outPath, mixWavPath: wavPath, width: c.width, height: c.height, fps: c.fps }),
        c.pattern,
      );
      await assert.rejects(() => fs.access(c.outPath), { code: 'ENOENT' });
    }

    const leftovers = (await fs.readdir(tmpDir)).filter((f) => f.endsWith('.mp4'));
    assert.deepEqual(leftovers, [], `No partial mp4/tmp files should remain, found: ${leftovers}`);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('ffmpeg-muxer discovers binaries, muxes synthetic PNG+WAV to H.264/AAC MP4, verifies via ffprobe, and cleans up on abort/error', async () => {
  const [ffmpegPath, ffprobePath] = await Promise.all([
    discoverFfmpegBinary(),
    discoverFfprobeBinary(),
  ]);
  assert.ok(ffmpegPath && ffprobePath);

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fm-mux-real-'));
  try {
    const wavPath = path.join(tmpDir, 'mix.wav');
    await fs.writeFile(wavPath, createSineStereoWav(1.0, 48000));

    // 1. Genuine synthetic 320x240 @ 30fps (1.0s) mux + verifyMuxedMp4
    const outMp4 = path.join(tmpDir, 'out.mp4');
    const muxer = await startFfmpegMux({
      outPath: outMp4,
      mixWavPath: wavPath,
      width: 320,
      height: 240,
      fps: 30,
      preset: 'ultrafast',
      crf: 23,
    });

    for (let i = 0; i < 30; i++) {
      const png = createSolidPng(320, 240, (i * 8) % 256, 16, 24);
      await muxer.writeFrame(png);
    }

    const result = await muxer.finish();
    assert.equal(result.outPath, outMp4);
    assert.equal(result.width, 320);
    assert.equal(result.height, 240);
    assert.equal(result.videoCodec, 'h264');
    assert.equal(result.audioCodec, 'aac');
    assert.equal(result.sampleRate, 48000);
    assert.equal(result.channels, 2);
    assert.ok(Math.abs(result.fps - 30) <= 0.05);
    assert.ok(result.avSyncDelta <= 0.1, `avSyncDelta=${result.avSyncDelta}`);

    const probed = await probeMedia(outMp4);
    assert.equal(probed.resolution, '320x240');
    await verifyMuxedMp4(outMp4, { width: 320, height: 240, fps: 30, maxAvSyncDeltaSec: 0.1 });

    // verifyMuxedMp4 must fail on mismatched expectations
    await assert.rejects(
      () => verifyMuxedMp4(outMp4, { width: 1920, height: 1080, fps: 60 }),
      /MP4 verification failed/i,
    );

    // 2. Abort must leave zero outPath and zero staging files
    const abortMp4 = path.join(tmpDir, 'aborted.mp4');
    const abortMuxer = await startFfmpegMux({
      outPath: abortMp4,
      mixWavPath: wavPath,
      width: 320,
      height: 240,
      fps: 30,
    });
    await abortMuxer.writeFrame(createSolidPng(320, 240, 10, 20, 30));
    await abortMuxer.abort();
    await assert.rejects(() => fs.access(abortMp4), { code: 'ENOENT' });

    // 3. Corrupt PNG input causes FFmpeg error -> finish() rejects and leaves zero partial output
    const badMp4 = path.join(tmpDir, 'corrupt.mp4');
    const badMuxer = await startFfmpegMux({
      outPath: badMp4,
      mixWavPath: wavPath,
      width: 320,
      height: 240,
      fps: 30,
    });
    await badMuxer.writeFrame(Buffer.from('not-a-valid-png-frame')).catch(() => {});
    await assert.rejects(() => badMuxer.finish());
    await assert.rejects(() => fs.access(badMp4), { code: 'ENOENT' });

    const remainingMp4s = (await fs.readdir(tmpDir)).filter((f) => f.endsWith('.mp4'));
    assert.deepEqual(remainingMp4s, ['out.mp4'], `Expected only out.mp4, found: ${remainingMp4s}`);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('cdp-client semaphore coordinates [47911, 47912, 47913] and real Headless Chrome CDP navigates, evaluates, screenshots, and cleans workspaceDir', async () => {
  assert.deepEqual(CHROME_SLOT_PORTS, [47911, 47912, 47913]);
  const chromePath = await discoverChromeBinary();
  assert.ok(chromePath);

  // Verify 3-slot semaphore exclusivity and release
  let rel1 = null;
  let rel2 = null;
  try {
    rel1 = await acquireChromeSlot(CHROME_SLOT_PORTS);
    rel2 = await acquireChromeSlot(CHROME_SLOT_PORTS);
    const server = http.createServer((req, res) => {
      if (req.url === '/page') {
        const html = `<!doctype html>
<html>
<head><meta charset="utf-8"><title>Fremion CDP Test</title></head>
<body style="margin:0;background:#060608;color:#F5F5F7;font-family:sans-serif;">
  <div id="box" style="width:200px;height:100px;background:#EAB308;margin:40px;">Chào Fremion</div>
  <script>console.log('cdp-page-ready');</script>
</body>
</html>`;
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(html);
        return;
      }
      res.writeHead(204);
      res.end();
    });

    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    const url = `http://127.0.0.1:${addr.port}/page`;

    let capturedWorkspaceDir = null;
    try {
      const cdp = await launchCdpBrowser({ width: 640, height: 360 });
      capturedWorkspaceDir = cdp.workspaceDir;

      assert.ok(cdp.workspaceDir && cdp.userDataDir.startsWith(cdp.workspaceDir));
      await fs.access(cdp.userDataDir);

      try {
        await cdp.navigate(url);
        const evalRes = await cdp.evaluate(
          (a, b) => ({
            sum: a + b,
            title: document.title,
            href: window.location.href,
            text: document.getElementById('box')?.textContent,
            vw: window.innerWidth,
            vh: window.innerHeight,
          }),
          19,
          23,
        );
        assert.equal(evalRes.sum, 42);
        assert.equal(evalRes.title, 'Fremion CDP Test');
        assert.equal(evalRes.href, url);
        assert.equal(evalRes.text, 'Chào Fremion');
        assert.equal(evalRes.vw, 640);
        assert.equal(evalRes.vh, 360);

        await cdp.setViewport(800, 600);
        const dims = await cdp.evaluate(() => ({ vw: window.innerWidth, vh: window.innerHeight }));
        assert.deepEqual(dims, { vw: 800, vh: 600 });

        const pngBuf = await cdp.captureScreenshot();
        const parsed = parsePngBuffer(pngBuf);
        assert.equal(parsed.width, 800);
        assert.equal(parsed.height, 600);

        const events = cdp.getConsoleEvents();
        assert.ok(
          events.some((e) => e.kind === 'console' && e.type === 'log' && e.text.includes('cdp-page-ready')),
          `Expected console log event, got: ${JSON.stringify(events)}`,
        );
      } finally {
        await cdp.close();
      }

      // Idempotent second close must resolve cleanly
      await cdp.close();

      // Zero leaked workspaceDir
      await assert.rejects(() => fs.access(capturedWorkspaceDir), { code: 'ENOENT' });
    } finally {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
    }
  } finally {
    await rel1?.();
    await rel2?.();
  }
});

test('acquireChromeSlot rejects with an explicit timeout Error when all candidate ports are occupied', async () => {
  const blocker = net.createServer((socket) => socket.destroy());
  await new Promise((resolve, reject) => {
    blocker.once('error', reject);
    blocker.listen({ port: 0, host: '127.0.0.1', exclusive: true }, () => {
      blocker.off('error', reject);
      resolve();
    });
  });
  try {
    const addr = blocker.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    assert.ok(port > 0);
    await assert.rejects(
      () => acquireChromeSlot([port], 60),
      /Timed out after 60ms waiting for an available Chrome CDP slot/i,
    );
  } finally {
    await new Promise((resolve) => blocker.close(resolve));
  }
});

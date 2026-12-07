import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ArchivalMedia, applyBt709Grayscale, parseSvgDimensions } from '../src/primitives/archival-media.js';
import { RenderGate } from '../src/core/composition.js';
import { Stage } from '../src/core/stage.js';
import { Group } from '../src/core/node.js';
import { Camera } from '../src/core/camera.js';
import { PALETTE } from '../src/core/palette.js';
import { makePngBuffer, writeTempPng } from './e2e/lib/fixtures.mjs';
import { resolveToolchain } from './e2e/lib/toolchain.mjs';
import { withPage } from './e2e/lib/cdp-browser.mjs';
import { analyzePngBuffer, computeContrastRatio } from './e2e/lib/media-probe.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');

function createRecordingCtx() {
  const ops = [];
  const ctx = {
    fillStyle: '#000',
    strokeStyle: '#000',
    lineWidth: 1,
    globalAlpha: 1,
    save() { ops.push(['save']); },
    restore() { ops.push(['restore']); },
    beginPath() { ops.push(['beginPath']); },
    rect(x, y, w, h) { ops.push(['rect', x, y, w, h]); },
    clip() { ops.push(['clip']); },
    translate(x, y) { ops.push(['translate', x, y]); },
    scale(x, y) { ops.push(['scale', x, y]); },
    fillRect(x, y, w, h) { ops.push(['fillRect', x, y, w, h, this.fillStyle]); },
    strokeRect(x, y, w, h) { ops.push(['strokeRect', x, y, w, h, this.strokeStyle, this.lineWidth]); },
    createRadialGradient(x0, y0, r0, x1, y1, r1) {
      const stops = [];
      ops.push(['createRadialGradient', x0, y0, r0, x1, y1, r1, stops]);
      return { addColorStop(off, col) { stops.push([off, col]); } };
    },
  };
  return { ctx, ops };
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
      if (urlPath === '/__test_media.html') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html>
<html><head><meta charset="utf-8"><style>
html,body{margin:0;padding:0;background:#060608;overflow:hidden;}
#fm-stage{width:1920px;height:1080px;display:block;}
</style></head>
<body><canvas id="fm-stage" width="1920" height="1080"></canvas></body></html>`);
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

test('ArchivalMedia resolves PNG IHDR dimensions synchronously in Node (file & data URL) with zero static node:* imports', async () => {
  const srcCode = await fs.readFile(path.join(ROOT, 'src', 'primitives', 'archival-media.js'), 'utf8');
  assert.equal(/Math\.random\s*\(/.test(srcCode), false);
  assert.equal(/from\s+['"]node:/.test(srcCode), false);
  assert.equal(/Georgia/i.test(srcCode), false);

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fm-archival-'));
  try {
    const pngPath = await writeTempPng(tmpDir, {
      fileName: 'plate.png',
      width: 320,
      height: 180,
      bgRgba: [200, 120, 80, 255],
    });
    const mediaFile = new ArchivalMedia({ src: pngPath, grayscale: true, vignette: true });
    assert.deepEqual(mediaFile.getLocalBounds(), { x: -160, y: -90, width: 320, height: 180 });

    const pngBuf = makePngBuffer({ width: 128, height: 96, bgRgba: [215, 215, 225, 255] });
    const dataUrl = `data:image/png;base64,${pngBuf.toString('base64')}`;
    const mediaData = new ArchivalMedia({ src: dataUrl });
    assert.deepEqual(mediaData.getLocalBounds(), { x: -64, y: -48, width: 128, height: 96 });

    // Unreadable fallback -> 640x480
    const mediaFallback = new ArchivalMedia({ src: 'https://example.invalid/missing.jpg' });
    assert.deepEqual(mediaFallback.getLocalBounds(), { x: -320, y: -240, width: 640, height: 480 });
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('ArchivalMedia ITU-R BT.709 grayscale, deterministic Ken Burns, radial vignette, and RenderGate', async () => {
  // BT.709 check: [255, 0, 0, 255] -> Y = 0.2126 * 255 = 54
  const px = new Uint8ClampedArray([255, 0, 0, 255, 0, 255, 0, 255]);
  applyBt709Grayscale(px, 1);
  assert.equal(px[0], 54);
  assert.equal(px[1], 54);
  assert.equal(px[2], 54);
  assert.equal(px[3], 255);
  assert.equal(px[4], 182); // 0.7152 * 255 = 182.376

  const media = new ArchivalMedia({
    width: 400,
    height: 300,
    kenBurns: true,
    kenBurnsStart: 0,
    kenBurnsDuration: 4,
    zoomFrom: 1.0,
    zoomTo: 1.2,
    panFromX: 0,
    panToX: -40,
    vignette: true,
    vignetteStrength: 0.75,
  });

  const kb0 = media.getKenBurnsTransform(0);
  const kb2 = media.getKenBurnsTransform(2);
  const kb4 = media.getKenBurnsTransform(4);
  assert.equal(kb0.scale, 1.0);
  assert.ok(Math.abs(kb2.scale - 1.1) < 1e-9);
  assert.ok(Math.abs(kb2.tx - (-20)) < 1e-9);
  assert.equal(kb4.scale, 1.2);
  // Seek invariance
  assert.deepEqual(media.getKenBurnsTransform(2), kb2);

  const { ctx, ops } = createRecordingCtx();
  media.draw(ctx, 2);
  assert.ok(ops.some((op) => op[0] === 'scale' && Math.abs(op[1] - 1.1) < 1e-9));
  const gradOp = ops.find((op) => op[0] === 'createRadialGradient');
  assert.ok(gradOp, 'Expected radial vignette gradient');
  assert.ok(gradOp[7].some((stop) => stop[1].startsWith('rgba(6, 6, 8,')));

  const gate = new RenderGate();
  media.registerWithRenderGate(gate);
  await gate.waitForReady({ checkFonts: false, checkMedia: false });

  // Affine Group bounds
  const grp = new Group({ x: 50, y: 25, scale: 2 });
  grp.add(media);
  const wb = grp.children[0].getWorldBounds();
  assert.equal(wb.width, 800);
  assert.equal(wb.height, 600);
  const sb = grp.children[0].getScreenBounds(new Camera({ zoom: 0.5 }), 1920, 1080, 0);
  assert.equal(sb.width, 400);
});

test('ArchivalMedia loads data URL in real Headless Chrome with BT.709 grayscale, vignette, and >= 3.0 WCAG contrast', async (t) => {
  const tc = await resolveToolchain();
  if (!tc.browser.ok) {
    t.skip(`Chrome/Edge unavailable: ${tc.browser.error}`);
    return;
  }

  const pngBuf = makePngBuffer({
    width: 128,
    height: 128,
    bgRgba: [240, 100, 100, 255],
  });
  const dataUrl = `data:image/png;base64,${pngBuf.toString('base64')}`;

  const srv = await startStaticServer(ROOT);
  try {
    const shot = await withPage(`${srv.baseUrl}/__test_media.html`, async (page) => {
      const meta = await page.evaluate(async (srcUrl) => {
        const { Stage } = await import('/src/core/stage.js');
        const { RenderGate } = await import('/src/core/composition.js');
        const { ArchivalMedia } = await import('/src/primitives/archival-media.js');

        const stage = new Stage({ grainOpacity: 0, vignette: 0, radialGlow: 0 });
        const gate = new RenderGate();
        const media = new ArchivalMedia({
          src: srcUrl,
          width: 240,
          height: 240,
          grayscale: true,
          vignette: true,
          vignetteStrength: 0.75,
          renderGate: gate,
        });
        stage.add(media);
        await gate.waitForReady({ checkFonts: false });

        const ctx = document.getElementById('fm-stage').getContext('2d');
        stage.renderFrame(ctx, 0);

        const centerPx = ctx.getImageData(960, 540, 1, 1).data;
        const cornerPx = ctx.getImageData(846, 426, 1, 1).data;
        return {
          center: Array.from(centerPx),
          corner: Array.from(cornerPx),
        };
      }, dataUrl);

      page.assertClean();
      // Grayscale: R == G == B at center
      assert.ok(Math.abs(meta.center[0] - meta.center[1]) <= 2 && Math.abs(meta.center[1] - meta.center[2]) <= 2);
      // Vignette makes corner darker than center
      assert.ok(meta.center[0] > meta.corner[0] + 15, `Expected vignette darkening: center=${meta.center[0]}, corner=${meta.corner[0]}`);
      return page.screenshot();
    }, { toolchain: tc, disableGpu: true });

    const analysis = analyzePngBuffer(shot);
    const contrast = analysis.measureContrast({ x: 840, y: 420, width: 240, height: 240 });
    assert.ok(contrast.ratio >= 3.0, `Expected ArchivalMedia WCAG contrast >= 3.0, got ${contrast.ratio}`);
    assert.ok(computeContrastRatio(contrast.fgRgba, contrast.bgRgba) >= 3.0);
  } finally {
    await srv.close();
  }
});

test('ArchivalMedia falls back to bgElevated plate when Image is unready or broken without calling ctx.drawImage', () => {
  const cases = [
    { label: 'unready', image: { complete: false, naturalWidth: 0, naturalHeight: 0 } },
    { label: 'broken', image: { complete: true, naturalWidth: 0, naturalHeight: 0 } },
  ];

  for (const { label, image } of cases) {
    const media = new ArchivalMedia({ width: 320, height: 180, vignette: false });
    media._image = image;
    media._processedCanvas = null;

    const { ctx, ops } = createRecordingCtx();
    let drawImageCalled = 0;
    ctx.drawImage = () => { drawImageCalled++; };

    assert.doesNotThrow(() => media.draw(ctx, 0), `${label} image should not throw`);
    assert.equal(drawImageCalled, 0, `${label} image must not call ctx.drawImage`);
    assert.ok(
      ops.some((op) => op[0] === 'fillRect' && op[5] === PALETTE.bgElevated),
      `${label} image should render PALETTE.bgElevated fallback plate`,
    );
  }

  // Ready image with naturalWidth > 0 still calls ctx.drawImage
  const readyMedia = new ArchivalMedia({ width: 320, height: 180, vignette: false });
  readyMedia._image = { complete: true, naturalWidth: 320, naturalHeight: 180 };
  readyMedia._processedCanvas = null;
  const readyRec = createRecordingCtx();
  let readyDrawImageCalls = 0;
  readyRec.ctx.drawImage = () => { readyDrawImageCalls++; };
  readyMedia.draw(readyRec.ctx, 0);
  assert.equal(readyDrawImageCalls, 1, 'ready image with naturalWidth > 0 should call ctx.drawImage');
});

test('ArchivalMedia probes SVG dimensions, resolves /assets/archival/* in Node, and enforces opt-in strictOffline/strictAsset', async () => {
  // parseSvgDimensions unit coverage
  assert.deepEqual(parseSvgDimensions('<svg width="800px" height="450px"></svg>'), { width: 800, height: 450 });
  assert.deepEqual(parseSvgDimensions('<svg width="100%" height="100%" viewBox="0 0 1200 600"></svg>'), { width: 1200, height: 600 });
  assert.deepEqual(parseSvgDimensions('<svg width="300" viewBox="0 0 600 400"></svg>'), { width: 300, height: 200 });
  assert.equal(parseSvgDimensions('<div>not svg</div>'), null);

  // data:image/svg+xml UTF-8 & base64
  const svgUtf8 = 'data:image/svg+xml;utf8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 500 250"></svg>');
  const mediaSvgUtf8 = new ArchivalMedia({ src: svgUtf8 });
  assert.deepEqual(mediaSvgUtf8.getLocalBounds(), { x: -250, y: -125, width: 500, height: 250 });

  const svgB64 = 'data:image/svg+xml;base64,' + Buffer.from('<svg width="360" height="240"></svg>', 'utf8').toString('base64');
  const mediaSvgB64 = new ArchivalMedia({ src: svgB64 });
  assert.deepEqual(mediaSvgB64.getLocalBounds(), { x: -180, y: -120, width: 360, height: 240 });

  // Bundled offline archival fixtures via /assets/archival/...
  const scholar = new ArchivalMedia({ src: '/assets/archival/portrait-scholar-01.png', strictOffline: true, strictAsset: true });
  assert.deepEqual(scholar.getLocalBounds(), { x: -256, y: -320, width: 512, height: 640 });
  const gateOk = new RenderGate();
  scholar.registerWithRenderGate(gateOk);
  await gateOk.waitForReady({ checkFonts: false, checkMedia: false });

  const gridPlate = new ArchivalMedia({ src: '/assets/archival/archival-grid-plate.png', strictOffline: true, strictAsset: true });
  assert.deepEqual(gridPlate.getLocalBounds(), { x: -320, y: -240, width: 640, height: 480 });

  const svgPlate = new ArchivalMedia({ src: '/assets/archival/archival-plate.svg', strictOffline: true, strictAsset: true });
  assert.deepEqual(svgPlate.getLocalBounds(), { x: -320, y: -240, width: 640, height: 480 });

  // Opt-in strictOffline rejects remote URLs loudly
  assert.throws(
    () => new ArchivalMedia({ src: 'https://example.invalid/portrait.png', strictOffline: true }),
    /strictOffline forbids remote URLs/,
  );

  // Opt-in strictAsset cancels RenderGate & rejects whenReady on missing local asset
  const missingGate = new RenderGate();
  const missingMedia = new ArchivalMedia({
    src: '/assets/archival/missing-plate-404.png',
    strictAsset: true,
    renderGate: missingGate,
  });
  await assert.rejects(() => missingMedia.whenReady(), /missing local asset/);
  await assert.rejects(() => missingGate.waitForReady({ checkFonts: false, checkMedia: false }), /missing local asset/);

  // Relative ../../assets/archival/* resolution in Node with strictAsset & RenderGate
  const relGate = new RenderGate();
  const relPlate = new ArchivalMedia({
    src: '../../assets/archival/manuscript-diagram-plate-hd.png',
    strictOffline: true,
    strictAsset: true,
    renderGate: relGate,
  });
  await relGate.waitForReady({ checkFonts: false, checkMedia: false });
  await relPlate.whenReady();
  assert.equal(relPlate._ready, true);
  assert.equal(relPlate._loadError, null);
  assert.ok(relPlate.naturalWidth > 0 && relPlate.naturalHeight > 0);

  // Mixed ./../../assets/* resolves cleanly, while path traversal inside assets/ is rejected
  const mixedGate = new RenderGate();
  const mixedPlate = new ArchivalMedia({
    src: './../../assets/archival/manuscript-diagram-plate-hd.png',
    strictOffline: true,
    strictAsset: true,
    renderGate: mixedGate,
  });
  await mixedGate.waitForReady({ checkFonts: false, checkMedia: false });
  await mixedPlate.whenReady();
  assert.equal(mixedPlate._ready, true);

  for (const traversalSrc of [
    '../../assets/../package.json',
    '/assets/../package.json',
    'assets/../package.json',
    '../../package.json',
  ]) {
    const tGate = new RenderGate();
    const tMedia = new ArchivalMedia({
      src: traversalSrc,
      strictOffline: true,
      strictAsset: true,
      renderGate: tGate,
    });
    await assert.rejects(() => tMedia.whenReady(), /missing local asset/, `Expected traversal rejection for ${traversalSrc}`);
    await assert.rejects(() => tGate.waitForReady({ checkFonts: false, checkMedia: false }), /missing local asset/);
  }
});

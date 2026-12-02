import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { TextNode, normalizeNfc, segmentGraphemes, resolveFontFamily } from '../src/primitives/text-node.js';
import { Group } from '../src/core/node.js';
import { Stage } from '../src/core/stage.js';
import { Camera } from '../src/core/camera.js';
import { Timeline } from '../src/core/timeline.js';
import { PALETTE, TYPOGRAPHY } from '../src/core/palette.js';
import { resolveToolchain } from './e2e/lib/toolchain.mjs';
import { withPage } from './e2e/lib/cdp-browser.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');

function createRecordingCtx() {
  const ops = [];
  const ctx = {
    font: '',
    fillStyle: '#000',
    strokeStyle: '#000',
    lineWidth: 1,
    textAlign: 'left',
    textBaseline: 'alphabetic',
    globalAlpha: 1,
    save() { ops.push(['save']); },
    restore() { ops.push(['restore']); },
    beginPath() { ops.push(['beginPath']); },
    rect(x, y, w, h) { ops.push(['rect', x, y, w, h]); },
    clip() { ops.push(['clip']); },
    fillText(text, x, y) { ops.push(['fillText', text, x, y, this.font, this.fillStyle, this.globalAlpha]); },
    strokeText(text, x, y) { ops.push(['strokeText', text, x, y, this.strokeStyle, this.lineWidth]); },
  };
  return { ctx, ops };
}

test('TextNode normalizes Vietnamese NFD to NFC, supports vi-VN uppercase, and excludes Georgia', () => {
  const nfd = 'Tie\u0302\u0301ng Vie\u0323\u0302t: Đa\u0323o ha\u0300m & Giơ\u0301i ha\u0323n 0/0';
  const nfc = nfd.normalize('NFC');
  assert.notEqual(nfd, nfc);

  const tn = new TextNode({ text: nfd, fontFamily: 'sans' });
  assert.equal(tn.text, nfc);
  assert.equal(tn.fontFamily, TYPOGRAPHY.sans);
  assert.ok(!/georgia/i.test(tn.fontFamily));

  // Reject/strip Georgia if explicitly passed
  assert.ok(!/georgia/i.test(resolveFontFamily('Georgia')));
  assert.ok(!/georgia/i.test(resolveFontFamily('Georgia, "Inter", serif')));
  const stripped = new TextNode({ text: 'Test', fontFamily: 'Georgia' });
  assert.ok(!/georgia/i.test(stripped.fontFamily));
  assert.equal(stripped.fontFamily, TYPOGRAPHY.sans);

  assert.equal(resolveFontFamily('math'), TYPOGRAPHY.math);
  assert.equal(resolveFontFamily('mono'), TYPOGRAPHY.mono);

  // vi-VN uppercase preserves đ -> Đ and NFC
  const upper = new TextNode({ text: 'định lý tiếng việt', uppercase: true });
  const rec = createRecordingCtx();
  upper.draw(rec.ctx);
  const drawCall = rec.ops.find((op) => op[0] === 'fillText');
  assert.ok(drawCall);
  assert.equal(drawCall[1], 'ĐỊNH LÝ TIẾNG VIỆT'.normalize('NFC'));
});

test('TextNode supports alignment, verticalAlign, padding, tracking, and multiline maxWidth wrapping without breaking graphemes', () => {
  const tCenter = new TextNode({ text: 'Hello World', align: 'center', verticalAlign: 'middle', padding: 10 });
  const bc = tCenter.getLocalBounds();
  assert.ok(Math.abs(bc.x + bc.width * 0.5) < 1e-9);
  assert.ok(Math.abs(bc.y + bc.height * 0.5) < 1e-9);

  const tLeftTop = new TextNode({ text: 'Hello World', align: 'left', verticalAlign: 'top', padding: 10 });
  const blt = tLeftTop.getLocalBounds();
  assert.equal(blt.x, -10);
  assert.equal(blt.y, -10);

  const tRightBottom = new TextNode({ text: 'Hello World', align: 'right', verticalAlign: 'bottom', padding: 10 });
  const brb = tRightBottom.getLocalBounds();
  assert.ok(Math.abs(brb.x + brb.width - 10) < 1e-9);
  assert.ok(Math.abs(brb.y + brb.height - 10) < 1e-9);

  // Tracking increases width monotonically
  const t0 = new TextNode({ text: 'KINETIC PROOF', tracking: 0 });
  const t2 = new TextNode({ text: 'KINETIC PROOF', tracking: 0.25 });
  assert.ok(t2.getLocalBounds().width > t0.getLocalBounds().width);

  // Multiline wrapping preserves Vietnamese NFC graphemes
  const wrapped = new TextNode({
    text: 'Định lý giới hạn hàm số liên tục tại một điểm',
    fontSize: 32,
    maxWidth: 220,
  });
  const wb = wrapped.getLocalBounds();
  assert.ok(wb.width <= 220.001, `Wrapped width ${wb.width} exceeded maxWidth 220`);
  assert.ok(wb.height > 32 * 1.35 * 2, 'Expected at least 3 wrapped lines');
  const rec = createRecordingCtx();
  wrapped.draw(rec.ctx);
  const drawnLines = rec.ops.filter((op) => op[0] === 'fillText').map((op) => op[1]);
  assert.ok(drawnLines.length >= 3);
  for (const line of drawnLines) {
    assert.equal(line, line.normalize('NFC'));
  }

  // Grapheme segmentation test
  assert.equal(segmentGraphemes('Tiếng').length, 5);
  assert.equal(normalizeNfc('a\u0323'), 'ạ');
});

test('TextNode wordReveal and charReveal preserve exact getLocalBounds() stability and never emit NaN coordinates', () => {
  const tn = new TextNode({
    text: 'Tiếng Việt 0/0',
    fontSize: 40,
    align: 'center',
    charReveal: 0,
  });
  const fullBounds = new TextNode({ text: 'Tiếng Việt 0/0', fontSize: 40, align: 'center' }).getLocalBounds();
  assert.deepEqual(tn.getLocalBounds(), fullBounds);

  const r0 = createRecordingCtx();
  tn.draw(r0.ctx);
  assert.equal(r0.ops.filter((op) => op[0] === 'fillText').length, 0);

  tn.charReveal = 0.5;
  assert.deepEqual(tn.getLocalBounds(), fullBounds);
  const rHalf = createRecordingCtx();
  tn.draw(rHalf.ctx);
  const callHalf = rHalf.ops.find((op) => op[0] === 'fillText');
  assert.ok(callHalf);
  assert.equal(callHalf[1], 'Tiếng V');
  assert.ok(Number.isFinite(callHalf[2]) && Number.isFinite(callHalf[3]));

  // wordReveal
  const wn = new TextNode({ text: 'Một hai ba bốn', wordReveal: 0.5 });
  const rw = createRecordingCtx();
  wn.draw(rw.ctx);
  const callW = rw.ops.find((op) => op[0] === 'fillText');
  assert.ok(callW);
  assert.equal(callW[1], 'Một hai');
});

test('TextNode M2 Node affine transforms, stage IDs, and Timeline seek invariance', () => {
  const stage = new Stage({ grainOpacity: 0 });
  const group = new Group({ x: 50, y: 20, scale: 2 });
  const tn = new TextNode({ text: 'Đạo hàm', fontSize: 36, charReveal: 0 });
  group.add(tn);
  stage.add(group);

  assert.equal(tn.id, 'text_1');
  const lb = tn.getLocalBounds();
  const wb = tn.getWorldBounds();
  assert.ok(Math.abs(wb.width - lb.width * 2) < 1e-6);
  assert.ok(Math.abs(wb.height - lb.height * 2) < 1e-6);

  const cam = new Camera({ zoom: 1.5 });
  const sb = tn.getScreenBounds(cam, 1920, 1080, 0);
  assert.ok(Math.abs(sb.width - wb.width * 1.5) < 1e-6);

  const tl = new Timeline({ fps: 60 });
  tl.registerRoot(stage.root);
  tl.to(tn, { charReveal: 1, color: PALETTE.accentAmber }, { duration: 1, ease: 'linear' });
  tl.bake();

  tl.evaluateFrame(0);
  assert.equal(tn.charReveal, 0);
  tl.evaluateFrame(60);
  const s60A = { c: tn.charReveal, color: tn.color, b: tn.getLocalBounds() };
  tl.evaluateFrame(15);
  const s15A = { c: tn.charReveal, color: tn.color, b: tn.getLocalBounds() };
  tl.evaluateFrame(60);
  const s60B = { c: tn.charReveal, color: tn.color, b: tn.getLocalBounds() };
  tl.evaluateFrame(15);
  const s15B = { c: tn.charReveal, color: tn.color, b: tn.getLocalBounds() };

  assert.deepEqual(s60A, s60B);
  assert.deepEqual(s15A, s15B);
  assert.equal(s60A.color, PALETTE.accentAmber);
});

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.woff2': 'font/woff2',
};

async function startStaticServer(rootDir) {
  const server = http.createServer(async (req, res) => {
    try {
      const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
      if (reqUrl.pathname === '/__test_text.html') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html>
<html>
<head>
  <meta charset="utf-8">
  <link rel="icon" href="data:,">
  <link rel="stylesheet" href="/assets/fonts/fonts.css">
  <style>body { margin: 0; background: #060608; }</style>
</head>
<body>
  <canvas id="fm-stage" width="1920" height="1080"></canvas>
</body>
</html>`);
        return;
      }
      const rel = decodeURIComponent(reqUrl.pathname).replace(/^\/+/, '');
      const fullPath = path.resolve(rootDir, rel);
      if (!fullPath.startsWith(rootDir)) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }
      const data = await fs.readFile(fullPath);
      const ext = path.extname(fullPath).toLowerCase();
      res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
      res.end(data);
    } catch {
      res.writeHead(404);
      res.end('Not Found');
    }
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    close: async () => {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

test('TextNode renders Vietnamese NFC with bundled Be Vietnam Pro in real Headless Chrome', async (t) => {
  const tc = await resolveToolchain();
  if (!tc.browser.ok) {
    t.skip(`Chrome/Edge unavailable: ${tc.browser.error}`);
    return;
  }

  const srv = await startStaticServer(ROOT);
  try {
    await withPage(`${srv.baseUrl}/__test_text.html`, async (page) => {
      const result = await page.evaluate(async () => {
        const sampleText = 'Định lý giới hạn: Tiếng Việt 0/0';
        await document.fonts.load('48px "Be Vietnam Pro"', sampleText);
        await document.fonts.ready;
        const { Stage } = await import('/src/core/stage.js');
        const { TextNode } = await import('/src/primitives/text-node.js');
        const { PALETTE } = await import('/src/core/palette.js');

        const canvas = document.getElementById('fm-stage');
        const ctx = canvas.getContext('2d');
        const stage = new Stage({ grainOpacity: 0 });
        const tn = new TextNode({
          text: 'Định lý giới hạn: Tie\u0302\u0301ng Vie\u0323\u0302t 0/0',
          fontFamily: 'sans',
          fontSize: 48,
          color: PALETTE.inkPure,
        });
        stage.add(tn);
        stage.renderFrame(ctx, 0);

        const lb = tn.getLocalBounds();
        const img = ctx.getImageData(960 - 200, 540 - 60, 400, 120).data;
        let brightPixels = 0;
        for (let i = 0; i < img.length; i += 4) {
          if (img[i] > 180 && img[i + 1] > 180 && img[i + 2] > 180) brightPixels++;
        }
        return {
          text: tn.text,
          fontLoaded: document.fonts.check('48px "Be Vietnam Pro"', sampleText),
          width: lb.width,
          height: lb.height,
          brightPixels,
        };
      });

      page.assertClean();
      assert.equal(result.text, 'Định lý giới hạn: Tiếng Việt 0/0');
      assert.equal(result.fontLoaded, true);
      assert.ok(result.width > 300 && result.height > 40);
      assert.ok(result.brightPixels > 200, `Expected visible rendered text pixels, got ${result.brightPixels}`);
    }, { toolchain: tc, disableGpu: true });
  } finally {
    await srv.close();
  }
});

test('TextNode normalizes -0 bounds on empty text, ignores zero-width codepoints, and resets ctx.letterSpacing', () => {
  const empty = new TextNode({ text: '', padding: 0 });
  const eb = empty.getLocalBounds();
  assert.ok(Object.is(eb.x, 0) && Object.is(eb.y, 0));
  assert.deepEqual(eb, { x: 0, y: 0, width: 0, height: 0 });

  const zw = new TextNode({ text: '\u200B\u200C\u200D\uFEFF', fontSize: 40, tracking: 0.2 });
  assert.equal(zw.getLocalBounds().width, 0);

  const emoji = new TextNode({ text: '👨‍👩‍👧', fontSize: 40 });
  assert.ok(emoji.getLocalBounds().width > 0);

  // draw() unconditionally resets ctx.letterSpacing when trackingPx === 0
  const tnZero = new TextNode({ text: 'ABC', tracking: 0 });
  const { ctx } = createRecordingCtx();
  ctx.letterSpacing = '12px';
  tnZero.draw(ctx);
  assert.equal(ctx.letterSpacing, '0px');
});

test('TextNode tracking !== 0 aligns rendered pixels symmetrically inside getScreenBounds in real Headless Chrome', async (t) => {
  const tc = await resolveToolchain();
  if (!tc.browser.ok) {
    t.skip(`Chrome/Edge unavailable: ${tc.browser.error}`);
    return;
  }

  const srv = await startStaticServer(ROOT);
  try {
    await withPage(`${srv.baseUrl}/__test_text.html`, async (page) => {
      const res = await page.evaluate(async () => {
        await document.fonts.load('40px "Be Vietnam Pro"', 'KINETIC Tiếng Việt');
        await document.fonts.ready;

        const { Stage } = await import('/src/core/stage.js');
        const { TextNode } = await import('/src/primitives/text-node.js');
        const { PALETTE } = await import('/src/core/palette.js');

        const canvas = document.getElementById('fm-stage');
        const ctx = canvas.getContext('2d');

        const probe = (text, align) => {
          const stage = new Stage({ grainOpacity: 0 });
          const tn = new TextNode({
            text,
            fontFamily: 'sans',
            fontSize: 40,
            letterSpacing: 12,
            align,
            color: PALETTE.inkPure,
          });
          stage.add(tn);
          stage.renderFrame(ctx, 0);

          const sb = tn.getScreenBounds(stage.camera, 1920, 1080, 0);
          const scanLeft = Math.max(0, Math.floor(sb.x) - 30);
          const scanRight = Math.min(1920, Math.ceil(sb.x + sb.width) + 30);
          const scanTop = Math.max(0, Math.floor(sb.y) - 20);
          const scanBottom = Math.min(1080, Math.ceil(sb.y + sb.height) + 20);
          const w = scanRight - scanLeft;
          const h = scanBottom - scanTop;
          const img = ctx.getImageData(scanLeft, scanTop, w, h).data;

          let minX = Infinity;
          let maxX = -Infinity;
          for (let py = 0; py < h; py++) {
            for (let px = 0; px < w; px++) {
              const idx = (py * w + px) * 4;
              if (img[idx] > 80 || img[idx + 1] > 80 || img[idx + 2] > 80) {
                const gx = scanLeft + px;
                if (gx < minX) minX = gx;
                if (gx > maxX) maxX = gx;
              }
            }
          }
          const pixelSpan = maxX - minX + 1;
          const leftMargin = minX - sb.x;
          const rightMargin = (sb.x + sb.width) - (maxX + 1);
          return { sb, minX, maxX, pixelSpan, leftMargin, rightMargin };
        };

        return {
          kineticCenter: probe('KINETIC', 'center'),
          vnRight: probe('Tiếng Việt', 'right'),
        };
      });

      page.assertClean();
      for (const [label, item] of Object.entries(res)) {
        assert.ok(Number.isFinite(item.minX) && item.pixelSpan > 100, `Expected rendered pixels for ${label}`);
        assert.ok(
          Math.abs(item.leftMargin - item.rightMargin) <= 6,
          `${label}: expected symmetric horizontal margins inside getScreenBounds, left=${item.leftMargin}, right=${item.rightMargin}`
        );
        assert.ok(
          Math.abs(item.pixelSpan - item.sb.width) <= 8,
          `${label}: expected pixelSpan ${item.pixelSpan} ~ sb.width ${item.sb.width}`
        );
      }
    }, { toolchain: tc, disableGpu: true });
  } finally {
    await srv.close();
  }
});

test('TextNode constructor safely handles null and primitive options', () => {
  for (const opts of [null, undefined, 42, 'bad']) {
    const tn = new TextNode(opts);
    assert.equal(tn.text, '');
    assert.equal(tn.fontFamily, TYPOGRAPHY.sans);
    assert.equal(tn.fontSize, 36);
    const bounds = tn.getLocalBounds();
    assert.deepEqual(bounds, { x: 0, y: 0, width: 0, height: 0 });
  }
});

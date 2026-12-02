import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Axes, NumberPlane, RiemannGroup } from '../src/primitives/axes.js';
import { VectorPath } from '../src/primitives/vector-path.js';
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
    lineCap: 'butt',
    lineJoin: 'miter',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    shadowColor: 'rgba(0,0,0,0)',
    shadowBlur: 0,
    save() { ops.push(['save']); },
    restore() { ops.push(['restore']); },
    beginPath() { ops.push(['beginPath']); },
    moveTo(x, y) { ops.push(['moveTo', x, y]); },
    lineTo(x, y) { ops.push(['lineTo', x, y]); },
    bezierCurveTo(c1x, c1y, c2x, c2y, x, y) { ops.push(['bezierCurveTo', c1x, c1y, c2x, c2y, x, y]); },
    closePath() { ops.push(['closePath']); },
    fill(rule) { ops.push(['fill', rule]); },
    stroke() { ops.push(['stroke', this.strokeStyle, this.lineWidth]); },
    setLineDash() {},
    fillText(text, x, y) { ops.push(['fillText', text, x, y, this.font]); },
    rect(x, y, w, h) { ops.push(['rect', x, y, w, h]); },
    clip() { ops.push(['clip']); },
    translate(x, y) { ops.push(['translate', x, y]); },
    rotate(r) { ops.push(['rotate', r]); },
    scale(x, y) { ops.push(['scale', x, y]); },
    transform() {},
    fillRect() {},
    createRadialGradient() { return { addColorStop() {} }; },
    createPattern() { return null; },
  };
  return { ctx, ops };
}

test('Axes validates config ranges and performs exact linear and logarithmic c2p/p2c transforms', () => {
  assert.throws(() => new Axes({ width: 0 }), RangeError);
  assert.throws(() => new Axes({ xRange: [5, 5] }), RangeError);
  assert.throws(() => new Axes({ yRange: [3, -1] }), RangeError);
  assert.throws(() => new Axes({ xScale: 'log', xRange: [0, 100] }), RangeError);
  assert.throws(() => new Axes({ yScale: 'log', yRange: [-1, 10] }), RangeError);

  const ax = new Axes({ width: 1000, height: 600, xRange: [-5, 5, 1], yRange: [-3, 3, 1] });
  assert.deepEqual(ax.getLocalBounds(), { x: -500, y: -300, width: 1000, height: 600 });
  assert.deepEqual(ax.c2p(0, 0), { x: 0, y: 0 });
  assert.deepEqual(ax.c2p(-5, 3), { x: -500, y: -300 });
  assert.deepEqual(ax.c2p(5, -3), { x: 500, y: 300 });

  for (const [mx, my] of [[-4.2, 1.7], [0, 0], [3.14, -2.5]]) {
    const p = ax.c2p(mx, my);
    const back = ax.p2c(p.x, p.y);
    assert.ok(Math.abs(back.x - mx) < 1e-9);
    assert.ok(Math.abs(back.y - my) < 1e-9);
  }

  // Logarithmic scale round-trip & invalid probe safety
  const logAx = new Axes({
    width: 900,
    height: 400,
    xRange: [1, 1000],
    yRange: [1, 100],
    xScale: 'log',
    yScale: 'log',
  });
  const pMid = logAx.c2p(Math.sqrt(1000), 10);
  assert.ok(Math.abs(pMid.x) < 1e-9 && Math.abs(pMid.y) < 1e-9);
  const backLog = logAx.p2c(pMid.x, pMid.y);
  assert.ok(Math.abs(backLog.x - Math.sqrt(1000)) < 1e-9);
  assert.ok(Math.abs(backLog.y - 10) < 1e-9);
  assert.ok(Number.isNaN(logAx.c2p(-5, 10).x));

  // c2pWorld & c2pScreen under rotated/scaled Group + Camera
  const group = new Group({ x: 100, y: 50, scale: 2, rotation: Math.PI / 2 });
  group.add(ax);
  const wp = ax.c2pWorld(5, 0); // local (500, 0) -> scaled (1000, 0) -> rotated 90deg (0, 1000) + (100, 50)
  assert.ok(Math.abs(wp.x - 100) < 1e-6);
  assert.ok(Math.abs(wp.y - 1050) < 1e-6);

  const cam = new Camera({ zoom: 2 });
  const sp = ax.c2pScreen(5, 0, cam, 1920, 1080, 0);
  assert.ok(Math.abs(sp.x - (960 + 200)) < 1e-6);
  assert.ok(Math.abs(sp.y - (540 + 2100)) < 1e-6);
});

test('Axes.plot lifts pen cleanly across asymptotes (1/x, tan), domain gaps (sqrt), and clips cleanly to yRange', () => {
  const ax = new Axes({ width: 1000, height: 600, xRange: [-5, 5, 1], yRange: [-3, 3, 1] });

  const recip = ax.plot((x) => 1 / x, { samples: 240 });
  assert.ok(recip instanceof VectorPath);
  assert.ok(recip.subpathBreaks.length >= 2, `Expected >= 2 subpaths for 1/x, got ${recip.subpathBreaks.length}`);

  // No segment may cross the asymptote jump or exceed plot bounds
  const rb = recip.getLocalBounds();
  assert.ok(rb.y >= -300 - 1e-6 && rb.y + rb.height <= 300 + 1e-6);
  for (let i = 1; i < recip.segments.length; i++) {
    if (recip.subpathBreaks.includes(i)) continue;
    const prevEnd = recip.segments[i - 1][3];
    const currStart = recip.segments[i][0];
    assert.ok(Math.hypot(currStart.x - prevEnd.x, currStart.y - prevEnd.y) < 1e-5);
  }

  // tan(x) multiple asymptote breaks
  const tanCurve = ax.plot((x) => Math.tan(x), { samples: 240 });
  assert.ok(tanCurve.subpathBreaks.length >= 3);

  // sqrt(x) ignores NaN negative domain cleanly
  const sqrtCurve = ax.plot((x) => Math.sqrt(x), { samples: 200 });
  assert.equal(sqrtCurve.subpathBreaks.length, 1);
  for (const seg of sqrtCurve.segments) {
    for (const p of seg) {
      assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y));
    }
  }

  // Smooth parabola stays 1 continuous subpath
  const quad = ax.plot((x) => 0.1 * x * x, { samples: 120 });
  assert.equal(quad.subpathBreaks.length, 1);
});

test('Axes calculus helpers: areaUnderCurve, tangentLine, and riemannRects', () => {
  const ax = new Axes({ width: 800, height: 400, xRange: [0, 4, 1], yRange: [-4, 16, 4] });

  const area = ax.areaUnderCurve((x) => x * x, 0, 4, { samples: 80 });
  assert.ok(area instanceof VectorPath);
  assert.equal(area.closed, true);
  assert.ok(area.fill != null);

  // tangentLine supports both numeric dx and options object
  const tanNum = ax.tangentLine((x) => x * x, 2, 1e-4);
  assert.ok(Math.abs(tanNum.meta.slope - 4) < 1e-6);
  const tanOpts = ax.tangentLine((x) => x * x, 2, { pixelLength: 200, stroke: PALETTE.accentAmber });
  assert.ok(Math.abs(tanOpts.meta.slope - 4) < 1e-6);
  const tanSeg = tanOpts.segments[0];
  const tanLen = Math.hypot(tanSeg[3].x - tanSeg[0].x, tanSeg[3].y - tanSeg[0].y);
  assert.ok(Math.abs(tanLen - 200) < 1e-6);
  const ptAt2 = ax.c2p(2, 4);
  const midX = (tanSeg[0].x + tanSeg[3].x) * 0.5;
  const midY = (tanSeg[0].y + tanSeg[3].y) * 0.5;
  assert.ok(Math.hypot(midX - ptAt2.x, midY - ptAt2.y) < 1e-6);

  // riemannRects left, right, midpoint, and negative function
  assert.throws(() => ax.riemannRects((x) => x, 0, 4, 0), RangeError);

  const rLeft = ax.riemannRects((x) => x, 0, 4, 4, { align: 'left' });
  const rRight = ax.riemannRects((x) => x, 0, 4, 4, { align: 'right' });
  const rMid = ax.riemannRects((x) => x, 0, 4, 4, { align: 'midpoint' });
  assert.ok(rLeft instanceof RiemannGroup);
  assert.equal(rLeft.children.length, 4);
  assert.ok(Math.abs(rLeft.totalArea - 6) < 1e-9);
  assert.ok(Math.abs(rRight.totalArea - 10) < 1e-9);
  assert.ok(Math.abs(rMid.totalArea - 8) < 1e-9);
  assert.ok(rLeft.getLocalBounds().width > 0 && rLeft.getLocalBounds().height > 0);

  const rNeg = ax.riemannRects(() => -2, 0, 4, 4);
  assert.ok(Math.abs(rNeg.totalArea - (-8)) < 1e-9);
  for (const child of rNeg.children) {
    const b = child.getLocalBounds();
    assert.ok(b.width > 0 && b.height > 0);
  }
});

test('NumberPlane defaults, NFC labels, zero Georgia, stage IDs, and Timeline seek invariance', () => {
  const stage = new Stage({ grainOpacity: 0 });
  const np = new NumberPlane({
    xRange: [-4, 4, 1],
    yRange: [-3, 3, 1],
    xLabel: 'Tru\u0323c hoa\u0300nh (x)',
    yLabel: 'Tru\u0323c tung (y)',
    fontFamily: 'Georgia, "JetBrains Mono"',
  });
  stage.add(np);

  assert.equal(np.id, 'number_plane_1');
  assert.equal(np.showGrid, true);
  assert.equal(np.xLabel, 'Trục hoành (x)');
  assert.equal(np.yLabel, 'Trục tung (y)');
  assert.ok(!/georgia/i.test(np.fontFamily));
  assert.ok(!/georgia/i.test(np.labelFontFamily));
  assert.equal(np.labelFontFamily, TYPOGRAPHY.sans);

  const curve = np.plot((x) => Math.sin(x), { drawProgress: 0 });
  const { ctx, ops } = createRecordingCtx();
  stage.renderFrame(ctx, 0);
  const labelDraws = ops.filter((op) => op[0] === 'fillText').map((op) => op[1]);
  assert.ok(labelDraws.includes('Trục hoành (x)'));
  assert.ok(labelDraws.includes('Trục tung (y)'));

  const tl = new Timeline({ fps: 60 });
  tl.registerRoot(stage.root);
  tl.to(curve, { drawProgress: 1 }, { duration: 1, ease: 'power3.inOut' });
  tl.bake();

  tl.evaluateFrame(0);
  assert.equal(curve.drawProgress, 0);
  tl.evaluateFrame(60);
  const b60A = curve.getLocalBounds();
  tl.evaluateFrame(15);
  const b15A = curve.getLocalBounds();
  tl.evaluateFrame(60);
  const b60B = curve.getLocalBounds();
  tl.evaluateFrame(15);
  const b15B = curve.getLocalBounds();

  assert.deepEqual(b60A, b60B);
  assert.deepEqual(b15A, b15B);
});

test('Axes log-scale tangentLine, areaUnderCurve, riemannRects, and plot asymptoteThreshold handle domain boundaries cleanly', () => {
  const logAx = new Axes({
    width: 600,
    height: 400,
    xScale: 'log',
    yScale: 'log',
    xRange: [1, 100],
    yRange: [1, 100],
  });

  // 1. Steep negative slope on yScale: 'log' (never collapses NaN -> 0)
  const c1 = logAx.c2p(10, 1);
  const tanSteep = logAx.tangentLine((x) => 1 - 200 * (x - 10), 10, { pixelLength: 120 });
  const segSteep = tanSteep.segments[0];
  const midSteepY = (segSteep[0].y + segSteep[3].y) * 0.5;
  const midSteepX = (segSteep[0].x + segSteep[3].x) * 0.5;
  assert.ok(Math.hypot(midSteepX - c1.x, midSteepY - c1.y) < 1e-6);
  const lenSteep = Math.hypot(segSteep[3].x - segSteep[0].x, segSteep[3].y - segSteep[0].y);
  assert.ok(Math.abs(lenSteep - 120) < 1e-6);

  // 2. xSpan crossing <= 0 on xScale: 'log'
  const c2 = logAx.c2p(1.5, 4);
  const tanSpan = logAx.tangentLine((x) => 2 * x + 1, 1.5, { xSpan: 4 });
  const segSpan = tanSpan.segments[0];
  assert.ok(Math.hypot((segSpan[0].x + segSpan[3].x) * 0.5 - c2.x, (segSpan[0].y + segSpan[3].y) * 0.5 - c2.y) < 1e-6);

  // 3. y = x^2 on log-log axes has exact pixel slope -2 * (height / width)
  const tanPow = logAx.tangentLine((x) => x * x, 10, { pixelLength: 100 });
  const segPow = tanPow.segments[0];
  const pixelSlope = (segPow[3].y - segPow[0].y) / (segPow[3].x - segPow[0].x);
  const expectedPixelSlope = -2 * (400 / 600);
  assert.ok(Math.abs(pixelSlope - expectedPixelSlope) < 1e-6);

  // 4. areaUnderCurve and riemannRects validate finite & log-domain bounds
  assert.throws(() => logAx.areaUnderCurve((x) => x, -1, 10), RangeError);
  assert.throws(() => logAx.areaUnderCurve((x) => x, 10, -1), RangeError);
  assert.throws(() => logAx.areaUnderCurve((x) => x, 5, 5), RangeError);
  assert.throws(() => logAx.areaUnderCurve((x) => x, 1, Infinity), RangeError);
  assert.throws(() => logAx.areaUnderCurve((x) => x, 1, 10, { baseline: 0 }), RangeError);

  assert.throws(() => logAx.riemannRects((x) => x, 10, -1, 4), RangeError);
  assert.throws(() => logAx.riemannRects((x) => x, 5, 5, 4), RangeError);
  assert.throws(() => logAx.riemannRects((x) => x, 1, NaN, 4), RangeError);
  assert.throws(() => logAx.riemannRects((x) => x, 1, 10, 4, { baseline: -2 }), RangeError);

  // 5. plot() on yScale: 'log' honors opts.asymptoteThreshold
  const yLogAx = new Axes({
    width: 600,
    height: 400,
    xScale: 'linear',
    yScale: 'log',
    xRange: [0, 4],
    yRange: [1, 1000],
  });
  const stepJumpFn = (x) => (x < 2 ? 2 : 20); // |ln(20) - ln(2)| = ln(10) ~ 2.302
  const brokenPlot = yLogAx.plot(stepJumpFn, { samples: 40, asymptoteThreshold: 0.5 });
  assert.ok(brokenPlot.subpathBreaks.length >= 2, `Expected >= 2 branches with tight threshold, got ${brokenPlot.subpathBreaks.length}`);
  const continuousPlot = yLogAx.plot(stepJumpFn, { samples: 40, asymptoteThreshold: Infinity });
  assert.equal(continuousPlot.subpathBreaks.length, 1);
});

const AXES_MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.woff2': 'font/woff2',
};

async function startAxesStaticServer(rootDir) {
  const server = http.createServer(async (req, res) => {
    try {
      const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
      if (reqUrl.pathname === '/__test_axes.html') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html>
<html>
<head>
  <meta charset="utf-8">
  <link rel="icon" href="data:,">
  <link rel="stylesheet" href="/assets/fonts/fonts.css">
  <style>body { margin: 0; background: #060608; overflow: hidden; }</style>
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
      res.writeHead(200, { 'Content-Type': AXES_MIME[ext] || 'application/octet-stream' });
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

test('Axes and NumberPlane render linear & log-log plots with NFC Vietnamese labels in real Headless Chrome', async (t) => {
  const tc = await resolveToolchain();
  if (!tc.browser.ok) {
    t.skip(`Chrome/Edge unavailable: ${tc.browser.error}`);
    return;
  }

  const srv = await startAxesStaticServer(ROOT);
  try {
    await withPage(`${srv.baseUrl}/__test_axes.html`, async (page) => {
      const res = await page.evaluate(async () => {
        await document.fonts.load('22px "Be Vietnam Pro"', 'Trục hoành (x) Tăng trưởng hàm mũ');
        await document.fonts.load('18px "JetBrains Mono"', '0123456789');
        await document.fonts.ready;

        const { Stage } = await import('/src/core/stage.js');
        const { NumberPlane, Axes } = await import('/src/primitives/axes.js');
        const { PALETTE } = await import('/src/core/palette.js');

        const canvas = document.getElementById('fm-stage');
        const ctx = canvas.getContext('2d');
        const stage = new Stage({ grainOpacity: 0 });

        const np = new NumberPlane({
          x: -430,
          y: 0,
          width: 720,
          height: 480,
          xRange: [-3, 3, 1],
          yRange: [-2, 4, 1],
          xLabel: 'Tru\u0323c hoa\u0300nh (x)',
          yLabel: 'Tru\u0323c tung (y)',
        });
        np.areaUnderCurve((x) => 0.4 * x * x, -2, 2, { fill: PALETTE.accentSlateGlow });
        np.plot((x) => 0.4 * x * x, { stroke: PALETTE.accentSlate, strokeWidth: 3 });
        np.tangentLine((x) => 0.4 * x * x, 1.5, { pixelLength: 180, stroke: PALETTE.accentAmber });

        const logAx = new Axes({
          x: 430,
          y: 0,
          width: 680,
          height: 480,
          xScale: 'log',
          yScale: 'log',
          xRange: [1, 100],
          yRange: [1, 100],
          showGrid: true,
          xLabel: 'Tỉ lệ log (x)',
          yLabel: 'Biên độ log (y)',
        });
        logAx.plot((x) => x * 1.2, { stroke: PALETTE.accentTeal, strokeWidth: 3 });
        logAx.tangentLine((x) => x * 1.2, 10, { pixelLength: 150, stroke: PALETTE.accentAmber });

        stage.add(np, logAx);
        stage.renderFrame(ctx, 0);

        const countNonBg = (rx, ry, rw, rh) => {
          const d = ctx.getImageData(rx, ry, rw, rh).data;
          let count = 0;
          for (let i = 0; i < d.length; i += 4) {
            if (d[i] > 18 || d[i + 1] > 18 || d[i + 2] > 24) count++;
          }
          return count;
        };

        return {
          npXLabel: np.xLabel,
          npYLabel: np.yLabel,
          leftPixels: countNonBg(120, 220, 820, 640),
          rightPixels: countNonBg(1000, 220, 820, 640),
          titleLeftPixels: countNonBg(960 - 430 - 150, 540 - 240 - 60, 300, 50),
          titleRightPixels: countNonBg(960 + 430 - 340 - 150, 540 - 240 - 60, 300, 50),
          xLabelRightPixels: countNonBg(960 + 430 + 340 + 10, 540 + 240 - 25, 170, 50),
        };
      });

      const shot = await page.screenshot();
      page.assertClean();

      assert.ok(shot.length > 3000);
      assert.equal(res.npXLabel, 'Trục hoành (x)');
      assert.equal(res.npYLabel, 'Trục tung (y)');
      assert.ok(res.leftPixels > 2000, `Expected linear NumberPlane pixels, got ${res.leftPixels}`);
      assert.ok(res.rightPixels > 1500, `Expected log-log Axes pixels, got ${res.rightPixels}`);
      assert.ok(res.titleLeftPixels > 50, `Expected NFC title pixels on NumberPlane, got ${res.titleLeftPixels}`);
      assert.ok(res.titleRightPixels > 50, `Expected NFC yLabel pixels on log-log Axes, got ${res.titleRightPixels}`);
      assert.ok(res.xLabelRightPixels > 50, `Expected NFC xLabel pixels on log-log Axes, got ${res.xLabelRightPixels}`);
    }, { toolchain: tc, disableGpu: true });
  } finally {
    await srv.close();
  }
});

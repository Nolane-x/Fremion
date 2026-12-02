import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { requireToolchain } from '../lib/toolchain.mjs';

function srcUrl(repoRoot, relPath) {
  return pathToFileURL(path.join(repoRoot, relPath)).href;
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
};

const HARNESS_HTML = `<!doctype html>
<html lang="vi">
<head>
  <meta charset="utf-8">
  <title>Fremion Stage Test Harness</title>
  <link rel="stylesheet" href="/assets/fonts/fonts.css">
  <link rel="stylesheet" href="/assets/katex/katex.min.css">
  <style>
    html, body { margin: 0; padding: 0; background: #060608; overflow: hidden; }
    #fm-stage-wrap { position: relative; width: 1920px; height: 1080px; }
    #fm-stage { position: absolute; left: 0; top: 0; width: 1920px; height: 1080px; display: block; }
    #fm-math-layer { position: absolute; left: 0; top: 0; width: 1920px; height: 1080px; pointer-events: none; overflow: hidden; }
  </style>
</head>
<body>
  <div id="fm-stage-wrap">
    <canvas id="fm-stage" width="1920" height="1080"></canvas>
    <div id="fm-math-layer"></div>
  </div>
</body>
</html>`;

async function startStaticServer(repoRoot) {
  const rootResolved = path.resolve(repoRoot);
  const server = http.createServer(async (req, res) => {
    try {
      const urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
      if (urlPath === '/' || urlPath === '/index.html') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(HARNESS_HTML);
        return;
      }
      if (urlPath === '/favicon.ico') {
        res.writeHead(204);
        res.end();
        return;
      }
      const rel = urlPath.replace(/^\/+/, '');
      const full = path.resolve(rootResolved, rel);
      if (!full.startsWith(rootResolved + path.sep)) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }
      const data = await fs.readFile(full);
      const ext = path.extname(full).toLowerCase();
      res.writeHead(200, { 'content-type': MIME_TYPES[ext] ?? 'application/octet-stream' });
      res.end(data);
    } catch {
      res.writeHead(404);
      res.end('Not found');
    }
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address();
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

export const tests = [
  {
    id: 't1-f2-01',
    tier: 1,
    feature: 'F2',
    name: 'Dual-layer #fm-stage Canvas2D and #fm-math-layer KaTeX DOM composite cleanly in Chrome',
    timeoutMs: 90_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);
      const srv = await startStaticServer(ctx.repoRoot);
      try {
        const shot = await ctx.browser.withPage(srv.baseUrl, async (page) => {
          await page.waitForSelector('#fm-stage');
          await page.waitForSelector('#fm-math-layer');

          await page.evaluate(async () => {
            const { Stage } = await import('/src/core/stage.js');
            const { PALETTE } = await import('/src/core/palette.js');
            const { TextNode } = await import('/src/primitives/text-node.js');
            const { MathExpr } = await import('/src/primitives/math-expr.js');

            await document.fonts.ready;
            const canvas = document.getElementById('fm-stage');
            const c2d = canvas.getContext('2d');
            const stage = new Stage({ width: 1920, height: 1080, seed: 101 });

            const title = new TextNode({
              id: 'f2_heading',
              text: 'Đạo hàm & Tích phân',
              x: 0,
              y: -150,
              fontSize: 48,
              color: PALETTE.inkPure,
            });
            const expr = new MathExpr({
              id: 'f2_eq',
              latex: '\\int_0^1 x^2\\,dx = \\frac{1}{3}',
              x: 0,
              y: 60,
              fontSize: 48,
              color: PALETTE.inkPure,
            });
            stage.add(title, expr);
            await document.fonts.ready;
            stage.renderFrame(c2d, 0);

            if (document.fonts) {
              for (let iter = 0; iter < 5; iter++) {
                const loadingFaces = [];
                for (const face of document.fonts) {
                  if (face && face.status === 'loading') {
                    loadingFaces.push(Promise.resolve(face.loaded).catch(() => {}));
                  }
                }
                if (document.fonts.status !== 'loading' && loadingFaces.length === 0) break;
                if (loadingFaces.length > 0) await Promise.all(loadingFaces);
                await document.fonts.ready;
              }
            }
            stage.renderFrame(c2d, 0);
            await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
          });

          ctx.assert.assertZeroConsoleErrors(page);
          return page.screenshot();
        });

        const analysis = ctx.mediaProbe.analyzePngBuffer(shot);
        assert.equal(analysis.width, 1920);
        assert.equal(analysis.height, 1080);

        const corner = analysis.getPixel(12, 12);
        assert.ok(corner[0] < 20 && corner[1] < 20 && corner[2] < 20, `Expected obsidian corner, got ${corner}`);

        const headingContrast = analysis.measureContrast({ x: 640, y: 340, width: 640, height: 100 });
        ctx.assert.assertWcagContrast(headingContrast, 4.5, 'Canvas2D heading');

        const mathContrast = analysis.measureContrast({ x: 680, y: 540, width: 560, height: 120 });
        ctx.assert.assertWcagContrast(mathContrast, 4.5, 'DOM MathExpr');
      } finally {
        await srv.close();
      }
    },
  },

  {
    id: 't1-f2-02',
    tier: 1,
    feature: 'F2',
    name: 'Camera logarithmic parallax zoom and worldToScreen/screenToWorld round-trip accurately',
    timeoutMs: 30_000,
    async run(ctx) {
      const { Camera } = await import(srcUrl(ctx.repoRoot, 'src/core/camera.js'));

      const cam = new Camera({ x: 120, y: -60, zoom: 2.0, rotation: 0.25 });
      const matHalf = cam.getTransformMatrix(1920, 1080, 0, 0.5);
      const scaleHalf = Math.hypot(matHalf[0], matHalf[1]);
      // True log-zoom: 2.0 ^ 0.5 === Math.SQRT2 (NOT linear 1.5)
      assert.ok(Math.abs(scaleHalf - Math.SQRT2) < 1e-9, `Expected log-zoom SQRT2, got ${scaleHalf}`);

      const matHud = cam.getTransformMatrix(1920, 1080, 0, 0);
      assert.deepEqual(matHud, [1, 0, 0, 1, 960, 540], 'parallax=0 must lock to center screen matrix');

      const screenPt = cam.worldToScreen(245, -135, 1920, 1080, 0, 1);
      const worldBack = cam.screenToWorld(screenPt.x, screenPt.y, 1920, 1080, 0, 1);
      assert.ok(Math.abs(worldBack.x - 245) < 1e-6);
      assert.ok(Math.abs(worldBack.y - -135) < 1e-6);
    },
  },

  {
    id: 't1-f2-03',
    tier: 1,
    feature: 'F2',
    name: 'Camera.focusOn frames off-origin target cleanly in rendered viewport without edge bleed',
    timeoutMs: 90_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);
      const srv = await startStaticServer(ctx.repoRoot);
      try {
        const shot = await ctx.browser.withPage(srv.baseUrl, async (page) => {
          await page.waitForSelector('#fm-stage');
          await page.evaluate(async () => {
            const { Stage } = await import('/src/core/stage.js');
            const { PALETTE } = await import('/src/core/palette.js');
            const { TextNode } = await import('/src/primitives/text-node.js');

            await document.fonts.ready;
            const stage = new Stage({ width: 1920, height: 1080, seed: 202 });
            const offOrigin = new TextNode({
              id: 'off_origin_node',
              text: 'Tâm điểm góc máy',
              x: 450,
              y: -250,
              fontSize: 44,
              color: PALETTE.inkPure,
            });
            stage.add(offOrigin);
            stage.camera.focusOn(offOrigin, { padding: 240, maxZoom: 2.0 });
            stage.renderFrame(document.getElementById('fm-stage').getContext('2d'), 0);
          });

          ctx.assert.assertZeroConsoleErrors(page);
          return page.screenshot();
        });

        const analysis = ctx.mediaProbe.analyzePngBuffer(shot);
        ctx.assert.assertNoEdgeBleed(analysis, 4);
        const centerContrast = analysis.measureContrast({ x: 640, y: 420, width: 640, height: 240 });
        ctx.assert.assertWcagContrast(centerContrast, 4.5, 'focusOn centered target');
      } finally {
        await srv.close();
      }
    },
  },

  {
    id: 't1-f2-04',
    tier: 1,
    feature: 'F2',
    name: 'Camera shake and breathing drift are deterministic and invariant across zoom levels',
    timeoutMs: 30_000,
    async run(ctx) {
      const { Camera } = await import(srcUrl(ctx.repoRoot, 'src/core/camera.js'));

      const cam1x = new Camera({ zoom: 1, shakeTrauma: 0.6, driftAmp: 10, seed: 42 });
      const cam4x = new Camera({ zoom: 4, shakeTrauma: 0.6, driftAmp: 10, seed: 42 });

      const s1a = cam1x.worldToScreen(0, 0, 1920, 1080, 0.75, 1);
      const s1b = cam1x.worldToScreen(0, 0, 1920, 1080, 0.75, 1);
      const s4 = cam4x.worldToScreen(0, 0, 1920, 1080, 0.75, 1);

      assert.deepEqual(s1a, s1b, 'Camera shake/drift must be strictly deterministic');
      assert.ok(Math.abs(s1a.x - s4.x) < 1e-9 && Math.abs(s1a.y - s4.y) < 1e-9,
        `Screen-space shake/drift must be zoom-invariant: 1x=${JSON.stringify(s1a)} vs 4x=${JSON.stringify(s4)}`);
      assert.ok(Math.hypot(s1a.x - 960, s1a.y - 540) > 0.1, 'Expected non-zero displacement when trauma & drift active');
    },
  },

  {
    id: 't1-f2-05',
    tier: 1,
    feature: 'F2',
    name: 'Stage renders deterministic seeded film grain, radial bloom, and vignette over obsidian void',
    timeoutMs: 90_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);
      const srv = await startStaticServer(ctx.repoRoot);
      try {
        const [shotA, shotB] = await ctx.browser.withPage(srv.baseUrl, async (page) => {
          await page.waitForSelector('#fm-stage');
          const renderOnce = () =>
            page.evaluate(async () => {
              const { Stage } = await import('/src/core/stage.js');
              const c2d = document.getElementById('fm-stage').getContext('2d');
              const stage = new Stage({
                width: 1920,
                height: 1080,
                seed: 1337,
                grainOpacity: 0.025,
                radialGlow: 0.12,
                vignette: 0.42,
              });
              stage.renderFrame(c2d, 0);
            });

          await renderOnce();
          const bufA = await page.screenshot();
          await renderOnce();
          const bufB = await page.screenshot();
          ctx.assert.assertZeroConsoleErrors(page);
          return [bufA, bufB];
        });

        ctx.assert.assertBufferEqualDeterministic(shotA, shotB, 'stage-seeded-grain');
        const analysis = ctx.mediaProbe.analyzePngBuffer(shotA);
        const centerPx = analysis.getPixel(960, 520);
        const cornerPx = analysis.getPixel(10, 10);
        const lum = (px) => px[0] + px[1] + px[2];
        assert.ok(lum(centerPx) > lum(cornerPx), `Center bloom (${centerPx}) should exceed corner (${cornerPx})`);
        assert.ok(cornerPx[0] < 20 && cornerPx[1] < 20 && cornerPx[2] < 20);
      } finally {
        await srv.close();
      }
    },
  },

  {
    id: 't1-f2-06',
    tier: 1,
    feature: 'F2',
    name: 'Stage DOM #fm-math-layer synchronizes affine matrix and clipRect clip-path on Group children',
    timeoutMs: 90_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);
      const srv = await startStaticServer(ctx.repoRoot);
      try {
        const domState = await ctx.browser.withPage(srv.baseUrl, async (page) => {
          await page.waitForSelector('#fm-math-layer');
          const res = await page.evaluate(async () => {
            const { Stage } = await import('/src/core/stage.js');
            const { Group } = await import('/src/core/node.js');
            const { MathExpr } = await import('/src/primitives/math-expr.js');

            await document.fonts.ready;
            const stage = new Stage({ width: 1920, height: 1080, seed: 303 });
            const group = new Group({
              id: 'clipped_group',
              x: 40,
              y: -20,
              rotation: 0.15,
              scale: 1.2,
              clipRect: { x: -200, y: -80, width: 400, height: 160 },
            });
            const expr = new MathExpr({
              id: 'sync_math',
              latex: 'E = mc^2',
              fontSize: 48,
            });
            group.add(expr);
            stage.add(group);
            stage.renderFrame(document.getElementById('fm-stage').getContext('2d'), 0);

            const el = document.querySelector('#fm-math-layer .fm-math-node');
            return {
              found: Boolean(el),
              transform: el?.style.transform ?? '',
              clipPath: el?.style.clipPath ?? '',
              visibility: el?.style.visibility ?? '',
              opacity: el?.style.opacity ?? '',
            };
          });
          ctx.assert.assertZeroConsoleErrors(page);
          return res;
        });

        assert.equal(domState.found, true, 'Expected mounted .fm-math-node in #fm-math-layer');
        assert.ok(domState.transform.startsWith('matrix('), `Expected affine matrix transform, got "${domState.transform}"`);
        assert.ok(domState.transform.includes('translate(-50%, -50%)'));
        assert.ok(domState.clipPath.startsWith('inset(') || domState.clipPath.startsWith('polygon('),
          `Expected non-empty clipPath from Group clipRect, got "${domState.clipPath}"`);
        assert.equal(domState.visibility, 'visible');
      } finally {
        await srv.close();
      }
    },
  },
];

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
  <title>Fremion Typography & KaTeX Harness</title>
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
    id: 't1-f3-01',
    tier: 1,
    feature: 'F3',
    name: 'Full Vietnamese diacritics render using bundled offline Be Vietnam Pro with zero network errors',
    timeoutMs: 90_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);
      const srv = await startStaticServer(ctx.repoRoot);
      try {
        const { fontLoaded, shot } = await ctx.browser.withPage(srv.baseUrl, async (page) => {
          await page.waitForSelector('#fm-stage');
          const loaded = await page.evaluate(async () => {
            const { Stage } = await import('/src/core/stage.js');
            const { PALETTE } = await import('/src/core/palette.js');
            const { TextNode } = await import('/src/primitives/text-node.js');

            const pangram = 'Trăm năm trong cõi người ta — Ăn quả nhớ kẻ trồng cây, Ước lượng Đạo hàm Ả Ạ Ắ';
            await document.fonts.load('44px "Be Vietnam Pro"', pangram);
            await document.fonts.ready;
            const hasFace = document.fonts.check('44px "Be Vietnam Pro"', pangram);

            const stage = new Stage({ width: 1920, height: 1080, seed: 401 });
            stage.add(new TextNode({
              id: 'vn_pangram',
              text: pangram,
              x: 0,
              y: 0,
              fontSize: 44,
              maxWidth: 1400,
              color: PALETTE.inkPure,
            }));
            stage.renderFrame(document.getElementById('fm-stage').getContext('2d'), 0);
            return hasFace;
          });

          ctx.assert.assertZeroConsoleErrors(page);
          return { fontLoaded: loaded, shot: await page.screenshot() };
        });

        assert.equal(fontLoaded, true, 'Bundled Be Vietnam Pro font face must load for Vietnamese pangram');
        const analysis = ctx.mediaProbe.analyzePngBuffer(shot);
        ctx.assert.assertNoEdgeBleed(analysis, 4);
        ctx.assert.assertWcagContrast(
          analysis.measureContrast({ x: 260, y: 440, width: 1400, height: 200 }),
          4.5,
          'Vietnamese pangram contrast',
        );
      } finally {
        await srv.close();
      }
    },
  },

  {
    id: 't1-f3-02',
    tier: 1,
    feature: 'F3',
    name: 'Unicode NFD input normalizes to NFC identically to NFC input in TextNode and MathExpr',
    timeoutMs: 90_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);
      const srv = await startStaticServer(ctx.repoRoot);
      try {
        const [bufNfc, bufNfd] = await ctx.browser.withPage(srv.baseUrl, async (page) => {
          await page.waitForSelector('#fm-stage');
          const renderVariant = (useNfd) =>
            page.evaluate(async (nfd) => {
              const { Stage } = await import('/src/core/stage.js');
              const { PALETTE } = await import('/src/core/palette.js');
              const { TextNode } = await import('/src/primitives/text-node.js');
              const { MathExpr } = await import('/src/primitives/math-expr.js');

              const mathLayer = document.getElementById('fm-math-layer');
              mathLayer.innerHTML = '';

              const rawTitle = 'Đạo hàm tiếp tuyến';
              const rawLatex = '\\text{Ước lượng } f\'(x)';
              const titleText = nfd ? rawTitle.normalize('NFD') : rawTitle.normalize('NFC');
              const latexText = nfd ? rawLatex.normalize('NFD') : rawLatex.normalize('NFC');

              await document.fonts.load('48px "Be Vietnam Pro"', rawTitle);
              await document.fonts.ready;

              const stage = new Stage({ width: 1920, height: 1080, seed: 402 });
              stage.add(
                new TextNode({ id: 'nfc_txt', text: titleText, x: 0, y: -120, fontSize: 48, color: PALETTE.inkPure }),
                new MathExpr({ id: 'nfc_math', latex: latexText, x: 0, y: 60, fontSize: 44, color: PALETTE.inkPure }),
              );
              await document.fonts.ready;
              stage.renderFrame(document.getElementById('fm-stage').getContext('2d'), 0);
            }, useNfd);

          await renderVariant(false);
          const shotA = await page.screenshot();
          await renderVariant(true);
          const shotB = await page.screenshot();
          ctx.assert.assertZeroConsoleErrors(page);
          return [shotA, shotB];
        });

        ctx.assert.assertBufferEqualDeterministic(bufNfc, bufNfd, 'nfc-nfd-render-parity');
      } finally {
        await srv.close();
      }
    },
  },

  {
    id: 't1-f3-03',
    tier: 1,
    feature: 'F3',
    name: 'Bilingual Vietnamese, English, and JetBrains Mono render cleanly while Georgia stays excluded',
    timeoutMs: 90_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);
      const { TYPOGRAPHY } = await import(srcUrl(ctx.repoRoot, 'src/core/palette.js'));
      const { resolveFontFamily } = await import(srcUrl(ctx.repoRoot, 'src/primitives/text-node.js'));

      assert.equal(/georgia/i.test(TYPOGRAPHY.sans), false);
      assert.equal(/georgia/i.test(TYPOGRAPHY.math), false);
      assert.equal(/georgia/i.test(TYPOGRAPHY.mono), false);
      assert.equal(/georgia/i.test(resolveFontFamily('Georgia, "Inter"')), false);

      const srv = await startStaticServer(ctx.repoRoot);
      try {
        const { facesReady, shot } = await ctx.browser.withPage(srv.baseUrl, async (page) => {
          await page.waitForSelector('#fm-stage');
          const check = await page.evaluate(async () => {
            const { Stage } = await import('/src/core/stage.js');
            const { PALETTE } = await import('/src/core/palette.js');
            const { TextNode } = await import('/src/primitives/text-node.js');

            await document.fonts.load('36px "Inter"', 'Tangent Slope');
            await document.fonts.load('32px "JetBrains Mono"', "f'(x) = 2x @ 60fps");
            await document.fonts.ready;

            const stage = new Stage({ width: 1920, height: 1080, seed: 403 });
            stage.add(
              new TextNode({
                id: 'bilingual_hdr',
                text: 'Chương 1 — Tangent Slope',
                fontFamily: 'sans',
                uppercase: true,
                tracking: 0.2,
                fontSize: 38,
                x: 0,
                y: -80,
                color: PALETTE.inkPure,
              }),
              new TextNode({
                id: 'mono_code',
                text: "f'(x) = 2x @ 60fps",
                fontFamily: 'mono',
                fontSize: 34,
                x: 0,
                y: 60,
                color: PALETTE.ink,
              }),
            );
            stage.renderFrame(document.getElementById('fm-stage').getContext('2d'), 0);

            return {
              inter: document.fonts.check('36px "Inter"', 'Tangent Slope'),
              mono: document.fonts.check('32px "JetBrains Mono"', "f'(x) = 2x @ 60fps"),
            };
          });
          ctx.assert.assertZeroConsoleErrors(page);
          return { facesReady: check, shot: await page.screenshot() };
        });

        assert.equal(facesReady.inter, true);
        assert.equal(facesReady.mono, true);
        const analysis = ctx.mediaProbe.analyzePngBuffer(shot);
        ctx.assert.assertWcagContrast(analysis.measureContrast({ x: 360, y: 400, width: 1200, height: 120 }), 4.5);
        ctx.assert.assertWcagContrast(analysis.measureContrast({ x: 560, y: 550, width: 800, height: 100 }), 4.5);
      } finally {
        await srv.close();
      }
    },
  },

  {
    id: 't1-f3-04',
    tier: 1,
    feature: 'F3',
    name: 'Bundled KaTeX MathExpr renders display-mode equations with Vietnamese text in #fm-math-layer',
    timeoutMs: 90_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);
      const srv = await startStaticServer(ctx.repoRoot);
      try {
        const { katexBox, shot } = await ctx.browser.withPage(srv.baseUrl, async (page) => {
          await page.waitForSelector('#fm-math-layer');
          const rect = await page.evaluate(async () => {
            const { Stage } = await import('/src/core/stage.js');
            const { PALETTE } = await import('/src/core/palette.js');
            const { MathExpr } = await import('/src/primitives/math-expr.js');

            const stage = new Stage({ width: 1920, height: 1080, seed: 404 });
            const expr = new MathExpr({
              id: 'katex_display',
              latex: "\\lim_{h \\to 0} \\frac{f(x+h)-f(x)}{h} \\quad (\\text{Đạo hàm})",
              displayMode: true,
              fontSize: 48,
              color: PALETTE.inkPure,
            });
            stage.add(expr);
            await document.fonts.ready;
            stage.renderFrame(document.getElementById('fm-stage').getContext('2d'), 0);

            const kd = document.querySelector('#fm-math-layer .katex-display');
            const r = kd?.getBoundingClientRect();
            return r ? { x: r.left, y: r.top, width: r.width, height: r.height } : null;
          });
          ctx.assert.assertZeroConsoleErrors(page);
          return { katexBox: rect, shot: await page.screenshot() };
        });

        assert.ok(katexBox && katexBox.width > 100 && katexBox.height > 40,
          `Expected rendered .katex-display bounding box, got ${JSON.stringify(katexBox)}`);
        const analysis = ctx.mediaProbe.analyzePngBuffer(shot);
        ctx.assert.assertWcagContrast(
          analysis.measureContrast({
            x: Math.max(0, Math.floor(katexBox.x) - 8),
            y: Math.max(0, Math.floor(katexBox.y) - 8),
            width: Math.ceil(katexBox.width) + 16,
            height: Math.ceil(katexBox.height) + 16,
          }),
          4.5,
          'KaTeX display equation',
        );
      } finally {
        await srv.close();
      }
    },
  },

  {
    id: 't1-f3-05',
    tier: 1,
    feature: 'F3',
    name: 'MathExpr.getPart() returns DOM sub-token bounds for brace groups, \\htmlId, and \\htmlData',
    timeoutMs: 90_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);
      const srv = await startStaticServer(ctx.repoRoot);
      try {
        const { partInfo, shot } = await ctx.browser.withPage(srv.baseUrl, async (page) => {
          await page.waitForSelector('#fm-math-layer');
          const info = await page.evaluate(async () => {
            const { Stage } = await import('/src/core/stage.js');
            const { PALETTE } = await import('/src/core/palette.js');
            const { MathExpr } = await import('/src/primitives/math-expr.js');
            const { VectorPath } = await import('/src/primitives/vector-path.js');

            const stage = new Stage({ width: 1920, height: 1080, seed: 405 });
            const expr = new MathExpr({
              id: 'part_eq',
              latex: 'y = {{m}} x + \\htmlData{part=intercept}{b} + \\htmlId{fm_tok_part_eq_err}{c}',
              displayMode: true,
              fontSize: 56,
              color: PALETTE.inkPure,
            });
            stage.add(expr);
            await document.fonts.ready;
            // Render once so DOM element is mounted & layout-measured in #fm-math-layer
            const c2d = document.getElementById('fm-stage').getContext('2d');
            stage.renderFrame(c2d, 0);

            const eqBounds = expr.getScreenBounds(stage.camera, 1920, 1080, 0);
            const pSlope = expr.getPart('m');
            const pIntercept = expr.getPart('intercept');
            const pErr = expr.getPart('err');

            // Draw an amber highlight box around `intercept` using its returned worldBounds
            if (pIntercept) {
              const wb = pIntercept.worldBounds;
              const box = VectorPath.rect(wb.x - 8, wb.y - 8, wb.width + 16, wb.height + 16, {
                stroke: PALETTE.accentAmber,
                strokeWidth: 3,
                fill: null,
              });
              stage.add(box);
              stage.renderFrame(c2d, 0);
            }

            return {
              partIds: expr.getPartIds(),
              eqBounds,
              hasSlopeEl: Boolean(pSlope?.element),
              hasInterceptEl: Boolean(pIntercept?.element),
              hasErrEl: Boolean(pErr?.element),
              interceptScreen: pIntercept?.screenBounds ?? null,
            };
          });
          ctx.assert.assertZeroConsoleErrors(page);
          return { partInfo: info, shot: await page.screenshot() };
        });

        assert.equal(partInfo.hasSlopeEl, true);
        assert.equal(partInfo.hasInterceptEl, true);
        assert.equal(partInfo.hasErrEl, true);
        const sb = partInfo.interceptScreen;
        const eb = partInfo.eqBounds;
        assert.ok(sb && sb.width > 4 && sb.height > 8);
        assert.ok(
          sb.x >= eb.x - 2 && sb.x + sb.width <= eb.x + eb.width + 2,
          `Sub-token screenBounds ${JSON.stringify(sb)} must lie inside equation bounds ${JSON.stringify(eb)}`,
        );

        // Verify #EAB308 highlight pixels appear around the targeted token
        const analysis = ctx.mediaProbe.analyzePngBuffer(shot);
        let amberPixels = 0;
        const x0 = Math.max(0, Math.floor(sb.x) - 12);
        const y0 = Math.max(0, Math.floor(sb.y) - 12);
        const x1 = Math.min(1919, Math.ceil(sb.x + sb.width) + 12);
        const y1 = Math.min(1079, Math.ceil(sb.y + sb.height) + 12);
        for (let y = y0; y <= y1; y++) {
          for (let x = x0; x <= x1; x++) {
            const [r, g, b] = analysis.getPixel(x, y);
            if (r > 180 && g > 140 && b < 70) amberPixels++;
          }
        }
        assert.ok(amberPixels > 15, `Expected #EAB308 highlight pixels around targeted token, found ${amberPixels}`);
      } finally {
        await srv.close();
      }
    },
  },

  {
    id: 't1-f3-06',
    tier: 1,
    feature: 'F3',
    name: 'TextNode maxWidth grapheme-safe wrapping and wordReveal advance progressively across frames',
    timeoutMs: 90_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);
      const srv = await startStaticServer(ctx.repoRoot);
      try {
        const [shot0, shot30, shot60] = await ctx.browser.withPage(srv.baseUrl, async (page) => {
          await page.waitForSelector('#fm-stage');
          const shots = [];
          await page.evaluate(async () => {
            const { Stage } = await import('/src/core/stage.js');
            const { PALETTE } = await import('/src/core/palette.js');
            const { TextNode } = await import('/src/primitives/text-node.js');

            await document.fonts.ready;
            const stage = new Stage({ width: 1920, height: 1080, seed: 406, grainOpacity: 0, radialGlow: 0, vignette: 0 });
            const node = new TextNode({
              id: 'wrap_reveal',
              text: 'Giải tích là ngôn ngữ của sự biến thiên liên tục trong tự nhiên.',
              maxWidth: 520,
              fontSize: 40,
              revealMode: 'word',
              wordReveal: 0,
              color: PALETTE.inkPure,
            });
            stage.add(node);
            window.__testStage = stage;
            window.__testNode = node;
          });

          for (const wr of [0, 0.5, 1.0]) {
            await page.evaluate((val) => {
              window.__testNode.wordReveal = val;
              window.__testStage.renderFrame(document.getElementById('fm-stage').getContext('2d'), 0);
            }, wr);
            shots.push(await page.screenshot());
          }
          ctx.assert.assertZeroConsoleErrors(page);
          return shots;
        });

        const countBright = (buf) => {
          const a = ctx.mediaProbe.analyzePngBuffer(buf);
          let count = 0;
          for (let y = 300; y < 780; y += 2) {
            for (let x = 600; x < 1320; x += 2) {
              const [r, g, b] = a.getPixel(x, y);
              if (r > 120 || g > 120 || b > 120) count++;
            }
          }
          return { a, count };
        };

        const c0 = countBright(shot0);
        const c30 = countBright(shot30);
        const c60 = countBright(shot60);
        assert.equal(c0.count, 0, 'wordReveal=0 must draw zero bright text pixels');
        assert.ok(c30.count > c0.count && c30.count < c60.count,
          `Expected progressive wordReveal counts: 0=${c0.count} < mid=${c30.count} < full=${c60.count}`);
        ctx.assert.assertNoEdgeBleed(c60.a, 4);
      } finally {
        await srv.close();
      }
    },
  },
];

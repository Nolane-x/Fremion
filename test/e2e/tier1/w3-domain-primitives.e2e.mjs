import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { requireToolchain } from '../lib/toolchain.mjs';

async function loadSdk(ctx) {
  return import(pathToFileURL(path.join(ctx.repoRoot, 'src', 'index.js')).href);
}

const STATIC_MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.geojson': 'application/geo+json; charset=utf-8',
  '.topojson': 'application/topo+json; charset=utf-8',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
};

const HARNESS_HTML = `<!doctype html>
<html lang="vi">
<head>
  <meta charset="utf-8">
  <title>Fremion Wave 3 Domain Primitives Harness</title>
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
  const requests = [];
  const server = http.createServer(async (req, res) => {
    try {
      const urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
      requests.push(urlPath);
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
      const full = path.resolve(rootResolved, urlPath.replace(/^\/+/, ''));
      if (!full.startsWith(rootResolved + path.sep)) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }
      const data = await fs.readFile(full);
      const ext = path.extname(full).toLowerCase();
      res.writeHead(200, { 'content-type': STATIC_MIME[ext] ?? 'application/octet-stream' });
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
    requests,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

async function discoverOfflineAsset(repoRoot, subdir, extRegex) {
  const dir = path.join(repoRoot, 'assets', subdir);
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch (err) {
    assert.fail(`Bundled assets/${subdir}/ directory missing or unreadable: ${err.message}`);
  }
  const files = entries
    .filter((e) => e.isFile() && extRegex.test(e.name))
    .map((e) => e.name)
    .sort();
  assert.ok(files.length > 0, `Expected at least 1 bundled asset matching ${extRegex} in assets/${subdir}/`);
  return { dir, files, firstRel: `assets/${subdir}/${files[0]}` };
}

function assertFinitePositiveBounds(bounds, label) {
  assert.ok(bounds && typeof bounds === 'object', `${label}: expected bounds object`);
  for (const k of ['x', 'y', 'width', 'height']) {
    assert.ok(Number.isFinite(bounds[k]), `${label}: expected finite ${k}, got ${bounds[k]}`);
  }
  assert.ok(bounds.width > 0 && bounds.height > 0, `${label}: expected positive width/height, got ${JSON.stringify(bounds)}`);
}

export const tests = [
  // =========================================================================
  // W3-FIN: DataSeries (t1-w3-01 .. t1-w3-05)
  // =========================================================================
  {
    id: 't1-w3-01',
    tier: 1,
    feature: 'W3-FIN',
    name: 'DataSeries renders monochrome OHLC/candlestick chart with #EAB308/#F87171 accents and valid bounds',
    timeoutMs: 90_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);
      const sdk = await loadSdk(ctx);
      assert.equal(typeof sdk.DataSeries, 'function', 'DataSeries must be exported from src/index.js');

      const { DataSeries, DATA_SERIES_MODES, computeOhlcStats, Node, PALETTE } = sdk;
      assert.ok(Array.isArray(DATA_SERIES_MODES) && DATA_SERIES_MODES.includes('candlestick') && DATA_SERIES_MODES.includes('ohlc'));

      const bars = [
        { x: 0, label: 'Q1', open: 100, high: 112, low: 96, close: 110 },
        { x: 1, label: 'Q2', open: 110, high: 118, low: 102, close: 104 },
        { x: 2, label: 'Q3', open: 104, high: 126, low: 101, close: 124 },
        { x: 3, label: 'Q4', open: 124, high: 132, low: 118, close: 129 },
      ];
      const stats = computeOhlcStats(bars);
      assert.equal(stats.count, 4);
      assert.equal(stats.minLow, 96);
      assert.equal(stats.maxHigh, 132);
      assert.equal(stats.startOpen, 100);
      assert.equal(stats.endClose, 129);

      const ohlc = new DataSeries({
        id: 'fin_ohlc',
        mode: 'ohlc',
        x: 0,
        y: 0,
        width: 900,
        height: 460,
        data: bars,
        bullColor: PALETTE.accentAmber,
        bearColor: PALETTE.accentCoral,
      });
      assert.ok(ohlc instanceof Node, 'DataSeries must extend Node');
      assert.ok(ohlc.axes, 'DataSeries must compose child this.axes');
      assertFinitePositiveBounds(ohlc.getLocalBounds(), 'DataSeries.getLocalBounds');
      assertFinitePositiveBounds(ohlc.getWorldBounds(), 'DataSeries.getWorldBounds');
      const cb0 = ohlc.getCandleBounds(0);
      assert.ok(cb0 && cb0.bullish === true && cb0.width > 0 && cb0.height > 0, `Expected valid candle 0 bounds, got ${JSON.stringify(cb0)}`);
      const pt1 = ohlc.c2p(1, 110);
      const inv1 = ohlc.p2c(pt1.x, pt1.y);
      assert.ok(Math.abs(inv1.x - 1) < 1e-6 && Math.abs(inv1.y - 110) < 1e-6, 'Expected c2p/p2c inverse');

      const srv = await startStaticServer(ctx.repoRoot);
      try {
        const shot = await ctx.browser.withPage(srv.baseUrl, async (page) => {
          await page.waitForSelector('#fm-stage');
          await page.evaluate(async () => {
            const { Stage, DataSeries, PALETTE } = await import('/src/index.js');
            await document.fonts.ready;
            const stage = new Stage({ width: 1920, height: 1080, seed: 801 });
            const chart = new DataSeries({
              id: 'fin_ohlc_browser',
              mode: 'candlestick',
              x: 0,
              y: 0,
              width: 960,
              height: 480,
              data: [
                { x: 0, label: 'Q1', open: 100, high: 112, low: 96, close: 110 },
                { x: 1, label: 'Q2', open: 110, high: 118, low: 102, close: 104 },
                { x: 2, label: 'Q3', open: 104, high: 126, low: 101, close: 124 },
                { x: 3, label: 'Q4', open: 124, high: 132, low: 118, close: 129 },
              ],
              bullColor: PALETTE.accentAmber,
              bearColor: PALETTE.accentCoral,
            });
            stage.add(chart);
            stage.renderFrame(document.getElementById('fm-stage').getContext('2d'), 0);
          });
          ctx.assert.assertZeroConsoleErrors(page);
          return page.screenshot();
        });

        const analysis = ctx.mediaProbe.analyzePngBuffer(shot);
        ctx.assert.assertNoEdgeBleed(analysis, 4);
        ctx.assert.assertWcagContrast(
          analysis.measureContrast({ x: 460, y: 280, width: 1000, height: 520 }),
          3.0,
          'DataSeries OHLC contrast',
        );
      } finally {
        await srv.close();
      }
    },
  },

  {
    id: 't1-w3-02',
    tier: 1,
    feature: 'W3-FIN',
    name: 'DataSeries renders yield curve & compounding growth curve over Axes alongside KaTeX MathExpr',
    timeoutMs: 90_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);
      const sdk = await loadSdk(ctx);
      assert.equal(typeof sdk.DataSeries, 'function', 'DataSeries must be exported from src/index.js');
      assert.equal(typeof sdk.evaluateCompounding, 'function', 'evaluateCompounding must be exported from src/index.js');
      assert.equal(/georgia/i.test(JSON.stringify(sdk.TYPOGRAPHY)), false, 'TYPOGRAPHY must exclude Georgia');

      const contVal = sdk.evaluateCompounding(100, 0.08, 10, Infinity);
      const qtrVal = sdk.evaluateCompounding(100, 0.08, 10, 4);
      assert.ok(Math.abs(contVal - 100 * Math.exp(0.8)) < 1e-9, `Expected continuous compounding e^(0.8), got ${contVal}`);
      assert.ok(contVal > qtrVal && qtrVal > 100 * (1 + 0.08 * 10), 'Expected continuous > quarterly > simple interest');

      const srv = await startStaticServer(ctx.repoRoot);
      try {
        const { katexBox, shot } = await ctx.browser.withPage(srv.baseUrl, async (page) => {
          await page.waitForSelector('#fm-math-layer');
          const box = await page.evaluate(async () => {
            const { Stage, DataSeries, MathExpr, PALETTE } = await import('/src/index.js');
            await document.fonts.ready;
            const stage = new Stage({ width: 1920, height: 1080, seed: 802 });

            const curve = new DataSeries({
              id: 'fin_compounding',
              mode: 'compounding',
              x: -180,
              y: 40,
              width: 860,
              height: 440,
              xRange: [0, 10, 2],
              yRange: [0, 260, 50],
              xLabel: 'Năm (t)'.normalize('NFD'),
              yLabel: 'Giá trị A(t)'.normalize('NFD'),
              data: {
                principal: 100,
                rate: 0.08,
                years: 10,
                compoundingsPerPeriod: 4,
                showLinearBaseline: true,
              },
              curveColor: PALETTE.inkPure,
              secondaryColor: PALETTE.accentAmber,
            });
            const formula = new MathExpr({
              id: 'fin_formula',
              latex: 'A(t) = P\\left(1 + \\frac{r}{n}\\right)^{nt}',
              x: 420,
              y: -160,
              fontSize: 42,
              color: PALETTE.inkPure,
            });
            stage.add(curve, formula);
            stage.renderFrame(document.getElementById('fm-stage').getContext('2d'), 0);

            const el = document.querySelector('#fm-math-layer .katex');
            const r = el?.getBoundingClientRect();
            return r ? { x: r.left, y: r.top, width: r.width, height: r.height } : null;
          });
          ctx.assert.assertZeroConsoleErrors(page);
          return { katexBox: box, shot: await page.screenshot() };
        });

        assert.ok(katexBox && katexBox.width > 80 && katexBox.height > 20, `Expected mounted KaTeX box, got ${JSON.stringify(katexBox)}`);
        const analysis = ctx.mediaProbe.analyzePngBuffer(shot);
        ctx.assert.assertNoEdgeBleed(analysis, 4);
        ctx.assert.assertWcagContrast(
          analysis.measureContrast({
            x: Math.max(0, Math.floor(katexBox.x) - 8),
            y: Math.max(0, Math.floor(katexBox.y) - 8),
            width: Math.ceil(katexBox.width) + 16,
            height: Math.ceil(katexBox.height) + 16,
          }),
          4.5,
          'DataSeries + MathExpr contrast',
        );
      } finally {
        await srv.close();
      }
    },
  },

  {
    id: 't1-w3-03',
    tier: 1,
    feature: 'W3-FIN',
    name: 'DataSeries supply/demand equilibrium shift and Table highlight advance deterministically',
    timeoutMs: 90_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);
      const sdk = await loadSdk(ctx);
      assert.equal(typeof sdk.DataSeries, 'function', 'DataSeries must be exported from src/index.js');
      assert.equal(typeof sdk.solveSupplyDemandEquilibrium, 'function', 'solveSupplyDemandEquilibrium must be exported from src/index.js');

      const eqBase = sdk.solveSupplyDemandEquilibrium(
        [{ x: 1, y: 1 }, { x: 9, y: 9 }],
        [{ x: 1, y: 9 }, { x: 9, y: 1 }],
      );
      assert.ok(eqBase && Math.abs(eqBase.q - 5) < 1e-6 && Math.abs(eqBase.p - 5) < 1e-6, `Expected (5, 5), got ${JSON.stringify(eqBase)}`);

      const srv = await startStaticServer(ctx.repoRoot);
      try {
        const [shot0, shot45] = await ctx.browser.withPage(srv.baseUrl, async (page) => {
          await page.waitForSelector('#fm-stage');
          const eqResult = await page.evaluate(async () => {
            const { Stage, Timeline, DataSeries, Table, PALETTE } = await import('/src/index.js');
            await document.fonts.ready;
            const stage = new Stage({ width: 1920, height: 1080, seed: 803, grainOpacity: 0 });
            const tl = new Timeline({ fps: 60, duration: 2 });
            tl.registerRoot(stage.root);

            const eqChart = new DataSeries({
              id: 'fin_eq_shift',
              mode: 'supply-demand',
              x: -260,
              y: 0,
              width: 720,
              height: 440,
              xRange: [0, 10, 2],
              yRange: [0, 14, 2],
              data: {
                supply: [{ x: 1, y: 1 }, { x: 9, y: 9 }],
                demand: [{ x: 1, y: 9 }, { x: 9, y: 1 }],
                shiftedDemand: [{ x: 1, y: 12 }, { x: 9, y: 4 }],
                showEquilibrium: true,
              },
              drawProgress: 1,
              shiftProgress: 0,
              secondaryColor: PALETTE.accentAmber,
              negativeColor: PALETTE.accentCoral,
            });
            const eq0 = eqChart.getEquilibrium(0);
            const eq1 = eqChart.getEquilibrium(1);
            const tbl = new Table({
              id: 'fin_eq_table',
              x: 420,
              y: 0,
              headers: ['Trạng thái', 'Giá P*', 'Sản lượng Q*'],
              rows: [
                ['Ban đầu', '5.0', '5.0'],
                ['Sau dịch chuyển', '6.5', '6.5'],
              ],
              highlightCells: [{ row: 1, col: 1, color: PALETTE.accentAmber }],
            });
            stage.add(eqChart, tbl);
            tl.to(eqChart, { shiftProgress: 1 }, { at: 0, duration: 1.0, ease: 'power3.inOut' });
            tl.bake();
            window.__finStage = stage;
            window.__finTl = tl;
            return { eq0, eq1 };
          });
          assert.ok(eqResult.eq0 && Number.isFinite(eqResult.eq0.q) && Number.isFinite(eqResult.eq0.p) && Number.isFinite(eqResult.eq0.px) && Number.isFinite(eqResult.eq0.py));
          assert.ok(eqResult.eq1 && eqResult.eq1.q > eqResult.eq0.q && eqResult.eq1.p > eqResult.eq0.p, `Expected rightward/upward equilibrium shift: ${JSON.stringify(eqResult)}`);

          await page.evaluate(() => {
            window.__finTl.evaluateFrame(0);
            window.__finStage.renderFrame(document.getElementById('fm-stage').getContext('2d'), 0);
          });
          const s0 = await page.screenshot();

          await page.evaluate(() => {
            window.__finTl.evaluateFrame(45);
            window.__finStage.renderFrame(document.getElementById('fm-stage').getContext('2d'), 45 / 60);
          });
          const s45 = await page.screenshot();
          ctx.assert.assertZeroConsoleErrors(page);
          return [s0, s45];
        });

        assert.notEqual(Buffer.compare(shot0, shot45), 0, 'Supply/demand equilibrium shift must advance rendered pixels');
        ctx.assert.assertNoEdgeBleed(ctx.mediaProbe.analyzePngBuffer(shot45), 4);
      } finally {
        await srv.close();
      }
    },
  },

  {
    id: 't1-w3-04',
    tier: 1,
    feature: 'W3-FIN',
    name: 'DataSeries supports Node affine transforms, getScreenBounds, and Timeline resetToInitialState',
    timeoutMs: 60_000,
    async run(ctx) {
      const sdk = await loadSdk(ctx);
      assert.equal(typeof sdk.DataSeries, 'function', 'DataSeries must be exported from src/index.js');

      const { DataSeries, Stage, Timeline, Camera, PALETTE } = sdk;
      const stage = new Stage({ width: 1920, height: 1080, seed: 804 });
      const tl = new Timeline({ fps: 60, duration: 2 });
      tl.registerRoot(stage.root);

      const ds = new DataSeries({
        id: 'fin_transform',
        mode: 'yield-curve',
        x: -100,
        y: -40,
        width: 640,
        height: 360,
        opacity: 0.25,
        drawProgress: 0,
        data: { points: [{ x: 1, y: 2.1 }, { x: 5, y: 3.4 }, { x: 10, y: 4.2 }] },
        secondaryColor: PALETTE.accentAmber,
      });
      stage.add(ds);

      ds.attachSfxCues(tl, { at: 0, duration: 1.0, ease: 'power3.inOut' });
      tl.to(ds, { x: 160, y: 20, opacity: 1, drawProgress: 1 }, { at: 0, duration: 1.0, ease: 'power3.inOut' });
      tl.bake();
      assert.ok(tl.toAudioEventGraph().sfxEvents.length >= 1, 'Expected attachSfxCues to schedule deterministic SFX cues');

      const cam = new Camera();
      const sb0 = ds.getScreenBounds(cam, 1920, 1080, 0);
      assertFinitePositiveBounds(sb0, 'DataSeries initial screenBounds');

      tl.evaluateFrame(45);
      const sb45 = ds.getScreenBounds(cam, 1920, 1080, 45 / 60);
      assert.ok(sb45.x > sb0.x + 50, `Expected transformed screenBounds.x to shift right (${sb0.x} -> ${sb45.x})`);

      tl.evaluateFrame(0);
      ds.resetToInitialState();
      assert.equal(ds.x, -100);
      assert.equal(ds.y, -40);
      assert.equal(ds.opacity, 0.25);
      assert.equal(ds.drawProgress, 0);
    },
  },

  {
    id: 't1-w3-05',
    tier: 1,
    feature: 'W3-FIN',
    name: 'DataSeries passes fremion audit Pass 1 + Pass 2 (>= 60% negative space, <= 2 accents, WCAG contrast)',
    timeoutMs: 120_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);
      const sdk = await loadSdk(ctx);
      assert.equal(typeof sdk.DataSeries, 'function', 'DataSeries must be exported from src/index.js');

      const sdkUrl = pathToFileURL(path.join(ctx.repoRoot, 'src', 'index.js')).href;
      const scenePath = path.join(ctx.tempDir, 'w3-fin-audit-scene.js');
      const reportPath = path.join(ctx.tempDir, 'w3-fin-audit.json');

      await fs.writeFile(
        scenePath,
        `import { PALETTE, DataSeries, TextNode } from ${JSON.stringify(sdkUrl)};

export const id = 'w3-fin-audit';
export const width = 1920;
export const height = 1080;
export const fps = 60;
export const durationInFrames = 90;

export async function setup({ stage, timeline }) {
  const title = new TextNode({
    id: 'fin_title',
    text: 'Đường cong Lợi suất Kho bạc',
    x: 0,
    y: -310,
    fontSize: 40,
    color: PALETTE.inkPure,
  });
  const chart = new DataSeries({
    id: 'fin_yield_audit',
    mode: 'yield-curve',
    x: 0,
    y: 30,
    width: 760,
    height: 360,
    drawProgress: 0,
    data: {
      points: [
        { x: 1, y: 3.1 },
        { x: 2, y: 3.5 },
        { x: 5, y: 4.0 },
        { x: 10, y: 4.4 },
        { x: 30, y: 4.6 },
      ],
    },
    curveColor: PALETTE.inkPure,
    secondaryColor: PALETTE.accentAmber,
  });
  stage.add(title, chart);
  timeline.to(chart, { drawProgress: 1 }, { at: 0, duration: 1.0, ease: 'power3.inOut' });
}

export default { id, width, height, fps, durationInFrames, setup };
`,
        'utf8',
      );

      const res = await ctx.cli.runFremion(['audit', scenePath, '--out', reportPath]);
      assert.equal(res.code, 0, `fremion audit failed:\n${res.stderr}`);
      const report = JSON.parse(await fs.readFile(reportPath, 'utf8'));
      assert.equal(report.passed, true, `Expected VisualAuditor pass, got violations: ${JSON.stringify(report.violations)}`);
      assert.equal(report.violations.filter((v) => v.severity === 'error').length, 0);
      assert.ok(report.metrics.minNegativeSpaceRatio >= 0.60, `Expected >= 60% negative space, got ${report.metrics.minNegativeSpaceRatio}`);
      assert.ok(report.metrics.minContrast >= 4.5, `Expected minContrast >= 4.5, got ${report.metrics.minContrast}`);
    },
  },

  // =========================================================================
  // W3-HIST: GeoMap2D + ArchivalMedia + Offline Assets (t1-w3-06 .. t1-w3-10)
  // =========================================================================
  {
    id: 't1-w3-06',
    tier: 1,
    feature: 'W3-HIST',
    name: 'Bundled offline assets/maps/ and assets/archival/ exist and load in Chrome with zero external network calls',
    timeoutMs: 90_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);
      const sdk = await loadSdk(ctx);
      assert.equal(typeof sdk.GeoMap2D, 'function', 'GeoMap2D must be exported from src/index.js');
      assert.equal(typeof sdk.ArchivalMedia, 'function', 'ArchivalMedia must be exported from src/index.js');

      const maps = await discoverOfflineAsset(ctx.repoRoot, 'maps', /\.(geo)?json$|\.svg$/i);
      const archival = await discoverOfflineAsset(ctx.repoRoot, 'archival', /\.(png|jpe?g|svg)$/i);

      const srv = await startStaticServer(ctx.repoRoot);
      const externalRequests = [];
      const seenUrls = [];
      try {
        const session = await ctx.browser.launch();
        let shot;
        try {
          const { page } = session;
          page.on('Network.requestWillBeSent', (params) => {
            const reqUrl = params?.request?.url;
            if (!reqUrl) return;
            seenUrls.push(reqUrl);
            if (reqUrl.startsWith('data:') || reqUrl.startsWith('blob:')) return;
            try {
              const u = new URL(reqUrl);
              if (u.hostname !== '127.0.0.1' && u.hostname !== 'localhost') {
                externalRequests.push(reqUrl);
              }
            } catch {
              externalRequests.push(reqUrl);
            }
          });
          await page.navigate(srv.baseUrl);
          await page.waitForSelector('#fm-stage');
          await page.evaluate(
            async ({ mapRel, archivalRel }) => {
              const { Stage, GeoMap2D, ArchivalMedia, RenderGate } = await import('/src/index.js');
              const gate = new RenderGate();
              const stage = new Stage({ width: 1920, height: 1080, seed: 806 });
              const map = new GeoMap2D({
                id: 'hist_map_offline',
                src: `/${mapRel}`,
                x: -220,
                y: 0,
                width: 780,
                height: 460,
                renderGate: gate,
              });
              const plate = new ArchivalMedia({
                id: 'hist_plate_offline',
                src: `/${archivalRel}`,
                grayscale: true,
                vignette: true,
                x: 420,
                y: 0,
                width: 320,
                height: 320,
                renderGate: gate,
              });
              stage.add(map, plate);
              await gate.waitForReady({ checkFonts: true, checkMedia: true, media: [plate] });
              stage.renderFrame(document.getElementById('fm-stage').getContext('2d'), 0);
            },
            { mapRel: maps.firstRel, archivalRel: archival.firstRel },
          );
          ctx.assert.assertZeroConsoleErrors(page);
          shot = await page.screenshot();
        } finally {
          await session.close();
        }

        assert.equal(
          externalRequests.length,
          0,
          `Expected zero external network requests, got: ${JSON.stringify(externalRequests)}`,
        );
        assert.ok(seenUrls.some((u) => u.startsWith(srv.baseUrl)), 'Expected CDP Network.requestWillBeSent to observe local requests');
        assert.ok(
          srv.requests.some((r) => r.startsWith('/assets/maps/')),
          `Expected browser to fetch bundled /assets/maps/*, got requests: ${JSON.stringify(srv.requests)}`,
        );
        assert.ok(
          srv.requests.some((r) => r.startsWith('/assets/archival/')),
          `Expected browser to fetch bundled /assets/archival/*, got requests: ${JSON.stringify(srv.requests)}`,
        );
        ctx.assert.assertNoEdgeBleed(ctx.mediaProbe.analyzePngBuffer(shot), 4);
      } finally {
        await srv.close();
      }
    },
  },

  {
    id: 't1-w3-07',
    tier: 1,
    feature: 'W3-HIST',
    name: 'GeoMap2D supports deterministic equirectangular & Mercator projections with crisp monochrome borders',
    timeoutMs: 90_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);
      const sdk = await loadSdk(ctx);
      assert.equal(typeof sdk.GeoMap2D, 'function', 'GeoMap2D must be exported from src/index.js');

      const maps = await discoverOfflineAsset(ctx.repoRoot, 'maps', /\.(geo)?json$|\.svg$/i);
      const mapPath = path.join(ctx.repoRoot, maps.firstRel);

      const { GeoMap2D, MAP_PROJECTIONS, projectGeoCoord, unprojectGeoCoord } = sdk;
      assert.ok(Array.isArray(MAP_PROJECTIONS) && MAP_PROJECTIONS.includes('equirectangular') && MAP_PROJECTIONS.includes('mercator'));

      const eqMap = new GeoMap2D({
        id: 'map_eq',
        src: mapPath,
        projection: 'equirectangular',
        width: 960,
        height: 480,
      });
      const mercMap = new GeoMap2D({
        id: 'map_merc',
        src: mapPath,
        projection: 'mercator',
        width: 960,
        height: 480,
      });

      await Promise.all([eqMap.whenReady(), mercMap.whenReady()]);
      assertFinitePositiveBounds(eqMap.getLocalBounds(), 'GeoMap2D equirectangular bounds');
      assertFinitePositiveBounds(mercMap.getLocalBounds(), 'GeoMap2D mercator bounds');

      const pEq = eqMap.project(105.85, 60.0);
      const pMerc = mercMap.project(105.85, 60.0);
      assert.ok(Number.isFinite(pEq.x) && Number.isFinite(pEq.y));
      assert.ok(Number.isFinite(pMerc.x) && Number.isFinite(pMerc.y));
      assert.notEqual(Math.round(pEq.y), Math.round(pMerc.y), 'Mercator high-latitude y must differ from equirectangular');

      const invMerc = mercMap.unproject(pMerc.x, pMerc.y);
      assert.ok(Math.abs(invMerc.lon - 105.85) < 1e-4 && Math.abs(invMerc.lat - 60.0) < 1e-4, 'Mercator project/unproject round-trip');
      const helperPt = projectGeoCoord(105.85, 21.03, { projection: 'equirectangular', width: 960, height: 480 });
      const helperInv = unprojectGeoCoord(helperPt.x, helperPt.y, { projection: 'equirectangular', width: 960, height: 480 });
      assert.ok(Math.abs(helperInv.lon - 105.85) < 1e-4 && Math.abs(helperInv.lat - 21.03) < 1e-4, 'projectGeoCoord/unprojectGeoCoord round-trip');

      const srv = await startStaticServer(ctx.repoRoot);
      try {
        const shot = await ctx.browser.withPage(srv.baseUrl, async (page) => {
          await page.waitForSelector('#fm-stage');
          await page.evaluate(async (mapRel) => {
            const { Stage, GeoMap2D, RenderGate, PALETTE } = await import('/src/index.js');
            const gate = new RenderGate();
            const stage = new Stage({ width: 1920, height: 1080, seed: 807 });
            const map = new GeoMap2D({
              id: 'map_merc_render',
              src: `/${mapRel}`,
              projection: 'mercator',
              x: 0,
              y: 0,
              width: 1120,
              height: 580,
              landStroke: PALETTE.inkMuted,
              borderColor: PALETTE.inkMuted,
              strokeWidth: 1.8,
              renderGate: gate,
            });
            stage.add(map);
            await gate.waitForReady({ checkFonts: true, checkMedia: true });
            stage.renderFrame(document.getElementById('fm-stage').getContext('2d'), 0);
          }, maps.firstRel);
          ctx.assert.assertZeroConsoleErrors(page);
          return page.screenshot();
        });

        const analysis = ctx.mediaProbe.analyzePngBuffer(shot);
        ctx.assert.assertNoEdgeBleed(analysis, 4);
        ctx.assert.assertWcagContrast(
          analysis.measureContrast({ x: 360, y: 220, width: 1200, height: 640 }),
          3.0,
          'GeoMap2D monochrome border contrast',
        );
      } finally {
        await srv.close();
      }
    },
  },

  {
    id: 't1-w3-08',
    tier: 1,
    feature: 'W3-HIST',
    name: 'GeoMap2D animates trade/migration routes via VectorPath.subcurve with progressive pixel reveal (0 -> 0.5 -> 1.0)',
    timeoutMs: 90_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);
      const sdk = await loadSdk(ctx);
      assert.equal(typeof sdk.GeoMap2D, 'function', 'GeoMap2D must be exported from src/index.js');

      const maps = await discoverOfflineAsset(ctx.repoRoot, 'maps', /\.(geo)?json$|\.svg$/i);
      const { GeoMap2D, Timeline } = sdk;
      const nodeMap = new GeoMap2D({
        id: 'map_route_node',
        src: path.join(ctx.repoRoot, maps.firstRel),
        routes: [{ id: 'silk_road', points: [{ lon: -60, lat: 15 }, { lon: 108, lat: 21 }] }],
        routeProgress: 0,
      });
      await nodeMap.whenReady();
      const routeTl = new Timeline({ fps: 60, duration: 2 });
      routeTl.registerRoot(nodeMap);
      nodeMap.animateRoute(routeTl, 'silk_road', { at: 0, duration: 1.0, ease: 'power3.inOut' });
      routeTl.bake();
      assert.ok(routeTl.toAudioEventGraph().sfxEvents.length >= 1, 'animateRoute must register motion-coupled SFX cues');

      const srv = await startStaticServer(ctx.repoRoot);
      try {
        const shots = await ctx.browser.withPage(srv.baseUrl, async (page) => {
          await page.waitForSelector('#fm-stage');
          await page.evaluate(async (mapRel) => {
            const { Stage, GeoMap2D, RenderGate, PALETTE } = await import('/src/index.js');
            const gate = new RenderGate();
            const stage = new Stage({ width: 1920, height: 1080, seed: 808, grainOpacity: 0, radialGlow: 0 });
            const map = new GeoMap2D({
              id: 'map_route',
              src: `/${mapRel}`,
              projection: 'equirectangular',
              x: 0,
              y: 0,
              width: 1120,
              height: 560,
              routes: [
                {
                  id: 'silk_road',
                  points: [
                    { lon: -60, lat: 15 },
                    { lon: 0, lat: 30 },
                    { lon: 60, lat: 35 },
                    { lon: 108, lat: 21 },
                  ],
                  color: PALETTE.accentAmber,
                  strokeWidth: 5,
                },
              ],
              routeProgress: 0,
              renderGate: gate,
            });
            stage.add(map);
            await gate.waitForReady({ checkFonts: true, checkMedia: true });
            window.__histStage = stage;
            window.__histMap = map;
          }, maps.firstRel);

          const out = [];
          for (const p of [0, 0.5, 1.0]) {
            await page.evaluate((prog) => {
              window.__histMap.routeProgress = prog;
              window.__histStage.renderFrame(document.getElementById('fm-stage').getContext('2d'), 0);
            }, p);
            out.push(await page.screenshot());
          }
          ctx.assert.assertZeroConsoleErrors(page);
          return out;
        });

        const countAmber = (buf) => {
          const a = ctx.mediaProbe.analyzePngBuffer(buf);
          let n = 0;
          for (let y = 240; y < 840; y += 2) {
            for (let x = 360; x < 1560; x += 2) {
              const [r, g, b] = a.getPixel(x, y);
              if (r > 170 && g > 130 && b < 80) n++;
            }
          }
          return n;
        };

        const c0 = countAmber(shots[0]);
        const c50 = countAmber(shots[1]);
        const c100 = countAmber(shots[2]);
        assert.ok(c0 < c50 && c50 < c100, `Expected strict route progression c0(${c0}) < c50(${c50}) < c100(${c100})`);
      } finally {
        await srv.close();
      }
    },
  },

  {
    id: 't1-w3-09',
    tier: 1,
    feature: 'W3-HIST',
    name: 'ArchivalMedia grayscale vignette portrait + RenderGate barrier decodes bundled archival plate cleanly',
    timeoutMs: 90_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);
      const sdk = await loadSdk(ctx);
      assert.equal(typeof sdk.ArchivalMedia, 'function', 'ArchivalMedia must be exported from src/index.js');
      assert.equal(typeof sdk.applyBt709Grayscale, 'function', 'applyBt709Grayscale must be exported from src/index.js');

      const px = new Uint8ClampedArray([200, 100, 50, 255]);
      sdk.applyBt709Grayscale(px, 1);
      const expectedY = Math.round(0.2126 * 200 + 0.7152 * 100 + 0.0722 * 50);
      assert.ok(Math.abs(px[0] - expectedY) <= 1 && px[0] === px[1] && px[1] === px[2], 'applyBt709Grayscale must compute BT.709 luminance');

      const archival = await discoverOfflineAsset(ctx.repoRoot, 'archival', /\.(png|jpe?g|svg)$/i);
      const preferredFile = archival.files.find((f) => /portrait/i.test(f)) ?? archival.files[0];
      const preferredRel = `assets/archival/${preferredFile}`;
      const srv = await startStaticServer(ctx.repoRoot);
      try {
        const [shotVig, shotNoVig] = await ctx.browser.withPage(srv.baseUrl, async (page) => {
          await page.waitForSelector('#fm-stage');
          await page.evaluate(async (archivalRel) => {
            const { Stage, ArchivalMedia, RenderGate } = await import('/src/index.js');
            const gate = new RenderGate();
            const stage = new Stage({ width: 1920, height: 1080, seed: 809, grainOpacity: 0, radialGlow: 0 });
            const portrait = new ArchivalMedia({
              id: 'hist_portrait',
              src: `/${archivalRel}`,
              x: 0,
              y: 0,
              width: 480,
              height: 480,
              grayscale: true,
              vignette: true,
              vignetteStrength: 0.78,
              renderGate: gate,
            });
            stage.add(portrait);
            await gate.waitForReady({ checkFonts: true, checkMedia: true, media: [portrait] });
            stage.renderFrame(document.getElementById('fm-stage').getContext('2d'), 0);
          }, preferredRel);
          ctx.assert.assertZeroConsoleErrors(page);
          const sVig = await page.screenshot();

          await page.evaluate(async (archivalRel) => {
            const { Stage, ArchivalMedia, RenderGate } = await import('/src/index.js');
            const gateNoVig = new RenderGate();
            const stageNoVig = new Stage({ width: 1920, height: 1080, seed: 809, grainOpacity: 0, radialGlow: 0 });
            const portraitNoVig = new ArchivalMedia({
              id: 'hist_portrait_no_vig',
              src: `/${archivalRel}`,
              x: 0,
              y: 0,
              width: 480,
              height: 480,
              grayscale: true,
              vignette: false,
              vignetteStrength: 0,
              renderGate: gateNoVig,
            });
            stageNoVig.add(portraitNoVig);
            await gateNoVig.waitForReady({ checkFonts: true, checkMedia: true, media: [portraitNoVig] });
            stageNoVig.renderFrame(document.getElementById('fm-stage').getContext('2d'), 0);
          }, preferredRel);
          ctx.assert.assertZeroConsoleErrors(page);
          const sNoVig = await page.screenshot();
          return [sVig, sNoVig];
        });

        const analysis = ctx.mediaProbe.analyzePngBuffer(shotVig);
        const analysisNoVig = ctx.mediaProbe.analyzePngBuffer(shotNoVig);
        ctx.assert.assertNoEdgeBleed(analysis, 4);
        // Check interior pixels are grayscale (R ~= G ~= B) and vignette darkens corners relative to no-vignette or center
        let maxSpread = 0;
        let centerLumaSum = 0;
        let centerCount = 0;
        for (let y = 510; y <= 570; y += 6) {
          for (let x = 930; x <= 990; x += 6) {
            const [r, g, b] = analysis.getPixel(x, y);
            maxSpread = Math.max(maxSpread, Math.abs(r - g), Math.abs(g - b));
            centerLumaSum += (r + g + b) / 3;
            centerCount++;
          }
        }
        assert.ok(maxSpread <= 6, `Expected grayscale archival portrait (max RGB channel spread <= 6, got ${maxSpread})`);
        const cornerPx = analysis.getPixel(725, 305);
        const cornerNoVigPx = analysisNoVig.getPixel(725, 305);
        const cornerLuma = (cornerPx[0] + cornerPx[1] + cornerPx[2]) / 3;
        const cornerNoVigLuma = (cornerNoVigPx[0] + cornerNoVigPx[1] + cornerNoVigPx[2]) / 3;
        const centerLuma = centerLumaSum / Math.max(1, centerCount);
        assert.ok(
          centerLuma > cornerLuma && cornerLuma <= cornerNoVigLuma,
          `Expected vignette darkening at corner (vig=${cornerLuma.toFixed(1)}, noVig=${cornerNoVigLuma.toFixed(1)}, center=${centerLuma.toFixed(1)})`,
        );
      } finally {
        await srv.close();
      }
    },
  },

  {
    id: 't1-w3-10',
    tier: 1,
    feature: 'W3-HIST',
    name: 'GeoMap2D + ArchivalMedia + TimelineRuler (y <= 948) pass fremion audit with zero safe-margin or overlap errors',
    timeoutMs: 120_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);
      const sdk = await loadSdk(ctx);
      assert.equal(typeof sdk.GeoMap2D, 'function', 'GeoMap2D must be exported from src/index.js');

      const maps = await discoverOfflineAsset(ctx.repoRoot, 'maps', /\.(geo)?json$|\.svg$/i);
      const archival = await discoverOfflineAsset(ctx.repoRoot, 'archival', /\.(png|jpe?g|svg)$/i);
      const sdkUrl = pathToFileURL(path.join(ctx.repoRoot, 'src', 'index.js')).href;
      const mapUrl = pathToFileURL(path.join(ctx.repoRoot, maps.firstRel)).href;
      const archivalUrl = pathToFileURL(path.join(ctx.repoRoot, archival.firstRel)).href;

      const scenePath = path.join(ctx.tempDir, 'w3-hist-audit-scene.js');
      const reportPath = path.join(ctx.tempDir, 'w3-hist-audit.json');

      await fs.writeFile(
        scenePath,
        `import { PALETTE, GeoMap2D, ArchivalMedia, TimelineRuler } from ${JSON.stringify(sdkUrl)};

export const id = 'w3-hist-audit';
export const width = 1920;
export const height = 1080;
export const fps = 60;
export const durationInFrames = 90;

export async function setup({ stage, timeline, renderGate }) {
  const map = new GeoMap2D({
    id: 'hist_map_audit',
    src: ${JSON.stringify(mapUrl)},
    projection: 'equirectangular',
    x: -220,
    y: -40,
    width: 720,
    height: 400,
    landStroke: PALETTE.inkMuted,
    borderColor: PALETTE.inkMuted,
    strokeWidth: 1.8,
    routeProgress: 0,
    routes: [{ id: 'trade_sea', points: [{ lon: -30, lat: 15 }, { lon: 80, lat: 25 }], color: PALETTE.accentAmber }],
    markers: [{ id: 'hub', lon: 25, lat: 20, label: 'Thương cảng'.normalize('NFC'), color: PALETTE.inkPure, radius: 5 }],
    renderGate,
  });

  const media = new ArchivalMedia({
    id: 'hist_plate_audit',
    src: ${JSON.stringify(archivalUrl)},
    grayscale: true,
    vignette: true,
    x: 420,
    y: -40,
    width: 300,
    height: 300,
    renderGate,
  });

  const ruler = new TimelineRuler({
    id: 'hist_ruler',
    timeline,
    durationSec: 1.5,
    chapters: [
      { title: 'KỶ NGUYÊN GIAO THƯƠNG', time: 0 },
      { title: 'TUYẾN ĐƯỜNG BIỂN', time: 0.75 },
    ],
  });

  stage.add(map, media);
  stage.addHud(ruler);
  timeline.to(map, { routeProgress: 1 }, { at: 0, duration: 1.0, ease: 'linear' });
}

export default { id, width, height, fps, durationInFrames, setup };
`,
        'utf8',
      );

      const res = await ctx.cli.runFremion(['audit', scenePath, '--out', reportPath]);
      assert.equal(res.code, 0, `fremion audit failed:\n${res.stderr}`);
      const report = JSON.parse(await fs.readFile(reportPath, 'utf8'));
      assert.equal(report.passed, true, `Expected VisualAuditor pass, got violations: ${JSON.stringify(report.violations)}`);
      assert.equal(report.violations.filter((v) => v.severity === 'error').length, 0);
    },
  },

  // =========================================================================
  // W3-CS: SystemArchitecture (t1-w3-11 .. t1-w3-15)
  // =========================================================================
  {
    id: 't1-w3-11',
    tier: 1,
    feature: 'W3-CS',
    name: 'SystemArchitecture renders curved Bézier packet-flow pulse traces cleanly across frames',
    timeoutMs: 90_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);
      const sdk = await loadSdk(ctx);
      assert.equal(typeof sdk.SystemArchitecture, 'function', 'SystemArchitecture must be exported from src/index.js');
      assert.ok(Array.isArray(sdk.SYSTEM_ARCH_MODES) && sdk.SYSTEM_ARCH_MODES.includes('architecture'));
      assert.equal(typeof sdk.buildConnectorCubic, 'function');
      assert.equal(typeof sdk.evaluatePacketPulse, 'function');

      const seg = sdk.buildConnectorCubic({ x: -100, y: 0 }, { x: 100, y: 0 }, { curvature: -40 });
      assert.equal(seg.length, 4);
      const pulse = sdk.evaluatePacketPulse(seg, 0.5, { trailLength: 0.16 });
      assert.ok(pulse && Number.isFinite(pulse.point.x) && Number.isFinite(pulse.point.y));

      const nodeArch = new sdk.SystemArchitecture({
        id: 'cs_node_check',
        nodes: [{ id: 'a', label: 'A', x: -120, y: 0 }, { id: 'b', label: 'B', x: 120, y: 0 }],
        edges: [{ id: 'ab', from: 'a', to: 'b', curvature: -30 }],
        packets: [{ id: 'p_ab', edgeId: 'ab', tStart: 0, duration: 1.0 }],
      });
      assert.equal(nodeArch.getNodeById('a')?.id, 'a');
      assert.equal(nodeArch.getEdgeSegment('ab')?.length, 4);

      const srv = await startStaticServer(ctx.repoRoot);
      try {
        const [shot0, shotMid] = await ctx.browser.withPage(srv.baseUrl, async (page) => {
          await page.waitForSelector('#fm-stage');
          await page.evaluate(async () => {
            const { Stage, Timeline, SystemArchitecture, PALETTE } = await import('/src/index.js');
            await document.fonts.ready;
            const stage = new Stage({ width: 1920, height: 1080, seed: 811, grainOpacity: 0 });
            const tl = new Timeline({ fps: 60, duration: 2 });
            tl.registerRoot(stage.root);

            const arch = new SystemArchitecture({
              id: 'cs_packet_flow',
              mode: 'architecture',
              x: 0,
              y: 0,
              width: 1000,
              height: 460,
              nodes: [
                { id: 'client', label: 'Client', x: -340, y: 0 },
                { id: 'router', label: 'Gateway', x: 0, y: -90 },
                { id: 'worker', label: 'Worker', x: 340, y: 0 },
              ],
              edges: [
                { id: 'e1', from: 'client', to: 'router', curvature: -40, color: PALETTE.accentSlate },
                { id: 'e2', from: 'router', to: 'worker', curvature: 40, color: PALETTE.accentAmber },
              ],
              packets: [
                { id: 'p1', edgeId: 'e1', tStart: 0, duration: 1.0, color: PALETTE.accentSlate },
                { id: 'p2', edgeId: 'e2', tStart: 0, duration: 1.0, color: PALETTE.accentAmber },
              ],
              drawProgress: 0,
            });
            stage.add(arch);
            tl.to(arch, { drawProgress: 1 }, { at: 0, duration: 1.0, ease: 'linear' });
            tl.bake();
            window.__csStage = stage;
            window.__csTl = tl;
          });

          await page.evaluate(() => {
            window.__csTl.evaluateFrame(0);
            window.__csStage.renderFrame(document.getElementById('fm-stage').getContext('2d'), 0);
          });
          const s0 = await page.screenshot();

          await page.evaluate(() => {
            window.__csTl.evaluateFrame(30);
            window.__csStage.renderFrame(document.getElementById('fm-stage').getContext('2d'), 0.5);
          });
          const sMid = await page.screenshot();
          ctx.assert.assertZeroConsoleErrors(page);
          return [s0, sMid];
        });

        assert.notEqual(Buffer.compare(shot0, shotMid), 0, 'Packet pulse trace must advance along curved Bézier edge');
        const analysis = ctx.mediaProbe.analyzePngBuffer(shotMid);
        ctx.assert.assertNoEdgeBleed(analysis, 4);
        ctx.assert.assertWcagContrast(
          analysis.measureContrast({ x: 420, y: 260, width: 1080, height: 560 }),
          3.0,
          'SystemArchitecture packet flow contrast',
        );
      } finally {
        await srv.close();
      }
    },
  },

  {
    id: 't1-w3-12',
    tier: 1,
    feature: 'W3-CS',
    name: 'SystemArchitecture FSM diagram supports NFC Vietnamese state labels and self-loop transitions',
    timeoutMs: 90_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);
      const sdk = await loadSdk(ctx);
      assert.equal(typeof sdk.SystemArchitecture, 'function', 'SystemArchitecture must be exported from src/index.js');

      const { SystemArchitecture, PALETTE } = sdk;
      const fsm = new SystemArchitecture({
        id: 'cs_fsm',
        mode: 'fsm',
        x: 0,
        y: 0,
        width: 960,
        height: 440,
        nodes: [
          { id: 'init', label: 'Khởi tạo'.normalize('NFD'), x: -300, y: 0, shape: 'circle', initial: true },
          { id: 'run', label: 'Đang xử lý'.normalize('NFD'), x: 0, y: 0, shape: 'circle' },
          { id: 'done', label: 'Hoàn tất'.normalize('NFD'), x: 300, y: 0, shape: 'circle', accepting: true },
        ],
        edges: [
          { id: 'e_start', from: 'init', to: 'run', label: 'bắt đầu'.normalize('NFD') },
          { id: 'e_loop', from: 'run', to: 'run', label: 'lặp'.normalize('NFD'), color: PALETTE.accentAmber },
          { id: 'e_done', from: 'run', to: 'done', label: 'xong'.normalize('NFD'), color: PALETTE.accentSlate },
        ],
      });
      assertFinitePositiveBounds(fsm.getLocalBounds(), 'SystemArchitecture FSM bounds');
      assert.equal(fsm.getNodeById('init')?.label, 'Khởi tạo'.normalize('NFC'), 'FSM node label must normalize NFD to NFC');
      assert.equal(fsm.edges[0]?.label, 'bắt đầu'.normalize('NFC'), 'FSM edge label must normalize NFD to NFC');

      const srv = await startStaticServer(ctx.repoRoot);
      try {
        const shot = await ctx.browser.withPage(srv.baseUrl, async (page) => {
          await page.waitForSelector('#fm-stage');
          await page.evaluate(async () => {
            const { Stage, SystemArchitecture, PALETTE } = await import('/src/index.js');
            await document.fonts.ready;
            const stage = new Stage({ width: 1920, height: 1080, seed: 812 });
            const diag = new SystemArchitecture({
              id: 'cs_fsm_browser',
              mode: 'fsm',
              x: 0,
              y: 0,
              width: 960,
              height: 440,
              nodes: [
                { id: 'init', label: 'Khởi tạo', x: -300, y: 0, shape: 'circle', initial: true },
                { id: 'run', label: 'Đang xử lý', x: 0, y: 0, shape: 'circle' },
                { id: 'done', label: 'Hoàn tất', x: 300, y: 0, shape: 'circle', accepting: true },
              ],
              edges: [
                { id: 'e_start', from: 'init', to: 'run', label: 'bắt đầu' },
                { id: 'e_loop', from: 'run', to: 'run', label: 'lặp', color: PALETTE.accentAmber },
                { id: 'e_done', from: 'run', to: 'done', label: 'xong', color: PALETTE.accentSlate },
              ],
            });
            stage.add(diag);
            stage.renderFrame(document.getElementById('fm-stage').getContext('2d'), 0);
          });
          ctx.assert.assertZeroConsoleErrors(page);
          return page.screenshot();
        });

        ctx.assert.assertNoEdgeBleed(ctx.mediaProbe.analyzePngBuffer(shot), 4);
      } finally {
        await srv.close();
      }
    },
  },

  {
    id: 't1-w3-13',
    tier: 1,
    feature: 'W3-CS',
    name: 'SystemArchitecture JetBrains Mono memory/Turing tape moves head deterministically (document.fonts.check)',
    timeoutMs: 90_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);
      const sdk = await loadSdk(ctx);
      assert.equal(typeof sdk.SystemArchitecture, 'function', 'SystemArchitecture must be exported from src/index.js');

      const srv = await startStaticServer(ctx.repoRoot);
      try {
        const { monoReady, shots } = await ctx.browser.withPage(srv.baseUrl, async (page) => {
          await page.waitForSelector('#fm-stage');
          const loaded = await page.evaluate(async () => {
            await document.fonts.load('400 24px "JetBrains Mono"', '0101_qx');
            await document.fonts.load('500 24px "JetBrains Mono"', '0101_qx');
            await document.fonts.load('400 13px "JetBrains Mono"', '0101_qx');
            await document.fonts.ready;
            const hasMono = document.fonts.check('24px "JetBrains Mono"', '0101_');

            const { Stage, Timeline, SystemArchitecture, PALETTE } = await import('/src/index.js');
            const stage = new Stage({ width: 1920, height: 1080, seed: 813, grainOpacity: 0 });
            const tl = new Timeline({ fps: 60, duration: 2 });
            tl.registerRoot(stage.root);

            const tape = new SystemArchitecture({
              id: 'cs_turing_tape',
              mode: 'tape',
              x: 0,
              y: 0,
              width: 840,
              height: 220,
              cells: ['0', '1', '1', '0', '1', '_'],
              headIndex: 0,
              headColor: PALETTE.accentAmber,
            });
            const cell0 = tape.getTapeCellPosition(0);
            if (!cell0 || !Number.isFinite(cell0.x) || cell0.width <= 0) {
              throw new Error(`Invalid getTapeCellPosition(0): ${JSON.stringify(cell0)}`);
            }
            stage.add(tape);
            tl.to(tape, { headIndex: 4, drawProgress: 1 }, { at: 0, duration: 1.0, ease: 'linear' });
            tl.bake();
            window.__tapeStage = stage;
            window.__tapeTl = tl;
            return hasMono;
          });

          const frames = [0, 30, 0];
          const captured = [];
          for (const f of frames) {
            await page.evaluate((frame) => {
              window.__tapeTl.evaluateFrame(frame);
              window.__tapeStage.renderFrame(document.getElementById('fm-stage').getContext('2d'), frame / 60);
            }, f);
            captured.push(await page.screenshot());
          }
          ctx.assert.assertZeroConsoleErrors(page);
          return { monoReady: loaded, shots: captured };
        });

        assert.equal(monoReady, true, 'Bundled JetBrains Mono font must be loaded for memory/Turing tape');
        assert.notEqual(Buffer.compare(shots[0], shots[1]), 0, 'Turing tape head movement must update pixels');
        ctx.assert.assertBufferEqualDeterministic(shots[0], shots[2], 'turing-tape-seek-0-30-0');
      } finally {
        await srv.close();
      }
    },
  },

  {
    id: 't1-w3-14',
    tier: 1,
    feature: 'W3-CS',
    name: 'SystemArchitecture Big-O complexity curves via Axes pass fremion audit',
    timeoutMs: 120_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);
      const sdk = await loadSdk(ctx);
      assert.equal(typeof sdk.SystemArchitecture, 'function', 'SystemArchitecture must be exported from src/index.js');

      const sdkUrl = pathToFileURL(path.join(ctx.repoRoot, 'src', 'index.js')).href;
      const scenePath = path.join(ctx.tempDir, 'w3-cs-bigo-audit-scene.js');
      const reportPath = path.join(ctx.tempDir, 'w3-cs-bigo-audit.json');

      await fs.writeFile(
        scenePath,
        `import { PALETTE, SystemArchitecture, TextNode } from ${JSON.stringify(sdkUrl)};

export const id = 'w3-cs-bigo-audit';
export const width = 1920;
export const height = 1080;
export const fps = 60;
export const durationInFrames = 90;

export async function setup({ stage, timeline }) {
  const hdr = new TextNode({
    id: 'bigo_title',
    text: 'Độ phức tạp Thuật toán Big-O',
    x: 0,
    y: -310,
    fontSize: 40,
    color: PALETTE.inkPure,
  });
  const bigO = new SystemArchitecture({
    id: 'cs_bigo',
    mode: 'big-o',
    x: 0,
    y: 30,
    width: 780,
    height: 380,
    curves: ['O(1)', 'O(log n)', 'O(n log n)', 'O(n^2)'],
    highlightCurve: 'O(n^2)',
    drawProgress: 0,
    activeColor: PALETTE.accentAmber,
    secondaryColor: PALETTE.accentSlate,
  });
  stage.add(hdr, bigO);
  timeline.to(bigO, { drawProgress: 1 }, { at: 0, duration: 1.0, ease: 'power3.inOut' });
}

export default { id, width, height, fps, durationInFrames, setup };
`,
        'utf8',
      );

      const res = await ctx.cli.runFremion(['audit', scenePath, '--out', reportPath]);
      assert.equal(res.code, 0, `fremion audit failed:\n${res.stderr}`);
      const report = JSON.parse(await fs.readFile(reportPath, 'utf8'));
      assert.equal(report.passed, true, `Expected VisualAuditor pass, got violations: ${JSON.stringify(report.violations)}`);
      assert.equal(report.violations.filter((v) => v.severity === 'error').length, 0);
    },
  },

  {
    id: 't1-w3-15',
    tier: 1,
    feature: 'W3-CS',
    name: 'SystemArchitecture Node hierarchy & Timeline motion-coupled SFX cues mix deterministic 48kHz stereo WAV',
    timeoutMs: 90_000,
    async run(ctx) {
      const sdk = await loadSdk(ctx);
      assert.equal(typeof sdk.SystemArchitecture, 'function', 'SystemArchitecture must be exported from src/index.js');

      const { SystemArchitecture, Node, Stage, Timeline, OfflineMixer, PALETTE } = sdk;
      const stage = new Stage({ width: 1920, height: 1080, seed: 815 });
      const tl = new Timeline({ fps: 60, duration: 2.0 });
      tl.registerRoot(stage.root);

      const sys = new SystemArchitecture({
        id: 'cs_audio_node',
        mode: 'architecture',
        x: 0,
        y: 0,
        width: 820,
        height: 380,
        nodes: [
          { id: 'in', label: 'Ingress', x: -240, y: 0 },
          { id: 'out', label: 'Commit', x: 240, y: 0 },
        ],
        edges: [{ id: 'e1', from: 'in', to: 'out', color: PALETTE.accentSlate }],
        packets: [{ id: 'p1', edgeId: 'e1', tStart: 0.2, duration: 0.9, color: PALETTE.accentSlate }],
        drawProgress: 0,
      });
      assert.ok(sys instanceof Node, 'SystemArchitecture must extend Node');
      stage.add(sys);

      sys.attachSfxCues(tl, { at: 0.2, duration: 0.9, ease: 'power3.inOut' });
      tl.to(sys, { drawProgress: 1 }, { at: 0.2, duration: 0.9, ease: 'power3.inOut', sfx: 'tick' });
      tl.sfx({ preset: 'chime', volume: 0.65, seed: 15 }, 1.15);
      tl.bake();

      const graph = tl.toAudioEventGraph();
      assert.ok(graph.sfxEvents.length >= 2, `Expected >= 2 motion-coupled SFX events, got ${graph.sfxEvents.length}`);

      const wavA = path.join(ctx.tempDir, 'cs-sfx-a.wav');
      const wavB = path.join(ctx.tempDir, 'cs-sfx-b.wav');
      const mixer = new OfflineMixer({ sampleRate: 48000 });
      await mixer.mix(tl, { outputPath: wavA });
      await mixer.mix(tl, { outputPath: wavB });

      ctx.assert.assertBufferEqualDeterministic(await fs.readFile(wavA), await fs.readFile(wavB), 'cs-sfx-wav');
      ctx.assert.assertValidWav(await ctx.mediaProbe.parseWav(wavA), {
        sampleRate: 48000,
        channels: 2,
        bitsPerSample: 16,
        nonSilent: true,
        maxClippingCount: 0,
      });
    },
  },

  // =========================================================================
  // W3-STORY: StickCharacterRig (t1-w3-16 .. t1-w3-20)
  // =========================================================================
  {
    id: 't1-w3-16',
    tier: 1,
    feature: 'W3-STORY',
    name: 'StickCharacterRig builds pure 2D Node parent-child joint hierarchy with zero 3D/mesh/WebGL',
    timeoutMs: 90_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);
      const sdk = await loadSdk(ctx);
      assert.equal(typeof sdk.StickCharacterRig, 'function', 'StickCharacterRig must be exported from src/index.js');

      const { StickCharacterRig, Node, Camera, PALETTE } = sdk;
      const rig = new StickCharacterRig({
        id: 'story_rig',
        x: 0,
        y: 0,
        height: 240,
        stroke: PALETTE.inkPure,
        accentColor: PALETTE.accentAmber,
      });
      assert.ok(rig instanceof Node, 'StickCharacterRig must extend 2D Node');
      assert.ok(Array.isArray(rig.children) && rig.children.length > 0, 'StickCharacterRig must maintain a hierarchical Node joint tree');
      assert.ok(rig.joints && rig.joints.pelvis && rig.joints.torso && rig.joints.head && rig.joints.handR, 'StickCharacterRig must expose this.joints hierarchy');
      const joints = rig.getJointPositions();
      assert.equal(Object.keys(joints).length, 15, 'Expected 15 resolved rig joints');
      for (const [jName, jp] of Object.entries(joints)) {
        assert.ok(jp && Number.isFinite(jp.x) && Number.isFinite(jp.y), `Joint ${jName} must be finite: ${JSON.stringify(jp)}`);
      }
      assertFinitePositiveBounds(rig.getLocalBounds(), 'StickCharacterRig.getLocalBounds');
      assertFinitePositiveBounds(rig.getWorldBounds(), 'StickCharacterRig.getWorldBounds');
      assertFinitePositiveBounds(rig.getScreenBounds(new Camera(), 1920, 1080, 0), 'StickCharacterRig.getScreenBounds');

      const srv = await startStaticServer(ctx.repoRoot);
      try {
        const { glRequested, hasThreeGlobal, shot } = await ctx.browser.withPage(srv.baseUrl, async (page) => {
          await page.waitForSelector('#fm-stage');
          const info = await page.evaluate(async () => {
            let webglUsed = false;
            const origGetContext = HTMLCanvasElement.prototype.getContext;
            HTMLCanvasElement.prototype.getContext = function patched(type, ...args) {
              if (/webgl/i.test(String(type))) webglUsed = true;
              return origGetContext.call(this, type, ...args);
            };
            try {
              const { Stage, StickCharacterRig, PALETTE } = await import('/src/index.js');
              const stage = new Stage({ width: 1920, height: 1080, seed: 816 });
              const actor = new StickCharacterRig({
                id: 'story_rig_2d',
                x: 0,
                y: 0,
                height: 260,
                stroke: PALETTE.inkPure,
              });
              stage.add(actor);
              stage.renderFrame(document.getElementById('fm-stage').getContext('2d'), 0);
              return {
                glRequested: webglUsed,
                hasThreeGlobal: Boolean(globalThis.THREE),
              };
            } finally {
              HTMLCanvasElement.prototype.getContext = origGetContext;
            }
          });
          ctx.assert.assertZeroConsoleErrors(page);
          return { ...info, shot: await page.screenshot() };
        });

        assert.equal(glRequested, false, 'StickCharacterRig must never request WebGL/3D canvas context');
        assert.equal(hasThreeGlobal, false, 'StickCharacterRig must never load Three.js');
        ctx.assert.assertNoEdgeBleed(ctx.mediaProbe.analyzePngBuffer(shot), 4);
      } finally {
        await srv.close();
      }
    },
  },

  {
    id: 't1-w3-17',
    tier: 1,
    feature: 'W3-STORY',
    name: 'StickCharacterRig supports FK joint angles and 2-bone analytical IK solver with invariant segment lengths',
    timeoutMs: 60_000,
    async run(ctx) {
      const sdk = await loadSdk(ctx);
      assert.equal(typeof sdk.StickCharacterRig, 'function', 'StickCharacterRig must be exported from src/index.js');
      assert.equal(typeof sdk.solveTwoBoneIK, 'function', 'solveTwoBoneIK must be exported from src/index.js');
      assert.ok(sdk.STICK_POSES && sdk.STICK_POSES.point && sdk.STICK_POSES.push && sdk.STICK_POSES.climb);

      // Direct module-level solveTwoBoneIK invariant bone lengths + exact target reach
      const ik = sdk.solveTwoBoneIK({ x: 0, y: 0 }, { x: 40, y: 20 }, 34, 32, 1);
      assert.ok(ik && ik.mid && ik.end && Number.isFinite(ik.angle1) && Number.isFinite(ik.angle2));
      assert.ok(Math.abs(Math.hypot(ik.mid.x, ik.mid.y) - 34) < 1e-6, 'Upper bone length must equal L1=34');
      assert.ok(Math.abs(Math.hypot(ik.end.x - ik.mid.x, ik.end.y - ik.mid.y) - 32) < 1e-6, 'Lower bone length must equal L2=32');
      assert.ok(Math.hypot(ik.end.x - 40, ik.end.y - 20) < 1e-4, 'IK end effector must reach reachable target');

      const rig = new sdk.StickCharacterRig({
        id: 'story_fk_ik',
        x: 0,
        y: 0,
        height: 180,
        upperArmLength: 34,
        forearmLength: 32,
      });

      // Verify preset pose, partial FK pose override, and deterministic walkCycle
      assert.equal(rig.setPose('point'), rig);
      assert.equal(rig.setPose({ shoulderR: 0.6, elbowR: 0.4, hipL: -0.3 }), rig);
      assert.equal(rig.walkCycle(0.25), rig);
      assertFinitePositiveBounds(rig.getWorldBounds(), 'StickCharacterRig FK pose bounds');

      // Verify 2-bone analytical IK on right hand via setIkTarget('handR', target)
      const baseJoints = rig.getJointPositions();
      const target = { x: baseJoints.shoulderR.x + 40, y: baseJoints.shoulderR.y + 18 };
      const ret = rig.setIkTarget('handR', target);
      assert.equal(ret, rig, 'setIkTarget must return this');

      const solved = rig.getJointPositions();
      const upperLen = Math.hypot(solved.elbowR.x - solved.shoulderR.x, solved.elbowR.y - solved.shoulderR.y);
      const lowerLen = Math.hypot(solved.handR.x - solved.elbowR.x, solved.handR.y - solved.elbowR.y);
      assert.ok(Math.abs(upperLen - 34) < 1e-4, `Expected invariant upperArmLength=34, got ${upperLen}`);
      assert.ok(Math.abs(lowerLen - 32) < 1e-4, `Expected invariant forearmLength=32, got ${lowerLen}`);
      const distToTarget = Math.hypot(solved.handR.x - target.x, solved.handR.y - target.y);
      assert.ok(distToTarget < 1e-3, `Expected handR IK to reach target ${JSON.stringify(target)}, got ${JSON.stringify(solved.handR)}`);
      assertFinitePositiveBounds(rig.getWorldBounds(), 'StickCharacterRig post-IK bounds');
    },
  },

  {
    id: 't1-w3-18',
    tier: 1,
    feature: 'W3-STORY',
    name: 'StickCharacterRig composes with arcMove, squashStretch, and followThrough seek-invariantly',
    timeoutMs: 60_000,
    async run(ctx) {
      const sdk = await loadSdk(ctx);
      assert.equal(typeof sdk.StickCharacterRig, 'function', 'StickCharacterRig must be exported from src/index.js');

      const { StickCharacterRig, VectorPath, Stage, Timeline, arcMove, squashStretch, followThrough } = sdk;
      const stage = new Stage({ width: 1920, height: 1080, seed: 818 });
      const tl = new Timeline({ fps: 60, duration: 2.0 });
      tl.registerRoot(stage.root);

      const rig = new StickCharacterRig({ id: 'story_fx_rig', x: -240, y: 60, height: 220 });
      const scarf = VectorPath.circle(0, 0, 14, { fill: '#EAB308' });
      stage.add(rig, scarf);

      arcMove(tl, rig, { x: -240, y: 60 }, { x: 240, y: 60 }, 150, { at: 0, duration: 1.0 });
      squashStretch(rig, 1.35, { timeline: tl, at: 0, duration: 0.4, anchor: 'bottom' });
      followThrough(scarf, rig, { lagFrames: 4, timeline: tl });

      tl.bake();
      // Sample frame 12 (t = 0.2s = mid-squash of 0.4s duration) to verify active squashStretch deformation
      tl.evaluateFrame(12);
      const snap12 = { x: rig.x, y: rig.y, sx: rig.scaleX, sy: rig.scaleY, fx: scarf.x, fy: scarf.y };
      assert.ok(snap12.sy > 1.1, `Expected active mid-squash scaleY > 1.1 at frame 12, got ${snap12.sy}`);
      assert.ok(Math.abs(snap12.sx * snap12.sy - 1) < 1e-3, `Expected area-preserving squashStretch (sx*sy=1) at frame 12, got ${snap12.sx * snap12.sy}`);

      tl.evaluateFrame(30);
      const snap30 = { x: rig.x, y: rig.y, sx: rig.scaleX, sy: rig.scaleY, fx: scarf.x, fy: scarf.y };
      assert.ok(Number.isFinite(snap30.x) && Number.isFinite(snap30.y));
      assert.ok(Math.abs(snap30.sx * snap30.sy - 1) < 1e-3, `Expected area-preserving squashStretch (sx*sy=1) at frame 30, got ${snap30.sx * snap30.sy}`);

      tl.evaluateFrame(12);
      assert.equal(rig.x, snap12.x);
      assert.equal(rig.y, snap12.y);
      assert.equal(rig.scaleX, snap12.sx);
      assert.equal(rig.scaleY, snap12.sy);
      assert.equal(scarf.x, snap12.fx);
      assert.equal(scarf.y, snap12.fy);

      tl.evaluateFrame(0);
      tl.evaluateFrame(30);
      assert.equal(rig.x, snap30.x);
      assert.equal(rig.y, snap30.y);
      assert.equal(rig.scaleX, snap30.sx);
      assert.equal(rig.scaleY, snap30.sy);
      assert.equal(scarf.x, snap30.fx);
      assert.equal(scarf.y, snap30.fy);
    },
  },

  {
    id: 't1-w3-19',
    tier: 1,
    feature: 'W3-STORY',
    name: 'StickCharacterRig physically pushes MathExpr in #fm-math-layer with zero canvas taint',
    timeoutMs: 90_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);
      const sdk = await loadSdk(ctx);
      assert.equal(typeof sdk.StickCharacterRig, 'function', 'StickCharacterRig must be exported from src/index.js');

      const srv = await startStaticServer(ctx.repoRoot);
      try {
        const { frame0, frame45, dataUrlOk } = await ctx.browser.withPage(srv.baseUrl, async (page) => {
          await page.waitForSelector('#fm-math-layer');
          await page.evaluate(async () => {
            const { Stage, Timeline, StickCharacterRig, MathExpr, PALETTE } = await import('/src/index.js');
            await document.fonts.ready;
            const stage = new Stage({ width: 1920, height: 1080, seed: 819, grainOpacity: 0 });
            const tl = new Timeline({ fps: 60, duration: 2.0 });
            tl.registerRoot(stage.root);

            const rig = new StickCharacterRig({
              id: 'story_pusher',
              x: -360,
              y: 40,
              height: 220,
              pose: 'push',
              stroke: PALETTE.inkPure,
            });
            const expr = new MathExpr({
              id: 'pushed_eq',
              latex: 'F = m \\cdot a',
              x: -180,
              y: 40,
              fontSize: 52,
              color: PALETTE.accentAmber,
            });
            stage.add(rig, expr);

            rig.pushNode(tl, expr, 260, { at: 0, duration: 1.0, ease: 'power3.inOut' });
            tl.bake();
            window.__pushStage = stage;
            window.__pushTl = tl;
            window.__pushRig = rig;
          });

          const readState = (frame) =>
            page.evaluate((f) => {
              window.__pushTl.evaluateFrame(f);
              const canvas = document.getElementById('fm-stage');
              window.__pushStage.renderFrame(canvas.getContext('2d'), f / 60);
              const mathNode = document.querySelector('#fm-math-layer .fm-math-node');
              const r = mathNode?.getBoundingClientRect();
              let urlLen = 0;
              try {
                urlLen = canvas.toDataURL('image/png').length;
              } catch {
                urlLen = -1;
              }
              return {
                rigX: window.__pushRig.x,
                mathLeft: r ? r.left : NaN,
                urlLen,
              };
            }, frame);

          const f0 = await readState(0);
          const f45 = await readState(45);
          ctx.assert.assertZeroConsoleErrors(page);
          return { frame0: f0, frame45: f45, dataUrlOk: f0.urlLen > 100 && f45.urlLen > 100 };
        });

        assert.equal(dataUrlOk, true, 'Canvas2D must remain untainted by #fm-math-layer DOM rendering');
        assert.ok(frame45.rigX > frame0.rigX + 50, `Expected rig to move right (${frame0.rigX} -> ${frame45.rigX})`);
        assert.ok(
          Number.isFinite(frame0.mathLeft) && Number.isFinite(frame45.mathLeft) && frame45.mathLeft > frame0.mathLeft + 50,
          `Expected pushed MathExpr DOM rect.left to advance (${frame0.mathLeft} -> ${frame45.mathLeft})`,
        );
      } finally {
        await srv.close();
      }
    },
  },

  {
    id: 't1-w3-20',
    tier: 1,
    feature: 'W3-STORY',
    name: 'StickCharacterRig climbs Axes curve & passes fremion audit (>= 60% negative space, contrast >= 3.0)',
    timeoutMs: 120_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);
      const sdk = await loadSdk(ctx);
      assert.equal(typeof sdk.StickCharacterRig, 'function', 'StickCharacterRig must be exported from src/index.js');

      const sdkUrl = pathToFileURL(path.join(ctx.repoRoot, 'src', 'index.js')).href;
      const scenePath = path.join(ctx.tempDir, 'w3-story-climb-audit-scene.js');
      const reportPath = path.join(ctx.tempDir, 'w3-story-climb-audit.json');

      await fs.writeFile(
        scenePath,
        `import { PALETTE, Axes, StickCharacterRig } from ${JSON.stringify(sdkUrl)};

export const id = 'w3-story-climb-audit';
export const width = 1920;
export const height = 1080;
export const fps = 60;
export const durationInFrames = 90;

export async function setup({ stage, timeline }) {
  const axes = new Axes({
    id: 'climb_axes',
    x: -60,
    y: 40,
    width: 680,
    height: 360,
    xRange: [0, 4, 1],
    yRange: [0, 8, 2],
  });
  axes.plot((x) => 0.5 * x * x, { stroke: PALETTE.accentSlate, strokeWidth: 4 });

  const startPt = axes.c2p(2, 0.5);

  const rig = new StickCharacterRig({
    id: 'climb_rig',
    x: axes.x + startPt.x,
    y: axes.y + startPt.y - 90,
    height: 150,
    stroke: PALETTE.inkPure,
    accentColor: PALETTE.accentAmber,
    meta: { allowOverlap: true },
  });

  stage.add(axes, rig);
  rig.climbAxes(timeline, axes, 2, 0.5, 6.5, { at: 0, duration: 1.2 });
}

export default { id, width, height, fps, durationInFrames, setup };
`,
        'utf8',
      );

      const res = await ctx.cli.runFremion(['audit', scenePath, '--out', reportPath]);
      assert.equal(res.code, 0, `fremion audit failed:\n${res.stderr}`);
      const report = JSON.parse(await fs.readFile(reportPath, 'utf8'));
      assert.equal(report.passed, true, `Expected VisualAuditor pass, got violations: ${JSON.stringify(report.violations)}`);
      assert.equal(report.violations.filter((v) => v.severity === 'error').length, 0);
      assert.ok(report.metrics.minNegativeSpaceRatio >= 0.60, `Expected >= 60% negative space, got ${report.metrics.minNegativeSpaceRatio}`);
      assert.ok(report.metrics.minContrast >= 3.0, `Expected minContrast >= 3.0, got ${report.metrics.minContrast}`);
    },
  },
];

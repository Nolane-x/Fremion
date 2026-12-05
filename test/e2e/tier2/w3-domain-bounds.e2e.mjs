import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { requireToolchain } from '../lib/toolchain.mjs';

async function loadSdk(ctx) {
  return import(pathToFileURL(path.join(ctx.repoRoot, 'src', 'index.js')).href);
}

async function assertFremionBinPresent(ctx) {
  await fs.access(path.join(ctx.repoRoot, 'bin', 'fremion.js'));
}

function assertFiniteBounds(box, label) {
  assert.ok(box && typeof box === 'object', `${label}: expected bounds object, got ${box}`);
  for (const key of ['x', 'y', 'width', 'height']) {
    assert.ok(
      Number.isFinite(box[key]),
      `${label}: expected finite bounds.${key}, got ${box[key]} in ${JSON.stringify(box)}`,
    );
  }
  assert.ok(box.width >= 0, `${label}: expected non-negative bounds.width, got ${box.width}`);
  assert.ok(box.height >= 0, `${label}: expected non-negative bounds.height, got ${box.height}`);
}

function createStrict2dContext(label) {
  const ops = [];
  const checkNums = (fnName, vals) => {
    for (let i = 0; i < vals.length; i++) {
      assert.ok(
        Number.isFinite(vals[i]),
        `${label}: non-finite argument #${i} (${vals[i]}) passed to ctx.${fnName}()`,
      );
    }
  };
  const noop = () => {};
  return {
    ops,
    save: noop,
    restore: noop,
    beginPath: noop,
    closePath: noop,
    stroke: noop,
    fill: noop,
    clip: noop,
    setLineDash: noop,
    scale(x, y) { checkNums('scale', [x, y]); ops.push(['scale', x, y]); },
    rotate(a) { checkNums('rotate', [a]); ops.push(['rotate', a]); },
    translate(x, y) { checkNums('translate', [x, y]); ops.push(['translate', x, y]); },
    transform(a, b, c, d, e, f) { checkNums('transform', [a, b, c, d, e, f]); },
    setTransform(a, b, c, d, e, f) {
      if (typeof a === 'number') checkNums('setTransform', [a, b, c, d, e, f]);
    },
    moveTo(x, y) { checkNums('moveTo', [x, y]); ops.push(['moveTo', x, y]); },
    lineTo(x, y) { checkNums('lineTo', [x, y]); ops.push(['lineTo', x, y]); },
    quadraticCurveTo(cpx, cpy, x, y) { checkNums('quadraticCurveTo', [cpx, cpy, x, y]); },
    bezierCurveTo(cp1x, cp1y, cp2x, cp2y, x, y) {
      checkNums('bezierCurveTo', [cp1x, cp1y, cp2x, cp2y, x, y]);
    },
    arc(x, y, r, sa, ea) { checkNums('arc', [x, y, r, sa, ea]); },
    arcTo(x1, y1, x2, y2, r) { checkNums('arcTo', [x1, y1, x2, y2, r]); },
    ellipse(x, y, rx, ry, rot, sa, ea) { checkNums('ellipse', [x, y, rx, ry, rot, sa, ea]); },
    rect(x, y, w, h) { checkNums('rect', [x, y, w, h]); },
    roundRect(x, y, w, h, radii = 0) {
      checkNums('roundRect', [x, y, w, h]);
      if (typeof radii === 'number') checkNums('roundRect.radii', [radii]);
      else if (Array.isArray(radii)) {
        for (const r of radii) {
          if (typeof r === 'number') checkNums('roundRect.radii', [r]);
          else if (r && typeof r === 'object') checkNums('roundRect.radii', [r.x, r.y]);
        }
      }
    },
    fillRect(x, y, w, h) { checkNums('fillRect', [x, y, w, h]); ops.push(['fillRect', x, y, w, h]); },
    strokeRect(x, y, w, h) { checkNums('strokeRect', [x, y, w, h]); },
    clearRect(x, y, w, h) { checkNums('clearRect', [x, y, w, h]); },
    fillText(_t, x, y) { checkNums('fillText', [x, y]); ops.push(['fillText', x, y]); },
    strokeText(_t, x, y) { checkNums('strokeText', [x, y]); },
    measureText(t) { return { width: String(t ?? '').length * 8 }; },
    drawImage() {},
    createLinearGradient() { return { addColorStop: noop }; },
    createRadialGradient() { return { addColorStop: noop }; },
    getImageData(_x, _y, w, h) { return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }; },
    putImageData: noop,
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    strokeStyle: '#F5F5F7',
    fillStyle: '#F5F5F7',
    font: '16px sans-serif',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    shadowColor: 'transparent',
    shadowBlur: 0,
  };
}

async function startEphemeralServer(handler) {
  const server = http.createServer(handler);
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
  // =========================================================================
  // W3-FIN: DataSeries (T2-W3-01 .. T2-W3-05)
  // =========================================================================
  {
    id: 'T2-W3-01',
    tier: 2,
    feature: 'W3-FIN',
    name: 'DataSeries rejects malformed OHLC (high < low, NaN) and handles empty / single-point boundary without NaN',
    async run(ctx) {
      const { DataSeries, computeOhlcStats } = await loadSdk(ctx);
      assert.equal(typeof DataSeries, 'function', 'DataSeries must be exported from src/index.js');
      assert.equal(typeof computeOhlcStats, 'function', 'computeOhlcStats must be exported from src/index.js');

      // Empty dataset must render clean empty Axes with zero NaNs and return zero-count stats
      const emptyStats = computeOhlcStats([]);
      assert.deepEqual(emptyStats, {
        count: 0,
        minLow: null,
        maxHigh: null,
        startOpen: null,
        endClose: null,
        totalReturnPct: 0,
      });
      const emptySeries = new DataSeries({ mode: 'candlestick', data: [], width: 640, height: 320 });
      assertFiniteBounds(emptySeries.getLocalBounds(), 'empty DataSeries');
      emptySeries.draw(createStrict2dContext('empty DataSeries'), 0);

      // Single-point dataset must render/bound cleanly without 0/0 NaN
      const single = new DataSeries({
        mode: 'candlestick',
        data: [{ x: 0, open: 100, high: 105, low: 98, close: 102 }],
        width: 640,
        height: 320,
      });
      assertFiniteBounds(single.getLocalBounds(), 'single-point DataSeries');
      single.draw(createStrict2dContext('single-point DataSeries'), 0);

      // Malformed OHLC: high < low, high < max(open,close), low > min(open,close) must throw RangeError
      for (const badCandle of [
        { x: 0, open: 100, high: 95, low: 102, close: 99 },
        { x: 0, open: 100, high: 101, low: 95, close: 105 },
        { x: 0, open: 100, high: 110, low: 102, close: 105 },
      ]) {
        assert.throws(
          () =>
            new DataSeries({
              mode: 'candlestick',
              data: [badCandle, { x: 1, open: 99, high: 105, low: 97, close: 104 }],
              width: 640,
              height: 320,
            }),
          RangeError,
        );
      }

      // Non-finite NaN / Infinity OHLC fields must throw RangeError
      for (const badBar of [
        { x: 0, open: NaN, high: 105, low: 95, close: 100 },
        { x: 0, open: 100, high: Infinity, low: 95, close: 100 },
        { x: 0, open: 100, high: 105, low: -Infinity, close: 100 },
      ]) {
        assert.throws(
          () =>
            new DataSeries({
              mode: 'candlestick',
              data: [badBar, { x: 1, open: 100, high: 105, low: 95, close: 101 }],
              width: 640,
              height: 320,
            }),
          RangeError,
        );
      }
    },
  },

  {
    id: 'T2-W3-02',
    tier: 2,
    feature: 'W3-FIN',
    name: 'DataSeries handles flat price (high === low === open === close) without 0/0 NaN and rejects negative log-scale & compounding bounds',
    async run(ctx) {
      const { DataSeries, Camera, evaluateCompounding } = await loadSdk(ctx);
      assert.equal(typeof DataSeries, 'function', 'DataSeries must be exported from src/index.js');

      const flatSeries = new DataSeries({
        mode: 'candlestick',
        data: [
          { x: 0, open: 100, high: 100, low: 100, close: 100 },
          { x: 1, open: 100, high: 100, low: 100, close: 100 },
          { x: 2, open: 100, high: 100, low: 100, close: 100 },
        ],
        width: 640,
        height: 320,
      });
      const cam = new Camera();
      assertFiniteBounds(flatSeries.getLocalBounds(), 'flat DataSeries local');
      assertFiniteBounds(flatSeries.getWorldBounds(), 'flat DataSeries world');
      assertFiniteBounds(flatSeries.getScreenBounds(cam, 1920, 1080, 0), 'flat DataSeries screen');
      flatSeries.draw(createStrict2dContext('flat DataSeries'), 0);

      for (const badYRange of [
        [0, 100],
        [-10, 100],
      ]) {
        assert.throws(
          () =>
            new DataSeries({
              mode: 'compounding',
              yScale: 'log',
              yRange: badYRange,
              data: { principal: 100, rate: 0.08, years: 10, compoundingsPerPeriod: 1 },
              width: 640,
              height: 320,
            }),
          RangeError,
        );
      }

      assert.throws(() => evaluateCompounding(-1, 0.08, 5), RangeError);
      assert.throws(() => evaluateCompounding(100, 0.08, 5, 0), RangeError);
      assert.throws(() => evaluateCompounding(100, -1.5, 5, 1), RangeError);
    },
  },

  {
    id: 'T2-W3-03',
    tier: 2,
    feature: 'W3-FIN',
    name: 'DataSeries parallel supply/demand curves return null equilibrium without NaN and r=0 compounding renders flat line cleanly',
    async run(ctx) {
      const { DataSeries, solveSupplyDemandEquilibrium } = await loadSdk(ctx);
      assert.equal(typeof DataSeries, 'function', 'DataSeries must be exported from src/index.js');

      const parallelSupply = [{ x: 0, y: 10 }, { x: 10, y: 30 }];
      const parallelDemand = [{ x: 0, y: 25 }, { x: 10, y: 45 }];
      assert.equal(solveSupplyDemandEquilibrium(parallelSupply, parallelDemand), null);

      const parallelEq = new DataSeries({
        mode: 'supply-demand',
        data: {
          supply: parallelSupply,
          demand: parallelDemand,
        },
        xRange: [0, 10, 2],
        yRange: [0, 50, 10],
        width: 640,
        height: 320,
      });
      assertFiniteBounds(parallelEq.getLocalBounds(), 'parallel supply/demand');
      parallelEq.draw(createStrict2dContext('parallel supply/demand'), 0);
      assert.equal(parallelEq.getEquilibrium(), null, 'Parallel supply/demand equilibrium must be null');

      const zeroRate = new DataSeries({
        mode: 'compounding',
        data: { principal: 100, rate: 0, years: 12, compoundingsPerPeriod: 12 },
        width: 640,
        height: 320,
      });
      assertFiniteBounds(zeroRate.getLocalBounds(), 'r=0 compounding');
      zeroRate.draw(createStrict2dContext('r=0 compounding'), 0);
    },
  },

  {
    id: 'T2-W3-04',
    tier: 2,
    feature: 'W3-FIN',
    name: 'DataSeries 500-bar OHLC dataset and out-of-range drawProgress clamping (-0.5, 1.5) render deterministically without edge bleed',
    timeoutMs: 120_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);
      await assertFremionBinPresent(ctx);

      const { DataSeries, createPrng } = await loadSdk(ctx);
      assert.equal(typeof DataSeries, 'function', 'DataSeries must be exported from src/index.js');

      const prng = createPrng(42042);
      const bars = [];
      let price = 100;
      for (let i = 0; i < 500; i++) {
        const delta = (prng.next() - 0.48) * 3.0;
        const open = Number(price.toFixed(2));
        const close = Number(Math.max(10, price + delta).toFixed(2));
        const wickUp = prng.next() * 2.0;
        const wickDown = prng.next() * 2.0;
        const high = Number((Math.max(open, close) + wickUp).toFixed(2));
        const low = Number(Math.max(1, Math.min(open, close) - wickDown).toFixed(2));
        bars.push({ x: i, open, high, low, close });
        price = close;
      }

      const ds = new DataSeries({ mode: 'candlestick', data: bars, width: 960, height: 480, drawProgress: -0.5 });
      assertFiniteBounds(ds.getLocalBounds(), '500-bar DataSeries');

      const importUrl = pathToFileURL(path.join(ctx.repoRoot, 'src', 'index.js')).href;
      const makeScene = async (fileName, progressVal) => {
        const scenePath = path.join(ctx.tempDir, fileName);
        await fs.writeFile(
          scenePath,
          `import { PALETTE, DataSeries } from ${JSON.stringify(importUrl)};
export const id = 't2-w3-04-500bars';
export const width = 1920;
export const height = 1080;
export const fps = 60;
export const durationInFrames = 10;
const BARS = ${JSON.stringify(bars)};
export async function setup(ctx) {
  ctx.stage.add(new DataSeries({
    id: 'ds_500',
    mode: 'candlestick',
    data: BARS,
    x: 0,
    y: 0,
    width: 960,
    height: 480,
    drawProgress: ${progressVal},
    bullColor: PALETTE.accentAmber,
    bearColor: PALETTE.accentCoral,
  }));
}
export default { id, width, height, fps, durationInFrames, setup };
`,
          'utf8',
        );
        return scenePath;
      };

      const sceneNeg = await makeScene('ds-neg.mjs', -0.5);
      const sceneZero = await makeScene('ds-zero.mjs', 0);
      const sceneOver = await makeScene('ds-over.mjs', 1.5);
      const sceneOne = await makeScene('ds-one.mjs', 1.0);

      const pngNeg = path.join(ctx.tempDir, 'ds-neg.png');
      const pngZero = path.join(ctx.tempDir, 'ds-zero.png');
      const pngOver = path.join(ctx.tempDir, 'ds-over.png');
      const pngOne = path.join(ctx.tempDir, 'ds-one.png');

      for (const [sp, out] of [
        [sceneNeg, pngNeg],
        [sceneZero, pngZero],
        [sceneOver, pngOver],
        [sceneOne, pngOne],
      ]) {
        const res = await ctx.cli.runFremion(['thumbnail', sp, '--frame', '0', '--out', out]);
        assert.equal(res.code, 0, `DataSeries 500-bar thumbnail failed:\n${res.stderr}`);
      }

      const [bufNeg, bufZero, bufOver, bufOne] = await Promise.all([
        fs.readFile(pngNeg),
        fs.readFile(pngZero),
        fs.readFile(pngOver),
        fs.readFile(pngOne),
      ]);
      ctx.assert.assertBufferEqualDeterministic(bufNeg, bufZero, 'DataSeries progress=-0.5 clamps to 0');
      ctx.assert.assertBufferEqualDeterministic(bufOver, bufOne, 'DataSeries progress=1.5 clamps to 1');
      ctx.assert.assertNoEdgeBleed(ctx.mediaProbe.analyzePngBuffer(bufOver), 4);
    },
  },

  {
    id: 'T2-W3-05',
    tier: 2,
    feature: 'W3-FIN',
    name: 'DataSeries rejects width/height <= 0 and triggers VisualAuditor accent-budget violation when >2 accents used',
    timeoutMs: 90_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);
      await assertFremionBinPresent(ctx);

      const { DataSeries, Timeline } = await loadSdk(ctx);
      assert.equal(typeof DataSeries, 'function', 'DataSeries must be exported from src/index.js');

      const sampleData = [
        { x: 0, open: 100, high: 110, low: 95, close: 105 },
        { x: 1, open: 105, high: 112, low: 100, close: 108 },
      ];
      assert.throws(() => new DataSeries({ mode: 'candlestick', data: sampleData, width: 0, height: 300 }), RangeError);
      assert.throws(() => new DataSeries({ mode: 'candlestick', data: sampleData, width: 600, height: -20 }), RangeError);
      assert.throws(() => new DataSeries({ mode: 'unknown-mode', data: sampleData, width: 600, height: 300 }), RangeError);
      assert.throws(() => new DataSeries({ mode: 'candlestick', data: 'bad-payload', width: 600, height: 300 }), TypeError);

      const dsValid = new DataSeries({ mode: 'candlestick', data: sampleData, width: 600, height: 300 });
      const tlBad = new Timeline({ fps: 60, duration: 2 });
      assert.throws(() => dsValid.attachSfxCues(tlBad, { ease: 'not.an.easing' }), Error);

      const importUrl = pathToFileURL(path.join(ctx.repoRoot, 'src', 'index.js')).href;
      const scenePath = path.join(ctx.tempDir, 'ds-accent-budget-violation.mjs');
      await fs.writeFile(
        scenePath,
        `import { PALETTE, DataSeries, TextNode } from ${JSON.stringify(importUrl)};
export const id = 't2-w3-05-accent-budget';
export const width = 1920;
export const height = 1080;
export const fps = 60;
export const durationInFrames = 30;
export async function setup(ctx) {
  ctx.stage.add(
    new DataSeries({
      id: 'ds_2accents',
      mode: 'candlestick',
      data: [
        { x: 0, open: 100, high: 110, low: 95, close: 105 },
        { x: 1, open: 105, high: 108, low: 92, close: 94 },
      ],
      x: 0,
      y: 40,
      width: 640,
      height: 320,
      bullColor: PALETTE.accentAmber,
      bearColor: PALETTE.accentCoral,
      secondaryColor: PALETTE.accentAmber,
    }),
    new TextNode({
      id: 'ds_extra_accent_1',
      text: 'Chuỗi phụ 1',
      x: -420,
      y: -260,
      fontSize: 32,
      color: PALETTE.accentSlate,
    }),
    new TextNode({
      id: 'ds_extra_accent_2',
      text: 'Chuỗi phụ 2',
      x: 420,
      y: -260,
      fontSize: 32,
      color: PALETTE.accentTeal,
    }),
  );
}
export default { id, width, height, fps, durationInFrames, setup };
`,
        'utf8',
      );

      const reportPath = path.join(ctx.tempDir, 'ds-accent-report.json');
      const res = await ctx.cli.runFremion(['audit', scenePath, '--out', reportPath]);
      assert.notEqual(res.code, 0, 'Expected fremion audit to fail on >2 chromatic accents');
      const report = JSON.parse(await fs.readFile(reportPath, 'utf8'));
      assert.equal(report.passed, false);
      assert.ok(
        report.violations.some((v) => v.rule === 'accent-budget' && v.severity === 'error'),
        `Expected accent-budget error violation, got ${JSON.stringify(report.violations)}`,
      );
    },
  },

  // =========================================================================
  // W3-HIST: GeoMap2D + ArchivalMedia + TimelineRuler (T2-W3-06 .. T2-W3-10)
  // =========================================================================
  {
    id: 'T2-W3-06',
    tier: 2,
    feature: 'W3-HIST',
    name: 'GeoMap2D fails loudly on missing or corrupt offline map asset and malformed GeoJSON (Law 2)',
    timeoutMs: 90_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);
      const { GeoMap2D, RenderGate } = await loadSdk(ctx);
      assert.equal(typeof GeoMap2D, 'function', 'GeoMap2D must be exported from src/index.js');

      // Malformed GeoJSON object passed directly must fail explicitly
      assert.throws(
        () => new GeoMap2D({ data: { type: 'NotGeoJson', features: null }, width: 800, height: 440 }),
        Error,
      );

      // Remote http:// and https:// URLs are forbidden by GeoMap2D (zero network calls)
      for (const remoteUrl of ['https://example.com/map.geojson', 'http://127.0.0.1:9999/map.geojson']) {
        assert.throws(
          () => new GeoMap2D({ src: remoteUrl, width: 800, height: 440 }),
          Error,
          `GeoMap2D must synchronously reject remote URL: ${remoteUrl}`,
        );
      }

      // Missing & corrupt local files in Node must cancel RenderGate & reject whenReady()
      const missingLocalPath = path.join(ctx.tempDir, 'missing-local-map.geojson');
      const corruptLocalPath = path.join(ctx.tempDir, 'corrupt-local-map.geojson');
      await fs.writeFile(corruptLocalPath, '{ corrupt geojson', 'utf8');
      for (const badLocal of [missingLocalPath, corruptLocalPath]) {
        const nodeGate = new RenderGate();
        const nodeMap = new GeoMap2D({ src: badLocal, width: 800, height: 440, renderGate: nodeGate });
        const settled = await Promise.allSettled([
          nodeGate.waitForReady({ checkFonts: false, checkMedia: false }),
          nodeMap.whenReady(),
        ]);
        assert.ok(
          settled.some((s) => s.status === 'rejected'),
          `Expected Node GeoMap2D to reject loudly for "${badLocal}"`,
        );
      }

      // Missing / corrupt relative map assets over local Studio-like HTTP in Browser must fail RenderGate loudly
      const srv = await startEphemeralServer(async (req, res) => {
        const reqPath = decodeURIComponent((req.url || '/').split('?')[0]);
        if (reqPath === '/corrupt.geojson') {
          res.writeHead(200, { 'content-type': 'application/geo+json; charset=utf-8' });
          res.end('{ corrupt geojson');
          return;
        }
        if (reqPath === '/' || reqPath === '/index.html') {
          res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
          res.end('<!doctype html><html><body><canvas id="fm-stage" width="1920" height="1080"></canvas></body></html>');
          return;
        }
        if (reqPath.startsWith('/src/') || reqPath.startsWith('/assets/katex/')) {
          try {
            const rel = reqPath.replace(/^\/+/, '');
            const full = path.resolve(ctx.repoRoot, rel);
            if (!full.startsWith(path.resolve(ctx.repoRoot) + path.sep)) {
              res.writeHead(403);
              res.end('Forbidden');
              return;
            }
            const code = await fs.readFile(full);
            const ext = path.extname(full).toLowerCase();
            const ct = ext === '.css' ? 'text/css; charset=utf-8'
              : ext === '.woff2' ? 'font/woff2'
              : 'application/javascript; charset=utf-8';
            res.writeHead(200, { 'content-type': ct });
            res.end(code);
            return;
          } catch {
            res.writeHead(404);
            res.end('Not found');
            return;
          }
        }
        res.writeHead(404);
        res.end('Missing asset');
      });

      try {
        await ctx.browser.withPage(srv.baseUrl, async (page) => {
          for (const badRel of ['/missing-map.geojson', '/corrupt.geojson']) {
            const outcome = await page.evaluate(async (relPath) => {
              const { GeoMap2D: GM, RenderGate: RG } = await import('/src/index.js');
              const gate = new RG();
              const map = new GM({ src: relPath, width: 800, height: 440, renderGate: gate });
              const settled = await Promise.allSettled([
                gate.waitForReady({ checkFonts: false, checkMedia: false }),
                map.whenReady(),
              ]);
              return { rejected: settled.some((s) => s.status === 'rejected') };
            }, badRel);
            assert.equal(outcome.rejected, true, `Expected Browser GeoMap2D to reject loudly for "${badRel}"`);
          }
        });
      } finally {
        await srv.close();
      }
    },
  },

  {
    id: 'T2-W3-07',
    tier: 2,
    feature: 'W3-HIST',
    name: 'GeoMap2D Mercator projection clamps polar latitudes (lat = ±90°) and antimeridian (lon = ±180°) without Infinity/NaN',
    async run(ctx) {
      const { GeoMap2D, Camera, projectGeoCoord } = await loadSdk(ctx);
      assert.equal(typeof GeoMap2D, 'function', 'GeoMap2D must be exported from src/index.js');

      const polarGeo = {
        type: 'FeatureCollection',
        features: [
          {
            type: 'Feature',
            properties: { name: 'Polar & Antimeridian' },
            geometry: {
              type: 'Polygon',
              coordinates: [
                [
                  [-180, -90],
                  [180, -90],
                  [180, 90],
                  [-180, 90],
                  [-180, -90],
                ],
              ],
            },
          },
        ],
      };

      const map = new GeoMap2D({
        projection: 'mercator',
        data: polarGeo,
        width: 960,
        height: 540,
      });

      const cam = new Camera();
      assertFiniteBounds(map.getLocalBounds(), 'GeoMap2D Mercator polar local');
      assertFiniteBounds(map.getWorldBounds(), 'GeoMap2D Mercator polar world');
      assertFiniteBounds(map.getScreenBounds(cam, 1920, 1080, 0), 'GeoMap2D Mercator polar screen');
      map.draw(createStrict2dContext('GeoMap2D Mercator polar'), 0);

      for (const [lon, lat] of [
        [-180, -90],
        [180, 90],
        [0, 90],
        [0, -90],
      ]) {
        const pt = map.project(lon, lat);
        assert.ok(
          pt && Number.isFinite(pt.x) && Number.isFinite(pt.y),
          `Expected finite Mercator projection at (${lon}, ${lat}), got ${JSON.stringify(pt)}`,
        );
      }
      const p90 = projectGeoCoord(0, 90, { projection: 'mercator', width: 960, height: 540 });
      const pClamped = projectGeoCoord(0, 85.05112878, { projection: 'mercator', width: 960, height: 540 });
      assert.ok(Math.abs(p90.y - pClamped.y) < 1e-6, 'Mercator must clamp lat=90 to ±85.05112878°');

      assert.throws(() => new GeoMap2D({ projection: 'albers' }), RangeError);
      assert.throws(() => new GeoMap2D({ width: 0, height: 400 }), RangeError);
      assert.throws(() => new GeoMap2D({ bounds: { minLon: 10, maxLon: -10, minLat: 0, maxLat: 10 } }), RangeError);
      assert.throws(() => new GeoMap2D({ graticuleStep: 0 }), RangeError);
      assert.throws(() => map.project(NaN, 10), RangeError);
    },
  },

  {
    id: 'T2-W3-08',
    tier: 2,
    feature: 'W3-HIST',
    name: 'GeoMap2D handles empty GeoJSON, degenerate 0-length route, and antimeridian-crossing SLERP routes without NaN',
    async run(ctx) {
      const { GeoMap2D, VectorPath, greatCircleWaypoints } = await loadSdk(ctx);
      assert.equal(typeof GeoMap2D, 'function', 'GeoMap2D must be exported from src/index.js');

      const emptyGeo = { type: 'FeatureCollection', features: [] };
      const map = new GeoMap2D({
        projection: 'equirectangular',
        data: emptyGeo,
        routes: [
          {
            id: 'degenerate_route',
            points: [
              { lon: 105.85, lat: 21.03 },
              { lon: 105.85, lat: 21.03 },
            ],
          },
          {
            id: 'antimeridian_route',
            points: [
              { lon: 170, lat: 20 },
              { lon: -170, lat: 20 },
            ],
            geodesic: true,
          },
        ],
        routeProgress: 0.5,
        width: 800,
        height: 440,
      });

      assertFiniteBounds(map.getLocalBounds(), 'empty GeoMap2D');
      map.draw(createStrict2dContext('empty GeoMap2D'), 0);

      const waypoints = greatCircleWaypoints({ lon: 170, lat: 20 }, { lon: -170, lat: 20 }, 16);
      assert.equal(waypoints.length, 17);
      for (const wp of waypoints) {
        assert.ok(Number.isFinite(wp.lon) && Number.isFinite(wp.lat), `Expected finite SLERP waypoint, got ${JSON.stringify(wp)}`);
      }

      // Verify degenerate 0-length route via VectorPath.subcurve
      const zeroPath = VectorPath.line(10, 20, 10, 20);
      const sub = zeroPath.subcurve(0, 1, { byArcLength: true });
      assertFiniteBounds(sub.getLocalBounds(), 'degenerate 0-length VectorPath.subcurve');
    },
  },

  {
    id: 'T2-W3-09',
    tier: 2,
    feature: 'W3-HIST',
    name: 'ArchivalMedia missing image fails loudly via RenderGate with zero external HTTP calls',
    timeoutMs: 90_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);
      const { ArchivalMedia, RenderGate } = await loadSdk(ctx);
      assert.equal(typeof ArchivalMedia, 'function', 'ArchivalMedia must be exported from src/index.js');

      // Node strictOffline & strictAsset contracts (while preserving default non-throwing Node behavior)
      assert.throws(
        () => new ArchivalMedia({ src: 'https://example.com/plate.png', strictOffline: true }),
        Error,
      );
      const defaultMissing = new ArchivalMedia({
        src: path.join(ctx.tempDir, 'nonexistent-default.png'),
        width: 320,
        height: 240,
      });
      await defaultMissing.whenReady();

      const strictGate = new RenderGate();
      const strictMissing = new ArchivalMedia({
        src: path.join(ctx.tempDir, 'nonexistent-strict.png'),
        strictAsset: true,
        width: 320,
        height: 240,
        renderGate: strictGate,
      });
      const nodeSettled = await Promise.allSettled([
        strictGate.waitForReady({ checkFonts: false, checkMedia: true, media: [strictMissing] }),
        strictMissing.whenReady(),
      ]);
      assert.ok(
        nodeSettled.some((s) => s.status === 'rejected'),
        'ArchivalMedia strictAsset: true must reject whenReady / cancel RenderGate on missing local file',
      );

      const externalRequests = [];
      const srv = await startEphemeralServer(async (req, res) => {
        const urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
        if (urlPath === '/favicon.ico') {
          res.writeHead(204);
          res.end();
          return;
        }
        if (urlPath === '/' || urlPath === '/index.html') {
          res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
          res.end(`<!doctype html><html><body style="background:#060608;">
<canvas id="fm-stage" width="1920" height="1080"></canvas></body></html>`);
          return;
        }
        if (urlPath.startsWith('/src/') || urlPath.startsWith('/assets/katex/')) {
          try {
            const rel = urlPath.replace(/^\/+/, '');
            const full = path.resolve(ctx.repoRoot, rel);
            if (!full.startsWith(path.resolve(ctx.repoRoot) + path.sep)) {
              res.writeHead(403);
              res.end('Forbidden');
              return;
            }
            const code = await fs.readFile(full);
            const ext = path.extname(full).toLowerCase();
            const ct = ext === '.css' ? 'text/css; charset=utf-8'
              : ext === '.woff2' ? 'font/woff2'
              : 'application/javascript; charset=utf-8';
            res.writeHead(200, { 'content-type': ct });
            res.end(code);
            return;
          } catch {
            res.writeHead(404);
            res.end('Not found');
            return;
          }
        }
        res.writeHead(404);
        res.end('Missing archival plate');
      });

      try {
        const session = await ctx.browser.launch();
        let result;
        try {
          const { page } = session;
          page.on('Network.requestWillBeSent', (params) => {
            const reqUrl = params?.request?.url;
            if (!reqUrl || reqUrl.startsWith('data:') || reqUrl.startsWith('blob:')) return;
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
          result = await page.evaluate(async () => {
            const { ArchivalMedia: AM, RenderGate: RG } = await import('/src/index.js');
            const gate = new RG();
            const media = new AM({
              id: 'missing_plate',
              src: '/assets/archival/does-not-exist.png',
              width: 480,
              height: 360,
              renderGate: gate,
            });
            try {
              await Promise.all([
                gate.waitForReady({ checkFonts: false, checkMedia: true }),
                media.whenReady(),
              ]);
              return { rejected: false };
            } catch (err) {
              return { rejected: true, message: err?.message ?? String(err) };
            }
          });
        } finally {
          await session.close();
        }

        assert.equal(result.rejected, true, 'Expected ArchivalMedia missing image to reject RenderGate loudly');
        assert.match(result.message, /failed to load|archival|missing/i);
        assert.equal(externalRequests.length, 0, `Unexpected external HTTP calls: ${JSON.stringify(externalRequests)}`);
      } finally {
        await srv.close();
      }
    },
  },

  {
    id: 'T2-W3-10',
    tier: 2,
    feature: 'W3-HIST',
    name: 'TimelineRuler y > 948 encroachment by GeoMap2D/TextNode triggers VisualAuditor safe-margin violation',
    timeoutMs: 90_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);
      await assertFremionBinPresent(ctx);

      const { GeoMap2D, TimelineRuler } = await loadSdk(ctx);
      assert.equal(typeof GeoMap2D, 'function', 'GeoMap2D must be exported from src/index.js');
      assert.equal(typeof TimelineRuler, 'function', 'TimelineRuler must be exported from src/index.js');

      const importUrl = pathToFileURL(path.join(ctx.repoRoot, 'src', 'index.js')).href;
      const scenePath = path.join(ctx.tempDir, 'hist-ruler-safe-margin-violation.mjs');
      await fs.writeFile(
        scenePath,
        `import { PALETTE, GeoMap2D, TimelineRuler, TextNode } from ${JSON.stringify(importUrl)};
export const id = 't2-w3-10-ruler-safemargin';
export const width = 1920;
export const height = 1080;
export const fps = 60;
export const durationInFrames = 30;
const MINI_GEO = {
  type: 'FeatureCollection',
  features: [{
    type: 'Feature',
    properties: { name: 'Zone' },
    geometry: { type: 'Polygon', coordinates: [[[100, 10], [110, 10], [110, 22], [100, 22], [100, 10]]] }
  }]
};
export async function setup(ctx) {
  // GeoMap2D placed near bottom encroaching into TimelineRuler zone y > 948 (screen center y=540 + 340 + 150 = 1030)
  const map = new GeoMap2D({
    id: 'encroaching_map',
    data: MINI_GEO,
    x: -220,
    y: 340,
    width: 560,
    height: 300,
    landStroke: PALETTE.inkMuted,
  });
  // Non-overlapping TextNode (SAFE_MARGIN_ERROR_TYPES) encroaching past y = 948
  const caption = new TextNode({
    id: 'encroaching_caption',
    text: 'Chú thích lấn vùng',
    x: 420,
    y: 440,
    fontSize: 32,
    color: PALETTE.inkPure,
  });
  const ruler = new TimelineRuler({
    id: 'hud_ruler',
    durationSec: 1.0,
    chapters: [{ title: 'GIAI ĐOẠN I', time: 0 }],
  });
  ctx.stage.add(map, caption);
  ctx.stage.addHud(ruler);
}
export default { id, width, height, fps, durationInFrames, setup };
`,
        'utf8',
      );

      const reportPath = path.join(ctx.tempDir, 'hist-ruler-report.json');
      const res = await ctx.cli.runFremion(['audit', scenePath, '--out', reportPath]);
      assert.notEqual(res.code, 0, 'Expected fremion audit to fail on y > 948 safe-margin encroachment');
      const report = JSON.parse(await fs.readFile(reportPath, 'utf8'));
      assert.equal(report.passed, false);
      assert.ok(
        report.violations.some((v) => v.rule === 'safe-margin'),
        `Expected safe-margin violation when encroaching y > 948, got ${JSON.stringify(report.violations)}`,
      );
    },
  },

  // =========================================================================
  // W3-CS: SystemArchitecture (T2-W3-11 .. T2-W3-15)
  // =========================================================================
  {
    id: 'T2-W3-11',
    tier: 2,
    feature: 'W3-CS',
    name: 'SystemArchitecture handles empty graph, rejects unknown FSM node ID, and renders zero-length self-loop cleanly',
    async run(ctx) {
      const { SystemArchitecture } = await loadSdk(ctx);
      assert.equal(typeof SystemArchitecture, 'function', 'SystemArchitecture must be exported from src/index.js');

      const emptyArch = new SystemArchitecture({
        mode: 'fsm',
        nodes: [],
        edges: [],
        width: 800,
        height: 440,
      });
      assert.deepEqual(emptyArch.getLocalBounds(), { x: 0, y: 0, width: 0, height: 0 });
      emptyArch.draw(createStrict2dContext('empty SystemArchitecture'), 0);

      assert.throws(
        () =>
          new SystemArchitecture({
            mode: 'fsm',
            nodes: [{ id: 'q0', label: 'Start', x: -120, y: 0 }],
            edges: [{ from: 'q0', to: 'MISSING_NODE', label: 'bad' }],
            width: 800,
            height: 440,
          }),
        Error,
      );

      const selfLoopArch = new SystemArchitecture({
        mode: 'fsm',
        nodes: [{ id: 'q0', label: 'q₀', x: 0, y: 0, shape: 'circle' }],
        edges: [{ id: 'loop', from: 'q0', to: 'q0', label: 'loop' }],
        width: 800,
        height: 440,
      });
      assertFiniteBounds(selfLoopArch.getLocalBounds(), 'self-loop SystemArchitecture');
      const loopSeg = selfLoopArch.getEdgeSegment('loop');
      assert.equal(loopSeg?.length, 4, 'Self-loop edge must compile to 4-point cubic Bézier');
      for (const p of loopSeg) {
        assert.ok(p && Number.isFinite(p.x) && Number.isFinite(p.y));
      }
      selfLoopArch.draw(createStrict2dContext('self-loop SystemArchitecture'), 0.5);
    },
  },

  {
    id: 'T2-W3-12',
    tier: 2,
    feature: 'W3-CS',
    name: 'SystemArchitecture handles negative/out-of-bounds Turing tape headIndex, empty tape {0,0,0,0}, and cellWidth <= 0 RangeError',
    async run(ctx) {
      const { SystemArchitecture } = await loadSdk(ctx);
      assert.equal(typeof SystemArchitecture, 'function', 'SystemArchitecture must be exported from src/index.js');

      for (const headIndex of [-3, 999]) {
        const tape = new SystemArchitecture({
          mode: 'tape',
          cells: ['0', '1', '1', '0'],
          headIndex,
          width: 720,
          height: 180,
        });
        assertFiniteBounds(tape.getLocalBounds(), `tape headIndex=${headIndex}`);
        tape.draw(createStrict2dContext(`tape headIndex=${headIndex}`), 0);
      }

      // Empty tape cells: [] must return { x: 0, y: 0, width: 0, height: 0 } cleanly with zero NaN
      const emptyTape = new SystemArchitecture({
        mode: 'tape',
        cells: [],
        headIndex: 0,
        width: 720,
        height: 180,
      });
      assert.deepEqual(emptyTape.getLocalBounds(), { x: 0, y: 0, width: 0, height: 0 });
      emptyTape.draw(createStrict2dContext('empty Turing tape'), 0);

      assert.throws(() => new SystemArchitecture({ mode: 'tape', cells: ['0'], cellWidth: 0 }), RangeError);
      assert.throws(() => new SystemArchitecture({ mode: 'tape', cells: ['0'], cellHeight: -10 }), RangeError);
    },
  },

  {
    id: 'T2-W3-13',
    tier: 2,
    feature: 'W3-CS',
    name: 'SystemArchitecture Big-O asymptotes (log(n) at n <= 0) and O(2^n)/O(n!) overflow clip cleanly inside Axes without NaN',
    timeoutMs: 90_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);
      await assertFremionBinPresent(ctx);

      const { SystemArchitecture, BIG_O_FUNCTIONS } = await loadSdk(ctx);
      assert.equal(typeof SystemArchitecture, 'function', 'SystemArchitecture must be exported from src/index.js');
      assert.ok(BIG_O_FUNCTIONS && typeof BIG_O_FUNCTIONS['O(n!)'] === 'function');
      assert.equal(BIG_O_FUNCTIONS['O(n!)'](200), Infinity, 'O(n!) past 170 must return Infinity');
      assert.equal(BIG_O_FUNCTIONS['O(2^n)'](2000), Infinity, 'O(2^n) past 1023 must return Infinity');
      assert.equal(Number.isNaN(BIG_O_FUNCTIONS['O(log n)'](0)), true, 'O(log n) at n<=0 must return NaN');

      assert.throws(
        () => new SystemArchitecture({ mode: 'big-o', curves: ['O(unknown^n)'], width: 720, height: 380 }),
        Error,
      );

      const bigO = new SystemArchitecture({
        mode: 'big-o',
        curves: ['O(1)', 'O(log n)', 'O(n log n)', 'O(2^n)'],
        xRange: [-2, 16, 2],
        yRange: [0, 64, 16],
        width: 720,
        height: 380,
      });
      assertFiniteBounds(bigO.getLocalBounds(), 'Big-O SystemArchitecture');
      bigO.draw(createStrict2dContext('Big-O SystemArchitecture'), 0);

      const importUrl = pathToFileURL(path.join(ctx.repoRoot, 'src', 'index.js')).href;
      const scenePath = path.join(ctx.tempDir, 'cs-bigo-bounds.mjs');
      await fs.writeFile(
        scenePath,
        `import { PALETTE, SystemArchitecture } from ${JSON.stringify(importUrl)};
export const id = 't2-w3-13-bigo';
export const width = 1920;
export const height = 1080;
export const fps = 60;
export const durationInFrames = 10;
export async function setup(ctx) {
  ctx.stage.add(new SystemArchitecture({
    id: 'bigo_chart',
    mode: 'big-o',
    curves: ['O(1)', 'O(log n)', 'O(n log n)', 'O(2^n)'],
    xRange: [-2, 16, 2],
    yRange: [0, 64, 16],
    x: 0,
    y: 0,
    width: 720,
    height: 380,
    secondaryColor: PALETTE.accentSlate,
  }));
}
export default { id, width, height, fps, durationInFrames, setup };
`,
        'utf8',
      );

      const outPng = path.join(ctx.tempDir, 'cs-bigo.png');
      const res = await ctx.cli.runFremion(['thumbnail', scenePath, '--frame', '0', '--out', outPng]);
      assert.equal(res.code, 0, `Big-O thumbnail failed:\n${res.stderr}`);
      const analysis = await ctx.mediaProbe.analyzePng(outPng);
      ctx.assert.assertNoEdgeBleed(analysis, 4);
    },
  },

  {
    id: 'T2-W3-14',
    tier: 2,
    feature: 'W3-CS',
    name: 'SystemArchitecture packet pulse progress clamping, inactive window null, and dangling edgeId / duration <= 0 errors',
    timeoutMs: 90_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);
      await assertFremionBinPresent(ctx);

      const { SystemArchitecture, evaluatePacketPulse, buildConnectorCubic } = await loadSdk(ctx);
      assert.equal(typeof SystemArchitecture, 'function', 'SystemArchitecture must be exported from src/index.js');

      const seg = buildConnectorCubic({ x: -100, y: 0 }, { x: 100, y: 0 });
      assert.equal(evaluatePacketPulse(seg, 0.2, { tStart: 1.0, duration: 1.0 }), null, 'evaluatePacketPulse must return null when t < tStart');

      assert.throws(
        () =>
          new SystemArchitecture({
            mode: 'architecture',
            nodes: [{ id: 'a', label: 'A', x: -100, y: 0 }, { id: 'b', label: 'B', x: 100, y: 0 }],
            edges: [{ id: 'e1', from: 'a', to: 'b' }],
            packets: [{ id: 'p_bad', edgeId: 'e1', duration: 0 }],
          }),
        RangeError,
      );
      assert.throws(
        () =>
          new SystemArchitecture({
            mode: 'architecture',
            nodes: [{ id: 'a', label: 'A', x: -100, y: 0 }],
            edges: [],
            packets: [{ id: 'p_dangling', edgeId: 'MISSING_EDGE', duration: 1 }],
          }),
        Error,
      );

      const arch = new SystemArchitecture({
        mode: 'architecture',
        nodes: [
          { id: 'client', label: 'Client', x: -240, y: 0 },
          { id: 'server', label: 'Server', x: 240, y: 0 },
        ],
        edges: [{ id: 'e1', from: 'client', to: 'server' }],
        packets: [{ id: 'p1', edgeId: 'e1', progress: -0.5 }],
        width: 760,
        height: 300,
      });
      assertFiniteBounds(arch.getLocalBounds(), 'clamped packet SystemArchitecture');
      arch.draw(createStrict2dContext('packet t=-0.5'), -0.5);
      arch.draw(createStrict2dContext('packet t=999'), 999);

      const importUrl = pathToFileURL(path.join(ctx.repoRoot, 'src', 'index.js')).href;
      const makeScene = async (fileName, progressVal) => {
        const sp = path.join(ctx.tempDir, fileName);
        await fs.writeFile(
          sp,
          `import { PALETTE, SystemArchitecture } from ${JSON.stringify(importUrl)};
export const id = 't2-w3-14-packet-clamp';
export const width = 1920;
export const height = 1080;
export const fps = 60;
export const durationInFrames = 60;
export async function setup(ctx) {
  ctx.stage.add(new SystemArchitecture({
    id: 'packet_clamp',
    mode: 'architecture',
    nodes: [
      { id: 'client', label: 'Client', x: -240, y: 0 },
      { id: 'server', label: 'Server', x: 240, y: 0 },
    ],
    edges: [{ id: 'e1', from: 'client', to: 'server' }],
    packets: [{ id: 'p1', edgeId: 'e1', progress: ${progressVal}, color: PALETTE.accentAmber }],
    x: 0,
    y: 0,
    width: 760,
    height: 300,
    pulseColor: PALETTE.accentAmber,
  }));
}
export default { id, width, height, fps, durationInFrames, setup };
`,
          'utf8',
        );
        return sp;
      };

      const spNeg = await makeScene('pkt-neg.mjs', -0.5);
      const spZero = await makeScene('pkt-zero.mjs', 0);
      const spOver = await makeScene('pkt-over.mjs', 1.5);
      const spOne = await makeScene('pkt-one.mjs', 1.0);

      const outNeg = path.join(ctx.tempDir, 'pkt-neg.png');
      const outZero = path.join(ctx.tempDir, 'pkt-zero.png');
      const outOver = path.join(ctx.tempDir, 'pkt-over.png');
      const outOne = path.join(ctx.tempDir, 'pkt-one.png');

      for (const [sp, out] of [
        [spNeg, outNeg],
        [spZero, outZero],
        [spOver, outOver],
        [spOne, outOne],
      ]) {
        const res = await ctx.cli.runFremion(['thumbnail', sp, '--frame', '0', '--out', out]);
        assert.equal(res.code, 0, `Packet thumbnail failed:\n${res.stderr}`);
      }

      ctx.assert.assertBufferEqualDeterministic(await fs.readFile(outNeg), await fs.readFile(outZero), 'packet progress -0.5 clamps to 0');
      ctx.assert.assertBufferEqualDeterministic(await fs.readFile(outOver), await fs.readFile(outOne), 'packet progress 1.5 clamps to 1');
    },
  },

  {
    id: 'T2-W3-15',
    tier: 2,
    feature: 'W3-CS',
    name: 'SystemArchitecture normalizes Vietnamese FSM labels to NFC without Georgia and triggers VisualAuditor overlap detection',
    timeoutMs: 90_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);
      await assertFremionBinPresent(ctx);

      const { SystemArchitecture, Timeline, TYPOGRAPHY } = await loadSdk(ctx);
      assert.equal(typeof SystemArchitecture, 'function', 'SystemArchitecture must be exported from src/index.js');
      assert.equal(/georgia/i.test(JSON.stringify(TYPOGRAPHY)), false);
      assert.throws(() => new SystemArchitecture({ mode: 'bad-mode' }), RangeError);

      const rawLabel = 'Trạng thái khởi tạo — Đang xử lý';
      const nfdLabel = rawLabel.normalize('NFD');
      const nfcLabel = rawLabel.normalize('NFC');

      const fsm = new SystemArchitecture({
        mode: 'fsm',
        nodes: [
          { id: 's0', label: nfdLabel, x: -160, y: 0 },
          { id: 's1', label: 'Hoàn tất'.normalize('NFD'), x: 160, y: 0 },
        ],
        edges: [{ id: 'e01', from: 's0', to: 's1', label: 'Chuyển'.normalize('NFD') }],
        width: 720,
        height: 280,
      });
      assertFiniteBounds(fsm.getLocalBounds(), 'NFC Vietnamese SystemArchitecture');

      const serialized = JSON.stringify(fsm.nodes ?? []);
      assert.equal(serialized.includes(nfcLabel), true, 'Expected SystemArchitecture node labels normalized to NFC');
      assert.equal(fsm.edges[0].label, 'Chuyển'.normalize('NFC'), 'Expected SystemArchitecture edge label normalized to NFC');
      assert.throws(() => fsm.attachSfxCues(new Timeline({ fps: 60, duration: 2 }), { ease: 'bad.ease' }), Error);

      const importUrl = pathToFileURL(path.join(ctx.repoRoot, 'src', 'index.js')).href;
      const scenePath = path.join(ctx.tempDir, 'cs-overlap-violation.mjs');
      await fs.writeFile(
        scenePath,
        `import { PALETTE, SystemArchitecture, TextNode } from ${JSON.stringify(importUrl)};
export const id = 't2-w3-15-overlap';
export const width = 1920;
export const height = 1080;
export const fps = 60;
export const durationInFrames = 30;
export async function setup(ctx) {
  ctx.stage.add(
    new SystemArchitecture({
      id: 'fsm_diagram',
      mode: 'fsm',
      nodes: [
        { id: 's0', label: ${JSON.stringify(nfcLabel)}, x: -160, y: 0 },
        { id: 's1', label: 'Hoàn tất', x: 160, y: 0 },
      ],
      edges: [{ from: 's0', to: 's1', label: 'Chuyển' }],
      x: 0,
      y: 0,
      width: 720,
      height: 280,
    }),
    new TextNode({
      id: 'colliding_label',
      text: 'Nhãn đè lên biểu đồ FSM',
      x: 0,
      y: 0,
      fontSize: 40,
      color: PALETTE.inkPure,
    }),
  );
}
export default { id, width, height, fps, durationInFrames, setup };
`,
        'utf8',
      );

      const reportPath = path.join(ctx.tempDir, 'cs-overlap-report.json');
      const res = await ctx.cli.runFremion(['audit', scenePath, '--out', reportPath]);
      assert.notEqual(res.code, 0, 'Expected fremion audit to fail on FSM/TextNode overlap');
      const report = JSON.parse(await fs.readFile(reportPath, 'utf8'));
      assert.equal(report.passed, false);
      assert.ok(
        report.violations.some((v) => v.rule === 'overlap' && v.severity === 'error'),
        `Expected overlap error violation, got ${JSON.stringify(report.violations)}`,
      );
    },
  },

  // =========================================================================
  // W3-STORY: StickCharacterRig (T2-W3-16 .. T2-W3-20)
  // =========================================================================
  {
    id: 'T2-W3-16',
    tier: 2,
    feature: 'W3-STORY',
    name: 'StickCharacterRig clamps unreachable IK targets (distance > L1 + L2) and zero-distance singularities without NaN',
    async run(ctx) {
      const { StickCharacterRig, solveTwoBoneIK } = await loadSdk(ctx);
      assert.equal(typeof StickCharacterRig, 'function', 'StickCharacterRig must be exported from src/index.js');
      assert.equal(typeof solveTwoBoneIK, 'function', 'solveTwoBoneIK must be exported from src/index.js');

      // Direct solveTwoBoneIK clamping: over-reach, zero-distance with L1!==L2, zero-distance with L1===L2
      for (const [root, target, l1, l2] of [
        [{ x: 0, y: 0 }, { x: 5000, y: -5000 }, 45, 40],
        [{ x: 10, y: 20 }, { x: 10, y: 20 }, 45, 40],
        [{ x: 0, y: 0 }, { x: 0, y: 0 }, 40, 40],
      ]) {
        const res = solveTwoBoneIK(root, target, l1, l2, 1);
        assert.ok(Number.isFinite(res.mid.x) && Number.isFinite(res.mid.y));
        assert.ok(Number.isFinite(res.end.x) && Number.isFinite(res.end.y));
        assert.ok(Number.isFinite(res.angle1) && Number.isFinite(res.angle2));
        const d1 = Math.hypot(res.mid.x - root.x, res.mid.y - root.y);
        const d2 = Math.hypot(res.end.x - res.mid.x, res.end.y - res.mid.y);
        assert.ok(Math.abs(d1 - l1) < 1e-4, `Expected exact L1=${l1}, got ${d1}`);
        assert.ok(Math.abs(d2 - l2) < 1e-4, `Expected exact L2=${l2}, got ${d2}`);
      }

      assert.throws(() => solveTwoBoneIK({ x: 0, y: 0 }, { x: 10, y: 10 }, 0, 40), RangeError);
      assert.throws(() => solveTwoBoneIK({ x: NaN, y: 0 }, { x: 10, y: 10 }, 30, 30), RangeError);

      const rig = new StickCharacterRig({
        id: 'ik_bounds_rig',
        x: 0,
        y: 0,
        upperArmLength: 45,
        forearmLength: 40,
        thighLength: 55,
        shinLength: 50,
      });

      assert.throws(() => rig.setIkTarget('rightArm', { x: 0, y: 0 }), RangeError);
      assert.throws(() => rig.setPose('unknown-pose'), RangeError);

      for (const farOrZero of [{ x: 5000, y: -5000 }, { x: 0, y: 0 }]) {
        rig.setIkTarget('handR', farOrZero);
        const joints = rig.getJointPositions();
        for (const [jName, jp] of Object.entries(joints)) {
          assert.ok(Number.isFinite(jp.x) && Number.isFinite(jp.y), `Non-finite joint ${jName}: ${JSON.stringify(jp)}`);
        }
        const dUpper = Math.hypot(joints.elbowR.x - joints.shoulderR.x, joints.elbowR.y - joints.shoulderR.y);
        const dLower = Math.hypot(joints.handR.x - joints.elbowR.x, joints.handR.y - joints.elbowR.y);
        assert.ok(Math.abs(dUpper - 45) < 1e-4, `Expected invariant upperArmLength=45, got ${dUpper}`);
        assert.ok(Math.abs(dLower - 40) < 1e-4, `Expected invariant forearmLength=40, got ${dLower}`);
      }

      assertFiniteBounds(rig.getLocalBounds(), 'IK clamped StickCharacterRig local');
      assertFiniteBounds(rig.getWorldBounds(), 'IK clamped StickCharacterRig world');
      rig.draw(createStrict2dContext('IK clamped StickCharacterRig'), 0);
    },
  },

  {
    id: 'T2-W3-17',
    tier: 2,
    feature: 'W3-STORY',
    name: 'StickCharacterRig rejects zero/negative dimensions (RangeError) and bounds extreme squashStretch values cleanly',
    async run(ctx) {
      const { StickCharacterRig, squashStretch, Camera } = await loadSdk(ctx);
      assert.equal(typeof StickCharacterRig, 'function', 'StickCharacterRig must be exported from src/index.js');

      assert.throws(() => new StickCharacterRig({ height: 0 }), RangeError);
      assert.throws(() => new StickCharacterRig({ headRadius: -5 }), RangeError);
      assert.throws(() => new StickCharacterRig({ torsoLength: 0 }), RangeError);
      assert.throws(() => new StickCharacterRig({ upperArmLength: 0 }), RangeError);
      assert.throws(() => new StickCharacterRig({ forearmLength: -15 }), RangeError);

      const rig = new StickCharacterRig({ id: 'squash_rig', x: 0, y: 0 });
      const cam = new Camera();
      for (const stretch of [0, 10]) {
        squashStretch(rig, stretch);
        assert.ok(Number.isFinite(rig.scaleX) && rig.scaleX > 0, `Expected positive finite scaleX for stretch=${stretch}, got ${rig.scaleX}`);
        assert.ok(Number.isFinite(rig.scaleY) && rig.scaleY > 0, `Expected positive finite scaleY for stretch=${stretch}, got ${rig.scaleY}`);
        assertFiniteBounds(rig.getWorldBounds(), `squashStretch=${stretch} world`);
        assertFiniteBounds(rig.getScreenBounds(cam, 1920, 1080, 0), `squashStretch=${stretch} screen`);
      }
    },
  },

  {
    id: 'T2-W3-18',
    tier: 2,
    feature: 'W3-STORY',
    name: 'StickCharacterRig non-linear seek invariance (0 -> 119 -> 45 -> 0 -> 119) with arcMove and followThrough',
    timeoutMs: 150_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);
      await assertFremionBinPresent(ctx);

      const { StickCharacterRig } = await loadSdk(ctx);
      assert.equal(typeof StickCharacterRig, 'function', 'StickCharacterRig must be exported from src/index.js');

      const importUrl = pathToFileURL(path.join(ctx.repoRoot, 'src', 'index.js')).href;
      const scenePath = path.join(ctx.tempDir, 'story-seek-scene.mjs');
      await fs.writeFile(
        scenePath,
        `import { PALETTE, StickCharacterRig, VectorPath, arcMove, followThrough, squashStretch } from ${JSON.stringify(importUrl)};
export const id = 't2-w3-18-rig-seek';
export const width = 1920;
export const height = 1080;
export const fps = 60;
export const durationInFrames = 120;
export async function setup(ctx) {
  const rig = new StickCharacterRig({
    id: 'actor_rig',
    x: -300,
    y: 120,
    stroke: PALETTE.inkPure,
    accentColor: PALETTE.accentAmber,
    showAccentBand: true,
  });
  const prop = VectorPath.circle(12, { id: 'follower_prop', x: -300, y: 120, fill: PALETTE.accentAmber });
  ctx.stage.add(rig, prop);
  arcMove(ctx.timeline, rig, { x: -300, y: 120 }, { x: 300, y: 120 }, 110, { at: 0, duration: 1.8 });
  squashStretch(rig, 1.25, { at: 0.2, duration: 0.5, timeline: ctx.timeline });
  followThrough(prop, rig, { at: 0, duration: 1.8, timeline: ctx.timeline, lagFrames: 6 });
}
export default { id, width, height, fps, durationInFrames, setup };
`,
        'utf8',
      );

      const seq = [
        [0, 'f0_a.png'],
        [119, 'f119_a.png'],
        [45, 'f45.png'],
        [0, 'f0_b.png'],
        [119, 'f119_b.png'],
      ];
      const bufs = new Map();
      for (const [frame, outName] of seq) {
        const outPath = path.join(ctx.tempDir, outName);
        const res = await ctx.cli.runFremion(['thumbnail', scenePath, '--frame', String(frame), '--out', outPath]);
        assert.equal(res.code, 0, `StickCharacterRig thumbnail frame ${frame} failed:\n${res.stderr}`);
        bufs.set(outName, await fs.readFile(outPath));
      }

      ctx.assert.assertBufferEqualDeterministic(bufs.get('f0_a.png'), bufs.get('f0_b.png'), 'StickCharacterRig frame 0 seek invariance');
      ctx.assert.assertBufferEqualDeterministic(bufs.get('f119_a.png'), bufs.get('f119_b.png'), 'StickCharacterRig frame 119 seek invariance');
      assert.notEqual(
        Buffer.compare(bufs.get('f0_a.png'), bufs.get('f119_a.png')),
        0,
        'Expected StickCharacterRig frame 0 and frame 119 to differ under arcMove',
      );
    },
  },

  {
    id: 'T2-W3-19',
    tier: 2,
    feature: 'W3-STORY',
    name: 'StickCharacterRig is pure 2D Node hierarchy with finite 2D affine transforms and zero 3D/mesh/WebGL usage',
    timeoutMs: 90_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);
      const { StickCharacterRig, Node } = await loadSdk(ctx);
      assert.equal(typeof StickCharacterRig, 'function', 'StickCharacterRig must be exported from src/index.js');

      const rig = new StickCharacterRig({ id: 'pure_2d_rig', x: 40, y: 20 });
      assert.ok(rig instanceof Node, 'StickCharacterRig must extend Node');
      assert.ok(Array.isArray(rig.children) && rig.children.length > 0, 'StickCharacterRig must have hierarchical 2D joint children');

      const mat = rig.getWorldMatrix();
      assert.equal(mat.length, 6, 'Expected 2D 6-element affine transform matrix');
      for (const v of mat) {
        assert.ok(Number.isFinite(v), `Non-finite 2D affine element: ${v}`);
      }

      const srv = await startEphemeralServer(async (req, res) => {
        const urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
        if (urlPath === '/favicon.ico') {
          res.writeHead(204);
          res.end();
          return;
        }
        if (urlPath === '/' || urlPath === '/index.html') {
          res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
          res.end('<!doctype html><html><body style="background:#060608;"><canvas id="fm-stage" width="1920" height="1080"></canvas><div id="fm-math-layer"></div></body></html>');
          return;
        }
        if (urlPath.startsWith('/src/') || urlPath.startsWith('/assets/katex/')) {
          try {
            const rel = urlPath.replace(/^\/+/, '');
            const full = path.resolve(ctx.repoRoot, rel);
            if (!full.startsWith(path.resolve(ctx.repoRoot) + path.sep)) {
              res.writeHead(403);
              res.end('Forbidden');
              return;
            }
            const code = await fs.readFile(full);
            const ext = path.extname(full).toLowerCase();
            const ct = ext === '.css' ? 'text/css; charset=utf-8'
              : ext === '.woff2' ? 'font/woff2'
              : 'application/javascript; charset=utf-8';
            res.writeHead(200, { 'content-type': ct });
            res.end(code);
            return;
          } catch {
            res.writeHead(404);
            res.end('Not found');
            return;
          }
        }
        res.writeHead(404);
        res.end('Not found');
      });

      try {
        const webglCheck = await ctx.browser.withPage(srv.baseUrl, async (page) => {
          await page.waitForSelector('#fm-stage');
          const info = await page.evaluate(async () => {
            let webglCalls = 0;
            const origGetContext = HTMLCanvasElement.prototype.getContext;
            HTMLCanvasElement.prototype.getContext = function patched(type, ...args) {
              if (String(type).toLowerCase().includes('webgl')) webglCalls++;
              return origGetContext.call(this, type, ...args);
            };
            try {
              const { Stage, StickCharacterRig: SCR, PALETTE } = await import('/src/index.js');
              const stage = new Stage({ width: 1920, height: 1080 });
              const r = new SCR({ id: 'browser_2d_rig', stroke: PALETTE.inkPure });
              stage.add(r);
              stage.renderFrame(document.getElementById('fm-stage').getContext('2d'), 0);
              return { webglCalls, hasThreeGlobal: 'THREE' in window };
            } finally {
              HTMLCanvasElement.prototype.getContext = origGetContext;
            }
          });
          ctx.assert.assertZeroConsoleErrors(page);
          return info;
        });

        assert.equal(webglCheck.webglCalls, 0, 'StickCharacterRig must never request WebGL context');
        assert.equal(webglCheck.hasThreeGlobal, false, 'StickCharacterRig must never load Three.js');
      } finally {
        await srv.close();
      }
    },
  },

  {
    id: 'T2-W3-20',
    tier: 2,
    feature: 'W3-STORY',
    name: 'StickCharacterRig rejects invalid timeline/targetNode/axesNode (TypeError) without corrupting Node parent pointers',
    async run(ctx) {
      const { StickCharacterRig, MathExpr, Axes, Stage, Timeline, PALETTE } = await loadSdk(ctx);
      assert.equal(typeof StickCharacterRig, 'function', 'StickCharacterRig must be exported from src/index.js');

      const stage = new Stage({ width: 1920, height: 1080 });
      const tl = new Timeline({ fps: 60, duration: 2 });
      const rig = new StickCharacterRig({ id: 'prop_guard_rig', x: 0, y: 0, stroke: PALETTE.inkPure });
      stage.add(rig);

      const unattachedExpr = new MathExpr({ id: 'unattached_eq', latex: 'E = mc^2' });
      const unattachedAxes = new Axes({ id: 'unattached_axes', xRange: [-2, 2, 1], yRange: [-2, 2, 1] });

      assert.throws(() => rig.pushNode(null, unattachedExpr, 100), TypeError);
      assert.throws(() => rig.pushNode(tl, null, 100), TypeError);
      assert.throws(() => rig.pushNode(tl, {}, 100), TypeError);
      assert.throws(() => rig.pushNode(tl, unattachedExpr, 100, { ease: 'bad.ease' }), Error);

      assert.throws(() => rig.climbAxes(null, unattachedAxes, 0, -1, 1), TypeError);
      assert.throws(() => rig.climbAxes(tl, null, 0, -1, 1), TypeError);
      assert.throws(() => rig.climbAxes(tl, {}, 0, -1, 1), TypeError);
      assert.throws(() => rig.climbAxes(tl, unattachedAxes, 0, -1, 1, { ease: 'bad.ease' }), Error);

      assert.equal(rig.parent, stage.root, 'StickCharacterRig parent pointer must remain intact');
      assert.equal(unattachedExpr.parent, null, 'Unattached MathExpr parent pointer must not be corrupted');
      assert.equal(unattachedAxes.parent, null, 'Unattached Axes parent pointer must not be corrupted');
      stage.renderFrame(createStrict2dContext('prop guard stage.renderFrame'), 0);
    },
  },
];

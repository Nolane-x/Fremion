import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { requireToolchain } from '../lib/toolchain.mjs';

function srcUrl(repoRoot, relPath) {
  return pathToFileURL(path.join(repoRoot, relPath)).href;
}

async function loadSdk(ctx) {
  return import(srcUrl(ctx.repoRoot, 'src/index.js'));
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
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

const HARNESS_HTML = `<!doctype html>
<html lang="vi">
<head>
  <meta charset="utf-8">
  <title>Fremion Wave 2 STEM Harness</title>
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
      const full = path.resolve(rootResolved, urlPath.replace(/^\/+/, ''));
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

function assertPositiveBounds(bounds, label) {
  assert.ok(bounds && typeof bounds === 'object', `${label}: expected bounds object`);
  for (const k of ['x', 'y', 'width', 'height']) {
    assert.ok(Number.isFinite(bounds[k]), `${label}: bounds.${k} must be finite, got ${bounds[k]}`);
  }
  assert.ok(bounds.width > 0 && bounds.height > 0, `${label}: expected positive bounds dimensions, got ${JSON.stringify(bounds)}`);
}

function countNonBgPixels(analysis, box, step = 2) {
  let count = 0;
  const x0 = Math.max(0, Math.floor(box.x));
  const y0 = Math.max(0, Math.floor(box.y));
  const x1 = Math.min(analysis.width, Math.ceil(box.x + box.width));
  const y1 = Math.min(analysis.height, Math.ceil(box.y + box.height));
  for (let y = y0; y < y1; y += step) {
    for (let x = x0; x < x1; x += step) {
      const [r, g, b] = analysis.getPixel(x, y);
      if (Math.hypot(r - 6, g - 6, b - 8) > 20) count++;
    }
  }
  return count;
}

function countAccentPixels(analysis, box, kind, step = 2) {
  let count = 0;
  const x0 = Math.max(0, Math.floor(box.x));
  const y0 = Math.max(0, Math.floor(box.y));
  const x1 = Math.min(analysis.width, Math.ceil(box.x + box.width));
  const y1 = Math.min(analysis.height, Math.ceil(box.y + box.height));
  for (let y = y0; y < y1; y += step) {
    for (let x = x0; x < x1; x += step) {
      const [r, g, b] = analysis.getPixel(x, y);
      if (kind === 'slate' && b > r + 35 && b > 120 && g > 80) count++;
      if (kind === 'amber' && r > 160 && g > 120 && b < 90) count++;
    }
  }
  return count;
}

export const tests = [
  // =========================================================================
  // W2-CHEM: Molecule2D (t1-w2-01 .. t1-w2-05)
  // =========================================================================
  {
    id: 't1-w2-01',
    tier: 1,
    feature: 'W2-CHEM',
    name: 'Molecule2D renders Lewis dot structures and all 5 bond types (single, double, triple, wedge, dash) cleanly in CDP Chrome',
    timeoutMs: 90_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);
      const sdk = await loadSdk(ctx);
      assert.equal(typeof sdk.Molecule2D, 'function', 'Molecule2D must be exported from src/index.js');
      assert.deepEqual([...sdk.BOND_TYPES], ['single', 'double', 'triple', 'wedge', 'dash']);
      assert.deepEqual([...sdk.ORBITAL_TYPES], ['s', 'p', 'sp', 'sp2', 'sp3']);

      const mol = new sdk.Molecule2D({
        id: 'mol_all_bonds',
        atoms: [
          { id: 'C1', element: 'C', x: -240, y: 0, charge: 0, lonePairs: 0 },
          { id: 'O1', element: 'O', x: -80, y: -120, charge: -1, lonePairs: 3 },
          { id: 'N1', element: 'N', x: -80, y: 120, charge: 1, lonePairs: 0 },
          { id: 'C2', element: 'C', x: 80, y: 0 },
          { id: 'C3', element: 'C', x: 240, y: 0 },
          { id: 'H1', element: 'H', x: 80, y: -130 },
          { id: 'H2', element: 'H', x: 80, y: 130 },
        ],
        bonds: [
          { from: 'C1', to: 'O1', type: 'single' },
          { from: 'C1', to: 'N1', type: 'double' },
          { from: 'C2', to: 'C3', type: 'triple' },
          { from: 'C2', to: 'H1', type: 'wedge' },
          { from: 'C2', to: 'H2', type: 'dash' },
        ],
        color: sdk.PALETTE.inkPure,
        bondColor: sdk.PALETTE.ink,
        chargeColor: sdk.PALETTE.accentAmber,
      });

      assert.ok(mol instanceof sdk.Node, 'Molecule2D must extend Node');
      assert.deepEqual(mol.getAtomPosition('C1'), { x: -240, y: 0 });
      const bondMid = mol.getBondMidpoint({ from: 'C1', to: 'O1' });
      assert.ok(bondMid && Number.isFinite(bondMid.x) && Number.isFinite(bondMid.y) && Number.isFinite(bondMid.angle));
      const cam = new sdk.Camera();
      assertPositiveBounds(mol.getLocalBounds(), 'Molecule2D.getLocalBounds');
      assertPositiveBounds(mol.getWorldBounds(), 'Molecule2D.getWorldBounds');
      assertPositiveBounds(mol.getScreenBounds(cam, 1920, 1080, 0), 'Molecule2D.getScreenBounds');

      const srv = await startStaticServer(ctx.repoRoot);
      try {
        const shot = await ctx.browser.withPage(srv.baseUrl, async (page) => {
          await page.waitForSelector('#fm-stage');
          await page.evaluate(async () => {
            const { Stage, Molecule2D, PALETTE } = await import('/src/index.js');
            const stage = new Stage({ width: 1920, height: 1080, seed: 201 });
            const m = new Molecule2D({
              id: 'mol_bonds_chrome',
              atoms: [
                { id: 'C1', element: 'C', x: -240, y: 0, charge: 0, lonePairs: 0 },
                { id: 'O1', element: 'O', x: -80, y: -120, charge: -1, lonePairs: 3 },
                { id: 'N1', element: 'N', x: -80, y: 120, charge: 1, lonePairs: 0 },
                { id: 'C2', element: 'C', x: 80, y: 0 },
                { id: 'C3', element: 'C', x: 240, y: 0 },
                { id: 'H1', element: 'H', x: 80, y: -130 },
                { id: 'H2', element: 'H', x: 80, y: 130 },
              ],
              bonds: [
                { from: 'C1', to: 'O1', type: 'single' },
                { from: 'C1', to: 'N1', type: 'double' },
                { from: 'C2', to: 'C3', type: 'triple' },
                { from: 'C2', to: 'H1', type: 'wedge' },
                { from: 'C2', to: 'H2', type: 'dash' },
              ],
              color: PALETTE.inkPure,
              bondColor: PALETTE.ink,
              chargeColor: PALETTE.accentAmber,
            });
            stage.add(m);
            stage.renderFrame(document.getElementById('fm-stage').getContext('2d'), 0);
          });
          ctx.assert.assertZeroConsoleErrors(page);
          return page.screenshot();
        });

        const analysis = ctx.mediaProbe.analyzePngBuffer(shot);
        ctx.assert.assertNoEdgeBleed(analysis, 4);
        assert.ok(countNonBgPixels(analysis, { x: 560, y: 300, width: 800, height: 480 }) > 50, 'Expected visible Molecule2D pixels');
        ctx.assert.assertWcagContrast(
          analysis.measureContrast({ x: 560, y: 300, width: 800, height: 480 }),
          3.0,
          'Molecule2D Lewis + 5 bonds',
        );
      } finally {
        await srv.close();
      }
    },
  },

  {
    id: 't1-w2-02',
    tier: 1,
    feature: 'W2-CHEM',
    name: 'Molecule2D renders hybrid orbital lobes (s, p, sp, sp2, sp3) with valid bounds and obsidian palette compliance',
    timeoutMs: 90_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);
      const sdk = await loadSdk(ctx);
      assert.equal(typeof sdk.Molecule2D, 'function', 'Molecule2D must be exported from src/index.js');

      const mol = new sdk.Molecule2D({
        id: 'mol_orbitals',
        atoms: [
          { id: 'A1', element: 'H', x: -320, y: 0 },
          { id: 'A2', element: 'B', x: -160, y: 0 },
          { id: 'A3', element: 'C', x: 0, y: 0 },
          { id: 'A4', element: 'C', x: 160, y: 0 },
          { id: 'A5', element: 'C', x: 320, y: 0 },
        ],
        orbitals: [
          { atomId: 'A1', type: 's', positiveColor: sdk.PALETTE.accentSlate },
          { atomId: 'A2', type: 'p', angle: 0, positiveColor: sdk.PALETTE.accentAmber, negativeColor: sdk.PALETTE.inkDim },
          { atomId: 'A3', type: 'sp', angle: Math.PI / 4, positiveColor: sdk.PALETTE.accentSlate, negativeColor: sdk.PALETTE.inkDim },
          { atomId: 'A4', type: 'sp2', angle: 0, positiveColor: sdk.PALETTE.accentAmber },
          { atomId: 'A5', type: 'sp3', angle: 0.2, positiveColor: sdk.PALETTE.accentSlate },
        ],
      });
      assertPositiveBounds(mol.getLocalBounds(), 'Molecule2D orbitals bounds');

      const srv = await startStaticServer(ctx.repoRoot);
      try {
        const shot = await ctx.browser.withPage(srv.baseUrl, async (page) => {
          await page.waitForSelector('#fm-stage');
          await page.evaluate(async () => {
            const { Stage, Molecule2D, PALETTE } = await import('/src/index.js');
            const stage = new Stage({ width: 1920, height: 1080, seed: 202 });
            const m = new Molecule2D({
              id: 'mol_orb_chrome',
              atoms: [
                { id: 'A1', element: 'H', x: -320, y: 0 },
                { id: 'A2', element: 'B', x: -160, y: 0 },
                { id: 'A3', element: 'C', x: 0, y: 0 },
                { id: 'A4', element: 'C', x: 160, y: 0 },
                { id: 'A5', element: 'C', x: 320, y: 0 },
              ],
              orbitals: [
                { atomId: 'A1', type: 's', positiveColor: PALETTE.accentSlate },
                { atomId: 'A2', type: 'p', angle: 0, positiveColor: PALETTE.accentAmber, negativeColor: PALETTE.inkDim },
                { atomId: 'A3', type: 'sp', angle: Math.PI / 4, positiveColor: PALETTE.accentSlate, negativeColor: PALETTE.inkDim },
                { atomId: 'A4', type: 'sp2', angle: 0, positiveColor: PALETTE.accentAmber },
                { atomId: 'A5', type: 'sp3', angle: 0.2, positiveColor: PALETTE.accentSlate },
              ],
            });
            stage.add(m);
            stage.renderFrame(document.getElementById('fm-stage').getContext('2d'), 0);
          });
          ctx.assert.assertZeroConsoleErrors(page);
          return page.screenshot();
        });

        const analysis = ctx.mediaProbe.analyzePngBuffer(shot);
        ctx.assert.assertNoEdgeBleed(analysis, 4);
        const box = { x: 460, y: 340, width: 1000, height: 400 };
        assert.ok(countAccentPixels(analysis, box, 'slate') > 10, 'Expected #60A5FA orbital lobe pixels');
        assert.ok(countAccentPixels(analysis, box, 'amber') > 10, 'Expected #EAB308 orbital lobe pixels');
        ctx.assert.assertWcagContrast(analysis.measureContrast(box), 3.0, 'Molecule2D hybrid orbital lobes');
      } finally {
        await srv.close();
      }
    },
  },

  {
    id: 't1-w2-03',
    tier: 1,
    feature: 'W2-CHEM',
    name: 'Molecule2D animates curved electron-pushing arrows via VectorPath.subcurve deterministically across frames',
    timeoutMs: 90_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);
      const sdk = await loadSdk(ctx);
      assert.equal(typeof sdk.Molecule2D, 'function', 'Molecule2D must be exported from src/index.js');

      const probeMol = new sdk.Molecule2D({
        id: 'mol_subcurve_probe',
        atoms: [
          { id: 'Nu', element: 'O', x: -200, y: 40, charge: -1, lonePairs: 3 },
          { id: 'C1', element: 'C', x: 0, y: 0 },
          { id: 'Lg', element: 'Br', x: 200, y: 40 },
        ],
        bonds: [{ from: 'C1', to: 'Lg', type: 'single' }],
        electronArrows: [
          { id: 'attack', from: { atomId: 'Nu' }, to: { atomId: 'C1' }, electrons: 2, curvature: 0.45, color: sdk.PALETTE.accentAmber },
        ],
        electronProgress: 0,
      });
      const halfSubcurve = probeMol.getElectronArrowSubcurve(0, 0.5);
      assert.ok(halfSubcurve instanceof sdk.VectorPath, 'getElectronArrowSubcurve(0, 0.5) must return a VectorPath');
      assert.ok(halfSubcurve.segments.length >= 1, 'Half-progress subcurve must have >= 1 cubic segment');

      const srv = await startStaticServer(ctx.repoRoot);
      try {
        const result = await ctx.browser.withPage(srv.baseUrl, async (page) => {
          await page.waitForSelector('#fm-stage');
          const sfxCount = await page.evaluate(async () => {
            const { Stage, Timeline, Molecule2D, PALETTE } = await import('/src/index.js');
            const stage = new Stage({ width: 1920, height: 1080, seed: 203 });
            const tl = new Timeline({ fps: 60 });
            const m = new Molecule2D({
              id: 'mol_arrow',
              atoms: [
                { id: 'Nu', element: 'O', x: -200, y: 40, charge: -1, lonePairs: 3 },
                { id: 'C1', element: 'C', x: 0, y: 0 },
                { id: 'Lg', element: 'Br', x: 200, y: 40 },
              ],
              bonds: [{ from: 'C1', to: 'Lg', type: 'single' }],
              electronArrows: [
                { id: 'attack', from: { atomId: 'Nu' }, to: { atomId: 'C1' }, electrons: 2, curvature: 0.45, color: PALETTE.accentAmber },
              ],
              drawProgress: 1,
              electronProgress: 0,
              arrowColor: PALETTE.accentAmber,
            });
            stage.add(m);
            tl.registerRoot(m);
            m.animateMechanism(tl, {
              start: 0,
              bondDuration: 0.15,
              arrowDelay: 0.05,
              arrowDuration: 0.8,
              ease: 'power3.inOut',
            });
            tl.bake();
            window.__testCtx = { stage, tl, m, ctx2d: document.getElementById('fm-stage').getContext('2d') };
            return tl.sfxEvents.length;
          });

          const out = {};
          for (const f of [0, 30, 60]) {
            await page.evaluate((frame) => {
              const { stage, tl, ctx2d } = window.__testCtx;
              tl.evaluateFrame(frame);
              stage.renderFrame(ctx2d, frame / 60);
            }, f);
            out[f] = await page.screenshot();
          }
          await page.evaluate((frame) => {
            const { stage, tl, ctx2d } = window.__testCtx;
            tl.evaluateFrame(frame);
            stage.renderFrame(ctx2d, frame / 60);
          }, 30);
          out['30b'] = await page.screenshot();
          ctx.assert.assertZeroConsoleErrors(page);
          return { out, sfxCount };
        });

        assert.ok(result.sfxCount >= 2, `Expected animateMechanism to emit >= 2 SFX cues, got ${result.sfxCount}`);
        const a0 = ctx.mediaProbe.analyzePngBuffer(result.out[0]);
        const a30 = ctx.mediaProbe.analyzePngBuffer(result.out[30]);
        const a60 = ctx.mediaProbe.analyzePngBuffer(result.out[60]);
        const box = { x: 640, y: 340, width: 640, height: 340 };
        const amber0 = countAccentPixels(a0, box, 'amber');
        const amber30 = countAccentPixels(a30, box, 'amber');
        const amber60 = countAccentPixels(a60, box, 'amber');
        assert.ok(amber0 < amber30 && amber30 < amber60,
          `Expected monotonic electron-arrow growth (${amber0} < ${amber30} < ${amber60})`);
        ctx.assert.assertBufferEqualDeterministic(result.out[30], result.out['30b'], 'Molecule2D electron-arrow seek parity');
      } finally {
        await srv.close();
      }
    },
  },

  {
    id: 't1-w2-04',
    tier: 1,
    feature: 'W2-CHEM',
    name: 'createReactionCoordinatePlot integrates reaction energy barrier over Axes with exact analytical endpoints and NFC labels',
    timeoutMs: 90_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);
      const sdk = await loadSdk(ctx);
      assert.equal(typeof sdk.Molecule2D, 'function', 'Molecule2D must be exported from src/index.js');
      assert.equal(typeof sdk.createReactionCoordinatePlot, 'function', 'createReactionCoordinatePlot must be exported from src/index.js');

      const nfdTitle = 'Giản đồ năng lượng phản ứng'.normalize('NFD');
      const rxnCheck = sdk.createReactionCoordinatePlot({
        width: 620,
        height: 360,
        reactantEnergy: 0.0,
        activationEnergy: 1.4,
        productEnergy: -0.45,
        peakCoord: 0.5,
        reactantLabel: 'Chất phản ứng'.normalize('NFD'),
        productLabel: 'Sản phẩm'.normalize('NFD'),
        transitionLabel: 'Trạng thái chuyển tiếp ‡'.normalize('NFD'),
        xLabel: 'Tiến trình phản ứng (ξ)'.normalize('NFD'),
        yLabel: 'Năng lượng tự do (G)'.normalize('NFD'),
      });
      assert.ok(rxnCheck.group instanceof sdk.Group);
      assert.ok(rxnCheck.axes instanceof sdk.Axes);
      assert.ok(rxnCheck.curve instanceof sdk.VectorPath);
      assert.ok(rxnCheck.barrierArrow instanceof sdk.VectorArrow);
      assert.ok(rxnCheck.enthalpyArrow instanceof sdk.VectorArrow);
      assert.ok(rxnCheck.marker instanceof sdk.Node);
      assert.ok(Math.abs(rxnCheck.evaluateProgress(0).energy - 0.0) < 1e-9);
      assert.ok(Math.abs(rxnCheck.evaluateProgress(0.5).energy - 1.4) < 1e-9);
      assert.ok(Math.abs(rxnCheck.evaluateProgress(1).energy - (-0.45)) < 1e-9);

      const importUrl = srcUrl(ctx.repoRoot, 'src/index.js');
      const scenePath = path.join(ctx.tempDir, 'chem-reaction-axes.mjs');
      const reportPath = path.join(ctx.tempDir, 'chem-reaction-audit.json');

      await fs.writeFile(
        scenePath,
        `import { PALETTE, Molecule2D, TextNode, createReactionCoordinatePlot } from ${JSON.stringify(importUrl)};
export const id = 't1-w2-04-chem-axes';
export const width = 1920;
export const height = 1080;
export const fps = 60;
export const durationInFrames = 30;
export async function setup(ctx) {
  const title = new TextNode({
    id: 'rxn_title',
    text: ${JSON.stringify(nfdTitle)}.normalize('NFC'),
    x: 0,
    y: -360,
    fontSize: 36,
    color: PALETTE.inkPure,
  });
  const mol = new Molecule2D({
    id: 'rxn_mol',
    x: -380,
    y: 40,
    atoms: [
      { id: 'C1', element: 'C', x: -80, y: 0 },
      { id: 'O1', element: 'O', x: 80, y: 0, lonePairs: 2 },
    ],
    bonds: [{ from: 'C1', to: 'O1', type: 'double' }],
    color: PALETTE.inkPure,
    bondColor: PALETTE.ink,
  });
  const rxn = createReactionCoordinatePlot({
    width: 620,
    height: 360,
    reactantEnergy: 0.0,
    activationEnergy: 1.4,
    productEnergy: -0.45,
    peakCoord: 0.5,
    reactionProgress: 0.5,
    curveColor: PALETTE.inkPure,
    barrierColor: PALETTE.accentAmber,
    markerColor: PALETTE.accentAmber,
  });
  rxn.group.x = 280;
  rxn.group.y = 40;
  ctx.stage.add(title, mol, rxn.group);
}
export default { id, width, height, fps, durationInFrames, setup };
`,
        'utf8',
      );

      const res = await ctx.cli.runFremion(['audit', scenePath, '--out', reportPath]);
      assert.equal(res.code, 0, `fremion audit failed:\n${res.stderr}\n${res.stdout}`);
      const report = JSON.parse(await fs.readFile(reportPath, 'utf8'));
      assert.equal(report.passed, true, `Expected audit passed=true, got ${JSON.stringify(report.violations)}`);
      assert.ok(report.metrics.minNegativeSpaceRatio >= 0.60);
    },
  },

  {
    id: 't1-w2-05',
    tier: 1,
    feature: 'W2-CHEM',
    name: 'syncStoichiometry highlights MathExpr.getPart() inside #fm-math-layer with allowOverlap HighlightBoxes and tick SFX',
    timeoutMs: 90_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);
      const sdk = await loadSdk(ctx);
      assert.equal(typeof sdk.Molecule2D, 'function', 'Molecule2D must be exported from src/index.js');
      assert.equal(typeof sdk.syncStoichiometry, 'function', 'syncStoichiometry must be exported from src/index.js');

      const srv = await startStaticServer(ctx.repoRoot);
      try {
        const result = await ctx.browser.withPage(srv.baseUrl, async (page) => {
          await page.waitForSelector('#fm-stage');
          await page.evaluate(() => document.fonts.ready);
          const info = await page.evaluate(async () => {
            const { Stage, Timeline, Molecule2D, MathExpr, syncStoichiometry, PALETTE } = await import('/src/index.js');
            const stage = new Stage({ width: 1920, height: 1080, seed: 205 });
            const tl = new Timeline({ fps: 60 });
            const mol = new Molecule2D({
              id: 'mol_stoich',
              y: -140,
              atoms: [
                { id: 'H1', element: 'H', x: -160, y: 0 },
                { id: 'H2', element: 'H', x: -60, y: 0 },
                { id: 'O1', element: 'O', x: 80, y: 0, lonePairs: 2 },
                { id: 'O2', element: 'O', x: 200, y: 0, lonePairs: 2 },
              ],
              bonds: [
                { from: 'H1', to: 'H2', type: 'single' },
                { from: 'O1', to: 'O2', type: 'double' },
              ],
              color: PALETTE.inkPure,
              bondColor: PALETTE.ink,
            });
            const expr = new MathExpr({
              id: 'stoich_eq',
              y: 160,
              fontSize: 44,
              latex: '\\htmlData{part=coeff_h2}{2}\\,\\text{H}_2 + \\text{O}_2 \\to \\htmlData{part=coeff_h2o}{2}\\,\\text{H}_2\\text{O}',
              color: PALETTE.inkPure,
            });
            stage.add(mol, expr);
            tl.registerRoot(stage.root);
            const c2d = document.getElementById('fm-stage').getContext('2d');
            stage.renderFrame(c2d, 0);

            const part = expr.getPart('coeff_h2', stage.camera, 1920, 1080, 0);
            const syncRes = syncStoichiometry(
              tl,
              expr,
              [
                { partId: 'coeff_h2', molecule: mol, coefficient: 2 },
                { partId: 'coeff_h2o', molecule: mol, coefficient: 2 },
              ],
              { stage, start: 0, stepDelay: 0.25, holdDuration: 0.55, highlightColor: PALETTE.accentAmber },
            );
            tl.bake();
            tl.evaluateFrame(20);
            stage.renderFrame(c2d, 20 / 60);

            const exprBounds = expr.getScreenBounds(stage.camera, 1920, 1080, 0);
            return {
              partBounds: part?.screenBounds ?? null,
              exprBounds,
              highlightCount: syncRes.highlights.length,
              allAllowOverlap: syncRes.highlights.every((h) => h.meta?.allowOverlap === true),
              sfxCount: syncRes.sfxCount,
              timelineSfxCount: tl.sfxEvents.length,
              foreignObjects: document.querySelectorAll('svg foreignObject').length,
              dataUrlOk: document.getElementById('fm-stage').toDataURL('image/png').startsWith('data:image/png;base64,'),
              katexCount: document.querySelectorAll('#fm-math-layer .katex').length,
            };
          });
          ctx.assert.assertZeroConsoleErrors(page);
          const shot = await page.screenshot();
          return { info, shot };
        });

        assert.equal(result.info.foreignObjects, 0, 'Expected zero <svg><foreignObject>');
        assert.equal(result.info.dataUrlOk, true, 'Canvas2D must remain untainted');
        assert.ok(result.info.katexCount >= 1, 'Expected KaTeX rendered in #fm-math-layer');
        assert.equal(result.info.highlightCount, 2, 'Expected 2 HighlightBoxes from syncStoichiometry');
        assert.equal(result.info.allAllowOverlap, true, 'syncStoichiometry HighlightBoxes must set meta.allowOverlap = true');
        assert.ok(result.info.sfxCount >= 2 && result.info.timelineSfxCount >= 2, 'Expected >= 2 stoichiometry SFX cues');
        assert.ok(result.info.partBounds && result.info.partBounds.width > 4 && result.info.partBounds.height > 8,
          `Expected valid MathExpr.getPart('coeff_h2') bounds, got ${JSON.stringify(result.info.partBounds)}`);
        const analysis = ctx.mediaProbe.analyzePngBuffer(result.shot);
        ctx.assert.assertNoEdgeBleed(analysis, 4);
      } finally {
        await srv.close();
      }
    },
  },

  // =========================================================================
  // W2-FIELD: VectorField2D (t1-w2-06 .. t1-w2-10)
  // =========================================================================
  {
    id: 't1-w2-06',
    tier: 1,
    feature: 'W2-FIELD',
    name: 'VectorField2D evaluates pure fn(x, y, t), renders magnitude-scaled arrows, and exposes valid bounds',
    timeoutMs: 90_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);
      const sdk = await loadSdk(ctx);
      assert.equal(typeof sdk.VectorField2D, 'function', 'VectorField2D must be exported from src/index.js');

      const vf = new sdk.VectorField2D({
        id: 'vf_arrows',
        width: 900,
        height: 540,
        xRange: [-3, 3],
        yRange: [-2, 2],
        fn: (x, y) => ({ vx: -y, vy: x }),
        showArrows: true,
        arrowColor: sdk.PALETTE.inkPure,
        streamColor: sdk.PALETTE.accentSlate,
      });
      assert.ok(vf instanceof sdk.Node, 'VectorField2D must extend Node');
      const cam = new sdk.Camera();
      assertPositiveBounds(vf.getLocalBounds(), 'VectorField2D.getLocalBounds');
      assertPositiveBounds(vf.getWorldBounds(), 'VectorField2D.getWorldBounds');
      assertPositiveBounds(vf.getScreenBounds(cam, 1920, 1080, 0), 'VectorField2D.getScreenBounds');

      const srv = await startStaticServer(ctx.repoRoot);
      try {
        const shot = await ctx.browser.withPage(srv.baseUrl, async (page) => {
          await page.waitForSelector('#fm-stage');
          await page.evaluate(async () => {
            const { Stage, VectorField2D, PALETTE } = await import('/src/index.js');
            const stage = new Stage({ width: 1920, height: 1080, seed: 206 });
            const field = new VectorField2D({
              id: 'vf_chrome',
              width: 900,
              height: 540,
              xRange: [-3, 3],
              yRange: [-2, 2],
              fn: (x, y) => ({ vx: x * 0.8 - y * 0.4, vy: x * 0.4 + y * 0.8 }),
              showArrows: true,
              arrowColor: PALETTE.inkPure,
              streamColor: PALETTE.accentSlate,
            });
            stage.add(field);
            stage.renderFrame(document.getElementById('fm-stage').getContext('2d'), 0);
          });
          ctx.assert.assertZeroConsoleErrors(page);
          return page.screenshot();
        });

        const analysis = ctx.mediaProbe.analyzePngBuffer(shot);
        ctx.assert.assertNoEdgeBleed(analysis, 4);
        const box = { x: 480, y: 240, width: 960, height: 600 };
        assert.ok(countNonBgPixels(analysis, box) > 80, 'Expected visible VectorField2D arrows');
        ctx.assert.assertWcagContrast(analysis.measureContrast(box), 3.0, 'VectorField2D arrows');
      } finally {
        await srv.close();
      }
    },
  },

  {
    id: 't1-w2-07',
    tier: 1,
    feature: 'W2-FIELD',
    name: 'VectorField2D integrates deterministic RK4 streamlines across multiple seed points cleanly',
    timeoutMs: 90_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);
      const sdk = await loadSdk(ctx);
      assert.equal(typeof sdk.VectorField2D, 'function', 'VectorField2D must be exported from src/index.js');
      assert.equal(typeof sdk.integrateStreamlineRK4, 'function', 'integrateStreamlineRK4 must be exported from src/index.js');

      const vfCheck = new sdk.VectorField2D({
        id: 'vf_rk4_check',
        width: 880,
        height: 520,
        xRange: [-3, 3],
        yRange: [-2, 2],
        fn: (x, y) => ({ vx: -y, vy: x }),
        showStreamlines: true,
        streamSeeds: [
          [-1.5, 0], [-0.8, 0], [0.8, 0], [1.5, 0],
          [0, -1.2], [0, 1.2],
        ],
        streamColor: sdk.PALETTE.accentSlate,
        arrowColor: sdk.PALETTE.inkPure,
      });
      const lines = vfCheck.computeStreamlines(0);
      assert.ok(Array.isArray(lines) && lines.length >= 6, `Expected >= 6 RK4 streamlines, got ${lines?.length}`);

      const srv = await startStaticServer(ctx.repoRoot);
      try {
        const shot = await ctx.browser.withPage(srv.baseUrl, async (page) => {
          await page.waitForSelector('#fm-stage');
          await page.evaluate(async () => {
            const { Stage, VectorField2D, PALETTE } = await import('/src/index.js');
            const stage = new Stage({ width: 1920, height: 1080, seed: 207 });
            const field = new VectorField2D({
              id: 'vf_rk4',
              width: 880,
              height: 520,
              xRange: [-3, 3],
              yRange: [-2, 2],
              fn: (x, y) => ({ vx: -y, vy: x }),
              showStreamlines: true,
              streamSeeds: [
                [-1.5, 0], [-0.8, 0], [0.8, 0], [1.5, 0],
                [0, -1.2], [0, 1.2],
              ],
              streamColor: PALETTE.accentSlate,
              arrowColor: PALETTE.inkPure,
            });
            stage.add(field);
            stage.renderFrame(document.getElementById('fm-stage').getContext('2d'), 0);
          });
          ctx.assert.assertZeroConsoleErrors(page);
          return page.screenshot();
        });

        const analysis = ctx.mediaProbe.analyzePngBuffer(shot);
        ctx.assert.assertNoEdgeBleed(analysis, 4);
        const box = { x: 480, y: 240, width: 960, height: 600 };
        assert.ok(countNonBgPixels(analysis, box) > 80, 'Expected visible RK4 streamline curves');
        ctx.assert.assertWcagContrast(analysis.measureContrast(box), 3.0, 'VectorField2D RK4 streamlines');
      } finally {
        await srv.close();
      }
    },
  },

  {
    id: 't1-w2-08',
    tier: 1,
    feature: 'W2-FIELD',
    name: 'VectorField2D renders scalar potential, curl, and divergence monochrome heat backdrops tuned to #060608',
    timeoutMs: 90_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);
      const sdk = await loadSdk(ctx);
      assert.equal(typeof sdk.VectorField2D, 'function', 'VectorField2D must be exported from src/index.js');
      assert.equal(typeof sdk.sampleScalarOperator, 'function', 'sampleScalarOperator must be exported from src/index.js');

      const srv = await startStaticServer(ctx.repoRoot);
      try {
        const shots = await ctx.browser.withPage(srv.baseUrl, async (page) => {
          await page.waitForSelector('#fm-stage');
          const out = {};
          for (const backdropMode of ['potential', 'curl', 'divergence']) {
            await page.evaluate(async (mode) => {
              const { Stage, VectorField2D, PALETTE } = await import('/src/index.js');
              const stage = new Stage({ width: 1920, height: 1080, seed: 208 });
              const field = new VectorField2D({
                id: `vf_${mode}`,
                width: 840,
                height: 500,
                xRange: [-2.5, 2.5],
                yRange: [-1.5, 1.5],
                fn: (x, y) => ({
                  vx: Math.sin(x) * Math.cos(y) + 0.4 * x,
                  vy: -Math.cos(x) * Math.sin(y) + 0.3 * x,
                }),
                potentialFn: (x, y) => -Math.cos(x) * Math.cos(y),
                backdropMode: mode,
                showArrows: true,
                arrowColor: PALETTE.inkPure,
                positiveColor: PALETTE.accentAmber,
                negativeColor: PALETTE.accentSlate,
              });
              stage.add(field);
              stage.renderFrame(document.getElementById('fm-stage').getContext('2d'), 0);
            }, backdropMode);
            out[backdropMode] = await page.screenshot();
          }
          ctx.assert.assertZeroConsoleErrors(page);
          return out;
        });

        for (const mode of ['potential', 'curl', 'divergence']) {
          const analysis = ctx.mediaProbe.analyzePngBuffer(shots[mode]);
          ctx.assert.assertNoEdgeBleed(analysis, 4);
        }
        assert.notEqual(Buffer.compare(shots.potential, shots.curl), 0, 'potential and curl backdrops must differ');
        assert.notEqual(Buffer.compare(shots.curl, shots.divergence), 0, 'curl and divergence backdrops must differ');
        assert.notEqual(Buffer.compare(shots.potential, shots.divergence), 0, 'potential and divergence backdrops must differ');
      } finally {
        await srv.close();
      }
    },
  },

  {
    id: 't1-w2-09',
    tier: 1,
    feature: 'W2-FIELD',
    name: 'VectorField2D time-varying field fn(x, y, t) is strictly integer-frame deterministic across non-linear seeks',
    timeoutMs: 90_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);
      const sdk = await loadSdk(ctx);
      assert.equal(typeof sdk.VectorField2D, 'function', 'VectorField2D must be exported from src/index.js');

      const importUrl = srcUrl(ctx.repoRoot, 'src/index.js');
      const scenePath = path.join(ctx.tempDir, 'vf-seek-scene.mjs');
      await fs.writeFile(
        scenePath,
        `import { PALETTE, VectorField2D } from ${JSON.stringify(importUrl)};
export const id = 't1-w2-09-vf-seek';
export const width = 1920;
export const height = 1080;
export const fps = 60;
export const durationInFrames = 200;
export async function setup(ctx) {
  const vf = new VectorField2D({
    id: 'vf_time',
    width: 900,
    height: 520,
    xRange: [-3, 3],
    yRange: [-2, 2],
    fn: (x, y, t) => ({
      vx: -y * Math.cos(t * 1.5) + 0.3 * x * Math.sin(t),
      vy: x * Math.cos(t * 1.5) - 0.3 * y * Math.sin(t),
    }),
    showArrows: true,
    showStreamlines: true,
    arrowColor: PALETTE.inkPure,
    streamColor: PALETTE.accentSlate,
  });
  ctx.stage.add(vf);
}
export default { id, width, height, fps, durationInFrames, setup };
`,
        'utf8',
      );

      const f0 = path.join(ctx.tempDir, 'vf-0.png');
      const f180a = path.join(ctx.tempDir, 'vf-180a.png');
      const f45 = path.join(ctx.tempDir, 'vf-45.png');
      const f180b = path.join(ctx.tempDir, 'vf-180b.png');
      for (const [frame, out] of [[0, f0], [180, f180a], [45, f45], [180, f180b]]) {
        const res = await ctx.cli.runFremion(['thumbnail', scenePath, '--frame', String(frame), '--out', out]);
        assert.equal(res.code, 0, `thumbnail frame ${frame} failed:\n${res.stderr}`);
      }
      const buf0 = await fs.readFile(f0);
      const buf180a = await fs.readFile(f180a);
      const buf180b = await fs.readFile(f180b);
      assert.notEqual(Buffer.compare(buf0, buf180a), 0, 'Time-varying VectorField2D must change between frame 0 and 180');
      ctx.assert.assertBufferEqualDeterministic(buf180a, buf180b, 'VectorField2D non-linear seek 0->180->45->180');
    },
  },

  {
    id: 't1-w2-10',
    tier: 1,
    feature: 'W2-FIELD',
    name: 'VectorField2D composes with Axes and NFC Vietnamese label and passes fremion audit CLI',
    timeoutMs: 90_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);
      const sdk = await loadSdk(ctx);
      assert.equal(typeof sdk.VectorField2D, 'function', 'VectorField2D must be exported from src/index.js');

      const importUrl = srcUrl(ctx.repoRoot, 'src/index.js');
      const scenePath = path.join(ctx.tempDir, 'vf-audit-scene.mjs');
      const reportPath = path.join(ctx.tempDir, 'vf-audit-report.json');
      await fs.writeFile(
        scenePath,
        `import { PALETTE, VectorField2D, TextNode } from ${JSON.stringify(importUrl)};
export const id = 't1-w2-10-vf-audit';
export const width = 1920;
export const height = 1080;
export const fps = 60;
export const durationInFrames = 30;
export async function setup(ctx) {
  const title = new TextNode({
    id: 'vf_label_vi',
    text: 'Trường vectơ xoáy'.normalize('NFC'),
    x: 0,
    y: -360,
    fontSize: 38,
    color: PALETTE.inkPure,
  });
  const vf = new VectorField2D({
    id: 'vf_main',
    y: 40,
    width: 820,
    height: 480,
    xRange: [-3, 3],
    yRange: [-2, 2],
    fn: (x, y) => ({ vx: -y, vy: x }),
    showArrows: true,
    showStreamlines: true,
    arrowColor: PALETTE.inkPure,
    streamColor: PALETTE.accentSlate,
  });
  ctx.stage.add(title, vf);
}
export default { id, width, height, fps, durationInFrames, setup };
`,
        'utf8',
      );

      const res = await ctx.cli.runFremion(['audit', scenePath, '--out', reportPath]);
      assert.equal(res.code, 0, `fremion audit failed:\n${res.stderr}\n${res.stdout}`);
      const report = JSON.parse(await fs.readFile(reportPath, 'utf8'));
      assert.equal(report.passed, true, `Expected audit passed=true, got ${JSON.stringify(report.violations)}`);
      assert.ok(report.metrics.minNegativeSpaceRatio >= 0.60);
    },
  },

  // =========================================================================
  // W2-OPTICS: WaveOptics (t1-w2-11 .. t1-w2-15)
  // =========================================================================
  {
    id: 't1-w2-11',
    tier: 1,
    feature: 'W2-OPTICS',
    name: 'WaveOptics computes analytical double-slit cos^2 interference intensity profile over Axes cleanly',
    timeoutMs: 90_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);
      const sdk = await loadSdk(ctx);
      assert.equal(typeof sdk.WaveOptics, 'function', 'WaveOptics must be exported from src/index.js');

      const optics = new sdk.WaveOptics({
        id: 'optics_double_slit',
        width: 960,
        height: 480,
        wavelength: 550e-9,
        slitWidth: 20e-6,
        slitSeparation: 100e-6,
        screenDistance: 1.0,
        yRange: [-0.04, 0.04],
        slitCount: 2,
        intensityColor: sdk.PALETTE.accentSlate,
        phasorPrimaryColor: sdk.PALETTE.inkPure,
      });
      assert.ok(optics instanceof sdk.Node, 'WaveOptics must extend Node');
      const cam = new sdk.Camera();
      assertPositiveBounds(optics.getLocalBounds(), 'WaveOptics.getLocalBounds');
      assertPositiveBounds(optics.getWorldBounds(), 'WaveOptics.getWorldBounds');
      assertPositiveBounds(optics.getScreenBounds(cam, 1920, 1080, 0), 'WaveOptics.getScreenBounds');

      const i0Res = optics.evaluateIntensity(0);
      assert.ok(i0Res && Number.isFinite(i0Res.intensity) && i0Res.intensity > 0.99,
        `Expected normalized center intensity ~1.0, got ${JSON.stringify(i0Res)}`);

      const srv = await startStaticServer(ctx.repoRoot);
      try {
        const shot = await ctx.browser.withPage(srv.baseUrl, async (page) => {
          await page.waitForSelector('#fm-stage');
          await page.evaluate(async () => {
            await document.fonts.load('400 15px "Be Vietnam Pro"', 'AaBbCcĐđ');
            await document.fonts.load('600 15px "Be Vietnam Pro"', 'AaBbCcĐđ');
            await document.fonts.load('400 13px "JetBrains Mono"', '0123456789.-+|IR=');
            await document.fonts.load('500 13px "JetBrains Mono"', '0123456789.-+|IR=');
            await document.fonts.ready;
            const { Stage, WaveOptics, PALETTE } = await import('/src/index.js');
            const stage = new Stage({ width: 1920, height: 1080, seed: 211 });
            const wo = new WaveOptics({
              id: 'wo_chrome',
              width: 960,
              height: 480,
              wavelength: 550e-9,
              slitWidth: 20e-6,
              slitSeparation: 100e-6,
              screenDistance: 1.0,
              yRange: [-0.04, 0.04],
              slitCount: 2,
              intensityColor: PALETTE.accentSlate,
              phasorPrimaryColor: PALETTE.inkPure,
            });
            stage.add(wo);
            stage.renderFrame(document.getElementById('fm-stage').getContext('2d'), 0);
          });
          ctx.assert.assertZeroConsoleErrors(page);
          return page.screenshot();
        });

        const analysis = ctx.mediaProbe.analyzePngBuffer(shot);
        ctx.assert.assertNoEdgeBleed(analysis, 4);
        const box = { x: 440, y: 260, width: 1040, height: 560 };
        assert.ok(countNonBgPixels(analysis, box) > 60, 'Expected visible double-slit WaveOptics plot');
        ctx.assert.assertWcagContrast(analysis.measureContrast(box), 3.0, 'WaveOptics double-slit');
      } finally {
        await srv.close();
      }
    },
  },

  {
    id: 't1-w2-12',
    tier: 1,
    feature: 'W2-OPTICS',
    name: 'WaveOptics computes single-slit sinc^2 diffraction envelope with exact sinc(0) = 1 central peak',
    timeoutMs: 90_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);
      const sdk = await loadSdk(ctx);
      assert.equal(typeof sdk.WaveOptics, 'function', 'WaveOptics must be exported from src/index.js');
      assert.equal(typeof sdk.sinc, 'function', 'sinc must be exported from src/index.js');
      assert.equal(sdk.sinc(0), 1, 'sinc(0) must return exact 1');

      const optics = new sdk.WaveOptics({
        id: 'optics_single_slit',
        width: 920,
        height: 460,
        wavelength: 600e-9,
        slitWidth: 30e-6,
        slitSeparation: 0,
        screenDistance: 1.0,
        yRange: [-0.05, 0.05],
        slitCount: 1,
        intensityColor: sdk.PALETTE.accentAmber,
        phasorResultColor: sdk.PALETTE.accentAmber,
      });
      assertPositiveBounds(optics.getLocalBounds(), 'WaveOptics single-slit bounds');
      const center = optics.evaluateIntensity(0).intensity;
      const offCenter = optics.evaluateIntensity(0.02).intensity;
      assert.ok(Number.isFinite(center) && Math.abs(center - 1.0) < 1e-6, `Expected sinc(0)^2 === 1, got ${center}`);
      assert.ok(Number.isFinite(offCenter) && offCenter < center, 'Central peak must exceed off-center intensity');

      const srv = await startStaticServer(ctx.repoRoot);
      try {
        const shot = await ctx.browser.withPage(srv.baseUrl, async (page) => {
          await page.waitForSelector('#fm-stage');
          await page.evaluate(async () => {
            await document.fonts.load('400 15px "Be Vietnam Pro"', 'AaBbCcĐđ');
            await document.fonts.load('600 15px "Be Vietnam Pro"', 'AaBbCcĐđ');
            await document.fonts.load('400 13px "JetBrains Mono"', '0123456789.-+|IR=');
            await document.fonts.load('500 13px "JetBrains Mono"', '0123456789.-+|IR=');
            await document.fonts.ready;
            const { Stage, WaveOptics, PALETTE } = await import('/src/index.js');
            const stage = new Stage({ width: 1920, height: 1080, seed: 212 });
            const wo = new WaveOptics({
              id: 'wo_single',
              width: 920,
              height: 460,
              wavelength: 600e-9,
              slitWidth: 30e-6,
              slitSeparation: 0,
              screenDistance: 1.0,
              yRange: [-0.05, 0.05],
              slitCount: 1,
              intensityColor: PALETTE.accentAmber,
              phasorResultColor: PALETTE.accentAmber,
            });
            stage.add(wo);
            stage.renderFrame(document.getElementById('fm-stage').getContext('2d'), 0);
          });
          ctx.assert.assertZeroConsoleErrors(page);
          return page.screenshot();
        });

        const analysis = ctx.mediaProbe.analyzePngBuffer(shot);
        ctx.assert.assertNoEdgeBleed(analysis, 4);
        assert.ok(countNonBgPixels(analysis, { x: 760, y: 280, width: 420, height: 520 }) > 10,
          'Expected non-dropout central sinc(0) = 1 peak pixels');
      } finally {
        await srv.close();
      }
    },
  },

  {
    id: 't1-w2-13',
    tier: 1,
    feature: 'W2-OPTICS',
    name: 'WaveOptics animates traveling wave envelopes strictly from integer frame t = frame / fps',
    timeoutMs: 90_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);
      const sdk = await loadSdk(ctx);
      assert.equal(typeof sdk.WaveOptics, 'function', 'WaveOptics must be exported from src/index.js');

      const srv = await startStaticServer(ctx.repoRoot);
      try {
        const shots = await ctx.browser.withPage(srv.baseUrl, async (page) => {
          await page.waitForSelector('#fm-stage');
          await page.evaluate(async () => {
            await document.fonts.load('400 15px "Be Vietnam Pro"', 'AaBbCcĐđ');
            await document.fonts.load('600 15px "Be Vietnam Pro"', 'AaBbCcĐđ');
            await document.fonts.load('400 13px "JetBrains Mono"', '0123456789.-+|IR=');
            await document.fonts.load('500 13px "JetBrains Mono"', '0123456789.-+|IR=');
            await document.fonts.ready;
            const { Stage, WaveOptics, PALETTE } = await import('/src/index.js');
            const stage = new Stage({ width: 1920, height: 1080, seed: 213 });
            const wo = new WaveOptics({
              id: 'wo_traveling',
              width: 960,
              height: 480,
              wavelength: 1.0,
              slitWidth: 0.45,
              slitSeparation: 2.2,
              screenDistance: 10,
              yRange: [-12, 12],
              showWavefronts: true,
              showPhasorClock: true,
              frequency: 2.0,
              waveColor: PALETTE.inkMuted,
              envelopeColor: PALETTE.accentSlate,
              intensityColor: PALETTE.accentSlate,
            });
            stage.add(wo);
            window.__woCtx = { stage, ctx2d: document.getElementById('fm-stage').getContext('2d') };
          });

          const out = {};
          for (const [key, frame] of [['f0a', 0], ['f20', 20], ['f0b', 0]]) {
            await page.evaluate((fr) => {
              window.__woCtx.stage.renderFrame(window.__woCtx.ctx2d, fr / 60);
            }, frame);
            out[key] = await page.screenshot();
          }
          ctx.assert.assertZeroConsoleErrors(page);
          return out;
        });

        assert.notEqual(Buffer.compare(shots.f0a, shots.f20), 0, 'Traveling wave must evolve from frame 0 to 20');
        ctx.assert.assertBufferEqualDeterministic(shots.f0a, shots.f0b, 'WaveOptics traveling wave seek 0->20->0');
      } finally {
        await srv.close();
      }
    },
  },

  {
    id: 't1-w2-14',
    tier: 1,
    feature: 'W2-OPTICS',
    name: 'WaveOptics synchronizes rotating phasor clocks with Signal/Computed reactive phase state and |R|^2 = I(y)',
    timeoutMs: 90_000,
    async run(ctx) {
      const sdk = await loadSdk(ctx);
      assert.equal(typeof sdk.WaveOptics, 'function', 'WaveOptics must be exported from src/index.js');
      assert.equal(typeof sdk.computePhasorVectors, 'function', 'computePhasorVectors must be exported from src/index.js');

      const phaseSig = new sdk.Signal(0, { name: 'slitPhase' });
      const screenYSig = new sdk.Signal(0, { name: 'screenY' });
      const resultantAmp = new sdk.Computed(() => Math.abs(Math.cos(phaseSig.value / 2)), { name: 'resultantAmp' });

      const wo = new sdk.WaveOptics({
        id: 'wo_phasor',
        width: 880,
        height: 440,
        wavelength: 1.0,
        slitWidth: 0.45,
        slitSeparation: 2.2,
        screenDistance: 10,
        yRange: [-12, 12],
        phase: phaseSig,
        screenY: screenYSig,
        showPhasorClock: true,
      });
      assert.equal(wo.phaseSignal, phaseSig, 'WaveOptics must wrap incoming phase Signal directly');
      assert.equal(wo.screenYSignal, screenYSig, 'WaveOptics must wrap incoming screenY Signal directly');

      const tl = new sdk.Timeline({ fps: 60 });
      tl.registerRoot(wo);
      tl.to(phaseSig, { value: Math.PI }, { at: 0, duration: 1.0, ease: 'linear' });
      tl.to(screenYSig, { value: 2.2 }, { at: 0, duration: 1.0, ease: 'linear' });
      tl.bake();
      wo.captureInitialState();

      tl.evaluateFrame(0);
      const amp0 = resultantAmp.value;
      const phasor0 = wo.phasorComputed.value;
      assert.ok(Math.abs(amp0 - 1.0) < 1e-6, `Expected amp0 ~1.0, got ${amp0}`);
      assert.ok(Math.abs(phasor0.resultant.magnitude ** 2 - phasor0.intensity) < 1e-9,
        `Expected |R|^2 === I(y) at frame 0: ${phasor0.resultant.magnitude ** 2} vs ${phasor0.intensity}`);

      tl.evaluateFrame(30);
      const amp30 = resultantAmp.value;
      const phasor30 = wo.phasorComputed.value;
      assert.ok(amp30 < amp0, `Expected reactive resultantAmp to decrease as phase reaches pi/2 (${amp30} < ${amp0})`);
      assert.ok(Math.abs(phasor30.resultant.magnitude ** 2 - phasor30.intensity) < 1e-9,
        `Expected |R|^2 === I(y) at frame 30: ${phasor30.resultant.magnitude ** 2} vs ${phasor30.intensity}`);
      assert.notEqual(phasor30.phi0, phasor0.phi0, 'Expected phasorComputed.value.phi0 to rotate with phaseSignal');

      wo.resetToInitialState();
      tl.evaluateFrame(0);
      assert.ok(Math.abs(resultantAmp.value - 1.0) < 1e-6, 'resetToInitialState + frame 0 must restore phase');
      assertPositiveBounds(wo.getLocalBounds(), 'WaveOptics phasor bounds');
    },
  },

  {
    id: 't1-w2-15',
    tier: 1,
    feature: 'W2-OPTICS',
    name: 'WaveOptics passes fremion audit with KaTeX MathExpr interference formula in #fm-math-layer',
    timeoutMs: 90_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);
      const sdk = await loadSdk(ctx);
      assert.equal(typeof sdk.WaveOptics, 'function', 'WaveOptics must be exported from src/index.js');

      const importUrl = srcUrl(ctx.repoRoot, 'src/index.js');
      const scenePath = path.join(ctx.tempDir, 'optics-audit-scene.mjs');
      const reportPath = path.join(ctx.tempDir, 'optics-audit-report.json');
      await fs.writeFile(
        scenePath,
        `import { PALETTE, WaveOptics, MathExpr, TextNode } from ${JSON.stringify(importUrl)};
export const id = 't1-w2-15-optics-audit';
export const width = 1920;
export const height = 1080;
export const fps = 60;
export const durationInFrames = 30;
export async function setup(ctx) {
  const title = new TextNode({
    id: 'optics_title',
    text: 'Giao thoa khe Y-âng'.normalize('NFC'),
    x: 0,
    y: -380,
    fontSize: 38,
    color: PALETTE.inkPure,
  });
  const wo = new WaveOptics({
    id: 'optics_main',
    y: -20,
    width: 860,
    height: 400,
    wavelength: 550e-9,
    slitWidth: 20e-6,
    slitSeparation: 100e-6,
    screenDistance: 1.0,
    yRange: [-0.04, 0.04],
    showPhasorClock: true,
    intensityColor: PALETTE.accentSlate,
    phasorPrimaryColor: PALETTE.inkPure,
  });
  const formula = new MathExpr({
    id: 'optics_formula',
    y: 280,
    fontSize: 38,
    latex: 'I(\\\\theta) = I_0 \\\\cos^2(\\\\beta)\\\\,\\\\mathrm{sinc}^2(\\\\alpha)',
    color: PALETTE.inkPure,
  });
  ctx.stage.add(title, wo, formula);
}
export default { id, width, height, fps, durationInFrames, setup };
`,
        'utf8',
      );

      const res = await ctx.cli.runFremion(['audit', scenePath, '--out', reportPath]);
      assert.equal(res.code, 0, `fremion audit failed:\n${res.stderr}\n${res.stdout}`);
      const report = JSON.parse(await fs.readFile(reportPath, 'utf8'));
      assert.equal(report.passed, true, `Expected audit passed=true, got ${JSON.stringify(report.violations)}`);
      assert.ok(report.metrics.minContrast >= 4.5, `Expected minContrast >= 4.5, got ${report.metrics.minContrast}`);
    },
  },

  // =========================================================================
  // W2-ISO3D: Expanded Iso3D (t1-w2-16 .. t1-w2-20)
  // =========================================================================
  {
    id: 't1-w2-16',
    tier: 1,
    feature: 'W2-ISO3D',
    name: 'Expanded Iso3D preserves all Wave 1 shapes (cube, box, cone, cylinder, pyramid, prism, plane) and passes audit',
    timeoutMs: 90_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);
      const sdk = await loadSdk(ctx);
      assert.equal(typeof sdk.Iso3D, 'function', 'Iso3D must be exported from src/index.js');

      const cam = new sdk.Camera();
      for (const shape of ['cube', 'box', 'cone', 'cylinder', 'pyramid', 'prism', 'plane']) {
        const node = new sdk.Iso3D({ shape, size: 160, showSlice: true, sliceColor: sdk.PALETTE.accentSlate });
        assertPositiveBounds(node.getLocalBounds(), `Iso3D(${shape}).getLocalBounds`);
        assertPositiveBounds(node.getScreenBounds(cam, 1920, 1080, 0), `Iso3D(${shape}).getScreenBounds`);
      }

      const importUrl = srcUrl(ctx.repoRoot, 'src/index.js');
      const scenePath = path.join(ctx.tempDir, 'iso3d-compat-audit.mjs');
      const reportPath = path.join(ctx.tempDir, 'iso3d-compat-audit.json');
      await fs.writeFile(
        scenePath,
        `import { PALETTE, Iso3D } from ${JSON.stringify(importUrl)};
export const id = 't1-w2-16-iso3d-compat';
export const width = 1920;
export const height = 1080;
export const fps = 60;
export const durationInFrames = 20;
export async function setup(ctx) {
  const cube = new Iso3D({ id: 'iso_cube', x: -240, shape: 'cube', size: 150, stroke: PALETTE.inkPure });
  const cone = new Iso3D({ id: 'iso_cone', x: 240, shape: 'cone', size: 160, stroke: PALETTE.inkPure, sliceColor: PALETTE.accentSlate });
  ctx.stage.add(cube, cone);
}
export default { id, width, height, fps, durationInFrames, setup };
`,
        'utf8',
      );

      const res = await ctx.cli.runFremion(['audit', scenePath, '--out', reportPath]);
      assert.equal(res.code, 0, `fremion audit failed:\n${res.stderr}\n${res.stdout}`);
      const report = JSON.parse(await fs.readFile(reportPath, 'utf8'));
      assert.equal(report.passed, true);
    },
  },

  {
    id: 't1-w2-17',
    tier: 1,
    feature: 'W2-ISO3D',
    name: 'Expanded Iso3D parametric double-cone with #60A5FA cutting plane produces closed ellipse cross-section',
    timeoutMs: 90_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);
      const sdk = await loadSdk(ctx);
      assert.equal(typeof sdk.Iso3D, 'function', 'Iso3D must be exported from src/index.js');

      const iso = new sdk.Iso3D({
        id: 'iso_ellipse',
        shape: 'double-cone',
        conicPreset: 'ellipse',
        width: 240,
        height: 360,
        depth: 240,
        showSlice: true,
        sliceColor: sdk.PALETTE.accentSlate,
      });
      const conic = iso.getConicSection();
      assert.ok(conic && conic.kind === 'ellipse', `Expected conic kind='ellipse', got ${JSON.stringify(conic?.kind)}`);
      assert.ok(conic.eccentricity > 0 && conic.eccentricity < 1, `Expected ellipse 0 < e < 1, got ${conic.eccentricity}`);
      assertPositiveBounds(iso.getLocalBounds(), 'Iso3D ellipse bounds');

      const srv = await startStaticServer(ctx.repoRoot);
      try {
        const shot = await ctx.browser.withPage(srv.baseUrl, async (page) => {
          await page.waitForSelector('#fm-stage');
          await page.evaluate(async () => {
            const { Stage, Iso3D, PALETTE } = await import('/src/index.js');
            const stage = new Stage({ width: 1920, height: 1080, seed: 217 });
            const c = new Iso3D({
              id: 'iso_ellipse_chrome',
              shape: 'double-cone',
              conicPreset: 'ellipse',
              width: 240,
              height: 360,
              depth: 240,
              showSlice: true,
              stroke: PALETTE.inkPure,
              sliceColor: PALETTE.accentSlate,
            });
            stage.add(c);
            stage.renderFrame(document.getElementById('fm-stage').getContext('2d'), 0);
          });
          ctx.assert.assertZeroConsoleErrors(page);
          return page.screenshot();
        });

        const analysis = ctx.mediaProbe.analyzePngBuffer(shot);
        ctx.assert.assertNoEdgeBleed(analysis, 4);
        const box = { x: 660, y: 240, width: 600, height: 600 };
        assert.ok(countAccentPixels(analysis, box, 'slate') > 15, 'Expected #60A5FA ellipse slice pixels');
        ctx.assert.assertWcagContrast(analysis.measureContrast(box), 3.0, 'Iso3D ellipse cross-section');
      } finally {
        await srv.close();
      }
    },
  },

  {
    id: 't1-w2-18',
    tier: 1,
    feature: 'W2-ISO3D',
    name: 'Expanded Iso3D double-cone cutting plane parallel to generator produces parabola cross-section purely in Canvas2D',
    timeoutMs: 90_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);
      const sdk = await loadSdk(ctx);
      assert.equal(typeof sdk.Iso3D, 'function', 'Iso3D must be exported from src/index.js');

      const iso = new sdk.Iso3D({
        id: 'iso_parabola',
        shape: 'double-cone',
        conicPreset: 'parabola',
        width: 240,
        height: 360,
        depth: 240,
        showSlice: true,
        sliceColor: sdk.PALETTE.accentSlate,
      });
      const conic = iso.getConicSection();
      assert.ok(conic && conic.kind === 'parabola', `Expected conic kind='parabola', got ${JSON.stringify(conic?.kind)}`);
      assert.ok(Math.abs(conic.eccentricity - 1) < 1e-4, `Expected parabola eccentricity ~1, got ${conic.eccentricity}`);

      const srv = await startStaticServer(ctx.repoRoot);
      try {
        const { shots, webglCalled } = await ctx.browser.withPage(srv.baseUrl, async (page) => {
          await page.waitForSelector('#fm-stage');
          await page.evaluate(() => {
            window.__webglCalled = false;
            const origGetContext = HTMLCanvasElement.prototype.getContext;
            HTMLCanvasElement.prototype.getContext = function (type, ...rest) {
              if (String(type).toLowerCase().includes('webgl')) {
                window.__webglCalled = true;
              }
              return origGetContext.call(this, type, ...rest);
            };
          });

          const out = {};
          for (const conicKind of ['ellipse', 'parabola']) {
            await page.evaluate(async (kind) => {
              const { Stage, Iso3D, PALETTE } = await import('/src/index.js');
              const stage = new Stage({ width: 1920, height: 1080, seed: 218 });
              const c = new Iso3D({
                id: `iso_${kind}`,
                shape: 'double-cone',
                conicPreset: kind,
                width: 240,
                height: 360,
                depth: 240,
                showSlice: true,
                stroke: PALETTE.inkPure,
                sliceColor: PALETTE.accentSlate,
              });
              stage.add(c);
              stage.renderFrame(document.getElementById('fm-stage').getContext('2d'), 0);
            }, conicKind);
            out[conicKind] = await page.screenshot();
          }
          const webgl = await page.evaluate(() => window.__webglCalled);
          ctx.assert.assertZeroConsoleErrors(page);
          return { shots: out, webglCalled: webgl };
        });

        assert.equal(webglCalled, false, 'Iso3D must render purely in 2.5D Canvas2D (never WebGL)');
        assert.notEqual(Buffer.compare(shots.ellipse, shots.parabola), 0, 'Parabola render must differ from ellipse render');
        const analysis = ctx.mediaProbe.analyzePngBuffer(shots.parabola);
        ctx.assert.assertNoEdgeBleed(analysis, 4);
        assert.ok(countAccentPixels(analysis, { x: 660, y: 240, width: 600, height: 600 }, 'slate') > 15,
          'Expected #60A5FA parabola curve pixels');
      } finally {
        await srv.close();
      }
    },
  },

  {
    id: 't1-w2-19',
    tier: 1,
    feature: 'W2-ISO3D',
    name: 'Expanded Iso3D double-cone with steep cutting plane produces two-branch hyperbola cross-section',
    timeoutMs: 90_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);
      const sdk = await loadSdk(ctx);
      assert.equal(typeof sdk.Iso3D, 'function', 'Iso3D must be exported from src/index.js');

      const iso = new sdk.Iso3D({
        id: 'iso_hyperbola',
        shape: 'double-cone',
        conicPreset: 'hyperbola',
        width: 240,
        height: 380,
        depth: 240,
        showSlice: true,
        sliceColor: sdk.PALETTE.accentSlate,
      });
      const conic = iso.getConicSection();
      assert.ok(conic && conic.kind === 'hyperbola', `Expected conic kind='hyperbola', got ${JSON.stringify(conic?.kind)}`);
      assert.equal(conic.branches.length, 2, `Expected 2 hyperbola branches, got ${conic.branches?.length}`);
      assert.ok(conic.eccentricity > 1, `Expected hyperbola eccentricity > 1, got ${conic.eccentricity}`);

      const srv = await startStaticServer(ctx.repoRoot);
      try {
        const shot = await ctx.browser.withPage(srv.baseUrl, async (page) => {
          await page.waitForSelector('#fm-stage');
          await page.evaluate(async () => {
            const { Stage, Iso3D, PALETTE } = await import('/src/index.js');
            const stage = new Stage({ width: 1920, height: 1080, seed: 219 });
            const c = new Iso3D({
              id: 'iso_hyperbola_chrome',
              shape: 'double-cone',
              conicPreset: 'hyperbola',
              width: 240,
              height: 380,
              depth: 240,
              showSlice: true,
              stroke: PALETTE.inkPure,
              sliceColor: PALETTE.accentSlate,
            });
            stage.add(c);
            stage.renderFrame(document.getElementById('fm-stage').getContext('2d'), 0);
          });
          ctx.assert.assertZeroConsoleErrors(page);
          return page.screenshot();
        });

        const analysis = ctx.mediaProbe.analyzePngBuffer(shot);
        ctx.assert.assertNoEdgeBleed(analysis, 4);
        const upperBranch = countAccentPixels(analysis, { x: 700, y: 240, width: 520, height: 280 }, 'slate');
        const lowerBranch = countAccentPixels(analysis, { x: 700, y: 560, width: 520, height: 280 }, 'slate');
        assert.ok(upperBranch > 5 && lowerBranch > 5,
          `Expected #60A5FA hyperbola branches in both upper (${upperBranch}) and lower (${lowerBranch}) nappes`);
      } finally {
        await srv.close();
      }
    },
  },

  {
    id: 't1-w2-20',
    tier: 1,
    feature: 'W2-ISO3D',
    name: 'Expanded Iso3D renders 3D torque (tau = r x F) and angular momentum (L) vectors in 2.5D Canvas2D and passes audit',
    timeoutMs: 90_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);
      const sdk = await loadSdk(ctx);
      assert.equal(typeof sdk.Iso3D, 'function', 'Iso3D must be exported from src/index.js');
      assert.equal(typeof sdk.computeTorque, 'function', 'computeTorque must be exported from src/index.js');

      const tau = sdk.computeTorque([90, 0, 0], [0, 0, 120]);
      assert.equal(tau.x, 0);
      assert.equal(tau.y, -10800);
      assert.equal(tau.z, 0);
      assert.equal(tau.magnitude, 10800);

      const iso = new sdk.Iso3D({
        id: 'iso_torque',
        shape: 'cylinder',
        width: 180,
        height: 180,
        depth: 180,
        torqueSpec: {
          r: [90, 0, 0],
          F: [0, 0, 120],
          L: [0, 140, 0],
          rColor: sdk.PALETTE.inkPure,
          fColor: sdk.PALETTE.accentSlate,
          torqueColor: sdk.PALETTE.accentAmber,
          lColor: sdk.PALETTE.accentSlate,
          showSpinArc: true,
        },
        vectors: [
          { id: 'vec_extra', label: 'τ', from: [0, 0, 0], to: [0, -140, 0], color: sdk.PALETTE.accentAmber },
        ],
      });
      const resolved = iso.getResolvedVectors();
      assert.ok(Array.isArray(resolved) && resolved.length >= 3, `Expected >= 3 resolved 3D vectors, got ${resolved?.length}`);
      assertPositiveBounds(iso.getLocalBounds(), 'Iso3D torque bounds');

      const srv = await startStaticServer(ctx.repoRoot);
      try {
        const shot = await ctx.browser.withPage(srv.baseUrl, async (page) => {
          await page.waitForSelector('#fm-stage');
          await page.evaluate(async () => {
            const { Stage, Iso3D, PALETTE } = await import('/src/index.js');
            const stage = new Stage({ width: 1920, height: 1080, seed: 220 });
            const c = new Iso3D({
              id: 'iso_torque_chrome',
              shape: 'cylinder',
              width: 180,
              height: 180,
              depth: 180,
              stroke: PALETTE.inkPure,
              torqueSpec: {
                r: [90, 0, 0],
                F: [0, 0, 120],
                L: [0, 150, 0],
                rColor: PALETTE.inkPure,
                fColor: PALETTE.accentSlate,
                torqueColor: PALETTE.accentAmber,
                lColor: PALETTE.accentSlate,
                showSpinArc: true,
              },
              vectors: [
                { id: 'vec_extra', label: 'L', from: [0, 0, 0], to: [80, 120, 0], color: PALETTE.accentSlate },
              ],
            });
            stage.add(c);
            stage.renderFrame(document.getElementById('fm-stage').getContext('2d'), 0);
          });
          ctx.assert.assertZeroConsoleErrors(page);
          return page.screenshot();
        });

        const analysis = ctx.mediaProbe.analyzePngBuffer(shot);
        ctx.assert.assertNoEdgeBleed(analysis, 4);
        const box = { x: 660, y: 220, width: 600, height: 640 };
        assert.ok(
          countAccentPixels(analysis, box, 'amber') > 5 || countAccentPixels(analysis, box, 'slate') > 5,
          'Expected visible #EAB308/#60A5FA torque & angular momentum vector pixels',
        );
        ctx.assert.assertWcagContrast(analysis.measureContrast(box), 3.0, 'Iso3D torque & L vectors');
      } finally {
        await srv.close();
      }
    },
  },
];

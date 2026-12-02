import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { requireToolchain } from '../lib/toolchain.mjs';

function srcUrl(repoRoot, relPath) {
  return pathToFileURL(path.join(repoRoot, relPath)).href;
}

const HARNESS_HTML = `<!doctype html>
<html><head><meta charset="utf-8"><style>
html,body{margin:0;padding:0;background:#060608;overflow:hidden;}
#fm-stage{width:1920px;height:1080px;display:block;}
#fm-math-layer{position:absolute;left:0;top:0;width:1920px;height:1080px;pointer-events:none;}
</style></head>
<body><canvas id="fm-stage" width="1920" height="1080"></canvas><div id="fm-math-layer"></div></body></html>`;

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
      const mime = ext === '.js' || ext === '.mjs' ? 'application/javascript; charset=utf-8' : 'application/octet-stream';
      res.writeHead(200, { 'content-type': mime });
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
    id: 't1-f4-01',
    tier: 1,
    feature: 'F4',
    name: 'VectorPath parses SVG paths, computes De Casteljau subcurves, aligns/morphs, and renders cleanly',
    timeoutMs: 90_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);
      const { VectorPath, parseSvgPath, alignPaths, morph } = await import(
        srcUrl(ctx.repoRoot, 'src/primitives/vector-path.js')
      );

      const parsed = parseSvgPath('M -120 0 L 0 -100 L 120 0 Z');
      assert.equal(parsed.segments.length, 3);
      assert.deepEqual(parsed.closedSubpaths, [true]);

      const circle = VectorPath.circle(0, 0, 120, { stroke: '#EAB308', strokeWidth: 4 });
      const half = circle.subcurve(0, 0.5);
      assert.ok(half.getLength() > 0 && Math.abs(half.getLength() - circle.getLength() * 0.5) < 5);

      const tri = VectorPath.fromPoints([{ x: -100, y: 80 }, { x: 0, y: -100 }, { x: 100, y: 80 }], { closed: true });
      const [aAligned, bAligned] = alignPaths(tri, circle);
      assert.equal(aAligned.segments.length, bAligned.segments.length);

      const blended = morph(tri, circle, 0.5);
      const bounds = blended.getLocalBounds();
      assert.ok(bounds.width > 100 && bounds.height > 100);
      assert.ok(Number.isFinite(bounds.x) && Number.isFinite(bounds.y));

      const srv = await startStaticServer(ctx.repoRoot);
      try {
        const shot = await ctx.browser.withPage(srv.baseUrl, async (page) => {
          await page.waitForSelector('#fm-stage');
          await page.evaluate(async () => {
            const { Stage } = await import('/src/core/stage.js');
            const { VectorPath } = await import('/src/primitives/vector-path.js');
            const stage = new Stage({ width: 1920, height: 1080, seed: 501 });
            const triPath = VectorPath.fromPoints(
              [{ x: -160, y: 120 }, { x: 0, y: -140 }, { x: 160, y: 120 }],
              { closed: true, stroke: '#EAB308', strokeWidth: 4 },
            );
            const circlePath = VectorPath.circle(0, 0, 150, { stroke: '#60A5FA', strokeWidth: 4 });
            triPath.setMorphTarget(circlePath);
            triPath.morphAlpha = 0.5;
            triPath.drawProgress = 0.85;
            stage.add(triPath);
            stage.renderFrame(document.getElementById('fm-stage').getContext('2d'), 0);
          });
          ctx.assert.assertZeroConsoleErrors(page);
          return page.screenshot();
        });

        const analysis = ctx.mediaProbe.analyzePngBuffer(shot);
        ctx.assert.assertNoEdgeBleed(analysis, 4);
        ctx.assert.assertWcagContrast(
          analysis.measureContrast({ x: 760, y: 340, width: 400, height: 400 }),
          3.0,
          'VectorPath morphed stroke',
        );
      } finally {
        await srv.close();
      }
    },
  },

  {
    id: 't1-f4-02',
    tier: 1,
    feature: 'F4',
    name: 'Axes and NumberPlane support c2p/p2c, asymptote-safe plot, areaUnderCurve, tangentLine, and riemannRects',
    timeoutMs: 90_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);
      const { Axes, NumberPlane, RiemannGroup } = await import(srcUrl(ctx.repoRoot, 'src/primitives/axes.js'));

      const plane = new NumberPlane({
        width: 960,
        height: 540,
        xRange: [-3, 3, 1],
        yRange: [-4, 4, 1],
      });
      const px = plane.c2p(1.5, 2.25);
      const back = plane.p2c(px.x, px.y);
      assert.ok(Math.abs(back.x - 1.5) < 1e-6 && Math.abs(back.y - 2.25) < 1e-6);

      // Log-scale c2p/p2c round-trip
      const logAxes = new Axes({ width: 600, height: 400, xRange: [1, 1000], yRange: [1, 100], xScale: 'log', yScale: 'log' });
      const lp = logAxes.c2p(100, 10);
      const lBack = logAxes.p2c(lp.x, lp.y);
      assert.ok(Math.abs(lBack.x - 100) < 1e-6 && Math.abs(lBack.y - 10) < 1e-6);

      // Asymptote-safe 1/x plot must split at x=0 into >= 2 subpaths
      const recip = plane.plot((x) => 1 / x, { samples: 120 });
      assert.ok(recip.subpathBreaks.length >= 2, `Expected asymptote pen-lift (>= 2 subpaths), got ${recip.subpathBreaks.length}`);

      const area = plane.areaUnderCurve((x) => x * x, 0, 2);
      assert.ok(area.segments.length > 10);

      const tangent = plane.tangentLine((x) => x * x, 1);
      assert.ok(Math.abs(tangent.meta.slope - 2) < 1e-3);

      const riemann = plane.riemannRects((x) => x * x, 0, 2, 4, { align: 'left' });
      assert.ok(riemann instanceof RiemannGroup);
      // Left Riemann sum of x^2 on [0,2] with n=4, dx=0.5: 0.5*(0 + 0.25 + 1 + 2.25) = 1.75
      assert.ok(Math.abs(riemann.totalArea - 1.75) < 1e-6);

      const srv = await startStaticServer(ctx.repoRoot);
      try {
        const shot = await ctx.browser.withPage(srv.baseUrl, async (page) => {
          await page.waitForSelector('#fm-stage');
          await page.evaluate(async () => {
            const { Stage } = await import('/src/core/stage.js');
            const { NumberPlane } = await import('/src/primitives/axes.js');
            const stage = new Stage({ width: 1920, height: 1080, seed: 502 });
            const np = new NumberPlane({ width: 1000, height: 560, xRange: [-3, 3, 1], yRange: [-1, 5, 1] });
            np.areaUnderCurve((x) => x * x, 0, 2);
            np.plot((x) => x * x, { stroke: '#60A5FA', strokeWidth: 3 });
            np.tangentLine((x) => x * x, 1, { stroke: '#EAB308', strokeWidth: 3 });
            np.riemannRects((x) => x * x, 0, 2, 6);
            stage.add(np);
            stage.renderFrame(document.getElementById('fm-stage').getContext('2d'), 0);
          });
          ctx.assert.assertZeroConsoleErrors(page);
          return page.screenshot();
        });

        const analysis = ctx.mediaProbe.analyzePngBuffer(shot);
        ctx.assert.assertNoEdgeBleed(analysis, 4);
        ctx.assert.assertWcagContrast(
          analysis.measureContrast({ x: 420, y: 240, width: 1080, height: 600 }),
          3.0,
          'NumberPlane calculus plot',
        );
      } finally {
        await srv.close();
      }
    },
  },

  {
    id: 't1-f4-03',
    tier: 1,
    feature: 'F4',
    name: 'Iso3D projects 2.5D wireframe geometry and #60A5FA cutting plane within finite screen bounds',
    timeoutMs: 60_000,
    async run(ctx) {
      const { Iso3D } = await import(srcUrl(ctx.repoRoot, 'src/primitives/iso3d.js'));
      const { Camera } = await import(srcUrl(ctx.repoRoot, 'src/core/camera.js'));

      const iso = new Iso3D({
        id: 'iso_cone_slice',
        shape: 'cone',
        sliceColor: '#60A5FA',
        yaw: 0.4,
        pitch: 0.5,
      });
      const localBounds = iso.getLocalBounds();
      const screenBounds = iso.getScreenBounds(new Camera(), 1920, 1080, 0);
      assert.ok(Number.isFinite(localBounds.width) && localBounds.width > 0);
      assert.ok(Number.isFinite(screenBounds.height) && screenBounds.height > 0);
      assert.equal(typeof iso.draw, 'function');
    },
  },

  {
    id: 't1-f4-04',
    tier: 1,
    feature: 'F4',
    name: 'Annotations (HighlightBox, Underbrace, VectorArrow, CrossOut, Callout) and Table expose valid bounds',
    timeoutMs: 60_000,
    async run(ctx) {
      const {
        HighlightBox,
        Underbrace,
        VectorArrow,
        CrossOut,
        Callout,
      } = await import(srcUrl(ctx.repoRoot, 'src/primitives/annotations.js'));
      const { Table } = await import(srcUrl(ctx.repoRoot, 'src/primitives/table.js'));

      const table = new Table({
        headers: ['Bước', 'Biểu thức'],
        rows: [['1', 'f(x) = x^2'], ['2', "f'(x) = 2x"]],
      });
      const box = new HighlightBox({ x: 0, y: 0, width: 240, height: 90, color: '#EAB308' });
      const brace = new Underbrace({ x: 0, y: 80, width: 220, label: 'Đạo hàm' });
      const arrow = new VectorArrow({ from: { x: -120, y: 0 }, to: { x: 120, y: -60 } });
      const cross = new CrossOut({ x: 0, y: 0, width: 120, height: 60, color: '#F87171' });
      const callout = new Callout({ anchor: { x: 40, y: -20 }, text: 'Cực trị' });

      for (const node of [table, box, brace, arrow, cross, callout]) {
        const b = node.getLocalBounds();
        assert.ok(b && Number.isFinite(b.width) && b.width > 0 && Number.isFinite(b.height) && b.height > 0,
          `Expected positive getLocalBounds() on ${node.constructor.name}`);
      }
    },
  },

  {
    id: 't1-f4-05',
    tier: 1,
    feature: 'F4',
    name: 'Alan Becker kinetic FX helpers (squashStretch, arcMove, smearTrail, followThrough, hitStop) operate purely',
    timeoutMs: 60_000,
    async run(ctx) {
      const {
        squashStretch,
        arcMove,
        smearTrail,
        followThrough,
        hitStop,
      } = await import(srcUrl(ctx.repoRoot, 'src/primitives/motion-fx.js'));
      const { Timeline } = await import(srcUrl(ctx.repoRoot, 'src/core/timeline.js'));
      const { VectorPath } = await import(srcUrl(ctx.repoRoot, 'src/primitives/vector-path.js'));

      const box = VectorPath.rect(-40, -40, 80, 80);
      const follower = VectorPath.circle(0, 0, 12);
      const tl = new Timeline({ fps: 60 });
      tl.registerRoot(box).registerRoot(follower);

      squashStretch(box, 1.4, 'bottom');
      assert.ok(Math.abs(box.scaleX * box.scaleY - 1) < 1e-3, 'squashStretch must preserve area (scaleX * scaleY ~= 1)');

      arcMove(tl, box, { x: -200, y: 0 }, { x: 200, y: 0 }, 160, { at: 0, duration: 1.0 });
      smearTrail(box, { vx: 400, vy: 0 });
      followThrough(follower, box, { lagFrames: 4 });
      hitStop(tl, 4, { at: 0.5 });

      tl.bake();
      tl.evaluateFrame(30);
      assert.ok(Number.isFinite(box.x) && Number.isFinite(box.y));
    },
  },

  {
    id: 't1-f4-06',
    tier: 1,
    feature: 'F4',
    name: 'TimelineRuler HUD, ArchivalMedia, and seeded Particles initialize and compute bounds deterministically',
    timeoutMs: 60_000,
    async run(ctx) {
      const { TimelineRuler } = await import(srcUrl(ctx.repoRoot, 'src/primitives/timeline-ruler.js'));
      const { ArchivalMedia } = await import(srcUrl(ctx.repoRoot, 'src/primitives/archival-media.js'));
      const { Particles } = await import(srcUrl(ctx.repoRoot, 'src/primitives/particles.js'));
      const { Camera } = await import(srcUrl(ctx.repoRoot, 'src/core/camera.js'));
      const { LAYOUT } = await import(srcUrl(ctx.repoRoot, 'src/core/palette.js'));

      const imgPath = await ctx.fixtures.writeTempPng(ctx.tempDir, {
        fileName: 'portrait.png',
        width: 128,
        height: 128,
        bgRgba: [210, 210, 220, 255],
      });

      const ruler = new TimelineRuler({
        chapters: [
          { title: 'NGHỊCH LÝ 0/0', time: 0 },
          { title: 'CÁT TUYẾN HỘI TỤ', time: 3 },
        ],
        durationSec: 6,
      });
      const media = new ArchivalMedia({ src: imgPath, grayscale: true, vignette: true });
      const particlesA = new Particles({ seed: 77, count: 40 });
      const particlesB = new Particles({ seed: 77, count: 40 });

      const sb = ruler.getScreenBounds(new Camera(), 1920, 1080, 0);
      assert.ok(sb.height <= LAYOUT.rulerHeight + 2 && sb.y >= 1080 - LAYOUT.rulerHeight - 2,
        `TimelineRuler must sit inside bottom ${LAYOUT.rulerHeight}px HUD zone, got ${JSON.stringify(sb)}`);
      assert.ok(media.getLocalBounds().width > 0);
      assert.deepEqual(particlesA.getLocalBounds(), particlesB.getLocalBounds());
    },
  },
];

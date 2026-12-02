import assert from 'node:assert/strict';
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

export const tests = [
  {
    id: 'T2-F2-01',
    tier: 2,
    feature: 'F2',
    name: 'Log-zoom extremes (0, -5, 0.001, 100) and parallax layer scaling (0, 0.5, 1)',
    async run(ctx) {
      const { Camera } = await loadSdk(ctx);

      for (const z of [0, -5, 0.001, 0.05]) {
        const cam = new Camera({ zoom: z });
        for (const p of [0, 0.5, 1]) {
          const m = cam.getTransformMatrix(1920, 1080, 0, p);
          for (const v of m) assert.ok(Number.isFinite(v), `Non-finite matrix entry for z=${z}, p=${p}`);
          const expectedScale = p === 0 ? 1 : Math.pow(0.05, p);
          assert.ok(Math.abs(m[0] - expectedScale) < 1e-12, `z=${z}, p=${p}: expected ${expectedScale}, got ${m[0]}`);
          assert.ok(m[0] > 0 && m[3] > 0, `Negative or zero scale flip at z=${z}, p=${p}`);
        }
      }

      const camHi = new Camera({ zoom: 100, x: 300, y: -200 });
      const mHalf = camHi.getTransformMatrix(1920, 1080, 0, 0.5);
      assert.ok(Math.abs(mHalf[0] - 10) < 1e-9, `Expected sqrt(100)=10, got ${mHalf[0]}`);

      const mHud = camHi.getTransformMatrix(1920, 1080, 1.5, 0);
      assert.deepEqual(mHud, [1, 0, 0, 1, 960, 540]);
    },
  },
  {
    id: 'T2-F2-02',
    tier: 2,
    feature: 'F2',
    name: 'Zoom-invariant screen-space shake and drift bounds (zoom = 0.1 vs zoom = 10)',
    async run(ctx) {
      const { Camera } = await loadSdk(ctx);

      const camLo = new Camera({ seed: 42, zoom: 0.1, shakeTrauma: 1, shakeMaxOffset: 22, driftAmp: 12 });
      const camHi = new Camera({ seed: 42, zoom: 10, shakeTrauma: 1, shakeMaxOffset: 22, driftAmp: 12 });

      const pLo = camLo.worldToScreen(0, 0, 1920, 1080, 0.75, 1);
      const pHi = camHi.worldToScreen(0, 0, 1920, 1080, 0.75, 1);

      assert.ok(Math.abs(pLo.x - pHi.x) < 1e-9, `Screen X shake/drift changed with zoom: ${pLo.x} vs ${pHi.x}`);
      assert.ok(Math.abs(pLo.y - pHi.y) < 1e-9, `Screen Y shake/drift changed with zoom: ${pLo.y} vs ${pHi.y}`);

      const disp = Math.hypot(pLo.x - 960, pLo.y - 540);
      const maxBound = Math.hypot(22, 22) + 12 * Math.hypot(1, 0.65) + 1e-6;
      assert.ok(disp <= maxBound, `Displacement ${disp} exceeded bound ${maxBound}`);
    },
  },
  {
    id: 'T2-F2-03',
    tier: 2,
    feature: 'F2',
    name: 'worldToScreen / screenToWorld round-trip at extreme coords and focusOn zoom clamping',
    async run(ctx) {
      const { Camera } = await loadSdk(ctx);

      for (const zoom of [0.05, 100]) {
        const cam = new Camera({ x: -1200, y: 800, zoom, rotation: Math.PI / 3 });
        for (const [wx, wy] of [
          [1e5, 1e5],
          [-1e5, -1e5],
          [1e5, -1e5],
        ]) {
          const scr = cam.worldToScreen(wx, wy, 1920, 1080, 0, 1);
          const back = cam.screenToWorld(scr.x, scr.y, 1920, 1080, 0, 1);
          assert.ok(Math.abs(back.x - wx) < 1e-6, `x roundtrip mismatch: ${back.x} vs ${wx}`);
          assert.ok(Math.abs(back.y - wy) < 1e-6, `y roundtrip mismatch: ${back.y} vs ${wy}`);
        }
      }

      const camFocus = new Camera();
      assert.throws(() => camFocus.focusOn({ x: NaN, y: 0, width: 100, height: 100 }), TypeError);

      camFocus.focusOn({ x: -50000, y: -50000, width: 100000, height: 100000 });
      assert.equal(camFocus.zoom, 0.05);

      camFocus.focusOn({ x: 0, y: 0, width: 1, height: 1 });
      assert.equal(camFocus.zoom, 3.0);
    },
  },
  {
    id: 'T2-F2-04',
    tier: 2,
    feature: 'F2',
    name: 'Dual-layer #fm-stage and #fm-math-layer transform, clipRect, and opacity: 0 sync in Chrome',
    timeoutMs: 90_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);
      await assertFremionBinPresent(ctx);

      const importUrl = pathToFileURL(path.join(ctx.repoRoot, 'src', 'index.js')).href;
      const scenePath = path.join(ctx.tempDir, 'dual-layer-scene.js');
      await fs.writeFile(
        scenePath,
        `import { PALETTE, Group, MathExpr } from ${JSON.stringify(importUrl)};

export const id = 't2-f2-04-dual-layer';
export const width = 1920;
export const height = 1080;
export const fps = 60;
export const durationInFrames = 30;

export async function setup(ctx) {
  ctx.camera.zoom = 2.5;
  ctx.camera.rotation = 0.35;

  const grp = new Group({
    id: 'clipped_grp',
    clipRect: { x: -80, y: -30, width: 160, height: 60 },
  });
  const eqVis = new MathExpr({
    id: 'eq_vis',
    latex: 'E = mc^2',
    color: PALETTE.inkPure,
  });
  grp.add(eqVis);

  const eqHidden = new MathExpr({
    id: 'eq_hidden',
    latex: 'x = 0',
    opacity: 0,
  });

  ctx.stage.add(grp, eqHidden);
}

export default { id, width, height, fps, durationInFrames, setup };
`,
        'utf8',
      );

      const studio = await ctx.cli.startStudio(scenePath);
      try {
        await ctx.browser.withPage(studio.baseUrl, async (page) => {
          await page.waitForSelector('#fm-stage');
          await page.waitForSelector('#fm-math-layer .fm-math-node[data-node-id="eq_vis"]');
          await page.waitForSelector('html[data-fm-ready="true"]', { timeoutMs: 15_000 });

          const domState = await page.evaluate(() => {
            const canvas = document.querySelector('#fm-stage');
            const vis = document.querySelector('#fm-math-layer .fm-math-node[data-node-id="eq_vis"]');
            const hid = document.querySelector('#fm-math-layer .fm-math-node[data-node-id="eq_hidden"]');
            return {
              cw: canvas?.width,
              ch: canvas?.height,
              visTransform: vis?.style.transform || '',
              visClipPath: vis?.style.clipPath || getComputedStyle(vis).clipPath || '',
              visVisibility: vis?.style.visibility || getComputedStyle(vis).visibility || '',
              hidVisibility: hid?.style.visibility || getComputedStyle(hid).visibility || '',
            };
          });

          assert.equal(domState.cw, 1920);
          assert.equal(domState.ch, 1080);
          assert.match(domState.visTransform, /matrix\([^)]+\)\s*translate\(-50%,\s*-50%\)/);
          assert.ok(
            domState.visClipPath && domState.visClipPath !== 'none',
            `Expected non-empty clipPath for clipped group, got "${domState.visClipPath}"`,
          );
          assert.equal(domState.visVisibility, 'visible');
          assert.equal(domState.hidVisibility, 'hidden');

          ctx.assert.assertZeroConsoleErrors(page);
        });
      } finally {
        await studio.stop();
      }
    },
  },
  {
    id: 'T2-F2-05',
    tier: 2,
    feature: 'F2',
    name: 'Parent glowBlur and blendMode never leak onto children or siblings',
    timeoutMs: 90_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);
      await assertFremionBinPresent(ctx);

      const importUrl = pathToFileURL(path.join(ctx.repoRoot, 'src', 'index.js')).href;
      const scenePath = path.join(ctx.tempDir, 'isolation-scene.js');
      await fs.writeFile(
        scenePath,
        `import { PALETTE, Group, VectorPath } from ${JSON.stringify(importUrl)};

export const id = 't2-f2-05-isolation';
export const width = 1920;
export const height = 1080;
export const fps = 60;
export const durationInFrames = 10;

export async function setup(ctx) {
  const grp = new Group({
    id: 'glow_parent',
    x: -420,
    y: -180,
    glowColor: '#EAB308',
    glowBlur: 40,
    blendMode: 'lighter',
  });
  const parentShape = VectorPath.rect(-40, -40, 80, 80, {
    id: 'parent_rect',
    fill: '#EAB308',
    stroke: null,
  });
  const childShape = VectorPath.rect(120, -40, 80, 80, {
    id: 'child_rect',
    fill: '#60A5FA',
    stroke: null,
  });
  grp.add(parentShape, childShape);

  const siblingBgBox = VectorPath.rect(360, 140, 120, 120, {
    id: 'sibling_box',
    fill: '#060608',
    stroke: null,
  });
  ctx.stage.add(grp, siblingBgBox);
}

export default { id, width, height, fps, durationInFrames, setup };
`,
        'utf8',
      );

      const outPng = path.join(ctx.tempDir, 'isolation.png');
      const res = await ctx.cli.runFremion(['thumbnail', scenePath, '--frame', '0', '--out', outPng]);
      assert.equal(res.code, 0, `thumbnail failed:\n${res.stderr}`);

      const analysis = await ctx.mediaProbe.analyzePng(outPng);
      ctx.assert.assertNoEdgeBleed(analysis, 4);

      // Sample center of sibling box at screen (960+420, 540+200) = (1380, 740): must be dark neutral, zero amber bleed
      const sibPx = analysis.getPixel(1380, 740);
      assert.ok(
        Math.max(sibPx[0], sibPx[1], sibPx[2]) < 40 && Math.abs(sibPx[0] - sibPx[2]) < 15,
        `Unexpected glow/blend leakage at sibling region: rgba=${JSON.stringify(sibPx)}`,
      );
    },
  },
  {
    id: 'T2-F2-06',
    tier: 2,
    feature: 'F2',
    name: 'Stage seeded film grain determinism and HUD parallax = 0 lock under extreme world pan',
    timeoutMs: 90_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);
      await assertFremionBinPresent(ctx);

      const importUrl = pathToFileURL(path.join(ctx.repoRoot, 'src', 'index.js')).href;
      const scenePath = path.join(ctx.tempDir, 'hud-pan-scene.js');
      await fs.writeFile(
        scenePath,
        `import { PALETTE, TextNode } from ${JSON.stringify(importUrl)};

export const id = 't2-f2-06-hud-pan';
export const width = 1920;
export const height = 1080;
export const fps = 60;
export const durationInFrames = 30;

export async function setup(ctx) {
  ctx.camera.x = 50000;
  ctx.camera.y = -50000;
  ctx.camera.zoom = 0.05;

  const hudLabel = new TextNode({
    id: 'hud_anchor',
    text: 'HUD LOCKED',
    x: 0,
    y: 0,
    fontSize: 64,
    fontWeight: 700,
    color: PALETTE.inkPure,
  });
  ctx.stage.addHud(hudLabel);
}

export default { id, width, height, fps, durationInFrames, setup };
`,
        'utf8',
      );

      const pngA = path.join(ctx.tempDir, 'hud_a.png');
      const pngB = path.join(ctx.tempDir, 'hud_b.png');
      const resA = await ctx.cli.runFremion(['thumbnail', scenePath, '--frame', '10', '--out', pngA]);
      assert.equal(resA.code, 0, `thumbnail A failed:\n${resA.stderr}`);
      const resB = await ctx.cli.runFremion(['thumbnail', scenePath, '--frame', '10', '--out', pngB]);
      assert.equal(resB.code, 0, `thumbnail B failed:\n${resB.stderr}`);

      const bufA = await fs.readFile(pngA);
      const bufB = await fs.readFile(pngB);
      ctx.assert.assertBufferEqualDeterministic(bufA, bufB, 'HUD + seeded grain frame 10');

      const analysis = await ctx.mediaProbe.analyzePng(bufA);
      const contrast = analysis.measureContrast({ x: 760, y: 490, width: 400, height: 100 });
      assert.ok(contrast.fgSampleCount > 0, 'Expected HUD text pixels to remain anchored at screen center');
      ctx.assert.assertWcagContrast(contrast, 4.5, 'HUD center text under extreme pan');
    },
  },
];

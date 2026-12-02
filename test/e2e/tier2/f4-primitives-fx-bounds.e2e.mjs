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

function assertAllCoordsFinite(segments, label) {
  for (let i = 0; i < segments.length; i++) {
    for (const pt of segments[i]) {
      assert.ok(
        Number.isFinite(pt.x) && Number.isFinite(pt.y),
        `${label}: non-finite coordinate at segment ${i}: ${JSON.stringify(pt)}`,
      );
    }
  }
}

export const tests = [
  {
    id: 'T2-F4-01',
    tier: 2,
    feature: 'F4',
    name: 'Axes.plot(fn) asymptotes (1/x at x=0, tan(x) at pi/2, sqrt(x) domain gap) split cleanly',
    timeoutMs: 90_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);
      await assertFremionBinPresent(ctx);

      const { Axes } = await loadSdk(ctx);
      const axes = new Axes({ xRange: [-4, 4, 1], yRange: [-5, 5, 1] });

      const invCurve = axes.plot((x) => 1 / x, { samples: 240 });
      assert.ok(invCurve.subpathBreaks.length >= 2, `1/x expected >= 2 branches, got ${invCurve.subpathBreaks.length}`);
      assertAllCoordsFinite(invCurve.segments, '1/x');

      const tanCurve = axes.plot((x) => Math.tan(x), { xRange: [-Math.PI, Math.PI], samples: 300 });
      assert.ok(tanCurve.subpathBreaks.length >= 3, `tan(x) expected >= 3 branches, got ${tanCurve.subpathBreaks.length}`);
      assertAllCoordsFinite(tanCurve.segments, 'tan(x)');

      const sqrtCurve = axes.plot((x) => Math.sqrt(x), { samples: 200 });
      assert.ok(sqrtCurve.subpathBreaks.length >= 1 && sqrtCurve.segments.length > 0);
      assertAllCoordsFinite(sqrtCurve.segments, 'sqrt(x)');

      const importUrl = pathToFileURL(path.join(ctx.repoRoot, 'src', 'index.js')).href;
      const scenePath = path.join(ctx.tempDir, 'asymptote-scene.js');
      await fs.writeFile(
        scenePath,
        `import { PALETTE, Axes } from ${JSON.stringify(importUrl)};
export const id = 't2-f4-01-asymptote';
export const width = 1920;
export const height = 1080;
export const fps = 60;
export const durationInFrames = 10;
export async function setup(ctx) {
  const axes = new Axes({ width: 960, height: 540, xRange: [-4, 4, 1], yRange: [-5, 5, 1] });
  axes.plot((x) => 1 / x, { stroke: PALETTE.accentSlate, samples: 240 });
  axes.plot((x) => Math.tan(x), { xRange: [-Math.PI, Math.PI], stroke: PALETTE.accentAmber, samples: 300 });
  ctx.stage.add(axes);
}
export default { id, width, height, fps, durationInFrames, setup };
`,
        'utf8',
      );

      const outPng = path.join(ctx.tempDir, 'asymptotes.png');
      const res = await ctx.cli.runFremion(['thumbnail', scenePath, '--frame', '0', '--out', outPng]);
      assert.equal(res.code, 0, `asymptote thumbnail failed:\n${res.stderr}`);
      const analysis = await ctx.mediaProbe.analyzePng(outPng);
      ctx.assert.assertNoEdgeBleed(analysis, 4);
    },
  },
  {
    id: 'T2-F4-02',
    tier: 2,
    feature: 'F4',
    name: 'VectorPath degenerate subcurve(t0, t1) (t0 >= t1, empty, clamped) and alignPaths mismatched counts',
    async run(ctx) {
      const { VectorPath, alignPaths, morph } = await loadSdk(ctx);

      const emptyPath = new VectorPath({ segments: [] });
      assert.equal(emptyPath.subcurve(0, 1).segments.length, 0);

      const line = VectorPath.line(-100, 0, 100, 0);
      for (const [t0, t1] of [
        [0.7, 0.3],
        [0.5, 0.5],
        [NaN, 0.5],
        [0.2, Infinity],
      ]) {
        const sub = line.subcurve(t0, t1);
        assert.equal(sub.segments.length, 0, `Expected empty segments for subcurve(${t0}, ${t1})`);
        const b = sub.getLocalBounds();
        assert.deepEqual(b, { x: 0, y: 0, width: 0, height: 0 });
      }

      const clamped = line.subcurve(-0.5, 1.5);
      assert.equal(clamped.segments.length, 1);
      assertAllCoordsFinite(clamped.segments, 'clamped subcurve');

      const poly12 = VectorPath.fromPoints(
        Array.from({ length: 12 }, (_, i) => {
          const a = (i / 12) * Math.PI * 2;
          return { x: Math.cos(a) * 100, y: Math.sin(a) * 100 };
        }),
        { closed: true },
      );

      const [a0, b0] = alignPaths(emptyPath, poly12);
      assert.equal(a0.segments.length, b0.segments.length);
      assert.ok(a0.segments.length > 0);

      const [a1, b1] = alignPaths(line, poly12);
      assert.equal(a1.segments.length, b1.segments.length);
      assert.equal(a1.segments.length, poly12.segments.length);

      const mid = morph(line, poly12, 0.5);
      assert.equal(mid.segments.length, poly12.segments.length);
      assertAllCoordsFinite(mid.segments, 'morph(line, poly12, 0.5)');
    },
  },
  {
    id: 'T2-F4-03',
    tier: 2,
    feature: 'F4',
    name: 'Axes invalid/log-scale bounds rejection and riemannRects/tangentLine singularities',
    async run(ctx) {
      const { Axes } = await loadSdk(ctx);

      assert.throws(() => new Axes({ xScale: 'log', xRange: [0, 10] }), RangeError);
      assert.throws(() => new Axes({ yScale: 'log', yRange: [-1, 10] }), RangeError);
      assert.throws(() => new Axes({ xRange: [5, 5] }), RangeError);
      assert.throws(() => new Axes({ width: 0 }), RangeError);

      const linAxes = new Axes({ xRange: [-4, 4, 1], yRange: [-4, 4, 1] });
      assert.throws(() => linAxes.riemannRects((x) => x, 0, 1, 0), RangeError);
      assert.throws(() => linAxes.tangentLine((x) => 1 / x, 0), RangeError);

      const logAxes = new Axes({ xRange: [1, 1000], yRange: [1, 100], xScale: 'log', yScale: 'log' });
      const pt = logAxes.c2p(100, 10);
      const back = logAxes.p2c(pt.x, pt.y);
      assert.ok(Math.abs(back.x - 100) < 1e-9, `Expected log x round-trip 100, got ${back.x}`);
      assert.ok(Math.abs(back.y - 10) < 1e-9, `Expected log y round-trip 10, got ${back.y}`);
    },
  },
  {
    id: 'T2-F4-04',
    tier: 2,
    feature: 'F4',
    name: 'Iso3D degenerate geometry and extreme projection angles (±pi/2, zero-extent)',
    timeoutMs: 90_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);
      await assertFremionBinPresent(ctx);

      const { Iso3D, Camera } = await loadSdk(ctx);
      assert.equal(typeof Iso3D, 'function', 'Iso3D must be exported from src/index.js');

      const cam = new Camera();
      for (const pitch of [Math.PI / 2, -Math.PI / 2]) {
        const iso = new Iso3D({ pitch, yaw: Math.PI / 4, width: 0, height: 0, depth: 0 });
        for (const box of [iso.getLocalBounds(), iso.getWorldBounds(), iso.getScreenBounds(cam)]) {
          assert.ok(
            Number.isFinite(box.x) &&
              Number.isFinite(box.y) &&
              Number.isFinite(box.width) &&
              Number.isFinite(box.height),
            `Non-finite Iso3D bounds at pitch=${pitch}: ${JSON.stringify(box)}`,
          );
        }
      }

      const importUrl = pathToFileURL(path.join(ctx.repoRoot, 'src', 'index.js')).href;
      const scenePath = path.join(ctx.tempDir, 'iso3d-bounds-scene.js');
      await fs.writeFile(
        scenePath,
        `import { PALETTE, Iso3D } from ${JSON.stringify(importUrl)};
export const id = 't2-f4-04-iso3d';
export const width = 1920;
export const height = 1080;
export const fps = 60;
export const durationInFrames = 10;
export async function setup(ctx) {
  const iso = new Iso3D({
    id: 'iso_pole',
    pitch: Math.PI / 2,
    yaw: Math.PI / 4,
    stroke: PALETTE.inkPure,
    accentColor: PALETTE.accentSlate,
  });
  ctx.stage.add(iso);
}
export default { id, width, height, fps, durationInFrames, setup };
`,
        'utf8',
      );

      const outPng = path.join(ctx.tempDir, 'iso3d.png');
      const res = await ctx.cli.runFremion(['thumbnail', scenePath, '--frame', '0', '--out', outPng]);
      assert.equal(res.code, 0, `Iso3D thumbnail failed:\n${res.stderr}`);
      const analysis = await ctx.mediaProbe.analyzePng(outPng);
      ctx.assert.assertNoEdgeBleed(analysis, 4);
    },
  },
  {
    id: 'T2-F4-05',
    tier: 2,
    feature: 'F4',
    name: 'Alan Becker motion FX (squashStretch, hitStop, arcMove, smearTrail, followThrough) extreme params',
    async run(ctx) {
      const sdk = await loadSdk(ctx);
      const {
        Node,
        Timeline,
        squashStretch,
        hitStop,
        arcMove,
        smearTrail,
        followThrough,
      } = sdk;

      for (const [name, fn] of [
        ['squashStretch', squashStretch],
        ['hitStop', hitStop],
        ['arcMove', arcMove],
        ['smearTrail', smearTrail],
        ['followThrough', followThrough],
      ]) {
        assert.equal(typeof fn, 'function', `${name} must be exported from src/index.js`);
      }

      const actor = new Node({ id: 'fx_actor', x: -200, y: 0 });
      const follower = new Node({ id: 'fx_follower', x: -200, y: 0 });
      const tl = new Timeline({ fps: 60, duration: 2.0 });
      tl.registerTarget(actor);
      tl.registerTarget(follower);

      squashStretch(actor, 0, { at: 0, duration: 0.2, timeline: tl });
      squashStretch(actor, 3.0, { at: 0.25, duration: 0.2, timeline: tl });
      arcMove(tl, actor, { x: -200, y: 0 }, { x: 200, y: 0 }, 0, { at: 0, duration: 0.5 });
      arcMove(tl, actor, { x: 200, y: 0 }, { x: 0, y: 0 }, -200, { at: 0.5, duration: 0.5 });
      smearTrail(actor, { x: 0, y: 0 }, { frame: 0 });
      followThrough(follower, actor, { frame: 0, timeline: tl });
      hitStop(tl, 0, { at: 0.4 });
      hitStop(tl, 1, { at: 0.6 });
      tl.bake();

      tl.evaluateFrame(30);
      const snap30 = {
        x: actor.x,
        y: actor.y,
        sx: actor.scaleX,
        sy: actor.scaleY,
        rot: actor.rotation,
        fx: follower.x,
        fy: follower.y,
      };
      for (const [k, v] of Object.entries(snap30)) {
        assert.ok(Number.isFinite(v), `Non-finite ${k} at frame 30: ${v}`);
      }

      tl.evaluateFrame(0);
      tl.evaluateFrame(30);
      assert.equal(actor.x, snap30.x);
      assert.equal(actor.y, snap30.y);
      assert.equal(actor.scaleX, snap30.sx);
      assert.equal(actor.scaleY, snap30.sy);
      assert.equal(actor.rotation, snap30.rot);
    },
  },
  {
    id: 'T2-F4-06',
    tier: 2,
    feature: 'F4',
    name: 'Particles zero-count, large-count (5000), and non-linear frame seek determinism',
    timeoutMs: 90_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);
      await assertFremionBinPresent(ctx);

      const { Particles } = await loadSdk(ctx);
      assert.equal(typeof Particles, 'function', 'Particles must be exported from src/index.js');

      const zeroParticles = new Particles({ count: 0, seed: 7 });
      const zb = zeroParticles.getLocalBounds();
      assert.ok(Number.isFinite(zb.width) && Number.isFinite(zb.height));

      const manyParticles = new Particles({ count: 5000, seed: 7 });
      const mb = manyParticles.getLocalBounds();
      assert.ok(Number.isFinite(mb.x) && Number.isFinite(mb.y) && Number.isFinite(mb.width) && Number.isFinite(mb.height));

      const importUrl = pathToFileURL(path.join(ctx.repoRoot, 'src', 'index.js')).href;
      const scenePath = path.join(ctx.tempDir, 'particles-seek-scene.js');
      await fs.writeFile(
        scenePath,
        `import { PALETTE, Particles } from ${JSON.stringify(importUrl)};
export const id = 't2-f4-06-particles';
export const width = 1920;
export const height = 1080;
export const fps = 60;
export const durationInFrames = 120;
export async function setup(ctx) {
  ctx.stage.add(
    new Particles({ id: 'p_empty', count: 0, seed: 7 }),
    new Particles({ id: 'p_5k', count: 5000, seed: 7, color: PALETTE.inkMuted })
  );
}
export default { id, width, height, fps, durationInFrames, setup };
`,
        'utf8',
      );

      const p100a = path.join(ctx.tempDir, 'p100a.png');
      const p0 = path.join(ctx.tempDir, 'p0.png');
      const p100b = path.join(ctx.tempDir, 'p100b.png');

      for (const [frame, out] of [
        [100, p100a],
        [0, p0],
        [100, p100b],
      ]) {
        const res = await ctx.cli.runFremion(['thumbnail', scenePath, '--frame', String(frame), '--out', out]);
        assert.equal(res.code, 0, `Particles thumbnail frame ${frame} failed:\n${res.stderr}`);
      }

      ctx.assert.assertBufferEqualDeterministic(
        await fs.readFile(p100a),
        await fs.readFile(p100b),
        'Particles 5000 non-linear seek frame 100',
      );
    },
  },
];

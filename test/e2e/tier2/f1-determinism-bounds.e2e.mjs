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

function assertCliDomainFailure(res, pattern, label) {
  assert.notEqual(res.code, 0, `${label}: expected non-zero exit code, got 0`);
  assert.doesNotMatch(
    res.stderr,
    /Cannot find module|ERR_MODULE_NOT_FOUND/i,
    `${label}: failed due to missing module instead of domain validation:\n${res.stderr}`,
  );
  const combined = `${res.stderr}\n${res.stdout}`;
  assert.ok(combined.trim().length > 0, `${label}: expected diagnostic output`);
  if (pattern) {
    assert.match(combined, pattern, `${label}: unexpected diagnostic:\n${combined}`);
  }
}

export const tests = [
  {
    id: 'T2-F1-01',
    tier: 2,
    feature: 'F1',
    name: 'Composition, Sequence, and Series reject zero, negative, and fractional frame/rate bounds',
    async run(ctx) {
      const { Composition, Sequence, Series } = await loadSdk(ctx);

      assert.throws(() => new Composition({ id: '', durationInFrames: 10 }), TypeError);
      assert.throws(() => new Composition({ id: '   ', durationInFrames: 10 }), TypeError);
      assert.throws(() => new Composition({ id: 'zero-dur', durationInFrames: 0 }), RangeError);
      assert.throws(() => new Composition({ id: 'neg-dur', durationInFrames: -5 }), RangeError);
      assert.throws(() => new Composition({ id: 'frac-dur', durationInFrames: 1.5 }), RangeError);
      assert.throws(() => new Composition({ id: 'zero-fps', durationInFrames: 10, fps: 0 }), RangeError);
      assert.throws(() => new Composition({ id: 'zero-dim', width: 0, height: 1080, durationInFrames: 10 }), RangeError);

      assert.throws(() => new Sequence({ from: 0, durationInFrames: 0 }), RangeError);
      assert.throws(() => new Sequence({ from: NaN, durationInFrames: 10 }), RangeError);
      assert.throws(() => new Sequence({ from: 0, durationInFrames: 10, playbackRate: 0 }), RangeError);

      const series = new Series({ startFrame: 0 });
      assert.throws(() => series.add({ durationInFrames: 0 }), RangeError);
      assert.throws(() => series.add({ durationInFrames: 10, playbackRate: -1 }), RangeError);

      const minComp = new Composition({ id: 'min-1f', durationInFrames: 1, fps: 60 });
      const compCtx = await minComp.setup();
      assert.throws(() => minComp.evaluate(1.5, compCtx), TypeError);
      assert.throws(() => minComp.evaluate(NaN, compCtx), TypeError);
      minComp.evaluate(0, compCtx);
    },
  },
  {
    id: 'T2-F1-02',
    tier: 2,
    feature: 'F1',
    name: 'Non-linear seek extremes (0 -> 59 -> 29 -> 0 -> 59 -> 29) produce bit-identical PNGs',
    timeoutMs: 90_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);
      await assertFremionBinPresent(ctx);

      const importUrl = pathToFileURL(path.join(ctx.repoRoot, 'src', 'index.js')).href;
      const scenePath = path.join(ctx.tempDir, 'seek-scene.js');
      await fs.writeFile(
        scenePath,
        `import { PALETTE, TextNode, signal, computed } from ${JSON.stringify(importUrl)};

export const id = 't2-f1-02-seek';
export const width = 1920;
export const height = 1080;
export const fps = 60;
export const durationInFrames = 60;

export async function setup(ctx) {
  const frameSig = signal(0);
  const labelSig = computed(() => \`Khung hình \${frameSig.value}\`);
  const node = new TextNode({
    id: 'seek_label',
    text: 'Khung hình 0',
    x: 0,
    y: 0,
    fontSize: 56,
    color: PALETTE.inkPure,
    opacity: 0,
  });
  ctx.stage.add(node);
  ctx.timeline.to(node, { x: 240, opacity: 1 }, { at: 0, duration: 59 / 60, ease: 'power3.inOut' });
  ctx.timeline.action(0, 59 / 60, (p) => {
    frameSig.value = Math.round(p * 59);
    node.text = labelSig.value;
  }, { persist: true });
}

export default { id, width, height, fps, durationInFrames, setup };
`,
        'utf8',
      );

      const frames = [
        [0, 'f0_a.png'],
        [59, 'f59_a.png'],
        [29, 'f29_a.png'],
        [0, 'f0_b.png'],
        [59, 'f59_b.png'],
        [29, 'f29_b.png'],
      ];

      const buffers = new Map();
      for (const [frame, fileName] of frames) {
        const outPng = path.join(ctx.tempDir, fileName);
        const res = await ctx.cli.runFremion([
          'thumbnail',
          scenePath,
          '--frame',
          String(frame),
          '--out',
          outPng,
        ]);
        assert.equal(res.code, 0, `thumbnail frame ${frame} failed:\n${res.stderr}`);
        buffers.set(fileName, await fs.readFile(outPng));
      }

      ctx.assert.assertBufferEqualDeterministic(buffers.get('f0_a.png'), buffers.get('f0_b.png'), 'frame 0 seek');
      ctx.assert.assertBufferEqualDeterministic(buffers.get('f29_a.png'), buffers.get('f29_b.png'), 'frame 29 seek');
      ctx.assert.assertBufferEqualDeterministic(buffers.get('f59_a.png'), buffers.get('f59_b.png'), 'frame 59 seek');
    },
  },
  {
    id: 'T2-F1-03',
    tier: 2,
    feature: 'F1',
    name: 'Overlapping tweens and pre-captured from baselines hold under reverse/random seeks',
    async run(ctx) {
      const { Composition, Node, Timeline } = await loadSdk(ctx);

      const comp = new Composition({ id: 't2-f1-03-overlap', durationInFrames: 90, fps: 60 });
      let node;
      let tl;
      const compCtx = await comp.setup({}, {
        timeline: new Timeline({ fps: 60, duration: 1.5 }),
      });
      tl = compCtx.timeline;
      node = new Node({
        id: 'overlap_target',
        x: 0,
        blendMode: 'source-over',
        glowColor: '#060608',
      });
      compCtx.stage.add(node);

      tl.to(node, { x: 200, blendMode: 'lighter', glowColor: '#EAB308' }, { at: 0, duration: 1.0, ease: 'linear' });
      tl.to(node, { x: -100 }, { at: 0.5, duration: 1.0, ease: 'linear' });
      tl.bake();

      // Seek 45 -> 0 -> 30 -> 45 -> 30 -> 15
      tl.evaluateFrame(45);
      const x45First = node.x;

      tl.evaluateFrame(0);
      assert.equal(node.x, 0);
      assert.equal(node.blendMode, 'source-over');

      tl.evaluateFrame(15); // rawP = 0.25 (< 0.5): discrete string must hold startVal, never 0
      assert.equal(node.blendMode, 'source-over');
      assert.ok(!String(node.glowColor).includes('NaN'), `Unexpected color: ${node.glowColor}`);

      tl.evaluateFrame(30); // rawP = 0.5: switches to 'lighter'
      const x30First = node.x;
      assert.equal(node.blendMode, 'lighter');

      tl.evaluateFrame(45);
      assert.equal(node.x, x45First);

      tl.evaluateFrame(30);
      assert.equal(node.x, x30First);
    },
  },
  {
    id: 'T2-F1-04',
    tier: 2,
    feature: 'F1',
    name: 'RenderGate timeout rejection, cancelRender abort, and duplicate continueRender idempotency',
    async run(ctx) {
      const { RenderGate } = await loadSdk(ctx);

      // (a) Timeout rejection
      const gateTimeout = new RenderGate();
      gateTimeout.delayRender('hang', { timeoutMs: 40 });
      await assert.rejects(gateTimeout.waitForReady({ checkFonts: false, checkMedia: false }), /timeout/i);

      // (b) cancelRender abort
      const gateCancel = new RenderGate();
      gateCancel.delayRender('will-abort', { timeoutMs: 5000 });
      const waitPromise = gateCancel.waitForReady({ checkFonts: false, checkMedia: false });
      gateCancel.cancelRender(new Error('abort-e2e'));
      await assert.rejects(waitPromise, /abort-e2e/);

      // (c) Duplicate continueRender idempotency
      const gateDup = new RenderGate();
      const handle = gateDup.delayRender('ok-handle', { timeoutMs: 5000 });
      assert.equal(gateDup.pendingCount, 1);
      gateDup.continueRender(handle);
      gateDup.continueRender(handle);
      assert.equal(gateDup.pendingCount, 0);
      await gateDup.waitForReady({ checkFonts: false, checkMedia: false });
    },
  },
  {
    id: 'T2-F1-05',
    tier: 2,
    feature: 'F1',
    name: 'Invalid easing presets and cubicBezier/spring/interpolate out-of-bounds rejection',
    async run(ctx) {
      const { resolveEasing, cubicBezier, spring, interpolate } = await loadSdk(ctx);

      assert.throws(() => resolveEasing('cubic.typo'), /Unknown easing preset/i);
      assert.throws(() => cubicBezier(-0.1, 0, 1, 1), RangeError);
      assert.throws(() => cubicBezier(0, 0, 1.1, 1), RangeError);

      const extremeInflect = cubicBezier(0.999, 0, 0.001, 1);
      const midY = extremeInflect(0.5);
      assert.ok(Number.isFinite(midY) && midY >= 0 && midY <= 1, `Expected finite in [0,1], got ${midY}`);

      assert.throws(() => spring({ frame: NaN }), TypeError);
      assert.throws(() => spring({ frame: 10, config: { damping: 0 } }), RangeError);
      assert.throws(() => spring({ frame: 10, durationInFrames: 0 }), RangeError);

      assert.throws(() => interpolate(5, [0, 10, 5], [0, 1, 2]), RangeError);
      assert.throws(() => interpolate(5, [0], [0]), RangeError);
      assert.throws(() => interpolate(5, [0, 10], [0, 1, 2]), RangeError);
    },
  },
  {
    id: 'T2-F1-06',
    tier: 2,
    feature: 'F1',
    name: 'PRNG seed edge bounds (0, 0xffffffff, NaN, int(min,max), pseudoNoise) remain deterministic',
    async run(ctx) {
      const { createPrng, deriveSeed, pseudoNoise } = await loadSdk(ctx);

      for (const seed of [0, -1, 0xffffffff, NaN]) {
        const a = createPrng(seed);
        const b = createPrng(seed);
        for (let i = 0; i < 8; i++) {
          const va = a.next();
          const vb = b.next();
          assert.equal(va, vb, `Seed ${seed} diverged at step ${i}`);
          assert.ok(va >= 0 && va < 1, `Value out of [0,1): ${va}`);
        }
      }

      const prng = createPrng(1337);
      assert.equal(prng.int(7, 7), 7);
      assert.throws(() => prng.int(10, 5), RangeError);
      assert.throws(() => prng.int(0, NaN), RangeError);

      const s1 = deriveSeed(1337, 'Tiếng Việt');
      const s2 = deriveSeed(1337, 'Tiếng Việt');
      assert.equal(s1, s2);
      assert.equal(pseudoNoise(1337, NaN), 0);
    },
  },
  {
    id: 'T2-F1-07',
    tier: 2,
    feature: 'F1',
    name: 'CLI fremion thumbnail rejects negative and out-of-range --frame bounds',
    async run(ctx) {
      await assertFremionBinPresent(ctx);
      const scenePath = await ctx.fixtures.writeFremionScene(ctx.tempDir, {
        repoRoot: ctx.repoRoot,
        durationInFrames: 60,
      });

      const negOut = path.join(ctx.tempDir, 'neg.png');
      const resNeg = await ctx.cli.runFremion(['thumbnail', scenePath, '--frame', '-1', '--out', negOut]);
      assertCliDomainFailure(resNeg, /frame|range|negative|invalid|bounds/i, 'thumbnail --frame -1');

      const overOut = path.join(ctx.tempDir, 'over.png');
      const resOver = await ctx.cli.runFremion(['thumbnail', scenePath, '--frame', '99999', '--out', overOut]);
      assertCliDomainFailure(resOver, /frame|range|out of bounds|exceeds|invalid/i, 'thumbnail --frame 99999');
    },
  },
];

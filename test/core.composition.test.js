import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { Composition, Sequence, Series, RenderGate } from '../src/core/composition.js';
import { Node } from '../src/core/node.js';

const execFileAsync = promisify(execFile);

test('Sequence and Series compute exact active ranges, local frames, and playbackRate offsets', () => {
  const n1 = new Node({ id: 'n1' });
  const n2 = new Node({ id: 'n2' });
  const series = new Series({ startFrame: 10, name: 'intro' })
    .add({ durationInFrames: 60, playbackRate: 2, name: 'fast', node: n1 }) // from: 10, parentDur=30 [10, 40)
    .add({ durationInFrames: 45, offset: 5, name: 'next', node: n2 });     // from: 10 + 30 + 5 = 45, [45, 90)

  assert.equal(series.sequences[0].from, 10);
  assert.equal(series.sequences[0].getDurationInParentFrames(), 30);
  assert.equal(series.sequences[1].from, 45);
  assert.equal(series.getTotalDurationInFrames(), 80); // 45 + 45 - 10

  assert.equal(series.sequences[0].isActive(9), false);
  assert.equal(series.sequences[0].isActive(10), true);
  assert.equal(series.sequences[0].getLocalFrame(25), 30); // (25 - 10) * 2
  assert.equal(series.sequences[0].getLocalFrame(39), 58);
  assert.equal(series.sequences[0].isActive(40), false);
  assert.equal(series.sequences[0].getLocalFrame(40), null);

  // Gap at frame 40..44 between fast [10,40) and next [45,90)
  series.applyFrame(40);
  assert.equal(n1.visible, false);
  assert.equal(n2.visible, false);
  assert.equal(series.getActiveSequence(40), null);

  // At frame 50, only seq1 is active (no overlap with fast!)
  series.applyFrame(50);
  assert.equal(n1.visible, false);
  assert.equal(n2.visible, true);
  assert.equal(series.getActiveSequence(50), series.sequences[1]);

  series.applyFrame(75);
  assert.equal(n1.visible, false);
  assert.equal(n2.visible, true);
  assert.equal(series.getActiveSequence(75), series.sequences[1]);

  assert.throws(() => new Sequence({ durationInFrames: 0 }), RangeError);
  assert.throws(() => new Sequence({ durationInFrames: 10, playbackRate: 0 }), RangeError);
});

test('Series and Sequence handle slow-mo playbackRate < 1, zero/negative offsets, shared nodes, and localFrame bounds', () => {
  // Single-item Series with playbackRate = 2 and playbackRate = 0.5
  const fastSeries = new Series().add({ durationInFrames: 60, playbackRate: 2 });
  assert.equal(fastSeries.getTotalDurationInFrames(), 30);

  const slowSeries = new Series().add({ durationInFrames: 60, playbackRate: 0.5 });
  assert.equal(slowSeries.getTotalDurationInFrames(), 120);
  assert.equal(slowSeries.sequences[0].isActive(80), true);
  assert.equal(slowSeries.sequences[0].getLocalFrame(80), 40);
  assert.equal(slowSeries.sequences[0].getLocalFrame(119), 59);
  assert.equal(slowSeries.sequences[0].isActive(120), false);

  // Adjacent playbackRate > 1 and < 1 with offset: 0 (zero gaps, zero overlaps)
  const nA = new Node({ id: 'a' });
  const nB = new Node({ id: 'b' });
  const adj = new Series()
    .add({ durationInFrames: 60, playbackRate: 2, node: nA })   // [0, 30)
    .add({ durationInFrames: 60, playbackRate: 0.5, node: nB }); // [30, 150)
  assert.equal(adj.getTotalDurationInFrames(), 150);
  assert.equal(adj.getActiveSequence(29)?.name, 'series_0');
  assert.equal(adj.getActiveSequence(29)?.getLocalFrame(29), 58);
  assert.equal(adj.getActiveSequence(30)?.name, 'series_1');
  assert.equal(adj.getActiveSequence(149)?.getLocalFrame(149), 59);

  // Intentional negative offset overlap keeps both visible and respects maxEnd
  const overlapA = new Node({ id: 'oa' });
  const overlapB = new Node({ id: 'ob' });
  const overlap = new Series()
    .add({ durationInFrames: 40, node: overlapA })
    .add({ durationInFrames: 20, offset: -10, node: overlapB }); // [30, 50)
  assert.equal(overlap.getTotalDurationInFrames(), 50);
  overlap.applyFrame(35);
  assert.equal(overlapA.visible, true);
  assert.equal(overlapB.visible, true);

  // Shared node across multiple Series sequences: inactive pass runs before active pass
  const shared = new Node({ id: 'shared' });
  const sharedSeries = new Series()
    .add({ durationInFrames: 30, node: shared })
    .add({ durationInFrames: 30, node: shared });
  sharedSeries.applyFrame(45);
  assert.equal(shared.visible, true);

  // Standalone Sequence progress & localFrame clamping
  const seq = new Sequence({ from: 10, durationInFrames: 1, playbackRate: 10 });
  assert.equal(seq.getDurationInParentFrames(), 1);
  assert.equal(seq.isActive(10), true);
  assert.equal(seq.getLocalFrame(10), 0);
  assert.equal(seq.getProgress(10), 0);
  assert.equal(seq.getProgress(11), 1);
});

test('RenderGate blocks waitForReady until continueRender releases all handles and propagates cancelRender / timeout', async () => {
  const gate = new RenderGate();
  let resolved = false;

  const h1 = gate.delayRender('fonts', { timeoutMs: 2000 });
  const h2 = gate.delayRender('katex', { timeoutMs: 2000 });
  assert.equal(gate.pendingCount, 2);

  const p = gate.waitForReady({ checkFonts: false, checkMedia: false }).then(() => {
    resolved = true;
  });

  await new Promise((r) => setTimeout(r, 15));
  assert.equal(resolved, false);

  gate.continueRender(h1);
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(resolved, false);

  gate.continueRender(h2);
  await p;
  assert.equal(resolved, true);

  // cancelRender rejects waitForReady
  const gateErr = new RenderGate();
  gateErr.delayRender('audio');
  gateErr.cancelRender(new Error('decode failed'));
  await assert.rejects(() => gateErr.waitForReady({ checkFonts: false, checkMedia: false }), /decode failed/);

  // Timeout triggers rejection
  const gateTimeout = new RenderGate();
  gateTimeout.delayRender('slow_asset', { timeoutMs: 25 });
  await assert.rejects(() => gateTimeout.waitForReady({ checkFonts: false, checkMedia: false }), /RenderGate timeout/);
});

test('RenderGate awaits document.fonts.ready when document is present', async () => {
  const prevDoc = globalThis.document;
  let fontsResolved = false;
  let releaseFonts;
  globalThis.document = {
    fonts: {
      ready: new Promise((res) => {
        releaseFonts = () => {
          fontsResolved = true;
          res();
        };
      }),
    },
    images: [],
  };

  try {
    const gate = new RenderGate();
    let gateDone = false;
    const waitP = gate.waitForReady().then(() => {
      gateDone = true;
    });

    await new Promise((r) => setTimeout(r, 10));
    assert.equal(gateDone, false);

    releaseFonts();
    await waitP;
    assert.equal(fontsResolved, true);
    assert.equal(gateDone, true);
  } finally {
    if (prevDoc === undefined) delete globalThis.document;
    else globalThis.document = prevDoc;
  }
});

test('Composition validates metadata, executes async setup/RenderGate, and runs pure evaluate(frame, ctx)', async () => {
  assert.throws(() => new Composition({ id: '', durationInFrames: 60 }), TypeError);
  assert.throws(() => new Composition({ id: 'bad', durationInFrames: 0 }), RangeError);
  assert.throws(() => new Composition({ id: 'bad2', durationInFrames: 10.5 }), RangeError);

  const comp = new Composition({
    id: 'limit-proof',
    width: 1920,
    height: 1080,
    fps: 60,
    durationInFrames: 120,
    defaultProps: { title: 'Default' },
    async setup(ctx) {
      const n = new Node({ id: 'hero', x: 0 });
      ctx.stage.add(n);
      ctx.addSequence({ from: 30, durationInFrames: 60, node: n });
      ctx.timeline.to(n, { x: 240 }, { at: 0, duration: 2, ease: 'linear' });
      const h = ctx.delayRender('async-prep');
      queueMicrotask(() => ctx.continueRender(h));
    },
    evaluate(frame, ctx) {
      ctx.evaluatedAt = frame;
    },
  });

  const ctx = await comp.setup({ title: 'Override' });
  assert.equal(ctx.props.title, 'Override');

  comp.evaluate(15, ctx);
  assert.equal(ctx.evaluatedAt, 15);
  assert.equal(ctx.stage.root.children[0].visible, false);
  assert.equal(ctx.stage.root.children[0].x, 30);

  comp.evaluateFrame(60, ctx);
  assert.equal(ctx.stage.root.children[0].visible, true);
  assert.equal(ctx.stage.root.children[0].x, 120);

  assert.throws(() => comp.evaluate(12.5, ctx), TypeError);
});

test('RenderGate timeout rejects cleanly in an isolated standalone process (no Node exit 13) and guards post-cancel delayRender', async () => {
  const timeoutScript = `
    import { RenderGate } from './src/core/composition.js';
    const g = new RenderGate();
    g.delayRender('x', { timeoutMs: 40 });
    try {
      await g.waitForReady({ checkFonts: false, checkMedia: false });
      process.exit(2);
    } catch (e) {
      console.log('REJECTED:' + e.message);
    }
  `;
  const { stdout } = await execFileAsync(process.execPath, ['--input-type=module', '-e', timeoutScript], {
    cwd: process.cwd(),
  });
  assert.match(stdout, /REJECTED:RenderGate timeout after 40ms waiting for "x"/);

  const postCancelScript = `
    import { RenderGate } from './src/core/composition.js';
    const g = new RenderGate();
    g.cancelRender(new Error('aborted'));
    g.delayRender('late', { timeoutMs: 30000 });
    console.log('PENDING:' + g.pendingCount);
  `;
  const res2 = await execFileAsync(process.execPath, ['--input-type=module', '-e', postCancelScript], {
    cwd: process.cwd(),
  });
  assert.equal(res2.stdout.trim(), 'PENDING:0');
});

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import {
  Composition,
  resolveSceneMetadata,
} from '../src/core/composition.js';
import { Node, Group } from '../src/core/node.js';
import { Stage } from '../src/core/stage.js';
import { Timeline } from '../src/core/timeline.js';
import { FlexRow } from '../src/core/layout.js';
import { signal, computed } from '../src/core/signal.js';
import { PALETTE, TYPOGRAPHY } from '../src/core/palette.js';
import {
  DecimalNumber,
  Variable,
  Odometer,
} from '../src/primitives/numeric-readout.js';
import {
  TracedPath,
  GridWarp,
  applyPointwiseFunction,
} from '../src/primitives/space-warp.js';
import {
  Axes,
  PolarPlane,
  LinearTransformGrid,
} from '../src/primitives/axes.js';
import { VectorPath } from '../src/primitives/vector-path.js';
import { resolveToolchain } from './e2e/lib/toolchain.mjs';
import { withPage } from './e2e/lib/cdp-browser.mjs';

function createRecordingCtx() {
  const ops = [];
  const ctx = {
    font: '',
    fillStyle: '#000',
    strokeStyle: '#000',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    shadowColor: 'rgba(0,0,0,0)',
    shadowBlur: 0,
    save() { ops.push(['save']); },
    restore() { ops.push(['restore']); },
    beginPath() { ops.push(['beginPath']); },
    moveTo(x, y) { ops.push(['moveTo', x, y]); },
    lineTo(x, y) { ops.push(['lineTo', x, y]); },
    arc(x, y, r, s, e) { ops.push(['arc', x, y, r, s, e]); },
    bezierCurveTo(c1x, c1y, c2x, c2y, x, y) { ops.push(['bezierCurveTo', c1x, c1y, c2x, c2y, x, y]); },
    closePath() { ops.push(['closePath']); },
    fill(rule) { ops.push(['fill', rule]); },
    stroke() { ops.push(['stroke', this.strokeStyle, this.lineWidth, this.globalAlpha]); },
    setLineDash() {},
    fillText(text, x, y) { ops.push(['fillText', text, x, y, this.font, this.fillStyle]); },
    rect(x, y, w, h) { ops.push(['rect', x, y, w, h]); },
    clip() { ops.push(['clip']); },
    translate(x, y) { ops.push(['translate', x, y]); },
    rotate(r) { ops.push(['rotate', r]); },
    scale(x, y) { ops.push(['scale', x, y]); },
    transform() {},
    fillRect() {},
    createRadialGradient() { return { addColorStop() {} }; },
    createPattern() { return null; },
  };
  return { ctx, ops };
}

test('resolveSceneMetadata & Composition.fromScene handle async calculateMetadata, relayout hook, and strict validation', async () => {
  // Static scene without calculateMetadata retains strict durationInFrames requirement
  await assert.rejects(
    () => resolveSceneMetadata({ id: 'missing-dur' }),
    RangeError,
  );

  const staticMeta = await resolveSceneMetadata({
    id: 'static-ok',
    durationInFrames: 180,
    defaultProps: { title: 'A', count: 1 },
  }, { props: { count: 2 } });
  assert.equal(staticMeta.id, 'static-ok');
  assert.equal(staticMeta.width, 1920);
  assert.equal(staticMeta.height, 1080);
  assert.equal(staticMeta.fps, 60);
  assert.equal(staticMeta.durationInFrames, 180);
  assert.deepEqual(staticMeta.props, { title: 'A', count: 2 });
  assert.equal(staticMeta.hasDynamicMetadata, false);

  // Async calculateMetadata overrides dimensions, fps, durationInFrames, and merges props
  let seenArgs = null;
  const dynamicDef = {
    id: 'dyn-scene',
    defaultProps: { beats: 3, label: 'Gốc' },
    async calculateMetadata(arg) {
      seenArgs = arg;
      await Promise.resolve();
      return {
        width: 1280,
        height: 720,
        fps: 30,
        durationInFrames: arg.props.beats * 30,
        props: { computedTotal: arg.props.beats * 10 },
      };
    },
    setup(ctx) {
      const n = new Node({ id: 'child', x: 10 });
      ctx.stage.add(n);
    },
  };

  const dynMeta = await resolveSceneMetadata(dynamicDef, { props: { beats: 5 } });
  assert.equal(seenArgs.props.beats, 5);
  assert.equal(seenArgs.props.label, 'Gốc');
  assert.equal(dynMeta.width, 1280);
  assert.equal(dynMeta.height, 720);
  assert.equal(dynMeta.fps, 30);
  assert.equal(dynMeta.durationInFrames, 150);
  assert.deepEqual(dynMeta.props, { beats: 5, label: 'Gốc', computedTotal: 50 });
  assert.equal(dynMeta.hasDynamicMetadata, true);

  // Composition.fromScene + stage.relayout() hook after renderGate.waitForReady()
  const comp = await Composition.fromScene(dynamicDef, { props: { beats: 4 } });
  assert.equal(comp.durationInFrames, 120);
  assert.equal(comp.width, 1280);
  let relayoutCalls = 0;
  const customStage = new Stage({ width: comp.width, height: comp.height, fps: comp.fps, grainOpacity: 0 });
  customStage.relayout = () => {
    relayoutCalls++;
  };
  const ctx = await comp.setup({}, { stage: customStage });
  assert.equal(relayoutCalls, 1);
  assert.equal(customStage._composition, comp);
  assert.equal(ctx.props.computedTotal, 40);

  // Loud error conditions
  await assert.rejects(
    () => resolveSceneMetadata({ id: 'bad-null', calculateMetadata: async () => null }),
    TypeError,
  );
  await assert.rejects(
    () => resolveSceneMetadata({ id: 'bad-arr', calculateMetadata: async () => [] }),
    TypeError,
  );
  await assert.rejects(
    () => resolveSceneMetadata({ id: 'bad-dur', calculateMetadata: async () => ({ durationInFrames: 0 }) }),
    RangeError,
  );
  await assert.rejects(
    () => resolveSceneMetadata({ id: 'bad-w', calculateMetadata: async () => ({ width: -10, durationInFrames: 60 }) }),
    RangeError,
  );
  await assert.rejects(
    () => resolveSceneMetadata({ id: 'bad-fps', calculateMetadata: async () => ({ fps: 0, durationInFrames: 60 }) }),
    RangeError,
  );
  await assert.rejects(
    () => resolveSceneMetadata({ id: 'bad-calc', durationInFrames: 60, calculateMetadata: 123 }),
    TypeError,
  );
});

test('Composition.setup preserves post-RenderGate stage.relayout() positions across timeline.evaluate(0)', async () => {
  class ResizableBox extends Node {
    constructor(opts = {}) {
      super(opts);
      this.w = opts.w ?? 60;
      this.h = opts.h ?? 40;
    }
    getLocalBounds() {
      return { x: -this.w * 0.5, y: -this.h * 0.5, width: this.w, height: this.h };
    }
  }

  let boxA;
  let boxB;
  let row;
  const comp = new Composition({
    id: 'relayout-preserve',
    durationInFrames: 60,
    setup(ctx) {
      boxA = new ResizableBox({ id: 'boxA', w: 60, h: 40 });
      boxB = new ResizableBox({ id: 'boxB', w: 60, h: 40 });
      row = new FlexRow({ gap: 20 }).add(boxA, boxB);
      ctx.stage.add(row);
      ctx.timeline.to(boxA, { opacity: 0.9 }, { at: 0.2, duration: 0.3 });
      // Simulate async font/media load changing boxA width before RenderGate settles
      const h = ctx.delayRender('font-resize');
      queueMicrotask(() => {
        boxA.w = 180;
        ctx.continueRender(h);
      });
    },
  });

  const ctx = await comp.setup({}, { readyOptions: { checkFonts: false, checkMedia: false } });
  // After RenderGate + relayout, FlexRow has total width = 180 + 20 + 60 = 260 -> [-130..130]
  // boxA center = -130 + 90 = -40; boxB center = -130 + 180 + 20 + 30 = +100
  assert.equal(boxA.x, -40);
  assert.equal(boxB.x, 100);

  // Evaluating frame 0 must NOT revert boxA/boxB back to pre-relayout (-40 -> -40? pre-relayout was -40/+40 for w=60!)
  // Wait: pre-relayout (w=60, w=60, gap=20 -> total 140 -> [-70..70]): boxA.x was -40, boxB.x was +40!
  comp.evaluate(0, ctx);
  assert.equal(boxA.x, -40);
  assert.equal(boxB.x, 100, 'evaluate(0) must NOT revert post-relayout boxB.x back to pre-relayout 40');
});

test('DecimalNumber, Variable, and Odometer support Signal/Computed/.get(), tabular bounds, NFC, and 0->500->120->500 seek invariance', () => {
  // Validation errors
  assert.throws(() => new DecimalNumber({ value: NaN }), RangeError);
  assert.throws(() => new DecimalNumber({ value: '123' }), TypeError);
  assert.throws(() => new DecimalNumber({ decimals: -1 }), RangeError);
  assert.throws(() => new DecimalNumber({ fontSize: 0 }), RangeError);
  assert.throws(() => new Variable({ name: 42 }), TypeError);
  assert.throws(() => new Odometer({ integerDigits: 0 }), RangeError);
  assert.throws(() => new Odometer({ decimals: -1 }), RangeError);
  assert.throws(() => new Odometer({ slotHeight: 0 }), RangeError);

  // Tabular fixed-width digit advance: 11.11 and 88.88 have identical width
  const dnNarrow = new DecimalNumber({ value: 11.11, decimals: 2, fontSize: 40 });
  const dnWide = new DecimalNumber({ value: 88.88, decimals: 2, fontSize: 40 });
  assert.equal(dnNarrow.isTimeDependent, false);
  assert.equal(dnNarrow.getLocalBounds().width, dnWide.getLocalBounds().width);
  assert.equal(dnNarrow.formatValue(-0.001), '0.00'); // avoids -0.00
  assert.ok(!/georgia/i.test(dnNarrow.fontFamily));

  // Signal + Computed + .get() reactivity
  const xSig = signal(2);
  const squared = computed(() => xSig.value * xSig.value);
  let customVal = 10;
  const customGet = { get: () => customVal };

  const dnSig = new DecimalNumber({ value: squared, decimals: 1, prefix: 'f(x)=', unit: 'm/s' });
  const varSig = new Variable({
    name: 'Biê\u0301n',
    value: xSig,
    decimals: 2,
    unit: 'đơn vi\u0323',
    fontFamily: 'Georgia, "JetBrains Mono"',
  });
  const odoCustom = new Odometer({ value: customGet, integerDigits: 3, decimals: 1 });

  assert.equal(dnSig.isTimeDependent, true);
  assert.equal(varSig.isTimeDependent, true);
  assert.equal(odoCustom.isTimeDependent, true);
  assert.equal(varSig.name, 'Biến'); // NFC
  assert.ok(!/georgia/i.test(varSig.fontFamily));
  assert.equal(dnSig.value, 4);
  assert.equal(dnSig.formatValue(), 'f(x)=4.0 m/s');

  xSig.value = 3;
  assert.equal(dnSig.value, 9);
  assert.equal(varSig.formatText(), 'Biến = 3.00 đơn vị');

  customVal = 25.4;
  assert.equal(odoCustom.value, 25.4);

  // Odometer deterministic fractional wheel offsets
  const odo = new Odometer({ value: 9.5, integerDigits: 3, decimals: 0 });
  const off95 = odo.getDigitOffsets(9.5);
  assert.equal(off95.slots[2].digit, 9); // units place
  assert.equal(off95.slots[2].fraction, 0.5);
  assert.equal(off95.slots[1].digit, 0); // tens place rolling smoothly 0 -> 1
  assert.equal(off95.slots[1].fraction, 0.5);
  assert.equal(off95.slots[0].digit, 0); // hundreds place stationary
  assert.equal(off95.slots[0].fraction, 0);

  // Seek invariance 0 -> 500 -> 120 -> 500 with Timeline.to on DecimalNumber, Variable, Odometer
  const stage = new Stage({ grainOpacity: 0 });
  const dnAnim = new DecimalNumber({ value: 0, decimals: 2 });
  const varAnim = new Variable({ name: 't', value: 0, decimals: 2 });
  const odoAnim = new Odometer({ value: 0, integerDigits: 4, decimals: 1 });
  stage.add(dnAnim, varAnim, odoAnim);

  const tl = new Timeline({ fps: 60, duration: 9 });
  tl.registerRoot(stage.root);
  tl.to(dnAnim, { value: 120 }, { at: 0, duration: 8.5, ease: 'linear' });
  tl.to(varAnim, { value: 60 }, { at: 0, duration: 8.5, ease: 'linear' });
  tl.to(odoAnim, { value: 250 }, { at: 0, duration: 8.5, ease: 'linear' });
  tl.bake();

  const snapshotAt = (f) => {
    tl.evaluateFrame(f);
    const { ctx } = createRecordingCtx();
    stage.renderFrame(ctx, f / 60, { frame: f });
    return {
      dn: dnAnim.value,
      dnB: dnAnim.getLocalBounds(),
      v: varAnim.value,
      vB: varAnim.getLocalBounds(),
      odo: odoAnim.value,
      odoSlots: odoAnim.getDigitOffsets(),
    };
  };

  snapshotAt(0);
  const f500A = snapshotAt(500);
  const f120A = snapshotAt(120);
  const f500B = snapshotAt(500);
  const f120B = snapshotAt(120);

  assert.deepEqual(f500A, f500B);
  assert.deepEqual(f120A, f120B);
  assert.ok(f500A.dn > f120A.dn);
  assert.ok(f500A.odo > f120A.odo);

  // Enumerable `value` for static-hold dedup & timeline snapshot parity + large Odometer precision + Signal safety
  assert.ok(Object.keys(dnAnim).includes('value'));
  assert.ok(Object.keys(varAnim).includes('value'));
  assert.ok(Object.keys(odoAnim).includes('value'));
  assert.equal(varAnim.separatorColor, PALETTE.inkMuted);

  const bigOdo = new Odometer({ value: 12345678.5, integerDigits: 8, decimals: 2 });
  const bigOff = bigOdo.getDigitOffsets();
  assert.equal(bigOff.slots[bigOff.slots.length - 1].digit, 0);
  assert.equal(bigOff.slots[bigOff.slots.length - 2].digit, 5);
  assert.equal(bigOff.slots[bigOff.slots.length - 3].digit, 8);
});

test('TracedPath, GridWarp, and applyPointwiseFunction enforce singularity safety, bounds, and 0->500->120->500 seek invariance', async () => {
  // Validation errors
  assert.throws(() => applyPointwiseFunction('not-array', (x, y) => ({ x, y })), TypeError);
  assert.throws(() => applyPointwiseFunction([], 'not-fn'), TypeError);
  assert.throws(() => applyPointwiseFunction([], (x, y) => ({ x, y }), NaN), RangeError);
  assert.throws(() => new TracedPath({}), TypeError);
  assert.throws(() => new TracedPath({ samplePointFn: () => ({ x: 0, y: 0 }), samples: 1 }), RangeError);
  assert.throws(() => new TracedPath({ samplePointFn: () => ({ x: 0, y: 0 }), sampleFps: 0 }), RangeError);
  assert.throws(() => new TracedPath({ samplePointFn: () => ({ x: 0, y: 0 }), tailDuration: -1 }), RangeError);
  assert.throws(() => new GridWarp({ subdivisions: 1 }), RangeError);
  assert.throws(() => new GridWarp({ progress: Infinity }), RangeError);

  // applyPointwiseFunction handles singular outputs cleanly (null break, zero NaNs)
  const warped = applyPointwiseFunction(
    [{ x: 0, y: 0 }, { x: 2, y: 0 }, { x: 4, y: 2 }],
    (x, y) => (x === 0 && y === 0 ? { x: 1 / 0, y: NaN } : { x: x * 2, y: y + 1 }),
    0.5,
  );
  assert.equal(warped[0], null);
  assert.deepEqual(warped[1], { x: 3, y: 0.5 });
  assert.deepEqual(warped[2], { x: 6, y: 2.5 });

  // GridWarp exact unwarped bounds & singular warp safety
  const gridUnwarped = new GridWarp({
    width: 600,
    height: 400,
    xRange: [-3, 3],
    yRange: [-2, 2],
    cols: 6,
    rows: 4,
    progress: 0,
    warpFn: (x, y) => ({ x: x * 1.5, y: y * 1.5 }),
  });
  assert.deepEqual(gridUnwarped.getLocalBounds(), { x: -300, y: -200, width: 600, height: 400 });
  gridUnwarped.progress = 1;
  assert.deepEqual(gridUnwarped.getLocalBounds(), { x: -450, y: -300, width: 900, height: 600 });

  const singularGrid = new GridWarp({
    width: 400,
    height: 400,
    xRange: [-2, 2],
    yRange: [-2, 2],
    cols: 4,
    rows: 4,
    warpFn: (x, y) => {
      const r2 = x * x + y * y;
      return r2 < 1e-6 ? { x: Infinity, y: NaN } : { x: x / r2, y: y / r2 };
    },
  });
  const sBounds = singularGrid.getLocalBounds();
  assert.ok(Number.isFinite(sBounds.x) && Number.isFinite(sBounds.width));

  // TracedPath (both samplePointFn and Timeline target tracking) seek invariance 0->500->120->500
  const stage = new Stage({ grainOpacity: 0 });
  const mover = new Node({ id: 'mover', x: -200, y: 0 });
  const tl = new Timeline({ fps: 60, duration: 9 });
  tl.registerRoot(stage.root);
  tl.to(mover, { x: 200, y: 120 }, { at: 0, duration: 8.5, ease: 'power2.inOut' });

  const traceTarget = new TracedPath({
    target: mover,
    timeline: tl,
    sampleFps: 60,
    maxPoints: 600,
    tailDuration: 2.0,
    taper: true,
    fadeTail: true,
  });
  const traceFn = new TracedPath({
    samplePointFn: (t) => (Math.abs(t - 4) < 0.02 ? null : { x: t * 20, y: Math.sin(t) * 80 }),
    sampleFps: 60,
    maxPoints: 600,
  });

  assert.equal(traceTarget.isTimeDependent, true);
  assert.equal(traceFn.isTimeDependent, true);

  stage.add(mover, traceTarget, traceFn);
  tl.bake();

  const evalTraceAt = (f) => {
    tl.evaluateFrame(f);
    const t = f / 60;
    const { ctx } = createRecordingCtx();
    stage.renderFrame(ctx, t, { frame: f });
    return {
      moverPos: { x: mover.x, y: mover.y },
      targetPts: traceTarget.getPoints(t),
      targetBounds: traceTarget.getLocalBounds({ t }),
      fnPts: traceFn.getPoints(t),
      fnBounds: traceFn.getLocalBounds({ t }),
    };
  };

  evalTraceAt(0);
  const t500A = evalTraceAt(500);
  const t120A = evalTraceAt(120);
  const t500B = evalTraceAt(500);
  const t120B = evalTraceAt(120);

  assert.deepEqual(t500A, t500B);
  assert.deepEqual(t120A, t120B);
  assert.ok(t500A.targetPts.length > 0 && t500A.targetBounds.width > 10);
  assert.ok(t500A.fnPts.some((p) => p === null), 'Singular sample at t=4 must produce null subpath break');
  assert.ok(Number.isFinite(t500A.fnBounds.width) && t500A.fnBounds.width > 0);

  // TracedPath O(maxPoints) fast path at large t + TransitionSeries + Signal-bound DecimalNumber isolation
  const comp = new Composition({
    id: 'trace-transition-test',
    durationInFrames: 120,
    setup(c) {
      const zone1 = new Group({ id: 'zone1', x: 50, y: 20 });
      const zone2 = new Group({ id: 'zone2', x: -50, y: 10 });
      const nestedMover = new Node({ id: 'nestedMover', x: 0, y: 0 });
      const sig = signal(10);
      const dn = new DecimalNumber({ id: 'sigDn', value: sig });
      zone1.add(nestedMover, dn);
      c.stage.add(zone1, zone2);

      c.timeline.to(nestedMover, { x: 120, y: 60 }, { at: 0, duration: 2, ease: 'linear' });
      const tr = new TracedPath({ target: nestedMover, timeline: c.timeline, maxPoints: 120 });
      c.stage.add(tr);

      const ts = c.createTransitionSeries();
      ts.add({ durationInFrames: 60, node: zone1 });
      ts.add({ durationInFrames: 60, node: zone2, transition: { type: 'crossfade', durationInFrames: 20 } });
      c._zone1 = zone1;
      c._zone2 = zone2;
      c._dn = dn;
      c._sig = sig;
      c._tr = tr;
    },
  });
  const trCtx = await comp.setup();
  comp.evaluate(45, trCtx); // inside crossfade [40, 60)
  const preVis1 = trCtx._zone1.visible;
  const preOp1 = trCtx._zone1.opacity;
  const preVis2 = trCtx._zone2.visible;
  const preOp2 = trCtx._zone2.opacity;

  const { ctx: rCtx } = createRecordingCtx();
  trCtx.stage.renderFrame(rCtx, 45 / 60, { frame: 45 });

  assert.equal(trCtx._zone1.visible, preVis1);
  assert.equal(trCtx._zone1.opacity, preOp1);
  assert.equal(trCtx._zone2.visible, preVis2);
  assert.equal(trCtx._zone2.opacity, preOp2);
  trCtx._sig.value = 42;
  assert.equal(trCtx._dn.value, 42, 'TracedPath snapshot restore must preserve Signal binding');
  assert.equal(trCtx._tr.sampleAt(3600).length, 120);
});

test('Axes.plotParametric, Axes.plotImplicit (Marching Squares), PolarPlane, and LinearTransformGrid render accurately and seek-invariantly', () => {
  const ax = new Axes({ width: 800, height: 600, xRange: [-4, 4, 1], yRange: [-3, 3, 1] });

  // Validation
  assert.throws(() => ax.plotParametric('not-fn'), TypeError);
  assert.throws(() => ax.plotParametric(() => [0, 0], { tRange: [2, 1] }), RangeError);
  assert.throws(() => ax.plotParametric(() => [0, 0], { samples: 1 }), RangeError);
  assert.throws(() => ax.plotImplicit('not-fn'), TypeError);
  assert.throws(() => ax.plotImplicit((x, y) => x + y, { cols: 1 }), RangeError);

  // Parametric circle r = 2
  const paramCircle = ax.plotParametric(
    (t) => [2 * Math.cos(t), 2 * Math.sin(t)],
    { tRange: [0, Math.PI * 2], samples: 120, stroke: PALETTE.accentAmber },
  );
  assert.ok(paramCircle instanceof VectorPath);
  assert.equal(paramCircle.subpathBreaks.length, 1);
  const pb = paramCircle.getLocalBounds();
  // x in [-2, 2] -> [-200, 200] (w=400); y in [-2, 2] -> [-200, 200] (h=400)
  assert.ok(Math.abs(pb.width - 400) < 4, `Expected ~400px circle width, got ${pb.width}`);
  assert.ok(Math.abs(pb.height - 400) < 4, `Expected ~400px circle height, got ${pb.height}`);

  // Implicit Marching Squares: x^2 + y^2 - 4 = 0 (closed contour r = 2)
  const implicitCircle = ax.plotImplicit((x, y) => x * x + y * y - 4, {
    cols: 64,
    rows: 48,
    stroke: PALETTE.accentTeal,
  });
  assert.ok(implicitCircle instanceof VectorPath);
  assert.ok(implicitCircle.segments.length >= 20);
  assert.ok(implicitCircle.closedSubpaths.some(Boolean), 'Implicit circle should stitch into a closed contour');
  const ib = implicitCircle.getLocalBounds();
  assert.ok(Math.abs(ib.width - 400) < 25, `Expected ~400px implicit circle width, got ${ib.width}`);
  assert.ok(Math.abs(ib.height - 400) < 25, `Expected ~400px implicit circle height, got ${ib.height}`);

  // Implicit hyperbola (saddle test) x * y - 0.5 = 0 -> 2 branches
  const hyperbola = ax.plotImplicit((x, y) => x * y - 0.5, { cols: 40, rows: 30 });
  assert.ok(hyperbola.subpathBreaks.length >= 2);

  // Tiny-magnitude implicit function must not collapse to 0.5 staircases
  const tinyCircle = ax.plotImplicit((x, y) => 1e-15 * (x * x + y * y - 4), {
    cols: 48,
    rows: 36,
  });
  const tb = tinyCircle.getLocalBounds();
  assert.ok(Math.abs(tb.width - 400) < 30, `Expected ~400px tiny-scale circle width, got ${tb.width}`);
  assert.ok(Math.abs(tb.height - 400) < 30, `Expected ~400px tiny-scale circle height, got ${tb.height}`);

  // PolarPlane
  assert.throws(() => new PolarPlane({ radius: 0 }), RangeError);
  assert.throws(() => new PolarPlane({ rMax: -1 }), RangeError);
  assert.throws(() => new PolarPlane({ angleUnit: 'grads' }), RangeError);
  assert.throws(() => new PolarPlane({ fontSize: 0 }), RangeError);
  assert.throws(() => new PolarPlane({ fontSize: NaN }), RangeError);

  const polar = new PolarPlane({ radius: 240, rMax: 4, rStep: 1, angleStepDeg: 45, angleUnit: 'rad' });
  assert.deepEqual(polar.getLocalBounds(), { x: -240, y: -240, width: 480, height: 480 });
  const pRight = polar.polarToPixel(2, 0);
  assert.ok(Math.abs(pRight.x - 120) < 1e-9 && Math.abs(pRight.y) < 1e-9);
  const pBack = polar.pixelToPolar(pRight.x, pRight.y);
  assert.ok(Math.abs(pBack.r - 2) < 1e-9 && Math.abs(pBack.theta) < 1e-9);

  const cardioid = polar.plotPolar((th) => 1.5 * (1 + Math.cos(th)), { samples: 180 });
  assert.ok(cardioid instanceof VectorPath);
  assert.ok(cardioid.segments.length > 50);

  const { ctx: pCtx, ops: pOps } = createRecordingCtx();
  polar.draw(pCtx);
  assert.ok(pOps.some((o) => o[0] === 'fillText' && o[1] === 'π/2'));

  // LinearTransformGrid
  assert.throws(() => new LinearTransformGrid({ matrix: [1, 2, 2, 4] }), RangeError); // det = 0 singular
  assert.doesNotThrow(() => new LinearTransformGrid({ matrix: [1, 2, 2, 4], allowSingular: true }));
  assert.throws(() => new LinearTransformGrid({ matrix: [1, 2, 3] }), RangeError);
  assert.throws(() => new LinearTransformGrid({ fontSize: -4 }), RangeError);
  assert.throws(() => new LinearTransformGrid({ fontSize: Infinity }), RangeError);

  const ltg = new LinearTransformGrid({
    width: 720,
    height: 540,
    matrix: [[2, 1], [0, 1]],
    progress: 0,
  });
  assert.deepEqual(ltg.getLocalBounds(), { x: -360, y: -270, width: 720, height: 540 });
  assert.deepEqual(ltg.transformMathPoint(1, 0, 0), { x: 1, y: 0 });
  assert.deepEqual(ltg.transformMathPoint(1, 1, 1), { x: 3, y: 1 });

  // Seek invariance 0 -> 500 -> 120 -> 500
  const stage = new Stage({ grainOpacity: 0 });
  stage.add(ltg);
  const tl = new Timeline({ fps: 60, duration: 9 });
  tl.registerRoot(stage.root);
  tl.to(ltg, { progress: 1 }, { at: 0, duration: 8.5, ease: 'linear' });
  tl.bake();

  const evalGridAt = (f) => {
    tl.evaluateFrame(f);
    const { ctx, ops } = createRecordingCtx();
    stage.renderFrame(ctx, f / 60, { frame: f });
    return {
      progress: ltg.progress,
      activeMat: ltg.getActiveMatrix(),
      opCount: ops.length,
    };
  };

  evalGridAt(0);
  const g500A = evalGridAt(500);
  const g120A = evalGridAt(120);
  const g500B = evalGridAt(500);
  const g120B = evalGridAt(120);

  assert.deepEqual(g500A, g500B);
  assert.deepEqual(g120A, g120B);
  assert.ok(g500A.activeMat[0] > g120A.activeMat[0]);
});

test('New and edited browser-safe modules contain zero static node:* imports, Math.random, or Georgia', async () => {
  const root = path.resolve(import.meta.dirname, '..');
  const files = [
    'src/core/composition.js',
    'src/primitives/numeric-readout.js',
    'src/primitives/space-warp.js',
    'src/primitives/axes.js',
  ];

  for (const rel of files) {
    const code = await fs.readFile(path.join(root, rel), 'utf8');
    assert.equal(/\bMath\.random\s*\(/.test(code), false, `${rel} must not use Math.random()`);
    assert.equal(/\bDate\.now\s*\(/.test(code), false, `${rel} must not use Date.now()`);
    assert.equal(/\bGeorgia\b/.test(code), false, `${rel} must not reference Georgia`);
    assert.equal(/^\s*(?:import|export)\s+[^'"]*['"]node:/m.test(code), false, `${rel} must not statically import node:*`);
  }
});

const CHROME_MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.woff2': 'font/woff2',
};

async function startStaticTestServer(rootDir) {
  const server = http.createServer(async (req, res) => {
    try {
      const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
      if (reqUrl.pathname === '/__test_w5m1.html') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html>
<html>
<head>
  <meta charset="utf-8">
  <link rel="icon" href="data:,">
  <link rel="stylesheet" href="/assets/fonts/fonts.css">
  <style>body { margin: 0; background: #060608; overflow: hidden; }</style>
</head>
<body>
  <canvas id="fm-stage" width="1920" height="1080"></canvas>
</body>
</html>`);
        return;
      }
      const rel = decodeURIComponent(reqUrl.pathname).replace(/^\/+/, '');
      const fullPath = path.resolve(rootDir, rel);
      if (!fullPath.startsWith(rootDir)) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }
      const data = await fs.readFile(fullPath);
      const ext = path.extname(fullPath).toLowerCase();
      res.writeHead(200, { 'Content-Type': CHROME_MIME[ext] || 'application/octet-stream' });
      res.end(data);
    } catch {
      res.writeHead(404);
      res.end('Not Found');
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    close: async () => {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

test('W5-M1 primitives render crisp Canvas2D pixels in real Headless Chrome with 0->500->120->500 seek invariance', async (t) => {
  const tc = await resolveToolchain();
  if (!tc.browser.ok) {
    t.skip(`Chrome/Edge unavailable: ${tc.browser.error}`);
    return;
  }

  const root = path.resolve(import.meta.dirname, '..');
  const srv = await startStaticTestServer(root);
  try {
    await withPage(`${srv.baseUrl}/__test_w5m1.html`, async (page) => {
      const res = await page.evaluate(async () => {
        await document.fonts.load('24px "Be Vietnam Pro"', 'Biến số Tổng quát');
        await document.fonts.load('36px "JetBrains Mono"', '0123456789');
        await document.fonts.ready;

        const { Stage } = await import('/src/core/stage.js');
        const { Timeline } = await import('/src/core/timeline.js');
        const { signal } = await import('/src/core/signal.js');
        const { PALETTE } = await import('/src/core/palette.js');
        const { DecimalNumber, Variable, Odometer } = await import('/src/primitives/numeric-readout.js');
        const { TracedPath, GridWarp } = await import('/src/primitives/space-warp.js');
        const { Axes, PolarPlane, LinearTransformGrid } = await import('/src/primitives/axes.js');

        const canvas = document.getElementById('fm-stage');
        const ctx = canvas.getContext('2d');
        const stage = new Stage({ grainOpacity: 0 });
        const tl = new Timeline({ fps: 60, duration: 9 });
        tl.registerRoot(stage.root);

        const sig = signal(3.14);
        const dn = new DecimalNumber({ x: -640, y: -360, value: sig, decimals: 2, fontSize: 38, unit: 'rad' });
        const variable = new Variable({ x: -240, y: -360, name: 'Biê\u0301n', value: 0, decimals: 2, fontSize: 36 });
        const odo = new Odometer({ x: 320, y: -360, value: 9.5, integerDigits: 4, decimals: 1, fontSize: 40, clipDigits: true });

        const trace = new TracedPath({
          x: -600,
          y: 120,
          samplePointFn: (sec) => ({ x: sec * 24, y: Math.sin(sec * 2) * 80 }),
          stroke: PALETTE.accentAmber,
          strokeWidth: 4,
          taper: true,
          fadeTail: true,
        });
        const warp = new GridWarp({
          x: -540,
          y: 180,
          width: 340,
          height: 240,
          cols: 6,
          rows: 4,
          warpFn: (x, y) => ({ x: x + 0.12 * Math.sin(y), y: y + 0.12 * Math.cos(x) }),
          progress: 0,
        });

        const ax = new Axes({ x: 0, y: 120, width: 380, height: 280, xRange: [-3, 3, 1], yRange: [-3, 3, 1] });
        ax.plotParametric((u) => [2 * Math.cos(u), 2 * Math.sin(u)], { tRange: [0, Math.PI * 2], stroke: PALETTE.accentAmber });
        ax.plotImplicit((x, y) => x * x + y * y - 1.5, { cols: 40, rows: 32, stroke: PALETTE.accentTeal });

        const polar = new PolarPlane({ x: 540, y: -60, radius: 150, rMax: 3, rStep: 1, angleStepDeg: 45 });
        polar.plotPolar((th) => 1.2 * (1 + Math.cos(th)), { stroke: PALETTE.accentAmber });

        const ltg = new LinearTransformGrid({ x: 540, y: 260, width: 320, height: 220, matrix: [1.3, 0.4, 0.1, 0.9], progress: 0 });

        stage.add(dn, variable, odo, trace, warp, ax, polar, ltg);
        tl.to(variable, { value: 42.5 }, { at: 0, duration: 8.5, ease: 'linear' });
        tl.to(odo, { value: 128.4 }, { at: 0, duration: 8.5, ease: 'linear' });
        tl.to(warp, { progress: 1 }, { at: 0, duration: 8.5, ease: 'linear' });
        tl.to(ltg, { progress: 1 }, { at: 0, duration: 8.5, ease: 'linear' });
        tl.bake();

        const hashFrame = (f) => {
          tl.evaluateFrame(f);
          stage.renderFrame(ctx, f / 60, { frame: f });
          const d = ctx.getImageData(0, 0, 1920, 1080).data;
          let h = 2166136261;
          for (let i = 0; i < d.length; i += 16) {
            h ^= d[i];
            h = Math.imul(h, 16777619);
          }
          return h >>> 0;
        };

        const countBox = (rx, ry, rw, rh) => {
          const d = ctx.getImageData(rx, ry, rw, rh).data;
          let count = 0;
          for (let i = 0; i < d.length; i += 4) {
            if (d[i] > 18 || d[i + 1] > 18 || d[i + 2] > 24) count++;
          }
          return count;
        };

        hashFrame(0);
        const h500A = hashFrame(500);
        const px = {
          dn: countBox(960 - 640 - 150, 540 - 360 - 50, 300, 100),
          variable: countBox(960 - 240 - 180, 540 - 360 - 50, 360, 100),
          odo: countBox(960 + 320 - 160, 540 - 360 - 50, 320, 100),
          warpTrace: countBox(960 - 720, 540 + 20, 420, 320),
          axes: countBox(960 - 200, 540 - 30, 400, 300),
          polar: countBox(960 + 540 - 160, 540 - 60 - 160, 320, 320),
          ltg: countBox(960 + 540 - 170, 540 + 260 - 120, 340, 240),
        };
        const h120A = hashFrame(120);
        const h500B = hashFrame(500);
        const h120B = hashFrame(120);

        return { px, h500A, h500B, h120A, h120B };
      });

      const shot = await page.screenshot();
      page.assertClean();

      assert.ok(shot.length > 3000);
      assert.equal(res.h500A, res.h500B, 'Frame 500 pixel hash must be seek-invariant');
      assert.equal(res.h120A, res.h120B, 'Frame 120 pixel hash must be seek-invariant');
      assert.notEqual(res.h500A, res.h120A);
      for (const [k, v] of Object.entries(res.px)) {
        assert.ok(v > 100, `Expected > 100 non-bg pixels for ${k} in real Chrome, got ${v}`);
      }
    }, { toolchain: tc, disableGpu: true });
  } finally {
    await srv.close();
  }
});

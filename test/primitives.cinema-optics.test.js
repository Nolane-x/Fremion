import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Node, Group, quantizeFrame, quantizeTime } from '../src/core/node.js';
import { Timeline } from '../src/core/timeline.js';
import { Composition, TransitionSeries, TRANSITION_PRESETS } from '../src/core/composition.js';
import { Stage } from '../src/core/stage.js';
import { signal } from '../src/core/signal.js';
import { PALETTE, LAYOUT } from '../src/core/palette.js';
import { VectorPath } from '../src/primitives/vector-path.js';
import { DecimalNumber } from '../src/primitives/numeric-readout.js';
import { StickCharacterRig } from '../src/primitives/stick-character-rig.js';
import {
  ImpactFrameFX,
  ShutterMotionBlur,
  ZoomedLens,
  ShowPassingFlash,
  scheduleImpactFrames,
  showPassingFlash,
  TRANSITION_PRESETS as REEXPORTED_PRESETS,
} from '../src/primitives/cinema-optics.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

const MOCK_GRADIENT = { addColorStop() {} };
const MOCK_PATTERN = {};

function createRecordingCtx() {
  const ops = [];
  const stack = [];
  const ctx = {
    fillStyle: '#000000',
    strokeStyle: '#000000',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    lineDashOffset: 0,
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    shadowColor: 'rgba(0, 0, 0, 0)',
    shadowBlur: 0,
    save() {
      stack.push({
        fillStyle: this.fillStyle,
        strokeStyle: this.strokeStyle,
        lineWidth: this.lineWidth,
        lineCap: this.lineCap,
        lineJoin: this.lineJoin,
        globalAlpha: this.globalAlpha,
        globalCompositeOperation: this.globalCompositeOperation,
        shadowColor: this.shadowColor,
        shadowBlur: this.shadowBlur,
      });
      ops.push(['save']);
    },
    restore() {
      const prev = stack.pop();
      if (prev) Object.assign(this, prev);
      ops.push(['restore']);
    },
    setTransform(a, b, c, d, e, f) { ops.push(['setTransform', a, b, c, d, e, f]); },
    transform(a, b, c, d, e, f) { ops.push(['transform', a, b, c, d, e, f]); },
    translate(x, y) { ops.push(['translate', x, y]); },
    rotate(r) { ops.push(['rotate', r]); },
    scale(x, y) { ops.push(['scale', x, y]); },
    clearRect(x, y, w, h) { ops.push(['clearRect', x, y, w, h]); },
    beginPath() { ops.push(['beginPath']); },
    closePath() { ops.push(['closePath']); },
    moveTo(x, y) { ops.push(['moveTo', x, y]); },
    lineTo(x, y) { ops.push(['lineTo', x, y]); },
    bezierCurveTo(c1x, c1y, c2x, c2y, x, y) { ops.push(['bezierCurveTo', c1x, c1y, c2x, c2y, x, y]); },
    quadraticCurveTo(cx, cy, x, y) { ops.push(['quadraticCurveTo', cx, cy, x, y]); },
    rect(x, y, w, h) { ops.push(['rect', x, y, w, h]); },
    arc(x, y, r, s, e) { ops.push(['arc', x, y, r, s, e]); },
    clip() { ops.push(['clip']); },
    fill() { ops.push(['fill', this.fillStyle, this.globalAlpha]); },
    stroke() { ops.push(['stroke', this.strokeStyle, this.lineWidth, this.globalAlpha]); },
    fillRect(x, y, w, h) { ops.push(['fillRect', x, y, w, h, this.fillStyle, this.globalAlpha, this.globalCompositeOperation]); },
    strokeRect(x, y, w, h) { ops.push(['strokeRect', x, y, w, h, this.strokeStyle]); },
    setLineDash(d) { ops.push(['setLineDash', [...d]]); },
    drawImage(img, x, y) { ops.push(['drawImage', img?.width ?? 0, img?.height ?? 0, x, y, this.globalAlpha, this.globalCompositeOperation]); },
    createRadialGradient() {
      return MOCK_GRADIENT;
    },
    createPattern() {
      return MOCK_PATTERN;
    },
  };
  return { ctx, ops };
}

test('quantizeFrame and quantizeTime enforce finite inputs and step cleanly with phase offset', () => {
  assert.throws(() => quantizeFrame(NaN), TypeError);
  assert.throws(() => quantizeTime(Infinity), TypeError);

  // Null or >= compositionFps passes through unquantized
  assert.equal(quantizeFrame(7, 60, null), 7);
  assert.equal(quantizeFrame(7, 60, 60), 7);
  assert.equal(quantizeFrame(7, 60, 120), 7);
  assert.equal(quantizeTime(7 / 60, 60, null), 7 / 60);

  // 12fps inside 60fps steps every 5 composition frames: 0, 5, 10, 15...
  const quantized = [];
  for (let f = 0; f <= 12; f++) {
    quantized.push(quantizeFrame(f, 60, 12, 0));
  }
  assert.deepEqual(quantized, [0, 0, 0, 0, 0, 5, 5, 5, 5, 5, 10, 10, 10]);

  // Phase offset shifts cadence by phaseFrames
  assert.equal(quantizeFrame(6, 60, 12, 2), 2);
  assert.equal(quantizeFrame(7, 60, 12, 2), 7);
  assert.equal(quantizeTime(4 / 60, 60, 12, 0), 0);
  assert.equal(quantizeTime(5 / 60, 60, 12, 0), 5 / 60);
});

test('Node validates fpsStep/fpsPhase, snapshots them, and passes quantized tEff to draw()', () => {
  assert.throws(() => new Node({ fpsStep: 0 }), RangeError);
  assert.throws(() => new Node({ fpsStep: -12 }), RangeError);
  assert.throws(() => new Node({ fpsStep: NaN }), RangeError);
  assert.throws(() => new Node({ fpsStep: Infinity }), RangeError);
  assert.throws(() => new Node({ fpsPhase: NaN }), RangeError);

  const seenTimes = [];
  class ProbeNode extends Node {
    draw(_ctx, tEff) {
      seenTimes.push(tEff);
    }
  }
  const n = new ProbeNode({ fpsStep: 12, fpsPhase: 0 });
  n.captureInitialState();
  n.fpsStep = 24;
  n.fpsPhase = 3;
  n.resetToInitialState();
  assert.equal(n.fpsStep, 12);
  assert.equal(n.fpsPhase, 0);

  const rec = createRecordingCtx();
  for (let f = 0; f <= 6; f++) {
    n.render(rec.ctx, f / 60, { fps: 60 });
  }
  assert.deepEqual(seenTimes, [0, 0, 0, 0, 0, 5 / 60, 5 / 60]);
});

test('Timeline evaluates 12fps fpsStep on to(), set(), and action({ target }) inside 60fps Composition without breaking 60fps ops', async () => {
  const comp = new Composition({
    id: 'stepped-cadence',
    fps: 60,
    durationInFrames: 120,
    setup(ctx) {
      const stepped = new Node({ id: 'rig', x: 0, fpsStep: 12 });
      stepped.walkPhase = 0;
      stepped.flag = 'init';
      const smooth = new Node({ id: 'smooth', x: 0, fpsStep: null });
      ctx.stage.add(stepped, smooth);

      // Quantized op starting at frame 3 (0.05s) ordered BEFORE 60fps op starting at 0.06s
      ctx.timeline.to(stepped, { x: 120 }, { at: 0.05, duration: 1.0, ease: 'linear' });
      ctx.timeline.set(stepped, { flag: 'armed' }, { at: 3 / 60 });
      ctx.timeline.action(0, 1.0, (p) => {
        stepped.walkPhase = p;
      }, { target: stepped, ease: 'linear' });
      ctx.timeline.to(smooth, { x: 600 }, { at: 0.06, duration: 1.0, ease: 'linear' });
    },
  });

  const ctx = await comp.setup();
  const [stepped, smooth] = ctx.stage.root.children;

  // Frame 3 & 4: stepped tEff = 0 (< 0.05), so stepped.x stays 0 and set() does NOT fire yet;
  // critically, Timeline MUST `continue` past stepped so smooth (start=0.06 <= 4/60) still evaluates!
  comp.evaluate(4, ctx);
  assert.equal(stepped.x, 0);
  assert.equal(stepped.flag, 'init');
  assert.equal(stepped.walkPhase, 0);
  assert.ok(smooth.x > 0, `60fps op after quantized op must not be skipped by early break (got ${smooth.x})`);

  // Frame 5: stepped tEff = 5/60 -> set() fires and tweens/action advance cleanly
  comp.evaluate(5, ctx);
  const xAt5 = stepped.x;
  assert.equal(stepped.flag, 'armed');
  assert.ok(xAt5 > 0);
  assert.ok(Math.abs(stepped.walkPhase - (5 / 60)) < 1e-9);

  // Frame 6..9: stepped holds exact frame-5 state while smooth keeps advancing at 60fps
  comp.evaluate(8, ctx);
  assert.equal(stepped.x, xAt5);
  assert.equal(stepped.walkPhase, 5 / 60);
  assert.ok(smooth.x > (4 / 60 - 0.06) * 600);
});

test('TransitionSeries validates presets/bounds, handles all 5 transitions + Group wipe fallback, and is seek-invariant', async () => {
  assert.deepEqual(TRANSITION_PRESETS, ['fade', 'crossfade', 'wipe', 'slide', 'zoomThrough']);
  assert.deepEqual(REEXPORTED_PRESETS, TRANSITION_PRESETS);

  const dummyA = new Node({ id: 'a' });
  const dummyB = new Node({ id: 'b' });
  assert.throws(
    () => new TransitionSeries()
      .add({ durationInFrames: 20, node: dummyA })
      .add({ durationInFrames: 20, node: dummyB, transition: { type: 'dissolve', durationInFrames: 5 } }),
    RangeError,
  );
  assert.throws(
    () => new TransitionSeries()
      .add({ durationInFrames: 20, node: dummyA })
      .add({ durationInFrames: 20, node: dummyB, transition: { type: 'slide', direction: 'diagonal', durationInFrames: 5 } }),
    RangeError,
  );
  assert.throws(
    () => new TransitionSeries()
      .add({ durationInFrames: 20, node: dummyA })
      .add({ durationInFrames: 20, node: dummyB, transition: { type: 'fade', durationInFrames: 0 } }),
    RangeError,
  );
  assert.throws(
    () => new TransitionSeries()
      .add({ durationInFrames: 10, node: dummyA })
      .add({ durationInFrames: 30, node: dummyB, transition: { type: 'fade', durationInFrames: 15 } }),
    RangeError,
  );

  // Test all 5 presets inside a Composition with ctx.createTransitionSeries
  for (const preset of TRANSITION_PRESETS) {
    const comp = new Composition({
      id: `ts-${preset}`,
      fps: 60,
      durationInFrames: 100,
      setup(ctx) {
        const s1 = VectorPath.rect(-100, -50, 200, 100);
        const s2 = new Group();
        s2.add(VectorPath.rect(-200, -100, 400, 200));
        ctx.stage.add(s1, s2);
        const ts = ctx.createTransitionSeries();
        ts.add({ durationInFrames: 40, node: s1 })
          .add({
            durationInFrames: 40,
            node: s2,
            transition: { type: preset, durationInFrames: 20, ease: 'linear', direction: 'right', zoomScale: 2 },
          });
      },
    });

    const ctx = await comp.setup();
    const [s1, s2] = ctx.stage.root.children;
    assert.equal(ctx.timeline.toAudioEventGraph().sfxEvents.length, 1);
    assert.equal(ctx.timeline.toAudioEventGraph().sfxEvents[0].preset, 'whoosh');

    // Mid-transition at frame 30 (t = 0.5 of [20, 40))
    comp.evaluate(30, ctx);
    assert.equal(s1.visible, true);
    assert.equal(s2.visible, true);
    if (preset === 'fade' || preset === 'crossfade') {
      assert.ok(Math.abs(s1.opacity - 0.5) < 1e-9);
      assert.ok(Math.abs(s2.opacity - 0.5) < 1e-9);
    } else if (preset === 'slide') {
      assert.ok(Math.abs(s1.x - 960) < 1e-9);
      assert.ok(Math.abs(s2.x - (-960)) < 1e-9);
    } else if (preset === 'wipe') {
      // Group s2 computes union of child rect [-200, -100, 400, 200] -> width * 0.5 = 200
      assert.deepEqual(s2.clipRect, { x: -200, y: -100, width: 200, height: 200 });
    } else if (preset === 'zoomThrough') {
      assert.ok(Math.abs(s1.scaleX - 1.5) < 1e-9);
      assert.ok(Math.abs(s2.scaleX - 0.75) < 1e-9);
      assert.ok(Math.abs(s1.opacity - 0.5) < 1e-9);
      assert.ok(Math.abs(s2.opacity - 0.5) < 1e-9);
    }

    // Outside transition window at frame 45: s1 hidden, s2 fully visible & clipRect cleared
    comp.evaluate(45, ctx);
    assert.equal(s1.visible, false);
    assert.equal(s2.visible, true);
    assert.equal(s2.clipRect, null);
    assert.equal(s2.opacity, 1);
    assert.equal(s2.x, 0);
    assert.equal(s2.scaleX, 1);

    // Seek backward to frame 30 -> identical state
    comp.evaluate(30, ctx);
    assert.equal(s1.visible, true);
    assert.equal(s2.visible, true);
  }

  // Empty Group wipe falls back to stage bounds [-W/2, -H/2, W, H] and clears cleanly standalone
  const emptyGroup = new Group({ id: 'empty_group' });
  const prevNode = new Node({ id: 'prev' });
  const standalone = new TransitionSeries({ width: 1920, height: 1080 })
    .add({ durationInFrames: 30, node: prevNode })
    .add({ durationInFrames: 30, node: emptyGroup, transition: { type: 'wipe', durationInFrames: 10, ease: 'linear', direction: 'right' } });
  standalone.applyFrame(25); // p = 0.5
  assert.deepEqual(emptyGroup.clipRect, { x: -960, y: -540, width: 960, height: 1080 });
  standalone.applyFrame(35);
  assert.equal(emptyGroup.clipRect, null);
});

test('ImpactFrameFX renders only in [startFrame, startFrame + durationFrames), respects insetMargin, and avoids double SFX', () => {
  const fx = new ImpactFrameFX({ startFrame: 10, durationFrames: 2, rayCount: 8, seed: 42 });
  assert.equal(fx.insetMargin, 6);
  assert.equal(fx.overlay, true);
  assert.equal(fx.invertWorld, true);
  assert.equal(fx.meta.isBackdrop, true);
  assert.equal(fx.meta.allowOverlap, true);
  assert.equal(fx.meta.allowSafeMargin, true);
  assert.deepEqual(fx.getActiveInvertState(9 / 60, { fps: 60 }), { active: false, localIdx: -1, phase: 'inactive' });
  assert.deepEqual(fx.getActiveInvertState(10 / 60, { fps: 60 }), { active: true, localIdx: 0, phase: 'bright-invert' });
  assert.deepEqual(fx.getActiveInvertState(11 / 60, { fps: 60 }), { active: true, localIdx: 1, phase: 'dark-recovery' });

  // Outside active window: draws 0 ops
  const rOut = createRecordingCtx();
  fx.render(rOut.ctx, 9 / 60, { fps: 60 });
  assert.equal(rOut.ops.filter((op) => op[0] === 'fillRect' || op[0] === 'fill').length, 0);

  // Frame 10 (localIdx 0): bright #FFFFFF flash clipped to insetMargin=6 using 'difference' composite
  const r0 = createRecordingCtx();
  fx.render(r0.ctx, 10 / 60, { fps: 60 });
  const clipRect0 = r0.ops.find((op) => op[0] === 'rect');
  assert.deepEqual(clipRect0, ['rect', -960 + 6, -540 + 6, 1920 - 12, 1080 - 12]);
  const bg0 = r0.ops.find((op) => op[0] === 'fillRect');
  assert.equal(bg0[5], PALETTE.inkPure);
  assert.equal(bg0[7], 'difference');

  // Frame 11 (localIdx 1): obsidian #060608 flash ('destination-over') + white rays ('source-over')
  const r1 = createRecordingCtx();
  fx.render(r1.ctx, 11 / 60, { fps: 60 });
  const bg1 = r1.ops.find((op) => op[0] === 'fillRect');
  assert.equal(bg1[5], PALETTE.bg);
  assert.equal(bg1[7], 'destination-over');
  const rays1 = r1.ops.filter((op) => op[0] === 'fill');
  assert.equal(rays1.length, 8);
  assert.equal(rays1[0][1], PALETTE.inkPure);

  // Frame 12: outside window again
  const rAfter = createRecordingCtx();
  fx.render(rAfter.ctx, 12 / 60, { fps: 60 });
  assert.equal(rAfter.ops.filter((op) => op[0] === 'fillRect' || op[0] === 'fill').length, 0);

  // scheduleImpactFrames with camera must queue only ONE 'impact' SFX event
  const tl = new Timeline({ fps: 60 });
  const stage = new Stage({ fps: 60 });
  scheduleImpactFrames(tl, fx, { at: 0.5, camera: stage.camera, hitStopFrames: 2 });
  assert.equal(fx.startFrame, 30);
  const sfx = tl.toAudioEventGraph().sfxEvents;
  assert.equal(sfx.length, 1);
  assert.equal(sfx[0].preset, 'impact');
});

test('ShutterMotionBlur validates options, draws children only inside blur pass, resets transform on composite, and restores baseFrame on throw', () => {
  assert.throws(() => new ShutterMotionBlur({ shutterAngle: 0 }), RangeError);
  assert.throws(() => new ShutterMotionBlur({ shutterAngle: 361 }), RangeError);
  assert.throws(() => new ShutterMotionBlur({ samples: 0 }), RangeError);
  assert.throws(() => new ShutterMotionBlur({ samples: 17 }), RangeError);
  assert.throws(() => new ShutterMotionBlur({ samples: 2.5 }), RangeError);
  assert.throws(() => new ShutterMotionBlur({ shutterPhase: 'leading' }), RangeError);
  assert.throws(() => new ShutterMotionBlur({ mode: 'radial' }), RangeError);

  const tl = new Timeline({ fps: 60 });
  let drawCount = 0;
  let throwInDraw = false;
  class MovingBox extends Node {
    draw(ctx) {
      drawCount++;
      if (throwInDraw) throw new Error('boom inside subsample');
      ctx.fillRect(-10, -10, 20, 20);
    }
  }
  const box = new MovingBox({ id: 'mover', x: 0 });
  tl.to(box, { x: 600 }, { at: 0, duration: 1, ease: 'linear' });
  tl.bake();

  const subRec = createRecordingCtx();
  const accumRec = createRecordingCtx();
  let canvasCallCount = 0;
  const blur = new ShutterMotionBlur({
    timeline: tl,
    samples: 5,
    shutterAngle: 180,
    createCanvas: (w, h) => {
      const rec = canvasCallCount++ === 0 ? subRec : accumRec;
      return {
        width: w,
        height: h,
        getContext: () => rec.ctx,
      };
    },
  });
  blur.add(box);

  const mainRec = createRecordingCtx();
  blur.render(mainRec.ctx, 30 / 60, { width: 1920, height: 1080, fps: 60 });

  // Drawn strictly 5 times (never 6 times!)
  assert.equal(drawCount, 5);
  // Accumulator canvas received 5 progressive linear-average draws with weights 1, 1/2, 1/3, 1/4, 1/5
  const accumDraws = accumRec.ops.filter((op) => op[0] === 'drawImage');
  assert.equal(accumDraws.length, 5);
  for (let i = 0; i < 5; i++) {
    assert.ok(
      Math.abs(accumDraws[i][5] - 1 / (i + 1)) < 1e-9,
      `Sample ${i} expected accum alpha 1/${i + 1}, got ${accumDraws[i][5]}`,
    );
    assert.equal(accumDraws[i][6], 'source-over');
  }
  // Main canvas receives 1 identity setTransform + 1 drawImage at outerOpacity (1.0)
  const compositeTransforms = mainRec.ops.filter((op) => op[0] === 'setTransform');
  assert.equal(compositeTransforms.length, 1);
  assert.deepEqual(compositeTransforms[0], ['setTransform', 1, 0, 0, 1, 0, 0]);
  const drawImages = mainRec.ops.filter((op) => op[0] === 'drawImage');
  assert.equal(drawImages.length, 1);
  assert.ok(Math.abs(drawImages[0][5] - 1.0) < 1e-9);
  // Base frame 30 (t = 0.5 -> x = 300) restored cleanly after subsampling
  assert.equal(box.x, 300);

  // Even when a child throws mid-blur, finally restores baseFrame!
  throwInDraw = true;
  assert.throws(() => blur.render(mainRec.ctx, 30 / 60, { width: 1920, height: 1080, fps: 60 }), /boom inside subsample/);
  assert.equal(box.x, 300);
  assert.equal(blur._evaluatingSubsample, false);

  // Directional mode
  throwInDraw = false;
  drawCount = 0;
  const dirBlur = new ShutterMotionBlur({ timeline: tl, samples: 4, mode: 'directional', targets: [box] });
  const dirRec = createRecordingCtx();
  dirBlur.render(dirRec.ctx, 30 / 60, { fps: 60 });
  assert.equal(drawCount, 4);
  assert.equal(box.x, 300);
});

test('ZoomedLens magnifies world nodes with clip, reticle/tether, and stage._inZoomLensPass recursion guard', () => {
  assert.throws(() => new ZoomedLens({ magnification: 0 }), RangeError);
  assert.throws(() => new ZoomedLens({ shape: 'hex' }), RangeError);

  const stage = new Stage({ fps: 60 });
  let targetDraws = 0;
  class TargetDot extends Node {
    draw(ctx) {
      targetDraws++;
      ctx.fillRect(-5, -5, 10, 10);
    }
  }
  const dot = new TargetDot({ x: 100, y: 50 });
  const container = new Group();
  const lens = new ZoomedLens({ x: -300, y: 150, sourceX: 100, sourceY: 50, magnification: 3, width: 300, height: 200 });
  container.add(dot, lens);
  stage.add(container);

  const rec = createRecordingCtx();
  lens.render(rec.ctx, 0, stage);

  assert.equal(targetDraws, 1);
  assert.equal(stage._inZoomLensPass, false);
  assert.ok(rec.ops.some((op) => op[0] === 'scale' && op[1] === 3 && op[2] === 3));
  assert.ok(rec.ops.some((op) => op[0] === 'translate' && op[1] === -100 && op[2] === -50));
  assert.deepEqual(lens.getLocalBounds(), { x: -150, y: -100, width: 300, height: 200 });
});

test('ShowPassingFlash produces zero-length subcurve at progress 0/1, active subcurve mid-sweep, and wires timeline SFX', () => {
  assert.throws(() => new ShowPassingFlash({ flashWidth: 0 }), RangeError);
  assert.throws(() => new ShowPassingFlash({ flashWidth: 1.5 }), RangeError);

  const path = VectorPath.line(0, 0, 200, 0);
  const tl = new Timeline({ fps: 60 });
  const flash = showPassingFlash(tl, path, { at: 0, duration: 1, flashWidth: 0.2, ease: 'linear' });

  tl.evaluateFrame(0);
  assert.equal(flash.getSubcurve(), null);
  assert.deepEqual(flash.getLocalBounds(), { x: 0, y: 0, width: 0, height: 0 });
  const r0 = createRecordingCtx();
  flash.render(r0.ctx, 0, null);
  assert.equal(r0.ops.filter((op) => op[0] === 'stroke').length, 0);

  tl.evaluateFrame(30); // progress = 0.5 -> window centered at 0.5 with width 0.2 -> [0.4, 0.6] -> x in [80, 120]
  const boundsMid = flash.getLocalBounds();
  assert.ok(Math.abs(boundsMid.x - (80 - flash.strokeWidth * 0.5)) < 1e-6);
  assert.ok(Math.abs(boundsMid.width - (40 + flash.strokeWidth)) < 1e-6);
  const rMid = createRecordingCtx();
  flash.render(rMid.ctx, 30 / 60, null);
  assert.equal(rMid.ops.filter((op) => op[0] === 'stroke').length, 1);

  tl.evaluateFrame(60);
  assert.equal(flash.getSubcurve(), null);
  assert.equal(tl.toAudioEventGraph().sfxEvents[0].preset, 'whoosh');
});

test('Combined 60fps Composition with fpsStep + TransitionSeries + Cinema Optics is 100% seek-invariant (0 -> 500 -> 120 -> 500)', async () => {
  const comp = new Composition({
    id: 'optics-seek-invariance',
    fps: 60,
    durationInFrames: 600,
    setup(ctx) {
      const heroA = VectorPath.rect(-60, -60, 120, 120);
      heroA.fpsStep = 12;
      const heroB = new Group();
      const childB = VectorPath.circle(40);
      heroB.add(childB);

      const blur = new ShutterMotionBlur({ timeline: ctx.timeline, samples: 3, mode: 'directional' });
      blur.add(heroA);

      const flash = showPassingFlash(ctx.timeline, VectorPath.line(-200, 0, 200, 0), { at: 1.5, duration: 2.0 });
      const fx = new ImpactFrameFX({ startFrame: 120, durationFrames: 2, seed: 99 });
      const lens = new ZoomedLens({ x: 400, y: -200, sourceX: 0, sourceY: 0 });

      ctx.stage.add(blur, heroB, flash, fx);
      ctx.stage.addHud(lens);

      const ts = ctx.createTransitionSeries();
      ts.add({ durationInFrames: 180, node: blur })
        .add({
          durationInFrames: 450,
          node: heroB,
          transition: { type: 'crossfade', durationInFrames: 30, ease: 'linear' },
        });

      ctx.timeline.to(heroA, { x: 300 }, { at: 0, duration: 3, ease: 'linear' });
      ctx.timeline.to(heroB, { y: 120 }, { at: 2, duration: 6, ease: 'linear' });
      ctx.timeline.to(ctx.camera, { x: 80 }, { at: 0, duration: 9, ease: 'linear' });
    },
  });

  const ctx = await comp.setup();
  const snapshotFrame = (frame) => {
    comp.evaluate(frame, ctx);
    const rec = createRecordingCtx();
    ctx.stage.renderFrame(rec.ctx, frame / 60);
    const [blur, heroB, flash] = ctx.stage.root.children;
    const heroA = blur.children[0];
    return {
      heroA: { x: heroA.x, visible: blur.visible, opacity: blur.opacity },
      heroB: { y: heroB.y, visible: heroB.visible, opacity: heroB.opacity },
      flashProgress: flash.progress,
      camX: ctx.camera.x,
      ops: rec.ops,
    };
  };

  snapshotFrame(0);
  const f500a = snapshotFrame(500);
  snapshotFrame(120);
  const f500b = snapshotFrame(500);

  assert.deepEqual(f500a.heroA, f500b.heroA);
  assert.deepEqual(f500a.heroB, f500b.heroB);
  assert.equal(f500a.flashProgress, f500b.flashProgress);
  assert.equal(f500a.camX, f500b.camX);
  assert.deepEqual(f500a.ops, f500b.ops);
});

test('ShutterMotionBlur preserves post-TransitionSeries and Composition.evaluate state after subsampling', async () => {
  // Helper mock 2D context matching Canvas2D subset used by ShutterMotionBlur
  const makeCtx = () => ({
    globalAlpha: 1,
    save() {},
    restore() {},
    setTransform() {},
    transform() {},
    translate() {},
    scale() {},
    rotate() {},
    clearRect() {},
    fillRect() {},
    drawImage() {},
    beginPath() {},
    moveTo() {},
    lineTo() {},
    bezierCurveTo() {},
    quadraticCurveTo() {},
    closePath() {},
    fill() {},
    stroke() {},
    rect() {},
    clip() {},
    createRadialGradient() { return { addColorStop() {} }; },
  });

  for (const mode of ['accumulation', 'directional']) {
    let blurGroup;
    let siblingNode;
    const comp = new Composition({
      id: 'ShutterTransitionPreserve',
      width: 640,
      height: 360,
      fps: 60,
      durationInFrames: 120,
      setup(ctx) {
        const ts = ctx.createTransitionSeries({ startFrame: 0 });
        const sceneA = new Group();
        sceneA.add(VectorPath.rect(-40, -40, 80, 80, { fill: PALETTE.inkPure }));
        blurGroup = new Group();
        const box = VectorPath.rect(-30, -30, 60, 60, { fill: PALETTE.inkPure });
        const blur = new ShutterMotionBlur({
          timeline: ctx.timeline,
          mode,
          samples: 5,
        });
        blur.add(box);
        blurGroup.add(blur);
        ctx.timeline.to(box, { x: 120 }, { at: 0.4, duration: 1.0 });

        siblingNode = VectorPath.rect(0, 0, 20, 20, { fill: PALETTE.inkPure });
        ctx.stage.add(sceneA, blurGroup, siblingNode);

        ts.add({ durationInFrames: 60, node: sceneA });
        ts.add({
          durationInFrames: 60,
          node: blurGroup,
          transition: { type: 'crossfade', durationInFrames: 20, sfx: false },
        });
      },
      evaluate(frame) {
        siblingNode.y = frame * 2;
      },
    });

    const ctx = await comp.setup({}, { stage: new Stage({ width: 640, height: 360, fps: 60, grainOpacity: 0 }) });
    // Mid-transition frame 50 (crossfade window [40..60))
    comp.evaluate(50, ctx);
    const opacityBefore = blurGroup.opacity;
    assert.ok(opacityBefore > 0.05 && opacityBefore < 0.95, `Expected mid-crossfade opacity, got ${opacityBefore}`);
    assert.equal(siblingNode.y, 100);

    ctx.stage.renderFrame(makeCtx(), 50 / 60, { frame: 50 });

    // Must preserve TransitionSeries crossfade opacity AND evaluate(frame) mutation after ShutterMotionBlur renders!
    assert.ok(Math.abs(blurGroup.opacity - opacityBefore) < 1e-6);
    assert.equal(siblingNode.y, 100);
  }

  // Composition WITHOUT evaluate() hook (comp._evaluate === null) must NOT throw integer-frame TypeError
  const compNoEval = new Composition({
    id: 'ShutterNoEvalComp',
    width: 640,
    height: 360,
    fps: 60,
    durationInFrames: 60,
    setup(ctx) {
      const box = VectorPath.rect(-20, -20, 40, 40, { fill: PALETTE.inkPure });
      const blur = new ShutterMotionBlur({ timeline: ctx.timeline, samples: 4, mode: 'accumulation' });
      blur.add(box);
      ctx.stage.add(blur);
      ctx.timeline.to(box, { x: 120 }, { at: 0, duration: 1, ease: 'linear' });
    },
  });
  const ctxNoEval = await compNoEval.setup({}, { stage: new Stage({ width: 640, height: 360, fps: 60, grainOpacity: 0 }) });
  compNoEval.evaluate(15, ctxNoEval);
  ctxNoEval.stage.renderFrame(makeCtx(), 15 / 60, { frame: 15 });

  // Composition WITH evaluate(frame, ctx) accessing ctx.stage/ctx.props must receive non-null ctx and restore baseFrame
  let evalTarget;
  const compWithCtxEval = new Composition({
    id: 'ShutterCtxEvalComp',
    width: 640,
    height: 360,
    fps: 60,
    durationInFrames: 60,
    defaultProps: { stepMul: 3 },
    setup(ctx) {
      evalTarget = VectorPath.rect(-20, -20, 40, 40, { fill: PALETTE.inkPure });
      const blur = new ShutterMotionBlur({ timeline: ctx.timeline, samples: 4, mode: 'accumulation' });
      blur.add(evalTarget);
      ctx.stage.add(blur);
      ctx.timeline.to(evalTarget, { x: 60 }, { at: 0, duration: 1, ease: 'linear' });
    },
    evaluate(frame, evalCtx) {
      assert.ok(evalCtx && evalCtx.stage && evalCtx.props, 'ShutterMotionBlur must pass valid ctx to Composition._evaluate');
      evalTarget.y = frame * evalCtx.props.stepMul;
    },
  });
  const ctxWithEval = await compWithCtxEval.setup({}, { stage: new Stage({ width: 640, height: 360, fps: 60, grainOpacity: 0 }) });
  compWithCtxEval.evaluate(20, ctxWithEval);
  // Invalidate _lastEvaluatedTime so preSnapshot is bypassed and restoreBaseEvaluation() must restore evalTarget.y
  ctxWithEval.timeline._lastEvaluatedTime = -1;
  ctxWithEval.stage.renderFrame(makeCtx(), 20 / 60, { frame: 20 });
  assert.equal(evalTarget.y, 60);
});

test('ZoomedLens applies ancestor getWorldMatrix(), respects ancestor visibility/opacity, and compensates parallax', () => {
  const stage = new Stage({ fps: 60 });
  const drawnCoords = [];
  class ProbeDot extends Node {
    draw(ctx) {
      drawnCoords.push({ id: this.id, x: this.x, y: this.y, alpha: ctx.globalAlpha });
      ctx.fillRect(-4, -4, 8, 8);
    }
  }

  // Deeply nested hierarchy: zone (-1280, -750) -> layer (100, 20) -> dot (50, -30) => world (-1130, -760)
  const zone = new Group({ id: 'zone2', x: -1280, y: -750, opacity: 0.5 });
  const layer = new Group({ id: 'z2_layer', x: 100, y: 20 });
  const dot = new ProbeDot({ id: 'dot', x: 50, y: -30 });
  layer.add(dot);
  zone.add(layer);

  // Hidden ancestor group should be skipped completely
  const hiddenZone = new Group({ id: 'hidden_zone', visible: false });
  const hiddenDot = new ProbeDot({ id: 'hidden_dot', x: 0, y: 0 });
  hiddenZone.add(hiddenDot);

  // Parallax 0 HUD node inside camera-shifted world
  const hudDot = new ProbeDot({ id: 'hud_dot', x: 10, y: 20, parallax: 0 });
  stage.camera.x = 300;
  stage.camera.y = -150;

  const lens = new ZoomedLens({
    x: 0,
    y: 0,
    sourceX: -1130,
    sourceY: -760,
    magnification: 2,
    width: 300,
    height: 200,
    sourceNodes: [dot, hiddenDot, hudDot],
  });
  stage.add(zone, hiddenZone, lens);
  stage.addHud(hudDot);

  const rec = createRecordingCtx();
  lens.render(rec.ctx, 0, stage);

  // Only dot and hudDot rendered (hiddenDot skipped due to ancestor visible=false)
  assert.equal(drawnCoords.length, 2);
  const dotDraw = drawnCoords.find((d) => d.id === 'dot');
  assert.ok(dotDraw && Math.abs(dotDraw.alpha - 0.5) < 1e-9, 'ancestor opacity must attenuate lens sub-render');
  assert.ok(
    rec.ops.some((op) => op[0] === 'transform' && op[5] === -1180 && op[6] === -730),
    'ZoomedLens must apply src.parent.getWorldMatrix() (-1280+100, -750+20)',
  );
  // Parallax=0 HUD node gets camera compensation transform (relCam e=300, f=-150)
  assert.ok(
    rec.ops.some((op) => op[0] === 'transform' && Math.abs(op[5] - 300) < 1e-6 && Math.abs(op[6] - (-150)) < 1e-6),
    'ZoomedLens must compensate when src.getEffectiveParallax() !== 1',
  );
});

test('ShutterMotionBlur supports fpsStepMode (substep-velocity, pre-quantize, quantized) and opts.evaluate/composition restoration', () => {
  assert.throws(() => new ShutterMotionBlur({ fpsStepMode: 'invalid' }), RangeError);

  const tl = new Timeline({ fps: 60 });
  const renderedPositions = [];
  class SteppedMover extends Node {
    draw() {
      renderedPositions.push({ x: this.x, y: this.y, fpsStep: this.fpsStep });
    }
  }
  const rig = new SteppedMover({ id: 'rig', x: 0, y: 0, fpsStep: 12 });
  tl.to(rig, { x: 600, y: 120 }, { at: 0, duration: 1, ease: 'linear' });
  tl.bake();

  // At frame 7 (t = 7/60), 12fps quantized bucket is frame 5 -> x = 50, y = 10
  // Substep-velocity must probe ±dt unquantized (vx=600, vy=120), restore fpsStep=12 immediately,
  // and render quantized pose (50, 10) smeared across velocity offsets!
  const subRec = createRecordingCtx();
  const accumRec = createRecordingCtx();
  let cIdx = 0;
  const evalLog = [];
  const blurSub = new ShutterMotionBlur({
    timeline: tl,
    samples: 5,
    shutterAngle: 180,
    fpsStepMode: 'substep-velocity',
    evaluate: (ti) => { evalLog.push(ti); },
    createCanvas: (w, h) => ({
      width: w,
      height: h,
      getContext: () => (cIdx++ === 0 ? subRec.ctx : accumRec.ctx),
    }),
  });
  blurSub.add(rig);

  const mainRec = createRecordingCtx();
  blurSub.render(mainRec.ctx, 7 / 60, { width: 1920, height: 1080, fps: 60 });

  assert.equal(renderedPositions.length, 5);
  assert.ok(renderedPositions.every((p) => p.fpsStep === 12), 'fpsStep must be restored before sample rendering');
  const xs = renderedPositions.map((p) => p.x);
  const spread = Math.max(...xs) - Math.min(...xs);
  assert.ok(spread > 3, `Expected visible velocity smear across 12fps pose, got spread=${spread}`);
  const avgX = xs.reduce((a, b) => a + b, 0) / xs.length;
  assert.ok(Math.abs(avgX - 50) < 1e-6, `Smear must center on quantized 12fps pose x=50, got ${avgX}`);
  // Base state + fpsStep restored cleanly
  assert.equal(rig.fpsStep, 12);
  assert.equal(rig.x, 50);
  assert.equal(rig.y, 10);
  assert.ok(evalLog.length >= 3);
  assert.ok(Math.abs(evalLog[evalLog.length - 1] - 7 / 60) < 1e-9);

  // pre-quantize mode evaluates unquantized positions directly and restores fpsStep in finally
  renderedPositions.length = 0;
  cIdx = 0;
  const blurPre = new ShutterMotionBlur({
    timeline: tl,
    samples: 5,
    shutterAngle: 180,
    fpsStepMode: 'pre-quantize',
    createCanvas: (w, h) => ({
      width: w,
      height: h,
      getContext: () => (cIdx++ === 0 ? subRec.ctx : accumRec.ctx),
    }),
  });
  blurPre.add(rig);
  blurPre.render(mainRec.ctx, 7 / 60, { width: 1920, height: 1080, fps: 60 });
  assert.equal(renderedPositions.length, 5);
  const avgPreX = renderedPositions.reduce((a, p) => a + p.x, 0) / 5;
  assert.ok(Math.abs(avgPreX - 70) < 1e-6, `pre-quantize centers on unquantized t=7/60 (x=70), got ${avgPreX}`);
  assert.equal(rig.fpsStep, 12);
  assert.equal(rig.x, 50);

  // quantized mode freezes all subsamples within the 12fps bucket to x=50
  renderedPositions.length = 0;
  cIdx = 0;
  const blurQ = new ShutterMotionBlur({
    timeline: tl,
    samples: 5,
    shutterAngle: 180,
    fpsStepMode: 'quantized',
    createCanvas: (w, h) => ({
      width: w,
      height: h,
      getContext: () => (cIdx++ === 0 ? subRec.ctx : accumRec.ctx),
    }),
  });
  blurQ.add(rig);
  blurQ.render(mainRec.ctx, 7 / 60, { width: 1920, height: 1080, fps: 60 });
  assert.ok(renderedPositions.every((p) => p.x === 50));
});

test('Constitutional Laws 1/4/6 static scan on modified core & cinema-optics modules', async () => {
  const files = [
    'src/core/node.js',
    'src/core/timeline.js',
    'src/core/composition.js',
    'src/primitives/cinema-optics.js',
  ];
  for (const rel of files) {
    const src = await fs.readFile(path.join(ROOT_DIR, rel), 'utf8');
    assert.doesNotMatch(src, /\bMath\.random\s*\(/, `${rel} must not use Math.random()`);
    assert.doesNotMatch(src, /\bDate\.now\s*\(/, `${rel} must not use Date.now()`);
    assert.doesNotMatch(src, /\bGeorgia\b/, `${rel} must not mention Georgia`);
    assert.doesNotMatch(src, /from\s+['"]node:/, `${rel} must not statically import node:*`);
  }
});

test('ShutterMotionBlur preserves live Signal binding and isTimeDependent on DecimalNumber inside/alongside blur.render()', async () => {
  const sig = signal(12.5);
  const insideDn = new DecimalNumber({ id: 'dn_inside', value: sig, decimals: 1 });
  const alongsideDn = new DecimalNumber({ id: 'dn_alongside', value: sig, decimals: 1 });

  const comp = new Composition({
    id: 'shutter-signal-preserve',
    fps: 60,
    durationInFrames: 60,
    setup(ctx) {
      const mover = new Node({ id: 'mover', x: 0 });
      const blur = new ShutterMotionBlur({
        timeline: ctx.timeline,
        samples: 5,
        mode: 'accumulation',
      });
      blur.add(mover, insideDn);
      ctx.stage.add(blur, alongsideDn);
      ctx.timeline.to(mover, { x: 120 }, { at: 0, duration: 1, ease: 'linear' });
    },
  });

  const ctx = await comp.setup();
  const blur = ctx.stage.root.children[0];
  comp.evaluate(30, ctx);

  assert.ok(insideDn._valueSignal != null, 'inside DecimalNumber must retain _valueSignal after evaluate');
  assert.equal(insideDn.isTimeDependent, true);
  assert.ok(alongsideDn._valueSignal != null, 'alongside DecimalNumber must retain _valueSignal after evaluate');
  assert.equal(alongsideDn.isTimeDependent, true);

  const subRec = createRecordingCtx();
  const accumRec = createRecordingCtx();
  let cIdx = 0;
  blur._createCanvas = (w, h) => ({
    width: w,
    height: h,
    getContext: () => (cIdx++ === 0 ? subRec.ctx : accumRec.ctx),
  });
  const mainRec = createRecordingCtx();
  blur.render(mainRec.ctx, 30 / 60, ctx.stage);

  assert.ok(insideDn._valueSignal != null, 'inside DecimalNumber must retain _valueSignal after blur.render()');
  assert.equal(insideDn.isTimeDependent, true);
  assert.ok(alongsideDn._valueSignal != null, 'alongside DecimalNumber must retain _valueSignal after blur.render()');
  assert.equal(alongsideDn.isTimeDependent, true);

  sig.value = 47.2;
  assert.equal(insideDn.value, 47.2);
  assert.equal(alongsideDn.value, 47.2);
});

test('StickCharacterRig({ fpsStep: 12 }).jumpTo() quantizes cleanly to 12fps (<= 8 unique steps across 0.6s) and actions expose target', () => {
  const tl = new Timeline({ fps: 60 });
  const rig = new StickCharacterRig({ id: 'rig_12fps', x: 0, y: 100, fpsStep: 12 });
  rig.jumpTo(tl, { x: 360, y: 100 }, {
    at: 0,
    duration: 0.6,
    anticipationDuration: 0,
    landingDuration: 0,
    hitStopFrames: 0,
    arcHeight: 120,
    ease: 'linear',
    sfx: false,
  });
  tl.bake();

  assert.ok(tl.actions.length > 0);
  assert.ok(tl.actions.every((ac) => ac.target === rig), 'All jumpTo actions must bind target: rig');

  const uniquePositions = new Set();
  for (let f = 0; f <= 36; f++) {
    tl.evaluateFrame(f);
    uniquePositions.add(`${rig.x.toFixed(4)},${rig.y.toFixed(4)}`);
  }
  assert.ok(
    uniquePositions.size <= 8,
    `Expected <= 8 unique quantized 12fps steps across 0.6s (37 frames), got ${uniquePositions.size}`,
  );
  assert.ok(uniquePositions.size >= 6, `Expected stepped movement across 0.6s, got ${uniquePositions.size}`);
});

test('ShutterMotionBlur + timeline.to() targeting Signal-bound DecimalNumber restores _valueSignal on backward seek', async () => {
  const sig = signal(10);
  const dn = new DecimalNumber({ id: 'dn_tweened_sig', value: sig, decimals: 1 });
  const comp = new Composition({
    id: 'shutter-signal-tween',
    fps: 60,
    durationInFrames: 60,
    setup(ctx) {
      const blur = new ShutterMotionBlur({ timeline: ctx.timeline, samples: 3, mode: 'accumulation' });
      blur.add(dn);
      ctx.stage.add(blur);
      ctx.timeline.to(dn, { value: 100 }, { at: 0.5, duration: 0.5, ease: 'linear' });
    },
  });

  const ctx = await comp.setup();
  const blur = ctx.stage.root.children[0];
  const subRec = createRecordingCtx();
  const accumRec = createRecordingCtx();
  let cIdx = 0;
  blur._createCanvas = (w, h) => ({
    width: w,
    height: h,
    getContext: () => (cIdx++ === 0 ? subRec.ctx : accumRec.ctx),
  });
  const mainRec = createRecordingCtx();

  // Pre-tween (frame 15 = 0.25s): Signal-bound
  comp.evaluate(15, ctx);
  blur.render(mainRec.ctx, 15 / 60, ctx.stage);
  assert.equal(dn._valueSignal, sig);
  assert.equal(dn.isTimeDependent, true);
  assert.equal(dn.value, 10);

  // Mid-tween (frame 45 = 0.75s): tween overrides value
  cIdx = 0;
  comp.evaluate(45, ctx);
  blur.render(mainRec.ctx, 45 / 60, ctx.stage);
  assert.equal(dn._valueSignal, null);
  assert.ok(Math.abs(dn.value - 55) < 1e-6);

  // Backward seek to frame 15: _valueSignal & isTimeDependent restored cleanly
  cIdx = 0;
  comp.evaluate(15, ctx);
  blur.render(mainRec.ctx, 15 / 60, ctx.stage);
  assert.equal(dn._valueSignal, sig);
  assert.equal(dn.isTimeDependent, true);
  sig.value = 25;
  assert.equal(dn.value, 25);
});

test('StickCharacterRig.pushNode binds target & meta.targets and preserves Timeline.bake() baseline for downstream tweens', () => {
  const tl = new Timeline({ fps: 60 });
  const rig = new StickCharacterRig({ id: 'pusher', x: -100, y: 0 });
  const box = VectorPath.rect(-40, -40, 80, 80, { id: 'pushed_box', x: 0, y: 0 });

  rig.pushNode(tl, box, 150, { at: 0, duration: 0.5, ease: 'linear', sfx: false });
  tl.to(box, { y: 40 }, { at: 0.6, duration: 0.4, ease: 'linear' });
  tl.bake();

  const pushAct = tl.actions.find((a) => a.target === rig);
  assert.ok(pushAct, 'pushNode action must bind target: rig');
  assert.deepEqual(pushAct.meta?.targets, [rig, box]);

  // At frame 60 (end of downstream tween): box.x must retain pushed 150 (not snap back to 0) and box.y = 40
  tl.evaluateFrame(60);
  assert.ok(Math.abs(box.x - 150) < 1e-6);
  assert.ok(Math.abs(box.y - 40) < 1e-6);

  // Backward seek to frame 0 restores pristine initial positions
  tl.evaluateFrame(0);
  assert.ok(Math.abs(box.x - 0) < 1e-6);
  assert.ok(Math.abs(box.y - 0) < 1e-6);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  squashStretch,
  arcMove,
  smearTrail,
  followThrough,
  hitStop,
} from '../src/primitives/motion-fx.js';
import { VectorPath } from '../src/primitives/vector-path.js';
import { Node } from '../src/core/node.js';
import { Timeline } from '../src/core/timeline.js';
import { Composition } from '../src/core/composition.js';

function createRecordingCtx() {
  const ops = [];
  const ctx = {
    fillStyle: '#000',
    strokeStyle: '#000',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    lineDashOffset: 0,
    globalAlpha: 1,
    save() { ops.push(['save']); },
    restore() { ops.push(['restore']); },
    beginPath() { ops.push(['beginPath']); },
    moveTo(x, y) { ops.push(['moveTo', x, y]); },
    lineTo(x, y) { ops.push(['lineTo', x, y]); },
    bezierCurveTo(c1x, c1y, c2x, c2y, x, y) { ops.push(['bezierCurveTo', c1x, c1y, c2x, c2y, x, y]); },
    closePath() { ops.push(['closePath']); },
    fill() { ops.push(['fill', this.globalAlpha]); },
    stroke() { ops.push(['stroke', this.globalAlpha]); },
    setLineDash(d) { ops.push(['setLineDash', [...d]]); },
    translate(x, y) { ops.push(['translate', x, y]); },
    rotate(r) { ops.push(['rotate', r]); },
    scale(x, y) { ops.push(['scale', x, y]); },
    rect(x, y, w, h) { ops.push(['rect', x, y, w, h]); },
    clip() { ops.push(['clip']); },
  };
  return { ctx, ops };
}

test('squashStretch preserves sx * sy = 1, pins anchors, guards zero-scale singularity, and supports timeline mode', () => {
  const box = VectorPath.rect(-40, -40, 80, 80);
  box.y = 100;
  const bottomBefore = box.y + 40 * box.scaleY;

  squashStretch(box, 1.4, 'bottom');
  assert.ok(Math.abs(box.scaleX * box.scaleY - 1) < 1e-9);
  assert.ok(Math.abs((box.y + 40 * box.scaleY) - bottomBefore) < 1e-9);

  // Singularity guard: stretch = 0, negative, NaN must NEVER divide by zero or emit NaN/Infinity
  for (const bad of [0, -2, NaN, Infinity]) {
    const n = new Node({ id: 'guard' });
    squashStretch(n, bad, 'center');
    assert.ok(Number.isFinite(n.scaleX) && n.scaleX > 0);
    assert.ok(Number.isFinite(n.scaleY) && n.scaleY > 0);
    assert.ok(Math.abs(n.scaleX * n.scaleY - 1) < 1e-9);
  }

  // Timeline-scheduled mode with seek invariance (30 -> 0 -> 30)
  const tl = new Timeline({ fps: 60, duration: 1 });
  const actor = new Node({ id: 'actor' });
  squashStretch(actor, 0, { at: 0, duration: 0.5, timeline: tl });
  tl.bake();

  tl.evaluateFrame(15); // midpoint -> peak squash (clamped to minScale = 0.05)
  const s15 = { sx: actor.scaleX, sy: actor.scaleY };
  assert.ok(Number.isFinite(s15.sx) && Number.isFinite(s15.sy));
  assert.ok(Math.abs(s15.sx * s15.sy - 1) < 1e-9);

  tl.evaluateFrame(0);
  assert.equal(actor.scaleX, 1);
  assert.equal(actor.scaleY, 1);

  tl.evaluateFrame(15);
  assert.equal(actor.scaleX, s15.sx);
  assert.equal(actor.scaleY, s15.sy);
});

test('arcMove computes closed-form quadratic Bezier arc including 0 and negative arcHeight', () => {
  const tl = new Timeline({ fps: 60 });
  const box = new Node({ id: 'arc_box' });
  arcMove(tl, box, { x: -200, y: 0 }, { x: 200, y: 0 }, 160, { at: 0, duration: 1.0, ease: 'linear' });
  tl.bake();

  tl.evaluateFrame(0);
  assert.deepEqual({ x: box.x, y: box.y }, { x: -200, y: 0 });
  tl.evaluateFrame(30);
  assert.ok(Math.abs(box.x - 0) < 1e-9);
  assert.ok(Math.abs(box.y - (-160)) < 1e-9);
  tl.evaluateFrame(60);
  assert.deepEqual({ x: box.x, y: box.y }, { x: 200, y: 0 });

  // Zero and negative arcHeight
  const tl2 = new Timeline({ fps: 60 });
  const actor = new Node({ id: 'arc_neg' });
  arcMove(tl2, actor, { x: -200, y: 0 }, { x: 200, y: 0 }, 0, { at: 0, duration: 0.5, ease: 'linear' });
  arcMove(tl2, actor, { x: 200, y: 0 }, { x: 0, y: 0 }, -200, { at: 0.5, duration: 0.5, ease: 'linear' });
  tl2.bake();

  tl2.evaluateFrame(15);
  assert.ok(Math.abs(actor.x) < 1e-9 && Math.abs(actor.y) < 1e-9);
  tl2.evaluateFrame(45);
  assert.ok(Math.abs(actor.x - 100) < 1e-9);
  assert.ok(Math.abs(actor.y - 200) < 1e-9);
});

test('smearTrail handles {vx, vy}, {x, y}, zero velocity, and clears dynamic calls cleanly on backward seek', () => {
  const circle = VectorPath.circle(12);
  smearTrail(circle, { x: 0, y: 0 });
  const rZero = createRecordingCtx();
  circle.draw(rZero.ctx);
  assert.equal(rZero.ops.filter((op) => op[0] === 'stroke').length, 1);

  // Dynamic smearTrail inside timeline.action() must clear cleanly when seeking 30 -> 0 -> 30
  const tl = new Timeline({ fps: 60, duration: 1 });
  const dot = VectorPath.circle(12);
  tl.registerTarget(dot);
  tl.action(0.2, 0.6, (p) => {
    smearTrail(dot, { vx: 400 * (1 - p * 0.5), vy: 0 });
  }, { persist: false });
  tl.bake();

  tl.evaluateFrame(30); // t = 0.5 -> active smear
  assert.ok(dot.smear && dot.smear.speed > 0);
  const r30a = createRecordingCtx();
  dot.draw(r30a.ctx);
  assert.ok(r30a.ops.filter((op) => op[0] === 'stroke').length > 1);

  tl.evaluateFrame(0); // backward seek before action start -> smear MUST be cleared
  assert.equal(dot.smear, null);
  const r0 = createRecordingCtx();
  dot.draw(r0.ctx);
  assert.equal(r0.ops.filter((op) => op[0] === 'stroke').length, 1);

  tl.evaluateFrame(30);
  const r30b = createRecordingCtx();
  dot.draw(r30b.ctx);
  assert.deepEqual(r30a.ops, r30b.ops);
});

test('followThrough operates deterministically in both timeline-sampled mode and immediate mode', () => {
  const tl = new Timeline({ fps: 60, duration: 2.0 });
  const driver = new Node({ id: 'driver', x: -200, y: 0 });
  const follower = new Node({ id: 'follower', x: -200, y: 0 });

  arcMove(tl, driver, { x: -200, y: 0 }, { x: 200, y: 0 }, 0, { at: 0, duration: 1.0, ease: 'linear' });
  followThrough(follower, driver, { timeline: tl, lagFrames: 6, offsetY: 40 });
  tl.bake();

  // At frame 30 (t = 0.5): driver.x = 0, tLag = 0.4 -> follower.x = -40, follower.y = 40
  tl.evaluateFrame(30);
  const snap30 = { x: follower.x, y: follower.y };
  assert.ok(Math.abs(snap30.x - (-40)) < 1e-6);
  assert.ok(Math.abs(snap30.y - 40) < 1e-6);

  tl.evaluateFrame(0);
  assert.deepEqual({ x: follower.x, y: follower.y }, { x: -200, y: 40 });

  tl.evaluateFrame(30);
  assert.deepEqual({ x: follower.x, y: follower.y }, snap30);

  // Immediate mode
  const tag = new Node({ id: 'tag' });
  followThrough(tag, { x: 100, y: 50, smear: { vx: 120, vy: 0 } }, { offsetX: 0, offsetY: 70, lagFrames: 6, stiffness: 0.5 });
  assert.ok(Number.isFinite(tag.x) && Number.isFinite(tag.y));
  assert.equal(tag.y, 120);
  assert.ok(tag.x < 100);
});

test('hitStop freezes evaluation cleanly for frames > 0, no-ops for frames <= 0, and is seek-invariant', () => {
  const tl = new Timeline({ fps: 60 });
  const box = new Node({ id: 'hs_box', x: 0 });
  tl.to(box, { x: 600 }, { at: 0, duration: 1.0, ease: 'linear' });
  hitStop(tl, 0, { at: 0.2 }); // safe no-op
  hitStop(tl, 4, { at: 0.5 }); // freeze frames 30, 31, 32, 33 at t = 0.5 (x = 300)
  tl.bake();

  tl.evaluateFrame(30);
  const x30 = box.x;
  tl.evaluateFrame(31);
  const x31 = box.x;
  tl.evaluateFrame(33);
  const x33 = box.x;
  tl.evaluateFrame(34);
  const x34 = box.x;

  assert.equal(x30, 300);
  assert.equal(x31, 300);
  assert.equal(x33, 300);
  assert.ok(Math.abs(x34 - 340) < 1e-9);

  // Backward seek 34 -> 0 -> 32 -> 34
  tl.evaluateFrame(0);
  assert.equal(box.x, 0);
  tl.evaluateFrame(32);
  assert.equal(box.x, 300);
  tl.evaluateFrame(34);
  assert.equal(box.x, x34);
});

test('Pre-bake static smearTrail survives Composition.setup()/Timeline.bake() while dynamic smearTrail clears on backward seek', async () => {
  const comp = new Composition({
    id: 'smear_bake_test',
    durationInFrames: 60,
    fps: 60,
    setup(ctx) {
      const staticDot = VectorPath.circle(20, { id: 'static_dot' });
      smearTrail(staticDot, { vx: 300, vy: 0 }, { copies: 3 });

      const dynDot = VectorPath.circle(20, { id: 'dyn_dot' });

      ctx.stage.add(staticDot, dynDot);
      ctx.timeline.to(staticDot, { x: 100 }, { at: 0, duration: 1 });
      ctx.timeline.action(0.25, 0.5, (p) => {
        smearTrail(dynDot, { vx: 400 * (1 - p * 0.5), vy: 0 }, { copies: 2 });
      }, { persist: false });
    },
  });

  const ctx = await comp.setup();
  const staticDot = ctx.stage.root.children[0];
  const dynDot = ctx.stage.root.children[1];

  comp.evaluate(0, ctx);
  assert.ok(staticDot.smear && staticDot.smear.vx === 300 && staticDot.smear.copies === 3);
  assert.equal(dynDot.smear ?? null, null);

  const recStatic = createRecordingCtx();
  staticDot.draw(recStatic.ctx);
  assert.equal(recStatic.ops.filter((op) => op[0] === 'stroke').length, 4); // 3 ghost copies + 1 main

  comp.evaluate(30, ctx);
  assert.ok(staticDot.smear && staticDot.smear.vx === 300);
  assert.ok(dynDot.smear && dynDot.smear.speed > 0);

  // Seek backward to frame 0: static smear preserved, dynamic smear cleared to null
  comp.evaluate(0, ctx);
  assert.ok(staticDot.smear && staticDot.smear.vx === 300 && staticDot.smear.copies === 3);
  assert.equal(dynDot.smear, null);
});

test('hitStop with { shift: true } freezes exact frame count across single & consecutive stops and preserves seek invariance', () => {
  const assertCloseSeq = (actual, expected) => {
    assert.equal(actual.length, expected.length);
    for (let i = 0; i < actual.length; i++) {
      assert.ok(
        Math.abs(actual[i] - expected[i]) < 1e-9,
        `Index ${i}: expected ${expected[i]}, got ${actual[i]}`,
      );
    }
  };

  const tl = new Timeline({ fps: 60 });
  const n = new Node({ id: 'shift_node', x: 0 });
  tl.to(n, { x: 600 }, { at: 0, duration: 2.0, ease: 'linear' }); // 5 px/frame
  hitStop(tl, 4, { at: 0.5, shift: true }); // freeze frames 30, 31, 32, 33 at t=0.5 (x=150); frame 34 -> 31/60 (x=155)
  hitStop(tl, 6, { at: 1.0, shift: true }); // freeze frames 63..68 at t=1.0 (x=300); frame 69 -> 61/60 (x=305)
  tl.bake();

  const evalFrames = (frames) => frames.map((f) => {
    tl.evaluateFrame(f);
    return n.x;
  });

  // First hitStop (frames 29..35): exact 4 frozen frames (30..33), NOT 5
  const seq1 = evalFrames([29, 30, 31, 32, 33, 34, 35]);
  assertCloseSeq(seq1, [145, 150, 150, 150, 150, 155, 160]);
  assert.equal(seq1[1], seq1[2]);
  assert.equal(seq1[2], seq1[3]);
  assert.equal(seq1[3], seq1[4]);

  // Second hitStop (frames 62..70): exact 6 frozen frames (63..68), NOT 7
  const seq2 = evalFrames([62, 63, 64, 65, 66, 67, 68, 69, 70]);
  assertCloseSeq(seq2, [295, 300, 300, 300, 300, 300, 300, 305, 310]);

  // Scrambled backward/forward seek invariance (bit-identical to forward sweep)
  const forwardRef = evalFrames([70, 34, 68, 30, 0, 63, 35, 69, 29]);
  const scrambled = evalFrames([0, 69, 29, 70, 35, 63, 30, 68, 34]);
  assert.deepEqual(
    [scrambled[3], scrambled[8], scrambled[7], scrambled[6], scrambled[0], scrambled[5], scrambled[4], scrambled[1], scrambled[2]],
    forwardRef,
  );

  // Edge case: frames = 1 with shift: true -> 1 frozen frame, 0 shift
  const tl1 = new Timeline({ fps: 60 });
  const n1 = new Node({ id: 'shift_one', x: 0 });
  tl1.to(n1, { x: 600 }, { at: 0, duration: 2.0, ease: 'linear' });
  hitStop(tl1, 1, { at: 0.5, shift: true });
  tl1.bake();
  const oneSeq = [29, 30, 31, 32].map((f) => {
    tl1.evaluateFrame(f);
    return n1.x;
  });
  assertCloseSeq(oneSeq, [145, 150, 155, 160]);
});

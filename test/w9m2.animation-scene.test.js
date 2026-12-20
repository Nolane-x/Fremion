import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import path from 'node:path';

import {
  Node,
  Group,
  Stage,
  Timeline,
  ValueTracker,
  AlwaysRedraw,
  alwaysRedraw,
  Composition,
  resolveSceneMetadata,
  normalizeSceneModule,
  VectorPath,
  TextNode,
  MathExpr,
  PALETTE,
  Animation,
  isAnimation,
  AnimateBuilder,
  overrideAnimation,
  Wait,
  FadeIn,
  FadeOut,
  Rotate,
  MoveAlongPath,
  MoveToTarget,
  ApplyFunction,
  ChangeSpeed,
  AnimationGroup,
  LaggedStart,
  LaggedStartMap,
  Succession,
  Write,
  Unwrite,
  Transform,
  ReplacementTransform,
  TransformFromCopy,
  FadeTransform,
  TransformMatchingShapes,
  TransformMatchingTex,
  Create,
  Uncreate,
  DrawBorderThenFill,
  GrowFromCenter,
  GrowFromPoint,
  GrowFromEdge,
  GrowArrow,
  SpinInFromNothing,
  SpiralIn,
  ShrinkToCenter,
  AddTextLetterByLetter,
  ShowIncreasingSubsets,
  Indicate,
  Circumscribe,
  Wiggle,
  FocusOn,
  Flash,
  Broadcast,
  ApplyWave,
  Swap,
  CyclicReplace,
  Restore,
  Homotopy,
  ComplexHomotopy,
  ShowPassingFlashAnim,
  Scene,
  defineScene,
  isSceneClass,
  resolveSceneSection,
} from '../src/index.js';
import {
  validateRenderOptions,
  resolveRenderRangeAndSection,
} from '../src/render/headless-renderer.js';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');

function approx(actual, expected, eps = 1e-4, msg = '') {
  assert.ok(
    Math.abs(actual - expected) <= eps,
    `${msg ? `${msg}: ` : ''}expected ${actual} ≈ ${expected} (±${eps})`,
  );
}

function makeRectPath(x, y, w, h, opts = {}) {
  return VectorPath.rect(-w * 0.5, -h * 0.5, w, h, {
    x,
    y,
    stroke: PALETTE.inkPure,
    fill: PALETTE.ink,
    fillOpacity: 0.4,
    strokeWidth: 2,
    ...opts,
  });
}

test('W9-M2: Animation base class validation, Wait, FadeIn, FadeOut, Rotate, MoveAlongPath, MoveToTarget, ApplyFunction', () => {
  const n = new Node({ id: 'n1', x: 100, y: 50, opacity: 1 });

  // Strict validation on Animation options
  assert.throws(() => new Animation('not-a-node'), TypeError);
  assert.throws(() => new Animation(n, { runTime: 0 }), RangeError);
  assert.throws(() => new Animation(n, { runTime: -1 }), RangeError);
  assert.throws(() => new Animation(n, { runTime: Number.NaN }), RangeError);
  assert.throws(() => new Animation(n, { rateFunc: 'totally_unknown_ease' }), Error);
  assert.throws(() => new Animation(n, { lagRatio: -0.1 }), RangeError);

  // Wait supports 0 duration and rejects negative
  const w0 = new Wait(0);
  assert.equal(w0.getRunTime(), 0);
  assert.equal(isAnimation(w0), true);
  assert.throws(() => new Wait(-0.5), RangeError);
  assert.throws(() => new Wait(1, { stopCondition: 'not-fn' }), TypeError);

  // FadeIn with shift & scale (standalone seek idempotence)
  const fIn = new FadeIn(n, { shift: [0, -100], scale: 0.5, runTime: 1, rateFunc: 'linear' });
  assert.equal(fIn.introducer, true);
  fIn.begin();
  fIn.interpolate(0);
  approx(n.y, 150, 1e-4, 'FadeIn start y = restY - shiftY');
  approx(n.scaleX, 0.5, 1e-4);
  approx(n.opacity, 0, 1e-4);
  fIn.interpolate(0.5);
  approx(n.y, 100, 1e-4);
  approx(n.scaleX, 0.75, 1e-4);
  approx(n.opacity, 0.5, 1e-4);
  // Repeating same alpha standalone must remain idempotent
  fIn.interpolate(0.5);
  approx(n.y, 100, 1e-4);
  fIn.finish();
  approx(n.y, 50, 1e-4);
  approx(n.scaleX, 1, 1e-4);
  approx(n.opacity, 1, 1e-4);
  assert.equal(n.visible, true);

  // FadeOut with shift & remover semantics
  const fOut = new FadeOut(n, { shift: [80, 0], scale: 1.5, runTime: 1, rateFunc: 'linear' });
  assert.equal(fOut.remover, true);
  fOut.begin();
  fOut.interpolate(0.5);
  approx(n.x, 140, 1e-4);
  approx(n.scaleX, 1.25, 1e-4);
  approx(n.opacity, 0.5, 1e-4);
  fOut.finish();
  assert.equal(n.visible, false);
  assert.equal(n.opacity, 0);

  // Rotate around custom aboutPoint
  const rNode = new Node({ id: 'rot', x: 100, y: 0, rotation: 0 });
  const rotAnim = new Rotate(rNode, { angle: Math.PI / 2, aboutPoint: [0, 0], rateFunc: 'linear' });
  rotAnim.begin();
  rotAnim.interpolate(1);
  approx(rNode.x, 0, 1e-4);
  approx(rNode.y, 100, 1e-4);
  approx(rNode.rotation, Math.PI / 2, 1e-4);

  // MoveAlongPath: VectorPath, polyline array, and function
  const dot = new Node({ id: 'dot', x: 0, y: 0 });
  const line = VectorPath.line({ x: 0, y: 0 }, { x: 200, y: 0 });
  const moveVP = new MoveAlongPath(dot, line, { rateFunc: 'linear', rotateAlongPath: true });
  moveVP.begin();
  moveVP.interpolate(0.5);
  approx(dot.x, 100, 1e-3);
  approx(dot.y, 0, 1e-3);
  approx(dot.rotation, 0, 1e-3);

  const movePoly = new MoveAlongPath(dot, [[0, 0], [100, 0], [100, 100]], { rateFunc: 'linear', rotateAlongPath: true });
  movePoly.begin();
  movePoly.interpolate(0.75);
  approx(dot.x, 100, 1e-3);
  approx(dot.y, 50, 1e-3);
  approx(dot.rotation, Math.PI / 2, 1e-3);

  const moveFn = new MoveAlongPath(dot, (a) => [a * 300, a * 150], { rateFunc: 'linear' });
  moveFn.begin();
  moveFn.interpolate(0.5);
  approx(dot.x, 150, 1e-3);
  approx(dot.y, 75, 1e-3);

  assert.throws(() => new MoveAlongPath(dot, 123), TypeError);
  assert.throws(() => new MoveAlongPath(dot, [[0, 0]]), RangeError);

  // MoveToTarget + Node.prototype.generateTarget()
  const box = makeRectPath(0, 0, 100, 60, { id: 'box' });
  assert.throws(() => new MoveToTarget(box), /generateTarget/);
  const target = box.generateTarget();
  target.shift([200, -80]).setColor(PALETTE.accentAmber);
  assert.equal(box.x, 0, 'generateTarget must not mutate original node');
  const mtt = new MoveToTarget(box, { rateFunc: 'linear' });
  mtt.begin();
  mtt.interpolate(0.5);
  approx(box.x, 100, 1e-4);
  approx(box.y, -40, 1e-4);
  mtt.finish();
  approx(box.x, 200, 1e-4);
  approx(box.y, -80, 1e-4);

  // ApplyFunction (both node-transform and pointwise on VectorPath)
  const afNode = new Node({ id: 'af', x: 10, y: 20 });
  const af1 = new ApplyFunction((mob) => mob.shift([100, 40]), afNode, { rateFunc: 'linear' });
  af1.begin();
  af1.interpolate(0.5);
  approx(afNode.x, 60, 1e-4);
  approx(afNode.y, 40, 1e-4);

  const vp = VectorPath.line({ x: 0, y: 0 }, { x: 100, y: 0 });
  const af2 = new ApplyFunction((x, y) => [x * 2, y + 50], vp, { rateFunc: 'linear' });
  af2.begin();
  af2.interpolate(0.5);
  approx(vp.segments[0][3].x, 150, 1e-3);
  approx(vp.segments[0][3].y, 25, 1e-3);
});

test('W9-M2: ChangeSpeed exact closed-form piecewise integral, monotonicity, validation & seek determinism', () => {
  const n = new Node({ id: 'cs_node', x: 0, y: 0 });
  const baseAnim = n.animate({ runTime: 2.0, rateFunc: 'linear' }).shift([200, 0]);

  // Validation rejects malformed/non-positive speeds
  assert.throws(() => new ChangeSpeed('not-anim', { 0: 1, 1: 1 }), TypeError);
  assert.throws(() => new ChangeSpeed(baseAnim, {}), RangeError);
  assert.throws(() => new ChangeSpeed(baseAnim, { 0: 0, 1: 1 }), RangeError);
  assert.throws(() => new ChangeSpeed(baseAnim, { 0: -1, 1: 1 }), RangeError);
  assert.throws(() => new ChangeSpeed(baseAnim, { 1.5: 2 }), RangeError);
  assert.throws(() => new ChangeSpeed(baseAnim, [[0, 1], [0, 2]]), RangeError);

  // Constant 2x speed -> exact half duration
  const fast = new ChangeSpeed(baseAnim, { 0: 2, 1: 2 });
  approx(fast.getRunTime(), 1.0, 1e-9);
  approx(fast.warpAlpha(0), 0, 1e-9);
  approx(fast.warpAlpha(0.5), 0.5, 1e-9);
  approx(fast.warpAlpha(1), 1, 1e-9);

  // Constant 0.5x speed -> exact double duration
  const slow = new ChangeSpeed(baseAnim, [[0, 0.5], [1, 0.5]]);
  approx(slow.getRunTime(), 4.0, 1e-9);

  // Piecewise linear: v(0)=1 -> v(0.5)=2 -> v(1)=1
  // Exact integral: T0 * [0.5/(2-1)*ln(2) + 0.5/(1-2)*ln(1/2)] = T0 * ln(2)
  const warped = new ChangeSpeed(baseAnim, { 0: 1, 0.5: 2, 1: 1 });
  approx(warped.getRunTime(), 2.0 * Math.LN2, 1e-9, 'Closed-form piecewise integral');

  // Strictly monotonic bijective warpAlpha
  let prev = -1;
  for (let i = 0; i <= 40; i++) {
    const a = warped.warpAlpha(i / 40);
    assert.ok(a > prev, `warpAlpha must be strictly increasing at step ${i}: ${a} <= ${prev}`);
    prev = a;
  }
  // Symmetry: at u = 0.5, exact midpoint alpha = 0.5
  approx(warped.warpAlpha(0.5), 0.5, 1e-9);

  // Timeline chaos seek invariance
  const tl = new Timeline({ fps: 60 });
  tl.registerTarget(n);
  warped.schedule(tl, 0);
  tl.bake();

  const probeFrames = [0, 20, 42, 60, 83];
  const pass1 = probeFrames.map((f) => {
    tl.seekFrame(f);
    return n.x;
  });
  for (const f of [83, 12, 60, 0, 42, 20]) tl.seekFrame(f);
  const pass2 = probeFrames.map((f) => {
    tl.seekFrame(f);
    return n.x;
  });
  assert.deepEqual(pass1, pass2, 'ChangeSpeed chaos seek must be bit-identical');
});

test('W9-M2: AnimationGroup, LaggedStart, LaggedStartMap & Succession same-target handoff + chaos seek', () => {
  const a = new Node({ id: 'a', x: 0, y: 0, opacity: 1 });
  const b = new Node({ id: 'b', x: 0, y: 0, opacity: 1 });
  const c = new Node({ id: 'c', x: 0, y: 0, opacity: 1 });
  const grp = new Group({ id: 'g' });
  grp.add(a, b, c);

  // LaggedStartMap over Group children
  const lsm = new LaggedStartMap(FadeIn, grp, { lagRatio: 0.25, shift: [0, 40], childRunTime: 1.0, rateFunc: 'linear' });
  // 3 items of duration 1.0 with lagRatio 0.25 -> starts at 0, 0.25, 0.5 -> total = 1.5
  approx(lsm.getTotalDuration(), 1.5, 1e-6);

  // LaggedStartMap with factory function over Array
  const n1 = new Node({ id: 'f1', x: 0 });
  const n2 = new Node({ id: 'f2', x: 0 });
  const lsmFactory = new LaggedStartMap(
    (node, idx) => node.animate({ runTime: 0.5, rateFunc: 'linear' }).shift([(idx + 1) * 100, 0]),
    [n1, n2],
    { lagRatio: 0.5 },
  );
  approx(lsmFactory.getTotalDuration(), 0.75, 1e-6);

  // Succession targeting the SAME node back-to-back
  const target = new Node({ id: 'seq_target', x: 0, y: 0, opacity: 1 });
  const tl = new Timeline({ fps: 60 });
  tl.registerTarget(target);

  const succ = new Succession(
    new FadeIn(target, { runTime: 1.0, rateFunc: 'linear' }),
    target.animate({ runTime: 1.0, rateFunc: 'linear' }).shift([200, 0]),
    new FadeOut(target, { runTime: 1.0, rateFunc: 'linear' }),
  );
  approx(succ.getTotalDuration(), 3.0, 1e-6);
  succ.schedule(tl, 0);
  tl.bake();

  const snapshotAt = (frame) => {
    tl.seekFrame(frame);
    return { x: target.x, opacity: target.opacity, visible: target.visible };
  };

  // Forward verification
  const s0 = snapshotAt(0);
  const s30 = snapshotAt(30);   // t=0.5: mid FadeIn
  const s90 = snapshotAt(90);   // t=1.5: mid shift
  const s150 = snapshotAt(150); // t=2.5: mid FadeOut at x=200
  const s180 = snapshotAt(180); // t=3.0: removed

  assert.equal(s0.opacity, 0);
  approx(s30.opacity, 0.5, 1e-3);
  approx(s30.x, 0, 1e-3);
  approx(s90.x, 100, 1e-3);
  approx(s90.opacity, 1, 1e-3);
  approx(s150.x, 200, 1e-3);
  approx(s150.opacity, 0.5, 1e-3);
  assert.equal(s180.visible, false);
  assert.equal(s180.opacity, 0);

  // Arbitrary forward/backward chaos seek
  for (const f of [180, 90, 15, 150, 0, 120, 30, 180, 0]) {
    tl.seekFrame(f);
  }
  assert.deepEqual(snapshotAt(0), s0);
  assert.deepEqual(snapshotAt(30), s30);
  assert.deepEqual(snapshotAt(90), s90);
  assert.deepEqual(snapshotAt(150), s150);
  assert.deepEqual(snapshotAt(180), s180);

  // AnimationGroup validation
  assert.throws(() => new AnimationGroup(['bad']), TypeError);
});

test('W9-M2: Write, Unwrite, Transform (in-place) vs ReplacementTransform, TransformFromCopy, FadeTransform, TransformMatchingShapes, TransformMatchingTex', () => {
  const stage = new Stage();
  const tl = new Timeline({ fps: 60 });
  tl.registerRoot(stage.root);

  // 1. Write & Unwrite on VectorPath
  const circle = VectorPath.circle(50, { id: 'w_circle', stroke: PALETTE.inkPure, fill: PALETTE.accentAmber, fillOpacity: 0.6 });
  stage.add(circle);
  new Write(circle, { runTime: 1.0, rateFunc: 'linear' }).schedule(tl, 0, { stage });
  new Unwrite(circle, { runTime: 1.0, rateFunc: 'linear' }).schedule(tl, 1.5, { stage });

  // 2. In-place Transform keeps source visible and leaves target untouched
  const src1 = VectorPath.circle(40, { id: 't_src', x: -100, y: 0, stroke: PALETTE.inkPure });
  const dst1 = makeRectPath(100, 0, 80, 80, { id: 't_dst', stroke: PALETTE.accentSlate });
  stage.add(src1);
  new Transform(src1, dst1, { runTime: 1.0, rateFunc: 'linear' }).schedule(tl, 0, { stage });

  // 3. ReplacementTransform hides source and shows target at end, reverses on scrub back
  const src2 = VectorPath.circle(40, { id: 'rt_src', x: -200, y: 100, stroke: PALETTE.inkPure });
  const dst2 = makeRectPath(200, 100, 80, 80, { id: 'rt_dst', stroke: PALETTE.accentAmber });
  stage.add(src2);
  new ReplacementTransform(src2, dst2, { runTime: 1.0, rateFunc: 'linear' }).schedule(tl, 0.5, { stage });

  // 4. TransformFromCopy leaves source untouched
  const src3 = VectorPath.circle(30, { id: 'tfc_src', x: -150, y: -120, stroke: PALETTE.inkPure });
  const dst3 = makeRectPath(150, -120, 60, 60, { id: 'tfc_dst', stroke: PALETTE.accentSlate });
  stage.add(src3);
  new TransformFromCopy(src3, dst3, { runTime: 1.0, rateFunc: 'linear' }).schedule(tl, 0.5, { stage });

  // 5. FadeTransform
  const src4 = new Node({ id: 'ft_src', x: 0, y: 0, opacity: 1 });
  const dst4 = new Node({ id: 'ft_dst', x: 100, y: 0, opacity: 1 });
  stage.add(src4);
  new FadeTransform(src4, dst4, { runTime: 1.0, rateFunc: 'linear' }).schedule(tl, 0.5, { stage });

  // 6. TransformMatchingShapes
  const shapeA = VectorPath.circle(40, { id: 'tms_a', x: 0, y: 0 });
  const shapeB = VectorPath.circle(60, { id: 'tms_b', x: 120, y: 0 });
  stage.add(shapeA);
  const tms = new TransformMatchingShapes(shapeA, shapeB, { runTime: 1.0, rateFunc: 'linear' });
  tms.schedule(tl, 0.5, { stage });
  assert.ok(tms.matchedPairs.length >= 1);

  // 7. TransformMatchingTex with keyMap & transformMismatches
  const eq1 = new MathExpr({ id: 'eq1', latex: 'a + b = c', x: 0, y: -200 });
  const eq2 = new MathExpr({ id: 'eq2', latex: 'c - b = a', x: 0, y: -200 });
  stage.add(eq1);
  const tmt = new TransformMatchingTex(eq1, eq2, {
    runTime: 1.0,
    rateFunc: 'linear',
    transformMismatches: true,
    keyMap: { auto_0: 'auto_4' },
  });
  tmt.schedule(tl, 0.5, { stage });

  tl.bake();

  // Check mid-Write (t=0.5) & end-Write (t=1.0) & post-Unwrite (t=2.5)
  tl.seekFrame(18); // t=0.3 (stroke phase)
  assert.ok(circle.drawProgress > 0 && circle.drawProgress < 1);
  assert.equal(circle.fillOpacity, 0);
  tl.seekFrame(60); // t=1.0 (fully written)
  approx(circle.drawProgress, 1, 1e-4);
  approx(circle.fillOpacity, 0.6, 1e-4);
  tl.seekFrame(150); // t=2.5 (unwritten & removed)
  assert.equal(circle.visible, false);

  // In-place Transform: src1 moved to dst1 and stayed visible; dst1 was NOT added to stage
  tl.seekFrame(60);
  approx(src1.x, 100, 1e-3);
  assert.equal(src1.visible, true);
  assert.equal(dst1.parent, null);

  // ReplacementTransform: before start -> src2 visible, dst2 hidden; after end -> src2 hidden, dst2 visible
  tl.seekFrame(15); // t=0.25
  assert.equal(src2.visible, true);
  assert.equal(dst2.visible, false);
  tl.seekFrame(60); // t=1.0 (mid)
  approx(src2.x, 0, 1e-3);
  assert.equal(dst2.visible, false);
  tl.seekFrame(90); // t=1.5 (end)
  assert.equal(src2.visible, false);
  assert.equal(dst2.visible, true);
  // Scrub backward cleanly restores src2
  tl.seekFrame(15);
  assert.equal(src2.visible, true);
  approx(src2.x, -200, 1e-3);
  assert.equal(dst2.visible, false);

  // TransformFromCopy leaves src3 completely untouched at all times
  tl.seekFrame(90);
  approx(src3.x, -150, 1e-4);
  assert.equal(src3.visible, true);
  assert.equal(dst3.visible, true);

  // FadeTransform
  tl.seekFrame(60);
  approx(src4.opacity, 0.5, 1e-3);
  approx(dst4.opacity, 0.5, 1e-3);
  tl.seekFrame(90);
  assert.equal(src4.visible, false);
  assert.equal(dst4.visible, true);

  // TransformMatchingTex
  tl.seekFrame(15);
  assert.equal(eq1.visible, true);
  assert.equal(eq2.visible, false);
  assert.equal(tmt.morphNode.visible, false);
  tl.seekFrame(60);
  assert.equal(eq1.visible, false);
  assert.equal(eq2.visible, false);
  assert.equal(tmt.morphNode.visible, true);
  approx(tmt.morphNode.progress, 0.5, 1e-3);
  tl.seekFrame(90);
  assert.equal(eq1.visible, false);
  assert.equal(tmt.morphNode.visible, false);
  assert.equal(eq2.visible, true);
});

test('W9-M2: All manim-animations.js class wrappers & ShowPassingFlashAnim execute deterministically', () => {
  const stage = new Stage();
  const tl = new Timeline({ fps: 60 });
  tl.registerRoot(stage.root);

  const p1 = VectorPath.circle(40, { id: 'm_p1', x: -200, stroke: PALETTE.inkPure, fill: PALETTE.ink, fillOpacity: 0.5 });
  const p2 = makeRectPath(0, 0, 80, 60, { id: 'm_p2', stroke: PALETTE.inkPure, fill: PALETTE.accentAmber, fillOpacity: 0.4 });
  const p3 = VectorPath.line({ x: -50, y: 0 }, { x: 50, y: 0 }, { id: 'm_p3', x: 200, stroke: PALETTE.inkPure });
  const txt = new TextNode({ id: 'm_txt', text: 'Đạo hàm', x: 0, y: -150, fontSize: 32 });
  const g = new Group({ id: 'm_grp' });
  const g1 = new Node({ id: 'g1', x: -40 });
  const g2 = new Node({ id: 'g2', x: 40 });
  g.add(g1, g2);

  const swA = new Node({ id: 'swA', x: -100, y: 100 });
  const swB = new Node({ id: 'swB', x: 100, y: 100 });
  const cy1 = new Node({ id: 'cy1', x: 0, y: 0 });
  const cy2 = new Node({ id: 'cy2', x: 100, y: 0 });
  const cy3 = new Node({ id: 'cy3', x: 100, y: 100 });
  const restNode = new Node({ id: 'rest', x: 50, y: 50 });
  restNode.saveState();
  restNode.x = 250;
  const homoPath = VectorPath.line({ x: 0, y: 0 }, { x: 100, y: 0 }, { id: 'homo' });
  const cHomoPath = VectorPath.line({ x: 0, y: 0 }, { x: 100, y: 0 }, { id: 'chomo' });
  const flashPath = VectorPath.circle(60, { id: 'fpath', stroke: PALETTE.inkPure });

  stage.add(p1, p2, p3, txt, g, swA, swB, cy1, cy2, cy3, restNode, homoPath, cHomoPath, flashPath);

  const allAnims = [
    new Create(p1, { runTime: 0.5 }),
    new Uncreate(p1, { runTime: 0.5 }),
    new DrawBorderThenFill(p2, { runTime: 0.5 }),
    new GrowFromCenter(new Node({ id: 'gfc' }), { runTime: 0.5 }),
    new GrowFromPoint(new Node({ id: 'gfp', x: 100 }), [0, 0], { runTime: 0.5 }),
    new GrowFromEdge(makeRectPath(0, 0, 60, 40, { id: 'gfe' }), 'left', { runTime: 0.5 }),
    new GrowArrow(p3, { runTime: 0.5 }),
    new SpinInFromNothing(new Node({ id: 'spin' }), { runTime: 0.5 }),
    new SpiralIn(g, { runTime: 0.5 }),
    new ShrinkToCenter(new Node({ id: 'shrink' }), { runTime: 0.5 }),
    new AddTextLetterByLetter(txt, { runTime: 0.5 }),
    new ShowIncreasingSubsets([new Node({ id: 'sub1' }), new Node({ id: 'sub2' })], { runTime: 0.5 }),
    new Indicate(p2, { runTime: 0.5 }),
    new Circumscribe(p2, { runTime: 0.5 }),
    new Wiggle(p2, { runTime: 0.5 }),
    new FocusOn(p2, { runTime: 0.5 }),
    new Flash([0, 0], { runTime: 0.5 }),
    new Broadcast(p2, { runTime: 0.5 }),
    new ApplyWave(p2, { runTime: 0.5 }),
    new Swap(swA, swB, { runTime: 0.5, pathArc: 0, rateFunc: 'linear' }),
    new CyclicReplace([cy1, cy2, cy3], { runTime: 0.5, pathArc: 0, rateFunc: 'linear' }),
    new Restore(restNode, { runTime: 0.5, rateFunc: 'linear' }),
    new Homotopy((x, y, t) => [x, y + 40 * t], homoPath, { runTime: 0.5, subdivideSteps: 1 }),
    new ComplexHomotopy((z, t) => ({ re: z.re + 10 * t, im: z.im }), cHomoPath, { runTime: 0.5, subdivideSteps: 1 }),
    new ShowPassingFlashAnim(flashPath, { runTime: 0.5 }),
  ];

  for (const anim of allAnims) {
    assert.ok(anim instanceof Animation, `${anim.constructor.name} must extend Animation`);
    assert.equal(isAnimation(anim), true);
  }

  // Schedule and verify key behavioral invariants
  allAnims[10].schedule(tl, 0, { stage }); // AddTextLetterByLetter
  allAnims[19].schedule(tl, 0, { stage }); // Swap
  allAnims[20].schedule(tl, 0, { stage }); // CyclicReplace
  allAnims[21].schedule(tl, 0, { stage }); // Restore
  allAnims[22].schedule(tl, 0, { stage }); // Homotopy
  allAnims[23].schedule(tl, 0, { stage }); // ComplexHomotopy
  allAnims[24].schedule(tl, 0, { stage }); // ShowPassingFlashAnim
  allAnims[13].schedule(tl, 0, { stage }); // Circumscribe
  allAnims[15].schedule(tl, 0, { stage }); // FocusOn
  allAnims[16].schedule(tl, 0, { stage }); // Flash
  allAnims[17].schedule(tl, 0, { stage }); // Broadcast
  tl.bake();

  tl.seekFrame(15); // mid (t=0.25)
  assert.ok(txt.text.length > 0 && txt.text.length <= 'Đạo hàm'.length);
  approx(swA.x, 0, 1e-3);
  approx(swB.x, 0, 1e-3);
  assert.equal(allAnims[24].flashNode.visible, true);
  assert.equal(allAnims[13].ring.visible, true);

  tl.seekFrame(30); // end (t=0.5)
  assert.equal(txt.text, 'Đạo hàm');
  approx(swA.x, 100, 1e-3);
  approx(swB.x, -100, 1e-3);
  approx(cy1.x, 100, 1e-3);
  approx(cy2.y, 100, 1e-3);
  approx(cy3.x, 0, 1e-3);
  approx(restNode.x, 50, 1e-3);
  approx(homoPath.segments[0][3].y, 40, 1e-3);
  approx(cHomoPath.segments[0][3].x, 110, 1e-3);
  assert.equal(allAnims[24].flashNode.visible, false);

  // Validation errors on wrappers
  assert.throws(() => new CyclicReplace([cy1]), RangeError);
  assert.throws(() => new Restore(new Node({ id: 'nosave' })), /saveState/);
});

test('W9-M2: suspendMobjectUpdating freezes Node updaters & AlwaysRedraw strictly inside [startTime, endTime) with chaos-seek parity', () => {
  const stage = new Stage();
  const tl = new Timeline({ fps: 60 });
  tl.registerRoot(stage.root);

  const tracked = new Node({ id: 'tracked', x: 0, y: 0 });
  tracked.addUpdater((node, t) => {
    node.y = t * 100;
  });

  const redraw = new AlwaysRedraw((t) => new Node({ id: 'inner', x: Math.round(t * 60) }), { id: 'ar' });
  stage.add(tracked, redraw);

  // Animate tracked & redraw during [1.0, 2.0] with suspendMobjectUpdating: true
  tracked.animate({ runTime: 1.0, rateFunc: 'linear', suspendMobjectUpdating: true }).shift([200, 0]).schedule(tl, 1.0);
  redraw.animate({ runTime: 1.0, rateFunc: 'linear', suspendMobjectUpdating: true }).shift([0, 50]).schedule(tl, 1.0);
  tl.bake();

  const sample = (frame) => {
    tl.seekFrame(frame);
    return {
      trackedX: tracked.x,
      trackedY: tracked.y,
      redrawY: redraw.y,
      redrawInnerX: redraw.currentChild?.x,
    };
  };

  // Before animation (t=0.5): updaters active
  const pre = sample(30);
  approx(pre.trackedY, 50, 1e-3);
  assert.equal(pre.redrawInnerX, 30);

  // During animation (t=1.5): updaters suspended, AlwaysRedraw frozen at startTime=1.0 (frame 60)
  const mid = sample(90);
  approx(mid.trackedX, 100, 1e-3);
  approx(mid.trackedY, 0, 1e-3, 'Node updater must be suspended during [1.0, 2.0)');
  approx(mid.redrawY, 25, 1e-3);
  assert.equal(mid.redrawInnerX, 60, 'AlwaysRedraw must deterministically freeze at startTime=1.0');

  // After animation (t=2.5): updaters restored
  const post = sample(150);
  approx(post.trackedX, 200, 1e-3);
  approx(post.trackedY, 250, 1e-3, 'Node updater must resume after animation ends');
  assert.equal(post.redrawInnerX, 150, 'AlwaysRedraw must resume after animation ends');

  // Chaos seek back from 150 -> 90 -> 30 -> 150 must match bit-for-bit
  assert.deepEqual(sample(90), mid);
  assert.deepEqual(sample(30), pre);
  assert.deepEqual(sample(150), post);
});

test('W9-M2: node.animate fluent builder isolation, callable config, layout chaining & overrideAnimation', () => {
  const stage = new Stage();
  const circle = VectorPath.circle(40, { id: 'c_anim', x: 0, y: 0, stroke: PALETTE.inkPure });
  const anchor = makeRectPath(200, 0, 80, 80, { id: 'anchor' });
  stage.add(circle, anchor);

  // Building chained animate expression MUST NOT mutate the live node
  const anim = circle.animate.shift([200, 0]).scale(1.5).setColor(PALETTE.accentSlate);
  assert.equal(isAnimation(anim), true);
  assert.ok(anim instanceof AnimateBuilder);
  assert.ok(anim instanceof Animation);
  assert.equal(circle.x, 0, 'node.animate must not mutate x');
  assert.equal(circle.scaleX, 1, 'node.animate must not mutate scaleX');
  assert.equal(circle.stroke, PALETTE.inkPure, 'node.animate must not mutate stroke');

  // Callable config form: circle.animate({ runTime, rateFunc }).toEdge('right').rotate(...)
  const configured = circle.animate({ runTime: 1.5, rateFunc: 'linear' }).toEdge('right').rotate(Math.PI / 2);
  assert.equal(configured.getRunTime(), 1.5);
  assert.equal(circle.x, 0);
  assert.equal(circle.rotation, 0);

  // Invalid method throws loudly
  assert.throws(() => circle.animate.definitelyDoesNotExist(), TypeError);

  // Evaluate chained animation on Timeline
  const tl = new Timeline({ fps: 60 });
  tl.registerRoot(stage.root);
  anim.rateFunc = (t) => t;
  anim.schedule(tl, 0);
  tl.bake();
  tl.seekFrame(30); // t=0.5
  approx(circle.x, 100, 1e-3);
  approx(circle.scaleX, 1.25, 1e-3);
  tl.seekFrame(60); // t=1.0
  approx(circle.x, 200, 1e-3);
  approx(circle.scaleX, 1.5, 1e-3);
  assert.equal(circle.stroke.toLowerCase(), PALETTE.accentSlate.toLowerCase());

  // Layout chaining (nextTo) preserves parent space
  const mover = makeRectPath(0, 0, 80, 80, { id: 'mover' });
  stage.add(mover);
  const nextToAnim = mover.animate({ runTime: 1, rateFunc: 'linear' }).nextTo(anchor, 'right', { buff: 20 });
  const tl2 = new Timeline({ fps: 60 });
  tl2.registerRoot(stage.root);
  nextToAnim.schedule(tl2, 0);
  tl2.bake();
  tl2.seekFrame(60);
  // anchor right edge = 200 + 40 = 240; + buff 20 + half mover width 40 = 300
  approx(mover.x, 300, 1e-3);

  // overrideAnimation custom factory for subclass
  class SpecialBadge extends Node {
    constructor(opts = {}) {
      super({ idPrefix: 'badge', ...opts });
      this.customFlag = false;
    }
  }
  let overrideCalled = 0;
  overrideAnimation(SpecialBadge, 'rotate', (mob, angle, opts) => {
    overrideCalled++;
    return new Rotate(mob, { ...opts, angle: angle * 2 });
  });

  const badge = new SpecialBadge({ id: 'b1' });
  const built = badge.animate({ runTime: 1, rateFunc: 'linear' }).rotate(Math.PI / 4).build();
  assert.ok(built instanceof Rotate);
  assert.equal(overrideCalled, 1);
  built.begin();
  built.finish();
  approx(badge.rotation, Math.PI / 2, 1e-4, 'overrideAnimation doubled the rotation angle');
});

test('W9-M2: Scene lifecycle (setup/construct/teardown), add/remove/clear visibility windows, sections, defineScene & raw subclass export', async () => {
  const lifecycleLog = [];

  class DemoScene extends Scene {
    setup() {
      lifecycleLog.push('setup');
    }

    construct() {
      lifecycleLog.push('construct');
      const a = makeRectPath(-100, 0, 80, 80, { id: 'a' });
      const b = makeRectPath(100, 0, 80, 80, { id: 'b' });

      this.nextSection('intro');
      this.add(a);
      this.play(a.animate({ runTime: 1.0, rateFunc: 'linear' }).shift([50, 0]));
      this.addSound('chime');

      this.nextSection('swap');
      this.add(b); // Added at t=1.0 -> hidden for t < 1.0, visible for t >= 1.0
      this.wait(0.5);
      this.remove(a); // Removed at t=1.5 -> visible for t < 1.5, hidden for t >= 1.5
      this.wait(0.5);
    }

    teardown() {
      lifecycleLog.push('teardown');
    }
  }

  assert.equal(isSceneClass(DemoScene), true);
  assert.equal(isSceneClass(() => {}), false);

  // 1. defineScene dry-run calculateMetadata + sections
  const sceneDef = defineScene(DemoScene, { id: 'demo_scene', fps: 60 });
  const meta = await resolveSceneMetadata(sceneDef);
  assert.equal(meta.id, 'demo_scene');
  assert.equal(meta.fps, 60);
  assert.equal(meta.durationInFrames, 120); // 2.0s @ 60fps
  assert.equal(meta.sections.length, 2);
  assert.deepEqual(
    meta.sections.map((s) => ({ name: s.name, startFrame: s.startFrame, endFrame: s.endFrame })),
    [
      { name: 'intro', startFrame: 0, endFrame: 59 },
      { name: 'swap', startFrame: 60, endFrame: 119 },
    ],
  );

  // Section resolution by name, 0-based index, string index, and loud errors
  assert.equal(resolveSceneSection(meta.sections, 'intro').startFrame, 0);
  assert.equal(resolveSceneSection(meta.sections, 'swap').startFrame, 60);
  assert.equal(resolveSceneSection(meta.sections, 1).name, 'swap');
  assert.equal(resolveSceneSection(meta.sections, '0').name, 'intro');
  assert.throws(() => resolveSceneSection(meta.sections, 'missing'), RangeError);
  assert.throws(() => resolveSceneSection(meta.sections, 5), RangeError);
  assert.throws(() => resolveSceneSection([], 'intro'), RangeError);

  // 2. Composition.fromScene + mid-timeline add/remove deterministic seek windows
  lifecycleLog.length = 0;
  const comp = await Composition.fromScene(sceneDef);
  assert.deepEqual(lifecycleLog, ['setup', 'construct', 'teardown'], 'Dry-run calculateMetadata runs full lifecycle');
  lifecycleLog.length = 0;
  const ctx = await comp.setup();
  assert.deepEqual(lifecycleLog, ['setup', 'construct', 'teardown'], 'Composition.setup runs full lifecycle');
  assert.equal(ctx.timeline.sfxEvents.length, 1);

  const nodeA = ctx.stage.root.children.find((n) => n.id === 'a');
  const nodeB = ctx.stage.root.children.find((n) => n.id === 'b');
  assert.ok(nodeA && nodeB);

  // t=0.5 (frame 30): a visible & shifted halfway, b hidden
  comp.evaluate(30, ctx);
  assert.equal(nodeA.visible, true);
  approx(nodeA.x, -75, 1e-3);
  assert.equal(nodeB.visible, false);

  // t=1.25 (frame 75): both a & b visible
  comp.evaluate(75, ctx);
  assert.equal(nodeA.visible, true);
  assert.equal(nodeB.visible, true);

  // t=1.75 (frame 105): a removed (hidden), b visible
  comp.evaluate(105, ctx);
  assert.equal(nodeA.visible, false);
  assert.equal(nodeB.visible, true);

  // Scrub back to frame 30 -> restores exact pre-removal state!
  comp.evaluate(30, ctx);
  assert.equal(nodeA.visible, true);
  approx(nodeA.x, -75, 1e-3);
  assert.equal(nodeB.visible, false);

  // 3. Direct raw `export default class extends Scene` compatibility with resolveSceneMetadata & normalizeSceneModule
  const rawModMeta = await resolveSceneMetadata({ default: DemoScene, fps: 30 });
  assert.equal(rawModMeta.fps, 30);
  assert.equal(rawModMeta.durationInFrames, 60); // 2.0s @ 30fps
  assert.equal(rawModMeta.sections[1].startFrame, 30);
  assert.equal(rawModMeta.sections[1].endFrame, 59);

  const normalized = normalizeSceneModule({ default: DemoScene });
  assert.equal(typeof normalized.setup, 'function');
  assert.equal(typeof normalized.calculateMetadata, 'function');

  // 4. Factory defineScene + implicit section 0 when nextSection called mid-construct + duplicate section rejection
  const factoryDef = defineScene((scene) => {
    const c = makeRectPath(0, 0, 50, 50, { id: 'fc' });
    scene.play(new FadeIn(c, { runTime: 0.5 }));
    scene.nextSection('part2');
    scene.wait(0.5);
  }, { id: 'factory_scene', fps: 60 });
  const factoryMeta = await resolveSceneMetadata(factoryDef);
  assert.equal(factoryMeta.durationInFrames, 60);
  assert.equal(factoryMeta.sections.length, 2);
  assert.equal(factoryMeta.sections[0].name, 'section_0');
  assert.equal(factoryMeta.sections[0].endFrame, 29);
  assert.equal(factoryMeta.sections[1].name, 'part2');
  assert.equal(factoryMeta.sections[1].startFrame, 30);

  const dupScene = new Scene({ fps: 60 });
  dupScene.nextSection('dup');
  dupScene.wait(0.5);
  assert.throws(() => dupScene.nextSection('dup'), RangeError);
});

test('W9-M2: Partial & Section render options validation and CLI conflict rejection', () => {
  const dummySceneDef = {
    durationInFrames: 120,
    sections: [
      { index: 0, name: 'intro', startFrame: 0, endFrame: 59, startTime: 0, endTime: 1 },
      { index: 1, name: 'morph', startFrame: 60, endFrame: 119, startTime: 1, endTime: 2 },
    ],
  };

  // Valid resolveRenderRangeAndSection modes
  assert.deepEqual(
    resolveRenderRangeAndSection(dummySceneDef, { startFrame: 10 }).range,
    { start: 10, end: 119 },
  );
  assert.deepEqual(
    resolveRenderRangeAndSection(dummySceneDef, { endFrame: 45 }).range,
    { start: 0, end: 45 },
  );
  assert.deepEqual(
    resolveRenderRangeAndSection(dummySceneDef, { startFrame: 15, endFrame: 45 }).range,
    { start: 15, end: 45 },
  );
  const byName = resolveRenderRangeAndSection(dummySceneDef, { section: 'morph' });
  assert.deepEqual(byName.range, { start: 60, end: 119 });
  assert.equal(byName.section.name, 'morph');
  assert.deepEqual(
    resolveRenderRangeAndSection(dummySceneDef, { section: 0 }).range,
    { start: 0, end: 59 },
  );

  // Loud conflicts & bounds checks in headless-renderer validators
  assert.throws(
    () => validateRenderOptions({ outPath: 'a.mp4', section: 'intro', range: { start: 0, end: 10 } }),
    RangeError,
  );
  assert.throws(
    () => validateRenderOptions({ outPath: 'a.mp4', section: 'intro', startFrame: 0 }),
    RangeError,
  );
  assert.throws(
    () => validateRenderOptions({ outPath: 'a.mp4', section: 'intro', endFrame: 10 }),
    RangeError,
  );
  assert.throws(
    () => validateRenderOptions({ outPath: 'a.mp4', range: { start: 0, end: 10 }, startFrame: 5 }),
    RangeError,
  );
  assert.throws(
    () => validateRenderOptions({ outPath: 'a.mp4', startFrame: 50, endFrame: 10 }),
    RangeError,
  );
  assert.throws(
    () => validateRenderOptions({ outPath: 'a.mp4', startFrame: -1 }),
    RangeError,
  );
  assert.throws(
    () => resolveRenderRangeAndSection(dummySceneDef, { section: 'does_not_exist' }),
    RangeError,
  );
  assert.throws(
    () => resolveRenderRangeAndSection(dummySceneDef, { endFrame: 120 }),
    RangeError,
  );

  // CLI flag rejection (fails fast before launching Chrome/FFmpeg)
  const cliPath = path.join(REPO_ROOT, 'bin', 'fremion.js');
  const runCliFail = (args) => {
    try {
      execFileSync(process.execPath, [cliPath, ...args], {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        stdio: 'pipe',
      });
      assert.fail(`Expected CLI to fail for args: ${args.join(' ')}`);
    } catch (err) {
      assert.notEqual(err.status, 0);
      return String(err.stderr || err.stdout || '');
    }
  };

  assert.match(
    runCliFail(['render', 'x.js', '--out', 'o.mp4', '--section', 'intro', '--range', '0:10']),
    /Cannot combine --section/,
  );
  assert.match(
    runCliFail(['render', 'x.js', '--out', 'o.mp4', '--section', 'intro', '--start-frame', '0']),
    /Cannot combine --section/,
  );
  assert.match(
    runCliFail(['render', 'x.js', '--out', 'o.mp4', '--range', '0:10', '--end-frame', '5']),
    /Cannot combine --range/,
  );
  assert.match(
    runCliFail(['render', 'x.js', '--out', 'o.mp4', '--start-frame', '20', '--end-frame', '10']),
    /cannot exceed --end-frame/,
  );
  assert.match(
    runCliFail(['render', 'x.js', '--out', 'o.mp4', '--start-frame', '-5']),
    /Invalid --start-frame/,
  );

  // Strict ChangeSpeed type/key rejection (no silent coercion of '', null, or booleans)
  const dummyNode = new Node({ id: 'cs_strict', x: 0, y: 0 });
  assert.throws(() => new ChangeSpeed(new FadeIn(dummyNode), { '': 2 }), RangeError);
  assert.throws(() => new ChangeSpeed(new FadeIn(dummyNode), { '0.5': true }), TypeError);
  assert.throws(() => new ChangeSpeed(new FadeIn(dummyNode), [[0.5, null]]), TypeError);

  // Standalone FadeTransform finish() restores target exact final transform after mid-interpolation
  const ftSrc = new Node({ id: 'ft_standalone_src', x: -120, y: -40, scaleX: 1, scaleY: 1, opacity: 1 });
  const ftDst = new Node({ id: 'ft_standalone_dst', x: 240, y: 80, scaleX: 2, scaleY: 1.5, rotation: 0.4, opacity: 0.85 });
  const ftStandalone = new FadeTransform(ftSrc, ftDst, { runTime: 1, rateFunc: 'linear' });
  ftStandalone.interpolate(0.5);
  approx(ftDst.x, 60, 1e-4, 'FadeTransform midpoint x');
  ftStandalone.finish();
  approx(ftDst.x, 240, 1e-6, 'FadeTransform finish restores target x');
  approx(ftDst.y, 80, 1e-6, 'FadeTransform finish restores target y');
  approx(ftDst.scaleX, 2, 1e-6, 'FadeTransform finish restores target scaleX');
  approx(ftDst.scaleY, 1.5, 1e-6, 'FadeTransform finish restores target scaleY');
  approx(ftDst.rotation, 0.4, 1e-6, 'FadeTransform finish restores target rotation');
  assert.equal(ftDst.visible, true);
  approx(ftDst.opacity, 0.85, 1e-6);
  assert.equal(ftSrc.visible, false);
  assert.equal(ftSrc.opacity, 0);
});

test('W9-M2: Hostile QA hardening — z-order monotonic cursor, overrideAnimation/Group play opts, group lagRatio, nested suspend, deformed morphs & TransformMatchingTex offsets', async () => {
  // 1. Repeated mid-timeline bringToFront / bringToBack produce strictly monotonic zIndex values
  const zScene = new Scene({ fps: 60 });
  const za = new Node({ id: 'za' });
  const zb = new Node({ id: 'zb' });
  const zc = new Node({ id: 'zc' });
  zScene.add(za, zb, zc);
  zScene.wait(0.5);
  zScene.bringToFront(za);
  zScene.wait(0.5);
  zScene.bringToFront(zb);
  zScene.wait(0.5);
  zScene.bringToBack(za);
  zScene.wait(0.5);
  zScene.bringToBack(zc);
  zScene.finalizeSections();
  zScene.timeline.bake();
  zScene.timeline.seekFrame(60); // t=1.0: zb in front of za
  assert.ok(zb.zIndex > za.zIndex, `Expected zb.zIndex (${zb.zIndex}) > za.zIndex (${za.zIndex})`);
  zScene.timeline.seekFrame(120); // t=2.0: zc behind za
  assert.ok(zc.zIndex < za.zIndex, `Expected zc.zIndex (${zc.zIndex}) < za.zIndex (${za.zIndex})`);

  // 2. Scene.play(node.animate.method(...), { runTime, rateFunc }) forwards overrides to overrideAnimation
  class OverrideBox extends Node {}
  overrideAnimation(OverrideBox, 'rotate', (mob, angle, opts) => new Rotate(mob, { ...opts, angle: angle * 2 }));
  const ovScene = new Scene({ fps: 60 });
  const ob = new OverrideBox({ id: 'ob' });
  ovScene.add(ob);
  ovScene.play(ob.animate.rotate(Math.PI / 4), { runTime: 2.0, rateFunc: 'linear' });
  approx(ovScene.time, 2.0, 1e-6);
  ovScene.timeline.bake();
  ovScene.timeline.seekFrame(60); // t=1.0 (halfway through 2.0s)
  approx(ob.rotation, Math.PI / 4, 1e-4);
  ovScene.timeline.seekFrame(120); // t=2.0 (end)
  approx(ob.rotation, Math.PI / 2, 1e-4);

  // 3. Scene.play(new AnimationGroup([...]), { lagRatio }) recomputes group schedule & duration
  const lagScene = new Scene({ fps: 60 });
  const ln1 = new Node({ id: 'ln1' });
  const ln2 = new Node({ id: 'ln2' });
  lagScene.play(new AnimationGroup([new FadeIn(ln1, { runTime: 1 }), new FadeIn(ln2, { runTime: 1 })]), { lagRatio: 0.5 });
  approx(lagScene.time, 1.5, 1e-6);

  // 4. TransformMatchingTex preserves distinct positions of source & target MathExprs
  const eqTop = new MathExpr({ id: 'eq_top', latex: 'a + b', x: -100, y: -200, opacity: 1 });
  const eqBot = new MathExpr({ id: 'eq_bot', latex: 'b + a', x: 100, y: 200, opacity: 0.85 });
  const tmtPos = new TransformMatchingTex(eqTop, eqBot, { rateFunc: 'linear' });
  tmtPos.begin();
  approx(tmtPos.morphNode._sourceExpr.x, -100, 1e-6);
  approx(tmtPos.morphNode._sourceExpr.y, -200, 1e-6);
  approx(tmtPos.morphNode._targetExpr.x, 100, 1e-6);
  approx(tmtPos.morphNode._targetExpr.y, 200, 1e-6);
  // Standalone 0 -> 0.5 -> finish -> 0.2 round-trip
  tmtPos.interpolate(0);
  assert.equal(eqTop.visible, true);
  assert.equal(tmtPos.morphNode.visible, false);
  tmtPos.interpolate(0.5);
  assert.equal(tmtPos.morphNode.visible, true);
  tmtPos.finish();
  assert.equal(tmtPos.morphNode.visible, false);
  assert.equal(eqBot.visible, true);
  approx(eqBot.opacity, 0.85, 1e-6);
  tmtPos.interpolate(0.2);
  assert.equal(tmtPos.morphNode.visible, true);
  assert.equal(eqBot.visible, false);

  // 5. Submobject lagRatio on Create, DrawBorderThenFill, GrowFromCenter, SpinInFromNothing, ShrinkToCenter
  const gCreate = new Group({ id: 'g_create' });
  const cp1 = VectorPath.circle(30, { id: 'cp1', fill: PALETTE.ink, fillOpacity: 0.5 });
  const cp2 = VectorPath.circle(30, { id: 'cp2', fill: PALETTE.ink, fillOpacity: 0.5 });
  gCreate.add(cp1, cp2);
  const cAnim = new Create(gCreate, { lagRatio: 0.5, rateFunc: 'linear' });
  cAnim.interpolate(0.3);
  assert.ok(cp1.drawProgress > 0 && cp1.drawProgress < 1);
  assert.equal(cp2.drawProgress, 0);

  const gDbf = new Group({ id: 'g_dbf' });
  const dp1 = VectorPath.circle(30, { id: 'dp1', fill: PALETTE.ink, fillOpacity: 0.5 });
  const dp2 = VectorPath.circle(30, { id: 'dp2', fill: PALETTE.ink, fillOpacity: 0.5 });
  gDbf.add(dp1, dp2);
  const dbfAnim = new DrawBorderThenFill(gDbf, { lagRatio: 0.5, rateFunc: 'linear' });
  dbfAnim.interpolate(0.2);
  assert.ok(dp1.drawProgress > 0 && dp1.drawProgress < 1);
  assert.equal(dp2.drawProgress, 0);

  const gGrow = new Group({ id: 'g_grow' });
  const gc1 = new Node({ id: 'gc1' });
  const gc2 = new Node({ id: 'gc2' });
  gGrow.add(gc1, gc2);
  const growAnim = new GrowFromCenter(gGrow, { lagRatio: 0.5, rateFunc: 'linear' });
  growAnim.interpolate(0.3);
  assert.ok(gc1.scaleX > 0 && gc1.scaleX < 1);
  assert.equal(gc2.scaleX, 0);

  const gSpin = new Group({ id: 'g_spin' });
  const sp1 = new Node({ id: 'sp1' });
  const sp2 = new Node({ id: 'sp2' });
  gSpin.add(sp1, sp2);
  const spinAnim = new SpinInFromNothing(gSpin, { lagRatio: 0.5, angle: Math.PI, rateFunc: 'linear' });
  spinAnim.interpolate(0.3);
  assert.ok(sp1.scaleX > 0 && sp1.scaleX < 1);
  assert.ok(Math.abs(sp1.rotation) > 1e-3);

  const gShrink = new Group({ id: 'g_shrink' });
  const sh1 = new Node({ id: 'sh1' });
  const sh2 = new Node({ id: 'sh2' });
  gShrink.add(sh1, sh2);
  const shrinkAnim = new ShrinkToCenter(gShrink, { lagRatio: 0.5, rateFunc: 'linear' });
  shrinkAnim.interpolate(0.3);
  assert.ok(sh1.scaleX > 0 && sh1.scaleX < 1);

  // 6. Nested overlapping suspendMobjectUpdating [0, 2] & [0.5, 1.0] AND LaggedStart per-child suspension
  const tlSusp = new Timeline({ fps: 60 });
  const ovNode = new Node({ id: 'ov_susp', x: 0, y: 0 });
  ovNode.addUpdater((node, t) => { node.y = t * 100; });
  tlSusp.registerTarget(ovNode);
  ovNode.animate({ runTime: 2.0, rateFunc: 'linear', suspendMobjectUpdating: true }).shift([200, 0]).schedule(tlSusp, 0);
  new Rotate(ovNode, { angle: Math.PI, runTime: 0.5, rateFunc: 'linear', suspendMobjectUpdating: true }).schedule(tlSusp, 0.5);
  tlSusp.bake();
  tlSusp.seekFrame(90); // t=1.5: outer [0, 2] still active -> updater stays suspended
  approx(ovNode.y, 0, 1e-6);
  tlSusp.seekFrame(150); // t=2.5: both finished -> updater runs
  approx(ovNode.y, 250, 1e-3);

  const tlLs = new Timeline({ fps: 60 });
  const lsa = new Node({ id: 'lsa', x: 0, y: 0 });
  const lsb = new Node({ id: 'lsb', x: 0, y: 0 });
  lsa.addUpdater((node, t) => { node.y = t * 100; });
  lsb.addUpdater((node, t) => { node.y = t * 100; });
  tlLs.registerTarget(lsa);
  tlLs.registerTarget(lsb);
  new LaggedStart(
    lsa.animate({ runTime: 1, rateFunc: 'linear', suspendMobjectUpdating: false }).shift([100, 0]),
    lsb.animate({ runTime: 1, rateFunc: 'linear', suspendMobjectUpdating: true }).shift([100, 0]),
    { lagRatio: 0.5, runTime: 1.5 },
  ).schedule(tlLs, 0);
  tlLs.bake();
  tlLs.seekFrame(15); // t=0.25: lsa active with suspend=false, lsb not started yet
  approx(lsa.y, 25, 1e-3);
  approx(lsb.y, 25, 1e-3);
  tlLs.seekFrame(45); // t=0.75: lsb active with suspend=true
  approx(lsb.y, 0, 1e-3);

  // 7. Transform & ReplacementTransform respect live segments deformed by earlier animations
  for (const MorphCls of [Transform, ReplacementTransform]) {
    const st = new Stage();
    const tl = new Timeline({ fps: 60 });
    tl.registerRoot(st.root);
    const src = VectorPath.line({ x: 0, y: 0 }, { x: 100, y: 0 }, { id: `def_s_${MorphCls.name}` });
    const dst = VectorPath.line({ x: 0, y: 200 }, { x: 100, y: 200 }, { id: `def_d_${MorphCls.name}` });
    st.add(src);
    new Homotopy((x, y, t) => [x, y + 100 * t], src, { runTime: 1, subdivideSteps: 1, rateFunc: 'linear' }).schedule(tl, 0, { stage: st });
    new MorphCls(src, dst, { runTime: 1, rateFunc: 'linear' }).schedule(tl, 1, { stage: st });
    tl.bake();
    tl.seekFrame(90); // t=1.5: midpoint between y=100 and y=200
    approx(src.segments[0][0].y, 150, 1e-2, `${MorphCls.name} after Homotopy midpoint y`);
  }

  // 8. Standalone LaggedStart hides future ReplacementTransform target before its start
  const la = new Node({ id: 'la', x: 0, opacity: 1 });
  const lb = new Node({ id: 'lb', x: 100, opacity: 1 });
  const lGroup = new LaggedStart(
    new FadeIn(la, { runTime: 1, rateFunc: 'linear' }),
    new ReplacementTransform(la, lb, { runTime: 1, rateFunc: 'linear' }),
    { lagRatio: 1 },
  );
  lGroup.begin();
  lGroup.interpolate(0.25);
  assert.equal(lb.visible, false);

  // 9. Empty sections & explicit durationInFrames shorter than scene.time clamp cleanly
  class EmptySecScene extends Scene {
    construct() {
      this.nextSection('empty_head');
      this.nextSection('main');
      this.wait(1.0);
      this.nextSection('empty_tail');
    }
  }
  const shortMeta = await resolveSceneMetadata(defineScene(EmptySecScene, { fps: 60, durationInFrames: 30 }));
  assert.equal(shortMeta.durationInFrames, 30);
  for (const sec of shortMeta.sections) {
    assert.ok(sec.startFrame >= 0 && sec.startFrame <= 29);
    assert.ok(sec.endFrame >= sec.startFrame && sec.endFrame <= 29);
  }
});

test('W9-M2 DeepInvestigator Regression Suite: C1–C2, H1–H10', async () => {
  // [C1] Transient _animUpdatersSuspended never clobbers manual suspendUpdaters() after timeline.bake(),
  // and AlwaysRedraw guards manual _updatersSuspended before _animUpdatersSuspended.
  {
    const st = new Stage();
    const tl = new Timeline({ fps: 60 });
    tl.registerRoot(st.root);
    let hits = 0;
    const n = new Node({ id: 'c1_n' });
    n.addUpdater(() => { hits += 1; });
    st.add(n);
    tl.bake();
    n.suspendUpdaters();
    hits = 0;
    tl.evaluateFrame(10);
    assert.equal(hits, 0, '[C1] manual suspendUpdaters() after bake() must survive resetToInitialState()');

    // AlwaysRedraw manual suspension overrides animation suspension freeze rebuild
    let redrawCount = 0;
    const dyn = alwaysRedraw((t) => {
      redrawCount += 1;
      return new Node({ x: t * 10 });
    }, { id: 'c1_dyn', eager: false });
    st.add(dyn);
    dyn.animate({ runTime: 1.0, suspendMobjectUpdating: true }).shift([50, 0]).schedule(tl, 0);
    tl.bake();
    dyn.suspendUpdaters();
    redrawCount = 0;
    tl.evaluateFrame(30);
    assert.equal(redrawCount, 0, '[C1] AlwaysRedraw manual _updatersSuspended must guard before _animUpdatersSuspended');
  }

  // [C2] Container Write, Unwrite, Create, Uncreate, DrawBorderThenFill on Group with lagRatio: 0
  {
    for (const [label, makeAnim, expectMidDraw] of [
      ['Write', (g) => new Write(g, { runTime: 1.0, lagRatio: 0, rateFunc: 'linear' }), true],
      ['Create', (g) => new Create(g, { runTime: 1.0, lagRatio: 0, rateFunc: 'linear' }), true],
      ['DrawBorderThenFill', (g) => new DrawBorderThenFill(g, { runTime: 1.0, lagRatio: 0, rateFunc: 'linear' }), true],
    ]) {
      const st = new Stage();
      const tl = new Timeline({ fps: 60 });
      tl.registerRoot(st.root);
      const grp = new Group({ id: `c2_g_${label}` });
      const c1 = VectorPath.circle(30, { id: `c2_1_${label}`, stroke: PALETTE.inkPure, fill: PALETTE.accentAmber, fillOpacity: 0.5 });
      const c2 = VectorPath.circle(30, { id: `c2_2_${label}`, stroke: PALETTE.inkPure, fill: PALETTE.accentAmber, fillOpacity: 0.5 });
      grp.add(c1, c2);
      st.add(grp);
      makeAnim(grp).schedule(tl, 0, { stage: st });
      tl.bake();
      tl.seekFrame(0);
      assert.equal(c1.visible, false, `[C2] ${label} lagRatio:0 child hidden at t=0`);
      tl.seekFrame(30);
      assert.equal(grp.visible, true, `[C2] ${label} lagRatio:0 group visible mid-anim`);
      assert.equal(c1.visible, true, `[C2] ${label} lagRatio:0 child1 visible mid-anim`);
      assert.equal(c2.visible, true, `[C2] ${label} lagRatio:0 child2 visible mid-anim`);
      if (expectMidDraw) {
        assert.ok(c1.drawProgress > 0 && c1.drawProgress < 1, `[C2] ${label} lagRatio:0 child1 drawProgress mid-anim: ${c1.drawProgress}`);
        assert.ok(c2.drawProgress > 0 && c2.drawProgress < 1, `[C2] ${label} lagRatio:0 child2 drawProgress mid-anim: ${c2.drawProgress}`);
      }
      tl.seekFrame(60);
      approx(c1.drawProgress, 1, 1e-4, `[C2] ${label} lagRatio:0 end drawProgress`);
      approx(c1.fillOpacity, 0.5, 1e-4, `[C2] ${label} lagRatio:0 end fillOpacity`);
    }

    for (const [label, Cls] of [['Unwrite', Unwrite], ['Uncreate', Uncreate]]) {
      const grp = new Group({ id: `c2_rm_${label}` });
      const c1 = VectorPath.circle(30, { id: `c2_rm1_${label}`, stroke: PALETTE.inkPure, fill: PALETTE.accentAmber, fillOpacity: 0.5 });
      const c2 = VectorPath.circle(30, { id: `c2_rm2_${label}`, stroke: PALETTE.inkPure, fill: PALETTE.accentAmber, fillOpacity: 0.5 });
      grp.add(c1, c2);
      const anim = new Cls(grp, { lagRatio: 0, rateFunc: 'linear' });
      anim.interpolate(0.5);
      assert.ok(c1.drawProgress < 1 && c1.drawProgress > 0, `[C2] ${label} lagRatio:0 child1 drawProgress mid`);
      assert.ok(c2.drawProgress < 1 && c2.drawProgress > 0, `[C2] ${label} lagRatio:0 child2 drawProgress mid`);
      anim.finish();
      assert.equal(c1.visible, false, `[C2] ${label} lagRatio:0 child1 hidden at finish`);
      assert.equal(grp.visible, false, `[C2] ${label} lagRatio:0 group hidden at finish`);
    }
  }

  // [H1] Scene.play() lets schedule() mount targets inside source.parent instead of stealing to stage.root
  {
    const sc = new Scene({ fps: 60 });
    const grp = new Group({ id: 'h1_grp', x: 200, y: 100 });
    const s1 = VectorPath.circle(30, { id: 'h1_s1' });
    const d1 = VectorPath.circle(40, { id: 'h1_d1' });
    const s2 = VectorPath.circle(30, { id: 'h1_s2' });
    const d2 = VectorPath.circle(40, { id: 'h1_d2' });
    const s3 = new Node({ id: 'h1_s3' });
    const d3 = new Node({ id: 'h1_d3' });
    const s4 = VectorPath.circle(30, { id: 'h1_s4' });
    const d4 = VectorPath.circle(40, { id: 'h1_d4' });
    const s5 = new MathExpr({ id: 'h1_s5', latex: 'x+1' });
    const d5 = new MathExpr({ id: 'h1_d5', latex: '1+x' });
    grp.add(s1, s2, s3, s4, s5);
    sc.add(grp);

    sc.play(new ReplacementTransform(s1, d1, { runTime: 0.5 }));
    sc.play(new TransformFromCopy(s2, d2, { runTime: 0.5 }));
    sc.play(new FadeTransform(s3, d3, { runTime: 0.5 }));
    sc.play(new TransformMatchingShapes(s4, d4, { runTime: 0.5 }));
    sc.play(new TransformMatchingTex(s5, d5, { runTime: 0.5 }));

    assert.equal(d1.parent, grp, '[H1] ReplacementTransform target stays in source.parent');
    assert.equal(d2.parent, grp, '[H1] TransformFromCopy target stays in source.parent');
    assert.equal(d3.parent, grp, '[H1] FadeTransform target stays in source.parent');
    assert.equal(d4.parent, grp, '[H1] TransformMatchingShapes target stays in source.parent');
    assert.equal(d5.parent, grp, '[H1] TransformMatchingTex target stays in source.parent');
  }

  // [H2] Multi-introducer schedule-time baseline preservation (Write->Unwrite->Write, AddText->FadeOut->AddText, FadeIn->FadeOut->FadeIn, DrawBorderThenFill->FadeOut->DrawBorderThenFill)
  {
    const sc = new Scene({ fps: 60 });
    const vp = VectorPath.rect(-40, -40, 80, 80, { id: 'h2_vp', fill: PALETTE.accentAmber, fillOpacity: 0.35, opacity: 0.75 });
    sc.play(new Write(vp, { runTime: 1, rateFunc: 'linear' }));
    sc.play(new Unwrite(vp, { runTime: 1, rateFunc: 'linear' }));
    sc.play(new Write(vp, { runTime: 1, rateFunc: 'linear' }));

    const txt = new TextNode({ id: 'h2_txt', text: 'Định lý', opacity: 0.8 });
    sc.play(new AddTextLetterByLetter(txt, { runTime: 0.5, rateFunc: 'linear' }));
    sc.play(new FadeOut(txt, { runTime: 0.5, rateFunc: 'linear' }));
    sc.play(new AddTextLetterByLetter(txt, { runTime: 0.5, rateFunc: 'linear' }));

    const fn = new Node({ id: 'h2_fn', opacity: 0.6 });
    sc.play(new FadeIn(fn, { runTime: 0.5, rateFunc: 'linear' }));
    sc.play(new FadeOut(fn, { runTime: 0.5, rateFunc: 'linear' }));
    sc.play(new FadeIn(fn, { runTime: 0.5, rateFunc: 'linear' }));

    const dbf = VectorPath.rect(-30, -30, 60, 60, { id: 'h2_dbf', fill: PALETTE.ink, fillOpacity: 0.25, opacity: 0.7 });
    sc.play(new DrawBorderThenFill(dbf, { runTime: 0.5, rateFunc: 'linear' }));
    sc.play(new FadeOut(dbf, { runTime: 0.5, rateFunc: 'linear' }));
    sc.play(new DrawBorderThenFill(dbf, { runTime: 0.5, rateFunc: 'linear' }));

    sc.finalizeSections();
    sc.timeline.bake();

    sc.timeline.seekFrame(180); // t=3.0: end of 2nd Write
    approx(vp.opacity, 0.75, 1e-4, '[H2] 2nd Write preserves authored opacity');
    approx(vp.fillOpacity, 0.35, 1e-4, '[H2] 2nd Write preserves authored fillOpacity');

    sc.timeline.seekFrame(270); // t=4.5: end of 2nd AddTextLetterByLetter
    assert.equal(txt.text, 'Định lý', '[H2] 2nd AddTextLetterByLetter preserves authored text');
    approx(txt.opacity, 0.8, 1e-4, '[H2] 2nd AddTextLetterByLetter preserves authored opacity');

    sc.timeline.seekFrame(360); // t=6.0: end of 2nd FadeIn
    approx(fn.opacity, 0.6, 1e-4, '[H2] 2nd FadeIn preserves authored opacity');

    sc.timeline.seekFrame(450); // t=7.5: end of 2nd DrawBorderThenFill
    approx(dbf.opacity, 0.7, 1e-4, '[H2] 2nd DrawBorderThenFill preserves authored opacity');
    approx(dbf.fillOpacity, 0.25, 1e-4, '[H2] 2nd DrawBorderThenFill preserves authored fillOpacity');
  }

  // [H3] TransformMatchingTex mixed (MathExpr, string) and (string, MathExpr) never double-render
  {
    const exprSrc = new MathExpr({ id: 'h3_src', latex: 'a + b', x: -50, y: 0, opacity: 0.9 });
    const anim1 = new TransformMatchingTex(exprSrc, 'b + a', { rateFunc: 'linear' });
    anim1.begin();
    anim1.interpolate(0);
    assert.equal(exprSrc.visible, true);
    assert.equal(anim1.morphNode.visible, false, '[H3] (MathExpr, string) hides morphNode at alpha=0');
    anim1.interpolate(0.5);
    assert.equal(exprSrc.visible, false, '[H3] (MathExpr, string) hides source mid-anim');
    assert.equal(anim1.morphNode.visible, true);
    anim1.finish();
    assert.equal(exprSrc.visible, false, '[H3] (MathExpr, string) keeps source hidden at finish');
    assert.equal(anim1.morphNode.visible, true);

    const exprDst = new MathExpr({ id: 'h3_dst', latex: 'c + d', x: 50, y: 0, opacity: 0.85 });
    const anim2 = new TransformMatchingTex('d + c', exprDst, { rateFunc: 'linear' });
    anim2.begin();
    anim2.interpolate(0.5);
    assert.equal(exprDst.visible, false, '[H3] (string, MathExpr) hides target mid-anim');
    assert.equal(anim2.morphNode.visible, true);
    anim2.finish();
    assert.equal(anim2.morphNode.visible, false, '[H3] (string, MathExpr) hides morphNode at finish');
    assert.equal(exprDst.visible, true);
    approx(exprDst.opacity, 0.85, 1e-4);
  }

  // [H4] Circumscribe, FocusOn, Flash, Broadcast remain visible mid-anim under overshooting/returning rateFunc
  {
    const target = makeRectPath(0, 0, 80, 50, { id: 'h4_t' });
    const c = new Circumscribe(target, { rateFunc: 'back.out' });
    const fo = new FocusOn(target, { rateFunc: 'back.out' });
    const fl = new Flash(target, { rateFunc: 'back.out' });
    const br = new Broadcast(target, { rateFunc: 'thereAndBack' });
    // At rawAlpha = 0.65, back.out(0.65) > 1.0 (overshoots 1!), and at 0.5 thereAndBack(0.5) = 1.0!
    c.interpolate(0.65);
    assert.equal(c.ring.visible, true, '[H4] Circumscribe stays visible when back.out overshoots 1');
    fo.interpolate(0.65);
    assert.equal(fo.ring.visible, true, '[H4] FocusOn stays visible when back.out overshoots 1');
    fl.interpolate(0.65);
    assert.equal(fl.burst.visible, true, '[H4] Flash stays visible when back.out overshoots 1');
    br.interpolate(0.5);
    assert.equal(br.ripple.visible, true, '[H4] Broadcast stays visible at thereAndBack peak');
  }

  // [H5] Transform, ReplacementTransform, TransformFromCopy, TransformMatchingShapes read live target geometry/style/pos
  {
    for (const MorphCls of [Transform, ReplacementTransform, TransformFromCopy]) {
      const st = new Stage();
      const tl = new Timeline({ fps: 60 });
      tl.registerRoot(st.root);
      const src = VectorPath.line({ x: 0, y: 0 }, { x: 100, y: 0 }, { id: `h5_s_${MorphCls.name}`, stroke: '#ff0000' });
      const dst = VectorPath.line({ x: 0, y: 100 }, { x: 100, y: 100 }, { id: `h5_d_${MorphCls.name}`, stroke: '#00ff00' });
      st.add(src, dst);
      // Deform TARGET during [0, 1] before morph runs during [1, 2]
      new Homotopy((x, y, t) => [x, y + 100 * t], dst, { runTime: 1, subdivideSteps: 1, rateFunc: 'linear' }).schedule(tl, 0, { stage: st });
      new MorphCls(src, dst, { runTime: 1, rateFunc: 'linear' }).schedule(tl, 1, { stage: st });
      tl.bake();
      tl.seekFrame(90); // t=1.5: midpoint between y=0 and live deformed target y=200 => y=100
      const activeNode = MorphCls === TransformFromCopy ? st.root.children.find((n) => n !== src && n !== dst) : src;
      approx(activeNode.segments[0][0].y, 100, 1e-2, `[H5] ${MorphCls.name} tracks live deformed target segments`);
    }

    // TransformMatchingShapes rebuilds alignment when live source/target segments diverge from begin()
    const st = new Stage();
    const tl = new Timeline({ fps: 60 });
    tl.registerRoot(st.root);
    const s = VectorPath.line({ x: 0, y: 0 }, { x: 100, y: 0 }, { id: 'h5_tms_s' });
    const d = VectorPath.line({ x: 0, y: 200 }, { x: 100, y: 200 }, { id: 'h5_tms_d' });
    st.add(s, d);
    new Homotopy((x, y, t) => [x, y + 100 * t], s, { runTime: 1, subdivideSteps: 1, rateFunc: 'linear' }).schedule(tl, 0, { stage: st });
    new TransformMatchingShapes(s, d, { runTime: 1, rateFunc: 'linear' }).schedule(tl, 1, { stage: st });
    tl.bake();
    tl.seekFrame(90); // t=1.5: midpoint between live deformed s (y=100) and d (y=200) => y=150
    approx(s.segments[0][0].y, 150, 1e-2, '[H5] TransformMatchingShapes recomputes when live segments diverge');
  }

  // [H6] AnimationGroup & ChangeSpeed enforce explicit suspendMobjectUpdating: false AND true on fast path
  {
    const tl = new Timeline({ fps: 60 });
    const a = new Node({ id: 'h6_a', y: 0 });
    const b = new Node({ id: 'h6_b', y: 0 });
    a.addUpdater((node, t) => { node.y = t * 100; });
    b.addUpdater((node, t) => { node.y = t * 100; });
    tl.registerTarget(a);
    tl.registerTarget(b);
    // Explicit false overrides children's default suspendMobjectUpdating: true
    new AnimationGroup([
      a.animate({ runTime: 1, suspendMobjectUpdating: true }).shift([50, 0]),
    ], { suspendMobjectUpdating: false }).schedule(tl, 0);
    // Explicit true overrides child's suspendMobjectUpdating: false
    new ChangeSpeed(
      new AnimationGroup([b.animate({ runTime: 1, suspendMobjectUpdating: false }).shift([50, 0])]),
      { 0: 1, 1: 1 },
      { suspendMobjectUpdating: true },
    ).schedule(tl, 0);
    tl.bake();
    tl.seekFrame(30); // t=0.5
    approx(a.y, 50, 1e-3, '[H6] AnimationGroup explicit suspendMobjectUpdating:false lets updater run');
    approx(b.y, 0, 1e-3, '[H6] ChangeSpeed explicit suspendMobjectUpdating:true suspends nested AnimationGroup child');
  }

  // [H7] ChangeSpeed.timeForAlpha(alpha) exact analytical forward integral & warped _suspendedAtTime
  {
    const tl = new Timeline({ fps: 60 });
    const n1 = new Node({ id: 'h7_n1' });
    const dyn = alwaysRedraw((t) => new Node({ x: t * 100 }), { id: 'h7_dyn', eager: false });
    tl.registerTarget(n1);
    tl.registerTarget(dyn);
    const succ = new Succession(
      n1.animate({ runTime: 1, rateFunc: 'linear' }).shift([50, 0]),
      dyn.animate({ runTime: 1, rateFunc: 'linear', suspendMobjectUpdating: true }).shift([0, 50]),
    );
    const cs = new ChangeSpeed(succ, { 0: 0.5, 1: 0.5 }); // total = 4.0s; child2 starts at wall-clock t=2.0s!
    approx(cs.timeForAlpha(0.5), 2.0, 1e-9, '[H7] ChangeSpeed.timeForAlpha exact');
    for (const u of [0, 0.15, 0.37, 0.5, 0.82, 1]) {
      approx(cs.timeForAlpha(cs.warpAlpha(u)), u * cs.runTime, 1e-9, `[H7] timeForAlpha(warpAlpha(${u})) round-trip`);
    }
    cs.schedule(tl, 0);
    tl.bake();
    tl.seekFrame(180); // t=3.0s (mid child2): AlwaysRedraw must freeze at exact warped childStart = 2.0s (x=200)!
    approx(dyn.currentChild.x, 200, 1e-3, '[H7] AlwaysRedraw freezes at exact warped wall-clock childStart=2.0s');
  }

  // [H8] overrideAnimation caching (factory called ONCE), Scene.play opt override on non-AnimateBuilder, loud error on chaining
  {
    let factoryCalls = 0;
    class H8Node extends Node {}
    overrideAnimation(H8Node, 'spinCustom', (mob) => {
      factoryCalls += 1;
      // Intentionally ignores opts to verify Scene.play still enforces runTime/rateFunc!
      return new Rotate(mob, { angle: Math.PI, runTime: 0.5, rateFunc: 'smooth' });
    });
    const sc = new Scene({ fps: 60 });
    const h8 = new H8Node({ id: 'h8' });
    sc.add(h8);
    const builder = h8.animate.spinCustom();
    builder.getRunTime();
    builder.getAllMobjects();
    builder.begin();
    builder.schedule(sc.timeline, 0);
    assert.equal(factoryCalls, 1, '[H8] overrideAnimation factory invoked only once across getRunTime/getAllMobjects/begin/schedule');

    const sc2 = new Scene({ fps: 60 });
    const h8b = new H8Node({ id: 'h8b' });
    sc2.add(h8b);
    sc2.play(h8b.animate.spinCustom(), { runTime: 2.0, rateFunc: 'linear' });
    approx(sc2.time, 2.0, 1e-6, '[H8] Scene.play applies explicit runTime onto non-AnimateBuilder override');
    sc2.timeline.bake();
    sc2.timeline.seekFrame(60); // t=1.0 (halfway)
    approx(h8b.rotation, Math.PI / 2, 1e-4, '[H8] Scene.play applies explicit rateFunc onto non-AnimateBuilder override');

    assert.throws(
      () => h8.animate.spinCustom().shift([50, 0]),
      /Cannot chain.*overrideAnimation/i,
      '[H8] Chaining after overridden method must throw loudly',
    );
  }

  // [H9] MoveAlongPath tangent transformed by inverse parent matrix when rotateAlongPath: true
  {
    const st = new Stage();
    const path = VectorPath.line({ x: 0, y: 0 }, { x: 200, y: 0 }, { id: 'h9_path' }); // world angle = 0
    const parentGrp = new Group({ id: 'h9_grp', rotation: Math.PI / 2 }); // parent rotated +90 deg
    const dot = new Node({ id: 'h9_dot' });
    parentGrp.add(dot);
    st.add(path, parentGrp);
    const anim = new MoveAlongPath(dot, path, { rotateAlongPath: true, rateFunc: 'linear' });
    anim.interpolate(0.5);
    // World tangent is (1, 0), parent rotated +pi/2 => local tangent is (0, -1) => local rotation = -pi/2
    approx(dot.rotation, -Math.PI / 2, 1e-4, '[H9] MoveAlongPath local tangent compensates parent rotation');
  }

  // [H10] Scene.add after FadeOut restores pre-removal opacity alongside visible: true
  {
    const sc = new Scene({ fps: 60 });
    const n = new Node({ id: 'h10_n', opacity: 0.72 });
    sc.add(n);
    sc.play(new FadeOut(n, { runTime: 1.0, rateFunc: 'linear' }));
    sc.wait(0.5);
    sc.add(n);
    sc.wait(0.5);
    sc.finalizeSections();
    sc.timeline.bake();

    sc.timeline.seekFrame(75); // t=1.25: removed
    assert.equal(n.visible, false);
    assert.equal(n.opacity, 0);

    sc.timeline.seekFrame(105); // t=1.75: re-added with restored opacity!
    assert.equal(n.visible, true);
    approx(n.opacity, 0.72, 1e-4, '[H10] Scene.add restores pre-removal opacity after FadeOut');
  }
});

test('W9-M2 DeepInvestigator Regression Suite: M1–M11, L1–L6 & Indicate/Restore DOM Sync', async () => {
  // [M1a] Wait({ stopCondition }) stops at first integer frame where condition returns truthy
  {
    const sc = new Scene({ fps: 60 });
    const tracker = new ValueTracker(0);
    const n = new Node({ id: 'm1_wait_n' });
    n.addUpdater((node, t) => { node.x = t * 100; });
    sc.add(n);
    sc.timeline.registerTarget(tracker);
    sc.wait(3.0, { stopCondition: ({ time }) => time >= 0.5 });
    approx(sc.time, 0.5, 1e-6, '[M1] Wait stopCondition clamps duration to exact integer frame');
  }

  // [M1b] ChangeSpeed({ affectsSpeedUpdaters: true }) warps Node updaters & AlwaysRedraw time
  {
    const st = new Stage();
    const tl = new Timeline({ fps: 60 });
    tl.registerRoot(st.root);
    const n = new Node({ id: 'm1_cs_n', x: 0, y: 0 });
    n.addUpdater((node, t) => { node.y = t * 100; });
    const dyn = alwaysRedraw((t) => new Node({ x: t * 100 }), { id: 'm1_cs_dyn', eager: false });
    st.add(n, dyn);
    // 2x speed on a 2.0s animation -> runs over wall-clock [0, 1.0], warped time runs [0, 2.0]
    new ChangeSpeed(
      new AnimationGroup([
        n.animate({ runTime: 2.0, rateFunc: 'linear' }).shift([200, 0]),
        dyn.animate({ runTime: 2.0, rateFunc: 'linear' }).shift([0, 20]),
      ]),
      { 0: 2, 1: 2 },
      { affectsSpeedUpdaters: true },
    ).schedule(tl, 0, { stage: st });
    tl.bake();
    tl.seekFrame(30); // wall-clock t=0.5 -> warped t=1.0 -> y=100, dyn.currentChild.x=100!
    approx(n.y, 100, 1e-3, '[M1] ChangeSpeed affectsSpeedUpdaters warps Node updater time');
    approx(dyn.currentChild.x, 100, 1e-3, '[M1] ChangeSpeed affectsSpeedUpdaters warps AlwaysRedraw time');
  }

  // [M1c] Scene.nextSection(name, { skipAnimations: true }) jumps instantaneously without advancing time
  {
    const sc = new Scene({ fps: 60 });
    const a = new Node({ id: 'm1_skip_a', x: 0, opacity: 1 });
    sc.nextSection('setup_skip', { skipAnimations: true });
    sc.play(new FadeIn(a, { runTime: 2.0 }));
    sc.play(a.animate({ runTime: 1.5 }).shift([100, 0]));
    sc.wait(1.0);
    approx(sc.time, 0, 1e-9, '[M1] skipAnimations section does not advance wall-clock time');
    sc.nextSection('active');
    sc.play(a.animate({ runTime: 1.0, rateFunc: 'linear' }).shift([200, 0]));
    approx(sc.time, 1.0, 1e-9, '[M1] active section advances normally after skipped section');
    sc.finalizeSections();
    sc.timeline.bake();
    sc.timeline.seekFrame(0);
    assert.equal(a.visible, true);
    approx(a.x, 100, 1e-3, '[M1] skipped animations applied end-state instantaneously at t=0');
    sc.timeline.seekFrame(30); // t=0.5: active shift from 100 -> 300 => 200
    approx(a.x, 200, 1e-3);
    sc.timeline.seekFrame(60); // t=1.0: 300
    approx(a.x, 300, 1e-3);
  }

  // [M2] Scene.play playOpts forwarding & validation (suspendMobjectUpdating, audio/sfx, remover, introducer)
  {
    const sc = new Scene({ fps: 60 });
    const n = new Node({ id: 'm2_n', y: 0 });
    n.addUpdater((node, t) => { node.y = t * 100; });
    sc.add(n);
    assert.throws(() => sc.play(n.animate.shift([10, 0]), { suspendMobjectUpdating: 'yes' }), TypeError);
    assert.throws(() => sc.play(n.animate.shift([10, 0]), { remover: 1 }), TypeError);
    assert.throws(() => sc.play(n.animate.shift([10, 0]), { introducer: 'no' }), TypeError);
    assert.throws(() => sc.play(n.animate.shift([10, 0]), { audio: '' }), TypeError);

    sc.play(n.animate.shift([100, 0]), { runTime: 1.0, rateFunc: 'linear', suspendMobjectUpdating: false, audio: 'whoosh' });
    assert.equal(sc.timeline.sfxEvents.length, 1, '[M2] Scene.play forwards audio/sfx');
    sc.finalizeSections();
    sc.timeline.bake();
    sc.timeline.seekFrame(30);
    approx(n.y, 50, 1e-3, '[M2] Scene.play forwards suspendMobjectUpdating:false');
  }

  // [M3] targetOpacity validation outside [0, 1] throws RangeError on all 10 classes
  {
    const n = new Node({ id: 'm3_n' });
    const n2 = new Node({ id: 'm3_n2' });
    const vp = VectorPath.circle(20, { id: 'm3_vp' });
    const cases = [
      () => new FadeIn(n, { targetOpacity: 1.5 }),
      () => new FadeIn(n, { targetOpacity: -0.1 }),
      () => new Create(vp, { targetOpacity: 2 }),
      () => new DrawBorderThenFill(vp, { targetOpacity: -0.2 }),
      () => new DrawBorderThenFill(vp, { fillOpacity: 1.2 }),
      () => new GrowFromCenter(n, { targetOpacity: 1.1 }),
      () => new GrowFromPoint(n, [0, 0], { targetOpacity: -1 }),
      () => new GrowArrow(vp, { targetOpacity: 1.01 }),
      () => new SpinInFromNothing(n, { targetOpacity: -0.01 }),
      () => new ReplacementTransform(n, n2, { targetOpacity: 2 }),
      () => new TransformFromCopy(n, n2, { targetOpacity: -0.5 }),
      () => new FadeTransform(n, n2, { targetOpacity: 1.5 }),
    ];
    for (const fn of cases) {
      assert.throws(fn, RangeError, '[M3] targetOpacity outside [0, 1] must throw RangeError');
    }
  }

  // [M4] ApplyFunction pointwise validation, non-VectorPath pointwise, and 1-arg array destructuring
  {
    const n = new Node({ id: 'm4_n', x: 10, y: 20 });
    assert.throws(() => new ApplyFunction((x, y) => [x, y], n, { pointwise: 'yes' }), TypeError);

    const afNode = new ApplyFunction(([x, y]) => [x + 100, y + 50], n, { pointwise: true, rateFunc: 'linear' });
    afNode.interpolate(0.5);
    approx(n.x, 60, 1e-4, '[M4] ApplyFunction pointwise:true on non-VectorPath with 1-arg destructuring x');
    approx(n.y, 45, 1e-4, '[M4] ApplyFunction pointwise:true on non-VectorPath with 1-arg destructuring y');

    const vp = VectorPath.line({ x: 0, y: 0 }, { x: 100, y: 0 }, { id: 'm4_vp' });
    const afVp = new ApplyFunction(([x, y]) => [x * 2, y + 40], vp, { pointwise: true, rateFunc: 'linear' });
    afVp.interpolate(0.5);
    approx(vp.segments[0][3].x, 150, 1e-3, '[M4] ApplyFunction pointwise:true on VectorPath with 1-arg destructuring x');
    approx(vp.segments[0][3].y, 20, 1e-3, '[M4] ApplyFunction pointwise:true on VectorPath with 1-arg destructuring y');
  }

  // [M5] Dynamic anchor resolution in GrowFromEdge, GrowFromPoint, Rotate, FadeIn/FadeOut
  {
    const st = new Stage();
    const tl = new Timeline({ fps: 60 });
    tl.registerRoot(st.root);
    const pivot = new Node({ id: 'm5_pivot', x: 0, y: 0 });
    const orb = new Node({ id: 'm5_orb', x: 100, y: 0 });
    st.add(pivot, orb);
    // Move pivot to (100, 100) during [0, 1], then rotate orb around live pivot by pi/2 during [1, 2]
    pivot.animate({ runTime: 1, rateFunc: 'linear' }).shift([100, 100]).schedule(tl, 0);
    new Rotate(orb, { angle: Math.PI / 2, aboutPoint: pivot, runTime: 1, rateFunc: 'linear' }).schedule(tl, 1);
    tl.bake();
    tl.seekFrame(120); // orb started at (100, 0), live pivot is (100, 100) => v=(0, -100) rotated +pi/2 => (+100, 0) => (200, 100)
    approx(orb.x, 200, 1e-3, '[M5] Rotate resolves moved pivot Node dynamically x');
    approx(orb.y, 100, 1e-3, '[M5] Rotate resolves moved pivot Node dynamically y');

    // GrowFromEdge resolves live shifted bounds
    const box = VectorPath.rect(-20, -20, 40, 40, { id: 'm5_box', x: 0, y: 0 });
    const gfe = new GrowFromEdge(box, 'bottom', { rateFunc: 'linear' });
    box.x = 300;
    box.y = 200;
    gfe.begin();
    gfe.interpolate(0.5); // bottom edge is at (300, 220), midpoint to (300, 200) => (300, 210)
    approx(box.x, 300, 1e-4, '[M5] GrowFromEdge resolves live shifted x');
    approx(box.y, 210, 1e-4, '[M5] GrowFromEdge resolves live shifted bottom edge y');

    // FadeIn targetPosition Node moved after construction
    const anchor = new Node({ id: 'm5_anchor', x: 0, y: 0 });
    const target = new Node({ id: 'm5_target', x: 100, y: 0 });
    const fi = new FadeIn(target, { targetPosition: anchor, rateFunc: 'linear' });
    anchor.x = 50;
    anchor.y = 80;
    fi.begin();
    fi.interpolate(0.5);
    approx(target.x, 75, 1e-4, '[M5] FadeIn targetPosition Node resolves dynamically x');
    approx(target.y, 40, 1e-4, '[M5] FadeIn targetPosition Node resolves dynamically y');
  }

  // [M6] TransformMatchingTex syncs live source/target positions & preserves live source.opacity at alpha=0
  {
    const st = new Stage();
    const tl = new Timeline({ fps: 60 });
    tl.registerRoot(st.root);
    const e1 = new MathExpr({ id: 'm6_e1', latex: 'x + y', x: 0, y: 0, opacity: 1 });
    const e2 = new MathExpr({ id: 'm6_e2', latex: 'y + x', x: 0, y: 100, opacity: 1 });
    st.add(e1, e2);
    tl.to(e1, { x: 120, y: -40, opacity: 0.45 }, { at: 0, duration: 1, ease: 'linear' });
    const tmt = new TransformMatchingTex(e1, e2, { runTime: 1, rateFunc: 'linear' });
    tmt.schedule(tl, 1, { stage: st });
    tl.bake();
    tl.seekFrame(60); // t=1.0 (rawAlpha=0): live source opacity 0.45 preserved, _sourceExpr synced to (120, -40)
    approx(e1.opacity, 0.45, 1e-3, '[M6] TransformMatchingTex preserves live source.opacity at rawAlpha=0');
    approx(tmt.morphNode._sourceExpr.x, 120, 1e-3, '[M6] TransformMatchingTex syncs live _sourceExpr.x');
    approx(tmt.morphNode._sourceExpr.y, -40, 1e-3, '[M6] TransformMatchingTex syncs live _sourceExpr.y');
  }

  // [M7] lagRatio > 0 applies rateFunc AFTER computeSubmobjectAlpha so overshooting easings work per-child
  {
    const grp = new Group({ id: 'm7_grp' });
    const c1 = new Node({ id: 'm7_c1' });
    const c2 = new Node({ id: 'm7_c2' });
    grp.add(c1, c2);
    const grow = new GrowFromCenter(grp, { lagRatio: 0.5, rateFunc: 'back.out' });
    // At alpha=0.45: fullLen=1.5, c1 rawSub = 0.45 / (1/1.5) = 0.675, back.out(0.675) > 1.0!
    grow.interpolate(0.45);
    assert.ok(c1.scaleX > 1.0, `[M7] GrowFromCenter back.out child1 overshoots > 1, got ${c1.scaleX}`);
    assert.ok(c2.scaleX > 0 && c2.scaleX < 1.0, `[M7] GrowFromCenter child2 lags cleanly, got ${c2.scaleX}`);
  }

  // [M8] nextSection auto-name dedup avoids colliding with manually named 'section_1'
  {
    const sc = new Scene({ fps: 60 });
    sc.nextSection('section_1');
    sc.wait(0.5);
    sc.nextSection(); // index 1 would collide with 'section_1' -> must become 'section_2'
    sc.wait(0.5);
    const { sections } = sc.finalizeSections();
    assert.equal(sections[0].name, 'section_1');
    assert.equal(sections[1].name, 'section_2', '[M8] nextSection auto-name deduplicates');
  }

  // [M9] bringToFront / bringToBack inside Group scans node.parent.children
  {
    const sc = new Scene({ fps: 60 });
    const grp = new Group({ id: 'm9_grp' });
    const a = new Node({ id: 'm9_a', zIndex: 1 });
    const highSib = new Node({ id: 'm9_high', zIndex: 50 });
    const lowSib = new Node({ id: 'm9_low', zIndex: -50 });
    grp.add(a, highSib, lowSib);
    sc.add(grp); // Only grp is in sc.mobjects, not highSib/lowSib
    sc.bringToFront(a);
    assert.ok(a.zIndex > 50, `[M9] bringToFront scans parent.children, got zIndex=${a.zIndex}`);
    sc.bringToBack(a);
    assert.ok(a.zIndex < -50, `[M9] bringToBack scans parent.children, got zIndex=${a.zIndex}`);
  }

  // [M10] Succession(FadeOut, FadeIn) keeps mobject in scene.mobjects
  {
    const sc = new Scene({ fps: 60 });
    const n = new Node({ id: 'm10_n', opacity: 0.9 });
    sc.add(n);
    sc.play(new Succession(new FadeOut(n, { runTime: 0.5 }), new FadeIn(n, { runTime: 0.5 })));
    assert.equal(sc.mobjects.includes(n), true, '[M10] Succession(FadeOut, FadeIn) keeps node in scene.mobjects');
    assert.equal(sc._removedNodeOpacities.has(n), false, '[M10] Succession(FadeOut, FadeIn) clears removed opacity state');
  }

  // [M11] ChangeSpeed rejects non-monotonic array speedInfo and conflicting runTime/duration
  {
    const n = new Node({ id: 'm11_n' });
    const base = new FadeIn(n, { runTime: 1 });
    assert.throws(() => new ChangeSpeed(base, [[0.8, 1], [0.2, 2]]), RangeError, '[M11] rejects out-of-order array alphas');
    assert.throws(() => new ChangeSpeed(base, { 0: 2 }, { runTime: 1 }), RangeError, '[M11] rejects conflicting runTime');
    assert.throws(() => new ChangeSpeed(base, { 0: 2 }, { duration: 1 }), RangeError, '[M11] rejects conflicting duration');
  }

  // [L1] Nested Groups (depth >= 2) in Write & Unwrite
  {
    const outer = new Group({ id: 'l1_outer' });
    const inner = new Group({ id: 'l1_inner' });
    const leaf1 = VectorPath.circle(20, { id: 'l1_leaf1', stroke: PALETTE.inkPure });
    const leaf2 = VectorPath.circle(20, { id: 'l1_leaf2', stroke: PALETTE.inkPure });
    inner.add(leaf1, leaf2);
    outer.add(inner);

    const w = new Write(outer, { lagRatio: 0, rateFunc: 'linear' });
    w.interpolate(0.5);
    assert.ok(leaf1.drawProgress > 0 && leaf1.drawProgress < 1, '[L1] Write animates depth-2 leaf1');
    assert.ok(leaf2.drawProgress > 0 && leaf2.drawProgress < 1, '[L1] Write animates depth-2 leaf2');
    w.finish();
    approx(leaf1.drawProgress, 1, 1e-4);
    approx(leaf2.drawProgress, 1, 1e-4);

    const uw = new Unwrite(outer, { lagRatio: 0, rateFunc: 'linear' });
    uw.interpolate(0.5);
    assert.ok(leaf1.drawProgress > 0 && leaf1.drawProgress < 1, '[L1] Unwrite animates depth-2 leaf1');
    uw.finish();
    assert.equal(leaf1.visible, false);
    assert.equal(leaf2.visible, false);
  }

  // [L2] 0-duration empty sections do not overlap adjacent section frame ranges
  {
    const sc = new Scene({ fps: 60 });
    sc.nextSection('empty_head');
    sc.nextSection('part1');
    sc.wait(0.5);
    sc.nextSection('empty_mid');
    sc.nextSection('part2');
    sc.wait(0.5);
    sc.nextSection('empty_tail');
    const { sections } = sc.finalizeSections();
    assert.equal(sections.length, 2, '[L2] empty 0-duration sections omitted from renderable ranges');
    assert.deepEqual(
      sections.map((s) => [s.name, s.startFrame, s.endFrame]),
      [['part1', 0, 29], ['part2', 30, 59]],
      '[L2] adjacent section frame ranges are strictly disjoint',
    );
  }

  // [L3] new Composition(SceneClass) & module wrapper via normalizeSceneModule
  {
    class StaticDurScene extends Scene {
      static id = 'l3_static_scene';
      static durationInFrames = 60;
      construct() {
        this.nextSection('intro');
        this.wait(0.5);
        this.nextSection('outro');
        this.wait(0.5);
      }
    }
    const comp = new Composition(StaticDurScene);
    assert.equal(comp.id, 'l3_static_scene');
    assert.equal(comp.durationInFrames, 60);
    const compMod = new Composition({ default: StaticDurScene });
    assert.equal(compMod.id, 'l3_static_scene');
    assert.equal(compMod.durationInFrames, 60);
  }

  // [L4] teardown() runs in try/finally even when construct() throws (Scene.run & defineScene)
  {
    let tornDownRun = false;
    class BoomScene extends Scene {
      construct() {
        throw new Error('boom_construct');
      }
      teardown() {
        tornDownRun = true;
      }
    }
    const s = new BoomScene();
    await assert.rejects(() => s.run(), /boom_construct/);
    assert.equal(tornDownRun, true, '[L4] Scene.run() executes teardown() in finally');

    let tornDownDef = false;
    class BoomDefScene extends Scene {
      construct() {
        throw new Error('boom_define');
      }
      teardown() {
        tornDownDef = true;
      }
    }
    await assert.rejects(() => resolveSceneMetadata(defineScene(BoomDefScene)), /boom_define/);
    assert.equal(tornDownDef, true, '[L4] defineScene executes teardown() in finally');
  }

  // [L5] ChangeSpeed numerical stability near |v1 - v0| ≈ 1e-12 (Math.log1p / Math.expm1)
  {
    const n = new Node({ id: 'l5_n' });
    const base = new FadeIn(n, { runTime: 2.0 });
    for (const eps of [1e-14, 1e-12, 1e-10, 1e-8, -1e-12]) {
      const cs = new ChangeSpeed(base, [[0, 1.0], [1, 1.0 + eps]]);
      assert.ok(Number.isFinite(cs.getRunTime()), `[L5] finite runTime for eps=${eps}`);
      approx(cs.getRunTime(), 2.0, 1e-6, `[L5] stable runTime near eps=${eps}`);
      for (const u of [0, 0.25, 0.5, 0.75, 1]) {
        const a = cs.warpAlpha(u);
        assert.ok(Number.isFinite(a) && a >= 0 && a <= 1, `[L5] finite warpAlpha(${u}) for eps=${eps}`);
        approx(cs.timeForAlpha(a), u * cs.runTime, 1e-9, `[L5] round-trip near eps=${eps}`);
      }
    }
  }

  // [DOM Sync] Indicate and Restore invoke _syncDynamicDomStyles() on MathExpr
  {
    const expr = new MathExpr({ id: 'dom_sync_expr', latex: 'E = mc^2', color: PALETTE.inkPure });
    let syncCalls = 0;
    const origSync = expr._syncDynamicDomStyles.bind(expr);
    expr._syncDynamicDomStyles = () => {
      syncCalls += 1;
      origSync();
    };

    const ind = new Indicate(expr, { color: PALETTE.accentAmber, rateFunc: 'linear' });
    ind.interpolate(0.5);
    assert.ok(syncCalls >= 1, '[DOM Sync] Indicate calls _syncDynamicDomStyles() on MathExpr');

    expr.saveState();
    expr.color = PALETTE.accentCoral;
    syncCalls = 0;
    const rest = new Restore(expr, { rateFunc: 'linear' });
    rest.interpolate(0.5);
    assert.ok(syncCalls >= 1, '[DOM Sync] Restore mid-frame calls _syncDynamicDomStyles() on MathExpr');
    syncCalls = 0;
    rest.interpolate(1.0);
    assert.ok(syncCalls >= 1, '[DOM Sync] Restore final-frame calls _syncDynamicDomStyles() on MathExpr');
  }
});

test('W9-M2 Adversarial Review Regression Suite: Wrapper remover/introducer, nested Wait(stopCondition), subpathBreaks, cross-parent TransformMatchingTex, standalone ChangeSpeed(Wait) & Node.copy()', () => {
  // Bug A: Node.copy() never leaks dead _initialUpdatersSuspended or transient animation flags
  {
    const n = new Node({ id: 'copy_clean_n' });
    n._animUpdatersSuspended = true;
    n._animWarpedTime = 1.25;
    n._fmPreIntroProps = { opacity: 0.4 };
    const clone = n.copy();
    assert.equal('_initialUpdatersSuspended' in clone, false, 'Node.copy() must not attach dead _initialUpdatersSuspended');
    assert.equal(clone._animUpdatersSuspended, false);
    assert.equal(clone._animWarpedTime, null);
    assert.equal(clone._fmPreIntroProps, undefined);
  }

  // Bug B: Multi-anim Scene.play({ remover: true }), { introducer: true }, ChangeSpeed({ remover: true }), and rebuilt AnimationGroup({ lagRatio })
  {
    const sc = new Scene({ fps: 60 });
    const a = VectorPath.circle(20, { id: 'gb_a', x: 0, opacity: 0.7 });
    const b = VectorPath.circle(20, { id: 'gb_b', x: 100, opacity: 0.6 });
    sc.add(a, b);
    sc.play(a.animate.shift([40, 0]), b.animate.shift([-40, 0]), { runTime: 0.5, remover: true });
    assert.equal(sc.mobjects.includes(a), false, 'multi-anim play({ remover: true }) removes a');
    assert.equal(sc.mobjects.includes(b), false, 'multi-anim play({ remover: true }) removes b');
    sc.wait(0.2);
    sc.add(a, b);
    sc.wait(0.3);
    sc.timeline.bake();
    sc.timeline.evaluateTime(0.6);
    assert.equal(a.visible, false);
    assert.equal(b.visible, false);
    sc.timeline.evaluateTime(0.8);
    assert.equal(a.visible, true);
    assert.equal(b.visible, true);
    approx(a.opacity, 0.7, 1e-6);
    approx(b.opacity, 0.6, 1e-6);

    const sc2 = new Scene({ fps: 60 });
    const c = VectorPath.circle(20, { id: 'gb_c', opacity: 0.85 });
    const d = VectorPath.circle(20, { id: 'gb_d', opacity: 0.75 });
    sc2.wait(0.5);
    sc2.play(c.animate.shift([20, 0]), d.animate.shift([-20, 0]), { runTime: 0.5, introducer: true });
    sc2.timeline.bake();
    sc2.timeline.evaluateTime(0.25);
    assert.equal(c.visible, false, 'multi-anim play({ introducer: true }) hides c before start');
    assert.equal(d.visible, false, 'multi-anim play({ introducer: true }) hides d before start');
    sc2.timeline.evaluateTime(0.75);
    assert.equal(c.visible, true);
    assert.equal(d.visible, true);
    approx(c.opacity, 0.85, 1e-6);

    // ChangeSpeed explicit remover:true hides & removes, while inherited ReplacementTransform keeps target
    const sc3 = new Scene({ fps: 60 });
    const e = VectorPath.circle(20, { id: 'gb_e' });
    sc3.add(e);
    sc3.play(new ChangeSpeed(e.animate.shift([30, 0]), { 0: 2 }), { remover: true });
    assert.equal(sc3.mobjects.includes(e), false);
    sc3.timeline.bake();
    sc3.timeline.evaluateTime(0.5);
    assert.equal(e.visible, false);

    const sc4 = new Scene({ fps: 60 });
    const src = VectorPath.circle(20, { id: 'gb_src' });
    const dst = VectorPath.rect(-20, -20, 40, 40, { id: 'gb_dst' });
    sc4.add(src);
    sc4.play(new ChangeSpeed(new ReplacementTransform(src, dst, { runTime: 1.0 }), { 0: 2 }));
    assert.equal(sc4.mobjects.includes(src), false);
    assert.equal(sc4.mobjects.includes(dst), true);
    sc4.timeline.bake();
    sc4.timeline.evaluateTime(0.5);
    assert.equal(src.visible, false);
    assert.equal(dst.visible, true);

    // Scene.play(AnimationGroup(remover:true), { lagRatio: 0.2 }) preserves remover
    const sc5 = new Scene({ fps: 60 });
    const f1 = VectorPath.circle(20, { id: 'gb_f1' });
    const f2 = VectorPath.circle(20, { id: 'gb_f2' });
    sc5.add(f1, f2);
    const grp = new AnimationGroup([f1.animate.shift([20, 0]), f2.animate.shift([20, 0])], { remover: true });
    sc5.play(grp, { lagRatio: 0.2 });
    assert.equal(sc5.mobjects.includes(f1), false);
    assert.equal(sc5.mobjects.includes(f2), false);
    sc5.timeline.bake();
    sc5.timeline.evaluateTime(sc5.time);
    assert.equal(f1.visible, false);
    assert.equal(f2.visible, false);
  }

  // Bug C: Wait({ stopCondition }) dynamically resizes enclosing Succession, AnimationGroup(rateFunc), and ChangeSpeed
  {
    const sc = new Scene({ fps: 60 });
    const n = new Node({ id: 'wait_succ_n', x: 0 });
    sc.add(n);
    sc.play(new Succession(
      n.animate({ rateFunc: 'linear', runTime: 0.5 }).shift([100, 0]),
      new Wait(2.0, { stopCondition: ({ time }) => n.x >= 100 && time >= 0.75 }),
      new FadeOut(n, { runTime: 0.25 }),
    ));
    approx(sc.time, 1.0, 0.05, 'Succession resizes Wait({ stopCondition }) dependent on earlier child');

    const sc2 = new Scene({ fps: 60 });
    const n2 = new Node({ id: 'wait_grp_n', x: 0 });
    sc2.add(n2);
    n2.addUpdater((node, t) => { node.x = t * 100; });
    sc2.play(new AnimationGroup([new Wait(2.0, { stopCondition: () => n2.x >= 50 })], { rateFunc: 'linear' }));
    approx(sc2.time, 0.5, 0.05, 'AnimationGroup with custom rateFunc resolves Wait({ stopCondition })');

    const sc3 = new Scene({ fps: 60 });
    const n3 = new Node({ id: 'wait_cs_n', x: 0 });
    sc3.add(n3);
    n3.addUpdater((node, t) => { node.x = t * 100; });
    sc3.play(new ChangeSpeed(new Wait(2.0, { stopCondition: () => n3.x >= 50 }), { 0: 2.0 }));
    approx(sc3.time, 0.25, 0.05, 'ChangeSpeed resolves Wait({ stopCondition }) analytically');
  }

  // Bug D: Transform & TransformMatchingShapes detect subpathBreaks/closedSubpaths changes and preserve authored target opacity
  {
    const sc = new Scene({ fps: 60 });
    const src = VectorPath.rect(-40, -40, 80, 80, { id: 'sub_src' });
    const dst = VectorPath.rect(-40, -40, 80, 80, { id: 'sub_dst' });
    sc.add(src);
    sc.timeline.action(() => {
      dst.subpathBreaks = [0, 2];
      dst.closedSubpaths = [false, false];
    }, { at: 0, duration: 0, persist: true, target: dst });
    sc.play(new Transform(src, dst, { runTime: 1.0, rateFunc: 'linear' }));
    sc.timeline.bake();
    sc.timeline.evaluateTime(0.8);
    assert.deepEqual(src.subpathBreaks, [0, 2], 'Transform invalidates cached alignment when subpathBreaks change');

    const sc2 = new Scene({ fps: 60 });
    const s2 = VectorPath.rect(-40, -40, 80, 80, { id: 'tms_sub_s', x: -100, opacity: 1.0 });
    const d2 = VectorPath.rect(-40, -40, 80, 80, { id: 'tms_sub_d', x: 100, opacity: 0.4 });
    sc2.add(s2);
    sc2.play(s2.animate.shift([20, 0]), { runTime: 0.5 });
    sc2.timeline.action(() => {
      d2.subpathBreaks = [0, 2];
      d2.closedSubpaths = [false, false];
    }, { at: 0, duration: 0, persist: true, target: d2 });
    const tms = new TransformMatchingShapes(s2, d2, { runTime: 1.0, rateFunc: 'linear' });
    sc2.play(tms);
    sc2.timeline.bake();
    sc2.timeline.evaluateTime(1.0);
    assert.equal(tms.matchedPairs.length + tms.unmatchedTarget.length, 2, 'TransformMatchingShapes rebuilds for changed subpathBreaks');
    approx(s2.opacity, 0.7, 0.02, 'TransformMatchingShapes preserves authored target opacity on dynamic rebuild');
  }

  // Bug E: ChangeSpeed(Wait, { affectsSpeedUpdaters: true }) works on standalone Timeline without ctx.stage
  {
    const st = new Stage();
    const tl = new Timeline({ fps: 60 });
    tl.registerRoot(st.root);
    const n = new Node({ id: 'cs_standalone_n', x: 0 });
    st.add(n);
    n.addUpdater((node, t) => { node.x = t * 100; });
    new ChangeSpeed(new Wait(2.0), { 0: 2.0 }, { affectsSpeedUpdaters: true }).schedule(tl, 0);
    tl.bake();
    tl.evaluateTime(0.5);
    approx(n.x, 100, 1e-3, 'ChangeSpeed(Wait, affectsSpeedUpdaters:true) warps timeline roots without ctx.stage');
  }

  // Bug F: TransformMatchingTex syncs live cross-parent source & target positions accurately
  {
    const sc = new Scene({ fps: 60 });
    const gA = new Group({ id: 'tmt_gA', x: 100, y: 20 });
    const gB = new Group({ id: 'tmt_gB', x: -100, y: -40 });
    const e1 = new MathExpr({ id: 'tmt_e1', latex: 'a + b', x: 10, y: 5 });
    const e2 = new MathExpr({ id: 'tmt_e2', latex: 'b + a', x: 20, y: 15 });
    gA.add(e1);
    gB.add(e2);
    sc.add(gA, gB);
    const tmt = new TransformMatchingTex(e1, e2, { runTime: 1.0 });
    sc.play(tmt);
    sc.timeline.bake();
    sc.timeline.evaluateTime(0.5);
    approx(tmt.morphNode._targetExpr.x, -180, 1e-6, 'cross-parent _targetExpr.x converted to morph parent space');
    approx(tmt.morphNode._targetExpr.y, -45, 1e-6, 'cross-parent _targetExpr.y converted to morph parent space');
  }

  // Bug G: Write/Create/DrawBorderThenFill on Group does not hide children that have earlier ops on the timeline
  {
    const sc = new Scene({ fps: 60 });
    const grp = new Group({ id: 'bg_grp' });
    const c1 = VectorPath.circle(20, { id: 'bg_c1' });
    const c2 = VectorPath.circle(20, { id: 'bg_c2' });
    grp.add(c1, c2);
    sc.add(grp);
    sc.play(c1.animate.shift([50, 0]), { runTime: 0.5 });
    sc.play(new Write(grp, { lagRatio: 0, runTime: 0.5 }));
    sc.timeline.bake();
    sc.timeline.evaluateTime(0.25);
    assert.equal(grp.visible, true, 'Group stays visible before Write when child c1 has earlier op');
    assert.equal(c1.visible, true, 'Child c1 with earlier op stays visible at t=0.25');
    assert.equal(c2.visible, false, 'Child c2 without earlier op is still hidden before Write');
  }
});

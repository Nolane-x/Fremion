/**
 * W8-M1 / ADR-031 Verification Suite:
 * 1. Manim Rate Functions & squishRateFunc validation
 * 2. ValueTracker + AlwaysRedraw + Axes { attach: false } chaos-seek (0 -> 500 -> 120 -> 500) determinism
 * 3. Frame-Pure Global (priority, regOrder) Node Updaters, saveState/restoreState & TracedPath Signal._value restoration
 * 4. Manim Ergonomics on layout.js, VectorPath, and choreography.js
 * 5. Manim Animation Library (combinators, attention FX + baseAlpha, creation/destruction, transforms, homotopy)
 * 6. Real Headless Chrome CDP tests:
 *    (a) 0 DOM leaks in #fm-math-layer across 120 frames of AlwaysRedraw -> MathExpr (+ foreign sibling untouched)
 *    (b) VisualAuditor walkSetupNodes KaTeX font preload through AlwaysRedraw
 *    (c) MathExpr v2 (substringsToIsolate, setColorByTex, setPartStyle, revealMode: 'write', VN NFC \text{})
 *        & TransformMatchingMath v2 (indicatePart, circumscribePart, .frac-line / .sqrt-sign structural matching)
 *    (d) VisualAuditor catching >2 chromatic accents inside MathExpr.partColors / partStyles
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import katex from '../assets/katex/katex.mjs';

import {
  PALETTE,
  LAYOUT,
  EASINGS,
  resolveEasing,
  describeEasing,
  thereAndBack,
  thereAndBackWithPause,
  rushInto,
  rushFrom,
  runningStart,
  doubleSmooth,
  wiggleRate,
  lingering,
  notQuiteThere,
  squishRateFunc,
  Signal,
  Computed,
  ValueTracker,
  computed,
  valueTracker,
  Node,
  Group,
  Stage,
  Timeline,
  AlwaysRedraw,
  alwaysRedraw,
  toEdge,
  toCorner,
  moveTo,
  shift,
  scaleAboutPoint,
  rotateAboutPoint,
  runChoreography,
  animationGroup,
  laggedStart,
  laggedStartMap,
  succession,
  VectorPath,
  TextNode,
  Axes,
  PolarPlane,
  VectorArrow,
  TracedPath,
  MathExpr,
  instrumentLatex,
  TransformMatchingMath,
  indicatePart,
  circumscribePart,
  CircumscribeRing,
  FlashBurst,
  FocusRing,
  BroadcastRipple,
  indicate,
  circumscribe,
  wiggle,
  focusOn,
  flash,
  broadcast,
  applyWave,
  create,
  uncreate,
  drawBorderThenFill,
  growFromCenter,
  growFromPoint,
  growFromEdge,
  growArrow,
  spinInFromNothing,
  spiralIn,
  shrinkToCenter,
  addTextLetterByLetter,
  showIncreasingSubsets,
  replacementTransform,
  transformFromCopy,
  fadeTransform,
  transformMatchingShapes,
  swap,
  cyclicReplace,
  restore,
  homotopy,
  complexHomotopy,
  auditSceneGeometry,
  runVisualAudit,
} from '../src/index.js';
import { startStudioServer } from '../src/studio/server.js';
import { withCdpBrowser } from '../src/render/cdp-client.js';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const WAVE1_SCENE = path.join(REPO_ROOT, 'scenes', 'wave1-physics-math', 'scene.js');

function createAlphaSpyCtx(baseAlpha = 0.5) {
  const alphas = [];
  const stack = [];
  const ctx = {
    globalAlpha: baseAlpha,
    strokeStyle: '#FFFFFF',
    fillStyle: '#FFFFFF',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    save() { stack.push({ globalAlpha: this.globalAlpha }); },
    restore() {
      const prev = stack.pop();
      if (prev) this.globalAlpha = prev.globalAlpha;
    },
    beginPath() {},
    closePath() {},
    moveTo() {},
    lineTo() {},
    bezierCurveTo() {},
    ellipse() {},
    arc() {},
    stroke() { alphas.push(this.globalAlpha); },
    fill() { alphas.push(this.globalAlpha); },
  };
  return { ctx, alphas };
}

describe('W8-M1: Manim Rate Functions & squishRateFunc', () => {
  it('evaluates all 9 named Manim rate functions accurately and registers them in EASINGS + describeEasing', () => {
    const names = [
      'thereAndBack',
      'thereAndBackWithPause',
      'rushInto',
      'rushFrom',
      'runningStart',
      'doubleSmooth',
      'wiggleRate',
      'lingering',
      'notQuiteThere',
    ];
    for (const name of names) {
      assert.equal(typeof EASINGS[name], 'function', `EASINGS.${name} must exist`);
      assert.strictEqual(resolveEasing(name), EASINGS[name]);
      const desc = describeEasing(name);
      assert.equal(desc.kind, 'preset');
      assert.equal(desc.name, name);
    }

    // thereAndBack symmetry & endpoints
    assert.equal(thereAndBack(0), 0);
    assert.equal(thereAndBack(0.5), 1);
    assert.equal(thereAndBack(1), 0);
    assert.ok(Math.abs(thereAndBack(0.25) - thereAndBack(0.75)) < 1e-12);

    // thereAndBackWithPause plateau at 1
    assert.equal(thereAndBackWithPause(0), 0);
    assert.equal(thereAndBackWithPause(0.45), 1);
    assert.equal(thereAndBackWithPause(0.5), 1);
    assert.equal(thereAndBackWithPause(0.55), 1);
    assert.equal(thereAndBackWithPause(1), 0);

    // rushInto vs rushFrom asymmetry
    assert.equal(rushInto(0), 0);
    assert.equal(rushInto(1), 1);
    assert.ok(rushInto(0.5) < 0.35, `rushInto(0.5) should be slow start, got ${rushInto(0.5)}`);
    assert.equal(rushFrom(0), 0);
    assert.equal(rushFrom(1), 1);
    assert.ok(rushFrom(0.5) > 0.65, `rushFrom(0.5) should be fast start, got ${rushFrom(0.5)}`);

    // runningStart pulls negative then settles at 1
    assert.equal(runningStart(0), 0);
    assert.equal(runningStart(1), 1);
    assert.ok(runningStart(0.25) < 0, `runningStart(0.25) should dip negative, got ${runningStart(0.25)}`);

    // doubleSmooth S-curve midpoint
    assert.equal(doubleSmooth(0), 0);
    assert.ok(Math.abs(doubleSmooth(0.5) - 0.5) < 1e-12);
    assert.equal(doubleSmooth(1), 1);

    // wiggleRate oscillation
    assert.equal(wiggleRate(0), 0);
    assert.equal(wiggleRate(1), 0);
    assert.ok(wiggleRate(0.25) > 0);
    assert.ok(wiggleRate(0.75) < 0);

    // lingering plateaus at 1 for t >= 0.8
    assert.equal(lingering(0), 0);
    assert.ok(Math.abs(lingering(0.4) - 0.5) < 1e-12);
    assert.equal(lingering(0.8), 1);
    assert.equal(lingering(1), 1);

    // notQuiteThere direct & factory modes
    assert.equal(notQuiteThere(0), 0);
    assert.ok(Math.abs(notQuiteThere(1) - 0.7) < 1e-12);
    const customHalf = notQuiteThere(EASINGS.linear, 0.5);
    assert.equal(customHalf(1), 0.5);
    assert.equal(describeEasing(customHalf).kind, 'notQuiteThere');

    // squishRateFunc windowing & describeEasing
    const squished = squishRateFunc('linear', 0.25, 0.75);
    assert.equal(squished(0), 0);
    assert.equal(squished(0.25), 0);
    assert.ok(Math.abs(squished(0.5) - 0.5) < 1e-12);
    assert.equal(squished(0.75), 1);
    assert.equal(squished(1), 1);
    const sqDesc = describeEasing(squished);
    assert.equal(sqDesc.kind, 'squish');
    assert.equal(sqDesc.alphaStart, 0.25);
    assert.equal(sqDesc.alphaEnd, 0.75);
  });

  it('throws strict RangeError/TypeError on invalid rate function inputs', () => {
    assert.throws(() => thereAndBack(NaN), RangeError);
    assert.throws(() => thereAndBack(0.5, 0), RangeError);
    assert.throws(() => thereAndBackWithPause(0.5, 1), RangeError);
    assert.throws(() => thereAndBackWithPause(0.5, -0.1), RangeError);
    assert.throws(() => rushInto(Infinity), RangeError);
    assert.throws(() => rushFrom(0.5, -2), RangeError);
    assert.throws(() => runningStart(0.5, NaN), RangeError);
    assert.throws(() => wiggleRate(0.5, 0), RangeError);
    assert.throws(() => lingering(NaN), RangeError);
    assert.throws(() => notQuiteThere(NaN), RangeError);
    assert.throws(() => squishRateFunc(123, 0, 1), TypeError);
    assert.throws(() => squishRateFunc('linear', 0.6, 0.4), RangeError);
    assert.throws(() => squishRateFunc('linear', -0.1, 0.5), RangeError);
    assert.throws(() => squishRateFunc('linear', 0.2, 1.2), RangeError);
    assert.throws(() => squishRateFunc('linear', 0.5, 0.5), RangeError);
  });
});

describe('W8-M1: ValueTracker, AlwaysRedraw & Axes { attach: false } Determinism', () => {
  it('supports ValueTracker API, Computed reactivity, strict validation, and Timeline seek invariance', () => {
    const x = valueTracker(1, { name: 'x' });
    assert.ok(x instanceof ValueTracker);
    assert.ok(x instanceof Signal);
    assert.equal(x.getValue(), 1);
    x.setValue(2.5);
    assert.equal(x.getValue(), 2.5);
    x.incrementValue(-1.5);
    assert.equal(x.getValue(), 1);

    const sq = computed(() => x.value * x.value);
    assert.equal(sq.value, 1);

    // Strict finite validation
    assert.throws(() => new ValueTracker(NaN), RangeError);
    assert.throws(() => x.setValue(Infinity), RangeError);
    assert.throws(() => { x.value = -Infinity; }, RangeError);
    assert.throws(() => x.incrementValue(NaN), RangeError);

    const tl = new Timeline({ fps: 60 });
    x.animateTo(tl, 5, { duration: 1, ease: 'linear', sfx: 'whoosh' });
    assert.equal(tl.cursor, 1);
    assert.equal(tl.sfxEvents.length, 1);
    tl.bake();

    tl.evaluateFrame(30);
    assert.ok(Math.abs(x.getValue() - 3) < 1e-9);
    assert.ok(Math.abs(sq.value - 9) < 1e-9);

    tl.evaluateFrame(0);
    assert.equal(x.getValue(), 1);
    tl.evaluateFrame(60);
    assert.equal(x.getValue(), 5);
    tl.evaluateFrame(30);
    assert.ok(Math.abs(x.getValue() - 3) < 1e-9);
  });

  it('maintains bit-identical node IDs & geometry across chaos seeks (0 -> 500 -> 120 -> 500) with zero axes.children leaks', () => {
    const stage = new Stage({ seed: 42 });
    const tl = new Timeline({ fps: 60, duration: 10 });
    tl.registerRoot(stage.root);

    const axes = new Axes({ xRange: [-4, 4, 1], yRange: [-2, 10, 2], width: 800, height: 480 });
    const f = (v) => 0.5 * v * v;
    axes.plot(f, { stroke: PALETTE.accentSlate });
    const initialAxesChildren = axes.children.length;

    const xTracker = valueTracker(-2);
    const nTracker = valueTracker(4);
    xTracker.animateTo(tl, 3, { at: 0, duration: 9, ease: 'linear', advance: false });
    nTracker.animateTo(tl, 16, { at: 0, duration: 9, ease: 'linear', advance: false });

    const dynTangent = alwaysRedraw(() => axes.tangentLine(f, xTracker.value, { attach: false }));
    const dynRiemann = alwaysRedraw(
      () => axes.riemannRects(f, -2, 2, Math.max(1, Math.round(nTracker.value)), { attach: false }),
      { keyFn: () => Math.max(1, Math.round(nTracker.value)) },
    );
    axes.add(dynTangent, dynRiemann);
    stage.add(axes);

    // Verify polar & all other axes helpers respect { attach: false }
    const preChildren = axes.children.length;
    axes.plot(f, { attach: false });
    axes.areaUnderCurve(f, -1, 1, { attach: false });
    axes.plotParametric((t) => ({ x: Math.cos(t), y: Math.sin(t) }), { tRange: [0, 3], attach: false });
    axes.plotImplicit((x, y) => x * x + y * y - 1, { cols: 8, rows: 8, attach: false });
    assert.equal(axes.children.length, preChildren, 'Axes helpers with { attach: false } must not attach children');

    const polar = new PolarPlane({ radius: 200 });
    polar.plotPolar((th) => 2 * Math.cos(th), { attach: false });
    assert.equal(polar.children.length, 0, 'PolarPlane.plotPolar({ attach: false }) must not attach child');

    tl.bake();
    const idCountersBefore = new Map(stage._idCounters);

    const snapshotAt = (frame) => {
      tl.evaluateFrame(frame);
      const tChild = dynTangent.children[0];
      const rChild = dynRiemann.children[0];
      return {
        tangentId: tChild.id,
        tangentBounds: tChild.getLocalBounds(),
        tangentSegs: tChild.segments,
        riemannId: rChild.id,
        riemannChildIds: rChild.children.map((c) => c.id),
        riemannBounds: rChild.getLocalBounds(),
        axesChildCount: axes.children.length,
      };
    };

    snapshotAt(0);
    const first500 = snapshotAt(500);
    snapshotAt(120);
    const second500 = snapshotAt(500);

    // Law 1: Bit-identical IDs, bounds, and segment geometry on repeated chaos seeks
    assert.equal(second500.tangentId, first500.tangentId);
    assert.deepEqual(second500.tangentBounds, first500.tangentBounds);
    assert.deepEqual(second500.tangentSegs, first500.tangentSegs);
    assert.equal(second500.riemannId, first500.riemannId);
    assert.deepEqual(second500.riemannChildIds, first500.riemannChildIds);
    assert.deepEqual(second500.riemannBounds, first500.riemannBounds);

    // Zero axes.children leaks & zero stage.allocateId() counter drift
    assert.equal(second500.axesChildCount, initialAxesChildren + 2);
    assert.deepEqual([...stage._idCounters.entries()], [...idCountersBefore.entries()]);

    // Verify keyFn memoization skips redundant rebuilds when integer bar count unchanged
    tl.evaluateFrame(10);
    const rebuildsAt10 = dynRiemann.rebuildCount;
    tl.evaluateFrame(11); // nTracker barely changed -> same Math.round(nTracker.value)
    assert.equal(dynRiemann.rebuildCount, rebuildsAt10, 'keyFn memoization must skip rebuild on equal key');
  });
});

describe('W8-M1: Frame-Pure Global-Priority Updaters, Save/Restore & TracedPath Safety', () => {
  it('executes updaters globally in ascending (priority, regOrder) order BEFORE AlwaysRedraw', () => {
    const stage = new Stage();
    const tl = new Timeline({ fps: 60, duration: 2 });
    tl.registerRoot(stage.root);

    const log = [];
    const nA = new Node({ id: 'nA' });
    const nB = new Node({ id: 'nB' });
    stage.add(nA, nB);

    // Register nB before nA at priority 0, plus priority -5 on nA and priority 10 on nB
    nB.addUpdater(() => log.push('B:p0:first'), { priority: 0, id: 'b0' });
    nA.addUpdater(() => log.push('A:p0:second'), { priority: 0, id: 'a0' });
    nA.addUpdater(() => log.push('A:p-5'), { priority: -5, id: 'a_early' });
    nB.addUpdater(() => log.push('B:p10'), { priority: 10, id: 'b_late' });

    const tracker = valueTracker(0);
    nA.addUpdater(() => {
      tracker.setValue(42);
      log.push('updater_sets_tracker');
    }, { priority: 5 });

    let observedInRedraw = null;
    const dyn = alwaysRedraw(() => {
      observedInRedraw = tracker.value;
      log.push('always_redraw');
      return new Node({ x: tracker.value });
    }, { eager: false });
    stage.add(dyn);

    tl.bake();
    log.length = 0;
    tl.evaluateFrame(15);

    assert.deepEqual(log, [
      'A:p-5',
      'B:p0:first',
      'A:p0:second',
      'updater_sets_tracker',
      'B:p10',
      'always_redraw',
    ]);
    assert.equal(observedInRedraw, 42, 'AlwaysRedraw must observe updater-mutated tracker on the same frame');

    // suspendUpdaters / resumeUpdaters / removeUpdater / clearUpdaters
    nB.suspendUpdaters();
    log.length = 0;
    tl.evaluateFrame(15);
    assert.equal(log.includes('B:p0:first'), false);
    assert.equal(log.includes('B:p10'), false);

    nB.resumeUpdaters();
    nB.removeUpdater('b_late');
    log.length = 0;
    tl.evaluateFrame(15);
    assert.equal(log.includes('B:p0:first'), true);
    assert.equal(log.includes('B:p10'), false);

    nA.clearUpdaters();
    log.length = 0;
    tl.evaluateFrame(15);
    assert.deepEqual(log, ['B:p0:first', 'always_redraw']);
  });

  it('supports Node.saveState() / restoreState() and throws loudly when unsaved', () => {
    const n = new Node({ id: 'hero', x: 10, y: 20, scaleX: 1, rotation: 0.2 });
    assert.throws(() => n.restoreState(), /no saved state/i);

    n.saveState();
    n.x = 300;
    n.y = -150;
    n.scaleX = 2.5;
    n.rotation = 1.5;
    n.restoreState();

    assert.equal(n.x, 10);
    assert.equal(n.y, 20);
    assert.equal(n.scaleX, 1);
    assert.equal(n.rotation, 0.2);
  });

  it('preserves Signal._value (ValueTracker) and AlwaysRedraw state cleanly across TracedPath.sampleAt()', () => {
    const stage = new Stage();
    const tl = new Timeline({ fps: 60, duration: 3 });
    tl.registerRoot(stage.root);

    const angle = valueTracker(0);
    angle.animateTo(tl, Math.PI, { at: 0, duration: 2, ease: 'linear' });

    const dot = new Node({ id: 'orbit_dot' });
    dot.addUpdater((node) => {
      node.x = Math.cos(angle.value) * 100;
      node.y = Math.sin(angle.value) * 100;
    });

    const dynLabel = alwaysRedraw(() => new TextNode({ text: `θ=${angle.value.toFixed(2)}` }));
    const trace = new TracedPath({
      target: dot,
      timeline: tl,
      startTime: 0,
      sampleFps: 30,
      stroke: PALETTE.accentAmber,
    });

    stage.add(dot, dynLabel, trace);
    tl.bake();

    // Evaluate at t = 1.0s (frame 60 -> angle = PI/2)
    tl.evaluateFrame(60);
    const angleBefore = angle.getValue();
    const textBefore = dynLabel.children[0].text;
    const dotXBefore = dot.x;
    const dotYBefore = dot.y;

    // Sample historical path at t = 0.5s (which runs timeline._evaluateOpsAt across 0..0.5)
    const pts = trace.sampleAt(0.5);
    assert.ok(pts.length >= 10, 'TracedPath should produce sampled trajectory points');
    assert.ok(Math.abs(pts[0].x - 100) < 1e-6 && Math.abs(pts[0].y) < 1e-6);

    // Verify Signal._value, AlwaysRedraw child, and dot were restored cleanly to frame 60!
    assert.ok(Math.abs(angle.getValue() - angleBefore) < 1e-12, 'ValueTracker._value must be restored after TracedPath.sampleAt');
    assert.equal(dynLabel.children[0].text, textBefore, 'AlwaysRedraw child must be restored after TracedPath.sampleAt');
    assert.ok(Math.abs(dot.x - dotXBefore) < 1e-9);
    assert.ok(Math.abs(dot.y - dotYBefore) < 1e-9);
  });
});

describe('W8-M1: layout.js & VectorPath Manim Ergonomics', () => {
  it('positions and transforms nodes accurately with toEdge, toCorner, moveTo, shift, scaleAboutPoint, rotateAboutPoint', () => {
    const box = VectorPath.rect(-50, -25, 100, 50);

    toEdge(box, 'left', { buff: 10 });
    let sb = box.getScreenBounds(null, LAYOUT.width, LAYOUT.height, 0);
    assert.ok(Math.abs(sb.x - (LAYOUT.safeX + 10)) < 1e-6);

    toCorner(box, 'DR', { buff: 12, hasTimelineRuler: true });
    sb = box.getScreenBounds(null, LAYOUT.width, LAYOUT.height, 0);
    assert.ok(Math.abs((sb.x + sb.width) - (LAYOUT.width - LAYOUT.safeX - 12)) < 1e-6);
    assert.ok(Math.abs((sb.y + sb.height) - (LAYOUT.height - LAYOUT.rulerHeight - 12)) < 1e-6);

    moveTo(box, { x: 100, y: -40 });
    assert.ok(Math.abs(box.x - 100) < 1e-9);
    assert.ok(Math.abs(box.y - (-40)) < 1e-9);

    shift(box, 25, -10);
    assert.ok(Math.abs(box.x - 125) < 1e-9);
    assert.ok(Math.abs(box.y - (-50)) < 1e-9);

    // scaleAboutPoint around (100, -50) by factor 2 -> x moves from 125 to 150
    scaleAboutPoint(box, 2, { x: 100, y: -50 });
    assert.ok(Math.abs(box.x - 150) < 1e-9);
    assert.ok(Math.abs(box.y - (-50)) < 1e-9);
    assert.equal(box.scaleX, 2);
    assert.equal(box.scaleY, 2);

    // rotateAboutPoint 90 deg around (100, -50) -> (150, -50) rotates to (100, 0)
    rotateAboutPoint(box, Math.PI * 0.5, { x: 100, y: -50 });
    assert.ok(Math.abs(box.x - 100) < 1e-6);
    assert.ok(Math.abs(box.y - 0) < 1e-6);
    assert.ok(Math.abs(box.rotation - Math.PI * 0.5) < 1e-9);

    assert.throws(() => toEdge(box, 'diagonal'), RangeError);
    assert.throws(() => toCorner(box, 'center'), RangeError);
  });

  it('supports VectorPath getPointAt, getTangentAt, clone, become, applyFunction, and applyMatrix', () => {
    const line = VectorPath.line(0, 0, 100, 0, { stroke: PALETTE.accentAmber, strokeWidth: 3 });
    const mid = line.getPointAt(0.5);
    assert.ok(Math.abs(mid.x - 50) < 1e-9 && Math.abs(mid.y) < 1e-9);

    const tan = line.getTangentAt(0.5);
    assert.ok(Math.abs(tan.x - 1) < 1e-9 && Math.abs(tan.y) < 1e-9);

    // clone produces independent deep copy (and gets distinct ID when attached to stage)
    const copy = line.clone();
    assert.notStrictEqual(copy, line);
    const tmpStage = new Stage();
    tmpStage.add(line.clone(), copy.clone());
    assert.notEqual(tmpStage.root.children[0].id, tmpStage.root.children[1].id);
    copy.applyFunction((x, y) => ({ x, y: y + 0.01 * x * x }), { subdivideSteps: 4 });
    assert.equal(copy.segments.length, 4);
    assert.equal(line.segments.length, 1, 'Original path must remain unmodified after clone.applyFunction');
    const warpedEnd = copy.getPointAt(1);
    assert.ok(Math.abs(warpedEnd.x - 100) < 1e-6 && Math.abs(warpedEnd.y - 100) < 1e-6);

    // applyMatrix 90-deg CCW rotation [[0, -1], [1, 0]]
    const rotPath = VectorPath.line(10, 0, 20, 0);
    rotPath.applyMatrix([[0, -1], [1, 0]]);
    const r0 = rotPath.getPointAt(0);
    const r1 = rotPath.getPointAt(1);
    assert.ok(Math.abs(r0.x) < 1e-9 && Math.abs(r0.y - 10) < 1e-9);
    assert.ok(Math.abs(r1.x) < 1e-9 && Math.abs(r1.y - 20) < 1e-9);

    // become mutates geometry + style cleanly
    const targetCircle = VectorPath.circle(0, 0, 40, { stroke: PALETTE.accentSlate, fill: '#14B8A6' });
    line.become(targetCircle);
    assert.equal(line.segments.length, 4);
    assert.equal(line.stroke, PALETTE.accentSlate);
    assert.equal(line.fill, '#14B8A6');
  });
});

describe('W8-M1: Manim Animation Library (Combinators, Attention FX, Creation, Transforms, Homotopy)', () => {
  it('supports imperative & generator choreography combinators (animationGroup, laggedStart, laggedStartMap, succession)', () => {
    const tl = new Timeline({ fps: 60 });
    const nodes = [new Node({ id: 'c0' }), new Node({ id: 'c1' }), new Node({ id: 'c2' })];

    laggedStartMap(tl, growFromCenter, nodes, { duration: 0.5, lagRatio: 0.4, sfx: false });
    // Starts at 0.0, 0.2, 0.4 -> ends at 0.9
    assert.ok(Math.abs(tl.cursor - 0.9) < 1e-6, `Expected cursor 0.9, got ${tl.cursor}`);

    succession(tl, [
      (t) => t.to(nodes[0], { x: 50 }, { duration: 0.4 }),
      (t) => t.to(nodes[1], { x: 80 }, { duration: 0.3 }),
    ]);
    assert.ok(Math.abs(tl.cursor - 1.6) < 1e-6, `Expected cursor 1.6, got ${tl.cursor}`);

    animationGroup(tl, [
      (t) => t.to(nodes[0], { y: 30 }, { duration: 0.5 }),
      (t) => t.to(nodes[2], { y: -30 }, { duration: 0.2 }),
    ]);
    assert.ok(Math.abs(tl.cursor - 2.1) < 1e-6, `Expected cursor 2.1, got ${tl.cursor}`);

    // Generator choreography mode
    const tl2 = new Timeline({ fps: 60 });
    const gNodes = [new Node({ id: 'g0' }), new Node({ id: 'g1' })];
    const res = runChoreography(tl2, function* (ctx) {
      yield* ctx.laggedStartMap(gNodes, (n) => ctx.to(n, { x: 100 }, { duration: 0.5 }), { lagRatio: 0.5 });
      yield* ctx.succession(
        ctx.to(gNodes[0], { y: 40 }, { duration: 0.25 }),
        ctx.to(gNodes[1], { y: -40 }, { duration: 0.25 }),
      );
      yield* ctx.animationGroup(
        ctx.to(gNodes[0], { opacity: 0.5 }, { duration: 0.4 }),
        ctx.to(gNodes[1], { opacity: 0.5 }, { duration: 0.2 }),
      );
    });
    // laggedStartMap: 0..0.75, succession: 0.75..1.25, animationGroup: 1.25..1.65
    assert.ok(Math.abs(res.endTime - 1.65) < 1e-6, `Expected choreo endTime 1.65, got ${res.endTime}`);
  });

  it('verifies Attention FX primitives respect baseAlpha, allowOverlap, and seek-invariant animations', () => {
    for (const prim of [
      new CircumscribeRing({ width: 120, height: 60, progress: 0.35 }),
      new FlashBurst({ progress: 0.45 }),
      new FocusRing({ progress: 0.5 }),
      new BroadcastRipple({ progress: 0.5 }),
    ]) {
      assert.equal(prim.meta.allowOverlap, true, `${prim.type} must set meta.allowOverlap = true`);
      const spy = createAlphaSpyCtx(0.4);
      prim.draw(spy.ctx);
      assert.ok(spy.alphas.length > 0, `${prim.type} must draw at mid-progress`);
      for (const a of spy.alphas) {
        assert.ok(a <= 0.4 + 1e-6, `${prim.type} must multiply baseAlpha (got ${a} > 0.4)`);
      }
    }

    const stage = new Stage();
    const tl = new Timeline({ fps: 60 });
    tl.registerRoot(stage.root);

    const rect = VectorPath.rect(-40, -20, 80, 40, { stroke: PALETTE.inkPure });
    stage.add(rect);

    indicate(tl, rect, { at: 0, duration: 0.6, scaleFactor: 1.3 });
    const { ring } = circumscribe(tl, rect, { at: 0.6, duration: 0.6 });
    wiggle(tl, rect, { at: 1.2, duration: 0.6 });
    const { ring: fRing } = focusOn(tl, rect, { at: 1.8, duration: 0.5 });
    const { burst } = flash(tl, rect, { at: 2.3, duration: 0.4 });
    const { ripple } = broadcast(tl, rect, { at: 2.7, duration: 0.8 });
    applyWave(tl, rect, { at: 3.5, duration: 0.6 });

    assert.ok(tl.sfxEvents.length >= 7, 'All attention FX should bind deterministic FOLEY_PRESETS');
    tl.bake();

    // Mid-indicate peak scale === 1.3; end returns cleanly to 1.0
    tl.evaluateTime(0.3);
    assert.ok(Math.abs(rect.scaleX - 1.3) < 1e-4);
    tl.evaluateTime(0.6);
    assert.ok(Math.abs(rect.scaleX - 1.0) < 1e-6);

    // Mid-circumscribe ring visible; after end hidden
    tl.evaluateTime(0.9);
    assert.equal(ring.visible, true);
    assert.equal(ring.opacity, 1);
    tl.evaluateTime(1.25);
    assert.equal(ring.visible, false);
    assert.equal(fRing.visible, false);
    assert.equal(burst.visible, false);
    assert.equal(ripple.visible, false);

    // Chaos seek back to mid-indicate produces identical scale
    tl.evaluateTime(3.8);
    tl.evaluateTime(0.3);
    assert.ok(Math.abs(rect.scaleX - 1.3) < 1e-4);
  });

  it('verifies Creation/Destruction animations including Vietnamese NFC addTextLetterByLetter', () => {
    const tl = new Timeline({ fps: 60 });
    const p1 = VectorPath.rect(-30, -30, 60, 60, { fill: PALETTE.accentSlate, fillOpacity: 0.5 });
    const p2 = VectorPath.circle(0, 0, 30);
    const arr = new VectorArrow({ from: { x: 0, y: 0 }, to: { x: 100, y: 0 } });
    const label = new TextNode({ text: 'Đạo hàm' });
    const grp = new Group();
    grp.add(new Node({ id: 's0' }), new Node({ id: 's1' }), new Node({ id: 's2' }));
    const spinNode = new Node({ id: 'spin' });
    const spiralNodes = [new Node({ id: 'sp0', x: -40 }), new Node({ id: 'sp1', x: 40 })];
    const edgeNode = VectorPath.rect(-20, -20, 40, 40);

    drawBorderThenFill(tl, p1, { at: 0, duration: 1.0 });
    create(tl, p2, { at: 0, duration: 0.5 });
    uncreate(tl, p2, { at: 0.6, duration: 0.4 });
    growArrow(tl, arr, { at: 0, duration: 0.5 });
    growFromEdge(tl, edgeNode, 'bottom', { at: 0, duration: 0.5 });
    spinInFromNothing(tl, spinNode, { at: 0, duration: 0.5 });
    spiralIn(tl, spiralNodes, { at: 0, duration: 0.6 });
    addTextLetterByLetter(tl, label, { at: 0, duration: 0.7 });
    showIncreasingSubsets(tl, grp, { at: 0, duration: 0.9 });
    shrinkToCenter(tl, spinNode, { at: 0.6, duration: 0.4 });

    tl.bake();

    // drawBorderThenFill: at 0.3s fill is still 0 while border draws; at 0.8s border is 1 and fill fades in
    tl.evaluateTime(0.3);
    assert.ok(p1.drawProgress > 0.4 && p1.drawProgress < 0.7);
    assert.equal(p1.fillOpacity, 0);
    tl.evaluateTime(0.8);
    assert.equal(p1.drawProgress, 1);
    assert.ok(p1.fillOpacity > 0.2);

    // Vietnamese NFC letter-by-letter never breaks diacritics
    tl.evaluateTime(0.35);
    assert.equal(label.text, label.text.normalize('NFC'));
    assert.ok(label.text.length > 0 && label.text.length < 'Đạo hàm'.length);
    tl.evaluateTime(0.75);
    assert.equal(label.text, 'Đạo hàm');

    // showIncreasingSubsets
    tl.evaluateTime(0.4);
    assert.equal(grp.children[0].opacity, 1);
    assert.equal(grp.children[2].opacity, 0);
    tl.evaluateTime(0.95);
    assert.equal(grp.children[2].opacity, 1);

    // shrinkToCenter
    tl.evaluateTime(1.0);
    assert.equal(spinNode.scaleX, 0);
    assert.equal(spinNode.opacity, 0);
  });

  it('verifies Transforms (replacementTransform, transformFromCopy, fadeTransform, transformMatchingShapes, swap, cyclicReplace, restore) & Homotopy seek invariance', () => {
    const stage = new Stage();
    const tl = new Timeline({ fps: 60 });
    tl.registerRoot(stage.root);

    // 1. transformMatchingShapes on multi-subpath VectorPaths
    const srcMulti = VectorPath.fromSvgPath('M -100 -40 L -20 -40 L -20 40 L -100 40 Z M 20 -20 L 80 -20 L 50 40 Z');
    const dstMulti = VectorPath.fromSvgPath('M 100 -40 L 180 -40 L 180 40 L 100 40 Z M -80 -20 L -20 -20 L -50 40 Z');
    stage.add(srcMulti, dstMulti);
    const matchInfo = transformMatchingShapes(tl, srcMulti, dstMulti, { at: 0, duration: 1.0 });
    assert.equal(matchInfo.matchedPairs.length, 2, 'Both matching subpaths (rect & triangle) should pair');

    // 2. swap & cyclicReplace
    const a = new Node({ id: 'a', x: -100, y: 0 });
    const b = new Node({ id: 'b', x: 100, y: 0 });
    swap(tl, a, b, { at: 0, duration: 1.0 });

    const c0 = new Node({ id: 'cy0', x: 0, y: -50 });
    const c1 = new Node({ id: 'cy1', x: 50, y: 50 });
    const c2 = new Node({ id: 'cy2', x: -50, y: 50 });
    cyclicReplace(tl, [c0, c1, c2], { at: 0, duration: 1.0 });

    // 3. saveState -> mutate -> restore()
    const rNode = new Node({ id: 'restorable', x: 20, y: 30, scaleX: 1, opacity: 1 });
    rNode.saveState();
    tl.to(rNode, { x: 200, y: -90, scaleX: 2 }, { at: 0, duration: 0.5, advance: false });
    restore(tl, rNode, { at: 0.5, duration: 0.5, advance: false });

    // 4. replacementTransform, transformFromCopy, fadeTransform
    const pSrc = VectorPath.rect(-20, -20, 40, 40);
    const pDst = VectorPath.circle(0, 0, 30);
    stage.add(pSrc, pDst);
    replacementTransform(tl, pSrc, pDst, { at: 0, duration: 0.8 });

    const copySrc = VectorPath.rect(-15, -15, 30, 30, { x: -200 });
    const copyDst = VectorPath.circle(0, 0, 20, { x: 200 });
    stage.add(copySrc, copyDst);
    const { copy } = transformFromCopy(tl, copySrc, copyDst, { at: 0, duration: 0.8 });

    const fSrc = new Node({ id: 'fsrc', x: -50, opacity: 1 });
    const fDst = new Node({ id: 'fdst', x: 50, opacity: 1 });
    fadeTransform(tl, fSrc, fDst, { at: 0, duration: 0.8 });

    // 5. homotopy & complexHomotopy
    const hLine = VectorPath.line(0, 0, 100, 0);
    homotopy(tl, hLine, (x, y, t) => ({ x, y: y + 40 * t * Math.sin((x / 100) * Math.PI) }), {
      at: 0,
      duration: 1.0,
      subdivideSteps: 6,
    });
    const cLine = VectorPath.line(50, 0, 100, 0);
    complexHomotopy(tl, cLine, ({ re, im }, t) => {
      const ang = t * Math.PI * 0.5;
      return {
        re: re * Math.cos(ang) - im * Math.sin(ang),
        im: re * Math.sin(ang) + im * Math.cos(ang),
      };
    }, { at: 0, duration: 1.0, unitScale: 50 });

    stage.add(a, b, c0, c1, c2, rNode, fSrc, fDst, hLine, cLine);
    tl.bake();

    // Evaluate at t = 1.0s (end)
    tl.evaluateTime(1.0);
    assert.ok(Math.abs(a.x - 100) < 1e-6 && Math.abs(b.x - (-100)) < 1e-6, 'swap must exchange positions');
    assert.ok(Math.abs(c0.x - 50) < 1e-6 && Math.abs(c0.y - 50) < 1e-6, 'cyclicReplace shifts c0 -> c1');
    assert.ok(Math.abs(c2.x - 0) < 1e-6 && Math.abs(c2.y - (-50)) < 1e-6, 'cyclicReplace shifts c2 -> c0');
    assert.ok(Math.abs(rNode.x - 20) < 1e-6 && Math.abs(rNode.y - 30) < 1e-6 && Math.abs(rNode.scaleX - 1) < 1e-6);
    assert.equal(copySrc.opacity, 1, 'transformFromCopy must preserve original source');
    assert.equal(copy.visible, false);
    assert.equal(copyDst.opacity, 1);

    // Homotopy & complexHomotopy chaos-seek determinism
    tl.evaluateTime(0.5);
    const hMid1 = hLine.getPointAt(0.5);
    const cMid1 = cLine.getPointAt(1);
    tl.evaluateTime(0.0);
    tl.evaluateTime(1.0);
    tl.evaluateTime(0.5);
    const hMid2 = hLine.getPointAt(0.5);
    const cMid2 = cLine.getPointAt(1);
    assert.deepEqual(hMid2, hMid1);
    assert.deepEqual(cMid2, cMid1);
    assert.ok(Math.abs(hMid1.y - 20) < 1e-4, `Expected homotopy midpoint y=20, got ${hMid1.y}`);
  });

  it('handles adversarial edge cases: fadeOut:false rings, Group coord spaces, TracedPath child protection, recursive/morph restore, chained swap, pathArc, and constructor partColors', () => {
    // 1. circumscribe & circumscribePart with fadeOut: false remain visible at p = 1
    {
      const stage = new Stage();
      const tl = new Timeline({ fps: 60 });
      tl.registerRoot(stage.root);
      const r = VectorPath.rect(-40, -20, 80, 40);
      const m = new MathExpr({ latex: 'a^2 + 2x = 0', partColors: { 'a^2': PALETTE.accentAmber } });
      assert.ok(m.getPart('a^2'), 'MathExpr constructor partColors must auto-isolate unregistered keys');
      stage.add(r, m);
      const { ring: r1 } = circumscribe(tl, r, { at: 0, duration: 1, fadeOut: false });
      const { ring: r2 } = circumscribePart(tl, m, '2x', { at: 0, duration: 1, fadeOut: false });
      tl.bake();
      tl.evaluateTime(1.0);
      assert.equal(r1.visible, true);
      assert.equal(r1.opacity, 1);
      assert.equal(r2.visible, true);
      assert.equal(r2.opacity, 1);
    }

    // 2. TracedPath.sampleAt() never disposes live snapshotted AlwaysRedraw child & restores rebuildCount
    {
      const stage = new Stage();
      const tl = new Timeline({ fps: 60, duration: 2 });
      tl.registerRoot(stage.root);
      const v = valueTracker(0);
      v.animateTo(tl, 10, { at: 0, duration: 2, ease: 'linear' });
      const dot = new Node({ id: 'dot_prot' });
      dot.addUpdater((n) => { n.x = v.value * 10; });

      const dyn = alwaysRedraw(() => {
        const n = new Node({ x: v.value });
        n._disposed = false;
        n.dispose = () => { n._disposed = true; };
        return n;
      });
      // Also verify nested AlwaysRedraw stamps deterministic IDs without unattached leftovers
      const outerDyn = alwaysRedraw(() => alwaysRedraw(() => new Node({ x: v.value })));
      const trace = new TracedPath({ target: dot, timeline: tl, startTime: 0, sampleFps: 10 });
      stage.add(dot, dyn, outerDyn, trace);
      tl.bake();
      tl.evaluateFrame(60);
      assert.equal(outerDyn.children[0].children[0].id.includes('unattached'), false);
      const childBefore = dyn.children[0];
      const rebuildsBefore = dyn.rebuildCount;
      trace.sampleAt(0.5);
      assert.strictEqual(dyn.children[0], childBefore);
      assert.equal(childBefore._disposed, false, 'Live snapshotted AlwaysRedraw child must NOT be disposed during TracedPath.sampleAt');
      assert.equal(dyn.rebuildCount, rebuildsBefore, 'TracedPath.sampleAt must restore AlwaysRedraw rebuildCount');
    }

    // 3. restore() on Group restores children recursively + smoothly morphs subdivided VectorPath
    {
      const stage = new Stage();
      const tl = new Timeline({ fps: 60 });
      tl.registerRoot(stage.root);
      const grp = new Group({ id: 'rest_grp' });
      const ch = new Node({ id: 'rest_ch', x: 10, y: 20 });
      const vp = VectorPath.line(0, 0, 100, 0);
      grp.add(ch, vp);
      stage.add(grp);
      grp.saveState();
      tl.to(ch, { x: 200 }, { at: 0, duration: 0.5, advance: false });
      homotopy(tl, vp, (x, y, t) => ({ x, y: y + 40 * t }), { at: 0, duration: 0.5, subdivideSteps: 4, advance: false });
      restore(tl, grp, { at: 0.5, duration: 0.5 });
      tl.bake();
      tl.evaluateTime(0.75);
      const midPt = vp.getPointAt(0.5);
      assert.ok(midPt.y > 10 && midPt.y < 30, `restore() should smoothly morph subdivided VectorPath (got mid y=${midPt.y})`);
      tl.evaluateTime(1.0);
      assert.ok(Math.abs(ch.x - 10) < 1e-6, 'restore(Group) must restore saved descendant children');
      assert.equal(vp.segments.length, 1);
    }

    // 4. Overlay & copy coordinate space inside translated Group
    {
      const tl = new Timeline({ fps: 60 });
      const grp = new Group({ id: 'coord_grp', x: 200, y: 100 });
      const rect = VectorPath.rect(-20, -20, 40, 40, { x: 50, y: 30 });
      grp.add(rect);
      const { ring } = circumscribe(tl, rect, { at: 0, duration: 1 });
      tl.registerRoot(grp);
      tl.bake();
      tl.evaluateTime(0.5);
      const rWb = rect.getWorldBounds();
      const ringWb = ring.getWorldBounds();
      assert.ok(Math.abs((rWb.x + rWb.width * 0.5) - (ringWb.x + ringWb.width * 0.5)) < 1e-6);
      assert.ok(Math.abs((rWb.y + rWb.height * 0.5) - (ringWb.y + ringWb.height * 0.5)) < 1e-6);

      const stage = new Stage();
      const tl2 = new Timeline({ fps: 60 });
      const grp2 = new Group({ id: 'copy_grp', x: 300, y: -150 });
      const src = VectorPath.rect(-10, -10, 20, 20, { x: 0, y: 0 });
      const dst = VectorPath.circle(0, 0, 15, { x: 100, y: 0 });
      grp2.add(src, dst);
      stage.add(grp2);
      tl2.registerRoot(stage.root);
      const { copy } = transformFromCopy(tl2, src, dst, { at: 0, duration: 1 });
      tl2.bake();
      tl2.evaluateTime(0.5);
      const cp = copy.getWorldPosition();
      assert.ok(Math.abs(cp.x - 350) < 1e-4 && Math.abs(cp.y - (-150)) < 1e-4);
    }

    // 5. swap composes after earlier tween & transformMatchingShapes pathArc arcs across node.x
    {
      const tl = new Timeline({ fps: 60 });
      const a = new Node({ id: 'sw_a', x: 0, y: 0 });
      const b = new Node({ id: 'sw_b', x: 200, y: 0 });
      tl.to(a, { x: 100 }, { at: 0, duration: 0.5 });
      swap(tl, a, b, { at: 0.5, duration: 0.5 });
      const s = VectorPath.circle(0, 0, 30, { x: -200, y: 0 });
      const d = VectorPath.circle(0, 0, 30, { x: 200, y: 0 });
      transformMatchingShapes(tl, s, d, { at: 0, duration: 1, pathArc: Math.PI * 0.5 });
      tl.bake();
      tl.evaluateTime(0.5);
      const sWb = s.getWorldBounds();
      assert.ok(Math.abs(sWb.y + sWb.height * 0.5) > 50, 'transformMatchingShapes pathArc must arc across node.x displacement');
      tl.evaluateTime(1.0);
      assert.ok(Math.abs(a.x - 200) < 1e-6 && Math.abs(b.x - 100) < 1e-6, 'swap must exchange post-tween positions');
    }
  });
});

describe('W8-M1: VisualAuditor Chromatic Accounting & Real Headless Chrome CDP Verification', () => {
  it('VisualAuditor catches >2 chromatic accents inside MathExpr.partColors and partStyles', () => {
    const stage = new Stage();
    const tl = new Timeline({ fps: 60, duration: 1 });
    tl.registerRoot(stage.root);

    const expr = new MathExpr({
      id: 'colorful_eq',
      latex: 'a + b + c = 0',
      substringsToIsolate: ['a', 'b', 'c'],
      partColors: {
        a: PALETTE.accentAmber,
        b: PALETTE.accentSlate,
      },
      partStyles: {
        c: { color: PALETTE.accentCoral },
      },
      x: 0,
      y: 0,
    });
    stage.add(expr);
    tl.bake();

    const report = auditSceneGeometry(stage, tl, [0]);
    const accentViolations = report.violations.filter((v) => v.rule === 'accent-budget');
    assert.ok(
      accentViolations.length >= 1,
      `Expected accent-budget violation for 3 chromatic partColors/partStyles, got: ${JSON.stringify(report.violations)}`,
    );

    // Dropping back to 2 chromatic accents clears accent-budget cleanly
    expr.setPartStyle('c', null);
    assert.equal(Object.hasOwn(expr.partStyles, 'c'), false);
    expr.captureInitialState();
    tl.bake();
    const cleanReport = auditSceneGeometry(stage, tl, [0]);
    const cleanAccentViolations = cleanReport.violations.filter((v) => v.rule === 'accent-budget');
    assert.equal(cleanAccentViolations.length, 0, '2 chromatic accents inside MathExpr must pass accent-budget');
  });

  it('Real Headless Chrome CDP: 0 DOM leaks across 120 AlwaysRedraw->MathExpr frames, MathExpr v2 & TransformMatchingMath v2', async () => {
    const studio = await startStudioServer(WAVE1_SCENE, { port: 0, watch: false });
    try {
      await withCdpBrowser(async (cdp) => {
        await cdp.navigate(studio.url);

        const result = await cdp.evaluate(async () => {
          const mod = await import('/src/index.js');
          const {
            Stage,
            Timeline,
            PALETTE,
            valueTracker,
            alwaysRedraw,
            MathExpr,
            TransformMatchingMath,
            indicatePart,
            circumscribePart,
          } = mod;

          // Create an isolated test math layer with a foreign sibling element
          const testLayer = document.createElement('div');
          testLayer.id = 'fm-w8m1-test-math-layer';
          testLayer.style.position = 'fixed';
          testLayer.style.left = '0';
          testLayer.style.top = '0';
          testLayer.style.width = '1920px';
          testLayer.style.height = '1080px';
          testLayer.style.pointerEvents = 'none';
          const foreign = document.createElement('div');
          foreign.id = 'foreign-unmanaged-el';
          foreign.textContent = 'foreign';
          testLayer.appendChild(foreign);
          document.body.appendChild(testLayer);

          const canvas = document.createElement('canvas');
          canvas.width = 1920;
          canvas.height = 1080;
          const ctx = canvas.getContext('2d');

          // (a) 120 frames of AlwaysRedraw returning MathExpr -> 0 DOM leaks!
          const stage = new Stage({ mathLayer: testLayer, grainOpacity: 0 });
          const tl = new Timeline({ fps: 60, duration: 2.5 });
          tl.registerRoot(stage.root);

          const kTracker = valueTracker(1);
          kTracker.animateTo(tl, 120, { at: 0, duration: 2.0, ease: 'linear' });
          const dynMath = alwaysRedraw(() => new MathExpr({
            latex: `f(${Math.round(kTracker.value)}) = x^2`,
            fontSize: 40,
            color: PALETTE.inkPure,
          }));
          stage.add(dynMath);
          tl.bake();

          const childCounts = [];
          for (let f = 0; f < 120; f++) {
            tl.evaluateFrame(f);
            stage.renderFrame(ctx, f / 60, { frame: f });
            childCounts.push(testLayer.children.length);
          }
          const foreignStillPresent = testLayer.contains(foreign);
          const maxLayerChildren = Math.max(...childCounts);
          const minLayerChildren = Math.min(...childCounts);

          // (c1) MathExpr v2: substringsToIsolate, Vietnamese NFC \text{}, setColorByTex, setPartStyle, revealMode: 'write'
          const eqLayer = document.createElement('div');
          eqLayer.style.position = 'fixed';
          eqLayer.style.left = '0';
          eqLayer.style.top = '0';
          eqLayer.style.width = '1920px';
          eqLayer.style.height = '1080px';
          document.body.appendChild(eqLayer);

          const stage2 = new Stage({ mathLayer: eqLayer, grainOpacity: 0 });
          const tl2 = new Timeline({ fps: 60, duration: 2.0 });
          tl2.registerRoot(stage2.root);

          const nfdText = 'Đa\u0323o ha\u0300m'; // decomposed NFD Vietnamese
          const exprV2 = new MathExpr({
            id: 'vn_math_v2',
            latex: `\\text{${nfdText}}: \\frac{dy}{dx} = 2x`,
            substringsToIsolate: [`\\text{${nfdText}}`, '2x'],
            revealMode: 'write',
            revealProgress: 0.45,
            fontSize: 44,
          });
          exprV2.setColorByTex('2x', PALETTE.accentAmber);
          exprV2.setPartStyle(`\\text{${nfdText}}`, { color: PALETTE.accentSlate, fontWeight: 700 });
          stage2.add(exprV2);

          indicatePart(tl2, exprV2, '2x', { at: 0.2, duration: 0.6 });
          const { ring: partRing } = circumscribePart(tl2, exprV2, '2x', { at: 0.9, duration: 0.6, stage: stage2 });
          tl2.bake();

          // Render at frame 0 (write reveal mid-sweep)
          tl2.evaluateFrame(0);
          stage2.renderFrame(ctx, 0, { frame: 0 });
          const vnPart = exprV2.getPart('\\text{Đạo hàm}');
          const twoXPart = exprV2.getPart('2x');
          const writeLeaves = exprV2.getWriteLeafCount();
          const leafOpacities = exprV2._writeLeafEls.map((el) => parseFloat(el.style.opacity || '1'));
          const hasPartialWrite = leafOpacities.some((o) => o < 0.1) && leafOpacities.some((o) => o > 0.9);
          const twoXColorApplied = Boolean(twoXPart?.element?.style?.color);
          const vnColorApplied = Boolean(vnPart?.element?.style?.color);
          const vnTextIsNfc = exprV2.latex === exprV2.latex.normalize('NFC');

          // Render at mid-indicatePart (t = 0.5s) and mid-circumscribePart (t = 1.2s)
          tl2.evaluateTime(0.5);
          stage2.renderFrame(ctx, 0.5);
          const indicatedTransform = twoXPart?.element?.style?.transform || '';
          tl2.evaluateTime(1.2);
          stage2.renderFrame(ctx, 1.2);
          const circumscribeVisible = partRing.visible;
          const circumscribeW = partRing.width;

          // (c2) TransformMatchingMath v2: Frame-1 fraction & radical structural matching (H8 + L5)
          const tm = new TransformMatchingMath({
            id: 'tm_struct_v2',
            source: '\\sqrt{\\frac{a}{b}}',
            target: '\\sqrt{\\frac{a + 1}{b}}',
            progress: 0.5,
            fontSize: 48,
          });
          stage2.add(tm);
          // Frame 1 render ONLY — must yield non-null srcBox/dstBox and spatial CSS transforms!
          stage2.renderFrame(ctx, 1.2);
          const structMatches = tm.getStructuralMatches();
          const matchedKinds = structMatches.map((m) => m.kind);
          const frame1StructBoxesValid = structMatches.length >= 2 && structMatches.every(
            (m) => m.srcBox && m.dstBox && m.srcBox.width > 0 && m.srcBox.height > 0 && m.dstBox.width > 0 && m.dstBox.height > 0,
          );
          const frame1FracEl = tm._sourceExpr._domElement?.querySelector('.frac-line');
          const frame1FracTransform = frame1FracEl?.style?.transform || '';

          // L5: seeking to progress = 0 and progress = 1 must clear _lastStructuralMatches
          tm.progress = 0;
          stage2.renderFrame(ctx, 1.2);
          const structCountAtZero = tm.getStructuralMatches().length;
          tm.progress = 1;
          stage2.renderFrame(ctx, 1.2);
          const structCountAtOne = tm.getStructuralMatches().length;

          // M9: direct post-construction mutation of partColors triggers re-preparation & DOM color
          const lateMutExpr = new MathExpr({
            id: 'late_mut_m9',
            latex: 'u + v',
            fontSize: 40,
          });
          stage2.add(lateMutExpr);
          stage2.renderFrame(ctx, 1.2);
          lateMutExpr.partColors['v'] = PALETTE.accentAmber;
          stage2.renderFrame(ctx, 1.2);
          const lateMutPartColor = lateMutExpr.getPart('v')?.element?.style?.color || '';

          // (d) Nested clipShape Group + AlwaysRedraw -> MathExpr: 0 DOM & _fmClipWrappers leaks across 30 frames!
          const clipLayer = document.createElement('div');
          clipLayer.style.position = 'fixed';
          clipLayer.style.left = '0';
          clipLayer.style.top = '0';
          clipLayer.style.width = '1920px';
          clipLayer.style.height = '1080px';
          const clipForeign = document.createElement('div');
          clipForeign.id = 'clip-foreign';
          clipLayer.appendChild(clipForeign);
          document.body.appendChild(clipLayer);

          const clipStage = new Stage({ mathLayer: clipLayer, grainOpacity: 0 });
          const clipTl = new Timeline({ fps: 60, duration: 1.0 });
          clipTl.registerRoot(clipStage.root);
          const clipK = valueTracker(1);
          clipK.animateTo(clipTl, 30, { at: 0, duration: 0.5, ease: 'linear' });
          const outerClip = new mod.Group({
            clipShape: { type: 'circle', cx: 0, cy: 0, r: 300 },
          });
          const innerClip = new mod.Group({
            clipShape: { type: 'circle', cx: 0, cy: 0, r: 240 },
          });
          const clippedDynMath = alwaysRedraw(() => new MathExpr({
            latex: `g(${Math.round(clipK.value)}) = x^2`,
            partColors: { 'x^2': PALETTE.accentAmber },
            fontSize: 36,
          }));
          innerClip.add(clippedDynMath);
          outerClip.add(innerClip);
          clipStage.add(outerClip);
          clipTl.bake();

          const clipCounts = [];
          for (let f = 0; f < 30; f++) {
            clipTl.evaluateFrame(f);
            clipStage.renderFrame(ctx, f / 60, { frame: f });
            clipCounts.push(clipLayer.children.length);
          }
          const clipForeignPresent = clipLayer.contains(clipForeign);
          const maxClipChildren = Math.max(...clipCounts);
          const minClipChildren = Math.min(...clipCounts);
          const autoColoredPart = clippedDynMath.children[0]?.getPart('x^2');
          const ctorPartColorApplied = Boolean(autoColoredPart?.element?.style?.color);

          // (e) Real Chrome CDP: TransformMatchingMath partStyles { scale, opacity, offsetX, offsetY } + pathArc + offsets
          //     must smoothly hand off p = 0 -> 0.001 -> 0.5 -> 0.999 -> 1 with zero getLocalBounds() live-DOM mutation
          const styledLayer = document.createElement('div');
          styledLayer.style.cssText = 'position:fixed;left:0;top:0;width:1920px;height:1080px;';
          document.body.appendChild(styledLayer);
          const styledStage = new Stage({ mathLayer: styledLayer, grainOpacity: 0 });
          const styledTm = new TransformMatchingMath({
            id: 'tm_partstyles_chrome',
            source: new MathExpr({
              latex: 'x + y',
              substringsToIsolate: ['x', 'y'],
              partStyles: {
                x: { color: PALETTE.accentAmber, scale: 1.5, opacity: 0.6, offsetX: 14, offsetY: -8 },
                y: { color: PALETTE.accentSlate, scale: 1.25, opacity: 0.8, offsetX: 6, offsetY: 4 },
              },
              fontSize: 48,
            }),
            target: new MathExpr({
              latex: 'x + z',
              substringsToIsolate: ['x', 'z'],
              partStyles: {
                x: { color: '#14B8A6', scale: 1.1, opacity: 1.0, offsetX: -10, offsetY: 6 },
                z: { color: '#F87171', scale: 1.35, opacity: 0.9, offsetX: -8, offsetY: 5 },
              },
              fontSize: 48,
            }),
            sourceOffset: { x: -40, y: 12 },
            targetOffset: { x: 40, y: -12 },
            pathArc: 0.6,
            fontSize: 48,
            progress: 0,
          });
          styledStage.add(styledTm);
          const readStyledSnap = (p) => {
            styledTm.progress = p;
            styledStage.renderFrame(ctx, p, { frame: Math.round(p * 60) });
            const srcX = styledTm._sourceExpr._partElements.get('iso_0');
            const srcY = styledTm._sourceExpr._partElements.get('iso_1');
            const dstX = styledTm._targetExpr._partElements.get('iso_0');
            const dstZ = styledTm._targetExpr._partElements.get('iso_1');
            const snapEl = (el) => {
              const b = el.getBoundingClientRect();
              const cs = getComputedStyle(el);
              return {
                cx: +(b.left + b.width * 0.5).toFixed(2),
                cy: +(b.top + b.height * 0.5).toFixed(2),
                w: +b.width.toFixed(2),
                op: +parseFloat(cs.opacity).toFixed(3),
                tr: el.style.transform,
              };
            };
            const before = { srcX: snapEl(srcX), srcY: snapEl(srcY), dstX: snapEl(dstX), dstZ: snapEl(dstZ) };
            styledTm.getLocalBounds();
            const after = { srcX: snapEl(srcX), srcY: snapEl(srcY), dstX: snapEl(dstX), dstZ: snapEl(dstZ) };
            return {
              ...before,
              lbMutated: JSON.stringify(before) !== JSON.stringify(after),
            };
          };
          const styledP0 = readStyledSnap(0);
          const styledP001 = readStyledSnap(0.001);
          const styledP05 = readStyledSnap(0.5);
          const styledP999 = readStyledSnap(0.999);
          const styledP1 = readStyledSnap(1);
          const styledP05Again = readStyledSnap(0.5);

          // Cleanup test DOM
          testLayer.remove();
          eqLayer.remove();
          clipLayer.remove();
          styledLayer.remove();

          return {
            foreignStillPresent,
            maxLayerChildren,
            minLayerChildren,
            writeLeaves,
            hasPartialWrite,
            twoXColorApplied,
            vnColorApplied,
            vnTextIsNfc,
            indicatedTransform,
            circumscribeVisible,
            circumscribeW,
            matchedKinds,
            frame1StructBoxesValid,
            frame1FracTransform,
            structCountAtZero,
            structCountAtOne,
            lateMutPartColor,
            clipForeignPresent,
            maxClipChildren,
            minClipChildren,
            ctorPartColorApplied,
            styledP0,
            styledP001,
            styledP05,
            styledP999,
            styledP1,
            styledP05Again,
          };
        });

        // (a) Constant child count (1 foreign + 1 active MathExpr = 2) across all 120 frames!
        assert.equal(result.foreignStillPresent, true, 'Foreign DOM element must never be pruned');
        assert.equal(result.maxLayerChildren, 2, `Expected constant 2 DOM children across 120 frames, got max ${result.maxLayerChildren}`);
        assert.equal(result.minLayerChildren, 2, `Expected constant 2 DOM children across 120 frames, got min ${result.minLayerChildren}`);

        // (c1) MathExpr v2 & indicatePart / circumscribePart
        assert.equal(result.vnTextIsNfc, true, 'Vietnamese LaTeX must be NFC normalized');
        assert.equal(result.vnColorApplied, true, 'Vietnamese \\text{Đạo hàm} isolated part must receive color');
        assert.equal(result.twoXColorApplied, true, 'setColorByTex("2x") must apply DOM color');
        assert.ok(result.writeLeaves >= 4, `Expected >= 4 write leaves, got ${result.writeLeaves}`);
        assert.equal(result.hasPartialWrite, true, 'revealMode: "write" must progressively reveal leaves');
        assert.ok(result.indicatedTransform.includes('scale('), `indicatePart must scale DOM element, got "${result.indicatedTransform}"`);
        assert.equal(result.circumscribeVisible, true, 'circumscribePart ring must be visible at mid-window');
        assert.ok(result.circumscribeW >= 12, `circumscribePart ring must measure part width, got ${result.circumscribeW}`);

        // (c2) TransformMatchingMath v2 Frame-1 structural matching (.frac-line & .sqrt-sign) (H8 + L5) & M9
        assert.ok(result.matchedKinds.includes('frac-line'), `Expected frac-line match, got ${JSON.stringify(result.matchedKinds)}`);
        assert.ok(result.matchedKinds.includes('sqrt-sign'), `Expected sqrt-sign match, got ${JSON.stringify(result.matchedKinds)}`);
        assert.equal(result.frame1StructBoxesValid, true, 'H8: Frame-1 TransformMatchingMath structural matches must have non-null positive srcBox & dstBox');
        assert.ok(
          result.frame1FracTransform.includes('translate(') && result.frame1FracTransform.includes('scale('),
          `H8: Frame-1 .frac-line must receive spatial CSS transform, got "${result.frame1FracTransform}"`,
        );
        assert.equal(result.structCountAtZero, 0, 'L5: structural matches must clear at progress = 0');
        assert.equal(result.structCountAtOne, 0, 'L5: structural matches must clear at progress = 1');
        assert.ok(Boolean(result.lateMutPartColor), `M9: direct post-construction partColors mutation must apply DOM color, got "${result.lateMutPartColor}"`);

        // (d) Nested clipShape + AlwaysRedraw -> MathExpr 0 DOM/wrapper leaks & constructor partColors DOM color
        assert.equal(result.clipForeignPresent, true, 'Foreign DOM sibling in clipped layer must stay untouched');
        assert.equal(result.maxClipChildren, 2, `Expected constant 2 children (foreign + wrapped MathExpr) across 30 clipped frames, got max ${result.maxClipChildren}`);
        assert.equal(result.minClipChildren, 2, `Expected constant 2 children across 30 clipped frames, got min ${result.minClipChildren}`);
        assert.equal(result.ctorPartColorApplied, true, 'MathExpr constructor partColors without substringsToIsolate must apply DOM color');

        // (e) Real Chrome CDP: TransformMatchingMath partStyles continuity & zero getLocalBounds() live-DOM mutation
        for (const [label, snap] of [
          ['p=0', result.styledP0],
          ['p=0.001', result.styledP001],
          ['p=0.5', result.styledP05],
          ['p=0.999', result.styledP999],
          ['p=1', result.styledP1],
        ]) {
          assert.equal(snap.lbMutated, false, `getLocalBounds() must not mutate live DOM at ${label}`);
        }
        assert.ok(Math.abs(result.styledP0.srcX.cx - result.styledP001.srcX.cx) < 0.5, 'Smooth p=0 -> 0.001 cx handoff');
        assert.ok(Math.abs(result.styledP0.srcX.cy - result.styledP001.srcX.cy) < 0.5, 'Smooth p=0 -> 0.001 cy handoff');
        assert.ok(Math.abs(result.styledP0.srcX.w - result.styledP001.srcX.w) < 0.5, 'Smooth p=0 -> 0.001 width handoff');
        assert.ok(Math.abs(result.styledP999.dstX.cx - result.styledP1.dstX.cx) < 0.5, 'Smooth p=0.999 -> 1 cx handoff');
        assert.ok(Math.abs(result.styledP999.dstX.cy - result.styledP1.dstX.cy) < 0.5, 'Smooth p=0.999 -> 1 cy handoff');
        assert.ok(Math.abs(result.styledP999.dstX.w - result.styledP1.dstX.w) < 0.5, 'Smooth p=0.999 -> 1 width handoff');
        assert.equal(result.styledP05.dstX.op, 0.8, 'Midpoint matched opacity lerp(0.6, 1.0, 0.5) = 0.8');
        assert.equal(result.styledP05.srcY.op, 0.4, 'Midpoint exit opacity 0.8 * 0.5 = 0.4');
        assert.equal(result.styledP05.dstZ.op, 0.45, 'Midpoint enter opacity 0.9 * 0.5 = 0.45');
        assert.deepEqual(result.styledP05Again, result.styledP05, 'Backward seek to p=0.5 must be bit-identical');
      });
    } finally {
      await studio.close();
    }
  });

  it('Real Headless Chrome CDP: VisualAuditor runVisualAudit preloads KaTeX fonts through AlwaysRedraw (walkSetupNodes)', async () => {
    const inlineScene = {
      id: 'w8m1-always-redraw-katex-audit',
      width: 1920,
      height: 1080,
      fps: 60,
      durationInFrames: 60,
      setup({ stage, timeline }) {
        const tVal = valueTracker(1);
        tVal.animateTo(timeline, 3, { at: 0, duration: 1, ease: 'linear' });
        const dyn = alwaysRedraw(() => new MathExpr({
          latex: `y = ${tVal.value.toFixed(1)} x^2`,
          fontSize: 48,
          color: PALETTE.inkPure,
        }));
        stage.add(dyn);
        timeline.bake();
      },
    };

    const report = await runVisualAudit(inlineScene, { frames: [0, 30, 59] });
    const errors = (report.violations || []).filter((v) => v.severity === 'error');
    assert.equal(
      errors.length,
      0,
      `runVisualAudit on AlwaysRedraw -> MathExpr failed: ${JSON.stringify(errors)}`,
    );
  });
});

// ============================================================================
// 7. Hostile QA Remediation Permanent Regression Suite (C1, H1–H8, M1–M9, L1–L5)
// ============================================================================

describe('W8-M1: Hostile QA Remediation Regression Suite (C1, H1-H8, M1-M9, L1-L5)', () => {
  it('[C1] MathExpr findSafeMatch protects all 6 KaTeX crash & silent-corruption classes under live katex.renderToString', () => {
    const cases = [
      // Class 1: leading or trailing ^ / _
      {
        latex: String.raw`x^2 + a_i`,
        subs: [
          { sub: '^2', expectIsolated: 0 },
          { sub: '_i', expectIsolated: 0 },
          { sub: 'x^', expectIsolated: 0 },
          { sub: 'a_', expectIsolated: 0 },
          { sub: ' ^2', expectIsolated: 0 },
          { sub: 'x^ ', expectIsolated: 0 },
          { sub: 'x^2', expectIsolated: 1 },
        ],
      },
      // Class 2: unescaped &, unescaped \\, infix commands
      {
        latex: String.raw`\begin{aligned} a &= b \\[4pt] c &= d \end{aligned}`,
        subs: [
          { sub: '&', expectIsolated: 0 },
          { sub: 'a &= b', expectIsolated: 0 },
          { sub: String.raw`\\`, expectIsolated: 0 },
          { sub: String.raw`b \\[4pt] c`, expectIsolated: 0 },
          { sub: '[4pt]', expectIsolated: 0 },
        ],
      },
      {
        latex: String.raw`{a \over b} + {n \choose k} + {p \atop q} + {r \above{1pt} s}`,
        subs: [
          { sub: String.raw`\over`, expectIsolated: 0 },
          { sub: String.raw`a \over`, expectIsolated: 0 },
          { sub: String.raw`\over b`, expectIsolated: 0 },
          { sub: String.raw`\choose`, expectIsolated: 0 },
          { sub: String.raw`\atop`, expectIsolated: 0 },
          { sub: String.raw`\above`, expectIsolated: 0 },
        ],
      },
      // Class 3: unbalanced \left / \right and unenclosed \middle
      {
        latex: String.raw`\left( x + y \right) + \left\{ a \middle| b \right\}`,
        subs: [
          { sub: String.raw`\left( x`, expectIsolated: 0 },
          { sub: String.raw`y \right)`, expectIsolated: 0 },
          { sub: String.raw`\middle|`, expectIsolated: 0 },
          { sub: String.raw`\left( x + y \right)`, expectIsolated: 1 },
        ],
      },
      // Class 4: ends in bare arg-taking or delimiter-taking command (or incomplete multi-arg)
      {
        latex: String.raw`\frac{a}{b} + \sqrt{x} + \left( y \right) + \big| z \Bigl[ w \Bigr] + \operatorname*{lim}_{n}`,
        subs: [
          { sub: String.raw`\frac`, expectIsolated: 0 },
          { sub: String.raw`\frac{a}`, expectIsolated: 0 },
          { sub: String.raw`\sqrt`, expectIsolated: 0 },
          { sub: String.raw`\left`, expectIsolated: 0 },
          { sub: String.raw`\big`, expectIsolated: 0 },
          { sub: String.raw`\Bigl`, expectIsolated: 0 },
          { sub: String.raw`\operatorname*`, expectIsolated: 0 },
        ],
      },
      // Class 5: prevK in DELIMITER_TAKING_CMDS or optional-arg-taking command before '['
      {
        latex: String.raw`\left( x \right) + \big| y \Big] + \sqrt[3]{x} + \xrightarrow[a]{b} + \smash[b]{z}`,
        subs: [
          { sub: '(', expectIsolated: 0 },
          { sub: ')', expectIsolated: 0 },
          { sub: '|', expectIsolated: 0 },
          { sub: ']', expectIsolated: 0 },
          { sub: '[3]', expectIsolated: 0 },
          { sub: '[a]', expectIsolated: 0 },
          { sub: '[b]', expectIsolated: 0 },
          { sub: '3]', expectIsolated: 0 },
          { sub: '3', expectIsolated: 1 },
        ],
      },
      // Class 6: nextK starting with \limits / \nolimits (and sub starting with \limits / \nolimits)
      {
        latex: String.raw`\sum\limits_{i=1}^n i + \int \nolimits_0^1 x`,
        subs: [
          { sub: String.raw`\sum`, expectIsolated: 0 },
          { sub: String.raw`\int`, expectIsolated: 0 },
          { sub: String.raw`\limits`, expectIsolated: 0 },
          { sub: String.raw`\nolimits`, expectIsolated: 0 },
        ],
      },
      // Valid escaped literals and non-infix commands still isolate cleanly
      {
        latex: String.raw`a \& b + c \_ d + \overline{x}`,
        subs: [
          { sub: String.raw`\&`, expectIsolated: 1 },
          { sub: String.raw`\_`, expectIsolated: 1 },
          { sub: String.raw`\overline{x}`, expectIsolated: 1 },
        ],
      },
    ];

    for (const c of cases) {
      for (const { sub, expectIsolated } of c.subs) {
        const res = instrumentLatex(c.latex, 'c1_test', { substringsToIsolate: [sub] });
        assert.equal(
          res.orderedParts.length,
          expectIsolated,
          `C1 mismatch for sub=${JSON.stringify(sub)} in ${c.latex}: prepared=${res.prepared}`,
        );
        const html = katex.renderToString(res.prepared, {
          trust: true,
          strict: false,
          throwOnError: true,
          displayMode: true,
        });
        assert.ok(html.includes('katex'), `KaTeX failed to render prepared output for sub=${JSON.stringify(sub)}`);
      }
    }

    // Also verify \displaylimits and \overwithdelims / \atopwithdelims / \abovewithdelims guards
    const dispRes = instrumentLatex(String.raw`\prod\displaylimits_{k=1}^m k`, 'c1_disp', {
      substringsToIsolate: [String.raw`\prod`],
    });
    assert.equal(dispRes.orderedParts.length, 0);
    for (const infix of [String.raw`\overwithdelims`, String.raw`\atopwithdelims`, String.raw`\abovewithdelims`]) {
      const infRes = instrumentLatex(`a ${infix}() b`, 'c1_inf', { substringsToIsolate: [infix] });
      assert.equal(infRes.orderedParts.length, 0);
    }
  });

  it('[H1] Nested AlwaysRedraw preserves bit-identical deterministic IDs across chaos seeks', () => {
    const stage = new Stage({ seed: 77 });
    const tl = new Timeline({ fps: 60, duration: 10 });
    tl.registerRoot(stage.root);

    const outerVal = valueTracker(0);
    const innerVal = valueTracker(0);
    outerVal.animateTo(tl, 4, { at: 0, duration: 10, ease: 'linear' });
    innerVal.animateTo(tl, 20, { at: 0, duration: 10, ease: 'linear' });

    const outer = alwaysRedraw(
      () => alwaysRedraw(
        () => VectorPath.circle(0, 0, 10 + Math.round(innerVal.value)),
        { keyFn: () => Math.round(innerVal.value) },
      ),
      { keyFn: () => Math.floor(outerVal.value) },
    );
    stage.add(outer);
    tl.bake();

    const snap = (frame) => {
      tl.evaluateFrame(frame);
      const inner = outer.children[0];
      const leaf = inner.children[0];
      return { outerId: outer.id, innerId: inner.id, leafId: leaf.id, leafLen: leaf.segments.length };
    };

    const f0a = snap(0);
    const f500a = snap(500);
    const f120a = snap(120);
    const f500b = snap(500);
    const f120b = snap(120);
    const f0b = snap(0);

    // Outer -> inner -> leaf ID hierarchy must match inner's own rebuild prefix (`${inner.id}__c0`)
    assert.equal(f0a.innerId, `${f0a.outerId}__c0`);
    assert.equal(f0a.leafId, `${f0a.innerId}__c0`);
    assert.deepEqual(f500b, f500a);
    assert.deepEqual(f120b, f120a);
    assert.deepEqual(f0b, f0a);
  });

  it('[H2] Node.saveState() and restoreState()/restore() never overwrite node.id or node.type', () => {
    const stage = new Stage();
    const vp = VectorPath.rect(0, 0, 80, 40, { x: 10, y: 20 });
    const unattachedId = vp.id;
    vp.saveState();

    const saved = vp.getSavedState();
    assert.equal(Object.hasOwn(saved, 'id'), false, 'saveState snapshot must exclude id');
    assert.equal(Object.hasOwn(saved, 'type'), false, 'saveState snapshot must exclude type');

    stage.add(vp);
    assert.notEqual(vp.id, unattachedId);
    const assignedId = vp.id;

    vp.x = 200;
    vp.y = -90;
    vp.restoreState();
    assert.equal(vp.id, assignedId, 'restoreState() must preserve stage-assigned node.id');
    assert.equal(vp.type, 'VectorPath', 'restoreState() must preserve node.type');
    assert.equal(vp.x, 10);
    assert.equal(vp.y, 20);

    // Defense-in-depth: _applyPropSnapshot must also ignore id/type if passed directly
    vp._applyPropSnapshot({ id: 'corrupted_id', type: 'CorruptedType', x: 77 });
    assert.equal(vp.id, assignedId);
    assert.equal(vp.type, 'VectorPath');
    assert.equal(vp.x, 77);

    // Animated restore() preserves id across timeline evaluation
    const tl = new Timeline({ fps: 60, duration: 2 });
    tl.registerRoot(stage.root);
    restore(tl, vp, { at: 0, duration: 1, ease: 'linear' });
    tl.bake();
    tl.evaluateTime(0.5);
    assert.equal(vp.id, assignedId);
    tl.evaluateTime(1.0);
    assert.equal(vp.id, assignedId);
    assert.equal(vp.x, 10);
  });

  it('[H3] transformFromCopy() interpolates subpathBreaks, closedSubpaths, and fillOpacity', () => {
    const stage = new Stage();
    const tl = new Timeline({ fps: 60, duration: 2 });
    tl.registerRoot(stage.root);

    // 2 closed subpaths -> 1 open subpath with distinct fillOpacity
    const src = new VectorPath({
      d: 'M -60 -20 L -20 -20 L -20 20 L -60 20 Z M 20 -20 L 60 -20 L 60 20 L 20 20 Z',
      fill: '#FFFFFF',
      fillOpacity: 0.2,
      stroke: '#FFFFFF',
    });
    const dst = VectorPath.line({ x: -40, y: 0 }, { x: 40, y: 0 }, {
      fill: '#EAB308',
      fillOpacity: 0.8,
      stroke: '#EAB308',
    });
    stage.add(src, dst);

    const { copy } = transformFromCopy(tl, src, dst, { at: 0, duration: 1, ease: 'linear' });
    tl.bake();

    tl.evaluateTime(0.25);
    assert.equal(copy.subpathBreaks.length, 2, 'u=0.25 should use source 2-subpath breaks');
    assert.deepEqual(copy.closedSubpaths, [true, true]);
    assert.ok(Math.abs(copy.fillOpacity - 0.35) < 1e-3, `Expected fillOpacity ~0.35, got ${copy.fillOpacity}`);

    tl.evaluateTime(0.75);
    assert.equal(copy.subpathBreaks.length, 1, 'u=0.75 should adopt target 1-subpath break');
    assert.deepEqual(copy.closedSubpaths, [false]);
    assert.ok(Math.abs(copy.fillOpacity - 0.65) < 1e-3, `Expected fillOpacity ~0.65, got ${copy.fillOpacity}`);
  });

  it('[H4] growFromPoint(tl, node, anchorNode) converts anchorNode world center into node.parent local space without double offset', () => {
    const stage = new Stage();
    const tl = new Timeline({ fps: 60, duration: 2 });
    tl.registerRoot(stage.root);

    const grpA = new Group({ x: 200, y: 100, scaleX: 2, scaleY: 2 });
    const node = VectorPath.rect(-10, -10, 20, 20, { x: 50, y: 25 }); // centered at local (50, 25) -> world (300, 150)
    grpA.add(node);

    const grpB = new Group({ x: -100, y: 50 });
    const anchor = VectorPath.rect(-10, -10, 20, 20, { x: 40, y: 20 }); // centered at local (40, 20) -> world (-60, 70)
    grpB.add(anchor);
    stage.add(grpA, grpB);

    growFromPoint(tl, node, anchor, { at: 0, duration: 1, ease: 'linear' });
    tl.bake();

    tl.evaluateTime(0);
    const wp0 = node.getWorldPosition();
    assert.ok(Math.abs(wp0.x - (-60)) < 1e-6, `Expected world x=-60 at t=0, got ${wp0.x}`);
    assert.ok(Math.abs(wp0.y - 70) < 1e-6, `Expected world y=70 at t=0, got ${wp0.y}`);

    tl.evaluateTime(1);
    const wp1 = node.getWorldPosition();
    assert.ok(Math.abs(wp1.x - 300) < 1e-6, `Expected world x=300 at t=1, got ${wp1.x}`);
    assert.ok(Math.abs(wp1.y - 150) < 1e-6, `Expected world y=150 at t=1, got ${wp1.y}`);
  });

  it('[H5] replacementTransform, fadeTransform, and transformMatchingShapes read live post-tween transforms without teleporting', () => {
    // 1. replacementTransform
    {
      const stage = new Stage();
      const tl = new Timeline({ fps: 60, duration: 3 });
      tl.registerRoot(stage.root);
      const src = VectorPath.rect(0, 0, 40, 40, { x: 0, y: 0 });
      const dst = VectorPath.circle(0, 0, 25, { x: 400, y: 100 });
      stage.add(src, dst);

      tl.to(src, { x: 200, y: -100 }, { at: 0, duration: 1, ease: 'linear' });
      replacementTransform(tl, src, dst, { at: 1, duration: 1, ease: 'linear' });
      tl.bake();

      tl.evaluateTime(1.0);
      assert.ok(Math.abs(src.x - 200) < 1e-6 && Math.abs(src.y - (-100)) < 1e-6, `replacementTransform teleported at start: (${src.x}, ${src.y})`);
      tl.evaluateTime(1.5);
      assert.ok(Math.abs(src.x - 300) < 1e-6 && Math.abs(src.y - 0) < 1e-6, `replacementTransform midpoint mismatch: (${src.x}, ${src.y})`);
    }

    // 2. fadeTransform
    {
      const stage = new Stage();
      const tl = new Timeline({ fps: 60, duration: 3 });
      tl.registerRoot(stage.root);
      const src = new TextNode({ text: 'A', x: 0, y: 0 });
      const dst = new TextNode({ text: 'B', x: 400, y: 100 });
      stage.add(src, dst);

      tl.to(src, { x: 200, y: -100 }, { at: 0, duration: 1, ease: 'linear' });
      fadeTransform(tl, src, dst, { at: 1, duration: 1, ease: 'linear' });
      tl.bake();

      tl.evaluateTime(1.0);
      assert.ok(Math.abs(src.x - 200) < 1e-6 && Math.abs(src.y - (-100)) < 1e-6, `fadeTransform teleported at start: (${src.x}, ${src.y})`);
      tl.evaluateTime(1.5);
      assert.ok(Math.abs(src.x - 300) < 1e-6 && Math.abs(src.y - 0) < 1e-6, `fadeTransform midpoint mismatch: (${src.x}, ${src.y})`);
    }

    // 3. transformMatchingShapes
    {
      const stage = new Stage();
      const tl = new Timeline({ fps: 60, duration: 3 });
      tl.registerRoot(stage.root);
      const src = new VectorPath({
        d: 'M -20 -20 L 20 -20 L 20 20 L -20 20 Z',
        x: 0,
        y: 0,
      });
      const dst = new VectorPath({
        d: 'M -20 -20 L 20 -20 L 20 20 L -20 20 Z',
        x: 400,
        y: 100,
      });
      stage.add(src, dst);

      tl.to(src, { x: 200, y: -100 }, { at: 0, duration: 1, ease: 'linear' });
      transformMatchingShapes(tl, src, dst, { at: 1, duration: 1, ease: 'linear' });
      tl.bake();

      tl.evaluateTime(1.0);
      assert.ok(Math.abs(src.x - 200) < 1e-6 && Math.abs(src.y - (-100)) < 1e-6, `transformMatchingShapes teleported at start: (${src.x}, ${src.y})`);
      tl.evaluateTime(1.5);
      assert.ok(Math.abs(src.x - 300) < 1e-6 && Math.abs(src.y - 0) < 1e-6, `transformMatchingShapes midpoint mismatch: (${src.x}, ${src.y})`);
    }
  });

  it('[H6] mountOverlayNode and circumscribePart mount HUD overlays on stage.hud and preserve parallax on world targets', () => {
    const stage = new Stage();
    const tl = new Timeline({ fps: 60, duration: 3 });
    tl.registerRoot(stage.root);
    tl.registerRoot(stage.hud);

    // Nested HUD targets
    const hudGrp = new Group({ x: 50, y: 40 });
    const hudBox = VectorPath.rect(0, 0, 80, 40);
    const hudMath = new MathExpr({ latex: 'x + 1', substringsToIsolate: ['x'] });
    hudGrp.add(hudBox, hudMath);
    stage.addHud(hudGrp);

    const { ring: hudCirc } = circumscribe(tl, hudBox, { at: 0, duration: 0.5 });
    const { ring: hudFocus } = focusOn(tl, hudBox, { at: 0.5, duration: 0.5 });
    const { ring: hudPartRing } = circumscribePart(tl, hudMath, 'x', { at: 1.0, duration: 0.5 });

    assert.equal(hudCirc.parent, stage.hud, 'circumscribe on HUD target must mount on stage.hud');
    assert.equal(hudCirc.parallax, 0);
    assert.equal(hudFocus.parent, stage.hud, 'focusOn on HUD target must mount on stage.hud');
    assert.equal(hudFocus.parallax, 0);
    assert.equal(hudPartRing.parent, stage.hud, 'circumscribePart on HUD MathExpr must mount on stage.hud');
    assert.equal(hudPartRing.parallax, 0);

    // Custom parallax world targets (inside parallax Group)
    const pGrp = new Group({ parallax: 0.35 });
    const pBox = VectorPath.rect(0, 0, 80, 40);
    const pMath = new MathExpr({ latex: 'y + 2', substringsToIsolate: ['y'] });
    pGrp.add(pBox, pMath);
    stage.add(pGrp);

    const { ring: pCirc } = circumscribe(tl, pBox, { at: 0, duration: 0.5 });
    const { ring: pPartRing } = circumscribePart(tl, pMath, 'y', { at: 0.5, duration: 0.5 });

    assert.equal(pCirc.parent, stage.root);
    assert.equal(pCirc.parallax, 0.35, 'world overlay must inherit target getEffectiveParallax()');
    assert.equal(pPartRing.parent, stage.root);
    assert.equal(pPartRing.parallax, 0.35, 'circumscribePart world overlay must inherit target getEffectiveParallax()');
  });

  it('[H7] layout.js scaleAboutPoint and rotateAboutPoint handle cross-parent Node pivots accurately', () => {
    const grpA = new Group({ x: 100, y: 50 });
    const node = VectorPath.rect(0, 0, 20, 20, { x: 20, y: 0 }); // world (120, 50)
    grpA.add(node);

    const grpB = new Group({ x: 300, y: 150 });
    const pivot = VectorPath.rect(0, 0, 10, 10, { x: 0, y: 0 }); // world (300, 150)
    grpB.add(pivot);

    scaleAboutPoint(node, 2, pivot);
    const ws = node.getWorldPosition();
    assert.ok(Math.abs(ws.x - (-60)) < 1e-9, `Expected scaled world x=-60, got ${ws.x}`);
    assert.ok(Math.abs(ws.y - (-50)) < 1e-9, `Expected scaled world y=-50, got ${ws.y}`);

    // Reset node to world (120, 50) and test rotateAboutPoint by +PI/2 around world (300, 150)
    node.x = 20;
    node.y = 0;
    node.scaleX = 1;
    node.scaleY = 1;
    node.rotation = 0;
    rotateAboutPoint(node, Math.PI / 2, pivot);
    const wr = node.getWorldPosition();
    assert.ok(Math.abs(wr.x - 400) < 1e-9, `Expected rotated world x=400, got ${wr.x}`);
    assert.ok(Math.abs(wr.y - (-30)) < 1e-9, `Expected rotated world y=-30, got ${wr.y}`);
  });

  it('[M1] indicatePart preserves pre-existing partStyles during and after pulse', () => {
    const stage = new Stage();
    const tl = new Timeline({ fps: 60, duration: 2 });
    tl.registerRoot(stage.root);

    const expr = new MathExpr({ latex: 'f(x) = 2x + 1', substringsToIsolate: ['2x'] });
    const part = expr.getPart('2x');
    expr.setPartStyle(part.canonicalId, { fontWeight: 700, color: PALETTE.accentSlate });
    stage.add(expr);

    const { partId } = indicatePart(tl, expr, '2x', { at: 0.2, duration: 0.6, color: PALETTE.accentAmber });
    tl.bake();

    // Mid-pulse: pre-existing fontWeight preserved alongside pulse overrides
    tl.evaluateTime(0.5);
    assert.equal(expr.partStyles[partId]?.fontWeight, 700);
    assert.equal(expr.partStyles[partId]?.color, PALETTE.accentAmber);
    assert.ok(expr.partStyles[partId]?.scale > 1.1);

    // Post-pulse (env <= 1e-4): pre-existing style preserved, NOT deleted
    tl.evaluateTime(1.0);
    assert.deepEqual(expr.partStyles[partId], { fontWeight: 700, color: PALETTE.accentSlate });
  });

  it('[M2] choreography.js validates generator runTime and rejects invalid variadic imperative entries', () => {
    const tl = new Timeline({ fps: 60, duration: 4 });
    const n = VectorPath.rect(0, 0, 20, 20);

    for (const badRunTime of [0, -0.5, NaN, Infinity, 'fast']) {
      assert.throws(
        () => runChoreography(tl, function* () {
          yield* animationGroup([(ctx) => ctx.to(n, { x: 10 }, { duration: 0.5 })], { runTime: badRunTime });
        }),
        RangeError,
      );
      assert.throws(
        () => runChoreography(tl, function* () {
          yield* laggedStart([(ctx) => ctx.to(n, { x: 10 }, { duration: 0.5 })], { runTime: badRunTime });
        }),
        RangeError,
      );
      assert.throws(
        () => runChoreography(tl, function* () {
          yield* laggedStartMap([n], (item, _i, ctx) => ctx.to(item, { x: 10 }, { duration: 0.5 }), { runTime: badRunTime });
        }),
        RangeError,
      );
    }

    const noop = () => {};
    assert.throws(() => animationGroup(tl, noop, null), TypeError);
    assert.throws(() => animationGroup(tl, undefined), TypeError);
    assert.throws(() => laggedStart(tl, noop, 'not-a-fn'), TypeError);
    assert.throws(() => laggedStart(tl, 123), TypeError);
    assert.throws(() => succession(tl, noop, null), TypeError);
    assert.throws(() => succession(tl, 42), TypeError);
  });

  it('[M3] AlwaysRedraw keysEqual handles -0/0 equivalence and cyclic objects without stack overflow', () => {
    let keyVal = 0;
    const arZero = alwaysRedraw(() => VectorPath.rect(0, 0, 10, 10), {
      keyFn: () => ({ v: keyVal }),
    });
    assert.equal(arZero.rebuildCount, 1);
    keyVal = -0;
    arZero.rebuild(0.1, 6);
    assert.equal(arZero.rebuildCount, 1, '0 and -0 must compare equal in keysEqual');

    const makeCycle = (tag) => {
      const o = { tag };
      o.self = o;
      return o;
    };
    let cyc = makeCycle('a');
    const arCyc = alwaysRedraw(() => VectorPath.rect(0, 0, 10, 10), {
      keyFn: () => cyc,
    });
    assert.equal(arCyc.rebuildCount, 1);
    cyc = makeCycle('a');
    arCyc.rebuild(0.1, 6);
    assert.equal(arCyc.rebuildCount, 1, 'structurally identical cyclic keys must memoize without overflow');
    cyc = makeCycle('b');
    arCyc.rebuild(0.2, 12);
    assert.equal(arCyc.rebuildCount, 2, 'distinct cyclic keys must trigger rebuild cleanly');
  });

  it('[M4] TracedPath.sampleAt() resets _sampling in try/finally when bake() throws', () => {
    const tl = new Timeline({ fps: 60, duration: 2 });
    const target = VectorPath.circle(0, 0, 5, { x: 0, y: 0 });
    tl.to(target, { x: 100 }, { at: 0, duration: 1, ease: 'linear' });
    const traced = new TracedPath({ target, timeline: tl, dt: 0.25 });

    const origBake = tl.bake.bind(tl);
    let failOnce = true;
    tl.bake = () => {
      if (failOnce) {
        failOnce = false;
        throw new Error('simulated bake failure');
      }
      return origBake();
    };

    assert.throws(() => traced.sampleAt(0.5), /simulated bake failure/);
    assert.equal(traced._sampling, false, '_sampling must reset to false after throw');

    const pts = traced.sampleAt(0.5);
    assert.ok(pts.length >= 2, 'subsequent sampleAt must succeed after recovery');
  });

  it('[M5] AlwaysRedraw prevents key poisoning on throw, skips disposing reused children, and recursively disposes nested AlwaysRedraw inside Groups', () => {
    // 1. Key poisoning guard on throw
    let shouldThrow = true;
    let curKey = 1;
    const arThrow = alwaysRedraw(
      () => {
        if (shouldThrow) throw new Error('builder boom');
        return VectorPath.rect(0, 0, 20, 20);
      },
      { eager: false, keyFn: () => curKey },
    );
    assert.throws(() => arThrow.rebuild(0, 0), /builder boom/);
    assert.equal(arThrow._hasKey, false, '_hasKey must not be committed on throw');
    shouldThrow = false;
    arThrow.rebuild(0, 0);
    assert.equal(arThrow.rebuildCount, 1, 'retrying with same key after throw must build cleanly');
    assert.equal(arThrow.children.length, 1);

    // 2. Reused/cached child must never be disposed
    let reusedDisposed = 0;
    const cachedChild = VectorPath.rect(0, 0, 30, 30);
    cachedChild.dispose = () => { reusedDisposed++; };
    const arReuse = alwaysRedraw(() => cachedChild);
    arReuse.rebuild(0.5, 30, { force: true });
    assert.equal(reusedDisposed, 0, 'reused child returned by builderFn must not be disposed');

    // 3. Nested AlwaysRedraw inside a Group must be disposed recursively on rebuild
    let nestedDisposed = 0;
    let step = 0;
    const arNested = alwaysRedraw(() => {
      const g = new Group();
      const inner = alwaysRedraw(() => VectorPath.circle(0, 0, 5 + step));
      const origDispose = inner.dispose.bind(inner);
      inner.dispose = () => {
        nestedDisposed++;
        origDispose();
      };
      g.add(inner);
      return g;
    });
    assert.equal(nestedDisposed, 0);
    step = 1;
    arNested.rebuild(0.5, 30, { force: true });
    assert.equal(nestedDisposed, 1, 'nested AlwaysRedraw inside Group must be disposed recursively');
  });

  it('[M6] Timeline._evaluateOpsAt() skips updaters dynamically removed by an earlier updater on the same frame', () => {
    const stage = new Stage();
    const tl = new Timeline({ fps: 60, duration: 2 });
    tl.registerRoot(stage.root);

    const node = VectorPath.rect(0, 0, 20, 20);
    let bCalls = 0;
    const updaterB = () => { bCalls++; };
    node.addUpdater((n) => { n.removeUpdater(updaterB); }, { priority: 1 });
    node.addUpdater(updaterB, { priority: 2 });
    stage.add(node);
    tl.bake();

    tl.evaluateFrame(0);
    assert.equal(bCalls, 0, 'dynamically removed updater must not execute on the same frame');
  });

  it('[M7] showIncreasingSubsets() and spiralIn() snapshot children at call time', () => {
    // 1. showIncreasingSubsets
    {
      const stage = new Stage();
      const tl = new Timeline({ fps: 60, duration: 2 });
      tl.registerRoot(stage.root);
      const grp = new Group();
      const a = VectorPath.rect(0, 0, 10, 10, { opacity: 1 });
      const b = VectorPath.rect(20, 0, 10, 10, { opacity: 1 });
      grp.add(a, b);
      stage.add(grp);

      showIncreasingSubsets(tl, grp, { at: 0, duration: 1, ease: 'linear' });
      const addedLater = VectorPath.rect(40, 0, 10, 10, { opacity: 0.75 });
      grp.add(addedLater);
      tl.bake();

      tl.evaluateTime(1.0);
      assert.equal(a.opacity, 1);
      assert.equal(b.opacity, 1);
      assert.equal(addedLater.opacity, 0.75, 'child added after scheduling must not be overwritten with undefined');
    }

    // 2. spiralIn
    {
      const stage = new Stage();
      const tl = new Timeline({ fps: 60, duration: 2 });
      tl.registerRoot(stage.root);
      const arr = [
        VectorPath.rect(0, 0, 10, 10, { x: 10, y: 0 }),
        VectorPath.rect(0, 0, 10, 10, { x: 20, y: 0 }),
      ];
      stage.add(...arr);
      spiralIn(tl, arr, { at: 0, duration: 1, ease: 'linear' });
      const extra = VectorPath.rect(0, 0, 10, 10, { x: 99, y: 88, opacity: 0.6 });
      arr.push(extra);
      tl.bake();

      tl.evaluateTime(0.5);
      assert.equal(extra.x, 99);
      assert.equal(extra.opacity, 0.6, 'mutating caller array after spiralIn must not affect animation');
    }
  });

  it('[M8] replacementTransform and transformMatchingShapes transition null fill/stroke cleanly', () => {
    // 1. replacementTransform: stroke-only -> fill-only
    {
      const stage = new Stage();
      const tl = new Timeline({ fps: 60, duration: 2 });
      tl.registerRoot(stage.root);
      const src = VectorPath.rect(0, 0, 40, 40, { stroke: '#FFFFFF', fill: null });
      const dst = VectorPath.circle(0, 0, 25, { stroke: null, fill: '#EAB308' });
      stage.add(src, dst);

      replacementTransform(tl, src, dst, { at: 0, duration: 1, ease: 'linear' });
      tl.bake();

      tl.evaluateTime(0.5);
      assert.equal(src.fill, '#EAB308', 'replacementTransform must adopt target fill when source fill is null');
      assert.equal(src.stroke, '#FFFFFF', 'replacementTransform must preserve source stroke when target stroke is null');
    }

    // 2. transformMatchingShapes: stroke-only -> fill-only
    {
      const stage = new Stage();
      const tl = new Timeline({ fps: 60, duration: 2 });
      tl.registerRoot(stage.root);
      const src = new VectorPath({
        d: 'M -20 -20 L 20 -20 L 20 20 L -20 20 Z',
        stroke: '#FFFFFF',
        fill: null,
      });
      const dst = new VectorPath({
        d: 'M -20 -20 L 20 -20 L 20 20 L -20 20 Z',
        stroke: null,
        fill: '#EAB308',
      });
      stage.add(src, dst);

      transformMatchingShapes(tl, src, dst, { at: 0, duration: 1, ease: 'linear' });
      tl.bake();

      tl.evaluateTime(0.5);
      assert.equal(src.fill, '#EAB308', 'transformMatchingShapes must adopt target fill when source fill is null');
      assert.equal(src.stroke, '#FFFFFF', 'transformMatchingShapes must preserve source stroke when target stroke is null');
    }
  });

  it('[M9] MathExpr._getContentSignature() includes partColors & partStyles keys so direct mutation re-prepares cleanly', () => {
    const expr = new MathExpr({ latex: 'a + b + c' });
    expr.getLocalBounds(); // primes _renderedSignature
    assert.equal(expr.getPart('b'), null);
    assert.equal(expr.getPart('c'), null);

    expr.partColors['b'] = PALETTE.accentAmber;
    expr.partStyles['c'] = { fontWeight: 700 };

    const pb = expr.getPart('b');
    const pc = expr.getPart('c');
    assert.ok(pb, 'direct partColors mutation must trigger re-preparation and isolate "b"');
    assert.ok(pc, 'direct partStyles mutation must trigger re-preparation and isolate "c"');
  });

  it('[L1] choreography.js and indicatePart/circumscribePart reject negative or non-finite "at" via RangeError', () => {
    const tl = new Timeline({ fps: 60, duration: 3 });
    const expr = new MathExpr({ latex: 'x + 1', substringsToIsolate: ['x'] });
    const noop = () => {};

    for (const badAt of [-0.1, -5, NaN, Infinity, -Infinity]) {
      assert.throws(() => animationGroup(tl, [noop], { at: badAt }), RangeError);
      assert.throws(() => laggedStart(tl, [noop], { at: badAt }), RangeError);
      assert.throws(() => succession(tl, [noop], { at: badAt }), RangeError);
      assert.throws(() => indicatePart(tl, expr, 'x', { at: badAt }), RangeError);
      assert.throws(() => circumscribePart(tl, expr, 'x', { at: badAt }), RangeError);
    }
  });

  it('[L2] indicate() blends node.fill on fill-only VectorPath nodes (stroke: null)', () => {
    const stage = new Stage();
    const tl = new Timeline({ fps: 60, duration: 2 });
    tl.registerRoot(stage.root);

    const fillOnly = VectorPath.rect(0, 0, 50, 50, { stroke: null, fill: '#FFFFFF' });
    stage.add(fillOnly);
    indicate(tl, fillOnly, { at: 0, duration: 1, color: '#EAB308' });
    tl.bake();

    tl.evaluateTime(0.5);
    assert.equal(fillOnly.stroke, null);
    assert.notEqual(fillOnly.fill.toUpperCase(), '#FFFFFF', `fill-only VectorPath must blend fill at midpoint, got ${fillOnly.fill}`);
    tl.evaluateTime(1.0);
    assert.equal(fillOnly.fill.toUpperCase(), '#FFFFFF', 'fill must restore cleanly at end of indicate');
  });

  it('[L3] scaleAboutPoint() documents local-axis non-uniform scaling on rotated nodes', () => {
    const layoutSrc = fs.readFileSync(path.join(REPO_ROOT, 'src', 'core', 'layout.js'), 'utf8');
    const jsdocIdx = layoutSrc.indexOf('export function scaleAboutPoint');
    const jsdocBlock = layoutSrc.slice(Math.max(0, jsdocIdx - 600), jsdocIdx);
    assert.ok(/non-uniform/i.test(jsdocBlock) && /local axes/i.test(jsdocBlock), 'scaleAboutPoint JSDoc must document local-axis non-uniform scaling on rotated nodes');

    const rotated = VectorPath.rect(0, 0, 20, 20, { x: 10, y: 0, rotation: Math.PI / 4 });
    scaleAboutPoint(rotated, { x: 2, y: 0.5 }, { x: 0, y: 0 });
    assert.equal(rotated.scaleX, 2);
    assert.equal(rotated.scaleY, 0.5);
    assert.equal(rotated.x, 20);
    assert.equal(rotated.y, 0);
  });

  it('[L4] VectorPath.clone() forwards and deep-clones clipRect, clipShape, fpsStep, fpsPhase, overlay, and meta', () => {
    const orig = VectorPath.rect(0, 0, 60, 40, {
      clipRect: { x: -10, y: -10, width: 20, height: 20 },
      clipShape: { type: 'polygon', points: [[0, 0], [30, 0], [15, 30]] },
      fpsStep: 12,
      fpsPhase: 3,
      overlay: true,
      meta: { tag: 'hero', nested: { level: 2 } },
    });
    const cloned = orig.clone();

    assert.deepEqual(cloned.clipRect, orig.clipRect);
    assert.deepEqual(cloned.clipShape, orig.clipShape);
    assert.equal(cloned.fpsStep, 12);
    assert.equal(cloned.fpsPhase, 3);
    assert.equal(cloned.overlay, true);
    assert.deepEqual(cloned.meta, { tag: 'hero', nested: { level: 2 } });

    // Independence check: mutating cloned objects must not mutate original
    cloned.clipRect.width = 999;
    cloned.clipShape.points[0][0] = 999;
    cloned.meta.nested.level = 99;
    assert.equal(orig.clipRect.width, 20);
    assert.equal(orig.clipShape.points[0][0], 0);
    assert.equal(orig.meta.nested.level, 2);
  });

  it('[L5] TransformMatchingMath._syncDomTransform() clears _lastStructuralMatches at p=0 and p=1', () => {
    const tm = new TransformMatchingMath({
      source: '\\frac{a}{b}',
      target: '\\frac{a+1}{b}',
      progress: 0.5,
    });
    tm._lastStructuralMatches = [{ kind: 'frac-line', srcBox: { x: 0, y: 0, width: 10, height: 2 }, dstBox: { x: 0, y: 0, width: 14, height: 2 } }];
    // Provide lightweight mock DOM hosts to exercise early returns directly in pure Node
    const mkStyle = () => ({});
    tm._domElement = { style: mkStyle(), dataset: {} };
    tm._sourceHost = { style: mkStyle() };
    tm._targetHost = { style: mkStyle() };
    tm._ensureDomRendered = () => tm._domElement;

    tm._syncDomTransform(0);
    assert.deepEqual(tm.getStructuralMatches(), [], 'p=0 must clear _lastStructuralMatches');

    tm._lastStructuralMatches = [{ kind: 'frac-line', srcBox: null, dstBox: null }];
    tm._syncDomTransform(1);
    assert.deepEqual(tm.getStructuralMatches(), [], 'p=1 must clear _lastStructuralMatches');
  });
});

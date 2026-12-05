import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  STICK_POSES,
  solveTwoBoneIK,
  StickCharacterRig,
} from '../src/primitives/stick-character-rig.js';
import { MathExpr } from '../src/primitives/math-expr.js';
import { Axes } from '../src/primitives/axes.js';
import { Node, Group } from '../src/core/node.js';
import { Timeline } from '../src/core/timeline.js';
import { Camera } from '../src/core/camera.js';
import { PALETTE } from '../src/core/palette.js';

const ROOT = path.resolve(import.meta.dirname, '..');

function createRecordingCtx() {
  const ops = [];
  const ctx = {
    fillStyle: '#000',
    strokeStyle: '#000',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    globalAlpha: 1,
    save() { ops.push(['save']); },
    restore() { ops.push(['restore']); },
    translate(x, y) { ops.push(['translate', x, y]); },
    rotate(r) { ops.push(['rotate', r]); },
    scale(x, y) { ops.push(['scale', x, y]); },
    rect(x, y, w, h) { ops.push(['rect', x, y, w, h]); },
    clip() { ops.push(['clip']); },
    beginPath() { ops.push(['beginPath']); },
    moveTo(x, y) { ops.push(['moveTo', x, y]); },
    lineTo(x, y) { ops.push(['lineTo', x, y]); },
    bezierCurveTo(c1x, c1y, c2x, c2y, x, y) { ops.push(['bezierCurveTo', c1x, c1y, c2x, c2y, x, y]); },
    arc(x, y, r, s, e) { ops.push(['arc', x, y, r, s, e]); },
    fill() { ops.push(['fill', this.fillStyle]); },
    stroke() { ops.push(['stroke', this.strokeStyle, this.lineWidth, this.lineCap]); },
  };
  return { ctx, ops };
}

test('solveTwoBoneIK enforces exact analytical bone-length invariants, clamps inner/outer boundaries, and never emits NaN', () => {
  // 1. Exact reachable target (3-4-5 right triangle)
  const res1 = solveTwoBoneIK({ x: 10, y: 20 }, { x: 60, y: 20 }, 30, 40, 1);
  assert.equal(res1.reached, true);
  assert.ok(Math.abs(Math.hypot(res1.mid.x - res1.root.x, res1.mid.y - res1.root.y) - 30) < 1e-9);
  assert.ok(Math.abs(Math.hypot(res1.end.x - res1.mid.x, res1.end.y - res1.mid.y) - 40) < 1e-9);
  assert.ok(Math.hypot(res1.end.x - 60, res1.end.y - 20) < 1e-9);

  // 2. bendDir = +1 vs -1 mirrors mid across root->target while reaching identical end
  const resNeg = solveTwoBoneIK({ x: 10, y: 20 }, { x: 60, y: 20 }, 30, 40, -1);
  assert.equal(resNeg.reached, true);
  assert.ok(Math.abs(resNeg.mid.x - res1.mid.x) < 1e-9);
  assert.ok(Math.abs((resNeg.mid.y - 20) + (res1.mid.y - 20)) < 1e-9);
  assert.ok(Math.hypot(resNeg.end.x - 60, resNeg.end.y - 20) < 1e-9);

  // 3. Over-extended unreachable target (dRaw >> l1 + l2)
  const over = solveTwoBoneIK({ x: 0, y: 0 }, { x: 1000, y: -500 }, 34, 32, 1, 1e-4);
  assert.equal(over.reached, false);
  assert.ok(Number.isFinite(over.mid.x) && Number.isFinite(over.mid.y));
  assert.ok(Number.isFinite(over.end.x) && Number.isFinite(over.end.y));
  assert.ok(Math.abs(Math.hypot(over.mid.x, over.mid.y) - 34) < 1e-9);
  assert.ok(Math.abs(Math.hypot(over.end.x - over.mid.x, over.end.y - over.mid.y) - 32) < 1e-9);
  assert.ok(Math.abs(Math.hypot(over.end.x, over.end.y) - (34 + 32 - 1e-4)) < 1e-7);

  // 4. Coincident target === root (dRaw === 0), both unequal and equal bone lengths
  for (const [l1, l2] of [[42, 40], [35, 35]]) {
    const collapsed = solveTwoBoneIK({ x: 5, y: -7 }, { x: 5, y: -7 }, l1, l2, 1, 1e-4);
    assert.equal(collapsed.reached, false);
    assert.equal(collapsed.rawDist, 0);
    assert.ok(Number.isFinite(collapsed.mid.x) && Number.isFinite(collapsed.mid.y));
    assert.ok(Number.isFinite(collapsed.end.x) && Number.isFinite(collapsed.end.y));
    assert.ok(Math.abs(Math.hypot(collapsed.mid.x - 5, collapsed.mid.y - (-7)) - l1) < 1e-9);
    assert.ok(Math.abs(Math.hypot(collapsed.end.x - collapsed.mid.x, collapsed.end.y - collapsed.mid.y) - l2) < 1e-9);
    assert.ok(Math.abs(Math.hypot(collapsed.end.x - 5, collapsed.end.y - (-7)) - (Math.abs(l1 - l2) + 1e-4)) < 1e-7);
  }

  // 5. Inner boundary (0 < dRaw < |l1 - l2|)
  const inner = solveTwoBoneIK({ x: 0, y: 0 }, { x: 2, y: 0 }, 50, 20, -1, 1e-3);
  assert.equal(inner.reached, false);
  assert.ok(Math.abs(Math.hypot(inner.end.x, inner.end.y) - (30 + 1e-3)) < 1e-7);
  assert.ok(Math.abs(Math.hypot(inner.mid.x, inner.mid.y) - 50) < 1e-9);
  assert.ok(Math.abs(Math.hypot(inner.end.x - inner.mid.x, inner.end.y - inner.mid.y) - 20) < 1e-9);

  // 6. Invalid inputs throw RangeError loudly
  assert.throws(() => solveTwoBoneIK(null, { x: 0, y: 0 }, 10, 10), RangeError);
  assert.throws(() => solveTwoBoneIK({ x: NaN, y: 0 }, { x: 1, y: 1 }, 10, 10), RangeError);
  assert.throws(() => solveTwoBoneIK({ x: 0, y: 0 }, { x: Infinity, y: 0 }, 10, 10), RangeError);
  assert.throws(() => solveTwoBoneIK({ x: 0, y: 0 }, { x: 5, y: 0 }, 0, 10), RangeError);
  assert.throws(() => solveTwoBoneIK({ x: 0, y: 0 }, { x: 5, y: 0 }, 10, -5), RangeError);
  assert.throws(() => solveTwoBoneIK({ x: 0, y: 0 }, { x: 5, y: 0 }, 10, 10, NaN), RangeError);
  assert.throws(() => solveTwoBoneIK({ x: 0, y: 0 }, { x: 5, y: 0 }, 10, 10, 1, -0.1), RangeError);
});

test('StickCharacterRig builds genuine 15-joint Node hierarchy and preserves rig.joints across Timeline seek 0 -> 500 -> 120 -> 500', () => {
  const rig = new StickCharacterRig({ id: 'hero', x: -120, y: 40 });

  // Prototype getter (non-enumerable, immune to captureInitialState)
  assert.equal(Object.hasOwn(rig, 'joints'), false);
  const expectedJoints = [
    'pelvis', 'torso', 'head',
    'shoulderL', 'elbowL', 'handL',
    'shoulderR', 'elbowR', 'handR',
    'hipL', 'kneeL', 'footL',
    'hipR', 'kneeR', 'footR',
  ];
  assert.deepEqual(Object.keys(rig.joints), expectedJoints);
  for (const name of expectedJoints) {
    const jNode = rig.joints[name];
    assert.ok(jNode instanceof Node, `${name} must be a Node`);
    assert.equal(jNode.meta.allowOverlap, true);
    assert.deepEqual(jNode.getLocalBounds(), { x: 0, y: 0, width: 0, height: 0 });
  }

  // Verify genuine parent-child tree topology
  assert.equal(rig.joints.pelvis.parent, rig);
  assert.equal(rig.joints.torso.parent, rig.joints.pelvis);
  assert.equal(rig.joints.head.parent, rig.joints.torso);
  assert.equal(rig.joints.shoulderL.parent, rig.joints.torso);
  assert.equal(rig.joints.elbowL.parent, rig.joints.shoulderL);
  assert.equal(rig.joints.handL.parent, rig.joints.elbowL);
  assert.equal(rig.joints.shoulderR.parent, rig.joints.torso);
  assert.equal(rig.joints.elbowR.parent, rig.joints.shoulderR);
  assert.equal(rig.joints.handR.parent, rig.joints.elbowR);
  assert.equal(rig.joints.hipL.parent, rig.joints.pelvis);
  assert.equal(rig.joints.kneeL.parent, rig.joints.hipL);
  assert.equal(rig.joints.footL.parent, rig.joints.kneeL);
  assert.equal(rig.joints.hipR.parent, rig.joints.pelvis);
  assert.equal(rig.joints.kneeR.parent, rig.joints.hipR);
  assert.equal(rig.joints.footR.parent, rig.joints.kneeR);

  // Joint world position matches rig position + rig-local solved position
  const localPts = rig.getJointPositions();
  const handRWorld = rig.joints.handR.getWorldPosition();
  assert.ok(Math.abs(handRWorld.x - (rig.x + localPts.handR.x)) < 1e-9);
  assert.ok(Math.abs(handRWorld.y - (rig.y + localPts.handR.y)) < 1e-9);

  // Timeline seek-invariance test (0 -> 500 -> 120 -> 500 at 60fps = 10s duration)
  const tl = new Timeline({ fps: 60, duration: 10 });
  tl.registerTarget(rig);
  tl.to(rig, { x: 240 }, { at: 0, duration: 6, ease: 'power2.inOut' });
  tl.action(0, 9, (p) => {
    rig.walkCycle(p * 4);
  }, { advance: false });
  tl.bake();

  tl.evaluateFrame(0);
  const snap0 = {
    x: rig.x,
    walkPhase: rig.walkPhase,
    handR: rig.joints.handR.getWorldPosition(),
    pose: { ...rig.pose },
  };
  assert.equal(Object.keys(rig.joints).length, 15);

  tl.evaluateFrame(500);
  assert.equal(Object.keys(rig.joints).length, 15);
  const snap500A = {
    x: rig.x,
    walkPhase: rig.walkPhase,
    handR: rig.joints.handR.getWorldPosition(),
    footL: rig.joints.footL.getWorldPosition(),
    pose: { ...rig.pose },
  };

  tl.evaluateFrame(120);
  assert.equal(Object.keys(rig.joints).length, 15);
  assert.notEqual(rig.x, snap500A.x);

  tl.evaluateFrame(500);
  assert.equal(Object.keys(rig.joints).length, 15);
  assert.equal(rig.x, snap500A.x);
  assert.equal(rig.walkPhase, snap500A.walkPhase);
  assert.deepEqual(rig.pose, snap500A.pose);
  assert.deepEqual(rig.joints.handR.getWorldPosition(), snap500A.handR);
  assert.deepEqual(rig.joints.footL.getWorldPosition(), snap500A.footL);

  tl.evaluateFrame(0);
  assert.equal(rig.x, snap0.x);
  assert.equal(rig.walkPhase, snap0.walkPhase);
  assert.deepEqual(rig.pose, snap0.pose);
  assert.deepEqual(rig.joints.handR.getWorldPosition(), snap0.handR);
});

test('StickCharacterRig supports poses, IK targeting, walkCycle periodicity, and proportional height scaling', () => {
  const rig = new StickCharacterRig({ height: 180 });
  for (const poseName of Object.keys(STICK_POSES)) {
    rig.setPose(poseName);
    const pts = rig.getJointPositions();
    assert.ok(Number.isFinite(pts.head.x) && Number.isFinite(pts.footR.y));
  }

  // setIkTarget locks handR onto exact reachable coordinate, preserving bone lengths
  const ptsBefore = rig.getJointPositions();
  const targetHand = { x: ptsBefore.shoulderR.x + 40, y: ptsBefore.shoulderR.y + 10 };
  rig.setIkTarget('handR', targetHand);
  const ptsIk = rig.getJointPositions();
  assert.ok(Math.hypot(ptsIk.handR.x - targetHand.x, ptsIk.handR.y - targetHand.y) < 1e-9);
  assert.ok(Math.abs(Math.hypot(ptsIk.elbowR.x - ptsIk.shoulderR.x, ptsIk.elbowR.y - ptsIk.shoulderR.y) - rig.upperArmLength) < 1e-9);
  assert.ok(Math.abs(Math.hypot(ptsIk.handR.x - ptsIk.elbowR.x, ptsIk.handR.y - ptsIk.elbowR.y) - rig.forearmLength) < 1e-9);

  // setPose clears IK by default, or preserves with { preserveIk: true }
  rig.setPose('point', { preserveIk: true });
  assert.deepEqual(rig.ikTargets.handR, targetHand);
  rig.setPose('idle');
  assert.equal(rig.ikTargets.handR, null);

  // walkCycle counter-phase swing & pelvis bob
  rig.walkCycle(0);
  const w0 = rig.getJointPositions();
  assert.equal(w0.pelvis.y, 0);
  rig.walkCycle(0.25);
  const wQuarter = rig.getJointPositions();
  assert.ok(wQuarter.pelvis.y < 0, 'pelvis bobs upward during stride');
  assert.ok(rig.pose.hipL > 0 && rig.pose.hipR < 0, 'legs swing in counter-phase');
  assert.ok(rig.pose.shoulderL < 0 && rig.pose.shoulderR > 0, 'arms swing opposite to legs');
  rig.walkCycle(1);
  const w1 = rig.getJointPositions();
  assert.ok(Math.abs(w1.pelvis.y - w0.pelvis.y) < 1e-9);
  assert.ok(Math.abs(w1.footL.x - w0.footL.x) < 1e-9);

  // Proportional height scaling (2x height -> 2x limb lengths & ~2x bounds)
  const rig180 = new StickCharacterRig({ height: 180, strokeWidth: 0 });
  const rig360 = new StickCharacterRig({ height: 360, strokeWidth: 0 });
  assert.equal(rig360.headRadius, rig180.headRadius * 2);
  assert.equal(rig360.torsoLength, rig180.torsoLength * 2);
  assert.equal(rig360.upperArmLength, rig180.upperArmLength * 2);
  assert.equal(rig360.forearmLength, rig180.forearmLength * 2);
  assert.equal(rig360.thighLength, rig180.thighLength * 2);
  assert.equal(rig360.shinLength, rig180.shinLength * 2);
  const b180 = rig180.getLocalBounds();
  const b360 = rig360.getLocalBounds();
  assert.ok(Math.abs(b360.height - b180.height * 2) < 1e-9);
  assert.ok(Math.abs(b360.width - b180.width * 2) < 1e-9);
});

test('StickCharacterRig.jumpTo composes squashStretch, arcMove, followThrough, hitStop, and foley SFX deterministically', () => {
  const tl = new Timeline({ fps: 60 });
  const rig = new StickCharacterRig({ id: 'jumper', x: -300, y: 120 });
  const tag = new Node({ id: 'halo_tag', x: -300, y: 48 });

  rig.jumpTo(tl, { x: 200, y: 120 }, {
    at: 0,
    duration: 0.6,
    anticipationDuration: 0.15,
    landingDuration: 0.15,
    arcHeight: 140,
    ease: 'linear',
    hitStopFrames: 2,
    followThroughNode: tag,
    lagFrames: 4,
  });
  tl.bake();

  // Mid-anticipation (t = 0.075 -> frame ~5): squash scaleY < 1, volume-preserving sx * sy = 1
  tl.evaluateFrame(5);
  assert.ok(rig.scaleY < 1);
  assert.ok(Math.abs(rig.scaleX * rig.scaleY - 1) < 1e-9);

  // Mid-air peak (t = 0.15 + 0.30 = 0.45 -> frame 27): y around 120 - 140 = -20
  tl.evaluateFrame(27);
  assert.ok(Math.abs(rig.x - (-50)) < 1e-6);
  assert.ok(rig.y < 0);
  assert.ok(tag.x < rig.x, 'followThrough tag lags behind airborne rig');

  // hitStop freeze window at tLand = 0.75 (frame 45, 46 held frozen)
  tl.evaluateFrame(45);
  const at45 = { x: rig.x, y: rig.y, sy: rig.scaleY };
  tl.evaluateFrame(46);
  assert.equal(rig.x, at45.x);
  assert.equal(rig.y, at45.y);
  assert.equal(rig.scaleY, at45.sy);

  // Post-landing rest (frame 70)
  tl.evaluateFrame(70);
  assert.ok(Math.abs(rig.x - 200) < 1e-6);
  assert.ok(Math.abs(rig.y - 120) < 1e-6);
  assert.ok(Math.abs(rig.scaleX - 1) < 1e-9 && Math.abs(rig.scaleY - 1) < 1e-9);

  // AudioEventGraph contains tick, whoosh, impact
  const graph = tl.toAudioEventGraph();
  const presets = graph.sfxEvents.map((e) => e.preset);
  assert.ok(presets.includes('tick'));
  assert.ok(presets.includes('whoosh'));
  assert.ok(presets.includes('impact'));
});

test('StickCharacterRig.pushNode physically pushes a real MathExpr with hand IK lock and seek invariance', () => {
  const tl = new Timeline({ fps: 60 });
  const eq = new MathExpr({ id: 'eq', latex: 'E = mc^2', x: 100, y: 20, fontSize: 44 });
  const rig = new StickCharacterRig({ id: 'pusher', x: -300, y: 20 });

  const eqInitBounds = eq.getWorldBounds();
  rig.pushNode(tl, eq, 240, { at: 0.2, duration: 1.0, ease: 'linear' });
  tl.bake();

  // Midpoint (t = 0.7 -> frame 42)
  tl.evaluateFrame(42);
  assert.ok(Math.abs(eq.x - 220) < 1e-6);
  const midWb = eq.getWorldBounds();
  const handRWorldMid = rig.joints.handR.getWorldPosition();
  assert.ok(Math.abs(handRWorldMid.x - midWb.x) < 1.5, 'right hand IK locks onto MathExpr left edge');

  // End (t = 1.2 -> frame 72)
  tl.evaluateFrame(72);
  assert.ok(Math.abs(eq.x - 340) < 1e-6);
  const endWb = eq.getWorldBounds();
  assert.ok(Math.abs(endWb.x - (eqInitBounds.x + 240)) < 1e-6);
  const handLWorldEnd = rig.joints.handL.getWorldPosition();
  assert.ok(Math.abs(handLWorldEnd.x - endWb.x) < 1.5, 'left hand IK locks onto pushed MathExpr edge');

  // Backward seek to frame 0 restores eq and rig completely
  tl.evaluateFrame(0);
  assert.equal(eq.x, 100);
  assert.equal(rig.x, -300);

  // Re-seek to frame 72 produces exact same world state
  tl.evaluateFrame(72);
  assert.ok(Math.abs(eq.x - 340) < 1e-6);

  const presets = tl.toAudioEventGraph().sfxEvents.map((e) => e.preset);
  assert.ok(presets.includes('subDrop'));
  assert.ok(presets.includes('whoosh'));
});

test('StickCharacterRig.climbAxes climbs real Axes via c2pWorld() with rung IK and tick SFX', () => {
  const tl = new Timeline({ fps: 60 });
  const axes = new Axes({
    id: 'plot_axes',
    x: 0,
    y: 0,
    width: 800,
    height: 500,
    xRange: [-4, 4, 1],
    yRange: [0, 10, 2],
  });
  const rig = new StickCharacterRig({ id: 'climber', height: 180 });

  rig.climbAxes(tl, axes, -2, 1, 8, { at: 0, duration: 1.5, rungs: 5, ease: 'linear' });
  tl.bake();

  const startAxisPt = axes.c2pWorld(-2, 1);
  const midAxisPt = axes.c2pWorld(-2, 4.5);
  const endAxisPt = axes.c2pWorld(-2, 8);

  tl.evaluateFrame(0);
  assert.ok(Math.abs(rig.y - startAxisPt.y) < 1e-6);
  assert.ok(Math.abs(rig.joints.handL.getWorldPosition().x - startAxisPt.x) < 3);

  tl.evaluateFrame(45); // t = 0.75 (midpoint)
  assert.ok(Math.abs(rig.y - midAxisPt.y) < 1e-6);

  tl.evaluateFrame(90); // t = 1.5 (top)
  assert.ok(Math.abs(rig.y - endAxisPt.y) < 1e-6);
  assert.ok(rig.y < startAxisPt.y, 'rig climbed upward in Canvas2D -Y');

  // Seek back to 0 and forward to 90
  tl.evaluateFrame(0);
  assert.ok(Math.abs(rig.y - startAxisPt.y) < 1e-6);
  tl.evaluateFrame(90);
  assert.ok(Math.abs(rig.y - endAxisPt.y) < 1e-6);

  const ticks = tl.toAudioEventGraph().sfxEvents.filter((e) => e.preset === 'tick');
  assert.equal(ticks.length, 5);
});

test('StickCharacterRig computes exact local/world/screen bounds and Obsidian Editorial draw() with accentColor gating', () => {
  const rigPlain = new StickCharacterRig({ x: 100, y: 50, showAccentBand: false });
  assert.equal(rigPlain.accentColor, null, 'unused accent band must not consume VisualAuditor accent slot');

  const rigBand = new StickCharacterRig({
    x: 100,
    y: 50,
    showAccentBand: true,
    jointRadius: 3,
  });
  assert.equal(rigBand.accentColor, PALETTE.accentAmber);

  const lb = rigBand.getLocalBounds();
  assert.ok(lb.width > 0 && lb.height > 0);
  assert.equal(Object.is(lb.x, -0), false);
  assert.equal(Object.is(lb.y, -0), false);
  const pts = rigBand.getJointPositions();
  assert.ok(pts.head.y - rigBand.headRadius >= lb.y - 1e-9);
  assert.ok(pts.footR.y <= lb.y + lb.height + 1e-9);

  // World bounds reflect scaling
  rigBand.scaleX = 1.5;
  rigBand.scaleY = 0.8;
  const wb = rigBand.getWorldBounds();
  assert.ok(Math.abs(wb.width - lb.width * 1.5) < 1e-9);
  assert.ok(Math.abs(wb.height - lb.height * 0.8) < 1e-9);

  // Screen bounds reflect Camera centering + zoom
  const cam = new Camera({ x: 100, y: 50, zoom: 2 });
  const sb = rigBand.getScreenBounds(cam, 1920, 1080, 0);
  assert.ok(Math.abs(sb.width - wb.width * 2) < 1e-6);
  assert.ok(Math.abs(sb.height - wb.height * 2) < 1e-6);

  // Drawing executes strokes, head fill, headband, and joint dots cleanly
  const { ctx, ops } = createRecordingCtx();
  rigBand.render(ctx, 0, null);
  const strokes = ops.filter((o) => o[0] === 'stroke');
  assert.ok(strokes.some((s) => s[1] === PALETTE.inkPure));
  assert.ok(strokes.some((s) => s[1] === PALETTE.accentAmber));
  const fills = ops.filter((o) => o[0] === 'fill');
  assert.ok(fills.some((f) => f[1] === PALETTE.bg));

  // Fallback circle drawing when ctx.arc is absent (bezierCurveTo path)
  const { ctx: noArcCtx, ops: noArcOps } = createRecordingCtx();
  delete noArcCtx.arc;
  rigPlain.render(noArcCtx, 0, null);
  assert.equal(noArcOps.filter((o) => o[0] === 'bezierCurveTo').length, 4);

  // attachSfxCues direct string & NFC object cues + pushNode negative deltaX
  const tlSfx = new Timeline({ fps: 60 });
  rigPlain.attachSfxCues(tlSfx, [
    'click',
    { preset: 'chime', time: 0.4, pitch: 1.25, pan: -0.5, label: 'Đa\u0323t'.normalize('NFD') },
  ]);
  const sfxEvs = tlSfx.toAudioEventGraph().sfxEvents;
  assert.equal(sfxEvs.length, 2);
  assert.equal(sfxEvs[0].preset, 'click');
  assert.equal(sfxEvs[1].preset, 'chime');
  assert.equal(sfxEvs[1].pan, -0.5);

  const eqLeft = new MathExpr({ latex: 'a + b', x: 200, y: 0 });
  rigPlain.pushNode(tlSfx, eqLeft, -120, { at: 0.5, duration: 0.5, ease: 'linear' });
  tlSfx.bake();
  tlSfx.evaluateFrame(60); // t = 1.0
  assert.ok(Math.abs(eqLeft.x - 80) < 1e-6);
  assert.equal(rigPlain.facing, -1);
});

test('StickCharacterRig throws loudly on invalid options, poses, limbs, easings, nodes, and foley presets', () => {
  assert.throws(() => new StickCharacterRig({ height: 0 }), RangeError);
  assert.throws(() => new StickCharacterRig({ height: -100 }), RangeError);
  assert.throws(() => new StickCharacterRig({ headRadius: 0 }), RangeError);
  assert.throws(() => new StickCharacterRig({ torsoLength: -1 }), RangeError);
  assert.throws(() => new StickCharacterRig({ pose: 'moonwalk' }), RangeError);

  const rig = new StickCharacterRig();
  const tl = new Timeline({ fps: 60 });
  const group = new Group();

  assert.throws(() => rig.setPose('unknown_pose'), RangeError);
  assert.throws(() => rig.setIkTarget('elbowL', { x: 0, y: 0 }), RangeError);
  assert.throws(() => rig.walkCycle(NaN), RangeError);

  assert.throws(() => rig.jumpTo(null, { x: 0, y: 0 }), TypeError);
  assert.throws(() => rig.jumpTo(tl, { x: NaN, y: 0 }), RangeError);
  assert.throws(() => rig.jumpTo(tl, { x: 10, y: 10 }, { ease: 'not_an_ease' }), /Unknown easing preset/);

  assert.throws(() => rig.pushNode(null, group, 50), TypeError);
  assert.throws(() => rig.pushNode(tl, {}, 50), TypeError);
  assert.throws(() => rig.pushNode(tl, group, Infinity), RangeError);
  assert.throws(() => rig.pushNode(tl, group, 50, { ease: 'bogus_ease' }), /Unknown easing preset/);

  assert.throws(() => rig.climbAxes(null, {}, 0, 0, 1), TypeError);
  assert.throws(() => rig.climbAxes(tl, group, 0, 0, 1), TypeError);
  assert.throws(() => rig.climbAxes(tl, new Axes(), NaN, 0, 1), RangeError);
  assert.throws(() => rig.climbAxes(tl, new Axes(), 0, 0, 1, { ease: 'bad_ease' }), /Unknown easing preset/);

  assert.throws(() => rig.attachSfxCues(null, ['tick']), TypeError);
  assert.throws(() => rig.attachSfxCues(tl, ['not_a_real_foley']), RangeError);
});

test('StickCharacterRig satisfies R5 static purity & anti-bloat constraints', async () => {
  const src = await fs.readFile(path.join(ROOT, 'src', 'primitives', 'stick-character-rig.js'), 'utf8');
  assert.equal(/Math\.random\s*\(/.test(src), false);
  assert.equal(/Date\.now\s*\(/.test(src), false);
  assert.equal(/Georgia/i.test(src), false);
  assert.equal(/from\s+['"]node:/.test(src), false);
  assert.equal(/getBuiltinModule/.test(src), false);
  assert.equal(/src\/(?:render|studio)\/|['"]\.\.\/(?:render|studio)\//.test(src), false);
  assert.equal(/three|webgl|skinnedmesh/i.test(src), false);
});

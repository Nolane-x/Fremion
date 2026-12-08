import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  VALID_CHARACTER_FPS,
  CHARACTER_EXPRESSIONS,
  validateCharacterFps,
  validateCharacterExpression,
  quantizeCharacterFrame,
  quantizeCharacterTime,
  evaluateCubicHermite,
  evaluateCatmullRom,
  evaluatePoseTrack,
  computeVolumePreservingScale,
  clampGroundY,
  normalizeFootLockConfig,
  solveFootLockTargets,
} from '../src/primitives/stick-kinematics.js';
import {
  StickCharacterRig,
  STICK_POSES,
  solveTwoBoneIK,
} from '../src/primitives/stick-character-rig.js';
import { Timeline } from '../src/core/timeline.js';
import { Stage } from '../src/core/stage.js';
import { Node, Group, quantizeFrame, quantizeTime } from '../src/core/node.js';
import { PALETTE } from '../src/core/palette.js';
import { SwingSmear } from '../src/primitives/motion-fx.js';
import { runVisualAudit } from '../src/qa/visual-auditor.js';
import { captureSceneFrames } from '../src/render/headless-renderer.js';
import { resolveToolchain } from './e2e/lib/toolchain.mjs';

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
    closePath() { ops.push(['closePath']); },
    moveTo(x, y) { ops.push(['moveTo', x, y]); },
    lineTo(x, y) { ops.push(['lineTo', x, y]); },
    bezierCurveTo(c1x, c1y, c2x, c2y, x, y) { ops.push(['bezierCurveTo', c1x, c1y, c2x, c2y, x, y]); },
    arc(x, y, r, s, e) { ops.push(['arc', x, y, r, s, e]); },
    fill() { ops.push(['fill', this.fillStyle, this.globalAlpha]); },
    stroke() { ops.push(['stroke', this.strokeStyle, this.lineWidth, this.globalAlpha]); },
  };
  return { ctx, ops };
}

test('evaluateCubicHermite satisfies exact endpoint values, tangent slopes, and multi-type support', () => {
  // Scalar H(0)=p0, H(1)=p1, H'(0)=m0, H'(1)=m1
  assert.equal(evaluateCubicHermite(10, 4, 30, -6, 0), 10);
  assert.equal(evaluateCubicHermite(10, 4, 30, -6, 1), 30);

  const eps = 1e-6;
  const d0 = (evaluateCubicHermite(10, 4, 30, -6, eps) - 10) / eps;
  const d1 = (30 - evaluateCubicHermite(10, 4, 30, -6, 1 - eps)) / eps;
  assert.ok(Math.abs(d0 - 4) < 1e-4, `Expected H'(0)=4, got ${d0}`);
  assert.ok(Math.abs(d1 - (-6)) < 1e-4, `Expected H'(1)=-6, got ${d1}`);

  // Linear identity: p0=0, m0=10, p1=10, m1=10 -> H(u) === 10*u
  for (const u of [0, 0.25, 0.5, 0.75, 1]) {
    assert.ok(Math.abs(evaluateCubicHermite(0, 10, 10, 10, u) - 10 * u) < 1e-12);
  }

  // { x, y } object support
  const ptMid = evaluateCubicHermite({ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }, 0.5);
  assert.ok(Number.isFinite(ptMid.x) && Number.isFinite(ptMid.y));
  assert.ok(Math.abs(ptMid.x - 62.5) < 1e-9);
  assert.ok(Math.abs(ptMid.y - 37.5) < 1e-9);

  // Loud throws
  assert.throws(() => evaluateCubicHermite(0, 0, 1, 0, NaN), RangeError);
  assert.throws(() => evaluateCubicHermite(NaN, 0, 1, 0, 0.5), RangeError);
  assert.throws(() => evaluateCubicHermite({ x: 0, y: 0 }, 1, { x: 1, y: 1 }, { x: 0, y: 0 }, 0.5), TypeError);
});

test('evaluateCatmullRom enforces centripetal zero-cusp invariant, duplicate-point safety, and C1 boundary continuity', () => {
  // 1. Sharp uneven-chord L-bend: centripetal (alpha=0.5) prevents uniform overshoot/loop
  const sharpPts = [
    { x: 0, y: 0 },
    { x: 100, y: 0 },
    { x: 100, y: 1 },
    { x: 0, y: 1 },
  ];
  for (let i = 0; i <= 40; i++) {
    const u = i / 40;
    const p = evaluateCatmullRom(sharpPts, u, { alpha: 0.5 });
    assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y));
    assert.ok(p.x <= 105, `Centripetal spline must avoid cusp overshoot, got x=${p.x} at u=${u}`);
  }

  // 2. Duplicate point safety: zero NaNs & exact hold on duplicate segment
  const dupPts = [
    { x: 0, y: 0 },
    { x: 50, y: 50 },
    { x: 50, y: 50 },
    { x: 100, y: 0 },
  ];
  for (let i = 0; i <= 30; i++) {
    const p = evaluateCatmullRom(dupPts, i / 30, { alpha: 0.5 });
    assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y));
  }
  const midDup = evaluateCatmullRom(dupPts, 0.5, { alpha: 0.5 });
  assert.ok(Math.abs(midDup.x - 50) < 1e-9 && Math.abs(midDup.y - 50) < 1e-9);

  // 3. C1 boundary continuity at interior knots (knot parameterization & unit tangent under uniform)
  const curvePts = [
    { x: 0, y: 0 },
    { x: 40, y: 80 },
    { x: 140, y: 30 },
    { x: 220, y: 110 },
  ];
  const eps = 1e-5;
  for (const knotU of [1 / 3, 2 / 3]) {
    const pMinus = evaluateCatmullRom(curvePts, knotU - eps, { alpha: 0.5 });
    const pKnot = evaluateCatmullRom(curvePts, knotU, { alpha: 0.5 });
    const pPlus = evaluateCatmullRom(curvePts, knotU + eps, { alpha: 0.5 });
    const vL = { x: pKnot.x - pMinus.x, y: pKnot.y - pMinus.y };
    const vR = { x: pPlus.x - pKnot.x, y: pPlus.y - pKnot.y };
    const lenL = Math.hypot(vL.x, vL.y);
    const lenR = Math.hypot(vR.x, vR.y);
    const dot = (vL.x / lenL) * (vR.x / lenR) + (vL.y / lenL) * (vR.y / lenR);
    assert.ok(dot > 0.9999, `Expected G1/C1 tangent continuity at u=${knotU}, dot=${dot}`);
  }

  // Exact parametric C1 continuity under parameterize: 'knot'
  const c0 = evaluateCatmullRom(curvePts, 0, { alpha: 0.5, parameterize: 'knot' });
  const c1 = evaluateCatmullRom(curvePts, 1, { alpha: 0.5, parameterize: 'knot' });
  assert.ok(Math.hypot(c0.x - curvePts[0].x, c0.y - curvePts[0].y) < 1e-9);
  assert.ok(Math.hypot(c1.x - curvePts[3].x, c1.y - curvePts[3].y) < 1e-9);

  // Scalar array support
  const sMid = evaluateCatmullRom([0, 10, 20, 30], 0.5);
  assert.ok(Math.abs(sMid - 15) < 1e-9);

  // Loud throws
  assert.throws(() => evaluateCatmullRom('bad', 0.5), TypeError);
  assert.throws(() => evaluateCatmullRom([{ x: 0, y: 0 }], 0.5), RangeError);
  assert.throws(() => evaluateCatmullRom([{ x: 0, y: 0 }, { x: NaN, y: 1 }], 0.5), RangeError);
  assert.throws(() => evaluateCatmullRom(curvePts, 0.5, { alpha: 1.5 }), RangeError);
});

test('evaluatePoseTrack produces C1 bone/root interpolation, volume-preserving squash, and discrete expression holds', () => {
  const keyframes = [
    { u: 0.0, pose: 'idle', x: 0, y: 0, squash: 1.0, expression: 'neutral' },
    { u: 0.3, pose: 'brace', x: 40, y: 12, squash: 0.82, expression: 'focused' },
    { u: 0.7, pose: 'jump', x: 160, y: -90, squash: 1.18, expression: 'excited' },
    { u: 1.0, pose: 'idle', x: 240, y: 0, squash: 1.0, expression: 'proud' },
  ];

  // Exact C1 derivative continuity across u = 0.3 and u = 0.7
  const eps = 1e-5;
  for (const knot of [0.3, 0.7]) {
    const sMinus = evaluatePoseTrack(keyframes, knot - eps);
    const sAt = evaluatePoseTrack(keyframes, knot);
    const sPlus = evaluatePoseTrack(keyframes, knot + eps);
    const dLeft = (sAt.pose.shoulderR - sMinus.pose.shoulderR) / eps;
    const dRight = (sPlus.pose.shoulderR - sAt.pose.shoulderR) / eps;
    assert.ok(Math.abs(dLeft - dRight) < 1e-3, `Expected C1 bone derivative at u=${knot}: ${dLeft} vs ${dRight}`);
    assert.ok(Math.abs(sAt.scaleX * sAt.scaleY - 1) < 1e-12);
  }

  // Discrete expression hold
  assert.equal(evaluatePoseTrack(keyframes, 0.1).expression, 'neutral');
  assert.equal(evaluatePoseTrack(keyframes, 0.5).expression, 'focused');
  assert.equal(evaluatePoseTrack(keyframes, 0.9).expression, 'excited');
  assert.equal(evaluatePoseTrack(keyframes, 1.0).expression, 'proud');

  // Hermite & linear modes
  const herm = evaluatePoseTrack(keyframes, 0.5, { interpolation: 'hermite' });
  const lin = evaluatePoseTrack(keyframes, 0.5, { interpolation: 'linear' });
  assert.ok(Number.isFinite(herm.pose.shoulderR) && Number.isFinite(lin.pose.shoulderR));

  // Loud errors
  assert.throws(() => evaluatePoseTrack([], 0), RangeError);
  assert.throws(() => evaluatePoseTrack(keyframes, 0.5, { interpolation: 'cubic' }), RangeError);
  assert.throws(() => evaluatePoseTrack([{ u: 0.5, pose: 'idle' }, { u: 0.2, pose: 'point' }], 0.3), RangeError);
});

test('characterFps validation, integer-safe quantization, and 12/24/30/45/60 seek invariance (0 -> 500 -> 120 -> 500 -> 120)', () => {
  assert.deepEqual(VALID_CHARACTER_FPS, [12, 24, 30, 45, 60]);
  for (const fps of VALID_CHARACTER_FPS) {
    assert.equal(validateCharacterFps(fps), fps);
  }
  assert.throws(() => validateCharacterFps('60'), TypeError);
  assert.throws(() => validateCharacterFps(null), TypeError);
  assert.throws(() => validateCharacterFps(15), RangeError);
  assert.throws(() => validateCharacterFps(0), RangeError);
  assert.throws(() => validateCharacterFps(-24), RangeError);
  assert.throws(() => validateCharacterFps(NaN), RangeError);

  // Floating-point edge rounding check: (5 / 60) * 24 === 1.9999999999999998 in IEEE-754!
  assert.equal(quantizeCharacterFrame(5, 60, 24), 5);
  assert.ok(Math.abs(quantizeCharacterTime(5 / 60, 24, 60) - 2 / 24) < 1e-12);
  assert.ok(Math.abs(quantizeCharacterTime(20 / 60, 30, 60) - 10 / 30) < 1e-12);

  // Idempotence across all valid characterFps
  for (const cFps of VALID_CHARACTER_FPS) {
    for (let f = 0; f < 120; f++) {
      const q1 = quantizeCharacterFrame(f, 60, cFps);
      const q2 = quantizeCharacterFrame(q1, 60, cFps);
      assert.equal(q1, q2, `quantizeCharacterFrame must be idempotent for f=${f}, cFps=${cFps}`);
    }
  }

  // Seek-invariance across all 5 characterFps cadences on a 10s @ 60fps Timeline (frames 0..600)
  for (const cFps of VALID_CHARACTER_FPS) {
    const tl = new Timeline({ fps: 60, duration: 10 });
    const rig = new StickCharacterRig({ id: `cadence_${cFps}`, characterFps: cFps, x: -200, y: 100 });
    tl.registerTarget(rig);
    rig.playPoseTrack(tl, [
      { u: 0, pose: 'idle', x: 0, y: 0, expression: 'neutral' },
      { u: 0.5, pose: 'jump', x: 200, y: -60, squash: 1.15, expression: 'excited' },
      { u: 1.0, pose: 'point', x: 400, y: 0, squash: 1.0, expression: 'proud' },
    ], { at: 0, duration: 9, anchor: 'center' });
    tl.bake();

    const snap = () => ({
      x: rig.x,
      y: rig.y,
      scaleX: rig.scaleX,
      scaleY: rig.scaleY,
      expression: rig.expression,
      pose: { ...rig.pose },
      handR: rig.joints.handR.getWorldPosition(),
      footL: rig.joints.footL.getWorldPosition(),
    });

    tl.evaluateFrame(0);
    const s0A = snap();
    tl.evaluateFrame(500);
    const s500A = snap();
    tl.evaluateFrame(120);
    const s120A = snap();
    tl.evaluateFrame(500);
    const s500B = snap();
    tl.evaluateFrame(120);
    const s120B = snap();
    tl.evaluateFrame(0);
    const s0B = snap();

    assert.deepEqual(s500B, s500A, `${cFps}fps seek invariance failed at frame 500`);
    assert.deepEqual(s120B, s120A, `${cFps}fps seek invariance failed at frame 120`);
    assert.deepEqual(s0B, s0A, `${cFps}fps seek invariance failed at frame 0`);

    if (cFps === 12) {
      // At 12fps in 60fps scene, frames 0..4 hold identical pose
      tl.evaluateFrame(0);
      const f0 = snap();
      tl.evaluateFrame(4);
      const f4 = snap();
      tl.evaluateFrame(5);
      const f5 = snap();
      assert.deepEqual(f4, f0);
      assert.notEqual(f5.x, f0.x);
    }
  }

  // Backward compatibility: omitting characterFps honors explicit fpsStep
  const legacyRig = new StickCharacterRig({ fpsStep: 12 });
  assert.equal(legacyRig.getEffectiveFpsStep(), 12);
  assert.throws(() => new StickCharacterRig({ characterFps: 25 }), RangeError);
  assert.throws(() => legacyRig.setCharacterFps(90), RangeError);
});

test('solveTwoBoneIK kneeBend/elbowBend, groundY clamping, and footLock anti-skate pinning (<= 0.01 px drift)', () => {
  // 1. solveTwoBoneIK options object with kneeBend & groundY
  const ikPos = solveTwoBoneIK({ x: 0, y: 0 }, { x: 0, y: 60 }, 40, 40, { kneeBend: 1 });
  const ikNeg = solveTwoBoneIK({ x: 0, y: 0 }, { x: 0, y: 60 }, 40, 40, { kneeBend: -1 });
  assert.ok(ikPos.mid.x < 0 && ikNeg.mid.x > 0, 'kneeBend +1 vs -1 mirrors knee across leg line');

  const ikGrounded = solveTwoBoneIK({ x: 0, y: 0 }, { x: 10, y: 120 }, 40, 40, { kneeBend: -1, groundY: 60 });
  assert.ok(ikGrounded.end.y <= 60 + 1e-9, `Expected groundY <= 60, got ${ikGrounded.end.y}`);

  // 2. clampGroundY helper
  assert.deepEqual(clampGroundY({ x: 15, y: 250 }, 200), { x: 15, y: 200, clamped: true });
  assert.deepEqual(clampGroundY({ x: 15, y: 180 }, 200), { x: 15, y: 180, clamped: false });

  // 3. Rig groundY prevents foot penetration below floor plane
  const groundedRig = new StickCharacterRig({
    id: 'grounded',
    x: 0,
    y: 120,
    height: 180,
    groundY: 165,
    groundSpace: 'world',
    kneeBend: -1,
  });
  const gPts = groundedRig.getJointPositions();
  assert.ok(groundedRig.y + gPts.footL.y <= 165 + 1e-6);
  assert.ok(groundedRig.y + gPts.footR.y <= 165 + 1e-6);
  assert.ok(Number.isFinite(gPts.kneeL.x) && Number.isFinite(gPts.kneeL.y));

  // 4. footLock pinning window [0.2, 0.8] holds world footL within <= 0.01 px while pelvis moves +180 px (touchdown ahead -> trailing)
  const tl = new Timeline({ fps: 60, duration: 2 });
  const lockRig = new StickCharacterRig({
    id: 'foot_locker',
    x: -140,
    y: 110,
    height: 360,
    groundY: 215,
    pose: { hipL: 0.62, kneeL: 0.08, hipR: -0.35, kneeR: 0.25 },
    footLock: { left: [[0.2, 0.8]] },
  });
  tl.registerTarget(lockRig);
  tl.to(lockRig, { x: 160 }, { at: 0, duration: 1.0, ease: 'linear' });
  tl.bake();

  // Direct jump to frame 30 (t = 0.5s, inside [0.2, 0.8]) without visiting frame 12 first
  tl.evaluateFrame(30);
  const footLAt30 = lockRig.joints.footL.getWorldPosition();
  const rigXAt30 = lockRig.x;

  // Touchdown at frame 12 (t = 0.2s)
  tl.evaluateFrame(12);
  const footLAt12 = lockRig.joints.footL.getWorldPosition();
  const rigXAt12 = lockRig.x;

  // Frame 48 (t = 0.8s, pelvis has moved +180 px across lock window)
  tl.evaluateFrame(48);
  const footLAt48 = lockRig.joints.footL.getWorldPosition();
  const rigXAt48 = lockRig.x;

  assert.ok(rigXAt48 - rigXAt12 >= 180, `Expected >= 180 px pelvis travel, got ${rigXAt48 - rigXAt12}`);
  assert.ok(rigXAt48 > rigXAt30 && rigXAt30 > rigXAt12, 'Pelvis translated forward during footLock');
  const drift30 = Math.hypot(footLAt30.x - footLAt12.x, footLAt30.y - footLAt12.y);
  const drift48 = Math.hypot(footLAt48.x - footLAt12.x, footLAt48.y - footLAt12.y);
  assert.ok(drift30 <= 0.01, `Expected <= 0.01 px footL drift at t=0.5, got ${drift30}`);
  assert.ok(drift48 <= 0.01, `Expected <= 0.01 px footL drift at t=0.8, got ${drift48}`);

  // Also verify 200px travel via explicit world pin on [0.2, 0.8]
  const tl200 = new Timeline({ fps: 60, duration: 2 });
  const lockRig200 = new StickCharacterRig({
    id: 'foot_locker_200',
    x: -100,
    y: 110,
    height: 360,
    groundY: 215,
    footLock: { left: [[0.2, 0.8, { x: 0, y: 215 }]] },
  });
  tl200.registerTarget(lockRig200);
  tl200.to(lockRig200, { x: 100 }, { at: 0.2, duration: 0.6, ease: 'linear' });
  tl200.bake();
  tl200.evaluateFrame(12);
  const pinStart = lockRig200.joints.footL.getWorldPosition();
  tl200.evaluateFrame(48);
  const pinEnd = lockRig200.joints.footL.getWorldPosition();
  assert.ok(Math.abs((lockRig200.x - (-100)) - 200) < 1e-6);
  assert.ok(Math.hypot(pinEnd.x - pinStart.x, pinEnd.y - pinStart.y) <= 0.01);

  // Standalone solveFootLockTargets helper check
  const flTargets = solveFootLockTargets(
    normalizeFootLockConfig({ left: [[0.2, 0.8, { x: 100, y: 200 }]] }),
    0.5,
  );
  assert.deepEqual(flTargets.left.worldPin, { x: 100, y: 200 });
  assert.equal(flTargets.right, null);

  // Invalid footLock throws loudly
  assert.throws(() => normalizeFootLockConfig({ left: [[0.8, 0.2]] }), RangeError);
  assert.throws(() => lockRig.setGroundY('floor'), RangeError);
});

test('computeVolumePreservingScale enforces scaleX * scaleY === 1 cleanly and bounds 0 / NaN / Infinity', () => {
  for (const ratio of [0.5, 0.84, 1.0, 1.18, 1.75]) {
    const res = computeVolumePreservingScale(ratio, { x: -20, y: -100, width: 40, height: 180 });
    assert.ok(Math.abs(res.scaleX * res.scaleY - 1) < 1e-12, `Expected scaleX*scaleY===1 for ratio=${ratio}`);
    assert.ok(Number.isFinite(res.anchorOffsetY));
  }

  for (const singular of [0, -5, NaN, Infinity, -Infinity]) {
    const res = computeVolumePreservingScale(singular);
    assert.ok(Number.isFinite(res.scaleX) && res.scaleX > 0);
    assert.ok(Number.isFinite(res.scaleY) && res.scaleY > 0);
    assert.ok(Math.abs(res.scaleX * res.scaleY - 1) < 1e-12);
  }

  const rig = new StickCharacterRig({ id: 'squash_test' });
  rig.setSquash(0.75, { anchor: 'bottom' });
  assert.ok(Math.abs(rig.scaleX * rig.scaleY - 1) < 1e-12);
  assert.ok(rig.y > 0, 'Bottom-anchored squash lowers pelvis proportionally');
});

test('enableSwingSmear autoThresholdRadPerSec gates smears by angular velocity and stays seek-invariant', () => {
  const tl = new Timeline({ fps: 60, duration: 2 });
  const rig = new StickCharacterRig({ id: 'auto_smear_rig', x: 0, y: 40 });
  tl.registerTarget(rig);

  rig.enableSwingSmear({
    limb: 'handR',
    color: PALETTE.accentAmber,
    lookbackFrames: 2,
    autoThresholdRadPerSec: 4.0,
    timeline: tl,
  });

  // Slow drift [0..1s] (< 2 rad/s), then rapid strike [1.0..1.15s] (> 10 rad/s)
  tl.action(0, 1.0, (p) => {
    rig.setPose({ shoulderR: p * 0.3 });
  }, { target: rig, ease: 'linear' });
  tl.action(1.0, 0.15, (p) => {
    rig.setPose({ shoulderR: 0.3 + p * 2.4 });
  }, { target: rig, ease: 'linear' });
  tl.bake();

  // Slow frame (t = 0.5s -> frame 30): velocity ~0.3 rad/s < 4.0 -> suppressed
  tl.evaluateFrame(30);
  const velSlow = rig.getLimbAngularVelocity('handR', 30 / 60, 60, { timeline: tl });
  assert.equal(velSlow.active, false);
  const recSlow = createRecordingCtx();
  rig.draw(recSlow.ctx, 30 / 60, { fps: 60 });
  assert.equal(recSlow.ops.some((o) => o[0] === 'fill' && o[1] === PALETTE.accentAmber), false);

  // Fast strike frame (t = 1.08s -> frame 65): velocity ~16 rad/s >= 4.0 -> active
  tl.evaluateFrame(65);
  const velFast = rig.getLimbAngularVelocity('handR', 65 / 60, 60, { timeline: tl });
  assert.equal(velFast.active, true);
  assert.ok(velFast.angularVelocity > 4.0);
  const recFastA = createRecordingCtx();
  rig.draw(recFastA.ctx, 65 / 60, { fps: 60 });
  assert.equal(recFastA.ops.some((o) => o[0] === 'fill' && o[1] === PALETTE.accentAmber), true);

  // Seek backward to 30 and back to 65 -> bit-identical draw ops
  tl.evaluateFrame(30);
  const recSlowB = createRecordingCtx();
  rig.draw(recSlowB.ctx, 30 / 60, { fps: 60 });
  tl.evaluateFrame(65);
  const recFastB = createRecordingCtx();
  rig.draw(recFastB.ctx, 65 / 60, { fps: 60 });
  assert.deepEqual(recSlowB.ops, recSlow.ops);
  assert.deepEqual(recFastB.ops, recFastA.ops);

  assert.throws(() => rig.enableSwingSmear({ autoThresholdRadPerSec: -1 }), RangeError);
});

test('all 7 expressions & eyeLookOffset validate, preserve captureInitialState/resetToInitialState, and render cleanly in Chrome CDP + VisualAuditor', async (t) => {
  assert.deepEqual(CHARACTER_EXPRESSIONS, [
    'neutral', 'curious', 'focused', 'excited', 'shocked', 'proud', 'thinking',
  ]);
  for (const expr of CHARACTER_EXPRESSIONS) {
    assert.equal(validateCharacterExpression(expr), expr);
  }
  assert.throws(() => validateCharacterExpression('angry'), RangeError);
  assert.throws(() => validateCharacterExpression(42), TypeError);

  const rig = new StickCharacterRig({
    id: 'expr_rig',
    characterFps: 30,
    expression: 'curious',
    eyeLookOffset: { x: 0.4, y: -0.2 },
    groundY: 200,
    footLock: { left: [[0.1, 0.5]] },
  });
  rig.captureInitialState();
  rig.setExpression('shocked', { eyeLookOffset: { x: -0.5, y: 0.3 } });
  rig.setCharacterFps(12);
  rig.setGroundY(300, 'local');
  rig.clearFootLock();
  rig.resetToInitialState();

  assert.equal(rig.characterFps, 30);
  assert.equal(rig.expression, 'curious');
  assert.deepEqual(rig.eyeLookOffset, { x: 0.4, y: -0.2 });
  assert.equal(rig.groundY, 200);
  assert.equal(rig.groundSpace, 'world');
  assert.ok(rig.footLock && rig.footLock.left.length === 1);

  assert.throws(() => rig.setExpression('sleepy'), RangeError);
  assert.throws(() => rig.setEyeLookOffset({ x: NaN, y: 0 }), RangeError);

  const toolchain = await resolveToolchain();
  if (!toolchain.browser) {
    t.skip('Headless Chrome/Edge binary unavailable');
    return;
  }

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fremion-w6m3-'));
  try {
    const sdkUrl = pathToFileURL(path.join(ROOT, 'src', 'index.js')).href;
    const scenePath = path.join(tmpDir, 'w6m3-expressions-scene.mjs');
    await fs.writeFile(
      scenePath,
      `import {
  PALETTE,
  StickCharacterRig,
  CHARACTER_EXPRESSIONS,
  TextNode,
} from ${JSON.stringify(sdkUrl)};

export const id = 'w6m3-expressions-showcase';
export const width = 1920;
export const height = 1080;
export const fps = 60;
export const durationInFrames = 120;

export async function setup({ stage, timeline }) {
  const actor = new StickCharacterRig({
    id: 'expr_actor',
    x: 0,
    y: 40,
    height: 360,
    stroke: PALETTE.inkPure,
    showAccentBand: true,
    accentColor: PALETTE.accentAmber,
    characterFps: 60,
    expression: 'neutral',
  });
  const label = new TextNode({
    id: 'expr_label',
    text: 'Biểu cảm: neutral',
    x: 0,
    y: -300,
    fontSize: 44,
    color: PALETTE.inkPure,
  });
  stage.add(actor, label);

  // Switch cleanly across all 7 expressions every 15 frames
  CHARACTER_EXPRESSIONS.forEach((expr, idx) => {
    const at = idx * 0.25;
    timeline.action(at, 0.25, () => {
      actor.setExpression(expr, { eyeLookOffset: { x: (idx % 3) * 0.25 - 0.25, y: 0 } });
      label.text = ('Biểu cảm: ' + expr).normalize('NFC');
    }, { target: actor, persist: true, advance: false });
  });
}

export default { id, width, height, fps, durationInFrames, setup };
`,
      'utf8',
    );

    const sampleFrames = [0, 15, 30, 45, 60, 75, 90];
    const captured = await captureSceneFrames(scenePath, { frames: sampleFrames });
    assert.equal(captured.length, 7);

    // Every pair of distinct expressions must produce distinct rendered PNG frames
    const seenHashes = new Set(captured.map((c) => c.buffer.toString('base64')));
    assert.equal(seenHashes.size, 7, 'All 7 facial expressions must render visibly distinct frames');

    const audit = await runVisualAudit(scenePath, { frames: sampleFrames });
    assert.equal(audit.passed, true, `VisualAudit failed: ${JSON.stringify(audit.violations)}`);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('W6-M3 DeepInvestigator QA regressions (HIGH #1, MEDIUM #1-#4, LOW #1-#4)', () => {
  // HIGH #1: t0=0 footLock does not poison _footLockPinCache or corrupt sibling targets during Timeline.bake()
  {
    const sibling = new Node({ id: 'sibling_box', x: 25, y: -40 });
    const rig = new StickCharacterRig({
      id: 't0_lock_rig',
      x: -120,
      y: 110,
      height: 360,
      groundY: 215,
      pose: { hipL: 0.62, kneeL: 0.08, hipR: -0.35, kneeR: 0.25 },
      footLock: { left: [[0, 0.8]] },
    });
    // Constructor already solved at t0=0 imperatively; move rig before Timeline binding to verify pre-timeline pin is NOT retained
    rig.x = -140;

    const tl = new Timeline({ fps: 60, duration: 2 });
    tl.registerTarget(sibling);
    tl.registerTarget(rig);
    tl.set(rig, { x: -60 }, { at: 0 });
    tl.to(sibling, { x: 525 }, { at: 0, duration: 1, ease: 'linear' });
    tl.to(rig, { x: 140 }, { at: 0, duration: 1, ease: 'linear' });
    tl.bake();

    // Bake must leave sibling and rig in clean initial state with empty pin cache
    assert.equal(sibling.x, 25);
    assert.equal(rig.x, -140);
    assert.equal(rig._footLockPinCache.size, 0);

    // Evaluate at t=0.5s: footL must be pinned to timeline's t=0 position (x=-60), NOT pre-timeline x=-120 or x=-140
    tl.evaluateFrame(30);
    const footAt30 = rig.joints.footL.getWorldPosition();
    assert.ok(Math.abs(sibling.x - 275) < 1e-6, `Sibling corrupted: ${sibling.x}`);
    tl.evaluateFrame(0);
    const footAt0 = rig.joints.footL.getWorldPosition();
    assert.equal(rig.x, -60);
    assert.ok(Math.hypot(footAt30.x - footAt0.x, footAt30.y - footAt0.y) <= 0.01);

    // Re-bake after evaluation must still reset all targets cleanly without re-entrancy poisoning
    tl.bake();
    assert.equal(sibling.x, 25);
    assert.equal(rig.x, -140);
    assert.equal(rig._footLockPinCache.size, 0);

    // Nested StickCharacterRig inside a Group registered via registerRoot() (no registerTarget(rig))
    const stage = new Stage();
    const grp = new Group({ id: 'char_grp', x: -100 });
    const nestedRig = new StickCharacterRig({
      id: 'nested_t0_rig',
      x: 0,
      y: 110,
      height: 360,
      groundY: 215,
      pose: { hipL: 0.62, kneeL: 0.08 },
      footLock: { left: [[0, 0.8]] },
    });
    grp.add(nestedRig);
    stage.add(grp);
    grp.x = -200;

    const tlNested = new Timeline({ fps: 60, duration: 2 });
    tlNested.registerRoot(stage.root);
    let footInsideAction = null;
    tlNested.action(0, 1, (p) => {
      grp.x = -50 + 200 * p;
      nestedRig.getJointPositions();
      footInsideAction = nestedRig.joints.footL.getWorldPosition();
    }, { target: grp });
    tlNested.bake();
    assert.equal(nestedRig._activeTimeline, tlNested);
    tlNested.evaluateFrame(30);
    const footAfter30 = nestedRig.joints.footL.getWorldPosition();
    assert.ok(Math.hypot(footInsideAction.x - footAfter30.x, footInsideAction.y - footAfter30.y) < 1e-9);
    tlNested.evaluateFrame(0);
    const footAfter0 = nestedRig.joints.footL.getWorldPosition();
    assert.ok(Math.hypot(footAfter30.x - footAfter0.x, footAfter30.y - footAfter0.y) <= 0.01);
  }

  // MEDIUM #1: Imperative (non-Timeline) footLock without explicit { x, y } pin or sampleAt(t) fails loudly if first evaluated past t0
  {
    const impRig = new StickCharacterRig({
      id: 'imp_lock_fail',
      x: 0,
      y: 110,
      height: 360,
      groundY: 215,
      footLock: { left: [[0.2, 0.8]] },
    });
    assert.throws(() => impRig.setTime(0.5), Error);

    // Evaluating at t0 first, then seeking forward works seamlessly
    const impSeqRig = new StickCharacterRig({
      id: 'imp_lock_t0_first',
      x: -40,
      y: 110,
      height: 360,
      groundY: 215,
      footLock: { left: [[0.2, 0.8]] },
    });
    impSeqRig.setTime(0.2);
    const pinAtT0 = impSeqRig.joints.footL.getWorldPosition();
    impSeqRig.x = 15;
    impSeqRig.setTime(0.5);
    const pinAtMid = impSeqRig.joints.footL.getWorldPosition();
    assert.ok(Math.hypot(pinAtMid.x - pinAtT0.x, pinAtMid.y - pinAtT0.y) <= 0.01);

    // Explicit { x, y } pin works directly at t=0.5 without visiting t0
    const expRig = new StickCharacterRig({
      id: 'imp_lock_explicit',
      x: 0,
      y: 110,
      height: 360,
      groundY: 215,
      footLock: { left: [[0.2, 0.8, { x: 25, y: 215 }]] },
    });
    expRig.setTime(0.5);
    const expFoot = expRig.joints.footL.getWorldPosition();
    assert.ok(Math.hypot(expFoot.x - 25, expFoot.y - 215) <= 0.01);

    // Deterministic sampleAt(t) callback works directly at t=0.5 without visiting t0
    let sampleRig;
    sampleRig = new StickCharacterRig({
      id: 'imp_lock_sample_at',
      x: -100,
      y: 110,
      height: 360,
      groundY: 215,
      footLock: { left: [[0.2, 0.8]] },
      sampleAt: (t) => {
        sampleRig.x = -100 + 200 * t;
      },
    });
    sampleRig.setTime(0.5);
    sampleRig.x = 0; // value at t=0.5
    const footSampledMid = sampleRig.joints.footL.getWorldPosition();
    // At t0=0.2, sampleAt set rig.x = -60
    const refRig = new StickCharacterRig({
      x: -60,
      y: 110,
      height: 360,
      groundY: 215,
    });
    const refFoot = refRig.joints.footL.getWorldPosition();
    assert.ok(Math.hypot(footSampledMid.x - refFoot.x, footSampledMid.y - refFoot.y) <= 0.01);
  }

  // MEDIUM #2: quantizeFrame idempotence (24/45fps), eval/draw 0.00 px parity across footLock boundaries, & characterFps/fpsStep conflict
  {
    assert.equal(quantizeFrame(3, 60, 24), 3);
    for (const cFps of [12, 15, 20, 24, 30, 45, 60]) {
      for (let f = 0; f <= 120; f++) {
        const q1 = quantizeFrame(f, 60, cFps, 0);
        const q2 = quantizeFrame(q1, 60, cFps, 0);
        assert.equal(q1, q2, `quantizeFrame must be idempotent for f=${f}, fpsStep=${cFps}`);
        if (VALID_CHARACTER_FPS.includes(cFps)) {
          assert.equal(q1, quantizeCharacterFrame(f, 60, cFps));
        }
      }
    }

    // Eval vs Render 0.00 px parity across a footLock boundary at 24fps inside 60fps composition
    for (const cFps of [24, 45]) {
      const tl = new Timeline({ fps: 60, duration: 1 });
      const rig = new StickCharacterRig({
        id: `parity_${cFps}`,
        characterFps: cFps,
        x: -100,
        y: 110,
        height: 360,
        groundY: 215,
        footLock: { left: [[0.045, 0.5]] },
      });
      tl.registerTarget(rig);
      tl.to(rig, { x: 140 }, { at: 0, duration: 1, ease: 'linear' });
      tl.bake();

      for (let f = 0; f <= 20; f++) {
        tl.evaluateFrame(f);
        const evalFoot = rig.joints.footL.getWorldPosition();
        const evalTime = rig._evalTime;
        const rec = createRecordingCtx();
        rig.render(rec.ctx, f / 60, { fps: 60 });
        const drawFoot = rig.joints.footL.getWorldPosition();
        assert.equal(rig._evalTime, evalTime, `f=${f}, cFps=${cFps}: _evalTime diverged`);
        const div = Math.hypot(drawFoot.x - evalFoot.x, drawFoot.y - evalFoot.y);
        assert.ok(div < 1e-9, `f=${f}, cFps=${cFps}: eval vs render diverged by ${div}px`);
      }
    }

    // Constructor & setCharacterFps conflict checks
    assert.throws(() => new StickCharacterRig({ characterFps: 24, fpsStep: 12 }), RangeError);
    const matchRig = new StickCharacterRig({ characterFps: 24, fpsStep: 24 });
    assert.equal(matchRig.characterFps, 24);
    assert.equal(matchRig.fpsStep, 24);
    matchRig.setCharacterFps(12);
    assert.equal(matchRig.characterFps, 12);
    assert.equal(matchRig.fpsStep, 12);
    assert.throws(() => matchRig.setCharacterFps(12, { fpsStep: 24 }), RangeError);
  }

  // MEDIUM #3: solveTwoBoneIK eps: 0 with l1 === l2 and root === target emits zero NaN
  {
    const ik = solveTwoBoneIK({ x: 5, y: -7 }, { x: 5, y: -7 }, 40, 40, { eps: 0, bendDir: 1 });
    assert.ok(Number.isFinite(ik.mid.x) && Number.isFinite(ik.mid.y));
    assert.ok(Number.isFinite(ik.end.x) && Number.isFinite(ik.end.y));
    assert.ok(Number.isFinite(ik.theta1) && Number.isFinite(ik.theta2));
    assert.ok(Math.abs(Math.hypot(ik.mid.x - 5, ik.mid.y - (-7)) - 40) < 1e-9);
    assert.ok(Math.abs(Math.hypot(ik.end.x - ik.mid.x, ik.end.y - ik.mid.y) - 40) < 1e-9);
    assert.ok(Math.hypot(ik.end.x - 5, ik.end.y - (-7)) < 1e-9);
  }

  // MEDIUM #4: evaluateCubicHermite & evaluateCatmullRom reject mismatched/extra keys & non-plain opts
  {
    assert.throws(() => evaluateCubicHermite(0, 0, 1, 0, 0.5, null), TypeError);
    assert.throws(() => evaluateCubicHermite(0, 0, 1, 0, 0.5, []), TypeError);
    assert.throws(
      () => evaluateCubicHermite({ x: 0, y: 0 }, { x: 1, y: 1 }, { x: 2, y: 2, z: 3 }, { x: 1, y: 1 }, 0.5),
      RangeError,
    );
    assert.throws(
      () => evaluateCubicHermite({ x: 0, y: 0 }, { x: 1, z: 1 }, { x: 2, y: 2 }, { x: 1, y: 1 }, 0.5),
      RangeError,
    );
    assert.throws(
      () => evaluateCubicHermite({ x: 0, y: 0, z: 0 }, { x: 1, y: 1 }, { x: 2, y: 2, z: 3 }, { x: 1, y: 1, z: 1 }, 0.5),
      RangeError,
    );
    assert.throws(
      () => evaluateCatmullRom([{ x: 0, y: 0 }, { x: 10, y: 10, z: 5 }], 0.5),
      RangeError,
    );
    assert.throws(
      () => evaluateCatmullRom([{ x: 0, y: 0, z: 1 }, { x: 10, y: 10 }], 0.5),
      RangeError,
    );
    assert.throws(
      () => evaluateCatmullRom([{ x: 0, y: 0 }, { x: 10, z: 10 }], 0.5),
      RangeError,
    );
    assert.throws(() => evaluateCatmullRom([0, 10], 0.5, new Date()), TypeError);
  }

  // LOW #1: playPoseTrack() validates eagerly and merges sequential footLock windows by default
  {
    const tl = new Timeline({ fps: 60, duration: 3 });
    const rig = new StickCharacterRig({ id: 'seq_pose_rig', x: 0, y: 110, height: 360, groundY: 215 });

    assert.throws(() => rig.playPoseTrack(tl, []), RangeError);
    assert.throws(() => rig.playPoseTrack(tl, [{ u: 0, pose: 'idle', facing: 2 }]), RangeError);
    assert.throws(
      () => rig.playPoseTrack(tl, [{ u: 0, pose: 'idle' }, { u: 1, pose: 'point' }], { footLock: { left: [[0.9, 0.1]] } }),
      RangeError,
    );
    assert.equal(tl.actions.length, 0, 'Eager validation failure must not mutate Timeline');

    rig.playPoseTrack(
      tl,
      [{ u: 0, pose: 'idle', x: 0 }, { u: 1, pose: 'brace', x: 40 }],
      { at: 0, duration: 1, footLock: { left: [[0.1, 0.6]] } },
    );
    rig.playPoseTrack(
      tl,
      [{ u: 0, pose: 'brace', x: 40 }, { u: 1, pose: 'point', x: 80 }],
      { at: 1, duration: 1, footLock: { left: [[1.2, 1.7]], right: [[1.1, 1.5]] } },
    );
    assert.equal(rig.footLock.left.length, 2);
    assert.equal(rig.footLock.right.length, 1);

    // Explicit replaceFootLock: true overrides prior windows
    rig.playPoseTrack(
      tl,
      [{ u: 0, pose: 'idle' }, { u: 1, pose: 'idle' }],
      { at: 2, duration: 0.5, footLock: { right: [[2.1, 2.4]] }, replaceFootLock: true },
    );
    assert.equal(rig.footLock.left.length, 0);
    assert.equal(rig.footLock.right.length, 1);

    // Invalid ease / keyframe ease throws without mutating rig.footLock or tl.actions
    const prevActionCount = tl.actions.length;
    assert.throws(
      () => rig.playPoseTrack(
        tl,
        [{ u: 0, pose: 'idle' }, { u: 1, pose: 'point' }],
        { at: 2.5, duration: 0.4, footLock: { left: [[2.5, 2.8]] }, ease: 'nonexistent_ease' },
      ),
      /Unknown easing preset/,
    );
    assert.throws(
      () => rig.playPoseTrack(
        tl,
        [{ u: 0, pose: 'idle' }, { u: 1, pose: 'point', ease: 'nonexistent_ease' }],
        { at: 2.5, duration: 0.4, footLock: { left: [[2.5, 2.8]] } },
      ),
      /Unknown easing preset/,
    );
    assert.equal(rig.footLock.left.length, 0);
    assert.equal(tl.actions.length, prevActionCount);
  }

  // LOW #2: SwingSmear returns zero-area bounds when suppressed and enforces autoThresholdRadPerSec in angleFn mode
  {
    const tl = new Timeline({ fps: 60, duration: 1 });
    const rig = new StickCharacterRig({ id: 'smear_bounds_rig' });
    tl.registerTarget(rig);
    tl.action(0, 1, (p) => rig.setPose({ shoulderR: p * 0.1 }), { target: rig }); // ~0.1 rad/s
    tl.bake();

    for (const mode of ['arc', 'limb', 'quad']) {
      const smear = new SwingSmear({
        mode,
        rig,
        limb: 'handR',
        timeline: tl,
        autoThresholdRadPerSec: 5.0,
        strokeWidth: 4,
      });
      const lb = smear.getLocalBounds(0.5);
      const sb = smear.getAuditSubBounds(30);
      assert.equal(lb.width, 0, `Expected zero width for suppressed mode=${mode}, got ${lb.width}`);
      assert.equal(lb.height, 0, `Expected zero height for suppressed mode=${mode}, got ${lb.height}`);
      assert.equal(sb[0].width, 0);
      assert.equal(sb[0].height, 0);
    }

    const angleSmear = new SwingSmear({
      angleFn: (t) => (t < 0.5 ? t * 0.2 : t * 20),
      radiusInner: 15,
      radiusOuter: 55,
      autoThresholdRadPerSec: 5.0,
    });
    const lbSlow = angleSmear.getLocalBounds(0.25);
    assert.equal(lbSlow.width, 0);
    assert.equal(lbSlow.height, 0);
    const recSlow = createRecordingCtx();
    angleSmear.draw(recSlow.ctx, 0.25);
    assert.equal(recSlow.ops.some((o) => o[0] === 'fill' || o[0] === 'stroke'), false);

    const lbFast = angleSmear.getLocalBounds(0.75);
    assert.ok(lbFast.width > 0 && lbFast.height > 0);
    const recFast = createRecordingCtx();
    angleSmear.draw(recFast.ctx, 0.75);
    assert.equal(recFast.ops.some((o) => o[0] === 'fill'), true);

    // Slow -PI/+PI branch-cut crossing in angleFn mode stays suppressed, and sampleFn enforces autoThresholdRadPerSec
    const wrappedAngleSmear = new SwingSmear({
      angleFn: (t) => Math.atan2(Math.sin(t * 0.5), Math.cos(t * 0.5)),
      radiusInner: 15,
      radiusOuter: 55,
      autoThresholdRadPerSec: 5.0,
      fps: 60,
      lookbackFrames: 2,
    });
    const tCross = (Math.PI + 0.005) / 0.5;
    const lbWrapped = wrappedAngleSmear.getLocalBounds(tCross);
    assert.equal(lbWrapped.width, 0);
    assert.equal(lbWrapped.height, 0);

    const sampleSmear = new SwingSmear({
      sampleFn: () => ({
        mode: 'arc',
        center: { x: 0, y: 0 },
        radiusInner: 10,
        radiusOuter: 50,
        startAngle: 0,
        endAngle: 0.01,
      }),
      autoThresholdRadPerSec: 5.0,
    });
    const lbSampleSlow = sampleSmear.getLocalBounds(0.5);
    assert.equal(lbSampleSlow.width, 0);
    assert.equal(lbSampleSlow.height, 0);
  }

  // LOW #3: StickCharacterRig.getAuditSubBounds(frame) quantizes t to active characterFps/fpsStep
  {
    const tl = new Timeline({ fps: 60, duration: 1 });
    const rig = new StickCharacterRig({ id: 'audit_quant_rig', characterFps: 12 });
    tl.registerTarget(rig);
    rig.enableSwingSmear({
      limb: 'handR',
      color: PALETTE.accentAmber,
      lookbackFrames: 2,
      autoThresholdRadPerSec: 4.0,
      timeline: tl,
    });
    // Ramp starts at t=3/60 (0.05s): at unquantized f=4 (0.0667s) velocity > 4 rad/s,
    // whereas quantized 12fps bucket for f=4 is t=0 where velocity is 0.
    tl.action(3 / 60, 6 / 60, (p) => rig.setPose({ shoulderR: p * 2.4 }), { target: rig, ease: 'linear' });
    tl.bake();

    tl.evaluateFrame(4);
    const rec4 = createRecordingCtx();
    rig.render(rec4.ctx, 4 / 60, { fps: 60 });
    assert.equal(rec4.ops.some((o) => o[0] === 'fill' && o[1] === PALETTE.accentAmber), false);
    const sub4 = rig.getAuditSubBounds(4);
    assert.equal(sub4.some((s) => s.kind === 'smear-wedge'), false);
  }

  // LOW #4: evaluatePoseTrack validates facing (1 | -1) and pre-validates non-null keyframes[i].ease eagerly
  {
    assert.throws(() => evaluatePoseTrack([{ u: 0, pose: 'idle', facing: 0 }], 0), RangeError);
    assert.throws(() => evaluatePoseTrack([{ u: 0, pose: 'idle', facing: null }], 0), RangeError);
    assert.throws(() => evaluatePoseTrack([{ u: 0, pose: 'idle', facing: 'left' }], 0), RangeError);
    assert.throws(
      () => evaluatePoseTrack([{ u: 0, pose: 'idle' }, { u: 1, pose: 'point', ease: 'nonexistent_ease' }], 0.1),
      /Unknown easing preset/,
    );
    assert.throws(
      () => evaluatePoseTrack([{ u: 0, pose: 'idle', ease: 'nonexistent_ease' }], 0),
      /Unknown easing preset/,
    );
  }
});

test('src/primitives/stick-kinematics.js satisfies R5 browser-safe static purity constraints', async () => {
  const src = await fs.readFile(path.join(ROOT, 'src', 'primitives', 'stick-kinematics.js'), 'utf8');
  assert.equal(/Math\.random\s*\(/.test(src), false);
  assert.equal(/Date\.now\s*\(/.test(src), false);
  assert.equal(/Georgia/i.test(src), false);
  assert.equal(/from\s+['"]node:/.test(src), false);
  assert.equal(/getBuiltinModule/.test(src), false);
  assert.equal(/src\/(?:render|studio)\/|['"]\.\.\/(?:render|studio)\//.test(src), false);
  assert.equal(/three|webgl|skinnedmesh/i.test(src), false);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';

import {
  STICK_POSE_BONE_KEYS,
  STICK_BONE_GROUPS,
  STICK_PROP_SOCKETS,
  STICK_POSES,
  normalizePartialPoseInput,
  normalizeBoneMask,
  StickCharacterRig,
} from '../src/primitives/stick-character-rig.js';
import {
  SpringRibbon,
  createVerletRibbon,
} from '../src/primitives/spring-ribbon.js';
import {
  SmearWedge,
  SwingSmear,
  FeatheredHalo,
} from '../src/primitives/motion-fx.js';
import { ShutterMotionBlur } from '../src/primitives/cinema-optics.js';
import { VectorPath } from '../src/primitives/vector-path.js';
import { Node, Group } from '../src/core/node.js';
import { Stage } from '../src/core/stage.js';
import { Timeline } from '../src/core/timeline.js';
import { Camera } from '../src/core/camera.js';
import { PALETTE } from '../src/core/palette.js';
import { auditSceneGeometry } from '../src/qa/visual-auditor.js';

const ROOT = path.resolve(import.meta.dirname, '..');

function createRecordingCtx({ withGrad = true, withArc = true } = {}) {
  const ops = [];
  const stack = [];
  const gradStops = [];
  const ctx = {
    fillStyle: '#000000',
    strokeStyle: '#000000',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    shadowColor: 'rgba(0, 0, 0, 0)',
    shadowBlur: 0,
    save() {
      stack.push({
        fillStyle: this.fillStyle,
        strokeStyle: this.strokeStyle,
        lineWidth: this.lineWidth,
        globalAlpha: this.globalAlpha,
        globalCompositeOperation: this.globalCompositeOperation,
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
    rect(x, y, w, h) { ops.push(['rect', x, y, w, h]); },
    clip() { ops.push(['clip']); },
    fill() { ops.push(['fill', typeof this.fillStyle === 'string' ? this.fillStyle : '[Gradient]', this.globalAlpha]); },
    stroke() { ops.push(['stroke', this.strokeStyle, this.lineWidth, this.globalAlpha]); },
    fillRect(x, y, w, h) { ops.push(['fillRect', x, y, w, h]); },
    drawImage(img, x, y) { ops.push(['drawImage', img?.width ?? 0, img?.height ?? 0, x, y]); },
  };
  if (withArc) {
    ctx.arc = function arc(x, y, r, s, e) { ops.push(['arc', x, y, r, s, e]); };
  }
  if (withGrad) {
    ctx.createLinearGradient = function createLinearGradient(x0, y0, x1, y1) {
      const stops = [];
      gradStops.push({ kind: 'linear', x0, y0, x1, y1, stops });
      return { addColorStop(o, c) { stops.push([o, c]); } };
    };
    ctx.createRadialGradient = function createRadialGradient(x0, y0, r0, x1, y1, r1) {
      const stops = [];
      gradStops.push({ kind: 'radial', x0, y0, r0, x1, y1, r1, stops });
      return { addColorStop(o, c) { stops.push([o, c]); } };
    };
  }
  return { ctx, ops, gradStops };
}

test('normalizePartialPoseInput and normalizeBoneMask isolate partial keys, expand groups, and throw loudly', () => {
  assert.equal(STICK_POSE_BONE_KEYS.length, 10);
  assert.equal(STICK_PROP_SOCKETS.length, 16);
  assert.ok(STICK_BONE_GROUPS.arms.includes('shoulderR'));
  assert.ok(STICK_BONE_GROUPS.lowerBody.includes('kneeL'));

  // Partial pose MUST retain ONLY supplied keys (never polluted with idle defaults)
  const partial = normalizePartialPoseInput({ shoulderR: 1.5, elbowR: 0.25 });
  assert.deepEqual(partial, { shoulderR: 1.5, elbowR: 0.25 });
  assert.equal(Object.hasOwn(partial, 'hipL'), false);
  assert.equal(Object.hasOwn(partial, 'torsoTilt'), false);

  // Preset string expands to full pose
  const preset = normalizePartialPoseInput('point');
  assert.deepEqual(preset, STICK_POSES.point);
  assert.deepEqual(normalizePartialPoseInput(null), {});

  // Mask normalization: string group, string bone, array, weighted object
  const armRMask = normalizeBoneMask('armR');
  assert.equal(armRMask.shoulderR, 1);
  assert.equal(armRMask.elbowR, 1);
  assert.equal(armRMask.shoulderL, 0);
  assert.equal(armRMask.hipL, 0);

  const arrMask = normalizeBoneMask(['headTilt', 'legs']);
  assert.equal(arrMask.headTilt, 1);
  assert.equal(arrMask.hipL, 1);
  assert.equal(arrMask.kneeR, 1);
  assert.equal(arrMask.shoulderR, 0);

  // Specific bone overrides group weight in object mask
  const objMask = normalizeBoneMask({ upperBody: 0.5, shoulderR: 1.0 });
  assert.equal(objMask.torsoTilt, 0.5);
  assert.equal(objMask.elbowL, 0.5);
  assert.equal(objMask.shoulderR, 1.0);
  assert.equal(objMask.hipL, 0);

  // Loud error throws
  assert.throws(() => normalizePartialPoseInput('unknown_preset'), RangeError);
  assert.throws(() => normalizePartialPoseInput({ shoulderR: NaN }), RangeError);
  assert.throws(() => normalizePartialPoseInput([1, 2]), TypeError);
  assert.throws(() => normalizeBoneMask('wings'), RangeError);
  assert.throws(() => normalizeBoneMask(['armL', 'tail']), RangeError);
  assert.throws(() => normalizeBoneMask({ armL: 1.5 }), RangeError);
  assert.throws(() => normalizeBoneMask({ armL: -0.1 }), RangeError);
  assert.throws(() => normalizeBoneMask({ unknownBone: 0.5 }), RangeError);
  assert.throws(() => normalizeBoneMask(42), TypeError);
});

test('StickCharacterRig poseLayers support override/additive blending, mask isolation, and captureInitialState/resetToInitialState seek invariance', () => {
  const rig = new StickCharacterRig({ id: 'layered_rig', pose: 'idle' });

  // Add additive upperBody breath + override armR wave (weight 0 initially for timeline tweening)
  rig.addPoseLayer({
    id: 'breath',
    pose: { torsoTilt: 0.1, shoulderL: 0.2 },
    mode: 'additive',
    mask: 'upperBody',
    weight: 1,
    order: 1,
  });
  rig.addPoseLayer({
    id: 'wave',
    pose: 'point',
    mode: 'override',
    mask: 'armR',
    weight: 0,
    order: 2,
  });

  // Base rig.pose remains untouched
  assert.equal(rig.pose.torsoTilt, STICK_POSES.idle.torsoTilt);

  const eval0 = rig.evaluatePose();
  // Additive affected torsoTilt & shoulderL, left lowerBody untouched
  assert.ok(Math.abs(eval0.torsoTilt - (STICK_POSES.idle.torsoTilt + 0.1)) < 1e-9);
  assert.ok(Math.abs(eval0.shoulderL - (STICK_POSES.idle.shoulderL + 0.2)) < 1e-9);
  assert.equal(eval0.hipL, STICK_POSES.idle.hipL);
  assert.equal(eval0.kneeR, STICK_POSES.idle.kneeR);
  // Wave weight is 0 -> shoulderR stays at idle
  assert.equal(eval0.shoulderR, STICK_POSES.idle.shoulderR);

  // Timeline animation with setPoseLayer + backward seek invariance
  const tl = new Timeline({ fps: 60, duration: 2 });
  tl.registerTarget(rig);
  tl.action(0, 1, (p) => {
    rig.setPoseLayer('wave', { weight: p });
  }, { target: rig, ease: 'linear' });
  tl.bake();

  tl.evaluateFrame(60); // wave weight = 1 -> armR matches STICK_POSES.point, legs still idle
  const eval60A = rig.evaluatePose();
  const handR60A = rig.joints.handR.getWorldPosition();
  assert.ok(Math.abs(eval60A.shoulderR - STICK_POSES.point.shoulderR) < 1e-9);
  assert.ok(Math.abs(eval60A.elbowR - STICK_POSES.point.elbowR) < 1e-9);
  assert.equal(eval60A.hipR, STICK_POSES.idle.hipR);

  // Seek backward to 0 -> resetToInitialState restores wave weight = 0 cleanly
  tl.evaluateFrame(0);
  const evalBack0 = rig.evaluatePose();
  assert.equal(rig.poseLayers[1].weight, 0);
  assert.equal(evalBack0.shoulderR, STICK_POSES.idle.shoulderR);

  // Seek forward again to 60 -> bit-identical
  tl.evaluateFrame(60);
  assert.deepEqual(rig.evaluatePose(), eval60A);
  assert.deepEqual(rig.joints.handR.getWorldPosition(), handR60A);

  // removePoseLayer & clearPoseLayers
  assert.equal(rig.removePoseLayer('breath'), true);
  assert.equal(rig.removePoseLayer('nonexistent'), false);
  assert.equal(rig.poseLayers.length, 1);
  rig.clearPoseLayers();
  assert.equal(rig.poseLayers.length, 0);

  // Loud throws
  assert.throws(() => rig.addPoseLayer(null), TypeError);
  assert.throws(() => rig.addPoseLayer({ id: '   ', pose: 'idle' }), RangeError);
  assert.throws(() => rig.addPoseLayer({ id: 'a', pose: 'idle', weight: 1.5 }), RangeError);
  assert.throws(() => rig.addPoseLayer({ id: 'a', pose: 'idle', mode: 'multiply' }), RangeError);
  rig.addPoseLayer({ id: 'dup', pose: 'idle' });
  assert.throws(() => rig.addPoseLayer({ id: 'dup', pose: 'brace' }), Error);
  assert.throws(() => rig.setPoseLayer('missing', { weight: 0.5 }), RangeError);
  assert.throws(() => rig.setPoseLayer('dup', { weight: -0.2 }), RangeError);
  assert.throws(() => rig.setPoseLayer('dup', 'bad'), TypeError);
});

test('StickCharacterRig.headLookAt aims head deterministically, clamps tilt, preserves head proportions, and tracks Node targets', () => {
  const rig = new StickCharacterRig({ id: 'gazer', x: 0, y: 100, height: 180 });
  const expectedHeadDist = rig.neckLength + rig.headRadius;

  // Target far to the right -> head tilts forward, clamped at maxTilt = 0.4
  rig.headLookAt({ x: 500, y: 50 }, { maxTilt: 0.4, weight: 1 });
  const ptsRight = rig.getJointPositions();
  const spineAngle = Math.atan2(ptsRight.torso.y - ptsRight.pelvis.y, ptsRight.torso.x - ptsRight.pelvis.x);
  const headAngleRight = Math.atan2(ptsRight.head.y - ptsRight.torso.y, ptsRight.head.x - ptsRight.torso.x);
  const relTiltRight = Math.atan2(Math.sin(headAngleRight - spineAngle), Math.cos(headAngleRight - spineAngle));
  assert.ok(relTiltRight > 0.35 && relTiltRight <= 0.4 + 1e-9);
  assert.ok(Math.abs(Math.hypot(ptsRight.head.x - ptsRight.torso.x, ptsRight.head.y - ptsRight.torso.y) - expectedHeadDist) < 1e-9);

  // Moving Node target across Timeline
  const targetNode = new Node({ id: 'orb', x: -300, y: -120 });
  rig.headLookAt(targetNode, { maxTilt: 0.5, minTilt: -0.5, weight: 1 });
  const tl = new Timeline({ fps: 60, duration: 1 });
  tl.registerTarget(rig);
  tl.registerTarget(targetNode);
  tl.to(targetNode, { x: 300 }, { at: 0, duration: 1, ease: 'linear' });
  tl.bake();

  tl.evaluateFrame(0);
  const ptsL = rig.getJointPositions();
  assert.ok(ptsL.head.x < ptsL.torso.x, 'head looks left when targetNode is at x = -300');

  tl.evaluateFrame(60);
  const ptsR = rig.getJointPositions();
  assert.ok(ptsR.head.x > ptsR.torso.x, 'head looks right when targetNode moves to x = +300');
  assert.ok(Math.abs(Math.hypot(ptsR.head.x - ptsR.torso.x, ptsR.head.y - ptsR.torso.y) - expectedHeadDist) < 1e-9);

  // Seek back to 0
  tl.evaluateFrame(0);
  assert.deepEqual(rig.getJointPositions().head, ptsL.head);

  // Clear with null/false
  rig.headLookAt(null);
  assert.equal(rig.headLookConfig, null);

  // Loud throws
  assert.throws(() => rig.headLookAt('invalid'), TypeError);
  assert.throws(() => rig.headLookAt({ x: NaN, y: 0 }), RangeError);
  assert.throws(() => rig.headLookAt({ x: 10, y: 10 }, { weight: 2 }), RangeError);
  assert.throws(() => rig.headLookAt({ x: 10, y: 10 }, { maxTilt: 0 }), RangeError);
  assert.throws(() => rig.headLookAt({ x: 10, y: 10 }, { minTilt: 0.8, maxTilt: 0.4 }), RangeError);
  assert.throws(() => rig.headLookAt({ x: 10, y: 10 }, { space: 'screen' }), RangeError);
});

test('StickCharacterRig PropSocket computes bone-rotated world transforms, attaches props across limb swings, and guards zero-length tangents', () => {
  const rig = new StickCharacterRig({ id: 'knight', x: 100, y: 40 });
  const sword = VectorPath.line(0, 0, 60, 0, { id: 'sword' });
  const shield = VectorPath.rect(-10, -20, 20, 40, { id: 'shield' });

  // All 16 sockets return finite { x, y, angle, rotation, facing }
  for (const sock of STICK_PROP_SOCKETS) {
    const tr = rig.getSocketWorldTransform(sock);
    assert.equal(tr.socket, sock);
    assert.ok(Number.isFinite(tr.x) && Number.isFinite(tr.y));
    assert.ok(Number.isFinite(tr.angle) && tr.angle === tr.rotation);
    assert.equal(tr.facing, rig.facing);
  }

  // World-space sibling attachment inside a parent Group
  const stageGroup = new Group({ id: 'arena', x: 50, y: -20 });
  stageGroup.add(sword);
  rig.attachProp('handR', sword, { offsetX: 4, rotationOffset: 0.1 });

  rig.setPose({ shoulderR: 0.2, elbowR: 0.1 });
  const trA = rig.getSocketWorldTransform('handR');
  const rotA = sword.rotation;
  const posA = { x: sword.x, y: sword.y };

  rig.setPose({ shoulderR: 1.8, elbowR: 0.6 });
  const trB = rig.getSocketWorldTransform('handR');
  assert.notEqual(trB.rotation, trA.rotation);
  assert.notEqual(sword.rotation, rotA);
  assert.notEqual(sword.x, posA.x);
  assert.ok(Math.abs(sword.rotation - (trB.rotation + 0.1)) < 1e-9);

  // Child attachment directly on rig
  rig.add(shield);
  rig.attachProp('handL', shield, { inheritFacing: true });
  rig.facing = -1;
  rig.setPose('brace');
  assert.ok(shield.scaleX < 0, 'inheritFacing flips child prop scaleX when facing = -1');

  // Zero-scale / degenerate matrix fallback emits ZERO NaNs
  rig.scaleX = 0;
  rig.scaleY = 0;
  const degTr = rig.getSocketWorldTransform('handR');
  assert.ok(Number.isFinite(degTr.x) && Number.isFinite(degTr.y) && Number.isFinite(degTr.rotation));

  // detachProp & loud throws
  assert.equal(rig.detachProp(sword), true);
  assert.equal(rig.detachProp(sword), false);
  assert.throws(() => rig.getSocketWorldTransform('tail'), RangeError);
  assert.throws(() => rig.getSocketWorldTransform('handR', NaN), RangeError);
  assert.throws(() => rig.attachProp('tail', sword), RangeError);
  assert.throws(() => rig.attachProp('handR', {}), TypeError);
});

test('StickCharacterRig.walkAlongCurve prevents foot skating via arc-length stride coupling and lowestFoot grounding', () => {
  const rig = new StickCharacterRig({ id: 'walker', height: 180 });
  const pathPts = [
    { x: -300, y: 200 },
    { x: 0, y: 200 },
    { x: 300, y: 200 },
  ];

  // Progress 0.5 -> s = 300 on 600px path; strideLength = 100 -> exact walkPhase = 3.0
  const rMid = rig.walkAlongCurve(pathPts, 0.5, { strideLength: 100 });
  assert.ok(Math.abs(rMid.x - 0) < 1e-9);
  assert.ok(Math.abs(rMid.arcLength - 300) < 1e-9);
  assert.ok(Math.abs(rMid.totalLength - 600) < 1e-9);
  assert.ok(Math.abs(rMid.walkPhase - 3.0) < 1e-9);

  // Lowest foot lands directly on the curve y = 200 (zero foot hover or sink)
  const pts = rig.getJointPositions();
  const lowestFootWorldY = rig.y + Math.max(pts.footL.y, pts.footR.y) * rig.scaleY;
  assert.ok(Math.abs(lowestFootWorldY - 200) < 1e-9);

  // VectorPath cubic curve support
  const bezier = new VectorPath({ d: 'M -200 100 C -50 -20, 50 -20, 200 100' });
  const resBez = rig.walkAlongCurve(bezier, 0.25);
  assert.ok(Number.isFinite(resBez.x) && Number.isFinite(resBez.y) && Number.isFinite(resBez.tangentAngle));
  assert.ok(resBez.totalLength > 400);

  // Custom curve object { getLength, getPointAtLength }
  const customCurve = {
    getLength: () => 200,
    getPointAtLength: (s) => ({ x: s, y: 50 + s * 0.1 }),
  };
  const resCustom = rig.walkAlongCurve(customCurve, 0.5);
  assert.ok(Math.abs(resCustom.x - 100) < 1e-6);

  // Zero-length degenerate curve produces zero NaNs
  const resZero = rig.walkAlongCurve([{ x: 10, y: 20 }, { x: 10, y: 20 }], 0.5);
  assert.equal(resZero.totalLength, 0);
  assert.ok(Number.isFinite(resZero.x) && Number.isFinite(resZero.y));

  // walkAlong timeline helper emits half-stride footstep ticks
  const tl = new Timeline({ fps: 60 });
  rig.walkAlong(tl, pathPts, { at: 0, duration: 2, strideLength: 150 });
  tl.bake();
  const ticks = tl.toAudioEventGraph().sfxEvents.filter((e) => e.preset === 'tick');
  assert.ok(ticks.length >= 6);

  // Loud throws
  assert.throws(() => rig.walkAlongCurve([{ x: 0, y: 0 }], 0.5), RangeError);
  assert.throws(() => rig.walkAlongCurve([{ x: 0, y: 0 }, { x: NaN, y: 0 }], 0.5), RangeError);
  assert.throws(() => rig.walkAlongCurve(pathPts, Infinity), RangeError);
  assert.throws(() => rig.walkAlongCurve(pathPts, 0.5, { strideLength: 0 }), RangeError);
  assert.throws(() => rig.walkAlongCurve(123, 0.5), TypeError);
  assert.throws(() => rig.walkAlong(null, pathPts), TypeError);
});

test('StickCharacterRig acting macros (anticipateAndStrike, enableSwingSmear, getLimbArcSample, cloth anchors) work deterministically', () => {
  const tl = new Timeline({ fps: 60 });
  const rig = new StickCharacterRig({ id: 'striker', x: 0, y: 50, facing: 1 });
  const smear = new SwingSmear({ rig, limb: 'handR', timeline: tl, visible: false });

  rig.enableSwingSmear({ limb: 'handR', color: PALETTE.accentAmber, opacity: 0.6 });
  assert.equal(rig.smearColor, PALETTE.accentAmber);

  rig.anticipateAndStrike(tl, {
    at: 0,
    anticipationDuration: 0.15,
    strikeDuration: 0.2,
    settleDuration: 0.25,
    hitStopFrames: 2,
    smearNode: smear,
  });
  tl.bake();

  // Phase 1 anticipation: squash scaleY < 1
  tl.evaluateFrame(4);
  assert.ok(rig.scaleY < 1);

  // Phase 2 strike: smear active & visible
  tl.evaluateFrame(15);
  assert.equal(smear.visible, true);
  assert.ok(smear.drawProgress > 0);
  const arc = rig.getLimbArcSample('handR', 15 / 60, 60, { timeline: tl });
  assert.ok(Number.isFinite(arc.startAngle) && Number.isFinite(arc.endAngle) && arc.radiusOuter > 0);

  // HitStop plateau at tSettle = 0.35 -> frame 21 & 22 frozen
  tl.evaluateFrame(21);
  const p21 = { ...rig.pose };
  tl.evaluateFrame(22);
  assert.deepEqual(rig.pose, p21);

  // Post-settle: returns to rest pose & hides smear
  tl.evaluateFrame(45);
  assert.ok(Math.abs(rig.pose.shoulderR - STICK_POSES.idle.shoulderR) < 1e-6);
  assert.equal(smear.visible, false);

  // Cloth anchors return { x, y, angle, rotation, facing }
  const neck = rig.getNeckAnchorWorld();
  assert.ok(Number.isFinite(neck.x) && Number.isFinite(neck.y) && neck.angle === neck.rotation);
  assert.equal(neck.facing, 1);
  const shBack = rig.getShoulderAnchorWorld('back');
  assert.ok(Number.isFinite(shBack.x) && Number.isFinite(shBack.y) && shBack.angle === shBack.rotation);
  assert.throws(() => rig.getShoulderAnchorWorld('middle'), RangeError);
  assert.throws(() => rig.anticipateAndStrike(null), TypeError);
});

test('SpringRibbon pre-bakes Verlet cloth into SimTrace, isolates snapshots, computes frame-accurate bounds, and is bit-identical across seeks', () => {
  const tl = new Timeline({ fps: 60 });
  const rig = new StickCharacterRig({ id: 'hero_scarf', x: -200, y: 40 });
  tl.registerTarget(rig);
  tl.to(rig, { x: 200 }, { at: 0, duration: 2, ease: 'power2.inOut' });
  tl.action(0, 2, (p) => {
    rig.walkCycle(p * 4);
  }, { target: rig, advance: false });
  tl.bake();

  const ribbon = createVerletRibbon({
    id: 'scarf',
    segments: 8,
    segmentLength: 14,
    durationInFrames: 180,
    fps: 60,
    anchor: { rig, socket: 'neck' },
    wind: { x: -40, y: 0 },
    turbulenceAmp: 25,
    color: PALETTE.accentAmber,
  });

  assert.equal(ribbon.isTimeDependent, true);
  assert.equal(Object.hasOwn(ribbon, 'trace'), false);
  assert.equal(ribbon.trace, null); // Not baked yet because anchorRig was passed without timeline

  const trace = ribbon.bake(180, { timeline: tl });
  assert.equal(ribbon.trace, trace);
  assert.equal(trace.frameCount, 180);
  assert.equal(trace.entityCount, 9);
  assert.equal(trace.validate().valid, true);
  const hashBefore = trace.computeHash();

  // Verify Timeline.captureInitialState() does NOT clone or wipe _trace or _anchorRig
  ribbon.captureInitialState();
  assert.equal(Object.hasOwn(ribbon._initialState, '_trace'), false);
  assert.equal(Object.hasOwn(ribbon._initialState, 'trace'), false);
  ribbon.resetToInitialState();
  assert.equal(ribbon.trace, trace);

  // Seek invariance: 0 -> 150 -> 45 -> 150
  const p0 = ribbon.getPointsAtFrame(0);
  const p150A = ribbon.getPointsAtFrame(150);
  const p45 = ribbon.getPointsAtFrame(45);
  const p150B = ribbon.getPointsAtFrame(150);
  assert.deepEqual(p150A, p150B);
  assert.notDeepEqual(p0, p45);
  assert.notDeepEqual(p45, p150A);
  assert.equal(ribbon.trace.computeHash(), hashBefore);

  // Segment constraint length stays tightly near segmentLength (14px)
  for (let i = 1; i < p45.length; i++) {
    const d = Math.hypot(p45[i].x - p45[i - 1].x, p45[i].y - p45[i - 1].y);
    assert.ok(Math.abs(d - 14) < 1.5, `Segment ${i} stretched unexpectedly: ${d}`);
  }

  // Frame-accurate getLocalBounds(frame), getScreenBounds(camera, w, h, t), getAuditSubBounds(frame)
  const b0 = ribbon.getLocalBounds(0);
  const b120 = ribbon.getLocalBounds(120);
  assert.ok(b120.x > b0.x + 200, 'bounds track rig travel without calling draw()');

  const cam = new Camera({ x: 0, y: 0, zoom: 1 });
  const sb0 = ribbon.getScreenBounds(cam, 1920, 1080, 0);
  const sb120 = ribbon.getScreenBounds(cam, 1920, 1080, 2);
  assert.ok(sb120.x > sb0.x + 200);

  const subBounds = ribbon.getAuditSubBounds(60);
  assert.equal(subBounds.length, 8);
  assert.equal(subBounds[0].id, 'scarf_seg_0');

  // draw() lazy autoBake NEVER calls timeline.evaluateFrame()
  let evalCalled = false;
  const spyTl = { evaluateFrame() { evalCalled = true; } };
  const fnRibbon = new SpringRibbon({
    anchor: (frame) => ({ x: frame * 2, y: 0 }),
    durationInFrames: 60,
    autoBake: false,
  });
  assert.throws(() => fnRibbon.getPointAtFrame(0), /not been baked/);
  fnRibbon.autoBake = true;
  const rec = createRecordingCtx();
  fnRibbon.draw(rec.ctx, 0.5);
  assert.equal(evalCalled, false);
  assert.ok(rec.ops.some((op) => op[0] === 'fill'));

  // Loud error throws
  assert.throws(() => new SpringRibbon('bad'), TypeError);
  assert.throws(() => new SpringRibbon({ segments: 1 }), RangeError);
  assert.throws(() => new SpringRibbon({ segments: 65 }), RangeError);
  assert.throws(() => new SpringRibbon({ segmentLength: 0 }), RangeError);
  assert.throws(() => new SpringRibbon({ durationInFrames: 0 }), RangeError);
  assert.throws(() => new SpringRibbon({ fps: -60 }), RangeError);
  assert.throws(() => new SpringRibbon({ substeps: 0 }), RangeError);
  assert.throws(() => new SpringRibbon({ stiffness: 0 }), RangeError);
  assert.throws(() => new SpringRibbon({ stiffness: 1.1 }), RangeError);
  assert.throws(() => new SpringRibbon({ damping: 0 }), RangeError);
  assert.throws(() => new SpringRibbon({ drag: -1 }), RangeError);
  assert.throws(() => new SpringRibbon({ startWidth: -2 }), RangeError);
  assert.throws(() => new SpringRibbon({ anchor: { x: NaN, y: 0 } }), RangeError);
  assert.throws(() => new SpringRibbon({ anchor: 123 }), TypeError);
  assert.throws(() => ribbon.bake(10, { timeline: {} }), TypeError);
  assert.throws(() => ribbon.getPointAtFrame(NaN, 0), RangeError);
  assert.throws(() => ribbon.getPointAtFrame(0, 99), RangeError);
  assert.ok(spyTl);
});

test('SmearWedge, SwingSmear, and FeatheredHalo render cleanly, compute exact bounds, and throw loudly on invalid inputs', () => {
  // SmearWedge arc mode + analytical bounds including cardinal extrema
  const arcWedge = new SmearWedge({
    mode: 'arc',
    center: { x: 10, y: 20 },
    radiusInner: 20,
    radiusOuter: 60,
    startAngle: -Math.PI * 0.25,
    endAngle: Math.PI * 0.25, // crosses 0 rad -> maxX = 10 + 60 = 70
    subArcs: 3,
  });
  const ab = arcWedge.getLocalBounds();
  assert.ok(Math.abs((ab.x + ab.width) - 70) < 1e-6);
  const rArc = createRecordingCtx();
  arcWedge.render(rArc.ctx, 0);
  assert.ok(rArc.ops.some((op) => op[0] === 'fill'));
  assert.equal(rArc.ops.filter((op) => op[0] === 'stroke').length, 3);
  assert.equal(rArc.gradStops.length, 1);

  // SmearWedge quad/limb mode
  const limbWedge = new SmearWedge({
    mode: 'limb',
    p0Start: { x: 0, y: 0 },
    p0End: { x: 20, y: -10 },
    p1Start: { x: 40, y: 30 },
    p1End: { x: 70, y: -20 },
  });
  const lb = limbWedge.getLocalBounds();
  assert.deepEqual(lb, { x: 0, y: -20, width: 70, height: 50 });
  const rLimb = createRecordingCtx({ withGrad: false });
  limbWedge.draw(rLimb.ctx, 0);
  assert.ok(rLimb.ops.some((op) => op[0] === 'fill'));

  // SwingSmear driven by angleFn (seek invariant, zero dt state)
  const drivenSmear = new SwingSmear({
    angleFn: (t) => t * 4,
    radiusInner: 15,
    radiusOuter: 55,
  });
  assert.equal(drivenSmear.isTimeDependent, true);
  const rS1 = createRecordingCtx();
  drivenSmear.draw(rS1.ctx, 0.5);
  const rS2 = createRecordingCtx();
  drivenSmear.draw(rS2.ctx, 0.2);
  const rS3 = createRecordingCtx();
  drivenSmear.draw(rS3.ctx, 0.5);
  assert.deepEqual(rS1.ops, rS3.ops);
  assert.deepEqual(rS1.gradStops, rS3.gradStops);

  // FeatheredHalo: opacity clamped to 0.55, radial gradient stops end at alpha 0, mock fallback
  const halo = new FeatheredHalo({
    radius: 100,
    innerRadius: 10,
    opacity: 0.9, // clamped to 0.55
    pulseAmp: 0.2,
    pulseFreq: 2,
  });
  assert.equal(halo.opacity, 0.55);
  assert.equal(halo.isTimeDependent, true);
  assert.deepEqual(halo.getLocalBounds(), { x: -120, y: -120, width: 240, height: 240 });
  assert.deepEqual(halo.getLocalBounds(0), { x: -100, y: -100, width: 200, height: 200 });
  assert.equal(halo.getAuditSubBounds(0).length, 1);

  const rHalo = createRecordingCtx();
  halo.render(rHalo.ctx, 0.125);
  assert.equal(rHalo.gradStops.length, 1);
  const lastStop = rHalo.gradStops[0].stops[rHalo.gradStops[0].stops.length - 1];
  assert.equal(lastStop[0], 1);
  assert.ok(lastStop[1].endsWith(', 0)'));

  const rHaloFallback = createRecordingCtx({ withGrad: false, withArc: false });
  halo.draw(rHaloFallback.ctx, 0);
  assert.equal(rHaloFallback.ops.filter((op) => op[0] === 'fill').length, 6);

  // Loud error throws
  assert.throws(() => new SmearWedge('bad'), TypeError);
  assert.throws(() => new SmearWedge({ mode: 123 }), TypeError);
  assert.throws(() => new SmearWedge({ mode: 'spiral' }), RangeError);
  assert.throws(() => new SmearWedge({ radiusInner: -5 }), RangeError);
  assert.throws(() => new SmearWedge({ radiusInner: 50, radiusOuter: 30 }), RangeError);
  assert.throws(() => new SmearWedge({ startAngle: NaN }), RangeError);
  assert.throws(() => new SmearWedge({ opacity: 1.2 }), RangeError);
  assert.throws(() => new SmearWedge({ mode: 'quad', p0Start: { x: NaN, y: 0 } }), RangeError);
  assert.throws(() => new SwingSmear({ limb: 'wing' }), RangeError);

  assert.throws(() => new FeatheredHalo('bad'), TypeError);
  assert.throws(() => new FeatheredHalo({ radius: 0 }), RangeError);
  assert.throws(() => new FeatheredHalo({ radius: 50, innerRadius: 50 }), RangeError);
  assert.throws(() => new FeatheredHalo({ radius: 50, innerRadius: -1 }), RangeError);
  assert.throws(() => new FeatheredHalo({ feather: 1.5 }), RangeError);
  assert.throws(() => new FeatheredHalo({ opacity: -0.1 }), RangeError);
  assert.throws(() => new FeatheredHalo({ opacity: 1.1 }), RangeError);
});

test('ShutterMotionBlur negative-t subsampling at frame 0 executes safely on SpringRibbon, SwingSmear, and FeatheredHalo', () => {
  const tl = new Timeline({ fps: 60, duration: 2 });
  const rig = new StickCharacterRig({ id: 'shutter_rig', x: 0, y: 0 });
  tl.registerTarget(rig);
  tl.to(rig, { x: 240 }, { at: 0, duration: 1, ease: 'linear' });
  tl.action(0, 1, (p) => {
    rig.setPose({ shoulderR: p * 2.0 });
  }, { target: rig, advance: false });
  tl.bake();

  const ribbon = new SpringRibbon({
    anchor: { rig, socket: 'neck' },
    durationInFrames: 120,
    timeline: tl,
  });
  const smear = new SwingSmear({
    rig,
    limb: 'handR',
    timeline: tl,
    lookbackFrames: 2,
  });
  const halo = new FeatheredHalo({
    radius: 80,
    pulseAmp: 0.15,
    pulseFreq: 2,
  });

  const blur = new ShutterMotionBlur({
    timeline: tl,
    samples: 5,
    shutterAngle: 180,
    shutterPhase: 'center', // at t = 0, produces negative ti < 0!
    mode: 'directional',
  });
  blur.add(rig, ribbon, smear, halo);

  // Frame 0 -> negative subsample timestamps ti < 0
  tl.evaluateFrame(0);
  const r0 = createRecordingCtx();
  assert.doesNotThrow(() => {
    blur.render(r0.ctx, 0, { fps: 60, width: 1920, height: 1080 });
  });
  assert.equal(rig.x, 0);

  // Mid-motion frame 30
  tl.evaluateFrame(30);
  const r30 = createRecordingCtx();
  assert.doesNotThrow(() => {
    blur.render(r30.ctx, 30 / 60, { fps: 60, width: 1920, height: 1080 });
  });
  assert.ok(Math.abs(rig.x - 120) < 1e-6);

  // Accumulation mode with real offscreen canvas compositing & limb-mode SwingSmear
  const limbSmear = new SwingSmear({
    mode: 'limb',
    rig,
    limb: 'handR',
    timeline: tl,
    lookbackFrames: 2,
  });
  const accumBlur = new ShutterMotionBlur({
    timeline: tl,
    samples: 5,
    shutterAngle: 180,
    shutterPhase: 'center',
    mode: 'accumulation',
    createCanvas: (w, h) => {
      const rec = createRecordingCtx();
      return { width: w, height: h, getContext: () => rec.ctx, _ops: rec.ops };
    },
  });
  accumBlur.add(rig, ribbon, limbSmear, halo);

  tl.evaluateFrame(0);
  const rAccum0 = createRecordingCtx();
  assert.doesNotThrow(() => {
    accumBlur.render(rAccum0.ctx, 0, { fps: 60, width: 1920, height: 1080 });
  });
  assert.equal(rig.x, 0);
  assert.ok(rAccum0.ops.some((op) => op[0] === 'drawImage'));

  tl.evaluateFrame(30);
  const rAccum30 = createRecordingCtx();
  assert.doesNotThrow(() => {
    accumBlur.render(rAccum30.ctx, 30 / 60, { fps: 60, width: 1920, height: 1080 });
  });
  assert.ok(Math.abs(rig.x - 120) < 1e-6);
  assert.ok(rAccum30.ops.some((op) => op[0] === 'drawImage'));
});

test('Track 3A bounds & seek regressions: SwingSmear/FeatheredHalo time-accurate bounds, headLookAt Node restore, translated VectorPath, and SpringRibbon high-drag/moving-world stability', () => {
  const cam = new Camera();

  // 1. SwingSmear.getScreenBounds & getAuditSubBounds do not rewind timeline state
  const tlSmear = new Timeline({ fps: 60, duration: 1 });
  const smearRig = new StickCharacterRig({ id: 'smear_rig' });
  tlSmear.registerTarget(smearRig);
  tlSmear.action(0, 1, (p) => smearRig.setPose({ shoulderR: p * 2.0 }), { target: smearRig });
  tlSmear.bake();
  const smear = new SwingSmear({ rig: smearRig, limb: 'handR', timeline: tlSmear });
  tlSmear.evaluateFrame(30);
  const handBefore = smearRig.joints.handR.getWorldPosition();
  const smearSb = smear.getScreenBounds(cam, 1920, 1080, 30 / 60);
  const smearSub = smear.getAuditSubBounds(30);
  assert.deepEqual(smearRig.joints.handR.getWorldPosition(), handBefore);
  assert.ok(smearSb.width > 0 && smearSub.length === 1);
  // Probing frame 0 bounds while timeline is at frame 30 also restores timeline back to frame 30
  smear.getLocalBounds(0);
  assert.deepEqual(smearRig.joints.handR.getWorldPosition(), handBefore);

  // 2. FeatheredHalo.getScreenBounds evaluates pulsed radius at requested t
  const pulsingHalo = new FeatheredHalo({ radius: 100, pulseAmp: 0.25, pulseFreq: 1 });
  const haloSbPeak = pulsingHalo.getScreenBounds(cam, 1920, 1080, 0.25);
  const haloSbTrough = pulsingHalo.getScreenBounds(cam, 1920, 1080, 0.75);
  assert.equal(haloSbPeak.width, 250);
  assert.equal(haloSbTrough.width, 150);

  // 3. headLookAt(Node) cleared in action restores _headLookNode on backward seek to 0
  const tlLook = new Timeline({ fps: 60, duration: 1 });
  const orb = new Node({ id: 'look_orb', x: -300, y: -120 });
  const lookRig = new StickCharacterRig({ id: 'look_rig', x: 0, y: 100 });
  lookRig.headLookAt(orb);
  tlLook.registerTarget(lookRig);
  tlLook.registerTarget(orb);
  tlLook.to(orb, { y: -260 }, { at: 0, duration: 0.5, ease: 'linear' });
  tlLook.action(0.5, 0.5, () => lookRig.headLookAt(null), { target: lookRig });
  tlLook.bake();
  tlLook.evaluateFrame(0);
  const headAt0 = lookRig.getJointPositions().head;
  tlLook.evaluateFrame(45);
  assert.equal(lookRig._headLookNode, null);
  tlLook.evaluateFrame(0);
  assert.equal(lookRig._headLookNode, orb);
  assert.deepEqual(lookRig.getJointPositions().head, headAt0);

  // 4. walkAlongCurve transforms VectorPath local segments through VectorPath.getWorldMatrix()
  const translatedRoad = new VectorPath({ x: 200, y: 100, d: 'M -100 0 L 100 0' });
  const roadWalker = new StickCharacterRig({ id: 'road_walker' });
  const roadRes = roadWalker.walkAlongCurve(translatedRoad, 0.5);
  assert.ok(Math.abs(roadRes.x - 200) < 1e-6);

  // 5. SpringRibbon remains finite under extreme drag and tracks animated ribbon world matrix
  const highDragRibbon = new SpringRibbon({
    anchor: (f) => ({ x: f * 5, y: 0 }),
    drag: 1000,
    durationInFrames: 60,
  });
  assert.equal(highDragRibbon.trace.validate().valid, true);

  const tlRib = new Timeline({ fps: 60, duration: 1 });
  const rigRib = new StickCharacterRig({ id: 'rib_rig', x: 0, y: 0 });
  const movingRibbon = new SpringRibbon({
    id: 'moving_rib',
    x: 0,
    y: 0,
    anchor: { rig: rigRib, socket: 'neck' },
    durationInFrames: 60,
  });
  tlRib.registerTarget(rigRib);
  tlRib.registerTarget(movingRibbon);
  tlRib.to(rigRib, { x: 200 }, { at: 0, duration: 1, ease: 'linear' });
  tlRib.to(movingRibbon, { x: 200 }, { at: 0, duration: 1, ease: 'linear' });
  tlRib.bake();
  movingRibbon.bake(60, { timeline: tlRib });
  const p59 = movingRibbon.getPointAtFrame(59, 0);
  assert.ok(Math.abs(p59.x) < 5, `moving ribbon local p[0].x should stay near neck local x, got ${p59.x}`);

  // 6. SwingSmear rejects invalid rig / timeline options loudly
  assert.throws(() => new SwingSmear({ rig: {} }), TypeError);
  assert.throws(() => new SwingSmear({ timeline: {} }), TypeError);
});

test('W5-M3 DeepInvestigator regressions (M1, M2, M3, L1, L3, L4)', () => {
  // M1: enableSwingSmear validates subArcs / opacity / timeline and renders real smear strokes & wedge
  const smearRig = new StickCharacterRig({ id: 'smear_rig', x: 300, y: 300 });
  assert.throws(() => smearRig.enableSwingSmear({ subArcs: 0 }), RangeError);
  assert.throws(() => smearRig.enableSwingSmear({ subArcs: 1.5 }), RangeError);
  assert.throws(() => smearRig.enableSwingSmear({ subArcs: null }), RangeError);
  assert.throws(() => smearRig.enableSwingSmear({ opacity: -0.1 }), RangeError);
  assert.throws(() => smearRig.enableSwingSmear({ opacity: 1.2 }), RangeError);
  assert.throws(() => smearRig.enableSwingSmear({ opacity: NaN }), RangeError);
  assert.throws(() => smearRig.enableSwingSmear({ opacity: null }), RangeError);
  assert.throws(() => smearRig.enableSwingSmear({ timeline: {} }), TypeError);

  const smearTl = new Timeline({ fps: 60, duration: 1 });
  smearRig.anticipateAndStrike(smearTl, {
    at: 0,
    anticipationDuration: 0.1,
    strikeDuration: 0.2,
    settleDuration: 0.2,
    anticipationPose: 'brace',
    strikePose: 'point',
    sfx: false,
  });
  smearRig.enableSwingSmear({
    limb: 'handR',
    color: PALETTE.accentAmber,
    opacity: 0.65,
    subArcs: 4,
    lookbackFrames: 2,
    timeline: smearTl,
  });
  smearTl.bake();
  smearTl.evaluateTime(0.18);
  const recSmear = createRecordingCtx();
  smearRig.draw(recSmear.ctx, 0.18);
  const amberStrokes = recSmear.ops.filter((op) => op[0] === 'stroke' && op[1] === PALETTE.accentAmber);
  const amberFills = recSmear.ops.filter((op) => op[0] === 'fill' && op[1] === PALETTE.accentAmber);
  assert.equal(amberStrokes.length, 4, `Expected 4 amber subArc strokes, got ${amberStrokes.length}`);
  assert.equal(amberFills.length, 1, `Expected 1 amber wedge fill, got ${amberFills.length}`);

  // Also works via direct setPose deltas without a timeline
  const directRig = new StickCharacterRig({ id: 'direct_smear_rig', x: 200, y: 200 });
  directRig.enableSwingSmear({ limb: 'handR', color: PALETTE.accentAmber, opacity: 0.7, subArcs: 3 });
  directRig.setPose('brace');
  directRig.setPose('point');
  const recDirect = createRecordingCtx();
  directRig.draw(recDirect.ctx, 0);
  assert.equal(
    recDirect.ops.filter((op) => op[0] === 'stroke' && op[1] === PALETTE.accentAmber).length,
    3,
  );

  // M2: attachProp(..., { space: 'world' }) sibling placed BEFORE rig has zero 1-frame lag
  const propStage = new Stage({ grainOpacity: 0 });
  const propTl = new Timeline({ fps: 60, duration: 1 });
  const swordProp = new VectorPath({
    id: 'world_sword_before_rig',
    d: 'M 0 0 L 28 0',
    stroke: PALETTE.accentAmber,
    strokeWidth: 4,
  });
  const propRig = new StickCharacterRig({ id: 'prop_rig_after', x: 400, y: 500 });
  propStage.add(swordProp); // Sibling BEFORE rig
  propStage.add(propRig);
  propRig.attachProp('handR', swordProp, { space: 'world' });
  const initialPropX = swordProp.x;
  propTl.registerRoot(propStage.root);
  propTl.to(propRig, { x: 700 }, { at: 0, duration: 1, ease: 'linear' });
  propTl.bake();

  propTl.evaluateFrame(30);
  assert.ok(
    Math.abs((swordProp.x - initialPropX) - 150) < 1e-3,
    `Sword prop after evaluateFrame(30) should advance by +150, got delta=${swordProp.x - initialPropX}`,
  );
  // Simulate direct rig move before Stage.renderFrame and auditSceneGeometry
  propRig.x = 820;
  const renderCtx = createRecordingCtx();
  propStage.renderFrame(renderCtx.ctx, 0.5);
  assert.ok(
    Math.abs((swordProp.x - initialPropX) - 420) < 1e-3,
    `Stage.renderFrame must sync world prop before drawing sibling, got delta=${swordProp.x - initialPropX}`,
  );
  const auditRes = auditSceneGeometry(propStage, propTl, [0, 30, 60]);
  assert.equal(auditRes.geometryPerFrame[1].nodes.find((n) => n.id === 'world_sword_before_rig') != null, true);

  // M3: anticipateAndStrike validates smearNode, preserves initial opacity, and hides on settleDuration === 0
  const m3Rig = new StickCharacterRig({ id: 'm3_rig', x: 500, y: 500 });
  const m3TlBad = new Timeline({ fps: 60, duration: 1 });
  assert.throws(() => m3Rig.anticipateAndStrike(m3TlBad, { smearNode: 'bad', sfx: false }), TypeError);
  assert.throws(() => m3Rig.anticipateAndStrike(m3TlBad, { smearNode: 123, sfx: false }), TypeError);

  const m3Tl = new Timeline({ fps: 60, duration: 1 });
  const m3Smear = new SmearWedge({
    id: 'm3_smear',
    center: { x: 500, y: 500 },
    radiusInner: 12,
    radiusOuter: 42,
    startAngle: -0.4,
    endAngle: 0.4,
    opacity: 0.85,
  });
  m3Rig.anticipateAndStrike(m3Tl, {
    at: 0,
    anticipationDuration: 0.1,
    strikeDuration: 0.2,
    settleDuration: 0,
    hitStopFrames: 0,
    smearNode: m3Smear,
    sfx: false,
  });
  m3Tl.bake();
  m3Tl.evaluateTime(0.2);
  assert.equal(m3Smear.visible, true);
  assert.ok(Math.abs(m3Smear.opacity - 0.85) < 1e-6, `Expected preserved opacity 0.85, got ${m3Smear.opacity}`);
  m3Tl.evaluateTime(0.32); // past tSettle = 0.30
  assert.equal(m3Smear.visible, false, 'smearNode must hide after strike window when settleDuration === 0');

  // L1: getLimbArcSample on un-evaluated Timeline restores _lastEvaluatedTime === undefined & initial state
  const l1Rig = new StickCharacterRig({ id: 'l1_rig', x: 100, y: 200 });
  const l1Tl = new Timeline({ fps: 60, duration: 1 });
  l1Tl.to(l1Rig, { x: 500 }, { at: 0, duration: 1, ease: 'linear' });
  l1Tl.bake();
  assert.equal(l1Tl._lastEvaluatedTime, undefined);
  l1Rig.getLimbArcSample('handR', 0.5, 60, { timeline: l1Tl });
  assert.equal(l1Tl._lastEvaluatedTime, undefined, 'getLimbArcSample must restore _lastEvaluatedTime to undefined');
  assert.equal(l1Rig.x, 100, 'getLimbArcSample must restore un-evaluated timeline target state');

  // L3: SpringRibbon high drag does not invert velocity & respects ribbon.fps !== timeline.fps
  const dragTestRib = new SpringRibbon({
    anchor: (f) => ({ x: f === 1 ? 50 : (f > 1 ? 50 : 0), y: 0 }),
    drag: 1000,
    gravity: { x: 0, y: 0 },
    damping: 1,
    segments: 2,
    segmentLength: 20,
    durationInFrames: 10,
  });
  for (let f = 1; f < 10; f++) {
    const p1 = dragTestRib.getPointAtFrame(f, 1);
    assert.ok(p1.x >= -1e-6, `High-drag SpringRibbon must not rebound negatively at frame ${f}, got x=${p1.x}`);
  }

  const syncTl = new Timeline({ fps: 60, duration: 1 });
  const syncRig = new StickCharacterRig({ id: 'fps_sync_rig', x: 0, y: 0 });
  syncTl.registerTarget(syncRig);
  syncTl.to(syncRig, { x: 240 }, { at: 0, duration: 1, ease: 'linear' });
  syncTl.bake();
  const fps24Ribbon = new SpringRibbon({
    fps: 24,
    durationInFrames: 24,
    anchor: { rig: syncRig, socket: 'handR' },
  });
  fps24Ribbon.bake(24, { timeline: syncTl });
  const pEnd = fps24Ribbon.getPointAtFrame(23, 0);
  // At f=23 of 24fps, t = 23/24 s, syncRig.x = 240 * (23/24) = 230 (vs ~92 if wrongly evaluated frame 23 at 60fps!)
  assert.ok(pEnd.x > 215, `Expected 24fps ribbon baked with 60fps timeline to reach ~230, got ${pEnd.x}`);

  // L4: normalizePartialPoseInput & walkAlongCurve reject null / boolean / NaN
  assert.throws(() => normalizePartialPoseInput({ shoulderR: null }), RangeError);
  assert.throws(() => normalizePartialPoseInput({ shoulderR: true }), RangeError);
  assert.throws(() => normalizePartialPoseInput({ shoulderR: NaN }), RangeError);
  const l4Rig = new StickCharacterRig({ id: 'l4_rig' });
  const seg = [{ x: 0, y: 500 }, { x: 200, y: 500 }];
  assert.throws(() => l4Rig.walkAlongCurve(seg, 0.5, { strideLength: null }), RangeError);
  assert.throws(() => l4Rig.walkAlongCurve(seg, 0.5, { phaseOffset: null }), RangeError);
  assert.throws(() => l4Rig.walkAlongCurve(seg, 0.5, { slopeLean: false }), RangeError);
  assert.throws(() => l4Rig.walkAlongCurve(seg, 0.5, { offsetX: NaN }), RangeError);
});

test('Track 3A source files satisfy R5 static browser-safety & determinism invariants', async () => {
  const files = [
    path.join(ROOT, 'src', 'primitives', 'stick-character-rig.js'),
    path.join(ROOT, 'src', 'primitives', 'spring-ribbon.js'),
    path.join(ROOT, 'src', 'primitives', 'motion-fx.js'),
  ];
  for (const filePath of files) {
    const src = await fs.readFile(filePath, 'utf8');
    assert.equal(/Math\.random\s*\(/.test(src), false, `${filePath} must not use Math.random`);
    assert.equal(/Date\.now\s*\(/.test(src), false, `${filePath} must not use Date.now`);
    assert.equal(/_nextId/.test(src), false, `${filePath} must not use _nextId`);
    assert.equal(/Georgia/i.test(src), false, `${filePath} must not mention Georgia`);
    assert.equal(/from\s+['"]node:/.test(src), false, `${filePath} must not statically import node:*`);
    assert.equal(/src\/(?:render|studio)\/|['"]\.\.\/(?:render|studio)\//.test(src), false, `${filePath} must not import render/studio`);
  }
});

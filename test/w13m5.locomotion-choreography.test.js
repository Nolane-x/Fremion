import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  Timeline,
  StickCharacterRig,
  STICK_PROP_SOCKETS,
  CHARACTER_EXPRESSIONS,
  CharacterRig3D,
  createCharacterRig3D,
  Viewport3D,
  Camera3D,
  SpringRibbon,
  PhysicsWorld2D,
  FOLEY_PRESETS,
  computeSpatialPan,
  LOCOMOTION_MODES,
  DEFAULT_LOCOMOTION_CONFIG,
  bakeLocomotionPlan,
  ProceduralLocomotion,
  createProceduralLocomotion,
  GRIP_MODES,
  PHYSICS_BINDING_MODES,
  MAX_PHYSICS_BINDINGS_LIMIT,
  validatePhysicsBinding,
  evaluateAnalyticSpringStep,
  evaluateAnalyticSpringSegment,
  PropGripTimeline,
  PhysicsBindingSolver,
  createPropGripTimeline,
  createPhysicsBindingSolver,
  BEHAVIOR_MOODS,
  BEHAVIOR_MOOD_NAMES,
  DEFAULT_PERSONALITY,
  normalizeBehaviorIntent,
  resolveBehaviorExpression,
  evaluateAnticipationBeat,
  scheduleReactionBeat,
  evaluateBehaviorAtFrame,
  applyBehaviorToRig,
  CharacterBehavior,
  createCharacterBehavior,
  DEFAULT_CHOREOGRAPHY_CONFIG,
  resolveActorAudioTarget,
  resolvePersonalSpaceSeparation,
  computeActorSightlines,
  ChoreographyDirector,
  createChoreographyDirector,
} from '../src/index.js';
import * as VisualAuditorMod from '../src/qa/visual-auditor.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

function deepEqualSnap(a, b, label) {
  assert.deepStrictEqual(a, b, label);
}

function makeNonEnumerable(obj, key, value) {
  Object.defineProperty(obj, key, { value, enumerable: false, writable: true, configurable: true });
  return obj;
}

function makeProtoPolluted(key, value) {
  const obj = {};
  Object.defineProperty(obj, key, { value, enumerable: true, writable: true, configurable: true });
  return obj;
}

// ============================================================================
// 1. ProceduralLocomotion Tests
// ============================================================================

test('ProceduralLocomotion: arc-length monotonicity, adaptive stride/lift, zero-snap lean & head stabilization', () => {
  // Smooth ease-in-out acceleration -> constant cruise -> deceleration -> pause -> reversal
  const loco = createProceduralLocomotion({
    id: 'gait_ramp',
    fps: 60,
    durationFrames: 360,
    pathFn: (u) => {
      if (u < 0.25) {
        const t = u / 0.25;
        return { x: 200 * t * t, y: 400 };
      }
      if (u < 0.55) {
        const t = (u - 0.25) / 0.30;
        return { x: 200 + 360 * t, y: 400 };
      }
      if (u < 0.70) {
        // Pause plateau
        return { x: 560, y: 400 };
      }
      // Reversal back left
      const t = (u - 0.70) / 0.30;
      return { x: 560 - 240 * t, y: 400 };
    },
    minStride: 48,
    maxStride: 140,
    walkSpeed: 100,
    briskSpeed: 200,
    runSpeed: 300,
    maxLift: 32,
    stanceDuty: 0.60,
    headStabilization: 0.85,
  });

  let prevArc = -1;
  let prevPhi = -1;
  let sawWalk = false;
  let sawIdle = false;
  let sawAccelLean = false;
  let sawReverseFacing = false;

  for (let f = 0; f < 360; f++) {
    const st = loco.evaluateAtFrame(f);
    assert.ok(st.arcLength >= prevArc, `arcLength must be monotonic at frame ${f}`);
    prevArc = st.arcLength;
    assert.ok(st.phase >= prevPhi - 1e-12, `phase must be monotonic in turn mode at frame ${f}`);
    prevPhi = st.phase;
    assert.ok(st.strideLength >= 48 && st.strideLength <= 140);
    assert.ok(Math.abs(st.torsoTilt) <= 0.34 + 1e-12);
    assert.ok(Math.abs(st.headTilt + st.torsoTilt * 0.85) < 1e-10, 'head must oppose torso lean by headStabilization');
    if (st.mode === 'walk' || st.mode === 'brisk' || st.mode === 'run') sawWalk = true;
    if (st.mode === 'idle') sawIdle = true;
    if (f > 10 && f < 60 && st.torsoTilt > 0.01) sawAccelLean = true;
    if (f > 270 && st.facing === -1) sawReverseFacing = true;
  }

  assert.equal(sawWalk, true);
  assert.equal(sawIdle, true);
  assert.equal(sawAccelLean, true, 'positive acceleration must lean torso forward');
  assert.equal(sawReverseFacing, true, 'reversal segment must flip facing cleanly');

  // Constant-speed straight line must have zero acceleration lean & zero headTilt
  const cruise = bakeLocomotionPlan({
    waypoints: [{ x: -300, y: 300 }, { x: 300, y: 300 }],
    durationFrames: 180,
    fps: 60,
    strideLength: 80,
    adaptiveStride: false,
  });
  const mid = cruise.evaluateAtFrame(90);
  assert.equal(mid.torsoTilt, 0);
  assert.equal(mid.headTilt, 0);
  assert.ok(Math.abs(mid.phase - mid.arcLength / 80) < 1e-12, 'fixed stride phase must equal s / strideLength');

  // Curved quarter-circle arc Simpson quadrature accuracy
  const arcPlan = bakeLocomotionPlan({
    pathFn: (u) => ({ x: 200 * Math.cos(u * Math.PI * 0.5), y: 200 * Math.sin(u * Math.PI * 0.5) }),
    durationFrames: 120,
    fps: 60,
  });
  const expectedArc = 200 * Math.PI * 0.5;
  assert.ok(Math.abs(arcPlan.totalArcLength - expectedArc) < 0.05, `Expected ~${expectedArc}, got ${arcPlan.totalArcLength}`);

  // Sticky facing hysteresis during pause frames
  const pauseFacing = cruise.evaluateAtFrame(90).facing;
  assert.equal(pauseFacing, 1);

  const pausedWithStart = bakeLocomotionPlan({
    pathFn: (u) => {
      if (u < 0.3) return { x: 100, y: 300 };
      if (u < 0.6) return { x: 100 - 150 * ((u - 0.3) / 0.3), y: 300 };
      return { x: -50, y: 300 };
    },
    durationFrames: 120,
    fps: 60,
  });
  assert.equal(pausedWithStart.evaluateAtFrame(0).facing, -1, 'leading pause inherits first moving direction deterministically');
  assert.equal(pausedWithStart.evaluateAtFrame(110).facing, -1, 'trailing pause retains last moving direction');
});

test('ProceduralLocomotion: backpedal mode preserves facing and drives negative signed phase', () => {
  const plan = bakeLocomotionPlan({
    waypoints: [{ x: 200, y: 300 }, { x: -100, y: 300 }],
    durationFrames: 120,
    fps: 60,
    reverseMode: 'backpedal',
    initialFacing: 1,
    strideLength: 75,
    adaptiveStride: false,
  });
  assert.equal(plan.evaluateAtFrame(60).facing, 1);
  assert.ok(plan.evaluateAtFrame(60).signedSpeed < 0);
  assert.ok(plan.evaluateAtFrame(60).phase < 0);
  assert.ok(plan.evaluateAtFrame(119).arcLength > 299);
});

test('ProceduralLocomotion: 0.00 px foot drift inside locked stance windows (2D StickCharacterRig & 3D CharacterRig3D)', () => {
  const loco2d = createProceduralLocomotion({
    waypoints: [{ x: -240, y: 400 }, { x: 240, y: 400 }],
    durationFrames: 240,
    fps: 60,
    strideLength: 84,
    adaptiveStride: false,
    stanceDuty: 0.60,
    groundY: 472,
    hipHeight: 72,
    pelvisBobAmp: 4,
  });

  // Verify exact 0.00 px plan drift across every locked stance window
  for (const [side, windows] of [['footL', loco2d.plan.leftWindows], ['footR', loco2d.plan.rightWindows]]) {
    assert.ok(windows.length >= 2, `Expected multiple stance windows for ${side}`);
    for (const w of windows) {
      const ref = loco2d.evaluateAtFrame(w.startFrame)[side].world;
      for (let f = w.startFrame; f <= w.endFrame; f++) {
        const cur = loco2d.evaluateAtFrame(f)[side].world;
        assert.equal(cur.x, ref.x, `${side}.x drifted at frame ${f}`);
        assert.equal(cur.y, ref.y, `${side}.y drifted at frame ${f}`);
      }
    }
  }

  // Verify 2D StickCharacterRig achieves near-exact world pinning (< 1e-6 px drift) inside stance windows
  const rig2d = new StickCharacterRig({ id: 'hero2d', height: 180 });
  const testWin = loco2d.plan.leftWindows[1];
  loco2d.applyToRig(rig2d, testWin.startFrame);
  const startFoot = rig2d.getSocketWorldTransform('footL', testWin.startFrame);
  for (let f = testWin.startFrame + 1; f <= testWin.endFrame; f++) {
    loco2d.applyToRig(rig2d, f);
    const curFoot = rig2d.getSocketWorldTransform('footL', f);
    const drift = Math.hypot(curFoot.x - startFoot.x, curFoot.y - startFoot.y);
    assert.ok(drift < 1e-6, `2D StickCharacterRig footL drifted ${drift} px at frame ${f}`);
  }

  // Verify 2D StickCharacterRig achieves near-exact world pinning (< 1e-6 px drift) when walking left too (facing === -1)
  const locoLeft = createProceduralLocomotion({
    waypoints: [{ x: 240, y: 400 }, { x: -240, y: 400 }],
    durationFrames: 240,
    fps: 60,
    strideLength: 84,
    adaptiveStride: false,
    stanceDuty: 0.60,
    groundY: 472,
    hipHeight: 72,
    pelvisBobAmp: 4,
  });
  const rigLeft = new StickCharacterRig({ id: 'heroLeft', height: 180 });
  const wL = locoLeft.plan.leftWindows[1];
  locoLeft.applyToRig(rigLeft, wL.startFrame);
  assert.equal(rigLeft.facing, -1);
  const fLStart = rigLeft.getSocketWorldTransform('footL', wL.startFrame);
  for (let f = wL.startFrame + 1; f <= wL.endFrame; f++) {
    locoLeft.applyToRig(rigLeft, f);
    const fLCur = rigLeft.getSocketWorldTransform('footL', f);
    const driftL = Math.hypot(fLCur.x - fLStart.x, fLCur.y - fLStart.y);
    assert.ok(driftL < 1e-6, `2D walking-left footL drifted ${driftL} px at frame ${f}`);
  }

  // Verify 3D CharacterRig3D compatibility (no .x/.y/.getWorldPosition() assumptions)
  const loco3d = createProceduralLocomotion({
    space: '3d',
    waypoints: [{ x: -2, y: 0, z: 1.2 }, { x: 2, y: 0, z: 1.2 }],
    durationFrames: 180,
    fps: 60,
    strideLength: 1.0,
    adaptiveStride: false,
    minStride: 0.7,
    maxStride: 1.5,
    walkSpeed: 1.2,
    briskSpeed: 2.0,
    runSpeed: 3.0,
    maxLift: 0.35,
    hipHeight: 1.2,
    hipWidth3D: 0.28,
    maxFootReach: 1.3666667,
    pelvisBobAmp: 0.05,
    groundZ: 0,
  });
  const rig3d = createCharacterRig3D({ id: 'hero3d', spaceBlend: 1 });
  const w3 = loco3d.plan.leftWindows[1];
  loco3d.applyToRig(rig3d, w3.startFrame);
  const f3Start = rig3d.getSocketWorld3D('footL', w3.startFrame / 60, 60);
  for (let f = w3.startFrame + 1; f <= w3.endFrame; f++) {
    loco3d.applyToRig(rig3d, f);
    const f3Cur = rig3d.getSocketWorld3D('footL', f / 60, 60);
    const drift3 = Math.hypot(f3Cur[0] - f3Start[0], f3Cur[1] - f3Start[1], f3Cur[2] - f3Start[2]);
    assert.ok(drift3 < 1e-5, `3D CharacterRig3D footL drifted ${drift3} at frame ${f}`);
  }

  // Footstep Foley cues validated against FOLEY_PRESETS & spatial pan + dedup
  const tl = new Timeline({ fps: 60, duration: 4 });
  const cues = loco2d.buildFootstepAudioCues(tl);
  assert.ok(cues.length >= 2);
  for (const cue of cues) {
    assert.ok(FOLEY_PRESETS.includes(cue.preset), `Invalid foley preset ${cue.preset}`);
    assert.ok(Number.isFinite(cue.pan) && cue.pan >= -0.85 && cue.pan <= 0.85);
  }
  const firstCount = tl.sfxEvents.length;
  loco2d.buildFootstepAudioCues(tl);
  assert.equal(tl.sfxEvents.length, firstCount, 'repeated buildFootstepAudioCues must not duplicate cues');
});

// ============================================================================
// 2. PhysicalInteraction Tests (`PropGripTimeline` & `PhysicsBindingSolver`)
// ============================================================================

test('PropGripTimeline: grab/push/pull/release/throw across all 16 sockets, exact ballistic arc, 2D+3D handoff', () => {
  assert.equal(STICK_PROP_SOCKETS.length, 16);
  const rig2d = new StickCharacterRig({ id: 'a2d', x: -120, y: 360 });
  const rig3d = createCharacterRig3D({ id: 'a3d', position: [1, 0, -2], spaceBlend: 1 });
  const actors = { a2d: rig2d, a3d: rig3d };

  // Test all 16 sockets are accepted cleanly on separate props
  const allSocketEvents = STICK_PROP_SOCKETS.map((socket, i) => ({
    propId: `sock_${i}`,
    actorId: 'a2d',
    socket,
    mode: 'grab',
    frame: 0,
    endFrame: 30,
  }));
  const sockTl = createPropGripTimeline({ durationFrames: 60, events: allSocketEvents, actorsById: actors });
  for (let i = 0; i < 16; i++) {
    const st = sockTl.evaluatePropState(`sock_${i}`, 10);
    assert.equal(st.socket, STICK_PROP_SOCKETS[i]);
    assert.equal(st.active, true);
    assert.equal(st.contactAlpha, 1);
  }

  // Exact ballistic throw + ground bounce + handoff
  const gripTl = new PropGripTimeline({
    fps: 60,
    durationFrames: 300,
    gravity: 980,
    groundY: 500,
    events: [
      { propId: 'ball', actorId: 'a2d', socket: 'handR', mode: 'grab', frame: 10, endFrame: 40 },
      {
        propId: 'ball',
        mode: 'throw',
        frame: 40,
        position: { x: 0, y: 200 },
        velocity: { x: 180, y: -240 },
        restitution: 0,
      },
      { propId: 'crate', actorId: 'a2d', socket: 'handL', mode: 'push', frame: 20, endFrame: 60 },
      { propId: 'crate', actorId: 'a3d', socket: 'handR', mode: 'pull', frame: 60, endFrame: 120 },
      { propId: 'crate', mode: 'release', frame: 120, handoffTo: { actorId: 'a2d', socket: 'head', frame: 130 } },
    ],
  });

  // Check exact analytic ballistic equation at frame 70 (dt = 0.5s)
  const thrown = gripTl.evaluatePropState('ball', 70, { actorsById: actors });
  const dt = (70 - 40) / 60;
  assert.ok(Math.abs(thrown.position.x - (0 + 180 * dt)) < 1e-9);
  assert.ok(Math.abs(thrown.position.y - (200 - 240 * dt + 0.5 * 980 * dt * dt)) < 1e-9);
  assert.ok(Math.abs(thrown.velocity.y - (-240 + 980 * dt)) < 1e-9);

  // Check floor clamp after landing (frame 200)
  const landed = gripTl.evaluatePropState('ball', 200, { actorsById: actors });
  assert.equal(landed.position.y, 500);
  assert.equal(landed.contactAlpha, 1);
  assert.equal(landed.velocity.y, 0);

  // Check analytic bounce with restitution > 0 rebounds above floor
  const bounceTl = new PropGripTimeline({
    fps: 60,
    durationFrames: 180,
    gravity: 1000,
    groundY: 500,
    events: [
      { propId: 'b', mode: 'throw', frame: 0, position: { x: 0, y: 300 }, velocity: { x: 0, y: 0 }, restitution: 0.5 },
    ],
  });
  // Drop height = 200 -> impact at sqrt(2*200/1000) = 0.63245s (~38f), bounce height = 0.25 * 200 = 50 -> apex at ~57f (y = 450)
  const apexBounce = bounceTl.evaluatePropState('b', 57);
  assert.ok(apexBounce.position.y < 460 && apexBounce.position.y > 445, `Expected bounce apex near y=450, got ${apexBounce.position.y}`);

  // Check push -> pull -> release -> implicit handoff grab
  assert.equal(gripTl.evaluatePropState('crate', 30, { actorsById: actors }).mode, 'push');
  assert.equal(gripTl.evaluatePropState('crate', 80, { actorsById: actors }).holderId, 'a3d');
  assert.equal(gripTl.evaluatePropState('crate', 125, { actorsById: actors }).mode, 'release');
  assert.equal(gripTl.evaluatePropState('crate', 135, { actorsById: actors }).socket, 'head');

  // Apply to props mutates target coordinates cleanly
  const propsById = { ball: { x: 0, y: 0, rotation: 0 }, crate: { x: 0, y: 0, rotation: 0 } };
  gripTl.applyToProps(actors, propsById, 70);
  assert.equal(propsById.ball.x, thrown.position.x);
  assert.equal(propsById.ball.y, thrown.position.y);

  // Interaction audio cues include grab/throw/push/pull/release/impact with zero duplicates
  const tl = new Timeline({ fps: 60, duration: 5 });
  const cues = gripTl.buildInteractionAudioCues(tl, { actorsById: actors });
  assert.ok(cues.some((c) => c.kind === 'impact'), 'throw landing must emit impact cue');
  for (const c of cues) assert.ok(FOLEY_PRESETS.includes(c.preset));
  const count = tl.sfxEvents.length;
  gripTl.buildInteractionAudioCues(tl, { actorsById: actors });
  assert.equal(tl.sfxEvents.length, count);

  // Overlapping conflicting intervals must throw loudly
  assert.throws(() => new PropGripTimeline({
    durationFrames: 120,
    events: [
      { propId: 'sword', actorId: 'a2d', socket: 'handR', mode: 'grab', frame: 10, endFrame: 50 },
      { propId: 'sword', actorId: 'a3d', socket: 'handL', mode: 'grab', frame: 40, endFrame: 80 },
    ],
  }), /Overlapping grip interval/);
});

test('PhysicsBindingSolver: all 5 modes (follow, spring analytic accuracy, cloth/SpringRibbon, rigid/PhysicsWorld2D, contact)', () => {
  // Analytic spring accuracy against direct closed-form solution for all 3 damping regimes
  for (const [label, omega, zeta] of [['underdamped', 10, 0.3], ['critical', 10, 1.0], ['overdamped', 10, 2.2]]) {
    const dt = 0.05;
    const step1 = evaluateAnalyticSpringStep(100, 0, 0, omega, zeta, dt);
    const step2 = evaluateAnalyticSpringStep(step1.x, step1.v, 0, omega, zeta, dt);
    const direct = evaluateAnalyticSpringStep(100, 0, 0, omega, zeta, dt * 2);
    assert.ok(Math.abs(step2.x - direct.x) < 1e-10, `analytic semigroup failed for ${label}`);
    assert.ok(Math.abs(step2.v - direct.v) < 1e-10, `analytic velocity semigroup failed for ${label}`);
  }

  // Verify moving-target segment matches constant target when targetStart === targetEnd
  const seg = evaluateAnalyticSpringSegment(50, -10, 200, 200, 100, 12, 1 / 60);
  const cst = evaluateAnalyticSpringStep(50, -10, 200, 10, 0.6, 1 / 60);
  assert.ok(Math.abs(seg.x - cst.x) < 1e-11);

  const bindings = [
    { socket: 'handR', targetId: 'b_follow', mode: 'follow', stiffness: 120, damping: 12, seed: 1 },
    { socket: 'handL', targetId: 'b_spring', mode: 'spring', stiffness: 144, damping: 12, seed: 2 },
    { socket: 'neck', targetId: 'b_cloth', mode: 'cloth', stiffness: 100, damping: 8, seed: 3 },
    { socket: 'pelvis', targetId: 'b_rigid', mode: 'rigid', stiffness: 80, damping: 10, seed: 4 },
    { socket: 'footL', targetId: 'b_contact', mode: 'contact', stiffness: 0, damping: 0, seed: 5 },
  ];

  const world = new PhysicsWorld2D({
    fps: 60,
    durationInFrames: 120,
    gravity: { x: 0, y: 980 },
    bounds: { x: -400, y: -200, width: 800, height: 700 },
    seed: 9,
  });
  world.addBody({ id: 'b_rigid', shape: 'circle', radius: 16, x: 10, y: 50 });
  world.bake(120);

  const solver2 = createPhysicsBindingSolver(bindings, {
    fps: 60,
    durationFrames: 120,
    groundY: 450,
    physicsWorld: world,
    anchorTrajectories: {
      b_follow: (f) => ({ x: f * 2, y: 300 }),
      b_spring: (f) => ({ x: f < 10 ? 0 : 120, y: 300 }),
      b_cloth: (f) => ({ x: f * 3, y: 260 }),
      b_rigid: [{ x: 10, y: 50 }],
      b_contact: (f) => ({ x: 200, y: 380 + f * 2 }),
    },
  });

  // Follow matches anchor verbatim
  assert.deepStrictEqual(solver2.evaluateBindingAtFrame('b_follow', 45).position, { x: 90, y: 300 });

  // Spring settles monotonically close to 120 without NaN/divergence
  const spMid = solver2.evaluateBindingAtFrame('b_spring', 20);
  const spEnd = solver2.evaluateBindingAtFrame('b_spring', 119);
  assert.ok(spMid.position.x > 0 && spMid.position.x < 160);
  assert.ok(Math.abs(spEnd.position.x - 120) < 1.5);

  // Cloth couples to real SpringRibbon instance
  const ribbon = solver2.getRibbon('b_cloth');
  assert.ok(ribbon instanceof SpringRibbon);
  const clothSt = solver2.evaluateBindingAtFrame('b_cloth', 60);
  assert.equal(clothSt.points.length, 9);
  const directPts = ribbon.getPointsAtFrame(60);
  assert.equal(clothSt.position.x, directPts[directPts.length - 1].x);

  // Rigid couples to real PhysicsWorld2D trace
  const rigidSt = solver2.evaluateBindingAtFrame('b_rigid', 30);
  const wp = world.getEntityWorldPosition('b_rigid', 30);
  assert.equal(rigidSt.position.x, wp.x);
  assert.equal(rigidSt.position.y, wp.y);

  // Contact clamps strictly to groundY = 450 with volume-preserving squash (squashX * squashY === 1)
  const contactAir = solver2.evaluateBindingAtFrame('b_contact', 10);
  const contactFloor = solver2.evaluateBindingAtFrame('b_contact', 80);
  assert.equal(contactAir.inContact, false);
  assert.equal(contactFloor.inContact, true);
  assert.equal(contactFloor.position.y, 450);
  assert.ok(contactFloor.squashY < 1 && Math.abs(contactFloor.squashX * contactFloor.squashY - 1) < 1e-10);
});

// ============================================================================
// 3. CharacterBehavior Tests
// ============================================================================

test('CharacterBehavior: moods map strictly to CHARACTER_EXPRESSIONS, gaze 2D/3D, breathing seed divergence, idempotent apply', () => {
  for (const mood of BEHAVIOR_MOOD_NAMES) {
    const expr = resolveBehaviorExpression(mood);
    assert.ok(CHARACTER_EXPRESSIONS.includes(expr), `Mood "${mood}" mapped to invalid expression "${expr}"`);
  }

  const rig2d = new StickCharacterRig({ id: 'b_actor', x: 0, y: 300 });
  const rig3d = createCharacterRig3D({ id: 'b_actor3d', position: [0, 0, 0] });
  const targets = {
    star2d: { x: 240, y: 210 },
    star3d: createCharacterRig3D({ id: 'star3d', position: [3, 2, 1.5] }),
  };

  // Seed divergence in breathing harmonics
  const b1 = evaluateBehaviorAtFrame(rig2d, { mood: 'curious', focusTargetId: 'star2d', energy: 0.7, notes: 'Tìm điểm nhấn'.normalize('NFD') }, 30, { seed: 101, targetsById: targets });
  const b2 = evaluateBehaviorAtFrame(rig2d, { mood: 'curious', focusTargetId: 'star2d', energy: 0.7, notes: 'Tìm điểm nhấn' }, 30, { seed: 202, targetsById: targets });
  assert.notEqual(b1.breath.phaseOffset, b2.breath.phaseOffset);
  assert.equal(b1.notes, 'Tìm điểm nhấn'.normalize('NFC'));
  assert.equal(b1.gaze.hasTarget, true);
  assert.ok(b1.gaze.eyeLookOffset.x > 0 && b1.gaze.eyeLookOffset.y < 0);

  // 3D gaze computes non-zero neck twist & abduction
  const b3 = evaluateBehaviorAtFrame(rig3d, { mood: 'happy', focusTargetId: 'star3d', energy: 0.8 }, 45, { seed: 7, targetsById: targets });
  assert.equal(b3.expression, 'excited');
  assert.equal(b3.gaze.hasTarget, true);
  assert.ok(Math.abs(b3.gaze.neckTwist3D) > 0.05);

  // Repeated applyBehaviorToRig calls at the same frame are 100% idempotent (zero drift)
  applyBehaviorToRig(rig2d, b1);
  const pose2dOnce = rig2d.evaluatePose();
  applyBehaviorToRig(rig2d, b1);
  const pose2dTwice = rig2d.evaluatePose();
  deepEqualSnap(pose2dOnce, pose2dTwice, '2D applyBehaviorToRig must be idempotent');

  applyBehaviorToRig(rig3d, b3);
  const pose3dOnce = { ...rig3d.pose };
  applyBehaviorToRig(rig3d, b3);
  const pose3dTwice = { ...rig3d.pose };
  deepEqualSnap(pose3dOnce, pose3dTwice, '3D applyBehaviorToRig must be idempotent');

  // Anticipation / hesitation beat personality multipliers
  const fastBeat = evaluateAnticipationBeat(10, { startFrame: 0, personality: { tempo: 2, anticipationScale: 1.5, overshootScale: 1.4 } });
  const slowBeat = evaluateAnticipationBeat(10, { startFrame: 0, personality: { tempo: 0.5, anticipationScale: 0.8, overshootScale: 0.6 } });
  assert.ok(fastBeat.totalFrames < slowBeat.totalFrames);

  const hes = scheduleReactionBeat(12, 10, { hesitationFrames: 5 });
  assert.equal(hes.phase, 'hesitation');
  assert.equal(hes.active, true);
  const postHes = scheduleReactionBeat(20, 10, { hesitationFrames: 5 });
  assert.notEqual(postHes.phase, 'hesitation');

  const cb = createCharacterBehavior({ mood: 'hesitant', focusTargetId: 'star2d', energy: 0.6 });
  assert.equal(cb.expression, 'thinking');
  assert.ok(cb.evaluateAtFrame(rig2d, 12, targets).expression === 'thinking');
});

// ============================================================================
// 4. ChoreographyDirector Tests
// ============================================================================

test('ChoreographyDirector: collision-free separation, sightlines, call-and-response, 3D spatial pan, zero duplicate cues', () => {
  // Coincident actors resolve deterministically with 0 violations
  const sep = resolvePersonalSpaceSeparation([
    { id: 'a', x: 0, y: 0 },
    { id: 'b', x: 0, y: 0 },
    { id: 'c', x: 20, y: 0 },
  ], { minSeparation: 120, maxIterations: 64, seed: 42 });
  assert.equal(sep.converged, true);
  assert.equal(sep.pairViolations, 0);
  assert.ok(sep.minObservedDistance >= 119.75);

  // Off-center 3D actor produces non-zero stereo spatial pan
  const left3d = createCharacterRig3D({ id: 'l3', position: [-3.5, 0, 0] });
  const right3d = createCharacterRig3D({ id: 'r3', position: [3.5, 0, 0] });
  const panL = computeSpatialPan(resolveActorAudioTarget(left3d));
  const panR = computeSpatialPan(resolveActorAudioTarget(right3d));
  assert.ok(panL < -0.5, `Expected negative pan for left 3D actor, got ${panL}`);
  assert.ok(panR > 0.5, `Expected positive pan for right 3D actor, got ${panR}`);

  // Full camera3d viewport projection path (left < 0, center === 0, right > 0)
  const cam3d = new Camera3D({ pos3d: [0, -8, 1.5], target3d: [0, 0, 0], fovDeg: 45 });
  const vp = new Viewport3D({ camera3d: cam3d, width: 1920, height: 1080 });
  const center3d = createCharacterRig3D({ id: 'c3', position: [0, 0, 0] });
  const vpPanL = computeSpatialPan(resolveActorAudioTarget(left3d, { viewport: vp, width: 1920, height: 1080 }));
  const vpPanC = computeSpatialPan(resolveActorAudioTarget(center3d, { viewport: vp, width: 1920, height: 1080 }));
  const vpPanR = computeSpatialPan(resolveActorAudioTarget(right3d, { viewport: vp, width: 1920, height: 1080 }));
  assert.ok(vpPanL < -0.1, `Viewport-projected left 3D pan must be negative, got ${vpPanL}`);
  assert.equal(vpPanC, 0, `Viewport-projected centered 3D pan must be 0, got ${vpPanC}`);
  assert.ok(vpPanR > 0.1, `Viewport-projected right 3D pan must be positive, got ${vpPanR}`);

  // Multi-actor blocking with beats, chapters, call-and-response weight transfers & reaction delay
  const heroA = new StickCharacterRig({ id: 'heroA', x: -20, y: 360 });
  const heroB = new StickCharacterRig({ id: 'heroB', x: 20, y: 360 });
  const locoA = createProceduralLocomotion({
    id: 'locoA',
    waypoints: [{ x: -300, y: 360 }, { x: 0, y: 360 }],
    durationFrames: 180,
    fps: 60,
  });

  const director = createChoreographyDirector({
    fps: 60,
    durationFrames: 180,
    minSeparation: 140,
    reactionDelayFrames: 10,
    actors: [
      { id: 'heroA', rig: heroA, locomotion: locoA, behavior: { mood: 'curious', energy: 0.7 } },
      { id: 'heroB', rig: heroB, anchor: { x: 0, y: 360 }, behavior: { mood: 'focused', energy: 0.5 } },
    ],
    chapters: [
      { id: 'ch1', label: 'Giới thiệu'.normalize('NFD'), startFrame: 0, endFrame: 180 },
    ],
    beats: [
      {
        id: 'beat1',
        label: 'Mở đầu',
        startFrame: 0,
        endFrame: 90,
        speakerId: 'heroA',
        weightTransfer: 0.75,
        cues: [{ id: 'intro_chime', frame: 10, preset: 'chime', volume: 0.6 }],
      },
      {
        id: 'beat2',
        label: 'Phản hồi',
        startFrame: 90,
        endFrame: 180,
        speakerId: 'heroB',
        weightTransfer: 0.8,
        actorMoods: { heroA: 'excited', heroB: 'proud' },
        cues: [{ id: 'reply_pop', frame: 95, preset: 'pop', volume: 0.65 }],
      },
    ],
  });

  // Zero pairwise overlaps across entire duration
  for (let f = 0; f < 180; f++) {
    const st = director.evaluateAtFrame(f);
    assert.equal(st.pairViolations, 0, `Pair violation at frame ${f}`);
    assert.ok(st.minObservedDistance >= 139.75);
  }

  // Call-and-response weight transfer & NFC chapter label
  const f20 = director.evaluateAtFrame(20);
  const f120 = director.evaluateAtFrame(120);
  assert.equal(f20.chapterLabel, 'Giới thiệu'.normalize('NFC'));
  assert.equal(f20.actors.heroA.weight, 0.75);
  assert.equal(f20.actors.heroB.weight, 0.25);
  assert.ok(Math.abs(f120.actors.heroB.weight - 0.8) < 1e-12);
  assert.ok(Math.abs(f120.actors.heroA.weight - 0.2) < 1e-12);

  // Lagged reaction delay: at frame 92 (only 2 frames after beat2 starts), heroA still looks at delayed speaker heroA
  const f92 = director.evaluateAtFrame(92);
  assert.equal(f92.speakerId, 'heroB');
  assert.equal(f92.actors.heroB.lookTargetId, 'heroA');
  assert.equal(f120.actors.heroA.lookTargetId, 'heroB');

  // Spatialized audio cues dedupe cleanly on repeated binds
  const tl = new Timeline({ fps: 60, duration: 3 });
  const bound1 = director.bindAudioCues(tl);
  assert.ok(bound1.length >= 2);
  const count1 = tl.sfxEvents.length;
  const bound2 = director.bindAudioCues(tl);
  assert.equal(bound2.length, 0);
  assert.equal(tl.sfxEvents.length, count1);

  // Apply to rigs cleanly
  director.applyAtFrame(120);
  assert.equal(heroA.expression, 'excited');
  assert.equal(heroB.expression, 'proud');
});

// ============================================================================
// 5. Chaos-Seek Determinism (`0 -> 600 -> 120 -> 600` bit-identical)
// ============================================================================

test('All 4 W13-M5 modules are bit-identical under chaos seeking (0 -> 600 -> 120 -> 600)', () => {
  const loco = createProceduralLocomotion({
    waypoints: [{ x: 0, y: 300 }, { x: 400, y: 300 }, { x: 100, y: 300 }],
    durationFrames: 601,
    fps: 60,
  });
  const grip = createPropGripTimeline({
    durationFrames: 601,
    groundY: 500,
    events: [
      { propId: 'p', actorId: 'a', socket: 'handR', mode: 'grab', frame: 0, endFrame: 100, position: { x: 50, y: 200 } },
      { propId: 'p', mode: 'throw', frame: 100, position: { x: 50, y: 200 }, velocity: { x: 100, y: -150 } },
    ],
  });
  const solver = createPhysicsBindingSolver([
    { socket: 'handR', targetId: 's1', mode: 'spring', stiffness: 120, damping: 12, seed: 11 },
    { socket: 'neck', targetId: 'c1', mode: 'cloth', stiffness: 90, damping: 10, seed: 12 },
  ], {
    durationFrames: 601,
    anchorTrajectories: {
      s1: (f) => ({ x: Math.sin(f * 0.05) * 100, y: 200 }),
      c1: (f) => ({ x: f * 0.8, y: 220 }),
    },
  });
  const rig = new StickCharacterRig({ id: 'seekRig', x: 0, y: 300 });
  const cb = createCharacterBehavior({ mood: 'excited', focusTargetId: 't', energy: 0.7 }, { seed: 99 });
  const targets = { t: { x: 300, y: 250 } };
  const dir = createChoreographyDirector({
    durationFrames: 601,
    actors: [
      { id: 'a', anchor: { x: -50, y: 300 } },
      { id: 'b', anchor: { x: -30, y: 300 } },
    ],
    beats: [{ id: 'b0', startFrame: 0, endFrame: 601, speakerId: 'a' }],
  });

  const seq = [0, 600, 120, 600];
  const lOut = seq.map((f) => loco.evaluateAtFrame(f));
  const gOut = seq.map((f) => grip.evaluatePropState('p', f));
  const sOut = seq.map((f) => solver.evaluateAllAtFrame(f));
  const bOut = seq.map((f) => cb.evaluateAtFrame(rig, f, targets));
  const dOut = seq.map((f) => dir.evaluateAtFrame(f));

  deepEqualSnap(lOut[1], lOut[3], 'locomotion seek 600 mismatch');
  deepEqualSnap(gOut[1], gOut[3], 'grip seek 600 mismatch');
  deepEqualSnap(sOut[1], sOut[3], 'physics solver seek 600 mismatch');
  deepEqualSnap(bOut[1], bOut[3], 'behavior seek 600 mismatch');
  deepEqualSnap(dOut[1], dOut[3], 'choreography seek 600 mismatch');
});

// ============================================================================
// 6. Hostile Validation (Prototype Pollution, Non-Plain, NaN/Inf, Unknown Enums)
// ============================================================================

test('Hostile validation rejects prototype pollution, non-enumerable keys, NaN/Inf, unknown enums/sockets/moods/presets', () => {
  for (const key of ['__proto__', 'constructor', 'prototype']) {
    assert.throws(() => validatePhysicsBinding(makeProtoPolluted(key, 1)), /Forbidden key/);
    assert.throws(() => normalizeBehaviorIntent(makeProtoPolluted(key, 1)), /Forbidden key/);
    assert.throws(() => bakeLocomotionPlan(makeProtoPolluted(key, 1)), /Forbidden key/);
    assert.throws(() => createChoreographyDirector(makeProtoPolluted(key, 1)), /Forbidden key/);
  }

  assert.throws(() => validatePhysicsBinding(makeNonEnumerable({ socket: 'handR', targetId: 'x' }, 'hidden', 1)), /Non-enumerable/);
  assert.throws(() => normalizeBehaviorIntent(makeNonEnumerable({ mood: 'neutral' }, 'hidden', 1)), /Non-enumerable/);
  assert.throws(() => bakeLocomotionPlan(makeNonEnumerable({ waypoints: [{ x: 0, y: 0 }, { x: 1, y: 0 }] }, 'hidden', 1)), /Non-enumerable/);
  assert.throws(() => createChoreographyDirector(makeNonEnumerable({ actors: [{ id: 'a' }] }, 'hidden', 1)), /Non-enumerable/);

  assert.throws(() => validatePhysicsBinding(new Date()), /plain object/);
  assert.throws(() => normalizeBehaviorIntent([]), /plain object/);
  assert.throws(() => validatePhysicsBinding({ socket: 'badSocket', targetId: 'x' }), /socket/);
  assert.throws(() => validatePhysicsBinding({ socket: 'handR', targetId: 'x', mode: 'explode' }), /mode/);
  assert.throws(() => validatePhysicsBinding({ socket: 'handR', targetId: 'x', stiffness: NaN }), /finite/);
  assert.throws(() => validatePhysicsBinding({ socket: 'handR', targetId: 'x', damping: Infinity }), /finite/);

  assert.throws(() => createPhysicsBindingSolver(Array.from({ length: 33 }, (_, i) => ({ socket: 'handR', targetId: `t${i}` }))), /<= 32/);

  assert.throws(() => resolveBehaviorExpression('furious_unknown'), /Unknown behavior mood/);
  assert.throws(() => normalizeBehaviorIntent({ mood: 'neutral', energy: 1.5 }), /\[0, 1\]/);
  assert.throws(() => normalizeBehaviorIntent({ mood: 'neutral', energy: NaN }), /finite/);

  assert.throws(() => bakeLocomotionPlan({}), /exactly one/);
  assert.throws(() => bakeLocomotionPlan({ waypoints: [{ x: 0, y: 0 }, { x: 10, y: 0 }], footstepPreset: 'step' }), /Unknown foley preset/);
  assert.throws(() => bakeLocomotionPlan({ waypoints: [{ x: 0, y: 0 }, { x: 10, y: 0 }], stanceDuty: 0.9 }), /\[0.4, 0.85\]/);
  assert.throws(() => bakeLocomotionPlan({ waypoints: [{ x: 0, y: 0 }, { x: 10, y: 0 }], leanSmoothWindow: 4 }), /odd/);

  assert.throws(() => createPropGripTimeline({
    events: [{ propId: 'x', actorId: 'a', socket: 'nose', mode: 'grab', frame: 0 }],
  }), /socket/);
  assert.throws(() => createPropGripTimeline({
    events: [{ propId: 'x', mode: 'teleport', frame: 0 }],
  }), /mode/);
  assert.throws(() => createPropGripTimeline({
    events: [{ propId: 'x', mode: 'throw', frame: 0, foleyPreset: 'notReal' }],
  }), /Unknown foleyPreset/);

  assert.throws(() => createChoreographyDirector({ actors: [] }), /non-empty/);
  assert.throws(() => createChoreographyDirector({ actors: [{ id: 'a' }, { id: 'a' }] }), /Duplicate/);
  assert.throws(() => resolvePersonalSpaceSeparation([{ id: 'a', x: 0, y: 0, pinned: true }, { id: 'b', x: 10, y: 0, pinned: true }], { minSeparation: 100 }), /Pinned actors/);
});

// ============================================================================
// 7. VisualAuditor Contract & Browser-Safety Hygiene Check
// ============================================================================

test('VisualAuditor preserves 15 runtime exports, 0 static studio/render imports, and imports all 4 W13-M5 modules in wrapper', async () => {
  const keys = Object.keys(VisualAuditorMod);
  assert.equal(keys.length, 15, `Expected 15 exports (14 named + default), got ${keys.length}: ${keys.join(', ')}`);
  assert.ok(keys.includes('default'));

  const vaSrc = await fs.readFile(path.join(REPO_ROOT, 'src/qa/visual-auditor.js'), 'utf8');
  for (const modPath of [
    '/src/primitives/procedural-locomotion.js',
    '/src/primitives/physical-interaction.js',
    '/src/primitives/character-behavior.js',
    '/src/director/choreography-director.js',
  ]) {
    assert.ok(vaSrc.includes(`'${modPath}'`), `buildSceneObjectWrapperSource must import ${modPath}`);
  }
  const staticImports = vaSrc.replace(/\/\*[\s\S]*?\*\//g, '').match(/^\s*import\s+[^;]+;/gm) || [];
  for (const stmt of staticImports) {
    assert.equal(/(?:^|\/)(?:studio|render)(?:\/|$)/.test(stmt), false, `Forbidden static import in visual-auditor.js: ${stmt}`);
  }

  // Verify zero Georgia, external URLs, Math.random, Date.now, performance.now, innerHTML, ctx.filter in the 4 new files
  for (const rel of [
    'src/primitives/procedural-locomotion.js',
    'src/primitives/physical-interaction.js',
    'src/primitives/character-behavior.js',
    'src/director/choreography-director.js',
  ]) {
    const code = await fs.readFile(path.join(REPO_ROOT, rel), 'utf8');
    for (const [name, re] of [
      ['node:*', /['"]node:/],
      ['studio/*', /['"][^'"]*\/studio\//],
      ['render/*', /['"][^'"]*\/render\//],
      ['Math.random', /\bMath\.random\s*\(/],
      ['Date.now', /\bDate\.now\s*\(/],
      ['performance.now', /\bperformance\.now\s*\(/],
      ['Georgia', /\bGeorgia\b/i],
      ['http/https URL', /https?:\/\//i],
      ['innerHTML', /\.innerHTML\b/],
      ['ctx.filter', /\.filter\s*=/],
    ]) {
      assert.equal(re.test(code), false, `${rel} violated constitutional invariant: ${name}`);
    }
  }
});

// Sanity check exported constants
test('Exported enum constants match expected contracts', () => {
  assert.deepStrictEqual(LOCOMOTION_MODES, ['walk', 'brisk', 'run']);
  assert.equal(DEFAULT_LOCOMOTION_CONFIG.fps, 60);
  assert.deepStrictEqual(GRIP_MODES, ['grab', 'release', 'throw', 'push', 'pull']);
  assert.deepStrictEqual(PHYSICS_BINDING_MODES, ['follow', 'cloth', 'rigid', 'spring', 'contact']);
  assert.equal(MAX_PHYSICS_BINDINGS_LIMIT, 32);
  assert.ok(BEHAVIOR_MOODS.neutral && DEFAULT_PERSONALITY.tempo === 1);
  assert.equal(DEFAULT_CHOREOGRAPHY_CONFIG.fps, 60);
});

// ============================================================================
// 8. Regression & Deep Edge-Case Suite (W13-M5 Adversarial Audit Fixes)
// ============================================================================

test('Regression: 3D stereo panning, 3D ground-plane separation, anchor z3 preservation & mixed cast applyAtFrame', () => {
  const cam3d = new Camera3D({ pos3d: [0, -8, 1.5], target3d: [0, 0, 0], fovDeg: 45 });
  const vp = new Viewport3D({ camera3d: cam3d, width: 1920, height: 1080 });

  // Viewport3D.projectToWorld & Camera3D.project both return center-origin coords (no -width/2 bias).
  for (const [pos, expectSign] of [[[-3.5, 0, 0], -1], [[0, 0, 0], 0], [[3.5, 0, 0], 1]]) {
    const actor = createCharacterRig3D({ id: 'a', position: pos });
    const pVp = computeSpatialPan(resolveActorAudioTarget(actor, { viewport: vp }));
    const pCam = computeSpatialPan(resolveActorAudioTarget(actor, { camera3d: cam3d }));
    assert.equal(pVp, pCam);
    if (expectSign === 0) assert.equal(pVp, 0);
    else assert.ok(pVp * expectSign > 0.1, `Expected pan sign ${expectSign} for ${pos}, got ${pVp}`);
  }

  // ProceduralLocomotion 3D footstep stereo cues respect center-origin Viewport3D.
  const loco3d = createProceduralLocomotion({
    id: 'walk_center_3d',
    space: '3d',
    waypoints: [{ x: -2, y: 0, z: 1.2 }, { x: 2, y: 0, z: 1.2 }],
    durationFrames: 180,
    fps: 60,
    strideLength: 1.0,
    adaptiveStride: false,
    walkSpeed: 1.2, briskSpeed: 2.0, runSpeed: 3.0,
    minStride: 0.7, maxStride: 1.5, maxLift: 0.35,
    hipHeight: 1.2, hipWidth3D: 0.28, maxFootReach: 1.3666667, pelvisBobAmp: 0.05,
    groundZ: 0,
  });
  const cues3d = loco3d.buildFootstepAudioCues(null, { viewport: vp });
  assert.ok(cues3d.some((c) => c.pan < 0) && cues3d.some((c) => c.pan > 0), '3D footsteps crossing x=0 must pan both L and R');

  // Two distinct default-id locomotion plans must not collide in WeakMap audio dedupe.
  const sharedTl = new Timeline({ fps: 60, duration: 4 });
  const lpA = bakeLocomotionPlan({ waypoints: [{ x: 0, y: 300 }, { x: 200, y: 300 }], durationFrames: 120 });
  const lpB = bakeLocomotionPlan({ waypoints: [{ x: 0, y: 300 }, { x: 200, y: 300 }], durationFrames: 120 });
  const lenA = lpA.buildFootstepAudioCues(sharedTl).length;
  assert.equal(sharedTl.sfxEvents.length, lenA);
  const lenB = lpB.buildFootstepAudioCues(sharedTl).length;
  assert.equal(sharedTl.sfxEvents.length, lenA + lenB);

  // 3D anchor z3 is preserved verbatim (never overwritten with -y3).
  const rigZ = createCharacterRig3D({ id: 'rigZ', position: [1, 2, 0.5] });
  const dirZ = createChoreographyDirector({
    durationFrames: 10,
    minSeparation: 0.5,
    actors: [{ id: 'rigZ', rig: rigZ }],
  });
  assert.deepStrictEqual(dirZ.evaluateAtFrame(0).actors.rigZ.position, [1, 2, 0.5]);

  // 3D separation operates on horizontal (x3, y3) and honors vertical stacking dz.
  const sepDepth = resolvePersonalSpaceSeparation([
    { id: 'a', position: [0, -2, 0] },
    { id: 'b', position: [0, 2, 0] },
  ], { minSeparation: 1.0 });
  assert.equal(sepDepth.displacements.a.magnitude, 0);
  assert.deepStrictEqual(sepDepth.positions.a, { x: 0, y: -2, z: 0 });
  const sepStacked = resolvePersonalSpaceSeparation([
    { id: 'top', position: [0, 0, 3] },
    { id: 'bot', position: [0, 0, 0] },
  ], { minSeparation: 1.0 });
  assert.equal(sepStacked.displacements.top.magnitude, 0);
  assert.equal(sepStacked.displacements.bot.magnitude, 0);

  // Mixed 2D + 3D cast with propTimeline, prop-targeted gaze, array focusTarget & mismatched fps rejection.
  const hero2 = new StickCharacterRig({ id: 'hero2', x: -120, y: -216 });
  const hero3 = createCharacterRig3D({ id: 'hero3', position: [0.5, 0, 1.2] });
  const orb = { x: 250, y: -320, rotation: 0 };
  const ptl = new PropGripTimeline({
    durationFrames: 30,
    events: [{ propId: 'orb', actorId: 'hero2', socket: 'handR', mode: 'grab', frame: 0, endFrame: 20 }],
  });
  const mixedDir = createChoreographyDirector({
    fps: 60,
    durationFrames: 30,
    minSeparation: 120,
    actors: [
      { id: 'hero2', rig: hero2, behavior: { mood: 'curious', focusTargetId: 'orb' } },
      { id: 'hero3', rig: hero3, behavior: { mood: 'focused' } },
    ],
    beats: [{ id: 'b0', startFrame: 0, endFrame: 30, focusTarget: [300, 0, 100] }],
    propTimeline: ptl,
    propsById: { orb },
  });
  mixedDir.applyAtFrame(10);
  assert.equal(hero2.expression, 'curious');
  assert.ok(hero2.eyeLookOffset.x !== 0 || hero2.eyeLookOffset.y !== 0, 'hero2 must gaze at grabbed prop orb');
  assert.equal(mixedDir.evaluateAtFrame(0).actors.hero2.lookAt.x, 300);

  assert.throws(() => createChoreographyDirector({
    fps: 60,
    durationFrames: 60,
    actors: [{ id: 'a', locomotion: bakeLocomotionPlan({ fps: 30, waypoints: [{ x: 0, y: 0 }, { x: 100, y: 0 }], durationFrames: 30 }) }],
  }), /fps/);
  assert.throws(() => mixedDir.applyAtFrame(0, { bogus: 1 }), /Unknown key/);
});

test('Regression: PropGripTimeline handoff default frame, unbounded elastic/damped bounce, Coulomb friction, 3D auto-velocity throw', () => {
  // Omitted handoffTo.frame on release promotes immediate same-frame grab instead of silently dropping.
  const htl = new PropGripTimeline({
    durationFrames: 60,
    events: [
      { propId: 'cup', mode: 'release', frame: 20, position: { x: 10, y: 20 }, handoffTo: { actorId: 'b', socket: 'handL' } },
    ],
  });
  const grabbed = htl.evaluatePropState('cup', 25);
  assert.equal(grabbed.mode, 'grab');
  assert.equal(grabbed.holderId, 'b');
  assert.equal(grabbed.socket, 'handL');
  const hCues = htl.buildInteractionAudioCues();
  assert.ok(hCues.some((c) => c.kind === 'release') && hCues.some((c) => c.kind === 'grab'));

  assert.throws(() => new PropGripTimeline({
    durationFrames: 60,
    events: [{ propId: 'x', mode: 'throw', frame: 0, handoffTo: { actorId: 'b', socket: 'handL' } }],
  }), /only supported on 'release' or 'grab'/);

  // Damped bouncing (>8 bounces) settles strictly to ground (no mid-bounce freeze).
  const dampTl = new PropGripTimeline({
    fps: 60, durationFrames: 600, gravity: 1000, groundY: 500,
    events: [{ propId: 'bb', mode: 'throw', frame: 0, position: { x: 0, y: 400 }, velocity: { x: 0, y: 0 }, restitution: 0.9 }],
  });
  const settled = dampTl.evaluatePropState('bb', 599);
  assert.equal(settled.position.y, 500);
  assert.equal(settled.velocity.y, 0);
  assert.equal(settled.contactAlpha, 1);

  // Perfectly elastic bounce (restitution: 1) stays strictly in [400, 500] forever.
  const elasticTl = new PropGripTimeline({
    fps: 60, durationFrames: 6000, gravity: 1000, groundY: 500,
    events: [{ propId: 'eb', mode: 'throw', frame: 0, position: { x: 0, y: 400 }, velocity: { x: 0, y: 0 }, restitution: 1 }],
  });
  for (const f of [100, 500, 2000, 5999]) {
    const s = elasticTl.evaluatePropState('eb', f);
    assert.ok(s.position.y >= 400 - 1e-6 && s.position.y <= 500 + 1e-6, `elastic ball out of bounds at f=${f}: ${s.position.y}`);
  }

  // Coulomb sliding friction decelerates position & velocity consistently to exact rest.
  const fricTl = new PropGripTimeline({
    fps: 60, durationFrames: 240, gravity: 1000, groundY: 500,
    events: [{ propId: 'p', mode: 'throw', frame: 0, position: { x: 0, y: 500 }, velocity: { x: 100, y: 0 }, restitution: 0, friction: 1 }],
  });
  const slideMid = fricTl.evaluatePropState('p', 3);
  assert.ok(Math.abs(slideMid.position.x - 3.75) < 1e-9);
  assert.ok(Math.abs(slideMid.velocity.x - 50) < 1e-9);
  const slideStop = fricTl.evaluatePropState('p', 120);
  assert.equal(slideStop.position.x, 5);
  assert.equal(slideStop.velocity.x, 0);

  // 3D throw with finite-difference release velocity and explicit position: null fallback.
  const t3d = new PropGripTimeline({
    space: '3d', fps: 60, durationFrames: 180, gravity: 9.81, groundZ: 0,
    events: [
      { propId: 'orb', actorId: 'a', socket: 'handR', mode: 'grab', frame: 0, endFrame: 30 },
      { propId: 'orb', mode: 'throw', frame: 30, position: null, velocity: null, restitution: 0.5 },
    ],
    actorSampler: (_aid, _sock, f) => [f * 0.05, 0, 2.0],
  });
  const r30 = t3d.evaluatePropState('orb', 30);
  assert.deepStrictEqual(r30.position, [1.5, 0, 2]);
  assert.ok(Math.abs(r30.velocity[0] - 3.0) < 1e-9);
  const r60 = t3d.evaluatePropState('orb', 60);
  assert.ok(Math.abs(r60.position[2] - (2.0 - 0.5 * 9.81 * 0.5 * 0.5)) < 1e-9);
});

test('Regression: PhysicsBindingSolver auto-created PhysicsWorld2D floor & SimTrace minimal channels; CharacterBehavior & pause-to-walk', async () => {
  const { SimTrace } = await import('../src/index.js');

  // Auto-created PhysicsWorld2D collides with groundY (2D) & groundZ (3D) instead of falling to infinity.
  const auto2d = new PhysicsBindingSolver(
    [{ socket: 'handR', targetId: 'box2', mode: 'rigid', stiffness: 100, damping: 0, seed: 1 }],
    { durationFrames: 180, groundY: 500, restitution: 0.2, anchorTrajectories: { box2: () => ({ x: 0, y: 450 }) } },
  );
  const floor2d = auto2d.evaluateBindingAtFrame('box2', 179);
  assert.ok(floor2d.position.y <= 483 && floor2d.position.y >= 480, `2D auto PhysicsWorld2D fell through floor: ${floor2d.position.y}`);

  const auto3d = new PhysicsBindingSolver(
    [{ socket: 'handR', targetId: 'box3', mode: 'rigid', stiffness: 100, damping: 0, seed: 1 }],
    { space: '3d', durationFrames: 180, groundZ: 0, restitution: 0.2, anchorTrajectories: { box3: () => [0, 2, 1.5] } },
  );
  const floor3d = auto3d.evaluateBindingAtFrame('box3', 179);
  assert.ok(floor3d.position[2] >= 0.17 && floor3d.position[2] <= 0.35, `3D auto PhysicsWorld2D missed groundZ: ${floor3d.position[2]}`);

  // External SimTrace with 2 entities and only ['x', 'y'] channels reads entity 1 without crashing on missing 'angle'.
  const trace = new SimTrace({
    fps: 60, durationInFrames: 10, entityCount: 2, channels: ['x', 'y'],
    data: new Float32Array(10 * 2 * 2).map((_, i) => i),
  });
  const trSolver = new PhysicsBindingSolver(
    [{ socket: 'handR', targetId: 'e1', mode: 'rigid', stiffness: 100, damping: 10, seed: 1 }],
    { durationFrames: 10, simTrace: trace, bodyIds: { e1: 1 } },
  );
  assert.deepStrictEqual(trSolver.evaluateBindingAtFrame('e1', 0).position, { x: 2, y: 3 });
  assert.throws(() => new PhysicsBindingSolver(
    [{ socket: 'handR', targetId: 'eBad', mode: 'rigid', stiffness: 100, damping: 10, seed: 1 }],
    { durationFrames: 10, simTrace: trace },
  ), /Cannot resolve bodyId/);

  // Extreme overdamped spring precision
  const s = 5000 + Math.sqrt(5000 * 5000 - 1);
  const r1 = -0.01 / s;
  const r2 = -0.01 * s;
  const c1 = (-r2 * 100) / (r1 - r2);
  const c2 = 100 - c1;
  const exactOd = c1 * Math.exp(r1) + c2 * Math.exp(r2);
  assert.ok(Math.abs(evaluateAnalyticSpringStep(100, 0, 0, 0.01, 5000, 1).x - exactOd) < 1e-12);

  // CharacterBehavior 3D depth-only gaze, behind-left yaw sign, pose3d manual edit, usePoseLayer:false idempotency, reactionBeats hygiene
  const g3 = createCharacterRig3D({ id: 'g3', position: [0, 0, 0] });
  const depthRes = evaluateBehaviorAtFrame(g3, { mood: 'curious', focusTargetId: 'side' }, 0, {
    targetsById: { side: { type: 'CharacterRig3D', position: [0, 3, 0] } },
  });
  assert.equal(depthRes.gaze.hasTarget, true);
  assert.ok(depthRes.gaze.neckTwist3D > 0.1);
  const behindRes = evaluateBehaviorAtFrame(g3, { mood: 'curious', focusTargetId: 'bk' }, 0, {
    targetsById: { bk: { type: 'CharacterRig3D', position: [-3, 2, 0] } },
  });
  assert.ok(behindRes.gaze.neckTwist3D > 0, `behind-left target must turn neck toward +Y, got ${behindRes.gaze.neckTwist3D}`);

  const subtleRes = evaluateBehaviorAtFrame(g3, { mood: 'neutral', focusTargetId: 't' }, 0, {
    targetsById: { t: { type: 'CharacterRig3D', position: [3, 0.3, 0] } },
  });
  applyBehaviorToRig(g3, subtleRes);
  g3.pose3d.headTilt.twist = 0.2;
  applyBehaviorToRig(g3, subtleRes);
  const expectedTwist = 0.2 + subtleRes.gaze.neckTwist3D;
  assert.ok(Math.abs(g3.pose3d.headTilt.twist - expectedTwist) < 1e-9);
  applyBehaviorToRig(g3, subtleRes);
  assert.ok(Math.abs(g3.pose3d.headTilt.twist - expectedTwist) < 1e-9);

  assert.throws(() => evaluateBehaviorAtFrame(g3, { mood: 'neutral' }, 1, { reactionBeats: [new Date()] }), /plain object/);
  assert.throws(() => evaluateBehaviorAtFrame(g3, { mood: 'neutral' }, 1, { reactionBeats: [makeNonEnumerable({ triggerFrame: 1 }, 'x', 1)] }), /Non-enumerable/);
  assert.throws(() => evaluateBehaviorAtFrame(g3, { mood: 'neutral' }, 1, { seed: 0x1_0000_0000 }), /4294967295/);

  const rigNoLayer = new StickCharacterRig({ id: 'r2', x: 0, y: 300 });
  const bRes2 = evaluateBehaviorAtFrame(rigNoLayer, { mood: 'curious', focusTargetId: 't' }, 10, { targetsById: { t: { x: 100, y: 200 } } });
  applyBehaviorToRig(rigNoLayer, bRes2, { usePoseLayer: false });
  const h1 = rigNoLayer.pose.headTilt;
  applyBehaviorToRig(rigNoLayer, bRes2, { usePoseLayer: false });
  assert.equal(rigNoLayer.pose.headTilt, h1);

  // Pause-to-walk keeps foot directly under hip during leading pause; 3D depth accel leans forward; preserveUpperBody keeps hand IK.
  const pwalk = bakeLocomotionPlan({
    pathFn: (u) => (u < 0.3 ? { x: 100, y: 400 } : { x: 100 + 300 * ((u - 0.3) / 0.7), y: 400 }),
    durationFrames: 180, fps: 60, strideLength: 90, adaptiveStride: false, groundY: 472,
  });
  assert.equal(pwalk.evaluateAtFrame(0).footL.world.x, 100);
  assert.equal(pwalk.leftWindows[0].isPausedOnly, true);

  const depthLoco = bakeLocomotionPlan({
    space: '3d',
    pathFn: (u) => ({ x: 0, y: 4 * u * u, z: 1.2 }),
    durationFrames: 120, fps: 60,
    walkSpeed: 1, briskSpeed: 2, runSpeed: 3,
    minStride: 0.7, maxStride: 1.5, hipHeight: 1.2, pelvisBobAmp: 0.05, maxFootReach: 1.36,
  });
  assert.ok(depthLoco.evaluateAtFrame(60).torsoTilt > 0, '3D depth acceleration must lean torso forward');

  const upperRig = new StickCharacterRig({ id: 'uRig', height: 180 });
  upperRig.setIkTarget('handR', { x: 40, y: -40 });
  pwalk.applyToRig(upperRig, 100, { preserveUpperBody: true });
  assert.deepStrictEqual(upperRig.ikTargets.handR, { x: 40, y: -40 });
});

// ============================================================================
// 9. Hostile Line-by-Line QA Remediation Suite (C1-C4, H1-H7, M1-M14, L1-L10)
// ============================================================================

test('Remediation C1: bouncing throw with Coulomb friction is C0-continuous (no backwards teleport on settle)', () => {
  // 2D bouncing throw with friction
  const tl2 = new PropGripTimeline({
    fps: 60,
    durationFrames: 300,
    gravity: 1000,
    groundY: 500,
    events: [
      { propId: 'b2', mode: 'throw', frame: 0, position: { x: 0, y: 300 }, velocity: { x: 200, y: 0 }, restitution: 0.5, friction: 0.5 },
    ],
  });
  let prevX = -Infinity;
  let maxBackStep = 0;
  for (let f = 0; f < 300; f++) {
    const st = tl2.evaluatePropState('b2', f);
    if (st.position.x < prevX) maxBackStep = Math.max(maxBackStep, prevX - st.position.x);
    prevX = st.position.x;
  }
  assert.equal(maxBackStep, 0, `2D bouncing throw with friction teleported backwards by ${maxBackStep} px`);
  const end2 = tl2.evaluatePropState('b2', 299);
  assert.equal(end2.position.y, 500);
  assert.equal(end2.velocity.x, 0);
  assert.ok(end2.position.x > 370, `Expected forward settled position, got ${end2.position.x}`);

  // 3D bouncing throw with friction
  const tl3 = new PropGripTimeline({
    space: '3d',
    fps: 60,
    durationFrames: 360,
    gravity: 9.81,
    groundZ: 0,
    events: [
      { propId: 'b3', mode: 'throw', frame: 0, position: [0, 0, 2], velocity: [2, 1, 0], restitution: 0.5, friction: 0.4 },
    ],
  });
  let prevX3 = -Infinity;
  let prevY3 = -Infinity;
  for (let f = 0; f < 360; f++) {
    const st = tl3.evaluatePropState('b3', f);
    assert.ok(st.position[0] >= prevX3 - 1e-12, `3D bouncing throw x jumped backwards at frame ${f}: ${st.position[0]} < ${prevX3}`);
    assert.ok(st.position[1] >= prevY3 - 1e-12, `3D bouncing throw y jumped backwards at frame ${f}: ${st.position[1]} < ${prevY3}`);
    prevX3 = st.position[0];
    prevY3 = st.position[1];
  }
  assert.equal(tl3.evaluatePropState('b3', 359).position[2], 0);
});

test('Remediation C2 & M14: bindAudioCues is call-order invariant, pans virtual rigless actors, rejects overlapping beats & dup cue ids', () => {
  const mkScenario = () => {
    const rigA = new StickCharacterRig({ id: 'a', x: -500, y: 300 });
    const rigB = new StickCharacterRig({ id: 'b', x: 500, y: 300 });
    const locoA = createProceduralLocomotion({
      id: 'locA',
      waypoints: [{ x: -600, y: 300 }, { x: 600, y: 300 }],
      durationFrames: 120,
      fps: 60,
    });
    const ptl = new PropGripTimeline({
      durationFrames: 120,
      events: [
        { id: 'grab1', propId: 'ball', actorId: 'a', socket: 'handR', mode: 'grab', frame: 0, endFrame: 60 },
        { id: 'grab2', propId: 'ball', actorId: 'b', socket: 'handL', mode: 'grab', frame: 60, endFrame: 120 },
      ],
    });
    const dir = createChoreographyDirector({
      durationFrames: 120,
      minSeparation: 100,
      actors: [
        { id: 'a', rig: rigA, locomotion: locoA },
        { id: 'b', rig: rigB, anchor: { x: 500, y: 300 } },
        { id: 'ghost', anchor: { x: -700, y: 300 } },
      ],
      beats: [
        { id: 'b1', startFrame: 0, endFrame: 60, speakerId: 'a', cues: [{ id: 'c1', frame: 10, preset: 'tick' }] },
        { id: 'b2', startFrame: 60, endFrame: 120, speakerId: 'ghost', cues: [{ id: 'c2', frame: 70, preset: 'pop' }] },
      ],
      propTimeline: ptl,
      propsById: { ball: { x: 0, y: 0 } },
    });
    return { dir, rigA };
  };

  const s1 = mkScenario();
  const s2 = mkScenario();
  const cuesBefore = s1.dir.bindAudioCues([]);
  s2.dir.applyAtFrame(110);
  const cuesAfter = s2.dir.bindAudioCues([]);
  assert.deepStrictEqual(cuesBefore, cuesAfter, 'bindAudioCues pan must be strictly independent of applyAtFrame call order');
  const grab1 = cuesBefore.find((c) => c.id === 'grab1_cue');
  assert.ok(grab1 && grab1.pan < -0.2, `grab1 at frame 0 must pan left, got ${grab1?.pan}`);

  // Virtual rigless actor prop cue panning
  const virtPtl = new PropGripTimeline({
    durationFrames: 60,
    events: [{ id: 'vg', propId: 'orb', actorId: 'virtR', socket: 'handR', mode: 'grab', frame: 0, endFrame: 60 }],
  });
  const virtDir = createChoreographyDirector({
    durationFrames: 60,
    actors: [{ id: 'virtR', anchor: { x: 640, y: 300 } }],
    propTimeline: virtPtl,
    propsById: { orb: { x: 0, y: 0 } },
  });
  const vCues = virtDir.bindAudioCues([]);
  const vgCue = vCues.find((c) => c.id === 'vg_cue');
  assert.ok(vgCue && vgCue.pan > 0.3, `Virtual rigless actor prop cue must pan right, got ${vgCue?.pan}`);

  // Overlapping beats rejected loudly
  assert.throws(() => createChoreographyDirector({
    durationFrames: 120,
    actors: [{ id: 'a' }],
    beats: [
      { id: 'b1', startFrame: 0, endFrame: 60 },
      { id: 'b2', startFrame: 40, endFrame: 100 },
    ],
  }), /Overlapping beats/);

  // Duplicate explicit beat.cues[].id rejected loudly
  assert.throws(() => createChoreographyDirector({
    durationFrames: 120,
    actors: [{ id: 'a' }],
    beats: [
      { id: 'b1', startFrame: 0, endFrame: 60, cues: [{ id: 'dup', frame: 5, preset: 'tick' }] },
      { id: 'b2', startFrame: 60, endFrame: 120, cues: [{ id: 'dup', frame: 65, preset: 'pop' }] },
    ],
  }), /Duplicate cue id/);
});

test('Remediation C3 & C4 & L4 & L8: FORBIDDEN_KEYS across all IDs/Maps, Object.create(null) outputs, Symbol keys, dup NFC keys, built-in rejection', () => {
  for (const bad of ['__proto__', 'constructor', 'prototype']) {
    assert.throws(() => validatePhysicsBinding({ socket: 'handR', targetId: bad }), /Forbidden key/);
    assert.throws(() => createPropGripTimeline({ events: [{ propId: bad, mode: 'release', frame: 0 }] }), /Forbidden key/);
    assert.throws(() => createPropGripTimeline({ events: [{ propId: 'p', actorId: bad, socket: 'handR', mode: 'grab', frame: 0 }] }), /Forbidden key/);
    assert.throws(() => createPropGripTimeline({ events: [{ id: bad, propId: 'p', mode: 'release', frame: 0 }] }), /Forbidden key/);
    assert.throws(() => bakeLocomotionPlan({ id: bad, waypoints: [{ x: 0, y: 0 }, { x: 10, y: 0 }] }), /Forbidden key/);
    assert.throws(() => resolvePersonalSpaceSeparation([{ id: bad, x: 0, y: 0 }]), /Forbidden key/);
    assert.throws(() => computeActorSightlines([{ id: bad, x: 0, y: 0 }]), /Forbidden key/);
    assert.throws(() => createChoreographyDirector({ actors: [{ id: bad }] }), /Forbidden key/);
    assert.throws(() => createChoreographyDirector({ actors: [{ id: 'a' }], beats: [{ id: bad, startFrame: 0, endFrame: 10 }] }), /Forbidden key/);
    assert.throws(() => createChoreographyDirector({ actors: [{ id: 'a' }], chapters: [{ id: bad, startFrame: 0, endFrame: 10 }] }), /Forbidden key/);
    assert.throws(() => createChoreographyDirector({ actors: [{ id: 'a' }], beats: [{ id: 'b', startFrame: 0, endFrame: 10, cues: [{ id: bad, preset: 'tick' }] }] }), /Forbidden key/);
    assert.throws(() => createChoreographyDirector({ actors: [{ id: 'a' }], propsById: new Map([[bad, { x: 0, y: 0 }]]) }), /Forbidden key/);
    assert.throws(() => applyBehaviorToRig(new StickCharacterRig({ id: 'r' }), { expression: 'neutral', poseDelta: {} }, { layerId: bad }), /Forbidden key/);
  }
  assert.throws(() => createChoreographyDirector({ actors: [{ id: 'a' }], propsById: new Map([['  ', { x: 0, y: 0 }]]) }), /non-empty/);

  // Null-prototype output dictionaries
  const sep = resolvePersonalSpaceSeparation([{ id: 'a', x: 0, y: 0 }, { id: 'b', x: 200, y: 0 }]);
  assert.equal(Object.getPrototypeOf(sep.positions), null);
  assert.equal(Object.getPrototypeOf(sep.displacements), null);
  const sl = computeActorSightlines([{ id: 'a', x: 0, y: 0 }, { id: 'b', x: 200, y: 0 }]);
  assert.equal(Object.getPrototypeOf(sl), null);
  const dir = createChoreographyDirector({ durationFrames: 10, actors: [{ id: 'a' }] });
  assert.equal(Object.getPrototypeOf(dir.evaluateAtFrame(0).actors), null);
  const solver = createPhysicsBindingSolver([{ socket: 'handR', targetId: 't0', mode: 'follow' }], { durationFrames: 5 });
  assert.equal(Object.getPrototypeOf(solver.evaluateAllAtFrame(0)), null);
  const ptl = createPropGripTimeline({ durationFrames: 10, events: [{ propId: 'p', mode: 'release', frame: 0 }] });
  assert.equal(Object.getPrototypeOf(ptl.applyToProps({}, {}, 0)), null);

  // Own Symbol keys rejected across all 4 modules
  const sym = Symbol('s');
  assert.throws(() => validatePhysicsBinding({ socket: 'handR', targetId: 'x', [sym]: 1 }), /Symbol/);
  assert.throws(() => normalizeBehaviorIntent({ mood: 'neutral', [sym]: 1 }), /Symbol/);
  assert.throws(() => bakeLocomotionPlan({ waypoints: [{ x: 0, y: 0 }, { x: 10, y: 0 }], [sym]: 1 }), /Symbol/);
  assert.throws(() => createChoreographyDirector({ actors: [{ id: 'a' }], [sym]: 1 }), /Symbol/);

  // Duplicate NFC-normalized keys rejected
  const nfcKey = 'cà'.normalize('NFC');
  const nfdKey = 'cà'.normalize('NFD');
  assert.throws(() => createChoreographyDirector({
    actors: [{ id: nfcKey }],
    beats: [{ id: 'b', startFrame: 0, endFrame: 10, actorAnchors: { [nfcKey]: { x: 0, y: 0 }, [nfdKey]: { x: 1, y: 0 } } }],
  }), /Duplicate NFC/);
  assert.throws(() => createChoreographyDirector({
    actors: [{ id: 'a' }],
    propsById: { [nfcKey]: { x: 0, y: 0 }, [nfdKey]: { x: 1, y: 0 } },
  }), /Duplicate NFC/);

  // Non-plain built-ins rejected by separation & sightlines
  for (const badObj of [new Date(), /abc/, new Map(), new Set()]) {
    assert.throws(() => resolvePersonalSpaceSeparation([badObj]), /plain object/);
    assert.throws(() => computeActorSightlines([badObj]), /plain object/);
  }
});

test('Remediation H1 & H5 & H7 & M7 & L2 & L5 & L10: 3D gaze transform/sign/continuity, mixed units, focusTarget injection, per-bone tracking, layer reset', () => {
  // H1: facing === -1 yaw sign, rig.rotation local transform, behind-head continuity, headAbduction3D sign
  const rigNeg = createCharacterRig3D({ id: 'neg', position: [0, 0, 0], facing: -1 });
  const rNeg = evaluateBehaviorAtFrame(rigNeg, { mood: 'neutral', focusTargetId: 't' }, 0, {
    targetsById: { t: { type: 'CharacterRig3D', position: [-3, 2, 0] } },
  });
  // For facing=-1, forward is [-1,0,0]; rotZ(twist)*[-1,0,0] = [-cos, -sin, 0], so +y requires twist < 0
  assert.ok(rNeg.gaze.neckTwist3D < -0.1, `facing=-1 looking at [-3,2,0] must have negative twist, got ${rNeg.gaze.neckTwist3D}`);
  // Positive local +Y target requires negative abduction so rotX(abd)*[0,0,1] tilts up toward +Y
  assert.ok(rNeg.gaze.headAbduction3D < 0, `headAbduction3D must be negative for +localY, got ${rNeg.gaze.headAbduction3D}`);

  const rigRot = createCharacterRig3D({ id: 'rot', position: [0, 0, 0], facing: 1, rotation: [0, Math.PI / 2, 0] });
  const rRot = evaluateBehaviorAtFrame(rigRot, { mood: 'neutral', focusTargetId: 'ahead' }, 0, {
    targetsById: { ahead: { type: 'CharacterRig3D', position: [0, 3, 0] } },
  });
  assert.ok(Math.abs(rRot.gaze.neckTwist3D) < 1e-6, `rig rotated +90deg facing [0,3,0] must have ~0 twist, got ${rRot.gaze.neckTwist3D}`);

  const rigPos = createCharacterRig3D({ id: 'pos', position: [0, 0, 0], facing: 1 });
  const bPlus = evaluateBehaviorAtFrame(rigPos, { mood: 'neutral', focusTargetId: 't' }, 0, {
    targetsById: { t: { type: 'CharacterRig3D', position: [-3, 0.01, 0] } },
  });
  const bMinus = evaluateBehaviorAtFrame(rigPos, { mood: 'neutral', focusTargetId: 't' }, 0, {
    targetsById: { t: { type: 'CharacterRig3D', position: [-3, -0.01, 0] } },
  });
  assert.ok(Math.abs(bPlus.gaze.neckTwist3D - bMinus.gaze.neckTwist3D) < 0.05, 'behind-head yaw must not snap ±max');

  // H5: worldToPxScale in evaluateBehaviorAtFrame (2D actor looking at 3D target [2,0,0] = 360px > 100px)
  const r2 = new StickCharacterRig({ id: 'r2', x: 100, y: 0 });
  const gMixed = evaluateBehaviorAtFrame(r2, { mood: 'neutral', focusTargetId: 't3' }, 0, {
    worldToPxScale: 180,
    targetsById: { t3: { type: 'CharacterRig3D', position: [2, 0, 0] } },
  });
  assert.ok(gMixed.gaze.eyeLookOffset.x > 0.9, `2D actor at x=100 must look right at 3D x=2m (360px), got ${gMixed.gaze.eyeLookOffset.x}`);

  // H5: mixed-space ChoreographyDirector sightInput keeps pixels consistent so a2 faces 3D speaker a3 at x=2m (360px)
  const a2 = new StickCharacterRig({ id: 'a2', x: 100, y: 300 });
  const a3 = createCharacterRig3D({ id: 'a3', position: [2, 0, -300 / 180] });
  const mixDir = createChoreographyDirector({
    durationFrames: 30,
    minSeparation: 100,
    worldToPxScale: 180,
    actors: [
      { id: 'a2', rig: a2, behavior: { mood: 'curious' } },
      { id: 'a3', rig: a3, behavior: { mood: 'focused' } },
    ],
    beats: [{ id: 'b0', startFrame: 0, endFrame: 30, speakerId: 'a3' }],
  });
  assert.equal(mixDir.evaluateAtFrame(0).actors.a2.facing, 1, '2D actor at 100px must face right toward 3D speaker at 2m (360px)');

  // H5: beat.focusTarget injected into targetsById inside applyAtFrame
  const solo = new StickCharacterRig({ id: 'solo', x: 0, y: 300 });
  const soloDir = createChoreographyDirector({
    durationFrames: 20,
    actors: [{ id: 'solo', rig: solo, behavior: { mood: 'curious' } }],
    beats: [{ id: 'b0', startFrame: 0, endFrame: 20, focusTarget: { x: 400, y: 100 } }],
  });
  soloDir.applyAtFrame(5);
  assert.ok(solo.eyeLookOffset.x > 0 && solo.eyeLookOffset.y < 0, 'solo actor must gaze at injected beat.focusTarget');

  // H7: applyBehaviorToRig({ usePoseLayer: false }) mixed with loco.applyToRig({ preserveUpperBody: true }) never blows up
  const mixRig = new StickCharacterRig({ id: 'mixRig', height: 180 });
  const mixLoco = createProceduralLocomotion({
    waypoints: [{ x: 0, y: 400 }, { x: 300, y: 400 }],
    durationFrames: 60,
  });
  const beh = evaluateBehaviorAtFrame(mixRig, { mood: 'curious', energy: 0.5 }, 10);
  const expectedHead = mixRig.pose.headTilt + beh.poseDelta.headTilt;
  for (let f = 0; f < 15; f++) {
    mixLoco.applyToRig(mixRig, f, { preserveUpperBody: true });
    applyBehaviorToRig(mixRig, beh, { usePoseLayer: false });
  }
  assert.ok(Math.abs(mixRig.pose.headTilt - expectedHead) < 1e-9, `headTilt drifted: ${mixRig.pose.headTilt} vs ${expectedHead}`);

  // M7: pre-existing layerId resets mode/mask/order
  const layerRig = new StickCharacterRig({ id: 'lr' });
  layerRig.addPoseLayer({ id: '__behavior_intent', mode: 'override', mask: 'legs', order: 1, pose: { hipL: 0.5 } });
  applyBehaviorToRig(layerRig, beh);
  const patchedLayer = layerRig.poseLayers.find((l) => l.id === '__behavior_intent');
  assert.equal(patchedLayer.mode, 'additive');
  assert.equal(patchedLayer.order, 90);
  assert.equal(patchedLayer.mask.headTilt, 1);
  assert.equal(patchedLayer.mask.hipL, 0);

  // L2: CharacterBehavior reactionBeats deep-clone, non-array rejection, actorId type check
  const srcBeats = [{ triggerFrame: 5, amplitude: 0.5 }];
  const cbObj = new CharacterBehavior({ mood: 'neutral' }, { actorId: 'hero', reactionBeats: srcBeats });
  srcBeats[0].amplitude = 99;
  assert.equal(cbObj.reactionBeats[0].amplitude, 0.5);
  assert.throws(() => new CharacterBehavior({ mood: 'neutral' }, { reactionBeats: 'nope' }), /array/);
  assert.throws(() => new CharacterBehavior({ mood: 'neutral' }, { actorId: 123 }), /string/);

  // L5: 2D rear target softens headTilt
  const fwdRes = evaluateBehaviorAtFrame(new StickCharacterRig({ id: 'f', x: 0, y: 0, facing: 1 }), { mood: 'neutral', focusTargetId: 't' }, 0, {
    targetsById: { t: { x: 100, y: -50 } },
  });
  const rearRes = evaluateBehaviorAtFrame(new StickCharacterRig({ id: 'b', x: 0, y: 0, facing: 1 }), { mood: 'neutral', focusTargetId: 't' }, 0, {
    targetsById: { t: { x: -100, y: -50 } },
  });
  assert.ok(Math.abs(rearRes.gaze.headTilt) < Math.abs(fwdRes.gaze.headTilt), 'rear 2D target headTilt must be softened');

  // L10: normalizeBehaviorIntent('') -> 'neutral' matches sidecar, resolveBehaviorExpression('') throws
  assert.equal(normalizeBehaviorIntent({ mood: '' }).mood, 'neutral');
  assert.throws(() => resolveBehaviorExpression(''), /Unknown behavior mood/);
});

test('Remediation H2 & H3 & H6 & M4 & M8 & M13 & L3: default 2D/3D locomotion reach/units, separated IK offset, 3D useIk:false/rotation, pure-3D minSeparation', () => {
  // H3: Default 2D config achieves 0.00 px foot drift inside every stance window
  const def2d = createProceduralLocomotion({
    waypoints: [{ x: -300, y: 400 }, { x: 300, y: 400 }],
    durationFrames: 120,
  });
  const rig2d = new StickCharacterRig({ id: 'def2', height: 180 });
  for (const w of def2d.plan.leftWindows) {
    if (w.endFrame <= w.startFrame) continue;
    def2d.applyToRig(rig2d, w.startFrame);
    const f0 = rig2d.getSocketWorldTransform('footL', w.startFrame);
    for (let f = w.startFrame + 1; f <= w.endFrame; f++) {
      def2d.applyToRig(rig2d, f);
      const fi = rig2d.getSocketWorldTransform('footL', f);
      const drift = Math.hypot(fi.x - f0.x, fi.y - f0.y);
      assert.ok(drift < 1e-6, `Default 2D footL drifted ${drift} px in window [${w.startFrame},${w.endFrame}] at frame ${f}`);
    }
  }

  // H6: Default 3D config uses meter-scaled stride/lift and emits footsteps
  const def3d = createProceduralLocomotion({
    space: '3d',
    waypoints: [{ x: -2, y: 0, z: 1.2 }, { x: 2, y: 0, z: 1.2 }],
    durationFrames: 180,
  });
  assert.ok(def3d.evaluateAtFrame(90).strideLength <= 1.4, `3D default stride must be meter-scaled, got ${def3d.evaluateAtFrame(90).strideLength}`);
  assert.ok(def3d.evaluateAtFrame(90).footLift <= 0.3, `3D default lift must be meter-scaled, got ${def3d.evaluateAtFrame(90).footLift}`);
  assert.ok(def3d.getFootstepEvents().length >= 2, '3D default config must emit footstep events');

  // H2: ChoreographyDirector translates foot IK targets by separation displacement so feet stay pinned under separated pelvis
  const locoSep = createProceduralLocomotion({
    waypoints: [{ x: 0, y: 400 }, { x: 0, y: 400 }],
    durationFrames: 60,
  });
  const sRigA = new StickCharacterRig({ id: 'sa', height: 180 });
  const sRigB = new StickCharacterRig({ id: 'sb', height: 180 });
  const sepDir = createChoreographyDirector({
    durationFrames: 60,
    minSeparation: 140,
    actors: [
      { id: 'sa', rig: sRigA, locomotion: locoSep },
      { id: 'sb', rig: sRigB, anchor: { x: 0, y: 400 } },
    ],
  });
  const st0 = sepDir.applyAtFrame(0);
  const footA = sRigA.getSocketWorldTransform('footL', 0);
  assert.ok(Math.abs(footA.x - st0.actors.sa.position.x) < 1, `Separated footL (${footA.x}) must track separated pelvis (${st0.actors.sa.position.x})`);

  // M4: 3D applyToRig clears stale IK when useIk: false and rotates latDelta by rig.rotation
  const r3 = createCharacterRig3D({ id: 'r3', rotation: [0, Math.PI / 2, 0] });
  def3d.applyToRig(r3, 30, { useIk: true });
  assert.ok(r3.ikTargets3d.footL !== null);
  def3d.applyToRig(r3, 30, { useIk: false });
  assert.equal(r3.ikTargets3d.footL, null);
  assert.equal(r3.ikTargets3d.footR, null);

  const r3Wide = createCharacterRig3D({ id: 'r3w', rotation: [0, Math.PI / 2, 0], proportions: { hipWidth3D: 0.68 } });
  def3d.applyToRig(r3Wide, 30, { useIk: true });
  const baseL = def3d.evaluateAtFrame(30).footL.world;
  // Rotated +90deg around Z maps full local +Y lateral offset (0.34m) onto world -X and removes unrotated plan +0.14m from world Y.
  assert.ok(Math.abs(r3Wide.ikTargets3d.footL[1] - (baseL[1] - 0.14)) < 1e-6, 'plan +0.14m Y offset must be un-applied and rotated into world -X');
  assert.ok(Math.abs(r3Wide.ikTargets3d.footL[0] - (baseL[0] - 0.34)) < 1e-6, 'full rotated +Y lateral offset must shift world X by -0.34m');

  // M8: pure-3D default minSeparation scales by 1/worldToPxScale
  const pure3dDir = createChoreographyDirector({
    durationFrames: 10,
    worldToPxScale: 180,
    actors: [{ id: 'x', space: '3d', anchor: [0, 0, 0] }, { id: 'y', space: '3d', anchor: [2, 0, 0] }],
  });
  assert.ok(Math.abs(pure3dDir.minSeparation - (110 / 180)) < 1e-9);

  // M13: locomotion.space !== actor.space rejected loudly
  assert.throws(() => createChoreographyDirector({
    durationFrames: 60,
    actors: [{ id: 'm', space: '3d', locomotion: def2d }],
  }), /must match actor space/);

  // L3: samples non-array before .length, strict boolean adaptiveStride, clamped timeWarp, footstep update-by-id
  assert.throws(() => bakeLocomotionPlan({ samples: 42 }), /array/);
  assert.throws(() => bakeLocomotionPlan({ waypoints: [{ x: 0, y: 0 }, { x: 10, y: 0 }], adaptiveStride: 'false' }), /boolean/);
  const warped = bakeLocomotionPlan({
    waypoints: [{ x: 0, y: 0 }, { x: 100, y: 0 }],
    durationFrames: 20,
    timeWarp: () => 5,
  });
  assert.equal(warped.evaluateAtFrame(10).position.x, 100);

  const fTl = new Timeline({ fps: 60, duration: 4 });
  const c1 = def2d.buildFootstepAudioCues(fTl, { preset: 'tick', volumeScale: 0.5 });
  const n1 = fTl.sfxEvents.length;
  def2d.buildFootstepAudioCues(fTl, { preset: 'chime', volumeScale: 0.8 });
  assert.equal(fTl.sfxEvents.length, n1, 're-binding with new preset/volume must replace in-place, not duplicate');
  assert.equal(fTl.sfxEvents[0].preset, 'chime');
  assert.ok(c1.length > 0);
});

test('Remediation H4 & M1-M3 & M5-M6 & M10-M12 & L1 & L4 & L6 & L9: interaction cues, transitions, spring precision, solver guards', () => {
  // H4: Nested WeakMap keeps distinct PropGripTimeline instances with identical event IDs separate; rejects duplicate explicit IDs
  const sharedTl = new Timeline({ fps: 60, duration: 3 });
  const ptA = new PropGripTimeline({ durationFrames: 60, events: [{ id: 'ev1', propId: 'a', mode: 'release', frame: 10 }] });
  const ptB = new PropGripTimeline({ durationFrames: 60, events: [{ id: 'ev1', propId: 'b', mode: 'release', frame: 20 }] });
  ptA.buildInteractionAudioCues(sharedTl);
  ptB.buildInteractionAudioCues(sharedTl);
  assert.equal(sharedTl.sfxEvents.length, 2);
  assert.throws(() => new PropGripTimeline({
    durationFrames: 60,
    events: [
      { id: 'dup', propId: 'a', mode: 'release', frame: 10 },
      { id: 'dup', propId: 'b', mode: 'release', frame: 20 },
    ],
  }), /Duplicate event id/);

  // M1 & M10: throw -> release preserves throw ballistic position; grab -> release -> throw preserves origin; grab(end20)->throw(50) clamps velocity; handoff collision throws
  const trTl = new PropGripTimeline({
    fps: 60,
    durationFrames: 120,
    gravity: 1000,
    groundY: 500,
    events: [
      { propId: 'ball', mode: 'throw', frame: 0, position: { x: 10, y: 100 }, velocity: { x: 120, y: 0 } },
      { propId: 'ball', mode: 'release', frame: 30 },
    ],
  });
  const at30 = trTl.evaluatePropState('ball', 30);
  assert.ok(Math.abs(at30.position.x - 70) < 1e-9, `throw->release must stay at x=70, got ${at30.position.x}`);
  assert.ok(Math.abs(at30.position.y - 225) < 1e-9, `throw->release must stay at y=225, got ${at30.position.y}`);
  assert.equal(at30.velocity.x, 0);

  const grtTl = new PropGripTimeline({
    fps: 60,
    durationFrames: 120,
    gravity: 0,
    actorSampler: (_a, _s, f) => ({ x: 50 + f * 2, y: 120, z: 0 }),
    events: [
      { propId: 'box', actorId: 'a', socket: 'handR', mode: 'grab', frame: 0, endFrame: 20 },
      { propId: 'box', mode: 'release', frame: 20 },
      { propId: 'box', mode: 'throw', frame: 50 },
    ],
  });
  assert.equal(grtTl.evaluatePropState('box', 50).position.x, 90);
  assert.equal(grtTl.evaluatePropState('box', 50).position.y, 120);

  const gtTl = new PropGripTimeline({
    fps: 60,
    durationFrames: 120,
    gravity: 0,
    actorSampler: (_a, _s, f) => ({ x: f <= 20 ? f * 1 : 20 + (f - 20) * 10, y: 100, z: 0 }),
    events: [
      { propId: 'disc', actorId: 'a', socket: 'handR', mode: 'grab', frame: 0, endFrame: 20 },
      { propId: 'disc', mode: 'throw', frame: 50 },
    ],
  });
  assert.ok(Math.abs(gtTl.evaluatePropState('disc', 50).velocity.x - 60) < 1e-9, 'throw velocity must clamp to prev.endFrame (20)');

  assert.throws(() => new PropGripTimeline({
    durationFrames: 60,
    events: [
      { propId: 'p', actorId: 'a', socket: 'handR', mode: 'grab', frame: 0, endFrame: 20, handoffTo: { actorId: 'b', socket: 'handL', frame: 20 } },
      { propId: 'p', mode: 'release', frame: 20 },
    ],
  }), /Conflicting handoffTo/);

  // M2: Same-frame handoff on release resets endFrame & attributes release cue to giver
  const giver = new StickCharacterRig({ id: 'giver', x: -600, y: 300 });
  const recv = new StickCharacterRig({ id: 'recv', x: 600, y: 300 });
  const hoTl = new PropGripTimeline({
    durationFrames: 60,
    actorsById: { giver, recv },
    events: [
      { propId: 'baton', actorId: 'giver', socket: 'handR', mode: 'release', frame: 10, handoffTo: { actorId: 'recv', socket: 'handL' } },
    ],
  });
  assert.equal(hoTl.evaluatePropState('baton', 40).mode, 'grab');
  assert.equal(hoTl.evaluatePropState('baton', 40).holderId, 'recv');
  const hoCues = hoTl.buildInteractionAudioCues();
  const relCue = hoCues.find((c) => c.kind === 'release');
  const grbCue = hoCues.find((c) => c.kind === 'grab');
  assert.equal(relCue.actorId, 'giver');
  assert.ok(relCue.pan < -0.2, `release cue must pan to giver left, got ${relCue.pan}`);
  assert.equal(grbCue.actorId, 'recv');
  assert.ok(grbCue.pan > 0.2, `grab cue must pan to receiver right, got ${grbCue.pan}`);

  // M3 & M11: Multi-bounce impact cues & impact pan unaffected by next grab rounding
  const multiBounce = new PropGripTimeline({
    fps: 60,
    durationFrames: 300,
    gravity: 1000,
    groundY: 500,
    events: [
      { propId: 'ball', mode: 'throw', frame: 0, position: { x: -400, y: 300 }, velocity: { x: 0, y: 0 }, restitution: 0.6 },
    ],
  });
  const mbCues = multiBounce.buildInteractionAudioCues().filter((c) => c.kind === 'impact');
  assert.ok(mbCues.length >= 3, `Expected multiple bounce impact cues, got ${mbCues.length}`);
  assert.ok(mbCues[1].volume < mbCues[0].volume, 'bounce impact cues must attenuate');

  const clampImp = new PropGripTimeline({
    fps: 60,
    durationFrames: 120,
    gravity: 1000,
    groundY: 500,
    actorsById: { catcher: recv },
    events: [
      { propId: 'ball', mode: 'throw', frame: 0, position: { x: -600, y: 300 }, velocity: { x: 0, y: 0 }, restitution: 0 },
      { propId: 'ball', actorId: 'catcher', socket: 'handR', mode: 'grab', frame: 38, endFrame: 60 },
    ],
  });
  const impC = clampImp.buildInteractionAudioCues().find((c) => c.kind === 'impact');
  assert.ok(impC && impC.frame < 38 && impC.pan < -0.2, `impact must clamp before grab & pan left, got ${JSON.stringify(impC)}`);

  // L1 & L4: blank event id rejected, offset applied on explicit position, zero-g floor hit, underground upward throw, gx Coulomb static hold
  assert.throws(() => new PropGripTimeline({ events: [{ id: '  ', propId: 'a', mode: 'release', frame: 0 }] }), /non-empty/);
  const offTl = new PropGripTimeline({
    durationFrames: 30,
    events: [{ propId: 'p', mode: 'release', frame: 0, position: { x: 10, y: 20 }, offset: { x: 5, y: -3 } }],
  });
  assert.deepStrictEqual(offTl.evaluatePropState('p', 5).position, { x: 15, y: 17 });
  const zgTl = new PropGripTimeline({
    fps: 60, durationFrames: 120, gravity: 0, groundY: 500,
    events: [{ propId: 'z', mode: 'throw', frame: 0, position: { x: 0, y: 400 }, velocity: { x: 0, y: 200 }, restitution: 0 }],
  });
  assert.equal(zgTl.evaluatePropState('z', 60).position.y, 500);
  const ugTl = new PropGripTimeline({
    fps: 60, durationFrames: 120, gravity: 1000, groundY: 500,
    events: [{ propId: 'u', mode: 'throw', frame: 0, position: { x: 0, y: 520 }, velocity: { x: 0, y: -400 }, restitution: 0 }],
  });
  assert.ok(ugTl.evaluatePropState('u', 1).position.y > 500, 'underground upward throw must not teleport to ground');
  const gxTl = new PropGripTimeline({
    fps: 60, durationFrames: 60, gravity: { x: 100, y: 1000 }, groundY: 500,
    events: [{ propId: 's', mode: 'throw', frame: 0, position: { x: 0, y: 500 }, velocity: { x: 0, y: 0 }, friction: 0.5 }],
  });
  assert.equal(gxTl.evaluatePropState('s', 30).position.x, 0, 'static friction must hold when |gx| <= friction*|gy|');

  // M6: cancellation-free spring segment for tiny k and tiny dt (zero NaN/Inf)
  for (const k of [0, 1e-300, 1e-13, 1e-12, 1e-11, 1e-10, 1e-6, 1, 100]) {
    const res = evaluateAnalyticSpringSegment(0, 0, 0, 100, k, 12, 1 / 60);
    assert.ok(Number.isFinite(res.x) && Number.isFinite(res.v), `spring non-finite for k=${k}`);
    assert.ok(res.x >= 0 && res.x <= 100, `spring out of bounds for k=${k}: ${res.x}`);
  }
  const tinyDt = evaluateAnalyticSpringSegment(5, 2, 0, 100, 120, 12, 1e-305);
  assert.ok(Number.isFinite(tinyDt.x) && Number.isFinite(tinyDt.v));

  // M5 & M12 & L6: upward 3D gravity preserved, 3D cloth.points are 3D, short trace throws, locked sub-opts rejected, monotonic cloth stiffness, missing actor throws
  const up3d = createPhysicsBindingSolver(
    [{ socket: 'handR', targetId: 'u', mode: 'rigid', stiffness: 100, damping: 0, seed: 1 }],
    { space: '3d', durationFrames: 30, gravity: { x: 2, y: 0, z: 9.81 }, groundZ: -10, anchorTrajectories: { u: () => [0, 0, 0] } },
  );
  assert.ok(up3d.evaluateBindingAtFrame('u', 20).position[2] > 0, '3D upward gravity.z=+9.81 must accelerate upward');
  assert.ok(up3d.evaluateBindingAtFrame('u', 20).position[0] > 0, '3D gravity.x must be preserved');

  const cloth3d = createPhysicsBindingSolver(
    [{ socket: 'neck', targetId: 'c3', mode: 'cloth', stiffness: 100, damping: 10, seed: 1 }],
    { space: '3d', durationFrames: 20, anchorTrajectories: { c3: () => [0, 2, 1.5] } },
  );
  const cp0 = cloth3d.evaluateBindingAtFrame('c3', 10).points[0];
  assert.ok('z' in cp0 && 'vz' in cp0, '3D cloth.points must expose 3D coordinates');

  const shortWorld = new PhysicsWorld2D({ durationInFrames: 5, fps: 60 });
  shortWorld.addBody({ id: 'b', shape: 'circle', radius: 10, x: 0, y: 0 }).bake(5);
  assert.throws(() => createPhysicsBindingSolver(
    [{ socket: 'handR', targetId: 'b', mode: 'rigid' }],
    { durationFrames: 20, physicsWorld: shortWorld },
  ), /must be >= durationFrames/);

  // Monotonic cloth stiffness mapping (no 1.0 -> 0.05 cliff)
  const csLow = createPhysicsBindingSolver([{ socket: 'neck', targetId: 'c', mode: 'cloth', stiffness: 1 }], { durationFrames: 5 });
  const csHigh = createPhysicsBindingSolver([{ socket: 'neck', targetId: 'c', mode: 'cloth', stiffness: 1.01 }], { durationFrames: 5 });
  assert.ok(csHigh.getRibbon('c').stiffness >= csLow.getRibbon('c').stiffness);

  // Locked keys rejected in ribbonOpts and bodySpecs
  assert.throws(() => createPhysicsBindingSolver(
    [{ socket: 'neck', targetId: 'c', mode: 'cloth' }],
    { durationFrames: 5, ribbonOpts: { c: { stiffness: 0.5 } } },
  ), /Locked option/);
  assert.throws(() => createPhysicsBindingSolver(
    [{ socket: 'handR', targetId: 'r', mode: 'rigid' }],
    { durationFrames: 5, bodySpecs: { r: { id: 'hijack' } } },
  ), /Locked option/);

  // 3D applyToTargets updates rotation (roll around +Y)
  const node3d = { position: [0, 0, 0], rotation: [0, 0, 0] };
  up3d.applyToTargets({ u: node3d }, 10);
  assert.deepStrictEqual(node3d.position, up3d.evaluateBindingAtFrame('u', 10).position);
  assert.equal(node3d.rotation.length, 3);

  // L6: missing actor when actorsById is non-empty throws loudly
  assert.throws(() => createPhysicsBindingSolver(
    [{ socket: 'handR', targetId: 'missing', mode: 'follow' }],
    { durationFrames: 5, actorsById: { alice: new StickCharacterRig({ id: 'alice' }) } },
  ), /Missing actor/);

  // L9: resolveActorAudioTarget rejects dead `camera` key; buildInteractionAudioCues validates actorSampler & presets
  assert.throws(() => resolveActorAudioTarget({ x: 0, y: 0 }, { camera: {} }), /Unknown key/);
  assert.throws(() => ptA.buildInteractionAudioCues({ actorSampler: 123 }), /function/);
  assert.throws(() => ptA.buildInteractionAudioCues({ presets: { bogus: 'tick' } }), /Unknown preset kind/);
});

test('Remediation Pass 2: spring tiny-k/omega accuracy, RK4 oblique Coulomb & static capture, rotated 3D hip IK, 2D ramp drift, inherited handoff release, mixed-space unit bridges, rebind-in-place', () => {
  // M6: assertRawFinite / assertRawNonNegFinite preserve tiny k and omega (< 1e-12) without normZero truncation
  const rk4Spring = (p1, k, d, h) => {
    const N = 2000;
    const dt = h / N;
    let x = 0;
    let v = 0;
    const f = (t, xx, vv) => [vv, k * (p1 * (t / h) - xx) - d * vv];
    for (let i = 0; i < N; i++) {
      const t = i * dt;
      const [k1x, k1v] = f(t, x, v);
      const [k2x, k2v] = f(t + 0.5 * dt, x + 0.5 * dt * k1x, v + 0.5 * dt * k1v);
      const [k3x, k3v] = f(t + 0.5 * dt, x + 0.5 * dt * k2x, v + 0.5 * dt * k2v);
      const [k4x, k4v] = f(t + dt, x + dt * k3x, v + dt * k3v);
      x += (dt / 6) * (k1x + 2 * k2x + 2 * k3x + k4x);
      v += (dt / 6) * (k1v + 2 * k2v + 2 * k3v + k4v);
    }
    return { x, v };
  };
  for (const [k, d, p1, h] of [[1e-14, 1e-7, 1e6, 1e5], [1e-14, 1.99e-7, 1e6, 1e5], [1e-14, 1e-5, 1e6, 1e5]]) {
    const got = evaluateAnalyticSpringSegment(0, 0, 0, p1, k, d, h);
    const ref = rk4Spring(p1, k, d, h);
    assert.ok(Math.abs(got.x - ref.x) / ref.x < 1e-6, `k=${k} d=${d} x mismatch: ${got.x} vs ${ref.x}`);
    assert.ok(Math.abs(got.v - ref.v) / ref.v < 1e-6, `k=${k} d=${d} v mismatch: ${got.v} vs ${ref.v}`);
  }
  const tinyOmega = evaluateAnalyticSpringStep(0, 0, 1e12, 1e-13, 0, 1e5);
  assert.ok(Math.abs(tinyOmega.x - 5e-5) < 1e-9, `omega=1e-13 step x lost precision: ${tinyOmega.x}`);
  assert.ok(Math.abs(tinyOmega.v - 1e-9) < 1e-13, `omega=1e-13 step v lost precision: ${tinyOmega.v}`);

  // C1: RK4 oblique 3D Coulomb friction at T=30s and static capture when gMag <= maxFric
  const oblTl = new PropGripTimeline({
    space: '3d', fps: 60, durationFrames: 1800,
    gravity: { x: 0, y: 6, z: -9.81 }, groundZ: 0,
    events: [{ propId: 'p', mode: 'throw', frame: 0, position: [0, 0, 0], velocity: [5, 0, 0], restitution: 0, friction: 0.4 }],
  });
  const gotObl = oblTl.evaluatePropState('p', 1799);
  const T = 1799 / 60;
  const maxFric = 0.4 * 9.81;
  let rx = 0; let ry = 0; let rvx = 5; let rvy = 0;
  const N = 10000; const dt = T / N;
  const acc = (vx, vy) => {
    const s = Math.hypot(vx, vy);
    return s < 1e-12 ? [0, 6 * (1 - maxFric / 6)] : [-maxFric * (vx / s), 6 - maxFric * (vy / s)];
  };
  for (let i = 0; i < N; i++) {
    const [a1x, a1y] = acc(rvx, rvy);
    const v2x = rvx + 0.5 * dt * a1x; const v2y = rvy + 0.5 * dt * a1y;
    const [a2x, a2y] = acc(v2x, v2y);
    const v3x = rvx + 0.5 * dt * a2x; const v3y = rvy + 0.5 * dt * a2y;
    const [a3x, a3y] = acc(v3x, v3y);
    const v4x = rvx + dt * a3x; const v4y = rvy + dt * a3y;
    const [a4x, a4y] = acc(v4x, v4y);
    rx += (dt / 6) * (rvx + 2 * v2x + 2 * v3x + v4x);
    ry += (dt / 6) * (rvy + 2 * v2y + 2 * v3y + v4y);
    rvx += (dt / 6) * (a1x + 2 * a2x + 2 * a3x + a4x);
    rvy += (dt / 6) * (a1y + 2 * a2y + 2 * a3y + a4y);
  }
  assert.ok(Math.hypot(gotObl.position[0] - rx, gotObl.position[1] - ry) < 1e-4);
  assert.ok(Math.hypot(gotObl.velocity[0] - rvx, gotObl.velocity[1] - rvy) < 1e-5);

  const stopTl = new PropGripTimeline({
    space: '3d', fps: 60, durationFrames: 1800,
    gravity: { x: 1, y: 2, z: -9.81 }, groundZ: 0,
    events: [{ propId: 'p', mode: 'throw', frame: 0, position: [0, 0, 0], velocity: [4, -3, 0], restitution: 0, friction: 0.5 }],
  });
  const stopSt = stopTl.evaluatePropState('p', 1799);
  assert.equal(stopSt.velocity[0], 0);
  assert.equal(stopSt.velocity[1], 0);

  // H3: 2D default ramp achieves 0.00 px foot drift on StickCharacterRig
  const rampLoco = createProceduralLocomotion({
    waypoints: [{ x: 0, y: 400 }, { x: 400, y: 200 }],
    durationFrames: 180,
    fps: 60,
  });
  const rampRig = new StickCharacterRig({ id: 'rampRig', height: 180 });
  for (const w of rampLoco.plan.leftWindows) {
    if (w.endFrame <= w.startFrame) continue;
    rampLoco.applyToRig(rampRig, w.startFrame);
    const f0 = rampRig.getSocketWorldTransform('footL', w.startFrame);
    for (let f = w.startFrame + 1; f <= w.endFrame; f++) {
      rampLoco.applyToRig(rampRig, f);
      const fi = rampRig.getSocketWorldTransform('footL', f);
      assert.ok(Math.hypot(fi.x - f0.x, fi.y - f0.y) < 1e-6, `2D ramp footL drifted at f=${f}`);
    }
  }

  // H2: Walking 2D actor under time-varying personal-space separation preserves translated foot IK across all 120 frames
  const walkSepLoco = createProceduralLocomotion({
    id: 'ws', waypoints: [{ x: -300, y: 400 }, { x: 0, y: 400 }], durationFrames: 120, fps: 60,
  });
  const wsA = new StickCharacterRig({ id: 'wsA', height: 180 });
  const wsB = new StickCharacterRig({ id: 'wsB', height: 180 });
  const wsDir = new ChoreographyDirector({
    durationFrames: 120, minSeparation: 140,
    actors: [{ id: 'wsA', rig: wsA, locomotion: walkSepLoco }, { id: 'wsB', rig: wsB, anchor: { x: 0, y: 400 } }],
  });
  for (let f = 0; f < 120; f++) {
    const st = wsDir.applyAtFrame(f);
    const ft = wsA.getSocketWorldTransform('footL', f);
    const raw = st.actors.wsA.locomotion.footL.world;
    const dx = st.actors.wsA.position.x - st.actors.wsA.locomotion.position.x;
    const dy = st.actors.wsA.position.y - st.actors.wsA.locomotion.position.y;
    assert.ok(Math.hypot(ft.x - (raw.x + dx), ft.y - (raw.y + dy)) < 1e-4, `walking separated foot mismatch at f=${f}`);
  }

  // M4: Default hipWidth3D=0.28 + rotated CharacterRig3D aligns foot IK with rotated hip socket (and with scale=1.5)
  const def3d = createProceduralLocomotion({
    space: '3d', waypoints: [{ x: -2, y: 0, z: 1.2 }, { x: 2, y: 0, z: 1.2 }], durationFrames: 180,
  });
  const r3Rot = createCharacterRig3D({ id: 'r3Rot', rotation: [0, Math.PI / 2, 0] });
  def3d.applyToRig(r3Rot, 30, { useIk: true });
  const st30 = def3d.evaluateAtFrame(30);
  assert.ok(Math.abs(r3Rot.ikTargets3d.footL[0] - (st30.footL.world[0] - 0.14)) < 1e-6);
  assert.ok(Math.abs(r3Rot.ikTargets3d.footL[1] - (st30.footL.world[1] - 0.14)) < 1e-6);
  const r3Scaled = createCharacterRig3D({ id: 'r3S', rotation: [0, Math.PI / 2, 0], scale: 1.5, proportions: { hipWidth3D: 0.68 } });
  def3d.applyToRig(r3Scaled, 30, { useIk: true });
  assert.ok(Math.abs(r3Scaled.ikTargets3d.footL[0] - (st30.footL.world[0] - 0.51)) < 1e-6);
  assert.ok(Math.abs(r3Scaled.ikTargets3d.footL[1] - (st30.footL.world[1] - 0.14)) < 1e-6);

  // M2: Inherited same-frame handoff on release (no actorId/position on release) attributes release cue to prior grabber
  const giver = new StickCharacterRig({ id: 'giver', x: -600, y: 300 });
  const recv = new StickCharacterRig({ id: 'recv', x: 600, y: 300 });
  const inhTl = new PropGripTimeline({
    durationFrames: 60, actorsById: { giver, recv },
    events: [
      { propId: 'baton', actorId: 'giver', socket: 'handR', mode: 'grab', frame: 0, endFrame: 20 },
      { propId: 'baton', mode: 'release', frame: 20, handoffTo: { actorId: 'recv', socket: 'handL' } },
    ],
  });
  const relC = inhTl.buildInteractionAudioCues().find((c) => c.kind === 'release');
  assert.equal(relC.actorId, 'giver');
  assert.ok(relC.pan < -0.2);

  // H4: buildInteractionAudioCues re-bind updates cue in-place on changed volumeScale/preset
  const rbTl = new Timeline({ fps: 60, duration: 2 });
  const rbProp = new PropGripTimeline({ durationFrames: 60, events: [{ id: 'e1', propId: 'p', mode: 'release', frame: 10, volume: 0.5 }] });
  rbProp.buildInteractionAudioCues(rbTl, { volumeScale: 0.5 });
  rbProp.buildInteractionAudioCues(rbTl, { volumeScale: 1.0 });
  assert.equal(rbTl.sfxEvents.length, 1);
  assert.ok(Math.abs(rbTl.sfxEvents[0].volume - 0.5) < 1e-9);

  // C2 + H5: PropGripTimeline worldToPxScale bridging, ChoreographyDirector mixed-space prop cues & virtual actor applyAtFrame, camera3d-only 3D prop pan, focusTarget unit scaling
  const a3 = createCharacterRig3D({ id: 'a3', position: [3, 0, -1] });
  const a2 = new StickCharacterRig({ id: 'a2', x: 540, y: -180 });
  const p2 = new PropGripTimeline({ durationFrames: 20, worldToPxScale: 180, events: [{ id: 'g3', propId: 'cup', actorId: 'a3', socket: 'handR', mode: 'grab', frame: 0, endFrame: 20 }] });
  const p3 = new PropGripTimeline({ space: '3d', worldToPxScale: 180, durationFrames: 20, events: [{ id: 'g2', propId: 'orb', actorId: 'a2', socket: 'handR', mode: 'grab', frame: 0, endFrame: 20 }] });
  assert.ok(p2.evaluatePropState('cup', 5, { actorsById: { a3 } }).position.x > 450);
  assert.ok(p3.evaluatePropState('orb', 5, { actorsById: { a2 } }).position[0] > 2.5 && p3.evaluatePropState('orb', 5, { actorsById: { a2 } }).position[0] < 3.5);
  const n2 = { x: 0, y: 0, rotation: 0 };
  new PropGripTimeline({ space: '3d', worldToPxScale: 180, durationFrames: 10, events: [{ propId: 'orb', mode: 'release', frame: 0, position: [2, 0, -1] }] }).applyToProps({}, { orb: n2 }, 0);
  assert.ok(Math.abs(n2.x - 360) < 1e-6);

  const d23 = new ChoreographyDirector({ durationFrames: 20, worldToPxScale: 180, actors: [{ id: 'a3', rig: a3 }], propTimeline: p2, propsById: { cup: { x: 0, y: 0 } } });
  assert.ok(d23.bindAudioCues([]).find((c) => c.id === 'g3_cue').pan > 0.3);
  const d32 = new ChoreographyDirector({ durationFrames: 20, worldToPxScale: 180, actors: [{ id: 'a2', rig: a2 }], propTimeline: p3, propsById: { orb: { position: [0, 0, 0] } } });
  const g2Cue = d32.bindAudioCues([]).find((c) => c.id === 'g2_cue');
  assert.ok(g2Cue.pan > 0.3 && g2Cue.pan < 0.7);

  const cam3dOnly = new Camera3D({ pos3d: [0, -8, 1.5], target3d: [0, 0, 0], fovDeg: 45 });
  const c3Prop = new PropGripTimeline({ space: '3d', durationFrames: 20, events: [{ id: 'p3c', propId: 'o', actorId: 'a3', socket: 'handR', mode: 'grab', frame: 0, endFrame: 20 }] });
  const c3Dir = new ChoreographyDirector({ durationFrames: 20, camera3d: cam3dOnly, actors: [{ id: 'a3', rig: a3 }], propTimeline: c3Prop, propsById: { o: { position: [0, 0, 0] } } });
  assert.ok(c3Dir.bindAudioCues([]).find((c) => c.id === 'p3c_cue').pan > 0.1);

  const vOrb = { x: 0, y: 0 };
  const vDir = new ChoreographyDirector({
    durationFrames: 20,
    actors: [{ id: 'ghost', anchor: { x: 420, y: 210 } }],
    propTimeline: new PropGripTimeline({ durationFrames: 20, events: [{ propId: 'o', actorId: 'ghost', socket: 'handR', mode: 'grab', frame: 0, endFrame: 20 }] }),
    propsById: { o: vOrb },
  });
  vDir.applyAtFrame(5);
  assert.deepStrictEqual(vOrb, { x: 420, y: 210 });

  const mixFt = new ChoreographyDirector({
    durationFrames: 20, worldToPxScale: 180,
    actors: [
      { id: 'x2', rig: new StickCharacterRig({ id: 'x2', x: 100, y: 300 }) },
      { id: 'x3', rig: createCharacterRig3D({ id: 'x3', position: [0.5, 0, -300 / 180] }) },
    ],
    beats: [{ id: 'b0', startFrame: 0, endFrame: 20, speakerId: 'x2', focusTarget: { id: 'lamp', type: 'CharacterRig3D', position: [2, 0, -300 / 180] } }],
  });
  assert.equal(mixFt.evaluateAtFrame(0).actors.x2.facing, 1);
  assert.equal(mixFt.evaluateAtFrame(0).actors.x2.lookAt.x, 360);

  const pure3dFt = new ChoreographyDirector({
    durationFrames: 20, worldToPxScale: 180,
    actors: [{ id: 'x3', space: '3d', anchor: [0, 0, 0] }, { id: 'y3', space: '3d', anchor: [2, 0, 0] }],
    beats: [{ id: 'b0', startFrame: 0, endFrame: 20, speakerId: 'x3', focusTarget: { x: 180, y: -360 } }],
  });
  assert.deepStrictEqual(pure3dFt.evaluateAtFrame(0).actors.x3.lookAt, { x: 1, y: 0 });

  // C4: remaining forbidden-key guards
  assert.throws(() => normalizeBehaviorIntent({ focusTargetId: '__proto__' }), /Forbidden key/);
  assert.throws(() => new PhysicsBindingSolver([{ socket: 'handR', targetId: 'x', mode: 'rigid' }], { durationFrames: 5, bodyIds: { x: '__proto__' } }), /Forbidden key/);
  assert.throws(() => rbProp.evaluatePropState('__proto__', 0), /Forbidden key/);
});

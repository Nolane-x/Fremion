import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  PhysicsWorld2D,
  createNewtonsCradle,
  createPendulum,
  createInclinedPlane,
} from '../src/sim/physics-world-2d.js';
import { SimTrace } from '../src/sim/sim-trace.js';
import { Node, Group } from '../src/core/node.js';
import { Stage } from '../src/core/stage.js';
import { Timeline } from '../src/core/timeline.js';
import { Camera } from '../src/core/camera.js';
import { OfflineMixer } from '../src/audio/offline-mixer.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

function rmsSlice(samples, start, end) {
  let sum = 0;
  let count = 0;
  const lo = Math.max(0, start);
  const hi = Math.min(samples.length, end);
  for (let i = lo; i < hi; i++) {
    sum += samples[i] * samples[i];
    count++;
  }
  return count > 0 ? Math.sqrt(sum / count) : 0;
}

function createSpyCanvasCtx() {
  const calls = [];
  const ctx = {
    globalAlpha: 1,
    fillStyle: '#000000',
    strokeStyle: '#000000',
    lineWidth: 1,
    save() { calls.push('save'); },
    restore() { calls.push('restore'); },
    translate(x, y) { calls.push(['translate', x, y]); },
    rotate(a) { calls.push(['rotate', a]); },
    scale(sx, sy) { calls.push(['scale', sx, sy]); },
    setLineDash(d) { calls.push(['setLineDash', d]); },
    strokeRect(x, y, w, h) { calls.push(['strokeRect', x, y, w, h]); },
    beginPath() { calls.push('beginPath'); },
    arc(x, y, r, s, e) { calls.push(['arc', x, y, r, s, e]); },
    rect(x, y, w, h) { calls.push(['rect', x, y, w, h]); },
    moveTo(x, y) { calls.push(['moveTo', x, y]); },
    lineTo(x, y) { calls.push(['lineTo', x, y]); },
    fill() { calls.push('fill'); },
    stroke() { calls.push('stroke'); },
  };
  return { ctx, calls };
}

test('PhysicsWorld2D Node contract, non-enumerable trace, autoBake, and clear()', () => {
  const world = new PhysicsWorld2D({
    fps: 60,
    durationInFrames: 90,
    width: 600,
    height: 400,
    arenaWalls: true,
    autoBake: false,
  });

  assert.equal(world.isTimeDependent, true);
  assert.equal(world.trace, null);
  assert.equal(Object.keys(world).includes('trace'), false);
  assert.equal(Object.keys(world).includes('_trace'), true);

  world.addBody({ id: 'b0', shape: 'circle', radius: 20, x: 0, y: 0, vx: 120 });

  assert.throws(() => world.evaluateFrame(0), /not been baked/i);

  const trace = world.bake();
  assert.ok(trace instanceof SimTrace);
  assert.strictEqual(world.trace, trace);
  assert.equal(trace.frameCount, 90);
  assert.equal(trace.entityCount, 1);
  assert.deepEqual(trace.channels, ['x', 'y', 'angle', 'vx', 'vy', 'omega']);
  assert.deepEqual(trace.angleChannels, ['angle']);
  assert.equal(trace.validate().valid, true);

  // Node.captureInitialState() must skip _trace and non-enumerable trace
  world.captureInitialState();
  assert.equal(Object.hasOwn(world._initialState, '_trace'), false);
  assert.equal(Object.hasOwn(world._initialState, 'trace'), false);
  world.x = 500;
  world.resetToInitialState();
  assert.equal(world.x, 0);
  assert.strictEqual(world.trace, trace);

  // clear() wipes dynamic bodies & constraints while preserving arena walls
  const wallCountBefore = world.colliders.length;
  assert.equal(wallCountBefore, 4);
  world.clear();
  assert.equal(world.bodies.length, 0);
  assert.equal(world.constraints.length, 0);
  assert.equal(world.trace, null);
  assert.equal(world.colliders.length, 4);
});

test('PhysicsWorld2D determinism across independent runs and chaos seeks', () => {
  const buildWorld = () => new PhysicsWorld2D({
    fps: 60,
    durationInFrames: 150,
    seed: 2026,
    gravity: { x: 0, y: 980 },
    width: 700,
    height: 500,
    arenaWalls: true,
    bodies: [
      { id: 'c1', shape: 'circle', radius: 24, x: -120, y: -80, vx: 210, vy: 20, mass: 2, restitution: 0.9 },
      { id: 'b1', shape: 'box', width: 52, height: 34, x: 100, y: -40, vx: -160, vy: -30, angle: 0.3, mass: 3, restitution: 0.85 },
    ],
  });

  const w1 = buildWorld();
  const w2 = buildWorld();

  const h1 = w1.trace.computeHash();
  const h2 = w2.trace.computeHash();
  assert.match(h1, /^[0-9a-f]{16}$/);
  assert.equal(h1, h2);

  // Chaos seek: 0 -> 149 -> 37 -> 95 -> 149
  const s149A = w1.evaluateFrame(149).getEntity(1);
  const pos149A = w1.getEntityWorldPosition('b1', 149);
  w1.evaluateFrame(0);
  w1.trace.sampleAtTime(37 / 60 + 0.004);
  w1.evaluateFrame(95);
  const s149B = w1.evaluateFrame(149).getEntity(1);
  const pos149B = w1.getEntityWorldPosition('b1', 149);

  assert.deepEqual(s149A, s149B);
  assert.deepEqual(pos149A, pos149B);
  assert.equal(w1.trace.computeHash(), h1);
});

test('PhysicsWorld2D elastic collision conserves momentum and kinetic energy, and handles box SAT + torque', () => {
  // 1. Equal-mass head-on elastic collision in zero-G
  const eqWorld = new PhysicsWorld2D({
    fps: 60,
    durationInFrames: 90,
    gravity: 0,
    substeps: 8,
    minImpulse: 5,
    bodies: [
      { id: 'a', shape: 'circle', radius: 20, x: -100, y: 0, vx: 240, vy: 0, mass: 2, restitution: 1, friction: 0 },
      { id: 'b', shape: 'circle', radius: 20, x: 20, y: 0, vx: 0, vy: 0, mass: 2, restitution: 1, friction: 0 },
    ],
  });

  const initMomentum = 2 * 240;
  const initKE = 0.5 * 2 * 240 * 240;
  const endSample = eqWorld.evaluateFrame(89);
  const aEnd = endSample.getEntity(0);
  const bEnd = endSample.getEntity(1);

  assert.ok(Math.abs(aEnd.vx) < 2, `Expected ball A to nearly stop, got vx=${aEnd.vx}`);
  assert.ok(Math.abs(bEnd.vx - 240) < 2, `Expected ball B to gain ~240 vx, got vx=${bEnd.vx}`);
  const endMomentum = 2 * aEnd.vx + 2 * bEnd.vx;
  const endKE = 0.5 * 2 * aEnd.vx * aEnd.vx + 0.5 * 2 * bEnd.vx * bEnd.vx;
  assert.ok(Math.abs(endMomentum - initMomentum) < 1e-2);
  assert.ok(Math.abs(endKE - initKE) / initKE < 1e-3);
  assert.ok(eqWorld.trace.events.some((e) => e.type === 'collision'));

  // 2. Unequal-mass elastic collision (mA=3, mB=1)
  const uneqWorld = new PhysicsWorld2D({
    fps: 60,
    durationInFrames: 90,
    gravity: 0,
    substeps: 8,
    bodies: [
      { id: 'heavy', shape: 'circle', radius: 25, x: -100, y: 0, vx: 200, mass: 3, restitution: 1, friction: 0 },
      { id: 'light', shape: 'circle', radius: 20, x: 20, y: 0, vx: 0, mass: 1, restitution: 1, friction: 0 },
    ],
  });
  const uEnd = uneqWorld.evaluateFrame(89);
  const uHeavy = uEnd.getEntity(0);
  const uLight = uEnd.getEntity(1);
  // Analytical: vA' = (3-1)/(3+1)*200 = 100, vB' = (2*3)/(3+1)*200 = 300
  assert.ok(Math.abs(uHeavy.vx - 100) < 2, `Expected heavy vx~100, got ${uHeavy.vx}`);
  assert.ok(Math.abs(uLight.vx - 300) < 2, `Expected light vx~300, got ${uLight.vx}`);

  // 3. Off-center tilted box hitting static floor acquires angular velocity (torque) and settles
  const boxWorld = new PhysicsWorld2D({
    fps: 60,
    durationInFrames: 120,
    gravity: 980,
    substeps: 8,
  });
  boxWorld.addWall({ id: 'floor', x1: -400, y1: 120, x2: 400, y2: 120, thickness: 30, restitution: 0.2, friction: 0.4 });
  boxWorld.addBody({ id: 'tilted', shape: 'box', width: 80, height: 40, x: 0, y: -40, angle: 0.45, mass: 2, restitution: 0.2, friction: 0.4 });
  boxWorld.bake();

  let maxAbsOmega = 0;
  for (let f = 0; f < 120; f++) {
    const s = boxWorld.evaluateFrame(f).getEntity(0);
    maxAbsOmega = Math.max(maxAbsOmega, Math.abs(s.omega));
    assert.ok(s.y < 120, `Box tunneled below floor at frame ${f}: y=${s.y}`);
  }
  assert.ok(maxAbsOmega > 0.5, `Expected angular impulse torque on tilted box, max |omega|=${maxAbsOmega}`);

  // 4. Collision group suppression (collideGroupSelf: false)
  const groupWorld = new PhysicsWorld2D({
    fps: 60,
    durationInFrames: 60,
    gravity: 0,
    bodies: [
      { id: 'g0', shape: 'circle', radius: 20, x: -50, y: 0, vx: 150, collisionGroup: 7, collideGroupSelf: false },
      { id: 'g1', shape: 'circle', radius: 20, x: 50, y: 0, vx: -150, collisionGroup: 7, collideGroupSelf: false },
    ],
  });
  assert.equal(groupWorld.trace.events.length, 0);
  assert.ok(groupWorld.evaluateFrame(59).getEntity(0).x > 50);

  // 5. Flat box-on-wall elastic bounce (2-point LCP block solver preserves restitution=1 & 0.5 without torque)
  const flatBounce = new PhysicsWorld2D({ fps: 60, durationInFrames: 60, gravity: 0 });
  flatBounce.addWall({ id: 'floor', x1: -400, y1: 100, x2: 400, y2: 100, thickness: 20, restitution: 1, friction: 0 });
  flatBounce.addBody({ id: 'flat', shape: 'box', width: 80, height: 40, x: 0, y: 0, vy: 200, restitution: 1, friction: 0 });
  flatBounce.bake();
  const flatEnd = flatBounce.evaluateFrame(59).getEntity(0);
  assert.ok(Math.abs(flatEnd.vy - (-200)) < 1e-2, `Expected flat box e=1 rebound vy=-200, got ${flatEnd.vy}`);
  assert.ok(Math.abs(flatEnd.omega) < 1e-4, `Expected zero spin on flat box bounce, got ${flatEnd.omega}`);

  // 6. Dynamic box-vs-box equal-mass elastic collision & off-center box-vs-circle angular KE conservation
  const boxBox = new PhysicsWorld2D({
    fps: 60,
    durationInFrames: 90,
    gravity: 0,
    bodies: [
      { id: 'b0', shape: 'box', width: 40, height: 40, x: -100, y: 0, vx: 200, mass: 2, restitution: 1, friction: 0 },
      { id: 'b1', shape: 'box', width: 40, height: 40, x: 20, y: 0, vx: 0, mass: 2, restitution: 1, friction: 0 },
    ],
  });
  const bb0 = boxBox.evaluateFrame(89).getEntity(0);
  const bb1 = boxBox.evaluateFrame(89).getEntity(1);
  assert.ok(Math.abs(bb0.vx) < 1e-2, `Expected box0 to stop, got vx=${bb0.vx}`);
  assert.ok(Math.abs(bb1.vx - 200) < 1e-2, `Expected box1 vx=200, got ${bb1.vx}`);

  const boxCircle = new PhysicsWorld2D({
    fps: 60,
    durationInFrames: 90,
    gravity: 0,
    bodies: [
      { id: 'box', shape: 'box', width: 40, height: 60, x: -100, y: 0, vx: 200, mass: 2, restitution: 1, friction: 0 },
      { id: 'cir', shape: 'circle', radius: 20, x: 20, y: 15, vx: 0, mass: 1, restitution: 1, friction: 0 },
    ],
  });
  const bc0 = boxCircle.evaluateFrame(89).getEntity(0);
  const bc1 = boxCircle.evaluateFrame(89).getEntity(1);
  const bcInitKE = 0.5 * 2 * 200 * 200;
  const bcEndKE = 0.5 * 2 * (bc0.vx ** 2 + bc0.vy ** 2) + 0.5 * boxCircle.getBody(0).inertia * bc0.omega ** 2
    + 0.5 * 1 * (bc1.vx ** 2 + bc1.vy ** 2) + 0.5 * boxCircle.getBody(1).inertia * bc1.omega ** 2;
  assert.ok(Math.abs(bcEndKE - bcInitKE) / bcInitKE < 1e-3, `Expected box-circle KE conservation, got ${bcEndKE} vs ${bcInitKE}`);
  assert.ok(Math.abs(bc0.omega) > 1.0, `Expected off-center circle impact to spin box, got omega=${bc0.omega}`);

  // 7. 5-box vertical stack settles cleanly under gravity without toppling
  const stackWorld = new PhysicsWorld2D({ fps: 60, durationInFrames: 240, gravity: 980 });
  stackWorld.addWall({ id: 'floor', x1: -400, y1: 200, x2: 400, y2: 200, thickness: 20, restitution: 0, friction: 0.5 });
  for (let i = 0; i < 5; i++) {
    stackWorld.addBody({ id: `s${i}`, shape: 'box', width: 60, height: 40, x: 0, y: 170 - i * 40.5, restitution: 0, friction: 0.5 });
  }
  stackWorld.bake();
  const stackEnd = stackWorld.evaluateFrame(239);
  for (let i = 0; i < 5; i++) {
    const sb = stackEnd.getEntity(i);
    assert.ok(Math.abs(sb.angle) < 0.05, `Stacked box ${i} tilted: angle=${sb.angle}`);
    assert.ok(sb.y < 190, `Stacked box ${i} fell through floor: y=${sb.y}`);
  }

  // 8. Static body ignores supplied vx/omega
  const staticWorld = new PhysicsWorld2D({
    fps: 60,
    durationInFrames: 60,
    gravity: 0,
    bodies: [
      { id: 'wall', shape: 'box', width: 20, height: 200, x: 50, y: 0, vx: 500, omega: 10, isStatic: true, restitution: 1 },
      { id: 'ball', shape: 'circle', radius: 20, x: -50, y: 0, vx: 200, mass: 1, restitution: 1, friction: 0 },
    ],
  });
  assert.ok(Math.abs(staticWorld.evaluateFrame(59).getEntity(1).vx - (-200)) < 1e-2);
});

test('PhysicsWorld2D XPBD distance, pin, and spring constraints behave accurately', () => {
  // 1. Distance constraint between two bodies (collideConnected: false)
  const distWorld = new PhysicsWorld2D({
    fps: 60,
    durationInFrames: 120,
    gravity: 980,
    substeps: 12,
    autoBake: false,
  });
  distWorld.addBody({ id: 'anchorBody', shape: 'circle', radius: 14, x: 0, y: -100, isStatic: true });
  distWorld.addBody({ id: 'bob', shape: 'circle', radius: 18, x: 120, y: -100, mass: 1, fixedRotation: true });
  distWorld.addConstraint({ type: 'distance', bodyA: 'bob', bodyB: 'anchorBody', length: 120, compliance: 0 });
  distWorld.bake();

  for (let f = 0; f < 120; f++) {
    const bob = distWorld.evaluateFrame(f).getEntity(1);
    const d = Math.hypot(bob.x - 0, bob.y - (-100));
    assert.ok(Math.abs(d - 120) < 1.5, `Distance constraint drifted at frame ${f}: d=${d}`);
  }

  // 2. Pin constraint (type: 'pin', length: 0) holds off-center localAnchorA to world anchorB
  const pinWorld = new PhysicsWorld2D({
    fps: 60,
    durationInFrames: 120,
    gravity: 980,
    substeps: 12,
    autoBake: false,
  });
  pinWorld.addBody({ id: 'bar', shape: 'box', width: 120, height: 20, x: 60, y: 0, mass: 2 });
  pinWorld.addConstraint({
    id: 'hinge',
    type: 'pin',
    bodyA: 'bar',
    localAnchorA: { x: -60, y: 0 },
    anchorB: { x: 0, y: 0 },
  });
  pinWorld.bake();

  let maxPinError = 0;
  let angleChanged = false;
  for (let f = 0; f < 120; f++) {
    const bar = pinWorld.evaluateFrame(f).getEntity(0);
    const c = Math.cos(bar.angle);
    const s = Math.sin(bar.angle);
    const pinWorldX = bar.x + (-60 * c - 0 * s);
    const pinWorldY = bar.y + (-60 * s + 0 * c);
    const err = Math.hypot(pinWorldX - 0, pinWorldY - 0);
    maxPinError = Math.max(maxPinError, err);
    if (Math.abs(bar.angle) > 0.2) angleChanged = true;
    assert.ok(Number.isFinite(bar.x) && Number.isFinite(bar.y));
  }
  assert.ok(maxPinError < 2.0, `Pin constraint anchor drifted by ${maxPinError}px`);
  assert.ok(angleChanged, 'Pinned bar should swing downward under gravity');

  // Two-body pin joint keeps shared anchor points coincident
  const pairPinWorld = new PhysicsWorld2D({
    fps: 60,
    durationInFrames: 90,
    gravity: 980,
    substeps: 12,
    autoBake: false,
  });
  pairPinWorld.addBody({ id: 'top', shape: 'box', width: 60, height: 20, x: 0, y: 0, isStatic: true });
  pairPinWorld.addBody({ id: 'link', shape: 'box', width: 80, height: 16, x: 40, y: 10, mass: 1 });
  pairPinWorld.addConstraint({
    type: 'pin',
    bodyA: 'link',
    bodyB: 'top',
    localAnchorA: { x: -40, y: 0 },
    localAnchorB: { x: 0, y: 10 },
  });
  pairPinWorld.bake();
  for (let f = 0; f < 90; f++) {
    const link = pairPinWorld.evaluateFrame(f).getEntity(1);
    const px = link.x - 40 * Math.cos(link.angle);
    const py = link.y - 40 * Math.sin(link.angle);
    assert.ok(Math.hypot(px - 0, py - 10) < 2.0, `Two-body pin drifted at frame ${f}`);
  }

  // 3. Spring constraint oscillates and damps toward restLength
  const springWorld = new PhysicsWorld2D({
    fps: 60,
    durationInFrames: 240,
    gravity: 0,
    substeps: 8,
    autoBake: false,
  });
  springWorld.addBody({ id: 'mass', shape: 'circle', radius: 16, x: 180, y: 0, mass: 1, fixedRotation: true });
  springWorld.addConstraint({
    id: 'coil',
    type: 'spring',
    bodyA: 'mass',
    anchorB: { x: 0, y: 0 },
    restLength: 80,
    stiffness: 180,
    damping: 3.5,
  });
  springWorld.bake();

  const x0 = springWorld.evaluateFrame(0).getEntity(0).x;
  let minX = Infinity;
  for (let f = 0; f < 120; f++) {
    minX = Math.min(minX, springWorld.evaluateFrame(f).getEntity(0).x);
  }
  const xEnd = springWorld.evaluateFrame(239).getEntity(0).x;
  assert.ok(x0 === 180);
  assert.ok(minX < 80, `Spring should overshoot past restLength=80, minX=${minX}`);
  assert.ok(Math.abs(xEnd - 80) < 15, `Damped spring should settle near restLength=80, xEnd=${xEnd}`);
});

test('PhysicsWorld2D.addColliderFromNode() is invariant between pure Node and simulated DOM reflow', () => {
  function makeTargetHierarchy(withBogusDom) {
    const parent = new Group({ x: 40, y: 120, rotation: 0.15 });
    const card = new Node({ id: 'card', x: 10, y: 20, scaleX: 1.5, scaleY: 1 });
    card.getLocalBounds = () => ({ x: -80, y: -15, width: 160, height: 30 });
    if (withBogusDom) {
      // Simulate Chrome KaTeX/webfont DOM reflow divergence — MUST be completely ignored
      card._domElement = {
        getBoundingClientRect() {
          return { left: 9999, top: -9999, width: 1234, height: 567 };
        },
      };
    }
    parent.add(card);
    return card;
  }

  const buildSim = (withBogusDom) => {
    const world = new PhysicsWorld2D({
      fps: 60,
      durationInFrames: 120,
      x: 20,
      y: -10,
      seed: 99,
      autoBake: false,
    });
    const nodeCollider = makeTargetHierarchy(withBogusDom);
    world.addColliderFromNode(nodeCollider, { id: 'node_obstacle', padding: 4, restitution: 0.9, hidden: false });
    world.addBody({ id: 'drop', shape: 'circle', radius: 18, x: 30, y: -120, mass: 1, restitution: 0.9 });
    world.bake();
    return world;
  };

  const nodeOnlyWorld = buildSim(false);
  const chromeReflowWorld = buildSim(true);

  assert.equal(nodeOnlyWorld.colliders.length, 1);
  assert.deepEqual(nodeOnlyWorld.colliders[0], chromeReflowWorld.colliders[0]);
  assert.equal(nodeOnlyWorld.trace.computeHash(), chromeReflowWorld.trace.computeHash());
  assert.ok(nodeOnlyWorld.trace.events.some((e) => e.type === 'bounce' && e.label === 'node_obstacle'));

  // axisAligned mode + paddingX/Y
  const aaWorld = new PhysicsWorld2D({ autoBake: false });
  const rotNode = new Node({ id: 'rot', x: 0, y: 0, rotation: Math.PI / 4 });
  rotNode.getLocalBounds = () => ({ x: -50, y: -20, width: 100, height: 40 });
  aaWorld.addColliderFromNode(rotNode, { axisAligned: true, paddingX: 5, paddingY: 10 });
  const aaCol = aaWorld.colliders[0];
  assert.equal(aaCol.angle, 0);
  const expectedSpan = (100 + 40) * Math.SQRT1_2;
  assert.ok(Math.abs(aaCol.width - (expectedSpan + 10)) < 1e-6);
  assert.ok(Math.abs(aaCol.height - (expectedSpan + 20)) < 1e-6);

  // Validation errors
  const emptyNode = new Node({ id: 'empty' });
  assert.throws(() => aaWorld.addColliderFromNode(emptyNode), RangeError);
  assert.throws(() => aaWorld.addColliderFromNode(null), TypeError);
  assert.throws(() => aaWorld.addColliderFromNode({ getWorldMatrix: () => [1, 0, 0, 1, 0, 0] }), RangeError);
});

test('createNewtonsCradle, createPendulum, and createInclinedPlane physical invariants', () => {
  // 1. Newton's Cradle
  const cradle = createNewtonsCradle({
    count: 5,
    releaseCount: 1,
    radius: 22,
    length: 200,
    releaseAngle: 0.5,
    durationInFrames: 180,
  });
  assert.equal(cradle.bodies.length, 5);
  assert.equal(cradle.constraints.length, 5);
  assert.equal(cradle.trace.validate().valid, true);
  assert.ok(cradle.trace.events.some((e) => e.type === 'collision'));

  // After impact, rightmost ball (index 4) must swing out significantly while middle ball (index 2) stays near center
  let maxBall4Dx = 0;
  let maxBall2Dx = 0;
  const ball4StartX = cradle.evaluateFrame(0).getEntity(4).x;
  const ball2StartX = cradle.evaluateFrame(0).getEntity(2).x;
  for (let f = 0; f < 180; f++) {
    const s = cradle.evaluateFrame(f);
    maxBall4Dx = Math.max(maxBall4Dx, s.getEntity(4).x - ball4StartX);
    maxBall2Dx = Math.max(maxBall2Dx, Math.abs(s.getEntity(2).x - ball2StartX));
  }
  assert.ok(maxBall4Dx > 40, `Expected rightmost cradle ball to swing out, got dx=${maxBall4Dx}`);
  assert.ok(maxBall2Dx < 15, `Expected middle cradle ball to stay nearly stationary, got dx=${maxBall2Dx}`);

  // 1b. Newton's Cradle with releaseCount=2 transfers momentum to 2 rightmost balls
  const cradle2 = createNewtonsCradle({
    count: 5,
    releaseCount: 2,
    radius: 22,
    length: 200,
    releaseAngle: 0.5,
    durationInFrames: 180,
  });
  let max3Dx = 0;
  let max4Dx = 0;
  let max2DxTwo = 0;
  const c2Start2 = cradle2.evaluateFrame(0).getEntity(2).x;
  const c2Start3 = cradle2.evaluateFrame(0).getEntity(3).x;
  const c2Start4 = cradle2.evaluateFrame(0).getEntity(4).x;
  for (let f = 0; f < 180; f++) {
    const s = cradle2.evaluateFrame(f);
    max2DxTwo = Math.max(max2DxTwo, Math.abs(s.getEntity(2).x - c2Start2));
    max3Dx = Math.max(max3Dx, s.getEntity(3).x - c2Start3);
    max4Dx = Math.max(max4Dx, s.getEntity(4).x - c2Start4);
  }
  assert.ok(max3Dx > 40 && max4Dx > 40, `Expected balls 3 & 4 to swing out, got dx3=${max3Dx}, dx4=${max4Dx}`);
  assert.ok(max2DxTwo < 15, `Expected middle ball 2 to stay nearly stationary for releaseCount=2, got dx=${max2DxTwo}`);

  // 2. Single & Double Pendulum
  const single = createPendulum({ count: 1, length: 180, angle: 0.7, durationInFrames: 120, anchorY: -150 });
  for (let f = 0; f < 120; f++) {
    const bob = single.evaluateFrame(f).getEntity(0);
    const L = Math.hypot(bob.x, bob.y - (-150));
    assert.ok(Math.abs(L - 180) < 1.5);
  }

  const dbl = createPendulum({
    count: 2,
    lengths: [150, 130],
    angles: [1.3, 2.0],
    anchorX: 10,
    anchorY: -160,
    durationInFrames: 120,
  });
  assert.equal(dbl.bodies.length, 2);
  assert.equal(dbl.trace.validate().valid, true);
  for (let f = 0; f < 120; f++) {
    const s = dbl.evaluateFrame(f);
    const b0 = s.getEntity(0);
    const b1 = s.getEntity(1);
    const d0 = Math.hypot(b0.x - 10, b0.y - (-160));
    const d1 = Math.hypot(b1.x - b0.x, b1.y - b0.y);
    assert.ok(Math.abs(d0 - 150) < 2.0, `Double pendulum rod 0 drifted: ${d0}`);
    assert.ok(Math.abs(d1 - 130) < 2.0, `Double pendulum rod 1 drifted: ${d1}`);
  }

  // 3. Inclined Plane (positive and negative angles)
  const rampPos = createInclinedPlane({ angleDeg: 25, rampFriction: 0.05, durationInFrames: 90 });
  const startSlider = rampPos.evaluateFrame(0).getEntity(0);
  const endSlider = rampPos.evaluateFrame(89).getEntity(0);
  assert.ok(endSlider.x > startSlider.x + 80, 'Box should slide down to the right on +25 deg ramp');
  assert.ok(endSlider.y > startSlider.y + 30, 'Box should descend along +25 deg ramp');

  const rampNeg = createInclinedPlane({ angleDeg: -25, rampFriction: 0.05, durationInFrames: 90 });
  const negStart = rampNeg.evaluateFrame(0).getEntity(0);
  const negEnd = rampNeg.evaluateFrame(89).getEntity(0);
  assert.ok(negEnd.x < negStart.x - 80, 'Box should slide down to the left on -25 deg ramp');
});

test('PhysicsWorld2D.bindSfx() + OfflineMixer SpatialPan stereo panning and bridge/graph adapters', async () => {
  const world = new PhysicsWorld2D({
    fps: 60,
    durationInFrames: 150,
    gravity: 0,
    width: 1500,
    height: 600,
    arenaWalls: true,
    wallRestitution: 1.0,
    wallFriction: 0,
    minImpulse: 10,
    bodies: [
      // Starts at x=-650 heading left -> hits left wall quickly (~t=0.1s), then rebounds
      { id: 'left_ball', shape: 'circle', radius: 20, x: -650, y: -100, vx: -800, mass: 1, restitution: 1, friction: 0 },
      // Starts at x=+500 heading right -> hits right wall around t=0.6s
      { id: 'right_ball', shape: 'circle', radius: 20, x: 400, y: 100, vx: 600, mass: 1, restitution: 1, friction: 0 },
    ],
  });

  const leftEv = world.trace.events.find((e) => e.label === '__arena_left__');
  const rightEv = world.trace.events.find((e) => e.label === '__arena_right__');
  assert.ok(leftEv, 'Expected left arena wall bounce event');
  assert.ok(rightEv, 'Expected right arena wall bounce event');

  // 1. Timeline + OfflineMixer integration
  const timeline = new Timeline({ fps: 60, duration: 2.5, seed: 42 });
  const camera = new Camera({ x: 0, y: 0, zoom: 1 });
  timeline.registerCamera(camera);

  const summary = world.bindSfx(timeline, { camera, minIntervalSec: 0.02 });
  assert.ok(summary.boundCount >= 2);
  timeline.bake();

  const graph = timeline.toAudioEventGraph();
  const leftAudio = graph.sfxEvents.find((e) => Math.abs(e.time - leftEv.time) < 1e-6);
  const rightAudio = graph.sfxEvents.find((e) => Math.abs(e.time - rightEv.time) < 1e-6);
  assert.ok(leftAudio && leftAudio.pan < -0.5, `Expected negative pan for left bounce, got ${leftAudio?.pan}`);
  assert.ok(rightAudio && rightAudio.pan > 0.5, `Expected positive pan for right bounce, got ${rightAudio?.pan}`);

  const mixer = new OfflineMixer({ sampleRate: 48000 });
  const mixed = await mixer.mix(timeline, { durationSec: 2.5, mastering: false });
  const lStart = Math.round(leftAudio.time * 48000);
  const lEnd = Math.round((leftAudio.time + 0.18) * 48000);
  const rStart = Math.round(rightAudio.time * 48000);
  const rEnd = Math.round((rightAudio.time + 0.18) * 48000);

  const lHitL = rmsSlice(mixed.left, lStart, lEnd);
  const lHitR = rmsSlice(mixed.right, lStart, lEnd);
  const rHitL = rmsSlice(mixed.left, rStart, rEnd);
  const rHitR = rmsSlice(mixed.right, rStart, rEnd);

  assert.ok(lHitL > lHitR * 2, `Left wall bounce should be louder in L (${lHitL}) than R (${lHitR})`);
  assert.ok(rHitR > rHitL * 2, `Right wall bounce should be louder in R (${rHitR}) than L (${rHitL})`);

  // 2. Audio bridge adapter (.addSfx)
  const bridgeCalls = [];
  const mockBridge = {
    addSfx(cue, t) {
      bridgeCalls.push({ cue, t });
    },
  };
  const bridgeRes = world.bindSfx(mockBridge, { camera, minIntervalSec: 0.02 });
  assert.equal(bridgeCalls.length, bridgeRes.boundCount);
  assert.ok(bridgeCalls[0].cue.pan < -0.5);

  // 3. AudioEventGraph adapter (.sfxEvents)
  const mockGraph = { sfxEvents: [] };
  const graphRes = world.bindSfx(mockGraph, { camera, minIntervalSec: 0.02 });
  assert.equal(mockGraph.sfxEvents.length, graphRes.boundCount);
  assert.ok(typeof mockGraph.sfxEvents[0].seed === 'number');
});

test('PhysicsWorld2D getLocalBounds(), getAuditSubBounds(), and Canvas2D draw()', () => {
  const world = new PhysicsWorld2D({
    fps: 60,
    durationInFrames: 60,
    x: 100,
    y: 50,
    showBounds: true,
    showVelocities: true,
    showImpacts: true,
    showConstraints: true,
    showColliders: true,
    autoBake: false,
  });

  // Empty world bounds
  assert.deepEqual(world.getLocalBounds(), { x: 0, y: 0, width: 0, height: 0 });

  world.addWall({ id: 'floor', x1: -200, y1: 100, x2: 200, y2: 100, thickness: 20 });
  world.addBody({ id: 'ball', shape: 'circle', radius: 20, x: -40, y: 20, vx: 60, vy: 100 });
  world.addBody({ id: 'box', shape: 'box', width: 40, height: 30, x: 40, y: 20 });
  world.addConstraint({ type: 'spring', bodyA: 'ball', bodyB: 'box', restLength: 80, stiffness: 50 });
  world.addConstraint({ type: 'pin', bodyA: 'box', anchorB: { x: 40, y: -60 }, length: 80 });
  world.bake();

  const lb = world.getLocalBounds();
  assert.ok(lb.x <= -200 && lb.x + lb.width >= 200);
  assert.ok(lb.y <= -60 && lb.y + lb.height >= 110);

  const subWithColliders = world.getAuditSubBounds(10, { includeColliders: true });
  assert.equal(subWithColliders.length, 3);
  const ballSub = subWithColliders.find((s) => s.id === 'ball');
  assert.equal(ballSub.kind, 'body');
  assert.equal(ballSub.shape, 'circle');
  assert.ok(Math.abs(ballSub.width - 40) < 1e-4);
  // World offset (100, 50) reflected in audit sub-bounds
  assert.ok(Math.abs(ballSub.x - (ballSub.localBounds.x + 100)) < 1e-4);
  assert.ok(Math.abs(ballSub.y - (ballSub.localBounds.y + 50)) < 1e-4);

  const { ctx, calls } = createSpyCanvasCtx();
  const bounceEv = world.trace.events.find((e) => e.type === 'bounce');
  const drawTime = bounceEv ? bounceEv.time + 0.05 : 0.25;
  world.draw(ctx, drawTime);
  assert.ok(calls.some((c) => Array.isArray(c) && c[0] === 'arc'));
  assert.ok(calls.some((c) => Array.isArray(c) && c[0] === 'rect'));
  assert.ok(calls.includes('stroke'));

  // Negative subframe t (ShutterMotionBlur centered shutter at frame 0) must not throw
  world.draw(ctx, -0.004);

  // Null ctx is a safe no-op
  world.draw(null, 0);
});

test('PhysicsWorld2D strict validation throws TypeError/RangeError on malformed inputs', () => {
  assert.throws(() => new PhysicsWorld2D(null), TypeError);
  assert.throws(() => new PhysicsWorld2D({ fps: 0 }), RangeError);
  assert.throws(() => new PhysicsWorld2D({ durationInFrames: 0 }), RangeError);
  assert.throws(() => new PhysicsWorld2D({ durationInFrames: 10, frameCount: 12 }), RangeError);
  assert.throws(() => new PhysicsWorld2D({ substeps: 3 }), RangeError);
  assert.throws(() => new PhysicsWorld2D({ seed: Number.NaN }), TypeError);
  assert.throws(() => new PhysicsWorld2D({ gravity: 'down' }), TypeError);
  assert.throws(() => new PhysicsWorld2D({ wallRestitution: 1.5 }), RangeError);
  assert.throws(() => new PhysicsWorld2D({ damping: -1 }), RangeError);

  const world = new PhysicsWorld2D({ autoBake: false });
  assert.throws(() => world.addBody(null), TypeError);
  assert.throws(() => world.addBody({ shape: 'hexagon' }), RangeError);
  assert.throws(() => world.addBody({ id: '   ' }), RangeError);
  assert.throws(() => world.addBody({ shape: 'circle', radius: 0 }), RangeError);
  assert.throws(() => world.addBody({ shape: 'circle', radius: 10, mass: 0 }), RangeError);
  assert.throws(() => world.addBody({ shape: 'circle', radius: 10, restitution: 1.1 }), RangeError);
  world.addBody({ id: 'dup', shape: 'circle', radius: 10 });
  assert.throws(() => world.addBody({ id: 'dup', shape: 'circle', radius: 10 }), RangeError);

  assert.throws(() => world.addCollider({ shape: 'triangle' }), RangeError);
  assert.throws(() => world.addCollider({ shape: 'circle', radius: -5 }), RangeError);
  assert.throws(() => world.addWall({ x1: 10, y1: 10, x2: 10, y2: 10 }), RangeError);

  assert.throws(() => world.addConstraint({ id: '   ', type: 'distance', bodyA: 0 }), RangeError);
  assert.throws(() => world.addConstraint({ type: 'rope', bodyA: 0 }), RangeError);
  assert.throws(() => world.addConstraint({ type: 'distance', bodyA: 99 }), RangeError);
  assert.throws(() => world.addConstraint({ type: 'distance', bodyA: 'missing' }), RangeError);
  assert.throws(() => world.addConstraint({ type: 'distance', bodyA: 0, bodyB: 0 }), RangeError);
  assert.throws(() => world.bindSfx(new Timeline()), /not been baked/i);
  world.bake(10);
  assert.throws(() => world.bindSfx({}), TypeError);
  assert.throws(() => world.bake(0), RangeError);

  assert.throws(() => createNewtonsCradle({ count: 1 }), RangeError);
  assert.throws(() => createNewtonsCradle({ count: 4, releaseCount: 4 }), RangeError);
  assert.throws(() => createPendulum({ count: 3 }), RangeError);
  assert.throws(() => createPendulum({ count: 2, lengths: [100] }), RangeError);
  assert.throws(() => createInclinedPlane({ angleDeg: 85 }), RangeError);
});

test('Law 1/4/6 static browser-safety checks on src/sim/physics-world-2d.js', async () => {
  const src = await fs.readFile(path.join(REPO_ROOT, 'src/sim/physics-world-2d.js'), 'utf8');

  assert.equal(/\bMath\.random\s*\(/.test(src), false, 'physics-world-2d.js must not use Math.random()');
  assert.equal(/\bDate\.now\s*\(/.test(src), false, 'physics-world-2d.js must not use Date.now()');
  assert.equal(/\bGeorgia\b/.test(src), false, 'physics-world-2d.js must not reference Georgia');
  const stripped = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  assert.equal(/\bgetBoundingClientRect\b/.test(stripped), false, 'physics-world-2d.js must never call getBoundingClientRect');
  assert.equal(/^\s*(?:import|export)\s+[^'"]*['"]node:/m.test(stripped), false);
  assert.equal(/^\s*(?:import|export)\s+[^'"]*['"][^'"]*\/(?:render|studio)\//m.test(stripped), false);

  // Law 4: Vietnamese NFD strings are normalized to NFC on bodies, colliders, and bounce event labels
  const nfdLabel = 'H\u006f\u0300a Bi\u0300nh'; // NFD
  const nfcLabel = nfdLabel.normalize('NFC');
  assert.notEqual(nfdLabel, nfcLabel);
  const vnWorld = new PhysicsWorld2D({ fps: 60, durationInFrames: 60 });
  vnWorld.addWall({ id: nfdLabel, x1: -200, y1: 60, x2: 200, y2: 60, thickness: 20 });
  vnWorld.addBody({ id: 'vi\u0065\u0302n_bi', label: nfdLabel, shape: 'circle', radius: 16, x: 0, y: 0, vy: 200 });
  vnWorld.bake();
  assert.equal(vnWorld.getBody(0).id, 'vi\u00ean_bi');
  assert.equal(vnWorld.getBody(0).label, nfcLabel);
  const bounceEv = vnWorld.trace.events.find((e) => e.type === 'bounce');
  assert.ok(bounceEv && bounceEv.label === nfcLabel);
});

test('PhysicsWorld2D.bindSfx defers spatial pan resolution when bound before timeline.to() and stage.add()', () => {
  const world = new PhysicsWorld2D({
    id: 'delayed_pan_physics',
    fps: 60,
    durationInFrames: 60,
    gravity: 1600,
    restitution: 0.9,
  });
  world.addWall({ id: 'floor', x1: -300, y1: 120, x2: 300, y2: 120, thickness: 20 });
  world.addBody({ id: 'ball', shape: 'circle', radius: 20, x: 0, y: 0, vy: 100 });
  world.bake();
  const bounceEv = world.trace.events.find((e) => e.type === 'bounce');
  assert.ok(bounceEv, 'Expected a bounce event for deferred spatial pan test');

  // Bind BEFORE timeline.to(world, ...) and BEFORE stage.add(world)
  const tl = new Timeline({ fps: 60, duration: 1 });
  const res = world.bindSfx(tl, { minIntervalSec: 0 });
  assert.ok(res.boundCount >= 1);

  const stage = new Stage({ grainOpacity: 0, camera: new Camera({ x: 0, y: 0 }) });
  stage.add(world);
  tl.registerRoot(stage.root);
  tl.to(world, { x: 800 }, { at: 0, duration: 1, ease: 'linear' });
  tl.bake();

  const graph = tl.toAudioEventGraph();
  const firstCue = graph.sfxEvents[0];
  assert.ok(firstCue, 'Expected resolved SFX cue in audio event graph');
  assert.ok(firstCue.pan > 0, `Expected positive deferred pan at bounce frame ${bounceEv.frame}, got ${firstCue.pan}`);
});

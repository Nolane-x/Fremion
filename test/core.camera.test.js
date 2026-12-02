import test from 'node:test';
import assert from 'node:assert/strict';
import { Camera } from '../src/core/camera.js';
import { Node } from '../src/core/node.js';

test('Camera uses true logarithmic parallax zoom Math.pow(zoom, parallax)', () => {
  const cam = new Camera({ zoom: 4 });
  const mFull = cam.getTransformMatrix(1920, 1080, 0, 1);
  const mHalf = cam.getTransformMatrix(1920, 1080, 0, 0.5);
  const mQuarter = cam.getTransformMatrix(1920, 1080, 0, 0.25);
  const mHud = cam.getTransformMatrix(1920, 1080, 0, 0);

  assert.equal(mFull[0], 4);
  assert.ok(Math.abs(mHalf[0] - 2) < 1e-12, `Expected 4^0.5 = 2, got ${mHalf[0]}`);
  assert.ok(Math.abs(mQuarter[0] - Math.SQRT2) < 1e-12);
  assert.deepEqual(mHud, [1, 0, 0, 1, 960, 540]);
});

test('Camera shake and drift are zoom-invariant in screen pixels', () => {
  const cam1 = new Camera({
    x: 120,
    y: -80,
    zoom: 1,
    shakeTrauma: 1,
    shakeMaxOffset: 22,
    shakeMaxRot: 0,
    driftAmp: 15,
    seed: 77,
  });
  const cam4 = new Camera({
    x: 120,
    y: -80,
    zoom: 4,
    shakeTrauma: 1,
    shakeMaxOffset: 22,
    shakeMaxRot: 0,
    driftAmp: 15,
    seed: 77,
  });
  const camClean1 = new Camera({ x: 120, y: -80, zoom: 1, shakeTrauma: 0, driftAmp: 0 });
  const camClean4 = new Camera({ x: 120, y: -80, zoom: 4, shakeTrauma: 0, driftAmp: 0 });

  const t = 1.25;
  const p1 = cam1.worldToScreen(120, -80, 1920, 1080, t, 1);
  const c1 = camClean1.worldToScreen(120, -80, 1920, 1080, t, 1);
  const p4 = cam4.worldToScreen(120, -80, 1920, 1080, t, 1);
  const c4 = camClean4.worldToScreen(120, -80, 1920, 1080, t, 1);

  const delta1x = p1.x - c1.x;
  const delta1y = p1.y - c1.y;
  const delta4x = p4.x - c4.x;
  const delta4y = p4.y - c4.y;

  assert.ok(Math.abs(delta1x - delta4x) < 1e-9);
  assert.ok(Math.abs(delta1y - delta4y) < 1e-9);
  assert.ok(Math.abs(delta4x) <= 22 + 15);
});

test('Camera captureInitialState snapshots all 10 fields and restores cleanly', () => {
  const cam = new Camera({
    x: 10,
    y: 20,
    zoom: 1.5,
    rotation: 0.2,
    shakeTrauma: 0.3,
    shakeFreq: 35,
    shakeMaxOffset: 18,
    shakeMaxRot: 0.02,
    driftAmp: 6,
    driftSpeed: 0.7,
  });
  cam.captureInitialState();

  cam.x = 999;
  cam.y = -500;
  cam.zoom = 5;
  cam.rotation = 1.5;
  cam.shakeTrauma = 1;
  cam.shakeFreq = 99;
  cam.shakeMaxOffset = 99;
  cam.shakeMaxRot = 0.9;
  cam.driftAmp = 99;
  cam.driftSpeed = 9;

  cam.resetToInitialState();

  assert.equal(cam.x, 10);
  assert.equal(cam.y, 20);
  assert.equal(cam.zoom, 1.5);
  assert.equal(cam.rotation, 0.2);
  assert.equal(cam.shakeTrauma, 0.3);
  assert.equal(cam.shakeFreq, 35);
  assert.equal(cam.shakeMaxOffset, 18);
  assert.equal(cam.shakeMaxRot, 0.02);
  assert.equal(cam.driftAmp, 6);
  assert.equal(cam.driftSpeed, 0.7);
});

test('Camera worldToScreen / screenToWorld invert exactly and focusOn frames target bounds', () => {
  const cam = new Camera({ x: -120, y: 75, zoom: 2.3, rotation: 0.4, shakeTrauma: 0.5, driftAmp: 12 });
  const t = 0.85;
  const screen = cam.worldToScreen(315, -240, 1920, 1080, t, 1);
  const world = cam.screenToWorld(screen.x, screen.y, 1920, 1080, t, 1);

  assert.ok(Math.abs(world.x - 315) < 1e-9);
  assert.ok(Math.abs(world.y - (-240)) < 1e-9);

  class RectNode extends Node {
    getLocalBounds() {
      return { x: -200, y: -100, width: 400, height: 200 };
    }
  }
  const target = new RectNode({ x: 300, y: -150 });
  const focusCam = new Camera();
  focusCam.focusOn(target, { padding: 140, maxZoom: 3.0, width: 1920, height: 1080 });

  assert.equal(focusCam.x, 300);
  assert.equal(focusCam.y, -150);
  // availW = 1640 / 400 = 4.1, availH = 800 / 200 = 4.0 -> clamped to maxZoom 3.0
  assert.equal(focusCam.zoom, 3.0);
});

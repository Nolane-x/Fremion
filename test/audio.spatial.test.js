import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_MAX_AUTO_PAN,
  computeSpatialPan,
  resolveEventSpatialPan,
} from '../src/audio/spatial.js';
import { OfflineMixer } from '../src/audio/offline-mixer.js';
import { Camera } from '../src/core/camera.js';
import { Node } from '../src/core/node.js';
import { Stage } from '../src/core/stage.js';
import { Timeline } from '../src/core/timeline.js';
import { VectorPath } from '../src/primitives/vector-path.js';

function rms(buf) {
  let sum = 0;
  for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
  return Math.sqrt(sum / Math.max(1, buf.length));
}

test('computeSpatialPan projects screen edges, clamps to maxPan, and handles null/invalid inputs', () => {
  assert.equal(DEFAULT_MAX_AUTO_PAN, 0.85);
  assert.equal(computeSpatialPan(null), 0);
  assert.equal(computeSpatialPan(undefined), 0);

  assert.equal(computeSpatialPan({ x: 0, y: 0 }), 0);
  assert.ok(Math.abs(computeSpatialPan({ x: -640, y: 0 }) - (-2 / 3)) < 1e-6);
  assert.ok(Math.abs(computeSpatialPan({ x: 480, y: 0 }) - 0.5) < 1e-6);

  // Screen edges & beyond clamp to [-maxPan, +maxPan] (default ±0.85)
  assert.equal(computeSpatialPan({ x: -960, y: 0 }), -0.85);
  assert.equal(computeSpatialPan({ x: 960, y: 0 }), 0.85);
  assert.equal(computeSpatialPan({ x: -2400, y: 0 }), -0.85);
  assert.equal(computeSpatialPan({ x: 2400, y: 0 }), 0.85);

  // Custom maxPan and custom width
  assert.equal(computeSpatialPan({ x: 960, y: 0 }, null, { maxPan: 1.0 }), 1.0);
  assert.equal(computeSpatialPan({ x: 640, y: 0 }, null, { width: 1280, maxPan: 0.6 }), 0.6);

  // Validation errors
  assert.throws(() => computeSpatialPan({ x: 0 }, null, { maxPan: 0 }), RangeError);
  assert.throws(() => computeSpatialPan({ x: 0 }, null, { maxPan: -0.2 }), RangeError);
  assert.throws(() => computeSpatialPan({ x: 0 }, null, { maxPan: 1.1 }), RangeError);
  assert.throws(() => computeSpatialPan({ x: 0 }, null, { maxPan: NaN }), RangeError);
  assert.throws(() => computeSpatialPan({ x: 0 }, null, { width: 0 }), RangeError);
  assert.throws(() => computeSpatialPan({ x: 0 }, null, { height: -10 }), RangeError);
  assert.throws(() => computeSpatialPan({ x: 0 }, null, { t: Infinity }), RangeError);
  assert.throws(() => computeSpatialPan({ x: 0 }, null, 'bad-opts'), TypeError);
});

test('computeSpatialPan accounts for zoomed/panned Camera, HUD parallax: 0, and VectorPath bounds', () => {
  const cam = new Camera({ x: 300, y: 0, zoom: 2 });

  // Node at camera center projects to screen center (pan = 0)
  const centeredNode = new Node({ id: 'center', x: 300, y: 0 });
  assert.equal(computeSpatialPan(centeredNode, cam), 0);

  // Node at x = 60 -> screenX = 960 + (60 - 300) * 2 = 480 -> pan = (480 - 960) / 960 = -0.5
  const leftNode = new Node({ id: 'left', x: 60, y: 0 });
  assert.ok(Math.abs(computeSpatialPan(leftNode, cam) - (-0.5)) < 1e-6);

  // HUD node (parallax: 0) ignores camera pan and zoom
  const hudNode = new Node({ id: 'hud_tag', x: -480, y: 0, parallax: 0 });
  assert.ok(Math.abs(computeSpatialPan(hudNode, cam) - (-0.5)) < 1e-6);

  const stage = new Stage({ camera: cam });
  const stageHudNode = new Node({ id: 'hud_child', x: 480, y: -300 });
  stage.hud.add(stageHudNode);
  assert.ok(Math.abs(computeSpatialPan(stageHudNode, cam) - 0.5) < 1e-6);

  // VectorPath with non-zero local bounds uses true visual screen center, not just node.x
  const vp = VectorPath.rect(200, -50, 200, 100, { x: 100 });
  // Local center is x=300; world center is 100 + 300 = 400 -> pan = 400 / 960
  const expectedVpPan = 400 / 960;
  assert.ok(Math.abs(computeSpatialPan(vp, null) - expectedVpPan) < 1e-6);
});

test('resolveEventSpatialPan honors explicit numeric pan overrides including pan: 0', () => {
  const rightNode = new Node({ id: 'right', x: 720 });
  assert.equal(resolveEventSpatialPan({ preset: 'click', pan: 0, target: rightNode }), 0);
  assert.equal(resolveEventSpatialPan({ preset: 'click', pan: -0.5, target: rightNode }), -0.5);
  assert.equal(
    resolveEventSpatialPan({ preset: 'click', pan: 0, _explicitPan: true, _spatialTarget: rightNode }),
    0
  );
  assert.ok(
    Math.abs(
      resolveEventSpatialPan({ preset: 'click', pan: 0, _explicitPan: false, _spatialTarget: rightNode }) -
        0.75
    ) < 1e-6
  );
  assert.equal(resolveEventSpatialPan({ preset: 'click', target: rightNode, autoPan: false }), 0);
});

test('Timeline binds spatial targets across to/set/staggerTo/action/sfx, honors explicit pan: 0 & autoPan: false, and preserves evaluated state', () => {
  const tl = new Timeline({ fps: 60, seed: 101 });
  const cam = new Camera({ x: 0, y: 0, zoom: 1 });
  tl.registerCamera(cam);

  const leftNode = new Node({ id: 'left', x: -600, y: 0 });
  const midNode = new Node({ id: 'mid', x: 0, y: 0 });
  const rightNode = new Node({ id: 'right', x: 600, y: 0 });
  const movingNode = new Node({ id: 'moving', x: -480, y: 0 });

  // staggerTo across left -> mid -> right produces strictly increasing pans
  tl.staggerTo([leftNode, midNode, rightNode], { y: 20 }, {
    at: 0,
    duration: 0.4,
    stagger: 0.2,
    sfx: 'tick',
  });

  // to() with panAt: 'end' evaluates node at end of tween (+480 -> +0.5)
  tl.to(movingNode, { x: 480 }, {
    at: 1.0,
    duration: 1.0,
    ease: 'linear',
    sfx: { preset: 'whoosh', panAt: 'end' },
  });

  // set() auto-pans from target
  tl.set(rightNode, { opacity: 1 }, { at: 2.2, sfx: 'click' });

  // action() with target & sfx auto-pans; autoPan: false stays centered
  tl.action(() => {}, { at: 2.5, duration: 0.2, target: leftNode, sfx: 'pop' });
  tl.action(() => {}, { at: 2.8, duration: 0.2, target: leftNode, sfx: 'pop', autoPan: false });

  // sfx() with target & autoPan, explicit pan: 0 override, and autoPan: false opt-out
  tl.sfx('ping', 3.1, { target: rightNode });
  tl.sfx('ping', 3.3, { target: rightNode, pan: 0 });
  tl.sfx('ping', 3.5, { target: rightNode, autoPan: false });

  // impact() stays centered by default
  tl.impact(cam, { at: 3.7, trauma: 0.4 });

  // Evaluate at mid-tween frame 90 (t = 1.5s -> movingNode.x = 0)
  tl.evaluateFrame(90);
  assert.equal(movingNode.x, 0);

  // Calling toAudioEventGraph() after evaluateFrame() MUST NOT corrupt movingNode.x!
  const graph = tl.toAudioEventGraph();
  assert.equal(movingNode.x, 0, 'toAudioEventGraph() must preserve evaluated target state');

  const pans = graph.sfxEvents.map((e) => e.pan);
  assert.ok(Math.abs(pans[0] - (-600 / 960)) < 1e-6, `stagger[0] left pan=${pans[0]}`);
  assert.equal(pans[1], 0, `stagger[1] mid pan=${pans[1]}`);
  assert.ok(Math.abs(pans[2] - (600 / 960)) < 1e-6, `stagger[2] right pan=${pans[2]}`);
  assert.ok(pans[0] < pans[1] && pans[1] < pans[2], 'staggerTo pans must increase left-to-right');

  // to() panAt: 'end' -> movingNode.x = +480 -> pan = +0.5
  assert.ok(Math.abs(pans[3] - 0.5) < 1e-6, `movingNode panAt=end pan=${pans[3]}`);
  // set() rightNode -> +0.625
  assert.ok(Math.abs(pans[4] - (600 / 960)) < 1e-6);
  // action() leftNode -> -0.625
  assert.ok(Math.abs(pans[5] - (-600 / 960)) < 1e-6);
  // action() autoPan: false -> 0
  assert.equal(pans[6], 0);
  // sfx() target: rightNode -> +0.625
  assert.ok(Math.abs(pans[7] - (600 / 960)) < 1e-6);
  // sfx() explicit pan: 0 preserved despite target: rightNode
  assert.equal(pans[8], 0);
  // sfx() autoPan: false -> 0
  assert.equal(pans[9], 0);
  // impact() -> 0
  assert.equal(pans[10], 0);

  // Unbaked toAudioEventGraph() leaves targets at clean t=0 initial state
  const tlUnbaked = new Timeline({ fps: 60 });
  const n = new Node({ id: 'n', x: -480 });
  tlUnbaked.to(n, { x: 480 }, { at: 0, duration: 1, ease: 'linear', sfx: { preset: 'whoosh', panAt: 'end' } });
  const gUnbaked = tlUnbaked.toAudioEventGraph();
  assert.ok(Math.abs(gUnbaked.sfxEvents[0].pan - 0.5) < 1e-6);
  assert.equal(n.x, -480, 'bake()/toAudioEventGraph() must reset target back to initial t=0 state');
});

test('OfflineMixer renders spatially separated stereo channels from Timeline auto-panning', async () => {
  const tl = new Timeline({ fps: 60, seed: 7 });
  const leftNode = new Node({ id: 'l', x: -720 });
  const rightNode = new Node({ id: 'r', x: 720 });

  tl.set(leftNode, { visible: true }, { at: 0.1, sfx: { preset: 'uiConfirm', volume: 0.9 } });
  tl.set(rightNode, { visible: true }, { at: 0.6, sfx: { preset: 'uiConfirm', volume: 0.9 } });

  const mixer = new OfflineMixer({ sampleRate: 48000 });
  const mixed = await mixer.mix(tl.toAudioEventGraph());

  const split = Math.round(0.45 * 48000);
  const firstHalfL = rms(mixed.left.subarray(0, split));
  const firstHalfR = rms(mixed.right.subarray(0, split));
  assert.ok(firstHalfL > firstHalfR * 2, `Left node cue should dominate L (${firstHalfL} vs ${firstHalfR})`);

  const secondHalfL = rms(mixed.left.subarray(Math.round(0.55 * 48000)));
  const secondHalfR = rms(mixed.right.subarray(Math.round(0.55 * 48000)));
  assert.ok(secondHalfR > secondHalfL * 2, `Right node cue should dominate R (${secondHalfR} vs ${secondHalfL})`);
});

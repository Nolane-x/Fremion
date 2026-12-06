import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  SimTrace,
  SIM_EVENT_TYPES,
  SIM_PITCH_SCALES,
  DEFAULT_EVENT_PRESET_MAP,
  shortestAngleDelta,
  lerpAngle,
} from '../src/sim/sim-trace.js';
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

test('SimTrace construction, immutability, NFC normalization, and O(1) accessors', () => {
  const inputData = new Float32Array([
    // frame 0: entity 0 (x, y, angle), entity 1 (x, y, angle)
    10, 20, 0.25, -10, -20, 1.5,
    // frame 1
    30, 60, 0.75, -30, -60, 2.5,
    // frame 2
    50, 100, 1.25, -50, -100, 3.5,
  ]);
  const inputMeta = new Int32Array([
    0, 1,
    1, 2,
    2, 0,
  ]);
  // NFD Vietnamese label to verify NFC normalization
  const nfdLabel = 'Va cha\u0323m'.normalize('NFD');

  const trace = new SimTrace({
    fps: 60,
    durationInFrames: 3,
    entityCount: 2,
    channels: ['x', 'y', 'angle'],
    data: inputData,
    metaData: inputMeta,
    seed: 42,
    events: [
      { type: 'bounce', frame: 2, x: 50, y: 100, magnitude: 0.4 },
      { type: 'collision', frame: 1, x: -30, y: -60, magnitude: 0.9, label: nfdLabel },
    ],
  });

  // Defensive copy guarantees external mutations do not alter trace
  inputData[0] = 9999;
  inputMeta[0] = 999;

  assert.equal(Object.isFrozen(trace), true);
  assert.equal(Object.isFrozen(trace.channels), true);
  assert.equal(Object.isFrozen(trace.events), true);
  assert.equal(trace.fps, 60);
  assert.equal(trace.durationInFrames, 3);
  assert.equal(trace.frameCount, 3);
  assert.equal(trace.entityCount, 2);
  assert.equal(trace.stride, 3);
  assert.equal(trace.metaStride, 1);
  assert.deepEqual(trace.angleChannels, ['angle']);
  assert.equal(trace.readChannel(0, 0, 'x'), 10);
  assert.equal(trace.readChannel(1, 1, 'y'), -60);
  assert.equal(trace.getChannelIndex('angle'), 2);
  assert.equal(trace.getFrameOffset(2), 12);

  // Events sorted chronologically & NFC normalized
  assert.equal(trace.events.length, 2);
  assert.equal(trace.events[0].type, 'collision');
  assert.equal(trace.events[0].frame, 1);
  assert.equal(trace.events[0].label, nfdLabel.normalize('NFC'));
  assert.equal(trace.events[1].type, 'bounce');

  // Immutability check in strict mode
  assert.throws(() => {
    trace.fps = 30;
  }, TypeError);

  // Zero-entity trace edge case
  const emptyTrace = new SimTrace({
    fps: 60,
    durationInFrames: 4,
    entityCount: 0,
    stride: 3,
  });
  assert.equal(emptyTrace.data.length, 0);
  assert.equal(emptyTrace.sampleAtFrame(2).values.length, 0);
  assert.equal(emptyTrace.computeHash().length, 16);
});

test('SimTrace.sampleAtFrame clamps bounds, protects immutability, and supports out/view modes', () => {
  const data = new Float32Array([
    0, 10,
    100, 200,
    200, 300,
  ]);
  const trace = new SimTrace({
    fps: 30,
    durationInFrames: 3,
    entityCount: 1,
    channels: ['pos', 'vel'],
    data,
  });

  const low = trace.sampleAtFrame(-50);
  assert.equal(low.frame, 0);
  assert.equal(low.get(0, 'pos'), 0);
  assert.deepEqual(low.getEntity(0), { pos: 0, vel: 10 });

  const high = trace.sampleAtFrame(999);
  assert.equal(high.frame, 2);
  assert.equal(high.get(0, 'pos'), 200);

  // Mutating returned slice must not mutate trace buffer
  low.values[0] = -777;
  assert.equal(trace.readChannel(0, 0, 'pos'), 0);

  // Reusable scratch buffer
  const scratch = new Float32Array(2);
  const mid = trace.sampleAtFrame(1, { out: scratch });
  assert.strictEqual(mid.values, scratch);
  assert.equal(scratch[0], 100);
  assert.equal(scratch[1], 200);
});

test('SimTrace.sampleAtTime performs fractional linear, shortest-angle, and discrete interpolation', () => {
  // 2 frames @ 10 fps -> frame 0 at t=0.0, frame 1 at t=0.1
  const data = new Float32Array([
    // frame 0: x=0, angle=0.1, wrapPi=3.0, mode=1
    0, 0.1, 3.0, 1,
    // frame 1: x=100, angle=2*PI - 0.1, wrapPi=-3.0, mode=5
    100, Math.PI * 2 - 0.1, -3.0, 5,
  ]);
  const trace = new SimTrace({
    fps: 10,
    durationInFrames: 2,
    entityCount: 1,
    channels: [
      'x',
      'angle',
      { name: 'wrapPi', angle: true },
      { name: 'mode', discrete: true },
    ],
    data,
  });

  // Halfway between frame 0 and frame 1: tSub = 0.05 (framePos = 0.5)
  const mid = trace.sampleAtTime(0.05);
  assert.equal(mid.frame0, 0);
  assert.equal(mid.frame1, 1);
  assert.ok(Math.abs(mid.alpha - 0.5) < 1e-6);
  assert.ok(Math.abs(mid.get(0, 'x') - 50) < 1e-5);

  // Shortest-angle from 0.1 to 2*PI - 0.1 goes backward through 0.0 (delta = -0.2)
  const midAngle = mid.get(0, 'angle');
  assert.ok(Math.abs(midAngle - 0) < 1e-4, `Expected shortest-angle midpoint near 0, got ${midAngle}`);

  // Shortest-angle from +3.0 to -3.0 crosses +/-PI (delta = +(2*PI - 6.0) ≈ +0.283185)
  const midWrap = mid.get(0, 'wrapPi');
  const expectedWrap = 3.0 + 0.5 * (Math.PI * 2 - 6.0);
  assert.ok(Math.abs(midWrap - expectedWrap) < 1e-4, `Expected ${expectedWrap}, got ${midWrap}`);

  // Discrete channel holds frame 0 below 0.5 and switches to frame 1 at >= 0.5
  assert.equal(trace.sampleAtTime(0.049).get(0, 'mode'), 1);
  assert.equal(trace.sampleAtTime(0.05).get(0, 'mode'), 5);

  // Out-of-bounds timestamps clamp cleanly
  assert.equal(trace.sampleAtTime(-1.5).get(0, 'x'), 0);
  assert.equal(trace.sampleAtTime(99.0).get(0, 'x'), 100);

  // Explicit angleChannels: [] disables shortest-angle wrapping
  const linearOnly = new SimTrace({
    fps: 10,
    durationInFrames: 2,
    entityCount: 1,
    channels: ['x', 'angle'],
    angleChannels: [],
    data: new Float32Array([0, 0.1, 100, Math.PI * 2 - 0.1]),
  });
  const linearMid = linearOnly.sampleAtTime(0.05).get(0, 'angle');
  assert.ok(Math.abs(linearMid - Math.PI) < 1e-4, `Expected linear midpoint PI, got ${linearMid}`);

  // Direct helper checks
  assert.ok(Math.abs(shortestAngleDelta(0.1, Math.PI * 2 - 0.1) + 0.2) < 1e-6);
  assert.ok(Math.abs(lerpAngle(Math.PI * 2 - 0.2, 0.2, 0.5) - Math.PI * 2) < 1e-6);
});

test('SimTrace.computeHash() is deterministic across independent runs, chaos seeks, and sensitive to mutations', () => {
  const build = (negZero = false, tweak = 0) => {
    const frames = 60;
    const data = new Float32Array(frames * 2 * 3);
    for (let f = 0; f < frames; f++) {
      data[f * 6 + 0] = f === 0 && negZero ? -0 : f * 1.5;
      data[f * 6 + 1] = Math.sin(f * 0.1) * 80 + tweak;
      data[f * 6 + 2] = f * 0.05;
      data[f * 6 + 3] = -f * 1.25;
      data[f * 6 + 4] = Math.cos(f * 0.1) * 40;
      data[f * 6 + 5] = -f * 0.03;
    }
    return new SimTrace({
      fps: 60,
      durationInFrames: frames,
      entityCount: 2,
      channels: ['x', 'y', 'angle'],
      data,
      metaData: new Int32Array(frames * 2).fill(1),
      seed: 9001,
      events: [
        { type: 'collision', frame: 15, x: 22.5, y: 10, magnitude: 0.8 },
        { type: 'converge', frame: 45, x: 0, y: 0, magnitude: 0.3 },
      ],
    });
  };

  const traceA = build(false, 0);
  const traceB = build(true, 0); // -0 canonicalized to +0
  const traceDiffData = build(false, 0.001);

  const hashA = traceA.computeHash();
  assert.match(hashA, /^[0-9a-f]{16}$/);
  assert.equal(hashA, traceB.computeHash());
  assert.notEqual(hashA, traceDiffData.computeHash());

  // Chaos seek sequence: 0 -> 50 -> 12 -> 50
  const s50First = Array.from(traceA.sampleAtFrame(50).values);
  traceA.sampleAtFrame(0);
  traceA.sampleAtTime(50 / 60);
  traceA.sampleAtFrame(12);
  const s50Second = Array.from(traceA.sampleAtFrame(50).values);
  assert.deepEqual(s50First, s50Second);
  assert.equal(traceA.computeHash(), hashA);

  // Event difference changes hash
  const traceDiffEv = new SimTrace({
    fps: 60,
    durationInFrames: traceA.durationInFrames,
    entityCount: traceA.entityCount,
    channels: [...traceA.channels],
    data: traceA.data,
    metaData: traceA.metaData,
    seed: traceA.seed,
    events: [
      { type: 'collision', frame: 16, x: 22.5, y: 10, magnitude: 0.8 },
      { type: 'converge', frame: 45, x: 0, y: 0, magnitude: 0.3 },
    ],
  });
  assert.notEqual(traceDiffEv.computeHash(), hashA);
});

test('SimTrace.bindSfx() supports filtering, magnitude scaling, harmonic pitch, cooldown, and OfflineMixer SpatialPan', async () => {
  const trace = new SimTrace({
    fps: 60,
    durationInFrames: 180,
    entityCount: 1,
    channels: ['x'],
    events: [
      // Left-side collision at t=0.2s, soft
      { type: 'collision', frame: 12, x: -720, y: 0, magnitude: 0.2, pitchStep: 0 },
      // Same-type within 40ms cooldown (at 0.2167s) -> skipped under minIntervalSec=0.05
      { type: 'collision', frame: 13, x: -700, y: 0, magnitude: 0.9, pitchStep: 1 },
      // Filtered out by types=['collision', 'swap']
      { type: 'visit', frame: 20, x: 0, y: 0, magnitude: 0.5 },
      // Right-side collision at t=0.8s, loud
      { type: 'collision', frame: 48, x: 720, y: 0, magnitude: 0.95, pitchStep: 3 },
      // Swap at t=1.2s with octave wrap pitchStep=5 -> +12 semitones (2.0x pitch, zero duplicate with step 6)
      { type: 'swap', frame: 72, x: 0, y: 0, magnitude: 0.6, pitchStep: 5 },
    ],
  });

  const timeline = new Timeline({ fps: 60, duration: 2.0, seed: 77 });
  const camera = new Camera({ x: 0, y: 0, zoom: 1 });
  timeline.registerCamera(camera);

  const summary = trace.bindSfx(timeline, {
    types: ['collision', 'swap'],
    minIntervalSec: 0.05,
    minMagnitude: 0,
    maxMagnitude: 1,
    minVolume: 0.2,
    maxVolume: 0.9,
    volumeCurve: 'linear',
    pitchMode: 'pentatonic',
    basePitch: 1.0,
  });

  assert.equal(summary.boundCount, 3);
  assert.equal(summary.skippedCooldown, 1);
  assert.equal(summary.skippedFilter, 1);

  timeline.bake();
  const graph = timeline.toAudioEventGraph();
  assert.equal(graph.sfxEvents.length, 3);

  const [evLeft, evRight, evSwap] = graph.sfxEvents;
  assert.equal(evLeft.preset, DEFAULT_EVENT_PRESET_MAP.collision);
  assert.equal(evSwap.preset, DEFAULT_EVENT_PRESET_MAP.swap);

  // Volume scales with magnitude
  assert.ok(evRight.volume > evLeft.volume, `Expected loud right hit (${evRight.volume}) > soft left hit (${evLeft.volume})`);

  // Pentatonic pitch mapping: step 0 -> 1.0, step 3 -> 2^(7/12), step 5 (octave wrap) -> 2.0
  assert.ok(Math.abs(evLeft.pitch - 1.0) < 1e-6);
  assert.ok(Math.abs(evRight.pitch - Math.pow(2, 7 / 12)) < 1e-6);
  assert.ok(Math.abs(evSwap.pitch - 2.0) < 1e-6);

  // Spatial pan: left event negative pan, right event positive pan, center swap ~0
  assert.ok(evLeft.pan < -0.5, `Expected negative pan for x=-720, got ${evLeft.pan}`);
  assert.ok(evRight.pan > 0.5, `Expected positive pan for x=+720, got ${evRight.pan}`);
  assert.ok(Math.abs(evSwap.pan) < 1e-6);

  // Verify real stereo panning in OfflineMixer
  const mixer = new OfflineMixer({ sampleRate: 48000 });
  const mixed = await mixer.mix(timeline, { durationSec: 2.0, mastering: false });
  const leftStart = Math.round(0.2 * 48000);
  const leftEnd = Math.round(0.45 * 48000);
  const rightStart = Math.round(0.8 * 48000);
  const rightEnd = Math.round(1.05 * 48000);

  const leftHitL = rmsSlice(mixed.left, leftStart, leftEnd);
  const leftHitR = rmsSlice(mixed.right, leftStart, leftEnd);
  const rightHitL = rmsSlice(mixed.left, rightStart, rightEnd);
  const rightHitR = rmsSlice(mixed.right, rightStart, rightEnd);

  assert.ok(leftHitL > leftHitR * 2, `Expected left hit louder in L (${leftHitL}) than R (${leftHitR})`);
  assert.ok(rightHitR > rightHitL * 2, `Expected right hit louder in R (${rightHitR}) than L (${rightHitL})`);

  // Verify opts.node transform + direct opts.camera path
  const group = new Group({ x: 600, y: 0 });
  const simNode = new Node({ x: 100, y: 0 });
  group.add(simNode);
  const tl2 = new Timeline({ fps: 60, duration: 1.0 });
  const traceLocal = new SimTrace({
    fps: 60,
    durationInFrames: 60,
    entityCount: 1,
    channels: ['x'],
    events: [{ type: 'bounce', frame: 6, x: 50, y: 0, magnitude: 0.7 }],
  });
  const res2 = traceLocal.bindSfx(tl2, { node: simNode, camera });
  // World x = 600 + 100 + 50 = 750 -> pan = 750 / 960 = 0.78125
  assert.ok(Math.abs(res2.events[0].pan - 750 / 960) < 1e-5);
});

test('SimTrace regression: animated node/camera spatial pan, IEEE-754 exact frame snap, octave pitch monotonicity, hash coverage, and null angleChannels', async () => {
  // 1. Animated simNode + registered camera defers spatial pan to Timeline.bake() at eventTime
  const animNode = new Node({ x: -700, y: 0 });
  const animCam = new Camera({ x: 0, y: 0, zoom: 1 });
  const animTl = new Timeline({ fps: 60, duration: 2.0, seed: 11 });
  animTl.registerCamera(animCam);
  animTl.to(animNode, { x: 700 }, { at: 0, duration: 1.0, ease: 'linear' });

  const animTrace = new SimTrace({
    fps: 60,
    durationInFrames: 120,
    entityCount: 1,
    channels: ['x'],
    events: [
      { type: 'bounce', frame: 0, x: 0, y: 0, magnitude: 0.8 },
      { type: 'bounce', frame: 60, x: 0, y: 0, magnitude: 0.8 },
    ],
  });
  const animBound = animTrace.bindSfx(animTl, { node: animNode, camera: animCam });
  assert.equal(animBound.events[0].hasSpatialTarget, true);
  assert.equal(animBound.events[1].hasSpatialTarget, true);
  animTl.bake();
  const animGraph = animTl.toAudioEventGraph();
  assert.ok(animGraph.sfxEvents[0].pan < -0.5, `Expected left pan at t=0, got ${animGraph.sfxEvents[0].pan}`);
  assert.ok(animGraph.sfxEvents[1].pan > 0.5, `Expected right pan at t=1, got ${animGraph.sfxEvents[1].pan}`);

  // 2. IEEE-754 exact-frame snap at fps=30 (123/30 * 30 === 122.99999999999999 in IEEE-754) + view mode
  const frames30 = 130;
  const data30 = new Float32Array(frames30);
  for (let i = 0; i < frames30; i++) data30[i] = i * 10;
  const trace30 = new SimTrace({
    fps: 30,
    durationInFrames: frames30,
    entityCount: 1,
    channels: ['val'],
    data: data30,
  });
  const exact123 = trace30.sampleAtTime(123 / 30, { view: true });
  assert.equal(exact123.frame0, 123);
  assert.equal(exact123.frame1, 123);
  assert.equal(exact123.alpha, 0);
  assert.equal(exact123.get(0, 'val'), 1230);
  assert.equal(exact123.values.buffer, trace30.data.buffer);

  // 3. Pentatonic pitchSteps 0..6 are strictly increasing (no duplicate octave root at step 5 vs 6)
  const scaleTrace = new SimTrace({
    fps: 60,
    durationInFrames: 60,
    entityCount: 1,
    channels: ['x'],
    events: Array.from({ length: 7 }, (_, step) => ({
      type: 'swap',
      frame: step * 5,
      pitchStep: step,
      magnitude: 0.5,
    })),
  });
  const scaleTl = new Timeline({ fps: 60, duration: 1.0 });
  const scaleRes = scaleTrace.bindSfx(scaleTl, { pitchMode: 'pentatonic', minIntervalSec: 0 });
  for (let i = 1; i < scaleRes.events.length; i++) {
    assert.ok(
      scaleRes.events[i].pitch > scaleRes.events[i - 1].pitch,
      `Expected step ${i} pitch (${scaleRes.events[i].pitch}) > step ${i - 1} (${scaleRes.events[i - 1].pitch})`,
    );
  }
  assert.ok(Math.abs(scaleRes.events[5].pitch - 2.0) < 1e-6);

  // Normalized value=1.0 maps cleanly to 1 octave up (2.0x)
  const normTrace = new SimTrace({
    fps: 60,
    durationInFrames: 10,
    entityCount: 1,
    channels: ['x'],
    events: [{ type: 'swap', frame: 0, value: 1.0 }],
  });
  const normRes = normTrace.bindSfx(new Timeline({ fps: 60, duration: 1 }), { pitchMode: 'pentatonic' });
  assert.ok(Math.abs(normRes.events[0].pitch - 2.0) < 1e-6);

  // 4. computeHash() distinguishes event.duration, event.reverb, and numeric vs string entityId
  const mkEvTrace = (ev) => new SimTrace({
    fps: 60,
    durationInFrames: 5,
    entityCount: 1,
    channels: ['x'],
    events: [ev],
  });
  assert.notEqual(
    mkEvTrace({ type: 'collision', frame: 1, duration: 0.2 }).computeHash(),
    mkEvTrace({ type: 'collision', frame: 1, duration: 0.8 }).computeHash(),
  );
  assert.notEqual(
    mkEvTrace({ type: 'collision', frame: 1, reverb: 0.1 }).computeHash(),
    mkEvTrace({ type: 'collision', frame: 1, reverb: 0.9 }).computeHash(),
  );
  assert.notEqual(
    mkEvTrace({ type: 'collision', frame: 1, entityId: 0 }).computeHash(),
    mkEvTrace({ type: 'collision', frame: 1, entityId: '0' }).computeHash(),
  );

  // 5. angleChannels: null falls back to auto-detection; invalid duration & NaN volumeCurve fail loudly
  const autoAngleTrace = new SimTrace({
    fps: 60,
    durationInFrames: 2,
    entityCount: 1,
    channels: ['x', 'angle'],
    angleChannels: null,
  });
  assert.deepEqual(autoAngleTrace.angleChannels, ['angle']);
  assert.throws(() => mkEvTrace({ type: 'collision', frame: 1, duration: -0.5 }), RangeError);
  assert.throws(() => scaleTrace.bindSfx(new Timeline(), { volumeCurve: () => Number.NaN }), RangeError);
});

test('SimTrace.bindSfx() cooldown scopes, pitch modes, volume curves, getEventsInRange, and validate()', () => {
  const data = new Float32Array([1, 2, 3, 4]);
  const trace = new SimTrace({
    fps: 60,
    durationInFrames: 2,
    entityCount: 2,
    channels: ['x'],
    data,
    events: [
      { type: 'collision', frame: 0, entityA: 0, entityB: 1, magnitude: 0.25, value: 0 },
      { type: 'bounce', frame: 1, entityA: 0, entityB: 1, magnitude: 0.5, value: 0.5 },
      { type: 'bounce', frame: 2, entityA: 1, entityB: 2, magnitude: 1.0, value: 1.0 },
    ],
  });

  // getEventsInRange
  assert.equal(trace.getEventsInRange(0, 1 / 60).length, 2);
  assert.equal(trace.getEventsInRange(0, 1, ['bounce']).length, 2);
  assert.throws(() => trace.getEventsInRange(1, 0), RangeError);

  // cooldownScope: 'global' suppresses bounce at frame 1 (1/60s after collision at frame 0)
  const tlGlobal = new Timeline({ fps: 60, duration: 1 });
  const gRes = trace.bindSfx(tlGlobal, {
    minIntervalSec: 0.03,
    cooldownScope: 'global',
    pitchMode: 'major',
    volumeCurve: 'sqrt',
  });
  assert.equal(gRes.boundCount, 2);
  assert.equal(gRes.skippedCooldown, 1);

  // cooldownScope: 'entity' keeps frame 1 (type bounce, pair 0-1) AND frame 2 (pair 1-2)
  const tlEnt = new Timeline({ fps: 60, duration: 1 });
  const eRes = trace.bindSfx(tlEnt, {
    minIntervalSec: 0.05,
    cooldownScope: 'entity',
    pitchMode: 'magnitude',
    minPitch: 0.5,
    maxPitch: 2.0,
    volumeCurve: 'expo.out',
    autoPan: false,
  });
  assert.equal(eRes.boundCount, 3);
  assert.equal(eRes.events[0].pan, 0);
  assert.ok(eRes.events[2].pitch > eRes.events[0].pitch);

  // validate() catches NaN cleanly
  const badBuf = new Float32Array([1, Number.NaN, 3, 4]);
  const badTrace = new SimTrace({
    fps: 60,
    durationInFrames: 2,
    entityCount: 2,
    channels: ['x'],
    data: badBuf,
  });
  assert.equal(trace.validate().valid, true);
  const vRes = badTrace.validate();
  assert.equal(vRes.valid, false);
  assert.equal(vRes.nonFiniteCount, 1);
  assert.deepEqual(vRes.firstNonFinite, {
    frame: 0,
    entity: 1,
    channel: 'x',
    value: Number.NaN,
  });
});

test('Simulation Node _trace + non-enumerable get trace() skips captureInitialState deepClone', () => {
  class MockSimNode extends Node {
    constructor(opts = {}) {
      super({ isTimeDependent: true, ...opts });
      this._trace = opts.trace;
    }
    get trace() {
      return this._trace;
    }
  }

  const bigTrace = new SimTrace({
    fps: 60,
    durationInFrames: 120,
    entityCount: 10,
    channels: ['x', 'y'],
  });
  const simNode = new MockSimNode({ x: 10, y: 20, trace: bigTrace });

  assert.equal(simNode.isTimeDependent, true);
  assert.strictEqual(simNode.trace, bigTrace);
  assert.equal(Object.keys(simNode).includes('trace'), false);
  assert.equal(Object.keys(simNode).includes('_trace'), true);

  simNode.captureInitialState();
  assert.equal(Object.hasOwn(simNode._initialState, '_trace'), false);
  assert.equal(Object.hasOwn(simNode._initialState, 'trace'), false);
  assert.equal(simNode._initialState.x, 10);
  assert.equal(simNode._initialState.isTimeDependent, true);

  simNode.x = 999;
  simNode.resetToInitialState();
  assert.equal(simNode.x, 10);
  assert.strictEqual(simNode.trace, bigTrace);
});

test('SimTrace strict validation throws TypeError/RangeError on malformed inputs', () => {
  assert.throws(() => new SimTrace(null), TypeError);
  assert.throws(() => new SimTrace({ fps: 0, durationInFrames: 10, stride: 1 }), RangeError);
  assert.throws(() => new SimTrace({ fps: 60, durationInFrames: 0, stride: 1 }), RangeError);
  assert.throws(() => new SimTrace({ fps: 60, durationInFrames: 5, frameCount: 6, stride: 1 }), RangeError);
  assert.throws(() => new SimTrace({ fps: 60, durationInFrames: 5 }), RangeError);
  assert.throws(() => new SimTrace({ fps: 60, durationInFrames: 5, channels: ['x', 'x'] }), RangeError);
  assert.throws(() => new SimTrace({ fps: 60, durationInFrames: 5, channels: ['x'], stride: 2 }), RangeError);
  assert.throws(() => new SimTrace({
    fps: 60,
    durationInFrames: 5,
    channels: ['x'],
    data: [1, 2, 3, 4, 5],
  }), TypeError);
  assert.throws(() => new SimTrace({
    fps: 60,
    durationInFrames: 5,
    channels: ['x'],
    data: new Float32Array(4),
  }), RangeError);
  assert.throws(() => new SimTrace({
    fps: 60,
    durationInFrames: 5,
    channels: ['x'],
    metaData: new Int32Array(3),
  }), RangeError);
  assert.throws(() => new SimTrace({
    fps: 60,
    durationInFrames: 5,
    channels: ['x'],
    events: [{ type: 'collision' }],
  }), RangeError);

  const trace = new SimTrace({
    fps: 60,
    durationInFrames: 5,
    entityCount: 1,
    channels: ['x'],
    events: [{ type: 'collision', frame: 1, magnitude: 0.5 }],
  });

  assert.throws(() => trace.sampleAtFrame(Number.NaN), RangeError);
  assert.throws(() => trace.sampleAtTime(Number.POSITIVE_INFINITY), RangeError);
  assert.throws(() => trace.readChannel(0, 1, 'x'), RangeError);
  assert.throws(() => trace.readChannel(0, 0, 'missing'), RangeError);

  const tl = new Timeline({ fps: 60, duration: 1 });
  assert.throws(() => trace.bindSfx({}), TypeError);
  assert.throws(() => trace.bindSfx(tl, { pitchMode: 'dorian_typo' }), RangeError);
  assert.throws(() => trace.bindSfx(tl, { cooldownScope: 'invalid' }), RangeError);
  assert.throws(() => trace.bindSfx(tl, { minIntervalSec: -0.1 }), RangeError);
  assert.throws(() => trace.bindSfx(tl, { minVolume: 0.8, maxVolume: 0.2 }), RangeError);
  assert.throws(() => trace.bindSfx(tl, { presetMap: { collision: 'nonexistentPreset' } }), RangeError);
  assert.throws(() => trace.bindSfx(tl, { volumeCurve: 'unknownEase' }), /Unknown easing/i);

  assert.ok(SIM_EVENT_TYPES.includes('collision'));
  assert.ok(Array.isArray(SIM_PITCH_SCALES.pentatonic));
});

test('Law 1/4/6 static browser-safety checks on src/sim/sim-trace.js and ADR-016', async () => {
  const simTraceSrc = await fs.readFile(path.join(REPO_ROOT, 'src/sim/sim-trace.js'), 'utf8');
  const adrSrc = await fs.readFile(path.join(REPO_ROOT, 'docs/adr/016-prebaked-simulation-engine.md'), 'utf8');

  // Match test/index.barrel.test.js raw-source check on sim-trace.js
  assert.equal(/\bMath\.random\s*\(/.test(simTraceSrc), false, 'src/sim/sim-trace.js must not use Math.random()');
  assert.equal(/\bDate\.now\s*\(/.test(simTraceSrc), false, 'src/sim/sim-trace.js must not use Date.now()');
  assert.equal(/\bGeorgia\b/.test(simTraceSrc), false, 'src/sim/sim-trace.js must not reference Georgia');
  assert.equal(/\bGeorgia\b/.test(adrSrc), false, 'ADR-016 must not reference Georgia');

  // Zero static node:* or node-only render/studio imports in sim-trace.js
  const stripped = simTraceSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  assert.equal(/^\s*(?:import|export)\s+[^'"]*['"]node:/m.test(stripped), false);
  assert.equal(/^\s*(?:import|export)\s+[^'"]*['"][^'"]*\/(?:render|studio)\//m.test(stripped), false);
});

test('SimTrace.bindSfx defers spatial pan resolution even when bound before timeline.to() and stage.add()', async () => {
  const trace = new SimTrace({
    fps: 60,
    durationInFrames: 60,
    entityCount: 1,
    channels: ['x'],
    data: new Float32Array(60),
    events: [
      { frame: 30, type: 'collision', magnitude: 0.9, label: 'late-pan' },
    ],
  });

  // Bind BEFORE timeline.to(node, ...) and BEFORE stage.add(node)
  const node = new Node({ id: 'deferred_pan_node', x: 0, y: 0 });
  const tl = new Timeline({ fps: 60, duration: 1 });
  const res = trace.bindSfx(tl, { node, minIntervalSec: 0 });
  assert.equal(res.boundCount, 1);

  const stage = new Stage({ grainOpacity: 0, camera: new Camera({ x: 0, y: 0 }) });
  stage.add(node);
  tl.registerRoot(stage.root);
  tl.to(node, { x: 800 }, { at: 0, duration: 1, ease: 'linear' });
  tl.bake();

  const graph = tl.toAudioEventGraph();
  const sfxCues = graph.sfxEvents;
  assert.equal(sfxCues.length, 1);
  assert.ok(sfxCues[0].pan > 0.3, `Expected deferred right pan > 0.3 at frame 30 (node.x=400), got ${sfxCues[0].pan}`);

  const mixer = new OfflineMixer({ sampleRate: 44100, channels: 2 });
  const pcm = await mixer.mix(tl, { durationSec: 1.0, mastering: false });
  const s30 = Math.floor(0.5 * 44100);
  const rmsL = rmsSlice(pcm.left, s30, s30 + 2205);
  const rmsR = rmsSlice(pcm.right, s30, s30 + 2205);
  assert.ok(rmsR > rmsL * 1.15, `Expected R > L from deferred spatial pan, got L=${rmsL}, R=${rmsR}`);
});

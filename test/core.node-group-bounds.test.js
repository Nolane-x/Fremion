import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Node, Group } from '../src/core/node.js';
import { Stage } from '../src/core/stage.js';
import { Timeline, validateVoiceoverSchedule } from '../src/core/timeline.js';
import { ImpactFrameFX } from '../src/primitives/cinema-optics.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

class BoxNode extends Node {
  constructor(opts = {}) {
    super({ idPrefix: 'box', ...opts });
    this.width = opts.width ?? 100;
    this.height = opts.height ?? 50;
  }

  getLocalBounds() {
    return {
      x: -this.width * 0.5,
      y: -this.height * 0.5,
      width: this.width,
      height: this.height,
    };
  }
}

class LineNode extends Node {
  constructor(opts = {}) {
    super({ idPrefix: 'line', ...opts });
    this.length = opts.length ?? 100;
  }

  getLocalBounds() {
    return { x: 0, y: 0, width: this.length, height: 0 };
  }
}

function createStageRecordingCtx() {
  const ops = [];
  const stack = [];
  const ctx = {
    fillStyle: '#000',
    strokeStyle: '#000',
    lineWidth: 1,
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    shadowColor: 'rgba(0,0,0,0)',
    shadowBlur: 0,
    save() {
      stack.push({
        fillStyle: this.fillStyle,
        strokeStyle: this.strokeStyle,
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
    fillRect(x, y, w, h) {
      ops.push(['fillRect', x, y, w, h, this.fillStyle, this.globalAlpha]);
    },
    strokeRect(x, y, w, h) { ops.push(['strokeRect', x, y, w, h]); },
    beginPath() { ops.push(['beginPath']); },
    rect(x, y, w, h) { ops.push(['rect', x, y, w, h]); },
    clip() { ops.push(['clip']); },
    moveTo(x, y) { ops.push(['moveTo', x, y]); },
    lineTo(x, y) { ops.push(['lineTo', x, y]); },
    closePath() {},
    fill() { ops.push(['fill', this.fillStyle]); },
    stroke() { ops.push(['stroke']); },
    translate(x, y) { ops.push(['translate', x, y]); },
    rotate(r) { ops.push(['rotate', r]); },
    scale(x, y) { ops.push(['scale', x, y]); },
    transform(a, b, c, d, e, f) { ops.push(['transform', a, b, c, d, e, f]); },
    createRadialGradient() { return { addColorStop() {} }; },
    createPattern(canvas) { return { isPattern: true, canvas }; },
    drawImage(img, x, y) { ops.push(['drawImage', img, x, y]); },
  };
  return { ctx, ops };
}

test('Node supports isTimeDependent, overlay, and getAnalyticalBounds() with snapshot preservation', () => {
  const n = new BoxNode({ isTimeDependent: true, overlay: true });
  assert.equal(n.isTimeDependent, true);
  assert.equal(n.overlay, true);
  assert.deepEqual(n.getAnalyticalBounds(), n.getLocalBounds());

  n.captureInitialState();
  n.isTimeDependent = false;
  n.overlay = false;
  n.resetToInitialState();
  assert.equal(n.isTimeDependent, true);
  assert.equal(n.overlay, true);

  const def = new Node();
  assert.equal(def.isTimeDependent, false);
  assert.equal(def.overlay, false);
  assert.deepEqual(def.getAnalyticalBounds(), { x: 0, y: 0, width: 0, height: 0 });
});

test('Group.getLocalBounds() computes axis-aligned union of visible transformed children and handles empty/invisible/nested cases', () => {
  const empty = new Group();
  assert.deepEqual(empty.getLocalBounds(), { x: 0, y: 0, width: 0, height: 0 });

  const allHidden = new Group();
  allHidden.add(new BoxNode({ visible: false, width: 100, height: 50 }));
  allHidden.add(new Node()); // zero-extent
  assert.deepEqual(allHidden.getLocalBounds(), { x: 0, y: 0, width: 0, height: 0 });

  // Multiple children with translation, scale, and 90-degree rotation
  const g = new Group();
  const c1 = new BoxNode({ x: -100, y: 0, width: 40, height: 20 }); // [-120, -10] .. [-80, 10]
  const c2 = new BoxNode({ x: 100, y: 50, width: 60, height: 20, rotation: Math.PI / 2, scaleX: 2, scaleY: 1 });
  // Rotated 90 deg: local width 60*2=120 becomes height 120; local height 20 becomes width 20 -> [90, -10] .. [110, 110]
  const cHidden = new BoxNode({ x: 1000, y: 1000, width: 500, height: 500, visible: false });
  g.add(c1, c2, cHidden);

  const gb = g.getLocalBounds();
  assert.ok(Math.abs(gb.x - (-120)) < 1e-9);
  assert.ok(Math.abs(gb.y - (-10)) < 1e-9);
  assert.ok(Math.abs(gb.width - 230) < 1e-9);
  assert.ok(Math.abs(gb.height - 120) < 1e-9);

  // 1D line child (width > 0, height === 0)
  const lineGroup = new Group();
  lineGroup.add(new LineNode({ x: 10, y: 20, length: 80 }));
  assert.deepEqual(lineGroup.getLocalBounds(), { x: 10, y: 20, width: 80, height: 0 });

  // Nested Group
  const outer = new Group();
  const inner = new Group({ x: 50, y: -30 });
  inner.add(new BoxNode({ x: 0, y: 0, width: 20, height: 20 }));
  outer.add(inner);
  assert.deepEqual(outer.getLocalBounds(), { x: 40, y: -40, width: 20, height: 20 });
});

test('Node inherits nearest ancestor fpsStep/fpsPhase via getEffectiveFpsStep() in render() and Timeline', () => {
  const drawTimes = [];
  class TimeProbe extends Node {
    draw(_ctx, tEff) {
      drawTimes.push({ id: this.id, tEff });
    }
  }

  const rootGroup = new Group({ fpsStep: 12, fpsPhase: 2 });
  const midGroup = new Group(); // fpsStep = null -> inherits 12, phase 2
  const inheritedChild = new TimeProbe({ id: 'inherited' });
  const overrideChild = new TimeProbe({ id: 'override', fpsStep: 30, fpsPhase: 0 });
  midGroup.add(inheritedChild, overrideChild);
  rootGroup.add(midGroup);

  assert.equal(inheritedChild.getEffectiveFpsStep(), 12);
  assert.equal(inheritedChild.getEffectiveFpsPhase(), 2);
  assert.equal(overrideChild.getEffectiveFpsStep(), 30);
  assert.equal(overrideChild.getEffectiveFpsPhase(), 0);

  const standalone = new TimeProbe({ id: 'plain' });
  assert.equal(standalone.getEffectiveFpsStep(), null);
  assert.equal(standalone.getEffectiveFpsPhase(), 0);

  const { ctx } = createStageRecordingCtx();
  // Frame 4 at 60fps: with fpsStep=12, fpsPhase=2 -> shifted=2, bucket=floor(2*12/60)=0 -> quantized frame = 2 -> tEff = 2/60
  // With fpsStep=30, fpsPhase=0 -> frame 4 -> bucket=floor(4*30/60)=2 -> quantized frame = 4 -> tEff = 4/60
  rootGroup.render(ctx, 4 / 60, { fps: 60 });
  const inh = drawTimes.find((d) => d.id === 'inherited');
  const ovr = drawTimes.find((d) => d.id === 'override');
  assert.ok(Math.abs(inh.tEff - 2 / 60) < 1e-12);
  assert.ok(Math.abs(ovr.tEff - 4 / 60) < 1e-12);

  // Timeline honors ancestor fpsStep on child tweens
  const tl = new Timeline({ fps: 60 });
  inheritedChild.x = 0;
  tl.to(inheritedChild, { x: 600 }, { at: 0, duration: 1, ease: 'linear' });
  tl.evaluateFrame(4);
  assert.ok(Math.abs(inheritedChild.x - (2 / 60) * 600) < 1e-9);
});

test('Stage animated 24fps film grain is quantized, 8-tile seeded, seek-invariant, and supports grainFps: 0', () => {
  assert.throws(() => new Stage({ grainFps: -1 }), RangeError);
  assert.throws(() => new Stage({ grainFps: NaN }), RangeError);
  assert.throws(() => new Stage({ grainPhase: Infinity }), RangeError);

  const prevOffscreen = globalThis.OffscreenCanvas;
  globalThis.OffscreenCanvas = class MockOffscreenCanvas {
    constructor(w, h) {
      this.width = w;
      this.height = h;
      this.data = new Uint8ClampedArray(w * h * 4);
    }
    getContext() {
      return {
        createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }),
        putImageData: (img) => { this.data.set(img.data); },
      };
    }
  };

  try {
    const stage = new Stage({ seed: 777, grainOpacity: 0.03, grainSize: 32 });
    assert.equal(stage.grainFps, 24);
    assert.equal(stage.grainPhase, 0);
    stage._ensureGrainTiles();
    assert.equal(stage._grainTiles.length, 8);
    assert.deepEqual(stage._grainPixels, stage._grainTiles[0].pixels);

    const captureGrainOp = (s, frame) => {
      const { ctx, ops } = createStageRecordingCtx();
      s.renderFrame(ctx, frame / s.fps, { frame });
      const fill = ops.find((op) => op[0] === 'fillRect' && op[5]?.isPattern === true);
      return {
        canvas: fill[5].canvas,
        x: fill[1],
        y: fill[2],
      };
    };

    // Frames 0, 1, 2 share 24fps bucket 0; frame 3 enters next 24fps bucket
    const g0 = captureGrainOp(stage, 0);
    const g1 = captureGrainOp(stage, 1);
    const g2 = captureGrainOp(stage, 2);
    const g3 = captureGrainOp(stage, 3);
    assert.equal(g0.canvas, g1.canvas);
    assert.equal(g0.canvas, g2.canvas);
    assert.equal(g0.x, g1.x);
    assert.equal(g0.y, g1.y);
    assert.notEqual(g0.canvas, g3.canvas);

    // Seek invariance: 0 -> 500 -> 120 -> 500
    const g500a = captureGrainOp(stage, 500);
    captureGrainOp(stage, 120);
    const g500b = captureGrainOp(stage, 500);
    assert.equal(g500a.canvas, g500b.canvas);
    assert.equal(g500a.x, g500b.x);
    assert.equal(g500a.y, g500b.y);

    // Static grainFps: 0 always uses slot 0 with (0, 0)
    const staticStage = new Stage({ seed: 777, grainOpacity: 0.03, grainSize: 32, grainFps: 0 });
    const sg0 = captureGrainOp(staticStage, 0);
    const sg37 = captureGrainOp(staticStage, 37);
    assert.equal(sg0.canvas, staticStage._grainTiles[0].canvas);
    assert.equal(sg37.canvas, staticStage._grainTiles[0].canvas);
    assert.equal(sg37.x, 0);
    assert.equal(sg37.y, 0);

    // Sub-divisor grainFps (e.g. 15fps or 7.5fps at 60fps) must still cycle across all 8 tiles
    const divStage = new Stage({ seed: 777, grainOpacity: 0.03, grainSize: 32, grainFps: 7.5 });
    const usedCanvases = new Set();
    for (let k = 0; k < 8; k++) {
      usedCanvases.add(captureGrainOp(divStage, k * 8).canvas);
    }
    assert.equal(usedCanvases.size, 8, 'Expected all 8 grain tiles to be exercised across 8 consecutive buckets at 7.5fps');
  } finally {
    if (prevOffscreen === undefined) delete globalThis.OffscreenCanvas;
    else globalThis.OffscreenCanvas = prevOffscreen;
  }
});

test('Stage renders overlay === true post-world/pre-grain and coordinates #fm-math-layer invert with ImpactFrameFX', () => {
  const fakeLayer = {
    style: {},
    appendChild(el) { el.parentNode = fakeLayer; },
  };
  const stage = new Stage({ mathLayer: fakeLayer, grainOpacity: 0 });

  const order = [];
  class TagNode extends Node {
    draw() { order.push(this.id); }
  }

  const worldA = new TagNode({ id: 'world_a', zIndex: 1 });
  const hudA = new TagNode({ id: 'hud_a', zIndex: 1 });
  const overlayWorld = new TagNode({ id: 'overlay_world', overlay: true, parallax: 0, zIndex: 1 });
  const overlayHud = new TagNode({ id: 'overlay_hud', overlay: true, zIndex: 2 });
  const impact = new ImpactFrameFX({ id: 'impact', startFrame: 10, durationFrames: 2, overlay: true, rayCount: 4 });

  stage.add(worldA, overlayWorld, impact);
  stage.addHud(hudA, overlayHud);

  // Manual setMathInvert test
  stage.setMathInvert(true);
  assert.equal(fakeLayer.style.filter, 'invert(1)');
  stage.setMathInvert(false);
  assert.equal(fakeLayer.style.filter, '');

  // Frame 9: outside ImpactFrameFX -> filter cleared, 4-pass hierarchy: world -> world overlay -> hud -> hud overlay
  const r9 = createStageRecordingCtx();
  stage.renderFrame(r9.ctx, 9 / 60, { frame: 9 });
  assert.deepEqual(order, ['world_a', 'overlay_world', 'hud_a', 'overlay_hud']);
  assert.equal(fakeLayer.style.filter, '');

  // Frame 10 (localIdx === 0): bright invert flash -> #fm-math-layer gets invert(1)
  order.length = 0;
  const r10 = createStageRecordingCtx();
  stage.renderFrame(r10.ctx, 10 / 60, { frame: 10 });
  assert.equal(fakeLayer.style.filter, 'invert(1)');

  // Frame 11 (localIdx === 1): dark flash -> #fm-math-layer clears filter back to ''
  const r11 = createStageRecordingCtx();
  stage.renderFrame(r11.ctx, 11 / 60, { frame: 11 });
  assert.equal(fakeLayer.style.filter, '');

  // Respects invertWorld: false
  impact.invertWorld = false;
  stage.renderFrame(r10.ctx, 10 / 60, { frame: 10 });
  assert.equal(fakeLayer.style.filter, '');

  // Explicit options.frame overrides stale/zero t parameter
  impact.invertWorld = true;
  stage.renderFrame(r10.ctx, 0, { frame: 10 });
  assert.equal(fakeLayer.style.filter, 'invert(1)');
});

test('Timeline.bake() propagates preceding action() baselines to downstream tweens and preserves pristine initial state', () => {
  const tl = new Timeline({ fps: 60 });
  const box = new BoxNode({ id: 'box', x: 0, y: 0 });
  const buddy = new BoxNode({ id: 'buddy', x: 10 });

  // Action 1 at [0, 1] sets box.x = 150, box.y = 40
  tl.action(0, 1, (p) => {
    box.x = 150 * p;
    box.y = 40 * p;
  }, { target: box, persist: true });

  // Tween at [1, 2] without explicit `from` must start from action's end state (x=150, y=40), NOT (0, 0)!
  tl.to(box, { x: 300, y: 100 }, { at: 1, duration: 1, ease: 'linear' });

  // Tween with explicit `from` overrides virtualState
  tl.to(box, { y: 200 }, { at: 2, duration: 1, from: { y: 120 }, ease: 'linear' });

  // Multi-target action via meta.targets
  tl.action(0, 0.5, (p) => {
    buddy.x = 10 + 90 * p;
  }, { meta: { targets: [buddy] }, persist: true });
  tl.to(buddy, { x: 200 }, { at: 0.5, duration: 1, ease: 'linear' });

  // Non-persisting action must NOT leak into downstream tween baselines
  const nonPersist = new BoxNode({ id: 'np', x: 5 });
  tl.action(0, 0.5, (p) => {
    nonPersist.x = 5 + 100 * p;
  }, { target: nonPersist, persist: false });
  tl.to(nonPersist, { x: 50 }, { at: 0.5, duration: 1, ease: 'linear' });

  // Action ending AFTER tween starts does NOT overwrite tween baseline prematurely
  const overlapNode = new BoxNode({ id: 'ov', x: 0 });
  tl.action(0, 2, (p) => {
    overlapNode.x = 500 * p;
  }, { target: overlapNode, persist: true });
  tl.to(overlapNode, { x: 100 }, { at: 0.5, duration: 0.5, ease: 'linear' });

  tl.bake();
  // Pristine initial state right after bake()
  assert.equal(box.x, 0);
  assert.equal(box.y, 0);
  assert.equal(buddy.x, 10);
  assert.equal(nonPersist.x, 5);

  // Midpoint of [1, 2] -> t = 1.5 (frame 90): box.x = 225, box.y = 70
  tl.evaluateFrame(90);
  assert.ok(Math.abs(box.x - 225) < 1e-9, `Expected box.x=225, got ${box.x}`);
  assert.ok(Math.abs(box.y - 70) < 1e-9, `Expected box.y=70, got ${box.y}`);

  // Midpoint of [2, 3] -> t = 2.5 (frame 150): explicit from=120 -> 160
  tl.evaluateFrame(150);
  assert.ok(Math.abs(box.y - 160) < 1e-9);

  // Buddy midpoint at t = 1.0 (frame 60): 100 -> 200 => 150
  tl.evaluateFrame(60);
  assert.ok(Math.abs(buddy.x - 150) < 1e-9);

  // Non-persisting target started from initial 5 -> 50 => midpoint at t=1.0 is 27.5
  assert.ok(Math.abs(nonPersist.x - 27.5) < 1e-9);

  // Overlap node tween at [0.5, 1.0] started from initial 0 (not 500)
  tl.evaluateFrame(45); // t = 0.75 -> 50% of [0, 100] = 50
  assert.ok(Math.abs(overlapNode.x - 50) < 1e-9);

  // Seek invariance: 0 -> 500 -> 90 -> 500
  tl.evaluateFrame(0);
  tl.evaluateFrame(500);
  const f500 = { x: box.x, y: box.y };
  tl.evaluateFrame(90);
  assert.ok(Math.abs(box.x - 225) < 1e-9);
  tl.evaluateFrame(500);
  assert.deepEqual({ x: box.x, y: box.y }, f500);
});

test('validateVoiceoverSchedule and Timeline overlap guards detect track collisions and beat overflows', () => {
  const tl = new Timeline({ fps: 60 });
  const nfdBeatId = 'nhi\u0323p_1'.normalize('NFD');
  tl.loadBeats([
    { id: nfdBeatId, start: 0, end: 2.0, narration: 'Nhịp 1' },
    { id: 'b2', start: 2.0, end: 4.5, narration: 'Nhịp 2' },
  ]);
  tl.addVoice({ time: 0, beatId: nfdBeatId, durationSec: 1.95 });
  tl.addVoice({ time: 2.0, beatId: 'b2', durationSec: 2.4 });

  const ok = tl.checkVoiceoverOverlaps();
  assert.equal(ok.valid, true);
  assert.equal(ok.overlaps.length, 0);
  assert.equal(tl.validateVoiceoverSchedule({ strict: true }).valid, true);

  // Within tolerance (0.04s <= 0.05s) passes
  const tlTol = new Timeline({ fps: 60 });
  tlTol.loadBeats([{ id: 'b1', start: 0, end: 2.0 }]);
  tlTol.addVoice({ time: 0, beatId: 'b1', durationSec: 2.04 });
  assert.equal(tlTol.validateVoiceoverSchedule({ strict: true }).valid, true);

  // Collision + beat overflow
  const tlBad = new Timeline({ fps: 60 });
  tlBad.loadBeats([
    { id: 'intro_beat', start: 0, end: 2.4, narration: 'Quá dài' },
    { id: 'hook_beat', start: 2.4, end: 5.0, narration: 'Tiếp theo' },
  ]);
  tlBad.addVoice({ time: 0, beatId: 'intro_beat', durationSec: 5.6 });
  tlBad.addVoice({ time: 2.4, beatId: 'hook_beat', durationSec: 1.8 });

  const report = tlBad.checkVoiceoverOverlaps();
  assert.equal(report.valid, false);
  assert.equal(report.overlaps.length, 2);
  assert.equal(report.overlaps[0].type, 'beat-overflow');
  assert.equal(report.overlaps[0].beatId, 'intro_beat');
  assert.ok(Math.abs(report.overlaps[0].overflowSec - 3.2) < 1e-6);
  assert.equal(report.overlaps[1].type, 'track-overlap');
  assert.equal(report.overlaps[1].beatId, 'intro_beat');
  assert.equal(report.overlaps[1].nextBeatId, 'hook_beat');
  assert.ok(Math.abs(report.overlaps[1].overflowSec - 3.2) < 1e-6);

  assert.throws(
    () => tlBad.validateVoiceoverSchedule({ strict: true }),
    (err) => err instanceof RangeError && err.message.includes('intro_beat') && err.message.includes('3.200')
  );

  // Standalone helper with invalid toleranceSec
  assert.throws(() => validateVoiceoverSchedule([], [], { toleranceSec: -0.1 }), RangeError);
  assert.throws(() => validateVoiceoverSchedule('not-an-array'), TypeError);
});

test('Constitutional Laws 1, 4, 6 static hygiene on node.js, stage.js, and timeline.js', () => {
  for (const relPath of ['src/core/node.js', 'src/core/stage.js', 'src/core/timeline.js']) {
    const src = fs.readFileSync(path.join(ROOT, relPath), 'utf8');
    assert.equal(/\bMath\.random\s*\(/.test(src), false, `${relPath} must not call Math.random()`);
    assert.equal(/\bDate\.now\s*\(/.test(src), false, `${relPath} must not call Date.now()`);
    assert.equal(/\bGeorgia\b/.test(src), false, `${relPath} must not reference Georgia`);
    assert.equal(/['"]node:/.test(src), false, `${relPath} must remain browser-safe (zero static node:* imports)`);
  }
});

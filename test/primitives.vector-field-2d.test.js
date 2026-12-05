import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  VectorField2D,
  integrateStreamlineRK4,
  sampleScalarOperator,
} from '../src/primitives/vector-field-2d.js';
import { Node, Group } from '../src/core/node.js';
import { Stage } from '../src/core/stage.js';
import { Camera } from '../src/core/camera.js';
import { Timeline } from '../src/core/timeline.js';
import { PALETTE, LAYOUT } from '../src/core/palette.js';
import { auditSceneGeometry } from '../src/qa/visual-auditor.js';

const ROOT = path.resolve(import.meta.dirname, '..');

function createRecordingCtx(opts = {}) {
  const ops = [];
  const fillStyles = [];
  const strokeStyles = [];
  const ctx = {
    font: '',
    fillStyle: '#000',
    strokeStyle: '#000',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    lineDashOffset: 0,
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    shadowColor: 'rgba(0,0,0,0)',
    shadowBlur: 0,
    save() { ops.push(['save']); },
    restore() { ops.push(['restore']); },
    beginPath() { ops.push(['beginPath']); },
    moveTo(x, y) { ops.push(['moveTo', Number(x.toFixed(6)), Number(y.toFixed(6))]); },
    lineTo(x, y) { ops.push(['lineTo', Number(x.toFixed(6)), Number(y.toFixed(6))]); },
    bezierCurveTo(c1x, c1y, c2x, c2y, x, y) {
      ops.push([
        'bezierCurveTo',
        Number(c1x.toFixed(6)),
        Number(c1y.toFixed(6)),
        Number(c2x.toFixed(6)),
        Number(c2y.toFixed(6)),
        Number(x.toFixed(6)),
        Number(y.toFixed(6)),
      ]);
    },
    closePath() { ops.push(['closePath']); },
    fill(rule) { ops.push(['fill', rule, this.fillStyle]); },
    stroke() {
      strokeStyles.push(this.strokeStyle);
      ops.push(['stroke', this.strokeStyle, this.lineWidth, this.lineDashOffset]);
    },
    setLineDash(dash) { ops.push(['setLineDash', [...dash]]); },
    rect(x, y, w, h) { ops.push(['rect', x, y, w, h]); },
    clip() { ops.push(['clip']); },
    translate(x, y) { ops.push(['translate', x, y]); },
    rotate(r) { ops.push(['rotate', r]); },
    scale(x, y) { ops.push(['scale', x, y]); },
    transform(a, b, c, d, e, f) {
      ops.push([
        'transform',
        Number(a.toFixed(6)),
        Number(b.toFixed(6)),
        Number(c.toFixed(6)),
        Number(d.toFixed(6)),
        Number(e.toFixed(6)),
        Number(f.toFixed(6)),
      ]);
    },
    fillRect(x, y, w, h) {
      fillStyles.push(this.fillStyle);
      ops.push(['fillRect', Number(x.toFixed(4)), Number(y.toFixed(4)), Number(w.toFixed(4)), Number(h.toFixed(4)), this.fillStyle]);
    },
    createRadialGradient() { return { addColorStop() {} }; },
    createPattern() { return null; },
  };
  if (opts.withDrawImage) {
    ctx.drawImage = (img, x, y, w, h) => {
      ops.push(['drawImage', img.width, img.height, x, y, w, h]);
    };
  }
  return { ctx, ops, fillStyles, strokeStyles };
}

test('VectorField2D (G1): Node inheritance, c2p/p2c mapping, sampleVector, snapshot/reset, and exact bounds', () => {
  const vf = new VectorField2D({
    fn: (x, y) => ({ vx: -y, vy: x }),
    width: 800,
    height: 400,
    xRange: [-4, 4],
    yRange: [-2, 2],
  });

  assert.ok(vf instanceof Node);
  assert.equal(vf._idPrefix, 'vector_field');

  const stage = new Stage({ grainOpacity: 0 });
  stage.add(vf);
  assert.equal(vf.id, 'vector_field_1');

  // Exact center and corner mapping (no -0)
  const center = vf.c2p(0, 0);
  assert.equal(center.x, 0);
  assert.equal(center.y, 0);
  assert.ok(!Object.is(center.x, -0));
  assert.ok(!Object.is(center.y, -0));

  assert.deepEqual(vf.c2p(-4, 2), { x: -400, y: -200 });
  assert.deepEqual(vf.c2p(4, -2), { x: 400, y: 200 });

  for (const [x, y] of [[-3.7, 1.4], [0, 0], [2.25, -1.8]]) {
    const p = vf.c2p(x, y);
    const back = vf.p2c(p.x, p.y);
    assert.ok(Math.abs(back.x - x) < 1e-12);
    assert.ok(Math.abs(back.y - y) < 1e-12);
  }

  // sampleVector supports both {vx, vy} and [vx, vy] + guards
  const sValid = vf.sampleVector(3, 4);
  assert.equal(sValid.valid, true);
  assert.equal(sValid.vx, -4);
  assert.equal(sValid.vy, 3);
  assert.equal(sValid.magnitude, 5);

  const sZero = vf.sampleVector(0, 0);
  assert.equal(sZero.valid, false);
  assert.equal(sZero.magnitude, 0);

  const vfTuple = new VectorField2D({
    fn: (x, y) => [x, y],
    singularities: [{ x: 1, y: 1, radius: 0.25 }],
  });
  assert.equal(vfTuple.sampleVector(1, 1).valid, false);
  assert.equal(vfTuple.sampleVector(2, 0).valid, true);

  // captureInitialState / resetToInitialState preserves fn & restores props
  vf.captureInitialState();
  vf.streamProgress = 0.25;
  vf.streamPhase = 42;
  vf.resetToInitialState();
  assert.equal(vf.streamProgress, 1);
  assert.equal(vf.streamPhase, 0);
  assert.equal(typeof vf.fn, 'function');

  // getLocalBounds with clipToDomain: true vs false
  assert.deepEqual(vf.getLocalBounds(), { x: -400, y: -200, width: 800, height: 400 });

  const vfUnclipped = new VectorField2D({
    fn: () => [1, 0],
    width: 200,
    height: 100,
    xRange: [-1, 1],
    yRange: [-1, 1],
    cols: 2,
    rows: 2,
    minArrowLength: 40,
    maxArrowLength: 80,
    clipToDomain: false,
  });
  const ub = vfUnclipped.getLocalBounds();
  assert.ok(ub.width >= 200 && ub.height >= 100);

  // World & screen bounds under rotated/scaled Group + Camera
  const group = new Group({ x: 100, y: -50, scale: 0.5, rotation: Math.PI / 2 });
  group.add(vf);
  const wb = vf.getWorldBounds();
  // 800x400 scaled by 0.5 -> 400x200, rotated 90 deg -> 200x400 centered at (100, -50)
  assert.ok(Math.abs(wb.width - 200) < 1e-6);
  assert.ok(Math.abs(wb.height - 400) < 1e-6);
  assert.ok(Math.abs(wb.x - 0) < 1e-6);
  assert.ok(Math.abs(wb.y - (-250)) < 1e-6);

  const cam = new Camera({ zoom: 2 });
  const sb = vf.getScreenBounds(cam, LAYOUT.width, LAYOUT.height, 0);
  assert.ok(Math.abs(sb.width - 400) < 1e-6);
  assert.ok(Math.abs(sb.height - 800) < 1e-6);
});

test('integrateStreamlineRK4: circular vortex accuracy, direction modes, Liang-Barsky clipping, and stagnation guard', () => {
  const vortex = (x, y) => [-y, x];

  // Circular vortex should conserve radius r0 = 2 with RK4
  const fwd = integrateStreamlineRK4(vortex, 2, 0, {
    stepSize: 0.05,
    maxSteps: 120,
    direction: 'forward',
  });
  assert.ok(fwd.length > 100);
  assert.ok(fwd[1].y > 0, 'Forward vortex from (2,0) moves counter-clockwise (y > 0)');
  for (const p of fwd) {
    assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.mag));
    const r = Math.hypot(p.x, p.y);
    assert.ok(Math.abs(r - 2) < 1e-4, `Expected radius ~2, got ${r}`);
  }

  const bwd = integrateStreamlineRK4(vortex, 2, 0, {
    stepSize: 0.05,
    maxSteps: 60,
    direction: 'backward',
  });
  assert.ok(bwd.length > 50);
  assert.ok(bwd[1].y < 0, 'Backward vortex from (2,0) moves clockwise (y < 0)');

  const both = integrateStreamlineRK4(vortex, 2, 0, {
    stepSize: 0.05,
    maxSteps: 40,
    direction: 'both',
  });
  assert.equal(both.length, 81); // 40 backward + seed + 40 forward
  assert.equal(both[40].x, 2);
  assert.equal(both[40].y, 0);

  // Liang-Barsky domain clipping on radial outflow
  const radial = (x, y) => [x, y];
  const clipped = integrateStreamlineRK4(radial, 1, 0.5, {
    xRange: [-2, 2],
    yRange: [-1.5, 1.5],
    stepSize: 0.12,
    maxSteps: 100,
    direction: 'forward',
  });
  assert.ok(clipped.length >= 2);
  const last = clipped[clipped.length - 1];
  assert.ok(last.x >= -2 - 1e-9 && last.x <= 2 + 1e-9);
  assert.ok(last.y >= -1.5 - 1e-9 && last.y <= 1.5 + 1e-9);
  assert.ok(Math.abs(last.x - 2) < 1e-9 || Math.abs(last.y - 1.5) < 1e-9);

  // 2-step oscillatory stagnation guard terminates early
  const flip = (x) => (x >= 0 ? [-1, 0] : [1, 0]);
  const stag = integrateStreamlineRK4(flip, 0.02, 0, {
    stepSize: 0.08,
    maxSteps: 50,
    direction: 'forward',
  });
  assert.ok(stag.length < 10);

  const stagUnnorm = integrateStreamlineRK4(flip, 0.02, 0, {
    stepSize: 0.08,
    maxSteps: 50,
    direction: 'forward',
    normalizeSteps: false,
  });
  assert.ok(stagUnnorm.length < 10);

  // Smooth slow fields (|V| = 0.05 < 0.125) with normalizeSteps: false must NOT trigger premature 2-step stagnation
  const slowConst = () => [0.05, 0];
  const slowConstPts = integrateStreamlineRK4(slowConst, 0, 0, {
    stepSize: 0.5,
    maxSteps: 40,
    direction: 'forward',
    normalizeSteps: false,
  });
  assert.equal(slowConstPts.length, 41);
  assert.ok(Math.abs(slowConstPts[40].x - 1.0) < 1e-12);
  assert.equal(slowConstPts[40].y, 0);

  const slowVortex = (x, y) => [-0.025 * y, 0.025 * x]; // at r = 2, |V| = 0.05
  const slowVortexPts = integrateStreamlineRK4(slowVortex, 2, 0, {
    stepSize: 0.5,
    maxSteps: 40,
    direction: 'forward',
    normalizeSteps: false,
  });
  assert.equal(slowVortexPts.length, 41);
  for (const p of slowVortexPts) {
    assert.ok(Math.abs(Math.hypot(p.x, p.y) - 2) < 1e-6);
  }

  // Zero-magnitude field still terminates immediately via minMagnitude guard
  assert.deepEqual(
    integrateStreamlineRK4(() => [0, 0], 0, 0, { normalizeSteps: false }),
    [],
  );
});

test('Singularity safety: 1/r^2 point charge & 1/r^3 dipole terminate cleanly with zero NaN/Infinity spikes', () => {
  // 1/r^2 sink at (0, 0): F(x, y) = -(x, y) / r^3
  const pointSink = (x, y) => {
    const r = Math.hypot(x, y);
    const r3 = r * r * r;
    return [-x / r3, -y / r3];
  };

  // Seed directly on pole returns empty safely
  assert.deepEqual(integrateStreamlineRK4(pointSink, 0, 0), []);

  const line = integrateStreamlineRK4(pointSink, 1.2, 0, {
    xRange: [-3, 3],
    yRange: [-2, 2],
    stepSize: 0.05,
    maxSteps: 120,
    direction: 'forward',
    maxMagnitude: 250,
    singularities: [{ x: 0, y: 0, radius: 0.12 }],
  });
  assert.ok(line.length >= 5);
  for (const p of line) {
    assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.mag));
    assert.ok(Math.hypot(p.x, p.y) >= 0.12 - 1e-9);
    assert.ok(p.mag <= 250 + 1e-9);
  }

  // 1/r^3 dipole pair at (-1, 0) and (1, 0)
  const dipole = (x, y) => {
    const dx1 = x + 1;
    const dy1 = y;
    const r1 = Math.hypot(dx1, dy1);
    const dx2 = x - 1;
    const dy2 = y;
    const r2 = Math.hypot(dx2, dy2);
    const d1 = r1 * r1 * r1 * r1; // 1/r^3 magnitude -> (dx, dy)/r^4
    const d2 = r2 * r2 * r2 * r2;
    return [
      dx1 / d1 - dx2 / d2,
      dy1 / d1 - dy2 / d2,
    ];
  };

  const vf = new VectorField2D({
    fn: dipole,
    xRange: [-3, 3],
    yRange: [-2, 2],
    singularities: [
      { x: -1, y: 0, radius: 0.18 },
      { x: 1, y: 0, radius: 0.18 },
    ],
    maxMagnitude: 500,
    streamGridCols: 7,
    streamGridRows: 5,
  });

  const streams = vf.computeStreamlines(0);
  assert.ok(streams.length > 0);
  for (const s of streams) {
    for (const p of s) {
      assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.px) && Number.isFinite(p.py));
      assert.ok(Number.isFinite(p.mag));
    }
  }

  const { ctx, ops } = createRecordingCtx();
  vf.draw(ctx, 0);
  assert.ok(ops.length > 0);
  for (const op of ops) {
    for (const arg of op.slice(1)) {
      if (typeof arg === 'number') {
        assert.ok(Number.isFinite(arg), `Found non-finite draw arg in ${JSON.stringify(op)}`);
      }
    }
  }
});

test('sampleScalarOperator: exact divergence, curl, magnitude, potential, and non-finite guard', () => {
  const sourceFn = (x, y) => [x, y];
  const vortexFn = (x, y) => [-y, x];
  const mixedFn = (x, y) => [3 * x, -4 * y];

  assert.ok(Math.abs(sampleScalarOperator(sourceFn, 0.5, -0.3, 0, 'divergence') - 2) < 1e-9);
  assert.ok(Math.abs(sampleScalarOperator(sourceFn, 0.5, -0.3, 0, 'curl') - 0) < 1e-9);

  assert.ok(Math.abs(sampleScalarOperator(vortexFn, 0.7, 0.4, 0, 'curl') - 2) < 1e-9);
  assert.ok(Math.abs(sampleScalarOperator(vortexFn, 0.7, 0.4, 0, 'divergence') - 0) < 1e-9);

  assert.ok(Math.abs(sampleScalarOperator(mixedFn, 1, 1, 0, 'divergence') - (-1)) < 1e-9);
  assert.ok(Math.abs(sampleScalarOperator(mixedFn, 1, 1, 0, 'magnitude') - 5) < 1e-12);

  const potFn = (x, y, t) => x * x - y * y + t;
  assert.equal(sampleScalarOperator(sourceFn, 3, 2, 1.5, 'potential', 1e-3, potFn), 6.5);
  assert.equal(sampleScalarOperator(sourceFn, 3, 2, 0, 'none'), 0);

  // Non-finite vector sample returns 0 cleanly
  const nanFn = () => [NaN, Infinity];
  assert.equal(sampleScalarOperator(nanFn, 0, 0, 0, 'curl'), 0);
  assert.equal(sampleScalarOperator(nanFn, 0, 0, 0, 'magnitude'), 0);
});

test('Backdrop rendering: Obsidian palette, opacity <= 0.45 clamping, monochrome ramp, and offscreen canvas + Node fillRect', () => {
  // Diverging curl/potential backdrop clamps opacity > 0.45 and uses #EAB308 / #60A5FA
  const vfColor = new VectorField2D({
    fn: (x, y) => [-y, x],
    potentialFn: (x, y) => x,
    backdropMode: 'potential',
    backdropOpacity: 0.9,
    backdropResolution: [8, 6],
    showArrows: false,
    showStreamlines: false,
  });
  assert.equal(vfColor.backdropOpacity, 0.45);

  // Even if mutated after construction, draw clamps to <= 0.45
  vfColor.backdropOpacity = 0.95;
  const rec1 = createRecordingCtx();
  vfColor.draw(rec1.ctx, 0);
  assert.ok(rec1.fillStyles.length > 0);
  let sawAmber = false;
  let sawSlate = false;
  for (const fsStr of rec1.fillStyles) {
    const m = fsStr.match(/^rgba\(\s*(\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\s*\)$/);
    assert.ok(m, `Expected rgba fillStyle, got ${fsStr}`);
    const [, r, g, b, a] = m;
    assert.ok(Number(a) <= 0.45 + 1e-9, `Alpha exceeded 0.45: ${a}`);
    if (r === '234' && g === '179' && b === '8') sawAmber = true;
    if (r === '96' && g === '165' && b === '250') sawSlate = true;
  }
  assert.ok(sawAmber && sawSlate, 'Expected both #EAB308 positive and #60A5FA negative backdrop washes');

  // Monochrome backdrop uses strictly #060608..#27272A
  const vfMono = new VectorField2D({
    fn: (x, y) => [x, y],
    backdropMode: 'magnitude',
    monochromeBackdrop: true,
    backdropResolution: [8, 6],
    showArrows: false,
    showStreamlines: false,
  });
  const recMono = createRecordingCtx();
  vfMono.draw(recMono.ctx, 0);
  assert.ok(recMono.fillStyles.length > 0);
  for (const hex of recMono.fillStyles) {
    assert.match(hex, /^#[0-9a-f]{6}$/);
    const r = parseInt(hex.slice(1, 3), 16);
    const g = parseInt(hex.slice(3, 5), 16);
    const b = parseInt(hex.slice(5, 7), 16);
    assert.ok(r >= 6 && r <= 39 && g >= 6 && g <= 39 && b >= 8 && b <= 42);
    assert.ok(Math.max(r, g, b) - Math.min(r, g, b) <= 4);
  }

  // Browser offscreen canvas path (simulated document.createElement('canvas') + ctx.drawImage)
  const prevDocument = globalThis.document;
  try {
    const offscreenCalls = [];
    globalThis.document = {
      createElement(tag) {
        assert.equal(tag, 'canvas');
        return {
          width: 0,
          height: 0,
          getContext(kind) {
            assert.equal(kind, '2d');
            return {
              fillStyle: '#000',
              clearRect() { offscreenCalls.push('clear'); },
              fillRect(x, y, w, h) { offscreenCalls.push([x, y, w, h, this.fillStyle]); },
            };
          },
        };
      },
    };
    const vfBrowser = new VectorField2D({
      fn: (x, y) => [x, y],
      backdropMode: 'divergence',
      backdropResolution: [6, 4],
      showArrows: false,
      showStreamlines: false,
    });
    const recBrowser = createRecordingCtx({ withDrawImage: true });
    vfBrowser.draw(recBrowser.ctx, 0);
    assert.ok(offscreenCalls.length > 1);
    assert.ok(recBrowser.ops.some((op) => op[0] === 'drawImage' && op[1] === 6 && op[2] === 4));
  } finally {
    if (prevDocument === undefined) {
      delete globalThis.document;
    } else {
      globalThis.document = prevDocument;
    }
  }
});

test('Determinism & Seek-Invariance (G3): seeded jittered layout and 0 -> 500 -> 120 -> 500 seek', () => {
  // Seeded jittered layout determinism
  const vfA1 = new VectorField2D({
    fn: (x, y) => [-y, x],
    seedLayout: 'jittered',
    seed: 42,
    streamGridCols: 5,
    streamGridRows: 4,
    maxSteps: 20,
  });
  const vfA2 = new VectorField2D({
    fn: (x, y) => [-y, x],
    seedLayout: 'jittered',
    seed: 42,
    streamGridCols: 5,
    streamGridRows: 4,
    maxSteps: 20,
  });
  const vfB = new VectorField2D({
    fn: (x, y) => [-y, x],
    seedLayout: 'jittered',
    seed: 99,
    streamGridCols: 5,
    streamGridRows: 4,
    maxSteps: 20,
  });
  assert.deepEqual(vfA1.computeStreamlines(0), vfA2.computeStreamlines(0));
  assert.notDeepEqual(vfA1.computeStreamlines(0), vfB.computeStreamlines(0));

  // Time-varying field + animateStreamlines seek invariance: 0 -> 500 -> 120 -> 500
  const buildRig = () => {
    const stage = new Stage({ grainOpacity: 0, radialGlow: 0, vignette: 0 });
    const tl = new Timeline({ fps: 60, seed: 777 });
    const vf = new VectorField2D({
      fn: (x, y, t) => [-y * Math.cos(t * 0.4) + 0.25, x * Math.sin(t * 0.4) + 0.5],
      backdropMode: 'curl',
      backdropResolution: [12, 8],
      cols: 7,
      rows: 5,
      streamGridCols: 4,
      streamGridRows: 3,
      maxSteps: 35,
      streamDash: [12, 6],
    });
    stage.add(vf);
    vf.animateStreamlines(tl, {
      start: 0,
      duration: 6.0,
      fromProgress: 0,
      toProgress: 1,
      phaseShift: 80,
      ease: 'power3.inOut',
      sfx: 'whoosh',
    });
    tl.bake();
    return { stage, tl, vf };
  };

  const evalSnapshot = (stage, tl, vf, frame) => {
    tl.evaluateFrame(frame);
    const { ctx, ops } = createRecordingCtx();
    stage.renderFrame(ctx, frame / tl.fps, { frame });
    return {
      ops,
      bounds: vf.getScreenBounds(stage.camera, stage.width, stage.height, frame / tl.fps),
      progress: vf.streamProgress,
      phase: vf.streamPhase,
    };
  };

  const run1 = buildRig();
  const s0 = evalSnapshot(run1.stage, run1.tl, run1.vf, 0);
  const s500a = evalSnapshot(run1.stage, run1.tl, run1.vf, 500);
  const s120a = evalSnapshot(run1.stage, run1.tl, run1.vf, 120);
  const s500b = evalSnapshot(run1.stage, run1.tl, run1.vf, 500);

  assert.equal(s0.progress, 0);
  assert.ok(s120a.progress > 0 && s120a.progress < 1);
  assert.equal(s500a.progress, 1);
  assert.deepEqual(s500a, s500b);

  const run2 = buildRig();
  const s120Direct = evalSnapshot(run2.stage, run2.tl, run2.vf, 120);
  assert.deepEqual(s120a, s120Direct);

  // Verify streamProgress=0 draws zero streamColor strokes while streamProgress=0.5 / 1.0 draw partial/full dash lines
  assert.equal(s0.ops.some((op) => op[0] === 'stroke' && op[1] === PALETTE.accentSlate), false);
  assert.ok(s120a.ops.some((op) => op[0] === 'setLineDash' && op[1][0] === 12 && op[1][1] === 6));
  assert.ok(s120a.ops.some((op) => op[0] === 'stroke' && op[1] === PALETTE.accentSlate && op[3] < 0));
});

test('animateStreamlines delayed start (t < at) initializes streamProgress without 1 -> 0 snap and preserves chained tweens', () => {
  const tl = new Timeline({ fps: 60, seed: 101 });
  const vf = new VectorField2D({
    fn: (x, y) => [-y, x],
  });
  assert.equal(vf.streamProgress, 1);

  vf.animateStreamlines(tl, {
    at: 2.0,
    duration: 1.0,
    fromProgress: 0,
    toProgress: 1,
    ease: 'linear',
  });
  tl.bake();

  tl.evaluateFrame(0); // t = 0 < 2.0
  assert.equal(vf.streamProgress, 0);

  tl.evaluateFrame(60); // t = 1.0 < 2.0
  assert.equal(vf.streamProgress, 0);

  tl.evaluateFrame(120); // t = 2.0 === at (must not snap 1 -> 0)
  assert.equal(vf.streamProgress, 0);

  tl.evaluateFrame(150); // t = 2.5
  assert.ok(Math.abs(vf.streamProgress - 0.5) < 1e-6);

  tl.evaluateFrame(180); // t = 3.0
  assert.equal(vf.streamProgress, 1);

  // Chained animateStreamlines calls must keep the first tween's pre-start progress
  const tlChain = new Timeline({ fps: 60, seed: 102 });
  const vfChain = new VectorField2D({
    fn: (x, y) => [-y, x],
  });
  vfChain.animateStreamlines(tlChain, {
    at: 0.5,
    duration: 1.0,
    fromProgress: 0,
    toProgress: 0.4,
    ease: 'linear',
  });
  vfChain.animateStreamlines(tlChain, {
    at: 2.0,
    duration: 1.0,
    fromProgress: 0.4,
    toProgress: 1,
    ease: 'linear',
  });
  tlChain.bake();

  tlChain.evaluateFrame(0); // t = 0
  assert.equal(vfChain.streamProgress, 0);
  tlChain.evaluateFrame(90); // t = 1.5
  assert.ok(Math.abs(vfChain.streamProgress - 0.4) < 1e-6);
  tlChain.evaluateFrame(180); // t = 3.0
  assert.equal(vfChain.streamProgress, 1);
});

test('AudioEventGraph (G5) & auditSceneGeometry (G4) compatibility', () => {
  const stage = new Stage({ width: LAYOUT.width, height: LAYOUT.height, fps: 60 });
  const tl = new Timeline({ fps: 60, seed: 2026 });
  const vf = new VectorField2D({
    fn: (x, y) => [-y, x],
    width: 840,
    height: 520,
    backdropMode: 'curl',
    monochromeBackdrop: true,
    streamColor: PALETTE.accentSlate,
  });
  stage.add(vf);
  vf.animateStreamlines(tl, {
    start: 0.2,
    duration: 1.5,
    sfx: 'whoosh',
  });
  tl.bake();

  const graph = tl.toAudioEventGraph();
  assert.equal(graph.sampleRate, 48000);
  assert.equal(graph.channels, 2);
  assert.equal(graph.sfxEvents.length, 1);
  assert.equal(graph.sfxEvents[0].preset, 'whoosh');
  assert.ok(Math.abs(graph.sfxEvents[0].time - 0.2) < 1e-9);

  const audit = auditSceneGeometry(stage, tl, [0, 45, 90]);
  assert.equal(audit.passed, true, `Expected audit pass, got violations: ${JSON.stringify(audit.violations)}`);
  assert.ok(audit.metrics.minNegativeSpaceRatio >= 0.60);
});

test('Loud failure validations (G6) & static constitutional compliance scan (G2)', async () => {
  assert.throws(() => new VectorField2D({}), TypeError);
  assert.throws(() => new VectorField2D({ fn: 'not_a_fn' }), TypeError);
  assert.throws(() => new VectorField2D({ fn: () => [0, 0], streamSeeds: 'bad' }), TypeError);
  assert.throws(() => new VectorField2D({ fn: () => [0, 0], streamSeeds: [[1, NaN]] }), RangeError);
  assert.throws(() => new VectorField2D({ fn: () => [0, 0], singularities: 'bad' }), TypeError);

  assert.throws(() => new VectorField2D({ fn: () => [0, 0], width: 0 }), RangeError);
  assert.throws(() => new VectorField2D({ fn: () => [0, 0], height: -10 }), RangeError);
  assert.throws(() => new VectorField2D({ fn: () => [0, 0], xRange: [2, 2] }), RangeError);
  assert.throws(() => new VectorField2D({ fn: () => [0, 0], yRange: [3, -1] }), RangeError);
  assert.throws(() => new VectorField2D({ fn: () => [0, 0], cols: 0 }), RangeError);
  assert.throws(() => new VectorField2D({ fn: () => [0, 0], rows: 0 }), RangeError);
  assert.throws(() => new VectorField2D({ fn: () => [0, 0], arrowScale: 0 }), RangeError);
  assert.throws(() => new VectorField2D({ fn: () => [0, 0], maxMagnitudeRef: -1 }), RangeError);
  assert.throws(() => new VectorField2D({ fn: () => [0, 0], streamGridCols: 0 }), RangeError);
  assert.throws(() => new VectorField2D({ fn: () => [0, 0], streamGridRows: 0 }), RangeError);
  assert.throws(() => new VectorField2D({ fn: () => [0, 0], stepSize: 0 }), RangeError);
  assert.throws(() => new VectorField2D({ fn: () => [0, 0], maxSteps: 0 }), RangeError);
  assert.throws(() => new VectorField2D({ fn: () => [0, 0], direction: 'sideways' }), RangeError);
  assert.throws(() => new VectorField2D({ fn: () => [0, 0], seedLayout: 'random' }), RangeError);
  assert.throws(() => new VectorField2D({ fn: () => [0, 0], backdropMode: 'rainbow' }), RangeError);
  assert.throws(() => new VectorField2D({ fn: () => [0, 0], backdropMode: 'potential' }), RangeError);
  assert.throws(() => new VectorField2D({ fn: () => [0, 0], backdropResolution: [0, 10] }), RangeError);

  assert.throws(() => integrateStreamlineRK4(null, 0, 0), TypeError);
  assert.throws(() => integrateStreamlineRK4(() => [1, 0], 0, 0, { stepSize: 0 }), RangeError);
  assert.throws(() => integrateStreamlineRK4(() => [1, 0], 0, 0, { maxSteps: 0 }), RangeError);
  assert.throws(() => integrateStreamlineRK4(() => [1, 0], 0, 0, { direction: 'invalid' }), RangeError);

  assert.throws(() => sampleScalarOperator(() => [1, 0], 0, 0, 0, 'invalid'), RangeError);
  assert.throws(() => sampleScalarOperator(() => [1, 0], 0, 0, 0, 'potential', 1e-3, null), RangeError);
  assert.throws(() => sampleScalarOperator(null, 0, 0, 0, 'curl'), TypeError);

  const vf = new VectorField2D({ fn: () => [1, 0] });
  const tl = new Timeline();
  assert.throws(() => vf.animateStreamlines(null), TypeError);
  assert.throws(() => vf.animateStreamlines(tl, { duration: 0 }), RangeError);
  assert.throws(() => vf.animateStreamlines(tl, { ease: 'unknownPresetName' }), Error);

  // Static compliance scan (G2 / Law 1 / Law 4 / Law 6)
  const srcPath = path.join(ROOT, 'src', 'primitives', 'vector-field-2d.js');
  const src = await fs.readFile(srcPath, 'utf8');
  assert.doesNotMatch(src, /\bMath\.random\s*\(/);
  assert.doesNotMatch(src, /\bDate\.now\s*\(/);
  assert.doesNotMatch(src, /\bperformance\.now\s*\(/);
  assert.doesNotMatch(src, /\brequestAnimationFrame\b/);
  assert.doesNotMatch(src, /\bGeorgia\b/i);
  assert.doesNotMatch(src, /from\s+['"]node:/);
  assert.doesNotMatch(src, /(?:^|\/)(?:render|studio)(?:\/|$)/m);
  assert.doesNotMatch(src, /\blet\s+_?\w*(?:nextId|counter|seq)\w*\s*=/i);
});

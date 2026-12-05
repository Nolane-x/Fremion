import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  INK_MODES,
  InkStroke,
  computeVariableWidthStroke,
} from '../src/primitives/ink-stroke.js';
import {
  MorphShape,
  flattenPathToPolylines,
  resampleRing,
  alignRingRotation,
  morphPaths,
} from '../src/primitives/contour-morph.js';
import { VectorPath } from '../src/primitives/vector-path.js';
import { Stage } from '../src/core/stage.js';
import { Timeline } from '../src/core/timeline.js';
import { PALETTE } from '../src/core/palette.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

function createRecordingCtx() {
  const ops = [];
  const stack = [];
  const ctx = {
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
    save() {
      stack.push({
        globalAlpha: this.globalAlpha,
        globalCompositeOperation: this.globalCompositeOperation,
      });
      ops.push(['save']);
    },
    restore() {
      const prev = stack.pop();
      if (prev) {
        this.globalAlpha = prev.globalAlpha;
        this.globalCompositeOperation = prev.globalCompositeOperation;
      }
      ops.push(['restore']);
    },
    beginPath() { ops.push(['beginPath']); },
    moveTo(x, y) { ops.push(['moveTo', x, y]); },
    lineTo(x, y) { ops.push(['lineTo', x, y]); },
    bezierCurveTo(c1x, c1y, c2x, c2y, x, y) { ops.push(['bezierCurveTo', c1x, c1y, c2x, c2y, x, y]); },
    closePath() { ops.push(['closePath']); },
    fill(rule) { ops.push(['fill', rule, this.fillStyle, this.globalAlpha, this.globalCompositeOperation]); },
    stroke() { ops.push(['stroke', this.strokeStyle, this.lineWidth]); },
    setLineDash(d) { ops.push(['setLineDash', [...d]]); },
    rect(x, y, w, h) { ops.push(['rect', x, y, w, h]); },
    clip() { ops.push(['clip']); },
    translate(x, y) { ops.push(['translate', x, y]); },
    rotate(r) { ops.push(['rotate', r]); },
    scale(x, y) { ops.push(['scale', x, y]); },
    transform(a, b, c, d, e, f) { ops.push(['transform', a, b, c, d, e, f]); },
    fillRect(x, y, w, h) { ops.push(['fillRect', x, y, w, h]); },
  };
  return { ctx, ops };
}

function assertFinitePoints(pts) {
  for (const p of pts) {
    assert.ok(Number.isFinite(p.x), `Expected finite x, got ${p.x}`);
    assert.ok(Number.isFinite(p.y), `Expected finite y, got ${p.y}`);
  }
}

function assertFinitePath(vp) {
  for (const seg of vp.segments) {
    assert.equal(seg.length, 4);
    assertFinitePoints(seg);
  }
}

function makeStarPoints(cx, cy, rOuter, rInner, spikes = 5, angleOffset = 0) {
  const pts = [];
  const total = spikes * 2;
  for (let i = 0; i < total; i++) {
    const r = i % 2 === 0 ? rOuter : rInner;
    const a = angleOffset + (i / total) * Math.PI * 2;
    pts.push({ x: cx + Math.cos(a) * r, y: cy + Math.sin(a) * r });
  }
  return pts;
}

function signedArea(pts) {
  let s = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    s += a.x * b.y - b.x * a.y;
  }
  return s * 0.5;
}

// ---------------------------------------------------------------------------
// 1. InkStroke & computeVariableWidthStroke
// ---------------------------------------------------------------------------

test('InkStroke validates mode and enforces ink vs highlighter defaults', () => {
  assert.deepEqual(INK_MODES, ['ink', 'highlighter']);
  assert.throws(() => new InkStroke({ mode: 'airbrush', points: [[0, 0], [50, 0]] }), RangeError);
  assert.throws(() => computeVariableWidthStroke([[0, 0], [50, 0]], { mode: 'neon' }), RangeError);

  const ink = new InkStroke({
    points: [[0, 0], [100, 0], [200, 20]],
  });
  assert.equal(ink.mode, 'ink');
  assert.equal(ink.opacity, 1);
  assert.equal(ink.blendMode, 'source-over');
  assert.equal(ink.color, PALETTE.inkPure);
  assert.equal(ink.taperStart, true);
  assert.equal(ink.taperEnd, true);

  const hl = new InkStroke({
    mode: 'highlighter',
    points: [[0, 0], [240, 0]],
  });
  assert.equal(hl.mode, 'highlighter');
  assert.equal(hl.blendMode, 'source-over');
  assert.equal(hl.opacity, 0.34);
  assert.equal(hl.meta.allowOverlap, true);
  assert.equal(hl.taperStart, false);
  assert.equal(hl.taperEnd, false);

  const rec = createRecordingCtx();
  hl.render(rec.ctx, 0);
  const fillOp = rec.ops.find((op) => op[0] === 'fill');
  assert.ok(fillOp, 'Expected highlighter fill op');
  assert.ok(Math.abs(fillOp[3] - 0.34) < 1e-6);
  assert.equal(fillOp[4], 'source-over');
});

test('computeVariableWidthStroke handles tapering, thinning, streamline, drawProgress, and polygon bounds', () => {
  const pts = [
    { x: 0, y: 0, pressure: 0.2 },
    { x: 60, y: 0, pressure: 0.8 },
    { x: 120, y: 0, pressure: 0.9 },
    { x: 180, y: 0, pressure: 0.3 },
  ];

  const tapered = computeVariableWidthStroke(pts, {
    size: 16,
    thinning: 0.6,
    taperStart: 40,
    taperEnd: 40,
    streamline: 0,
  });
  assert.ok(tapered.polygon.length >= 8);
  assertFinitePoints(tapered.polygon);
  assert.ok(Math.abs(tapered.totalLength - 180) < 1e-6);
  // Start & end points taper to 0 half-width
  const startWidth = Math.hypot(
    tapered.leftPoints[0].x - tapered.rightPoints[0].x,
    tapered.leftPoints[0].y - tapered.rightPoints[0].y
  );
  const midWidth = Math.hypot(
    tapered.leftPoints[2].x - tapered.rightPoints[2].x,
    tapered.leftPoints[2].y - tapered.rightPoints[2].y
  );
  const endIdx = tapered.leftPoints.length - 1;
  const endWidth = Math.hypot(
    tapered.leftPoints[endIdx].x - tapered.rightPoints[endIdx].x,
    tapered.leftPoints[endIdx].y - tapered.rightPoints[endIdx].y
  );
  assert.ok(startWidth < 1e-6);
  assert.ok(endWidth < 1e-6);
  assert.ok(midWidth > 14, `Expected thick middle width > 14, got ${midWidth}`);

  // Streamline smooths noisy zigzag interior points
  const zigzag = [[0, 0], [30, 40], [60, -40], [90, 40], [120, 0]];
  const rawZig = computeVariableWidthStroke(zigzag, { streamline: 0, size: 8, taperStart: false, taperEnd: false });
  const smoothZig = computeVariableWidthStroke(zigzag, { streamline: 0.9, size: 8, taperStart: false, taperEnd: false });
  assert.ok(smoothZig.totalLength < rawZig.totalLength);

  // drawProgress slicing
  const stroke = new InkStroke({
    points: [[0, 0], [200, 0]],
    size: 10,
    taperStart: false,
    taperEnd: false,
    capStart: false,
    capEnd: false,
    strokeColor: PALETTE.accentAmber,
    strokeWidth: 2,
  });
  const fullBounds = stroke.getLocalBounds();
  assert.ok(Math.abs(fullBounds.x - (-1)) < 1e-6);
  assert.ok(Math.abs(fullBounds.width - 202) < 1e-6);

  stroke.drawProgress = 0.5;
  const halfBounds = stroke.getLocalBounds();
  assert.ok(Math.abs(halfBounds.width - 102) < 1e-6);

  stroke.drawProgress = 0;
  assert.deepEqual(stroke.getLocalBounds(), { x: 0, y: 0, width: 0, height: 0 });
  const emptyRec = createRecordingCtx();
  stroke.draw(emptyRec.ctx);
  assert.equal(emptyRec.ops.length, 0);
});

test('InkStroke deterministic wobble, VectorPath/SVG d flattening, and degenerate zero-NaN guards', () => {
  const basePts = Array.from({ length: 25 }, (_, i) => ({ x: i * 10, y: 0 }));

  const a1 = new InkStroke({ points: basePts, wobbleAmp: 4, wobbleFreq: 0.08, wobbleSeed: 42 });
  const a2 = new InkStroke({ points: basePts, wobble: 4, wobbleFreq: 0.08, seed: 42 });
  const b = new InkStroke({ points: basePts, wobbleAmp: 4, wobbleFreq: 0.08, wobbleSeed: 99 });

  const polyA1 = a1.getStrokePolygon();
  const polyA2 = a2.getStrokePolygon();
  const polyB = b.getStrokePolygon();
  assert.deepEqual(polyA1, polyA2);
  assert.notDeepEqual(polyA1.polygon, polyB.polygon);

  // Flattens VectorPath and SVG d string
  const vpCircle = VectorPath.circle(0, 0, 50);
  const inkFromVp = new InkStroke({ path: vpCircle, sampleCount: 48, size: 8 });
  const inkFromD = new InkStroke({ d: 'M -60 0 C -20 -40 20 40 60 0', sampleCount: 48, size: 8 });
  assert.ok(inkFromVp.getLocalBounds().width > 95);
  assert.ok(inkFromD.getLocalBounds().width > 115);

  // Degenerate inputs (0/1 point, coincident points, reversal, non-finite)
  const degenerates = [
    new InkStroke({ points: [] }),
    new InkStroke({ points: [[25, 25]] }),
    new InkStroke({ points: [[10, 20], [10, 20], [10, 20]] }),
    new InkStroke({ points: [[0, 0], [100, 0]], drawProgress: -0.2 }),
    new InkStroke({ points: [[0, 0], [100, 0]], size: 0 }),
  ];
  for (const node of degenerates) {
    assert.deepEqual(node.getLocalBounds(), { x: 0, y: 0, width: 0, height: 0 });
    const rec = createRecordingCtx();
    node.draw(rec.ctx);
    assert.equal(rec.ops.length, 0);
  }

  // 180-degree reversal guard (no miter NaNs)
  const reversal = computeVariableWidthStroke([[0, 0], [100, 0], [0, 0]], { size: 12 });
  assertFinitePoints(reversal.polygon);
  assert.ok(reversal.polygon.length > 0);
});

// ---------------------------------------------------------------------------
// 2. Contour Morph (flatten, resampleRing, alignRingRotation, morphPaths, MorphShape)
// ---------------------------------------------------------------------------

test('resampleRing normalizes signed-area winding, handles open/closed curves, and guards degenerate rings', () => {
  const cwTri = [[0, -50], [50, 50], [-50, 50]];
  const ccwTri = [[0, -50], [-50, 50], [50, 50]];
  const rA = resampleRing(cwTri, 64, true);
  const rB = resampleRing(ccwTri, 64, true);
  assert.equal(rA.length, 64);
  assert.equal(rB.length, 64);
  assertFinitePoints(rA);
  assertFinitePoints(rB);
  assert.ok(signedArea(rA) > 0);
  assert.ok(signedArea(rB) > 0);

  // Open curve preserves exact endpoints and does not reverse winding
  const openLine = resampleRing([[0, 10], [50, 10], [100, 10]], 21, false);
  assert.equal(openLine.length, 21);
  assert.ok(Math.hypot(openLine[0].x - 0, openLine[0].y - 10) < 1e-9);
  assert.ok(Math.hypot(openLine[20].x - 100, openLine[20].y - 10) < 1e-9);

  // Degenerate zero-area / empty / single-point rings collapse safely with zero NaNs
  for (const deg of [[], [[12, -8]], [[5, 5], [5, 5], [5, 5]]]) {
    const res = resampleRing(deg, 16, true);
    assert.equal(res.length, 16);
    assertFinitePoints(res);
  }
});

test('alignRingRotation reduces cyclic cost on rotated shapes and handles open curve reversal', () => {
  const N = 64;
  const starPts = makeStarPoints(0, 0, 80, 35, 5, 0);
  const ringA = resampleRing(starPts, N, true);
  // Shift ringA cyclically by 24 vertices to simulate rotated parameterization
  const shiftedB = Array.from({ length: N }, (_, i) => ({ ...ringA[(i + 24) % N] }));

  let unalignedCost = 0;
  for (let i = 0; i < N; i++) {
    unalignedCost += (ringA[i].x - shiftedB[i].x) ** 2 + (ringA[i].y - shiftedB[i].y) ** 2;
  }
  const aligned = alignRingRotation(ringA, shiftedB, { closed: true });
  assert.ok(aligned.cost < unalignedCost * 1e-6, `Expected cost reduction, got ${aligned.cost} vs ${unalignedCost}`);
  assert.equal(aligned.offset, (N - 24) % N);
  assert.equal(aligned.reversed, false);

  // Open curve: compares forward vs reversed without wrapping
  const openA = resampleRing([[0, 0], [100, 0]], 16, false);
  const openBRev = resampleRing([[100, 5], [0, 5]], 16, false);
  const openAligned = alignRingRotation(openA, openBRev, { closed: false });
  assert.equal(openAligned.reversed, true);
  assert.ok(openAligned.ringB[0].x < openAligned.ringB[15].x);
});

test('morphPaths morphs triangle <-> star/circle, open curves, and collapses multi-subpath holes cleanly', () => {
  const tri = VectorPath.fromPoints([[0, -80], [80, 60], [-80, 60]], {
    closed: true,
    stroke: '#ffffff',
    fill: '#60a5fa',
  });
  const star = VectorPath.fromPoints(makeStarPoints(0, 0, 90, 40, 5), {
    closed: true,
    stroke: '#eab308',
    fill: '#14b8a6',
  });
  const circle = VectorPath.circle(0, 0, 75);

  const midStar = morphPaths(tri, star, 0.5, { samples: 96 });
  assertFinitePath(midStar);
  assert.ok(midStar.segments.length >= 96);
  const bMid = midStar.getLocalBounds();
  assert.ok(bMid.width > 120 && bMid.height > 100);

  const midCircle = morphPaths(tri, circle, 0.5, { samples: 96, smooth: true });
  assertFinitePath(midCircle);
  assert.equal(midCircle.closed, true);

  // Open curve morph
  const openA = VectorPath.fromPoints([[-100, 0], [0, -40], [100, 0]], { closed: false });
  const openB = VectorPath.fromPoints([[-100, 20], [0, 60], [100, 20]], { closed: false });
  const openMid = morphPaths(openA, openB, 0.5, { samples: 40 });
  assertFinitePath(openMid);
  assert.equal(openMid.closed, false);

  // Multi-subpath hole collapse (2 subpaths -> 1 subpath)
  const donut = VectorPath.fromSvgPath(
    'M -80 -80 L 80 -80 L 80 80 L -80 80 Z M -30 -30 L 30 -30 L 30 30 L -30 30 Z'
  );
  const flatDonut = flattenPathToPolylines(donut);
  assert.equal(flatDonut.rings.length, 2);

  const collapse0 = morphPaths(donut, circle, 0, { samples: 64 });
  const collapseHalf = morphPaths(donut, circle, 0.5, { samples: 64 });
  const collapse1 = morphPaths(donut, circle, 1, { samples: 64 });
  assert.equal(collapse0.subpathBreaks.length, 2);
  assert.equal(collapseHalf.subpathBreaks.length, 2);
  assert.equal(collapse1.subpathBreaks.length, 1);
  assertFinitePath(collapseHalf);

  // Empty path guard
  const empty = new VectorPath();
  const emptyMorph = morphPaths(empty, empty, 0.5);
  assert.equal(emptyMorph.segments.length, 0);
  assert.deepEqual(emptyMorph.getLocalBounds(), { x: 0, y: 0, width: 0, height: 0 });
});

test('MorphShape renders at progress [0..1], computes exact bounds, supports morphTo(), and is seek-invariant', () => {
  const tri = VectorPath.fromPoints([[0, -60], [60, 60], [-60, 60]], { closed: true, stroke: PALETTE.inkPure });
  const sq = VectorPath.rect(-80, -80, 160, 160, { stroke: PALETTE.accentAmber });
  const star = VectorPath.fromPoints(makeStarPoints(0, 0, 100, 45, 5), { closed: true, stroke: PALETTE.accentTeal });

  const stage = new Stage({ grainOpacity: 0 });
  const shape = new MorphShape({ from: tri, samples: 64 });
  stage.add(shape);

  const tl = new Timeline({ fps: 60 });
  tl.registerRoot(stage.root);
  shape.morphTo(tl, sq, { duration: 1, ease: 'linear' });
  shape.morphTo(tl, star, { duration: 1, ease: 'linear' });
  tl.bake();

  tl.evaluateFrame(0);
  const b0 = shape.getLocalBounds();
  assert.ok(Math.abs(b0.width - 120) < 2);

  tl.evaluateFrame(60);
  const b60 = shape.getLocalBounds();
  assert.ok(Math.abs(b60.width - 160) < 2);

  tl.evaluateFrame(90);
  const b90A = shape.getLocalBounds();
  const rec90 = createRecordingCtx();
  shape.render(rec90.ctx, 1.5);
  assert.ok(rec90.ops.some((op) => op[0] === 'bezierCurveTo'));

  tl.evaluateFrame(120);
  const b120A = shape.getLocalBounds();
  assert.ok(b120A.width > 170);

  // Non-linear seek invariance: 0 -> 120 -> 30 -> 120 -> 90 -> 0
  tl.evaluateFrame(30);
  const b30A = shape.getLocalBounds();
  tl.evaluateFrame(120);
  assert.deepEqual(shape.getLocalBounds(), b120A);
  tl.evaluateFrame(90);
  assert.deepEqual(shape.getLocalBounds(), b90A);
  tl.evaluateFrame(30);
  assert.deepEqual(shape.getLocalBounds(), b30A);
  tl.evaluateFrame(0);
  assert.deepEqual(shape.getLocalBounds(), b0);
});

// ---------------------------------------------------------------------------
// 3. VectorPath.setMorphTarget(..., { mode: 'flubber' }) + Seek Invariance
// ---------------------------------------------------------------------------

test('VectorPath.setMorphTarget supports mode: flubber, throws RangeError on unknown mode, and preserves seek invariance', () => {
  const tri = VectorPath.fromPoints([[0, -50], [50, 50], [-50, 50]], { closed: true });
  const star = VectorPath.fromPoints(makeStarPoints(0, 0, 90, 40, 5), { closed: true });

  assert.throws(() => tri.setMorphTarget(star, { mode: 'unknown_mode' }), RangeError);
  assert.throws(() => tri.setMorphTarget(null, { mode: 'unknown_mode' }), RangeError);

  const stage = new Stage({ grainOpacity: 0 });
  const vp = VectorPath.fromPoints([[0, -50], [50, 50], [-50, 50]], { closed: true, stroke: PALETTE.inkPure });
  vp.setMorphTarget(star, { mode: 'flubber', samples: 64 });
  stage.add(vp);

  const tl = new Timeline({ fps: 60 });
  tl.registerRoot(stage.root);
  tl.to(vp, { morphAlpha: 1 }, { duration: 1, ease: 'power3.inOut' });
  tl.bake();

  tl.evaluateFrame(0);
  const f0 = vp.getLocalBounds();
  assert.ok(Math.abs(f0.width - 100) < 1e-6);

  tl.evaluateFrame(60);
  const f60 = vp.getLocalBounds();
  assert.ok(f60.width > 160);

  tl.evaluateFrame(30);
  const f30 = vp.getLocalBounds();
  assertFinitePath(new VectorPath({ segments: vp._getActiveGeometry().segments }));

  // Seek back & forward: 0 -> 500 -> 120 -> 500 pattern (scaled to 0 -> 60 -> 30 -> 60)
  tl.evaluateFrame(60);
  assert.deepEqual(vp.getLocalBounds(), f60);
  tl.evaluateFrame(30);
  assert.deepEqual(vp.getLocalBounds(), f30);
  tl.evaluateFrame(0);
  assert.deepEqual(vp.getLocalBounds(), f0);

  // Also test InkStroke Timeline seek invariance (0 -> 500 -> 120 -> 500)
  const inkStage = new Stage({ grainOpacity: 0 });
  const ink = new InkStroke({
    points: Array.from({ length: 16 }, (_, i) => ({ x: i * 15, y: Math.sin(i * 0.4) * 20 })),
    drawProgress: 0,
    wobbleAmp: 0,
    seed: 77,
  });
  inkStage.add(ink);
  const inkTl = new Timeline({ fps: 60 });
  inkTl.registerRoot(inkStage.root);
  inkTl.to(ink, { drawProgress: 1, wobbleAmp: 5 }, { duration: 8.5, ease: 'power3.inOut' });
  inkTl.bake();

  inkTl.evaluateFrame(0);
  assert.deepEqual(ink.getLocalBounds(), { x: 0, y: 0, width: 0, height: 0 });
  inkTl.evaluateFrame(500);
  const ink500A = { b: ink.getLocalBounds(), poly: ink.getStrokePolygon() };
  inkTl.evaluateFrame(120);
  const ink120A = { b: ink.getLocalBounds(), poly: ink.getStrokePolygon() };
  inkTl.evaluateFrame(500);
  assert.deepEqual({ b: ink.getLocalBounds(), poly: ink.getStrokePolygon() }, ink500A);
  inkTl.evaluateFrame(120);
  assert.deepEqual({ b: ink.getLocalBounds(), poly: ink.getStrokePolygon() }, ink120A);
});

test('InkStroke untapered round caps extend outward and MorphShape({ from, to }).morphTo() preserves stage 0', () => {
  // Untapered ink stroke from x=0 to x=100: round caps must protrude past [0, 100] (not fold inward!)
  const capped = new InkStroke({
    points: [
      { x: 0, y: 0 },
      { x: 50, y: 0 },
      { x: 100, y: 0 },
    ],
    size: 20,
    thinning: 0,
    taperStart: false,
    taperEnd: false,
    capStart: true,
    capEnd: true,
    wobbleAmp: 0,
    drawProgress: 1,
  });
  const cb = capped.getLocalBounds();
  assert.ok(cb.x < -5, `startCap should extend left past x=0, got x=${cb.x}`);
  assert.ok(cb.x + cb.width > 105, `endCap should extend right past x=100, got right=${cb.x + cb.width}`);

  // MorphShape constructed with explicit { from, to } preserves stage 0 (A -> B) and chains stage 1 (B -> C)
  const tri = 'M 0 -40 L 40 30 L -40 30 Z';
  const sq = 'M -30 -30 L 30 -30 L 30 30 L -30 30 Z';
  const hex = 'M 0 -45 L 40 -22 L 40 22 L 0 45 L -40 22 L -40 -22 Z';
  const ms = new MorphShape({ from: tri, to: sq, sampleCount: 32 });
  const tl = new Timeline({ fps: 60 });
  tl.registerTarget(ms);
  ms.morphTo(tl, hex, { duration: 0.5, at: 1 });
  tl.bake();
  tl.evaluateFrame(0);
  const vpStart = ms.toVectorPath();
  assert.ok(vpStart.segments.length > 0);
  assert.equal(ms._stages.length, 2);
});

// ---------------------------------------------------------------------------
// 4. Browser-Safety Static Check (Constitutional Laws 1, 4, 6)
// ---------------------------------------------------------------------------

test('ink-stroke.js, contour-morph.js, and vector-path.js contain zero Math.random, Date.now, Georgia, or static node:* imports', async () => {
  const files = [
    'src/primitives/ink-stroke.js',
    'src/primitives/contour-morph.js',
    'src/primitives/vector-path.js',
  ];
  for (const rel of files) {
    const src = await fs.readFile(path.join(ROOT_DIR, rel), 'utf8');
    assert.equal(/\bMath\.random\s*\(/.test(src), false, `${rel} must not use Math.random()`);
    assert.equal(/\bDate\.now\s*\(/.test(src), false, `${rel} must not use Date.now()`);
    assert.equal(/\bGeorgia\b/i.test(src), false, `${rel} must not reference Georgia font`);
    assert.equal(/(?:from|import)\s+['"]node:/.test(src), false, `${rel} must not statically import node:*`);
  }
});

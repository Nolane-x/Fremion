import test from 'node:test';
import assert from 'node:assert/strict';
import {
  VectorPath,
  splitCubicAt,
  cubicPointAt,
  cubicTangentAt,
  cubicBounds,
  cubicLength,
  parseSvgPath,
  serializeSvgPath,
  alignPaths,
  morph,
} from '../src/primitives/vector-path.js';
import { Group } from '../src/core/node.js';
import { Stage } from '../src/core/stage.js';
import { Camera } from '../src/core/camera.js';
import { Timeline } from '../src/core/timeline.js';
import { PALETTE } from '../src/core/palette.js';

function createRecordingCtx() {
  const ops = [];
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
    save() { ops.push(['save']); },
    restore() { ops.push(['restore']); },
    beginPath() { ops.push(['beginPath']); },
    moveTo(x, y) { ops.push(['moveTo', x, y]); },
    lineTo(x, y) { ops.push(['lineTo', x, y]); },
    bezierCurveTo(c1x, c1y, c2x, c2y, x, y) { ops.push(['bezierCurveTo', c1x, c1y, c2x, c2y, x, y]); },
    closePath() { ops.push(['closePath']); },
    fill(rule) { ops.push(['fill', rule, this.fillStyle, this.globalAlpha]); },
    stroke() { ops.push(['stroke', this.strokeStyle, this.lineWidth]); },
    setLineDash(d) { ops.push(['setLineDash', [...d]]); },
    rect(x, y, w, h) { ops.push(['rect', x, y, w, h]); },
    clip() { ops.push(['clip']); },
    translate(x, y) { ops.push(['translate', x, y]); },
    rotate(r) { ops.push(['rotate', r]); },
    scale(x, y) { ops.push(['scale', x, y]); },
    transform(a, b, c, d, e, f) { ops.push(['transform', a, b, c, d, e, f]); },
    fillRect(x, y, w, h) { ops.push(['fillRect', x, y, w, h]); },
    createRadialGradient() { return { addColorStop() {} }; },
    createPattern() { return null; },
  };
  return { ctx, ops };
}

function assertNoNaNsInPath(vp) {
  for (const seg of vp.segments) {
    assert.equal(seg.length, 4);
    for (const p of seg) {
      assert.ok(Number.isFinite(p.x), `Expected finite x, got ${p.x}`);
      assert.ok(Number.isFinite(p.y), `Expected finite y, got ${p.y}`);
    }
  }
}

test('VectorPath static factories (fromPoints, line, rect, circle, arc) build accurate cubic geometry', () => {
  const openPoly = VectorPath.fromPoints([[0, 0], [100, 0], [100, 50]], { closed: false });
  assert.equal(openPoly.segments.length, 2);
  assert.equal(openPoly.closed, false);

  const closedTri = VectorPath.fromPoints([[0, 0], [100, 0], [50, 80]], { closed: true });
  assert.equal(closedTri.segments.length, 3);
  assert.equal(closedTri.closed, true);

  const line = VectorPath.line(10, 20, 110, 20);
  assert.equal(line.segments.length, 1);
  assert.deepEqual(line.getLocalBounds(), { x: 10, y: 20, width: 100, height: 0 });

  const sharpRect = VectorPath.rect(-50, -25, 100, 50);
  assert.equal(sharpRect.segments.length, 4);
  assert.equal(sharpRect.closed, true);
  assert.deepEqual(sharpRect.getLocalBounds(), { x: -50, y: -25, width: 100, height: 50 });

  const roundRect = VectorPath.rect(-50, -25, 100, 50, { rx: 10 });
  assert.equal(roundRect.segments.length, 8);
  assert.equal(roundRect.closed, true);
  const rb = roundRect.getLocalBounds();
  assert.ok(Math.abs(rb.x - (-50)) < 1e-6 && Math.abs(rb.width - 100) < 1e-6);
  assert.ok(Math.abs(rb.y - (-25)) < 1e-6 && Math.abs(rb.height - 50) < 1e-6);

  const r = 100;
  const circle = VectorPath.circle(0, 0, r);
  assert.equal(circle.segments.length, 4);
  assert.equal(circle.closed, true);
  for (const seg of circle.segments) {
    const mid = cubicPointAt(seg, 0.5);
    const radialErr = Math.abs(Math.hypot(mid.x, mid.y) - r);
    assert.ok(radialErr < 3e-4 * r, `Circle radial error too high: ${radialErr}`);
  }

  const arc = VectorPath.arc(0, 0, 50, 0, Math.PI * 1.25);
  assert.equal(arc.segments.length, 3); // 225 deg -> 3 <= 90 deg segments
  assert.equal(arc.closed, false);
  const arcStart = arc.segments[0][0];
  const arcEnd = arc.segments[arc.segments.length - 1][3];
  assert.ok(Math.hypot(arcStart.x - 50, arcStart.y) < 1e-9);
  assert.ok(Math.hypot(arcEnd.x - 50 * Math.cos(Math.PI * 1.25), arcEnd.y - 50 * Math.sin(Math.PI * 1.25)) < 1e-9);

  assert.equal(VectorPath.arc(0, 0, 50, 1, 1).segments.length, 0);
});

test('parseSvgPath and serializeSvgPath handle all commands, compact tokens, arcs, and multi-subpath breaks', () => {
  const parsed = parseSvgPath('M10-20.5.25L30 40H50V60h10v-10C70 50 80 30 90 40S110 50 120 30Q130 10 140 30T160 30A20 20 0 01180 50Z M0 0l10 10z');
  assert.equal(parsed.subpathBreaks.length, 2);
  assert.equal(parsed.subpathBreaks[0], 0);
  assert.deepEqual(parsed.closedSubpaths, [true, true]);

  const vp = VectorPath.fromSvgPath('M 0 0 C 0 100 100 100 100 0 M 200 0 L 250 50 Z');
  assert.equal(vp.subpathBreaks.length, 2);
  assert.deepEqual(vp.closedSubpaths, [false, true]);

  const svg = vp.toSvgPath();
  const reparsed = VectorPath.fromSvgPath(svg);
  const b1 = vp.getLocalBounds();
  const b2 = reparsed.getLocalBounds();
  assert.ok(Math.abs(b1.x - b2.x) < 1e-3);
  assert.ok(Math.abs(b1.y - b2.y) < 1e-3);
  assert.ok(Math.abs(b1.width - b2.width) < 1e-3);
  assert.ok(Math.abs(b1.height - b2.height) < 1e-3);

  assert.deepEqual(parseSvgPath('   '), { segments: [], subpathBreaks: [], closedSubpaths: [] });
  assert.equal(serializeSvgPath([]), '');
});

test('Analytical De Casteljau splitCubicAt and subcurve(t0, t1) match exact points/tangents and guard degenerate cases with zero NaNs', () => {
  const seg = [{ x: 0, y: 0 }, { x: 20, y: 120 }, { x: 80, y: -40 }, { x: 100, y: 0 }];
  const vp = new VectorPath({ segments: [seg] });

  const [left, right] = splitCubicAt(seg, 0.4);
  const splitPt = cubicPointAt(seg, 0.4);
  assert.ok(Math.hypot(left[3].x - splitPt.x, left[3].y - splitPt.y) < 1e-9);
  assert.ok(Math.hypot(right[0].x - splitPt.x, right[0].y - splitPt.y) < 1e-9);

  const subMid = vp.subcurve(0.25, 0.75);
  assert.equal(subMid.segments.length, 1);
  assertNoNaNsInPath(subMid);
  const pStart = cubicPointAt(seg, 0.25);
  const pEnd = cubicPointAt(seg, 0.75);
  const pHalf = cubicPointAt(seg, 0.5);
  assert.ok(Math.hypot(subMid.segments[0][0].x - pStart.x, subMid.segments[0][0].y - pStart.y) < 1e-9);
  assert.ok(Math.hypot(subMid.segments[0][3].x - pEnd.x, subMid.segments[0][3].y - pEnd.y) < 1e-9);
  const subHalf = cubicPointAt(subMid.segments[0], 0.5);
  assert.ok(Math.hypot(subHalf.x - pHalf.x, subHalf.y - pHalf.y) < 1e-9);

  // Tangent direction matches scaled original tangent
  const tanOrig = cubicTangentAt(seg, 0.5);
  const tanSub = cubicTangentAt(subMid.segments[0], 0.5);
  assert.ok(Math.abs(tanSub.x - tanOrig.x * 0.5) < 1e-7);
  assert.ok(Math.abs(tanSub.y - tanOrig.y * 0.5) < 1e-7);

  // Arc-length subcurve across multi-segment asymmetric path
  const asym = VectorPath.fromPoints([[0, 0], [10, 0], [110, 0]]);
  const arcHalf = asym.subcurve(0, 0.5, { byArcLength: true });
  assertNoNaNsInPath(arcHalf);
  const endPt = arcHalf.segments[arcHalf.segments.length - 1][3];
  assert.ok(Math.abs(endPt.x - 55) < 1e-6, `Expected arc-length midpoint x=55, got ${endPt.x}`);

  // Degenerate guards: zero NaNs and empty segments
  for (const [a, b] of [[0, 0], [1, 1], [0.5, 0.5], [0.8, 0.2], [-2, -0.5], [1.5, 2], [NaN, 0.5]]) {
    const deg = vp.subcurve(a, b);
    assert.equal(deg.segments.length, 0, `Expected empty segments for subcurve(${a}, ${b})`);
    assertNoNaNsInPath(deg);
    assert.deepEqual(deg.getLocalBounds(), { x: 0, y: 0, width: 0, height: 0 });
  }

  // Zero-length segment [p, p, p, p]
  const zeroLen = new VectorPath({ segments: [[{ x: 5, y: 5 }, { x: 5, y: 5 }, { x: 5, y: 5 }, { x: 5, y: 5 }]] });
  const zSub = zeroLen.subcurve(0.2, 0.8, { byArcLength: true });
  assertNoNaNsInPath(zSub);
  assert.equal(zSub.segments.length, 1);
  assert.equal(zSub.getLength(), 0);

  // Empty path
  const emptyVp = new VectorPath();
  assert.equal(emptyVp.subcurve(0, 1).segments.length, 0);
});

test('alignPaths and morph match segment counts, preserve geometry, and animate via morphAlpha', () => {
  const tri = VectorPath.fromPoints([[0, -50], [50, 50], [-50, 50]], {
    closed: true,
    stroke: '#000000',
    fill: '#ff0000',
  });
  const sq = VectorPath.rect(-50, -50, 100, 100, {
    stroke: '#ffffff',
    fill: '#0000ff',
  });
  const line = VectorPath.line(-20, 0, 20, 0);

  const [a1, b1] = alignPaths(tri, sq);
  assert.equal(a1.segments.length, 4);
  assert.equal(b1.segments.length, 4);
  // Subdivided triangle retains identical bounds & total arc length
  assert.ok(Math.abs(a1.getLength() - tri.getLength()) < 1e-6);

  const [l1, l2] = alignPaths(line, sq);
  assert.equal(l1.segments.length, 4);
  assert.equal(l2.segments.length, 4);

  // Empty-path alignment
  const empty = new VectorPath();
  const [eA, eB] = alignPaths(empty, sq);
  assert.equal(eA.segments.length, 4);
  assert.equal(eB.segments.length, 4);
  assertNoNaNsInPath(eA);

  const m0 = morph(tri, sq, 0);
  const mHalf = morph(tri, sq, 0.5);
  const m1 = morph(tri, sq, 1);
  assert.equal(m0.stroke, '#000000');
  assert.equal(m1.stroke, '#ffffff');
  assert.equal(mHalf.segments.length, 4);
  assert.ok(Math.abs(mHalf.segments[0][0].x - (-25)) < 1e-6);

  // morphTarget + morphAlpha on instance + Timeline reset safety
  tri.setMorphTarget(sq);
  tri.captureInitialState();
  tri.morphAlpha = 1;
  assert.deepEqual(tri.getLocalBounds(), sq.getLocalBounds());
  tri.resetToInitialState();
  assert.equal(tri.morphAlpha, 0);
});

test('VectorPath exact analytical cubic bounds, affine M2 Node transforms, drawProgress, and Timeline seek invariance', () => {
  // Cubic whose y-extrema lie strictly inside [0, 1] and strictly inside control hull
  // P0=(0,0), C1=(0,100), C2=(100,100), P1=(100,0) -> max y at t=0.5 is 75 (not 0 and not 100!)
  const arch = new VectorPath({
    segments: [[{ x: 0, y: 0 }, { x: 0, y: 100 }, { x: 100, y: 100 }, { x: 100, y: 0 }]],
    strokeWidth: 4,
  });
  const b = arch.getLocalBounds();
  assert.ok(Math.abs(b.x - 0) < 1e-9);
  assert.ok(Math.abs(b.y - 0) < 1e-9);
  assert.ok(Math.abs(b.width - 100) < 1e-9);
  assert.ok(Math.abs(b.height - 75) < 1e-9);

  const bStroke = arch.getLocalBounds({ includeStroke: true });
  assert.ok(Math.abs(bStroke.x - (-2)) < 1e-9);
  assert.ok(Math.abs(bStroke.height - 79) < 1e-9);

  // Affine hierarchy with Group rotation & scale + Stage IDs
  const stage = new Stage({ grainOpacity: 0 });
  const group = new Group({ x: 100, y: 50, scaleX: 2, scaleY: 2, rotation: Math.PI / 2 });
  const rect = VectorPath.rect(-20, -10, 40, 20, { stroke: PALETTE.inkPure });
  group.add(rect);
  stage.add(group);

  assert.equal(rect.id, 'vector_path_1');
  const wb = rect.getWorldBounds();
  // Local 40x20 scaled 2x -> 80x40, rotated 90deg -> 40x80 centered at (100, 50)
  assert.ok(Math.abs(wb.x - 80) < 1e-6);
  assert.ok(Math.abs(wb.y - 10) < 1e-6);
  assert.ok(Math.abs(wb.width - 40) < 1e-6);
  assert.ok(Math.abs(wb.height - 80) < 1e-6);

  const cam = new Camera({ zoom: 1 });
  const sb = rect.getScreenBounds(cam, 1920, 1080, 0);
  assert.ok(Math.abs(sb.x - (960 + 80)) < 1e-6);
  assert.ok(Math.abs(sb.y - (540 + 10)) < 1e-6);

  // Recording ctx: multi-subpath emits multiple moveTo; drawProgress=0 emits zero draw ops
  const multi = VectorPath.fromSvgPath('M 0 0 L 10 0 M 50 0 L 60 0');
  const r1 = createRecordingCtx();
  multi.draw(r1.ctx);
  assert.equal(r1.ops.filter((op) => op[0] === 'moveTo').length, 2);

  multi.drawProgress = 0;
  const r0 = createRecordingCtx();
  multi.draw(r0.ctx);
  assert.equal(r0.ops.length, 0);

  // Timeline non-linear seek determinism (0 -> 60 -> 15 -> 60)
  const animStage = new Stage({ grainOpacity: 0 });
  const vp = VectorPath.circle(0, 0, 80, { drawProgress: 0, stroke: PALETTE.inkPure });
  animStage.add(vp);
  const tl = new Timeline({ fps: 60 });
  tl.registerRoot(animStage.root);
  tl.to(vp, { drawProgress: 1, stroke: PALETTE.accentAmber }, { duration: 1, ease: 'power3.inOut' });
  tl.bake();

  tl.evaluateFrame(0);
  assert.equal(vp.drawProgress, 0);
  tl.evaluateFrame(60);
  const s60A = { p: vp.drawProgress, s: vp.stroke, b: vp.getLocalBounds() };
  tl.evaluateFrame(15);
  const s15A = { p: vp.drawProgress, s: vp.stroke, b: vp.getLocalBounds() };
  tl.evaluateFrame(60);
  const s60B = { p: vp.drawProgress, s: vp.stroke, b: vp.getLocalBounds() };
  tl.evaluateFrame(15);
  const s15B = { p: vp.drawProgress, s: vp.stroke, b: vp.getLocalBounds() };

  assert.deepEqual(s60A, s60B);
  assert.deepEqual(s15A, s15B);
  assert.equal(s60A.s, PALETTE.accentAmber);
});

test('VectorPath handles drawEnd=0, drawProgress=undefined, and Timeline drawEnd animation cleanly', () => {
  const vp0 = VectorPath.rect(0, 0, 100, 100, { drawEnd: 0 });
  assert.deepEqual(vp0.getLocalBounds(), { x: 0, y: 0, width: 0, height: 0 });
  const r0 = createRecordingCtx();
  vp0.draw(r0.ctx);
  assert.equal(r0.ops.length, 0);

  vp0.drawEnd = 1;
  vp0.drawProgress = undefined;
  assert.deepEqual(vp0.getLocalBounds(), { x: 0, y: 0, width: 100, height: 100 });

  const stage = new Stage({ grainOpacity: 0 });
  const animRect = VectorPath.rect(-40, -20, 80, 40, { drawEnd: 0, stroke: PALETTE.inkPure });
  stage.add(animRect);
  const tl = new Timeline({ fps: 60 });
  tl.registerRoot(stage.root);
  tl.to(animRect, { drawEnd: 1 }, { duration: 1, ease: 'linear' });
  tl.bake();

  tl.evaluateFrame(0);
  assert.equal(animRect.drawEnd, 0);
  assert.deepEqual(animRect.getLocalBounds(), { x: 0, y: 0, width: 0, height: 0 });

  tl.evaluateFrame(60);
  const b60A = animRect.getLocalBounds();
  assert.deepEqual(b60A, { x: -40, y: -20, width: 80, height: 40 });
  tl.evaluateFrame(30);
  const b30A = animRect.getLocalBounds();
  assert.ok(b30A.width > 0);
  tl.evaluateFrame(60);
  assert.deepEqual(animRect.getLocalBounds(), b60A);
  tl.evaluateFrame(0);
  assert.deepEqual(animRect.getLocalBounds(), { x: 0, y: 0, width: 0, height: 0 });
});

test('VectorPath morph and setMorphTarget adopt target subpathBreaks and closedSubpaths when shrinking subpath count', () => {
  const twoLines = VectorPath.fromSvgPath('M 0 0 L 100 0 M 0 50 L 100 50');
  const sq = VectorPath.rect(-50, -50, 100, 100);
  assert.equal(twoLines.subpathBreaks.length, 2);
  assert.deepEqual(twoLines.closedSubpaths, [false, false]);

  const morphed = morph(twoLines, sq, 1.0);
  assert.deepEqual(morphed.subpathBreaks, sq.subpathBreaks);
  assert.deepEqual(morphed.closedSubpaths, sq.closedSubpaths);
  assert.ok(morphed.toSvgPath().trim().endsWith('Z'));

  twoLines.setMorphTarget(sq);
  twoLines.morphAlpha = 1.0;
  const geom = twoLines._getActiveGeometry();
  assert.deepEqual(geom.subpathBreaks, [0]);
  assert.deepEqual(geom.closedSubpaths, [true]);
  const svgOut = serializeSvgPath(geom.segments, {
    subpathBreaks: geom.subpathBreaks,
    closedSubpaths: geom.closedSubpaths,
  });
  assert.ok(svgOut.trim().endsWith('Z'));
});

test('parseSvgPath guards degenerate Z after M and terminates cleanly on malformed numeric/flag tokens', () => {
  const openThenDegZ = parseSvgPath('M 0 0 L 10 0 L 10 10 M 50 50 Z');
  assert.deepEqual(openThenDegZ.closedSubpaths, [false]);
  assert.equal(openThenDegZ.segments.length, 2);

  const degZFirst = parseSvgPath('M 0 0 Z M 10 10 L 20 20');
  assert.deepEqual(degZFirst.closedSubpaths, [false]);
  assert.equal(degZFirst.segments.length, 1);

  const closedNormal = parseSvgPath('M 0 0 L 10 0 Z');
  assert.deepEqual(closedNormal.closedSubpaths, [true]);
  assert.equal(closedNormal.segments.length, 2);

  for (const malformed of [
    'M 0 0 L -',
    'M 0 0 L 10 +',
    'M 0 0 L .',
    'M -',
    'M 0 0 A 10 10 0 2 1 20 20',
  ]) {
    const parsed = parseSvgPath(malformed);
    assert.ok(Array.isArray(parsed.segments));
    assert.equal(parsed.segments.length, 0);
  }
});

test('VectorPath.circle supports 2-arg overload (r, opts) alongside (cx, cy, r, opts)', () => {
  const dot = VectorPath.circle(12, {
    id: 'kinetic_dot',
    x: -280,
    y: 130,
    fill: PALETTE.accentAmber,
    stroke: PALETTE.inkPure,
    strokeWidth: 1.5,
  });

  assert.equal(dot.id, 'kinetic_dot');
  assert.equal(dot.x, -280);
  assert.equal(dot.y, 130);
  assert.equal(dot.fill, PALETTE.accentAmber);
  assert.equal(dot.stroke, PALETTE.inkPure);
  assert.equal(dot.segments.length, 4);
  assert.equal(dot.closed, true);

  const lb = dot.getLocalBounds();
  assert.ok(Math.abs(lb.x - (-12)) < 1e-9);
  assert.ok(Math.abs(lb.y - (-12)) < 1e-9);
  assert.ok(Math.abs(lb.width - 24) < 1e-9);
  assert.ok(Math.abs(lb.height - 24) < 1e-9);

  // Single-arg form VectorPath.circle(r)
  const bare = VectorPath.circle(25);
  assert.equal(bare.segments.length, 4);
  assert.deepEqual(bare.getLocalBounds(), { x: -25, y: -25, width: 50, height: 50 });

  // Degenerate zero/negative radius on 2-arg form
  const zero = VectorPath.circle(0, { id: 'zero_dot' });
  assert.equal(zero.id, 'zero_dot');
  assert.equal(zero.segments.length, 0);
  assert.deepEqual(zero.getLocalBounds(), { x: 0, y: 0, width: 0, height: 0 });
});

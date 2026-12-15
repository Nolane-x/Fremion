/**
 * Wave 8 Milestone 4 (`W8-M4`, `ADR-034`) Comprehensive Verification Suite
 * - `NumberLine` & `UnitInterval` (arbitrary angles, linear/log, tick cap, `{ attach: false }` + `AlwaysRedraw`)
 * - `GeometryKit` (Euclidean solvers, 9 primitives, `BraceBetweenPoints`, 120+ Mulberry32 2D Boolean stress suite)
 * - `MathGraph` & `DiGraph` (6 layouts, 6 deterministic algorithms, chaos-seek traversal/morph, live `MatrixNode` sync)
 * - `CalculusKit` (`computeDft2D` & `FourierEpicycles`, `SecantSlopeGroup`, `computeTaylorCoeffs` & `TaylorApproximation`)
 * - 3Blue1Brown `SampleSpace` (Bayes exact area partitioning, seek-invariant `animateWeights`, tiny-box label guard)
 * - 6-point `VisualAuditor` checks + 4 real Headless Chrome CDP 2-pass `runVisualAudit` showcases
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  PALETTE,
  TYPOGRAPHY,
  Stage,
  Group,
  Timeline,
  TextNode,
  MathExpr,
  VectorPath,
  Axes,
  MatrixNode,
  ValueTracker,
  AlwaysRedraw,
  createPrng,
  parsePngBuffer,
  computeContrastRatio,
  auditCanvasPixels,
  auditSceneGeometry,
  auditVisualMomentum,
  runVisualAudit,
  NumberLine,
  UnitInterval,
  computeCircumcircle,
  computeIncircle,
  computePerpendicularFoot,
  computeLineIntersection,
  polygonSignedArea,
  pointInPolygon,
  Angle,
  RightAngle,
  ArcBetweenPoints,
  Sector,
  Annulus,
  RegularPolygon,
  StarPolygon,
  DashedLine,
  BraceBetweenPoints,
  booleanUnion,
  booleanIntersection,
  booleanDifference,
  booleanExclusion,
  Cutout,
  MathGraph,
  DiGraph,
  computeDft2D,
  FourierEpicycles,
  SecantSlopeGroup,
  createSecantSlopeGroup,
  computeTaylorCoeffs,
  TaylorApproximation,
  SampleSpace,
} from '../src/index.js';
import { startStudioServer } from '../src/studio/server.js';
import { withCdpBrowser } from '../src/render/cdp-client.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const WAVE1_SCENE = path.join(REPO_ROOT, 'scenes', 'wave1-physics-math', 'scene.js');

function createRecordingCtx() {
  const ops = [];
  const ctx = {
    globalAlpha: 1,
    strokeStyle: '',
    fillStyle: '',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    font: '',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    save() { ops.push(['save']); },
    restore() { ops.push(['restore']); },
    translate(x, y) { ops.push(['translate', x, y]); },
    rotate(r) { ops.push(['rotate', r]); },
    scale(x, y) { ops.push(['scale', x, y]); },
    beginPath() { ops.push(['beginPath']); },
    closePath() { ops.push(['closePath']); },
    moveTo(x, y) { ops.push(['moveTo', x, y]); },
    lineTo(x, y) { ops.push(['lineTo', x, y]); },
    bezierCurveTo(c1x, c1y, c2x, c2y, x, y) { ops.push(['bezierCurveTo', c1x, c1y, c2x, c2y, x, y]); },
    quadraticCurveTo(cx, cy, x, y) { ops.push(['quadraticCurveTo', cx, cy, x, y]); },
    arc(x, y, r, s, e, ccw) { ops.push(['arc', x, y, r, s, e, ccw]); },
    rect(x, y, w, h) { ops.push(['rect', x, y, w, h]); },
    fillRect(x, y, w, h) { ops.push(['fillRect', x, y, w, h]); },
    strokeRect(x, y, w, h) { ops.push(['strokeRect', x, y, w, h]); },
    fill(rule) { ops.push(['fill', rule ?? 'nonzero', ctx.fillStyle]); },
    stroke() { ops.push(['stroke', ctx.strokeStyle]); },
    clip() { ops.push(['clip']); },
    setLineDash(d) { ops.push(['setLineDash', [...d]]); },
    fillText(t, x, y) { ops.push(['fillText', t, x, y, ctx.fillStyle]); },
  };
  return { ctx, ops };
}

// ============================================================================
// 1. NumberLine & UnitInterval
// ============================================================================

describe('W8-M4.1: NumberLine & UnitInterval', () => {
  it('validates constructor options loudly and caps ticks <= 200 even on 1e-308 step', () => {
    assert.throws(() => new NumberLine({ xRange: [5, 2] }), RangeError);
    assert.throws(() => new NumberLine({ xRange: [0, 10], scale: 'log' }), RangeError);
    assert.throws(() => new NumberLine({ scale: 'quadratic' }), RangeError);
    assert.throws(() => new NumberLine({ labelDirection: 'diagonal' }), RangeError);
    assert.throws(() => new NumberLine({ length: -10 }), RangeError);
    assert.throws(() => new NumberLine({ tickFormatter: 'not-a-fn' }), TypeError);

    const extreme = new NumberLine({ xRange: [2, 3, 1e-308], length: 600 });
    const ticks = extreme.getTicks();
    assert.ok(ticks.length > 0 && ticks.length <= 200, `Tick cap violated: ${ticks.length}`);
  });

  it('supports arbitrary orientation angle & linear/log n2p <-> p2n round-trips + exact bounds', () => {
    const nl = new NumberLine({
      xRange: [-4, 6, 2],
      length: 500,
      angle: Math.PI / 6,
      numbersWithElongatedTicks: [0],
      numbersToExclude: [-4],
    });
    for (const v of [-4, -1.5, 0, 2.75, 6]) {
      const p = nl.n2p(v);
      const back = nl.p2n(p.x, p.y);
      assert.ok(Math.abs(back - v) < 1e-9, `Linear round-trip failed for ${v}: got ${back}`);
      assert.deepEqual(nl.numberToPoint(v), p);
      assert.equal(nl.pointToNumber(p), back);
    }
    const lb = nl.getLocalBounds();
    assert.ok(lb.width > 400 && lb.height > 200, `Rotated bounds too small: ${JSON.stringify(lb)}`);

    // Log scale round-trip
    const logNl = new NumberLine({
      xRange: [1, 1000, 1],
      scale: 'log',
      logBase: 10,
      length: 600,
      angle: -Math.PI / 4,
    });
    for (const v of [1, 10, 42, 100, 1000]) {
      const p = logNl.n2p(v);
      const back = logNl.p2n(p.x, p.y);
      assert.ok(Math.abs(back - v) / v < 1e-9, `Log round-trip failed for ${v}: got ${back}`);
    }
    assert.throws(() => logNl.n2p(0), RangeError);
    assert.throws(() => logNl.n2p(-5), RangeError);

    // UnitInterval defaults
    const ui = new UnitInterval();
    assert.deepEqual(ui.xRange, [0, 1, 0.2]);
    assert.equal(ui.includeTip, false);
    assert.equal(ui.decimalPlaces, 1);
    assert.equal(ui.formatNumber(0.5), '0.5');
    assert.ok(Math.abs(ui.n2p(0.5).x) < 1e-9);
  });

  it('addMarker & highlightInterval honor { attach: false } inside AlwaysRedraw with chaos-seek invariance', () => {
    const stage = new Stage({ grainOpacity: 0 });
    const tl = new Timeline({ fps: 60, duration: 3 });
    tl.registerRoot(stage.root);

    const nl = new NumberLine({ id: 'nl_react', xRange: [-5, 5, 1], length: 700 });
    const tracker = new ValueTracker(0);

    // { attach: false } must NOT mutate nl.children
    const detachedMarker = nl.addMarker(2, { label: 'x₀', attach: false });
    const detachedInterval = nl.highlightInterval(-2, 3, { openStart: true, openEnd: false, attach: false });
    assert.equal(nl.children.length, 0);
    assert.ok(detachedMarker.children.length === 2);
    assert.ok(detachedInterval.children.length === 3);

    const liveInterval = new AlwaysRedraw(() => nl.highlightInterval(
      -2,
      tracker.getValue(),
      { openStart: true, openEnd: false, attach: false },
    ), { id: 'ar_interval' });
    nl.add(liveInterval);
    stage.add(nl);

    tl.to(tracker, { value: 4 }, { at: 0, duration: 2.5, ease: 'linear' });
    tl.bake();

    const snapAt = (f) => {
      tl.evaluateFrame(f);
      liveInterval.ensureBuilt(f / 60, f);
      return {
        childId: liveInterval.currentChild.id,
        meta: liveInterval.currentChild.meta,
        bounds: liveInterval.getLocalBounds(),
      };
    };

    const s120a = snapAt(120);
    snapAt(0);
    snapAt(150);
    snapAt(30);
    const s120b = snapAt(120);
    assert.deepEqual(s120a, s120b, 'AlwaysRedraw NumberLine interval must be chaos-seek invariant');
    assert.equal(nl.children.length, 1, 'AlwaysRedraw must not leak children onto NumberLine');
  });
});

// ============================================================================
// 2. GeometryKit Solvers, Primitives & 120+ Mulberry32 2D Boolean Stress Suite
// ============================================================================

describe('W8-M4.2: GeometryKit Euclidean Solvers, Primitives & 120+ Boolean Stress Suite', () => {
  it('Euclidean solvers compute exact analytical values and throw loudly on degenerate inputs', () => {
    // 3-4-5 right triangle: (0,0), (4,0), (0,3)
    const cc = computeCircumcircle([0, 0], [4, 0], [0, 3]);
    assert.ok(Math.abs(cc.cx - 2) < 1e-9 && Math.abs(cc.cy - 1.5) < 1e-9 && Math.abs(cc.r - 2.5) < 1e-9);

    const ic = computeIncircle([0, 0], [4, 0], [0, 3]);
    assert.ok(Math.abs(ic.cx - 1) < 1e-9 && Math.abs(ic.cy - 1) < 1e-9 && Math.abs(ic.r - 1) < 1e-9);

    assert.throws(() => computeCircumcircle([0, 0], [1, 1], [2, 2]), RangeError);
    assert.throws(() => computeIncircle([0, 0], [1, 1], [2, 2]), RangeError);

    const foot = computePerpendicularFoot([2, 5], [0, 1], [4, 1]);
    assert.ok(Math.abs(foot.x - 2) < 1e-9 && Math.abs(foot.y - 1) < 1e-9 && Math.abs(foot.t - 0.5) < 1e-9 && Math.abs(foot.distance - 4) < 1e-9);
    assert.throws(() => computePerpendicularFoot([0, 0], [1, 1], [1, 1]), RangeError);

    const ix = computeLineIntersection([0, 0], [4, 4], [0, 4], [4, 0], { segmentOnly: true });
    assert.ok(ix && Math.abs(ix.x - 2) < 1e-9 && Math.abs(ix.y - 2) < 1e-9);
    assert.equal(computeLineIntersection([0, 0], [1, 0], [0, 1], [1, 1]), null);
    assert.equal(computeLineIntersection([0, 0], [1, 1], [2, 0], [3, -1], { segmentOnly: true }), null);

    // Polygon area & point-in-polygon with hole
    const outer = [[-10, -10], [10, -10], [10, 10], [-10, 10]];
    const hole = [[-4, -4], [-4, 4], [4, 4], [4, -4]];
    assert.equal(polygonSignedArea(outer), 400);
    assert.equal(polygonSignedArea(hole), -64);
    assert.equal(pointInPolygon([0, 0], [outer, hole]), false);
    assert.equal(pointInPolygon([7, 0], [outer, hole]), true);
    assert.equal(pointInPolygon([0, 0], [outer, hole], { rule: 'nonzero' }), false);
    assert.equal(pointInPolygon([7, 0], [outer, hole], { rule: 'nonzero' }), true);
  });

  it('renders all 9 Euclidean primitives cleanly with exact metrics & NFC labels', () => {
    const ang = new Angle({ vertex: [0, 0], p1: [80, 0], p2: [0, -80], dot: true, label: 'θ = 90°' });
    assert.ok(Math.abs(ang.getAngleDeg() - 90) < 1e-9);
    const reflex = new Angle({ vertex: [0, 0], p1: [80, 0], p2: [0, -80], otherAngle: true });
    assert.ok(Math.abs(reflex.getAngleDeg() - 270) < 1e-9);
    const angFromRays = new Angle({ ray1: [[0, 0], [100, 0]], ray2: [[0, 0], [50, -50]] });
    assert.ok(Math.abs(angFromRays.getAngleDeg() - 45) < 1e-9);

    const ra = new RightAngle({ vertex: [0, 0], p1: [80, 0], p2: [0, -80], length: 20 });
    assert.equal(ra.segments.length, 2);

    const arcPos = new ArcBetweenPoints({ start: [-60, 0], end: [60, 0], angle: Math.PI / 2 });
    assert.equal(arcPos.segments.length, 48);
    const arcStraight = new ArcBetweenPoints({ start: [-60, 0], end: [60, 0], angle: 0 });
    assert.equal(arcStraight.segments.length, 1);

    const sec = new Sector({ outerRadius: 100, innerRadius: 30, startAngle: 0, angle: Math.PI / 2 });
    assert.equal(sec.closedSubpaths[0], true);

    const ann = new Annulus({ innerRadius: 45, outerRadius: 95, samples: 64 });
    assert.equal(ann.subpathBreaks.length, 2, 'Annulus must have 2 separate subpaths with zero radial seam');
    assert.deepEqual(ann.closedSubpaths, [true, true]);

    const hex = new RegularPolygon({ n: 6, radius: 100 });
    assert.equal(hex.getVertices().length, 6);
    assert.ok(Math.abs(hex.getArea() - (3 * Math.sqrt(3) * 10000) / 2) < 1e-6);
    assert.ok(Math.abs(hex.getPerimeter() - 600) < 1e-6);

    const star = new StarPolygon({ n: 5, outerRadius: 100, innerRadius: 42 });
    assert.equal(star.getVertices().length, 10);

    const dashed = new DashedLine({ start: [0, 0], end: [100, 0], dashLength: 10, dashedRatio: 0.5 });
    assert.equal(dashed.subpathBreaks.length, 5);

    const brace = new BraceBetweenPoints({
      p1: [-80, 40],
      p2: [80, -40],
      buff: 12,
      direction: -1,
      label: 'Độ dài cạnh huyền',
    });
    const tip = brace.getTip();
    assert.ok(Number.isFinite(tip.x) && Number.isFinite(tip.y));
    const bb = brace.getLocalBounds();
    assert.ok(bb.width > 120 && bb.height > 80);

    const { ctx, ops } = createRecordingCtx();
    ang.draw(ctx);
    brace.draw(ctx);
    assert.ok(ops.some((o) => o[0] === 'fillText' && o[1] === 'θ = 90°'.normalize('NFC')));
    assert.ok(ops.some((o) => o[0] === 'fillText' && o[1] === 'Độ dài cạnh huyền'.normalize('NFC')));
  });

  it('passes 120+ Mulberry32-seeded 2D Boolean stress cases + multi-hole Cutout Inclusion-Exclusion identities', () => {
    const rng = createPrng(8042026);

    const makePoly = (kind, cx, cy, r) => {
      if (kind === 0) {
        const n = rng.int(3, 7);
        const a0 = rng.float(0, Math.PI * 2);
        return Array.from({ length: n }, (_, i) => {
          const a = a0 + (Math.PI * 2 * i) / n;
          return { x: cx + Math.cos(a) * r, y: cy + Math.sin(a) * r };
        });
      }
      if (kind === 1) {
        // Concave L-shape
        const t = r * rng.float(0.32, 0.65);
        return [
          { x: cx - r, y: cy - r }, { x: cx + r, y: cy - r },
          { x: cx + r, y: cy - r + t }, { x: cx - r + t, y: cy - r + t },
          { x: cx - r + t, y: cy + r }, { x: cx - r, y: cy + r },
        ];
      }
      if (kind === 2) {
        // Concave star
        const n = rng.int(4, 6);
        const ir = r * rng.float(0.35, 0.58);
        const a0 = rng.float(0, Math.PI * 2);
        return Array.from({ length: n * 2 }, (_, i) => {
          const a = a0 + (Math.PI * 2 * i) / (n * 2);
          const rad = i % 2 === 0 ? r : ir;
          return { x: cx + Math.cos(a) * rad, y: cy + Math.sin(a) * rad };
        });
      }
      const w = r * rng.float(0.6, 1.35);
      const h = r * rng.float(0.6, 1.35);
      return [
        { x: cx - w, y: cy - h }, { x: cx + w, y: cy - h },
        { x: cx + w, y: cy + h }, { x: cx - w, y: cy + h },
      ];
    };

    const deterministicEdgeCases = [
      // 0: Identical squares
      [
        [[-80, -80], [80, -80], [80, 80], [-80, 80]],
        [[-80, -80], [80, -80], [80, 80], [-80, 80]],
      ],
      // 1: Disjoint squares
      [
        [[-220, -50], [-120, -50], [-120, 50], [-220, 50]],
        [[120, -50], [220, -50], [220, 50], [120, 50]],
      ],
      // 2: Concentric hole (B strictly inside A)
      [
        [[-100, -100], [100, -100], [100, 100], [-100, 100]],
        [[-40, -40], [40, -40], [40, 40], [-40, 40]],
      ],
      // 3: Coincident shared edge
      [
        [[0, 0], [100, 0], [100, 100], [0, 100]],
        [[100, 0], [200, 0], [200, 100], [100, 100]],
      ],
      // 4: T-junction overlap
      [
        [[0, 0], [120, 0], [120, 120], [0, 120]],
        [[60, 0], [180, 0], [180, 60], [60, 60]],
      ],
      // 5: Corner-pinch vertex touch
      [
        [[0, 0], [80, 0], [80, 80], [0, 80]],
        [[-80, -80], [0, -80], [0, 0], [-80, 0]],
      ],
    ];

    const totalCases = deterministicEdgeCases.length + 120;
    for (let i = 0; i < totalCases; i++) {
      const [A, B] = i < deterministicEdgeCases.length
        ? deterministicEdgeCases[i]
        : [
          makePoly(rng.int(0, 3), rng.float(-55, 55), rng.float(-55, 55), rng.float(40, 115)),
          makePoly(rng.int(0, 3), rng.float(-55, 55), rng.float(-55, 55), rng.float(40, 115)),
        ];

      const areaA = Math.abs(polygonSignedArea(A));
      const areaB = Math.abs(polygonSignedArea(B));
      const areaU = booleanUnion(A, B).meta.booleanArea;
      const areaI = booleanIntersection(A, B).meta.booleanArea;
      const areaD = booleanDifference(A, B).meta.booleanArea;
      const areaX = booleanExclusion(A, B).meta.booleanArea;

      const relIncExcl = Math.abs(areaU + areaI - (areaA + areaB)) / Math.max(1, areaA + areaB);
      const relDiff = Math.abs(areaD + areaI - areaA) / Math.max(1, areaA);
      const relExcl = Math.abs(areaX - (areaU - areaI)) / Math.max(1, areaA + areaB);

      assert.ok(relIncExcl < 1e-2, `Case ${i} Inclusion-Exclusion failed: err=${relIncExcl}`);
      assert.ok(relDiff < 1e-2, `Case ${i} Difference identity failed: err=${relDiff}`);
      assert.ok(relExcl < 1e-2, `Case ${i} Exclusion identity failed: err=${relExcl}`);
    }

    // Multi-hole Cutout + VectorPath transform support
    const plate = VectorPath.rect(-120, -80, 240, 160); // area = 38400
    const hole1 = new RegularPolygon({ n: 4, radius: 30, x: -55, y: 0, startAngle: Math.PI / 4 }); // square 1800
    const hole2 = new RegularPolygon({ n: 4, radius: 30, x: 55, y: 0, startAngle: Math.PI / 4 }); // square 1800
    const cut = Cutout(plate, [hole1, hole2], { fill: PALETTE.accentSlate, stroke: PALETTE.inkPure });
    assert.ok(cut instanceof VectorPath);
    assert.equal(cut.subpathBreaks.length, 3, 'Cutout with 2 interior holes must emit 3 subpaths');
    assert.ok(Math.abs(cut.meta.booleanArea - (38400 - 3600)) < 1e-3, `Expected Cutout area 34800, got ${cut.meta.booleanArea}`);
  });
});

// ============================================================================
// 3. MathGraph & DiGraph + Live MatrixNode Sync
// ============================================================================

describe('W8-M4.3: MathGraph & DiGraph Layouts, Algorithms, Chaos-Seek & Live MatrixNode Sync', () => {
  it('validates inputs loudly and computes all 6 deterministic layouts', () => {
    assert.throws(() => new MathGraph({ vertices: [] }), RangeError);
    assert.throws(() => new MathGraph({ vertices: ['A', 'A'] }), RangeError);
    assert.throws(() => new MathGraph({ vertices: ['A', 'B'], edges: [['A', 'Z']] }), RangeError);
    assert.throws(() => new MathGraph({ vertices: ['A', 'B'], layout: 'hyperbolic' }), RangeError);

    const verts = ['A', 'B', 'C', 'D', 'E', 'F'];
    const edges = [['A', 'B', 2], ['A', 'C', 4], ['B', 'D', 3], ['C', 'D', 1], ['D', 'E', 5], ['C', 'F', 2]];

    // Seeded spring layout is 100% deterministic
    const gSpring1 = new MathGraph({ vertices: verts, edges, layout: 'spring', seed: 123 });
    const gSpring2 = new MathGraph({ vertices: verts, edges, layout: 'spring', seed: 123 });
    assert.deepEqual(gSpring1.positions, gSpring2.positions);

    for (const layout of ['circular', 'tree', 'bipartite', 'grid']) {
      const g = new MathGraph({ vertices: verts, edges, layout, root: 'A' });
      for (const v of verts) {
        const p = g.getVertexPosition(v);
        assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y));
      }
    }

    const gCustom = new MathGraph({
      vertices: ['X', 'Y'],
      edges: [['X', 'Y']],
      layout: 'custom',
      vertexPositions: { X: [-100, 0], Y: [100, 0] },
    });
    assert.deepEqual(gCustom.getVertexPosition('X'), { x: -100, y: 0 });
  });

  it('runs BFS, DFS, Dijkstra, Kruskal MST, Kahn TopoSort & Greedy Coloring accurately', () => {
    const g = new MathGraph({
      vertices: ['A', 'B', 'C', 'D', 'E'],
      edges: [
        ['A', 'B', 4],
        ['A', 'C', 1],
        ['C', 'B', 2],
        ['B', 'D', 1],
        ['C', 'D', 5],
        ['D', 'E', 3],
      ],
      layout: 'circular',
    });

    const bfs = g.runBfs('A');
    assert.equal(bfs.distances.A, 0);
    assert.equal(bfs.distances.B, 1);
    assert.equal(bfs.distances.D, 2);
    assert.equal(bfs.distances.E, 3);
    assert.ok(bfs.steps.length >= 5);

    const dfs = g.runDfs('A');
    assert.equal(dfs.order.length, 5);
    assert.equal(dfs.order[0], 'A');

    const dij = g.runDijkstra('A', 'E');
    assert.deepEqual(dij.path, ['A', 'C', 'B', 'D', 'E']);
    assert.equal(dij.distances.E, 7);

    const mst = g.runMst();
    assert.equal(mst.edges.length, 4);
    assert.equal(mst.totalWeight, 7); // 1 + 2 + 1 + 3 = 7

    const col = g.runGreedyColoring();
    assert.ok(col.chromaticBound >= 2 && col.chromaticBound <= 4);
    for (const e of g.edges) {
      assert.notEqual(col.colors[e.from], col.colors[e.to], 'Adjacent vertices must receive distinct colors');
    }

    // Negative weight throws on Dijkstra
    const negG = new MathGraph({ vertices: ['A', 'B'], edges: [['A', 'B', -2]] });
    assert.throws(() => negG.runDijkstra('A'), RangeError);

    // DiGraph Kahn TopoSort + cycle throw + bidirectional curve detection
    const dag = new DiGraph({
      vertices: ['A', 'B', 'C', 'D'],
      edges: [['A', 'C'], ['B', 'C'], ['C', 'D']],
      layout: 'tree',
    });
    const topo = dag.runTopoSort();
    assert.deepEqual(topo.order, ['A', 'B', 'C', 'D']);
    assert.throws(() => dag.runMst(), RangeError);
    assert.throws(() => g.runTopoSort(), RangeError);

    const cyclic = new DiGraph({
      vertices: ['A', 'B', 'C'],
      edges: [['A', 'B'], ['B', 'A'], ['B', 'C']],
      layout: 'circular',
    });
    assert.throws(() => cyclic.runTopoSort(), RangeError);
    assert.equal(cyclic._bidirectionalKeys.has('A->B'), true);
    assert.equal(cyclic._bidirectionalKeys.has('B->A'), true);
    assert.equal(cyclic._bidirectionalKeys.has('B->C'), false);
  });

  it('syncs active/visited edges live to MatrixNode and remains chaos-seek invariant', () => {
    const stage = new Stage({ grainOpacity: 0 });
    const tl = new Timeline({ fps: 60, duration: 4 });
    tl.registerRoot(stage.root);

    const g = new MathGraph({
      id: 'sync_graph',
      vertices: ['A', 'B', 'C', 'D'],
      edges: [['A', 'B', 2], ['B', 'C', 3], ['C', 'D', 1], ['A', 'D', 9]],
      layout: 'circular',
      showWeights: true,
    });
    const mat = g.toAdjacencyMatrix({ id: 'sync_mat', weighted: true, x: 400 });
    assert.deepEqual(mat.rows, [
      [0, 2, 0, 9],
      [2, 0, 3, 0],
      [0, 3, 0, 1],
      [9, 0, 1, 0],
    ]);
    assert.deepEqual(mat.rowLabels, ['A', 'B', 'C', 'D']);

    const binding = g.bindAdjacencyMatrix(mat);
    stage.add(g, mat);

    const dij = g.runDijkstra('A', 'D');
    g.animateTraversal(tl, dij, { at: 0, duration: 2.0, sfx: 'tick' });
    g.animateLayoutMorph(tl, 'grid', { at: 2.1, duration: 1.0 });
    tl.bake();

    const snap = (f) => {
      tl.evaluateFrame(f);
      return {
        positions: JSON.parse(JSON.stringify(g.positions)),
        vertexStates: { ...g.vertexStates },
        edgeStates: { ...g.edgeStates },
        highlights: JSON.parse(JSON.stringify(mat.cellHighlights)),
      };
    };

    const s60a = snap(60);
    assert.ok(s60a.highlights.length >= 2, 'Undirected graph sync must highlight symmetric (u,v) and (v,u) cells');
    const s150a = snap(150);
    snap(0);
    snap(180);
    snap(30);
    assert.deepEqual(snap(60), s60a, 'Graph + MatrixNode sync must be chaos-seek invariant at frame 60');
    assert.deepEqual(snap(150), s150a, 'Layout morph must be chaos-seek invariant at frame 150');

    binding.dispose();
    // After dispose, updater is removed
    g.activeEdges = [['A', 'D']];
    mat.cellHighlights = [];
    tl.evaluateFrame(60);
    assert.equal(mat.cellHighlights.length, 0);
  });
});

// ============================================================================
// 4. CalculusKit: FourierEpicycles, SecantSlopeGroup & TaylorApproximation
// ============================================================================

describe('W8-M4.4: CalculusKit (FourierEpicycles, SecantSlopeGroup, TaylorApproximation)', () => {
  it('computeDft2D & FourierEpicycles reconstruct closed contours accurately & are chaos-seek invariant', () => {
    const N = 64;
    const pts = Array.from({ length: N }, (_, n) => {
      const a = (Math.PI * 2 * n) / N;
      const r = 90 + 30 * Math.cos(3 * a);
      return { x: r * Math.cos(a), y: r * Math.sin(a) };
    });

    const harmonics = computeDft2D(pts);
    assert.equal(harmonics.length, N);
    assert.ok(harmonics[0].amp >= harmonics[1].amp);

    const epi = new FourierEpicycles({ id: 'epi_test', points: pts, maxHarmonics: N, progress: 0 });
    for (let n = 0; n < N; n += 8) {
      const p = epi.evaluatePoint(n / N, N);
      assert.ok(Math.hypot(p.x - pts[n].x, p.y - pts[n].y) < 1e-9);
    }

    // VectorPath input + chaos-seek invariance
    const starPath = new StarPolygon({ n: 5, outerRadius: 110, innerRadius: 50 });
    const stage = new Stage({ grainOpacity: 0 });
    const tl = new Timeline({ fps: 60, duration: 3 });
    tl.registerRoot(stage.root);

    const epiStar = new FourierEpicycles({ id: 'epi_star', path: starPath, maxHarmonics: 28, numHarmonics: 12, progress: 0 });
    stage.add(epiStar);
    tl.to(epiStar, { progress: 1, numHarmonics: 28 }, { at: 0, duration: 2.5 });
    tl.bake();

    tl.evaluateFrame(90);
    const tipA = epiStar.getTipPosition();
    const bA = epiStar.getLocalBounds();
    tl.evaluateFrame(0);
    tl.evaluateFrame(150);
    tl.evaluateFrame(90);
    assert.deepEqual(epiStar.getTipPosition(), tipA);
    assert.deepEqual(epiStar.getLocalBounds(), bA);
  });

  it('SecantSlopeGroup smoothly converges to exact derivative as dx -> 0 without NaN & supports { attach: false }', () => {
    const ax = new Axes({ width: 640, height: 420, xRange: [-3, 4, 1], yRange: [-2, 10, 2] });
    const fn = (x) => x * x;

    const sec = createSecantSlopeGroup(ax, fn, { x0: 1.5, dx: 2.0, showSlopeLabel: true, attach: false });
    assert.equal(ax.children.length, 0, 'createSecantSlopeGroup { attach: false } must not attach');
    assert.ok(Math.abs(sec.getSlope() - 5.0) < 1e-9); // (3.5^2 - 1.5^2) / 2 = 5

    // Converge dx -> 0: derivative of x^2 at 1.5 is 3.0
    sec.dx = 1e-9;
    assert.ok(Math.abs(sec.getSlope() - 3.0) < 1e-7);
    sec.dx = 0;
    assert.ok(Math.abs(sec.getSlope() - 3.0) < 1e-7);
    assert.ok(Number.isFinite(sec.getLocalBounds().width));

    const attached = createSecantSlopeGroup(ax, fn, { x0: 1, dx: 1 });
    assert.equal(ax.children.length, 1);
    assert.equal(ax.children[0], attached);
  });

  it('computeTaylorCoeffs & TaylorApproximation compute accurate coeffs and smooth fractional order blending', () => {
    const sinCoeffs = computeTaylorCoeffs(Math.sin, 0, 7);
    const exactSin = [0, 1, 0, -1 / 6, 0, 1 / 120, 0, -1 / 5040];
    for (let k = 0; k <= 7; k++) {
      assert.ok(Math.abs(sinCoeffs[k] - exactSin[k]) < 1e-7, `sin coeff[${k}] mismatch: ${sinCoeffs[k]} vs ${exactSin[k]}`);
    }

    const ax = new Axes({ width: 640, height: 400, xRange: [-4, 4, 1], yRange: [-2, 2, 1] });
    const tay = new TaylorApproximation({
      axes: ax,
      fn: Math.sin,
      center: 0,
      maxOrder: 7,
      order: 3,
    });
    const xTest = 1.2;
    const p1 = tay.evaluate(xTest, 1);
    const p3 = tay.evaluate(xTest, 3);
    const p25 = tay.evaluate(xTest, 2.5);
    // At order 2, a_2 = 0 so P_2(x) == P_1(x); order 2.5 blends halfway between P_2 and P_3
    assert.ok(Math.abs(p25 - (p1 + p3) * 0.5) < 1e-9);
    assert.ok(Math.abs(tay.evaluate(xTest, 7) - Math.sin(xTest)) < 1e-4);

    // Explicit derivatives mode
    const exactExp = new TaylorApproximation({
      axes: ax,
      derivatives: [1, 1, 1, 1, 1],
      center: 0,
      maxOrder: 4,
      order: 4,
    });
    assert.deepEqual(exactExp.getCoefficients(), [1, 1, 0.5, 1 / 6, 1 / 24]);
  });
});

// ============================================================================
// 5. 3Blue1Brown SampleSpace
// ============================================================================

describe('W8-M4.5: SampleSpace Conditional Probability & Bayes Partitioning', () => {
  it('computes exact Bayes areas summing to 1.0, animates weights seek-invariantly & auto-hides tiny labels', () => {
    const sp = new SampleSpace({
      id: 'bayes_sp',
      width: 420,
      height: 420,
      title: 'Định lý Bayes',
      topLabels: ['P(H) = 0.2', 'P(¬H) = 0.8'],
      showPercentages: true,
    });
    sp.divideVertically([0.2, 0.8], { ids: ['H', 'notH'] })
      .subdivide('H', 'y', [0.85, 0.15], {
        ids: ['E_given_H', 'notE_given_H'],
        labels: ['E ∩ H', '¬E ∩ H'],
        colors: [PALETTE.accentAmber, '#17171D'],
      })
      .subdivide('notH', 'y', [0.1, 0.9], {
        ids: ['E_given_notH', 'notE_given_notH'],
        labels: ['E ∩ ¬H', '¬E ∩ ¬H'],
        colors: [PALETTE.accentSlate, '#22222A'],
      });

    assert.ok(Math.abs(sp.getTotalArea() - 1.0) < 1e-12);
    assert.ok(Math.abs(sp.getPartArea('E_given_H') - 0.17) < 1e-12);
    assert.ok(Math.abs(sp.getPartArea('notE_given_H') - 0.03) < 1e-12);
    assert.ok(Math.abs(sp.getPartArea('E_given_notH') - 0.08) < 1e-12);
    assert.ok(Math.abs(sp.getPartArea('notE_given_notH') - 0.72) < 1e-12);
    assert.equal(sp.getParts().length, 4);

    // Tiny leaf (< 38x24 px) auto-hides label cleanly without drawing overlapping text
    const tiny = new SampleSpace({ width: 100, height: 100 });
    tiny.divideVertically([0.05, 0.95], { ids: ['sliver', 'big'], labels: ['Sliver', 'Big'] });
    const { ctx, ops } = createRecordingCtx();
    tiny.draw(ctx);
    assert.equal(ops.some((o) => o[0] === 'fillText' && o[1] === 'Sliver'), false, 'Tiny <38px sliver label must auto-hide');
    assert.equal(ops.some((o) => o[0] === 'fillText' && o[1] === 'Big'), true);

    // Seek-invariant animateWeights + saveState/restoreState
    const stage = new Stage({ grainOpacity: 0 });
    const tl = new Timeline({ fps: 60, duration: 3 });
    tl.registerRoot(stage.root);
    sp.saveState();
    stage.add(sp);
    sp.animateWeights(tl, { root: [0.5, 0.5], H: [0.6, 0.4] }, { at: 0, duration: 2.0 });
    tl.bake();

    tl.evaluateFrame(60);
    const midArea = sp.getPartArea('E_given_H');
    tl.evaluateFrame(120);
    assert.ok(Math.abs(sp.getPartArea('E_given_H') - 0.30) < 1e-9);
    assert.ok(Math.abs(sp.getTotalArea() - 1.0) < 1e-12);
    tl.evaluateFrame(0);
    tl.evaluateFrame(60);
    assert.equal(sp.getPartArea('E_given_H'), midArea, 'animateWeights must be chaos-seek invariant');

    sp.restoreState();
    assert.ok(Math.abs(sp.getPartArea('E_given_H') - 0.17) < 1e-12);
  });
});

// ============================================================================
// 6. VisualAuditor 6-Point Checks & 4 Real Headless Chrome CDP Showcase Audits
// ============================================================================

describe('W8-M4.6: VisualAuditor Integration & Real Headless Chrome CDP Verification', () => {
  it('VisualAuditor detects >2 chromatic hues on W8-M4 nodes and tracks dx/order/numHarmonics/divisionProgress momentum', () => {
    const stage = new Stage({ grainOpacity: 0 });
    const tl = new Timeline({ fps: 60, duration: 1 });
    tl.registerRoot(stage.root);

    const sp3 = new SampleSpace({ id: 'sp_3hue', width: 320, height: 320 });
    sp3.divideVertically([1, 1, 1], {
      colors: [PALETTE.accentAmber, PALETTE.accentSlate, PALETTE.accentCoral],
    });
    stage.add(sp3);
    tl.bake();

    const rep = auditSceneGeometry(stage, tl, [0]);
    assert.equal(rep.violations.filter((v) => v.rule === 'accent-budget').length, 1);

    // Visual momentum tracking for W8-M4 properties (`dx`, `order`, `numHarmonics`, `divisionProgress`)
    const stMom = new Stage({ grainOpacity: 0 });
    const tlMom = new Timeline({ fps: 60, duration: 10 });
    tlMom.registerRoot(stMom.root);
    const ax = new Axes({ id: 'ax_m', width: 520, height: 340, xRange: [-3, 3, 1], yRange: [-2, 4, 1] });
    const tay = new TaylorApproximation({ id: 'tay_m', axes: ax, fn: Math.sin, maxOrder: 7, order: 1 });
    ax.add(tay);
    stMom.add(ax);
    tlMom.to(tay, { order: 7 }, { at: 0, duration: 10, ease: 'linear' });
    tlMom.bake();

    const mom = auditVisualMomentum(stMom, tlMom, { durationSec: 10 });
    assert.equal(mom.passed, true, `Taylor order animation should pass visual momentum: ${JSON.stringify(mom)}`);
  });

  it('passes real Headless Chrome CDP 2-pass runVisualAudit (0 errors) across 4 W8-M4 showcases & exports optional PNGs', async () => {
    const sceneGeometryBooleans = {
      id: 'w8m4-geometry-booleans',
      width: 1920,
      height: 1080,
      fps: 60,
      durationInFrames: 120,
      setup({ stage, timeline }) {
        const title = new TextNode({
          id: 'gb_title',
          text: 'Hình học Euclid & Phép toán Tập hợp Đa giác 2D',
          x: 0,
          y: -420,
          fontSize: 32,
          fontWeight: 600,
          color: PALETTE.inkPure,
          align: 'center',
        });

        // Left: Euclidean construction (triangle, circumcircle, right angle, arbitrary brace)
        const pA = { x: -560, y: 120 };
        const pB = { x: -240, y: 120 };
        const pC = { x: -560, y: -120 };
        const cc = computeCircumcircle(pA, pB, pC);

        const circum = VectorPath.circle(cc.cx, cc.cy, cc.r, {
          id: 'gb_circum',
          stroke: PALETTE.accentSlate,
          strokeWidth: 2,
          lineDash: [6, 5],
          fill: null,
          meta: { allowOverlap: true },
        });
        const tri = VectorPath.fromPoints([pA, pB, pC], {
          id: 'gb_tri',
          closed: true,
          stroke: PALETTE.inkPure,
          strokeWidth: 2.5,
          fill: '#17171D',
          fillOpacity: 0.55,
          meta: { allowOverlap: true },
        });
        const rightAng = new RightAngle({
          id: 'gb_right',
          vertex: pA,
          p1: pB,
          p2: pC,
          length: 24,
          stroke: PALETTE.accentAmber,
          meta: { allowOverlap: true },
        });
        const acuteAng = new Angle({
          id: 'gb_acute',
          vertex: pB,
          p1: pA,
          p2: pC,
          radius: 48,
          dot: true,
          label: '36.9°',
          labelRadius: 82,
          stroke: PALETTE.accentAmber,
          meta: { allowOverlap: true },
        });
        const hypBrace = new BraceBetweenPoints({
          id: 'gb_brace',
          p1: pC,
          p2: pB,
          buff: 14,
          direction: -1,
          stroke: PALETTE.inkMuted,
          label: 'Cạnh huyền c = 5',
          labelColor: PALETTE.inkPure,
          fontSize: 18,
          meta: { allowOverlap: true },
        });

        // Right: 2D Boolean Venn & Cutout gallery
        const shapeA = new RegularPolygon({ n: 6, radius: 115, x: 240, y: -20, stroke: PALETTE.inkMuted, strokeWidth: 1.5 });
        const shapeB = new StarPolygon({ n: 5, outerRadius: 115, innerRadius: 54, x: 350, y: -20, stroke: PALETTE.inkMuted, strokeWidth: 1.5 });

        const inter = booleanIntersection(shapeA, shapeB, {
          id: 'gb_inter',
          stroke: PALETTE.accentAmber,
          strokeWidth: 2.8,
          fill: PALETTE.accentAmber,
          fillOpacity: 0.34,
          meta: { allowOverlap: true },
        });
        const diff = booleanDifference(shapeA, shapeB, {
          id: 'gb_diff',
          stroke: PALETTE.accentSlate,
          strokeWidth: 2,
          fill: PALETTE.accentSlate,
          fillOpacity: 0.22,
          meta: { allowOverlap: true },
        });
        const cutoutPlate = Cutout(
          VectorPath.rect(520, -135, 220, 230),
          [
            new RegularPolygon({ n: 32, radius: 42, x: 590, y: -55 }),
            new RegularPolygon({ n: 32, radius: 42, x: 670, y: 25 }),
          ],
          {
            id: 'gb_cutout',
            stroke: PALETTE.inkPure,
            strokeWidth: 2.2,
            fill: PALETTE.accentSlate,
            fillOpacity: 0.32,
          },
        );

        const caption = new TextNode({
          id: 'gb_caption',
          text: 'Ngoại tiếp + BraceBetweenPoints  |  A \\ B  ·  A ∩ B  ·  Cutout(2 lỗ)',
          x: 0,
          y: 380,
          fontSize: 22,
          color: PALETTE.inkMuted,
          align: 'center',
        });

        stage.add(title, circum, tri, rightAng, acuteAng, hypBrace, diff, inter, cutoutPlate, caption);
        timeline.to(inter, { opacity: 1 }, { at: 0, duration: 1.5 });
        timeline.bake();
      },
    };

    const sceneGraphMatrix = {
      id: 'w8m4-graph-matrix',
      width: 1920,
      height: 1080,
      fps: 60,
      durationInFrames: 180,
      setup({ stage, timeline }) {
        const title = new TextNode({
          id: 'gm_title',
          text: 'Thuật toán Dijkstra trên Đồ thị có hướng & Đồng bộ Ma trận kề',
          x: 0,
          y: -420,
          fontSize: 32,
          fontWeight: 600,
          color: PALETTE.inkPure,
          align: 'center',
        });

        const dg = new DiGraph({
          id: 'gm_digraph',
          x: -360,
          y: 20,
          width: 620,
          height: 460,
          vertices: ['A', 'B', 'C', 'D', 'E'],
          edges: [
            ['A', 'B', 4],
            ['A', 'C', 1],
            ['C', 'B', 2],
            ['B', 'C', 3],
            ['B', 'D', 1],
            ['C', 'D', 5],
            ['D', 'E', 2],
          ],
          layout: 'custom',
          vertexPositions: {
            A: [-240, 0],
            B: [-50, -135],
            C: [-50, 135],
            D: [145, 0],
            E: [255, 0],
          },
          showWeights: true,
          vertexRadius: 24,
        });

        const mat = dg.toAdjacencyMatrix({
          id: 'gm_matrix',
          x: 370,
          y: 20,
          weighted: true,
          fontSize: 22,
          cellHeight: 48,
        });
        dg.bindAdjacencyMatrix(mat);

        const caption = new MathExpr({
          id: 'gm_eq',
          latex: 'd^*(A \\to E) = 1 + 2 + 1 + 2 = 6',
          x: 0,
          y: 380,
          fontSize: 30,
          color: PALETTE.accentAmber,
        });

        stage.add(title, dg, mat, caption);
        const dij = dg.runDijkstra('A', 'E');
        dg.animateTraversal(timeline, dij, { at: 0.1, duration: 2.4, sfx: 'tick' });
        timeline.bake();
      },
    };

    const sceneCalculusFourier = {
      id: 'w8m4-calculus-fourier',
      width: 1920,
      height: 1080,
      fps: 60,
      durationInFrames: 180,
      setup({ stage, timeline }) {
        const title = new TextNode({
          id: 'cf_title',
          text: 'Vòng quay Fourier (DFT) & Chuỗi Taylor + Cát tuyến → Tiếp tuyến',
          x: 0,
          y: -420,
          fontSize: 32,
          fontWeight: 600,
          color: PALETTE.inkPure,
          align: 'center',
        });

        // Left: Fourier epicycles tracing a 5-point star
        const star = new StarPolygon({ n: 5, outerRadius: 180, innerRadius: 82 });
        const epi = new FourierEpicycles({
          id: 'cf_epi',
          x: -440,
          y: 30,
          path: star,
          maxHarmonics: 24,
          numHarmonics: 20,
          progress: 0.72,
        });

        // Right: Axes with sin(x), Taylor approximation, and SecantSlopeGroup
        const ax = new Axes({
          id: 'cf_axes',
          x: 330,
          y: 30,
          width: 720,
          height: 460,
          xRange: [-3.5, 3.5, 1],
          yRange: [-1.8, 1.8, 1],
          showGrid: true,
        });
        ax.plot(Math.sin, { id: 'cf_sin', stroke: PALETTE.inkMuted, strokeWidth: 2 });
        const tay = new TaylorApproximation({
          id: 'cf_taylor',
          axes: ax,
          fn: Math.sin,
          center: 0,
          maxOrder: 7,
          order: 5,
          stroke: PALETTE.accentSlate,
          strokeWidth: 2.8,
        });
        ax.add(tay);
        const sec = createSecantSlopeGroup(ax, Math.sin, {
          id: 'cf_secant',
          x0: 0.6,
          dx: 1.4,
          showDeltaTriangle: true,
          showSlopeLabel: true,
          secantColor: PALETTE.accentAmber,
          deltaColor: PALETTE.accentSlate,
        });

        const eq = new MathExpr({
          id: 'cf_eq',
          latex: '\\sin(x) \\approx x - \\frac{x^3}{3!} + \\frac{x^5}{5!}',
          x: 330,
          y: 365,
          fontSize: 28,
          color: PALETTE.inkPure,
        });

        stage.add(title, epi, ax, eq);
        timeline.to(epi, { progress: 0.92 }, { at: 0, duration: 2.5, ease: 'linear' });
        timeline.to(sec, { dx: 0.05 }, { at: 0, duration: 2.5, ease: 'power2.inOut' });
        timeline.bake();
      },
    };

    const sceneSampleSpaceNumberLine = {
      id: 'w8m4-sample-space-numberline',
      width: 1920,
      height: 1080,
      fps: 60,
      durationInFrames: 180,
      setup({ stage, timeline }) {
        const title = new TextNode({
          id: 'sn_title',
          text: 'Không gian Mẫu (Bayes 3Blue1Brown) & Trục số Nghiêng / Khoảng Đơn vị',
          x: 0,
          y: -420,
          fontSize: 32,
          fontWeight: 600,
          color: PALETTE.inkPure,
          align: 'center',
        });

        // Left: Bayes SampleSpace
        const sp = new SampleSpace({
          id: 'sn_bayes',
          x: -410,
          y: 30,
          width: 440,
          height: 440,
          title: 'Phân hoạch Bayes P(H | E)',
          topLabels: ['H (20%)', '¬H (80%)'],
          showPercentages: true,
        });
        sp.divideVertically([0.2, 0.8], { ids: ['H', 'notH'] })
          .subdivide('H', 'y', [0.85, 0.15], {
            ids: ['EH', 'nEH'],
            labels: ['E ∩ H', '¬E ∩ H'],
            colors: [PALETTE.accentAmber, '#17171D'],
          })
          .subdivide('notH', 'y', [0.1, 0.9], {
            ids: ['EnH', 'nEnH'],
            labels: ['E ∩ ¬H', '¬E ∩ ¬H'],
            colors: [PALETTE.accentSlate, '#22222A'],
          });

        // Right top: UnitInterval with posterior highlight
        const ui = new UnitInterval({
          id: 'sn_unit',
          x: 340,
          y: -115,
          length: 620,
        });
        ui.highlightInterval(0, 0.68, { color: PALETTE.accentAmber, openStart: false, openEnd: false });
        ui.addMarker(0.68, { label: 'P(H|E) = 0.68', color: PALETTE.accentAmber, labelDirection: 'above' });

        // Right bottom: Arbitrary-angle NumberLine with open/closed interval
        const nl = new NumberLine({
          id: 'sn_numline',
          x: 340,
          y: 130,
          xRange: [-4, 4, 1],
          length: 620,
          angle: -0.14,
          numbersWithElongatedTicks: [0],
        });
        nl.highlightInterval(-2, 3, { color: PALETTE.accentSlate, openStart: true, openEnd: false });
        nl.addMarker(1, { label: 'x = 1', color: PALETTE.accentAmber, labelDirection: 'above' });

        const eq = new MathExpr({
          id: 'sn_eq',
          latex: 'P(H \\mid E) = \\frac{0.17}{0.17 + 0.08} = 0.68',
          x: 340,
          y: 365,
          fontSize: 28,
          color: PALETTE.accentAmber,
        });

        stage.add(title, sp, ui, nl, eq);
        sp.animateWeights(timeline, { root: [0.28, 0.72] }, { at: 0.2, duration: 2.2 });
        timeline.bake();
      },
    };

    // 1. Run real Headless Chrome CDP 2-pass VisualAuditor (Pass 1 DOM geometry + Pass 2 WCAG contrast)
    for (const [name, scene, frames] of [
      ['geometry_booleans', sceneGeometryBooleans, [30]],
      ['graph_matrix', sceneGraphMatrix, [90]],
      ['calculus_fourier', sceneCalculusFourier, [90]],
      ['sample_space_numberline', sceneSampleSpaceNumberLine, [30]],
    ]) {
      const rep = await runVisualAudit(scene, { frames });
      const errs = (rep.violations || []).filter((v) => v.severity === 'error');
      assert.equal(errs.length, 0, `runVisualAudit failed on ${name}: ${JSON.stringify(errs)}`);
    }

    // 2. Real Headless Chrome CDP pixel verification (Cutout hole punch-out + SampleSpace WCAG >= 4.5:1)
    //    + optional export of 4 1920x1080 diagnostic PNGs when FREMION_W8M4_DIAG_DIR is set
    const diagDir = process.env.FREMION_W8M4_DIAG_DIR || '';
    if (diagDir) {
      await fs.mkdir(diagDir, { recursive: true });
    }
    const studio = await startStudioServer(WAVE1_SCENE, { port: 0, watch: false });
    try {
      await withCdpBrowser(async (cdp) => {
        await cdp.setViewport(1920, 1080);
        await cdp.navigate(studio.url);

        const renderAndCapture = async (setupFnSrc, targetFrame, outName) => {
          const evalRes = await cdp.send('Runtime.evaluate', {
            awaitPromise: true,
            returnByValue: true,
            expression: `(async () => {
              const mod = await import('/src/index.js');
              const {
                PALETTE, Stage, Timeline, TextNode, MathExpr, VectorPath, Axes, MatrixNode,
                NumberLine, UnitInterval,
                computeCircumcircle, computeIncircle, computePerpendicularFoot, computeLineIntersection,
                Angle, RightAngle, ArcBetweenPoints, Sector, Annulus, RegularPolygon, StarPolygon, DashedLine, BraceBetweenPoints,
                booleanUnion, booleanIntersection, booleanDifference, booleanExclusion, Cutout,
                MathGraph, DiGraph,
                computeDft2D, FourierEpicycles, SecantSlopeGroup, createSecantSlopeGroup, computeTaylorCoeffs, TaylorApproximation,
                SampleSpace,
              } = mod;
              if (document.fonts) {
                for (const face of document.fonts) {
                  if (face && face.status !== 'loaded') {
                    await Promise.resolve(face.load()).catch(() => {});
                  }
                }
                await document.fonts.ready;
              }
              document.body.innerHTML = '';
              document.body.style.margin = '0';
              document.body.style.background = '#060608';
              document.body.style.overflow = 'hidden';
              const canvas = document.createElement('canvas');
              canvas.id = 'fm-stage';
              canvas.width = 1920;
              canvas.height = 1080;
              canvas.style.display = 'block';
              document.body.appendChild(canvas);
              const mathLayer = document.createElement('div');
              mathLayer.id = 'fm-math-layer';
              mathLayer.style.cssText = 'position:fixed;inset:0;pointer-events:none;overflow:hidden;';
              document.body.appendChild(mathLayer);
              const ctx = canvas.getContext('2d');
              const stage = new Stage({ width: 1920, height: 1080, grainOpacity: 0, mathLayer });
              const timeline = new Timeline({ fps: 60, duration: 4 });
              timeline.registerRoot(stage.root);
              const setupFn = ({ ${setupFnSrc} }).setup;
              setupFn({ stage, timeline });
              timeline.evaluateFrame(${targetFrame});
              stage.renderFrame(ctx, ${targetFrame} / 60, { frame: ${targetFrame} });
              await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
              return true;
            })()`,
          });
          if (evalRes.exceptionDetails) {
            throw new Error(`Diagnostic render error for ${outName}: ${JSON.stringify(evalRes.exceptionDetails)}`);
          }
          const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
          const buf = Buffer.from(shot.data, 'base64');
          if (diagDir) {
            await fs.writeFile(path.join(diagDir, outName), buf);
          }
          return buf;
        };

        const gbBuf = await renderAndCapture(sceneGeometryBooleans.setup.toString(), 30, 'w8m4_geometry_booleans.png');
        const gmBuf = await renderAndCapture(sceneGraphMatrix.setup.toString(), 90, 'w8m4_graph_matrix.png');
        const cfBuf = await renderAndCapture(sceneCalculusFourier.setup.toString(), 90, 'w8m4_calculus_fourier.png');
        const snBuf = await renderAndCapture(sceneSampleSpaceNumberLine.setup.toString(), 30, 'w8m4_sample_space_numberline.png');

        assert.ok(gmBuf.length > 1000 && cfBuf.length > 1000);

        // Verify Cutout(2 lỗ) hole centers in real Chrome RGBA buffer are #060608 (punched out!)
        // and solid plate region is tinted slate
        const gbParsed = parsePngBuffer(gbBuf);
        const pixelAt = (parsed, sx, sy) => {
          const idx = (sy * parsed.width + sx) * 4;
          return [
            parsed.rgbaBuffer[idx],
            parsed.rgbaBuffer[idx + 1],
            parsed.rgbaBuffer[idx + 2],
            parsed.rgbaBuffer[idx + 3],
          ];
        };
        const hole1Px = pixelAt(gbParsed, 960 + 590, 540 - 55);
        const hole2Px = pixelAt(gbParsed, 960 + 670, 540 + 25);
        const bgRef1 = pixelAt(gbParsed, 960 + 590, 540 - 175);
        const bgRef2 = pixelAt(gbParsed, 960 + 670, 540 + 135);
        const solidPx = pixelAt(gbParsed, 960 + 550, 540 + 50);
        for (const [label, px, bgRef] of [['hole1', hole1Px, bgRef1], ['hole2', hole2Px, bgRef2]]) {
          assert.ok(
            px[0] <= 14 && px[1] <= 14 && px[2] <= 16
              && Math.abs(px[0] - bgRef[0]) <= 3 && Math.abs(px[1] - bgRef[1]) <= 3 && Math.abs(px[2] - bgRef[2]) <= 3,
            `Cutout ${label} center must be punched out to obsidian background (ref=${bgRef}), got rgba(${px.join(',')})`,
          );
        }
        assert.ok(
          solidPx[2] > 50,
          `Cutout solid plate region must show slate tint, got rgba(${solidPx.join(',')})`,
        );

        // Verify SampleSpace percentage label contrast >= 4.5:1 over amber wash in real Chrome RGBA buffer
        // At frame 30 (t=0.5s), root H column is ~[x0, x0 + 0.21*440], EH box is top 85% of left column
        // Sample center area of EH box: world x ~ -410 - 220 + 45 = -585 -> screen x = 375, world y ~ 30 - 33 = -3 -> screen y = 537
        const snParsed = parsePngBuffer(snBuf);
        // Sample background wash pixel inside EH box (top-left interior, away from text)
        const washBg = pixelAt(snParsed, 960 - 410 - 220 + 14, 540 + 30 - 220 + 14);
        // Scan lower half of EH label region (where secondary percentage text is drawn) for brightest glyph pixel
        let bestLum = -1;
        let bestPctFg = null;
        for (let sy = 540 + 30 - 20; sy <= 540 + 30 + 30; sy++) {
          for (let sx = 960 - 410 - 220 + 8; sx <= 960 - 410 - 220 + 86; sx++) {
            const px = pixelAt(snParsed, sx, sy);
            const lum = px[0] * 0.2126 + px[1] * 0.7152 + px[2] * 0.0722;
            if (lum > bestLum) {
              bestLum = lum;
              bestPctFg = px;
            }
          }
        }
        assert.ok(bestPctFg, 'Must find rendered SampleSpace percentage text pixels inside EH amber box');
        const pctContrast = computeContrastRatio(bestPctFg, washBg);
        assert.ok(
          pctContrast >= 4.5,
          `SampleSpace percentage label over amber wash must pass WCAG 2.1 AA >= 4.5:1, got ${pctContrast.toFixed(2)}:1 (fg=${bestPctFg}, bg=${washBg})`,
        );
      });
    } finally {
      await studio.close();
    }
  });
});

// ============================================================================
// 7. Hostile QA Regressions (ALL 26 Findings: CRITICAL-1, HIGH-1..7, MEDIUM-1..12, LOW-1..6)
// ============================================================================

describe('W8-M4.7: Hostile QA Regressions (CRITICAL-1, HIGH-1..7, MEDIUM-1..12, LOW-1..6)', () => {
  it('CRITICAL-1, HIGH-4, HIGH-6, MEDIUM-5, LOW-3: NumberLine hardening', () => {
    // CRITICAL-1: addMarker sets meta.isPlotLabel = true so VisualAuditor exempts label vs sibling interval VectorPath
    const stage = new Stage({ grainOpacity: 0 });
    const ui = new UnitInterval({ id: 'c1_ui', x: 0, y: 0, length: 600 });
    ui.highlightInterval(0, 0.7, { color: PALETTE.accentAmber });
    const marker = ui.addMarker(0.7, { label: 'P = 0.70', labelDirection: 'above' });
    const lblNode = marker.children.find((c) => c instanceof TextNode);
    assert.ok(lblNode, 'addMarker with label must create a TextNode child');
    assert.equal(lblNode.meta?.isPlotLabel, true, 'CRITICAL-1: marker label must carry meta.isPlotLabel = true');
    assert.equal(lblNode.meta?.value, 0.7);
    stage.add(ui);
    const rep = auditSceneGeometry(stage, { frames: [0] });
    const overlapErrs = rep.violations.filter((v) => v.rule === 'overlap');
    assert.equal(overlapErrs.length, 0, `CRITICAL-1: expected 0 overlap errors, got ${JSON.stringify(overlapErrs)}`);

    // HIGH-4: extreme overflow range [-1e308, 1e308] throws RangeError
    assert.throws(() => new NumberLine({ xRange: [-1e308, 1e308] }), RangeError);

    // HIGH-6: wide log range [1e-300, 1e300] p2n() must not overflow to Infinity
    const wideLog = new NumberLine({ scale: 'log', xRange: [1e-300, 1e300], length: 600 });
    const midVal = wideLog.p2n(0, 0);
    assert.ok(Number.isFinite(midVal) && Math.abs(midVal - 1) < 1e-6, `HIGH-6: expected ~1 at midpoint, got ${midVal}`);
    const pAt1e100 = wideLog.n2p(1e100);
    const back1e100 = wideLog.p2n(pAt1e100);
    assert.ok(Number.isFinite(back1e100) && Math.abs(Math.log10(back1e100) - 100) < 1e-6);

    // MEDIUM-5a: small scale [0, 1e-6, 2e-7] keeps tick precision and scale-relative numbersToExclude eps
    const tinyLine = new NumberLine({ xRange: [0, 1e-6, 2e-7], decimalPlaces: null, numbersToExclude: [0] });
    const tinyTicks = tinyLine.getTicks();
    assert.ok(tinyTicks.length >= 5, `MEDIUM-5: expected >= 5 tiny ticks, got ${tinyTicks.length}`);
    const tinyLabels = tinyLine._getLabelValues();
    assert.equal(tinyLabels.length, tinyTicks.length - 1, 'MEDIUM-5: excluding 0 must not wipe out tiny non-zero ticks');
    assert.ok(tinyLabels.every((v) => v > 1e-9));
    // Sub-1e-10 scale preserves non-zero formatted ticks instead of zeroing to '0'
    const picoLine = new NumberLine({ xRange: [0, 1e-11, 2e-12], decimalPlaces: null });
    assert.equal(picoLine.formatNumber(2e-12), '2e-12');
    assert.equal(picoLine.formatNumber(0), '0');

    // MEDIUM-5b: vertical axis (angle = PI/2) with labelDirection: 'below' projects labels along axis normal (x !== 0)
    const vertLine = new NumberLine({ xRange: [-2, 2, 1], length: 300, angle: Math.PI / 2, labelDirection: 'below' });
    const m0 = vertLine._labelMetrics(0);
    assert.ok(Math.abs(m0.x) > 15, `MEDIUM-5: vertical axis label must offset away from x=0 stroke, got x=${m0.x}`);
    const vMarker = vertLine.addMarker(1, { label: 'y = 1', labelDirection: 'above', attach: false });
    const vLbl = vMarker.children.find((c) => c instanceof TextNode);
    assert.ok(Math.abs(vLbl.x) > 15, `MEDIUM-5: vertical marker label must offset away from x=0 stroke, got x=${vLbl.x}`);

    // LOW-3: non-array inputs throw TypeError before spread
    assert.throws(() => new NumberLine({ xRange: 123 }), TypeError);
    assert.throws(() => new NumberLine({ numbersToExclude: 42 }), TypeError);
    assert.throws(() => new NumberLine({ numbersToInclude: { a: 1 } }), TypeError);
    assert.throws(() => new NumberLine({ numbersWithElongatedTicks: 0 }), TypeError);
  });

  it('HIGH-1, HIGH-2 (SampleSpace), MEDIUM-6, MEDIUM-7: SampleSpace contrast, chained weights & bounds', () => {
    // HIGH-1: percentage labels use leaf.textColor ?? PALETTE.ink (#F5F5F7), passing >= 4.5:1 over all 4 washes
    const spWash = new SampleSpace({
      width: 400,
      height: 400,
      showPercentages: true,
      topLabels: ['VeryLongColumnLabelOverhangingLeftAndRight'],
      title: 'A Very Long SampleSpace Title Extending Past Unit Square Width',
    });
    spWash.divideVertically([0.25, 0.25, 0.25, 0.25], {
      ids: ['A', 'B', 'C', 'D'],
      labels: ['A', 'B', 'C', 'D'],
      colors: [PALETTE.accentAmber, PALETTE.accentSlate, PALETTE.accentTeal, PALETTE.accentCoral],
    });
    const { ctx, ops } = createRecordingCtx();
    spWash.draw(ctx);
    const pctDrawOps = ops.filter((o) => o[0] === 'fillText' && String(o[1]).endsWith('%'));
    assert.equal(pctDrawOps.length, 4);
    for (const op of pctDrawOps) {
      assert.equal(op[4], PALETTE.ink, `HIGH-1: percentage label must use PALETTE.ink (${PALETTE.ink}), got ${op[4]}`);
    }
    // Verify analytical WCAG 2.1 AA >= 4.5:1 for PALETTE.ink (#F5F5F7) over 0.32 wash on #121216
    const inkRgba = [245, 245, 247, 255];
    const baseBg = [18, 18, 22];
    const washes = [
      [234, 179, 8],
      [96, 165, 250],
      [20, 184, 166],
      [248, 113, 113],
    ];
    for (const [r, g, b] of washes) {
      const comp = [
        Math.round(baseBg[0] + (r - baseBg[0]) * 0.32),
        Math.round(baseBg[1] + (g - baseBg[1]) * 0.32),
        Math.round(baseBg[2] + (b - baseBg[2]) * 0.32),
        255,
      ];
      assert.ok(computeContrastRatio(inkRgba, comp) >= 4.5, `HIGH-1: wash contrast < 4.5 for rgb(${comp.join(',')})`);
    }

    // MEDIUM-6: getLocalBounds expands horizontally for wide title / topLabels without double-subtracting leftLabels; mismatched array lengths throw RangeError
    const b = spWash.getLocalBounds();
    assert.ok(b.width > 400 + 20, `MEDIUM-6: bounds width (${b.width}) must expand beyond 400 for wide title/topLabels`);
    const spWideWithLeft = new SampleSpace({
      width: 400,
      height: 400,
      title: 'A Very Long SampleSpace Title Extending Past Unit Square Width',
      leftLabels: ['A', 'B'],
    });
    const spWideNoLeft = new SampleSpace({
      width: 400,
      height: 400,
      title: 'A Very Long SampleSpace Title Extending Past Unit Square Width',
    });
    assert.equal(
      spWideWithLeft.getLocalBounds().x,
      spWideNoLeft.getLocalBounds().x,
      'MEDIUM-6: leftLabels must not double-subtract minX beyond an already-wider title',
    );
    assert.throws(() => spWash.divideVertically([0.5, 0.5], { textColors: ['#FFFFFF'] }), RangeError);
    assert.throws(() => spWash.divideVertically([0.5, 0.5], { fillOpacities: [0.3] }), RangeError);

    // MEDIUM-7: getParts() exposes textColor
    spWash.divideVertically([0.5, 0.5], { ids: ['L', 'R'], textColors: [PALETTE.accentAmber, null] });
    const parts = spWash.getParts();
    assert.equal(parts[0].textColor, PALETTE.accentAmber);
    assert.equal(parts[1].textColor, null);

    // HIGH-2: Chained SampleSpace.animateWeights() starts 2nd animation from 1st target without teleporting
    const stage = new Stage({ grainOpacity: 0 });
    const tl = new Timeline({ fps: 60, duration: 3 });
    tl.registerRoot(stage.root);
    const spChain = new SampleSpace({ id: 'sp_chain', width: 300, height: 300 });
    spChain.divideVertically([0.2, 0.8], { ids: ['H', 'N'] });
    stage.add(spChain);
    spChain.animateWeights(tl, { root: [0.5, 0.5] }, { at: 0, duration: 1.0, ease: 'linear' });
    spChain.animateWeights(tl, { root: [0.8, 0.2] }, { at: 1.0, duration: 1.0, ease: 'linear' });
    // Before bake/eval, tree remains untouched at initial [0.2, 0.8]
    assert.ok(Math.abs(spChain.getPartArea('H') - 0.2) < 1e-9);
    tl.bake();

    tl.evaluateFrame(60); // t=1.0s: end of 1st animation = 0.5
    assert.ok(Math.abs(spChain.getPartArea('H') - 0.5) < 1e-6);
    tl.evaluateFrame(61); // t=1.0167s: start of 2nd animation must NOT teleport back to 0.2!
    assert.ok(spChain.getPartArea('H') > 0.5, `HIGH-2: chained SampleSpace teleported to ${spChain.getPartArea('H')}`);
    tl.evaluateFrame(90); // t=1.5s: midpoint between 0.5 and 0.8 = 0.65
    assert.ok(Math.abs(spChain.getPartArea('H') - 0.65) < 1e-6);
    // Chaos seek back to frame 0 and forward to frame 90
    tl.evaluateFrame(0);
    assert.ok(Math.abs(spChain.getPartArea('H') - 0.2) < 1e-6);
    tl.evaluateFrame(90);
    assert.ok(Math.abs(spChain.getPartArea('H') - 0.65) < 1e-6);

    // Explicit mutation via setDivisionWeights clears scheduled state
    const spMut = new SampleSpace({ id: 'sp_mut', width: 300, height: 300 });
    spMut.divideVertically([0.2, 0.8], { ids: ['H', 'N'] });
    const tl2 = new Timeline({ fps: 60, duration: 3 });
    spMut.animateWeights(tl2, { root: [0.5, 0.5] }, { at: 0, duration: 1.0, ease: 'linear' });
    spMut.setDivisionWeights('root', [0.7, 0.3]);
    spMut.animateWeights(tl2, { root: [0.9, 0.1] }, { at: 1.0, duration: 1.0, ease: 'linear' });
    tl2.bake();
    tl2.evaluateFrame(90); // midpoint between 0.7 and 0.9 = 0.8
    assert.ok(Math.abs(spMut.getPartArea('H') - 0.8) < 1e-6);
  });

  it('HIGH-2 (MathGraph), HIGH-7, LOW-1, LOW-6: MathGraph chained morph, NFD keys, self-loops, coloring, bipartite & updater IDs', () => {
    // HIGH-7: NFD Vietnamese vertex keys in custom layout and animateLayoutMorph fromPositions (object & Map)
    const nfdA = 'Đỉnh'.normalize('NFD');
    const nfdB = 'Cạnh'.normalize('NFD');
    const nfcA = nfdA.normalize('NFC');
    const nfcB = nfdB.normalize('NFC');
    const gNfd = new MathGraph({
      vertices: [nfdA, nfdB],
      edges: [[nfdA, nfdB]],
      layout: 'custom',
      vertexPositions: { [nfdA]: [-100, 0], [nfdB]: [100, 0] },
    });
    assert.deepEqual(gNfd.getVertexPosition(nfcA), { x: -100, y: 0 });
    assert.deepEqual(gNfd.getVertexPosition(nfcB), { x: 100, y: 0 });

    const gNfdMap = new MathGraph({
      vertices: [nfcA, nfcB],
      edges: [[nfcA, nfcB]],
      layout: 'custom',
      vertexPositions: new Map([[nfdA, [-50, 20]], [nfdB, [50, -20]]]),
    });
    assert.deepEqual(gNfdMap.getVertexPosition(nfcA), { x: -50, y: 20 });

    const tlNfd = new Timeline({ fps: 60, duration: 2 });
    gNfd.animateLayoutMorph(tlNfd, { [nfdA]: [0, 100], [nfdB]: [0, -100] }, {
      at: 0,
      duration: 1.0,
      ease: 'linear',
      fromPositions: new Map([[nfdA, [-200, 0]], [nfdB, [200, 0]]]),
    });
    tlNfd.bake();
    tlNfd.evaluateFrame(30);
    assert.ok(Math.abs(gNfd.getVertexPosition(nfcA).x - (-100)) < 1e-6);

    // HIGH-2: Chained MathGraph.animateLayoutMorph() smoothly transitions without teleporting
    const stage = new Stage({ grainOpacity: 0 });
    const tl = new Timeline({ fps: 60, duration: 3 });
    tl.registerRoot(stage.root);
    const gChain = new MathGraph({
      id: 'g_chain',
      vertices: ['A', 'B'],
      edges: [['A', 'B']],
      layout: 'custom',
      vertexPositions: { A: [0, 0], B: [100, 0] },
    });
    stage.add(gChain);
    gChain.animateLayoutMorph(tl, { A: [100, 0], B: [200, 0] }, { at: 0, duration: 1.0, ease: 'linear' });
    gChain.animateLayoutMorph(tl, { A: [200, 0], B: [300, 0] }, { at: 1.0, duration: 1.0, ease: 'linear' });
    assert.equal(gChain.getVertexPosition('A').x, 0, 'HIGH-2: initial positions untouched before bake');
    tl.bake();
    tl.evaluateFrame(61);
    assert.ok(gChain.getVertexPosition('A').x > 100, `HIGH-2: chained morph teleported back to ${gChain.getVertexPosition('A').x}`);
    tl.evaluateFrame(90);
    assert.ok(Math.abs(gChain.getVertexPosition('A').x - 150) < 1e-6);
    tl.evaluateFrame(0);
    assert.ok(Math.abs(gChain.getVertexPosition('A').x - 0) < 1e-6);
    tl.evaluateFrame(90);
    assert.ok(Math.abs(gChain.getVertexPosition('A').x - 150) < 1e-6);

    // LOW-1a: runMst() on edgeless/1-vertex graph + animateTraversal(tl, mst) is clean no-op
    const gSolo = new MathGraph({ vertices: ['A'], edges: [] });
    const mstSolo = gSolo.runMst();
    assert.deepEqual(mstSolo.steps, []);
    assert.doesNotThrow(() => gSolo.animateTraversal(tl, mstSolo));

    // LOW-1b + LOW-1e: DiGraph self-loop draws arrowhead triangle and pads bounds by edgeWidth
    const dgLoop = new DiGraph({
      vertices: ['A'],
      edges: [['A', 'A']],
      layout: 'custom',
      vertexPositions: { A: [0, 0] },
      edgeWidth: 6,
    });
    const loopGeom = dgLoop._edgeGeometry(dgLoop.edges[0]);
    const loopBounds = dgLoop.getLocalBounds();
    assert.ok(loopBounds.y < loopGeom.cy - loopGeom.loopR - 2, 'LOW-1: self-loop bounds must include edgeWidth padding');
    const { ctx: loopCtx, ops: loopOps } = createRecordingCtx();
    dgLoop.draw(loopCtx);
    const arrowFills = loopOps.filter((o) => o[0] === 'fill');
    assert.ok(arrowFills.length >= 2, 'LOW-1: DiGraph self-loop must fill directional arrowhead in addition to vertex');

    // LOW-1c: animateTraversal(tl, runGreedyColoring()) applies Obsidian-compliant vertexColors seek-invariantly
    const gColor = new MathGraph({
      id: 'g_color',
      vertices: ['A', 'B', 'C'],
      edges: [['A', 'B'], ['B', 'C'], ['C', 'A']],
      layout: 'circular',
    });
    const colRes = gColor.runGreedyColoring();
    const tlCol = new Timeline({ fps: 60, duration: 2 });
    const stageCol = new Stage({ grainOpacity: 0 });
    tlCol.registerRoot(stageCol.root);
    stageCol.add(gColor);
    gColor.animateTraversal(tlCol, colRes, { at: 0, duration: 1.5 });
    tlCol.bake();
    tlCol.evaluateFrame(90);
    assert.ok(gColor.vertexColors.A && gColor.vertexColors.B && gColor.vertexColors.C);
    assert.notEqual(gColor.vertexColors.A, gColor.vertexColors.B);
    assert.notEqual(gColor.vertexColors.B, gColor.vertexColors.C);
    assert.notEqual(gColor.vertexColors.C, gColor.vertexColors.A);
    const colAudit = auditSceneGeometry(stageCol, { frames: [90] });
    assert.equal(colAudit.violations.filter((v) => v.rule === 'accent-budget').length, 0, 'LOW-1: coloring palette must stay <= 2 chromatic hues');
    tlCol.evaluateFrame(0);
    tlCol.evaluateFrame(90);
    assert.ok(gColor.vertexColors.C);

    // LOW-1d: computeLayout('bipartite') handles odd cycles K3 and C5 cleanly without collapsing vertices
    const gC5 = new MathGraph({
      vertices: ['A', 'B', 'C', 'D', 'E'],
      edges: [['A', 'B'], ['B', 'C'], ['C', 'D'], ['D', 'E'], ['E', 'A']],
      layout: 'bipartite',
    });
    const c5Pos = gC5.vertices.map((v) => gC5.getVertexPosition(v));
    for (let i = 0; i < c5Pos.length; i++) {
      for (let j = i + 1; j < c5Pos.length; j++) {
        assert.ok(Math.hypot(c5Pos[i].x - c5Pos[j].x, c5Pos[i].y - c5Pos[j].y) > 20, 'LOW-1: bipartite odd cycle vertices must not collapse');
      }
    }

    // LOW-1f: Two unnamed graphs binding to MatrixNode before stage.add() do not collide updater IDs
    const ug1 = new MathGraph({ vertices: ['A', 'B'], edges: [['A', 'B']] });
    const ug2 = new MathGraph({ vertices: ['A', 'B'], edges: [['A', 'B']] });
    const sharedMat = ug1.toAdjacencyMatrix();
    const b1 = ug1.bindAdjacencyMatrix(sharedMat);
    const b2 = ug2.bindAdjacencyMatrix(sharedMat);
    assert.equal(sharedMat._updaters.length, 2, 'LOW-1: two unnamed graphs must register two distinct updaters');
    b1.dispose();
    assert.equal(sharedMat._updaters.length, 1);
    b2.dispose();
    assert.equal(sharedMat._updaters.length, 0);

    // LOW-6a: runGreedyColoring() throws RangeError on self-loop
    assert.throws(() => dgLoop.runGreedyColoring(), RangeError);

    // LOW-6b: active/visited vertex tint fills derive dynamically from activeColor/visitedColor
    const gTint = new MathGraph({
      vertices: ['A', 'B'],
      edges: [['A', 'B']],
      activeColor: PALETTE.accentCoral,
      visitedColor: PALETTE.accentTeal,
    });
    gTint.vertexStates.A = 'active';
    gTint.vertexStates.B = 'visited';
    const { ctx: tintCtx, ops: tintOps } = createRecordingCtx();
    gTint.draw(tintCtx);
    const fillColors = tintOps.filter((o) => o[0] === 'fill').map((o) => o[2]);
    assert.ok(fillColors.length >= 2);
    assert.ok(!fillColors.includes('#241E0D') && !fillColors.includes('#121D2B'), `LOW-6: tint fills must derive dynamically, got ${fillColors}`);
  });

  it('HIGH-5, MEDIUM-3, MEDIUM-4, MEDIUM-8, LOW-2, LOW-4: GeometryKit scale-relative booleans, bowties, world transforms, Sector & RightAngle', () => {
    // HIGH-5: tiny coordinate scales (1e-5) preserve exact areas in all boolean ops
    const s = 1e-5;
    const sqA = [[0, 0], [s, 0], [s, s], [0, s]];
    const sqB = [[s * 0.5, 0], [s * 1.5, 0], [s * 1.5, s], [s * 0.5, s]];
    const uTiny = booleanUnion(sqA, sqB);
    const iTiny = booleanIntersection(sqA, sqB);
    const dTiny = booleanDifference(sqA, sqB);
    const xTiny = booleanExclusion(sqA, sqB);
    assert.ok(Math.abs(uTiny.meta.booleanArea - 1.5 * s * s) < 1e-13, `HIGH-5 union tiny area mismatch: ${uTiny.meta.booleanArea}`);
    assert.ok(Math.abs(iTiny.meta.booleanArea - 0.5 * s * s) < 1e-13, `HIGH-5 inter tiny area mismatch: ${iTiny.meta.booleanArea}`);
    assert.ok(Math.abs(dTiny.meta.booleanArea - 0.5 * s * s) < 1e-13, `HIGH-5 diff tiny area mismatch: ${dTiny.meta.booleanArea}`);
    assert.ok(Math.abs(xTiny.meta.booleanArea - 1.0 * s * s) < 1e-13, `HIGH-5 xor tiny area mismatch: ${xTiny.meta.booleanArea}`);

    // MEDIUM-3: Cutout with trailing falsy holes preserves opts; all-falsy holes returns clean clone without mutating mainShape.meta
    const plate = VectorPath.rect(0, 0, 100, 100, { meta: { tag: 'orig' } });
    const hole = VectorPath.rect(25, 25, 30, 30);
    const cutTrailing = Cutout(plate, [hole, null, undefined], { id: 'cut_trailing', stroke: PALETTE.inkPure });
    assert.equal(cutTrailing.id, 'cut_trailing');
    assert.equal(cutTrailing.stroke, PALETTE.inkPure);
    assert.ok(Math.abs(cutTrailing.meta.booleanArea - (10000 - 900)) < 1);

    const cutAllFalsy = Cutout(plate, [null, undefined], { id: 'cut_falsy', stroke: PALETTE.accentSlate });
    assert.notEqual(cutAllFalsy, plate);
    assert.equal(cutAllFalsy.id, 'cut_falsy');
    assert.equal(plate.meta.booleanOp, undefined, 'MEDIUM-3: mainShape.meta must NOT be mutated in place');

    // Mixed-scale multi-hole Cutout forwards minFaceArea to intermediate difference steps
    const bigPlate = [[0, 0], [1000, 0], [1000, 1000], [0, 1000]];
    const tinyHole1 = [[100, 100], [100.01, 100], [100.01, 100.01], [100, 100.01]];
    const tinyHole2 = [[200, 200], [200.01, 200], [200.01, 200.01], [200, 200.01]];
    const cutMixed2 = Cutout(bigPlate, [tinyHole1, tinyHole2], { snapTol: 1e-6, minFaceArea: 1e-8 });
    assert.equal(cutMixed2.meta.booleanRings.length, 3, 'HIGH-5/MEDIUM-3: multi-hole Cutout must forward minFaceArea to keep all holes');
    assert.ok(Math.abs((1e6 - cutMixed2.meta.booleanArea) - 0.0002) < 1e-6);

    // MEDIUM-4a: zero-signed-area bowtie polygon enters arrangement and computes exact area
    const bowtie = [[0, 0], [100, 100], [100, 0], [0, 100]];
    assert.equal(Math.abs(polygonSignedArea(bowtie)), 0);
    const bowtieUnion = booleanUnion(bowtie, []);
    assert.ok(Math.abs(bowtieUnion.meta.booleanArea - 5000) < 1, `MEDIUM-4: bowtie area expected 5000, got ${bowtieUnion.meta.booleanArea}`);

    // MEDIUM-4b: VectorPath child inside translated Group retains world transform in booleans
    const grp = new Group({ x: 50, y: 0 });
    const childRect = VectorPath.rect(0, 0, 100, 100);
    grp.add(childRect);
    const worldInter = booleanIntersection(VectorPath.rect(0, 0, 100, 100), childRect);
    assert.ok(Math.abs(worldInter.meta.booleanArea - 5000) < 1, `MEDIUM-4: grouped child world transform area expected 5000, got ${worldInter.meta.booleanArea}`);

    // MEDIUM-8: full-circle Sector (angle = 2π) has zero radial spoke
    const fullDisk = new Sector({ outerRadius: 80, innerRadius: 0, angle: Math.PI * 2, samples: 32 });
    assert.equal(fullDisk.subpathBreaks.length, 1);
    for (const seg of fullDisk.segments) {
      assert.ok(Math.hypot(seg[0].x, seg[0].y) > 79, 'MEDIUM-8: full disk sector must not include (0,0) radial spoke');
    }
    const fullRing = new Sector({ outerRadius: 80, innerRadius: 40, angle: Math.PI * 2, samples: 32 });
    assert.equal(fullRing.subpathBreaks.length, 2, 'MEDIUM-8: full annulus sector must emit 2 subpaths');
    assert.equal(fullRing.fillRule, 'evenodd');

    // LOW-2: RightAngle throws RangeError on collinear rays (0° and 180°)
    assert.throws(() => new RightAngle({ vertex: [0, 0], p1: [50, 0], p2: [100, 0] }), RangeError);
    assert.throws(() => new RightAngle({ vertex: [0, 0], p1: [50, 0], p2: [-50, 0] }), RangeError);

    // LOW-4: Complex polygon with > 24 decoy vertical notches (many slabs) still classifies face accurately
    const outerPoly = [[0, 0], [200, 0], [200, 200], [0, 200]];
    const holesMany = [];
    for (let i = 0; i < 14; i++) {
      const y = 5 + i * 13;
      holesMany.push([[10, y], [190, y], [190, y + 6], [10, y + 6]]);
    }
    const slotted = Cutout(outerPoly, holesMany);
    const expectedSlottedArea = 200 * 200 - 14 * 180 * 6;
    assert.ok(Math.abs(slotted.meta.booleanArea - expectedSlottedArea) < 2, `LOW-4: expected ${expectedSlottedArea}, got ${slotted.meta.booleanArea}`);
  });

  it('HIGH-3, MEDIUM-1, MEDIUM-2, MEDIUM-10, MEDIUM-11, MEDIUM-12, LOW-5: CalculusKit hardening', () => {
    // HIGH-3: FourierEpicycles respects VectorPath transforms (x, y, scaleX, scaleY, rotation)
    const shiftedPoly = new RegularPolygon({ n: 4, radius: 40, x: 120, y: -60, scaleX: 2, scaleY: 2 });
    const epiTransformed = new FourierEpicycles({ path: shiftedPoly, maxHarmonics: 16 });
    const dc = epiTransformed.getHarmonics()[0];
    assert.equal(dc.freq, 0, 'MEDIUM-12: DC harmonic must be at index 0');
    assert.ok(Math.hypot(dc.re - 120, dc.im - (-60)) < 1, `HIGH-3: expected DC ~(120,-60), got (${dc.re},${dc.im})`);
    const bTrans = epiTransformed.getLocalBounds();
    assert.ok(bTrans.width > 140, `HIGH-3: scaled VectorPath epicycles must reflect scale=2, got width=${bTrans.width}`);

    const epiNoTrans = new FourierEpicycles({ path: shiftedPoly, maxHarmonics: 16, applyTransform: false });
    const dcRaw = epiNoTrans.getHarmonics()[0];
    assert.ok(Math.hypot(dcRaw.re, dcRaw.im) < 1, 'HIGH-3: applyTransform:false must ignore VectorPath offset');

    // MEDIUM-12: off-center contour with large radius still puts freq=0 at index 0, numHarmonics=1 centered at centroid
    const offPts = Array.from({ length: 64 }, (_, i) => {
      const a = (Math.PI * 2 * i) / 64;
      return { x: 40 + 120 * Math.cos(a), y: -30 + 120 * Math.sin(a) };
    });
    const epiOff = new FourierEpicycles({ points: offPts, maxHarmonics: 16, numHarmonics: 1 });
    const hList = epiOff.getHarmonics();
    assert.equal(hList[0].freq, 0);
    assert.ok(hList.slice(1).every((h) => h.freq !== 0), 'MEDIUM-12: no mid-chain DC arm allowed');
    const tip1 = epiOff.getTipPosition(0.37);
    assert.ok(Math.hypot(tip1.x - 40, tip1.y - (-30)) < 1e-6, `MEDIUM-12: numHarmonics=1 must sit at DC centroid (40,-30), got (${tip1.x},${tip1.y})`);

    // MEDIUM-1: log-scale Axes SecantSlopeGroup draws pixel-space line strictly through p0 and p1
    const logAx = new Axes({ width: 600, height: 400, xRange: [1, 1000], yRange: [1, 1000], xScale: 'log', yScale: 'log' });
    const logSec = new SecantSlopeGroup({ axes: logAx, fn: (x) => 2 * x + 5, x0: 2, dx: 48, showSlopeLabel: true });
    const logGeom = logSec._computeSecantLinePixels();
    assert.ok(logGeom, 'MEDIUM-1: log-scale secant line must compute valid geometry');
    const distToSegLine = (pt, a, b) => {
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      return Math.abs((pt.x - a.x) * dy - (pt.y - a.y) * dx) / Math.hypot(dx, dy);
    };
    assert.ok(distToSegLine({ x: logGeom.p0.px, y: logGeom.p0.py }, logGeom.a, logGeom.b) < 1e-6, 'MEDIUM-1: log line must pass through p0');
    assert.ok(distToSegLine({ x: logGeom.p1.px, y: logGeom.p1.py }, logGeom.a, logGeom.b) < 1e-6, 'MEDIUM-1: log line must pass through p1');

    // Semi-log X tangent limit (dx = 0) with lineLength spans log-X pixel extent cleanly
    const semiLogAx = new Axes({ width: 600, height: 400, xRange: [1, 1000], yRange: [0, 20], xScale: 'log', yScale: 'linear' });
    const semiLogTan = new SecantSlopeGroup({ axes: semiLogAx, fn: (x) => Math.log10(x) * 5, x0: 10, dx: 0, lineLength: 4 });
    const semiLogGeom = semiLogTan._computeSecantLinePixels();
    assert.ok(semiLogGeom, 'MEDIUM-1: semi-log X dx=0 tangent must compute valid geometry');
    assert.ok(
      Math.hypot(semiLogGeom.b.x - semiLogGeom.a.x, semiLogGeom.b.y - semiLogGeom.a.y) > 25,
      'MEDIUM-1: semi-log X lineLength must use log-space pixel span',
    );

    // MEDIUM-2 & MEDIUM-11: slope-label pill rect included in bounds; clamped inside axes top; non-finite fn degrades cleanly; out-of-range p1 clipped
    const axLin = new Axes({ width: 600, height: 400, xRange: [-3, 4, 1], yRange: [-2, 10, 2] });
    const topSec = new SecantSlopeGroup({ axes: axLin, fn: () => 9.8, x0: 0, dx: 1, showSlopeLabel: true });
    const topGeom = topSec._computeSecantLinePixels();
    const topPill = topSec._computeSlopeLabelRect(topGeom);
    assert.ok(
      topPill.my - topPill.pillH * 0.5 >= topGeom.rect.minY - 1e-6,
      'MEDIUM-2: top slope pill must stay clamped inside axes rect.minY',
    );
    const steepSec = new SecantSlopeGroup({ axes: axLin, fn: (x) => 500 * x, x0: 0, dx: 1e-4, showSlopeLabel: true });
    const steepGeom = steepSec._computeSecantLinePixels();
    const steepPill = steepSec._computeSlopeLabelRect(steepGeom);
    const steepBounds = steepSec.getLocalBounds();
    assert.ok(steepBounds.x <= steepPill.mx - steepPill.pillW * 0.5 + 1e-6, 'MEDIUM-2: bounds must enclose pill left');
    assert.ok(steepBounds.x + steepBounds.width >= steepPill.mx + steepPill.pillW * 0.5 - 1e-6, 'MEDIUM-2: bounds must enclose pill right');

    const asymSec = new SecantSlopeGroup({ axes: axLin, fn: (x) => 1 / x, x0: 0, dx: 0.5, showSlopeLabel: true });
    assert.equal(asymSec._computeSecantLinePixels(), null, 'MEDIUM-11: asymptote must degrade cleanly to null');
    assert.deepEqual(asymSec.getLocalBounds(), { x: 0, y: 0, width: 0, height: 0 });
    const { ctx: asymCtx } = createRecordingCtx();
    assert.doesNotThrow(() => asymSec.draw(asymCtx));

    const wildSec = new SecantSlopeGroup({ axes: axLin, fn: (x) => x * x, x0: 2, dx: 10, showDeltaTriangle: true, showSlopeLabel: true });
    const wildBounds = wildSec.getLocalBounds();
    assert.ok(wildBounds.width <= 660 && wildBounds.height <= 460, `MEDIUM-11: out-of-range p1 must not blow up bounds, got ${wildBounds.width}x${wildBounds.height}`);

    // MEDIUM-10: TaylorApproximation with clipToAxes: false guards non-finite c2p() on log axes
    const logYAx = new Axes({ width: 500, height: 350, xRange: [-2, 2], yRange: [0.1, 10], yScale: 'log' });
    const tayLog = new TaylorApproximation({ axes: logYAx, fn: Math.sin, center: 0, maxOrder: 3, order: 3, clipToAxes: false });
    const logBranches = tayLog._buildBranches();
    for (const br of logBranches) {
      for (const p of br) {
        assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y), 'MEDIUM-10: TaylorApproximation branches must contain only finite points');
      }
    }
    const tayBounds = tayLog.getLocalBounds();
    assert.ok(Number.isFinite(tayBounds.width) && Number.isFinite(tayBounds.height));

    // LOW-5: computeTaylorCoeffs evaluates Math.log at 1e-4 cleanly via up to 14 step-halvings
    const logCoeffs = computeTaylorCoeffs(Math.log, 1e-4, 3);
    assert.ok(Math.abs(logCoeffs[0] - Math.log(1e-4)) < 1e-9);
    assert.ok(Math.abs(logCoeffs[1] - 1e4) / 1e4 < 1e-4, `LOW-5: expected f'(1e-4)=1e4, got ${logCoeffs[1]}`);
    assert.ok(Math.abs(logCoeffs[2] - (-0.5e8)) / 0.5e8 < 1e-3, `LOW-5: expected a2=-0.5e8, got ${logCoeffs[2]}`);
  });

  it('MEDIUM-7, MEDIUM-9, LOW-6: VisualAuditor SampleSpace gating, Angle dot/contrast, momentum x0/angle, Taylor plotLabel & MathGraph e.label', () => {
    // MEDIUM-7a: SampleSpace chromatic gating on divisionProgress
    const st1 = new Stage({ grainOpacity: 0 });
    const spGated = new SampleSpace({ id: 'sp_gated', width: 320, height: 320, divisionProgress: 0 });
    spGated.divideVertically([0.33, 0.33, 0.34], {
      ids: ['A', 'B', 'C'],
      colors: [PALETTE.accentAmber, PALETTE.accentSlate, PALETTE.accentTeal],
      textColors: [PALETTE.accentCoral, null, null],
    });
    st1.add(spGated);
    let rep = auditSceneGeometry(st1, { frames: [0] });
    assert.equal(rep.violations.filter((v) => v.rule === 'accent-budget').length, 0, 'MEDIUM-7: divisionProgress=0 must gate leaf fills & textColors');

    spGated.divisionProgress = 0.2; // > 0.001 (counts 3 leaf fills -> violation), <= 0.25 (textColor still gated)
    rep = auditSceneGeometry(st1, { frames: [0] });
    assert.equal(rep.violations.filter((v) => v.rule === 'accent-budget').length, 1);
    const accents02 = rep.geometryPerFrame[0].accents;
    assert.equal(accents02.length, 3, `MEDIUM-7: expected 3 hues at divP=0.2 (coral textColor gated), got ${accents02}`);

    spGated.divisionProgress = 0.5; // > 0.25 -> coral textColor now counted (4 hues!)
    rep = auditSceneGeometry(st1, { frames: [0] });
    assert.equal(rep.geometryPerFrame[0].accents.length, 4, 'MEDIUM-7: leaf textColor must be counted when divP > 0.25');

    // MEDIUM-7b: Angle with strokeWidth: 0 and dot: true still counts Angle.stroke
    const st2 = new Stage({ grainOpacity: 0 });
    st2.add(
      new Angle({ id: 'a1', vertex: [-200, 0], p1: [-120, 0], p2: [-200, -80], strokeWidth: 0, dot: true, stroke: PALETTE.accentAmber }),
      new Angle({ id: 'a2', vertex: [0, 0], p1: [80, 0], p2: [0, -80], strokeWidth: 0, dot: true, stroke: PALETTE.accentSlate }),
      new Angle({ id: 'a3', vertex: [200, 0], p1: [280, 0], p2: [200, -80], strokeWidth: 0, dot: true, stroke: PALETTE.accentCoral }),
    );
    const repAng = auditSceneGeometry(st2, { frames: [0] });
    assert.equal(repAng.violations.filter((v) => v.rule === 'accent-budget').length, 1, 'MEDIUM-7: Angle.dot with strokeWidth=0 must count Angle.stroke');

    // MEDIUM-7c: auditVisualMomentum tracks 'x0' and 'angle'
    const stMom = new Stage({ grainOpacity: 0 });
    const tlMom = new Timeline({ fps: 60, duration: 10 });
    tlMom.registerRoot(stMom.root);
    const axM = new Axes({ id: 'mom_ax', x: -300, width: 420, height: 300, xRange: [-3, 3], yRange: [-3, 3] });
    const secM = createSecantSlopeGroup(axM, (x) => x * x * 0.2, { id: 'mom_sec', x0: -1.5, dx: 0.8 });
    const nlM = new NumberLine({ id: 'mom_nl', x: 350, length: 300, angle: 0 });
    stMom.add(axM, nlM);
    tlMom.to(secM, { x0: 1.5 }, { at: 0, duration: 5.0 });
    tlMom.to(nlM, { angle: 0.4 }, { at: 5.0, duration: 5.0 });
    tlMom.bake();
    const momRes = auditVisualMomentum(stMom, tlMom);
    assert.ok(momRes.maxStaticHoldSec < 2.0, `MEDIUM-7: x0/angle animations must prevent static hold, got ${momRes.maxStaticHoldSec}s`);

    // MEDIUM-9a: Angle enforces 4.5:1 contrast threshold in auditCanvasPixels (TEXT_CONTRAST_TYPES)
    const cw = 64;
    const ch = 64;
    const rgba = new Uint8ClampedArray(cw * ch * 4);
    for (let i = 0; i < cw * ch; i++) {
      rgba[i * 4] = 6;
      rgba[i * 4 + 1] = 6;
      rgba[i * 4 + 2] = 8;
      rgba[i * 4 + 3] = 255;
    }
    // Draw interior stroke pixel of #646469 (~3.5:1 vs #060608: >= 3.0, < 4.5)
    for (let y = 24; y < 40; y++) {
      for (let x = 24; x < 40; x++) {
        const idx = (y * cw + x) * 4;
        rgba[idx] = 100;
        rgba[idx + 1] = 100;
        rgba[idx + 2] = 105;
      }
    }
    const pxAudit = auditCanvasPixels(
      { width: cw, height: ch, rgbaBuffer: rgba },
      {
        frame: 0,
        nodes: [
          { id: 'ang_c', type: 'Angle', visible: true, opacity: 1, screenBounds: { x: 16, y: 16, width: 32, height: 32 } },
          { id: 'ang_unlabeled', type: 'Angle', hasLabel: false, visible: true, opacity: 1, screenBounds: { x: 16, y: 16, width: 32, height: 32 } },
        ],
      },
    );
    const angContrastErr = pxAudit.violations.find((v) => v.rule === 'contrast' && v.nodeIds.includes('ang_c'));
    assert.ok(angContrastErr && angContrastErr.details.minRequired === 4.5, `MEDIUM-9: labeled/default Angle must enforce 4.5:1 contrast, got ${JSON.stringify(pxAudit.violations)}`);
    const angUnlabeledErr = pxAudit.violations.find((v) => v.rule === 'contrast' && v.nodeIds.includes('ang_unlabeled'));
    assert.equal(angUnlabeledErr, undefined, 'MEDIUM-9: unlabeled Angle at ~3.5:1 must use 3.0:1 graphical threshold');

    // Angle placed on Axes alongside its defining VectorPath rays must not trigger false-positive overlap
    const stAngAx = new Stage({ grainOpacity: 0 });
    const axAng = new Axes({ id: 'ax_ang_ok', width: 500, height: 360, xRange: [-3, 3], yRange: [-2, 2] });
    const angO = axAng.c2p(0, 0);
    const angP1 = axAng.c2p(2, 0);
    const angP2 = axAng.c2p(1, 1.5);
    axAng.add(
      VectorPath.line(angO, angP1, { id: 'ang_r1', stroke: PALETTE.inkPure }),
      VectorPath.line(angO, angP2, { id: 'ang_r2', stroke: PALETTE.inkPure }),
      new Angle({ id: 'ang_on_ax', vertex: angO, p1: angP1, p2: angP2, radius: 48, label: 'θ' }),
    );
    stAngAx.add(axAng);
    const repAngAx = auditSceneGeometry(stAngAx, { frames: [0] });
    assert.equal(repAngAx.violations.filter((v) => v.rule === 'overlap').length, 0, 'MEDIUM-9: Angle on Axes must be exempt vs sibling VectorPath rays');

    // MEDIUM-9b: isPlotLabel TextNode exempt against TaylorApproximation on same Axes
    const stTay = new Stage({ grainOpacity: 0 });
    const axT = new Axes({ id: 'tay_ax', width: 520, height: 340, xRange: [-3, 3], yRange: [-2, 2] });
    const tayT = new TaylorApproximation({ id: 'tay_curve', axes: axT, fn: Math.sin, center: 0, order: 3 });
    const pt = axT.c2p(0, 0);
    const plotLbl = new TextNode({
      id: 'tay_lbl',
      text: 'P_3(x)',
      x: pt.x,
      y: pt.y,
      fontSize: 18,
      color: PALETTE.inkPure,
      meta: { isPlotLabel: true },
    });
    axT.add(tayT, plotLbl);
    stTay.add(axT);
    const repTay = auditSceneGeometry(stTay, { frames: [0] });
    assert.equal(repTay.violations.filter((v) => v.rule === 'overlap').length, 0, 'MEDIUM-9: isPlotLabel TextNode must be exempt vs TaylorApproximation');

    // LOW-6: MathGraph edge e.label counts weightColor even when showWeights is false
    const stMg = new Stage({ grainOpacity: 0 });
    const mgLbl = new MathGraph({
      id: 'mg_elbl',
      vertices: ['A', 'B', 'C'],
      edges: [
        { from: 'A', to: 'B', label: 'e1', color: PALETTE.accentAmber },
        { from: 'B', to: 'C', color: PALETTE.accentSlate },
      ],
      showWeights: false,
      weightColor: PALETTE.accentCoral,
      layout: 'circular',
    });
    stMg.add(mgLbl);
    const repMg = auditSceneGeometry(stMg, { frames: [0] });
    assert.equal(repMg.violations.filter((v) => v.rule === 'accent-budget').length, 1, 'LOW-6: MathGraph weightColor must count when edge has e.label even if showWeights=false');
  });
});

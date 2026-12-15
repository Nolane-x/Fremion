/**
 * W8-M2 / ADR-032 Verification Suite:
 * 1. Complex Arithmetic & ComplexPlane (normalizeComplex, complexAdd..Conj, formatComplexLabel,
 *    COMPLEX_MAPS, n2p/p2n, pole-safe 1/z & Mobius splitting, animateComplexMap chaos-seek invariance,
 *    AlwaysRedraw { attach: false } zero-leak plots)
 * 2. Matrix Helpers & MatrixNode (matrixMultiply, matrixDeterminant, matrixTranspose, matrixTrace,
 *    computeRrefSteps, 6 bracket types, augmentedCol, exact geometry/bounds, animateMatrixDotProduct,
 *    animateMatrixMultiply, chained animateRowOperation chaos-seek invariance)
 * 3. LinearTransformGrid v2, Polar Decomposition, PolarPlane.plotPolarArea & Axes.plotContours
 *    (decomposePolar2x2, interpolateMatrix2x2 polar 180-deg no-collapse, sequential matrices,
 *    monochrome eigenvectors/eigenlines, positive amber & hatched slate negative det area,
 *    custom vectors/regions, plotPolarArea, plotContours 2-hue Obsidian compliance)
 * 4. VisualAuditor integration (ComplexPlane, MatrixNode, LinearTransformGrid v2 chromatic accounting
 *    & >2 accent rejection, real Headless Chrome CDP runVisualAudit with 0 errors across all 3 showcase scenes)
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';

import {
  PALETTE,
  TYPOGRAPHY,
  Stage,
  Timeline,
  Group,
  AlwaysRedraw,
  alwaysRedraw,
  valueTracker,
  VectorPath,
  TextNode,
  TimelineRuler,
  Axes,
  PolarPlane,
  LinearTransformGrid,
  decomposePolar2x2,
  interpolateMatrix2x2,
  normalizeComplex,
  complexAdd,
  complexSub,
  complexMul,
  complexDiv,
  complexPow,
  complexExp,
  complexLog,
  complexSin,
  complexCos,
  complexAbs,
  complexArg,
  complexConj,
  formatComplexLabel,
  COMPLEX_MAPS,
  ComplexPlane,
  matrixMultiply,
  matrixDeterminant,
  matrixTranspose,
  matrixTrace,
  computeRrefSteps,
  MatrixNode,
  animateMatrixDotProduct,
  animateMatrixMultiply,
  animateRowOperation,
  auditSceneGeometry,
  auditVisualMomentum,
  runVisualAudit,
} from '../src/index.js';
import { startStudioServer } from '../src/studio/server.js';
import { withCdpBrowser } from '../src/render/cdp-client.js';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const WAVE1_SCENE = path.join(REPO_ROOT, 'scenes', 'wave1-physics-math', 'scene.js');

function createRecordingCtx(baseAlpha = 1) {
  const ops = [];
  const stack = [];
  const ctx = {
    globalAlpha: baseAlpha,
    strokeStyle: '#FFFFFF',
    fillStyle: '#FFFFFF',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    font: '16px sans-serif',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    save() {
      stack.push({ globalAlpha: this.globalAlpha, strokeStyle: this.strokeStyle, fillStyle: this.fillStyle });
      ops.push(['save']);
    },
    restore() {
      const prev = stack.pop();
      if (prev) {
        this.globalAlpha = prev.globalAlpha;
        this.strokeStyle = prev.strokeStyle;
        this.fillStyle = prev.fillStyle;
      }
      ops.push(['restore']);
    },
    beginPath() { ops.push(['beginPath']); },
    closePath() { ops.push(['closePath']); },
    moveTo(x, y) { ops.push(['moveTo', x, y]); },
    lineTo(x, y) { ops.push(['lineTo', x, y]); },
    quadraticCurveTo(cpx, cpy, x, y) { ops.push(['quadraticCurveTo', cpx, cpy, x, y]); },
    bezierCurveTo(a, b, c, d, e, f) { ops.push(['bezierCurveTo', a, b, c, d, e, f]); },
    arc(x, y, r, s, e) { ops.push(['arc', x, y, r, s, e]); },
    rect(x, y, w, h) { ops.push(['rect', x, y, w, h]); },
    clip() { ops.push(['clip']); },
    stroke() { ops.push(['stroke', this.strokeStyle, this.globalAlpha]); },
    fill() { ops.push(['fill', this.fillStyle, this.globalAlpha]); },
    fillRect(x, y, w, h) { ops.push(['fillRect', x, y, w, h]); },
    fillText(text, x, y) { ops.push(['fillText', text, x, y, this.fillStyle, this.globalAlpha]); },
    setLineDash(arr) { ops.push(['setLineDash', [...arr]]); },
    createRadialGradient() { return { addColorStop() {} }; },
    createLinearGradient() { return { addColorStop() {} }; },
    translate() {},
    rotate() {},
    scale() {},
    transform() {},
    setTransform() {},
  };
  return { ctx, ops };
}

function assertComplexClose(actual, expected, tol = 1e-9, msg = '') {
  assert.ok(
    Math.abs(actual.re - expected.re) <= tol && Math.abs(actual.im - expected.im) <= tol,
    `${msg} expected (${expected.re}, ${expected.im}), got (${actual.re}, ${actual.im})`,
  );
}

function assertMatrixClose(A, B, tol = 1e-9, msg = '') {
  assert.equal(A.length, B.length, `${msg} row count mismatch`);
  for (let r = 0; r < A.length; r++) {
    assert.equal(A[r].length, B[r].length, `${msg} col count mismatch at row ${r}`);
    for (let c = 0; c < A[r].length; c++) {
      assert.ok(
        Math.abs(A[r][c] - B[r][c]) <= tol,
        `${msg} mismatch at [${r}][${c}]: expected ${B[r][c]}, got ${A[r][c]}`,
      );
    }
  }
}

// ============================================================================
// 1. Complex Arithmetic & ComplexPlane
// ============================================================================

describe('W8-M2.1: Complex Arithmetic & ComplexPlane', () => {
  it('normalizeComplex parses numbers, tuples, objects, and complex strings and throws loudly on invalid inputs', () => {
    assert.deepEqual(normalizeComplex(4), { re: 4, im: 0 });
    assert.deepEqual(normalizeComplex(-0), { re: 0, im: 0 });
    assert.deepEqual(normalizeComplex([2, -3]), { re: 2, im: -3 });
    assert.deepEqual(normalizeComplex({ re: 1.5, im: -0.25 }), { re: 1.5, im: -0.25 });
    assert.deepEqual(normalizeComplex('2+3i'), { re: 2, im: 3 });
    assert.deepEqual(normalizeComplex('2 + 3i'), { re: 2, im: 3 });
    assert.deepEqual(normalizeComplex('-i'), { re: 0, im: -1 });
    assert.deepEqual(normalizeComplex('i'), { re: 0, im: 1 });
    assert.deepEqual(normalizeComplex('+i'), { re: 0, im: 1 });
    assert.deepEqual(normalizeComplex('3.5-0.25i'), { re: 3.5, im: -0.25 });
    assert.deepEqual(normalizeComplex('-4'), { re: -4, im: 0 });
    assert.deepEqual(normalizeComplex('0'), { re: 0, im: 0 });

    assert.throws(() => normalizeComplex(null), TypeError);
    assert.throws(() => normalizeComplex(undefined), TypeError);
    assert.throws(() => normalizeComplex({ x: 1, y: 2 }), TypeError);
    assert.throws(() => normalizeComplex(NaN), RangeError);
    assert.throws(() => normalizeComplex(Infinity), RangeError);
    assert.throws(() => normalizeComplex([1]), RangeError);
    assert.throws(() => normalizeComplex([1, NaN]), RangeError);
    assert.throws(() => normalizeComplex(''), RangeError);
    assert.throws(() => normalizeComplex('2 3i'), RangeError);
    assert.throws(() => normalizeComplex('abc'), RangeError);
    assert.throws(() => normalizeComplex('2++3i'), RangeError);
  });

  it('complexAdd..complexConj, formatComplexLabel & COMPLEX_MAPS satisfy exact identities and edge cases', () => {
    assert.deepEqual(complexAdd('2+3i', '1-5i'), { re: 3, im: -2 });
    assert.deepEqual(complexSub('2+3i', '2+3i'), { re: 0, im: 0 });
    assert.deepEqual(complexMul('2+3i', '4-5i'), { re: 23, im: 2 });
    assertComplexClose(complexDiv('23+2i', '4-5i'), { re: 2, im: 3 });
    assert.throws(() => complexDiv('1+i', 0), RangeError);

    assert.deepEqual(complexPow('i', 2), { re: -1, im: 0 });
    assert.deepEqual(complexPow('i', 3), { re: 0, im: -1 });
    assert.deepEqual(complexPow('2+3i', 0), { re: 1, im: 0 });
    assertComplexClose(complexPow('2+0i', -2), { re: 0.25, im: 0 });
    assertComplexClose(complexPow({ re: 0, im: 1 }, 0.5), { re: Math.SQRT1_2, im: Math.SQRT1_2 });
    assert.throws(() => complexPow(0, -1), RangeError);

    // Euler identity: e^(i*pi) + 1 = 0
    assertComplexClose(complexExp({ re: 0, im: Math.PI }), { re: -1, im: 0 }, 1e-12);
    assertComplexClose(complexLog({ re: -1, im: 0 }), { re: 0, im: Math.PI }, 1e-12);
    assert.throws(() => complexLog(0), RangeError);

    // sin^2(z) + cos^2(z) = 1
    const z = { re: 1.2, im: -0.7 };
    const s = complexSin(z);
    const c = complexCos(z);
    assertComplexClose(complexAdd(complexMul(s, s), complexMul(c, c)), { re: 1, im: 0 }, 1e-11);

    assert.equal(complexAbs('3+4i'), 5);
    assert.ok(Math.abs(complexArg('1+i') - Math.PI / 4) < 1e-12);
    assert.deepEqual(complexConj('2-3i'), { re: 2, im: 3 });

    // formatComplexLabel NFC & -0 normalization
    assert.equal(formatComplexLabel({ re: 2, im: 3 }), '2 + 3i');
    assert.equal(formatComplexLabel({ re: 0, im: -1 }), '-i');
    assert.equal(formatComplexLabel({ re: 0, im: 1 }), 'i');
    assert.equal(formatComplexLabel({ re: -0, im: -0 }), '0');
    assert.equal(formatComplexLabel({ re: 1.5, im: -0.5 }), '1.5 - 0.5i');
    assert.equal(formatComplexLabel({ re: 2, im: -1 }), '2 - i');

    // COMPLEX_MAPS
    assertComplexClose(COMPLEX_MAPS.square('1+i'), { re: 0, im: 2 });
    assertComplexClose(COMPLEX_MAPS.cube('i'), { re: 0, im: -1 });
    assertComplexClose(COMPLEX_MAPS.reciprocal('1+i'), { re: 0.5, im: -0.5 });
    assert.ok(Number.isNaN(COMPLEX_MAPS.reciprocal(0).re));
    assertComplexClose(COMPLEX_MAPS.joukowsky('1+0i'), { re: 2, im: 0 });
    assert.ok(Number.isNaN(COMPLEX_MAPS.joukowsky(0).re));

    const mob = COMPLEX_MAPS.mobius(1, 0, 1, -1); // z / (z - 1) has pole at z = 1
    assertComplexClose(mob('2+0i'), { re: 2, im: 0 });
    assert.ok(Number.isNaN(mob(1).re));
    assert.throws(() => COMPLEX_MAPS.mobius(1, 2, 2, 4), RangeError); // ad - bc = 0
  });

  it('ComplexPlane handles n2p/p2n, imaginary ticks, pole-safe 1/z & Mobius warping, AlwaysRedraw {attach:false}, and chaos-seek', () => {
    assert.throws(() => new ComplexPlane({ complexMapFn: 'unknown_map' }), RangeError);
    assert.throws(() => new ComplexPlane({ gridSubdivisions: 2 }), RangeError);
    assert.throws(() => new ComplexPlane({ poleThreshold: 0 }), RangeError);
    assert.throws(() => new ComplexPlane({ maxMappedRadius: -5 }), RangeError);
    assert.throws(() => new ComplexPlane({ polarRadiusStep: 0 }), RangeError);

    const cp = new ComplexPlane({
      width: 640,
      height: 480,
      xRange: [-4, 4, 1],
      yRange: [-3, 3, 1],
      showPolarGrid: true,
    });
    const pt = cp.n2p('2+1.5i');
    const back = cp.p2n(pt.x, pt.y);
    assertComplexClose(back, { re: 2, im: 1.5 }, 1e-9);
    assert.deepEqual(cp.numberToPoint('2+1.5i'), pt);
    assert.deepEqual(cp.pointToNumber(pt.x, pt.y), back);

    // Default imaginary y-axis ticks
    const { ctx: tCtx, ops: tOps } = createRecordingCtx();
    cp.draw(tCtx);
    assert.ok(tOps.some((o) => o[0] === 'fillText' && o[1] === '2i'));
    assert.ok(tOps.some((o) => o[0] === 'fillText' && o[1] === '-i'));

    // Pole-safe 1/z and Mobius warping produce zero NaN/Infinity draw calls and split across poles
    const polePlane = new ComplexPlane({
      width: 600,
      height: 440,
      xRange: [-3, 3, 1],
      yRange: [-2, 2, 1],
      complexMapFn: 'reciprocal',
      mapProgress: 1,
      gridSubdivisions: 48,
    });
    assert.equal(polePlane.mapComplexPoint(0), null);
    const { ctx: pCtx, ops: pOps } = createRecordingCtx();
    polePlane.draw(pCtx);
    for (const op of pOps) {
      if (op[0] === 'moveTo' || op[0] === 'lineTo') {
        assert.ok(Number.isFinite(op[1]) && Number.isFinite(op[2]), `Pole warp emitted non-finite coord: ${JSON.stringify(op)}`);
      }
    }
    // Line through pole z(t) = t + 0i for t in [-2, 2] must split into >= 2 subpaths!
    const poleCurve = polePlane.plotComplexCurve((t) => ({ re: t, im: 0 }), {
      tRange: [-2, 2],
      samples: 120,
      attach: false,
    });
    assert.ok(poleCurve instanceof VectorPath);
    assert.ok(poleCurve.subpathBreaks.length >= 2, `1/z through pole must split curve, got ${poleCurve.subpathBreaks.length} subpath(s)`);
    assert.equal(polePlane.children.length, 0, '{ attach: false } must not attach to ComplexPlane');

    // AlwaysRedraw zero-leak with plotComplexCurve / plotComplexPoints / drawComplexVector { attach: false }
    const stage = new Stage({ grainOpacity: 0 });
    const tl = new Timeline({ fps: 60, duration: 4 });
    tl.registerRoot(stage.root);
    const animPlane = new ComplexPlane({
      id: 'cp_chaos',
      width: 600,
      height: 440,
      xRange: [-3, 3, 1],
      yRange: [-2, 2, 1],
    });
    const tSig = valueTracker(0);
    tSig.animateTo(tl, 1, { at: 0, duration: 3, ease: 'linear' });
    animPlane.animateComplexMap(tl, 'square', { at: 0.5, duration: 1.5, ease: 'power2.inOut' });
    animPlane.animateComplexMap(tl, COMPLEX_MAPS.mobius(1, 1, 1, -1), { at: 2.0, duration: 1.2, ease: 'linear' });

    const dynOverlay = alwaysRedraw(() => {
      const grp = new Group();
      grp.add(
        animPlane.plotComplexCurve((u) => ({ re: Math.cos(u), im: Math.sin(u) }), {
          tRange: [0, Math.PI * 2],
          samples: 48,
          attach: false,
        }),
        animPlane.plotComplexPoints(['1+0i', '0+1i'], { attach: false }),
        animPlane.drawComplexVector({ re: Math.cos(tSig.value), im: Math.sin(tSig.value) }, {
          showAngleArc: true,
          attach: false,
        }),
      );
      return grp;
    });
    stage.add(animPlane, dynOverlay);
    tl.bake();

    const snapAt = (f) => {
      tl.evaluateFrame(f);
      const { ctx, ops } = createRecordingCtx();
      stage.renderFrame(ctx, f / 60, { frame: f });
      return {
        mapProgress: animPlane.mapProgress,
        hasMapFn: animPlane.complexMapFn !== null,
        mappedZ: animPlane.mapComplexPoint('1+1i'),
        planeChildren: animPlane.children.length,
        opCount: ops.length,
      };
    };

    const s0A = snapAt(0);
    const s200A = snapAt(200);
    const s50A = snapAt(50);
    const s200B = snapAt(200);
    const s0B = snapAt(0);
    const s50B = snapAt(50);

    assert.deepEqual(s0A, s0B, 'ComplexPlane chaos-seek frame 0 mismatch');
    assert.deepEqual(s50A, s50B, 'ComplexPlane chaos-seek frame 50 mismatch');
    assert.deepEqual(s200A, s200B, 'ComplexPlane chaos-seek frame 200 mismatch');
    assert.equal(s0A.hasMapFn, false, 'Seeking back to frame 0 must restore complexMapFn = null');
    assert.equal(s200A.planeChildren, 0, 'AlwaysRedraw { attach: false } must keep ComplexPlane child count at 0');
  });
});

// ============================================================================
// 2. Matrix Helpers & MatrixNode
// ============================================================================

describe('W8-M2.2: Matrix Helpers, MatrixNode & Chained RREF Seek Invariance', () => {
  it('matrixMultiply, matrixDeterminant, matrixTranspose, matrixTrace & computeRrefSteps are exact and validated', () => {
    const A = [[1, 2, 3], [4, 5, 6]];
    const B = [[7, 8], [9, 10], [11, 12]];
    assert.deepEqual(matrixMultiply(A, B), [[58, 64], [139, 154]]);
    assert.deepEqual(matrixTranspose(A), [[1, 4], [2, 5], [3, 6]]);

    const M3 = [[2, -1, 0], [-1, 2, -1], [0, -1, 2]];
    assert.ok(Math.abs(matrixDeterminant(M3) - 4) < 1e-11);
    assert.equal(matrixTrace(M3), 6);
    assert.equal(matrixDeterminant([[1, 2], [2, 4]]), 0);
    assert.equal(Object.is(matrixDeterminant([[0, 0], [0, 0]]), -0), false);

    // RREF on augmented 3x4 linear system:
    //   0x + 2y + 1z = 4
    //   1x + 1y + 2z = 7
    //   2x + 1y + 1z = 7  => unique solution x=2, y=1, z=2 (requires row swap!)
    const sys = [
      [0, 2, 1, 4],
      [1, 1, 2, 7],
      [2, 1, 1, 7],
    ];
    const rrefRes = computeRrefSteps(sys, { augmentedCol: 3 });
    assert.equal(rrefRes.rank, 3);
    assert.equal(rrefRes.pivots.length, 3);
    assert.ok(rrefRes.steps.some((s) => s.type === 'swap'), 'System with leading 0 should emit swap step');
    assertMatrixClose(rrefRes.rref, [
      [1, 0, 0, 2],
      [0, 1, 0, 1],
      [0, 0, 1, 2],
    ], 1e-9);

    // Validation errors
    assert.throws(() => matrixMultiply([[1, 2]], [[1, 2]]), RangeError);
    assert.throws(() => matrixMultiply([], [[1]]), RangeError);
    assert.throws(() => matrixMultiply('bad', [[1]]), TypeError);
    assert.throws(() => matrixDeterminant([[1, 2, 3], [4, 5, 6]]), RangeError);
    assert.throws(() => matrixTrace([[1, 2, 3], [4, 5, 6]]), RangeError);
    assert.throws(() => computeRrefSteps([[1, NaN]]), RangeError);
  });

  it('MatrixNode validates options, renders all 6 bracket types, reports exact bounds/queries, and normalizes NFC', () => {
    assert.throws(() => new MatrixNode({ rows: [] }), RangeError);
    assert.throws(() => new MatrixNode({ rows: [[1, 2], [3]] }), RangeError);
    assert.throws(() => new MatrixNode({ rows: [[1, NaN]] }), RangeError);
    assert.throws(() => new MatrixNode({ rows: [[1, 2]], bracketType: 'angle' }), RangeError);
    assert.throws(() => new MatrixNode({ rows: [[1, 2]], augmentedCol: 2 }), RangeError);
    assert.throws(() => new MatrixNode({ rows: [[1, 2]], cellWidth: 10 }), RangeError);

    for (const bt of ['square', 'round', 'pipes', 'double-pipes', 'curly', 'none']) {
      const m = new MatrixNode({
        rows: [[1, 2], [3, 4]],
        bracketType: bt,
        rowLabels: ['Hàng 1', 'Hàng 2'],
        colLabels: ['Cột 1', 'Cột 2'],
      });
      const { ctx, ops } = createRecordingCtx(0.8);
      m.draw(ctx);
      assert.ok(ops.some((o) => o[0] === 'fillText' && o[1] === '4'));
      assert.equal(m.getDeterminant(), -2);
    }

    const mat = new MatrixNode({
      x: 100,
      y: -50,
      rows: [[1, 2, 5], [3, 4, 6]],
      augmentedCol: 2,
      rowLabels: ['Ha\u0300ng 1', 'Ha\u0300ng 2'], // NFD -> NFC
    });
    assert.equal(mat.rowLabels[0], 'Hàng 1');
    const bb = mat.getBracketsBounds();
    const lb = mat.getLocalBounds();
    assert.ok(lb.width > bb.width, 'rowLabels must expand getLocalBounds()');
    assert.equal(mat.getEntries().length, 6);
    assert.equal(mat.getRows().length, 2);
    assert.equal(mat.getColumns().length, 3);

    const cLocal = mat.getCellCenter(1, 2);
    const cWorld = mat.getCellWorldCenter(1, 2);
    assert.ok(Math.abs(cWorld.x - (cLocal.x + 100)) < 1e-9);
    assert.ok(Math.abs(cWorld.y - (cLocal.y - 50)) < 1e-9);

    const rb = mat.getRowBounds(0);
    const cb = mat.getColumnBounds(1);
    assert.ok(rb.width > 0 && rb.height > 0);
    assert.ok(cb.width > 0 && cb.height > 0);

    const cloned = mat.cloneEntries();
    cloned[0][0] = 999;
    assert.equal(mat.rows[0][0], 1);
  });

  it('animateMatrixDotProduct & chained animateRowOperation (all RREF steps) are 100% chaos-seek invariant', () => {
    const stage = new Stage({ grainOpacity: 0 });
    const tl = new Timeline({ fps: 60, duration: 8 });
    tl.registerRoot(stage.root);

    const matA = new MatrixNode({ id: 'mA', x: -300, y: -150, rows: [[1, 2], [3, 4]] });
    const matB = new MatrixNode({ id: 'mB', x: 0, y: -150, rows: [[2, 0], [1, 2]] });
    const matOut = new MatrixNode({ id: 'mC', x: 300, y: -150, rows: [[0, 0], [0, 0]] });
    const wrongOut = new MatrixNode({ id: 'mBad', rows: [[0, 0, 0]] });

    assert.throws(() => animateMatrixDotProduct(tl, matA, matB, wrongOut), RangeError);
    animateMatrixMultiply(tl, matA, matB, matOut, { at: 0.2, duration: 1.6, sfx: 'tick' });

    const sys = [
      [0, 2, 1, 4],
      [1, 1, 2, 6],
      [2, 1, 1, 7],
    ];
    const { rref, steps } = computeRrefSteps(sys, { augmentedCol: 3 });
    const matRref = new MatrixNode({ id: 'mRref', x: 0, y: 180, rows: sys, augmentedCol: 3 });

    assert.throws(() => animateRowOperation(tl, matRref, { type: 'unknown' }), RangeError);
    assert.throws(() => animateRowOperation(tl, matRref, { type: 'add', srcRow: 1, dstRow: 1, factor: 2 }), RangeError);

    let cursor = 2.0;
    for (const step of steps) {
      animateRowOperation(tl, matRref, step, { at: cursor, duration: 0.5 });
      cursor += 0.55;
    }

    stage.add(matA, matB, matOut, matRref);
    tl.bake();

    const snap = (f) => {
      tl.evaluateFrame(f);
      return {
        outRows: matOut.cloneEntries(),
        outOps: matOut.cellOpacities ? matOut.cellOpacities.map((r) => [...r]) : null,
        rrefRows: matRref.cloneEntries(),
        rrefYOff: [...matRref.rowYOffsets],
        rrefXOff: [...matRref.rowXOffsets],
        rrefHL: matRref.rowHighlights.map((h) => ({ row: h.row, color: h.color })),
      };
    };

    const endFrame = Math.ceil((cursor + 0.5) * 60);
    const f0A = snap(0);
    const fEndA = snap(endFrame);
    const fMidA = snap(135); // mid first swap!
    const fDotMidA = snap(60); // mid dot-product sweep!
    const fEndB = snap(endFrame);
    const f0B = snap(0);
    const fMidB = snap(135);
    const fDotMidB = snap(60);

    assert.deepEqual(f0A, f0B, 'Matrix chaos-seek frame 0 mismatch');
    assert.deepEqual(fDotMidA, fDotMidB, 'Matrix dot-product mid-seek mismatch');
    assert.deepEqual(fMidA, fMidB, 'Matrix RREF mid-swap seek mismatch');
    assert.deepEqual(fEndA, fEndB, 'Matrix RREF end seek mismatch');

    // Verify exact final math results
    assert.deepEqual(fEndA.outRows, [[4, 4], [10, 8]]);
    assertMatrixClose(fEndA.rrefRows, rref, 1e-9);
    assert.deepEqual(fEndA.rrefYOff, [0, 0, 0]);
    assert.deepEqual(fEndA.rrefHL, []);
    // Frame 0 restored initial system cleanly
    assertMatrixClose(f0A.rrefRows, sys, 1e-9);
    // Mid-swap had non-zero horizontal/vertical offset
    assert.ok(fMidA.rrefYOff.some((v) => Math.abs(v) > 1), 'Mid-swap must animate rowYOffsets');
    assert.ok(fMidA.rrefXOff.some((v) => Math.abs(v) > 1), 'Mid-swap must animate rowXOffsets');
  });
});

// ============================================================================
// 3. LinearTransformGrid v2, Polar Decomposition, plotPolarArea & plotContours
// ============================================================================

describe('W8-M2.3: Polar Decomposition, LinearTransformGrid v2, plotPolarArea & plotContours', () => {
  it('decomposePolar2x2 & interpolateMatrix2x2 handle general, 180-deg rotation, negative-det, and singular matrices', () => {
    const testCases = [
      [2, 1, 0, 1],
      [-1, 0, 0, -1], // 180-deg rotation R(pi)
      [0, -2, 3, 0],
      [1.5, 0.8, -0.4, 1.2],
      [1, 0, 0, -1], // negative det reflection
    ];
    for (const M of testCases) {
      const { R, S, det, orientation } = decomposePolar2x2(M);
      const recon = [
        R[0] * S[0] + R[1] * S[2],
        R[0] * S[1] + R[1] * S[3],
        R[2] * S[0] + R[3] * S[2],
        R[2] * S[1] + R[3] * S[3],
      ];
      for (let i = 0; i < 4; i++) {
        assert.ok(Math.abs(recon[i] - M[i]) < 1e-10, `Polar recon failed for [${M}]: got [${recon}]`);
      }
      // S must be symmetric
      assert.ok(Math.abs(S[1] - S[2]) < 1e-10, `S must be symmetric, got [${S}]`);
      // R must be orthogonal (R^T R = I)
      const rtr00 = R[0] * R[0] + R[2] * R[2];
      const rtr11 = R[1] * R[1] + R[3] * R[3];
      const rtr01 = R[0] * R[1] + R[2] * R[3];
      assert.ok(Math.abs(rtr00 - 1) < 1e-10 && Math.abs(rtr11 - 1) < 1e-10 && Math.abs(rtr01) < 1e-10);
      assert.equal(orientation, det > 0 ? 'positive' : 'negative');
    }

    const sing = decomposePolar2x2([1, 2, 2, 4]);
    assert.equal(sing.orientation, 'singular');
    assert.equal(sing.det, 0);

    // 180-deg rotation via polar interpolation must NEVER collapse to zero matrix at p = 0.5!
    const midLin = interpolateMatrix2x2([1, 0, 0, 1], [-1, 0, 0, -1], 0.5, 'linear');
    assert.deepEqual(midLin, [0, 0, 0, 0]);
    const midPol = interpolateMatrix2x2([1, 0, 0, 1], [-1, 0, 0, -1], 0.5, 'polar');
    const detMid = midPol[0] * midPol[3] - midPol[1] * midPol[2];
    assert.ok(Math.abs(detMid - 1) < 1e-10, `Polar 180-deg midpoint det must be +1, got ${detMid}`);

    // Orientation-reversing polar fallback must never produce NaNs
    const negMid = interpolateMatrix2x2([1, 0, 0, 1], [1, 0, 0, -1], 0.5, 'polar');
    assert.ok(negMid.every(Number.isFinite));

    assert.throws(() => interpolateMatrix2x2([1, 0, 0, 1], [2, 0, 0, 2], 0.5, 'cubic'), RangeError);
  });

  it('LinearTransformGrid v2 supports sequential matrices, eigenvectors, negative-det hatch, and custom vectors/regions', () => {
    const M1 = [0, -1, 1, 0]; // 90 deg rot
    const M2 = [2, 0, 0, 1];  // x-stretch
    const ltg = new LinearTransformGrid({
      matrices: [M1, M2],
      interpolation: 'polar',
      showEigenvectors: true,
      showDeterminantArea: true,
      showDeterminantLabel: true,
      vectors: [{ x: 1, y: 1, label: 'v' }],
      regions: [{ points: [[0, 0], [1, 0], [0.5, 1]], fill: 'rgba(245, 245, 247, 0.12)', stroke: PALETTE.ink }],
      progress: 0.5,
    });
    ltg.addVector({ x: -1, y: 0.5, label: 'w' });
    ltg.addRegion({ points: [[-1, -1], [0, -1], [0, 0]], stroke: PALETTE.inkMuted });

    // At p=0.5 we completed stage 1 (M1)
    const mHalf = ltg.getActiveMatrix(0.5);
    assert.ok(Math.abs(mHalf[0] - 0) < 1e-9 && Math.abs(mHalf[1] - (-1)) < 1e-9 && Math.abs(mHalf[2] - 1) < 1e-9);
    // At p=1.0 we have M2 * M1 = [0, -2, 1, 0]
    const mFull = ltg.getActiveMatrix(1.0);
    assert.ok(Math.abs(mFull[1] - (-2)) < 1e-9 && Math.abs(mFull[2] - 1) < 1e-9);
    assert.ok(Math.abs(ltg.getDeterminant(1.0) - 2) < 1e-9);

    // Negative determinant grid uses hatched slate parallelogram (strictly <= 2 chromatic hues!)
    const negGrid = new LinearTransformGrid({
      matrix: [[1.5, 0.5], [0.3, -1.0]],
      showEigenvectors: true,
      showDeterminantArea: true,
      showDeterminantLabel: true,
      progress: 1,
    });
    assert.ok(negGrid.getDeterminant() < 0);
    const modes = negGrid.getEigenmodes();
    assert.equal(modes.kind, 'real');
    assert.equal(modes.eigenvectors.length, 2);

    const { ctx, ops } = createRecordingCtx();
    negGrid.draw(ctx);
    assert.ok(ops.some((o) => o[0] === 'fillText' && String(o[1]).startsWith('det = -')));
    assert.ok(ops.some((o) => o[0] === 'setLineDash' && o[1][0] === 7), 'Eigenlines should draw dashed');
  });

  it('PolarPlane.plotPolarArea & Axes.plotContours support { attach: false } and stay within Obsidian <= 2 accents', () => {
    const polar = new PolarPlane({ radius: 200, rMax: 4 });
    assert.throws(() => polar.plotPolarArea('not-fn'), TypeError);
    assert.throws(() => polar.plotPolarArea(() => 1, { thetaRange: [2, 1] }), RangeError);

    const wedge = polar.plotPolarArea((th) => 2 + Math.cos(th), {
      rInnerFn: () => 0.5,
      thetaRange: [0, Math.PI],
      samples: 90,
      attach: false,
    });
    assert.ok(wedge instanceof VectorPath);
    assert.equal(wedge.closedSubpaths[0], true);
    assert.equal(polar.children.length, 0, 'plotPolarArea { attach: false } must not attach');

    const attached = polar.plotPolarArea((th) => 1.5 * (1 + Math.cos(th)), { samples: 90 });
    assert.equal(polar.children.length, 1);
    assert.equal(polar.children[0], attached);

    // Axes.plotContours
    const ax = new Axes({ width: 600, height: 420, xRange: [-3, 3, 1], yRange: [-2, 2, 1] });
    assert.throws(() => ax.plotContours('bad'), TypeError);
    assert.throws(() => ax.plotContours(() => 0, { levels: [] }), RangeError);
    assert.throws(() => ax.plotContours(() => 0, { levels: 0 }), RangeError);
    assert.throws(() => ax.plotContours(() => 0, { colorScale: 'rainbow' }), RangeError);

    const monoGrp = ax.plotContours((x, y) => x * x + y * y, {
      levels: [0.5, 1.5, 3.0],
      colorScale: 'monochrome',
      showLabels: true,
      attach: false,
    });
    assert.ok(monoGrp instanceof Group);
    assert.equal(ax.children.length, 0, 'plotContours { attach: false } must not attach');
    const paths = monoGrp.children.filter((c) => c instanceof VectorPath);
    const labels = monoGrp.children.filter((c) => c instanceof TextNode);
    assert.equal(paths.length, 3);
    assert.equal(labels.length, 3);
    assert.equal(paths[0].meta.level, 0.5);

    // Cool-warm 2-hue accent ramp must pass auditSceneGeometry with <= 2 chromatic colors!
    const stage = new Stage({ grainOpacity: 0 });
    const tl = new Timeline({ fps: 60, duration: 1 });
    tl.registerRoot(stage.root);
    const axAccent = new Axes({ width: 600, height: 420, xRange: [-3, 3, 1], yRange: [-2, 2, 1] });
    axAccent.plotContours((x, y) => x * x - y * y, { levels: 7, colorScale: 'accent', showLabels: false });
    stage.add(axAccent);
    tl.bake();
    const geom = auditSceneGeometry(stage, tl, [0]);
    const accentErrors = geom.violations.filter((v) => v.rule === 'accent-budget');
    assert.equal(accentErrors.length, 0, `2-hue plotContours must not exceed accent budget: ${JSON.stringify(accentErrors)}`);
  });
});

// ============================================================================
// 4. VisualAuditor Accounting & Real Headless Chrome CDP Showcase Audits
// ============================================================================

describe('W8-M2.4: VisualAuditor Integration & Real Headless Chrome CDP Verification', () => {
  it('VisualAuditor catches >2 chromatic accents inside MatrixNode highlights & ComplexPlane/LinearTransformGrid', () => {
    const stage = new Stage({ grainOpacity: 0 });
    const tl = new Timeline({ fps: 60, duration: 1 });
    tl.registerRoot(stage.root);
    const mat = new MatrixNode({
      id: 'mat_3hue',
      rows: [[1, 2], [3, 4]],
      cellHighlights: [
        { row: 0, col: 0, color: PALETTE.accentAmber },
        { row: 0, col: 1, color: PALETTE.accentSlate },
        { row: 1, col: 1, color: PALETTE.accentCoral },
      ],
    });
    stage.add(mat);
    tl.bake();
    const rep = auditSceneGeometry(stage, tl, [0]);
    const budget = rep.violations.filter((v) => v.rule === 'accent-budget');
    assert.equal(budget.length, 1, 'VisualAuditor must catch 3 chromatic hues inside MatrixNode highlights');

    // Also verify ComplexPlane + MatrixNode clean 2-hue passes with 0 errors
    const stageClean = new Stage({ grainOpacity: 0 });
    const tlClean = new Timeline({ fps: 60, duration: 1 });
    tlClean.registerRoot(stageClean.root);
    const cp = new ComplexPlane({ id: 'cp_clean', x: -340, y: 0, width: 520, height: 400, complexMapFn: 'square', mapProgress: 0.8 });
    const matClean = new MatrixNode({
      id: 'mat_clean',
      x: 340,
      y: 0,
      rows: [[1, 0], [0, 1]],
      rowHighlights: [{ row: 0, color: PALETTE.accentAmber }],
    });
    stageClean.add(cp, matClean);
    tlClean.bake();
    const repClean = auditSceneGeometry(stageClean, tlClean, [0]);
    const errs = repClean.violations.filter((v) => v.severity === 'error');
    assert.equal(errs.length, 0, `Clean ComplexPlane + MatrixNode failed geometry audit: ${JSON.stringify(errs)}`);
  });

  it('W8-M2 adversarial regression checks (complexPow > 2^31, overflow, throwing curves, overshoot easing, stable auto width, column bounds, Map highlights, degenerate det label)', () => {
    // 1. complexPow > 2^31 (no 32-bit signed shift wrap) & overflow guards
    assert.throws(() => complexPow(2, 2 ** 31), RangeError);
    assert.deepEqual(complexPow('i', 2 ** 31 + 1), { re: 0, im: 1 });
    assert.throws(() => complexExp(1000), RangeError);
    assert.throws(() => complexSin({ re: 0, im: 1000 }), RangeError);
    assert.throws(() => complexCos({ re: 0, im: 1000 }), RangeError);
    assert.ok(Number.isNaN(COMPLEX_MAPS.exp(1000).re), 'COMPLEX_MAPS.exp overflow should return NaN for pole-safe splitting');
    assert.throws(() => normalizeComplex([1, 2, 3]), RangeError);
    assert.deepEqual(normalizeComplex('2 \u2212 3i'), { re: 2, im: -3 });

    // 2. ComplexPlane rejects log scales, splits throwing tFn curves & string outputs, and aligns angle arc on non-square aspect
    assert.throws(() => new ComplexPlane({ xScale: 'log', xRange: [1, 10, 1] }), RangeError);
    const cp = new ComplexPlane({ width: 900, height: 300, xRange: [-3, 3, 1], yRange: [-3, 3, 1] });
    const divCurve = cp.plotComplexCurve((t) => complexDiv(1, t), { tRange: [-2, 2], samples: 40, attach: false });
    assert.ok(divCurve.subpathBreaks.length >= 2, 'Throwing tFn pole must split cleanly into >= 2 subpaths');
    const strCurve = cp.plotComplexCurve((t) => `${t.toFixed(2)}+0i`, { tRange: [-1, 1], samples: 10, attach: false });
    assert.ok(strCurve.segments.length > 0, 'String complex outputs from tFn must plot cleanly');
    const vecGrp = cp.drawComplexVector('1+1i', { showAngleArc: true, attach: false });
    const arcPath = vecGrp.children[0];
    const arcEnd = arcPath.segments[arcPath.segments.length - 1][3];
    const origin = cp.c2p(0, 0);
    const tip = cp.c2p(1, 1);
    const shaftAng = Math.atan2(-(tip.y - origin.y), tip.x - origin.x);
    const arcEndAng = Math.atan2(-(arcEnd.y - origin.y), arcEnd.x - origin.x);
    assert.ok(Math.abs(shaftAng - arcEndAng) < 1e-3, `Angle arc must meet non-square pixel shaft (${shaftAng} vs ${arcEndAng})`);

    // 3. computeRrefSteps validates augmentedCol; MatrixNode validates cellOpacities & supports Map/Object cellHighlights
    assert.throws(() => computeRrefSteps([[1, 2], [3, 4]], { augmentedCol: -1 }), RangeError);
    assert.throws(() => computeRrefSteps([[1, 2], [3, 4]], { augmentedCol: 5 }), RangeError);
    assert.throws(() => computeRrefSteps([[1, 2], [3, 4]], { augmentedCol: 'bad' }), TypeError);
    assert.throws(() => new MatrixNode({ rows: [[1, 2]], cellOpacities: [[NaN, 1]] }), RangeError);
    assert.throws(() => new MatrixNode({ rows: [[1, 2]], cellHighlights: 42 }), TypeError);

    const mapMat = new MatrixNode({
      rows: [[1, 2], [3, 4]],
      cellHighlights: new Map([['0,1', { color: PALETTE.accentAmber }]]),
      colHighlights: [{ col: 0 }], // default slate accent
    });
    assert.equal(mapMat.cellHighlights.length, 1);
    assert.equal(mapMat.cellHighlights[0].row, 0);
    assert.equal(mapMat.cellHighlights[0].col, 1);

    // VisualAuditor accounts for default highlight colors (amber + slate) + 3rd coral hue
    const stAud = new Stage({ grainOpacity: 0 });
    const tlAud = new Timeline({ fps: 60, duration: 1 });
    tlAud.registerRoot(stAud.root);
    const defaultHlMat = new MatrixNode({
      id: 'mat_def_hl',
      rows: [[1, 2], [3, 4]],
      rowHighlights: [{ row: 0 }], // implicit amber
      colHighlights: [{ col: 1 }], // implicit slate
      cellHighlights: [{ row: 1, col: 0, color: PALETTE.accentCoral }], // 3rd hue
    });
    stAud.add(defaultHlMat);
    tlAud.bake();
    const audRep = auditSceneGeometry(stAud, tlAud, [0]);
    assert.equal(audRep.violations.filter((v) => v.rule === 'accent-budget').length, 1);

    // 4. MatrixNode getColumnBounds stays positive during mid-swap rowYOffsets
    const swapMat = new MatrixNode({
      rows: [[1, 2], [3, 4], [5, 6]],
      rowYOffsets: [120, 0, -120],
      rowXOffsets: [25, 0, -25],
    });
    const colB = swapMat.getColumnBounds(0);
    assert.ok(colB.height > 0 && colB.width > 0, `getColumnBounds must stay positive mid-swap, got ${JSON.stringify(colB)}`);

    // 5. animateRowOperation with overshoot easing ('back.out') never swaps prematurely & keeps auto width stable
    const stMat = new Stage({ grainOpacity: 0 });
    const tlMat = new Timeline({ fps: 60, duration: 3 });
    tlMat.registerRoot(stMat.root);
    const mSwap = new MatrixNode({ id: 'm_back', rows: [[1, 2], [3, 4]] });
    const mScale = new MatrixNode({ id: 'm_scale_w', rows: [[1, 2], [3, 4]] });
    animateRowOperation(tlMat, mSwap, { type: 'swap', r1: 0, r2: 1 }, { at: 0, duration: 1, ease: 'back.out' });
    animateRowOperation(tlMat, mScale, { type: 'scale', row: 0, factor: 0.5 }, { at: 0, duration: 1 });
    stMat.add(mSwap, mScale);
    tlMat.bake();
    tlMat.evaluateFrame(0);
    const w0 = mScale.getBracketsBounds().width;
    tlMat.evaluateFrame(15);
    const w15 = mScale.getBracketsBounds().width;
    tlMat.evaluateFrame(30);
    assert.deepEqual(mSwap.rows[0], [1, 2], 'back.out swap must not commit row swap prematurely at t=0.5');
    assert.ok(Math.abs(mSwap.rowYOffsets[0]) > 1, 'back.out swap must still animate rowYOffsets at t=0.5');
    tlMat.evaluateFrame(60);
    const w60 = mScale.getBracketsBounds().width;
    assert.deepEqual(mSwap.rows[0], [3, 4], 'back.out swap must commit row swap at t=1.0');
    assert.equal(w0, w15, 'Auto cellWidth must not jitter mid-scale');
    assert.equal(w15, w60, 'Auto cellWidth must stay constant through completion');

    // 6. PolarPlane.plotPolarArea endpoint closure (open spiral includes origin; closed [0,PI] circle skips spurious origin spoke)
    const pol = new PolarPlane({ radius: 200, rMax: 3 });
    const spiral = pol.plotPolarArea((th) => 1 + th / (Math.PI * 2), { thetaRange: [0, Math.PI * 2], samples: 36, attach: false });
    const hasOrigin = spiral.segments.some((seg) => Math.hypot(seg[3].x, seg[3].y) < 1e-6);
    assert.ok(hasOrigin, 'Non-closed full-turn spiral area must close radially through origin');
    const halfCircle = pol.plotPolarArea((th) => 2 * Math.cos(th), { thetaRange: [0, Math.PI], samples: 36, attach: false });
    assert.equal(halfCircle.segments.length, 36, 'Closed [0,PI] circle should not append spurious origin spoke');

    // 7. Axes.plotContours tolerates throwing singularities & LinearTransformGrid offsets degenerate det=0.00 label
    const axSing = new Axes({ width: 400, height: 300, xRange: [-2, 2, 1], yRange: [-2, 2, 1] });
    const singContours = axSing.plotContours((x, y) => {
      if (Math.hypot(x, y) < 0.05) throw new RangeError('pole');
      return x * x + y * y;
    }, { levels: [0.5, 1.5], attach: false });
    assert.equal(singContours.children.length, 2);

    const degGrid = new LinearTransformGrid({
      matrix: [1, 1, 1, 1],
      allowSingular: true,
      showDeterminantArea: true,
      showDeterminantLabel: true,
      progress: 1,
    });
    const { ctx: dCtx, ops: dOps } = createRecordingCtx();
    degGrid.draw(dCtx);
    const detOp = dOps.find((o) => o[0] === 'fillText' && o[1] === 'det = 0.00');
    assert.ok(detOp, 'Degenerate grid must render det = 0.00 label');
    const p00 = degGrid.c2p(0, 0);
    const p10 = degGrid.c2p(1, 1);
    const p11 = degGrid.c2p(2, 2);
    const p01 = degGrid.c2p(1, 1);
    const rawCx = (p00.x + p10.x + p11.x + p01.x) * 0.25;
    const rawCy = (p00.y + p10.y + p11.y + p01.y) * 0.25;
    assert.ok(Math.hypot(detOp[2] - rawCx, detOp[3] - rawCy) >= 20, 'Degenerate det=0.00 label must be offset off collapsed span');
  });

  it('Real Headless Chrome CDP: all 3 W8-M2 showcase scenes pass runVisualAudit with 0 errors and optionally export diagnostic PNGs', async () => {
    const sceneLinear = {
      id: 'w8m2-linear-algebra-showcase',
      width: 1920,
      height: 1080,
      fps: 60,
      durationInFrames: 120,
      setup({ stage, timeline }) {
        const title = new TextNode({
          id: 'lin_title',
          text: 'Đại số Tuyến tính v2 · Đường đồng mức · Diện tích Cực',
          x: 0,
          y: -420,
          fontSize: 30,
          fontWeight: 600,
          color: PALETTE.inkPure,
          align: 'center',
        });

        const unitCircle = [];
        for (let i = 0; i <= 48; i++) {
          const th = (i / 48) * Math.PI * 2;
          unitCircle.push([Math.cos(th), Math.sin(th)]);
        }

        const ltg = new LinearTransformGrid({
          id: 'ltg_v2',
          x: -440,
          y: 35,
          width: 600,
          height: 500,
          xRange: [-3, 3, 1],
          yRange: [-2.5, 2.5, 1],
          matrix: [[1.45, 0.55], [0.25, -0.95]],
          interpolation: 'polar',
          progress: 0,
          showEigenvectors: true,
          showEigenlines: true,
          showDeterminantArea: true,
          showDeterminantLabel: true,
          regions: [{ points: unitCircle, fill: 'rgba(245, 245, 247, 0.08)', stroke: PALETTE.inkMuted, strokeWidth: 1.5 }],
        });
        timeline.to(ltg, { progress: 1 }, { at: 0, duration: 1.5, ease: 'power2.inOut' });

        const contourAxes = new Axes({
          id: 'contour_axes',
          x: 390,
          y: -155,
          width: 500,
          height: 300,
          xRange: [-3, 3, 1],
          yRange: [-2, 2, 1],
          showGrid: true,
          xLabel: 'x',
          yLabel: 'y',
        });
        contourAxes.plotContours((x, y) => x * x - y * y, {
          levels: [-2, -1, 0, 1, 2],
          colorScale: 'accent',
          showLabels: false,
          strokeWidth: 2.2,
        });

        const polar = new PolarPlane({
          id: 'polar_area_plane',
          x: 390,
          y: 235,
          radius: 145,
          rMax: 3,
          rStep: 1,
          angleStepDeg: 45,
          angleUnit: 'rad',
        });
        polar.plotPolarArea((th) => 1.35 * (1 + Math.cos(th)), {
          thetaRange: [-Math.PI / 2, Math.PI / 2],
          samples: 140,
          fill: 'rgba(234, 179, 8, 0.25)',
          stroke: PALETTE.accentAmber,
          strokeWidth: 2.4,
        });

        stage.add(title, ltg, contourAxes, polar);
        timeline.bake();
      },
    };

    const sceneComplex = {
      id: 'w8m2-complex-plane-showcase',
      width: 1920,
      height: 1080,
      fps: 60,
      durationInFrames: 120,
      setup({ stage, timeline }) {
        const title = new TextNode({
          id: 'cp_title',
          text: 'Mặt phẳng Phức · Biến đổi Bảo giác w = z² & w = 1/z',
          x: 0,
          y: -415,
          fontSize: 30,
          fontWeight: 600,
          color: PALETTE.inkPure,
          align: 'center',
        });

        const cpSquare = new ComplexPlane({
          id: 'cp_square',
          x: -420,
          y: 35,
          width: 640,
          height: 500,
          xRange: [-3, 3, 1],
          yRange: [-2.5, 2.5, 1],
          showPolarGrid: true,
          gridSubdivisions: 48,
        });
        cpSquare.animateComplexMap(timeline, 'square', { at: 0, duration: 1.5, to: 0.72, ease: 'power2.inOut' });
        cpSquare.plotComplexCurve((t) => ({ re: 1.0 * Math.cos(t), im: 1.0 * Math.sin(t) }), {
          tRange: [0, Math.PI * 2],
          samples: 120,
          applyMap: false,
          stroke: PALETTE.accentAmber,
          strokeWidth: 2.4,
        });
        cpSquare.drawComplexVector('1.4+1.2i', {
          applyMap: false,
          showAngleArc: true,
          showLabel: true,
          color: PALETTE.accentAmber,
        });

        const cpRecip = new ComplexPlane({
          id: 'cp_recip',
          x: 420,
          y: 35,
          width: 640,
          height: 500,
          xRange: [-3, 3, 1],
          yRange: [-2.5, 2.5, 1],
          complexMapFn: 'reciprocal',
          mapProgress: 1,
          gridSubdivisions: 64,
        });
        cpRecip.plotComplexCurve((t) => ({ re: 1.5 * Math.cos(t), im: 1.5 * Math.sin(t) }), {
          tRange: [0, Math.PI * 2],
          samples: 120,
          applyMap: true,
          stroke: PALETTE.accentAmber,
          strokeWidth: 2.5,
        });
        cpRecip.plotComplexPoints(['1+0i', '0+1i', '-1+0i', '0-1i'], {
          applyMap: true,
          radius: 5.5,
          fill: PALETTE.accentAmber,
        });

        stage.add(title, cpSquare, cpRecip);
        timeline.bake();
      },
    };

    const sceneMatrix = {
      id: 'w8m2-matrix-rref-showcase',
      width: 1920,
      height: 1080,
      fps: 60,
      durationInFrames: 180,
      setup({ stage, timeline }) {
        const title = new TextNode({
          id: 'mat_title',
          text: 'Tích Ma trận A·B = C & Khử Gauss–Jordan (RREF)',
          x: 0,
          y: -415,
          fontSize: 30,
          fontWeight: 600,
          color: PALETTE.inkPure,
          align: 'center',
        });

        const matA = new MatrixNode({
          id: 'sc_mA',
          x: -480,
          y: -165,
          rows: [[2, -1], [1, 3]],
          fontSize: 26,
        });
        const timesSym = new TextNode({
          id: 'sc_times',
          text: '×',
          x: -305,
          y: -165,
          fontSize: 32,
          color: PALETTE.inkMuted,
          align: 'center',
        });
        const matB = new MatrixNode({
          id: 'sc_mB',
          x: -130,
          y: -165,
          rows: [[1, 4], [2, -1]],
          fontSize: 26,
        });
        const eqSym = new TextNode({
          id: 'sc_eq',
          text: '=',
          x: 45,
          y: -165,
          fontSize: 32,
          color: PALETTE.inkMuted,
          align: 'center',
        });
        const matOut = new MatrixNode({
          id: 'sc_mOut',
          x: 235,
          y: -165,
          rows: [[0, 0], [0, 0]],
          fontSize: 26,
        });
        animateMatrixMultiply(timeline, matA, matB, matOut, { at: 0, duration: 2.0 });

        const sys = [
          [0, 2, 1, 4],
          [1, 1, 2, 7],
          [2, 1, 1, 7],
        ];
        const { steps } = computeRrefSteps(sys, { augmentedCol: 3 });
        const matRref = new MatrixNode({
          id: 'sc_rref',
          x: 0,
          y: 195,
          rows: sys,
          augmentedCol: 3,
          rowLabels: ['R1', 'R2', 'R3'],
          colLabels: ['x', 'y', 'z', 'b'],
          fontSize: 26,
        });
        let curT = 0.4;
        for (const st of steps) {
          animateRowOperation(timeline, matRref, st, { at: curT, duration: 0.8 });
          curT += 0.85;
        }

        stage.add(title, matA, timesSym, matB, eqSym, matOut, matRref);
        timeline.bake();
      },
    };

    // Run full 2-pass VisualAuditor (Pass 1 DOM geometry + Pass 2 WCAG pixel contrast) on all 3 scenes
    for (const [label, scene, frames] of [
      ['linear_algebra', sceneLinear, [90]],
      ['complex_plane', sceneComplex, [90]],
      ['matrix_rref', sceneMatrix, [38]],
    ]) {
      const rep = await runVisualAudit(scene, { frames });
      const errs = (rep.violations || []).filter((v) => v.severity === 'error');
      assert.equal(errs.length, 0, `runVisualAudit failed on ${label}: ${JSON.stringify(errs)}`);
    }

    // Optional diagnostic PNG export (enabled when FREMION_W8M2_DIAG_DIR env var is set)
    const diagDir = process.env.FREMION_W8M2_DIAG_DIR;
    if (diagDir) {
      await fs.mkdir(diagDir, { recursive: true });
      const studio = await startStudioServer(WAVE1_SCENE, { port: 0, watch: false });
      try {
        await withCdpBrowser(async (cdp) => {
          await cdp.setViewport(1920, 1080);
          await cdp.navigate(studio.url);

          const renderAndSave = async (setupFnSrc, targetFrame, outName) => {
            const evalRes = await cdp.send('Runtime.evaluate', {
              awaitPromise: true,
              returnByValue: true,
              expression: `(async () => {
                const mod = await import('/src/index.js');
                const {
                  PALETTE, Stage, Timeline, TextNode, Axes, PolarPlane, LinearTransformGrid,
                  ComplexPlane, MatrixNode, computeRrefSteps, animateMatrixMultiply, animateRowOperation,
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
                canvas.width = 1920;
                canvas.height = 1080;
                canvas.style.display = 'block';
                document.body.appendChild(canvas);
                const ctx = canvas.getContext('2d');
                const stage = new Stage({ width: 1920, height: 1080, grainOpacity: 0 });
                const timeline = new Timeline({ fps: 60, duration: 4 });
                timeline.registerRoot(stage.root);
                const setupFn = ({ ${setupFnSrc} }).setup;
                setupFn({ stage, timeline });
                timeline.evaluateFrame(${targetFrame});
                stage.renderFrame(ctx, ${targetFrame} / 60, { frame: ${targetFrame} });
                return true;
              })()`,
            });
            if (evalRes.exceptionDetails) {
              throw new Error(`Diagnostic render error for ${outName}: ${JSON.stringify(evalRes.exceptionDetails)}`);
            }
            const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
            await fs.writeFile(path.join(diagDir, outName), Buffer.from(shot.data, 'base64'));
          };

          await renderAndSave(sceneLinear.setup.toString(), 90, 'w8m2_linear_algebra.png');
          await renderAndSave(sceneComplex.setup.toString(), 90, 'w8m2_complex_plane.png');
          await renderAndSave(sceneMatrix.setup.toString(), 38, 'w8m2_matrix_rref.png');
        });
      } finally {
        await studio.close();
      }
    }
  });
});

// ============================================================================
// 5. Hostile Line-by-Line QA Regressions (H1–H6, M1–M8, L1–L8)
// ============================================================================

describe('W8-M2.5: Hostile QA Regressions (H1–H6, M1–M8, L1–L8)', () => {
  it('H1–H6 pure-Node regressions: plotLabel overlap exemption + TextNode-vs-TextNode preserved, MatrixNode bounds, bounded negative-det hatch, 2-subpath annulus, keepHighlights, monochrome ramp', () => {
    // H1: isPlotLabel exempts (VectorPath, TextNode) on same plane, while keeping TextNode vs TextNode overlap caught
    const stH1 = new Stage({ grainOpacity: 0 });
    const tlH1 = new Timeline({ fps: 60, duration: 1 });
    tlH1.registerRoot(stH1.root);
    const axH1 = new Axes({ id: 'ax_h1', x: -360, y: 0, width: 520, height: 380, xRange: [-3, 3, 1], yRange: [-2, 2, 1] });
    const contourGrp = axH1.plotContours((x, y) => x * x + y * y, { levels: [1, 3], showLabels: true });
    const contourLabels = contourGrp.children.filter((c) => c instanceof TextNode);
    assert.ok(contourLabels.length === 2 && contourLabels.every((l) => l.meta?.isPlotLabel === true), 'H1: contour labels must set meta.isPlotLabel');

    const cpH1 = new ComplexPlane({ id: 'cp_h1', x: 360, y: 0, width: 520, height: 380, xRange: [-3, 3, 1], yRange: [-2, 2, 1] });
    cpH1.plotComplexCurve((t) => ({ re: 1.4 * Math.cos(t), im: 1.4 * Math.sin(t) }), { tRange: [0, Math.PI * 2], samples: 64, applyMap: false });
    const ptGrp = cpH1.plotComplexPoints(['-1.5-0.8i'], { showLabels: true, applyMap: false });
    const vecGrp = cpH1.drawComplexVector('1.1+1.0i', { showLabel: true, applyMap: false });
    assert.ok(ptGrp.children.some((c) => c instanceof TextNode && c.meta?.isPlotLabel === true), 'H1: point labels must set meta.isPlotLabel');
    assert.ok(vecGrp.children.some((c) => c instanceof TextNode && c.meta?.isPlotLabel === true), 'H1: vector label must set meta.isPlotLabel');
    stH1.add(axH1, cpH1);
    tlH1.bake();
    const repH1 = auditSceneGeometry(stH1, tlH1, [0]);
    const h1Overlaps = repH1.violations.filter((v) => v.rule === 'overlap');
    assert.equal(h1Overlaps.length, 0, `H1: sibling plot labels should not overlap-fail against curves: ${JSON.stringify(h1Overlaps)}`);

    // H1 negative check: two colliding plot-label TextNodes on the SAME plane MUST still fail overlap!
    const stH1Coll = new Stage({ grainOpacity: 0 });
    const tlH1Coll = new Timeline({ fps: 60, duration: 1 });
    tlH1Coll.registerRoot(stH1Coll.root);
    const cpColl = new ComplexPlane({ id: 'cp_h1_coll', width: 520, height: 380, xRange: [-3, 3, 1], yRange: [-2, 2, 1] });
    cpColl.plotComplexPoints(['1+1i', '1.05+1.02i'], { showLabels: true, applyMap: false });
    stH1Coll.add(cpColl);
    tlH1Coll.bake();
    const repColl = auditSceneGeometry(stH1Coll, tlH1Coll, [0]);
    assert.ok(
      repColl.violations.some((v) => v.rule === 'overlap'),
      'H1: colliding TextNode vs TextNode plot labels must still emit overlap error',
    );

    // H2: MatrixNode.getLocalBounds() mid-swap does not inflate vertically beyond bracket box; wide colLabels & curly cusp expand bounds
    const swapMat = new MatrixNode({
      id: 'h2_swap',
      rows: [[1, 2], [3, 4], [5, 6]],
      fontSize: 24,
    });
    const restBounds = swapMat.getLocalBounds();
    const rowStep = swapMat.cellHeight + swapMat.vGap;
    // Simulate swapping row 0 down by +2*rowStep and row 2 up by -2*rowStep (mid-swap inside brackets)
    swapMat.rowYOffsets = [rowStep, 0, -rowStep];
    swapMat.rowXOffsets = [22, 0, -22];
    const midBounds = swapMat.getLocalBounds();
    assert.ok(
      Math.abs(midBounds.height - restBounds.height) < 1e-6,
      `H2: in-bracket row swap must not inflate vertical bounds (rest=${restBounds.height}, mid=${midBounds.height})`,
    );
    assert.ok(midBounds.width > restBounds.width, 'H2: horizontal swap arc must still expand width accurately');

    const wideColMat = new MatrixNode({
      id: 'h2_wide_col',
      rows: [[1, 2], [3, 4]],
      cellWidth: 40,
      colLabels: ['VeryLongColumnHeaderAlpha', 'VeryLongColumnHeaderBeta'],
    });
    const wideColBb = wideColMat.getBracketsBounds();
    const wideColLb = wideColMat.getLocalBounds();
    assert.ok(
      wideColLb.width > wideColBb.width + 40,
      `H2: wide colLabels must expand horizontal bounds (lb=${wideColLb.width}, bb=${wideColBb.width})`,
    );

    const curlyMat = new MatrixNode({
      id: 'h2_curly',
      rows: [[1, 2], [3, 4]],
      bracketType: 'curly',
    });
    const curlyBb = curlyMat.getBracketsBounds();
    const curlyLb = curlyMat.getLocalBounds();
    assert.ok(
      curlyLb.x < curlyBb.x && curlyLb.x + curlyLb.width > curlyBb.x + curlyBb.width,
      'H2: curly bracket cusp protrusion must expand getLocalBounds() horizontally',
    );

    // H3: Negative-determinant hatch loop is bounded for huge scale matrices (both clipGrid: true and false, including non-finite overflow)
    for (const clipGrid of [true, false]) {
      for (const mat of [[1e5, 0, 0, -1e5], [1e306, 0, 0, -1e306]]) {
        const hugeNeg = new LinearTransformGrid({
          matrix: mat,
          showDeterminantArea: true,
          clipGrid,
          progress: 1,
        });
        const { ctx: hCtx, ops: hOps } = createRecordingCtx();
        const t0 = performance.now();
        hugeNeg.draw(hCtx);
        const elapsed = performance.now() - t0;
        const moveCount = hOps.filter((o) => o[0] === 'moveTo').length;
        assert.ok(elapsed < 500, `H3: huge negative-det draw took too long (${elapsed}ms)`);
        assert.ok(moveCount < 600, `H3: hatch moveTo count unbounded (${moveCount}) with clipGrid=${clipGrid}`);
      }
    }

    // H4: PolarPlane.plotPolarArea annulus over [0, 2*PI] produces 2 closed subpaths with zero radial seam cut
    const pol = new PolarPlane({ radius: 200, rMax: 4 });
    const annulus = pol.plotPolarArea(() => 2.5, {
      rInnerFn: () => 1.0,
      thetaRange: [0, Math.PI * 2],
      samples: 72,
      attach: false,
    });
    assert.deepEqual(annulus.subpathBreaks, [0, 72], 'H4: closed annulus must use 2 subpaths');
    assert.deepEqual(annulus.closedSubpaths, [true, true], 'H4: both annulus subpaths must be closed');
    assert.equal(annulus.segments.length, 144, 'H4: annulus must have exact outer+inner segments with zero radial seam segments');
    const rOuterPx = 2.5 * (200 / 4);
    const rInnerPx = 1.0 * (200 / 4);
    for (let i = 0; i < annulus.segments.length; i++) {
      const [p0, , , p1] = annulus.segments[i];
      const r0 = Math.hypot(p0.x, p0.y);
      const r1 = Math.hypot(p1.x, p1.y);
      const expectedR = i < 72 ? rOuterPx : rInnerPx;
      assert.ok(
        Math.abs(r0 - expectedR) < 1e-6 && Math.abs(r1 - expectedR) < 1e-6,
        `H4: segment ${i} jumped radially (${r0} -> ${r1}, expected ${expectedR})`,
      );
    }

    // H5: animateMatrixDotProduct({ keepHighlights: true }) retains final row/col/cell highlights after completion & chaos-seek
    const stH5 = new Stage({ grainOpacity: 0 });
    const tlH5 = new Timeline({ fps: 60, duration: 3 });
    tlH5.registerRoot(stH5.root);
    const mA5 = new MatrixNode({ id: 'h5_a', rows: [[1, 2], [3, 4]] });
    const mB5 = new MatrixNode({ id: 'h5_b', rows: [[2, 1], [0, 3]] });
    const mC5 = new MatrixNode({ id: 'h5_c', rows: [[0, 0], [0, 0]] });
    animateMatrixDotProduct(tlH5, mA5, mB5, mC5, { at: 0.2, duration: 1.0, keepHighlights: true });
    stH5.add(mA5, mB5, mC5);
    tlH5.bake();
    tlH5.evaluateFrame(0);
    tlH5.evaluateFrame(120); // t = 2.0s >= start + duration
    assert.equal(mA5.rowHighlights.length, 1, 'H5: keepHighlights must retain matA final rowHighlight');
    assert.equal(mA5.rowHighlights[0].row, 1);
    assert.equal(mB5.colHighlights.length, 1, 'H5: keepHighlights must retain matB final colHighlight');
    assert.equal(mB5.colHighlights[0].col, 1);
    assert.equal(mC5.cellHighlights.length, 1, 'H5: keepHighlights must retain matOut final cellHighlight');
    assert.deepEqual({ r: mC5.cellHighlights[0].row, c: mC5.cellHighlights[0].col }, { r: 1, c: 1 });

    // H6: Monochrome contour ramp starts at #71717a (>= 3.0:1 over #060608) with 0 chromatic hues
    const axH6 = new Axes({ width: 500, height: 360, xRange: [-3, 3, 1], yRange: [-2, 2, 1] });
    const monoH6 = axH6.plotContours((x, y) => x * x + y * y, { levels: [0.5, 1.5, 3.0], colorScale: 'monochrome', attach: false });
    const monoPaths = monoH6.children.filter((c) => c instanceof VectorPath);
    assert.equal(monoPaths[0].stroke.toLowerCase(), '#71717a', `H6: lowest monochrome contour must be #71717a, got ${monoPaths[0].stroke}`);
    assert.equal(monoPaths[2].stroke.toLowerCase(), '#f5f5f7');
  });

  it('M1–M8 pure-Node regressions: norm-scaled polar & SPD power overshoot, column-scaled det, composed singularity & standalone det label, complex clipping, mapProgress momentum, short curly brace, post-bake hideOutputBefore, saveState/restoreState', () => {
    // M1: norm-scaled decomposePolar2x2 (across tiny & huge exponents) & SPD power S^p under overshoot easing
    const tiny = decomposePolar2x2([1e-7, 0, 0, 1e-7]);
    assert.equal(tiny.orientation, 'positive', 'M1: small-scale [1e-7,0,0,1e-7] must not be misclassified as singular');
    assert.ok(Math.abs(tiny.S[0] - 1e-7) < 1e-18);
    assert.equal(decomposePolar2x2([1e200, 0, 0, 1e200]).orientation, 'positive', 'M1: huge-scale [1e200,0,0,1e200] must not overflow to singular');
    assert.equal(decomposePolar2x2([1e-200, 0, 0, 1e-200]).orientation, 'positive', 'M1: tiny-scale [1e-200,0,0,1e-200] must not underflow to singular');
    const tinyPolarEnd = interpolateMatrix2x2([1, 0, 0, 1], [1e-14, 0, 0, 1e-14], 1, 'polar');
    assert.ok(
      Math.abs(tinyPolarEnd[0] - 1e-14) < 1e-24 && Math.abs(tinyPolarEnd[3] - 1e-14) < 1e-24,
      `M1: polar M(1) for [1e-14,0,0,1e-14] must match exact endpoint, got ${JSON.stringify(tinyPolarEnd)}`,
    );

    const targetAniso = [0.1, 0, 0, 2.0];
    const at0 = interpolateMatrix2x2([1, 0, 0, 1], targetAniso, 0, 'polar');
    const at1 = interpolateMatrix2x2([1, 0, 0, 1], targetAniso, 1, 'polar');
    const overPos = interpolateMatrix2x2([1, 0, 0, 1], targetAniso, 1.25, 'polar');
    const overNeg = interpolateMatrix2x2([1, 0, 0, 1], targetAniso, -0.15, 'polar');
    for (let i = 0; i < 4; i++) {
      assert.ok(Math.abs(at0[i] - [1, 0, 0, 1][i]) < 1e-12, 'M1: polar M(0) must match I');
      assert.ok(Math.abs(at1[i] - targetAniso[i]) < 1e-12, 'M1: polar M(1) must match target');
    }
    assert.ok(overPos[0] * overPos[3] - overPos[1] * overPos[2] > 0, 'M1: polar overshoot p=1.25 must stay det > 0');
    assert.ok(overNeg[0] * overNeg[3] - overNeg[1] * overNeg[2] > 0, 'M1: polar undershoot p=-0.15 must stay det > 0');

    // M2: matrixDeterminant scales pivot threshold by initial column magnitude
    const illScaled = [
      [1e-16, 0, 0],
      [0, 1e10, 0],
      [0, 0, 1e10],
    ];
    assert.ok(Math.abs(matrixDeterminant(illScaled) - 10000) < 1e-9, `M2: expected det=10000, got ${matrixDeterminant(illScaled)}`);
    assert.equal(matrixDeterminant([[1, 2, 3], [4, 5, 6], [7, 8, 9]]), 0, 'M2: true singular 3x3 must still return 0');

    // M3: LinearTransformGrid composed-product singularity check & standalone showDeterminantLabel
    assert.throws(
      () => new LinearTransformGrid({
        matrices: [[1e-4, 0, 0, 1e-4], [1e-4, 0, 0, 1e-4]],
        allowSingular: false,
      }),
      RangeError,
      'M3: singular composed product must throw when allowSingular: false',
    );
    const labelOnlyGrid = new LinearTransformGrid({
      matrix: [2, 0, 0, 1.5],
      showDeterminantArea: false,
      showDeterminantLabel: true,
      progress: 1,
    });
    const { ctx: m3Ctx, ops: m3Ops } = createRecordingCtx();
    labelOnlyGrid.draw(m3Ctx);
    assert.ok(
      m3Ops.some((o) => o[0] === 'fillText' && o[1] === 'det = 3.00'),
      'M3: showDeterminantLabel must render even when showDeterminantArea is false',
    );

    // M4: ComplexPlane clipping on points, vectors, and closed curves
    const cpM4 = new ComplexPlane({ width: 400, height: 300, xRange: [-2, 2, 1], yRange: [-2, 2, 1], clipPlots: true });
    const clippedPts = cpM4.plotComplexPoints(['0+0i', '10+0i', '-5+5i'], { attach: false });
    assert.equal(clippedPts.children.length, 1, 'M4: clipPlots=true must skip out-of-bounds complex points');
    const unclippedPts = cpM4.plotComplexPoints(['0+0i', '10+0i'], { clip: false, attach: false });
    assert.equal(unclippedPts.children.length, 2, 'M4: clip: false override must keep out-of-bounds points');

    const clippedVec = cpM4.drawComplexVector('10+0i', { showLabel: true, attach: false });
    assert.equal(clippedVec.children.length, 1, 'M4: clipped vector exceeding plane must only emit clipped shaft inside bounds');
    const shaftBounds = clippedVec.children[0].getLocalBounds();
    assert.ok(shaftBounds.x + shaftBounds.width <= cpM4.width * 0.5 + 1e-6, 'M4: clipped vector shaft must stay within plane width');

    // Circle of radius 2.5 clipped to [-2, 2]x[-2, 2] splits into open arcs -> closedSubpaths must be false (no spurious chord!)
    const clippedCircle = cpM4.plotComplexCurve(
      (t) => ({ re: 2.5 * Math.cos(t), im: 2.5 * Math.sin(t) }),
      { tRange: [0, Math.PI * 2], samples: 120, closed: true, clip: true, applyMap: false, attach: false },
    );
    assert.ok(clippedCircle.subpathBreaks.length >= 2, 'M4: radius-2.5 circle clipped to [-2,2]^2 must split into multiple arcs');
    assert.ok(
      clippedCircle.closedSubpaths.every((c) => c === false),
      `M4: open clipped arcs must not be marked closedSubpaths=true: ${JSON.stringify(clippedCircle.closedSubpaths)}`,
    );
    const fullCircle = cpM4.plotComplexCurve(
      (t) => ({ re: 1.0 * Math.cos(t), im: 1.0 * Math.sin(t) }),
      { tRange: [0, Math.PI * 2], samples: 64, closed: true, clip: true, applyMap: false, attach: false },
    );
    assert.deepEqual(fullCircle.closedSubpaths, [true], 'M4: unclipped closed circle must preserve closedSubpaths=[true]');
    // Unclipped non-repeating 3-point polygon with closed: true must stay closed
    const triPts = [{ re: 0, im: 0 }, { re: 1, im: 0 }, { re: 0, im: 1 }];
    const triPoly = cpM4.plotComplexCurve(
      (t) => triPts[Math.round(t)],
      { tRange: [0, 2], samples: 2, closed: true, clip: false, applyMap: false, attach: false },
    );
    assert.deepEqual(triPoly.closedSubpaths, [true], 'M4: unclipped closed 3-point polygon must keep closedSubpaths=[true]');

    // M5: auditVisualMomentum tracks ComplexPlane.mapProgress
    const stM5 = new Stage({ grainOpacity: 0 });
    const tlM5 = new Timeline({ fps: 60, duration: 10 });
    tlM5.registerRoot(stM5.root);
    const cpM5 = new ComplexPlane({ id: 'cp_m5', width: 500, height: 360, complexMapFn: 'square', mapProgress: 0 });
    tlM5.to(cpM5, { mapProgress: 1 }, { at: 0, duration: 10, ease: 'linear' });
    stM5.add(cpM5);
    tlM5.bake();
    const momRep = auditVisualMomentum(stM5, tlM5, { warnHoldSec: 4, errorHoldSec: 8 });
    assert.equal(
      momRep.violations.length,
      0,
      `M5: timeline.to(cp, { mapProgress: 1 }) must satisfy auditVisualMomentum: ${JSON.stringify(momRep.violations)}`,
    );

    // M6: Short & ultra-short MatrixNode with curly brackets clamps cusp width so control points stay monotonic (no Z-loop)
    for (const [cellHeight, paddingY] of [[24, 4], [4, 0]]) {
      const shortCurly = new MatrixNode({
        rows: [[1, 2]],
        bracketType: 'curly',
        cellHeight,
        paddingY,
        paddingX: 24,
      });
      const { ctx: scCtx, ops: scOps } = createRecordingCtx();
      shortCurly.draw(scCtx);
      const lineTos = scOps.filter((o) => o[0] === 'lineTo');
      const quadTos = scOps.filter((o) => o[0] === 'quadraticCurveTo');
      assert.ok(lineTos.length >= 4 && quadTos.length >= 8);
      // Left brace top vertical segment goes from quadTos[0] end-y to lineTos[0] end-y: must be strictly increasing!
      assert.ok(
        lineTos[0][2] > quadTos[0][4],
        `M6 (h=${cellHeight}): short curly brace top vertical segment inverted (Z-loop): ${quadTos[0][4]} -> ${lineTos[0][2]}`,
      );
      // Left brace bottom vertical segment goes from quadTos[2] end-y to lineTos[1] end-y: must be strictly increasing!
      assert.ok(
        lineTos[1][2] > quadTos[2][4],
        `M6 (h=${cellHeight}): short curly brace bottom vertical segment inverted (Z-loop): ${quadTos[2][4]} -> ${lineTos[1][2]}`,
      );
    }

    // M7: animateMatrixDotProduct({ hideOutputBefore: true }) works after pre-bake AND across sequential multiplications on same matOut
    const stM7 = new Stage({ grainOpacity: 0 });
    const tlM7 = new Timeline({ fps: 60, duration: 4 });
    tlM7.registerRoot(stM7.root);
    const mA7 = new MatrixNode({ id: 'm7_a', rows: [[1, 2], [3, 4]] });
    const mB7 = new MatrixNode({ id: 'm7_b', rows: [[2, 0], [1, 2]] });
    const mC7 = new MatrixNode({ id: 'm7_c', rows: [[0, 0], [0, 0]] });
    stM7.add(mA7, mB7, mC7);
    tlM7.bake(); // pre-bake BEFORE scheduling dot product!
    animateMatrixDotProduct(tlM7, mA7, mB7, mC7, { at: 1.0, duration: 1.5, hideOutputBefore: true });
    tlM7.bake(); // re-bake
    tlM7.evaluateFrame(0);
    assert.deepEqual(mC7.cellOpacities, [[0, 0], [0, 0]], 'M7: frame 0 must keep matOut hidden after pre-bake + re-bake');
    tlM7.evaluateFrame(30); // t = 0.5 < start
    assert.deepEqual(mC7.cellOpacities, [[0, 0], [0, 0]], 'M7: t < start must keep matOut hidden');
    tlM7.evaluateFrame(180); // t = 3.0 >= end
    assert.deepEqual(mC7.cellOpacities, [[1, 1], [1, 1]], 'M7: completed matOut must be fully visible');

    // M7 sequential: second animateMatrixDotProduct on same matOut must not clobber first at t=0..2
    const stM7Seq = new Stage({ grainOpacity: 0 });
    const tlM7Seq = new Timeline({ fps: 60, duration: 5 });
    tlM7Seq.registerRoot(stM7Seq.root);
    const sA1 = new MatrixNode({ id: 'm7s_a1', rows: [[1, 2], [3, 4]] });
    const sB1 = new MatrixNode({ id: 'm7s_b1', rows: [[2, 0], [1, 2]] });
    const sA2 = new MatrixNode({ id: 'm7s_a2', rows: [[5, 6], [7, 8]] });
    const sB2 = new MatrixNode({ id: 'm7s_b2', rows: [[1, 0], [0, 1]] });
    const sOut = new MatrixNode({ id: 'm7s_out', rows: [[0, 0], [0, 0]] });
    stM7Seq.add(sA1, sB1, sA2, sB2, sOut);
    animateMatrixDotProduct(tlM7Seq, sA1, sB1, sOut, { at: 0, duration: 1.0, hideOutputBefore: true });
    animateMatrixDotProduct(tlM7Seq, sA2, sB2, sOut, { at: 2.0, duration: 1.0, hideOutputBefore: true });
    tlM7Seq.bake();
    tlM7Seq.evaluateTime(0.5);
    assert.equal(sOut.cellOpacities[0][0], 1, 'M7 seq: mid-#1 cell[0][0] must be visible, not clobbered by #2 hide');
    tlM7Seq.evaluateTime(1.5);
    assert.deepEqual(sOut.cellOpacities, [[1, 1], [1, 1]], 'M7 seq: completed #1 must remain visible before #2 starts');
    assert.deepEqual(sOut.rows, [[4, 4], [10, 8]]);
    tlM7Seq.evaluateTime(3.5);
    assert.deepEqual(sOut.cellOpacities, [[1, 1], [1, 1]], 'M7 seq: completed #2 must be visible');
    assert.deepEqual(sOut.rows, [[5, 6], [7, 8]]);

    // M8: ComplexPlane.saveState() / restoreState() preserves and restores complexMapFn
    const customMap = (z) => ({ re: z.re * 2, im: z.im * 2 });
    const cpM8 = new ComplexPlane({ complexMapFn: customMap, mapProgress: 0.4 });
    cpM8.saveState();
    cpM8.complexMapFn = COMPLEX_MAPS.reciprocal;
    cpM8.mapProgress = 0.9;
    cpM8.restoreState();
    assert.equal(cpM8.complexMapFn, customMap, 'M8: restoreState must restore saved function reference for complexMapFn');
    assert.equal(cpM8.mapProgress, 0.4);
  });

  it('L1–L8 pure-Node regressions: complex overflow/log/square/mobius, log plotContours validation, bracketType=none chromatic check, eigenvector label fade, ROADMAP hygiene, polar bowtie guard, polar ring cap, RREF pivot snap', async () => {
    // L1: complexAdd/Sub/Abs overflow, scaled complexLog, square overflow, Smith-scaled & norm-scaled mobius
    assert.throws(() => complexAdd({ re: 1e308, im: 0 }, { re: 1e308, im: 0 }), RangeError);
    assert.throws(() => complexSub({ re: -1e308, im: 0 }, { re: 1e308, im: 0 }), RangeError);
    assert.throws(() => complexAbs({ re: 1.5e308, im: 1.5e308 }), RangeError);

    const bigLog = complexLog({ re: 1.5e308, im: 1.5e308 });
    assert.ok(Number.isFinite(bigLog.re) && Math.abs(bigLog.re - (Math.log(1.5e308) + Math.log(Math.SQRT2))) < 1e-9);
    assert.ok(Math.abs(bigLog.im - Math.PI / 4) < 1e-12);

    const sqOver = COMPLEX_MAPS.square({ re: 1e200, im: 0 });
    assert.ok(Number.isNaN(sqOver.re) && Number.isNaN(sqOver.im), 'L1: COMPLEX_MAPS.square overflow must return NaN');

    const mobHuge = COMPLEX_MAPS.mobius(1, 0, 1, 1)({ re: 1e200, im: 0 });
    assertComplexClose(mobHuge, { re: 1, im: 0 }, 1e-9, 'L1: mobius(1,0,1,1)(1e200)');
    const mobSmall = COMPLEX_MAPS.mobius(1e-7, 0, 0, 1e-7)('3+4i');
    assertComplexClose(mobSmall, { re: 3, im: 4 }, 1e-9, 'L1: small-scale mobius(1e-7,0,0,1e-7)');

    // L2: Axes.plotContours validates log scales rxMin <= 0 / ryMin <= 0
    const logAxX = new Axes({ xScale: 'log', xRange: [1, 100], yRange: [-2, 2] });
    assert.throws(() => logAxX.plotContours((x, y) => x + y, { xRange: [0, 10] }), RangeError);
    assert.throws(() => logAxX.plotContours((x, y) => x + y, { xRange: [-1, 10] }), RangeError);
    const logAxY = new Axes({ xRange: [-2, 2], yScale: 'log', yRange: [1, 100] });
    assert.throws(() => logAxY.plotContours((x, y) => x + y, { yRange: [0, 10] }), RangeError);

    // L3: MatrixNode with bracketType: 'none' ignores bracketColor in VisualAuditor chromatic check
    const stL3 = new Stage({ grainOpacity: 0 });
    const tlL3 = new Timeline({ fps: 60, duration: 1 });
    tlL3.registerRoot(stL3.root);
    const noBracketMat = new MatrixNode({
      id: 'mat_l3',
      rows: [[1, 2], [3, 4]],
      bracketType: 'none',
      bracketColor: PALETTE.accentCoral, // unrendered 3rd hue
      rowHighlights: [{ row: 0, color: PALETTE.accentAmber }],
      colHighlights: [{ col: 1, color: PALETTE.accentSlate }],
    });
    stL3.add(noBracketMat);
    tlL3.bake();
    const repL3 = auditSceneGeometry(stL3, tlL3, [0]);
    assert.equal(
      repL3.violations.filter((v) => v.rule === 'accent-budget').length,
      0,
      'L3: bracketType="none" must not count unrendered bracketColor toward accent budget',
    );

    // L4: LinearTransformGrid eigenvector lambda labels hidden near progress=0, fade in at 0.35..0.65, full at 1.0
    const eigGrid = new LinearTransformGrid({
      matrix: [[2, 0], [0, 3]],
      showEigenvectors: true,
      showBasisLabels: true,
      progress: 0,
    });
    const recAt = (p) => {
      eigGrid.progress = p;
      const { ctx, ops } = createRecordingCtx();
      eigGrid.draw(ctx);
      return ops.filter((o) => o[0] === 'fillText' && String(o[1]).startsWith('λ'));
    };
    assert.equal(recAt(-0.5).length, 0, 'L4: lambda labels must be hidden under negative overshoot progress = -0.5');
    assert.equal(recAt(0).length, 0, 'L4: lambda labels must be hidden at progress = 0');
    assert.equal(recAt(0.2).length, 0, 'L4: lambda labels must be hidden at progress < 0.35');
    const lamMid = recAt(0.5);
    assert.equal(lamMid.length, 2, 'L4: lambda labels must start fading in at progress = 0.5');
    assert.ok(Math.abs(lamMid[0][5] - 0.5) < 1e-6, `L4: expected mid fade alpha ~0.5, got ${lamMid[0][5]}`);
    const lamFull = recAt(1.0);
    assert.equal(lamFull.length, 2);
    assert.ok(Math.abs(lamFull[0][5] - 1.0) < 1e-6, `L4: expected full alpha 1.0, got ${lamFull[0][5]}`);

    // L5: docs/ROADMAP.md W8-M4 no longer mentions stale MatrixNode row-reduction
    const roadmap = await fs.readFile(path.join(REPO_ROOT, 'docs', 'ROADMAP.md'), 'utf8');
    const w8m4Line = roadmap.split(/\r?\n/).find((l) => l.includes('**`W8-M4`**'));
    assert.ok(w8m4Line && !w8m4Line.includes('MatrixNode'), `L5: stale MatrixNode mention remains in W8-M4: ${w8m4Line}`);

    // L6: PolarPlane.plotPolarArea wraps throwing/NaN rFn and falls back to rInner (zero origin bowtie spikes)
    const polL6 = new PolarPlane({ radius: 200, rMax: 4 });
    const safeArea = polL6.plotPolarArea(
      (th) => {
        if (Math.abs(th - Math.PI) < 0.2) throw new Error('boom');
        if (Math.abs(th - 0.5) < 0.1) return NaN;
        return 2.5;
      },
      { rInnerFn: () => 1.5, thetaRange: [0, Math.PI * 2], samples: 64, attach: false },
    );
    const minRadiusPx = 1.5 * (200 / 4) - 1e-6;
    for (const [p0, , , p1] of safeArea.segments) {
      assert.ok(
        Math.hypot(p0.x, p0.y) >= minRadiusPx && Math.hypot(p1.x, p1.y) >= minRadiusPx,
        `L6: throwing/NaN outer r spiked toward origin below rInner (${Math.hypot(p0.x, p0.y)}, ${Math.hypot(p1.x, p1.y)})`,
      );
    }

    // L7: ComplexPlane._drawPolarOverlay caps concentric rings at <= 201 even for tiny polarRadiusStep
    const cpL7 = new ComplexPlane({ width: 500, height: 360, xRange: [-4, 4, 1], yRange: [-3, 3, 1], showPolarGrid: true, polarRadiusStep: 1e-6 });
    const { ctx: l7Ctx, ops: l7Ops } = createRecordingCtx();
    cpL7._drawPolarOverlay(l7Ctx);
    const ringStrokes = l7Ops.filter((o) => o[0] === 'stroke').length;
    assert.ok(ringStrokes <= 202, `L7: polar ring count must be capped <= 200 (+1 spokes), got ${ringStrokes}`);

    // L8: computeRrefSteps snaps pivot entry to exact 1 even when 0 < |pivotVal - 1| <= eps
    const nearUnit = computeRrefSteps([[1 + 1e-12, 2], [0, 1 - 1e-12]], { eps: 1e-10 });
    assert.equal(nearUnit.rref[0][0], 1, 'L8: pivot [0][0] must snap to exact 1');
    assert.equal(nearUnit.rref[1][1], 1, 'L8: pivot [1][1] must snap to exact 1');
  });

  it('Real Headless Chrome CDP Pass-1 + Pass-2 regressions for H1, H2, H4, H5, H6, and M6', async () => {
    // Scene A: H1 (plotContours showLabels + ComplexPlane points/vector showLabels), H4 (annulus 2-subpath), H6 (isolated monochrome contour contrast >= 3.0:1)
    const scenePlanesAndContours = {
      id: 'w8m2-qa-h1-h4-h6',
      width: 1920,
      height: 1080,
      fps: 60,
      durationInFrames: 60,
      setup({ stage, timeline }) {
        const axMono = new Axes({
          id: 'qa_mono_contours',
          x: -500,
          y: 0,
          width: 480,
          height: 380,
          xRange: [-3, 3, 1],
          yRange: [-2, 2, 1],
          showGrid: false,
        });
        axMono.plotContours((x, y) => x * x + y * y, {
          levels: [0.6, 1.8, 3.4],
          colorScale: 'monochrome',
          showLabels: true,
          strokeWidth: 2.5,
        });

        const cpLbl = new ComplexPlane({
          id: 'qa_cp_labels',
          x: 60,
          y: 0,
          width: 460,
          height: 380,
          xRange: [-3, 3, 1],
          yRange: [-2.5, 2.5, 1],
        });
        cpLbl.plotComplexCurve((t) => ({ re: 1.5 * Math.cos(t), im: 1.5 * Math.sin(t) }), {
          tRange: [0, Math.PI * 2],
          samples: 96,
          applyMap: false,
          stroke: PALETTE.accentAmber,
          strokeWidth: 2.4,
        });
        cpLbl.plotComplexPoints(['-1.6-1.0i'], { showLabels: true, applyMap: false, fill: PALETTE.accentAmber });
        cpLbl.drawComplexVector('1.2+1.1i', { showLabel: true, applyMap: false, color: PALETTE.accentSlate });

        const polAnnulus = new PolarPlane({
          id: 'qa_annulus',
          x: 560,
          y: 0,
          radius: 150,
          rMax: 3,
          rStep: 1,
          angleStepDeg: 45,
          angleUnit: 'rad',
        });
        polAnnulus.plotPolarArea(() => 2.4, {
          rInnerFn: () => 1.1,
          thetaRange: [0, Math.PI * 2],
          samples: 96,
          fill: 'rgba(234, 179, 8, 0.25)',
          stroke: PALETTE.accentAmber,
          strokeWidth: 2.4,
        });

        stage.add(axMono, cpLbl, polAnnulus);
        timeline.bake();
      },
    };

    // Scene B: H2 (MatrixNode near TimelineRuler mid-swap), H5 (keepHighlights: true after completion), M6 (short curly matrix)
    const sceneMatricesQa = {
      id: 'w8m2-qa-h2-h5-m6',
      width: 1920,
      height: 1080,
      fps: 60,
      durationInFrames: 120,
      setup({ stage, timeline }) {
        const ruler = new TimelineRuler({
          id: 'qa_ruler',
          duration: 2,
          chapters: [{ title: 'Ma trận', time: 0 }],
        });
        stage.hud.add(ruler);

        const mA = new MatrixNode({ id: 'qa_mA', x: -500, y: -170, rows: [[1, 2], [3, 4]], fontSize: 24 });
        const mB = new MatrixNode({ id: 'qa_mB', x: -240, y: -170, rows: [[2, 0], [1, 2]], fontSize: 24 });
        const mC = new MatrixNode({ id: 'qa_mC', x: 20, y: -170, rows: [[0, 0], [0, 0]], fontSize: 24 });
        animateMatrixDotProduct(timeline, mA, mB, mC, { at: 0, duration: 0.8, keepHighlights: true });

        // Short 1-row curly matrix (M6)
        const shortCurly = new MatrixNode({
          id: 'qa_short_curly',
          x: 420,
          y: -170,
          rows: [[7, 9]],
          bracketType: 'curly',
          cellHeight: 28,
          paddingY: 6,
          fontSize: 22,
        });

        // 3-row matrix placed right above TimelineRuler safe boundary (y=948 -> world y=+408) mid-swap (H2)
        const swapNearRuler = new MatrixNode({
          id: 'qa_swap_ruler',
          x: -220,
          y: 255,
          rows: [[0, 2, 1], [1, 1, 2], [2, 1, 1]],
          fontSize: 24,
        });
        animateRowOperation(timeline, swapNearRuler, { type: 'swap', r1: 0, r2: 2 }, { at: 0.5, duration: 1.0 });

        // Wide colLabels MatrixNode inside safe bounds (H2 Pass-1/Pass-2)
        const wideColOk = new MatrixNode({
          id: 'qa_wide_col_ok',
          x: 340,
          y: 255,
          rows: [[1, 2], [3, 4]],
          cellWidth: 42,
          colLabels: ['LongHeaderColA', 'LongHeaderColB'],
          fontSize: 22,
        });

        stage.add(mA, mB, mC, shortCurly, swapNearRuler, wideColOk);
        timeline.bake();
      },
    };

    // Scene C: H2 wide colLabels overflowing safeX must be caught by real Chrome Pass-1/Pass-2 safe-margin check
    const sceneWideColOverflow = {
      id: 'w8m2-qa-h2-wide-col-overflow',
      width: 1920,
      height: 1080,
      fps: 60,
      durationInFrames: 10,
      setup({ stage, timeline }) {
        const wideOverflow = new MatrixNode({
          id: 'qa_wide_col_overflow',
          x: -735, // brackets inside safeX=120 (screen x ~ 140), but wide colLabel overflows left of safeX=120!
          y: 0,
          rows: [[1, 2], [3, 4]],
          cellWidth: 42,
          colLabels: ['ExtraordinarilyWideColumnLabelAlpha', 'Beta'],
          fontSize: 22,
        });
        stage.add(wideOverflow);
        timeline.bake();
      },
    };

    const repA = await runVisualAudit(scenePlanesAndContours, { frames: [0] });
    const errsA = (repA.violations || []).filter((v) => v.severity === 'error');
    assert.equal(errsA.length, 0, `Chrome Pass-1/Pass-2 failed for H1/H4/H6: ${JSON.stringify(errsA)}`);

    // Frame 60 = t=1.0s: dot product finished (H5 keepHighlights active) & swapNearRuler is mid-swap (H2 above TimelineRuler)!
    const repB = await runVisualAudit(sceneMatricesQa, { frames: [60] });
    const errsB = (repB.violations || []).filter((v) => v.severity === 'error');
    assert.equal(errsB.length, 0, `Chrome Pass-1/Pass-2 failed for H2/H5/M6: ${JSON.stringify(errsB)}`);

    const repC = await runVisualAudit(sceneWideColOverflow, { frames: [0] });
    assert.ok(
      (repC.violations || []).some((v) => v.rule === 'safe-margin' && v.nodeIds?.includes('qa_wide_col_overflow')),
      `Chrome Pass-1/Pass-2 must catch wide colLabels safe-margin overflow (H2): ${JSON.stringify(repC.violations)}`,
    );
  });
});

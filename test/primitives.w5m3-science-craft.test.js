import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';

import { VectorField2D, computeLinearEigenmodes } from '../src/primitives/vector-field-2d.js';
import { Molecule2D } from '../src/primitives/molecule-2d.js';
import { Iso3D } from '../src/primitives/iso3d.js';
import { Group } from '../src/core/node.js';
import { Stage } from '../src/core/stage.js';
import { Timeline } from '../src/core/timeline.js';
import { PALETTE, LAYOUT } from '../src/core/palette.js';
import { auditSceneGeometry } from '../src/qa/visual-auditor.js';

const ROOT = path.resolve(import.meta.dirname, '..');

function createRecordingCtx(opts = {}) {
  const ops = [];
  const ctx = {
    fillStyle: '#000',
    strokeStyle: '#000',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    lineDashOffset: 0,
    font: '16px sans-serif',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    globalAlpha: 1,
    save() { ops.push(['save']); },
    restore() { ops.push(['restore']); },
    beginPath() { ops.push(['beginPath']); },
    moveTo(x, y) { ops.push(['moveTo', x, y]); },
    lineTo(x, y) { ops.push(['lineTo', x, y]); },
    bezierCurveTo(c1x, c1y, c2x, c2y, x, y) {
      ops.push(['bezierCurveTo', c1x, c1y, c2x, c2y, x, y]);
    },
    arc(x, y, r, s, e) { ops.push(['arc', x, y, r, s, e]); },
    closePath() { ops.push(['closePath']); },
    rect(x, y, w, h) { ops.push(['rect', x, y, w, h]); },
    clip() { ops.push(['clip']); },
    setLineDash(dash) { ops.push(['setLineDash', [...dash]]); },
    fill() { ops.push(['fill', this.fillStyle, this.globalAlpha]); },
    stroke() { ops.push(['stroke', this.strokeStyle, this.lineWidth, this.globalAlpha]); },
    fillRect(x, y, w, h) { ops.push(['fillRect', x, y, w, h, this.fillStyle]); },
    fillText(text, x, y) { ops.push(['fillText', text, x, y, this.font, this.fillStyle]); },
    translate(x, y) { ops.push(['translate', x, y]); },
    rotate(r) { ops.push(['rotate', r]); },
    scale(x, y) { ops.push(['scale', x, y]); },
  };
  if (opts.withGradients) {
    ctx.createRadialGradient = (x0, y0, r0, x1, y1, r1) => {
      const stops = [];
      const grad = {
        __kind: 'radial',
        args: [x0, y0, r0, x1, y1, r1],
        stops,
        addColorStop(offset, color) { stops.push([offset, color]); },
      };
      ops.push(['createRadialGradient', x0, y0, r0, x1, y1, r1, stops]);
      return grad;
    };
    ctx.createLinearGradient = (x0, y0, x1, y1) => {
      const stops = [];
      const grad = {
        __kind: 'linear',
        args: [x0, y0, x1, y1],
        stops,
        addColorStop(offset, color) { stops.push([offset, color]); },
      };
      ops.push(['createLinearGradient', x0, y0, x1, y1, stops]);
      return grad;
    };
  }
  if (opts.withDrawImage) {
    ctx.drawImage = (img, x, y, w, h) => {
      ops.push(['drawImage', img.width, img.height, x, y, w, h]);
    };
  }
  return { ctx, ops };
}

function assertFiniteOps(ops) {
  for (const op of ops) {
    for (let i = 1; i < op.length; i++) {
      if (typeof op[i] === 'number') {
        assert.ok(Number.isFinite(op[i]), `Non-finite numeric arg in ${JSON.stringify(op)}`);
      }
    }
  }
}

// ============================================================================
// 1. VectorField2D — LIC, Particle Ribbons, Eigenmodes & Z-Order
// ============================================================================

test('VectorField2D W5-M3: deterministic LIC texture, seed divergence, Obsidian restraint & snapshot safety', () => {
  const mkField = (licSeed) => new VectorField2D({
    fn: (x, y) => [-y, x],
    width: 320,
    height: 240,
    showArrows: false,
    showStreamlines: false,
    showBorder: false,
    showLic: true,
    licResolution: [16, 12],
    licKernelLength: 11,
    licContrast: 0.45,
    licOpacity: 0.24,
    licSeed,
  });

  const vf1 = mkField(9001);
  const vf2 = mkField(9001);
  const vfDiff = mkField(9002);

  const r1 = createRecordingCtx();
  const r2 = createRecordingCtx();
  const rDiff = createRecordingCtx();

  vf1.draw(r1.ctx, 0);
  vf2.draw(r2.ctx, 0);
  vfDiff.draw(rDiff.ctx, 0);

  assertFiniteOps(r1.ops);
  assert.deepEqual(r1.ops, r2.ops, 'Identical licSeed must produce identical LIC draw ops');
  assert.notDeepEqual(r1.ops, rDiff.ops, 'Different licSeed must diverge');

  const licFills = r1.ops.filter((op) => op[0] === 'fillRect').map((op) => op[5]);
  assert.equal(licFills.length, 16 * 12);
  for (const fillStr of licFills) {
    const m = fillStr.match(/^rgba\(\s*(\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\s*\)$/);
    assert.ok(m, `Expected monochrome rgba LIC cell, got ${fillStr}`);
    const [, r, g, b, a] = m.map(Number);
    assert.ok(r >= 6 && r <= 82 && g >= 6 && g <= 82 && b >= 8 && b <= 91, `LIC RGB out of Obsidian range: ${fillStr}`);
    assert.ok(Math.max(r, g, b) - Math.min(r, g, b) <= 9, `LIC color not monochrome: ${fillStr}`);
    assert.ok(a <= 0.45 + 1e-9, `LIC opacity exceeded 0.45: ${a}`);
  }

  // Offscreen DOM canvas path + captureInitialState isolation (no DOM clone errors)
  const prevDoc = globalThis.document;
  try {
    const createdCanvases = [];
    globalThis.document = {
      createElement(tag) {
        assert.equal(tag, 'canvas');
        const c = {
          width: 0,
          height: 0,
          nodeType: 1,
          nodeName: 'CANVAS',
          getContext() {
            return {
              fillStyle: '#000',
              clearRect() {},
              fillRect() {},
            };
          },
        };
        createdCanvases.push(c);
        return c;
      },
    };
    const vfDom = mkField(9001);
    const rDom = createRecordingCtx({ withDrawImage: true });
    vfDom.draw(rDom.ctx, 0);
    assert.equal(createdCanvases.length, 1);
    assert.ok(vfDom._licCanvas === createdCanvases[0]);
    assert.ok(rDom.ops.some((op) => op[0] === 'drawImage' && op[1] === 16 && op[2] === 12));

    vfDom.captureInitialState();
    assert.equal('_licCanvas' in vfDom._initialState, false, '_licCanvas must not be cloned into _initialState');
    vfDom.licContrast = 0.9;
    vfDom.resetToInitialState();
    assert.equal(vfDom.licContrast, 0.45);
  } finally {
    if (prevDoc === undefined) delete globalThis.document;
    else globalThis.document = prevDoc;
  }
});

test('VectorField2D W5-M3: advected particle ribbons seek invariance (0 -> 120 -> 30 -> 120), boundary & stagnation termination', () => {
  const vf = new VectorField2D({
    fn: (x, y) => [-y + 0.2 * x, x + 0.2 * y],
    width: 600,
    height: 400,
    xRange: [-3, 3],
    yRange: [-2, 2],
    showArrows: false,
    showStreamlines: false,
    showParticleRibbons: true,
    particleCount: 24,
    ribbonLength: 8,
    particleSpeed: 1.5,
    particleLifetime: 2.0,
    particleSeed: 4242,
  });

  assert.equal(vf.isTimeDependent, true, 'showParticleRibbons: true must set isTimeDependent = true');

  const drawAtFrame = (frame) => {
    const rec = createRecordingCtx();
    vf.draw(rec.ctx, frame / 60);
    assertFiniteOps(rec.ops);
    return rec.ops;
  };

  const f0 = drawAtFrame(0);
  const f120a = drawAtFrame(120);
  const f30 = drawAtFrame(30);
  const f120b = drawAtFrame(120);

  assert.notDeepEqual(f0, f30);
  assert.notDeepEqual(f30, f120a);
  assert.deepEqual(f120a, f120b, 'Particle ribbons must be bit-identical across backward seeks');

  // Stagnation & singularity termination (1/r^2 pole and zero field -> zero NaNs, clean termination)
  const vfSink = new VectorField2D({
    fn: (x, y) => {
      const r = Math.hypot(x, y);
      if (r < 1e-9) return [0, 0];
      const r3 = r * r * r;
      return [-x / r3, -y / r3];
    },
    singularities: [{ x: 0, y: 0, radius: 0.2 }],
    maxMagnitude: 200,
    showArrows: false,
    showStreamlines: false,
    showParticleRibbons: true,
    particleCount: 30,
    ribbonLength: 10,
  });
  const recSink = createRecordingCtx();
  vfSink.draw(recSink.ctx, 0.75);
  assertFiniteOps(recSink.ops);

  const vfZero = new VectorField2D({
    fn: () => [0, 0],
    showArrows: false,
    showStreamlines: false,
    showBorder: false,
    showParticleRibbons: true,
    particleCount: 16,
  });
  const recZero = createRecordingCtx();
  vfZero.draw(recZero.ctx, 1.0);
  assertFiniteOps(recZero.ops);
  assert.equal(recZero.ops.filter((op) => op[0] === 'stroke').length, 0, 'Zero-field particles terminate immediately');
});

test('VectorField2D W5-M3: computeLinearEigenmodes (distinct, repeated/defective, scalar, complex, zero), finite-diff fallback & z-order', () => {
  // 1. Distinct real saddle [[2, 0], [0, -1]]
  const saddle = computeLinearEigenmodes([[2, 0], [0, -1]]);
  assert.equal(saddle.kind, 'real');
  assert.deepEqual(saddle.eigenvalues, [2, -1]);
  assert.equal(saddle.eigenvectors.length, 2);
  assert.equal(saddle.eigenvectors[0].stability, 'unstable');
  assert.equal(saddle.eigenvectors[1].stability, 'stable');
  assert.ok(Math.abs(Math.abs(saddle.eigenvectors[0].x) - 1) < 1e-12);
  assert.ok(Math.abs(Math.abs(saddle.eigenvectors[1].y) - 1) < 1e-12);

  // 2. Flat 4-element input [[3, 1], [1, 3]] -> lambda = 4, 2
  const source = computeLinearEigenmodes([3, 1, 1, 3]);
  assert.equal(source.kind, 'real');
  assert.deepEqual(source.eigenvalues, [4, 2]);
  for (const ev of source.eigenvectors) {
    assert.ok(Math.abs(Math.hypot(ev.x, ev.y) - 1) < 1e-12);
  }

  // 3. Repeated defective shear [[2, 1], [0, 2]] -> single eigenvector (1, 0)
  const shear = computeLinearEigenmodes([[2, 1], [0, 2]]);
  assert.equal(shear.kind, 'repeated');
  assert.deepEqual(shear.eigenvalues, [2, 2]);
  assert.equal(shear.eigenvectors.length, 1);
  assert.ok(Math.abs(Math.abs(shear.eigenvectors[0].x) - 1) < 1e-12);
  assert.ok(Math.abs(shear.eigenvectors[0].y) < 1e-12);

  // Lower-triangular defective shear [[1, 0], [2, 1]] -> eigenvector (0, 1)
  const lowerShear = computeLinearEigenmodes([[1, 0], [2, 1]]);
  assert.equal(lowerShear.kind, 'repeated');
  assert.ok(Math.abs(lowerShear.eigenvectors[0].x) < 1e-12);
  assert.ok(Math.abs(Math.abs(lowerShear.eigenvectors[0].y) - 1) < 1e-12);

  // 4. Scalar multiple [[3, 0], [0, 3]] -> zero NaNs, fallback unit eigenvector
  const scalar = computeLinearEigenmodes([[3, 0], [0, 3]]);
  assert.equal(scalar.kind, 'repeated');
  assert.deepEqual(scalar.eigenvalues, [3, 3]);
  assert.ok(Number.isFinite(scalar.eigenvectors[0].x) && Number.isFinite(scalar.eigenvectors[0].y));
  assert.ok(Math.abs(Math.hypot(scalar.eigenvectors[0].x, scalar.eigenvectors[0].y) - 1) < 1e-12);

  // 5. Complex conjugate center [[0, -1], [1, 0]] -> eigenvectors: []
  const center = computeLinearEigenmodes([[0, -1], [1, 0]]);
  assert.equal(center.kind, 'complex');
  assert.equal(center.eigenvectors.length, 0);
  assert.deepEqual(center.eigenvalues, [{ re: 0, im: 1 }, { re: 0, im: -1 }]);

  // 6. Zero matrix [[0, 0], [0, 0]]
  const zero = computeLinearEigenmodes([[0, 0], [0, 0]]);
  assert.equal(zero.kind, 'zero');
  assert.deepEqual(zero.eigenvalues, [0, 0]);
  assert.equal(zero.eigenvectors.length, 2);
  assert.equal(zero.eigenvectors[0].stability, 'neutral');

  // 7. Central finite-difference Jacobian fallback around eigenOrigin when jacobianMatrix == null
  const vfFd = new VectorField2D({
    fn: (x, y) => [2 * (x - 1) + 0.5 * (y + 0.5), -1.5 * (y + 0.5)],
    eigenOrigin: [1, -0.5],
    showEigenmodes: true,
  });
  const fdRes = vfFd.computeEigenmodes(0);
  assert.equal(fdRes.kind, 'real');
  assert.ok(Math.abs(fdRes.eigenvalues[0] - 2) < 1e-6);
  assert.ok(Math.abs(fdRes.eigenvalues[1] - (-1.5)) < 1e-6);

  // Non-finite field at eigenOrigin degrades cleanly with zero NaNs
  const vfNan = new VectorField2D({
    fn: () => [NaN, Infinity],
    showEigenmodes: true,
  });
  const nanEig = vfNan.computeEigenmodes(0);
  assert.equal(nanEig.kind, 'zero');
  const recNan = createRecordingCtx();
  vfNan.draw(recNan.ctx, 0);
  assertFiniteOps(recNan.ops);

  // 8. Z-order & getAuditSubBounds verification across all 7 layers
  const vfAll = new VectorField2D({
    fn: (x, y) => [2 * x, -y],
    width: 640,
    height: 400,
    backdropMode: 'divergence',
    backdropResolution: [8, 6],
    monochromeBackdrop: true,
    showLic: true,
    licResolution: [12, 8],
    jacobianMatrix: [[2, 0], [0, -1]], // auto-enables showEigenmodes
    eigenPosColor: PALETTE.accentAmber,
    eigenNegColor: PALETTE.accentSlate,
    showStreamlines: true,
    streamGridCols: 3,
    streamGridRows: 3,
    showParticleRibbons: true,
    particleCount: 8,
    particleColor: PALETTE.ink,
    showArrows: true,
    arrowColor: PALETTE.inkPure,
    arrowWeakColor: PALETTE.inkPure,
    showBorder: true,
    borderColor: PALETTE.inkFaint,
  });
  assert.equal(vfAll.showEigenmodes, true);

  const recAll = createRecordingCtx();
  vfAll.draw(recAll.ctx, 0.5);
  assertFiniteOps(recAll.ops);

  const firstStrokeAmberIdx = recAll.ops.findIndex((op) => op[0] === 'stroke' && String(op[1]).toLowerCase() === PALETTE.accentAmber.toLowerCase());
  const firstStrokeStreamIdx = recAll.ops.findIndex((op) => op[0] === 'stroke' && String(op[1]).toLowerCase() === PALETTE.accentSlate.toLowerCase() && op[2] === 1.8);
  const firstStrokeArrowIdx = recAll.ops.findIndex((op) => op[0] === 'stroke' && String(op[1]).toLowerCase() === PALETTE.inkPure.toLowerCase());
  const borderIdx = recAll.ops.findIndex((op) => op[0] === 'stroke' && String(op[1]).toLowerCase() === PALETTE.inkFaint.toLowerCase());
  assert.ok(firstStrokeAmberIdx > 0, 'Eigenmode overlay must draw');
  assert.ok(firstStrokeStreamIdx > firstStrokeAmberIdx, 'Streamlines draw after eigenmodes');
  assert.ok(firstStrokeArrowIdx > firstStrokeStreamIdx, 'Arrows draw after streamlines/ribbons');
  assert.ok(borderIdx > firstStrokeArrowIdx, 'Border draws last');

  const subs = vfAll.getAuditSubBounds(0);
  assert.ok(subs.some((s) => s.kind === 'domain'));
  assert.ok(subs.some((s) => s.kind === 'eigen-label'));
  for (const sb of subs) {
    assert.ok(Number.isFinite(sb.x) && Number.isFinite(sb.y) && Number.isFinite(sb.width) && Number.isFinite(sb.height));
  }
});

// ============================================================================
// 2. Molecule2D — 2.5D Depth Shading, Resonance Brackets, Curved Arrows
// ============================================================================

test('Molecule2D W5-M3: 2.5D radial depth shading (gradient & fallback), resonance brackets & <-> arrows', () => {
  const atoms = [
    { id: 'O1', element: 'O', x: -180, y: -30, charge: -1, lonePairs: 2 },
    { id: 'C1', element: 'C', x: -100, y: 0, showSymbol: true },
    { id: 'O2', element: 'O', x: -20, y: -30, lonePairs: 2 },
    { id: 'O3', element: 'O', x: 100, y: -30, lonePairs: 2 },
    { id: 'C2', element: 'C', x: 180, y: 0, showSymbol: true },
    { id: 'O4', element: 'O', x: 260, y: -30, charge: -1, lonePairs: 2 },
  ];
  const bonds = [
    { id: 'b1', from: 'O1', to: 'C1', type: 'single' },
    { id: 'b2', from: 'C1', to: 'O2', type: 'double' },
    { id: 'b3', from: 'O3', to: 'C2', type: 'double' },
    { id: 'b4', from: 'C2', to: 'O4', type: 'single' },
  ];

  const mol = new Molecule2D({
    atoms,
    bonds,
    depthShading: true,
    depthHighlightOpacity: 0.25,
    depthBaseColor: PALETTE.bgElevated,
    depthHighlightColor: PALETTE.inkPure,
    resonanceArrowColor: PALETTE.accentSlate,
    resonanceBrackets: [
      { id: 'contrib1', atomIds: ['O1', 'C1', 'O2'], label: 'Co\u0302ng thu\u031b\u0301c I' },
      { id: 'contrib2', atomIds: ['O3', 'C2', 'O4'], label: 'Co\u0302ng thu\u031b\u0301c II' },
    ],
  });

  // NFC normalization on resonance bracket label
  assert.equal(mol.resonanceBrackets[0].label, 'Co\u0302ng thu\u031b\u0301c I'.normalize('NFC'));

  // Gradient path
  const recGrad = createRecordingCtx({ withGradients: true });
  mol.draw(recGrad.ctx);
  assertFiniteOps(recGrad.ops);
  const radGrads = recGrad.ops.filter((op) => op[0] === 'createRadialGradient');
  assert.equal(radGrads.length, 6, 'One 2.5D radial depth sphere per visible atom');
  assert.equal(radGrads[0][7].length, 3, 'Three Obsidian gradient stops');

  // Fallback path (no createRadialGradient)
  const recFallback = createRecordingCtx({ withGradients: false });
  mol.draw(recFallback.ctx);
  assertFiniteOps(recFallback.ops);
  assert.ok(recFallback.ops.some((op) => op[0] === 'fill' && op[1] === PALETTE.bgElevated));

  // Resonance brackets + <-> double-headed arrow strokes/fills
  const resArrowFills = recGrad.ops.filter((op) => op[0] === 'fill' && op[1] === PALETTE.accentSlate);
  assert.equal(resArrowFills.length, 2, 'Double-headed <-> resonance arrow has 2 filled heads');
  const texts = recGrad.ops.filter((op) => op[0] === 'fillText').map((op) => op[1]);
  assert.ok(texts.includes('Co\u0302ng thu\u031b\u0301c I'.normalize('NFC')));

  // Bounds & getAuditSubBounds include brackets & resonance arrows
  const lb = mol.getLocalBounds();
  const molNoBrackets = new Molecule2D({ atoms, bonds });
  const lbBase = molNoBrackets.getLocalBounds();
  assert.ok(lb.width > lbBase.width && lb.height > lbBase.height);

  const subs = mol.getAuditSubBounds(0);
  assert.ok(subs.some((s) => s.kind === 'resonance-bracket'));
  assert.ok(subs.some((s) => s.kind === 'resonance-arrow'));
  assert.ok(subs.some((s) => s.kind === 'atom-label'));
  assert.ok(subs.some((s) => s.kind === 'atom-charge'));
});

test('Molecule2D W5-M3: curvedArrows non-enumerable alias, per-arrow drawProgress, barbs/headType & controlPoint', () => {
  const mol = new Molecule2D({
    atoms: [
      { id: 'A', element: 'O', x: -100, y: 0, lonePairs: 2 },
      { id: 'B', element: 'C', x: 0, y: 0 },
      { id: 'C', element: 'Br', x: 100, y: 0 },
    ],
    bonds: [{ id: 'bc', from: 'B', to: 'C', type: 'single' }],
    electronProgress: 0,
    curvedArrows: [
      {
        id: 'pairMove',
        from: { atomId: 'A' },
        to: { atomId: 'B' },
        barbs: 2,
        headType: 'full',
        drawProgress: 0.75,
        controlPoint: { x: -50, y: -60 },
      },
      {
        id: 'radicalMove',
        from: { bondId: 'bc' },
        to: { atomId: 'C' },
        barbs: 1,
        headType: 'fishhook',
        drawProgress: 0,
      },
    ],
  });

  // Non-enumerable prototype getter contract
  assert.equal(Object.keys(mol).includes('curvedArrows'), false);
  assert.equal(mol.curvedArrows, mol.electronArrows);
  assert.equal(mol.curvedArrows.length, 2);

  mol.captureInitialState();
  assert.equal('curvedArrows' in mol._initialState, false);

  const rec = createRecordingCtx();
  mol.draw(rec.ctx);
  assertFiniteOps(rec.ops);
  // First arrow has drawProgress: 0.75 -> draws filled head even though mol.electronProgress === 0
  // Second arrow has drawProgress: 0 -> skipped
  const arrowFillOps = rec.ops.filter((op) => op[0] === 'fill' && op[1] === PALETTE.accentAmber);
  assert.equal(arrowFillOps.length, 1);

  // Switch radicalMove to 0.8 and verify single-barbed fishhook draws via stroke (not extra fill)
  mol.curvedArrows[1].drawProgress = 0.8;
  const recBoth = createRecordingCtx();
  mol.draw(recBoth.ctx);
  assertFiniteOps(recBoth.ops);
  assert.equal(
    recBoth.ops.filter((op) => op[0] === 'fill' && op[1] === PALETTE.accentAmber).length,
    1,
    'Fishhook does not add filled triangle',
  );

  const subs = mol.getAuditSubBounds(0);
  const arrowSubs = subs.filter((s) => s.kind === 'curved-arrow');
  assert.equal(arrowSubs.length, 2);

  // Seek restore resets per-arrow drawProgress cleanly
  mol.resetToInitialState();
  assert.equal(mol.curvedArrows[1].drawProgress, 0);
});

// ============================================================================
// 3. Iso3D — Smooth Shading, Wireframe, Sphere, SlicePlanes, Intersections & NaN Guards
// ============================================================================

test('Iso3D W5-M3: shadingMode smooth / faceted / wireframe & sphere mesh', () => {
  const sphereSmooth = new Iso3D({
    shape: 'sphere',
    size: 160,
    segments: 16,
    shadingMode: 'smooth',
    specularIntensity: 0.2,
  });
  const recGrad = createRecordingCtx({ withGradients: true });
  sphereSmooth.draw(recGrad.ctx);
  assertFiniteOps(recGrad.ops);
  assert.ok(recGrad.ops.some((op) => op[0] === 'createLinearGradient'), 'Smooth mode emits linear shading gradients');

  // Fallback without createLinearGradient
  const recSolid = createRecordingCtx({ withGradients: false });
  sphereSmooth.draw(recSolid.ctx);
  assertFiniteOps(recSolid.ops);
  assert.ok(recSolid.ops.some((op) => op[0] === 'fill'));

  // Wireframe emits zero fills and only strokes
  const cubeWire = new Iso3D({
    shape: 'cube',
    size: 140,
    shadingMode: 'wireframe',
  });
  const recWire = createRecordingCtx({ withGradients: true });
  cubeWire.draw(recWire.ctx);
  assertFiniteOps(recWire.ops);
  assert.equal(recWire.ops.filter((op) => op[0] === 'fill').length, 0, 'Wireframe must emit zero fills');
  assert.ok(recWire.ops.filter((op) => op[0] === 'stroke').length >= 1);

  // Specular intensity clamped to <= 0.25
  const clampedSpec = new Iso3D({ shape: 'sphere', shadingMode: 'smooth', specularIntensity: 0.9 });
  assert.equal(clampedSpec.specularIntensity, 0.25);
});

test('Iso3D W5-M3: multi-plane slicePlanes & analytic intersections with depth occlusion dashing', () => {
  const dcMulti = new Iso3D({
    shape: 'doublecone',
    size: 180,
    yaw: 0.4,
    pitch: 0.45,
    slicePlanes: [
      { id: 'upper', sliceY: 45, sliceColor: PALETTE.accentSlate },
      { id: 'lower', sliceY: -45, color: PALETTE.accentAmber, fill: 'rgba(234, 179, 8, 0.18)' },
    ],
  });
  const recMulti = createRecordingCtx();
  dcMulti.draw(recMulti.ctx);
  assertFiniteOps(recMulti.ops);
  const strokes = recMulti.ops.filter((op) => op[0] === 'stroke').map((op) => op[1]);
  assert.ok(strokes.includes(PALETTE.accentSlate));
  assert.ok(strokes.includes(PALETTE.accentAmber));

  // Sphere + plane-sphere intersection with front solid & occluded rear dashed segments
  const sphereIx = new Iso3D({
    shape: 'sphere',
    size: 160,
    segments: 24,
    yaw: 0.3,
    pitch: 0.35,
    intersections: [
      {
        id: 'equator',
        kind: 'plane-sphere',
        plane: { normal: [0, 1, 0], d: 0 },
        samples: 64,
        color: PALETTE.accentSlate,
        hiddenDash: [5, 3],
        depthOcclude: true,
      },
    ],
  });
  const ixRes = sphereIx.getIntersections();
  assert.equal(ixRes.length, 1);
  assert.equal(ixRes[0].closed, true);
  assert.equal(ixRes[0].branches.length, 1);
  const projPts = ixRes[0].projectedBranches[0];
  assert.ok(projPts.some((p) => p.occluded === false), 'Front arc must be visible');
  assert.ok(projPts.some((p) => p.occluded === true), 'Rear arc must be occluded');

  const recIx = createRecordingCtx();
  sphereIx.draw(recIx.ctx);
  assertFiniteOps(recIx.ops);
  assert.ok(
    recIx.ops.some((op) => op[0] === 'setLineDash' && op[1][0] === 5 && op[1][1] === 3),
    'Occluded intersection segments must emit hiddenDash',
  );

  // Plane-cylinder, plane-cone, plane-box, and custom intersections
  const cylIx = new Iso3D({
    shape: 'cylinder',
    size: 140,
    intersections: [
      { kind: 'plane-cylinder', plane: { normal: [0.3, 1, 0], d: 10 }, samples: 48 },
    ],
  });
  assert.ok(cylIx.getIntersections()[0].branches[0].length >= 16);

  const boxIx = new Iso3D({
    shape: 'box',
    size: 120,
    intersections: [
      { kind: 'plane-box', plane: { normal: [1, 1, 1], d: 0 }, samples: 24 },
      { kind: 'custom', sampleFn: (u) => ({ x: 90 * Math.cos(u * Math.PI * 2), y: 0, z: 90 * Math.sin(u * Math.PI * 2) }), closed: true, samples: 32 },
    ],
  });
  const boxBounds = boxIx.getLocalBounds();
  assert.ok(boxBounds.width >= 170, 'getLocalBounds must expand over custom intersections');
});

test('Iso3D W5-M3: comprehensive pole / singularity / zero-radius / colinear / degenerate NaN stress suite', () => {
  const cases = [
    new Iso3D({ shape: 'sphere', width: 0, height: 0, depth: 0, shadingMode: 'smooth', intersections: [{ kind: 'plane-sphere', plane: { normal: [0, 1, 0], d: 0 } }] }),
    new Iso3D({ shape: 'sphere', width: 0, height: 100, depth: 100, shadingMode: 'smooth' }),
    new Iso3D({ shape: 'cone', size: 120, pitch: Math.PI / 2, yaw: Math.PI / 2, roll: -Math.PI / 2, perspective: 60 }),
    new Iso3D({ shape: 'cube', size: 160, perspective: 80, yaw: 0, pitch: 0 }), // perspective === rz at front face z = +80
    new Iso3D({ shape: 'doublecone', size: 160, sliceNormal: [0, 1, 0], sliceY: 0, slicePlanes: [{ sliceNormal: [0, -1, 0], sliceY: 0 }, { sliceNormal: [1, 0, 0], sliceY: 20 }] }),
    new Iso3D({
      vertices: [{ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, { x: 10, y: 0, z: 0 }],
      faces: [[0, 1, 2]],
      shadingMode: 'smooth',
    }),
  ];

  for (const iso of cases) {
    const lb = iso.getLocalBounds();
    assert.ok(Number.isFinite(lb.x) && Number.isFinite(lb.y) && Number.isFinite(lb.width) && Number.isFinite(lb.height));
    const p = iso.project(10, 20, 80);
    assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z));
    const rec = createRecordingCtx({ withGradients: true });
    iso.draw(rec.ctx);
    assertFiniteOps(rec.ops);
  }

  // Post-construction NaN angle mutation must still emit zero NaNs
  const mut = new Iso3D({ shape: 'sphere', size: 100, shadingMode: 'smooth' });
  mut.yaw = NaN;
  mut.pitch = Infinity;
  mut.roll = -Infinity;
  const mp = mut.project(50, 0, 0);
  assert.ok(Number.isFinite(mp.x) && Number.isFinite(mp.y) && Number.isFinite(mp.z));
  const recMut = createRecordingCtx({ withGradients: true });
  mut.draw(recMut.ctx);
  assertFiniteOps(recMut.ops);
});

// ============================================================================
// 4. Loud Error Conditions (ADR-017 Section 5.4, 5.5, 5.6) & Static Gates
// ============================================================================

test('W5-M3 Track 3B loud TypeError / RangeError validations & VisualAuditor + static compliance', async () => {
  // VectorField2D Section 5.4
  assert.throws(() => computeLinearEigenmodes('not-array'), TypeError);
  assert.throws(() => computeLinearEigenmodes([[1, NaN], [0, 1]]), RangeError);
  assert.throws(() => computeLinearEigenmodes([[1, 2]]), RangeError);
  assert.throws(() => new VectorField2D({ fn: () => [0, 0], jacobianMatrix: 'bad' }), TypeError);
  assert.throws(() => new VectorField2D({ fn: () => [0, 0], jacobianMatrix: [[1, Infinity], [0, 1]] }), RangeError);
  assert.throws(() => new VectorField2D({ fn: () => [0, 0], eigenOrigin: [NaN, 0] }), RangeError);
  assert.throws(() => new VectorField2D({ fn: () => [0, 0], licResolution: [7, 16] }), RangeError);
  assert.throws(() => new VectorField2D({ fn: () => [0, 0], licResolution: [12.5, 16] }), RangeError);
  assert.throws(() => new VectorField2D({ fn: () => [0, 0], licKernelLength: 2 }), RangeError);
  assert.throws(() => new VectorField2D({ fn: () => [0, 0], licStepSize: 0 }), RangeError);
  assert.throws(() => new VectorField2D({ fn: () => [0, 0], licContrast: -0.1 }), RangeError);
  assert.throws(() => new VectorField2D({ fn: () => [0, 0], licContrast: 1.1 }), RangeError);
  assert.throws(() => new VectorField2D({ fn: () => [0, 0], licOpacity: -0.01 }), RangeError);
  assert.throws(() => new VectorField2D({ fn: () => [0, 0], licOpacity: 0.46 }), RangeError);
  assert.throws(() => new VectorField2D({ fn: () => [0, 0], particleCount: 0 }), RangeError);
  assert.throws(() => new VectorField2D({ fn: () => [0, 0], particleCount: 501 }), RangeError);
  assert.throws(() => new VectorField2D({ fn: () => [0, 0], ribbonLength: 1 }), RangeError);
  assert.throws(() => new VectorField2D({ fn: () => [0, 0], ribbonLength: 33 }), RangeError);
  assert.throws(() => new VectorField2D({ fn: () => [0, 0], particleSpeed: 0 }), RangeError);
  assert.throws(() => new VectorField2D({ fn: () => [0, 0], particleLifetime: -1 }), RangeError);

  // Molecule2D Section 5.5
  const baseAtoms = [{ id: 'A', element: 'C', x: 0, y: 0 }, { id: 'B', element: 'O', x: 80, y: 0 }];
  assert.throws(() => new Molecule2D({ atoms: baseAtoms, resonanceBrackets: 'bad' }), TypeError);
  assert.throws(() => new Molecule2D({ atoms: baseAtoms, resonanceBrackets: ['bad'] }), TypeError);
  assert.throws(() => new Molecule2D({ atoms: baseAtoms, resonanceBrackets: [{}] }), RangeError);
  assert.throws(() => new Molecule2D({ atoms: baseAtoms, resonanceBrackets: [{ atomIds: ['UNKNOWN'] }] }), RangeError);
  assert.throws(() => new Molecule2D({ atoms: baseAtoms, curvedArrows: 'bad' }), TypeError);
  assert.throws(() => new Molecule2D({ atoms: baseAtoms, curvedArrows: [{ from: { atomId: 'A' }, to: { atomId: 'B' }, barbs: 3 }] }), RangeError);
  assert.throws(() => new Molecule2D({ atoms: baseAtoms, curvedArrows: [{ from: { atomId: 'A' }, to: { atomId: 'B' }, headType: 'wedge' }] }), RangeError);
  assert.throws(() => new Molecule2D({ atoms: baseAtoms, curvedArrows: [{ from: { atomId: 'A' }, to: { atomId: 'B' }, drawProgress: NaN }] }), RangeError);

  // Iso3D Section 5.6
  assert.throws(() => new Iso3D({ shadingMode: 'phong' }), RangeError);
  assert.throws(() => new Iso3D({ specularIntensity: NaN }), RangeError);
  assert.throws(() => new Iso3D({ slicePlanes: 'bad' }), TypeError);
  assert.throws(() => new Iso3D({ slicePlanes: [{ normal: [0, 0, 0] }] }), RangeError);
  assert.throws(() => new Iso3D({ slicePlanes: [{ samples: 4 }] }), RangeError);
  assert.throws(() => new Iso3D({ intersections: 'bad' }), TypeError);
  assert.throws(() => new Iso3D({ intersections: [{ kind: 'plane-torus' }] }), RangeError);
  assert.throws(() => new Iso3D({ intersections: [{ kind: 'custom', sampleFn: 'not-fn' }] }), TypeError);
  assert.throws(() => new Iso3D({ intersections: [{ kind: 'plane-sphere', plane: { normal: [0, 0, 0] } }] }), RangeError);
  assert.throws(() => new Iso3D({ intersections: [{ kind: 'plane-sphere', samples: 6 }] }), RangeError);

  // VisualAuditor Pass 1 scene check combining all three upgraded primitives
  const stage = new Stage({ width: LAYOUT.width, height: LAYOUT.height, fps: 60 });
  const tl = new Timeline({ fps: 60, seed: 2026 });
  tl.registerRoot(stage.root);

  const vf = new VectorField2D({
    x: -500,
    y: -40,
    width: 440,
    height: 360,
    fn: (x, y) => [x, -y],
    showLic: true,
    licResolution: [16, 12],
    showParticleRibbons: true,
    particleCount: 16,
    jacobianMatrix: [[1, 0], [0, -1]],
    eigenPosColor: PALETTE.accentAmber,
    eigenNegColor: PALETTE.accentSlate,
    streamColor: PALETTE.accentSlate,
  });
  const mol = new Molecule2D({
    x: 40,
    y: -40,
    atoms: [
      { id: 'O1', element: 'O', x: -60, y: 0, charge: -1, lonePairs: 2 },
      { id: 'C1', element: 'C', x: 20, y: 0, showSymbol: true },
      { id: 'O2', element: 'O', x: 100, y: 0, lonePairs: 2 },
    ],
    bonds: [
      { id: 'b1', from: 'O1', to: 'C1', type: 'single' },
      { id: 'b2', from: 'C1', to: 'O2', type: 'double' },
    ],
    depthShading: true,
    resonanceBrackets: [{ atomIds: ['O1', 'C1', 'O2'] }],
    curvedArrows: [{ from: { atomId: 'O1' }, to: { bondId: 'b1' }, barbs: 2, color: PALETTE.accentAmber }],
  });
  const iso = new Iso3D({
    x: 540,
    y: -40,
    shape: 'sphere',
    size: 180,
    shadingMode: 'smooth',
    intersections: [{ kind: 'plane-sphere', plane: { normal: [0, 1, 0], d: 0 }, color: PALETTE.accentSlate }],
  });

  stage.add(vf, mol, iso);
  const audit = auditSceneGeometry(stage, tl, [0, 30]);
  assert.equal(audit.passed, true, `VisualAuditor errors: ${JSON.stringify(audit.violations)}`);

  // Static browser-safe compliance across all 3 files
  for (const rel of [
    'src/primitives/vector-field-2d.js',
    'src/primitives/molecule-2d.js',
    'src/primitives/iso3d.js',
  ]) {
    const src = await fs.readFile(path.join(ROOT, rel), 'utf8');
    assert.doesNotMatch(src, /\bMath\.random\s*\(/);
    assert.doesNotMatch(src, /\bDate\.now\s*\(/);
    assert.doesNotMatch(src, /\bGeorgia\b/i);
    assert.doesNotMatch(src, /from\s+['"]node:/);
    assert.doesNotMatch(src, /from\s+['"][^'"]*\/(?:render|studio)\//);
    assert.doesNotMatch(src, /^let\s+_?\w*(?:nextId|counter|seq)\w*\s*=/im);
    assert.doesNotMatch(src, /\b_nextId\b/);
  }
});

test('W5-M3 Track 3B review regressions: Iso3D slicePlanes normal/cylinder cap-merge/box occlusion, VectorField2D eigen label clamp & off-domain origin, Molecule2D loop arrow & tight brackets', () => {
  // 1. Iso3D: tilted slicePlanes on sphere and cylinder must honor sliceNormal/sliceTilt (not fall back to [0, 1, 0])
  const sphereSlice = new Iso3D({
    shape: 'sphere',
    size: 160,
    slicePlanes: [{ id: 'vert', sliceNormal: [1, 0, 0], sliceY: 0, samples: 48 }],
  });
  const spSphere = sphereSlice._computeSlicePlanesData(sphereSlice._getMesh());
  assert.equal(spSphere.length, 1);
  assert.equal(spSphere[0].branches.length, 1);
  for (const pt of spSphere[0].branches[0]) {
    assert.ok(Math.abs(pt.x) < 1e-6, `Sphere sliceNormal [1,0,0] must lie on x=0, got x=${pt.x}`);
  }
  const maxAbsYSphere = Math.max(...spSphere[0].branches[0].map((p) => Math.abs(p.y)));
  assert.ok(maxAbsYSphere > 70, `Sphere sliceNormal [1,0,0] must span y in [-80,80], got maxY=${maxAbsYSphere}`);

  const cylSlice = new Iso3D({
    shape: 'cylinder',
    size: 140,
    slicePlanes: [{ id: 'oblique', sliceTilt: 0.6, sliceAzimuth: 0.4, sliceY: 0, samples: 64 }],
  });
  const spCyl = cylSlice._computeSlicePlanesData(cylSlice._getMesh());
  assert.equal(spCyl.length, 1);
  assert.ok(spCyl[0].branches.length >= 1);
  const maxAbsYCyl = Math.max(...spCyl[0].branches[0].map((p) => Math.abs(p.y)));
  assert.ok(maxAbsYCyl > 10, `Tilted cylinder slicePlane must not be flat y=0, got maxY=${maxAbsYCyl}`);

  // 2. Iso3D: plane-cylinder wrapping across theta=0 merges seam cleanly and clips at exact cap +/-H/2
  const cylWrap = new Iso3D({
    shape: 'cylinder',
    size: 140, // H=140 -> hh=70, rx=rz=70
    intersections: [
      { kind: 'plane-cylinder', plane: { normal: [0.4, 0.9, 0], d: 40 }, samples: 64 },
    ],
  });
  const wrapBranches = cylWrap.getIntersections()[0].branches;
  assert.equal(wrapBranches.length, 1, 'Wrap-around cylinder mantle arc must merge across theta=0 into 1 branch');
  const firstCap = wrapBranches[0][0];
  const lastCap = wrapBranches[0][wrapBranches[0].length - 1];
  assert.ok(Math.abs(firstCap.y - 70) < 1e-6, `Arc start must hit exact top cap y=70, got ${firstCap.y}`);
  assert.ok(Math.abs(lastCap.y - 70) < 1e-6, `Arc end must hit exact top cap y=70, got ${lastCap.y}`);

  // Steep cylinder cut crossing BOTH top and bottom caps produces 2 branches spanning y in [-70, +70]
  const cylBothCaps = new Iso3D({
    shape: 'cylinder',
    size: 140,
    intersections: [
      { kind: 'plane-cylinder', plane: { normal: [0.8, 0.5, 0], d: 15 }, samples: 64 },
    ],
  });
  const twoBranches = cylBothCaps.getIntersections()[0].branches;
  assert.equal(twoBranches.length, 2, 'Plane cutting both caps must yield 2 mantle arcs');
  for (const br of twoBranches) {
    assert.ok(Math.abs(Math.abs(br[0].y) - 70) < 1e-6);
    assert.ok(Math.abs(Math.abs(br[br.length - 1].y) - 70) < 1e-6);
  }

  // 3. Iso3D: plane-box midpoint occlusion emits hiddenDash for rear polygon edges
  const boxOcc = new Iso3D({
    shape: 'box',
    size: 120,
    yaw: 0.6,
    pitch: 0.5,
    intersections: [
      { kind: 'plane-box', plane: { normal: [0.2, 1, 0.2], d: 0 }, hiddenDash: [6, 3], depthOcclude: true },
    ],
  });
  const recBoxOcc = createRecordingCtx();
  boxOcc.draw(recBoxOcc.ctx);
  assertFiniteOps(recBoxOcc.ops);
  assert.ok(
    recBoxOcc.ops.some((op) => op[0] === 'setLineDash' && op[1][0] === 6 && op[1][1] === 3),
    'Occluded rear edges of plane-box must emit hiddenDash',
  );

  // 4. VectorField2D: eigenmode label stays inside narrow domain even with huge eigenvalues,
  // off-domain eigenOrigin still renders clipped eigenvector, and null eigenOrigin throws RangeError
  assert.throws(() => new VectorField2D({ fn: () => [0, 0], eigenOrigin: [null, 0] }), RangeError);
  const vfBigEig = new VectorField2D({
    fn: (x, y) => [1000 * x, -1000 * y],
    width: 200,
    height: 150,
    xRange: [-2, 2],
    yRange: [-1.5, 1.5],
    jacobianMatrix: [[1000, 0], [0, -1000]],
    eigenOrigin: [1.8, 1.3],
    showArrows: false,
    showStreamlines: false,
  });
  const subsBig = vfBigEig.getAuditSubBounds(0);
  const domBox = subsBig.find((s) => s.kind === 'domain');
  for (const sb of subsBig.filter((s) => s.kind === 'eigen-label')) {
    assert.ok(sb.x >= domBox.x - 1e-6 && sb.x + sb.width <= domBox.x + domBox.width + 1e-6,
      `Eigen label ${sb.label} exceeded domain X: ${JSON.stringify(sb)} vs ${JSON.stringify(domBox)}`);
    assert.ok(sb.y >= domBox.y - 1e-6 && sb.y + sb.height <= domBox.y + domBox.height + 1e-6,
      `Eigen label ${sb.label} exceeded domain Y: ${JSON.stringify(sb)} vs ${JSON.stringify(domBox)}`);
  }

  const vfOffOrigin = new VectorField2D({
    fn: (x, y) => [2 * x, -y],
    xRange: [-4, 4],
    yRange: [-2.5, 2.5],
    jacobianMatrix: [[2, 0], [0, -1]],
    eigenOrigin: [50, 0], // far outside xRange [-4, 4], but [1, 0] line crosses domain
    showArrows: false,
    showStreamlines: false,
    showBorder: false,
  });
  const recOff = createRecordingCtx();
  vfOffOrigin.draw(recOff.ctx, 0);
  assertFiniteOps(recOff.ops);
  assert.ok(recOff.ops.some((op) => op[0] === 'stroke'), 'Off-domain eigenOrigin line crossing domain must draw');

  // 5. Molecule2D: curved loop arrow (from == to) keeps arrowhead, multi-char atom enclosed by bracket,
  // and tightly-spaced resonance brackets never invert <-> arrow
  const molLoop = new Molecule2D({
    atoms: [
      { id: 'A', element: 'COOH', x: -55, y: 0, alwaysShow: true },
      { id: 'B', element: 'O', x: 55, y: 0, alwaysShow: true },
    ],
    curvedArrows: [
      {
        id: 'loop',
        from: { atomId: 'A' },
        to: { atomId: 'A' },
        barbs: 2,
        controlPoints: [{ x: -85, y: -70 }, { x: -25, y: -70 }],
        color: PALETTE.accentAmber,
      },
    ],
    resonanceBrackets: [
      { id: 'left', atomIds: ['A'], padding: 10 },
      { id: 'right', atomIds: ['B'], padding: 10 },
    ],
  });
  const recLoop = createRecordingCtx();
  molLoop.draw(recLoop.ctx);
  assertFiniteOps(recLoop.ops);
  assert.equal(
    recLoop.ops.filter((op) => op[0] === 'fill' && op[1] === PALETTE.accentAmber).length,
    1,
    'Curved loop arrow with coincident endpoints must still render arrowhead',
  );

  const resGeom = molLoop._resolveResonanceGeometry();
  assert.ok(resGeom.brackets[0].x1 - resGeom.brackets[0].x0 > 45, 'Bracket must expand horizontally for COOH');
  assert.equal(resGeom.arrows.length, 1);
  assert.ok(resGeom.arrows[0].to.x > resGeom.arrows[0].from.x, 'Tightly-spaced resonance arrow must not invert');
});

test('W5-M3 DeepInvestigator regressions (H1, L2, L5, L6)', () => {
  // H1: Iso3D custom intersections sampleFn survives Timeline.bake() + backward/forward seeks
  const isoCustom = new Iso3D({
    id: 'iso_custom_ix',
    shape: 'cylinder',
    size: 80,
    intersections: [
      {
        id: 'custom_ix',
        kind: 'custom',
        samples: 12,
        color: PALETTE.accentTeal,
        sampleFn: (u) => ({
          x: 40 * Math.cos(u * Math.PI),
          y: 20 * u,
          z: 40 * Math.sin(u * Math.PI),
        }),
      },
    ],
  });
  const tlIso = new Timeline({ fps: 60, duration: 1 });
  tlIso.registerTarget(isoCustom);
  tlIso.to(isoCustom, { yaw: 0.8 }, { at: 0, duration: 1, ease: 'linear' });
  tlIso.bake();
  tlIso.evaluateFrame(45);
  tlIso.evaluateFrame(0);
  const ixAfterSeek = isoCustom.getIntersections();
  assert.equal(ixAfterSeek.length, 1);
  assert.equal(ixAfterSeek[0].branches.length, 1, 'Custom sampleFn intersection must survive Timeline.bake() and frame seeks');
  assert.equal(ixAfterSeek[0].branches[0].length, 12);

  // L5: Iso3D tangent sphere slicePlanes emits 'degenerate-point' instead of 'circle'
  const isoSphere = new Iso3D({
    id: 'iso_tangent_sphere',
    shape: 'sphere',
    size: 100,
    slicePlanes: [{ id: 'tangent', sliceY: 50, showSlicePlane: false }],
  });
  const spData = isoSphere._computeSlicePlanesData();
  assert.equal(spData.length, 1);
  assert.equal(spData[0].kind, 'degenerate-point');
  const recSphere = createRecordingCtx();
  isoSphere.draw(recSphere.ctx);
  assertFiniteOps(recSphere.ops);

  // L2: computeLinearEigenmodes scales discriminant tolerance with matrix norm; VectorField2D respects fps
  const tinyModes = computeLinearEigenmodes([[1e-7, 0], [0, -1e-7]]);
  assert.equal(tinyModes.kind, 'real');
  assert.ok(Math.abs(tinyModes.eigenvalues[0] - 1e-7) < 1e-18);
  assert.ok(Math.abs(tinyModes.eigenvalues[1] + 1e-7) < 1e-18);
  const zeroModes = computeLinearEigenmodes([[0, 0], [0, 0]]);
  assert.equal(zeroModes.kind, 'zero');

  const stageVf = new Stage({ fps: 30, grainOpacity: 0 });
  const vf30 = new VectorField2D({
    id: 'vf_fps30',
    fn: (x, y, t) => [Math.cos(t * Math.PI) * x, -y],
    width: 320,
    height: 240,
    fps: 30,
    showStreamlines: false,
    showArrows: true,
  });
  stageVf.add(vf30);
  // At frame 15 of 30fps, t = 0.5s (vs t = 0.25s if hardcoded /60). Both finite & stage-fps aligned:
  assert.doesNotThrow(() => vf30.getAuditSubBounds(15));
  assert.equal(vf30._resolveEvalTime(undefined), 0);

  // L6: Molecule2D merges both electronArrows and curvedArrows and catches duplicate IDs
  const molMerged = new Molecule2D({
    atoms: [
      { id: 'A', element: 'C', x: -60, y: 0, alwaysShow: true },
      { id: 'B', element: 'O', x: 60, y: 0, alwaysShow: true },
    ],
    bonds: [{ id: 'b1', from: 'A', to: 'B', order: 1 }],
    electronArrows: [{ id: 'e1', from: { atomId: 'A' }, to: { atomId: 'B' } }],
    curvedArrows: [{ id: 'c1', from: { atomId: 'B' }, to: { atomId: 'A' } }],
  });
  assert.equal(molMerged.electronArrows.length, 2);
  assert.throws(
    () =>
      new Molecule2D({
        atoms: [
          { id: 'A', element: 'C', x: -60, y: 0 },
          { id: 'B', element: 'O', x: 60, y: 0 },
        ],
        electronArrows: [{ id: 'dup', from: { atomId: 'A' }, to: { atomId: 'B' } }],
        curvedArrows: [{ id: 'dup', from: { atomId: 'B' }, to: { atomId: 'A' } }],
      }),
    /Duplicate/,
  );
});

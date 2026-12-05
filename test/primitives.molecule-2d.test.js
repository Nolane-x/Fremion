import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';

import {
  BOND_TYPES,
  ORBITAL_TYPES,
  Molecule2D,
  createReactionCoordinatePlot,
  syncStoichiometry,
} from '../src/primitives/molecule-2d.js';
import { MathExpr } from '../src/primitives/math-expr.js';
import { Axes } from '../src/primitives/axes.js';
import { Node, Group } from '../src/core/node.js';
import { Stage } from '../src/core/stage.js';
import { Camera } from '../src/core/camera.js';
import { Timeline } from '../src/core/timeline.js';
import { PALETTE } from '../src/core/palette.js';
import { auditSceneGeometry } from '../src/qa/visual-auditor.js';

const ROOT = path.resolve(import.meta.dirname, '..');

function createRecordingCtx() {
  const ops = [];
  const ctx = {
    fillStyle: '#000',
    strokeStyle: '#000',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    font: '16px sans-serif',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    shadowColor: 'rgba(0,0,0,0)',
    shadowBlur: 0,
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
    fill(rule) { ops.push(['fill', this.fillStyle, this.globalAlpha, rule ?? 'nonzero']); },
    stroke() { ops.push(['stroke', this.strokeStyle, this.lineWidth, this.globalAlpha]); },
    setLineDash(d) { ops.push(['setLineDash', [...d]]); },
    rect(x, y, w, h) { ops.push(['rect', x, y, w, h]); },
    fillRect(x, y, w, h) { ops.push(['fillRect', x, y, w, h, this.fillStyle]); },
    clip() { ops.push(['clip']); },
    translate(x, y) { ops.push(['translate', x, y]); },
    rotate(r) { ops.push(['rotate', r]); },
    scale(x, y) { ops.push(['scale', x, y]); },
    fillText(text, x, y) { ops.push(['fillText', text, x, y, this.font, this.fillStyle]); },
    measureText(str) {
      const m = String(this.font).match(/(\d+(?:\.\d+)?)px/);
      const size = m ? Number(m[1]) : 16;
      return {
        width: String(str).length * size * 0.55,
        actualBoundingBoxAscent: size * 0.8,
        actualBoundingBoxDescent: size * 0.2,
      };
    },
  };
  return { ctx, ops };
}

function assertFiniteOps(ops) {
  for (const op of ops) {
    for (let i = 1; i < op.length; i++) {
      if (typeof op[i] === 'number') {
        assert.ok(Number.isFinite(op[i]), `Non-finite draw arg in ${JSON.stringify(op)}`);
      }
    }
  }
}

test('G1: BOND_TYPES, ORBITAL_TYPES, Node inheritance, captureInitialState/resetToInitialState, and affine bounds', () => {
  assert.deepEqual(BOND_TYPES, ['single', 'double', 'triple', 'wedge', 'dash']);
  assert.deepEqual(ORBITAL_TYPES, ['s', 'p', 'sp', 'sp2', 'sp3']);
  assert.ok(Object.isFrozen(BOND_TYPES));
  assert.ok(Object.isFrozen(ORBITAL_TYPES));

  const empty = new Molecule2D();
  assert.ok(empty instanceof Node);
  assert.equal(empty.id, 'molecule');
  const eb = empty.getLocalBounds();
  assert.deepEqual(eb, { x: 0, y: 0, width: 0, height: 0 });
  assert.ok(!Object.is(eb.x, -0) && !Object.is(eb.y, -0));

  const mol = new Molecule2D({
    id: 'water',
    atoms: [
      { id: 'O', element: 'O', x: 0, y: 0, lonePairs: 2, hybridization: 'sp3' },
      { id: 'H1', element: 'H', x: -64, y: 42 },
      { id: 'H2', element: 'H', x: 64, y: 42 },
    ],
    bonds: [
      { id: 'b1', from: 'O', to: 'H1', type: 'single' },
      { id: 'b2', from: 'O', to: 'H2', type: 'wedge' },
    ],
    electronArrows: [
      { id: 'ea1', from: { atomId: 'O' }, to: { bondId: 'b1' }, electrons: 2 },
    ],
    drawProgress: 0.4,
    electronProgress: 0.5,
    orbitalOpacity: 0.8,
  });

  mol.captureInitialState();
  const initialBounds = mol.getLocalBounds();

  mol.drawProgress = 1;
  mol.electronProgress = 1;
  mol.orbitalOpacity = 0;
  mol.atoms[0].x = 200;
  mol.resetToInitialState();

  assert.equal(mol.drawProgress, 0.4);
  assert.equal(mol.electronProgress, 0.5);
  assert.equal(mol.orbitalOpacity, 0.8);
  assert.equal(mol.atoms[0].x, 0);
  assert.deepEqual(mol.getLocalBounds(), initialBounds);

  const grp = new Group({ x: 100, y: -50, rotation: Math.PI / 6, scale: 1.5 });
  grp.add(mol);
  const wb = mol.getWorldBounds();
  assert.ok(Number.isFinite(wb.x) && Number.isFinite(wb.y) && wb.width > initialBounds.width);
  const cam = new Camera({ x: 40, y: -20, zoom: 1.2 });
  const sb = mol.getScreenBounds(cam, 1920, 1080, 0);
  assert.ok(Number.isFinite(sb.x) && Number.isFinite(sb.y) && sb.width > 0 && sb.height > 0);
});

test('G2: Static compliance — zero Math.random, Date.now, Georgia, node:*, render/, studio/, or mutable global counters', async () => {
  const srcPath = path.join(ROOT, 'src', 'primitives', 'molecule-2d.js');
  const code = await fs.readFile(srcPath, 'utf8');

  assert.equal(/\bMath\.random\s*\(/.test(code), false, 'Forbidden Math.random()');
  assert.equal(/\bDate\.now\s*\(/.test(code), false, 'Forbidden Date.now()');
  assert.equal(/Georgia/i.test(code), false, 'Forbidden Georgia font reference');
  assert.equal(/from\s+['"]node:/.test(code), false, 'Forbidden static node:* import');
  assert.equal(/from\s+['"][^'"]*\/(render|studio)\//.test(code), false, 'Forbidden render/ or studio/ import');
  assert.equal(/\b_nextId\b/.test(code), false, 'Forbidden mutable _nextId counter');
});

test('G3: Timeline animateMechanism seek-invariance (0 -> 500 -> 120 -> 500) & zero-NaN subcurve', () => {
  const stage = new Stage({ width: 1920, height: 1080, fps: 60 });
  const tl = new Timeline({ fps: 60, seed: 2026 });
  tl.registerRoot(stage.root);

  const mol = new Molecule2D({
    id: 'sn2',
    atoms: [
      { id: 'Nu', element: 'HO', x: -180, y: 0, charge: -1, lonePairs: 3 },
      { id: 'C', element: 'C', x: 0, y: 0, hybridization: 'sp2' },
      { id: 'Lg', element: 'Br', x: 160, y: 0, lonePairs: 3 },
    ],
    bonds: [
      { id: 'c_lg', from: 'C', to: 'Lg', type: 'single' },
    ],
    electronArrows: [
      { id: 'attack', from: { atomId: 'Nu' }, to: { atomId: 'C' }, electrons: 2, curvature: 40 },
      { id: 'leave', from: { bondId: 'c_lg' }, to: { atomId: 'Lg' }, electrons: 1, curvature: 0 },
    ],
  });
  stage.add(mol);

  // Zero-progress subcurve produces empty segments and zero NaNs
  const subZero = mol.getElectronArrowSubcurve('attack', 0);
  assert.equal(subZero.segments.length, 0);
  assert.deepEqual(subZero.getLocalBounds(), { x: 0, y: 0, width: 0, height: 0 });

  // Curvature 0 fishhook arrow is valid and deterministic
  const subFish = mol.getElectronArrowSubcurve(1, 0.75);
  assert.equal(subFish.segments.length, 1);

  mol.animateMechanism(tl, { start: 0.5, bondDuration: 1.5, arrowDelay: 0.25, arrowDuration: 2.0 });
  tl.bake();

  const snapshotAt = (frame) => {
    tl.evaluateFrame(frame);
    const rec = createRecordingCtx();
    mol.render(rec.ctx, frame / 60, stage);
    assertFiniteOps(rec.ops);
    return {
      ops: rec.ops,
      bounds: mol.getLocalBounds(),
      drawProgress: mol.drawProgress,
      electronProgress: mol.electronProgress,
    };
  };

  const s0 = snapshotAt(0);
  const s500a = snapshotAt(500);
  const s120a = snapshotAt(120);
  const s500b = snapshotAt(500);
  const s120b = snapshotAt(120);

  assert.equal(s0.drawProgress, 0);
  assert.equal(s0.electronProgress, 0);
  assert.deepEqual(s500a, s500b);
  assert.deepEqual(s120a, s120b);
  assert.notDeepEqual(s120a.ops, s500a.ops);

  const audioGraph = tl.toAudioEventGraph();
  const presets = audioGraph.sfxEvents.map((e) => e.preset);
  assert.ok(presets.includes('pen'));
  assert.ok(presets.includes('whoosh'));
  assert.ok(presets.includes('chime'));
});

test('G4: Bonds (all 5 types + aromatic), labelMode clearance trim, lone-pair geometry, orbitals, and fishhook vs polar arrows', () => {
  const atoms = [
    { id: 'C1', element: 'C', x: -150, y: 0 },
    { id: 'C2', element: 'C', x: -50, y: 0 },
    { id: 'C3', element: 'C', x: 50, y: 0 },
    { id: 'N1', element: 'N', x: 150, y: 0, lonePairs: 1 },
    { id: 'O1', element: 'O', x: -150, y: 100, lonePairs: 2, charge: -1 },
    { id: 'H1', element: 'H', x: -50, y: 100 },
  ];
  const bonds = [
    { id: 'b_single', from: 'C1', to: 'C2', type: 'single', aromatic: true },
    { id: 'b_double', from: 'C2', to: 'C3', type: 'double' },
    { id: 'b_triple', from: 'C3', to: 'N1', type: 'triple' },
    { id: 'b_wedge', from: 'C1', to: 'O1', type: 'wedge' },
    { id: 'b_dash', from: 'C2', to: 'H1', type: 'dash' },
  ];

  const molAll = new Molecule2D({ atoms, bonds, labelMode: 'all', showHydrogens: true });
  const molHet = new Molecule2D({ atoms, bonds, labelMode: 'heteroatoms', showHydrogens: false });
  const molSkel = new Molecule2D({ atoms, bonds, labelMode: 'skeletal', showHydrogens: false });

  const recAll = createRecordingCtx();
  molAll.draw(recAll.ctx);
  assertFiniteOps(recAll.ops);
  const textsAll = recAll.ops.filter((op) => op[0] === 'fillText').map((op) => op[1]);
  assert.ok(textsAll.includes('C') && textsAll.includes('H') && textsAll.includes('N') && textsAll.includes('O'));

  const recHet = createRecordingCtx();
  molHet.draw(recHet.ctx);
  const textsHet = recHet.ops.filter((op) => op[0] === 'fillText').map((op) => op[1]);
  // C2 has 3 bonds -> hidden; H1 hidden since showHydrogens=false
  assert.ok(!textsHet.includes('H'));
  assert.ok(textsHet.includes('N') && textsHet.includes('O'));

  const recSkel = createRecordingCtx();
  molSkel.draw(recSkel.ctx);
  const textsSkel = recSkel.ops.filter((op) => op[0] === 'fillText').map((op) => op[1]);
  assert.ok(!textsSkel.includes('C'));
  assert.ok(textsSkel.includes('N'));

  // Clearance trim check: in skeletal mode C1-C2 bond starts closer to C1 center than in 'all' mode
  const singleMovesAll = recAll.ops.find((op) => op[0] === 'moveTo');
  const singleMovesSkel = recSkel.ops.find((op) => op[0] === 'moveTo');
  assert.ok(singleMovesSkel[1] < singleMovesAll[1], 'Skeletal mode removes atomRadius clearance around C');

  // Lone pairs avoid incident bonds (O1 has 1 bond up toward C1 -> -PI/2; lone pairs should not point at -PI/2)
  assert.equal(molAll._cachedLonePairs.filter((lp) => lp.atomId === 'O1').length, 2);
  for (const lp of molAll._cachedLonePairs.filter((x) => x.atomId === 'O1')) {
    for (const d of lp.dots) {
      const ang = Math.atan2(d.y - 100, d.x - (-150));
      const distToUpBond = Math.abs(Math.atan2(Math.sin(ang + Math.PI / 2), Math.cos(ang + Math.PI / 2)));
      assert.ok(distToUpBond > Math.PI / 4, `Lone pair dot too close to incident bond: ${distToUpBond}`);
    }
  }

  // Test all 5 orbital types and orbitalOpacity
  const orbMol = new Molecule2D({
    atoms: [
      { id: 'A0', element: 'H', x: 0, y: 0, hybridization: 's' },
      { id: 'A1', element: 'C', x: 140, y: 0, hybridization: 'p' },
      { id: 'A2', element: 'C', x: 280, y: 0, hybridization: 'sp' },
      { id: 'A3', element: 'C', x: 420, y: 0, hybridization: 'sp2' },
      { id: 'A4', element: 'C', x: 560, y: 0, hybridization: 'sp3' },
    ],
  });
  const recOrb = createRecordingCtx();
  orbMol.draw(recOrb.ctx);
  assertFiniteOps(recOrb.ops);
  assert.ok(recOrb.ops.some((op) => op[0] === 'bezierCurveTo'));

  const bOrbOn = orbMol.getLocalBounds();
  orbMol.orbitalOpacity = 0;
  const bOrbOff = orbMol.getLocalBounds();
  assert.ok(bOrbOn.height > bOrbOff.height, 'Orbitals contribute exact cubicBounds when orbitalOpacity > 0');

  // Fishhook (1e-) uses stroke single barb vs polar (2e-) uses filled triangle
  const arrowMol = new Molecule2D({
    atoms: [
      { id: 'A', element: 'A', x: -80, y: 0 },
      { id: 'B', element: 'B', x: 80, y: 0 },
    ],
    electronArrows: [
      { id: 'fish', from: { atomId: 'A' }, to: { atomId: 'B' }, electrons: 1, curvature: 30 },
      { id: 'polar', from: { atomId: 'B' }, to: { atomId: 'A' }, electrons: 2, curvature: 30 },
    ],
  });
  assert.deepEqual(arrowMol.getAtomPosition('A'), { x: -80, y: 0 });
  assert.equal(arrowMol.getAtomPosition('MISSING'), null);
  assert.equal(arrowMol.getBondMidpoint('MISSING'), null);

  const recArr = createRecordingCtx();
  arrowMol.draw(recArr.ctx);
  assertFiniteOps(recArr.ops);
  const fillOps = recArr.ops.filter((op) => op[0] === 'fill');
  assert.equal(fillOps.length, 1, 'Only the 2e- polar arrow draws a filled arrowhead');
});

test('G4/G5: createReactionCoordinatePlot exact barrier math, NFC Vietnamese, VisualAuditor compliance', () => {
  const nfdX = 'Tie\u0302\u0301n tri\u0300nh pha\u0309n u\u031b\u0301ng (\u03be)';
  const nfdY = 'Na\u0306ng lu\u031b\u03a3o\u031bng';
  const plot = createReactionCoordinatePlot({
    width: 720,
    height: 400,
    reactantEnergy: 0.2,
    activationEnergy: 1.5,
    productEnergy: -0.4,
    peakCoord: 0.42,
    sigma: 0.14,
    xLabel: nfdX,
    yLabel: nfdY,
    reactionProgress: 0.42,
  });

  assert.ok(plot.group instanceof Group);
  assert.ok(plot.axes instanceof Axes);
  assert.equal(plot.axes.xLabel, nfdX.normalize('NFC'));
  assert.equal(plot.axes.yLabel, nfdY.normalize('NFC'));
  assert.equal(plot.barrierArrow.meta.allowOverlap, true);
  assert.equal(plot.enthalpyArrow.meta.allowOverlap, true);
  assert.equal(plot.marker.meta.allowOverlap, true);
  assert.equal(plot.barrierArrow.parent, plot.axes);
  assert.equal(plot.enthalpyArrow.parent, plot.axes);
  assert.equal(plot.marker.parent, plot.axes);

  const p0 = plot.evaluateProgress(0);
  const pPeak = plot.evaluateProgress(0.42);
  const p1 = plot.evaluateProgress(1);

  assert.ok(Math.abs(p0.energy - 0.2) < 1e-12);
  assert.ok(Math.abs(pPeak.energy - 1.5) < 1e-12);
  assert.ok(Math.abs(p1.energy - (-0.4)) < 1e-12);

  // Zero overshoot above activationEnergy or below min(E_r, E_p)
  for (let i = 0; i <= 200; i++) {
    const xi = i / 200;
    const pt = plot.evaluateProgress(xi);
    assert.ok(pt.energy <= 1.5 + 1e-12, `Overshoot at xi=${xi}: ${pt.energy}`);
    assert.ok(pt.energy >= -0.4 - 1e-12, `Undershoot at xi=${xi}: ${pt.energy}`);
  }

  // Extreme large sigma triggers smoothstep fallback without overshoot or NaN
  const widePlot = createReactionCoordinatePlot({
    reactantEnergy: 0,
    activationEnergy: 2,
    productEnergy: -1,
    peakCoord: 0.5,
    sigma: 1e6,
  });
  assert.ok(Math.abs(widePlot.evaluateProgress(0).energy - 0) < 1e-12);
  assert.ok(Math.abs(widePlot.evaluateProgress(0.5).energy - 2) < 1e-12);
  assert.ok(Math.abs(widePlot.evaluateProgress(1).energy - (-1)) < 1e-12);

  // VisualAuditor Pass 1 on an Obsidian stage
  const stage = new Stage({ width: 1920, height: 1080, fps: 60 });
  const tl = new Timeline({ fps: 60, seed: 101 });
  tl.registerRoot(stage.root);
  const mol = new Molecule2D({
    x: -460,
    y: 0,
    atoms: [
      { id: 'C', element: 'C', x: 0, y: 0, hybridization: 'sp2' },
      { id: 'O', element: 'O', x: 90, y: 0, lonePairs: 2 },
    ],
    bonds: [{ id: 'co', from: 'C', to: 'O', type: 'double' }],
  });
  plot.group.x = 340;
  plot.group.y = 0;
  stage.add(mol, plot.group);

  const report = auditSceneGeometry(stage, tl, [0], { hasTimelineRuler: false });
  const errors = report.violations.filter((v) => v.severity === 'error');
  assert.equal(errors.length, 0, `Unexpected VisualAuditor errors: ${JSON.stringify(errors)}`);
});

test('G5: Vietnamese NFC, Georgia stripping, syncStoichiometry (MathExpr.getPart + squashStretch + AudioEventGraph)', () => {
  const nfdElem = 'Na\u0306ng';
  const mol = new Molecule2D({
    id: 'ch4',
    x: -400,
    y: 120,
    fontFamily: 'Georgia, "Be Vietnam Pro"',
    atoms: [
      { id: 'C', element: 'C', x: 0, y: 0 },
      { id: 'X', element: nfdElem, x: 90, y: 0, alwaysShow: true },
    ],
    bonds: [{ from: 'C', to: 'X', type: 'single' }],
  });
  assert.equal(mol.atoms[1].element, nfdElem.normalize('NFC'));
  assert.equal(mol.fontFamily.includes('Georgia'), false);

  const stage = new Stage({ width: 1920, height: 1080, fps: 60 });
  const eq = new MathExpr({
    id: 'stoich',
    latex: '\\htmlId{fm_tok_stoich_c1}{2}H_2 + \\htmlId{fm_tok_stoich_c2}{1}O_2 \\rightarrow \\htmlId{fm_tok_stoich_c3}{2}H_2O',
    x: 0,
    y: -260,
    fontSize: 48,
  });
  stage.add(mol, eq);

  const tl = new Timeline({ fps: 60, seed: 42 });
  tl.registerRoot(stage.root);

  const res = syncStoichiometry(tl, eq, [
    { partId: 'c1', molecule: mol, coefficient: 2, scalePulse: 1.15 },
    { partId: 'c2', coefficient: 1 },
    { partId: 'c3', molecule: mol, coefficient: 2 },
  ], { start: 0.2, stepDelay: 0.3, holdDuration: 0.5 });

  assert.equal(res.highlights.length, 3);
  assert.equal(res.sfxCount, 4); // 3 ticks + 1 chime
  for (const hl of res.highlights) {
    assert.equal(hl.meta.allowOverlap, true);
    assert.equal(hl.parent, stage.root);
  }

  tl.bake();
  // During first step, mol squashStretch preserves sx * sy = 1
  tl.evaluateFrame(Math.round((0.2 + 0.25) * 60));
  assert.ok(Math.abs(mol.scaleX * mol.scaleY - 1) < 1e-6);
  assert.ok(mol.scaleY > 1.01 || mol.scaleX > 1.01);

  const audioGraph = tl.toAudioEventGraph();
  const ticks = audioGraph.sfxEvents.filter((e) => e.preset === 'tick');
  const chimes = audioGraph.sfxEvents.filter((e) => e.preset === 'chime');
  assert.equal(ticks.length, 3);
  assert.equal(chimes.length, 1);
  assert.ok(ticks[1].pitch > ticks[0].pitch && ticks[2].pitch > ticks[1].pitch);

  const report = auditSceneGeometry(stage, tl, [0, 30], { hasTimelineRuler: false });
  const errors = report.violations.filter((v) => v.severity === 'error');
  assert.equal(errors.length, 0, `Unexpected errors: ${JSON.stringify(errors)}`);
});

test('G6 / Law 2: Loud TypeError, RangeError, and Error on invalid inputs, self-bonds, IDs, and unknown easings', () => {
  assert.throws(() => new Molecule2D({ atoms: 'not-array' }), TypeError);
  assert.throws(() => new Molecule2D({ bonds: {} }), TypeError);
  assert.throws(() => new Molecule2D({ orbitals: 123 }), TypeError);
  assert.throws(() => new Molecule2D({ electronArrows: 'bad' }), TypeError);

  assert.throws(() => new Molecule2D({ bondLength: 0 }), RangeError);
  assert.throws(() => new Molecule2D({ bondLength: -10 }), RangeError);
  assert.throws(() => new Molecule2D({ dashCount: 1 }), RangeError);
  assert.throws(() => new Molecule2D({ dashCount: 4.5 }), RangeError);
  assert.throws(() => new Molecule2D({ labelMode: 'compact' }), RangeError);

  assert.throws(() => new Molecule2D({
    atoms: [{ id: 'A', element: 'C', x: NaN, y: 0 }],
  }), RangeError);

  assert.throws(() => new Molecule2D({
    atoms: [
      { id: 'A', element: 'C', x: 0, y: 0 },
      { id: 'A', element: 'C', x: 50, y: 0 },
    ],
  }), Error);

  assert.throws(() => new Molecule2D({
    atoms: [{ id: 'A', element: 'C', x: 0, y: 0 }],
    bonds: [{ from: 'A', to: 'A', type: 'single' }],
  }), Error);

  assert.throws(() => new Molecule2D({
    atoms: [{ id: 'A', element: 'C', x: 0, y: 0 }],
    bonds: [{ from: 'A', to: 'MISSING', type: 'single' }],
  }), Error);

  assert.throws(() => new Molecule2D({
    atoms: [
      { id: 'A', element: 'C', x: 0, y: 0 },
      { id: 'B', element: 'C', x: 80, y: 0 },
    ],
    bonds: [{ from: 'A', to: 'B', type: 'quadruple' }],
  }), RangeError);

  assert.throws(() => new Molecule2D({
    atoms: [{ id: 'A', element: 'C', x: 0, y: 0, hybridization: 'sp4' }],
  }), RangeError);

  assert.throws(() => new Molecule2D({
    atoms: [{ id: 'A', element: 'C', x: 0, y: 0 }],
    orbitals: [{ atomId: 'MISSING', type: 's' }],
  }), Error);

  assert.throws(() => new Molecule2D({
    atoms: [{ id: 'A', element: 'C', x: 0, y: 0 }],
    electronArrows: [{ from: { atomId: 'A' }, to: { x: 40, y: 0 }, electrons: 3 }],
  }), RangeError);

  assert.throws(() => new Molecule2D({
    atoms: [{ id: 'A', element: 'C', x: 0, y: 0 }],
    electronArrows: [{ from: { bondId: 'MISSING' }, to: { atomId: 'A' }, electrons: 2 }],
  }), Error);

  const validMol = new Molecule2D({
    atoms: [
      { id: 'A', element: 'C', x: 0, y: 0 },
      { id: 'B', element: 'C', x: 0, y: 0 }, // degenerate coincident atoms
    ],
    bonds: [{ id: 'b0', from: 'A', to: 'B', type: 'single' }],
    electronArrows: [{ id: 'e0', from: { atomId: 'A' }, to: { atomId: 'B' }, electrons: 2 }],
  });
  const recDegen = createRecordingCtx();
  validMol.draw(recDegen.ctx);
  assertFiniteOps(recDegen.ops);
  assert.throws(() => validMol.getElectronArrowSubcurve('missing', 0.5), Error);
  assert.throws(() => validMol.getElectronArrowSubcurve(99, 0.5), Error);

  const tl = new Timeline();
  assert.throws(() => validMol.animateMechanism(null), TypeError);
  assert.throws(() => validMol.animateMechanism(tl, { ease: 'nonexistent.ease' }), Error);

  assert.throws(() => createReactionCoordinatePlot({ sigma: 0 }), RangeError);
  assert.throws(() => createReactionCoordinatePlot({ peakCoord: 0.02 }), RangeError);
  assert.throws(() => createReactionCoordinatePlot({ peakCoord: 0.98 }), RangeError);
  assert.throws(() => createReactionCoordinatePlot({
    reactantEnergy: 1,
    activationEnergy: 0.5,
    productEnergy: 0,
  }), RangeError);

  const eq = new MathExpr({ latex: '\\htmlId{fm_tok_eq_a}{H_2}' });
  assert.throws(() => syncStoichiometry(null, eq, []), TypeError);
  assert.throws(() => syncStoichiometry(tl, {}, []), TypeError);
  assert.throws(() => syncStoichiometry(tl, eq, 'bad'), TypeError);
  assert.throws(() => syncStoichiometry(tl, eq, [], { ease: 'bad.ease' }), Error);
  assert.throws(() => syncStoichiometry(tl, eq, [{ partId: 'unknown' }]), Error);
});

test('Regression: animateMechanism opts.at & non-negative start, multi-char label/charge bounds, color digest invalidation, and opts guard', () => {
  // 1. Constructor null/primitive opts guard
  const nullMol = new Molecule2D(null);
  assert.ok(nullMol instanceof Molecule2D);
  assert.deepEqual(nullMol.getLocalBounds(), { x: 0, y: 0, width: 0, height: 0 });
  assert.throws(() => new Molecule2D(123), TypeError);
  assert.throws(() => new Molecule2D('invalid'), TypeError);
  assert.throws(() => new Molecule2D([]), TypeError);

  // 2. animateMechanism supports opts.at without advancing cursor, rejects negative start/at
  const mechMol = new Molecule2D({
    atoms: [
      { id: 'A', element: 'C', x: -40, y: 0 },
      { id: 'B', element: 'O', x: 40, y: 0, lonePairs: 2 },
    ],
    bonds: [{ id: 'b1', from: 'A', to: 'B', type: 'double' }],
    electronArrows: [{ id: 'ea1', from: { atomId: 'B' }, to: { atomId: 'A' }, electrons: 2 }],
  });

  const tlAt = new Timeline({ fps: 60, seed: 7 });
  mechMol.animateMechanism(tlAt, { at: 2.5, bondDuration: 0.8, arrowDelay: 0.1, arrowDuration: 0.6 });
  assert.equal(tlAt.tweens.length, 2);
  assert.equal(tlAt.tweens[0].start, 2.5);
  assert.ok(Math.abs(tlAt.tweens[1].start - 3.4) < 1e-12);
  assert.equal(tlAt.cursor, 0);

  // When both at and start omitted, defaults to timeline.cursor and advances cursor
  const tlCursor = new Timeline({ fps: 60, seed: 8 });
  tlCursor.cursor = 1.25;
  mechMol.animateMechanism(tlCursor, { bondDuration: 0.5, arrowDelay: 0.2, arrowDuration: 0.3 });
  assert.equal(tlCursor.tweens[0].start, 1.25);
  assert.ok(Math.abs(tlCursor.cursor - 2.25) < 1e-12);

  // Negative start or at throws RangeError; non-object opts throws TypeError
  assert.throws(() => mechMol.animateMechanism(tlAt, { start: -1 }), RangeError);
  assert.throws(() => mechMol.animateMechanism(tlAt, { at: -0.5 }), RangeError);
  assert.throws(() => mechMol.animateMechanism(tlAt, { at: Number.NaN }), RangeError);
  assert.throws(() => mechMol.animateMechanism(tlAt, 'bad'), TypeError);

  // 3. getLocalBounds encloses multi-character chemical group labels and formal charges
  const longGroup = new Molecule2D({
    atoms: [{ id: 'g', element: 'CH2CH2COOH', x: 0, y: 0, alwaysShow: true }],
    fontSize: 28,
  });
  const recLong = createRecordingCtx();
  longGroup.draw(recLong.ctx);
  recLong.ctx.font = `normal ${longGroup.fontWeight} ${longGroup.fontSize}px ${longGroup.fontFamily}`;
  const measuredLongW = recLong.ctx.measureText('CH2CH2COOH').width;
  const longBounds = longGroup.getLocalBounds();
  assert.ok(longBounds.width > 36, `Expected width > 36 for CH2CH2COOH, got ${longBounds.width}`);
  assert.ok(longBounds.x <= -measuredLongW * 0.5, `Bounds minX ${longBounds.x} must enclose -${measuredLongW * 0.5}`);
  assert.ok(
    longBounds.x + longBounds.width >= measuredLongW * 0.5,
    `Bounds maxX ${longBounds.x + longBounds.width} must enclose +${measuredLongW * 0.5}`,
  );

  const chargedGroup = new Molecule2D({
    atoms: [{ id: 'n', element: 'NH3', x: 10, y: 20, charge: '2+', alwaysShow: true }],
    fontSize: 28,
  });
  const recCharge = createRecordingCtx();
  chargedGroup.draw(recCharge.ctx);
  const chargeFontSize = Math.max(11, Math.round(chargedGroup.fontSize * 0.62));
  recCharge.ctx.font = `normal 600 ${chargeFontSize}px ${chargedGroup.fontFamily}`;
  const measuredChargeW = recCharge.ctx.measureText('2+').width;
  const chargeCx = 10 + chargedGroup.fontSize * 0.56;
  const chargeCy = 20 - chargedGroup.fontSize * 0.42;
  const chargedBounds = chargedGroup.getLocalBounds();
  assert.ok(
    chargedBounds.x + chargedBounds.width >= chargeCx + measuredChargeW * 0.5,
    `Bounds maxX ${chargedBounds.x + chargedBounds.width} must enclose charge right edge ${chargeCx + measuredChargeW * 0.5}`,
  );
  assert.ok(
    chargedBounds.y <= chargeCy - chargeFontSize * 0.5,
    `Bounds minY ${chargedBounds.y} must enclose charge top edge ${chargeCy - chargeFontSize * 0.5}`,
  );

  // 4. Post-construction mol.color mutation invalidates _computeDigest and updates lone-pair dots
  const lpMol = new Molecule2D({
    atoms: [
      { id: 'C', element: 'C', x: 0, y: 0 },
      { id: 'O', element: 'O', x: 84, y: 0, lonePairs: 2 },
    ],
    bonds: [{ id: 'co', from: 'C', to: 'O', type: 'double' }],
    color: '#F5F5F7',
  });
  lpMol.captureInitialState();

  const recBefore = createRecordingCtx();
  lpMol.draw(recBefore.ctx);
  const lpFillsBefore = recBefore.ops.filter((op) => op[0] === 'fill').map((op) => op[1]);
  assert.ok(lpFillsBefore.length >= 4 && lpFillsBefore.every((c) => c === '#F5F5F7'));

  lpMol.color = '#60A5FA';
  const recAfter = createRecordingCtx();
  lpMol.draw(recAfter.ctx);
  const lpFillsAfter = recAfter.ops.filter((op) => op[0] === 'fill').map((op) => op[1]);
  assert.ok(lpFillsAfter.length >= 4 && lpFillsAfter.every((c) => c === '#60A5FA'));

  lpMol.resetToInitialState();
  const recReset = createRecordingCtx();
  lpMol.draw(recReset.ctx);
  const lpFillsReset = recReset.ops.filter((op) => op[0] === 'fill').map((op) => op[1]);
  assert.ok(lpFillsReset.length >= 4 && lpFillsReset.every((c) => c === '#F5F5F7'));
});

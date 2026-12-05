import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Iso3D, CONIC_PRESETS, computeTorque } from '../src/primitives/iso3d.js';
import { Group } from '../src/core/node.js';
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
    font: '18px sans-serif',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    globalAlpha: 1,
    save() { ops.push(['save']); },
    restore() { ops.push(['restore']); },
    beginPath() { ops.push(['beginPath']); },
    moveTo(x, y) { ops.push(['moveTo', x, y]); },
    lineTo(x, y) { ops.push(['lineTo', x, y]); },
    arc(x, y, r, s, e) { ops.push(['arc', x, y, r, s, e]); },
    closePath() { ops.push(['closePath']); },
    setLineDash(dash) { ops.push(['setLineDash', dash.slice()]); },
    fill() { ops.push(['fill', this.fillStyle]); },
    stroke() { ops.push(['stroke', this.strokeStyle, this.lineWidth]); },
    fillText(text, x, y) { ops.push(['fillText', text, x, y, this.font, this.fillStyle]); },
    translate(x, y) { ops.push(['translate', x, y]); },
    rotate(r) { ops.push(['rotate', r]); },
    scale(x, y) { ops.push(['scale', x, y]); },
  };
  return { ctx, ops };
}

test('Iso3D supports all shapes (cube, box, cone, cylinder, pyramid, prism, plane, custom) and size vs WxHxD', () => {
  for (const shape of ['cube', 'box', 'cone', 'cylinder', 'pyramid', 'prism', 'plane']) {
    const iso = new Iso3D({ shape, size: 160, yaw: 0.5, pitch: 0.5 });
    const lb = iso.getLocalBounds();
    assert.ok(Number.isFinite(lb.x) && Number.isFinite(lb.y));
    assert.ok(lb.width > 50 && lb.height > 20, `${shape} bounds too small: ${JSON.stringify(lb)}`);
    const { ctx, ops } = createRecordingCtx();
    iso.draw(ctx);
    assert.ok(ops.some((op) => op[0] === 'stroke'), `${shape} should emit strokes`);
    for (const op of ops) {
      if (op[0] === 'moveTo' || op[0] === 'lineTo') {
        assert.ok(Number.isFinite(op[1]) && Number.isFinite(op[2]), `Non-finite vertex in ${shape}`);
      }
    }
  }

  // width / height / depth override
  const rectPrism = new Iso3D({ width: 300, height: 120, depth: 80, yaw: 0, pitch: 0 });
  const rpb = rectPrism.getLocalBounds();
  assert.ok(Math.abs(rpb.width - 300) < 1e-6);
  assert.ok(Math.abs(rpb.height - 120) < 1e-6);

  // Custom vertices + faces
  const custom = new Iso3D({
    vertices: [
      { x: -40, y: -40, z: 40 },
      { x: 40, y: -40, z: 40 },
      { x: 0, y: 50, z: 40 },
    ],
    faces: [[0, 1, 2]],
    closed: false,
    yaw: 0,
    pitch: 0,
  });
  const cb = custom.getLocalBounds();
  assert.ok(Math.abs(cb.width - 80) < 1e-6 && Math.abs(cb.height - 90) < 1e-6);
});

test('Iso3D gimbal-safe Rz*Rx*Ry projection, pitch = ±PI/2, and 0x0x0 degenerate bounds', () => {
  const cam = new Camera();
  for (const pitch of [Math.PI / 2, -Math.PI / 2]) {
    const poleCube = new Iso3D({ shape: 'cube', size: 160, yaw: Math.PI / 4, pitch });
    const p = poleCube.project(80, 80, 80);
    assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z));

    for (const box of [poleCube.getLocalBounds(), poleCube.getWorldBounds(), poleCube.getScreenBounds(cam)]) {
      assert.ok(
        Number.isFinite(box.x) && Number.isFinite(box.y)
        && Number.isFinite(box.width) && Number.isFinite(box.height),
      );
      assert.ok(box.width > 0 && box.height > 0);
    }

    const zeroIso = new Iso3D({ pitch, yaw: Math.PI / 4, width: 0, height: 0, depth: 0 });
    for (const box of [zeroIso.getLocalBounds(), zeroIso.getWorldBounds(), zeroIso.getScreenBounds(cam)]) {
      assert.ok(
        Number.isFinite(box.x) && Number.isFinite(box.y)
        && Number.isFinite(box.width) && Number.isFinite(box.height),
      );
      assert.equal(box.width, 0);
      assert.equal(box.height, 0);
    }
    const { ctx, ops } = createRecordingCtx();
    zeroIso.draw(ctx);
    assert.equal(ops.length, 0);
  }
});

test('Iso3D performs back-face culling, painter depth sort, rim shading, and #60A5FA cutting plane intersection', () => {
  // Cube with backfaceCull = true draws <= 3 faces (6 total, at most 3 visible)
  const culled = new Iso3D({ shape: 'cube', size: 140, yaw: 0.6, pitch: 0.5, backfaceCull: true });
  const recCulled = createRecordingCtx();
  culled.draw(recCulled.ctx);
  const culledFills = recCulled.ops.filter((op) => op[0] === 'fill');
  assert.ok(culledFills.length >= 1 && culledFills.length <= 3, `Expected 1..3 culled cube faces, got ${culledFills.length}`);

  const unculled = new Iso3D({ shape: 'cube', size: 140, yaw: 0.6, pitch: 0.5, backfaceCull: false });
  const recUnculled = createRecordingCtx();
  unculled.draw(recUnculled.ctx);
  assert.equal(recUnculled.ops.filter((op) => op[0] === 'fill').length, 6);

  // Cutting plane intersection (#60A5FA) on cone & cube
  const coneSlice = new Iso3D({
    shape: 'cone',
    size: 160,
    yaw: 0.4,
    pitch: 0.5,
    sliceColor: PALETTE.accentSlate,
    stroke: PALETTE.inkPure,
    rimColor: PALETTE.inkDim,
  });
  const recSlice = createRecordingCtx();
  coneSlice.draw(recSlice.ctx);
  const strokes = recSlice.ops.filter((op) => op[0] === 'stroke');
  assert.ok(strokes.some((s) => s[1] === PALETTE.accentSlate), 'Expected #60A5FA cutting plane stroke');
  assert.ok(strokes.some((s) => s[1] === PALETTE.inkPure), 'Expected #FFFFFF primary stroke');
});

test('Iso3D affine Group bounds, Timeline seek invariance, and zero Math.random/static node:*', async () => {
  const src = await fs.readFile(path.join(ROOT, 'src', 'primitives', 'iso3d.js'), 'utf8');
  assert.equal(/Math\.random\s*\(/.test(src), false);
  assert.equal(/from\s+['"]node:/.test(src), false);
  assert.equal(/Georgia/i.test(src), false);

  const stage = new Stage({ grainOpacity: 0 });
  const grp = new Group({ x: 100, y: -50, scale: 1.5, rotation: Math.PI / 6 });
  const iso = new Iso3D({ shape: 'cylinder', size: 120, yaw: 0, pitch: 0.4 });
  grp.add(iso);
  stage.add(grp);

  const lb = iso.getLocalBounds();
  const wb = iso.getWorldBounds();
  const expectedW = (lb.width * Math.abs(Math.cos(Math.PI / 6)) + lb.height * Math.abs(Math.sin(Math.PI / 6))) * 1.5;
  const expectedH = (lb.width * Math.abs(Math.sin(Math.PI / 6)) + lb.height * Math.abs(Math.cos(Math.PI / 6))) * 1.5;
  assert.ok(Math.abs(wb.width - expectedW) < 1e-6);
  assert.ok(Math.abs(wb.height - expectedH) < 1e-6);

  const cam = new Camera({ zoom: 1.25 });
  const sb = iso.getScreenBounds(cam, 1920, 1080, 0);
  assert.ok(Math.abs(sb.width - wb.width * 1.25) < 1e-6);

  const tl = new Timeline({ fps: 60 });
  tl.registerRoot(stage.root);
  tl.to(iso, { yaw: Math.PI * 1.5, sliceY: 30 }, { at: 0, duration: 1 });
  tl.bake();

  tl.evaluateFrame(30);
  const recA = createRecordingCtx();
  iso.draw(recA.ctx);
  const yaw30 = iso.yaw;

  tl.evaluateFrame(0);
  assert.equal(iso.yaw, 0);
  tl.evaluateFrame(30);
  assert.equal(iso.yaw, yaw30);
  const recB = createRecordingCtx();
  iso.draw(recB.ctx);
  assert.deepEqual(recA.ops, recB.ops);
});

test('Iso3D skips custom faces with out-of-bounds vertex indices without throwing', () => {
  const malformedOnly = new Iso3D({
    vertices: [
      { x: -10, y: -10, z: 0 },
      { x: 10, y: -10, z: 0 },
      { x: 10, y: 10, z: 0 },
    ],
    faces: [[0, 1, 2, 99], [0, 1], [0, 1, 2, -1]],
    showSlice: true,
    sliceY: 0,
    yaw: 0,
    pitch: 0,
  });

  const lb = malformedOnly.getLocalBounds();
  assert.ok(Number.isFinite(lb.x) && Number.isFinite(lb.y) && Number.isFinite(lb.width) && Number.isFinite(lb.height));
  assert.equal(lb.width, 20);
  assert.equal(lb.height, 20);

  const recMalformed = createRecordingCtx();
  assert.doesNotThrow(() => malformedOnly.draw(recMalformed.ctx));
  assert.equal(recMalformed.ops.filter((op) => op[0] === 'fill').length, 0);

  // Valid face alongside malformed quad face still renders the valid face
  const mixed = new Iso3D({
    vertices: [
      { x: -20, y: -20, z: 10 },
      { x: 20, y: -20, z: 10 },
      { x: 0, y: 20, z: 10 },
    ],
    faces: [[0, 1, 2], [0, 1, 2, 99]],
    closed: false,
    yaw: 0,
    pitch: 0,
  });
  const recMixed = createRecordingCtx();
  assert.doesNotThrow(() => mixed.draw(recMixed.ctx));
  assert.equal(recMixed.ops.filter((op) => op[0] === 'fill').length, 1);
});


test('Iso3D Wave 2 CONIC_PRESETS on doublecone, double-cone alias, and cone with exact Dandelin eccentricity', () => {
  assert.deepEqual(CONIC_PRESETS, ['circle', 'ellipse', 'parabola', 'hyperbola']);

  // Verify double-cone alias and outward backface culling
  const dcAlias = new Iso3D({ shape: 'double-cone', size: 160, conicPreset: 'circle', backfaceCull: true });
  assert.equal(dcAlias.shape, 'doublecone');
  assert.equal(dcAlias.showSlice, true);
  assert.equal(dcAlias.showSlicePlane, true);
  const dcRec = createRecordingCtx();
  dcAlias.draw(dcRec.ctx);
  const dcFills = dcRec.ops.filter((op) => op[0] === 'fill');
  assert.ok(dcFills.length > 0 && dcFills.length < 48 * 2 + 2, 'backfaceCull should cull rear doublecone faces');

  const configs = [
    { label: 'default_doublecone', shape: 'doublecone', width: 160, height: 160, depth: 160, sliceAzimuth: 0 },
    { label: 'tall_doublecone', shape: 'doublecone', width: 40, height: 400, depth: 40, sliceAzimuth: 0.7 },
    { label: 'elliptical_doublecone', shape: 'doublecone', width: 200, height: 160, depth: 100, sliceAzimuth: 0.5 },
    { label: 'single_cone', shape: 'cone', width: 160, height: 160, depth: 160, sliceAzimuth: 0.3 },
  ];

  for (const cfg of configs) {
    const isCircular = cfg.width === cfg.depth;
    const isDouble = cfg.shape === 'doublecone';
    const H = cfg.height;
    const kx = isDouble ? cfg.width / H : cfg.width / (2 * H);
    const kz = isDouble ? cfg.depth / H : cfg.depth / (2 * H);
    const halfAngle = Math.atan(kx);

    for (const preset of CONIC_PRESETS) {
      const iso = new Iso3D({
        shape: cfg.shape,
        width: cfg.width,
        height: cfg.height,
        depth: cfg.depth,
        sliceAzimuth: cfg.sliceAzimuth,
        conicPreset: preset,
      });

      const conic = iso.getConicSection();
      assert.ok(conic, `${cfg.label}/${preset} should produce conic section`);
      assert.equal(conic.planeCorners.length, 4);

      if (preset === 'hyperbola') {
        assert.ok(iso.sliceTilt <= 0.495 * Math.PI + 1e-12, `${cfg.label} hyperbola tilt must be capped at 0.495*PI`);
      }

      if (preset === 'circle') {
        assert.equal(conic.kind, isCircular ? 'circle' : 'ellipse');
        assert.equal(conic.branches.length, 1);
        assert.equal(conic.closed, true);
        if (isCircular) assert.equal(conic.eccentricity, 0);
      } else if (preset === 'ellipse') {
        assert.equal(conic.kind, 'ellipse');
        assert.equal(conic.branches.length, 1);
        assert.ok(conic.eccentricity > 0 && conic.eccentricity < 1, `${cfg.label} ellipse e=${conic.eccentricity}`);
      } else if (preset === 'parabola') {
        assert.equal(conic.kind, 'parabola');
        assert.equal(conic.branches.length, 1);
        assert.equal(conic.closed, false);
        assert.ok(Math.abs(conic.eccentricity - 1) < 1e-6, `${cfg.label} parabola e=${conic.eccentricity}`);
      } else if (preset === 'hyperbola') {
        assert.equal(conic.kind, 'hyperbola');
        assert.equal(conic.closed, false);
        assert.ok(conic.eccentricity > 1, `${cfg.label} hyperbola e=${conic.eccentricity}`);
        if (isDouble) {
          assert.equal(conic.branches.length, 2, `${cfg.label} doublecone hyperbola must have 2 disjoint branches`);
          const b0Upper = conic.branches[0].every((p) => p.y > 0);
          const b1Lower = conic.branches[1].every((p) => p.y < 0);
          assert.ok(b0Upper && b1Lower, 'Doublecone hyperbola branches must lie strictly on opposite nappes');
        } else {
          assert.equal(conic.branches.length, 1, 'Single cone hyperbola must have 1 branch');
        }
      }

      if (isCircular) {
        const expectedE = Math.sin(iso.sliceTilt) / Math.cos(halfAngle);
        assert.ok(
          Math.abs(conic.eccentricity - expectedE) < 1e-6,
          `${cfg.label}/${preset} Dandelin eccentricity mismatch: got ${conic.eccentricity}, expected ${expectedE}`,
        );
      }

      // Verify every sampled point lies on the cone surface and the cutting plane within [-H/2, +H/2]
      const nx = -Math.sin(iso.sliceTilt) * Math.sin(iso.sliceAzimuth);
      const ny = Math.cos(iso.sliceTilt);
      const nz = Math.sin(iso.sliceTilt) * Math.cos(iso.sliceAzimuth);
      const planeD = iso.sliceY * ny;
      const yApex = isDouble ? 0 : H * 0.5;

      for (const branch of conic.branches) {
        assert.ok(branch.length >= 16);
        for (const pt of branch) {
          assert.ok(Number.isFinite(pt.x) && Number.isFinite(pt.y) && Number.isFinite(pt.z));
          assert.ok(pt.y >= -H * 0.5 - 1e-6 && pt.y <= H * 0.5 + 1e-6, `y out of bounds: ${pt.y}`);
          const planeErr = Math.abs(pt.x * nx + pt.y * ny + pt.z * nz - planeD);
          assert.ok(planeErr < 1e-5, `${cfg.label}/${preset} point off cutting plane: err=${planeErr}`);
          const yRel = pt.y - yApex;
          const surfErr = Math.abs(Math.hypot(pt.x / kx, pt.z / kz) - Math.abs(yRel));
          assert.ok(surfErr < 1e-5, `${cfg.label}/${preset} point off cone surface: err=${surfErr}`);
        }
      }

      const rec = createRecordingCtx();
      iso.draw(rec.ctx);
      assert.ok(
        rec.ops.some((op) => op[0] === 'stroke' && op[1] === PALETTE.accentSlate),
        `${cfg.label}/${preset} should stroke #60A5FA conic curve`,
      );
    }
  }

  // Dynamic setConicPreset switching
  const switcher = new Iso3D({ shape: 'doublecone', size: 160 });
  assert.equal(switcher.getConicSection(), null);
  switcher.setConicPreset('hyperbola', { sliceAzimuth: 0.4 });
  assert.equal(switcher.conicPreset, 'hyperbola');
  assert.equal(switcher.getConicSection().branches.length, 2);
  switcher.setConicPreset('parabola');
  assert.equal(switcher.getConicSection().kind, 'parabola');
});

test('Iso3D Wave 2 degenerate apex slices and sliceNormal overrides produce zero NaNs', () => {
  // Apex point cut on doublecone (sliceY = 0, shallow tilt)
  const apexPoint = new Iso3D({
    shape: 'doublecone',
    size: 160,
    showSlice: true,
    sliceY: 0,
    sliceTilt: 0.2,
  });
  const ptConic = apexPoint.getConicSection();
  assert.equal(ptConic.kind, 'degenerate-point');
  assert.equal(ptConic.branches.length, 1);
  assert.deepEqual(ptConic.branches[0][0], { x: 0, y: 0, z: 0 });
  const recPt = createRecordingCtx();
  assert.doesNotThrow(() => apexPoint.draw(recPt.ctx));

  // Apex intersecting lines cut on doublecone (sliceY = 0, steep hyperbola tilt)
  const apexLines = new Iso3D({
    shape: 'doublecone',
    size: 160,
    showSlice: true,
    sliceY: 0,
    sliceTilt: 1.25,
  });
  const lineConic = apexLines.getConicSection();
  assert.equal(lineConic.kind, 'degenerate-lines');
  assert.equal(lineConic.branches.length, 2);
  for (const branch of lineConic.branches) {
    for (const p of branch) {
      assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z));
    }
  }
  const recLines = createRecordingCtx();
  assert.doesNotThrow(() => apexLines.draw(recLines.ctx));

  // Explicit vertical sliceNormal override
  const normalCut = new Iso3D({
    shape: 'doublecone',
    size: 160,
    sliceNormal: [1, 0, 0],
  });
  const nConic = normalCut.getConicSection();
  assert.equal(nConic.kind, 'degenerate-lines');
  assert.equal(nConic.branches.length, 2);

  // Explicit tilted sliceNormal override yielding ellipse
  const tiltedNormal = new Iso3D({
    shape: 'doublecone',
    size: 160,
    sliceY: 36,
    sliceNormal: { x: 0.2, y: 1.0, z: 0.1 },
  });
  const tConic = tiltedNormal.getConicSection();
  assert.equal(tConic.kind, 'ellipse');
  assert.ok(tConic.eccentricity > 0 && tConic.eccentricity < 1);
});

test('Iso3D Wave 2 computeTorque, torqueSpec, spin arcs, collinear/view-aligned safety, and NFC labels', () => {
  const t1 = computeTorque({ x: 50, y: 0, z: 0 }, { x: 0, y: 0, z: -40 });
  assert.equal(t1.x, 0);
  assert.equal(t1.y, 2000);
  assert.equal(t1.z, 0);
  assert.equal(t1.magnitude, 2000);

  const t2 = computeTorque([0, 3, 4], [2, 0, 0]);
  assert.deepEqual(t2, { x: 0, y: 8, z: -6, magnitude: 10 });

  // NFC normalization & Georgia stripping
  const decomposedLabel = 'Mo\u0302-men xoa\u0306\u0301n \u03C4';
  const expectedNfc = decomposedLabel.normalize('NFC');
  const iso = new Iso3D({
    shape: 'cylinder',
    size: 100,
    fontFamily: 'Georgia, Inter, sans-serif',
    torqueSpec: {
      origin: { x: 0, y: 0, z: 0 },
      r: { x: 60, y: 0, z: 0 },
      F: { x: 0, y: 0, z: -40 },
      L: { x: 0, y: 70, z: 0 },
      torqueScale: 0.04,
      showSpinArc: true,
      torqueLabel: decomposedLabel,
    },
  });
  assert.equal(/Georgia/i.test(iso.fontFamily), false);
  iso.addVector({ from: [0, 0, 0], dir: [0, -40, 0], label: 'Tro\u0323ng lu\u031B\u0323c' });

  const resolved = iso.getResolvedVectors();
  assert.equal(resolved.length, 5); // r, F, tau, L + added vector
  const tauVec = resolved.find((v) => v.id === 'torque_tau');
  assert.ok(tauVec);
  assert.equal(tauVec.label, expectedNfc);
  assert.equal(tauVec.showSpinArc, true);
  assert.deepEqual(tauVec.to, { x: 0, y: 96, z: 0 });

  const rec = createRecordingCtx();
  iso.draw(rec.ctx);
  const texts = rec.ops.filter((op) => op[0] === 'fillText').map((op) => op[1]);
  assert.ok(texts.includes(expectedNfc));
  assert.ok(texts.includes('Tro\u0323ng lu\u031B\u0323c'.normalize('NFC')));
  for (const op of rec.ops) {
    if (op[0] === 'moveTo' || op[0] === 'lineTo' || op[0] === 'fillText') {
      assert.ok(Number.isFinite(op[1]) || typeof op[1] === 'string');
      assert.ok(Number.isFinite(op[2]));
    }
  }

  // Collinear r || F (tau = 0) and view-aligned vector (projected 2D length = 0) must emit zero NaNs
  const degenerateVecIso = new Iso3D({
    shape: 'cube',
    size: 80,
    yaw: 0,
    pitch: 0,
    roll: 0,
    torqueSpec: {
      r: [40, 0, 0],
      F: [80, 0, 0],
      showSpinArc: true,
    },
    vectors: [
      { from: [0, 0, 0], to: [0, 0, 100], showSpinArc: true, label: 'z-axis' },
    ],
  });
  const dBounds = degenerateVecIso.getLocalBounds();
  assert.ok(Number.isFinite(dBounds.x) && Number.isFinite(dBounds.y));
  assert.ok(Number.isFinite(dBounds.width) && Number.isFinite(dBounds.height));
  const dRec = createRecordingCtx();
  assert.doesNotThrow(() => degenerateVecIso.draw(dRec.ctx));
  for (const op of dRec.ops) {
    for (let i = 1; i < op.length; i++) {
      if (typeof op[i] === 'number') {
        assert.ok(Number.isFinite(op[i]), `Non-finite op value in ${JSON.stringify(op)}`);
      }
    }
  }

  // setTorqueSystem clear & update
  degenerateVecIso.setTorqueSystem(null);
  assert.equal(degenerateVecIso.getResolvedVectors().length, 1);
});

test('Iso3D Wave 2 throws loud RangeError / TypeError on invalid options and inputs', () => {
  assert.throws(() => computeTorque(null, [1, 0, 0]), TypeError);
  assert.throws(() => computeTorque([1, 0], [1, 0, 0]), TypeError);
  assert.throws(() => computeTorque({ x: 1, y: 0 }, { x: 0, y: 1, z: 0 }), TypeError);
  assert.throws(() => computeTorque([NaN, 0, 0], [0, 1, 0]), RangeError);
  assert.throws(() => computeTorque([1, 0, 0], [0, Infinity, 0]), RangeError);

  assert.throws(() => new Iso3D({ shape: 'doublecone', conicPreset: 'paraboloid' }), RangeError);
  assert.throws(() => new Iso3D({ shape: 'doublecone', sliceNormal: [0, 0, 0] }), RangeError);
  assert.throws(() => new Iso3D({ shape: 'doublecone', sliceNormal: [NaN, 1, 0] }), RangeError);
  assert.throws(() => new Iso3D({ shape: 'doublecone', sliceNormal: [1, 0] }), TypeError);
  assert.throws(() => new Iso3D({ shape: 'doublecone', sliceSamples: 8 }), RangeError);
  assert.throws(() => new Iso3D({ shape: 'doublecone', slicePlaneSize: 0 }), RangeError);
  assert.throws(() => new Iso3D({ shape: 'doublecone', sliceAzimuth: Infinity }), RangeError);
  assert.throws(() => new Iso3D({ vectors: 'bad' }), TypeError);
  assert.throws(() => new Iso3D({ vectors: [{ from: [0, 0, 0] }] }), TypeError);
  assert.throws(() => new Iso3D({ vectors: [{ to: [0, NaN, 0] }] }), RangeError);
  assert.throws(() => new Iso3D({ torqueSpec: { r: [1, 0, 0] } }), TypeError);
  assert.throws(() => new Iso3D({ torqueSpec: { r: [1, 0, 0], F: [0, Infinity, 0] } }), RangeError);
  assert.throws(() => new Iso3D({ shape: 'doublecone' }).setConicPreset('unknown'), RangeError);
});

test('Iso3D Wave 2 R5 Gates: seek-invariance (0->500->120->500), AudioEventGraph, bounds, VisualAuditor, static checks', async () => {
  const src = await fs.readFile(path.join(ROOT, 'src', 'primitives', 'iso3d.js'), 'utf8');
  for (const forbidden of [
    /Math\.random\s*\(/,
    /Date\.now\s*\(/,
    /Georgia/i,
    /from\s+['"]node:/,
    /from\s+['"]\.\.\/render\//,
    /from\s+['"]\.\.\/studio\//,
  ]) {
    assert.equal(forbidden.test(src), false, `Forbidden pattern ${forbidden} found in iso3d.js`);
  }

  const stage = new Stage({ grainOpacity: 0 });
  const iso = new Iso3D({
    shape: 'doublecone',
    width: 180,
    height: 220,
    depth: 180,
    yaw: 0.2,
    pitch: 0.5,
    conicPreset: 'ellipse',
    sliceColor: PALETTE.accentSlate,
    torqueSpec: {
      origin: [0, 0, 0],
      r: [70, 0, 0],
      F: [0, 0, -50],
      L: [0, 90, 0],
      torqueScale: 0.03,
      showSpinArc: true,
      torqueLabel: 'Mo\u0302-men xo\u0103\u0301n',
    },
  });
  stage.add(iso);

  // Bounds must strictly enclose mesh, planeCorners, vectors, spin arcs, and labels (no -0)
  const lb = iso.getLocalBounds();
  for (const val of [lb.x, lb.y, lb.width, lb.height]) {
    assert.ok(Number.isFinite(val));
    assert.equal(Object.is(val, -0), false, 'Bounds must not contain -0');
  }
  const conic = iso.getConicSection();
  for (const corner of conic.planeCorners) {
    const p = iso.project(corner.x, corner.y, corner.z);
    assert.ok(p.x >= lb.x - 1e-6 && p.x <= lb.x + lb.width + 1e-6);
    assert.ok(p.y >= lb.y - 1e-6 && p.y <= lb.y + lb.height + 1e-6);
  }
  for (const vec of iso.getResolvedVectors()) {
    const p1 = iso.project(vec.to.x, vec.to.y, vec.to.z);
    assert.ok(p1.x >= lb.x - 1e-6 && p1.x <= lb.x + lb.width + 1e-6);
    assert.ok(p1.y >= lb.y - 1e-6 && p1.y <= lb.y + lb.height + 1e-6);
  }

  // Timeline animation + AudioEventGraph cues
  const tl = new Timeline({ fps: 60, seed: 42 });
  tl.registerRoot(stage.root);
  tl.to(iso, { yaw: 2.1, sliceTilt: 1.2, sliceY: 36 }, { at: 0, duration: 8, sfx: 'whoosh' });
  tl.sfx('impact', 8);
  tl.bake();

  const aeg = tl.toAudioEventGraph();
  assert.ok(aeg.sfxEvents.some((e) => e.preset === 'whoosh'));
  assert.ok(aeg.sfxEvents.some((e) => e.preset === 'impact'));

  // Seek order 0 -> 500 -> 120 -> 500
  const captureAt = (frame) => {
    tl.evaluateFrame(frame);
    const rec = createRecordingCtx();
    iso.draw(rec.ctx);
    return { ops: rec.ops, conic: iso.getConicSection(), bounds: iso.getLocalBounds() };
  };

  captureAt(0);
  const f500a = captureAt(500);
  captureAt(120);
  const f500b = captureAt(500);
  assert.deepEqual(f500a.ops, f500b.ops);
  assert.deepEqual(f500a.conic, f500b.conic);
  assert.deepEqual(f500a.bounds, f500b.bounds);

  // VisualAuditor Pass 1 geometry audit
  const audit = auditSceneGeometry(stage, tl, [0, 120, 300, 480]);
  assert.equal(audit.passed, true, `VisualAuditor failed: ${JSON.stringify(audit.violations)}`);
  assert.equal(audit.violations.filter((v) => v.severity === 'error').length, 0);
  assert.ok(audit.metrics.minNegativeSpaceRatio >= 0.60);
  assert.ok(audit.geometryPerFrame.every((g) => g.accents.length <= 2));
});

test('Iso3D Wave 2 tilted elliptical-cone eccentricity continuity & exact quadric accuracy + circular 1e-9 parity', () => {
  // 1. Elliptical double-cone (kx = 1.25, kz = 0.625): continuity across tilt = 0, 0.001, 0.2
  const baseOpts = {
    shape: 'doublecone',
    width: 200,
    height: 160,
    depth: 100,
    sliceY: 40,
    sliceAzimuth: 0,
    sliceSamples: 720,
  };
  const c0 = new Iso3D({ ...baseOpts, sliceTilt: 0 }).getConicSection();
  const cTiny = new Iso3D({ ...baseOpts, sliceTilt: 0.001 }).getConicSection();
  const cMod = new Iso3D({ ...baseOpts, sliceTilt: 0.2 }).getConicSection();

  assert.equal(c0.kind, 'ellipse');
  assert.equal(cTiny.kind, 'ellipse');
  assert.equal(cMod.kind, 'ellipse');

  // True horizontal elliptical cone eccentricity: sqrt(1 - (0.625 / 1.25)^2) = sqrt(0.75) = 0.8660254...
  assert.ok(Math.abs(c0.eccentricity - Math.sqrt(0.75)) < 1e-12);
  // No discontinuous 0.866 -> 0.001 jump at tilt = 0.001
  assert.ok(Math.abs(cTiny.eccentricity - c0.eccentricity) < 1e-5, `Discontinuity at tilt=0.001: ${cTiny.eccentricity}`);

  // Independent geometric verification: measure semi-axes directly from sampled 3D ellipse points in cutting plane
  const measureEllipseEccentricityFromPoints = (iso, conic) => {
    const { nx, ny, nz, totalPlaneD, u, v } = iso._getCuttingPlaneBasis();
    const q0 = { x: totalPlaneD * nx, y: totalPlaneD * ny, z: totalPlaneD * nz };
    // Compute algebraic center via bounding extreme in rotated basis or mean of opposite samples
    const pts2d = conic.branches[0].slice(0, -1).map((p) => ({
      u: (p.x - q0.x) * u.x + (p.y - q0.y) * u.y + (p.z - q0.z) * u.z,
      v: (p.x - q0.x) * v.x + (p.y - q0.y) * v.y + (p.z - q0.z) * v.z,
    }));
    // Center of ellipse = midpoint of min/max along each principal axis (for tilt in y-z, u is x-axis, v is tilted y-z)
    let minU = Infinity; let maxU = -Infinity; let minV = Infinity; let maxV = -Infinity;
    for (const p of pts2d) {
      if (p.u < minU) minU = p.u;
      if (p.u > maxU) maxU = p.u;
      if (p.v < minV) minV = p.v;
      if (p.v > maxV) maxV = p.v;
    }
    const cu = 0.5 * (minU + maxU);
    const cv = 0.5 * (minV + maxV);
    let rMax = 0; let rMin = Infinity;
    for (const p of pts2d) {
      const r = Math.hypot(p.u - cu, p.v - cv);
      if (r > rMax) rMax = r;
      if (r < rMin) rMin = r;
    }
    return Math.sqrt(1 - (rMin / rMax) ** 2);
  };

  for (const tilt of [0, 0.001, 0.2]) {
    const iso = new Iso3D({ ...baseOpts, sliceTilt: tilt });
    const conic = iso.getConicSection();
    const geomE = measureEllipseEccentricityFromPoints(iso, conic);
    assert.ok(
      Math.abs(conic.eccentricity - geomE) < 1e-4,
      `Geometric semi-axis mismatch at tilt=${tilt}: got ${conic.eccentricity}, geom=${geomE}`,
    );
  }
  // Exact analytical value at tilt = 0.2, az = 0 (normal in y-z plane -> u along x, v in y-z):
  // lambda_u = 1/kx^2 = 0.64, lambda_v = cos^2(0.2)/kz^2 - sin^2(0.2) = 2.56*cos^2(0.2) - sin^2(0.2)
  const lambdaU02 = 1 / (1.25 * 1.25);
  const lambdaV02 = (Math.cos(0.2) ** 2) / (0.625 * 0.625) - Math.sin(0.2) ** 2;
  const expectedModE = Math.sqrt(1 - Math.min(lambdaU02, lambdaV02) / Math.max(lambdaU02, lambdaV02));
  assert.ok(Math.abs(cMod.eccentricity - expectedModE) < 1e-12);

  // 2. Elliptical cone tilted into hyperbola (az = 0 and az = 0.5)
  const hyp0 = new Iso3D({ ...baseOpts, sliceTilt: 1.2, sliceAzimuth: 0 });
  const hyp0Conic = hyp0.getConicSection();
  assert.equal(hyp0Conic.kind, 'hyperbola');
  assert.equal(hyp0Conic.branches.length, 2);
  // At az=0: lambda_+ = 1/kx^2 = 0.64, lambda_- = cos^2(1.2)/kz^2 - sin^2(1.2) < 0, K < 0 -> e = sqrt(1 + |lambda_-|/lambda_+)
  const lambdaU12 = 1 / (1.25 * 1.25);
  const lambdaV12 = (Math.cos(1.2) ** 2) / (0.625 * 0.625) - Math.sin(1.2) ** 2;
  const expectedHyp0E = Math.sqrt(1 + Math.abs(lambdaV12) / lambdaU12);
  assert.ok(Math.abs(hyp0Conic.eccentricity - expectedHyp0E) < 1e-12);

  // Non-zero azimuth hyperbola: verify sampled hyperbola vertex distance matches semi-transverse axis a = sqrt(|K / lambda_trans|)
  const hypAz = new Iso3D({ ...baseOpts, sliceTilt: 1.2, sliceAzimuth: 0.5, sliceSamples: 720 });
  const hypAzConic = hypAz.getConicSection();
  assert.equal(hypAzConic.kind, 'hyperbola');
  assert.equal(hypAzConic.branches.length, 2);
  {
    const { nx, ny, nz, totalPlaneD, u, v } = hypAz._getCuttingPlaneBasis();
    const kx = 1.25; const kz = 0.625;
    const q0 = { x: totalPlaneD * nx, y: totalPlaneD * ny, z: totalPlaneD * nz };
    const bil = (a, b) => (a.x * b.x) / (kx * kx) + (a.z * b.z) / (kz * kz) - a.y * b.y;
    const qA = bil(u, u); const qB = bil(u, v); const qC = bil(v, v);
    const qD = bil(u, q0); const qE = bil(v, q0); const qF = bil(q0, q0);
    const det2 = qA * qC - qB * qB;
    const uc = (-qD * qC + qB * qE) / det2;
    const vc = (-qA * qE + qB * qD) / det2;
    let aMin = Infinity;
    for (const br of hypAzConic.branches) {
      for (const p of br) {
        const pu = (p.x - q0.x) * u.x + (p.y - q0.y) * u.y + (p.z - q0.z) * u.z - uc;
        const pv = (p.x - q0.x) * v.x + (p.y - q0.y) * v.y + (p.z - q0.z) * v.z - vc;
        const r = Math.hypot(pu, pv);
        if (r < aMin) aMin = r;
      }
    }
    const delta3 = qA * (qC * qF - qE * qE) - qB * (qB * qF - qD * qE) + qD * (qB * qE - qC * qD);
    const kRhs = -delta3 / det2;
    const disc = Math.hypot(qA - qC, 2 * qB);
    const l1 = 0.5 * (qA + qC + disc);
    const l2 = det2 / l1;
    const lTrans = kRhs > 0 ? l1 : l2;
    const lConj = kRhs > 0 ? l2 : l1;
    const aExact = Math.sqrt(Math.abs(kRhs / lTrans));
    const expectedHypAzE = Math.sqrt(1 + Math.abs(lTrans) / Math.abs(lConj));
    assert.ok(Math.abs(aMin - aExact) < 1e-3, `Hyperbola transverse semi-axis mismatch: aMin=${aMin}, aExact=${aExact}`);
    assert.ok(Math.abs(hypAzConic.eccentricity - expectedHypAzE) < 1e-12);
  }

  // 3. Circular cone parity within 1e-9 across all 4 CONIC_PRESETS
  for (const cfg of [
    { shape: 'doublecone', width: 160, height: 160, depth: 160, sliceAzimuth: 0 },
    { shape: 'doublecone', width: 40, height: 400, depth: 40, sliceAzimuth: 0.7 },
    { shape: 'cone', width: 160, height: 160, depth: 160, sliceAzimuth: 0.3 },
  ]) {
    const isDouble = cfg.shape === 'doublecone';
    const kx = isDouble ? cfg.width / cfg.height : cfg.width / (2 * cfg.height);
    const halfAngle = Math.atan(kx);
    for (const preset of CONIC_PRESETS) {
      const iso = new Iso3D({ ...cfg, conicPreset: preset });
      const conic = iso.getConicSection();
      const expectedE = Math.sin(iso.sliceTilt) / Math.cos(halfAngle);
      assert.ok(
        Math.abs(conic.eccentricity - expectedE) < 1e-9,
        `Circular ${cfg.shape}/${preset} eccentricity mismatch: got ${conic.eccentricity}, expected ${expectedE}`,
      );
    }
  }
});

test('Iso3D parseHexToRgba handles rgb(...) and rgba(...) sliceColor cleanly', () => {
  const rgbIso = new Iso3D({
    shape: 'doublecone',
    size: 160,
    conicPreset: 'ellipse',
    sliceColor: 'rgb(96, 165, 250)',
  });
  assert.equal(rgbIso.sliceFill, 'rgba(96, 165, 250, 0.22)');

  const rgbaIso = new Iso3D({
    shape: 'doublecone',
    size: 160,
    conicPreset: 'ellipse',
    sliceColor: 'rgba(96, 165, 250, 0.5)',
  });
  assert.equal(rgbaIso.sliceFill, 'rgba(96, 165, 250, 0.11)');

  const rec = createRecordingCtx();
  rgbIso.draw(rec.ctx);
  const fills = rec.ops.filter((op) => op[0] === 'fill').map((op) => op[1]);
  assert.ok(fills.includes('rgba(96, 165, 250, 0.22)'), `Expected translucent rgba sliceFill, got ${JSON.stringify(fills)}`);
  const strokes = rec.ops.filter((op) => op[0] === 'stroke').map((op) => op[1]);
  assert.ok(strokes.includes('rgba(96, 165, 250, 0.55)'), 'Expected translucent rgba plane border stroke');
});

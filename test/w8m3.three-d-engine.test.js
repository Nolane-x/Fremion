/**
 * W8-M3 / ADR-033 Verification Suite: Pure Canvas2D 3D Mathematical Engine
 *
 * 1. Pure 3D vector & 3x3 matrix math, Camera3D gimbal-safe poles, orthographic vs perspective,
 *    pure-t ambient rotation chaos-seek invariance (0 -> 500 -> 120 -> 500), moveCamera seek invariance.
 * 2. Higham Newton 3x3 polar decomposition (decomposePolar3x3) & Rodrigues SO(3) interpolation
 *    (interpolateMatrix3x3), plus LinearTransform3D sequential composition & chaos-seek.
 * 3. Platonic & Archimedean Polyhedron3D topology (all 6 presets: exact V, E, F, V-E+F=2,
 *    outward normals, planar faces), explode, backface culling, and pentagonFill.
 * 4. ParametricSurface3D (all 6 presets, throwing/NaN guard, shading/colorModes, progress) &
 *    ParametricCurve3D + integrateOde3DRK4 determinism & overflow guard.
 * 5. Viewport3D Painter's sort surface-piercing Vector3D/Plane3D, ThreeDAxes, TangentPlane3D
 *    analytical normal check, pinNodeTo3D tracking & dispose, and VisualAuditor integration
 *    (>2 hue detection, safe-margin, auditVisualMomentum active vs static).
 * 6. Real Headless Chrome CDP: 30-frame draw() benchmark (< 25 ms/frame), 2-pass runVisualAudit
 *    (0 errors across all 3 showcase scenes), and optional diagnostic PNG export via FREMION_W8M3_DIAG_DIR.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';

import {
  PALETTE,
  Stage,
  Timeline,
  Group,
  TextNode,
  MathExpr,
  normalizeVec3,
  vec3Add,
  vec3Sub,
  vec3Scale,
  vec3Dot,
  vec3Cross,
  vec3Length,
  vec3Normalize,
  vec3Lerp,
  normalizeMatrix3x3,
  mat3MulVec3,
  mat3Mul,
  mat3Determinant,
  mat3Transpose,
  mat3Inverse,
  parseCssColor3D,
  shadeColor3D,
  restore,
  Camera3D,
  moveCamera,
  Viewport3D,
  ThreeDAxes,
  Vector3D,
  Arrow3D,
  Plane3D,
  TangentPlane3D,
  decomposePolar3x3,
  interpolateMatrix3x3,
  LinearTransform3D,
  SURFACE_PRESETS,
  ParametricSurface3D,
  integrateOde3DRK4,
  CURVE_3D_PRESETS,
  ParametricCurve3D,
  POLYHEDRON_PRESETS,
  computePolyhedronTopology,
  Polyhedron3D,
  auditSceneGeometry,
  auditVisualMomentum,
  runVisualAudit,
} from '../src/index.js';
import { startStudioServer } from '../src/studio/server.js';
import { withCdpBrowser } from '../src/render/cdp-client.js';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const WAVE1_SCENE = path.join(REPO_ROOT, 'scenes', 'wave1-physics-math', 'scene.js');

const I3 = [
  [1, 0, 0],
  [0, 1, 0],
  [0, 0, 1],
];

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
    arc(x, y, r, s, e) { ops.push(['arc', x, y, r, s, e]); },
    rect(x, y, w, h) { ops.push(['rect', x, y, w, h]); },
    clip() { ops.push(['clip']); },
    stroke() { ops.push(['stroke', this.strokeStyle, this.lineWidth, this.globalAlpha]); },
    fill() { ops.push(['fill', this.fillStyle, this.globalAlpha]); },
    fillRect(x, y, w, h) { ops.push(['fillRect', x, y, w, h]); },
    strokeRect(x, y, w, h) { ops.push(['strokeRect', x, y, w, h]); },
    fillText(text, x, y) { ops.push(['fillText', text, x, y, this.fillStyle, this.globalAlpha]); },
    setLineDash(arr) { ops.push(['setLineDash', [...arr]]); },
    translate() {},
    rotate() {},
    scale() {},
    transform() {},
    setTransform() {},
  };
  return { ctx, ops };
}

function mat3DiffNorm(A, B) {
  let s = 0;
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      const d = A[r][c] - B[r][c];
      s += d * d;
    }
  }
  return Math.sqrt(s);
}

// ============================================================================
// 1. Pure 3D Math, Camera3D & moveCamera
// ============================================================================

describe('W8-M3.1: 3D Math Utilities, Camera3D & moveCamera', () => {
  it('validates 3D vectors and 3x3 matrices loudly and preserves exact algebraic identities', () => {
    assert.deepEqual(normalizeVec3([-0, 2, -3]), [0, 2, -3]);
    assert.deepEqual(normalizeVec3({ x: 1, y: -0, z: 4 }), [1, 0, 4]);
    assert.equal(Object.is(normalizeVec3([-0, 0, 0])[0], -0), false);

    assert.throws(() => normalizeVec3(null), TypeError);
    assert.throws(() => normalizeVec3([1, 2]), RangeError);
    assert.throws(() => normalizeVec3([1, NaN, 3]), RangeError);
    assert.throws(() => normalizeVec3([1, Infinity, 3]), RangeError);
    assert.throws(() => normalizeVec3({ x: 1, y: 2 }), TypeError);

    assert.deepEqual(vec3Add([1, 2, 3], [4, -2, 1]), [5, 0, 4]);
    assert.deepEqual(vec3Sub([4, 2, 1], [4, 2, 1]), [0, 0, 0]);
    assert.deepEqual(vec3Scale([1, -2, 3], 2), [2, -4, 6]);
    assert.equal(vec3Dot([1, 2, 3], [4, 5, 6]), 32);
    assert.deepEqual(vec3Cross([1, 0, 0], [0, 1, 0]), [0, 0, 1]);
    assert.equal(vec3Length([3, 4, 0]), 5);
    assert.deepEqual(vec3Normalize([0, 3, 4]), [0, 0.6, 0.8]);
    assert.throws(() => vec3Normalize([0, 0, 0]), RangeError);
    assert.deepEqual(vec3Lerp([0, 0, 0], [2, 4, 6], 0.5), [1, 2, 3]);

    // 3x3 matrices: nested and 9-flat
    const M = normalizeMatrix3x3([2, 1, 0, 0, 3, 1, 1, 0, 2]);
    assert.deepEqual(M, [[2, 1, 0], [0, 3, 1], [1, 0, 2]]);
    assert.equal(mat3Determinant(M), 13);
    assert.deepEqual(mat3MulVec3(M, [1, 2, 3]), [4, 9, 7]);
    assert.deepEqual(mat3Transpose(M), [[2, 0, 1], [1, 3, 0], [0, 1, 2]]);

    const invM = mat3Inverse(M);
    assert.ok(mat3DiffNorm(mat3Mul(M, invM), I3) < 1e-12);

    assert.throws(() => normalizeMatrix3x3('bad'), TypeError);
    assert.throws(() => normalizeMatrix3x3([]), RangeError);
    assert.throws(() => normalizeMatrix3x3([[1, 2], [3, 4]]), RangeError);
    assert.throws(() => normalizeMatrix3x3([[1, 2], [3, 4], [5, 6]]), RangeError);
    assert.throws(() => normalizeMatrix3x3([1, 2, 3]), RangeError);
    assert.throws(() => normalizeMatrix3x3([[1, 2, 3], 'bad', [4, 5, 6]]), TypeError);
    assert.throws(() => normalizeMatrix3x3([1, 2, 3, 4, 'x', 6, 7, 8, 9]), TypeError);
    assert.throws(() => normalizeMatrix3x3([1, 2, 3, 4, 5, 6, 7, 8, [9]]), TypeError);
    assert.throws(() => normalizeMatrix3x3(Array(9).fill([1, 2, 3])), RangeError);
    assert.throws(() => normalizeMatrix3x3([1, 2, 3, 4, NaN, 6, 7, 8, 9]), RangeError);
    assert.throws(() => normalizeMatrix3x3([[1, NaN, 0], [0, 1, 0], [0, 0, 1]]), RangeError);
    assert.throws(() => mat3Inverse([[1, 2, 3], [2, 4, 6], [0, 0, 1]]), RangeError);

    // shadeColor3D returns crisp valid CSS RGB/RGBA
    const lit = shadeColor3D(PALETTE.accentSlate, [0, 0, 1], [0, 0, 1], [0, 0, 1], 0.4, 0.22, 0.8);
    assert.match(lit, /^rgba\(\d+, \d+, \d+, [\d.]+\)$/);
  });

  it('Camera3D handles gimbal-safe poles (phi=0, phi=pi), perspective vs orthographic, and chaos-seek ambient rotation', () => {
    assert.throws(() => new Camera3D({ projection: 'fisheye' }), RangeError);
    assert.throws(() => new Camera3D({ distance: 0 }), RangeError);
    assert.throws(() => new Camera3D({ zoom: -1 }), RangeError);
    assert.throws(() => new Camera3D({ ambientAxis: 'yaw' }), RangeError);
    assert.throws(() => new Camera3D({ ambientStartTime: 5, ambientEndTime: 2 }), RangeError);

    // Gimbal-safe poles: phi = 0 (looking straight down +z) and phi = pi (looking up from -z)
    for (const phi of [0, Math.PI, -Math.PI]) {
      const cam = new Camera3D({ phi, theta: 0.7, gamma: 0.35 });
      const b = cam.getBasis(0);
      for (const vec of [b.right, b.up, b.camDir]) {
        assert.ok(vec.every(Number.isFinite), `Non-finite basis vector at phi=${phi}: ${JSON.stringify(vec)}`);
        assert.ok(Math.abs(vec3Length(vec) - 1) < 1e-12, `Basis vector not unit length at phi=${phi}`);
      }
      assert.ok(Math.abs(vec3Dot(b.right, b.up)) < 1e-12);
      assert.ok(Math.abs(vec3Dot(b.right, b.camDir)) < 1e-12);
      assert.ok(Math.abs(vec3Dot(b.up, b.camDir)) < 1e-12);
      // Right-handed check: right x up = camDir
      const rxu = vec3Cross(b.right, b.up);
      assert.ok(vec3Length(vec3Sub(rxu, b.camDir)) < 1e-12, `Basis not right-handed at phi=${phi}`);

      const pr = cam.project([1, 2, 0.5], 0);
      assert.ok(Number.isFinite(pr.x) && Number.isFinite(pr.y) && Number.isFinite(pr.depth));
    }

    // Perspective vs Orthographic scaling along view depth
    const camPersp = new Camera3D({ phi: Math.PI / 2, theta: 0, distance: 8, focalLength: 12, projection: 'perspective' });
    const camOrtho = new Camera3D({ phi: Math.PI / 2, theta: 0, distance: 8, focalLength: 12, projection: 'orthographic' });
    const nearPersp = camPersp.project([2, 1, 0]); // closer to camera (+x)
    const farPersp = camPersp.project([-2, 1, 0]); // farther from camera (-x)
    assert.ok(nearPersp.depth < farPersp.depth);
    assert.ok(Math.abs(nearPersp.x) > Math.abs(farPersp.x), 'Perspective must magnify closer points');

    const nearOrtho = camOrtho.project([2, 1, 0]);
    const farOrtho = camOrtho.project([-2, 1, 0]);
    assert.ok(Math.abs(nearOrtho.x - farOrtho.x) < 1e-12, 'Orthographic scale must be depth-invariant');

    // Near clip gating
    const behind = camPersp.project([8.1, 0, 0]);
    assert.equal(behind.visible, false);

    // Pure-t ambient rotation chaos-seek (0 -> 500 -> 120 -> 500 bit-identical!)
    const camAmb = new Camera3D({ phi: 1.1, theta: -0.7 });
    camAmb.setAmbientRotation({ rate: 0.45, axis: 'theta', startTime: 1.0, endTime: 6.0 });
    const sampleCam = (frame) => {
      const t = frame / 60;
      return {
        angles: camAmb.getEffectiveAngles(t),
        proj: camAmb.project([1.3, -0.8, 0.5], t),
      };
    };

    const s0A = sampleCam(0);
    const s500A = sampleCam(500); // t = 8.333 > endTime 6.0 -> clamped at 6.0!
    const s120A = sampleCam(120); // t = 2.0 -> active ambient
    const s500B = sampleCam(500);
    const s120B = sampleCam(120);
    const s0B = sampleCam(0);

    assert.deepEqual(s0A, s0B);
    assert.deepEqual(s120A, s120B);
    assert.deepEqual(s500A, s500B);
    assert.equal(s0A.angles.theta, -0.7, 'Ambient rotation must not start before startTime');
    assert.ok(Math.abs(s120A.angles.theta - (-0.7 + 0.45 * 1.0)) < 1e-12);
    assert.ok(Math.abs(s500A.angles.theta - (-0.7 + 0.45 * 5.0)) < 1e-12, 'Ambient rotation must freeze at endTime');
  });

  it('moveCamera + Viewport3D chaos-seek invariance (0 -> 500 -> 120 -> 500) and SFX wiring', () => {
    const stage = new Stage({ grainOpacity: 0 });
    const tl = new Timeline({ fps: 60, duration: 10 });
    tl.registerRoot(stage.root);

    const vp = new Viewport3D({
      id: 'vp_move_chaos',
      phi: 1.2,
      theta: -0.8,
      gamma: 0,
      zoom: 1,
      distance: 8,
      target: [0, 0, 0],
    });
    stage.add(vp);

    moveCamera(tl, vp, { phi: 0.9, theta: 0.6, zoom: 1.35, target: [1, -0.5, 0.4] }, {
      at: 0.5,
      duration: 2.5,
      ease: 'power2.inOut',
      sfx: 'whoosh',
    });
    moveCamera(tl, vp, { theta: 1.8, gamma: 0.25, distance: 6.5, target: [0, 0.5, -0.2] }, {
      at: 4.0,
      duration: 3.0,
      ease: 'linear',
    });
    tl.bake();

    assert.ok(tl.sfxEvents.some((e) => e.preset === 'whoosh'), 'moveCamera should register optional foley SFX');

    const snapAt = (f) => {
      tl.evaluateFrame(f);
      return {
        cam: vp.camera3d.snapshotState(),
        proj: vp.projectToLocal([1, 1, 1], f / 60),
      };
    };

    const f0A = snapAt(0);
    const f500A = snapAt(500);
    const f120A = snapAt(120);
    const f500B = snapAt(500);
    const f120B = snapAt(120);
    const f0B = snapAt(0);

    assert.deepEqual(f0A, f0B);
    assert.deepEqual(f120A, f120B);
    assert.deepEqual(f500A, f500B);
    assert.deepEqual(f0A.cam.target, [0, 0, 0]);
    assert.deepEqual(f500A.cam.target, [0, 0.5, -0.2]);
    assert.ok(Math.abs(f500A.cam.theta - 1.8) < 1e-12);

    assert.throws(() => moveCamera(tl, vp, { badProp: 1 }), RangeError);
    assert.throws(() => moveCamera(tl, vp, {}), RangeError);
  });
});

// ============================================================================
// 2. 3x3 Polar Decomposition & LinearTransform3D
// ============================================================================

describe('W8-M3.2: decomposePolar3x3, interpolateMatrix3x3 & LinearTransform3D', () => {
  it('decomposePolar3x3 satisfies ||R*S - M|| < 1e-10, R^T*R = I, symmetric S, and non-collapsing R_z(pi)', () => {
    const RzPi = [
      [-1, 0, 0],
      [0, -1, 0],
      [0, 0, 1],
    ];
    const Rx90 = [
      [1, 0, 0],
      [0, 0, -1],
      [0, 1, 0],
    ];
    const ScaleDiag = [
      [2.2, 0, 0],
      [0, 1.3, 0],
      [0, 0, 0.7],
    ];
    const RotScale = mat3Mul(Rx90, ScaleDiag);
    const Shear = [
      [1, 2.5, -0.8],
      [0, 1, 1.4],
      [0, 0, 1],
    ];
    const Reflection = [
      [-1, 0, 0],
      [0, 1.5, 0],
      [0, 0, 0.8],
    ];
    const Singular = [
      [1, 2, 3],
      [2, 4, 6],
      [0, 0, 1],
    ];

    for (const [name, M] of [
      ['Identity', I3],
      ['Rz(pi)', RzPi],
      ['Rx(pi/2)*S', RotScale],
      ['Shear', Shear],
      ['Reflection', Reflection],
    ]) {
      const dec = decomposePolar3x3(M);
      assert.equal(dec.singular, false, `${name} should not be singular`);
      const RS = mat3Mul(dec.R, dec.S);
      assert.ok(mat3DiffNorm(RS, M) < 1e-10, `${name}: ||RS - M|| = ${mat3DiffNorm(RS, M)}`);
      const RtR = mat3Mul(mat3Transpose(dec.R), dec.R);
      assert.ok(mat3DiffNorm(RtR, I3) < 1e-10, `${name}: ||R^T R - I|| = ${mat3DiffNorm(RtR, I3)}`);
      assert.ok(mat3DiffNorm(dec.S, mat3Transpose(dec.S)) < 1e-10, `${name}: S must be symmetric`);
    }

    // Critical 180-degree test: polar interpolation of Rz(pi) must rotate smoothly with det > 0 at p = 0.5!
    const midRz = interpolateMatrix3x3(I3, RzPi, 0.5, 'polar');
    const detMid = mat3Determinant(midRz);
    assert.ok(detMid > 0.99, `Polar interpolation of Rz(pi) at p=0.5 must stay det > 0, got ${detMid}`);
    // At p=0.5 it should be a 90-degree rotation around z (mapping [1, 0, 0] to [0, ±1, 0])
    const rotI = mat3MulVec3(midRz, [1, 0, 0]);
    assert.ok(Math.abs(rotI[0]) < 1e-9 && Math.abs(Math.abs(rotI[1]) - 1) < 1e-9 && Math.abs(rotI[2]) < 1e-9);

    // Compare with linear interpolation of Rz(pi) at p=0.5 (which collapses x,y to 0 -> det = 0)
    const linMid = interpolateMatrix3x3(I3, RzPi, 0.5, 'linear');
    assert.ok(Math.abs(mat3Determinant(linMid)) < 1e-12);

    // Near-pi rotation with negative axis sign must reconstruct target to < 1e-10 (no ±u sign flip)
    const nearPiNegAngle = -(Math.PI - 5e-5);
    const RzNearPiNeg = [
      [Math.cos(nearPiNegAngle), -Math.sin(nearPiNegAngle), 0],
      [Math.sin(nearPiNegAngle), Math.cos(nearPiNegAngle), 0],
      [0, 0, 1],
    ];
    const nearPiEnd = interpolateMatrix3x3(I3, RzNearPiNeg, 1, 'polar');
    assert.ok(
      mat3DiffNorm(nearPiEnd, RzNearPiNeg) < 1e-10,
      `Near-pi polar interpolation sign mismatch: ||end - M|| = ${mat3DiffNorm(nearPiEnd, RzNearPiNeg)}`,
    );

    // Singular matrix graceful fallback
    const decSing = decomposePolar3x3(Singular);
    assert.equal(decSing.singular, true);
    const interpSing = interpolateMatrix3x3(I3, Singular, 0.5, 'polar');
    assert.ok(Number.isFinite(mat3Determinant(interpSing)));
  });

  it('LinearTransform3D supports sequential matrices, allowSingular validation, and Viewport3D chaos-seek', () => {
    const singularM = [[1, 0, 0], [0, 0, 0], [0, 0, 1]];
    assert.throws(() => new LinearTransform3D({ matrix: singularM }), RangeError);
    assert.doesNotThrow(() => new LinearTransform3D({ matrix: singularM, allowSingular: true }));

    const M1 = [[1, 0.6, 0], [0, 1, 0], [0, 0, 1]];
    const M2 = [[0, -1, 0], [1, 0, 0], [0, 0, 1.2]];
    const lt = new LinearTransform3D({
      matrices: [M1, M2],
      interpolation: 'polar',
      progress: 0,
      vectors: [{ vector: [1, 1, 0.5], color: PALETTE.inkPure, label: 'v' }],
    });

    assert.ok(mat3DiffNorm(lt.getActiveMatrix(0), I3) < 1e-12);
    assert.ok(mat3DiffNorm(lt.getActiveMatrix(0.5), M1) < 1e-12);
    assert.ok(mat3DiffNorm(lt.getActiveMatrix(1), mat3Mul(M2, M1)) < 1e-12);
    assert.ok(Math.abs(lt.getDeterminant(1) - 1.2) < 1e-11);
    assert.deepEqual(lt.transformPoint3D([1, 0, 0], 0.5), [1, 0, 0]);

    const stage = new Stage({ grainOpacity: 0 });
    const tl = new Timeline({ fps: 60, duration: 4 });
    tl.registerRoot(stage.root);
    const vp = new Viewport3D({ id: 'vp_lt3d' });
    vp.add3D(lt);
    stage.add(vp);
    tl.to(lt, { progress: 1 }, { at: 0, duration: 3, ease: 'linear' });
    tl.bake();

    const snap = (f) => {
      tl.evaluateFrame(f);
      return { p: lt.progress, det: lt.getDeterminant(), items: vp.collectSortedDrawItems(f / 60).length };
    };
    const a0 = snap(0);
    const a150 = snap(150);
    const a45 = snap(45);
    const b150 = snap(150);
    const b0 = snap(0);
    assert.deepEqual(a0, b0);
    assert.deepEqual(a150, b150);
    assert.ok(a45.items > 20);
  });
});

// ============================================================================
// 3. Polyhedron3D Exact Topology, Outward Normals & Planarity
// ============================================================================

describe('W8-M3.3: Polyhedron3D Platonic & Archimedean Presets', () => {
  it('all 6 presets satisfy exact (V, E, F), V - E + F = 2, outward normals, and planar faces', () => {
    const expected = [
      ['tetrahedron', 4, 6, 4],
      ['cube', 8, 12, 6],
      ['hexahedron', 8, 12, 6],
      ['octahedron', 6, 12, 8],
      ['dodecahedron', 20, 30, 12],
      ['icosahedron', 12, 30, 20],
      ['truncatedIcosahedron', 60, 90, 32],
    ];

    for (const [name, expV, expE, expF] of expected) {
      const spec = POLYHEDRON_PRESETS[name];
      assert.ok(spec, `Missing POLYHEDRON_PRESETS.${name}`);
      const topo = computePolyhedronTopology(spec.vertices, spec.faces);
      assert.equal(topo.V, expV, `${name} V mismatch`);
      assert.equal(topo.E, expE, `${name} E mismatch`);
      assert.equal(topo.F, expF, `${name} F mismatch`);
      assert.equal(topo.eulerCharacteristic, 2, `${name} Euler characteristic must be 2`);

      for (let fi = 0; fi < spec.faces.length; fi++) {
        const face = spec.faces[fi];
        let cx = 0;
        let cy = 0;
        let cz = 0;
        for (const vi of face) {
          cx += spec.vertices[vi][0];
          cy += spec.vertices[vi][1];
          cz += spec.vertices[vi][2];
        }
        const centroid = [cx / face.length, cy / face.length, cz / face.length];
        const v0 = spec.vertices[face[0]];
        const v1 = spec.vertices[face[1]];
        const v2 = spec.vertices[face[2]];
        const n = vec3Normalize(vec3Cross(vec3Sub(v1, v0), vec3Sub(v2, v0)));

        // Strictly outward face normal
        assert.ok(vec3Dot(centroid, n) > 0.1, `${name} face ${fi} normal is not outward`);

        // Strictly planar face (all vertices lie on the same plane within 1e-10)
        for (let k = 0; k < face.length; k++) {
          const vk = spec.vertices[face[k]];
          const dist = Math.abs(vec3Dot(vec3Sub(vk, v0), n));
          assert.ok(dist < 1e-10, `${name} face ${fi} vertex ${k} off-plane by ${dist}`);
        }
      }
    }

    // Verify truncatedIcosahedron has exact 12 pentagons + 20 hexagons
    const truncFaces = POLYHEDRON_PRESETS.truncatedIcosahedron.faces;
    assert.equal(truncFaces.filter((f) => f.length === 5).length, 12);
    assert.equal(truncFaces.filter((f) => f.length === 6).length, 20);
  });

  it('Polyhedron3D renders explode, backface culling, pentagonFill, and vertices cleanly', () => {
    assert.throws(() => new Polyhedron3D({ preset: 'hypercube' }), RangeError);
    assert.throws(() => new Polyhedron3D({ radius: 0 }), RangeError);

    const vp = new Viewport3D();
    const soccerOpaque = new Polyhedron3D({
      preset: 'truncatedIcosahedron',
      fill: PALETTE.accentSlate,
      pentagonFill: PALETTE.accentAmber,
      fillOpacity: 1.0,
      backfaceCull: true,
      showVertices: true,
    });
    vp.add3D(soccerOpaque);
    const culledItems = vp.collectSortedDrawItems(0);
    const culledFaces = culledItems.filter((it) => it.kind === 'face');
    const vertPoints = culledItems.filter((it) => it.kind === 'point');
    assert.ok(culledFaces.length > 8 && culledFaces.length < 32, `Opaque backface cull should reduce 32 faces, got ${culledFaces.length}`);
    assert.equal(vertPoints.length, 60);

    // Exploding disables backface culling so inside of exploded faces remains visible
    soccerOpaque.explode = 0.35;
    const explodedFaces = vp.collectSortedDrawItems(0).filter((it) => it.kind === 'face');
    assert.equal(explodedFaces.length, 32);
  });
});

// ============================================================================
// 4. ParametricSurface3D & ParametricCurve3D / integrateOde3DRK4
// ============================================================================

describe('W8-M3.4: ParametricSurface3D, ParametricCurve3D & integrateOde3DRK4', () => {
  it('ParametricSurface3D renders all 6 presets, guards throwing/NaN fn, and supports progress & shading modes', () => {
    assert.throws(() => new ParametricSurface3D({}), TypeError);
    assert.throws(() => new ParametricSurface3D({ preset: 'klein' }), RangeError);
    assert.throws(() => new ParametricSurface3D({ preset: 'saddle', shading: 'phong' }), RangeError);
    assert.throws(() => new ParametricSurface3D({ preset: 'saddle', colorMode: 'rainbow' }), RangeError);

    const vp = new Viewport3D();
    for (const preset of Object.keys(SURFACE_PRESETS)) {
      const surf = new ParametricSurface3D({ preset, uSegments: 10, vSegments: 10 });
      vp.clear3D().add3D(surf);
      const items = vp.collectSortedDrawItems(0);
      assert.equal(items.length, 100, `Preset ${preset} 10x10 should emit 100 quads`);
      for (const it of items) {
        assert.ok(Number.isFinite(it.depth));
        for (const p of it.pts) {
          assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y));
        }
      }
    }

    // Progress reveal
    const progSurf = new ParametricSurface3D({ preset: 'paraboloid', uSegments: 12, vSegments: 8, progress: 0.5 });
    vp.clear3D().add3D(progSurf);
    assert.equal(vp.collectSortedDrawItems(0).length, 48);
    progSurf.progress = 0;
    assert.equal(vp.collectSortedDrawItems(0).length, 0);

    // Throwing & NaN guard
    const singularSurf = new ParametricSurface3D({
      zFn: (x, y) => {
        if (Math.abs(x) < 0.35 && Math.abs(y) < 0.35) throw new Error('pole');
        if (x > 1.5) return NaN;
        return 0.5 / (x * x + y * y + 0.05);
      },
      uRange: [-2, 2],
      vRange: [-2, 2],
      uSegments: 12,
      vSegments: 12,
      shading: 'checkerboard',
      colorMode: 'monochrome',
    });
    vp.clear3D().add3D(singularSurf);
    const safeItems = vp.collectSortedDrawItems(0);
    assert.ok(safeItems.length > 0 && safeItems.length < 144, `Expected partial finite quads, got ${safeItems.length}`);
  });

  it('integrateOde3DRK4 is strictly deterministic with overflow guard, and ParametricCurve3D renders all 3 presets', () => {
    const rhs = ([x, y, z]) => [-y, x, -0.1 * z];
    const trajA = integrateOde3DRK4(rhs, [1, 0, 1], { steps: 200, dt: 0.02, burnIn: 10 });
    const trajB = integrateOde3DRK4(rhs, [1, 0, 1], { steps: 200, dt: 0.02, burnIn: 10 });
    assert.equal(trajA.length, 201);
    assert.deepEqual(trajA, trajB, 'RK4 must be bit-identical across runs');

    // Overflow termination guard (explosive ODE y' = y^3)
    const explosive = integrateOde3DRK4(([x, y, z]) => [x * x * x, y, z], [2, 0, 0], { steps: 500, dt: 0.1, maxRadius: 100 });
    assert.ok(explosive.length >= 1 && explosive.length < 501);
    for (const pt of explosive) {
      assert.ok(pt.every(Number.isFinite));
    }

    // All 3 curve presets + progress
    const vp = new Viewport3D();
    for (const preset of Object.keys(CURVE_3D_PRESETS)) {
      const c = new ParametricCurve3D({ preset, samples: 120, progress: 1 });
      vp.clear3D().add3D(c);
      const fullItems = vp.collectSortedDrawItems(0);
      assert.ok(fullItems.length >= 100, `Curve preset ${preset} emitted too few segments: ${fullItems.length}`);
      c.progress = 0.25;
      const quarterItems = vp.collectSortedDrawItems(0);
      assert.ok(quarterItems.length > 0 && quarterItems.length < fullItems.length * 0.4);
    }

    // Default lorenzAttractor preset must visit BOTH butterfly wings (x > 0 and x < 0)
    const lorenzDefault = new ParametricCurve3D({ preset: 'lorenzAttractor' });
    const lorenzPts = lorenzDefault.getSampledPoints();
    const posLobe = lorenzPts.filter((p) => p[0] > 0.2).length;
    const negLobe = lorenzPts.filter((p) => p[0] < -0.2).length;
    assert.ok(posLobe > 200 && negLobe > 200, `Lorenz preset must visit both wings, got pos=${posLobe}, neg=${negLobe}`);

    assert.throws(() => new ParametricCurve3D({ preset: 'unknown' }), RangeError);
    assert.throws(() => new ParametricCurve3D({ points: [[0, 0, 0]] }), RangeError);
  });
});

// ============================================================================
// 5. Painter's Sort Surface-Piercing, ThreeDAxes, TangentPlane3D, pinNodeTo3D & VisualAuditor
// ============================================================================

describe('W8-M3.5: Painter Sort, Surface-Piercing Geometry, TangentPlane3D, pinNodeTo3D & VisualAuditor', () => {
  it('surface-piercing Vector3D emits subdivided segments both in front of AND behind a Plane3D in Painter order', () => {
    const vp = new Viewport3D({ phi: 68 * Math.PI / 180, theta: -45 * Math.PI / 180 });
    const plane = new Plane3D({
      point: [0, 0, 0],
      normal: [0, 0, 1],
      uRange: [-2, 2],
      vRange: [-2, 2],
      uSegments: 8,
      vSegments: 8,
    });
    const piercingVec = new Arrow3D({
      start: [0, 0, -2],
      end: [0, 0, 2],
      shaftSubdivisions: 20,
      color: PALETTE.accentAmber,
      layerBias: 0,
    });
    vp.add3D(plane, piercingVec);

    const items = vp.collectSortedDrawItems(0);
    const planeDepth = vp.camera3d.project([0, 0, 0], 0).depth;
    const vecSegs = items.filter((it) => it.kind === 'segment');
    assert.equal(vecSegs.length, 20);

    const behindSegs = vecSegs.filter((s) => s.depth > planeDepth + 0.05);
    const frontSegs = vecSegs.filter((s) => s.depth < planeDepth - 0.05);
    assert.ok(behindSegs.length >= 6, `Expected >= 6 piercing shaft segments behind plane, got ${behindSegs.length}`);
    assert.ok(frontSegs.length >= 6, `Expected >= 6 piercing shaft segments in front of plane, got ${frontSegs.length}`);

    // Verify monotonic back-to-front Painter's ordering on (depth - layerBias)
    for (let i = 1; i < items.length; i++) {
      const prevKey = items[i - 1].depth - items[i - 1].layerBias;
      const currKey = items[i].depth - items[i].layerBias;
      assert.ok(prevKey >= currKey - 1e-12, `Painter sort violated at index ${i}: ${prevKey} < ${currKey}`);
    }

    // Draw into recording Canvas2D context without errors or NaNs
    const { ctx, ops } = createRecordingCtx();
    vp.draw(ctx, 0);
    assert.ok(ops.length > 100);
    for (const op of ops) {
      if (op[0] === 'moveTo' || op[0] === 'lineTo') {
        assert.ok(Number.isFinite(op[1]) && Number.isFinite(op[2]));
      }
    }
  });

  it('ThreeDAxes subdivides axes and TangentPlane3D matches analytical surface normal live as (u0, v0) animates', () => {
    const axes = new ThreeDAxes({
      xRange: [-2, 2, 1],
      yRange: [-2, 2, 1],
      zRange: [-2, 2, 1],
      axisSubdivisions: 16,
      xLabel: 'Trục x',
    });
    assert.deepEqual(axes.c2p3(1, -1, 0.5), [1, -1, 0.5]);
    const surf = axes.plotSurface((x, y) => 0.35 * (x * x - y * y), { uSegments: 8, vSegments: 8 });
    const curve = axes.plotCurve3D((t) => [Math.cos(t), Math.sin(t), t], { tRange: [0, 1], samples: 20 });
    const vec = axes.addVector([1, 1, 1], { color: PALETTE.accentAmber });
    assert.ok(surf instanceof ParametricSurface3D);
    assert.ok(curve instanceof ParametricCurve3D);
    assert.ok(vec instanceof Vector3D);

    // Analytical normal of z = 0.35*(x^2 - y^2) is normalize([-0.7*x, +0.7*y, 1])
    const tp = new TangentPlane3D({
      zFn: (x, y) => 0.35 * (x * x - y * y),
      u0: 1.2,
      v0: -0.8,
      size: 1.4,
      segments: 6,
    });
    const frame = tp.evaluateFrameAt();
    assert.ok(frame);
    const analyticalNormal = vec3Normalize([-0.7 * 1.2, 0.7 * -0.8, 1]);
    assert.ok(vec3Length(vec3Sub(frame.normal, analyticalNormal)) < 1e-6);

    // Moving (u0, v0) updates frame live
    tp.u0 = -0.5;
    tp.v0 = 1.0;
    const frame2 = tp.evaluateFrameAt();
    const analytical2 = vec3Normalize([-0.7 * -0.5, 0.7 * 1.0, 1]);
    assert.ok(vec3Length(vec3Sub(frame2.normal, analytical2)) < 1e-6);
  });

  it('pinNodeTo3D tracks 3D points through Camera3D rotation in world & nested Group local spaces and disposes cleanly', () => {
    const stage = new Stage({ grainOpacity: 0 });
    const tl = new Timeline({ fps: 60, duration: 4 });
    tl.registerRoot(stage.root);

    const vp = new Viewport3D({
      id: 'vp_pin',
      x: 120,
      y: -40,
      phi: 65 * Math.PI / 180,
      theta: -45 * Math.PI / 180,
      ambientRotationRate: 0.8,
    });

    const hostGroup = new Group({ id: 'pin_host', x: -100, y: 50 });
    const pinnedWorld = new TextNode({ id: 'pinned_world', text: 'P(1, 0, 1)' });
    const pinnedNested = new MathExpr({ id: 'pinned_nested', latex: '\\vec{v}' });
    hostGroup.add(pinnedNested);
    stage.add(vp, pinnedWorld, hostGroup);

    const h1 = vp.pinNodeTo3D(pinnedWorld, [1, 0, 1], { offset: [10, -20] });
    const h2 = vp.pinNodeTo3D(pinnedNested, (t) => [Math.cos(t), Math.sin(t), 0.5], { offset: [0, -15] });
    tl.bake();

    tl.evaluateFrame(0);
    const wp0 = vp.projectToWorld([1, 0, 1], 0);
    assert.ok(Math.abs(pinnedWorld.x - (wp0.x + 10)) < 1e-6);
    assert.ok(Math.abs(pinnedWorld.y - (wp0.y - 20)) < 1e-6);

    tl.evaluateFrame(90); // t = 1.5s -> camera rotated by 1.2 rad!
    const wp90 = vp.projectToWorld([1, 0, 1], 1.5);
    assert.ok(Math.hypot(wp90.x - wp0.x, wp90.y - wp0.y) > 20, 'Camera rotation must move projected 3D point');
    assert.ok(Math.abs(pinnedWorld.x - (wp90.x + 10)) < 1e-6);
    assert.ok(Math.abs(pinnedWorld.y - (wp90.y - 20)) < 1e-6);

    // Nested child inside hostGroup (-100, 50): its world position must match projected world + offset!
    const dynPt90 = [Math.cos(1.5), Math.sin(1.5), 0.5];
    const dynWp90 = vp.projectToWorld(dynPt90, 1.5);
    const nestedWorld = pinnedNested.getWorldPosition();
    assert.ok(Math.abs(nestedWorld.x - dynWp90.x) < 1e-6);
    assert.ok(Math.abs(nestedWorld.y - (dynWp90.y - 15)) < 1e-6);

    // Dispose stops updater and clears _pinnedViewport
    h1.dispose();
    h2.dispose();
    assert.equal(pinnedWorld._pinnedViewport, null);
    assert.equal(pinnedNested._pinnedViewport, null);
  });

  it('VisualAuditor detects >2 chromatic hues inside Viewport3D, enforces safe-margin, and tracks visual momentum accurately', () => {
    // 1. >2 chromatic hues inside Viewport3D MUST fail accent-budget!
    const stHue = new Stage({ grainOpacity: 0 });
    const tlHue = new Timeline({ fps: 60, duration: 2 });
    tlHue.registerRoot(stHue.root);
    const vpBad = new Viewport3D({ id: 'vp_3hues', width: 700, height: 500 });
    vpBad.add3D(
      new Vector3D({ end: [1, 0, 0], color: PALETTE.accentAmber }),
      new Vector3D({ end: [0, 1, 0], color: PALETTE.accentSlate }),
      new Vector3D({ end: [0, 0, 1], color: PALETTE.accentCoral }), // 3rd chromatic hue!
    );
    stHue.add(vpBad);
    tlHue.bake();
    const repBad = auditSceneGeometry(stHue, tlHue, [0]);
    assert.ok(
      repBad.violations.some((v) => v.rule === 'accent-budget'),
      `VisualAuditor must catch >2 hues in Viewport3D: ${JSON.stringify(repBad.violations)}`,
    );

    // 2. <=2 chromatic hues passes accent-budget!
    vpBad.objects3d[2].color = PALETTE.ink;
    vpBad.captureInitialState();
    const repGood = auditSceneGeometry(stHue, tlHue, [0]);
    assert.equal(repGood.violations.filter((v) => v.rule === 'accent-budget').length, 0);

    // 3. Safe-margin violation caught as error for Viewport3D
    vpBad.x = -620;
    vpBad.captureInitialState();
    const repMargin = auditSceneGeometry(stHue, tlHue, [0]);
    assert.ok(
      repMargin.violations.some((v) => v.rule === 'safe-margin' && v.severity === 'error' && v.nodeIds.includes('vp_3hues')),
      `VisualAuditor must flag Viewport3D safe-margin error: ${JSON.stringify(repMargin.violations)}`,
    );

    // 4. auditVisualMomentum:
    // (a) ambientRotationRate !== 0 -> 0 momentum violations over 10s!
    const stAmb = new Stage({ grainOpacity: 0 });
    const tlAmb = new Timeline({ fps: 60, duration: 10 });
    tlAmb.registerRoot(stAmb.root);
    const vpAmb = new Viewport3D({ id: 'vp_amb', width: 700, height: 500, ambientRotationRate: 0.35 });
    vpAmb.add3D(new Polyhedron3D({ preset: 'icosahedron' }));
    stAmb.add(vpAmb);
    tlAmb.bake();
    const momAmb = auditVisualMomentum(stAmb, tlAmb, { warnHoldSec: 4, errorHoldSec: 8 });
    assert.equal(momAmb.violations.length, 0, `Ambient rotation must satisfy visual momentum: ${JSON.stringify(momAmb.violations)}`);

    // (b) Explicit moveCamera / timeline.to(vp, { theta }) and target pan -> 0 momentum violations!
    const stOrbit = new Stage({ grainOpacity: 0 });
    const tlOrbit = new Timeline({ fps: 60, duration: 10 });
    tlOrbit.registerRoot(stOrbit.root);
    const vpOrbit = new Viewport3D({ id: 'vp_orbit', width: 700, height: 500 });
    vpOrbit.add3D(new Polyhedron3D({ preset: 'dodecahedron' }));
    stOrbit.add(vpOrbit);
    moveCamera(tlOrbit, vpOrbit, { theta: 2.0 }, { at: 0, duration: 10, ease: 'linear' });
    tlOrbit.bake();
    const momOrbit = auditVisualMomentum(stOrbit, tlOrbit, { warnHoldSec: 4, errorHoldSec: 8 });
    assert.equal(momOrbit.violations.length, 0, `Camera orbit tween must satisfy visual momentum: ${JSON.stringify(momOrbit.violations)}`);

    const stPan = new Stage({ grainOpacity: 0 });
    const tlPan = new Timeline({ fps: 60, duration: 10 });
    tlPan.registerRoot(stPan.root);
    const vpPan = new Viewport3D({ id: 'vp_pan', width: 700, height: 500 });
    vpPan.add3D(new Polyhedron3D({ preset: 'cube' }));
    stPan.add(vpPan);
    moveCamera(tlPan, vpPan, { target: [2, 1, 0] }, { at: 0, duration: 10, ease: 'linear' });
    tlPan.bake();
    const momPan = auditVisualMomentum(stPan, tlPan, { warnHoldSec: 4, errorHoldSec: 8 });
    assert.equal(momPan.violations.length, 0, `Camera target pan must satisfy visual momentum: ${JSON.stringify(momPan.violations)}`);

    // (c) Polyhedron explode tween inside Viewport3D -> 0 momentum violations!
    const stExp = new Stage({ grainOpacity: 0 });
    const tlExp = new Timeline({ fps: 60, duration: 10 });
    tlExp.registerRoot(stExp.root);
    const vpExp = new Viewport3D({ id: 'vp_exp', width: 700, height: 500 });
    const polyExp = new Polyhedron3D({ preset: 'icosahedron', explode: 0 });
    vpExp.add3D(polyExp);
    stExp.add(vpExp);
    tlExp.to(polyExp, { explode: 0.5 }, { at: 0, duration: 10, ease: 'linear' });
    tlExp.bake();
    const momExp = auditVisualMomentum(stExp, tlExp, { warnHoldSec: 4, errorHoldSec: 8 });
    assert.equal(momExp.violations.length, 0, `Polyhedron explode tween must satisfy visual momentum: ${JSON.stringify(momExp.violations)}`);

    // (d) Truly frozen static Viewport3D (ambientRotationRate = 0, no animation) held 10s -> MUST emit visual-momentum error!
    const stStatic = new Stage({ grainOpacity: 0 });
    const tlStatic = new Timeline({ fps: 60, duration: 10 });
    tlStatic.registerRoot(stStatic.root);
    const vpStatic = new Viewport3D({ id: 'vp_static', width: 700, height: 500, ambientRotationRate: 0 });
    vpStatic.add3D(new Polyhedron3D({ preset: 'cube' }));
    stStatic.add(vpStatic);
    tlStatic.bake();
    const momStatic = auditVisualMomentum(stStatic, tlStatic, { warnHoldSec: 4, errorHoldSec: 8 });
    assert.ok(
      momStatic.violations.some((v) => v.rule === 'visual-momentum' && v.severity === 'error'),
      `Frozen 10s Viewport3D must trigger visual-momentum error: ${JSON.stringify(momStatic.violations)}`,
    );
  });
});

// ============================================================================
// 6. Real Headless Chrome CDP: Benchmark (< 25 ms/frame), 2-Pass Audit & 3 PNGs
// ============================================================================

describe('W8-M3.6: Real Headless Chrome CDP Benchmark, 2-Pass VisualAudit & Diagnostic PNGs', () => {
  it('passes 2-pass runVisualAudit (0 errors), runs < 25 ms/frame in Chrome, and exports 3 diagnostic PNGs', async (t) => {
    const sceneSaddleTangent = {
      id: 'w8m3-saddle-tangent',
      width: 1920,
      height: 1080,
      fps: 60,
      durationInFrames: 180,
      setup({ stage, timeline }) {
        const title = new TextNode({
          id: 'saddle_title',
          text: 'Mặt yên ngựa z = 0.35(x² − y²) & Mặt phẳng tiếp tuyến',
          x: 0,
          y: -415,
          fontSize: 30,
          fontWeight: 600,
          color: PALETTE.inkPure,
          align: 'center',
        });

        const vp = new Viewport3D({
          id: 'vp_saddle',
          x: 0,
          y: 30,
          width: 960,
          height: 660,
          phi: (64 * Math.PI) / 180,
          theta: (-52 * Math.PI) / 180,
          scalePx: 88,
          ambientRotationRate: 0.25,
        });

        const axes = new ThreeDAxes({
          xRange: [-2.4, 2.4, 1],
          yRange: [-2.4, 2.4, 1],
          zRange: [-1.8, 1.8, 1],
          axisSubdivisions: 16,
        });
        const saddle = new ParametricSurface3D({
          preset: 'saddle',
          uSegments: 28,
          vSegments: 28,
          colorMode: 'height',
          shading: 'shaded',
          fillOpacity: 0.78,
        });
        const tangent = new TangentPlane3D({
          zFn: (x, y) => 0.35 * (x * x - y * y),
          u0: 0.9,
          v0: -0.55,
          size: 1.45,
          segments: 6,
          showNormal: true,
          normalLength: 1.75,
          showContactDot: true,
        });
        vp.add3D(axes, saddle, tangent);

        const normalMath = new MathExpr({
          id: 'normal_katex',
          latex: '\\hat{n}(x_0, y_0)',
          fontSize: 28,
          color: PALETTE.accentAmber,
        });

        stage.add(title, vp, normalMath);

        vp.pinNodeTo3D(
          normalMath,
          () => {
            const fr = tangent.evaluateFrameAt();
            if (!fr) return [0, 0, 1];
            return [
              fr.point[0] + fr.normal[0] * (tangent.normalLength + 0.32),
              fr.point[1] + fr.normal[1] * (tangent.normalLength + 0.32),
              fr.point[2] + fr.normal[2] * (tangent.normalLength + 0.32),
            ];
          },
          { offset: [0, -28] },
        );

        timeline.to(tangent, { u0: -0.75, v0: 0.65 }, { at: 0.2, duration: 2.4, ease: 'power2.inOut' });
        timeline.bake();
      },
    };

    const sceneLorenzPolyhedra = {
      id: 'w8m3-lorenz-polyhedra',
      width: 1920,
      height: 1080,
      fps: 60,
      durationInFrames: 180,
      setup({ stage, timeline }) {
        const title = new TextNode({
          id: 'lp_title',
          text: 'Hút Lorenz (RK4) & Đa diện Cắt cụt (V − E + F = 2)',
          x: 0,
          y: -415,
          fontSize: 30,
          fontWeight: 600,
          color: PALETTE.inkPure,
          align: 'center',
        });

        const vpLorenz = new Viewport3D({
          id: 'vp_lorenz',
          x: -360,
          y: 30,
          width: 660,
          height: 540,
          phi: (72 * Math.PI) / 180,
          theta: (-38 * Math.PI) / 180,
          scalePx: 64,
          ambientRotationRate: 0.3,
        });
        vpLorenz.add3D(
          new ThreeDAxes({
            xRange: [-2.4, 2.4, 1],
            yRange: [-2.4, 2.4, 1],
            zRange: [-2.0, 2.0, 1],
            showGridXY: false,
            showTicks: false,
          }),
          new ParametricCurve3D({
            preset: 'lorenzAttractor',
            samples: 1400,
            stroke: PALETTE.accentAmber,
            strokeWidth: 2.6,
            depthFade: true,
          }),
        );

        const vpPoly = new Viewport3D({
          id: 'vp_poly',
          x: 360,
          y: 30,
          width: 660,
          height: 540,
          phi: (65 * Math.PI) / 180,
          theta: (-42 * Math.PI) / 180,
          scalePx: 82,
          ambientRotationRate: -0.35,
        });
        const soccer = new Polyhedron3D({
          preset: 'truncatedIcosahedron',
          radius: 1.75,
          explode: 0.08,
          fill: PALETTE.accentSlate,
          pentagonFill: PALETTE.accentAmber,
          stroke: PALETTE.inkPure,
          strokeWidth: 1.3,
          fillOpacity: 0.88,
        });
        vpPoly.add3D(soccer);

        const eulerEq = new MathExpr({
          id: 'euler_eq',
          latex: 'V - E + F = 60 - 90 + 32 = 2',
          fontSize: 28,
          x: 360,
          y: 365,
          color: PALETTE.inkPure,
        });

        stage.add(title, vpLorenz, vpPoly, eulerEq);
        timeline.to(soccer, { explode: 0.24 }, { at: 0.2, duration: 2.4, ease: 'power2.inOut' });
        timeline.bake();
      },
    };

    const sceneLinearTransform3D = {
      id: 'w8m3-linear-transform-3d',
      width: 1920,
      height: 1080,
      fps: 60,
      durationInFrames: 180,
      setup({ stage, timeline }) {
        const title = new TextNode({
          id: 'lt3_title',
          text: 'Biến đổi Tuyến tính 3D — Phân rã Cực M = R · S',
          x: 0,
          y: -415,
          fontSize: 30,
          fontWeight: 600,
          color: PALETTE.inkPure,
          align: 'center',
        });

        const vp = new Viewport3D({
          id: 'vp_lt3',
          x: 0,
          y: 25,
          width: 920,
          height: 640,
          phi: (68 * Math.PI) / 180,
          theta: (-48 * Math.PI) / 180,
          scalePx: 78,
          ambientRotationRate: 0.22,
        });

        const M = [
          [1.25, 0.55, 0.15],
          [-0.35, 1.15, 0.35],
          [0.2, -0.25, 1.1],
        ];
        const lt = new LinearTransform3D({
          matrix: M,
          interpolation: 'polar',
          progress: 0,
          showBasisVectors: true,
          showUnitCube: true,
          showReferenceCube: true,
          showGridLattice: true,
          latticeRange: [-1, 1],
          latticeSubdivisions: 4,
        });

        vp.add3D(
          new ThreeDAxes({
            xRange: [-2.4, 2.4, 1],
            yRange: [-2.4, 2.4, 1],
            zRange: [-2.0, 2.0, 1],
            showGridXY: false,
          }),
          lt,
        );

        const detMath = new MathExpr({
          id: 'det3_eq',
          latex: '\\det(M) \\approx 1.98 > 0',
          fontSize: 28,
          x: 0,
          y: 405,
          color: PALETTE.accentAmber,
        });

        stage.add(title, vp, detMath);
        timeline.to(lt, { progress: 1 }, { at: 0.15, duration: 2.2, ease: 'power2.inOut' });
        timeline.bake();
      },
    };

    // 1. Full 2-pass VisualAuditor (Pass 1 DOM geometry + Pass 2 WCAG contrast) on all 3 scenes
    for (const [label, scene, frames] of [
      ['saddle_tangent', sceneSaddleTangent, [60, 150]],
      ['lorenz_polyhedra', sceneLorenzPolyhedra, [60, 156]],
      ['linear_transform_3d', sceneLinearTransform3D, [120]],
    ]) {
      const rep = await runVisualAudit(scene, { frames });
      const errs = (rep.violations || []).filter((v) => v.severity === 'error');
      assert.equal(errs.length, 0, `runVisualAudit failed on ${label}: ${JSON.stringify(errs)}`);
    }

    // 2. Real Headless Chrome 30-frame draw() benchmark (< 25 ms/frame) + optional 3 diagnostic PNGs
    const diagDir = process.env.FREMION_W8M3_DIAG_DIR || '';
    if (diagDir) {
      await fs.mkdir(diagDir, { recursive: true });
    }

    const studio = await startStudioServer(WAVE1_SCENE, { port: 0, watch: false });
    try {
      await withCdpBrowser(async (cdp) => {
        await cdp.setViewport(1920, 1080);
        await cdp.navigate(studio.url);

        // Benchmark 30 frames of full 3D scene (28x28 ParametricSurface3D + ThreeDAxes + TangentPlane3D + pinNodeTo3D MathExpr)
        const benchRes = await cdp.send('Runtime.evaluate', {
          awaitPromise: true,
          returnByValue: true,
          expression: `(async () => {
            const mod = await import('/src/index.js');
            const {
              PALETTE, Stage, Timeline, TextNode, MathExpr,
              Viewport3D, ThreeDAxes, ParametricSurface3D, TangentPlane3D,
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
            const setupFn = ({ ${sceneSaddleTangent.setup.toString()} }).setup;
            setupFn({ stage, timeline });

            // Warmup 3 frames
            for (let f = 0; f < 3; f++) {
              timeline.evaluateFrame(f);
              stage.renderFrame(ctx, f / 60, { frame: f });
            }

            // Time 30 steady-state frames
            const vpNode = stage.root.children.find((n) => n.id === 'vp_saddle');
            const t0 = performance.now();
            for (let f = 10; f < 40; f++) {
              timeline.evaluateFrame(f);
              ctx.clearRect(0, 0, 1920, 1080);
              vpNode.draw(ctx, f / 60);
              stage._syncMathLayer(f / 60, f);
            }
            const elapsedMs = performance.now() - t0;
            return { frames: 30, elapsedMs, meanMsPerFrame: elapsedMs / 30 };
          })()`,
        });

        if (benchRes.exceptionDetails) {
          throw new Error(`Chrome 3D benchmark error: ${JSON.stringify(benchRes.exceptionDetails)}`);
        }
        const bench = benchRes.result.value;
        t.diagnostic(`Chrome 3D benchmark: ${bench.meanMsPerFrame.toFixed(2)} ms/frame (${bench.elapsedMs.toFixed(2)} ms over ${bench.frames} frames)`);
        assert.ok(
          Number.isFinite(bench.meanMsPerFrame) && bench.meanMsPerFrame < 25,
          `Chrome 3D mean draw() time exceeded 25 ms/frame: ${bench.meanMsPerFrame.toFixed(2)} ms/frame`,
        );

        if (diagDir) {
          const renderAndSave = async (setupFnSrc, targetFrame, outName) => {
            const evalRes = await cdp.send('Runtime.evaluate', {
              awaitPromise: true,
              returnByValue: true,
              expression: `(async () => {
                const mod = await import('/src/index.js');
                const {
                  PALETTE, Stage, Timeline, TextNode, MathExpr,
                  Viewport3D, ThreeDAxes, Vector3D, Arrow3D, Plane3D, TangentPlane3D,
                  LinearTransform3D, ParametricSurface3D, ParametricCurve3D, Polyhedron3D,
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
            await fs.writeFile(path.join(diagDir, outName), Buffer.from(shot.data, 'base64'));
          };

          await renderAndSave(sceneSaddleTangent.setup.toString(), 60, 'w8m3_saddle_tangent.png');
          await renderAndSave(sceneLorenzPolyhedra.setup.toString(), 60, 'w8m3_lorenz_polyhedra.png');
          await renderAndSave(sceneLinearTransform3D.setup.toString(), 120, 'w8m3_linear_transform_3d.png');
        }
      });
    } finally {
      await studio.close();
    }
  });
});

// ============================================================================
// 7. Hostile QA Remediation Regression Suite (C1-C3, H1-H10, M1-M11, L1-L5)
// ============================================================================

describe('W8-M3.7: Hostile QA Remediation Regression Suite (C1-C3, H1-H10, M1-M11, L1-L5)', () => {
  it('[C1] ThreeDAxes generateRangeTicks terminates immediately on extreme tiny step (1e-308)', () => {
    const vp = new Viewport3D();
    const axes = new ThreeDAxes({
      xRange: [2, 3, 1e-308],
      yRange: [-1, 1, 1e-308],
      zRange: [0, 1, 1e-308],
    });
    vp.add3D(axes);
    const t0 = performance.now();
    const items = vp.collectSortedDrawItems(0);
    const dt = performance.now() - t0;
    assert.ok(items.length > 0 && items.length < 5000, `Unexpected item count: ${items.length}`);
    assert.ok(dt < 500, `generateRangeTicks took too long: ${dt}ms`);
  });

  it('[C2][H7] Viewport3D saveState()/restore() preserves objects3d & interpolates camera props, and action -> moveCamera handoff never snaps back', () => {
    const stage = new Stage({ grainOpacity: 0 });
    const tl = new Timeline({ fps: 60, duration: 5 });
    tl.registerRoot(stage.root);

    const vp = new Viewport3D({
      id: 'vp_c2_h7',
      phi: 1.0,
      theta: -0.5,
      gamma: 0.1,
      zoom: 1.0,
      distance: 8,
      target: [0, 0, 0],
    });
    const cube = new Polyhedron3D({ preset: 'cube' });
    vp.add3D(cube);
    stage.add(vp);

    // Save initial state, mutate camera, then animate restore(tl, vp)
    vp.saveState();
    moveCamera(tl, vp, { phi: 1.4, theta: 0.9, zoom: 1.6, target: [1, -1, 0.5] }, { at: 0, duration: 1, ease: 'linear' });
    restore(tl, vp, { at: 1, duration: 1, ease: 'linear' });

    // H7: timeline.action mutating camera getters/setters followed by chained moveCamera() & timeline.to(vp, ...)
    tl.action((p) => {
      vp.phi = 1.0 + 0.5 * p;
      vp.theta = -0.5 + 1.0 * p;
      vp.targetX = 2.0 * p;
    }, { target: vp, at: 2, duration: 1, ease: 'linear', persist: true });
    moveCamera(tl, vp, { phi: 2.0, theta: 1.5, target: [4, 0, 0] }, { at: 3, duration: 1, ease: 'linear' });
    tl.to(vp, { phi: 2.5 }, { at: 4, duration: 1, ease: 'linear' });
    tl.bake();

    // Mid-restore (t = 1.5s): phi interpolated halfway from 1.4 -> 1.0 (= 1.2) and objects3d intact!
    tl.evaluateFrame(90);
    assert.strictEqual(vp.objects3d.length, 1);
    assert.strictEqual(vp.objects3d[0], cube, 'restore() must never corrupt Viewport3D.objects3d to [null]');
    assert.ok(Math.abs(vp.phi - 1.2) < 1e-6, `Expected mid-restore phi=1.2, got ${vp.phi}`);
    assert.ok(Math.abs(vp.theta - 0.2) < 1e-6, `Expected mid-restore theta=0.2, got ${vp.theta}`);
    assert.ok(Math.abs(vp.zoom - 1.3) < 1e-6, `Expected mid-restore zoom=1.3, got ${vp.zoom}`);

    // End of restore (t = 2.0s): exact saved camera props, objects3d untouched
    tl.evaluateFrame(120);
    assert.strictEqual(vp.objects3d[0], cube);
    assert.ok(Math.abs(vp.phi - 1.0) < 1e-6);
    assert.ok(Math.abs(vp.theta - (-0.5)) < 1e-6);

    // Mid chained moveCamera after action (t = 3.5s): starts from action's end (phi=1.5, theta=0.5, targetX=2) -> halfway to (2.0, 1.5, 4) = (1.75, 1.0, 3.0)
    tl.evaluateFrame(210);
    assert.ok(Math.abs(vp.phi - 1.75) < 1e-6, `H7 handoff failed: expected phi=1.75, got ${vp.phi}`);
    assert.ok(Math.abs(vp.theta - 1.0) < 1e-6, `H7 handoff failed: expected theta=1.0, got ${vp.theta}`);
    assert.ok(Math.abs(vp.targetX - 3.0) < 1e-6, `H7 handoff failed: expected targetX=3.0, got ${vp.targetX}`);

    // Mid chained timeline.to after moveCamera (t = 4.5s): halfway from 2.0 -> 2.5 = 2.25
    tl.evaluateFrame(270);
    assert.ok(Math.abs(vp.phi - 2.25) < 1e-6, `H7 handoff to timeline.to failed: expected phi=2.25, got ${vp.phi}`);
  });

  it('[C3] moveCamera clamps positive-only keys cleanly under overshoot easings (back.in, back.out, elastic.out)', () => {
    for (const ease of ['back.in', 'back.out', 'elastic.out']) {
      // Viewport3D target
      const stage = new Stage({ grainOpacity: 0 });
      const tl = new Timeline({ fps: 60, duration: 2 });
      tl.registerRoot(stage.root);
      const vp = new Viewport3D({ id: `vp_c3_${ease}`, zoom: 0.15, distance: 1.0, focalLength: 1.0, scalePx: 10, nearClip: 0.25 });
      stage.add(vp);
      moveCamera(tl, vp, { zoom: 2.5, distance: 12, focalLength: 20, scalePx: 120 }, { at: 0, duration: 1, ease });
      moveCamera(tl, vp, { zoom: 0.05, distance: 0.4, focalLength: 0.5, scalePx: 5 }, { at: 1, duration: 1, ease });
      tl.bake();

      for (let f = 0; f <= 120; f++) {
        tl.evaluateFrame(f);
        assert.ok(vp.zoom > 0 && Number.isFinite(vp.zoom), `Viewport3D zoom <= 0 on ${ease} f=${f}: ${vp.zoom}`);
        assert.ok(vp.distance > vp.camera3d.nearClip, `Viewport3D distance <= nearClip on ${ease} f=${f}: ${vp.distance}`);
        assert.ok(vp.focalLength > 0 && Number.isFinite(vp.focalLength));
        assert.ok(vp.scalePx > 0 && Number.isFinite(vp.scalePx));
      }
      // Exact endpoints
      tl.evaluateFrame(60);
      assert.equal(vp.zoom, 2.5);
      assert.equal(vp.distance, 12);
      tl.evaluateFrame(120);
      assert.equal(vp.zoom, 0.05);
      assert.equal(vp.distance, 0.4);

      // Bare Camera3D target (must never drive zoom negative!)
      const cam = new Camera3D({ zoom: 0.15, distance: 1.0, nearClip: 0.25 });
      const tlCam = new Timeline({ fps: 60, duration: 1 });
      moveCamera(tlCam, cam, { zoom: 3.0, distance: 10 }, { at: 0, duration: 1, ease });
      tlCam.bake();
      for (let f = 0; f <= 60; f++) {
        tlCam.evaluateFrame(f);
        assert.ok(cam.zoom > 0, `Camera3D zoom <= 0 on ${ease} f=${f}: ${cam.zoom}`);
        assert.ok(cam.distance > cam.nearClip, `Camera3D distance <= nearClip on ${ease} f=${f}: ${cam.distance}`);
      }
    }
    // Tiny valid positive startVal (< 1e-4) must interpolate smoothly without jumping to 1e-4
    const vpTiny = new Viewport3D({ zoom: 1e-5, distance: 0.2502, nearClip: 0.25 });
    const tlTiny = new Timeline({ fps: 60, duration: 1 });
    moveCamera(tlTiny, vpTiny, { zoom: 1.0, distance: 2.0 }, { at: 0, duration: 1, ease: 'linear' });
    tlTiny.bake();
    tlTiny.evaluateTime(1e-5);
    assert.ok(Math.abs(vpTiny.zoom - (1e-5 + (1 - 1e-5) * 1e-5)) < 1e-7, `C3 tiny startVal zoom jumped: ${vpTiny.zoom}`);
    assert.ok(vpTiny.distance > 0.2502 && vpTiny.distance < 0.2504, `C3 tiny startVal distance jumped: ${vpTiny.distance}`);

    // Strict target validation preserved
    const tlErr = new Timeline({ fps: 60, duration: 1 });
    const vpErr = new Viewport3D({ nearClip: 0.5, distance: 5 });
    assert.throws(() => moveCamera(tlErr, vpErr, { zoom: 0 }), RangeError);
    assert.throws(() => moveCamera(tlErr, vpErr, { distance: 0.5 }), RangeError);
  });

  it('[H1] extractAxisAngleSO3 via decomposePolar3x3/interpolateMatrix3x3 achieves < 1e-10 near 0 and pi on non-axis rotations', () => {
    const buildRodrigues = (axis, theta) => {
      const [ux, uy, uz] = vec3Normalize(axis);
      const c = Math.cos(theta);
      const s = Math.sin(theta);
      const t = 1 - c;
      return [
        [c + ux * ux * t, ux * uy * t - uz * s, ux * uz * t + uy * s],
        [uy * ux * t + uz * s, c + uy * uy * t, uy * uz * t - ux * s],
        [uz * ux * t - uy * s, uz * uy * t + ux * s, c + uz * uz * t],
      ];
    };
    const axes = [
      [1, 2, 3],
      [-2, 1, -1.5],
      [0.3, -0.7, 0.6],
      [1, -1, 0],
    ];
    const angles = [
      1e-9,
      5e-9,
      1e-7,
      Math.PI - 5e-4,
      Math.PI - 5e-5,
      Math.PI - 1e-7,
      Math.PI,
      -(Math.PI - 2e-4),
    ];
    for (const axis of axes) {
      for (const ang of angles) {
        const R = buildRodrigues(axis, ang);
        const end = interpolateMatrix3x3(I3, R, 1, 'polar');
        const err = mat3DiffNorm(end, R);
        assert.ok(err < 1e-10, `SO(3) reconstruction error ${err} >= 1e-10 for axis=${axis} ang=${ang}`);
        // Also check p = 0.5 stays orthogonal with det ~ 1
        const mid = interpolateMatrix3x3(I3, R, 0.5, 'polar');
        assert.ok(Math.abs(mat3Determinant(mid) - 1) < 1e-10, `Midpoint det drifted for axis=${axis} ang=${ang}`);
      }
    }
  });

  it('[H2][H8][H9] Polyhedron3D orthographic backface culling, Newell concave/collinear normals, and translucent/wireframe culling gate', () => {
    // H2: Orthographic backface culling uses camDir (not camPos - fcx)
    const camOrtho = new Camera3D({
      projection: 'orthographic',
      phi: Math.PI / 2,
      theta: 0,
      distance: 1.5, // Close camera so perspective camPos - fcx would wrongly cull offset front face!
      nearClip: 0.1,
    });
    const vpOrtho = new Viewport3D({ camera3d: camOrtho });
    // Single front-facing quad at x = 0, offset laterally to y = 5 with normal +x = camDir = [1, 0, 0]
    const quadVerts = [
      [0, 4, -1],
      [0, 6, -1],
      [0, 6, 1],
      [0, 4, 1],
    ];
    const quadFront = new Polyhedron3D({
      vertices: quadVerts,
      faces: [[0, 1, 2, 3]],
      radius: 1,
      fill: PALETTE.accentSlate,
      fillOpacity: 1.0,
      backfaceCull: true,
    });
    vpOrtho.add3D(quadFront);
    const orthoFaces = vpOrtho.collectSortedDrawItems(0).filter((it) => it.kind === 'face');
    assert.equal(orthoFaces.length, 1, 'Orthographic backface cull must NOT cull a front-facing laterally offset face');

    // H8: Newell normal on concave polygon (chevron whose first 3 vertices form a reflex corner) & collinear prefix
    const vpConcave = new Viewport3D({ phi: Math.PI / 2, theta: 0, distance: 10, projection: 'orthographic' });
    // CCW outer boundary in YZ plane (normal +x), starting at the reflex notch (0, 0, 0) -> (0, 2, -2) -> (0, 1, 0) -> ...
    // Vertex 0->1->2 has cross product in -x, while full polygon has net area in +x!
    const chevronVerts = [
      [0, 0.5, 0],   // 0: reflex notch
      [0, 2, -2],    // 1
      [0, 2, 2],     // 2
      [0, -2, 2],    // 3
      [0, -2, -2],   // 4
    ];
    // Wait: check winding of [0, 1, 2, 3, 4] in YZ (y right, z up): (0.5,0)->(2,-2)->(2,2)->(-2,2)->(-2,-2)
    // First 3 verts (0,1,2): (1.5,-2) x (1.5,2) = +6 (+x). Instead start at (4,0,1) where (4->0->1) turns CW (-x)!
    const concaveFace = [4, 0, 1, 2, 3];
    const polyConcave = new Polyhedron3D({
      vertices: chevronVerts,
      faces: [concaveFace],
      radius: 1,
      fillOpacity: 1.0,
      backfaceCull: true,
    });
    vpConcave.add3D(polyConcave);
    assert.equal(
      vpConcave.collectSortedDrawItems(0).filter((it) => it.kind === 'face').length,
      1,
      'Newell normal must orient concave face by net area (+x), not reflex first-3-vertex cross (-x)',
    );

    // Collinear prefix [a, mid, b, c] where first 3 vertices are collinear
    const collinVerts = [
      [0, -1, -1],
      [0, 0, -1], // collinear midpoint!
      [0, 1, -1],
      [0, 1, 1],
      [0, -1, 1],
    ];
    const polyCollin = new Polyhedron3D({
      vertices: collinVerts,
      faces: [[0, 1, 2, 3, 4]],
      radius: 1,
      fillOpacity: 1.0,
      backfaceCull: true,
    });
    vpConcave.clear3D().add3D(polyCollin);
    assert.equal(
      vpConcave.collectSortedDrawItems(0).filter((it) => it.kind === 'face').length,
      1,
      'Newell normal must recover true normal even when first 3 vertices are collinear',
    );

    // Truly zero-area degenerate face skipped under backfaceCull and zero explode offset when not culled
    const degenPoly = new Polyhedron3D({
      vertices: [[0, 0, 0], [0, 1, 0], [0, 2, 0]],
      faces: [[0, 1, 2]],
      radius: 1,
      fillOpacity: 1.0,
      backfaceCull: true,
    });
    vpConcave.clear3D().add3D(degenPoly);
    assert.equal(vpConcave.collectSortedDrawItems(0).filter((it) => it.kind === 'face').length, 0);

    // H9: Wireframe (fill: null), translucent RGBA fill, and opacity < 1 disable backface culling
    const vpCull = new Viewport3D();
    for (const [label, opts] of [
      ['wireframe fill:null', { preset: 'cube', fill: null, fillOpacity: 1, backfaceCull: true }],
      ['rgba translucent fill', { preset: 'cube', fill: 'rgba(96, 165, 250, 0.45)', fillOpacity: 1, backfaceCull: true }],
      ['fading opacity < 1', { preset: 'cube', fill: PALETTE.accentSlate, fillOpacity: 1, opacity: 0.6, backfaceCull: true }],
    ]) {
      const p = new Polyhedron3D(opts);
      vpCull.clear3D().add3D(p);
      const count = vpCull.collectSortedDrawItems(0).filter((it) => it.kind === 'face').length;
      assert.equal(count, 6, `H9 failed (${label}): expected all 6 faces, got ${count}`);
    }
  });

  it('[H3] ParametricCurve3D bakes depthFade into RGB (constant across progress) and semi-transparent subdivided strokes use butt caps', () => {
    const vp = new Viewport3D({ phi: 1.1, theta: -0.6 });
    const helix = new ParametricCurve3D({
      preset: 'helix',
      samples: 120,
      stroke: PALETTE.accentAmber,
      depthFade: true,
      progress: 0.3,
    });
    vp.add3D(helix);
    const items30 = vp.collectSortedDrawItems(0);
    helix.progress = 1.0;
    const items100 = vp.collectSortedDrawItems(0);

    // Every segment keeps opacity === 1.0 (fade baked into RGB stroke, zero alpha-cap overlap!)
    for (const seg of items100) {
      assert.equal(seg.opacity, 1);
      assert.match(seg.stroke, /^rgb\(\d+, \d+, \d+\)$/);
    }
    // Depth range computed across FULL curve -> first segment has identical stroke at progress=0.3 and progress=1.0!
    const findSeg = (arr, x1, y1) => arr.find((s) => Math.abs(s.x1 - x1) < 1e-9 && Math.abs(s.y1 - y1) < 1e-9);
    const sampleSeg = items30[5];
    const matchSeg = findSeg(items100, sampleSeg.x1, sampleSeg.y1);
    assert.ok(matchSeg);
    assert.equal(sampleSeg.stroke, matchSeg.stroke, 'Already-drawn segment stroke must not flicker as progress grows');

    // Semi-transparent ParametricCurve3D and Vector3D use lineCap: 'butt' on subdivided segments
    const semiCurve = new ParametricCurve3D({ preset: 'helix', samples: 40, opacity: 0.5, depthFade: false });
    vp.clear3D().add3D(semiCurve);
    for (const seg of vp.collectSortedDrawItems(0)) {
      assert.equal(seg.lineCap, 'butt');
    }

    const semiVec = new Vector3D({ start: [0, 0, 0], end: [2, 0, 0], shaftSubdivisions: 10, opacity: 0.5 });
    vp.clear3D().add3D(semiVec);
    const vecSegs = vp.collectSortedDrawItems(0).filter((it) => it.kind === 'segment');
    assert.equal(vecSegs.length, 10);
    for (const seg of vecSegs) {
      assert.equal(seg.lineCap, 'butt');
    }
  });

  it('[H4][M9] pinNodeTo3D respects user visible:false, never vanishes after starting behind camera, preserves initial scale, and auto-disposes re-pins', () => {
    const stage = new Stage({ grainOpacity: 0 });
    const tl = new Timeline({ fps: 60, duration: 3 });
    tl.registerRoot(stage.root);

    const vp = new Viewport3D({ id: 'vp_h4', phi: Math.PI / 2, theta: 0, distance: 5, nearClip: 0.25 });
    const hiddenByUser = new TextNode({ id: 'user_hidden', text: 'Hidden', visible: false });
    const startsBehind = new TextNode({ id: 'starts_behind', text: 'Behind->Front', visible: true });
    const frontBehindFront = new TextNode({ id: 'fbf', text: 'FBF', visible: true });
    const scaledNode = new TextNode({ id: 'scaled_pin', text: 'Scaled', scaleX: 1.6, scaleY: 0.8 });
    stage.add(vp, hiddenByUser, startsBehind, frontBehindFront, scaledNode);

    // (a) User visible: false stays false even when projected point is in front of camera
    vp.pinNodeTo3D(hiddenByUser, [0, 0, 0]);
    // (b) Point starts behind camera (x=6 > distance=5) at t=0, moves in front (x=0) at t=1
    vp.pinNodeTo3D(startsBehind, (t) => [t < 0.5 ? 6 : 0, 0, 0]);
    assert.equal(startsBehind.visible, true, 'Synchronous pre-bake pinNodeTo3D must not mutate node.visible');
    // (c) Front (t<1) -> Behind (1<=t<2) -> Front (t>=2)
    vp.pinNodeTo3D(frontBehindFront, (t) => [(t >= 1 && t < 2) ? 6 : 0, 0, 0]);
    // M9: scaleWithDepth preserves initial scaleX/scaleY, and re-pinning auto-disposes prior updater
    vp.pinNodeTo3D(scaledNode, [1, 0, 0], { scaleWithDepth: true });
    assert.equal(scaledNode._updaters.length, 1);
    const hNew = vp.pinNodeTo3D(scaledNode, [0, 0, 0], { scaleWithDepth: true });
    assert.equal(scaledNode._updaters.length, 1, 'Re-pinning same node must auto-dispose prior pin updater');

    tl.bake();

    // Check (a)
    tl.evaluateFrame(60);
    assert.equal(hiddenByUser.visible, false, 'pinNodeTo3D must never override user visible:false');

    // Check (b): frame 0 behind -> hidden; frames 60, 61, 62 in front -> visible!
    tl.evaluateFrame(0);
    assert.equal(startsBehind.visible, false);
    for (const f of [60, 61, 62, 120]) {
      tl.evaluateFrame(f);
      assert.equal(startsBehind.visible, true, `Point moving from behind->front vanished on frame ${f}`);
    }

    // Check (c): front -> behind -> front across chaos seeks
    tl.evaluateFrame(30);
    assert.equal(frontBehindFront.visible, true);
    tl.evaluateFrame(90);
    assert.equal(frontBehindFront.visible, false);
    tl.evaluateFrame(150);
    assert.equal(frontBehindFront.visible, true);
    tl.evaluateFrame(90);
    assert.equal(frontBehindFront.visible, false);
    tl.evaluateFrame(30);
    assert.equal(frontBehindFront.visible, true);

    // Check M9: re-pinning restores original base scale on dispose() so at target [0,0,0] (relScale === 1)
    // scaleX/scaleY remain exact original (1.6, 0.8) with zero compounding!
    tl.evaluateFrame(60);
    assert.ok(Math.abs(scaledNode.scaleX - 1.6) < 1e-6, `M9 re-pin compounded scaleX: ${scaledNode.scaleX}`);
    assert.ok(Math.abs(scaledNode.scaleY - 0.8) < 1e-6, `M9 re-pin compounded scaleY: ${scaledNode.scaleY}`);
    hNew.dispose();

    // Check H4 unmanaged-by-timeline node (e.g. HUD node when only stage.root is registered):
    // must hide when behind camera AND restore visible=true when moving back in front (and on dispose)!
    const unmanagedHud = new TextNode({ id: 'unmanaged_hud_pin', text: 'U', visible: true });
    stage.addHud(unmanagedHud);
    const hUnmanaged = vp.pinNodeTo3D(unmanagedHud, (t) => [t < 0.5 ? 6 : 0, 0, 0]);
    for (const u of unmanagedHud._updaters) u.fn(unmanagedHud, 0, 0, tl);
    assert.equal(unmanagedHud.visible, false, 'Unmanaged node behind camera must hide');
    for (const u of unmanagedHud._updaters) u.fn(unmanagedHud, 1, 60, tl);
    assert.equal(unmanagedHud.visible, true, 'Unmanaged node moving back in front must restore visible=true');
    for (const u of unmanagedHud._updaters) u.fn(unmanagedHud, 0, 0, tl);
    assert.equal(unmanagedHud.visible, false);
    hUnmanaged.dispose();
    assert.equal(unmanagedHud.visible, true, 'Disposing pin while hiddenByPin must restore node.visible=true');

    // Check H4 with timeline.set(node, { visible: false }, { at: 0.5 }) respected after behind->front transition
    const tlSetStage = new Stage({ grainOpacity: 0 });
    const vpSet = new Viewport3D({ id: 'vp_h4_set', phi: Math.PI / 2, theta: 0, distance: 5, nearClip: 0.25 });
    const tlSetNode = new TextNode({ id: 'h4_tl_set', text: 'S', visible: true });
    tlSetStage.add(vpSet, tlSetNode);
    vpSet.pinNodeTo3D(tlSetNode, (t) => [t < 0.25 ? 6 : 0, 0, 0]);
    const tlSet = new Timeline({ fps: 60, duration: 2 });
    tlSet.registerRoot(tlSetStage.root);
    tlSet.set(tlSetNode, { visible: false }, { at: 0.5 });
    tlSet.bake();
    tlSet.evaluateFrame(0);
    assert.equal(tlSetNode.visible, false);
    tlSet.evaluateFrame(24);
    assert.equal(tlSetNode.visible, true);
    tlSet.evaluateFrame(60);
    assert.equal(tlSetNode.visible, false, 'User timeline.set visible=false must not be clobbered by pinNodeTo3D');
  });

  it('[H5] Scale-relative singularity & overflow prevention on 1e-5*I, 1e150*I, and singular composed matrices', () => {
    for (const s of [1e-5, 1e150]) {
      const M = [[s, 0, 0], [0, s, 0], [0, 0, s]];
      const inv = mat3Inverse(M);
      assert.ok(Math.abs(inv[0][0] - 1 / s) <= Math.abs(1 / s) * 1e-12);

      const dec = decomposePolar3x3(M);
      assert.equal(dec.singular, false, `decomposePolar3x3 wrongly flagged ${s}*I singular`);
      assert.ok(mat3DiffNorm(dec.R, I3) < 1e-12);
      assert.ok(Math.abs(dec.S[0][0] - s) <= Math.abs(s) * 1e-12);

      const B = [[0, -s, 0], [s, 0, 0], [0, 0, s]];
      const mid = interpolateMatrix3x3(M, B, 0.5, 'polar');
      assert.ok(mid.every((row) => row.every(Number.isFinite)));

      const lt = new LinearTransform3D({ matrix: M });
      assert.ok(lt.getActiveMatrix(1)[0][0] === s);
    }

    // Composed product becoming singular throws when !allowSingular
    const ill = [[1, 0, 0], [0, 1e-6, 0], [0, 0, 1]];
    assert.throws(() => new LinearTransform3D({ matrices: [ill, ill] }), RangeError);
    assert.doesNotThrow(() => new LinearTransform3D({ matrices: [ill, ill], allowSingular: true }));
  });

  it('[H6][M7] LinearTransform3D snapshotState/restoreSnapshot preserves all 10 fields and getActiveMatrix clamps progress consistently', () => {
    const M = [[0, -1, 0], [1, 0, 0], [0, 0, 1.5]];
    const lt = new LinearTransform3D({
      matrix: M,
      allowSingular: true,
      cubePositiveFill: 'rgba(10, 20, 30, 0.4)',
      cubePositiveStroke: '#EAB308',
      cubeNegativeFill: 'rgba(40, 50, 60, 0.4)',
      cubeNegativeStroke: '#60A5FA',
      referenceCubeColor: '#333333',
      latticeRange: [-2, 2],
      latticeSubdivisions: 6,
      latticeColor: 'rgba(200, 200, 200, 0.3)',
      vectors: [{ vector: [1, 2, 3], color: '#FFFFFF', label: 'u', strokeWidth: 3 }],
    });
    const snap = lt.snapshotState();
    lt.allowSingular = false;
    lt.cubePositiveFill = '#000';
    lt.cubePositiveStroke = '#000';
    lt.cubeNegativeFill = '#000';
    lt.cubeNegativeStroke = '#000';
    lt.referenceCubeColor = '#000';
    lt.latticeRange[0] = -9;
    lt.latticeSubdivisions = 2;
    lt.latticeColor = '#000';
    lt.vectors[0].vector[0] = 99;
    lt.vectors.push({ vector: [0, 0, 1], color: '#111', label: null, strokeWidth: 1 });

    lt.restoreSnapshot(snap);
    assert.equal(lt.allowSingular, true);
    assert.equal(lt.cubePositiveFill, 'rgba(10, 20, 30, 0.4)');
    assert.equal(lt.cubePositiveStroke, '#EAB308');
    assert.equal(lt.cubeNegativeFill, 'rgba(40, 50, 60, 0.4)');
    assert.equal(lt.cubeNegativeStroke, '#60A5FA');
    assert.equal(lt.referenceCubeColor, '#333333');
    assert.deepEqual(lt.latticeRange, [-2, 2]);
    assert.equal(lt.latticeSubdivisions, 6);
    assert.equal(lt.latticeColor, 'rgba(200, 200, 200, 0.3)');
    assert.equal(lt.vectors.length, 1);
    assert.deepEqual(lt.vectors[0].vector, [1, 2, 3]);

    // M7: single matrix and 1-element matrices:[M] clamp progress consistently on overshoot
    const ltSingle = new LinearTransform3D({ matrix: M, interpolation: 'polar' });
    const ltSeq1 = new LinearTransform3D({ matrices: [M], interpolation: 'polar' });
    for (const p of [-0.5, 0, 0.35, 1, 1.4]) {
      assert.ok(mat3DiffNorm(ltSingle.getActiveMatrix(p), ltSeq1.getActiveMatrix(p)) < 1e-12);
    }
    assert.ok(mat3DiffNorm(ltSingle.getActiveMatrix(1.4), M) < 1e-12);
    assert.ok(mat3DiffNorm(ltSingle.getActiveMatrix(-0.3), I3) < 1e-12);
  });

  it('[H10] pinNodeTo3D aligns HUD node (stage.hud) accurately under panned/zoomed/rotated stage.camera', () => {
    const stage = new Stage({ width: 1920, height: 1080, grainOpacity: 0 });
    stage.camera.x = 220;
    stage.camera.y = -140;
    stage.camera.zoom = 1.85;
    stage.camera.rotation = 0.12;

    const tl = new Timeline({ fps: 60, duration: 2 });
    tl.registerRoot(stage.root);
    tl.registerRoot(stage.hud);

    const vp = new Viewport3D({ id: 'vp_h10', x: 80, y: 40, phi: 1.1, theta: -0.5 });
    const hudLabel = new TextNode({ id: 'hud_pinned', text: 'HUD Pin' });
    stage.add(vp);
    stage.addHud(hudLabel);

    vp.pinNodeTo3D(hudLabel, [1.2, -0.7, 0.9], { offset: [15, -25] });
    tl.bake();
    tl.evaluateFrame(30);

    const tEval = 30 / 60;
    const wp = vp.projectToWorld([1.2, -0.7, 0.9], tEval);
    const vpScreen = stage.camera.worldToScreen(wp.x, wp.y, stage.width, stage.height, tEval, 1);
    const hudScreen = stage.camera.worldToScreen(hudLabel.x, hudLabel.y, stage.width, stage.height, tEval, 0);

    assert.ok(Math.abs(hudScreen.x - (vpScreen.x + 15)) < 1e-6, `HUD pin X drift: ${hudScreen.x} vs ${vpScreen.x + 15}`);
    assert.ok(Math.abs(hudScreen.y - (vpScreen.y - 25)) < 1e-6, `HUD pin Y drift: ${hudScreen.y} vs ${vpScreen.y - 25}`);

    // Also verify pinNodeTo3D called BEFORE stage.add/stage.addHud and world-node pinned to HUD Viewport3D under rotated/zoomed camera
    const stagePre = new Stage({ width: 1920, height: 1080, grainOpacity: 0 });
    stagePre.camera.x = -140;
    stagePre.camera.y = 95;
    stagePre.camera.zoom = 1.55;
    stagePre.camera.rotation = 0.22;
    const vpPre = new Viewport3D({ id: 'vp_h10_pre', x: -30, y: 20 });
    const hudPre = new TextNode({ id: 'hud_h10_pre', text: 'Pre' });
    vpPre.pinNodeTo3D(hudPre, [0.8, -0.5, 0.4], { offset: [10, -14] });
    stagePre.add(vpPre);
    stagePre.addHud(hudPre);
    const vpHudOwner = new Viewport3D({ id: 'vp_h10_hud_owner', x: 50, y: -30 });
    const worldChild = new TextNode({ id: 'world_h10_child', text: 'W' });
    stagePre.addHud(vpHudOwner);
    stagePre.add(worldChild);
    vpHudOwner.pinNodeTo3D(worldChild, [0.5, 0.5, 0.5], { offset: [12, -8] });
    const tlPre = new Timeline({ fps: 60, duration: 1 });
    tlPre.registerRoot(stagePre.root);
    tlPre.registerRoot(stagePre.hud);
    tlPre.bake();
    tlPre.evaluateFrame(0);
    const wpPre = vpPre.projectToWorld([0.8, -0.5, 0.4], 0);
    const spPre = stagePre.camera.worldToScreen(wpPre.x, wpPre.y, 1920, 1080, 0, 1);
    const hudPreScreen = stagePre.camera.worldToScreen(hudPre.x, hudPre.y, 1920, 1080, 0, 0);
    assert.ok(Math.abs(hudPreScreen.x - (spPre.x + 10)) < 1e-6);
    assert.ok(Math.abs(hudPreScreen.y - (spPre.y - 14)) < 1e-6);
    const wpHudOwn = vpHudOwner.projectToWorld([0.5, 0.5, 0.5], 0);
    const spHudOwn = stagePre.camera.worldToScreen(wpHudOwn.x, wpHudOwn.y, 1920, 1080, 0, 0);
    const worldChildScreen = stagePre.camera.worldToScreen(worldChild.x, worldChild.y, 1920, 1080, 0, 1);
    assert.ok(Math.abs(worldChildScreen.x - (spHudOwn.x + 12)) < 1e-6);
    assert.ok(Math.abs(worldChildScreen.y - (spHudOwn.y - 8)) < 1e-6);
  });

  it('[M1][M2][M3][M4][M5][M6][M8][M10][M11] All MEDIUM fixes behave accurately', () => {
    // M1: Constant-z monochrome surface uses zh=0.5 and monoLow=#a1a1aa (high luminance)
    const vp = new Viewport3D();
    const flatSurf = new ParametricSurface3D({
      zFn: () => 0,
      uRange: [-1, 1],
      vRange: [-1, 1],
      uSegments: 4,
      vSegments: 4,
      colorMode: 'monochrome',
      shading: 'shaded',
      fillOpacity: 1.0,
    });
    vp.add3D(flatSurf);
    const flatItems = vp.collectSortedDrawItems(0);
    assert.equal(flatItems.length, 16);
    const sampleRgb = parseCssColor3D(flatItems[0].fill);
    assert.ok(sampleRgb.r >= 140, `M1 monochrome flat surface too dark: ${flatItems[0].fill}`);

    // M2: ThreeDAxes.plotCurve3D accepts { x, y, z } objects and guards invalid returns
    const axes = new ThreeDAxes({ xRange: [-2, 2, 1], yRange: [-2, 2, 1], zRange: [-2, 2, 1] });
    const objCurve = axes.plotCurve3D((t) => (t > 0.8 ? null : { x: t, y: -t, z: 0.5 }), { tRange: [0, 1], samples: 10 });
    const sampled = objCurve.getSampledPoints();
    assert.deepEqual(sampled[0], [0, 0, 0.5]);
    assert.equal(sampled[10], null);

    // M3: Partial custom Polyhedron3D throws TypeError
    assert.throws(() => new Polyhedron3D({ vertices: [[0, 0, 0], [1, 0, 0], [0, 1, 0]] }), TypeError);
    assert.throws(() => new Polyhedron3D({ faces: [[0, 1, 2]] }), TypeError);

    // M4: Camera3D.setAmbientRotation validates endTime >= startTime atomically before mutating
    const camM4 = new Camera3D({ ambientRotationRate: 0.2, ambientStartTime: 1, ambientEndTime: 5 });
    assert.throws(() => camM4.setAmbientRotation({ rate: 0.9, startTime: 8 }), RangeError);
    assert.equal(camM4.ambientRotationRate, 0.2, 'Failed setAmbientRotation must not partially mutate rate');
    assert.equal(camM4.ambientStartTime, 1, 'Failed setAmbientRotation must not partially mutate startTime');

    // M5: VisualAuditor no false-positive accent-budget for ParametricSurface3D in wireframe mode
    const stM5 = new Stage({ grainOpacity: 0 });
    const tlM5 = new Timeline({ fps: 60, duration: 2 });
    tlM5.registerRoot(stM5.root);
    const vpM5 = new Viewport3D({ id: 'vp_m5', width: 700, height: 500 });
    vpM5.add3D(
      new ParametricSurface3D({
        preset: 'saddle',
        shading: 'wireframe',
        colorMode: 'height',
        wireframeColor: PALETTE.accentCoral, // unused in wireframe mode!
        uSegments: 6,
        vSegments: 6,
      }),
      new Vector3D({ end: [1, 0, 0], color: PALETTE.accentAmber }),
      new Vector3D({ end: [0, 1, 0], color: PALETTE.accentSlate }),
    );
    stM5.add(vpM5);
    tlM5.bake();
    assert.equal(auditSceneGeometry(stM5, tlM5, [0]).violations.filter((v) => v.rule === 'accent-budget').length, 0);

    // M6: auditVisualMomentum tracks radius, size, normalLength, center, start, point on objects3d
    // Use Node updater (no timeline.action) so detection MUST come purely from objects3dState!
    for (const [label, buildObj, applyAt] of [
      ['Polyhedron3D.radius', () => new Polyhedron3D({ preset: 'cube', radius: 1.0 }), (o, t) => { o.radius = 1.0 + 0.08 * t; }],
      ['TangentPlane3D.size', () => new TangentPlane3D({ zFn: (x, y) => x * y, size: 1.0 }), (o, t) => { o.size = 1.0 + 0.1 * t; }],
      ['Plane3D.normalLength', () => new Plane3D({ showNormal: true, normalLength: 1.0 }), (o, t) => { o.normalLength = 1.0 + 0.12 * t; }],
      ['Polyhedron3D.center', () => new Polyhedron3D({ preset: 'cube', center: [0, 0, 0] }), (o, t) => { o.center = [0.1 * t, 0, 0]; }],
      ['Vector3D.start', () => new Vector3D({ start: [0, 0, 0], end: [1, 1, 1] }), (o, t) => { o.start = [0.05 * t, 0, 0]; }],
      ['Plane3D.point', () => new Plane3D({ point: [0, 0, 0] }), (o, t) => { o.point = [0, 0, 0.1 * t]; }],
    ]) {
      const stM6 = new Stage({ grainOpacity: 0 });
      const tlM6 = new Timeline({ fps: 60, duration: 10 });
      tlM6.registerRoot(stM6.root);
      const vpM6 = new Viewport3D({ id: `vp_m6_${label}`, width: 700, height: 500 });
      const o = buildObj();
      vpM6.add3D(o);
      vpM6.addUpdater((_n, t) => applyAt(o, t));
      stM6.add(vpM6);
      tlM6.bake();
      const mom = auditVisualMomentum(stM6, tlM6, { warnHoldSec: 4, errorHoldSec: 8 });
      assert.equal(mom.violations.length, 0, `M6 momentum failed for ${label}: ${JSON.stringify(mom.violations)}`);
    }

    // M8: Huge axis span throws RangeError loudly
    assert.throws(() => new ThreeDAxes({ xRange: [-1e308, 1e308, 1e307] }), RangeError);

    // M10: ParametricSurface3D wireframe mode still renders strokes even when wireframeWidth: 0
    const wireZero = new ParametricSurface3D({ preset: 'saddle', shading: 'wireframe', wireframeWidth: 0, uSegments: 4, vSegments: 4 });
    vp.clear3D().add3D(wireZero);
    const wireItems = vp.collectSortedDrawItems(0);
    assert.equal(wireItems.length, 16);
    assert.ok(wireItems[0].stroke && wireItems[0].strokeWidth >= 1);

    // M11: VisualAuditor no false-positive accent-budget for dodecahedron with pentagonFill (all faces are pentagons!)
    const stM11 = new Stage({ grainOpacity: 0 });
    const tlM11 = new Timeline({ fps: 60, duration: 2 });
    tlM11.registerRoot(stM11.root);
    const vpM11 = new Viewport3D({ id: 'vp_m11', width: 700, height: 500 });
    vpM11.add3D(
      new Polyhedron3D({
        preset: 'dodecahedron',
        fill: PALETTE.accentSlate, // unused because ALL 12 faces are pentagons!
        pentagonFill: PALETTE.accentAmber,
      }),
      new Vector3D({ end: [1, 0, 0], color: PALETTE.accentCoral }),
    );
    stM11.add(vpM11);
    tlM11.bake();
    assert.equal(auditSceneGeometry(stM11, tlM11, [0]).violations.filter((v) => v.rule === 'accent-budget').length, 0);
  });

  it('[L1][L2][L3][L4][L5] All LOW fixes (hex/shadeColor3D, Viewport3D border/try-finally, topology/RK4/points snapshot, Plane3D basis, Camera3D nearClip)', () => {
    // L1: Invalid hex rejected cleanly; shadeColor3D handles null and missing alpha
    assert.deepEqual(parseCssColor3D('#12zzzz'), { r: 161, g: 161, b: 170, a: 1 });
    assert.deepEqual(parseCssColor3D('#1g2'), { r: 161, g: 161, b: 170, a: 1 });
    assert.match(shadeColor3D(null, [0, 0, 1], [0, 0, 1], [0, 0, 1]), /^rgb\(\d+, \d+, \d+\)$/);
    assert.match(shadeColor3D({ r: 200, g: 120, b: 60 }, [0, 0, 1], [0, 0, 1], [0, 0, 1]), /^rgb\(\d+, \d+, \d+\)$/);

    // L2: Viewport3D.draw resets setLineDash([]), restores on throw, and strokes border AFTER inner clip restore with miter join
    const vpL2 = new Viewport3D({ width: 400, height: 300, clipViewport: true, borderColor: '#FFFFFF', borderWidth: 4 });
    vpL2.add3D(new Polyhedron3D({ preset: 'cube' }));
    const { ctx, ops } = createRecordingCtx();
    vpL2.draw(ctx, 0);
    const clipIdx = ops.findIndex((o) => o[0] === 'clip');
    const firstRestoreAfterClip = ops.findIndex((o, idx) => idx > clipIdx && o[0] === 'restore');
    const borderStrokeIdx = ops.findIndex((o) => o[0] === 'strokeRect');
    assert.ok(clipIdx >= 0 && firstRestoreAfterClip > clipIdx && borderStrokeIdx > firstRestoreAfterClip,
      'Viewport3D border must be stroked AFTER restoring inner clipViewport clip');
    assert.ok(ops.some((o) => o[0] === 'setLineDash' && Array.isArray(o[1]) && o[1].length === 0),
      'Viewport3D.draw must reset setLineDash([])');
    assert.equal(ctx.lineJoin, 'miter', 'Viewport3D border stroke must use miter lineJoin');
    assert.equal(ops.filter((o) => o[0] === 'save').length, ops.filter((o) => o[0] === 'restore').length);

    // Exception inside collectDrawItems still balances ctx.save/restore
    const vpThrow = new Viewport3D({ width: 400, height: 300 });
    vpThrow.add3D({ collectDrawItems() { throw new Error('boom'); } });
    const recThrow = createRecordingCtx();
    assert.throws(() => vpThrow.draw(recThrow.ctx, 0), /boom/);
    assert.equal(
      recThrow.ops.filter((o) => o[0] === 'save').length,
      recThrow.ops.filter((o) => o[0] === 'restore').length,
      'Viewport3D.draw must balance save/restore even on throw',
    );

    // L3: Non-consecutive duplicate vertex in face rejected; RK4 initial y > maxRadius returns []; curve points snapshot deep-cloned
    assert.throws(
      () => computePolyhedronTopology([[0, 0, 0], [1, 0, 0], [0, 1, 0]], [[0, 1, 0, 2]]),
      RangeError,
    );
    const outOfBoundsOde = integrateOde3DRK4(() => [0, 0, 0], [200, 0, 0], { steps: 10, maxRadius: 50 });
    assert.deepEqual(outOfBoundsOde, []);

    const ptCurve = new ParametricCurve3D({ points: [[0, 0, 0], [1, 0, 0], [2, 1, 0]] });
    const ptSnap = ptCurve.snapshotState();
    ptCurve.points[1][0] = 99;
    ptCurve.points.push([3, 3, 3]);
    ptCurve.restoreSnapshot(ptSnap);
    assert.deepEqual(ptCurve.points, [[0, 0, 0], [1, 0, 0], [2, 1, 0]]);

    // L4: Plane3D rejects partial explicit tangent basis
    assert.throws(() => new Plane3D({ uVec: [1, 0, 0] }), TypeError);
    assert.throws(() => new Plane3D({ vVec: [0, 1, 0] }), TypeError);

    // L5: Camera3D rejects distance <= nearClip
    assert.throws(() => new Camera3D({ distance: 0.25, nearClip: 0.25 }), RangeError);
    assert.throws(() => new Camera3D({ distance: 0.1, nearClip: 0.25 }), RangeError);
  });

  it('[CDP H3, M1, H10] Real Headless Chrome CDP verifies zero +52 joint beading, flat monochrome Pass-2 WCAG >= 3.0:1, and HUD pin alignment', async () => {
    // 1. M1 Pass-2 WCAG contrast >= 3.0:1 on constant-z monochrome ParametricSurface3D via full runVisualAudit
    const sceneFlatMono = {
      id: 'w8m3-m1-flat-mono',
      width: 1920,
      height: 1080,
      fps: 60,
      durationInFrames: 60,
      setup({ stage, timeline }) {
        const vp = new Viewport3D({
          id: 'vp_flat_mono',
          x: 0,
          y: 0,
          width: 720,
          height: 520,
          phi: (60 * Math.PI) / 180,
          theta: (-45 * Math.PI) / 180,
          ambientRotationRate: 0.2,
        });
        vp.add3D(new ParametricSurface3D({
          zFn: () => 0,
          uRange: [-1.5, 1.5],
          vRange: [-1.5, 1.5],
          uSegments: 10,
          vSegments: 10,
          colorMode: 'monochrome',
          shading: 'shaded',
          fillOpacity: 0.9,
          showWireframe: false,
        }));
        stage.add(vp);
        timeline.bake();
      },
    };
    const repM1 = await runVisualAudit(sceneFlatMono, { frames: [0] });
    const errsM1 = (repM1.violations || []).filter((v) => v.severity === 'error');
    assert.equal(errsM1.length, 0, `M1 flat monochrome surface failed Pass-2 WCAG audit: ${JSON.stringify(errsM1)}`);

    // 2. Real Headless Chrome CDP: H3 zero joint beading (ParametricCurve3D depthFade + semi-transparent Vector3D) AND H10 HUD MathExpr DOM alignment
    const studio = await startStudioServer(WAVE1_SCENE, { port: 0, watch: false });
    try {
      await withCdpBrowser(async (cdp) => {
        await cdp.setViewport(1920, 1080);
        await cdp.navigate(studio.url);

        const res = await cdp.send('Runtime.evaluate', {
          awaitPromise: true,
          returnByValue: true,
          expression: `(async () => {
            const mod = await import('/src/index.js');
            const {
              PALETTE, Stage, Timeline, MathExpr, Viewport3D, ParametricCurve3D, Vector3D,
            } = mod;
            if (document.fonts) {
              for (const face of document.fonts) {
                if (face && face.status !== 'loaded') await Promise.resolve(face.load()).catch(() => {});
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

            // H3a: Straight horizontal ParametricCurve3D with depthFade:true (12 segments along y-axis in screen X)
            const stCurve = new Stage({ width: 1920, height: 1080, grainOpacity: 0, radialGlow: 0, vignette: 0 });
            const vpCurve = new Viewport3D({ width: 1200, height: 600, phi: Math.PI / 2, theta: 0, distance: 10, scalePx: 100 });
            // Linear diagonal depth so depthFade is active across all joints!
            const curvePts = [];
            for (let i = 0; i <= 12; i++) {
              const f = i / 12;
              curvePts.push([-2 + 4 * f, -3 + 6 * f, 0]);
            }
            vpCurve.add3D(new ParametricCurve3D({ points: curvePts, stroke: PALETTE.accentAmber, strokeWidth: 8, depthFade: true }));
            stCurve.add(vpCurve);
            stCurve.renderFrame(ctx, 0, { frame: 0 });

            // Sample RGB along the centerline y = 540 across interior joints (x = 760..1160)
            // Measure true beading peak: pixel brighter than BOTH left (-8px) and right (+8px) neighbors!
            const curveImg = ctx.getImageData(0, 540, 1920, 1).data;
            let maxCurveBeading = 0;
            let curveSamples = 0;
            for (let x = 760; x <= 1160; x++) {
              const r = curveImg[x * 4];
              const rL = curveImg[(x - 8) * 4];
              const rR = curveImg[(x + 8) * 4];
              if (r > 20 && rL > 20 && rR > 20) {
                curveSamples++;
                const excess = r - Math.max(rL, rR);
                if (excess > maxCurveBeading) maxCurveBeading = excess;
              }
            }

            // H3b: Straight horizontal semi-transparent Vector3D (opacity: 0.5, shaftSubdivisions: 12)
            const stVec = new Stage({ width: 1920, height: 1080, grainOpacity: 0, radialGlow: 0, vignette: 0 });
            const vpVec = new Viewport3D({ width: 1200, height: 600, phi: Math.PI / 2, theta: 0, distance: 10, scalePx: 100 });
            vpVec.add3D(new Vector3D({ start: [0, -3, 0], end: [0, 3, 0], shaftSubdivisions: 12, color: PALETTE.accentAmber, strokeWidth: 8, opacity: 0.5, headLength: 0 }));
            stVec.add(vpVec);
            stVec.renderFrame(ctx, 0, { frame: 0 });
            const vecImg = ctx.getImageData(0, 540, 1920, 1).data;
            const vecRValues = [];
            for (let x = 760; x <= 1160; x++) {
              const r = vecImg[x * 4];
              if (r > 20) vecRValues.push(r);
            }
            const vecMinR = Math.min(...vecRValues);
            const vecMaxR = Math.max(...vecRValues);
            const vecRange = vecMaxR - vecMinR;

            // H10: HUD MathExpr pinned to world-space Viewport3D under zoomed + panned stage.camera
            const stHud = new Stage({ width: 1920, height: 1080, grainOpacity: 0, mathLayer });
            stHud.camera.x = 180;
            stHud.camera.y = -90;
            stHud.camera.zoom = 1.65;
            const tlHud = new Timeline({ fps: 60, duration: 2 });
            tlHud.registerRoot(stHud.root);
            tlHud.registerRoot(stHud.hud);
            const vpHud = new Viewport3D({ id: 'vp_hud_cdp', x: 60, y: 30, phi: 1.15, theta: -0.55 });
            const mathHud = new MathExpr({ id: 'hud_math_cdp', latex: 'P', fontSize: 32, color: PALETTE.accentAmber });
            stHud.add(vpHud);
            stHud.addHud(mathHud);
            vpHud.pinNodeTo3D(mathHud, [1, 0.5, 0.8], { offset: [20, -18] });
            tlHud.bake();
            tlHud.evaluateFrame(30);
            stHud.renderFrame(ctx, 30 / 60, { frame: 30 });
            await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

            const wp = vpHud.projectToWorld([1, 0.5, 0.8], 30 / 60);
            const expectedScreen = stHud.camera.worldToScreen(wp.x, wp.y, 1920, 1080, 30 / 60, 1);
            const domEl = typeof mathHud.getDomElement === 'function' ? mathHud.getDomElement() : mathHud._domElement;
            const rect = domEl.getBoundingClientRect();
            const domCenterX = rect.left + rect.width * 0.5;
            const domCenterY = rect.top + rect.height * 0.5;

            return {
              maxCurveBeading,
              curveSamples,
              vecRange,
              vecSamples: vecRValues.length,
              hudErrX: Math.abs(domCenterX - (expectedScreen.x + 20)),
              hudErrY: Math.abs(domCenterY - (expectedScreen.y - 18)),
            };
          })()`,
        });

        if (res.exceptionDetails) {
          throw new Error(`CDP H3/H10 check failed: ${JSON.stringify(res.exceptionDetails)}`);
        }
        const v = res.result.value;
        assert.ok(v.curveSamples > 100 && v.maxCurveBeading <= 2, `H3 ParametricCurve3D depthFade joint beading detected: peak=${v.maxCurveBeading}, samples=${v.curveSamples}`);
        assert.ok(v.vecSamples > 100 && v.vecRange <= 4, `H3 semi-transparent Vector3D joint beading detected: R range = ${v.vecRange}`);
        assert.ok(v.hudErrX < 2 && v.hudErrY < 2, `H10 HUD MathExpr DOM center drifted from 3D point: err=(${v.hudErrX}, ${v.hudErrY})`);
      });
    } finally {
      await studio.close();
    }
  });
});

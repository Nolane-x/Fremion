import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  PALETTE,
  Stage,
  Timeline,
  TextNode,
  Viewport3D,
  Camera3D,
  Material3D,
  Mesh3D,
  StickCharacterRig,
  STICK_POSE_BONE_KEYS,
  STICK_PROP_SOCKETS,
  STICK_POSES,
  CHARACTER_EXPRESSIONS,
  VALID_CHARACTER_FPS,
  RIG_ARCHETYPE_NAMES,
  RIG_ARCHETYPES,
  JOINT_CONSTRAINT_RULES_3D,
  DEFAULT_JOINT_CONSTRAINTS_3D,
  HARD_JOINT_LIMITS_3D,
  CHARACTER_RIG_3D_SHADING,
  rig2DToWorld3D,
  world3DToRig2D,
  enforceJointConstraint3D,
  clampPose3D,
  solveTwoBoneIK3D,
  solveFabrikChain3D,
  CharacterRig3D,
  createCharacterRig3D,
  auditSceneGeometry,
  auditVisualMomentum,
  vec3Length,
  vec3Sub,
  vec3Dot,
} from '../src/index.js';
import {
  HARD_JOINT_LIMITS,
  DEFAULT_JOINT_CONSTRAINTS,
  BUILTIN_MOTION_ACTIONS,
} from '../src/studio/w12/sidecars/motion-sidecar.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const RIG_FILE = path.join(REPO_ROOT, 'src', 'primitives', 'character-rig-3d.js');

function dist3(a, b) {
  return vec3Length(vec3Sub(a, b));
}

function assertAllFiniteVec3(v, label) {
  assert.ok(Array.isArray(v) && v.length === 3, `${label} must be length-3 array`);
  for (let i = 0; i < 3; i++) {
    assert.ok(Number.isFinite(v[i]), `${label}[${i}] must be finite, got ${v[i]}`);
  }
}

// ============================================================================
// 1. Browser-Safety & Constitutional Hygiene
// ============================================================================

test('W13-M2 browser-safety: zero node:*, studio, render, Math.random, Date.now, performance.now, Georgia, ctx.filter, WebGL', async () => {
  const code = await fs.readFile(RIG_FILE, 'utf8');
  const stripped = code
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');

  assert.equal(/['"]node:/.test(stripped), false, 'must not import node:*');
  assert.equal(/\.\.\/(?:studio|render)\//.test(stripped), false, 'must not import studio/ or render/');
  assert.equal(/\bMath\.random\s*\(/.test(stripped), false, 'must not use Math.random()');
  assert.equal(/\bDate\.now\s*\(/.test(stripped), false, 'must not use Date.now()');
  assert.equal(/\bperformance\.now\s*\(/.test(stripped), false, 'must not use performance.now()');
  assert.equal(/\bGeorgia\b/i.test(stripped), false, 'must not reference Georgia');
  assert.equal(/\bctx\.filter\b/.test(stripped), false, 'must not use ctx.filter');
  assert.equal(/\b(?:WebGL|THREE\.|three\.js)\b/i.test(stripped), false, 'must not reference WebGL/Three.js');
  assert.equal(/_nextId\b/.test(stripped), false, 'must not use module-global _nextId counter');
  assert.equal(/[A-Z]:[\\/]+Users[\\/]+/i.test(code), false, 'must not contain personal Windows paths');
  assert.equal(/\/(?:Users|home)\/[A-Za-z0-9._-]+\//.test(code), false, 'must not contain personal POSIX paths');
});

// ============================================================================
// 2. Right-Handed 2D <-> 3D Coordinate Bridge
// ============================================================================

test('W13-M2 coordinate bridge: rig2DToWorld3D <-> world3DToRig2D round-trip < 1e-9 across arbitrary transforms', () => {
  // Base axis mapping: (x2, y2, depthY) -> (x2 * s, depthY * s, -y2 * s)
  const p = rig2DToWorld3D({ x: 10, y: -20 }, { depthY: 5, scale: 0.1 });
  assert.deepEqual(p, [1, 0.5, 2]);

  const cases = [
    { pt2: { x: 0, y: 0 }, opts: {} },
    { pt2: [120, -45], opts: { depthY: 18, scale: 0.02, origin3d: [-2.5, 4.1, 1.3], rotation: Math.PI * 0.37 } },
    { pt2: { x: -83.25, y: 91.5 }, opts: { depthY: -33.7, scale: 1.75, origin3d: [3, -7, 2.2], rotation: [0.42, -1.18, 0.77] } },
    { pt2: { x: 15, y: -150 }, opts: { depthY: 0, scale: 1 / 60, origin3d: [0, 0, -1], rotation: [Math.PI * 0.5, 0, -Math.PI * 0.25] } },
    { pt2: { x: -0.5, y: 0.25 }, opts: { depthY: 0.75, scale: 10, origin3d: [-10, 20, -30], rotation: [-0.9, 2.4, -1.3] } },
  ];

  for (const { pt2, opts } of cases) {
    const w3 = rig2DToWorld3D(pt2, opts);
    assertAllFiniteVec3(w3, 'w3');
    const back = world3DToRig2D(w3, opts);
    const ex = Array.isArray(pt2) ? pt2[0] : pt2.x;
    const ey = Array.isArray(pt2) ? pt2[1] : pt2.y;
    const ed = opts.depthY ?? 0;
    assert.ok(Math.abs(back.x - ex) < 1e-9, `x drift ${back.x} vs ${ex}`);
    assert.ok(Math.abs(back.y - ey) < 1e-9, `y drift ${back.y} vs ${ey}`);
    assert.ok(Math.abs(back.depthY - ed) < 1e-9, `depthY drift ${back.depthY} vs ${ed}`);
  }

  // Loud error paths
  assert.throws(() => rig2DToWorld3D({ x: NaN, y: 0 }), RangeError);
  assert.throws(() => rig2DToWorld3D({ x: 0, y: 0 }, { scale: 0 }), RangeError);
  assert.throws(() => rig2DToWorld3D({ x: 0, y: 0 }, { scale: -1 }), RangeError);
  assert.throws(() => world3DToRig2D([0, 1], {}), RangeError);
  assert.throws(() => world3DToRig2D([0, Infinity, 0], {}), RangeError);
  assert.throws(() => rig2DToWorld3D('bad'), TypeError);
});

// ============================================================================
// 3. Archetypes, Constants Alignment & Error Validation
// ============================================================================

test('W13-M2 constants & archetypes: HARD/DEFAULT limits align with motion-sidecar.js; all 3 archetypes validate loudly', () => {
  assert.deepEqual([...RIG_ARCHETYPE_NAMES], ['classic_stick', 'athletic_hero', 'chibi_compact']);
  assert.deepEqual([...JOINT_CONSTRAINT_RULES_3D], ['hinge', 'ball', 'spine']);
  assert.deepEqual([...CHARACTER_RIG_3D_SHADING], ['flat', 'lambert', 'toon']);

  // Verify numeric parity with shipped motion-sidecar.js limits
  for (const bone of STICK_POSE_BONE_KEYS) {
    assert.equal(HARD_JOINT_LIMITS_3D[bone].minAngle, HARD_JOINT_LIMITS[bone].minAngle);
    assert.equal(HARD_JOINT_LIMITS_3D[bone].maxAngle, HARD_JOINT_LIMITS[bone].maxAngle);
    assert.equal(HARD_JOINT_LIMITS_3D[bone].twistLimit, HARD_JOINT_LIMITS[bone].twistLimit);
    assert.equal(HARD_JOINT_LIMITS_3D[bone].rule, HARD_JOINT_LIMITS[bone].rule);

    assert.equal(DEFAULT_JOINT_CONSTRAINTS_3D[bone].minAngle, DEFAULT_JOINT_CONSTRAINTS[bone].minAngle);
    assert.equal(DEFAULT_JOINT_CONSTRAINTS_3D[bone].maxAngle, DEFAULT_JOINT_CONSTRAINTS[bone].maxAngle);
    assert.equal(DEFAULT_JOINT_CONSTRAINTS_3D[bone].twistLimit, DEFAULT_JOINT_CONSTRAINTS[bone].twistLimit);
    assert.equal(DEFAULT_JOINT_CONSTRAINTS_3D[bone].rule, DEFAULT_JOINT_CONSTRAINTS[bone].rule);
  }

  for (const name of RIG_ARCHETYPE_NAMES) {
    const props = RIG_ARCHETYPES[name];
    assert.ok(Object.isFrozen(props), `${name} archetype must be frozen`);
    const rig = createCharacterRig3D({ archetype: name });
    assert.equal(rig.type, 'CharacterRig3D');
    assert.equal(rig.archetype, name);
    assert.equal(rig.accentColor, PALETTE.accentAmber);
    const skel = rig.solveSkeleton(0);
    assert.ok(Math.abs(skel.boneLengths.torso - props.torsoLen) < 1e-9);
    assert.ok(Math.abs(skel.boneLengths.upperArmL - props.upperArmLen) < 1e-9);
    assert.ok(Math.abs(skel.boneLengths.shinR - props.shinLen) < 1e-9);
  }

  // Distinctive silhouette check across archetypes
  assert.ok(RIG_ARCHETYPES.athletic_hero.shoulderWidth3D > RIG_ARCHETYPES.classic_stick.shoulderWidth3D);
  assert.ok(RIG_ARCHETYPES.chibi_compact.headRadius > RIG_ARCHETYPES.classic_stick.headRadius);

  // Strict constructor & setter validation
  assert.throws(() => new CharacterRig3D({ archetype: 'giant_mech' }), RangeError);
  assert.throws(() => new CharacterRig3D({ spaceBlend: -0.01 }), RangeError);
  assert.throws(() => new CharacterRig3D({ spaceBlend: 1.01 }), RangeError);
  assert.throws(() => new CharacterRig3D({ spaceBlend: '0.5' }), TypeError);
  assert.throws(() => new CharacterRig3D({ scale: 0 }), RangeError);
  assert.throws(() => new CharacterRig3D({ scale: -2 }), RangeError);
  assert.throws(() => new CharacterRig3D({ facing: 0 }), RangeError);
  assert.throws(() => new CharacterRig3D({ characterFps: 17 }), RangeError);
  assert.throws(() => new CharacterRig3D({ expression: 'happy' }), RangeError);
  assert.throws(() => new CharacterRig3D({ headShading: 'raytraced' }), RangeError);
  assert.throws(() => new CharacterRig3D({ headSegments: 3 }), RangeError);
  assert.throws(() => new CharacterRig3D({ headSegments: 10.5 }), RangeError);
  assert.throws(() => new CharacterRig3D({ opacity: 1.5 }), RangeError);
  assert.throws(() => new CharacterRig3D({ proportions: { wingspan: 2 } }), RangeError);
  assert.throws(() => new CharacterRig3D({ pose: { bicepL: 1 } }), RangeError);
  assert.throws(() => new CharacterRig3D({ pose: 'nonexistent_pose' }), RangeError);
  assert.throws(() => new CharacterRig3D({ ikTargets3d: { tail: [0, 0, 0] } }), RangeError);
  assert.throws(() => new CharacterRig3D({ position: [0, NaN, 0] }), RangeError);
});

// ============================================================================
// 4. Anatomical 3D Joint Constraint Engine
// ============================================================================

test('W13-M2 joint constraints: hinge blocks hyperextension/abduction; ball clamps elliptical cone; spine couples twist; non-mutating', () => {
  // Hinge (elbow/knee): zero backward hyperextension & zero abduction
  const elbowRes = enforceJointConstraint3D('elbowL', { angle: -1.4, abduction: 0.9, twist: 2.0 });
  assert.equal(elbowRes.angle, 0, 'elbow must not hyperextend below default minAngle=0');
  assert.equal(elbowRes.abduction, 0, 'hinge abduction must be strictly 0');
  assert.equal(elbowRes.twist, DEFAULT_JOINT_CONSTRAINTS_3D.elbowL.twistLimit);

  const kneeRes = enforceJointConstraint3D('kneeR', { angle: 9.0, abduction: -0.7, twist: -3.0 });
  assert.equal(kneeRes.angle, DEFAULT_JOINT_CONSTRAINTS_3D.kneeR.maxAngle);
  assert.equal(kneeRes.abduction, 0);
  assert.equal(kneeRes.twist, -DEFAULT_JOINT_CONSTRAINTS_3D.kneeR.twistLimit);

  // Ball (shoulder/hip): elliptical cone projection (sx/coneX)^2 + (sz/coneZ)^2 <= 1
  const shDef = DEFAULT_JOINT_CONSTRAINTS_3D.shoulderL;
  const ballRes = enforceJointConstraint3D('shoulderL', { angle: shDef.coneX, abduction: shDef.coneZ, twist: 9 });
  const ellipseVal = (ballRes.angle / shDef.coneX) ** 2 + (ballRes.abduction / shDef.coneZ) ** 2;
  assert.ok(ellipseVal <= 1 + 1e-12, `ball joint violated elliptical cone: ${ellipseVal}`);
  assert.ok(Math.abs(ellipseVal - 1) < 1e-9, `expected smooth boundary projection onto cone, got ${ellipseVal}`);
  assert.equal(ballRes.twist, shDef.twistLimit);

  // Spine: coupled bend/lateral-tilt cone + reduced twist limit under extreme bend
  const spDef = DEFAULT_JOINT_CONSTRAINTS_3D.torsoTilt;
  const neutralTwist = enforceJointConstraint3D('torsoTilt', { angle: 0, abduction: 0, twist: spDef.twistLimit });
  const bentTwist = enforceJointConstraint3D('torsoTilt', { angle: spDef.coneX, abduction: spDef.coneZ, twist: spDef.twistLimit });
  assert.equal(neutralTwist.twist, spDef.twistLimit);
  assert.ok(bentTwist.twist < spDef.twistLimit, 'spine twist budget must tighten under deep coupled bend');
  const spEllipse = (bentTwist.angle / spDef.coneX) ** 2 + (bentTwist.abduction / spDef.coneZ) ** 2;
  assert.ok(spEllipse <= 1 + 1e-12);

  // Non-mutating clampPose3D + loud invalid input rejection
  const rawPose = { ...STICK_POSES.idle, elbowL: -2, shoulderR: 9 };
  const rawPose3d = { shoulderR: { abduction: 4, twist: 5 }, kneeL: { abduction: 0.8, twist: 0.1 } };
  const rawCopy = structuredClone({ rawPose, rawPose3d });
  const clamped = clampPose3D(rawPose, rawPose3d);
  assert.deepEqual({ rawPose, rawPose3d }, rawCopy, 'clampPose3D must not mutate caller inputs');
  assert.equal(clamped.pose.elbowL, 0);
  assert.equal(clamped.pose3d.kneeL.abduction, 0);
  assert.ok(clamped.pose.shoulderR <= DEFAULT_JOINT_CONSTRAINTS_3D.shoulderR.maxAngle);

  assert.throws(() => enforceJointConstraint3D('clavicle', 0), RangeError);
  assert.throws(() => enforceJointConstraint3D('elbowL', NaN), RangeError);
  assert.throws(() => enforceJointConstraint3D('elbowL', 0, { rule: 'universal' }), RangeError);
  assert.throws(() => enforceJointConstraint3D('elbowL', 0, { minAngle: 1.5, maxAngle: 0.5 }), RangeError);
  assert.throws(() => clampPose3D({ elbowL: Infinity }), RangeError);
  assert.throws(() => clampPose3D({ elbowL: '0.5' }), TypeError);
});

// ============================================================================
// 5. Analytical 3D 2-Bone IK & Multi-Link FABRIK / CCD Solvers
// ============================================================================

test('W13-M2 solveTwoBoneIK3D: exact lengths, pole plane, collinear fallback, coincident/over-extended zero-NaN, groundZ', () => {
  const root = [0.2, -0.3, 1.0];
  const target = [1.1, 0.2, 0.8];
  const l1 = 0.7;
  const l2 = 0.65;
  const pole = [0, 1, 0.5];

  const r = solveTwoBoneIK3D(root, target, l1, l2, pole);
  assert.equal(r.reached, true);
  assert.ok(Math.abs(dist3(r.mid, root) - l1) < 1e-6, 'upper bone length mismatch');
  assert.ok(Math.abs(dist3(r.end, r.mid) - l2) < 1e-6, 'lower bone length mismatch');
  assert.ok(dist3(r.end, target) < 1e-6, 'reachable target must be hit precisely');
  assert.ok(Math.abs(vec3Dot(vec3Sub(r.mid, root), r.poleNormal)) < 1e-9, 'mid joint must stay strictly in pole plane');

  // Missing poleVector & collinear poleVector -> deterministic orthogonal fallback
  const rNoPole = solveTwoBoneIK3D(root, target, l1, l2);
  const rCollinear = solveTwoBoneIK3D(root, target, l1, l2, vec3Sub(target, root));
  assert.deepEqual(rNoPole.mid, rCollinear.mid, 'collinear pole must fall back identically to omitted pole');
  assert.ok(Math.abs(dist3(rNoPole.mid, root) - l1) < 1e-6);
  assert.ok(Math.abs(dist3(rNoPole.end, rNoPole.mid) - l2) < 1e-6);

  // Coincident target (d === 0)
  const rCoin = solveTwoBoneIK3D(root, root, l1, l2);
  assertAllFiniteVec3(rCoin.mid, 'coincident.mid');
  assertAllFiniteVec3(rCoin.end, 'coincident.end');
  assert.equal(rCoin.reached, false);
  assert.ok(Math.abs(dist3(rCoin.mid, root) - l1) < 1e-6);
  assert.ok(Math.abs(dist3(rCoin.end, rCoin.mid) - l2) < 1e-6);

  // Over-extended target (d >> l1 + l2)
  const rFar = solveTwoBoneIK3D(root, [20, -10, 5], l1, l2, [0, 0, 1]);
  assertAllFiniteVec3(rFar.mid, 'far.mid');
  assertAllFiniteVec3(rFar.end, 'far.end');
  assert.equal(rFar.reached, false);
  assert.ok(Math.abs(dist3(rFar.mid, root) - l1) < 1e-6);
  assert.ok(Math.abs(dist3(rFar.end, rFar.mid) - l2) < 1e-6);

  // groundZ floor clamp
  const rGround = solveTwoBoneIK3D([0, 0, 1.0], [0.2, 0.0, -0.5], l1, l2, [1, 0, 0], { groundZ: 0.1 });
  assert.equal(rGround.reached, false);
  assert.ok(rGround.target[2] >= 0.1 - 1e-12);
  assert.ok(rGround.end[2] >= 0.1 - 1e-12);

  // Invalid inputs
  assert.throws(() => solveTwoBoneIK3D(root, target, 0, l2), RangeError);
  assert.throws(() => solveTwoBoneIK3D(root, target, l1, -1), RangeError);
  assert.throws(() => solveTwoBoneIK3D([NaN, 0, 0], target, l1, l2), RangeError);
});

test('W13-M2 solveFabrikChain3D: FABRIK & CCD preserve segment lengths, enforce maxAngleRad, bound unreachable iterations', () => {
  const chain = [
    [0, 0, 0],
    [0, 0, 0.6],
    [0, 0, 1.15],
    [0, 0, 1.65],
    [0, 0, 2.05],
  ];
  const segLens = chain.slice(1).map((pt, i) => dist3(pt, chain[i]));

  for (const solver of ['fabrik', 'ccd']) {
    const goal = [0.9, 0.45, 1.25];
    const res = solveFabrikChain3D(chain, goal, { solver, maxIterations: 32, tolerance: 1e-3 });
    assert.equal(res.solver, solver);
    assert.equal(res.reached, true, `${solver} should reach reachable target`);
    assert.ok(res.residual <= 1e-3, `${solver} residual too large: ${res.residual}`);
    assert.ok(res.iterations <= 32);
    for (let i = 0; i < segLens.length; i++) {
      assert.ok(
        Math.abs(dist3(res.points[i + 1], res.points[i]) - segLens[i]) < 1e-5,
        `${solver} drifted segment ${i}`,
      );
    }

    // Unreachable target: bounded iterations, exact lengths, zero NaN
    const farRes = solveFabrikChain3D(chain, [10, 5, 3], { solver, maxIterations: 12, tolerance: 1e-4 });
    assert.equal(farRes.reached, false);
    assert.ok(farRes.iterations <= 12);
    for (let i = 0; i < farRes.points.length; i++) assertAllFiniteVec3(farRes.points[i], `${solver}.far[${i}]`);
    for (let i = 0; i < segLens.length; i++) {
      assert.ok(Math.abs(dist3(farRes.points[i + 1], farRes.points[i]) - segLens[i]) < 1e-5);
    }

    // Coincident target: zero NaN
    const coinRes = solveFabrikChain3D(chain, [0, 0, 0], { solver, maxIterations: 16 });
    for (const p of coinRes.points) assertAllFiniteVec3(p, `${solver}.coin`);
  }

  // Angular cone constraint check
  const constrained = solveFabrikChain3D(chain, [0.9, 0.3, 0.6], {
    solver: 'fabrik',
    maxIterations: 24,
    maxAngleRad: 0.45,
  });
  for (let i = 1; i < constrained.points.length - 1; i++) {
    const vPrev = vec3Sub(constrained.points[i], constrained.points[i - 1]);
    const vNext = vec3Sub(constrained.points[i + 1], constrained.points[i]);
    const cosAng = Math.min(1, Math.max(-1, vec3Dot(vPrev, vNext) / (vec3Length(vPrev) * vec3Length(vNext))));
    assert.ok(Math.acos(cosAng) <= 0.45 + 1e-4, `joint ${i} exceeded maxAngleRad`);
  }

  // Validation
  assert.throws(() => solveFabrikChain3D([[0, 0, 0]], [1, 0, 0]), RangeError);
  assert.throws(() => solveFabrikChain3D(chain, [1, 0, 0], { solver: 'jacobian' }), RangeError);
  assert.throws(() => solveFabrikChain3D(chain, [1, 0, 0], { maxIterations: 0 }), RangeError);
  assert.throws(() => solveFabrikChain3D(chain, [1, 0, 0], { maxAngleRad: 4.0 }), RangeError);
});

// ============================================================================
// 6. spaceBlend Morph, Constant Bone Lengths, 16 Sockets & 2D Bridge
// ============================================================================

test('W13-M2 spaceBlend [0..1]: constant bone lengths < 1e-9, flat 2D profile at 0, volumetric 3D & shaded head at 1', () => {
  const rig = new CharacterRig3D({
    id: 'morph_hero',
    archetype: 'athletic_hero',
    pose: 'point',
    pose3d: {
      shoulderL: { abduction: 0.65, twist: 0.4 },
      shoulderR: { abduction: 0.85, twist: -0.3 },
      hipL: { abduction: 0.25, twist: 0.1 },
    },
    headShading: 'lambert',
    fill: '#60A5FA',
    showAccentBand: true,
    showShadow: true,
  });

  const vp = new Viewport3D({ width: 1280, height: 720, camera3d: new Camera3D({ distance: 8 }) });
  vp.add3D(rig);

  const baselineLengths = rig.setSpaceBlend(0).solveSkeleton(0).boneLengths;
  const blends = [0, 0.2, 0.5, 0.8, 1];
  for (const sb of blends) {
    rig.setSpaceBlend(sb);
    const skel = rig.solveSkeleton(0);
    for (const [k, v] of Object.entries(baselineLengths)) {
      assert.ok(
        Math.abs(skel.boneLengths[k] - v) < 1e-9,
        `bone "${k}" drifted at spaceBlend=${sb}: ${skel.boneLengths[k]} vs ${v}`,
      );
    }

    if (sb === 0) {
      // Pure flat 2D Alan Becker profile
      assert.deepEqual(skel.joints.shoulderL, skel.joints.shoulderR);
      assert.deepEqual(skel.joints.hipL, skel.joints.hipR);
      for (const j of Object.values(skel.joints)) {
        assert.ok(Math.abs(j[1]) < 1e-12, `expected y3 === 0 at spaceBlend=0, got ${j[1]}`);
      }
      const items2d = vp.collectSortedDrawItems(0);
      const quadFaces = items2d.filter((it) => it.kind === 'face' && it.pts.length === 4);
      assert.equal(quadFaces.length, 0, 'spaceBlend=0 must render crisp flat head (zero 3D quad facets)');
    }
    if (sb === 1) {
      // Full volumetric 3D width & shaded head facets
      assert.ok(
        Math.abs(dist3(skel.joints.shoulderL, skel.joints.shoulderR) - RIG_ARCHETYPES.athletic_hero.shoulderWidth3D) < 1e-9,
      );
      assert.ok(Math.abs(skel.joints.shoulderR[1]) > 0.3);
      const items3d = vp.collectSortedDrawItems(0);
      const quadFaces = items3d.filter((it) => it.kind === 'face' && it.pts.length === 4);
      assert.ok(quadFaces.length >= 20, 'spaceBlend=1 with lambert shading must emit volumetric head facets');
    }
  }

  // All 16 STICK_PROP_SOCKETS + unknown socket throw
  assert.equal(STICK_PROP_SOCKETS.length, 16);
  for (const sock of STICK_PROP_SOCKETS) {
    const w3 = rig.getSocketWorld3D(sock, 0);
    assertAllFiniteVec3(w3, `socket.${sock}`);
    const s2 = rig.getSocketScreen2D(sock, vp, 0);
    assert.ok(Number.isFinite(s2.x) && Number.isFinite(s2.y) && Number.isFinite(s2.depth));
    assert.equal(s2.visible, true);
  }
  assert.throws(() => rig.getSocketWorld3D('nose', 0), RangeError);
  assert.throws(() => rig.getSocketScreen2D('earL', vp, 0), RangeError);
});

test('W13-M2 StickCharacterRig bridge: fromStickCharacterRig & syncFromStickRig preserve pose, expression, layers, proportions', () => {
  const rig2d = new StickCharacterRig({
    id: 'alan_2d',
    x: 120,
    y: -60,
    facing: -1,
    characterFps: 24,
    expression: 'excited',
    showExpression: true,
    showAccentBand: true,
    accentColor: '#EAB308',
    stroke: '#FFFFFF',
    headFill: '#27272A',
    pose: 'push',
  });
  rig2d.addPoseLayer({ id: 'wave_top', mode: 'override', weight: 1, mask: 'armR', pose: { shoulderR: 2.1, elbowR: 0.7 } });

  const rig3d = CharacterRig3D.fromStickCharacterRig(rig2d, { depthY: 30, pixelsPerUnit: 60, spaceBlend: 0 });
  assert.equal(rig3d.id, 'alan_2d_3d');
  assert.equal(rig3d.facing, -1);
  assert.equal(rig3d.characterFps, 24);
  assert.equal(rig3d.expression, 'excited');
  assert.equal(rig3d.showAccentBand, true);
  assert.equal(rig3d.accentColor, '#EAB308');
  assert.equal(rig3d.fill, '#27272A');
  assert.deepEqual(rig3d.position, [2, 0.5, 1]);
  assert.ok(Math.abs(rig3d.pose.shoulderR - 2.1) < 1e-9);
  assert.ok(Math.abs(rig3d.pose.elbowR - 0.7) < 1e-9);

  // Sync updates live changes
  rig2d.setExpression('thinking');
  rig2d.facing = 1;
  rig2d.setPose('climb');
  rig3d.syncFromStickRig(rig2d, { spaceBlend: 1 });
  assert.equal(rig3d.expression, 'thinking');
  assert.equal(rig3d.facing, 1);
  assert.equal(rig3d.spaceBlend, 1);
});

// ============================================================================
// 7. Painter's-Sort Interleaving with Mesh3D, Behind-Camera Clip, Expressions & pinNodeTo3D
// ============================================================================

test('W13-M2 Viewport3D Painter sort: interleaves cleanly in front of, behind, AND straddling Mesh3D pillar', () => {
  const camera = new Camera3D({ phi: Math.PI * 0.5, theta: -Math.PI * 0.5, distance: 8, scalePx: 110 });
  const vp = new Viewport3D({ width: 1280, height: 720, camera3d: camera });

  const pillar = Mesh3D.box({
    width: 1.0,
    height: 0.4,
    depth: 3.4,
    position: [0, 0, 0],
    material: new Material3D({ shader: 'lambert', color: '#60A5FA' }),
  });
  const rig = new CharacterRig3D({
    id: 'interleave_actor',
    spaceBlend: 1,
    position: [0, -1.5, 0], // clearly IN FRONT of pillar (camera is at -Y looking toward +Y)
    headShading: 'toon',
    fill: '#27272A',
  });
  vp.add3D(pillar, rig);

  const avgDepth = (items, pred) => {
    const matching = items.filter(pred);
    assert.ok(matching.length > 0);
    return matching.reduce((s, it) => s + it.depth, 0) / matching.length;
  };
  const isPillarFace = (it) => it.kind === 'face' && it.fill && it.fill.includes('rgb(') && !it.fill.includes('39, 39, 42') && !it.fill.includes('rgba(0');
  const isActorSeg = (it) => it.kind === 'segment';

  // 1. Actor in FRONT of pillar -> actor depths < pillar depths (drawn later!)
  const frontItems = vp.collectSortedDrawItems(0);
  const frontActorD = avgDepth(frontItems, isActorSeg);
  const frontPillarD = avgDepth(frontItems, isPillarFace);
  assert.ok(frontActorD < frontPillarD, `expected actor in front (${frontActorD}) < pillar (${frontPillarD})`);

  // 2. Actor BEHIND pillar -> actor depths > pillar depths (drawn earlier!)
  rig.position = [0, 1.5, 0];
  const backItems = vp.collectSortedDrawItems(0);
  const backActorD = avgDepth(backItems, isActorSeg);
  const backPillarD = avgDepth(backItems, isPillarFace);
  assert.ok(backActorD > backPillarD, `expected actor behind (${backActorD}) > pillar (${backPillarD})`);

  // 3. Actor STRADDLING pillar -> left hand reaches behind (+Y), right hand reaches in front (-Y)!
  rig.position = [0, 0, 0];
  rig.setIkTarget3D('handL', [0.3, 0.9, 0.7]);
  rig.setIkTarget3D('handR', [0.3, -0.9, 0.7]);
  const straddleItems = vp.collectSortedDrawItems(0);
  const pillarFrontDepth = Math.min(...straddleItems.filter(isPillarFace).map((it) => it.depth));
  const segDepths = straddleItems.filter(isActorSeg).map((it) => it.depth);
  assert.ok(segDepths.some((d) => d < pillarFrontDepth), 'front arm must sort in front of pillar front face');
  assert.ok(segDepths.some((d) => d > pillarFrontDepth), 'back arm must sort behind pillar front face');

  // Verify behind-camera clipping skips safely with zero NaN/Infinity
  const closeCam = new Camera3D({ phi: Math.PI * 0.5, theta: -Math.PI * 0.5, distance: 1.0, nearClip: 0.4 });
  const closeVp = new Viewport3D({ width: 1280, height: 720, camera3d: closeCam });
  rig.position = [0, -2.5, 0]; // completely behind camera
  closeVp.add3D(rig);
  assert.equal(closeVp.collectSortedDrawItems(0).length, 0, 'fully behind-camera rig must emit zero items');

  // Verify all 7 canonical CHARACTER_EXPRESSIONS emit clean geometry & back-of-head culls eyes
  const exprCam = new Camera3D({ phi: Math.PI * 0.5, theta: 0, distance: 8 }); // looking from +X directly at front face
  const exprVp = new Viewport3D({ width: 1280, height: 720, camera3d: exprCam });
  const exprRig = new CharacterRig3D({ spaceBlend: 1, showExpression: true, headShading: 'flat' });
  exprVp.add3D(exprRig);
  for (const expr of CHARACTER_EXPRESSIONS) {
    exprRig.expression = expr;
    const items = exprVp.collectSortedDrawItems(0);
    assert.ok(items.length > 15, `expression "${expr}" must emit visible face features`);
  }
  const frontExprCount = exprVp.collectSortedDrawItems(0).length;
  // Move camera behind actor (theta = PI looks from -X toward +X back of head)
  exprCam.theta = Math.PI;
  const backExprCount = exprVp.collectSortedDrawItems(0).length;
  assert.ok(backExprCount < frontExprCount, 'eyes must be culled when orbiting behind the head in 3D mode');
});

test('W13-M2 pinNodeTo3D tracks getSocketWorld3D("head") & copy() isolates deep mutable state', () => {
  const stage = new Stage();
  const vp = new Viewport3D({ width: 1280, height: 720, camera3d: new Camera3D({ distance: 8, scalePx: 100 }) });
  const rig = new CharacterRig3D({
    id: 'pinned_actor',
    evaluateAtTime: (t) => ({ position: [t * 0.8, 0.2, Math.sin(t) * 0.3], spaceBlend: Math.min(1, t) }),
  });
  vp.add3D(rig);
  const label = new TextNode({ id: 'head_tag', text: 'Nhãn 3D', fontSize: 24, color: PALETTE.inkPure });
  stage.add(vp, label);
  vp.pinNodeTo3D(label, (t) => rig.getSocketWorld3D('head', t), { offset: [0, -32] });

  const tl = new Timeline({ fps: 60, duration: 2 });
  tl.registerRoot(stage.root);
  tl.bake();
  tl.evaluateFrame(0);
  const pos0 = { x: label.x, y: label.y };
  const expected0 = vp.projectToWorld(rig.getSocketWorld3D('head', 0), 0);
  assert.ok(Math.abs(pos0.x - expected0.x) < 1e-6);
  assert.ok(Math.abs(pos0.y - (expected0.y - 32)) < 1e-6);

  tl.evaluateFrame(60);
  const expected1 = vp.projectToWorld(rig.getSocketWorld3D('head', 1), 1);
  assert.ok(Math.abs(label.x - expected1.x) < 1e-6);
  assert.ok(Math.abs(label.y - (expected1.y - 32)) < 1e-6);
  assert.ok(Math.hypot(label.x - pos0.x, label.y - pos0.y) > 20);

  // copy() isolation
  rig.setIkTarget3D('handR', [0.5, 0.1, 0.4], [0, -1, 0]);
  rig.spineTarget3d = [0.2, 0.1, 1.1];
  const clone = rig.copy();
  clone.pose.shoulderL = 1.5;
  clone.pose3d.shoulderL.abduction = 0.7;
  clone.position[0] = 99;
  clone.rotation[1] = 2.0;
  clone.proportions.torsoLen = 3.0;
  clone.ikTargets3d.handR[0] = -42;
  clone.spineTarget3d[2] = 9.0;
  clone.jointConstraints.elbowL.maxAngle = 0.5;
  assert.notEqual(rig.pose.shoulderL, clone.pose.shoulderL);
  assert.notEqual(rig.pose3d.shoulderL.abduction, clone.pose3d.shoulderL.abduction);
  assert.notEqual(rig.position[0], 99);
  assert.notEqual(rig.rotation[1], 2.0);
  assert.notEqual(rig.proportions.torsoLen, 3.0);
  assert.notEqual(rig.ikTargets3d.handR[0], -42);
  assert.notEqual(rig.spineTarget3d[2], 9.0);
  assert.notEqual(rig.jointConstraints.elbowL.maxAngle, 0.5);
});

// ============================================================================
// 8. Chaos-Seek Invariance & VisualAuditor Integration
// ============================================================================

test('W13-M2 chaos-seek (0 -> 500 -> 120 -> 500) is bit-identical & VisualAuditor tracks chromatic + momentum', () => {
  const rig = new CharacterRig3D({
    id: 'seek_actor',
    characterFps: 24,
    showAccentBand: true,
    accentColor: '#EAB308',
    fill: '#27272A',
    evaluateAtTime: (t) => ({
      spaceBlend: Math.min(1, Math.max(0, t / 4)),
      position: [Math.sin(t * 0.7), Math.cos(t * 0.5) * 0.4, 0],
      rotation: [0, t * 0.35, 0],
      pose: {
        shoulderR: Math.sin(t * 2.0) * 1.2,
        elbowR: 0.4 + Math.abs(Math.cos(t * 2.0)) * 0.9,
      },
      ikTargets3d: {
        handL: [-0.4 + Math.sin(t) * 0.3, 0.3, 0.8 + Math.cos(t) * 0.2],
      },
      expression: VALID_CHARACTER_FPS.includes(24) && t > 2 ? 'focused' : 'curious',
    }),
  });

  const snap = (frame) => JSON.stringify(rig.solveSkeleton(frame / 60));
  const f0 = snap(0);
  const f500A = snap(500);
  const f120A = snap(120);
  const f500B = snap(500);
  const f120B = snap(120);
  const f0B = snap(0);
  assert.equal(f500A, f500B);
  assert.equal(f120A, f120B);
  assert.equal(f0, f0B);

  // VisualAuditor chromatic accounting & momentum detection (animated vs truly static!)
  const stage = new Stage();
  const vp = new Viewport3D({ width: 960, height: 540, x: 0, y: 0, camera3d: new Camera3D({ distance: 8 }) });
  vp.add3D(rig);
  stage.add(vp);

  const tl = new Timeline({ fps: 60, duration: 9 });
  tl.registerRoot(stage.root);
  tl.bake();

  const geomReport = auditSceneGeometry(stage, tl, [0, 240]);
  const errors = geomReport.violations.filter((v) => v.severity === 'error');
  assert.deepEqual(errors, [], `unexpected geometry errors: ${JSON.stringify(errors)}`);
  assert.ok(
    geomReport.geometryPerFrame[0].accents.includes('#eab308'),
    `VisualAuditor must collect CharacterRig3D accentColor, got ${JSON.stringify(geomReport.geometryPerFrame[0].accents)}`,
  );

  // Animated rig (via pure evaluateAtTime) must produce ZERO false visual-momentum violations!
  const momAnimated = auditVisualMomentum(stage, tl, { sampleIntervalSec: 0.25, warnHoldSec: 1.5, errorHoldSec: 2.0 });
  const animHolds = momAnimated.violations.filter((v) => v.rule === 'visual-momentum');
  assert.deepEqual(animHolds, [], `animated CharacterRig3D triggered false visual-momentum violation: ${JSON.stringify(animHolds)}`);

  // Truly static rig MUST be caught as visual-momentum error!
  const staticStage = new Stage();
  const staticVp = new Viewport3D({ width: 960, height: 540, x: 0, y: 0, camera3d: new Camera3D({ distance: 8 }) });
  staticVp.add3D(new CharacterRig3D({ id: 'static_actor', spaceBlend: 1 }));
  staticStage.add(staticVp);
  const staticTl = new Timeline({ fps: 60, duration: 9 });
  staticTl.registerRoot(staticStage.root);
  staticTl.bake();
  const momStatic = auditVisualMomentum(staticStage, staticTl, { sampleIntervalSec: 0.5, warnHoldSec: 1.5, errorHoldSec: 2.0 });
  assert.ok(
    momStatic.violations.some((v) => v.rule === 'visual-momentum' && v.severity === 'error'),
    `truly static CharacterRig3D must still be flagged as visual-momentum error, got ${JSON.stringify(momStatic.violations)}`,
  );
});

// ============================================================================
// 9. W13-M2 Review Regressions (Constraints, Spine Head, Fill='none', Eyes & Scene FPS)
// ============================================================================

test('W13-M2 regressions: hard-limit clamping, partial-zero cones, spine head alignment, transparent fill, continuous scale-safe eyes, evaluateAtTime validation & sceneFps', () => {
  // 1. Custom bounds entirely outside HARD_JOINT_LIMITS_3D must clamp strictly inside hard bounds (min <= max)
  const aboveElbow = enforceJointConstraint3D('elbowL', 1.0, { minAngle: 3.0, maxAngle: 4.0 });
  assert.equal(aboveElbow.angle, HARD_JOINT_LIMITS_3D.elbowL.maxAngle);
  const belowElbow = enforceJointConstraint3D('elbowL', 1.0, { minAngle: -5.0, maxAngle: -2.0 });
  assert.equal(belowElbow.angle, HARD_JOINT_LIMITS_3D.elbowL.minAngle);
  const aboveAbd = enforceJointConstraint3D('shoulderL', { angle: 0, abduction: 0 }, { abductionMin: 4.0, abductionMax: 5.0 });
  assert.ok(aboveAbd.abduction <= HARD_JOINT_LIMITS_3D.shoulderL.abductionMax + 1e-12);

  // 2. Partial-zero cone axes on ball & spine joints must zero the disabled axis and clamp the active axis
  const coneXZero = enforceJointConstraint3D('shoulderL', { angle: 1.5, abduction: 2.0 }, { coneX: 0, coneZ: 1.0 });
  assert.equal(coneXZero.angle, 0);
  assert.equal(coneXZero.abduction, 1.0);
  const coneZZero = enforceJointConstraint3D('shoulderL', { angle: 1.5, abduction: 2.0 }, { coneX: 1.0, coneZ: 0 });
  assert.equal(coneZZero.angle, 1.0);
  assert.equal(coneZZero.abduction, 0);
  const spineSingleAxis = enforceJointConstraint3D('torsoTilt', { angle: 0.9, abduction: 0.5, twist: 0.4 }, { coneX: 0.9, coneZ: 0 });
  assert.equal(spineSingleAxis.abduction, 0);
  assert.ok(spineSingleAxis.twist < 0.4, 'single-axis spine bend must still tighten twist limit');

  // 3. spineTarget3d aligns _headAxes.up with bent neck vector (dot > 0.9999)
  const bentRig = new CharacterRig3D({ spaceBlend: 1, spineTarget3d: [1.1, 0.8, 0.4] });
  const bentSkel = bentRig.solveSkeleton(0);
  const neckVec = vec3Sub(bentSkel.joints.head, bentSkel.joints.torso);
  const neckLen = vec3Length(neckVec);
  const neckDir = [neckVec[0] / neckLen, neckVec[1] / neckLen, neckVec[2] / neckLen];
  assert.ok(vec3Dot(neckDir, bentSkel._headAxes.up) > 0.9999, 'bent spine head axes must track bent neck direction');

  // 4. fill: 'none' / 'transparent' emits unfilled head disc and zero opaque grey sphere quads
  const vp = new Viewport3D({ width: 1280, height: 720, camera3d: new Camera3D({ phi: Math.PI * 0.5, theta: -Math.PI * 0.5, distance: 12 }) });
  for (const emptyFill of ['none', 'transparent']) {
    vp.clear3D();
    vp.add3D(new CharacterRig3D({ spaceBlend: 1, fill: emptyFill, headShading: 'lambert' }));
    const items = vp.collectSortedDrawItems(0);
    const quadFaces = items.filter((it) => it.kind === 'face');
    const headDisc = items.find((it) => it.kind === 'point' && it.stroke !== null);
    assert.equal(quadFaces.length, 0, `fill="${emptyFill}" must not emit shaded quad facets`);
    assert.equal(headDisc.fill, null, `fill="${emptyFill}" must emit fill: null on head disc`);
  }

  // 5. Shaded sphere quads seal seams via matching stroke === fill
  vp.clear3D();
  vp.add3D(new CharacterRig3D({ spaceBlend: 1, fill: '#27272A', headShading: 'toon' }));
  const toonQuads = vp.collectSortedDrawItems(0).filter((it) => it.kind === 'face');
  assert.ok(toonQuads.length >= 20);
  assert.ok(toonQuads.every((q) => q.stroke === q.fill && q.strokeWidth > 0), 'shaded sphere facets must seal seams with matching stroke');

  // 6. Large head at 0.05 < spaceBlend < 0.25 keeps eyes strictly in front of head facets
  vp.clear3D();
  const bigRig = new CharacterRig3D({ archetype: 'chibi_compact', scale: 2.5, spaceBlend: 0.15, headShading: 'lambert', fill: '#27272A' });
  vp.add3D(bigRig);
  const bigItems = vp.collectSortedDrawItems(0);
  const minFacetKey = Math.min(...bigItems.filter((i) => i.kind === 'face').map((i) => i.depth - i.layerBias));
  const eyeItems = bigItems.filter((i) => i.kind === 'point' && i.stroke === null && Math.abs(i.layerBias - (bigRig.layerBias + 0.002)) < 1e-9);
  assert.equal(eyeItems.length, 2);
  const maxEyeKey = Math.max(...eyeItems.map((i) => i.depth - i.layerBias));
  assert.ok(maxEyeKey < minFacetKey, `eyes (${maxEyeKey}) must sort strictly in front of head facets (${minFacetKey})`);

  // 7. Continuous eye projection across spaceBlend = 0.249 -> 0.251 (no teleport snap)
  const popRig = new CharacterRig3D({ spaceBlend: 0.249, headShading: 'lambert', fill: '#27272A' });
  const popVp = new Viewport3D({ width: 1280, height: 720, camera3d: new Camera3D({ phi: Math.PI * 0.5, theta: -Math.PI * 0.5, distance: 8 }) });
  popVp.add3D(popRig);
  const eyesAt = (sb) => {
    popRig.setSpaceBlend(sb);
    return popVp.collectSortedDrawItems(0).filter((i) => i.kind === 'point' && i.stroke === null && Math.abs(i.layerBias - (popRig.layerBias + 0.002)) < 1e-9);
  };
  const e249 = eyesAt(0.249);
  const e251 = eyesAt(0.251);
  assert.equal(e249.length, 2);
  assert.equal(e251.length, 2);
  for (let i = 0; i < 2; i++) {
    assert.ok(Math.hypot(e249[i].x - e251[i].x, e249[i].y - e251[i].y) < 2.0, 'eye position must morph smoothly across spaceBlend=0.25');
  }

  // 8. evaluateAtTime rejects unknown pose3d bone keys & invalid facing loudly
  assert.throws(
    () => new CharacterRig3D({ evaluateAtTime: () => ({ pose3d: { fakeBone: { abduction: 1 } } }) }).solveSkeleton(0),
    RangeError,
  );
  assert.throws(
    () => new CharacterRig3D({ evaluateAtTime: () => ({ facing: 99 }) }).solveSkeleton(0),
    RangeError,
  );

  // 9. sceneFps quantization pass-through (characterFps: 24 on 30fps scene)
  const fps30Rig = new CharacterRig3D({ characterFps: 24, evaluateAtTime: (t) => ({ position: [t, 0, 0] }) });
  const xAt30 = fps30Rig.solveSkeleton(2 / 30, 30).joints.pelvis[0];
  assert.ok(Math.abs(xAt30 - 2 / 30) < 1e-9, `expected 2/30 at sceneFps=30, got ${xAt30}`);
});

// ============================================================================
// 10. Hostile QA Fix-First Regressions (All 17 Findings)
// ============================================================================

test('W13-M2 QA #1 & #4: CCD antiparallel maxAngleRad, kink bypass, zero-length link & groundZ handling', () => {
  // Already-at-target kinked chain with maxAngleRad must STILL enforce cone clamp (CCD)
  const kinkChain = [[0, 0, 0], [0, 1, 0], [0, 0, 0]];
  const kinkRes = solveFabrikChain3D(kinkChain, [0, 0, 0], {
    solver: 'ccd',
    maxIterations: 24,
    maxAngleRad: 0.4,
  });
  for (let i = 1; i < kinkRes.points.length - 1; i++) {
    const vPrev = vec3Sub(kinkRes.points[i], kinkRes.points[i - 1]);
    const vNext = vec3Sub(kinkRes.points[i + 1], kinkRes.points[i]);
    const cosAng = Math.min(1, Math.max(-1, vec3Dot(vPrev, vNext) / (vec3Length(vPrev) * vec3Length(vNext))));
    assert.ok(Math.acos(cosAng) <= 0.4 + 1e-4, `CCD kink exceeded maxAngleRad: ${Math.acos(cosAng)}`);
  }

  // Zero-length link in the middle of a chain must NOT bypass CCD cone clamping
  const zeroLinkChain = [[0, 0, 0], [0, 1, 0], [0, 1, 0], [0, 0, 0]];
  const zlRes = solveFabrikChain3D(zeroLinkChain, [0, -0.5, 0], {
    solver: 'ccd',
    maxIterations: 24,
    maxAngleRad: 0.45,
  });
  const v0 = vec3Sub(zlRes.points[1], zlRes.points[0]);
  const v2 = vec3Sub(zlRes.points[3], zlRes.points[2]);
  const zlAng = Math.acos(Math.min(1, Math.max(-1, vec3Dot(v0, v2) / (vec3Length(v0) * vec3Length(v2)))));
  assert.ok(zlAng <= 0.45 + 1e-4, `CCD zero-length link bypassed maxAngleRad: ${zlAng}`);

  // Antiparallel 180-deg goal with maxAngleRad must move instead of stalling
  const straightChain = [[0, 0, 0], [0, 0, 1], [0, 0, 2]];
  const antiRes = solveFabrikChain3D(straightChain, [0, 0, -2], {
    solver: 'ccd',
    maxIterations: 16,
    maxAngleRad: 0.8,
  });
  assert.ok(antiRes.points[2][2] < 1.99, `CCD antiparallel with maxAngleRad stalled at z=${antiRes.points[2][2]}`);
  assert.ok(Math.abs(dist3(antiRes.points[1], antiRes.points[0]) - 1) < 1e-5);
  assert.ok(Math.abs(dist3(antiRes.points[2], antiRes.points[1]) - 1) < 1e-5);

  // groundZ enforcement in both FABRIK and CCD when root[2] >= groundZ
  for (const solver of ['fabrik', 'ccd']) {
    const startChain = [[0, 0, 0.8], [0, 0, 0.1], [0, 0, -0.6]];
    const gRes = solveFabrikChain3D(startChain, [0.5, 0.2, -1.0], {
      solver,
      maxIterations: 24,
      groundZ: 0.0,
    });
    for (let i = 0; i < gRes.points.length; i++) {
      assert.ok(gRes.points[i][2] >= -1e-6, `${solver} joint ${i} dipped below groundZ: ${gRes.points[i][2]}`);
    }
    assert.ok(Math.abs(dist3(gRes.points[1], gRes.points[0]) - 0.7) < 1e-5);
    assert.ok(Math.abs(dist3(gRes.points[2], gRes.points[1]) - 0.7) < 1e-5);
  }
});

test('W13-M2 QA #2: coneX/coneZ never clip advertised bounds or BUILTIN_MOTION_ACTIONS', () => {
  for (const [label, table] of [['DEFAULT', DEFAULT_JOINT_CONSTRAINTS_3D], ['HARD', HARD_JOINT_LIMITS_3D]]) {
    for (const [bone, c] of Object.entries(table)) {
      if (c.rule === 'hinge') continue;
      assert.ok(c.coneX >= Math.max(Math.abs(c.minAngle), Math.abs(c.maxAngle)) - 1e-12, `${label}.${bone}.coneX clips angle bound`);
      assert.ok(c.coneZ >= Math.max(Math.abs(c.abductionMin), Math.abs(c.abductionMax)) - 1e-12, `${label}.${bone}.coneZ clips abduction bound`);
    }
  }
  for (const action of BUILTIN_MOTION_ACTIONS) {
    for (const kf of action.keyframes) {
      const clampedDef = clampPose3D(kf.pose, null, DEFAULT_JOINT_CONSTRAINTS_3D);
      const clampedHard = clampPose3D(kf.pose, null, HARD_JOINT_LIMITS_3D);
      for (const [bone, angle] of Object.entries(kf.pose)) {
        assert.ok(Math.abs(clampedDef.pose[bone] - angle) < 1e-9, `DEFAULT clipped ${action.id}.${bone}: ${angle} -> ${clampedDef.pose[bone]}`);
        assert.ok(Math.abs(clampedHard.pose[bone] - angle) < 1e-9, `HARD clipped ${action.id}.${bone}: ${angle} -> ${clampedHard.pose[bone]}`);
      }
    }
  }
});

test('W13-M2 QA #3 & #15: solveTwoBoneIK3D groundZ (dRaw < dMin, downward fallbackDir, mid lift) & zero fallbackDir', () => {
  // dRaw < dMin downward target with groundZ
  const rShort = solveTwoBoneIK3D([0, 0, 0.2], [0.01, 0, 0.05], 0.8, 0.3, [0, 1, 0], { groundZ: 0.0 });
  assert.ok(rShort.end[2] >= -1e-6, `dRaw < dMin clipped end below groundZ: ${rShort.end[2]}`);
  assert.ok(rShort.mid[2] >= -1e-6, `dRaw < dMin clipped mid below groundZ: ${rShort.mid[2]}`);
  assert.ok(Math.abs(dist3(rShort.mid, rShort.root) - 0.8) < 1e-6);
  assert.ok(Math.abs(dist3(rShort.end, rShort.mid) - 0.3) < 1e-6);

  // Coincident target + downward fallbackDir with groundZ
  const rDownFb = solveTwoBoneIK3D([0, 0, 0.2], [0, 0, 0.2], 0.8, 0.3, [0, 0, -1], {
    groundZ: 0.0,
    fallbackDir: [0, 0, -1],
  });
  assert.ok(rDownFb.end[2] >= -1e-6, `downward fallbackDir clipped end: ${rDownFb.end[2]}`);
  assert.ok(rDownFb.mid[2] >= -1e-6, `downward fallbackDir clipped mid: ${rDownFb.mid[2]}`);
  assert.ok(Math.abs(dist3(rDownFb.mid, rDownFb.root) - 0.8) < 1e-6);
  assert.ok(Math.abs(dist3(rDownFb.end, rDownFb.mid) - 0.3) < 1e-6);

  // Downward pole pushing mid below groundZ flips/tilts pole upward
  const rMidLow = solveTwoBoneIK3D([0, 0, 0.15], [0.8, 0, 0.15], 0.7, 0.7, [0, 0, -1], { groundZ: 0.0 });
  assert.ok(rMidLow.mid[2] >= -1e-6, `mid clipped below groundZ: ${rMidLow.mid[2]}`);
  assert.ok(rMidLow.end[2] >= -1e-6);
  assert.ok(Math.abs(dist3(rMidLow.mid, rMidLow.root) - 0.7) < 1e-6);
  assert.ok(Math.abs(dist3(rMidLow.end, rMidLow.mid) - 0.7) < 1e-6);

  // Zero-length fallbackDir falls back deterministically without throwing
  const rZeroFb = solveTwoBoneIK3D([0, 0, 1], [0, 0, 1], 0.6, 0.5, [0, 0, 0], { fallbackDir: [0, 0, 0] });
  const rDefFb = solveTwoBoneIK3D([0, 0, 1], [0, 0, 1], 0.6, 0.5);
  assert.deepEqual(rZeroFb.mid, rDefFb.mid);
  assert.deepEqual(rZeroFb.end, rDefFb.end);
});

test('W13-M2 QA #5: getSocketWorld3D / getSocketScreen2D respect sceneFps, viewport._stage.fps & _lastSceneFps', () => {
  const stage = new Stage({ fps: 30 });
  const vp = new Viewport3D({ width: 1280, height: 720, camera3d: new Camera3D({ distance: 8 }) });
  const rig = new CharacterRig3D({
    id: 'fps_socket_rig',
    characterFps: 12,
    evaluateAtTime: (t) => ({ position: [t, 0, 0] }),
  });
  vp.add3D(rig);
  stage.add(vp);

  // Before collectDrawItems, explicit sceneFps = 30 matches solveSkeleton(t, 30)
  const tSample = 1 / 30;
  const sExplicit = rig.getSocketWorld3D('head', tSample, 30);
  const skel30 = rig.solveSkeleton(tSample, 30);
  assert.deepEqual(sExplicit, skel30.sockets.head);

  // getSocketScreen2D inherits viewport._stage.fps (30)
  const scr = rig.getSocketScreen2D('head', vp, tSample);
  const expectedScr = vp.projectToWorld(skel30.sockets.head, tSample);
  assert.ok(Math.abs(scr.x - expectedScr.x) < 1e-9);
  assert.ok(Math.abs(scr.y - expectedScr.y) < 1e-9);

  // After collectDrawItems, rig remembers _lastSceneFps = 30 for pinNodeTo3D callbacks
  vp.collectSortedDrawItems(tSample);
  const rig24 = new CharacterRig3D({
    characterFps: 24,
    sceneFps: 30,
    evaluateAtTime: (t) => ({ position: [t, 0, 0] }),
  });
  assert.ok(Math.abs(rig24.getSocketWorld3D('pelvis', 2 / 30)[0] - 2 / 30) < 1e-9);
  assert.deepEqual(rig.getSocketWorld3D('head', tSample), skel30.sockets.head);
  assert.throws(() => rig.getSocketWorld3D('head', tSample, 0), RangeError);
});

test('W13-M2 QA #6, #7, #8, #11, #13 & #14: near-plane straddle, behind-camera slerp, layerBias occlusion, _headAxes det=+1 & alpha fills', () => {
  // #6 Near-plane straddle in (nearClip, nearClip + 1e-4] must NOT extrapolate u > 1
  const nearCam = new Camera3D({ phi: Math.PI * 0.5, theta: -Math.PI * 0.5, distance: 1.0, nearClip: 0.5 });
  const nearVp = new Viewport3D({ width: 1280, height: 720, camera3d: nearCam });
  // Actor at y = -0.49995 puts points right inside (0.5, 0.5001]
  const nearRig = new CharacterRig3D({ position: [0, -0.49995, -0.5], spaceBlend: 1, showAccentBand: true });
  nearVp.add3D(nearRig);
  const nearItems = nearVp.collectSortedDrawItems(0);
  for (const it of nearItems) {
    if (it.kind === 'segment') {
      assert.ok(Number.isFinite(it.x1) && Number.isFinite(it.y1) && Number.isFinite(it.x2) && Number.isFinite(it.y2));
      assert.ok(Math.abs(it.x1) < 1e5 && Math.abs(it.x2) < 1e5, 'near-plane straddle extrapolated segment');
    }
  }

  // #7 Behind-camera slerp continuity across spaceBlend 0.49 -> 0.499 (both on-axis and slightly off-axis)
  for (const thetaOffset of [0, 0.01]) {
    const backCam = new Camera3D({ phi: Math.PI * 0.5, theta: Math.PI + thetaOffset, distance: 8 });
    const backVp = new Viewport3D({ width: 1280, height: 720, camera3d: backCam });
    const backRig = new CharacterRig3D({ spaceBlend: 0.49, headShading: 'lambert', fill: '#27272A' });
    backVp.add3D(backRig);
    const getEyes = (sb) => {
      backRig.setSpaceBlend(sb);
      return backVp.collectSortedDrawItems(0).filter((i) => i.kind === 'point' && i.stroke === null && Math.abs(i.layerBias - (backRig.layerBias + 0.002)) < 1e-9);
    };
    const e49 = getEyes(0.49);
    const e499 = getEyes(0.499);
    assert.equal(e49.length, 2);
    assert.equal(e499.length, 2);
    for (let i = 0; i < 2; i++) {
      assert.ok(Math.hypot(e49[i].x - e499[i].x, e49[i].y - e499[i].y) < 10, `eyes jumped/swapped at thetaOffset=${thetaOffset}`);
      assert.ok(Math.abs(e49[i].depth - e499[i].depth) < 0.05, `eye depth popped at thetaOffset=${thetaOffset}`);
    }
  }

  // #8 Tiny layerBias tie-breakers: shadow on Mesh3D floor slab & eyes occluded behind thin 0.01 wall 0.02 in front
  const occCam = new Camera3D({ phi: Math.PI * 0.35, theta: 0, distance: 8, scalePx: 120 });
  const occVp = new Viewport3D({ width: 1280, height: 720, camera3d: occCam });
  const floorSlab = Mesh3D.box({
    width: 4,
    height: 4,
    depth: 0.1,
    position: [0, 0, -0.05], // top face at z = 0
    material: new Material3D({ shader: 'lambert', color: '#60A5FA' }),
  });
  const shadowRig = new CharacterRig3D({ spaceBlend: 1, position: [0, 0, 1.367], groundZ: 0, showShadow: true });
  occVp.add3D(floorSlab, shadowRig);
  const floorItems = occVp.collectSortedDrawItems(0);
  const shadowItem = floorItems.find((i) => i.kind === 'face' && i.fill === 'rgba(0, 0, 0, 0.35)');
  const floorTopIdx = floorItems.findIndex((i) => i.kind === 'face' && i.fill && i.fill !== 'rgba(0, 0, 0, 0.35)' && !i.fill.includes('rgb(6,'));
  const shadowIdx = floorItems.indexOf(shadowItem);
  assert.ok(shadowItem && Math.abs(shadowItem.layerBias) <= 0.002, `shadow layerBias must be tiny epsilon, got ${shadowItem?.layerBias}`);
  assert.ok(shadowIdx > floorTopIdx, 'contact shadow must draw AFTER (on top of) floor slab');

  const wallCam = new Camera3D({ phi: Math.PI * 0.5, theta: 0, distance: 6, scalePx: 180 });
  const wallVp = new Viewport3D({ width: 1280, height: 720, camera3d: wallCam });
  const wallRig = new CharacterRig3D({ spaceBlend: 1, position: [0, 0, 0], fill: '#27272A', headShading: 'lambert', showAccentBand: true });
  const headPt = wallRig.solveSkeleton(0).joints.head;
  const headR = wallRig.proportions.headRadius * wallRig.proportions.headScale3D;
  const thinWall = Mesh3D.box({
    width: 0.01,
    height: 1.5,
    depth: 1.5,
    position: [headPt[0] + headR + 0.02 + 0.005, headPt[1], headPt[2]],
    material: new Material3D({ shader: 'lambert', color: '#60A5FA' }),
  });
  wallVp.add3D(wallRig, thinWall);
  const wallItems = wallVp.collectSortedDrawItems(0);
  const isBlueWallFace = (it) => {
    if (it.kind !== 'face' || typeof it.fill !== 'string') return false;
    const m = /^rgb\(\s*(\d+),\s*(\d+),\s*(\d+)\s*\)$/.exec(it.fill);
    return Boolean(m && Number(m[3]) > Number(m[1]) + 40);
  };
  const wallIdx = wallItems.findIndex(isBlueWallFace);
  const faceItems = wallItems.filter((i) => Math.abs(i.layerBias - (wallRig.layerBias + 0.002)) < 1e-9);
  assert.ok(wallIdx >= 0 && faceItems.length > 0);
  for (const fi of faceItems) {
    assert.ok(wallItems.indexOf(fi) < wallIdx, 'thin wall 0.02 in front of head must occlude facial features');
  }

  // #11 & #14: fill: 'rgba(0,0,0,0)' emits zero head-sphere quads & unfilled disc while headband stays smooth ribbon; semi-transparent skips backing disc
  const alphaVp = new Viewport3D({ width: 1280, height: 720, camera3d: new Camera3D({ phi: Math.PI * 0.5, theta: 0, distance: 8, scalePx: 140 }) });
  alphaVp.add3D(new CharacterRig3D({ spaceBlend: 1, fill: 'rgba(0,0,0,0)', headShading: 'lambert', showAccentBand: true }));
  const zeroAlphaItems = alphaVp.collectSortedDrawItems(0);
  assert.equal(zeroAlphaItems.filter((i) => i.kind === 'face' && Math.abs(i.layerBias) < 1e-9).length, 0);
  assert.ok(zeroAlphaItems.filter((i) => i.kind === 'face' && Math.abs(i.layerBias - 0.001) < 1e-9).length >= 8);
  const zeroHeadDisc = zeroAlphaItems.find((i) => i.kind === 'point' && i.stroke !== null);
  assert.equal(zeroHeadDisc.fill, null);

  alphaVp.clear3D();
  alphaVp.add3D(new CharacterRig3D({ spaceBlend: 1, fill: 'rgba(255,255,255,0.5)', headShading: 'lambert', showAccentBand: true }));
  const semiItems = alphaVp.collectSortedDrawItems(0);
  const semiBacking = semiItems.filter((i) => i.kind === 'point' && i.fill === 'rgba(255,255,255,0.5)');
  assert.equal(semiBacking.length, 0, 'semi-transparent shaded sphere must skip backing fill to prevent double-compositing');
  const semiBandQuads = semiItems.filter((i) => i.kind === 'face' && i.fill === PALETTE.accentAmber);
  assert.ok(semiBandQuads.length >= 8, 'shaded headband must render as smooth front-facing quad strip');

  // #13 Right-handed _headAxes: det(up x fwd . right) === +1 for facing 1 and -1
  for (const facing of [1, -1]) {
    const sk = new CharacterRig3D({ facing, rotation: [0.3, -0.7, 0.5], spaceBlend: 1 }).solveSkeleton(0);
    const { up, forward, right } = sk._headAxes;
    const cross = [
      up[1] * forward[2] - up[2] * forward[1],
      up[2] * forward[0] - up[0] * forward[2],
      up[0] * forward[1] - up[1] * forward[0],
    ];
    assert.ok(Math.abs(vec3Dot(cross, right) - 1) < 1e-9, `expected det=+1 for facing=${facing}`);
  }
});

test('W13-M2 QA #9, #10, #12 & #15: fromStickCharacterRig overrides, VisualAuditor facing/twist/throw, spineTarget3d Rtorso & strict validators', () => {
  // #9 fromStickCharacterRig preserves explicit overrides, scaleX/Y, groundY & positionRotation
  const stick = new StickCharacterRig({
    id: 'src_stick',
    x: 60,
    y: 0,
    scaleX: 2.0,
    scaleY: 0.5,
    groundY: 120,
    facing: -1,
    characterFps: 12,
    expression: 'shocked',
    showExpression: false,
    stroke: '#111111',
    headFill: '#222222',
    accentColor: '#60A5FA',
    showAccentBand: true,
  });
  const mapped = CharacterRig3D.fromStickCharacterRig(stick, {
    positionRotation: Math.PI * 0.5,
    facing: 1,
    expression: 'proud',
    showExpression: true,
    characterFps: 24,
    stroke: '#FFFFFF',
    fill: '#333333',
    accentColor: '#EAB308',
    showAccentBand: false,
  });
  assert.equal(mapped.facing, 1);
  assert.equal(mapped.expression, 'proud');
  assert.equal(mapped.showExpression, true);
  assert.equal(mapped.characterFps, 24);
  assert.equal(mapped.stroke, '#FFFFFF');
  assert.equal(mapped.fill, '#333333');
  assert.equal(mapped.accentColor, '#EAB308');
  assert.equal(mapped.showAccentBand, false);
  assert.ok(Math.abs(mapped.scale - 1.0) < 1e-9, 'geometric mean of (2.0, 0.5) must be 1.0');
  assert.ok(Math.abs(mapped.groundZ - (-2.0)) < 1e-9, `expected groundZ=-2.0 from groundY=120, got ${mapped.groundZ}`);
  assert.ok(Math.abs(mapped.position[0]) < 1e-9 && Math.abs(mapped.position[1] - 1.0) < 1e-9, `positionRotation failed: ${JSON.stringify(mapped.position)}`);

  // #10 VisualAuditor detects facing flip, pure headTilt.twist, and rethrows evaluateAtTime errors
  const facingStage = new Stage();
  const facingVp = new Viewport3D({ width: 960, height: 540, camera3d: new Camera3D({ distance: 8 }) });
  facingVp.add3D(new CharacterRig3D({
    id: 'facing_flip_rig',
    spaceBlend: 1,
    pose: { torsoTilt: 0, headTilt: 0, shoulderL: 0, elbowL: 0, shoulderR: 0, elbowR: 0, hipL: 0, kneeL: 0, hipR: 0, kneeR: 0 },
    evaluateAtTime: (t) => ({ facing: Math.floor(t) % 2 === 0 ? 1 : -1 }),
  }));
  facingStage.add(facingVp);
  const facingTl = new Timeline({ fps: 60, duration: 4 });
  facingTl.registerRoot(facingStage.root);
  facingTl.bake();
  const facingMom = auditVisualMomentum(facingStage, facingTl, { sampleIntervalSec: 0.25, warnHoldSec: 1.5, errorHoldSec: 2.0 });
  assert.deepEqual(facingMom.violations.filter((v) => v.rule === 'visual-momentum'), []);

  const twistStage = new Stage();
  const twistVp = new Viewport3D({ width: 960, height: 540, camera3d: new Camera3D({ distance: 8 }) });
  twistVp.add3D(new CharacterRig3D({
    id: 'twist_rig',
    spaceBlend: 1,
    evaluateAtTime: (t) => ({ pose3d: { headTilt: { twist: Math.sin(t * 2) * 0.5 } } }),
  }));
  twistStage.add(twistVp);
  const twistTl = new Timeline({ fps: 60, duration: 4 });
  twistTl.registerRoot(twistStage.root);
  twistTl.bake();
  const twistMom = auditVisualMomentum(twistStage, twistTl, { sampleIntervalSec: 0.25, warnHoldSec: 1.5, errorHoldSec: 2.0 });
  assert.deepEqual(twistMom.violations.filter((v) => v.rule === 'visual-momentum'), []);

  const boomStage = new Stage();
  const boomVp = new Viewport3D({ width: 960, height: 540, camera3d: new Camera3D({ distance: 8 }) });
  boomVp.add3D(new CharacterRig3D({
    id: 'boom_rig',
    evaluateAtTime: () => { throw new Error('eval_boom'); },
  }));
  boomStage.add(boomVp);
  const boomTl = new Timeline({ fps: 60, duration: 2 });
  boomTl.registerRoot(boomStage.root);
  boomTl.bake();
  assert.throws(() => auditVisualMomentum(boomStage, boomTl, { sampleIntervalSec: 0.5, warnHoldSec: 1.0, errorHoldSec: 1.5 }), /eval_boom/);

  // #12 spineTarget3d rotates Rtorso with bent spine & keeps y===0 strictly flat at spaceBlend=0
  const sb0Spine = new CharacterRig3D({ spaceBlend: 0, spineTarget3d: [0.9, 1.2, 0.5] }).solveSkeleton(0);
  for (const [k, pt] of Object.entries(sb0Spine.joints)) {
    assert.ok(Math.abs(pt[1]) < 1e-12, `spineTarget3d leaked y=${pt[1]} on ${k} at spaceBlend=0`);
  }
  const sb1Spine = new CharacterRig3D({ spaceBlend: 1, spineTarget3d: [1.0, 0.4, 0.6] }).solveSkeleton(0);
  const torsoVec = vec3Sub(sb1Spine.joints.torso, sb1Spine.joints.pelvis);
  const shVec = vec3Sub(sb1Spine.joints.shoulderL, sb1Spine.joints.shoulderR);
  const tDotSh = vec3Dot(torsoVec, shVec) / (vec3Length(torsoVec) * vec3Length(shVec));
  assert.ok(Math.abs(tDotSh) < 1e-6, `shoulder crossbar must stay perpendicular to bent torso, got dot=${tDotSh}`);

  // #15 Strict validators, lateral alias & copy() freeze consistency
  assert.throws(() => rig2DToWorld3D([1, 2, 3]), RangeError);
  assert.throws(() => enforceJointConstraint3D('elbowL', { angle: null }), TypeError);
  assert.throws(() => enforceJointConstraint3D('elbowL', { abduction: null }), TypeError);
  assert.throws(() => enforceJointConstraint3D('elbowL', { lateral: null }), TypeError);
  assert.throws(() => enforceJointConstraint3D('elbowL', { twist: null }), TypeError);
  assert.throws(() => enforceJointConstraint3D('elbowL', 0, { rule: ['hinge'] }), TypeError);
  assert.throws(() => enforceJointConstraint3D('elbowL', 0, { rule: 'ball' }), RangeError);
  assert.throws(() => new CharacterRig3D({ evaluateAtTime: () => null }).solveSkeleton(0), TypeError);
  assert.throws(() => new CharacterRig3D({ evaluateAtTime: () => 'bad' }).solveSkeleton(0), TypeError);
  assert.throws(() => new CharacterRig3D({ evaluateAtTime: () => [] }).solveSkeleton(0), TypeError);
  assert.throws(() => new CharacterRig3D({ evaluateAtTime: () => ({ pose: null }) }).solveSkeleton(0), TypeError);
  assert.throws(() => new CharacterRig3D({ evaluateAtTime: () => ({ ikTargets3d: null }) }).solveSkeleton(0), TypeError);

  const latRig = new CharacterRig3D({ spaceBlend: 1 });
  latRig.setPose(null, { shoulderL: { lateral: 0.55 } });
  assert.ok(Math.abs(latRig.pose3d.shoulderL.abduction - 0.55) < 1e-9);
  const latEval = new CharacterRig3D({
    spaceBlend: 1,
    evaluateAtTime: () => ({ pose3d: { shoulderR: { lateral: 0.45 } } }),
  });
  assert.ok(Math.abs(latEval.solveSkeleton(0).pose3d.shoulderR.abduction - 0.45) < 1e-9);
  const origFreeze = Object.isFrozen(latRig.jointConstraints.elbowL);
  const copyFreeze = Object.isFrozen(latRig.copy().jointConstraints.elbowL);
  assert.equal(origFreeze, copyFreeze, 'copy() must preserve Object.freeze consistency on jointConstraints entries');
});

test('W13-M2 adversarial QA round-2 regressions: obtuse/vertical IK groundZ, chibi wall occlusion, grazing/top-down shadow, sceneFps setter, flat ribbon, semi-alpha facets/contrast & spaceBlend=0 twist audit', () => {
  // 1. solveTwoBoneIK3D obtuse l1 < l2 (phi + alpha > PI) & vertical uLen === 0 with groundZ
  const obtuseCases = [
    [[0, 0, 0.2], [0.05, 0, 0.5], 0.3, 0.8, [0, 0, -1]],
    [[0, 0, 0.1], [0, 0, 0.11], 0.3, 0.8, [1, 0, 0]],
    [[0, 0, 0.2], [0.2, 0, 0.5], 0.3, 0.8, [0, 0, -1]],
  ];
  for (const [root, target, l1, l2, pole] of obtuseCases) {
    const r = solveTwoBoneIK3D(root, target, l1, l2, pole, { groundZ: 0.0 });
    assert.ok(r.mid[2] >= -1e-6, `mid clipped below groundZ: ${r.mid[2]}`);
    assert.ok(r.end[2] >= -1e-6, `end clipped below groundZ: ${r.end[2]}`);
    assert.ok(Math.abs(dist3(r.mid, r.root) - l1) < 1e-6);
    assert.ok(Math.abs(dist3(r.end, r.mid) - l2) < 1e-6);
  }

  // 2. CCD simultaneous groundZ + maxAngleRad + consecutive zero-length links at 0,1 and end
  const zlStart = solveFabrikChain3D([[0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 1, 0], [0, 0, 0]], [0, -0.5, 0], {
    solver: 'ccd', maxIterations: 24, maxAngleRad: 0.45, groundZ: 0,
  });
  assert.ok(zlStart.points.every((p) => p[2] >= -1e-6));
  const zlEnd = solveFabrikChain3D([[0, 0, 0.5], [0, 1, 0.5], [0, 0, 0.5], [0, 0, 0.5]], [0, -0.5, -0.5], {
    solver: 'ccd', maxIterations: 24, maxAngleRad: 0.45, groundZ: 0,
  });
  assert.ok(zlEnd.points.every((p) => p[2] >= -1e-6));

  // 3. chibi_compact (large headRadiusWorld) stays strictly occluded behind 0.01 wall 0.02 in front
  const cCam = new Camera3D({ phi: Math.PI * 0.5, theta: 0, distance: 6, scalePx: 180 });
  const cVp = new Viewport3D({ width: 1280, height: 720, camera3d: cCam });
  const chibi = new CharacterRig3D({ archetype: 'chibi_compact', spaceBlend: 1, fill: '#27272A', headShading: 'lambert', showAccentBand: true });
  const hPt = chibi.solveSkeleton(0).joints.head;
  const hR = chibi.proportions.headRadius * chibi.proportions.headScale3D;
  const cWall = Mesh3D.box({
    width: 0.01, height: 1.5, depth: 1.5,
    position: [hPt[0] + hR + 0.02 + 0.005, hPt[1], hPt[2]],
    material: new Material3D({ shader: 'lambert', color: '#60A5FA' }),
  });
  cVp.add3D(chibi, cWall);
  const cItems = cVp.collectSortedDrawItems(0);
  const cWallIdx = cItems.findIndex((it) => {
    if (it.kind !== 'face' || typeof it.fill !== 'string') return false;
    const m = /^rgb\(\s*(\d+),\s*(\d+),\s*(\d+)\s*\)$/.exec(it.fill);
    return Boolean(m && Number(m[3]) > Number(m[1]) + 40);
  });
  const cFaceItems = cItems.filter((i) => Math.abs(i.layerBias - (chibi.layerBias + 0.002)) < 1e-9);
  assert.ok(cWallIdx >= 0 && cFaceItems.length > 0);
  assert.ok(cFaceItems.every((fi) => cItems.indexOf(fi) < cWallIdx), 'chibi eyes/brows must stay behind 0.02 wall');

  // 4. Shadow sorts above floor slab at grazing phi=0.49*PI AND below co-located foot at top-down phi=0.05*PI
  for (const phiMul of [0.05, 0.49]) {
    const sVp = new Viewport3D({
      width: 720, height: 620,
      camera3d: new Camera3D({ phi: Math.PI * phiMul, theta: -Math.PI * 0.42, distance: 6.2, scalePx: 145 }),
    });
    const slab = Mesh3D.box({
      width: 3.4, height: 3.4, depth: 0.12, position: [0, 0, -0.06],
      material: new Material3D({ shader: 'lambert', color: '#60A5FA' }),
    });
    const sRig = new CharacterRig3D({ spaceBlend: 1, position: [0, 0, 1.367], groundZ: 0, showShadow: true });
    sVp.add3D(slab, sRig);
    const items = sVp.collectSortedDrawItems(0);
    const shadowItem = items.find((i) => i.kind === 'face' && i.fill === 'rgba(0, 0, 0, 0.35)');
    assert.ok(shadowItem && shadowItem.layerBias > 0 && shadowItem.layerBias <= 0.002);
    const topSlabFace = items.find((i) => i.kind === 'face' && i.fill && i.fill.startsWith('rgb(') && Math.abs(i.depth - shadowItem.depth) < 0.05);
    if (topSlabFace) {
      assert.ok(items.indexOf(shadowItem) > items.indexOf(topSlabFace), `shadow must sit over floor slab at phi=${phiMul}*PI`);
    }
    if (phiMul === 0.05) {
      const footItems = items.filter((i) => Math.abs(i.layerBias - 0.0015) < 1e-9);
      assert.ok(footItems.every((fi) => items.indexOf(fi) > items.indexOf(shadowItem)), 'feet must draw over shadow at top-down phi=0.05*PI');
    }
  }

  // 5. Explicit rig.sceneFps mutation overrides stale _lastSceneFps for getSocketWorld3D
  const fpsMutRig = new CharacterRig3D({ characterFps: 24, sceneFps: 30, evaluateAtTime: (t) => ({ position: [t, 0, 0] }) });
  const fpsMutStage = new Stage({ fps: 60 });
  const fpsMutVp = new Viewport3D({ width: 960, height: 540, camera3d: new Camera3D({ distance: 8 }) });
  fpsMutVp.add3D(fpsMutRig);
  fpsMutStage.add(fpsMutVp);
  fpsMutVp.collectSortedDrawItems(0);
  fpsMutRig.sceneFps = 24;
  assert.ok(Math.abs(fpsMutRig.getSocketWorld3D('pelvis', 1 / 24)[0] - 1 / 24) < 1e-9);
  assert.throws(() => { fpsMutRig.sceneFps = 0; }, RangeError);

  // 6. flat headShading + showAccentBand at spaceBlend=1 emits smooth quad-strip ribbon (zero butt segments)
  const flatVp = new Viewport3D({ width: 640, height: 480, camera3d: new Camera3D({ phi: Math.PI * 0.45, theta: -0.35, distance: 3.2, scalePx: 300, target: [0, 0, 1.35] }) });
  flatVp.add3D(new CharacterRig3D({ spaceBlend: 1, headShading: 'flat', showAccentBand: true, accentColor: '#EAB308', fill: '#27272A' }));
  const flatItems = flatVp.collectSortedDrawItems(0);
  assert.ok(flatItems.filter((i) => i.kind === 'face' && i.fill === '#EAB308').length >= 8, 'flat headband must render quad ribbon at spaceBlend=1');
  assert.equal(flatItems.filter((i) => i.kind === 'segment' && i.stroke === '#EAB308' && i.lineCap === 'butt').length, 0);

  // 7. Semi-transparent shaded head emits stroke:null on facets & picks crisp #FFFFFF expression over #060608
  const semiVp = new Viewport3D({ width: 640, height: 480, camera3d: new Camera3D({ phi: Math.PI * 0.5, theta: 0, distance: 5, scalePx: 180 }) });
  const semiRig = new CharacterRig3D({ spaceBlend: 1, fill: 'rgba(255,255,255,0.5)', headShading: 'toon', stroke: '#FFFFFF' });
  semiVp.add3D(semiRig);
  const semiItems = semiVp.collectSortedDrawItems(0);
  const semiHeadQuads = semiItems.filter((i) => i.kind === 'face');
  assert.ok(semiHeadQuads.length >= 20);
  assert.ok(semiHeadQuads.every((q) => q.stroke === null && q.strokeWidth === 0), 'semi-transparent head facets must avoid double-alpha strokes');
  const semiEyes = semiItems.filter((i) => i.kind === 'point' && i.stroke === null && Math.abs(i.layerBias - (semiRig.layerBias + 0.002)) < 1e-9);
  assert.ok(semiEyes.length === 2 && semiEyes.every((e) => e.fill === '#FFFFFF'), 'semi-transparent white over Obsidian dark must select high-contrast #FFFFFF expression');

  // 8. Invisible pose3d twist animation at spaceBlend=0 must still be flagged as static by VisualAuditor
  const sb0Stage = new Stage();
  const sb0Vp = new Viewport3D({ width: 960, height: 540, camera3d: new Camera3D({ distance: 8 }) });
  sb0Vp.add3D(new CharacterRig3D({
    id: 'sb0_twist_static',
    spaceBlend: 0,
    evaluateAtTime: (t) => ({ pose3d: { headTilt: { twist: Math.sin(t * 2) * 0.5 } } }),
  }));
  sb0Stage.add(sb0Vp);
  const sb0Tl = new Timeline({ fps: 60, duration: 4 });
  sb0Tl.registerRoot(sb0Stage.root);
  sb0Tl.bake();
  const sb0Mom = auditVisualMomentum(sb0Stage, sb0Tl, { sampleIntervalSec: 0.25, warnHoldSec: 1.5, errorHoldSec: 2.0 });
  assert.ok(sb0Mom.violations.some((v) => v.rule === 'visual-momentum' && v.severity === 'error'));
});

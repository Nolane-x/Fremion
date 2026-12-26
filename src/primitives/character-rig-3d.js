/**
 * Unified 2D+3D Character Rig (`CharacterRig3D`) — Wave 13 Milestone 2 (`W13-M2` / `ADR-068`)
 *
 * - 100% browser-safe pure JS ESM (zero Node built-ins, studio, render, WebGL, or canvas filter).
 * - Strictly integer-frame deterministic (zero unseeded randomness, wall-clock timers, or global counters).
 * - Right-handed Z-up `Camera3D` coordinate bridge matching `StickCharacterRig` (`x3 = x2 * s, y3 = depthY * s, z3 = -y2 * s`).
 * - Smooth `spaceBlend ∈ [0, 1]` morph from flat 2D Alan Becker profile (`0`) to volumetric 3D actor (`1`)
 *   with exact constant bone lengths across all blend values.
 * - Anatomical 3D joint constraint engine (`hinge`, `ball` elliptical cone + swing-twist, `spine` coupled limits)
 *   numerically aligned with `HARD_JOINT_LIMITS` / `DEFAULT_JOINT_CONSTRAINTS`.
 * - Exact clamped analytical 3D 2-bone law-of-cosines IK (`solveTwoBoneIK3D`) and bounded multi-link
 *   `FABRIK` / `CCD` chain solver (`solveFabrikChain3D`).
 * - Seamless `CharacterRig3D.collectDrawItems(renderCtx, out)` (called by `Viewport3D.collectSortedDrawItems`)
 *   Painter's-sort interleaving with `Mesh3D` props and `Viewport3D.pinNodeTo3D` socket tracking across all 16 `STICK_PROP_SOCKETS`.
 */

import { PALETTE } from '../core/palette.js';
import { clamp, lerp } from '../core/easing.js';
import {
  normalizeVec3,
  vec3Add,
  vec3Sub,
  vec3Scale,
  vec3Dot,
  vec3Cross,
  vec3Length,
  vec3Normalize,
  mat3Mul,
  mat3MulVec3,
  mat3Transpose,
  parseCssColor3D,
  shadeColor3D,
} from './camera-3d.js';
import {
  STICK_POSE_BONE_KEYS,
  STICK_PROP_SOCKETS,
  STICK_POSES,
} from './stick-character-rig.js';
import {
  VALID_CHARACTER_FPS,
  CHARACTER_EXPRESSIONS,
  quantizeCharacterFrame,
  validateCharacterFps,
  validateCharacterExpression,
} from './stick-kinematics.js';

// ============================================================================
// Frozen Constants & Anatomical Limits (Collision-Free Barrel Exports)
// ============================================================================

export const RIG_ARCHETYPE_NAMES = Object.freeze([
  'classic_stick',
  'athletic_hero',
  'chibi_compact',
]);

export const RIG_ARCHETYPES = Object.freeze({
  classic_stick: Object.freeze({
    torsoLen: 56 / 60,
    neckLen: 8 / 60,
    headRadius: 18 / 60,
    upperArmLen: 34 / 60,
    forearmLen: 32 / 60,
    thighLen: 42 / 60,
    shinLen: 40 / 60,
    shoulderWidth3D: 0.48,
    hipWidth3D: 0.28,
    limbRadius: 0.052,
    headScale3D: 1.0,
    footLen: 0.20,
  }),
  athletic_hero: Object.freeze({
    torsoLen: 1.04,
    neckLen: 0.14,
    headRadius: 0.27,
    upperArmLen: 0.64,
    forearmLen: 0.60,
    thighLen: 0.78,
    shinLen: 0.74,
    shoulderWidth3D: 0.68,
    hipWidth3D: 0.36,
    limbRadius: 0.068,
    headScale3D: 1.02,
    footLen: 0.26,
  }),
  chibi_compact: Object.freeze({
    torsoLen: 0.66,
    neckLen: 0.08,
    headRadius: 0.44,
    upperArmLen: 0.40,
    forearmLen: 0.36,
    thighLen: 0.44,
    shinLen: 0.40,
    shoulderWidth3D: 0.38,
    hipWidth3D: 0.26,
    limbRadius: 0.058,
    headScale3D: 1.08,
    footLen: 0.18,
  }),
});

export const JOINT_CONSTRAINT_RULES_3D = Object.freeze(['hinge', 'ball', 'spine']);

export const CHARACTER_RIG_3D_SHADING = Object.freeze(['flat', 'lambert', 'toon']);

// Numerically aligned with `HARD_JOINT_LIMITS` in `src/studio/w12/sidecars/motion-sidecar.js`
// (duplicated locally because `src/primitives/*` must never statically import `src/studio/*`).
export const HARD_JOINT_LIMITS_3D = Object.freeze({
  torsoTilt: Object.freeze({
    minAngle: -1.8, maxAngle: 1.8, abductionMin: -1.1, abductionMax: 1.1, twistLimit: 0.8, rule: 'spine', coneX: 1.8, coneZ: 1.1,
  }),
  headTilt: Object.freeze({
    minAngle: -1.5, maxAngle: 1.5, abductionMin: -1.1, abductionMax: 1.1, twistLimit: 1.1, rule: 'spine', coneX: 1.5, coneZ: 1.1,
  }),
  shoulderL: Object.freeze({
    minAngle: -Math.PI, maxAngle: Math.PI, abductionMin: -Math.PI, abductionMax: Math.PI, twistLimit: 1.8, rule: 'ball', coneX: Math.PI, coneZ: Math.PI,
  }),
  elbowL: Object.freeze({
    minAngle: -0.1, maxAngle: 2.75, abductionMin: 0, abductionMax: 0, twistLimit: 0.9, rule: 'hinge', coneX: 0, coneZ: 0,
  }),
  shoulderR: Object.freeze({
    minAngle: -Math.PI, maxAngle: Math.PI, abductionMin: -Math.PI, abductionMax: Math.PI, twistLimit: 1.8, rule: 'ball', coneX: Math.PI, coneZ: Math.PI,
  }),
  elbowR: Object.freeze({
    minAngle: -0.1, maxAngle: 2.75, abductionMin: 0, abductionMax: 0, twistLimit: 0.9, rule: 'hinge', coneX: 0, coneZ: 0,
  }),
  hipL: Object.freeze({
    minAngle: -2.6, maxAngle: 2.6, abductionMin: -1.6, abductionMax: 1.6, twistLimit: 1.2, rule: 'ball', coneX: 2.6, coneZ: 1.6,
  }),
  kneeL: Object.freeze({
    minAngle: -0.1, maxAngle: 2.75, abductionMin: 0, abductionMax: 0, twistLimit: 0.6, rule: 'hinge', coneX: 0, coneZ: 0,
  }),
  hipR: Object.freeze({
    minAngle: -2.6, maxAngle: 2.6, abductionMin: -1.6, abductionMax: 1.6, twistLimit: 1.2, rule: 'ball', coneX: 2.6, coneZ: 1.6,
  }),
  kneeR: Object.freeze({
    minAngle: -0.1, maxAngle: 2.75, abductionMin: 0, abductionMax: 0, twistLimit: 0.6, rule: 'hinge', coneX: 0, coneZ: 0,
  }),
});

// Numerically aligned with `DEFAULT_JOINT_CONSTRAINTS` in `src/studio/w12/sidecars/motion-sidecar.js`.
export const DEFAULT_JOINT_CONSTRAINTS_3D = Object.freeze({
  torsoTilt: Object.freeze({
    minAngle: -1.1, maxAngle: 1.2, abductionMin: -0.6, abductionMax: 0.6, twistLimit: 0.4, rule: 'spine', coneX: 1.2, coneZ: 0.6,
  }),
  headTilt: Object.freeze({
    minAngle: -0.9, maxAngle: 0.9, abductionMin: -0.65, abductionMax: 0.65, twistLimit: 0.6, rule: 'spine', coneX: 0.9, coneZ: 0.65,
  }),
  shoulderL: Object.freeze({
    minAngle: -2.6, maxAngle: 2.9, abductionMin: -0.6, abductionMax: 2.6, twistLimit: 1.2, rule: 'ball', coneX: 2.9, coneZ: 2.6,
  }),
  elbowL: Object.freeze({
    minAngle: 0.0, maxAngle: 2.55, abductionMin: 0, abductionMax: 0, twistLimit: 0.5, rule: 'hinge', coneX: 0, coneZ: 0,
  }),
  shoulderR: Object.freeze({
    minAngle: -2.6, maxAngle: 2.9, abductionMin: -0.6, abductionMax: 2.6, twistLimit: 1.2, rule: 'ball', coneX: 2.9, coneZ: 2.6,
  }),
  elbowR: Object.freeze({
    minAngle: 0.0, maxAngle: 2.55, abductionMin: 0, abductionMax: 0, twistLimit: 0.5, rule: 'hinge', coneX: 0, coneZ: 0,
  }),
  hipL: Object.freeze({
    minAngle: -1.8, maxAngle: 2.0, abductionMin: -0.7, abductionMax: 1.2, twistLimit: 0.7, rule: 'ball', coneX: 2.0, coneZ: 1.2,
  }),
  kneeL: Object.freeze({
    minAngle: 0.0, maxAngle: 2.55, abductionMin: 0, abductionMax: 0, twistLimit: 0.35, rule: 'hinge', coneX: 0, coneZ: 0,
  }),
  hipR: Object.freeze({
    minAngle: -1.8, maxAngle: 2.0, abductionMin: -0.7, abductionMax: 1.2, twistLimit: 0.7, rule: 'ball', coneX: 2.0, coneZ: 1.2,
  }),
  kneeR: Object.freeze({
    minAngle: 0.0, maxAngle: 2.55, abductionMin: 0, abductionMax: 0, twistLimit: 0.35, rule: 'hinge', coneX: 0, coneZ: 0,
  }),
});

const BONE_KEY_SET = new Set(STICK_POSE_BONE_KEYS);
const SOCKET_SET = new Set(STICK_PROP_SOCKETS);
const RULE_SET = new Set(JOINT_CONSTRAINT_RULES_3D);
const ALLOWED_RULES_BY_HARD_RULE = Object.freeze({
  hinge: new Set(['hinge']),
  ball: new Set(['ball', 'hinge']),
  spine: new Set(['spine', 'ball']),
});
const SHADING_SET = new Set(CHARACTER_RIG_3D_SHADING);
const IK_LIMBS = Object.freeze(['handL', 'handR', 'footL', 'footR']);
const IK_LIMB_SET = new Set(IK_LIMBS);
const VALID_CHAIN_SOLVERS = new Set(['fabrik', 'ccd']);
const PROPORTION_KEYS = Object.freeze([
  'torsoLen', 'neckLen', 'headRadius',
  'upperArmLen', 'forearmLen', 'thighLen', 'shinLen',
  'shoulderWidth3D', 'hipWidth3D', 'limbRadius',
  'headScale3D', 'footLen',
]);

// ============================================================================
// Pure Validation & Math Helpers
// ============================================================================

function normZero(v) {
  return Object.is(v, -0) || Math.abs(v) < 1e-15 ? 0 : v;
}

function assertFinite(val, label) {
  if (typeof val !== 'number') {
    throw new TypeError(`${label} must be a number, got ${val === null ? 'null' : typeof val}`);
  }
  if (!Number.isFinite(val)) {
    throw new RangeError(`${label} must be a finite number, got ${val}`);
  }
  return normZero(val);
}

function assertPositiveFinite(val, label) {
  const n = assertFinite(val, label);
  if (n <= 0) {
    throw new RangeError(`${label} must be > 0, got ${val}`);
  }
  return n;
}

function assertNonNegFinite(val, label) {
  const n = assertFinite(val, label);
  if (n < 0) {
    throw new RangeError(`${label} must be >= 0, got ${val}`);
  }
  return n;
}

function assertUnitInterval(val, label) {
  const n = assertFinite(val, label);
  if (n < 0 || n > 1) {
    throw new RangeError(`${label} must be in [0, 1], got ${val}`);
  }
  return n;
}

function assertIntRange(val, min, max, label) {
  if (typeof val !== 'number' || !Number.isInteger(val) || val < min || val > max) {
    throw new RangeError(`${label} must be an integer in [${min}, ${max}], got ${val}`);
  }
  return val;
}

function normalizePt2(pt, label = 'pt2') {
  if (!pt || typeof pt !== 'object') {
    throw new TypeError(`${label} must be a { x, y } object or [x, y] array`);
  }
  if (Array.isArray(pt) || ArrayBuffer.isView(pt)) {
    if (pt.length !== 2) {
      throw new RangeError(`${label} array must have length 2, got ${pt.length}`);
    }
    return {
      x: assertFinite(pt[0], `${label}[0]`),
      y: assertFinite(pt[1], `${label}[1]`),
    };
  }
  return {
    x: assertFinite(pt.x, `${label}.x`),
    y: assertFinite(pt.y, `${label}.y`),
  };
}

function normalizeRotation3(rot, label = 'rotation') {
  if (rot === undefined || rot === null) return [0, 0, 0];
  if (typeof rot === 'number') {
    return [0, assertFinite(rot, `${label} (yaw)`), 0];
  }
  return normalizeVec3(rot, label);
}

function rotX(a) {
  const c = Math.cos(a);
  const s = Math.sin(a);
  return [
    [1, 0, 0],
    [0, c, -s],
    [0, s, c],
  ];
}

function rotY(a) {
  const c = Math.cos(a);
  const s = Math.sin(a);
  return [
    [c, 0, s],
    [0, 1, 0],
    [-s, 0, c],
  ];
}

function rotZ(a) {
  const c = Math.cos(a);
  const s = Math.sin(a);
  return [
    [c, -s, 0],
    [s, c, 0],
    [0, 0, 1],
  ];
}

/**
 * Orthonormal rotation matrix for `[pitch, yaw, roll]` using `Rz(yaw) * Ry(roll) * Rx(pitch)`.
 * In Z-up world coordinates, numeric yaw rotates cleanly around the vertical `+Z` axis.
 */
function buildEulerMat3(rot) {
  const [pitch, yaw, roll] = normalizeRotation3(rot, 'rotation');
  if (pitch === 0 && yaw === 0 && roll === 0) {
    return [
      [1, 0, 0],
      [0, 1, 0],
      [0, 0, 1],
    ];
  }
  return mat3Mul(rotZ(yaw), mat3Mul(rotY(roll), rotX(pitch)));
}

function rotateVectorByAxisAngle(v, axisUnit, angle) {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const kDotV = vec3Dot(axisUnit, v);
  const kCrossV = vec3Cross(axisUnit, v);
  return [
    normZero(v[0] * c + kCrossV[0] * s + axisUnit[0] * kDotV * (1 - c)),
    normZero(v[1] * c + kCrossV[1] * s + axisUnit[1] * kDotV * (1 - c)),
    normZero(v[2] * c + kCrossV[2] * s + axisUnit[2] * kDotV * (1 - c)),
  ];
}

function deterministicOrthoAxis(u) {
  const ref = Math.abs(u[2]) < 0.9 ? [0, 0, 1] : [0, 1, 0];
  const cross = vec3Cross(u, ref);
  const len = Math.hypot(cross[0], cross[1], cross[2]);
  if (len > 1e-12) {
    return [cross[0] / len, cross[1] / len, cross[2] / len];
  }
  const alt = vec3Cross(u, [1, 0, 0]);
  const aLen = Math.hypot(alt[0], alt[1], alt[2]);
  return aLen > 1e-12 ? [alt[0] / aLen, alt[1] / aLen, alt[2] / aLen] : [0, 1, 0];
}

function clampDirectionCone(prevDir, nextDir, maxAngleRad) {
  if (maxAngleRad === null || maxAngleRad === undefined || maxAngleRad >= Math.PI - 1e-12) {
    return nextDir;
  }
  const d = clamp(vec3Dot(prevDir, nextDir), -1, 1);
  const ang = Math.acos(d);
  if (ang <= maxAngleRad) return nextDir;
  const cross = vec3Cross(prevDir, nextDir);
  const cLen = Math.hypot(cross[0], cross[1], cross[2]);
  const axis = cLen > 1e-12
    ? [cross[0] / cLen, cross[1] / cLen, cross[2] / cLen]
    : deterministicOrthoAxis(prevDir);
  return vec3Normalize(rotateVectorByAxisAngle(prevDir, axis, maxAngleRad));
}

function slerpVec3(a, b, t, fallbackAxis = null) {
  const ua = vec3Normalize(a);
  const ub = vec3Normalize(b);
  const u = clamp(t, 0, 1);
  if (u <= 1e-6) return ua;
  if (u >= 1 - 1e-6) return ub;
  const dot = clamp(vec3Dot(ua, ub), -1, 1);
  if (dot > 1 - 1e-6) {
    return vec3Normalize([lerp(ua[0], ub[0], u), lerp(ua[1], ub[1], u), lerp(ua[2], ub[2], u)]);
  }
  if (dot < -1 + 1e-6) {
    const axis = fallbackAxis && vec3Length(fallbackAxis) > 1e-6
      ? vec3Normalize(fallbackAxis)
      : deterministicOrthoAxis(ua);
    return vec3Normalize(rotateVectorByAxisAngle(ua, axis, Math.PI * u));
  }
  const omega = Math.acos(dot);
  const sinOmega = Math.sin(omega);
  const wa = Math.sin((1 - u) * omega) / sinOmega;
  const wb = Math.sin(u * omega) / sinOmega;
  return vec3Normalize([
    ua[0] * wa + ub[0] * wb,
    ua[1] * wa + ub[1] * wb,
    ua[2] * wa + ub[2] * wb,
  ]);
}

function deflectDirAboveGround(rootZ, dir, segLen, groundZ) {
  if (groundZ === null || rootZ + dir[2] * segLen >= groundZ - 1e-12) {
    return { dir, deflected: false };
  }
  const minDz = (groundZ - rootZ) / segLen;
  if (minDz >= 1) {
    return { dir: [0, 0, 1], deflected: true };
  }
  const clampedDz = Math.max(-1, minDz);
  const targetHoriz = Math.sqrt(Math.max(0, 1 - clampedDz * clampedDz));
  const hLen = Math.hypot(dir[0], dir[1]);
  if (hLen > 1e-12) {
    return {
      dir: [normZero((dir[0] / hLen) * targetHoriz), normZero((dir[1] / hLen) * targetHoriz), normZero(clampedDz)],
      deflected: true,
    };
  }
  return { dir: [normZero(targetHoriz), 0, normZero(clampedDz)], deflected: true };
}

function isLightCssColor(color) {
  const c = parseCssColor3D(color);
  const bg = parseCssColor3D(PALETTE.bg);
  const a = clamp(c.a, 0, 1);
  const r = c.r * a + bg.r * (1 - a);
  const g = c.g * a + bg.g * (1 - a);
  const b = c.b * a + bg.b * (1 - a);
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return lum >= 160;
}

function formatRgbCss(r, g, b, a = 1) {
  const ri = clamp(Math.round(r), 0, 255);
  const gi = clamp(Math.round(g), 0, 255);
  const bi = clamp(Math.round(b), 0, 255);
  if (a >= 0.999) return `rgb(${ri}, ${gi}, ${bi})`;
  return `rgba(${ri}, ${gi}, ${bi}, ${Number(clamp(a, 0, 1).toFixed(4))})`;
}

function blendColorCss(colA, colB, t) {
  const a = parseCssColor3D(colA);
  const b = parseCssColor3D(colB);
  const u = clamp(t, 0, 1);
  return formatRgbCss(lerp(a.r, b.r, u), lerp(a.g, b.g, u), lerp(a.b, b.b, u), lerp(a.a, b.a, u));
}

function quantizeToonColor(baseColor, normal, viewDir, lightDir, ambient = 0.36, bands = 4, alpha = 1) {
  const base = parseCssColor3D(baseColor);
  let nx = normal[0];
  let ny = normal[1];
  let nz = normal[2];
  const nLen = Math.hypot(nx, ny, nz);
  if (nLen > 1e-12) {
    nx /= nLen;
    ny /= nLen;
    nz /= nLen;
  } else {
    nx = 0;
    ny = 0;
    nz = 1;
  }
  const ndotv = nx * viewDir[0] + ny * viewDir[1] + nz * viewDir[2];
  if (ndotv < 0) {
    nx = -nx;
    ny = -ny;
    nz = -nz;
  }
  const diff = Math.max(0, nx * lightDir[0] + ny * lightDir[1] + nz * lightDir[2]);
  const q = Math.floor(clamp(diff, 0, 0.999999) * bands) / (bands - 1);
  const intensity = clamp(ambient + (1 - ambient) * q, 0.22, 1.05);
  return formatRgbCss(base.r * intensity, base.g * intensity, base.b * intensity, base.a * alpha);
}

// ============================================================================
// 1. Right-Handed 2D <-> 3D Coordinate Bridge
// ============================================================================

/**
 * Map a 2D `StickCharacterRig` coordinate `(x, y)` + `depthY` into `Camera3D` right-handed Z-up world space:
 * `local = [x2 * scale, depthY * scale, -y2 * scale]`, then `world = origin3d + R(rotation) * local`.
 */
export function rig2DToWorld3D(pt2, opts = {}) {
  const p = normalizePt2(pt2, 'rig2DToWorld3D.pt2');
  if (opts !== undefined && opts !== null && (typeof opts !== 'object' || Array.isArray(opts))) {
    throw new TypeError('rig2DToWorld3D opts must be a plain object');
  }
  const o = opts ?? {};
  const depthY = o.depthY !== undefined ? assertFinite(o.depthY, 'rig2DToWorld3D.depthY') : 0;
  const scale = o.scale !== undefined ? assertPositiveFinite(o.scale, 'rig2DToWorld3D.scale') : 1;
  const origin3d = o.origin3d !== undefined ? normalizeVec3(o.origin3d, 'rig2DToWorld3D.origin3d') : [0, 0, 0];
  const R = buildEulerMat3(o.rotation);
  const local = [p.x * scale, depthY * scale, -p.y * scale];
  const rotated = mat3MulVec3(R, local);
  return [
    normZero(origin3d[0] + rotated[0]),
    normZero(origin3d[1] + rotated[1]),
    normZero(origin3d[2] + rotated[2]),
  ];
}

/**
 * Exact inverse of `rig2DToWorld3D`, mapping a `Camera3D` world point back to `{ x, y, depthY }`.
 */
export function world3DToRig2D(pt3, opts = {}) {
  const w = normalizeVec3(pt3, 'world3DToRig2D.pt3');
  if (opts !== undefined && opts !== null && (typeof opts !== 'object' || Array.isArray(opts))) {
    throw new TypeError('world3DToRig2D opts must be a plain object');
  }
  const o = opts ?? {};
  const scale = o.scale !== undefined ? assertPositiveFinite(o.scale, 'world3DToRig2D.scale') : 1;
  const origin3d = o.origin3d !== undefined ? normalizeVec3(o.origin3d, 'world3DToRig2D.origin3d') : [0, 0, 0];
  const R = buildEulerMat3(o.rotation);
  const invR = mat3Transpose(R);
  const delta = [w[0] - origin3d[0], w[1] - origin3d[1], w[2] - origin3d[2]];
  const local = mat3MulVec3(invR, delta);
  return {
    x: normZero(local[0] / scale),
    y: normZero(-local[2] / scale),
    depthY: normZero(local[1] / scale),
  };
}

// ============================================================================
// 2. Anatomical 3D Joint Constraint Engine
// ============================================================================

function mergeSingleConstraint(boneKey, customConstraint) {
  const hard = HARD_JOINT_LIMITS_3D[boneKey];
  const def = DEFAULT_JOINT_CONSTRAINTS_3D[boneKey];
  if (customConstraint === undefined || customConstraint === null) {
    return { ...def };
  }
  if (typeof customConstraint !== 'object' || Array.isArray(customConstraint)) {
    throw new TypeError(`Joint constraint for "${boneKey}" must be a plain object`);
  }
  let rule = def.rule;
  if (customConstraint.rule !== undefined) {
    if (typeof customConstraint.rule !== 'string') {
      throw new TypeError(
        `Joint constraint rule for "${boneKey}" must be a string, got ${Array.isArray(customConstraint.rule) ? 'Array' : typeof customConstraint.rule}`,
      );
    }
    rule = customConstraint.rule.normalize('NFC').trim();
  }
  if (!RULE_SET.has(rule)) {
    throw new RangeError(
      `Unknown joint constraint rule "${rule}" for "${boneKey}"; expected one of: ${JOINT_CONSTRAINT_RULES_3D.join(', ')}`,
    );
  }
  const allowedRules = ALLOWED_RULES_BY_HARD_RULE[hard.rule];
  if (allowedRules && !allowedRules.has(rule)) {
    throw new RangeError(
      `Joint constraint rule "${rule}" is incompatible with "${boneKey}" (${hard.rule}); allowed: ${[...allowedRules].join(', ')}`,
    );
  }
  const rawMin = customConstraint.minAngle !== undefined
    ? assertFinite(customConstraint.minAngle, `constraint.${boneKey}.minAngle`)
    : def.minAngle;
  const rawMax = customConstraint.maxAngle !== undefined
    ? assertFinite(customConstraint.maxAngle, `constraint.${boneKey}.maxAngle`)
    : def.maxAngle;
  if (rawMin > rawMax) {
    throw new RangeError(`constraint.${boneKey}.minAngle (${rawMin}) must be <= maxAngle (${rawMax})`);
  }
  const minAngle = clamp(rawMin, hard.minAngle, hard.maxAngle);
  const maxAngle = clamp(rawMax, hard.minAngle, hard.maxAngle);

  const rawAbdMin = customConstraint.abductionMin !== undefined
    ? assertFinite(customConstraint.abductionMin, `constraint.${boneKey}.abductionMin`)
    : def.abductionMin;
  const rawAbdMax = customConstraint.abductionMax !== undefined
    ? assertFinite(customConstraint.abductionMax, `constraint.${boneKey}.abductionMax`)
    : def.abductionMax;
  if (rawAbdMin > rawAbdMax) {
    throw new RangeError(`constraint.${boneKey}.abductionMin (${rawAbdMin}) must be <= abductionMax (${rawAbdMax})`);
  }
  const abductionMin = clamp(rawAbdMin, hard.abductionMin, hard.abductionMax);
  const abductionMax = clamp(rawAbdMax, hard.abductionMin, hard.abductionMax);

  const rawTwist = customConstraint.twistLimit !== undefined
    ? assertNonNegFinite(customConstraint.twistLimit, `constraint.${boneKey}.twistLimit`)
    : def.twistLimit;
  const twistLimit = Math.min(hard.twistLimit, rawTwist);

  const rawConeX = customConstraint.coneX !== undefined
    ? assertNonNegFinite(customConstraint.coneX, `constraint.${boneKey}.coneX`)
    : def.coneX;
  const rawConeZ = customConstraint.coneZ !== undefined
    ? assertNonNegFinite(customConstraint.coneZ, `constraint.${boneKey}.coneZ`)
    : def.coneZ;
  const coneX = hard.coneX > 0 ? Math.min(hard.coneX, rawConeX) : 0;
  const coneZ = hard.coneZ > 0 ? Math.min(hard.coneZ, rawConeZ) : 0;

  return {
    minAngle,
    maxAngle,
    abductionMin,
    abductionMax,
    twistLimit,
    rule,
    coneX,
    coneZ,
  };
}

/**
 * Enforce anatomical 3D joint limits for one bone (`hinge`, `ball`, or `spine`).
 * Never mutates input objects; throws `TypeError` / `RangeError` loudly on invalid inputs.
 */
export function enforceJointConstraint3D(boneKey, angles, constraint = null) {
  if (typeof boneKey !== 'string' || !BONE_KEY_SET.has(boneKey)) {
    throw new RangeError(
      `Unknown boneKey "${String(boneKey)}"; expected one of: ${STICK_POSE_BONE_KEYS.join(', ')}`,
    );
  }
  const c = mergeSingleConstraint(boneKey, constraint);

  let angle;
  let abduction = 0;
  let twist = 0;
  if (typeof angles === 'number') {
    angle = assertFinite(angles, `angles.${boneKey}`);
  } else if (angles && typeof angles === 'object' && !Array.isArray(angles)) {
    const rawAngle = angles.angle !== undefined ? angles.angle : (angles.flexion !== undefined ? angles.flexion : 0);
    const rawAbd = angles.abduction !== undefined ? angles.abduction : (angles.lateral !== undefined ? angles.lateral : 0);
    const rawTwist = angles.twist !== undefined ? angles.twist : 0;
    angle = assertFinite(rawAngle, `angles.${boneKey}.angle`);
    abduction = assertFinite(rawAbd, `angles.${boneKey}.abduction`);
    twist = assertFinite(rawTwist, `angles.${boneKey}.twist`);
  } else {
    throw new TypeError(`enforceJointConstraint3D angles for "${boneKey}" must be a finite number or plain object`);
  }

  if (c.rule === 'hinge') {
    return {
      angle: normZero(clamp(angle, c.minAngle, c.maxAngle)),
      abduction: 0,
      twist: normZero(clamp(twist, -c.twistLimit, c.twistLimit)),
    };
  }

  let sx = clamp(angle, c.minAngle, c.maxAngle);
  let sz = clamp(abduction, c.abductionMin, c.abductionMax);

  if (c.coneX > 0 && c.coneZ > 0) {
    const ex = sx / c.coneX;
    const ez = sz / c.coneZ;
    const ellipse = ex * ex + ez * ez;
    if (ellipse > 1) {
      const inv = 1 / Math.sqrt(ellipse);
      sx *= inv;
      sz *= inv;
    }
  } else if (c.rule === 'ball' || c.rule === 'spine') {
    sx = c.coneX === 0 ? 0 : clamp(sx, -c.coneX, c.coneX);
    sz = c.coneZ === 0 ? 0 : clamp(sz, -c.coneZ, c.coneZ);
  }

  let effTwistLimit = c.twistLimit;
  if (c.rule === 'spine' && (c.coneX > 0 || c.coneZ > 0)) {
    const rx = c.coneX > 0 ? sx / c.coneX : 0;
    const rz = c.coneZ > 0 ? sz / c.coneZ : 0;
    const bendRatio = Math.min(1, Math.hypot(rx, rz));
    effTwistLimit = c.twistLimit * (1 - 0.3 * bendRatio);
  }

  return {
    angle: normZero(sx),
    abduction: normZero(sz),
    twist: normZero(clamp(twist, -effTwistLimit, effTwistLimit)),
  };
}

function normalizePose3DMap(pose3d, label = 'pose3d') {
  const out = {};
  for (const key of STICK_POSE_BONE_KEYS) {
    out[key] = { abduction: 0, twist: 0 };
  }
  if (pose3d === undefined || pose3d === null) return out;
  if (typeof pose3d !== 'object' || Array.isArray(pose3d)) {
    throw new TypeError(`${label} must be a plain object keyed by bone names`);
  }
  for (const [rawKey, rawVal] of Object.entries(pose3d)) {
    if (!BONE_KEY_SET.has(rawKey)) {
      throw new RangeError(`Unknown bone key "${rawKey}" in ${label}`);
    }
    if (rawVal === undefined || rawVal === null) continue;
    if (typeof rawVal !== 'object' || Array.isArray(rawVal)) {
      throw new TypeError(`${label}.${rawKey} must be a plain { abduction?, twist? } object`);
    }
    const abd = rawVal.abduction !== undefined ? rawVal.abduction : (rawVal.lateral !== undefined ? rawVal.lateral : 0);
    const tw = rawVal.twist !== undefined ? rawVal.twist : 0;
    out[rawKey] = {
      abduction: assertFinite(abd, `${label}.${rawKey}.abduction`),
      twist: assertFinite(tw, `${label}.${rawKey}.twist`),
    };
  }
  return out;
}

function normalizeConstraintsMap(constraints, label = 'jointConstraints') {
  const out = {};
  if (constraints !== undefined && constraints !== null && (typeof constraints !== 'object' || Array.isArray(constraints))) {
    throw new TypeError(`${label} must be a plain object keyed by bone names`);
  }
  if (constraints) {
    for (const key of Object.keys(constraints)) {
      if (!BONE_KEY_SET.has(key)) {
        throw new RangeError(`Unknown bone key "${key}" in ${label}`);
      }
    }
  }
  for (const bone of STICK_POSE_BONE_KEYS) {
    out[bone] = mergeSingleConstraint(bone, constraints ? constraints[bone] : null);
  }
  return out;
}

/**
 * Clamp both 2D FK angles (`pose`) and 3D abduction/twist channels (`pose3d`) without mutating inputs.
 */
export function clampPose3D(pose, pose3d = null, constraints = DEFAULT_JOINT_CONSTRAINTS_3D) {
  let srcPose;
  if (pose === undefined || pose === null) {
    srcPose = STICK_POSES.idle;
  } else if (typeof pose === 'string') {
    const key = pose.normalize('NFC').trim();
    if (!Object.hasOwn(STICK_POSES, key)) {
      throw new RangeError(`Unknown CharacterRig3D pose preset "${pose}"`);
    }
    srcPose = STICK_POSES[key];
  } else if (typeof pose === 'object' && !Array.isArray(pose)) {
    srcPose = pose;
  } else {
    throw new TypeError('clampPose3D pose must be a preset name or plain object');
  }

  for (const [k, v] of Object.entries(srcPose)) {
    if (!BONE_KEY_SET.has(k)) {
      throw new RangeError(`Unknown bone key "${k}" in clampPose3D.pose`);
    }
    if (v !== undefined) assertFinite(v, `pose.${k}`);
  }

  const normalized3d = normalizePose3DMap(pose3d, 'clampPose3D.pose3d');
  const normConstraints = normalizeConstraintsMap(constraints, 'clampPose3D.constraints');

  const outPose = {};
  const outPose3d = {};
  for (const bone of STICK_POSE_BONE_KEYS) {
    const baseAngle = Object.hasOwn(srcPose, bone) && srcPose[bone] !== undefined
      ? assertFinite(srcPose[bone], `pose.${bone}`)
      : STICK_POSES.idle[bone];
    const enforced = enforceJointConstraint3D(
      bone,
      {
        angle: baseAngle,
        abduction: normalized3d[bone].abduction,
        twist: normalized3d[bone].twist,
      },
      normConstraints[bone],
    );
    outPose[bone] = enforced.angle;
    outPose3d[bone] = {
      abduction: enforced.abduction,
      twist: enforced.twist,
    };
  }
  return { pose: outPose, pose3d: outPose3d };
}

// ============================================================================
// 3. Analytical 3D 2-Bone IK & Bounded FABRIK / CCD Chain Solvers
// ============================================================================

/**
 * Exact clamped analytical 3D two-bone law-of-cosines IK solver in the pole plane.
 * Guarantees `|mid - root| = l1`, `|end - mid| = l2`, and zero NaN for coincident,
 * collinear, or over-extended targets. When `groundZ !== null` and `root[2] >= groundZ`,
 * deflects `dir` onto the upper intersection with `z >= groundZ` and flips/tilts the pole
 * upward (`+Z`) to keep both `end` and `mid` above `groundZ` whenever geometrically possible;
 * if fixed bone lengths and target make `mid[2] >= groundZ` impossible, maximizes `mid[2]`
 * while keeping `|mid - root| = l1` and `|end - mid| = l2` exact.
 */
export function solveTwoBoneIK3D(root, target, l1, l2, poleVector = null, opts = {}) {
  const r = normalizeVec3(root, 'solveTwoBoneIK3D.root');
  const rawTarget = normalizeVec3(target, 'solveTwoBoneIK3D.target');
  const len1 = assertPositiveFinite(l1, 'solveTwoBoneIK3D.l1');
  const len2 = assertPositiveFinite(l2, 'solveTwoBoneIK3D.l2');
  if (opts !== undefined && opts !== null && (typeof opts !== 'object' || Array.isArray(opts))) {
    throw new TypeError('solveTwoBoneIK3D opts must be a plain object');
  }
  const o = opts ?? {};
  const eps = o.eps !== undefined ? assertNonNegFinite(o.eps, 'solveTwoBoneIK3D.eps') : 1e-4;
  const groundZ = o.groundZ !== undefined && o.groundZ !== null
    ? assertFinite(o.groundZ, 'solveTwoBoneIK3D.groundZ')
    : null;

  const effTarget = groundZ !== null && rawTarget[2] < groundZ
    ? [rawTarget[0], rawTarget[1], groundZ]
    : [...rawTarget];

  const toTarget = [effTarget[0] - r[0], effTarget[1] - r[1], effTarget[2] - r[2]];
  const dRaw = Math.hypot(toTarget[0], toTarget[1], toTarget[2]);

  const effEps = Math.min(eps, Math.min(len1, len2) * 0.25);
  const dMin = Math.abs(len1 - len2) + effEps;
  const dMax = len1 + len2 - effEps;
  const d = dMin >= dMax ? 0.5 * (dMin + dMax) : clamp(dRaw, dMin, dMax);

  let dir;
  if (dRaw < 1e-12) {
    if (o.fallbackDir !== undefined && o.fallbackDir !== null) {
      const fb = normalizeVec3(o.fallbackDir, 'solveTwoBoneIK3D.fallbackDir');
      const fbLen = Math.hypot(fb[0], fb[1], fb[2]);
      dir = fbLen > 1e-12 ? [fb[0] / fbLen, fb[1] / fbLen, fb[2] / fbLen] : [1, 0, 0];
    } else {
      dir = [1, 0, 0];
    }
  } else {
    dir = [toTarget[0] / dRaw, toTarget[1] / dRaw, toTarget[2] / dRaw];
  }

  let dirDeflected = false;
  if (groundZ !== null && r[2] + dir[2] * d < groundZ - 1e-12) {
    const deflected = deflectDirAboveGround(r[2], dir, d, groundZ);
    dir = deflected.dir;
    dirDeflected = deflected.deflected;
  }

  let poleDir = null;
  if (poleVector !== undefined && poleVector !== null) {
    const pv = normalizeVec3(poleVector, 'solveTwoBoneIK3D.poleVector');
    const pvLen = Math.hypot(pv[0], pv[1], pv[2]);
    if (pvLen > 1e-12) {
      const pDot = pv[0] * dir[0] + pv[1] * dir[1] + pv[2] * dir[2];
      const px = pv[0] - dir[0] * pDot;
      const py = pv[1] - dir[1] * pDot;
      const pz = pv[2] - dir[2] * pDot;
      const pLen = Math.hypot(px, py, pz);
      if (pLen > 1e-9) {
        poleDir = [px / pLen, py / pLen, pz / pLen];
      }
    }
  }
  if (!poleDir) {
    const ref = Math.abs(dir[2]) < 0.9 ? [0, 0, 1] : [0, 1, 0];
    const rDot = ref[0] * dir[0] + ref[1] * dir[1] + ref[2] * dir[2];
    let px = ref[0] - dir[0] * rDot;
    let py = ref[1] - dir[1] * rDot;
    let pz = ref[2] - dir[2] * rDot;
    let pLen = Math.hypot(px, py, pz);
    if (pLen <= 1e-9) {
      const rDot2 = dir[0];
      px = 1 - dir[0] * rDot2;
      py = -dir[1] * rDot2;
      pz = -dir[2] * rDot2;
      pLen = Math.hypot(px, py, pz);
    }
    poleDir = [px / pLen, py / pLen, pz / pLen];
  }

  const cosAlphaDenom = 2 * len1 * d;
  const cosAlpha = cosAlphaDenom < 1e-12
    ? (Math.abs(len1 - len2) < 1e-12 ? 0 : (len1 > len2 ? 1 : -1))
    : clamp((len1 * len1 + d * d - len2 * len2) / cosAlphaDenom, -1, 1);
  const alpha = Math.acos(cosAlpha);
  const xMid = len1 * Math.cos(alpha);
  const hMid = len1 * Math.sin(alpha);

  let mid = [
    normZero(r[0] + dir[0] * xMid + poleDir[0] * hMid),
    normZero(r[1] + dir[1] * xMid + poleDir[1] * hMid),
    normZero(r[2] + dir[2] * xMid + poleDir[2] * hMid),
  ];

  // Keep mid joint above `groundZ` without sacrificing exact bone lengths.
  if (groundZ !== null && mid[2] < groundZ - 1e-12 && hMid > 1e-12) {
    const midAlt = [
      normZero(r[0] + dir[0] * xMid - poleDir[0] * hMid),
      normZero(r[1] + dir[1] * xMid - poleDir[1] * hMid),
      normZero(r[2] + dir[2] * xMid - poleDir[2] * hMid),
    ];
    if (midAlt[2] >= groundZ - 1e-12) {
      poleDir = [-poleDir[0], -poleDir[1], -poleDir[2]];
      mid = midAlt;
    } else {
      const upDot = dir[2];
      const ux = -dir[0] * upDot;
      const uy = -dir[1] * upDot;
      const uz = 1 - dir[2] * upDot;
      const uLen = Math.hypot(ux, uy, uz);
      const targetWasClamped = (groundZ !== null && rawTarget[2] < groundZ) || dirDeflected || dRaw < dMin || dRaw < 1e-12;
      const needSinMid = clamp((groundZ - r[2]) / len1, -1, 1);
      const needSinEnd = clamp((groundZ - r[2]) / d, -1, 1);
      const thetaMin = Math.asin(needSinMid);
      const curPhi = Math.asin(clamp(dir[2], -1, 1));
      const minPhiEnd = Math.asin(needSinEnd);
      const midBelow = curPhi + alpha < thetaMin;
      const midWrappedOver = curPhi + alpha > Math.PI - thetaMin;

      const liftDirForMid = () => {
        const rawTargetPhi = midBelow ? (thetaMin - alpha) : (Math.PI - thetaMin - alpha);
        const targetPhi = clamp(Math.max(rawTargetPhi, minPhiEnd), -Math.PI * 0.5, Math.PI * 0.5);
        if (Math.abs(targetPhi - curPhi) <= 1e-12) return false;
        const newDz = Math.sin(targetPhi);
        const newHoriz = Math.sqrt(Math.max(0, 1 - newDz * newDz));
        const hLen = Math.hypot(dir[0], dir[1]);
        dir = hLen > 1e-12
          ? [normZero((dir[0] / hLen) * newHoriz), normZero((dir[1] / hLen) * newHoriz), normZero(newDz)]
          : [normZero(newHoriz), 0, normZero(newDz)];
        dirDeflected = true;
        const upDot2 = dir[2];
        const ux2 = -dir[0] * upDot2;
        const uy2 = -dir[1] * upDot2;
        const uz2 = 1 - dir[2] * upDot2;
        const uLen2 = Math.hypot(ux2, uy2, uz2);
        poleDir = uLen2 > 1e-9 ? [ux2 / uLen2, uy2 / uLen2, uz2 / uLen2] : [1, 0, 0];
        return true;
      };

      if (uLen > 1e-9) {
        const e1 = [ux / uLen, uy / uLen, uz / uLen];
        const e2 = vec3Normalize(vec3Cross(dir, e1));
        const reqCos = (groundZ - r[2] - dir[2] * xMid) / (hMid * uLen);
        if (reqCos <= 1) {
          const c1 = clamp(reqCos, -1, 1);
          const sideSign = vec3Dot(poleDir, e2) < 0 ? -1 : 1;
          const c2 = sideSign * Math.sqrt(Math.max(0, 1 - c1 * c1));
          poleDir = vec3Normalize([
            e1[0] * c1 + e2[0] * c2,
            e1[1] * c1 + e2[1] * c2,
            e1[2] * c1 + e2[2] * c2,
          ]);
        } else if (targetWasClamped && r[2] >= groundZ - 1e-12 && (midBelow || midWrappedOver)) {
          if (!liftDirForMid()) poleDir = e1;
        } else {
          poleDir = e1;
        }
        mid = [
          normZero(r[0] + dir[0] * xMid + poleDir[0] * hMid),
          normZero(r[1] + dir[1] * xMid + poleDir[1] * hMid),
          normZero(r[2] + dir[2] * xMid + poleDir[2] * hMid),
        ];
      } else if (targetWasClamped && r[2] >= groundZ - 1e-12 && (midBelow || midWrappedOver)) {
        // Purely vertical `dir` with obtuse `l1 < l2` (`alpha ~ PI`): deflect away from vertical so `mid` lifts >= `groundZ`.
        if (liftDirForMid()) {
          mid = [
            normZero(r[0] + dir[0] * xMid + poleDir[0] * hMid),
            normZero(r[1] + dir[1] * xMid + poleDir[1] * hMid),
            normZero(r[2] + dir[2] * xMid + poleDir[2] * hMid),
          ];
        }
      }
    }
  }

  const poleNormal = vec3Normalize(vec3Cross(dir, poleDir));

  // Exact vector toward clamped target endpoint so |end - mid| === len2 identically.
  const end = [
    normZero(r[0] + dir[0] * d),
    normZero(r[1] + dir[1] * d),
    normZero(r[2] + dir[2] * d),
  ];

  const wasFloorClamped = (groundZ !== null && rawTarget[2] < groundZ) || dirDeflected;
  return {
    root: [r[0], r[1], r[2]],
    mid,
    end,
    target: effTarget,
    reached: !wasFloorClamped && dRaw >= dMin && dRaw <= dMax,
    distance: normZero(dRaw),
    clampedDistance: normZero(d),
    poleNormal,
  };
}

/**
 * Deterministic bounded multi-link 3D IK chain solver (`FABRIK` default or `CCD` mode).
 * Preserves segment lengths (`< 1e-5`), bounds iterations, and never yields NaN.
 * When `groundZ !== null` and `points[0][2] >= groundZ`, interior and end joints are
 * projected onto `z >= groundZ` while preserving exact segment lengths (when `groundZ`
 * and `maxAngleRad` conflict in `FABRIK`, `groundZ` takes priority to prevent penetration).
 */
export function solveFabrikChain3D(points, target, opts = {}) {
  if (!Array.isArray(points) || points.length < 2) {
    throw new RangeError('solveFabrikChain3D requires an array of >= 2 3D points');
  }
  const normPts = points.map((p, idx) => normalizeVec3(p, `solveFabrikChain3D.points[${idx}]`));
  const rawTarget = normalizeVec3(target, 'solveFabrikChain3D.target');
  if (opts !== undefined && opts !== null && (typeof opts !== 'object' || Array.isArray(opts))) {
    throw new TypeError('solveFabrikChain3D opts must be a plain object');
  }
  const o = opts ?? {};
  const solver = o.solver ?? 'fabrik';
  if (typeof solver !== 'string' || !VALID_CHAIN_SOLVERS.has(solver)) {
    throw new RangeError(`Unknown solveFabrikChain3D solver "${String(solver)}"; expected 'fabrik' or 'ccd'`);
  }
  const maxIterations = o.maxIterations !== undefined
    ? assertIntRange(o.maxIterations, 1, 256, 'solveFabrikChain3D.maxIterations')
    : 16;
  const tolerance = o.tolerance !== undefined
    ? assertPositiveFinite(o.tolerance, 'solveFabrikChain3D.tolerance')
    : 1e-4;
  const maxAngleRad = o.maxAngleRad !== undefined && o.maxAngleRad !== null
    ? assertPositiveFinite(o.maxAngleRad, 'solveFabrikChain3D.maxAngleRad')
    : null;
  if (maxAngleRad !== null && maxAngleRad > Math.PI) {
    throw new RangeError(`solveFabrikChain3D.maxAngleRad must be in (0, PI], got ${maxAngleRad}`);
  }
  const groundZ = o.groundZ !== undefined && o.groundZ !== null
    ? assertFinite(o.groundZ, 'solveFabrikChain3D.groundZ')
    : null;

  const effTarget = groundZ !== null && rawTarget[2] < groundZ
    ? [rawTarget[0], rawTarget[1], groundZ]
    : [...rawTarget];

  const n = normPts.length;
  const work = normPts.map((p) => [p[0], p[1], p[2]]);
  const origin = [normPts[0][0], normPts[0][1], normPts[0][2]];
  const lengths = new Array(n - 1);
  let totalLen = 0;
  for (let i = 0; i < n - 1; i++) {
    const segLen = vec3Length(vec3Sub(work[i + 1], work[i]));
    lengths[i] = segLen;
    totalLen += segLen;
  }

  const distEndToTarget = () => vec3Length(vec3Sub(work[n - 1], effTarget));
  const hasGroundViolation = () => groundZ !== null && origin[2] >= groundZ - 1e-12 && work.some((p, idx) => idx > 0 && p[2] < groundZ - 1e-12);
  const initialResidual = distEndToTarget();
  if (initialResidual <= tolerance && maxAngleRad === null && !hasGroundViolation()) {
    return {
      points: work,
      reached: groundZ === null || rawTarget[2] >= groundZ,
      iterations: 0,
      residual: normZero(initialResidual),
      solver,
    };
  }

  const rootToTarget = vec3Sub(effTarget, origin);
  const rootDist = vec3Length(rootToTarget);

  if (totalLen <= 1e-12) {
    return {
      points: work,
      reached: rootDist <= tolerance && (groundZ === null || rawTarget[2] >= groundZ),
      iterations: 0,
      residual: normZero(rootDist),
      solver,
    };
  }

  if (solver === 'fabrik' && rootDist >= totalLen - 1e-12) {
    const dir = rootDist > 1e-12 ? vec3Scale(rootToTarget, 1 / rootDist) : [1, 0, 0];
    for (let i = 0; i < n - 1; i++) {
      const segDir = groundZ !== null && origin[2] >= groundZ - 1e-12
        ? deflectDirAboveGround(work[i][2], dir, lengths[i], groundZ).dir
        : dir;
      work[i + 1] = [
        normZero(work[i][0] + segDir[0] * lengths[i]),
        normZero(work[i][1] + segDir[1] * lengths[i]),
        normZero(work[i][2] + segDir[2] * lengths[i]),
      ];
    }
    const residual = distEndToTarget();
    return {
      points: work,
      reached: residual <= tolerance && (groundZ === null || rawTarget[2] >= groundZ),
      iterations: 1,
      residual: normZero(residual),
      solver,
    };
  }

  let iterations = 0;
  let residual = initialResidual;
  const enforceFloor = groundZ !== null && origin[2] >= groundZ - 1e-12;

  if (solver === 'fabrik') {
    for (let iter = 1; iter <= maxIterations; iter++) {
      iterations = iter;
      // Forward pass: pull tip to target
      work[n - 1] = [effTarget[0], effTarget[1], effTarget[2]];
      for (let i = n - 2; i >= 0; i--) {
        const diff = vec3Sub(work[i], work[i + 1]);
        const d = vec3Length(diff);
        const dir = d > 1e-12 ? vec3Scale(diff, 1 / d) : [0, 0, -1];
        const nextZ = work[i + 1][2] + dir[2] * lengths[i];
        work[i] = [
          normZero(work[i + 1][0] + dir[0] * lengths[i]),
          normZero(work[i + 1][1] + dir[1] * lengths[i]),
          normZero(enforceFloor && nextZ < groundZ ? groundZ : nextZ),
        ];
      }

      // Backward pass: re-anchor root and enforce optional angular cone & groundZ constraints
      work[0] = [origin[0], origin[1], origin[2]];
      let prevDir = null;
      for (let i = 0; i < n - 1; i++) {
        if (lengths[i] <= 1e-12) {
          work[i + 1] = [work[i][0], work[i][1], work[i][2]];
          continue;
        }
        const diff = vec3Sub(work[i + 1], work[i]);
        const d = vec3Length(diff);
        let dir = d > 1e-12 ? vec3Scale(diff, 1 / d) : (prevDir ? [...prevDir] : [0, 0, 1]);
        if (prevDir && maxAngleRad !== null) {
          dir = clampDirectionCone(prevDir, dir, maxAngleRad);
        }
        if (enforceFloor) {
          dir = deflectDirAboveGround(work[i][2], dir, lengths[i], groundZ).dir;
        }
        work[i + 1] = [
          normZero(work[i][0] + dir[0] * lengths[i]),
          normZero(work[i][1] + dir[1] * lengths[i]),
          normZero(work[i][2] + dir[2] * lengths[i]),
        ];
        prevDir = dir;
      }

      residual = distEndToTarget();
      if (residual <= tolerance) break;
    }
  } else {
    // Cyclic Coordinate Descent (CCD)
    const findPrevDir = (idx) => {
      for (let pIdx = idx - 1; pIdx >= 0; pIdx--) {
        const v = vec3Sub(work[pIdx + 1], work[pIdx]);
        const len = vec3Length(v);
        if (len > 1e-12) return vec3Scale(v, 1 / len);
      }
      return null;
    };
    const findNextDir = (idx) => {
      for (let qIdx = idx; qIdx < n - 1; qIdx++) {
        const v = vec3Sub(work[qIdx + 1], work[qIdx]);
        const len = vec3Length(v);
        if (len > 1e-12) return vec3Scale(v, 1 / len);
      }
      return null;
    };

    // Lift any pre-existing below-ground joints cleanly while keeping exact segment lengths.
    if (enforceFloor && hasGroundViolation()) {
      for (let i = 0; i < n - 1; i++) {
        if (lengths[i] <= 1e-12) {
          work[i + 1] = [work[i][0], work[i][1], work[i][2]];
          continue;
        }
        const diff = vec3Sub(work[i + 1], work[i]);
        const d = vec3Length(diff);
        const rawDir = d > 1e-12 ? vec3Scale(diff, 1 / d) : [0, 0, 1];
        const segDir = deflectDirAboveGround(work[i][2], rawDir, lengths[i], groundZ).dir;
        work[i + 1] = [
          normZero(work[i][0] + segDir[0] * lengths[i]),
          normZero(work[i][1] + segDir[1] * lengths[i]),
          normZero(work[i][2] + segDir[2] * lengths[i]),
        ];
      }
    }

    for (let iter = 1; iter <= maxIterations; iter++) {
      iterations = iter;
      for (let i = n - 2; i >= 0; i--) {
        const pivot = work[i];
        const toEnd = vec3Sub(work[n - 1], pivot);
        const toGoal = vec3Sub(effTarget, pivot);
        const endLen = vec3Length(toEnd);
        const goalLen = vec3Length(toGoal);

        let axis = null;
        let angle = 0;
        if (endLen > 1e-12 && goalLen > 1e-12) {
          const uEnd = vec3Scale(toEnd, 1 / endLen);
          const uGoal = vec3Scale(toGoal, 1 / goalLen);
          const dot = clamp(vec3Dot(uEnd, uGoal), -1, 1);
          if (dot < -1 + 1e-12) {
            axis = deterministicOrthoAxis(uEnd);
            angle = Math.PI;
          } else if (dot <= 1 - 1e-12) {
            const cross = vec3Cross(uEnd, uGoal);
            const cLen = vec3Length(cross);
            if (cLen > 1e-12) {
              axis = vec3Scale(cross, 1 / cLen);
              angle = Math.acos(dot);
            }
          }
        }

        if (maxAngleRad !== null && i > 0) {
          const prevDir = findPrevDir(i);
          const curDir = findNextDir(i);
          if (prevDir && curDir) {
            const rotDir = axis !== null ? rotateVectorByAxisAngle(curDir, axis, angle) : curDir;
            let clampedDir = clampDirectionCone(prevDir, rotDir, maxAngleRad);
            if (enforceFloor) {
              let segLen = 0;
              for (let qIdx = i; qIdx < n - 1; qIdx++) {
                if (lengths[qIdx] > 1e-12) {
                  segLen = lengths[qIdx];
                  break;
                }
              }
              if (segLen > 1e-12) {
                clampedDir = deflectDirAboveGround(pivot[2], clampedDir, segLen, groundZ).dir;
              }
            }
            const cDot = clamp(vec3Dot(curDir, clampedDir), -1, 1);
            if (cDot > 1 - 1e-12) continue;
            if (cDot < -1 + 1e-12) {
              axis = deterministicOrthoAxis(curDir);
              angle = Math.PI;
            } else {
              const cCross = vec3Cross(curDir, clampedDir);
              const ccLen = vec3Length(cCross);
              if (ccLen > 1e-12) {
                axis = vec3Scale(cCross, 1 / ccLen);
                angle = Math.acos(cDot);
              } else {
                continue;
              }
            }
          }
        }

        if (axis === null) continue;

        let applyAngle = angle;
        if (enforceFloor) {
          const dipsBelow = (ang) => {
            for (let k = i + 1; k < n; k++) {
              const rel = vec3Sub(work[k], pivot);
              const rotRel = rotateVectorByAxisAngle(rel, axis, ang);
              if (pivot[2] + rotRel[2] < groundZ - 1e-12) return true;
            }
            return false;
          };
          if (dipsBelow(applyAngle)) {
            let lo = 0;
            let hi = 1;
            for (let b = 0; b < 16; b++) {
              const midS = 0.5 * (lo + hi);
              if (dipsBelow(angle * midS)) hi = midS;
              else lo = midS;
            }
            applyAngle = angle * lo;
          }
        }

        if (Math.abs(applyAngle) <= 1e-12) continue;

        for (let k = i + 1; k < n; k++) {
          const rel = vec3Sub(work[k], pivot);
          const rotRel = rotateVectorByAxisAngle(rel, axis, applyAngle);
          work[k] = [
            normZero(pivot[0] + rotRel[0]),
            normZero(pivot[1] + rotRel[1]),
            normZero(pivot[2] + rotRel[2]),
          ];
        }
      }

      residual = distEndToTarget();
      if (residual <= tolerance) break;
    }
  }

  return {
    points: work,
    reached: residual <= tolerance && (groundZ === null || rawTarget[2] >= groundZ),
    iterations,
    residual: normZero(residual),
    solver,
  };
}

// ============================================================================
// 4. CharacterRig3D Class & Factory
// ============================================================================

function normalizeProportions(archetypeName, overrides) {
  if (typeof archetypeName !== 'string' || !Object.hasOwn(RIG_ARCHETYPES, archetypeName)) {
    throw new RangeError(
      `Unknown CharacterRig3D archetype "${String(archetypeName)}"; expected one of: ${RIG_ARCHETYPE_NAMES.join(', ')}`,
    );
  }
  const base = { ...RIG_ARCHETYPES[archetypeName] };
  if (overrides === undefined || overrides === null) return base;
  if (typeof overrides !== 'object' || Array.isArray(overrides)) {
    throw new TypeError('CharacterRig3D.proportions must be a plain object');
  }
  for (const [k, v] of Object.entries(overrides)) {
    if (!PROPORTION_KEYS.includes(k)) {
      throw new RangeError(`Unknown CharacterRig3D proportion "${k}"`);
    }
    if (k === 'neckLen') {
      base[k] = assertNonNegFinite(v, `CharacterRig3D.proportions.${k}`);
    } else {
      base[k] = assertPositiveFinite(v, `CharacterRig3D.proportions.${k}`);
    }
  }
  return base;
}

function normalizeIkTargets3D(raw, label = 'ikTargets3d') {
  const out = {
    handL: null,
    handR: null,
    footL: null,
    footR: null,
    poleVectors: {
      handL: null,
      handR: null,
      footL: null,
      footR: null,
    },
  };
  if (raw === undefined || raw === null) return out;
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new TypeError(`${label} must be a plain object`);
  }
  for (const [k, v] of Object.entries(raw)) {
    if (k === 'poleVectors') {
      if (v === undefined || v === null) continue;
      if (typeof v !== 'object' || Array.isArray(v)) {
        throw new TypeError(`${label}.poleVectors must be a plain object`);
      }
      for (const [pk, pv] of Object.entries(v)) {
        if (!IK_LIMB_SET.has(pk)) {
          throw new RangeError(`Unknown limb "${pk}" in ${label}.poleVectors`);
        }
        out.poleVectors[pk] = pv === null || pv === undefined ? null : normalizeVec3(pv, `${label}.poleVectors.${pk}`);
      }
      continue;
    }
    if (!IK_LIMB_SET.has(k)) {
      throw new RangeError(`Unknown IK limb "${k}" in ${label}; expected one of: ${IK_LIMBS.join(', ')}`);
    }
    out[k] = v === null || v === undefined ? null : normalizeVec3(v, `${label}.${k}`);
  }
  return out;
}

function cloneIkTargets3D(ik) {
  return {
    handL: ik.handL ? [...ik.handL] : null,
    handR: ik.handR ? [...ik.handR] : null,
    footL: ik.footL ? [...ik.footL] : null,
    footR: ik.footR ? [...ik.footR] : null,
    poleVectors: {
      handL: ik.poleVectors?.handL ? [...ik.poleVectors.handL] : null,
      handR: ik.poleVectors?.handR ? [...ik.poleVectors.handR] : null,
      footL: ik.poleVectors?.footL ? [...ik.poleVectors.footL] : null,
      footR: ik.poleVectors?.footR ? [...ik.poleVectors.footR] : null,
    },
  };
}

function clonePose3D(p3d) {
  const out = {};
  for (const k of STICK_POSE_BONE_KEYS) {
    out[k] = { abduction: p3d[k]?.abduction ?? 0, twist: p3d[k]?.twist ?? 0 };
  }
  return out;
}

function cloneConstraints(cs) {
  const out = {};
  for (const k of STICK_POSE_BONE_KEYS) {
    out[k] = { ...cs[k] };
  }
  return out;
}

function clipSegmentToNearPlane(pA, pB, basis, camera) {
  const { camDir, target } = basis;
  const dist = camera.distance;
  const near = camera.nearClip + 1e-4;
  const dA = dist - ((pA[0] - target[0]) * camDir[0] + (pA[1] - target[1]) * camDir[1] + (pA[2] - target[2]) * camDir[2]);
  const dB = dist - ((pB[0] - target[0]) * camDir[0] + (pB[1] - target[1]) * camDir[1] + (pB[2] - target[2]) * camDir[2]);

  if (dA <= near && dB <= near) return null;

  let wA = pA;
  let wB = pB;
  if (dA <= near) {
    const u = (near - dA) / (dB - dA);
    wA = [
      pA[0] + (pB[0] - pA[0]) * u,
      pA[1] + (pB[1] - pA[1]) * u,
      pA[2] + (pB[2] - pA[2]) * u,
    ];
  } else if (dB <= near) {
    const u = (near - dA) / (dB - dA);
    wB = [
      pA[0] + (pB[0] - pA[0]) * u,
      pA[1] + (pB[1] - pA[1]) * u,
      pA[2] + (pB[2] - pA[2]) * u,
    ];
  }

  const pr1 = camera.project(wA, 0, basis);
  const pr2 = camera.project(wB, 0, basis);
  if (!pr1.visible || !pr2.visible) return null;
  return { pr1, pr2, depth: 0.5 * (pr1.depth + pr2.depth) };
}

export class CharacterRig3D {
  constructor(opts = {}) {
    if (opts !== undefined && opts !== null && (typeof opts !== 'object' || Array.isArray(opts))) {
      throw new TypeError('CharacterRig3D options must be a plain object');
    }
    const o = opts ?? {};

    this.type = 'CharacterRig3D';

    if (o.id !== undefined && o.id !== null) {
      if (typeof o.id !== 'string') {
        throw new TypeError('CharacterRig3D.id must be a string');
      }
      const cleanId = o.id.normalize('NFC').trim();
      if (!cleanId) throw new RangeError('CharacterRig3D.id must be non-empty');
      this.id = cleanId;
    } else {
      this.id = 'character_rig_3d';
    }

    const archetype = o.archetype ?? 'classic_stick';
    this.archetype = archetype;
    this.proportions = normalizeProportions(archetype, o.proportions);

    this.spaceBlend = o.spaceBlend !== undefined ? assertUnitInterval(o.spaceBlend, 'CharacterRig3D.spaceBlend') : 1;
    this.position = o.position !== undefined ? normalizeVec3(o.position, 'CharacterRig3D.position') : [0, 0, 0];
    this.rotation = normalizeRotation3(o.rotation, 'CharacterRig3D.rotation');
    this.scale = o.scale !== undefined ? assertPositiveFinite(o.scale, 'CharacterRig3D.scale') : 1;

    if (o.facing !== undefined) {
      if (o.facing !== 1 && o.facing !== -1) {
        throw new RangeError(`CharacterRig3D.facing must be -1 or 1, got ${o.facing}`);
      }
      this.facing = o.facing;
    } else {
      this.facing = 1;
    }

    this.characterFps = o.characterFps !== undefined ? validateCharacterFps(o.characterFps) : 60;
    this._sceneFps = o.sceneFps !== undefined && o.sceneFps !== null
      ? assertPositiveFinite(o.sceneFps, 'CharacterRig3D.sceneFps')
      : null;
    this._lastSceneFps = this._sceneFps;
    this.expression = o.expression !== undefined ? validateCharacterExpression(o.expression) : 'neutral';
    this.showExpression = o.showExpression !== undefined ? Boolean(o.showExpression) : true;
    this.expressionColor = o.expressionColor !== undefined && o.expressionColor !== null
      ? String(o.expressionColor).normalize('NFC').trim()
      : null;

    this.jointConstraints = normalizeConstraintsMap(o.jointConstraints, 'CharacterRig3D.jointConstraints');
    const clamped = clampPose3D(o.pose ?? STICK_POSES.idle, o.pose3d ?? null, this.jointConstraints);
    this.pose = clamped.pose;
    this.pose3d = clamped.pose3d;

    this.ikTargets3d = normalizeIkTargets3D(o.ikTargets3d, 'CharacterRig3D.ikTargets3d');
    this.spineTarget3d = o.spineTarget3d !== undefined && o.spineTarget3d !== null
      ? normalizeVec3(o.spineTarget3d, 'CharacterRig3D.spineTarget3d')
      : null;
    this.groundZ = o.groundZ !== undefined && o.groundZ !== null
      ? assertFinite(o.groundZ, 'CharacterRig3D.groundZ')
      : null;

    this.stroke = o.stroke !== undefined ? String(o.stroke).normalize('NFC').trim() : PALETTE.inkPure;
    this.fill = o.fill !== undefined ? String(o.fill).normalize('NFC').trim() : PALETTE.bg;
    this.accentColor = o.accentColor !== undefined ? String(o.accentColor).normalize('NFC').trim() : PALETTE.accentAmber;
    this.showAccentBand = Boolean(o.showAccentBand ?? false);

    const headShading = o.headShading ?? 'lambert';
    if (typeof headShading !== 'string' || !SHADING_SET.has(headShading)) {
      throw new RangeError(
        `Unknown CharacterRig3D headShading "${String(headShading)}"; expected one of: ${CHARACTER_RIG_3D_SHADING.join(', ')}`,
      );
    }
    this.headShading = headShading;
    this.showShadow = Boolean(o.showShadow ?? false);
    this.opacity = o.opacity !== undefined ? assertUnitInterval(o.opacity, 'CharacterRig3D.opacity') : 1;
    this.visible = o.visible !== undefined ? Boolean(o.visible) : true;
    this.layerBias = o.layerBias !== undefined ? assertFinite(o.layerBias, 'CharacterRig3D.layerBias') : 0;
    this.headSegments = o.headSegments !== undefined
      ? assertIntRange(o.headSegments, 4, 24, 'CharacterRig3D.headSegments')
      : 10;

    if (o.evaluateAtTime !== undefined && o.evaluateAtTime !== null && typeof o.evaluateAtTime !== 'function') {
      throw new TypeError('CharacterRig3D.evaluateAtTime must be a function or null');
    }
    this.evaluateAtTime = o.evaluateAtTime ?? null;
    this._initialState = null;
  }

  get sceneFps() {
    return this._sceneFps;
  }

  set sceneFps(val) {
    this._sceneFps = val !== undefined && val !== null
      ? assertPositiveFinite(val, 'CharacterRig3D.sceneFps')
      : null;
    this._lastSceneFps = this._sceneFps;
  }

  setPose(partialPose = null, partialPose3d = null) {
    const mergedPose = { ...this.pose };
    if (partialPose !== null && partialPose !== undefined) {
      if (typeof partialPose === 'string') {
        const key = partialPose.normalize('NFC').trim();
        if (!Object.hasOwn(STICK_POSES, key)) {
          throw new RangeError(`Unknown CharacterRig3D pose preset "${partialPose}"`);
        }
        Object.assign(mergedPose, STICK_POSES[key]);
      } else if (typeof partialPose === 'object' && !Array.isArray(partialPose)) {
        for (const [k, v] of Object.entries(partialPose)) {
          if (!BONE_KEY_SET.has(k)) {
            throw new RangeError(`Unknown bone key "${k}" in setPose`);
          }
          if (v !== undefined) mergedPose[k] = assertFinite(v, `setPose.${k}`);
        }
      } else {
        throw new TypeError('CharacterRig3D.setPose partialPose must be a preset name or plain object');
      }
    }

    const merged3d = clonePose3D(this.pose3d);
    if (partialPose3d !== null && partialPose3d !== undefined) {
      if (typeof partialPose3d !== 'object' || Array.isArray(partialPose3d)) {
        throw new TypeError('CharacterRig3D.setPose partialPose3d must be a plain object');
      }
      for (const [k, v] of Object.entries(partialPose3d)) {
        if (!BONE_KEY_SET.has(k)) {
          throw new RangeError(`Unknown bone key "${k}" in setPose partialPose3d`);
        }
        if (v === undefined || v === null) continue;
        if (typeof v !== 'object' || Array.isArray(v)) {
          throw new TypeError(`setPose partialPose3d.${k} must be a plain object`);
        }
        const rawAbd = v.abduction !== undefined ? v.abduction : v.lateral;
        if (rawAbd !== undefined) merged3d[k].abduction = assertFinite(rawAbd, `setPose3d.${k}.abduction`);
        if (v.twist !== undefined) merged3d[k].twist = assertFinite(v.twist, `setPose3d.${k}.twist`);
      }
    }

    const clamped = clampPose3D(mergedPose, merged3d, this.jointConstraints);
    this.pose = clamped.pose;
    this.pose3d = clamped.pose3d;
    return this;
  }

  setSpaceBlend(value) {
    this.spaceBlend = assertUnitInterval(value, 'CharacterRig3D.spaceBlend');
    return this;
  }

  setIkTarget3D(limb, target, poleVector = undefined) {
    if (typeof limb !== 'string' || !IK_LIMB_SET.has(limb)) {
      throw new RangeError(`Unknown IK limb "${String(limb)}"; expected one of: ${IK_LIMBS.join(', ')}`);
    }
    if (target === null || target === undefined) {
      this.ikTargets3d[limb] = null;
      if (poleVector === null) this.ikTargets3d.poleVectors[limb] = null;
      return this;
    }
    this.ikTargets3d[limb] = normalizeVec3(target, `setIkTarget3D.${limb}`);
    if (poleVector !== undefined) {
      this.ikTargets3d.poleVectors[limb] = poleVector === null
        ? null
        : normalizeVec3(poleVector, `setIkTarget3D.poleVectors.${limb}`);
    }
    return this;
  }

  clearIkTarget3D(limb = null) {
    if (limb === null || limb === undefined) {
      this.ikTargets3d = normalizeIkTargets3D(null);
      return this;
    }
    if (typeof limb !== 'string' || !IK_LIMB_SET.has(limb)) {
      throw new RangeError(`Unknown IK limb "${String(limb)}"; expected one of: ${IK_LIMBS.join(', ')}`);
    }
    this.ikTargets3d[limb] = null;
    this.ikTargets3d.poleVectors[limb] = null;
    return this;
  }

  /**
   * Synchronize this 3D rig's pose, facing, expression, colors, and optional position/proportions
   * from a 2D `StickCharacterRig` instance.
   */
  syncFromStickRig(stickRig, opts = {}) {
    if (!stickRig || typeof stickRig !== 'object') {
      throw new TypeError('syncFromStickRig requires a StickCharacterRig instance');
    }
    if (opts !== undefined && opts !== null && (typeof opts !== 'object' || Array.isArray(opts))) {
      throw new TypeError('syncFromStickRig opts must be a plain object');
    }
    const o = opts ?? {};
    const pxPerUnit = o.pixelsPerUnit !== undefined
      ? assertPositiveFinite(o.pixelsPerUnit, 'syncFromStickRig.pixelsPerUnit')
      : 60;

    if (o.syncProportions !== false && Number.isFinite(stickRig.torsoLength) && stickRig.torsoLength > 0) {
      this.proportions = normalizeProportions(this.archetype, {
        torsoLen: stickRig.torsoLength / pxPerUnit,
        neckLen: Number.isFinite(stickRig.neckLength) ? stickRig.neckLength / pxPerUnit : this.proportions.neckLen,
        headRadius: Number.isFinite(stickRig.headRadius) && stickRig.headRadius > 0
          ? stickRig.headRadius / pxPerUnit
          : this.proportions.headRadius,
        upperArmLen: Number.isFinite(stickRig.upperArmLength) && stickRig.upperArmLength > 0
          ? stickRig.upperArmLength / pxPerUnit
          : this.proportions.upperArmLen,
        forearmLen: Number.isFinite(stickRig.forearmLength) && stickRig.forearmLength > 0
          ? stickRig.forearmLength / pxPerUnit
          : this.proportions.forearmLen,
        thighLen: Number.isFinite(stickRig.thighLength) && stickRig.thighLength > 0
          ? stickRig.thighLength / pxPerUnit
          : this.proportions.thighLen,
        shinLen: Number.isFinite(stickRig.shinLength) && stickRig.shinLength > 0
          ? stickRig.shinLength / pxPerUnit
          : this.proportions.shinLen,
      });
    }

    const srcPose = typeof stickRig.evaluatePose === 'function'
      ? stickRig.evaluatePose(stickRig.pose)
      : (stickRig.pose ?? STICK_POSES.idle);
    const clamped = clampPose3D(srcPose, this.pose3d, this.jointConstraints);
    this.pose = clamped.pose;
    this.pose3d = clamped.pose3d;

    if (stickRig.facing === -1 || stickRig.facing === 1) {
      this.facing = stickRig.facing;
    }
    if (VALID_CHARACTER_FPS.includes(stickRig.characterFps)) {
      this.characterFps = stickRig.characterFps;
    }
    if (typeof stickRig.expression === 'string' && CHARACTER_EXPRESSIONS.includes(stickRig.expression)) {
      this.expression = stickRig.expression;
    }
    if (typeof stickRig.showExpression === 'boolean') {
      this.showExpression = stickRig.showExpression;
    }
    if (typeof stickRig.expressionColor === 'string' && stickRig.expressionColor.trim()) {
      this.expressionColor = stickRig.expressionColor.normalize('NFC').trim();
    }
    if (typeof stickRig.stroke === 'string' && stickRig.stroke.trim()) {
      this.stroke = stickRig.stroke.normalize('NFC').trim();
    }
    if (typeof stickRig.headFill === 'string' && stickRig.headFill.trim()) {
      this.fill = stickRig.headFill.normalize('NFC').trim();
    }
    if (typeof stickRig.showAccentBand === 'boolean') {
      this.showAccentBand = stickRig.showAccentBand;
    }
    if (typeof stickRig.accentColor === 'string' && stickRig.accentColor.trim()) {
      this.accentColor = stickRig.accentColor.normalize('NFC').trim();
    }

    if (o.syncPosition !== false && Number.isFinite(stickRig.x) && Number.isFinite(stickRig.y)) {
      this.position = rig2DToWorld3D(
        { x: stickRig.x, y: stickRig.y },
        {
          depthY: o.depthY ?? 0,
          scale: 1 / pxPerUnit,
          origin3d: o.origin3d ?? [0, 0, 0],
          rotation: o.positionRotation ?? [0, 0, 0],
        },
      );
    }

    if (o.spaceBlend !== undefined) {
      this.spaceBlend = assertUnitInterval(o.spaceBlend, 'syncFromStickRig.spaceBlend');
    }

    return this;
  }

  static fromStickCharacterRig(stickRig, opts = {}) {
    if (!stickRig || typeof stickRig !== 'object') {
      throw new TypeError('CharacterRig3D.fromStickCharacterRig requires a StickCharacterRig instance');
    }
    if (opts !== undefined && opts !== null && (typeof opts !== 'object' || Array.isArray(opts))) {
      throw new TypeError('CharacterRig3D.fromStickCharacterRig opts must be a plain object');
    }
    const o = opts ?? {};
    const pxPerUnit = o.pixelsPerUnit !== undefined
      ? assertPositiveFinite(o.pixelsPerUnit, 'fromStickCharacterRig.pixelsPerUnit')
      : 60;
    const sx = Number.isFinite(stickRig.scaleX) ? stickRig.scaleX : 1;
    const sy = Number.isFinite(stickRig.scaleY) ? stickRig.scaleY : 1;
    const rawStickScale = Math.abs(sx) === Math.abs(sy) ? Math.abs(sx) : Math.sqrt(Math.abs(sx * sy));
    const defaultScale = rawStickScale > 0 ? rawStickScale : 1;
    const defaultGroundZ = Number.isFinite(stickRig.groundY)
      ? rig2DToWorld3D(
          { x: 0, y: stickRig.groundY },
          {
            depthY: o.depthY ?? 0,
            scale: 1 / pxPerUnit,
            origin3d: o.origin3d ?? [0, 0, 0],
            rotation: o.positionRotation ?? [0, 0, 0],
          },
        )[2]
      : null;

    const rig = new CharacterRig3D({
      id: o.id ?? (typeof stickRig.id === 'string' ? `${stickRig.id}_3d` : 'character_rig_3d'),
      archetype: o.archetype ?? 'classic_stick',
      proportions: o.proportions,
      spaceBlend: o.spaceBlend ?? 0,
      position: o.position ?? [0, 0, 0],
      rotation: o.rotation ?? [0, 0, 0],
      scale: o.scale !== undefined ? o.scale : defaultScale,
      facing: o.facing,
      expression: o.expression,
      showExpression: o.showExpression,
      expressionColor: o.expressionColor,
      characterFps: o.characterFps,
      sceneFps: o.sceneFps,
      stroke: o.stroke,
      fill: o.fill,
      accentColor: o.accentColor,
      showAccentBand: o.showAccentBand,
      headShading: o.headShading ?? 'lambert',
      showShadow: o.showShadow ?? false,
      layerBias: o.layerBias ?? 0,
      opacity: o.opacity ?? (Number.isFinite(stickRig.opacity) ? clamp(stickRig.opacity, 0, 1) : 1),
      visible: o.visible ?? (stickRig.visible !== false),
      groundZ: o.groundZ !== undefined ? o.groundZ : defaultGroundZ,
    });

    const explicitOverrides = {};
    for (const key of [
      'facing', 'expression', 'showExpression', 'expressionColor',
      'characterFps', 'stroke', 'fill', 'accentColor', 'showAccentBand',
    ]) {
      if (o[key] !== undefined) explicitOverrides[key] = rig[key];
    }

    rig.syncFromStickRig(stickRig, {
      pixelsPerUnit: pxPerUnit,
      depthY: o.depthY,
      origin3d: o.origin3d,
      positionRotation: o.positionRotation,
      syncPosition: o.position === undefined,
      syncProportions: o.proportions === undefined,
      spaceBlend: o.spaceBlend ?? 0,
    });

    Object.assign(rig, explicitOverrides);
    return rig;
  }

  _resolveEvalState(t = 0, sceneFps = 60) {
    const rawT = assertFinite(t, 'CharacterRig3D.t');
    const effSceneFps = assertPositiveFinite(sceneFps, 'CharacterRig3D.sceneFps');
    const qT = this.characterFps < effSceneFps
      ? quantizeCharacterFrame(Math.round(rawT * effSceneFps), effSceneFps, this.characterFps) / effSceneFps
      : rawT;

    let pose = this.pose;
    let pose3d = this.pose3d;
    let spaceBlend = this.spaceBlend;
    let position = this.position;
    let rotation = this.rotation;
    let scale = this.scale;
    let facing = this.facing;
    let expression = this.expression;
    let ikTargets3d = this.ikTargets3d;
    let spineTarget3d = this.spineTarget3d;

    if (this.evaluateAtTime) {
      const patch = this.evaluateAtTime(qT);
      if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) {
        throw new TypeError(
          `CharacterRig3D.evaluateAtTime must return a plain object, got ${patch === null ? 'null' : (Array.isArray(patch) ? 'Array' : typeof patch)}`,
        );
      }
      if (patch.pose !== undefined) {
        if (patch.pose === null || typeof patch.pose !== 'object' || Array.isArray(patch.pose)) {
          throw new TypeError('evaluateAtTime.pose must be a plain object keyed by bone names');
        }
        pose = { ...pose, ...patch.pose };
      }
      if (patch.pose3d !== undefined) {
        if (patch.pose3d === null || typeof patch.pose3d !== 'object' || Array.isArray(patch.pose3d)) {
          throw new TypeError('evaluateAtTime.pose3d must be a plain object keyed by bone names');
        }
        const next3d = clonePose3D(pose3d);
        for (const [k, v] of Object.entries(patch.pose3d)) {
          if (!BONE_KEY_SET.has(k)) {
            throw new RangeError(`Unknown bone key "${k}" in evaluateAtTime.pose3d`);
          }
          if (v === undefined || v === null) continue;
          if (typeof v !== 'object' || Array.isArray(v)) {
            throw new TypeError(`evaluateAtTime.pose3d.${k} must be a plain object`);
          }
          const rawAbd = v.abduction !== undefined ? v.abduction : v.lateral;
          next3d[k] = {
            abduction: rawAbd !== undefined ? assertFinite(rawAbd, `evaluateAtTime.pose3d.${k}.abduction`) : next3d[k].abduction,
            twist: v.twist !== undefined ? assertFinite(v.twist, `evaluateAtTime.pose3d.${k}.twist`) : next3d[k].twist,
          };
        }
        pose3d = next3d;
      }
      if (patch.spaceBlend !== undefined) spaceBlend = assertUnitInterval(patch.spaceBlend, 'evaluateAtTime.spaceBlend');
      if (patch.position !== undefined) position = normalizeVec3(patch.position, 'evaluateAtTime.position');
      if (patch.rotation !== undefined) rotation = normalizeRotation3(patch.rotation, 'evaluateAtTime.rotation');
      if (patch.scale !== undefined) scale = assertPositiveFinite(patch.scale, 'evaluateAtTime.scale');
      if (patch.facing !== undefined) {
        if (patch.facing !== -1 && patch.facing !== 1) {
          throw new RangeError(`evaluateAtTime.facing must be -1 or 1, got ${patch.facing}`);
        }
        facing = patch.facing;
      }
      if (patch.expression !== undefined) expression = validateCharacterExpression(patch.expression);
      if (patch.ikTargets3d !== undefined) {
        if (patch.ikTargets3d === null || typeof patch.ikTargets3d !== 'object' || Array.isArray(patch.ikTargets3d)) {
          throw new TypeError('evaluateAtTime.ikTargets3d must be a plain object');
        }
        ikTargets3d = normalizeIkTargets3D(patch.ikTargets3d, 'evaluateAtTime.ikTargets3d');
      }
      if (patch.spineTarget3d !== undefined) {
        spineTarget3d = patch.spineTarget3d === null ? null : normalizeVec3(patch.spineTarget3d, 'evaluateAtTime.spineTarget3d');
      }
    }

    const clamped = clampPose3D(pose, pose3d, this.jointConstraints);
    return {
      t: qT,
      pose: clamped.pose,
      pose3d: clamped.pose3d,
      spaceBlend,
      position,
      rotation,
      scale,
      facing,
      expression,
      ikTargets3d,
      spineTarget3d,
    };
  }

  /**
   * Solve the full 3D skeleton at time `t` in a pure, seek-invariant pass.
   * Returns world-space `joints` (15 + `neck`), all 16 `sockets`, local `boneLengths`,
   * clamped `pose`/`pose3d`, and active `spaceBlend`.
   */
  solveSkeleton(t = 0, sceneFps = 60) {
    const st = this._resolveEvalState(t, sceneFps);
    const { pose, pose3d, spaceBlend, position, rotation, scale, facing, ikTargets3d, spineTarget3d } = st;
    const p = this.proportions;
    const f = facing >= 0 ? 1 : -1;

    const Rworld = buildEulerMat3(rotation);
    const RworldT = mat3Transpose(Rworld);
    const toWorld = (localPt) => {
      const r = mat3MulVec3(Rworld, [localPt[0] * scale, localPt[1] * scale, localPt[2] * scale]);
      return [
        normZero(position[0] + r[0]),
        normZero(position[1] + r[1]),
        normZero(position[2] + r[2]),
      ];
    };
    const toLocal = (worldPt) => {
      const d = [worldPt[0] - position[0], worldPt[1] - position[1], worldPt[2] - position[2]];
      const r = mat3MulVec3(RworldT, d);
      return [r[0] / scale, r[1] / scale, r[2] / scale];
    };

    // 1. Spine local FK: Ry(f * torsoTilt) * Rx(lateral * sb) * Rz(twist * sb)
    let Rtorso = mat3Mul(
      rotY(f * pose.torsoTilt),
      mat3Mul(rotX(pose3d.torsoTilt.abduction * spaceBlend), rotZ(pose3d.torsoTilt.twist * spaceBlend)),
    );
    const RheadLocal = mat3Mul(
      rotY(f * pose.headTilt),
      mat3Mul(rotX(pose3d.headTilt.abduction * spaceBlend), rotZ(pose3d.headTilt.twist * spaceBlend)),
    );
    let Rhead = mat3Mul(Rtorso, RheadLocal);

    const pelvisL = [0, 0, 0];
    let torsoL = mat3MulVec3(Rtorso, [0, 0, p.torsoLen]);
    const headDist = p.neckLen + p.headRadius;
    let headL = vec3Add(torsoL, mat3MulVec3(Rhead, [0, 0, headDist]));

    // Optional multi-link FABRIK spine reach (keeps local y = 0 strictly flat at spaceBlend === 0)
    if (spineTarget3d) {
      const oldTorsoDir = vec3Normalize(mat3MulVec3(Rtorso, [0, 0, 1]));
      const oldHeadDir = vec3Normalize(mat3MulVec3(Rhead, [0, 0, 1]));
      const rawLocalGoal = toLocal(spineTarget3d);
      const localGoal = spaceBlend < 1
        ? [rawLocalGoal[0], normZero(rawLocalGoal[1] * spaceBlend), rawLocalGoal[2]]
        : rawLocalGoal;
      const chainRes = solveFabrikChain3D([pelvisL, torsoL, headL], localGoal, {
        solver: 'fabrik',
        maxIterations: 16,
        tolerance: 1e-4,
      });
      torsoL = chainRes.points[1];
      headL = chainRes.points[2];
      const rotateMat3MinimalArc = (mat, oldDir, newDir) => {
        const d = clamp(vec3Dot(oldDir, newDir), -1, 1);
        if (d >= 1 - 1e-12) return mat;
        let axis;
        let angle;
        if (d < -1 + 1e-12) {
          axis = deterministicOrthoAxis(oldDir);
          angle = Math.PI;
        } else {
          axis = vec3Normalize(vec3Cross(oldDir, newDir));
          angle = Math.acos(d);
        }
        const col0 = rotateVectorByAxisAngle([mat[0][0], mat[1][0], mat[2][0]], axis, angle);
        const col1 = rotateVectorByAxisAngle([mat[0][1], mat[1][1], mat[2][1]], axis, angle);
        const col2 = rotateVectorByAxisAngle([mat[0][2], mat[1][2], mat[2][2]], axis, angle);
        return [
          [col0[0], col1[0], col2[0]],
          [col0[1], col1[1], col2[1]],
          [col0[2], col1[2], col2[2]],
        ];
      };
      const bentTorsoLen = vec3Length(torsoL);
      if (bentTorsoLen > 1e-9) {
        Rtorso = rotateMat3MinimalArc(Rtorso, oldTorsoDir, vec3Scale(torsoL, 1 / bentTorsoLen));
      }
      const bentHeadVec = vec3Sub(headL, torsoL);
      const bentHeadLen = vec3Length(bentHeadVec);
      if (bentHeadLen > 1e-9) {
        Rhead = rotateMat3MinimalArc(Rhead, oldHeadDir, vec3Scale(bentHeadVec, 1 / bentHeadLen));
      }
    }

    // Neck socket sits halfway between torso and neckEnd (base of head sphere)
    const headVec = vec3Sub(headL, torsoL);
    const hLen = vec3Length(headVec);
    const headDir = hLen > 1e-9 ? vec3Scale(headVec, 1 / hLen) : [0, 0, 1];
    const neckEndL = hLen > p.headRadius + 1e-9
      ? vec3Sub(headL, vec3Scale(headDir, p.headRadius))
      : [...torsoL];
    const neckL = vec3Scale(vec3Add(torsoL, neckEndL), 0.5);

    // 2. Volumetric lateral shoulder/hip separation strictly scaled by `spaceBlend`
    const shHalf = 0.5 * p.shoulderWidth3D * spaceBlend;
    const hipHalf = 0.5 * p.hipWidth3D * spaceBlend;
    const shoulderLL = vec3Add(torsoL, mat3MulVec3(Rtorso, [0, shHalf, 0]));
    const shoulderRL = vec3Add(torsoL, mat3MulVec3(Rtorso, [0, -shHalf, 0]));
    const hipLL = [0, hipHalf, 0];
    const hipRL = [0, -hipHalf, 0];

    // 3. Arms FK (matches StickCharacterRig identically at spaceBlend === 0)
    const solveArmFK = (shoulderPos, boneS, boneE, sideSign) => {
      const Rupper = mat3Mul(
        rotY(-f * pose[boneS]),
        mat3Mul(
          rotX(sideSign * pose3d[boneS].abduction * spaceBlend),
          rotZ(pose3d[boneS].twist * spaceBlend),
        ),
      );
      const Rfore = mat3Mul(
        Rupper,
        mat3Mul(rotY(-f * pose[boneE]), rotZ(pose3d[boneE].twist * spaceBlend)),
      );
      const elbow = vec3Add(shoulderPos, mat3MulVec3(Rupper, [0, 0, -p.upperArmLen]));
      const hand = vec3Add(elbow, mat3MulVec3(Rfore, [0, 0, -p.forearmLen]));
      return { elbow, hand };
    };

    const armL = solveArmFK(shoulderLL, 'shoulderL', 'elbowL', 1);
    const armR = solveArmFK(shoulderRL, 'shoulderR', 'elbowR', -1);

    // 4. Legs FK (anatomical backward knee bend matching StickCharacterRig)
    const solveLegFK = (hipPos, boneH, boneK, sideSign) => {
      const Rthigh = mat3Mul(
        rotY(-f * pose[boneH]),
        mat3Mul(
          rotX(sideSign * pose3d[boneH].abduction * spaceBlend),
          rotZ(pose3d[boneH].twist * spaceBlend),
        ),
      );
      const Rshin = mat3Mul(
        Rthigh,
        mat3Mul(rotY(f * pose[boneK]), rotZ(pose3d[boneK].twist * spaceBlend)),
      );
      const knee = vec3Add(hipPos, mat3MulVec3(Rthigh, [0, 0, -p.thighLen]));
      const foot = vec3Add(knee, mat3MulVec3(Rshin, [0, 0, -p.shinLen]));
      return { knee, foot };
    };

    const legL = solveLegFK(hipLL, 'hipL', 'kneeL', 1);
    const legR = solveLegFK(hipRL, 'hipR', 'kneeR', -1);

    // Convert initial joints to world space so 3D IK targets & `groundZ` act in exact world space
    const pelvis = toWorld(pelvisL);
    const torso = toWorld(torsoL);
    const neck = toWorld(neckL);
    const neckEnd = toWorld(neckEndL);
    const head = toWorld(headL);
    const shoulderL = toWorld(shoulderLL);
    const shoulderR = toWorld(shoulderRL);
    let elbowL = toWorld(armL.elbow);
    let handL = toWorld(armL.hand);
    let elbowR = toWorld(armR.elbow);
    let handR = toWorld(armR.hand);
    const hipL = toWorld(hipLL);
    const hipR = toWorld(hipRL);
    let kneeL = toWorld(legL.knee);
    let footL = toWorld(legL.foot);
    let kneeR = toWorld(legR.knee);
    let footR = toWorld(legR.foot);

    // 5. Analytical 3D 2-Bone IK Overrides + World Ground-Plane Clamp
    const defaultPole = (localPole) => mat3MulVec3(Rworld, localPole);
    if (ikTargets3d.handL) {
      const pole = ikTargets3d.poleVectors.handL ?? defaultPole([-f, 0.35 * spaceBlend, 0]);
      const res = solveTwoBoneIK3D(shoulderL, ikTargets3d.handL, p.upperArmLen * scale, p.forearmLen * scale, pole, { groundZ: this.groundZ });
      elbowL = res.mid;
      handL = res.end;
    }
    if (ikTargets3d.handR) {
      const pole = ikTargets3d.poleVectors.handR ?? defaultPole([-f, -0.35 * spaceBlend, 0]);
      const res = solveTwoBoneIK3D(shoulderR, ikTargets3d.handR, p.upperArmLen * scale, p.forearmLen * scale, pole, { groundZ: this.groundZ });
      elbowR = res.mid;
      handR = res.end;
    }
    if (ikTargets3d.footL) {
      const pole = ikTargets3d.poleVectors.footL ?? defaultPole([f, 0.15 * spaceBlend, 0]);
      const res = solveTwoBoneIK3D(hipL, ikTargets3d.footL, p.thighLen * scale, p.shinLen * scale, pole, { groundZ: this.groundZ });
      kneeL = res.mid;
      footL = res.end;
    } else if (this.groundZ !== null && footL[2] < this.groundZ) {
      const pole = defaultPole([f, 0.15 * spaceBlend, 0]);
      const res = solveTwoBoneIK3D(hipL, [footL[0], footL[1], this.groundZ], p.thighLen * scale, p.shinLen * scale, pole, { groundZ: this.groundZ });
      kneeL = res.mid;
      footL = res.end;
    }
    if (ikTargets3d.footR) {
      const pole = ikTargets3d.poleVectors.footR ?? defaultPole([f, -0.15 * spaceBlend, 0]);
      const res = solveTwoBoneIK3D(hipR, ikTargets3d.footR, p.thighLen * scale, p.shinLen * scale, pole, { groundZ: this.groundZ });
      kneeR = res.mid;
      footR = res.end;
    } else if (this.groundZ !== null && footR[2] < this.groundZ) {
      const pole = defaultPole([f, -0.15 * spaceBlend, 0]);
      const res = solveTwoBoneIK3D(hipR, [footR[0], footR[1], this.groundZ], p.thighLen * scale, p.shinLen * scale, pole, { groundZ: this.groundZ });
      kneeR = res.mid;
      footR = res.end;
    }

    const joints = {
      pelvis,
      torso,
      neck,
      head,
      shoulderL,
      elbowL,
      handL,
      shoulderR,
      elbowR,
      handR,
      hipL,
      kneeL,
      footL,
      hipR,
      kneeR,
      footR,
    };

    const sockets = {};
    for (const sName of STICK_PROP_SOCKETS) {
      sockets[sName] = [...joints[sName]];
    }

    const boneLengths = {
      torso: normZero(vec3Length(vec3Sub(torso, pelvis)) / scale),
      neckHead: normZero(vec3Length(vec3Sub(head, torso)) / scale),
      upperArmL: normZero(vec3Length(vec3Sub(elbowL, shoulderL)) / scale),
      forearmL: normZero(vec3Length(vec3Sub(handL, elbowL)) / scale),
      upperArmR: normZero(vec3Length(vec3Sub(elbowR, shoulderR)) / scale),
      forearmR: normZero(vec3Length(vec3Sub(handR, elbowR)) / scale),
      thighL: normZero(vec3Length(vec3Sub(kneeL, hipL)) / scale),
      shinL: normZero(vec3Length(vec3Sub(footL, kneeL)) / scale),
      thighR: normZero(vec3Length(vec3Sub(kneeR, hipR)) / scale),
      shinR: normZero(vec3Length(vec3Sub(footR, kneeR)) / scale),
    };

    const headMatWorld = mat3Mul(Rworld, Rhead);
    const forwardWorld = mat3MulVec3(headMatWorld, [f, 0, 0]);
    const rightWorld = mat3MulVec3(headMatWorld, [0, f, 0]);
    const upWorld = mat3MulVec3(headMatWorld, [0, 0, 1]);
    const bodyForward = mat3MulVec3(Rworld, [f, 0, 0]);

    return {
      joints,
      sockets,
      boneLengths,
      pose,
      pose3d,
      spaceBlend,
      expression: st.expression,
      facing,
      scale,
      _neckEnd: neckEnd,
      _headAxes: { forward: forwardWorld, right: rightWorld, up: upWorld },
      _bodyForward: bodyForward,
      _worldMat: Rworld,
    };
  }

  getSocketWorld3D(socketName, t = 0, sceneFps = null) {
    if (typeof socketName !== 'string' || !SOCKET_SET.has(socketName)) {
      throw new RangeError(
        `Unknown CharacterRig3D socket "${String(socketName)}"; expected one of: ${STICK_PROP_SOCKETS.join(', ')}`,
      );
    }
    const effSceneFps = sceneFps !== null && sceneFps !== undefined
      ? sceneFps
      : (this._lastSceneFps ?? this.sceneFps ?? 60);
    const skel = this.solveSkeleton(t, effSceneFps);
    return [...skel.sockets[socketName]];
  }

  getSocketScreen2D(socketName, viewport, t = 0, sceneFps = null) {
    const effSceneFps = sceneFps !== null && sceneFps !== undefined
      ? sceneFps
      : (viewport?._stage?.fps ?? this._lastSceneFps ?? this.sceneFps ?? 60);
    const pt3 = this.getSocketWorld3D(socketName, t, effSceneFps);
    if (!viewport || typeof viewport !== 'object') {
      throw new TypeError('getSocketScreen2D requires a Viewport3D or Camera3D instance');
    }
    let proj;
    if (typeof viewport.projectToWorld === 'function') {
      proj = viewport.projectToWorld(pt3, t);
    } else if (typeof viewport.project === 'function') {
      proj = viewport.project(pt3, t);
    } else if (viewport.camera3d && typeof viewport.camera3d.project === 'function') {
      proj = viewport.camera3d.project(pt3, t);
    } else {
      throw new TypeError('getSocketScreen2D viewport must expose projectToWorld() or project()');
    }
    return {
      x: normZero(proj.x),
      y: normZero(proj.y),
      depth: normZero(proj.depth),
      visible: Boolean(proj.visible),
    };
  }

  _emitHeadItems(out, skel, renderCtx) {
    const { camera, basis, lightDir, ambientLight, specularStrength } = renderCtx;
    const { joints, spaceBlend, scale, expression, _headAxes } = skel;
    const headCenter = joints.head;
    const headRadiusWorld = this.proportions.headRadius * scale * lerp(1, this.proportions.headScale3D, spaceBlend);
    const headProj = camera.project(headCenter, renderCtx.t, basis);
    if (!headProj.visible) return;

    const headPxRadius = Math.max(2, headRadiusWorld * headProj.scale);
    const strokeW = Math.max(1.2, this.proportions.limbRadius * 1.15 * scale * headProj.scale);
    const baseOp = this.opacity;
    const normalizedFill = typeof this.fill === 'string' ? this.fill.trim().toLowerCase() : '';
    const hasRawFill = Boolean(normalizedFill) && normalizedFill !== 'none' && normalizedFill !== 'transparent';
    const parsedFill = hasRawFill ? parseCssColor3D(this.fill) : null;
    const hasHeadFill = Boolean(parsedFill && parsedFill.a > 0.001);
    const isOpaqueHeadFill = Boolean(parsedFill && parsedFill.a >= 0.999);
    const useShaded3D = hasHeadFill && spaceBlend > 0.05 && this.headShading !== 'flat';

    // Crisp outer disc / silhouette backing (skip backing fill on semi-transparent shaded spheres
    // so facets do not double-composite alpha; draw shaded rim ring cleanly in a separate pass).
    if (!useShaded3D) {
      out.push({
        kind: 'point',
        x: headProj.x,
        y: headProj.y,
        radius: headPxRadius,
        depth: headProj.depth,
        layerBias: this.layerBias,
        fill: hasHeadFill ? this.fill : null,
        stroke: strokeW > 0 ? this.stroke : null,
        strokeWidth: strokeW,
        opacity: baseOp,
      });
    } else {
      if (isOpaqueHeadFill) {
        out.push({
          kind: 'point',
          x: headProj.x,
          y: headProj.y,
          radius: headPxRadius,
          depth: headProj.depth + headRadiusWorld * 0.04,
          layerBias: this.layerBias,
          fill: this.fill,
          stroke: null,
          strokeWidth: 0,
          opacity: baseOp,
        });
      }
      if (strokeW > 0) {
        out.push({
          kind: 'point',
          x: headProj.x,
          y: headProj.y,
          radius: headPxRadius,
          depth: headProj.depth - headRadiusWorld * 0.001,
          layerBias: this.layerBias,
          fill: null,
          stroke: this.stroke,
          strokeWidth: strokeW,
          opacity: baseOp,
        });
      }
    }

    const isOrtho = camera.projection === 'orthographic';
    const camPos = basis.camPos;
    const camDir = basis.camDir;

    // Volumetric lat-lon shaded sphere facets fitted strictly inside the rim outline inner edge
    if (useShaded3D) {
      const rimInnerPx = Math.max(1, headPxRadius - strokeW * 0.5);
      const facetRadius = headRadiusWorld * Math.min(0.985, rimInnerPx / headPxRadius);
      const latBands = this.headSegments;
      const lonBands = this.headSegments * 2;
      const rings = new Array(latBands + 1);
      for (let lat = 0; lat <= latBands; lat++) {
        const phi = (lat / latBands) * Math.PI;
        const sinP = Math.sin(phi);
        const cosP = Math.cos(phi);
        const ring = new Array(lonBands + 1);
        for (let lon = 0; lon <= lonBands; lon++) {
          const theta = (lon / lonBands) * Math.PI * 2;
          const nx = sinP * Math.cos(theta);
          const ny = sinP * Math.sin(theta);
          const nz = cosP;
          const wp = [
            headCenter[0] + nx * facetRadius,
            headCenter[1] + ny * facetRadius,
            headCenter[2] + nz * facetRadius,
          ];
          const pr = camera.project(wp, renderCtx.t, basis);
          ring[lon] = { wp, n: [nx, ny, nz], pr };
        }
        rings[lat] = ring;
      }

      const shadeBase = this.fill;
      const facetAlpha = clamp((spaceBlend - 0.05) / 0.95, 0, 1);

      for (let lat = 0; lat < latBands; lat++) {
        for (let lon = 0; lon < lonBands; lon++) {
          const v00 = rings[lat][lon];
          const v01 = rings[lat][lon + 1];
          const v11 = rings[lat + 1][lon + 1];
          const v10 = rings[lat + 1][lon];
          if (!v00.pr.visible || !v01.pr.visible || !v11.pr.visible || !v10.pr.visible) continue;

          const nx = 0.25 * (v00.n[0] + v01.n[0] + v11.n[0] + v10.n[0]);
          const ny = 0.25 * (v00.n[1] + v01.n[1] + v11.n[1] + v10.n[1]);
          const nz = 0.25 * (v00.n[2] + v01.n[2] + v11.n[2] + v10.n[2]);
          const fcx = 0.25 * (v00.wp[0] + v01.wp[0] + v11.wp[0] + v10.wp[0]);
          const fcy = 0.25 * (v00.wp[1] + v01.wp[1] + v11.wp[1] + v10.wp[1]);
          const fcz = 0.25 * (v00.wp[2] + v01.wp[2] + v11.wp[2] + v10.wp[2]);
          const viewVec = isOrtho
            ? camDir
            : vec3Normalize([camPos[0] - fcx, camPos[1] - fcy, camPos[2] - fcz]);
          const facingDot = nx * viewVec[0] + ny * viewVec[1] + nz * viewVec[2];
          if (facingDot < -0.05) continue;

          const avgDepth = 0.25 * (v00.pr.depth + v01.pr.depth + v11.pr.depth + v10.pr.depth);
          let fillCol;
          if (this.headShading === 'toon') {
            fillCol = quantizeToonColor(shadeBase, [nx, ny, nz], viewVec, lightDir, ambientLight ?? 0.36, 4, 1);
          } else {
            fillCol = shadeColor3D(shadeBase, [nx, ny, nz], viewVec, lightDir, ambientLight ?? 0.40, specularStrength ?? 0.28, 1);
          }
          if (facetAlpha < 0.999) {
            fillCol = blendColorCss(shadeBase, fillCol, facetAlpha);
          }

          out.push({
            kind: 'face',
            pts: [
              { x: v00.pr.x, y: v00.pr.y },
              { x: v01.pr.x, y: v01.pr.y },
              { x: v11.pr.x, y: v11.pr.y },
              { x: v10.pr.x, y: v10.pr.y },
            ],
            depth: avgDepth,
            layerBias: this.layerBias,
            fill: fillCol,
            stroke: isOpaqueHeadFill ? fillCol : null,
            strokeWidth: isOpaqueHeadFill ? 0.75 : 0,
            opacity: baseOp,
          });
        }
      }
    }

    // Optional surgical accent headband & trailing ribbon tail (zero scalloped round-cap beads)
    const fwd = vec3Normalize(_headAxes.forward);
    const right = vec3Normalize(_headAxes.right);
    const up = vec3Normalize(_headAxes.up);
    if (this.showAccentBand) {
      const bandColor = this.accentColor || PALETTE.accentAmber;
      const bandZFrac = 0.46;
      const bandR = Math.sqrt(1 - bandZFrac * bandZFrac) * headRadiusWorld * 1.035;
      const bandZ = headRadiusWorld * bandZFrac;
      const bandW = Math.max(2, strokeW * 1.15);
      const bandBias = this.layerBias + 0.001;
      if (spaceBlend > 0.05) {
        const segs = clamp(Math.round(headPxRadius * 0.45), 16, 48);
        const bandHalfH = Math.max(headRadiusWorld * 0.065, (bandW * 0.5) / Math.max(1e-3, headProj.scale));
        for (let i = 0; i < segs; i++) {
          const a0 = (i / segs) * Math.PI * 2;
          const a1 = ((i + 1) / segs) * Math.PI * 2;
          const aMid = 0.5 * (a0 + a1);
          const nMid = [
            fwd[0] * Math.cos(aMid) + right[0] * Math.sin(aMid),
            fwd[1] * Math.cos(aMid) + right[1] * Math.sin(aMid),
            fwd[2] * Math.cos(aMid) + right[2] * Math.sin(aMid),
          ];
          const midPt = [
            headCenter[0] + up[0] * bandZ + nMid[0] * bandR,
            headCenter[1] + up[1] * bandZ + nMid[1] * bandR,
            headCenter[2] + up[2] * bandZ + nMid[2] * bandR,
          ];
          const viewVec = isOrtho
            ? camDir
            : vec3Normalize([camPos[0] - midPt[0], camPos[1] - midPt[1], camPos[2] - midPt[2]]);
          if (vec3Dot(nMid, viewVec) < -0.05) continue;
          const rad0 = [
            (fwd[0] * Math.cos(a0) + right[0] * Math.sin(a0)) * bandR,
            (fwd[1] * Math.cos(a0) + right[1] * Math.sin(a0)) * bandR,
            (fwd[2] * Math.cos(a0) + right[2] * Math.sin(a0)) * bandR,
          ];
          const rad1 = [
            (fwd[0] * Math.cos(a1) + right[0] * Math.sin(a1)) * bandR,
            (fwd[1] * Math.cos(a1) + right[1] * Math.sin(a1)) * bandR,
            (fwd[2] * Math.cos(a1) + right[2] * Math.sin(a1)) * bandR,
          ];
          const p00 = [headCenter[0] + up[0] * (bandZ - bandHalfH) + rad0[0], headCenter[1] + up[1] * (bandZ - bandHalfH) + rad0[1], headCenter[2] + up[2] * (bandZ - bandHalfH) + rad0[2]];
          const p01 = [headCenter[0] + up[0] * (bandZ - bandHalfH) + rad1[0], headCenter[1] + up[1] * (bandZ - bandHalfH) + rad1[1], headCenter[2] + up[2] * (bandZ - bandHalfH) + rad1[2]];
          const p11 = [headCenter[0] + up[0] * (bandZ + bandHalfH) + rad1[0], headCenter[1] + up[1] * (bandZ + bandHalfH) + rad1[1], headCenter[2] + up[2] * (bandZ + bandHalfH) + rad1[2]];
          const p10 = [headCenter[0] + up[0] * (bandZ + bandHalfH) + rad0[0], headCenter[1] + up[1] * (bandZ + bandHalfH) + rad0[1], headCenter[2] + up[2] * (bandZ + bandHalfH) + rad0[2]];
          const pr00 = camera.project(p00, renderCtx.t, basis);
          const pr01 = camera.project(p01, renderCtx.t, basis);
          const pr11 = camera.project(p11, renderCtx.t, basis);
          const pr10 = camera.project(p10, renderCtx.t, basis);
          if (!pr00.visible || !pr01.visible || !pr11.visible || !pr10.visible) continue;
          out.push({
            kind: 'face',
            pts: [
              { x: pr00.x, y: pr00.y },
              { x: pr01.x, y: pr01.y },
              { x: pr11.x, y: pr11.y },
              { x: pr10.x, y: pr10.y },
            ],
            depth: 0.25 * (pr00.depth + pr01.depth + pr11.depth + pr10.depth),
            layerBias: bandBias,
            fill: bandColor,
            stroke: bandColor,
            strokeWidth: 0.5,
            opacity: baseOp,
          });
        }
      } else {
        // Pure flat 2D / unfilled mode: adaptive smooth butt-capped ring (zero quads, zero scallops)
        const segs = clamp(Math.round(headPxRadius * 0.45), 24, 64);
        for (let i = 0; i < segs; i++) {
          const a0 = (i / segs) * Math.PI * 2;
          const a1 = ((i + 1) / segs) * Math.PI * 2;
          const p0 = [
            headCenter[0] + up[0] * bandZ + (fwd[0] * Math.cos(a0) + right[0] * Math.sin(a0)) * bandR,
            headCenter[1] + up[1] * bandZ + (fwd[1] * Math.cos(a0) + right[1] * Math.sin(a0)) * bandR,
            headCenter[2] + up[2] * bandZ + (fwd[2] * Math.cos(a0) + right[2] * Math.sin(a0)) * bandR,
          ];
          const p1 = [
            headCenter[0] + up[0] * bandZ + (fwd[0] * Math.cos(a1) + right[0] * Math.sin(a1)) * bandR,
            headCenter[1] + up[1] * bandZ + (fwd[1] * Math.cos(a1) + right[1] * Math.sin(a1)) * bandR,
            headCenter[2] + up[2] * bandZ + (fwd[2] * Math.cos(a1) + right[2] * Math.sin(a1)) * bandR,
          ];
          const clipped = clipSegmentToNearPlane(p0, p1, basis, camera);
          if (!clipped) continue;
          out.push({
            kind: 'segment',
            x1: clipped.pr1.x,
            y1: clipped.pr1.y,
            x2: clipped.pr2.x,
            y2: clipped.pr2.y,
            depth: clipped.depth,
            layerBias: bandBias,
            stroke: bandColor,
            strokeWidth: bandW,
            lineCap: 'butt',
            opacity: baseOp,
          });
        }
      }
      // Trailing ribbon tail opposite facing direction
      const tailStart = [
        headCenter[0] + up[0] * bandZ - fwd[0] * bandR,
        headCenter[1] + up[1] * bandZ - fwd[1] * bandR,
        headCenter[2] + up[2] * bandZ - fwd[2] * bandR,
      ];
      const tailEnd = [
        tailStart[0] - fwd[0] * headRadiusWorld * 0.85 - up[0] * headRadiusWorld * 0.28,
        tailStart[1] - fwd[1] * headRadiusWorld * 0.85 - up[1] * headRadiusWorld * 0.28,
        tailStart[2] - fwd[2] * headRadiusWorld * 0.85 - up[2] * headRadiusWorld * 0.28,
      ];
      const tailClip = clipSegmentToNearPlane(tailStart, tailEnd, basis, camera);
      if (tailClip) {
        out.push({
          kind: 'segment',
          x1: tailClip.pr1.x,
          y1: tailClip.pr1.y,
          x2: tailClip.pr2.x,
          y2: tailClip.pr2.y,
          depth: tailClip.depth,
          layerBias: bandBias,
          stroke: bandColor,
          strokeWidth: bandW * 0.9,
          lineCap: 'round',
          opacity: baseOp,
        });
      }
    }

    // Minimal Obsidian facial expression across all 7 canonical `CHARACTER_EXPRESSIONS`
    if (this.showExpression) {
      const toCam = isOrtho ? camDir : vec3Normalize(vec3Sub(camPos, headCenter));
      // Smooth unit-sphere slerp from camera-facing 2D billboard (`spaceBlend = 0`) to head-forward 3D (`spaceBlend = 1`)
      // avoids zero-vector swaps or depth pops when orbiting behind the head at intermediate blend values.
      const faceDir = slerpVec3(toCam, fwd, spaceBlend, up);
      const faceDot = vec3Dot(faceDir, toCam);
      // Fade & cull facial features smoothly as the face turns away from the camera.
      if (faceDot > -0.15) {
        const faceOp = baseOp * clamp((faceDot + 0.15) / 0.30, 0, 1);
        const rawUp = slerpVec3(basis.up, up, spaceBlend, faceDir);
        const uDot = vec3Dot(rawUp, faceDir);
        const orthoUp = [
          rawUp[0] - faceDir[0] * uDot,
          rawUp[1] - faceDir[1] * uDot,
          rawUp[2] - faceDir[2] * uDot,
        ];
        const faceUp = vec3Length(orthoUp) > 1e-6 ? vec3Normalize(orthoUp) : deterministicOrthoAxis(faceDir);
        const faceRight = vec3Normalize(vec3Cross(faceUp, faceDir));

        const exprColor = this.expressionColor || ((hasHeadFill && isLightCssColor(this.fill)) ? PALETTE.bg : this.stroke);
        const surfDepth = headRadiusWorld + Math.min(headRadiusWorld * 0.045, 0.014);
        const mapFace = (uRight, uUp) => camera.project([
          headCenter[0] + faceDir[0] * surfDepth + faceRight[0] * (uRight * headRadiusWorld) + faceUp[0] * (uUp * headRadiusWorld),
          headCenter[1] + faceDir[1] * surfDepth + faceRight[1] * (uRight * headRadiusWorld) + faceUp[1] * (uUp * headRadiusWorld),
          headCenter[2] + faceDir[2] * surfDepth + faceRight[2] * (uRight * headRadiusWorld) + faceUp[2] * (uUp * headRadiusWorld),
        ], renderCtx.t, basis);
        const faceBias = this.layerBias + 0.002;
        const faceW = Math.max(1.2, headPxRadius * 0.09);
        const eyeR = Math.max(1.4, headPxRadius * 0.10);

        const pushEyeDot = (uR, uU, rMult = 1) => {
          const p = mapFace(uR, uU);
          if (!p.visible) return;
          out.push({
            kind: 'point',
            x: p.x,
            y: p.y,
            radius: eyeR * rMult,
            depth: p.depth,
            layerBias: faceBias,
            fill: exprColor,
            stroke: null,
            strokeWidth: 0,
            opacity: faceOp,
          });
        };
        const pushFaceSeg = (r0, u0, r1, u1, wMult = 1) => {
          const p0 = mapFace(r0, u0);
          const p1 = mapFace(r1, u1);
          if (!p0.visible || !p1.visible) return;
          out.push({
            kind: 'segment',
            x1: p0.x,
            y1: p0.y,
            x2: p1.x,
            y2: p1.y,
            depth: 0.5 * (p0.depth + p1.depth),
            layerBias: faceBias,
            stroke: exprColor,
            strokeWidth: faceW * wMult,
            lineCap: 'round',
            opacity: faceOp,
          });
        };
        const pushEyeRing = (uR, uU, rMult = 1.65) => {
          const p = mapFace(uR, uU);
          if (!p.visible) return;
          out.push({
            kind: 'point',
            x: p.x,
            y: p.y,
            radius: eyeR * rMult,
            depth: p.depth,
            layerBias: faceBias,
            fill: null,
            stroke: exprColor,
            strokeWidth: faceW * 0.9,
            opacity: faceOp,
          });
        };

        if (expression === 'neutral') {
          pushEyeDot(-0.28, 0.08);
          pushEyeDot(0.28, 0.08);
          pushFaceSeg(-0.18, -0.26, 0.18, -0.26);
        } else if (expression === 'curious') {
          pushEyeDot(-0.28, 0.08, 0.9);
          pushEyeDot(0.28, 0.10, 1.25);
          pushFaceSeg(-0.40, 0.28, -0.16, 0.28, 0.9);
          pushFaceSeg(0.14, 0.30, 0.28, 0.40, 0.9);
          pushFaceSeg(0.28, 0.40, 0.42, 0.30, 0.9);
          pushEyeRing(0.06, -0.28, 0.95);
        } else if (expression === 'focused') {
          pushFaceSeg(-0.40, 0.06, -0.16, 0.06, 1.05);
          pushFaceSeg(0.16, 0.06, 0.40, 0.06, 1.05);
          pushFaceSeg(-0.42, 0.28, -0.14, 0.16, 1.0);
          pushFaceSeg(0.42, 0.28, 0.14, 0.16, 1.0);
          pushFaceSeg(-0.20, -0.26, 0.20, -0.26, 1.0);
        } else if (expression === 'excited') {
          pushFaceSeg(-0.40, 0.02, -0.28, 0.18, 1.0);
          pushFaceSeg(-0.28, 0.18, -0.16, 0.02, 1.0);
          pushFaceSeg(0.16, 0.02, 0.28, 0.18, 1.0);
          pushFaceSeg(0.28, 0.18, 0.40, 0.02, 1.0);
          pushFaceSeg(-0.28, -0.18, 0, -0.38, 1.05);
          pushFaceSeg(0, -0.38, 0.28, -0.18, 1.05);
        } else if (expression === 'shocked') {
          pushEyeRing(-0.28, 0.08, 1.65);
          pushEyeRing(0.28, 0.08, 1.65);
          pushEyeDot(-0.28, 0.08, 0.45);
          pushEyeDot(0.28, 0.08, 0.45);
          pushFaceSeg(-0.40, 0.34, -0.16, 0.40, 0.85);
          pushFaceSeg(0.16, 0.40, 0.40, 0.34, 0.85);
          pushEyeRing(0.0, -0.32, 1.35);
        } else if (expression === 'proud') {
          pushFaceSeg(-0.40, 0.12, -0.28, 0.02, 1.0);
          pushFaceSeg(-0.28, 0.02, -0.16, 0.12, 1.0);
          pushFaceSeg(0.16, 0.12, 0.28, 0.02, 1.0);
          pushFaceSeg(0.28, 0.02, 0.40, 0.12, 1.0);
          pushFaceSeg(-0.40, 0.26, -0.16, 0.30, 0.85);
          pushFaceSeg(0.16, 0.30, 0.40, 0.26, 0.85);
          pushFaceSeg(-0.18, -0.24, 0.06, -0.32, 1.0);
          pushFaceSeg(0.06, -0.32, 0.26, -0.16, 1.0);
        } else if (expression === 'thinking') {
          pushEyeDot(-0.24, 0.14, 0.95);
          pushEyeDot(0.32, 0.14, 0.95);
          pushFaceSeg(-0.40, 0.28, -0.16, 0.32, 0.9);
          pushFaceSeg(0.14, 0.30, 0.28, 0.40, 0.9);
          pushFaceSeg(0.28, 0.40, 0.42, 0.30, 0.9);
          pushFaceSeg(-0.14, -0.30, 0.18, -0.22, 0.95);
        }
      }
    }
  }

  /**
   * Emit atomic `face`, `segment`, and `point` draw items for `Viewport3D`'s Painter's sort.
   * Each bone carries its own midpoint depth so actors cleanly interleave both in front of
   * AND behind `Mesh3D` props.
   */
  collectDrawItems(renderCtx, out) {
    if (!this.visible || this.opacity <= 0.001) return;
    const { camera, basis, t, viewport } = renderCtx;
    const resolvedSceneFps = viewport?._stage?.fps ?? this.sceneFps ?? this._lastSceneFps ?? 60;
    this._lastSceneFps = resolvedSceneFps;
    const skel = this.solveSkeleton(t, resolvedSceneFps);
    const { joints, spaceBlend, scale, _neckEnd, _bodyForward } = skel;
    const limbR = this.proportions.limbRadius * scale;
    const baseOp = this.opacity;

    // 1. Optional ground contact shadow disc on `groundZ`
    if (this.showShadow) {
      const shadowZ = (this.groundZ !== null
        ? this.groundZ
        : joints.pelvis[2] - (this.proportions.thighLen + this.proportions.shinLen) * scale) + 0.0008;
      const rx = (0.48 + 0.14 * spaceBlend) * scale;
      const ry = (0.28 + 0.18 * spaceBlend) * scale;
      const segs = 16;
      const pts = [];
      let dSum = 0;
      let vis = true;
      for (let i = 0; i < segs; i++) {
        const a = (i / segs) * Math.PI * 2;
        const wp = [
          joints.pelvis[0] + Math.cos(a) * rx,
          joints.pelvis[1] + Math.sin(a) * ry,
          shadowZ,
        ];
        const pr = camera.project(wp, t, basis);
        if (!pr.visible) {
          vis = false;
          break;
        }
        pts.push({ x: pr.x, y: pr.y });
        dSum += pr.depth;
      }
      if (vis && pts.length >= 3) {
        out.push({
          kind: 'face',
          pts,
          depth: dSum / pts.length,
          layerBias: this.layerBias + 0.0001,
          fill: 'rgba(0, 0, 0, 0.35)',
          stroke: null,
          strokeWidth: 0,
          opacity: baseOp,
        });
      }
    }

    const pushBone = (pA, pB, widthScale = 1.0, strokeColor = this.stroke, biasDelta = 0) => {
      const clipped = clipSegmentToNearPlane(pA, pB, basis, camera);
      if (!clipped) return;
      const midScale = 0.5 * (clipped.pr1.scale + clipped.pr2.scale);
      const pxW = Math.max(1.5, limbR * 2 * widthScale * midScale);
      out.push({
        kind: 'segment',
        x1: clipped.pr1.x,
        y1: clipped.pr1.y,
        x2: clipped.pr2.x,
        y2: clipped.pr2.y,
        depth: clipped.depth,
        layerBias: this.layerBias + biasDelta,
        stroke: strokeColor,
        strokeWidth: pxW,
        lineCap: 'round',
        opacity: baseOp,
      });
    };

    const footLenW = this.proportions.footLen * scale;
    const footFwd = vec3Scale(vec3Normalize(_bodyForward), footLenW);
    const footTipL = vec3Add(joints.footL, footFwd);
    const footTipR = vec3Add(joints.footR, footFwd);

    // 2. Skeletal bones (each depth-sorted independently against surrounding 3D props!)
    pushBone(joints.pelvis, joints.torso, 1.15);
    pushBone(joints.torso, _neckEnd, 0.95);
    if (spaceBlend > 0.01) {
      pushBone(joints.shoulderL, joints.shoulderR, 1.0);
      pushBone(joints.hipL, joints.hipR, 1.0);
    }

    pushBone(joints.shoulderL, joints.elbowL, 0.92);
    pushBone(joints.elbowL, joints.handL, 0.84);
    pushBone(joints.shoulderR, joints.elbowR, 0.92);
    pushBone(joints.elbowR, joints.handR, 0.84);

    pushBone(joints.hipL, joints.kneeL, 1.02);
    pushBone(joints.kneeL, joints.footL, 0.92);
    pushBone(joints.footL, footTipL, 0.84, this.stroke, 0.0015);

    pushBone(joints.hipR, joints.kneeR, 1.02);
    pushBone(joints.kneeR, joints.footR, 0.92);
    pushBone(joints.footR, footTipR, 0.84, this.stroke, 0.0015);

    // 3. Joint caps to eliminate corner gaps across perspective foreshortening
    const capJoints = [
      'pelvis', 'torso', 'shoulderL', 'elbowL', 'handL',
      'shoulderR', 'elbowR', 'handR', 'hipL', 'kneeL',
      'footL', 'hipR', 'kneeR', 'footR',
    ];
    for (const jName of capJoints) {
      const pr = camera.project(joints[jName], t, basis);
      if (!pr.visible) continue;
      out.push({
        kind: 'point',
        x: pr.x,
        y: pr.y,
        radius: Math.max(0.8, limbR * 0.95 * pr.scale),
        depth: pr.depth,
        layerBias: this.layerBias + (jName === 'footL' || jName === 'footR' ? 0.0015 : 0),
        fill: this.stroke,
        stroke: null,
        strokeWidth: 0,
        opacity: baseOp,
      });
    }

    // 4. Head (flat 2D disc -> shaded volumetric 3D sphere) + accent band + expression
    this._emitHeadItems(out, skel, renderCtx);
  }

  snapshotState() {
    return {
      id: this.id,
      archetype: this.archetype,
      proportions: { ...this.proportions },
      spaceBlend: this.spaceBlend,
      position: [...this.position],
      rotation: [...this.rotation],
      scale: this.scale,
      facing: this.facing,
      characterFps: this.characterFps,
      sceneFps: this.sceneFps,
      expression: this.expression,
      showExpression: this.showExpression,
      expressionColor: this.expressionColor,
      pose: { ...this.pose },
      pose3d: clonePose3D(this.pose3d),
      ikTargets3d: cloneIkTargets3D(this.ikTargets3d),
      spineTarget3d: this.spineTarget3d ? [...this.spineTarget3d] : null,
      jointConstraints: cloneConstraints(this.jointConstraints),
      groundZ: this.groundZ,
      stroke: this.stroke,
      fill: this.fill,
      accentColor: this.accentColor,
      showAccentBand: this.showAccentBand,
      headShading: this.headShading,
      showShadow: this.showShadow,
      opacity: this.opacity,
      visible: this.visible,
      layerBias: this.layerBias,
      headSegments: this.headSegments,
      evaluateAtTime: this.evaluateAtTime,
    };
  }

  restoreSnapshot(snap) {
    if (!snap || typeof snap !== 'object') return this;
    this.id = snap.id;
    this.archetype = snap.archetype;
    this.proportions = { ...snap.proportions };
    this.spaceBlend = snap.spaceBlend;
    this.position = [...snap.position];
    this.rotation = [...snap.rotation];
    this.scale = snap.scale;
    this.facing = snap.facing;
    this.characterFps = snap.characterFps;
    this.sceneFps = snap.sceneFps ?? null;
    this._lastSceneFps = this.sceneFps;
    this.expression = snap.expression;
    this.showExpression = snap.showExpression;
    this.expressionColor = snap.expressionColor;
    this.pose = { ...snap.pose };
    this.pose3d = clonePose3D(snap.pose3d);
    this.ikTargets3d = cloneIkTargets3D(snap.ikTargets3d);
    this.spineTarget3d = snap.spineTarget3d ? [...snap.spineTarget3d] : null;
    this.jointConstraints = cloneConstraints(snap.jointConstraints);
    this.groundZ = snap.groundZ;
    this.stroke = snap.stroke;
    this.fill = snap.fill;
    this.accentColor = snap.accentColor;
    this.showAccentBand = snap.showAccentBand;
    this.headShading = snap.headShading;
    this.showShadow = snap.showShadow;
    this.opacity = snap.opacity;
    this.visible = snap.visible;
    this.layerBias = snap.layerBias;
    this.headSegments = snap.headSegments;
    this.evaluateAtTime = snap.evaluateAtTime ?? null;
    return this;
  }

  captureInitialState() {
    this._initialState = this.snapshotState();
    return this;
  }

  resetToInitialState() {
    if (this._initialState) this.restoreSnapshot(this._initialState);
    return this;
  }

  copy() {
    return new CharacterRig3D(this.snapshotState());
  }
}

export function createCharacterRig3D(opts = {}) {
  return new CharacterRig3D(opts);
}

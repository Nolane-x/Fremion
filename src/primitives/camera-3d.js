/**
 * Pure Canvas2D 3D Camera, Math Primitives & Painter's-Sort Viewport (W8-M3 / ADR-033)
 *
 * - 100% browser-safe pure JS ESM (ZERO WebGL / ZERO Three.js / ZERO node:*).
 * - Right-handed Z-up Manim convention (+z UP) with gimbal-safe basis (zero pole singularity at phi = 0 or pi).
 * - Strictly integer-frame deterministic: ambient rotation is a pure function of `t` (zero `dt` accumulators).
 * - Deterministic Painter's depth sort with `layerBias` and stable tie-breaking `itemIndex`.
 * - `pinNodeTo3D()` pins any 2D Fremion Node (including `#fm-math-layer` KaTeX `MathExpr`) to 3D points.
 */

import { Node, deepClone, invertMatrix, transformPoint } from '../core/node.js';
import { PALETTE, TYPOGRAPHY } from '../core/palette.js';
import { clamp, lerp } from '../core/easing.js';
import { normalizeNfc, resolveFontFamily } from './text-node.js';

const VALID_PROJECTIONS = new Set(['perspective', 'orthographic']);
const VALID_AMBIENT_AXES = new Set(['theta', 'phi', 'gamma']);
const VALID_CAMERA_MOVE_KEYS = new Set([
  'phi',
  'theta',
  'gamma',
  'zoom',
  'distance',
  'focalLength',
  'focalDistance',
  'scalePx',
  'target',
  'frameCenter',
]);
const ANGULAR_MOVE_KEYS = new Set(['phi', 'theta', 'gamma']);

function shortestAngleDeltaLocal(start, end) {
  const twoPi = Math.PI * 2;
  let d = ((end - start + Math.PI) % twoPi + twoPi) % twoPi - Math.PI;
  if (d === -Math.PI && end > start) d = Math.PI;
  return normZero(d);
}

function computeGammaForUp(phi, theta, upRef) {
  const sinPhi = Math.sin(phi);
  const cosPhi = Math.cos(phi);
  const sinTh = Math.sin(theta);
  const cosTh = Math.cos(theta);
  const camDir = [sinPhi * cosTh, sinPhi * sinTh, cosPhi];
  const dotUpDir = upRef[0] * camDir[0] + upRef[1] * camDir[1] + upRef[2] * camDir[2];
  const projUp = [
    upRef[0] - camDir[0] * dotUpDir,
    upRef[1] - camDir[1] * dotUpDir,
    upRef[2] - camDir[2] * dotUpDir,
  ];
  const projLen = Math.hypot(projUp[0], projUp[1], projUp[2]);
  if (projLen > 1e-9) {
    const upDesired = [projUp[0] / projLen, projUp[1] / projLen, projUp[2] / projLen];
    const right0 = [-sinTh, cosTh, 0];
    const up0 = [-cosPhi * cosTh, -cosPhi * sinTh, sinPhi];
    const sinG = -(upDesired[0] * right0[0] + upDesired[1] * right0[1] + upDesired[2] * right0[2]);
    const cosG = upDesired[0] * up0[0] + upDesired[1] * up0[1] + upDesired[2] * up0[2];
    return normZero(Math.atan2(sinG, cosG));
  }
  return 0;
}

function normZero(v) {
  return Object.is(v, -0) || v === 0 ? 0 : v;
}

function assertFiniteNumber(val, label) {
  if (typeof val !== 'number') {
    throw new TypeError(`${label} must be a number, got ${val === null ? 'null' : typeof val}`);
  }
  if (!Number.isFinite(val)) {
    throw new RangeError(`${label} must be a finite number, got ${val}`);
  }
  return normZero(val);
}

function assertPositiveFinite(val, label) {
  const n = assertFiniteNumber(val, label);
  if (n <= 0) {
    throw new RangeError(`${label} must be > 0, got ${val}`);
  }
  return n;
}

// ============================================================================
// Pure 3D Vector & 3x3 Matrix Math (Finite-Validated, -0 -> 0)
// ============================================================================

export function normalizeVec3(v, label = 'vector') {
  if (!v || typeof v !== 'object') {
    throw new TypeError(`${label} must be a [x, y, z] array or { x, y, z } object`);
  }
  let x;
  let y;
  let z;
  if (Array.isArray(v) || ArrayBuffer.isView(v)) {
    if (v.length !== 3) {
      throw new RangeError(`${label} array must have exactly 3 components, got ${v.length}`);
    }
    x = v[0];
    y = v[1];
    z = v[2];
  } else {
    if (v.x === undefined || v.y === undefined || v.z === undefined) {
      throw new TypeError(`${label} object must define x, y, and z`);
    }
    x = v.x;
    y = v.y;
    z = v.z;
  }
  return [
    assertFiniteNumber(x, `${label}[0]`),
    assertFiniteNumber(y, `${label}[1]`),
    assertFiniteNumber(z, `${label}[2]`),
  ];
}

export function vec3Add(a, b) {
  const va = normalizeVec3(a, 'a');
  const vb = normalizeVec3(b, 'b');
  return [
    assertFiniteNumber(va[0] + vb[0], 'vec3Add[0]'),
    assertFiniteNumber(va[1] + vb[1], 'vec3Add[1]'),
    assertFiniteNumber(va[2] + vb[2], 'vec3Add[2]'),
  ];
}

export function vec3Sub(a, b) {
  const va = normalizeVec3(a, 'a');
  const vb = normalizeVec3(b, 'b');
  return [
    assertFiniteNumber(va[0] - vb[0], 'vec3Sub[0]'),
    assertFiniteNumber(va[1] - vb[1], 'vec3Sub[1]'),
    assertFiniteNumber(va[2] - vb[2], 'vec3Sub[2]'),
  ];
}

export function vec3Scale(v, s) {
  const vv = normalizeVec3(v, 'v');
  const scalar = assertFiniteNumber(s, 'scale');
  return [
    assertFiniteNumber(vv[0] * scalar, 'vec3Scale[0]'),
    assertFiniteNumber(vv[1] * scalar, 'vec3Scale[1]'),
    assertFiniteNumber(vv[2] * scalar, 'vec3Scale[2]'),
  ];
}

export function vec3Dot(a, b) {
  const va = normalizeVec3(a, 'a');
  const vb = normalizeVec3(b, 'b');
  return assertFiniteNumber(va[0] * vb[0] + va[1] * vb[1] + va[2] * vb[2], 'vec3Dot');
}

export function vec3Cross(a, b) {
  const va = normalizeVec3(a, 'a');
  const vb = normalizeVec3(b, 'b');
  return [
    assertFiniteNumber(va[1] * vb[2] - va[2] * vb[1], 'vec3Cross[0]'),
    assertFiniteNumber(va[2] * vb[0] - va[0] * vb[2], 'vec3Cross[1]'),
    assertFiniteNumber(va[0] * vb[1] - va[1] * vb[0], 'vec3Cross[2]'),
  ];
}

export function vec3Length(v) {
  const vv = normalizeVec3(v, 'v');
  return assertFiniteNumber(Math.hypot(vv[0], vv[1], vv[2]), 'vec3Length');
}

export function vec3Normalize(v) {
  const vv = normalizeVec3(v, 'v');
  const len = Math.hypot(vv[0], vv[1], vv[2]);
  if (!Number.isFinite(len) || len < 1e-12) {
    throw new RangeError('Cannot normalize zero-length 3D vector');
  }
  return [
    normZero(vv[0] / len),
    normZero(vv[1] / len),
    normZero(vv[2] / len),
  ];
}

export function vec3Lerp(a, b, t) {
  const va = normalizeVec3(a, 'a');
  const vb = normalizeVec3(b, 'b');
  const u = assertFiniteNumber(t, 't');
  return [
    assertFiniteNumber(lerp(va[0], vb[0], u), 'vec3Lerp[0]'),
    assertFiniteNumber(lerp(va[1], vb[1], u), 'vec3Lerp[1]'),
    assertFiniteNumber(lerp(va[2], vb[2], u), 'vec3Lerp[2]'),
  ];
}

export function normalizeMatrix3x3(m, label = 'matrix') {
  if (!Array.isArray(m)) {
    throw new TypeError(`${label} must be a 3x3 array or 9-element flat array`);
  }
  const allArrayRows = m.length > 0 && m.every((entry) => Array.isArray(entry));
  if (m.length === 9 && !allArrayRows) {
    const out = [
      [
        assertFiniteNumber(m[0], `${label}[0]`),
        assertFiniteNumber(m[1], `${label}[1]`),
        assertFiniteNumber(m[2], `${label}[2]`),
      ],
      [
        assertFiniteNumber(m[3], `${label}[3]`),
        assertFiniteNumber(m[4], `${label}[4]`),
        assertFiniteNumber(m[5], `${label}[5]`),
      ],
      [
        assertFiniteNumber(m[6], `${label}[6]`),
        assertFiniteNumber(m[7], `${label}[7]`),
        assertFiniteNumber(m[8], `${label}[8]`),
      ],
    ];
    return out;
  }
  const hasArrayRow = m.some((entry) => Array.isArray(entry));
  if (m.length !== 3 || !hasArrayRow) {
    throw new RangeError(`${label} must have 3 rows (or 9 flat numbers), got length ${m.length}`);
  }
  const out = new Array(3);
  for (let r = 0; r < 3; r++) {
    const row = m[r];
    if (!Array.isArray(row)) {
      throw new TypeError(`${label}[${r}] must be an array of 3 numbers`);
    }
    if (row.length !== 3) {
      throw new RangeError(`${label}[${r}] must have 3 columns, got ${row.length}`);
    }
    out[r] = [
      assertFiniteNumber(row[0], `${label}[${r}][0]`),
      assertFiniteNumber(row[1], `${label}[${r}][1]`),
      assertFiniteNumber(row[2], `${label}[${r}][2]`),
    ];
  }
  return out;
}

export function mat3MulVec3(m, v) {
  const M = normalizeMatrix3x3(m, 'm');
  const vv = normalizeVec3(v, 'v');
  return [
    assertFiniteNumber(M[0][0] * vv[0] + M[0][1] * vv[1] + M[0][2] * vv[2], 'mat3MulVec3[0]'),
    assertFiniteNumber(M[1][0] * vv[0] + M[1][1] * vv[1] + M[1][2] * vv[2], 'mat3MulVec3[1]'),
    assertFiniteNumber(M[2][0] * vv[0] + M[2][1] * vv[1] + M[2][2] * vv[2], 'mat3MulVec3[2]'),
  ];
}

export function mat3Mul(a, b) {
  const A = normalizeMatrix3x3(a, 'a');
  const B = normalizeMatrix3x3(b, 'b');
  const out = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      out[r][c] = assertFiniteNumber(
        A[r][0] * B[0][c] + A[r][1] * B[1][c] + A[r][2] * B[2][c],
        `mat3Mul[${r}][${c}]`,
      );
    }
  }
  return out;
}

export function mat3Determinant(m) {
  const M = normalizeMatrix3x3(m, 'm');
  const det = (
    M[0][0] * (M[1][1] * M[2][2] - M[1][2] * M[2][1])
    - M[0][1] * (M[1][0] * M[2][2] - M[1][2] * M[2][0])
    + M[0][2] * (M[1][0] * M[2][1] - M[1][1] * M[2][0])
  );
  return assertFiniteNumber(det, 'mat3Determinant');
}

export function mat3Transpose(m) {
  const M = normalizeMatrix3x3(m, 'm');
  return [
    [M[0][0], M[1][0], M[2][0]],
    [M[0][1], M[1][1], M[2][1]],
    [M[0][2], M[1][2], M[2][2]],
  ];
}

export function mat3Inverse(m, eps = 1e-12) {
  const M = normalizeMatrix3x3(m, 'm');
  const tol = assertFiniteNumber(eps, 'eps');
  let maxAbs = 0;
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      const a = Math.abs(M[r][c]);
      if (a > maxAbs) maxAbs = a;
    }
  }
  if (!Number.isFinite(maxAbs) || maxAbs === 0) {
    throw new RangeError('mat3Inverse: matrix is singular (det=0)');
  }
  const s00 = M[0][0] / maxAbs;
  const s01 = M[0][1] / maxAbs;
  const s02 = M[0][2] / maxAbs;
  const s10 = M[1][0] / maxAbs;
  const s11 = M[1][1] / maxAbs;
  const s12 = M[1][2] / maxAbs;
  const s20 = M[2][0] / maxAbs;
  const s21 = M[2][1] / maxAbs;
  const s22 = M[2][2] / maxAbs;

  const c00 = s11 * s22 - s12 * s21;
  const c01 = -(s10 * s22 - s12 * s20);
  const c02 = s10 * s21 - s11 * s20;
  const detS = s00 * c00 + s01 * c01 + s02 * c02;
  if (!Number.isFinite(detS) || Math.abs(detS) <= tol) {
    throw new RangeError(`mat3Inverse: matrix is singular (scaled det=${detS})`);
  }
  const invDetS = 1 / detS;
  const c10 = -(s01 * s22 - s02 * s21);
  const c11 = s00 * s22 - s02 * s20;
  const c12 = -(s00 * s21 - s01 * s20);
  const c20 = s01 * s12 - s02 * s11;
  const c21 = -(s00 * s12 - s02 * s10);
  const c22 = s00 * s11 - s01 * s10;
  return [
    [
      assertFiniteNumber((c00 * invDetS) / maxAbs, 'inv[0][0]'),
      assertFiniteNumber((c10 * invDetS) / maxAbs, 'inv[0][1]'),
      assertFiniteNumber((c20 * invDetS) / maxAbs, 'inv[0][2]'),
    ],
    [
      assertFiniteNumber((c01 * invDetS) / maxAbs, 'inv[1][0]'),
      assertFiniteNumber((c11 * invDetS) / maxAbs, 'inv[1][1]'),
      assertFiniteNumber((c21 * invDetS) / maxAbs, 'inv[1][2]'),
    ],
    [
      assertFiniteNumber((c02 * invDetS) / maxAbs, 'inv[2][0]'),
      assertFiniteNumber((c12 * invDetS) / maxAbs, 'inv[2][1]'),
      assertFiniteNumber((c22 * invDetS) / maxAbs, 'inv[2][2]'),
    ],
  ];
}

// ============================================================================
// Color Parsing & Obsidian Lambertian + Specular Shading
// ============================================================================

export function parseCssColor3D(color) {
  if (typeof color !== 'string') return { r: 161, g: 161, b: 170, a: 1 };
  const s = color.trim();
  if (s.startsWith('#')) {
    const hex = s.slice(1);
    if (/^[0-9a-f]+$/i.test(hex)) {
      if (hex.length === 3 || hex.length === 4) {
        const r = parseInt(hex[0] + hex[0], 16);
        const g = parseInt(hex[1] + hex[1], 16);
        const b = parseInt(hex[2] + hex[2], 16);
        const a = hex.length === 4 ? parseInt(hex[3] + hex[3], 16) / 255 : 1;
        if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b) && !Number.isNaN(a)) {
          return { r, g, b, a };
        }
      } else if (hex.length === 6 || hex.length === 8) {
        const r = parseInt(hex.slice(0, 2), 16);
        const g = parseInt(hex.slice(2, 4), 16);
        const b = parseInt(hex.slice(4, 6), 16);
        const a = hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1;
        if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b) && !Number.isNaN(a)) {
          return { r, g, b, a };
        }
      }
    }
  }
  const m = /^rgba?\(\s*([+-]?[\d.]+)\s*,\s*([+-]?[\d.]+)\s*,\s*([+-]?[\d.]+)(?:\s*,\s*([+-]?[\d.]+))?\s*\)$/i.exec(s);
  if (m) {
    const r = Number(m[1]);
    const g = Number(m[2]);
    const b = Number(m[3]);
    const a = m[4] !== undefined ? Number(m[4]) : 1;
    if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b) && Number.isFinite(a)) {
      return {
        r: clamp(r, 0, 255),
        g: clamp(g, 0, 255),
        b: clamp(b, 0, 255),
        a: clamp(a, 0, 1),
      };
    }
  }
  return { r: 161, g: 161, b: 170, a: 1 };
}

/**
 * Lambertian + subtle Blinn-Phong specular shading preserving Obsidian contrast.
 */
export function shadeColor3D(
  baseColor,
  normal,
  viewDir,
  lightDir,
  ambient = 0.40,
  specular = 0.22,
  opacityOverride = null,
) {
  const rawBase = typeof baseColor === 'string'
    ? parseCssColor3D(baseColor)
    : (baseColor && typeof baseColor === 'object' ? baseColor : parseCssColor3D(null));
  const base = {
    r: Number.isFinite(rawBase.r) ? clamp(rawBase.r, 0, 255) : 161,
    g: Number.isFinite(rawBase.g) ? clamp(rawBase.g, 0, 255) : 161,
    b: Number.isFinite(rawBase.b) ? clamp(rawBase.b, 0, 255) : 170,
    a: Number.isFinite(rawBase.a) ? clamp(rawBase.a, 0, 1) : 1,
  };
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

  // Flip normal toward camera so open two-sided surfaces (e.g. Mobius strip, saddle) light smoothly
  const ndotv = nx * viewDir[0] + ny * viewDir[1] + nz * viewDir[2];
  if (ndotv < 0) {
    nx = -nx;
    ny = -ny;
    nz = -nz;
  }

  const diff = Math.max(0, nx * lightDir[0] + ny * lightDir[1] + nz * lightDir[2]);

  // Half-vector specular
  let hx = lightDir[0] + viewDir[0];
  let hy = lightDir[1] + viewDir[1];
  let hz = lightDir[2] + viewDir[2];
  const hLen = Math.hypot(hx, hy, hz);
  let specTerm = 0;
  if (hLen > 1e-9 && specular > 0) {
    hx /= hLen;
    hy /= hLen;
    hz /= hLen;
    const ndoth = Math.max(0, nx * hx + ny * hy + nz * hz);
    specTerm = Math.pow(ndoth, 20) * specular;
  }

  const amb = clamp(ambient, 0, 1);
  const intensity = clamp(amb + (1 - amb) * diff, 0.2, 1.05);
  const r = clamp(Math.round(base.r * intensity + 255 * specTerm), 0, 255);
  const g = clamp(Math.round(base.g * intensity + 255 * specTerm), 0, 255);
  const b = clamp(Math.round(base.b * intensity + 255 * specTerm), 0, 255);
  const a = opacityOverride !== null && opacityOverride !== undefined
    ? clamp(base.a * opacityOverride, 0, 1)
    : base.a;

  if (a >= 0.999) {
    return `rgb(${r}, ${g}, ${b})`;
  }
  return `rgba(${r}, ${g}, ${b}, ${Number(a.toFixed(4))})`;
}

// ============================================================================
// Camera3D (Right-Handed Z-up, Gimbal-Safe, Pure-t Ambient Rotation)
// ============================================================================

export class Camera3D {
  constructor(opts = {}) {
    const o = opts && typeof opts === 'object' ? opts : {};

    this.phi = o.phi !== undefined ? assertFiniteNumber(o.phi, 'Camera3D.phi') : (70 * Math.PI) / 180;
    this.theta = o.theta !== undefined ? assertFiniteNumber(o.theta, 'Camera3D.theta') : (-45 * Math.PI) / 180;
    this.gamma = o.gamma !== undefined ? assertFiniteNumber(o.gamma, 'Camera3D.gamma') : 0;
    this.distance = o.distance !== undefined ? assertPositiveFinite(o.distance, 'Camera3D.distance') : 8;
    const validatedFocalLength = o.focalLength !== undefined
      ? assertPositiveFinite(o.focalLength, 'Camera3D.focalLength')
      : null;
    const validatedFocalDistance = o.focalDistance !== undefined
      ? assertPositiveFinite(o.focalDistance, 'Camera3D.focalDistance')
      : null;
    this.focalLength = validatedFocalDistance ?? validatedFocalLength ?? 12;
    this.nearClip = o.nearClip !== undefined ? assertPositiveFinite(o.nearClip, 'Camera3D.nearClip') : 0.25;
    if (this.distance <= this.nearClip) {
      throw new RangeError(`Camera3D.distance (${this.distance}) must be > nearClip (${this.nearClip})`);
    }
    this.zoom = o.zoom !== undefined ? assertPositiveFinite(o.zoom, 'Camera3D.zoom') : 1;
    this.scalePx = o.scalePx !== undefined ? assertPositiveFinite(o.scalePx, 'Camera3D.scalePx') : 85;

    const proj = o.projection ?? 'perspective';
    if (typeof proj !== 'string' || !VALID_PROJECTIONS.has(proj)) {
      throw new RangeError(`Camera3D.projection must be 'perspective' or 'orthographic', got ${String(proj)}`);
    }
    this.projection = proj;

    const validatedFrameCenter = o.frameCenter !== undefined
      ? normalizeVec3(o.frameCenter, 'Camera3D.frameCenter')
      : null;
    const validatedTarget = o.target !== undefined
      ? normalizeVec3(o.target, 'Camera3D.target')
      : null;
    this.target = validatedTarget ?? validatedFrameCenter ?? [0, 0, 0];

    this.ambientRotationRate = o.ambientRotationRate !== undefined
      ? assertFiniteNumber(o.ambientRotationRate, 'Camera3D.ambientRotationRate')
      : 0;
    const axis = o.ambientAxis ?? 'theta';
    if (typeof axis !== 'string' || !VALID_AMBIENT_AXES.has(axis)) {
      throw new RangeError(`Camera3D.ambientAxis must be 'theta', 'phi', or 'gamma', got ${String(axis)}`);
    }
    this.ambientAxis = axis;
    this.ambientStartTime = o.ambientStartTime !== undefined
      ? assertFiniteNumber(o.ambientStartTime, 'Camera3D.ambientStartTime')
      : 0;
    if (o.ambientEndTime !== undefined && o.ambientEndTime !== null) {
      const endT = assertFiniteNumber(o.ambientEndTime, 'Camera3D.ambientEndTime');
      if (endT < this.ambientStartTime) {
        throw new RangeError(`Camera3D.ambientEndTime (${endT}) must be >= ambientStartTime (${this.ambientStartTime})`);
      }
      this.ambientEndTime = endT;
    } else {
      this.ambientEndTime = null;
    }

    this.illusionRotationRate = o.illusionRotationRate !== undefined
      ? assertFiniteNumber(o.illusionRotationRate, 'Camera3D.illusionRotationRate')
      : 0;
    this.illusionOriginPhi = o.illusionOriginPhi !== undefined && o.illusionOriginPhi !== null
      ? assertFiniteNumber(o.illusionOriginPhi, 'Camera3D.illusionOriginPhi')
      : null;
    this.illusionOriginTheta = o.illusionOriginTheta !== undefined && o.illusionOriginTheta !== null
      ? assertFiniteNumber(o.illusionOriginTheta, 'Camera3D.illusionOriginTheta')
      : null;
    this.illusionAmplitudePhi = o.illusionAmplitudePhi !== undefined
      ? assertFiniteNumber(o.illusionAmplitudePhi, 'Camera3D.illusionAmplitudePhi')
      : 0.2;
    this.illusionAmplitudeTheta = o.illusionAmplitudeTheta !== undefined
      ? assertFiniteNumber(o.illusionAmplitudeTheta, 'Camera3D.illusionAmplitudeTheta')
      : 0.2;
    this.illusionStartTime = o.illusionStartTime !== undefined
      ? assertFiniteNumber(o.illusionStartTime, 'Camera3D.illusionStartTime')
      : 0;
    if (o.illusionEndTime !== undefined && o.illusionEndTime !== null) {
      const endT = assertFiniteNumber(o.illusionEndTime, 'Camera3D.illusionEndTime');
      if (endT < this.illusionStartTime) {
        throw new RangeError(`Camera3D.illusionEndTime (${endT}) must be >= illusionStartTime (${this.illusionStartTime})`);
      }
      this.illusionEndTime = endT;
    } else {
      this.illusionEndTime = null;
    }

    this._initialState = null;
  }

  get focalDistance() {
    return this.focalLength;
  }

  set focalDistance(v) {
    this.focalLength = assertPositiveFinite(v, 'Camera3D.focalDistance');
  }

  get frameCenter() {
    return [this.target[0], this.target[1], this.target[2]];
  }

  set frameCenter(v) {
    this.target = normalizeVec3(v, 'Camera3D.frameCenter');
  }

  get targetX() {
    return this.target[0];
  }

  set targetX(v) {
    this.target[0] = assertFiniteNumber(v, 'Camera3D.targetX');
  }

  get targetY() {
    return this.target[1];
  }

  set targetY(v) {
    this.target[1] = assertFiniteNumber(v, 'Camera3D.targetY');
  }

  get targetZ() {
    return this.target[2];
  }

  set targetZ(v) {
    this.target[2] = assertFiniteNumber(v, 'Camera3D.targetZ');
  }

  setAmbientRotation(opts = {}) {
    const o = opts && typeof opts === 'object' ? opts : {};
    const nextRate = o.rate !== undefined
      ? assertFiniteNumber(o.rate, 'ambientRotation.rate')
      : this.ambientRotationRate;
    let nextAxis = this.ambientAxis;
    if (o.axis !== undefined) {
      if (typeof o.axis !== 'string' || !VALID_AMBIENT_AXES.has(o.axis)) {
        throw new RangeError(`ambientRotation.axis must be 'theta', 'phi', or 'gamma', got ${String(o.axis)}`);
      }
      nextAxis = o.axis;
    }
    const nextStartTime = o.startTime !== undefined
      ? assertFiniteNumber(o.startTime, 'ambientRotation.startTime')
      : this.ambientStartTime;
    let nextEndTime = this.ambientEndTime;
    if (o.endTime !== undefined) {
      nextEndTime = o.endTime === null
        ? null
        : assertFiniteNumber(o.endTime, 'ambientRotation.endTime');
    }
    if (nextEndTime !== null && nextEndTime < nextStartTime) {
      throw new RangeError(`ambientRotation.endTime (${nextEndTime}) must be >= startTime (${nextStartTime})`);
    }
    this.ambientRotationRate = nextRate;
    this.ambientAxis = nextAxis;
    this.ambientStartTime = nextStartTime;
    this.ambientEndTime = nextEndTime;
    return this;
  }

  stopAmbientRotation(atTime = null) {
    if (atTime === null || atTime === undefined) {
      this.ambientRotationRate = 0;
    } else {
      const endT = assertFiniteNumber(atTime, 'stopAmbientRotation.atTime');
      this.ambientEndTime = Math.max(this.ambientStartTime, endT);
    }
    return this;
  }

  setCameraOrientation(opts = {}) {
    if (!opts || typeof opts !== 'object' || Array.isArray(opts)) {
      throw new TypeError('Camera3D.setCameraOrientation requires an options object');
    }
    const nextPhi = opts.phi !== undefined ? assertFiniteNumber(opts.phi, 'setCameraOrientation.phi') : this.phi;
    const nextTheta = opts.theta !== undefined ? assertFiniteNumber(opts.theta, 'setCameraOrientation.theta') : this.theta;
    const nextGamma = opts.gamma !== undefined ? assertFiniteNumber(opts.gamma, 'setCameraOrientation.gamma') : this.gamma;
    const nextZoom = opts.zoom !== undefined ? assertPositiveFinite(opts.zoom, 'setCameraOrientation.zoom') : this.zoom;
    const nextDistance = opts.distance !== undefined
      ? assertPositiveFinite(opts.distance, 'setCameraOrientation.distance')
      : this.distance;
    if (nextDistance <= this.nearClip) {
      throw new RangeError(`setCameraOrientation.distance (${nextDistance}) must be > nearClip (${this.nearClip})`);
    }
    const validatedFocalLength = opts.focalLength !== undefined
      ? assertPositiveFinite(opts.focalLength, 'setCameraOrientation.focalLength')
      : null;
    const validatedFocalDistance = opts.focalDistance !== undefined
      ? assertPositiveFinite(opts.focalDistance, 'setCameraOrientation.focalDistance')
      : null;
    const nextFocalLength = validatedFocalDistance ?? validatedFocalLength ?? this.focalLength;
    const validatedFrameCenter = opts.frameCenter !== undefined
      ? normalizeVec3(opts.frameCenter, 'setCameraOrientation.frameCenter')
      : null;
    const validatedTarget = opts.target !== undefined
      ? normalizeVec3(opts.target, 'setCameraOrientation.target')
      : null;
    const nextTarget = validatedTarget ?? validatedFrameCenter ?? this.target;

    this.phi = nextPhi;
    this.theta = nextTheta;
    this.gamma = nextGamma;
    this.zoom = nextZoom;
    this.distance = nextDistance;
    this.focalLength = nextFocalLength;
    this.target = [nextTarget[0], nextTarget[1], nextTarget[2]];
    return this;
  }

  lookAt(target, opts = {}) {
    const tVec = normalizeVec3(target, 'Camera3D.lookAt.target');
    if (opts !== undefined && opts !== null && (typeof opts !== 'object' || Array.isArray(opts))) {
      throw new TypeError('Camera3D.lookAt options must be a plain object');
    }
    const o = opts && typeof opts === 'object' ? opts : {};

    const hasEye = o.eye !== undefined && o.eye !== null;
    const hasExplicitGamma = o.gamma !== undefined && o.gamma !== null;
    const hasExplicitUp = o.up !== undefined && o.up !== null;
    const explicitGamma = hasExplicitGamma ? assertFiniteNumber(o.gamma, 'Camera3D.lookAt.gamma') : null;
    const explicitUp = hasExplicitUp ? vec3Normalize(o.up) : null;

    if (!hasEye) {
      this.target = tVec;
      if (hasExplicitGamma) {
        this.gamma = explicitGamma;
      } else if (hasExplicitUp) {
        this.gamma = computeGammaForUp(this.phi, this.theta, explicitUp);
      }
      return this;
    }

    const eye = normalizeVec3(o.eye, 'Camera3D.lookAt.eye');
    const diff = vec3Sub(eye, tVec);
    const dist = vec3Length(diff);
    if (!Number.isFinite(dist) || dist <= 1e-9) {
      throw new RangeError('Camera3D.lookAt requires eye and target to be distinct points');
    }
    if (dist <= this.nearClip) {
      throw new RangeError(`Camera3D.lookAt distance (${dist}) must be > nearClip (${this.nearClip})`);
    }

    const ux = diff[0] / dist;
    const uy = diff[1] / dist;
    const uz = diff[2] / dist;
    const phi = normZero(Math.acos(clamp(uz, -1, 1)));
    const horiz = Math.hypot(ux, uy);
    const theta = horiz > 1e-12 ? normZero(Math.atan2(uy, ux)) : this.theta;

    const nextGamma = hasExplicitGamma
      ? explicitGamma
      : computeGammaForUp(phi, theta, explicitUp ?? [0, 0, 1]);

    this.target = tVec;
    this.distance = normZero(dist);
    this.phi = phi;
    this.theta = theta;
    this.gamma = nextGamma;
    return this;
  }

  beginAmbientCameraRotation(opts = {}) {
    if (opts !== undefined && opts !== null && (typeof opts !== 'object' || Array.isArray(opts))) {
      throw new TypeError('Camera3D.beginAmbientCameraRotation requires an options object');
    }
    const o = opts && typeof opts === 'object' ? opts : {};
    const rate = o.rate !== undefined ? assertFiniteNumber(o.rate, 'beginAmbientCameraRotation.rate') : 0.2;
    const about = o.about !== undefined ? o.about : 'theta';
    if (typeof about !== 'string' || !VALID_AMBIENT_AXES.has(about)) {
      throw new RangeError(`beginAmbientCameraRotation.about must be 'theta', 'phi', or 'gamma', got ${String(about)}`);
    }
    const at = o.at !== undefined ? assertFiniteNumber(o.at, 'beginAmbientCameraRotation.at') : 0;
    if (at < 0) {
      throw new RangeError(`beginAmbientCameraRotation.at must be >= 0, got ${at}`);
    }
    return this.setAmbientRotation({ rate, axis: about, startTime: at, endTime: null });
  }

  stopAmbientCameraRotation(at = null) {
    if (at !== null && at !== undefined) {
      const stopT = assertFiniteNumber(at, 'stopAmbientCameraRotation.at');
      if (stopT < 0) {
        throw new RangeError(`stopAmbientCameraRotation.at must be >= 0, got ${stopT}`);
      }
      return this.stopAmbientRotation(stopT);
    }
    return this.stopAmbientRotation(null);
  }

  begin3DillusionCameraRotation(opts = {}) {
    if (opts !== undefined && opts !== null && (typeof opts !== 'object' || Array.isArray(opts))) {
      throw new TypeError('Camera3D.begin3DillusionCameraRotation requires an options object');
    }
    const o = opts && typeof opts === 'object' ? opts : {};
    const rate = o.rate !== undefined ? assertFiniteNumber(o.rate, 'begin3DillusionCameraRotation.rate') : 2;
    const originPhi = o.originPhi !== undefined && o.originPhi !== null
      ? assertFiniteNumber(o.originPhi, 'begin3DillusionCameraRotation.originPhi')
      : null;
    const originTheta = o.originTheta !== undefined && o.originTheta !== null
      ? assertFiniteNumber(o.originTheta, 'begin3DillusionCameraRotation.originTheta')
      : null;
    const amplitudePhi = o.amplitudePhi !== undefined
      ? assertFiniteNumber(o.amplitudePhi, 'begin3DillusionCameraRotation.amplitudePhi')
      : 0.2;
    const amplitudeTheta = o.amplitudeTheta !== undefined
      ? assertFiniteNumber(o.amplitudeTheta, 'begin3DillusionCameraRotation.amplitudeTheta')
      : 0.2;
    const at = o.at !== undefined ? assertFiniteNumber(o.at, 'begin3DillusionCameraRotation.at') : 0;
    if (at < 0) {
      throw new RangeError(`begin3DillusionCameraRotation.at must be >= 0, got ${at}`);
    }

    this.illusionRotationRate = rate;
    this.illusionOriginPhi = originPhi;
    this.illusionOriginTheta = originTheta;
    this.illusionAmplitudePhi = amplitudePhi;
    this.illusionAmplitudeTheta = amplitudeTheta;
    this.illusionStartTime = at;
    this.illusionEndTime = null;
    return this;
  }

  stop3DillusionCameraRotation(at = null) {
    if (at === null || at === undefined) {
      this.illusionRotationRate = 0;
      this.illusionEndTime = null;
    } else {
      const stopT = assertFiniteNumber(at, 'stop3DillusionCameraRotation.at');
      if (stopT < 0) {
        throw new RangeError(`stop3DillusionCameraRotation.at must be >= 0, got ${stopT}`);
      }
      this.illusionEndTime = Math.max(this.illusionStartTime, stopT);
    }
    return this;
  }

  getEffectiveAngles(t = 0) {
    const time = assertFiniteNumber(t, 'Camera3D.getEffectiveAngles.t');
    let phi = this.phi;
    let theta = this.theta;
    let gamma = this.gamma;

    if (this.illusionRotationRate !== 0) {
      if (this.illusionOriginPhi !== null) phi = this.illusionOriginPhi;
      if (this.illusionOriginTheta !== null) theta = this.illusionOriginTheta;
    }

    if (this.ambientRotationRate !== 0) {
      const tClamped = this.ambientEndTime !== null ? Math.min(time, this.ambientEndTime) : time;
      const dtAmbient = Math.max(0, tClamped - this.ambientStartTime);
      const delta = this.ambientRotationRate * dtAmbient;
      if (this.ambientAxis === 'theta') theta += delta;
      else if (this.ambientAxis === 'phi') phi += delta;
      else if (this.ambientAxis === 'gamma') gamma += delta;
    }

    if (this.illusionRotationRate !== 0 && time >= this.illusionStartTime) {
      const tClamped = this.illusionEndTime !== null ? Math.min(time, this.illusionEndTime) : time;
      const dtIllusion = Math.max(0, tClamped - this.illusionStartTime);
      const phase = this.illusionRotationRate * dtIllusion;
      theta += this.illusionAmplitudeTheta * Math.sin(phase);
      phi += this.illusionAmplitudePhi * (Math.cos(phase) - 1);
    }

    return {
      phi: normZero(phi),
      theta: normZero(theta),
      gamma: normZero(gamma),
    };
  }

  /**
   * Gimbal-safe right-handed orthonormal basis (right, up, camDir) at time `t`.
   * Zero pole singularity even at phi = 0 or phi = pi.
   */
  getBasis(t = 0) {
    const { phi, theta, gamma } = this.getEffectiveAngles(t);
    const sinPhi = Math.sin(phi);
    const cosPhi = Math.cos(phi);
    const sinTh = Math.sin(theta);
    const cosTh = Math.cos(theta);

    const camDir = [
      normZero(sinPhi * cosTh),
      normZero(sinPhi * sinTh),
      normZero(cosPhi),
    ];
    const right0 = [
      normZero(-sinTh),
      normZero(cosTh),
      0,
    ];
    const up0 = [
      normZero(-cosPhi * cosTh),
      normZero(-cosPhi * sinTh),
      normZero(sinPhi),
    ];

    let right = right0;
    let up = up0;
    if (gamma !== 0) {
      const cg = Math.cos(gamma);
      const sg = Math.sin(gamma);
      right = [
        normZero(cg * right0[0] + sg * up0[0]),
        normZero(cg * right0[1] + sg * up0[1]),
        normZero(cg * right0[2] + sg * up0[2]),
      ];
      up = [
        normZero(-sg * right0[0] + cg * up0[0]),
        normZero(-sg * right0[1] + cg * up0[1]),
        normZero(-sg * right0[2] + cg * up0[2]),
      ];
    }

    const tx = this.target[0];
    const ty = this.target[1];
    const tz = this.target[2];
    const camPos = [
      normZero(tx + camDir[0] * this.distance),
      normZero(ty + camDir[1] * this.distance),
      normZero(tz + camDir[2] * this.distance),
    ];

    return {
      right,
      up,
      camDir,
      camPos,
      target: [tx, ty, tz],
      phi,
      theta,
      gamma,
    };
  }

  /**
   * Project a 3D point `[x, y, z]` (or `{ x, y, z }`) into local 2D viewport pixel coordinates.
   * Returns `{ x, y, depth, scale, visible, camDist }` where smaller `depth` is closer to camera.
   */
  project(pt3, t = 0, basisOpt = null) {
    let px;
    let py;
    let pz;
    if (Array.isArray(pt3)) {
      if (pt3.length !== 3) {
        throw new RangeError(`Camera3D.project point must have 3 components, got ${pt3.length}`);
      }
      px = pt3[0];
      py = pt3[1];
      pz = pt3[2];
    } else if (pt3 && typeof pt3 === 'object') {
      px = pt3.x;
      py = pt3.y;
      pz = pt3.z;
    } else {
      throw new TypeError('Camera3D.project point must be [x, y, z] or { x, y, z }');
    }

    if (typeof px !== 'number' || typeof py !== 'number' || typeof pz !== 'number') {
      throw new TypeError('Camera3D.project point components must be numbers');
    }
    if (!Number.isFinite(px) || !Number.isFinite(py) || !Number.isFinite(pz)) {
      throw new RangeError('Camera3D.project point components must be finite numbers');
    }

    const basis = basisOpt || this.getBasis(t);
    const { right, up, camDir, target } = basis;
    const rx = px - target[0];
    const ry = py - target[1];
    const rz = pz - target[2];

    const cx = rx * right[0] + ry * right[1] + rz * right[2];
    const cy = rx * up[0] + ry * up[1] + rz * up[2];
    const cz = rx * camDir[0] + ry * camDir[1] + rz * camDir[2];

    const camDist = this.distance - cz;
    const visible = camDist > this.nearClip;

    let perspFactor;
    if (this.projection === 'orthographic') {
      perspFactor = 1;
    } else {
      perspFactor = this.focalLength / (visible ? camDist : this.nearClip);
    }

    const scale = perspFactor * this.zoom * this.scalePx;
    return {
      x: normZero(cx * scale),
      y: normZero(-cy * scale),
      depth: normZero(camDist),
      scale: normZero(scale),
      visible,
      camDist: normZero(camDist),
    };
  }

  snapshotState() {
    return {
      phi: this.phi,
      theta: this.theta,
      gamma: this.gamma,
      distance: this.distance,
      focalLength: this.focalLength,
      nearClip: this.nearClip,
      zoom: this.zoom,
      scalePx: this.scalePx,
      projection: this.projection,
      target: [this.target[0], this.target[1], this.target[2]],
      ambientRotationRate: this.ambientRotationRate,
      ambientAxis: this.ambientAxis,
      ambientStartTime: this.ambientStartTime,
      ambientEndTime: this.ambientEndTime,
      illusionRotationRate: this.illusionRotationRate,
      illusionOriginPhi: this.illusionOriginPhi,
      illusionOriginTheta: this.illusionOriginTheta,
      illusionAmplitudePhi: this.illusionAmplitudePhi,
      illusionAmplitudeTheta: this.illusionAmplitudeTheta,
      illusionStartTime: this.illusionStartTime,
      illusionEndTime: this.illusionEndTime,
    };
  }

  restoreSnapshot(snap) {
    if (!snap || typeof snap !== 'object') {
      throw new TypeError('Camera3D.restoreSnapshot requires a snapshot object');
    }
    this.phi = snap.phi;
    this.theta = snap.theta;
    this.gamma = snap.gamma;
    this.distance = snap.distance;
    this.focalLength = snap.focalLength;
    this.nearClip = snap.nearClip;
    this.zoom = snap.zoom;
    this.scalePx = snap.scalePx;
    this.projection = snap.projection;
    this.target = [snap.target[0], snap.target[1], snap.target[2]];
    this.ambientRotationRate = snap.ambientRotationRate;
    this.ambientAxis = snap.ambientAxis;
    this.ambientStartTime = snap.ambientStartTime;
    this.ambientEndTime = snap.ambientEndTime;
    this.illusionRotationRate = snap.illusionRotationRate ?? 0;
    this.illusionOriginPhi = snap.illusionOriginPhi ?? null;
    this.illusionOriginTheta = snap.illusionOriginTheta ?? null;
    this.illusionAmplitudePhi = snap.illusionAmplitudePhi ?? 0.2;
    this.illusionAmplitudeTheta = snap.illusionAmplitudeTheta ?? 0.2;
    this.illusionStartTime = snap.illusionStartTime ?? 0;
    this.illusionEndTime = snap.illusionEndTime ?? null;
    return this;
  }

  _capturePropSnapshot() {
    return {
      phi: this.phi,
      theta: this.theta,
      gamma: this.gamma,
      distance: this.distance,
      focalLength: this.focalLength,
      nearClip: this.nearClip,
      zoom: this.zoom,
      scalePx: this.scalePx,
      projection: this.projection,
      targetX: this.target[0],
      targetY: this.target[1],
      targetZ: this.target[2],
      ambientRotationRate: this.ambientRotationRate,
      ambientAxis: this.ambientAxis,
      ambientStartTime: this.ambientStartTime,
      ambientEndTime: this.ambientEndTime,
      illusionRotationRate: this.illusionRotationRate,
      illusionOriginPhi: this.illusionOriginPhi,
      illusionOriginTheta: this.illusionOriginTheta,
      illusionAmplitudePhi: this.illusionAmplitudePhi,
      illusionAmplitudeTheta: this.illusionAmplitudeTheta,
      illusionStartTime: this.illusionStartTime,
      illusionEndTime: this.illusionEndTime,
    };
  }

  captureInitialState() {
    this._initialState = this.snapshotState();
    return this;
  }

  resetToInitialState() {
    if (this._initialState) {
      this.restoreSnapshot(this._initialState);
    }
    return this;
  }

  copy() {
    return new Camera3D(this.snapshotState());
  }
}

// ============================================================================
// Seek-Invariant Camera Animation Helper
// ============================================================================

export function moveCamera(timeline, cameraOrViewport, targets, opts = {}) {
  if (!timeline || typeof timeline.to !== 'function' || typeof timeline.action !== 'function') {
    throw new TypeError('moveCamera requires a valid Timeline instance');
  }
  if (!cameraOrViewport || typeof cameraOrViewport !== 'object') {
    throw new TypeError('moveCamera requires a Camera3D or Viewport3D instance');
  }
  const isViewport = cameraOrViewport instanceof Viewport3D || Boolean(cameraOrViewport.camera3d);
  const cam = isViewport ? cameraOrViewport.camera3d : cameraOrViewport;
  if (!(cam instanceof Camera3D)) {
    throw new TypeError('moveCamera requires a Camera3D or Viewport3D with camera3d');
  }
  if (!targets || typeof targets !== 'object' || Array.isArray(targets)) {
    throw new TypeError('moveCamera requires a targets object');
  }

  const tweenProps = {};
  for (const [key, val] of Object.entries(targets)) {
    if (!VALID_CAMERA_MOVE_KEYS.has(key)) {
      throw new RangeError(`moveCamera unknown target property "${key}"`);
    }
    if (key === 'target' || key === 'frameCenter') {
      const tv = normalizeVec3(val, `moveCamera.${key}`);
      tweenProps.targetX = tv[0];
      tweenProps.targetY = tv[1];
      tweenProps.targetZ = tv[2];
    } else if (key === 'distance') {
      const distVal = assertPositiveFinite(val, 'moveCamera.distance');
      if (distVal <= cam.nearClip) {
        throw new RangeError(`moveCamera.distance (${distVal}) must be > nearClip (${cam.nearClip})`);
      }
      tweenProps.distance = distVal;
    } else if (key === 'focalDistance') {
      tweenProps.focalLength = assertPositiveFinite(val, 'moveCamera.focalDistance');
    } else if (key === 'zoom' || key === 'focalLength' || key === 'scalePx') {
      tweenProps[key] = assertPositiveFinite(val, `moveCamera.${key}`);
    } else {
      tweenProps[key] = assertFiniteNumber(val, `moveCamera.${key}`);
    }
  }

  if (Object.keys(tweenProps).length === 0) {
    throw new RangeError('moveCamera requires at least one target property');
  }

  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  let shortestArc = false;
  if (safeOpts.shortestArc !== undefined) {
    if (typeof safeOpts.shortestArc !== 'boolean') {
      throw new TypeError(`moveCamera.shortestArc must be a boolean, got ${typeof safeOpts.shortestArc}`);
    }
    shortestArc = safeOpts.shortestArc;
  }
  let sfxOpt = safeOpts.sfx;
  if (sfxOpt && (safeOpts.sfxVolume !== undefined || safeOpts.sfxSeed !== undefined || safeOpts.pan !== undefined)) {
    const sfxObj = typeof sfxOpt === 'string' ? { preset: sfxOpt } : { ...sfxOpt };
    if (safeOpts.sfxVolume !== undefined && sfxObj.volume === undefined) sfxObj.volume = safeOpts.sfxVolume;
    if (safeOpts.sfxSeed !== undefined && sfxObj.seed === undefined) sfxObj.seed = safeOpts.sfxSeed;
    if (safeOpts.pan !== undefined && sfxObj.pan === undefined) sfxObj.pan = safeOpts.pan;
    sfxOpt = sfxObj;
  }

  // Target the Viewport3D (when provided) so chained moveCamera() and timeline.to(viewport, ...)
  // share the same Timeline virtualState baselines seamlessly while clamping overshoot easings.
  const tweenTarget = isViewport ? cameraOrViewport : cam;
  const entries = Object.entries(tweenProps);
  const actionOpts = {
    target: tweenTarget,
    at: safeOpts.at,
    duration: safeOpts.duration ?? 1.2,
    ease: safeOpts.ease ?? 'power2.inOut',
    persist: true,
    label: safeOpts.label ?? (tweenTarget?.id ? `moveCamera_${tweenTarget.id}` : 'moveCamera'),
  };
  if (safeOpts.advance !== undefined) actionOpts.advance = safeOpts.advance;
  if (sfxOpt !== undefined) actionOpts.sfx = sfxOpt;

  return timeline.action((eased) => {
    if (Math.abs(eased) <= 1e-15) return;
    for (let i = 0; i < entries.length; i++) {
      const [k, endVal] = entries[i];
      const startVal = tweenTarget[k];
      if (eased === 1) {
        if (shortestArc && ANGULAR_MOVE_KEYS.has(k)) {
          tweenTarget[k] = normZero(startVal + shortestAngleDeltaLocal(startVal, endVal));
        } else {
          tweenTarget[k] = endVal;
        }
        continue;
      }
      let nextVal;
      if (shortestArc && ANGULAR_MOVE_KEYS.has(k)) {
        nextVal = startVal + shortestAngleDeltaLocal(startVal, endVal) * eased;
      } else {
        nextVal = lerp(startVal, endVal, eased);
      }
      if (k === 'distance') {
        const minDist = Math.max(cam.nearClip + 1e-6, Math.min(startVal, endVal, cam.nearClip + 1e-3));
        nextVal = Math.max(minDist, nextVal);
      } else if (k === 'zoom' || k === 'focalLength' || k === 'scalePx') {
        const minPos = Math.max(1e-12, Math.min(startVal, endVal, 1e-4));
        nextVal = Math.max(minPos, nextVal);
      }
      tweenTarget[k] = normZero(nextVal);
    }
  }, actionOpts);
}

// ============================================================================
// 3D Object Snapshot Helpers
// ============================================================================

function snapshot3DObject(obj) {
  if (!obj || typeof obj !== 'object') return null;
  if (typeof obj.snapshotState === 'function') {
    return { custom: true, data: obj.snapshotState() };
  }
  const snap = {};
  for (const [k, v] of Object.entries(obj)) {
    if (k.startsWith('_') || typeof v === 'function') continue;
    const cloned = deepClone(v);
    if (cloned !== undefined || v === undefined) {
      snap[k] = cloned;
    }
  }
  return { custom: false, data: snap };
}

function restore3DObject(obj, entry) {
  if (!obj || !entry) return;
  if (entry.custom && typeof obj.restoreSnapshot === 'function') {
    obj.restoreSnapshot(entry.data);
    return;
  }
  for (const [k, v] of Object.entries(entry.data)) {
    obj[k] = typeof v === 'object' && v !== null ? deepClone(v) : v;
  }
}

function clone3DValue(val, seen) {
  if (val === null || val === undefined) return val;
  const t = typeof val;
  if (t !== 'object') return val; // primitives & functions preserved
  if (ArrayBuffer.isView(val) && !(val instanceof DataView)) {
    return new val.constructor(val);
  }
  if (val instanceof Date) {
    return new Date(val.getTime());
  }
  if (val instanceof RegExp) {
    const out = new RegExp(val.source, val.flags);
    out.lastIndex = val.lastIndex;
    return out;
  }
  if (seen.has(val)) return seen.get(val);
  if (val instanceof Map) {
    const out = new Map();
    seen.set(val, out);
    for (const [k, v] of val.entries()) {
      out.set(clone3DValue(k, seen), clone3DValue(v, seen));
    }
    return out;
  }
  if (val instanceof Set) {
    const out = new Set();
    seen.set(val, out);
    for (const item of val.values()) {
      out.add(clone3DValue(item, seen));
    }
    return out;
  }
  if (Array.isArray(val)) {
    const out = new Array(val.length);
    seen.set(val, out);
    for (let i = 0; i < val.length; i++) {
      out[i] = clone3DValue(val[i], seen);
    }
    return out;
  }
  const proto = Object.getPrototypeOf(val);
  if (proto === Object.prototype || proto === null) {
    const out = {};
    seen.set(val, out);
    for (const [k, v] of Object.entries(val)) {
      out[k] = clone3DValue(v, seen);
    }
    return out;
  }
  return clone3DObject(val, seen);
}

function clone3DObject(obj, seen = new WeakMap()) {
  if (!obj || typeof obj !== 'object') return obj;
  if (seen.has(obj)) return seen.get(obj);
  if (typeof obj.copy === 'function') {
    const c = obj.copy();
    seen.set(obj, c);
    return c;
  }
  if (typeof obj.clone === 'function') {
    const c = obj.clone();
    seen.set(obj, c);
    return c;
  }
  const copy = Object.create(Object.getPrototypeOf(obj));
  seen.set(obj, copy);
  for (const [k, v] of Object.entries(obj)) {
    copy[k] = k === '_initialState' ? null : clone3DValue(v, seen);
  }
  return copy;
}

// ============================================================================
// Viewport3D Node (Deterministic Painter's Sort + pinNodeTo3D)
// ============================================================================

const DEFAULT_LIGHT_DIR = Object.freeze(vec3Normalize([0.45, -0.55, 0.72]));

export class Viewport3D extends Node {
  constructor(opts = {}) {
    const o = opts && typeof opts === 'object' ? opts : {};
    super({
      idPrefix: 'viewport3d',
      ...o,
      isTimeDependent: o.isTimeDependent !== undefined ? Boolean(o.isTimeDependent) : true,
    });

    this.width = o.width !== undefined ? assertPositiveFinite(o.width, 'Viewport3D.width') : 920;
    this.height = o.height !== undefined ? assertPositiveFinite(o.height, 'Viewport3D.height') : 640;
    this.clipViewport = o.clipViewport !== undefined ? Boolean(o.clipViewport) : true;
    this.backgroundColor = o.backgroundColor ?? null;
    this.borderColor = o.borderColor ?? null;
    this.borderWidth = o.borderWidth !== undefined ? Math.max(0, assertFiniteNumber(o.borderWidth, 'Viewport3D.borderWidth')) : 0;

    this.lightDir = o.lightDir !== undefined ? vec3Normalize(o.lightDir) : [...DEFAULT_LIGHT_DIR];
    this.ambientLight = o.ambientLight !== undefined
      ? clamp(assertFiniteNumber(o.ambientLight, 'Viewport3D.ambientLight'), 0, 1)
      : 0.40;
    this.specularStrength = o.specularStrength !== undefined
      ? clamp(assertFiniteNumber(o.specularStrength, 'Viewport3D.specularStrength'), 0, 1)
      : 0.22;

    if (o.camera3d !== undefined && o.camera3d !== null) {
      if (!(o.camera3d instanceof Camera3D)) {
        throw new TypeError('Viewport3D.camera3d must be a Camera3D instance');
      }
      this.camera3d = o.camera3d;
    } else {
      this.camera3d = new Camera3D({
        phi: o.phi,
        theta: o.theta,
        gamma: o.gamma,
        distance: o.distance,
        focalLength: o.focalLength,
        focalDistance: o.focalDistance,
        nearClip: o.nearClip,
        zoom: o.zoom,
        scalePx: o.scalePx,
        projection: o.projection,
        target: o.target,
        frameCenter: o.frameCenter,
        ambientRotationRate: o.ambientRotationRate,
        ambientAxis: o.ambientAxis,
        ambientStartTime: o.ambientStartTime,
        ambientEndTime: o.ambientEndTime,
        illusionRotationRate: o.illusionRotationRate,
        illusionOriginPhi: o.illusionOriginPhi,
        illusionOriginTheta: o.illusionOriginTheta,
        illusionAmplitudePhi: o.illusionAmplitudePhi,
        illusionAmplitudeTheta: o.illusionAmplitudeTheta,
        illusionStartTime: o.illusionStartTime,
        illusionEndTime: o.illusionEndTime,
      });
    }

    this.objects3d = [];
    if (Array.isArray(o.objects3d)) {
      this.add3D(...o.objects3d);
    }

    this._lastTime = 0;
    this._initialCamera3d = null;
    this._initialObjects3d = null;
    this._savedCamera3d = null;
    this._savedObjects3d = null;
    this._pinCounter = 0;
  }

  // Proxy getters/setters for direct Timeline.to(viewport, { phi, theta, gamma, zoom, distance }) & VisualAuditor
  get phi() { return this.camera3d.phi; }
  set phi(v) { this.camera3d.phi = assertFiniteNumber(v, 'Viewport3D.phi'); }

  get theta() { return this.camera3d.theta; }
  set theta(v) { this.camera3d.theta = assertFiniteNumber(v, 'Viewport3D.theta'); }

  get gamma() { return this.camera3d.gamma; }
  set gamma(v) { this.camera3d.gamma = assertFiniteNumber(v, 'Viewport3D.gamma'); }

  get zoom() { return this.camera3d.zoom; }
  set zoom(v) { this.camera3d.zoom = assertPositiveFinite(v, 'Viewport3D.zoom'); }

  get distance() { return this.camera3d.distance; }
  set distance(v) { this.camera3d.distance = assertPositiveFinite(v, 'Viewport3D.distance'); }

  get focalLength() { return this.camera3d.focalLength; }
  set focalLength(v) { this.camera3d.focalLength = assertPositiveFinite(v, 'Viewport3D.focalLength'); }

  get focalDistance() { return this.camera3d.focalLength; }
  set focalDistance(v) { this.camera3d.focalLength = assertPositiveFinite(v, 'Viewport3D.focalDistance'); }

  get scalePx() { return this.camera3d.scalePx; }
  set scalePx(v) { this.camera3d.scalePx = assertPositiveFinite(v, 'Viewport3D.scalePx'); }

  get targetX() { return this.camera3d.target[0]; }
  set targetX(v) { this.camera3d.target[0] = assertFiniteNumber(v, 'Viewport3D.targetX'); }

  get targetY() { return this.camera3d.target[1]; }
  set targetY(v) { this.camera3d.target[1] = assertFiniteNumber(v, 'Viewport3D.targetY'); }

  get targetZ() { return this.camera3d.target[2]; }
  set targetZ(v) { this.camera3d.target[2] = assertFiniteNumber(v, 'Viewport3D.targetZ'); }

  get frameCenter() { return this.camera3d.frameCenter; }
  set frameCenter(v) { this.camera3d.frameCenter = v; }

  get ambientRotationRate() { return this.camera3d.ambientRotationRate; }
  set ambientRotationRate(v) { this.camera3d.ambientRotationRate = assertFiniteNumber(v, 'Viewport3D.ambientRotationRate'); }

  get illusionRotationRate() { return this.camera3d.illusionRotationRate; }
  set illusionRotationRate(v) { this.camera3d.illusionRotationRate = assertFiniteNumber(v, 'Viewport3D.illusionRotationRate'); }

  get illusionAmplitudePhi() { return this.camera3d.illusionAmplitudePhi; }
  set illusionAmplitudePhi(v) { this.camera3d.illusionAmplitudePhi = assertFiniteNumber(v, 'Viewport3D.illusionAmplitudePhi'); }

  get illusionAmplitudeTheta() { return this.camera3d.illusionAmplitudeTheta; }
  set illusionAmplitudeTheta(v) { this.camera3d.illusionAmplitudeTheta = assertFiniteNumber(v, 'Viewport3D.illusionAmplitudeTheta'); }

  get illusionOriginPhi() { return this.camera3d.illusionOriginPhi; }
  set illusionOriginPhi(v) {
    this.camera3d.illusionOriginPhi = v === null || v === undefined
      ? null
      : assertFiniteNumber(v, 'Viewport3D.illusionOriginPhi');
  }

  get illusionOriginTheta() { return this.camera3d.illusionOriginTheta; }
  set illusionOriginTheta(v) {
    this.camera3d.illusionOriginTheta = v === null || v === undefined
      ? null
      : assertFiniteNumber(v, 'Viewport3D.illusionOriginTheta');
  }

  get illusionStartTime() { return this.camera3d.illusionStartTime; }
  set illusionStartTime(v) {
    const nextStart = assertFiniteNumber(v, 'Viewport3D.illusionStartTime');
    if (this.camera3d.illusionEndTime !== null && this.camera3d.illusionEndTime < nextStart) {
      throw new RangeError(`Viewport3D.illusionStartTime (${nextStart}) must be <= illusionEndTime (${this.camera3d.illusionEndTime})`);
    }
    this.camera3d.illusionStartTime = nextStart;
  }

  get illusionEndTime() { return this.camera3d.illusionEndTime; }
  set illusionEndTime(v) {
    if (v === null || v === undefined) {
      this.camera3d.illusionEndTime = null;
      return;
    }
    const nextEnd = assertFiniteNumber(v, 'Viewport3D.illusionEndTime');
    if (nextEnd < this.camera3d.illusionStartTime) {
      throw new RangeError(`Viewport3D.illusionEndTime (${nextEnd}) must be >= illusionStartTime (${this.camera3d.illusionStartTime})`);
    }
    this.camera3d.illusionEndTime = nextEnd;
  }

  setCameraOrientation(opts = {}) {
    this.camera3d.setCameraOrientation(opts);
    return this;
  }

  lookAt(target, opts = {}) {
    this.camera3d.lookAt(target, opts);
    return this;
  }

  beginAmbientCameraRotation(opts = {}) {
    this.camera3d.beginAmbientCameraRotation(opts);
    return this;
  }

  stopAmbientCameraRotation(at = null) {
    this.camera3d.stopAmbientCameraRotation(at);
    return this;
  }

  begin3DillusionCameraRotation(opts = {}) {
    this.camera3d.begin3DillusionCameraRotation(opts);
    return this;
  }

  stop3DillusionCameraRotation(at = null) {
    this.camera3d.stop3DillusionCameraRotation(at);
    return this;
  }

  add3D(...objs) {
    for (const obj of objs) {
      if (obj === null || obj === undefined) continue;
      if (typeof obj !== 'object' || typeof obj.collectDrawItems !== 'function') {
        throw new TypeError('Viewport3D.add3D requires 3D objects implementing collectDrawItems(renderCtx, out)');
      }
      if (!this.objects3d.includes(obj)) {
        this.objects3d.push(obj);
      }
    }
    return this;
  }

  remove3D(obj) {
    const idx = this.objects3d.indexOf(obj);
    if (idx !== -1) {
      this.objects3d.splice(idx, 1);
    }
    return this;
  }

  clear3D() {
    this.objects3d.length = 0;
    return this;
  }

  getLocalBounds() {
    return {
      x: -this.width * 0.5,
      y: -this.height * 0.5,
      width: this.width,
      height: this.height,
    };
  }

  onTimelineEvaluate(t) {
    if (Number.isFinite(t)) {
      this._lastTime = t;
    }
  }

  projectToLocal(pt3, t = this._lastTime) {
    return this.camera3d.project(pt3, Number.isFinite(t) ? t : 0);
  }

  projectToWorld(pt3, t = this._lastTime) {
    const local = this.projectToLocal(pt3, t);
    const wm = this.getWorldMatrix();
    const wp = transformPoint(wm, local.x, local.y);
    return {
      ...local,
      x: normZero(wp.x),
      y: normZero(wp.y),
      localX: local.x,
      localY: local.y,
    };
  }

  /**
   * Pin any 2D Fremion Node (including `#fm-math-layer` KaTeX `MathExpr` and `TextNode`)
   * to a 3D world point `[x, y, z]` or dynamic callback `(t) => [x, y, z]`.
   */
  pinNodeTo3D(node, pt3OrFn, opts = {}) {
    if (!node || typeof node !== 'object' || typeof node.addUpdater !== 'function') {
      throw new TypeError('Viewport3D.pinNodeTo3D requires a valid Node instance');
    }
    const isFn = typeof pt3OrFn === 'function';
    const staticPt = isFn ? null : normalizeVec3(pt3OrFn, 'pinNodeTo3D.pt3');
    const safeOpts = opts && typeof opts === 'object' ? opts : {};

    let offsetX = 0;
    let offsetY = 0;
    if (safeOpts.offset !== undefined && safeOpts.offset !== null) {
      if (!Array.isArray(safeOpts.offset) || safeOpts.offset.length < 2) {
        throw new TypeError('pinNodeTo3D.offset must be a [ox, oy] array');
      }
      offsetX = assertFiniteNumber(safeOpts.offset[0], 'pinNodeTo3D.offset[0]');
      offsetY = assertFiniteNumber(safeOpts.offset[1], 'pinNodeTo3D.offset[1]');
    }

    const scaleWithDepth = Boolean(safeOpts.scaleWithDepth ?? false);
    const baseScale = safeOpts.baseScale !== undefined && safeOpts.baseScale !== null
      ? assertPositiveFinite(safeOpts.baseScale, 'pinNodeTo3D.baseScale')
      : null;
    const hideWhenBehind = safeOpts.hideWhenBehind !== false;
    const priority = safeOpts.priority !== undefined
      ? assertFiniteNumber(safeOpts.priority, 'pinNodeTo3D.priority')
      : 50;

    // Auto-dispose any prior pin updater on the same node so repeated pinNodeTo3D() calls never fight
    if (typeof node._pinnedUpdaterDispose === 'function') {
      node._pinnedUpdaterDispose();
    }

    const initScaleX = Number.isFinite(node.scaleX) ? node.scaleX : 1;
    const initScaleY = Number.isFinite(node.scaleY) ? node.scaleY : 1;
    const updaterId = safeOpts.id !== undefined && safeOpts.id !== null
      ? String(safeOpts.id)
      : `pin3d_${this.id}_${node.id}_${++this._pinCounter}`;

    let hiddenByPin = false;
    let scaledByPin = false;
    const isNodeManagedByTimeline = (targetNode, tl) => {
      if (!tl || typeof tl !== 'object') return false;
      const targets = tl._targets;
      const roots = tl._rootNodes;
      let curr = targetNode;
      while (curr) {
        if (targets && typeof targets.has === 'function' && targets.has(curr)) return true;
        if (roots && typeof roots.has === 'function' && roots.has(curr)) return true;
        curr = curr.parent;
      }
      return false;
    };
    const syncPinVisibility = (targetNode, isProjVisible, isSetup, timelineArg) => {
      if (!hideWhenBehind || isSetup) return;
      if (isNodeManagedByTimeline(targetNode, timelineArg)) {
        // Timeline already reset targetNode.visible to the user-authored state for this frame.
        hiddenByPin = false;
        if (!isProjVisible) {
          targetNode.visible = false;
        }
        return;
      }
      if (!isProjVisible) {
        if (targetNode.visible) {
          targetNode.visible = false;
          hiddenByPin = true;
        }
      } else if (hiddenByPin) {
        targetNode.visible = true;
        hiddenByPin = false;
      }
    };

    const applyPin = (targetNode, t, _frame = null, timelineArg = null, isSetup = false) => {
      const tEval = Number.isFinite(t) ? t : this._lastTime;
      const rawPt = isFn ? pt3OrFn(tEval) : staticPt;
      if (!rawPt) {
        syncPinVisibility(targetNode, false, isSetup, timelineArg);
        return;
      }
      let proj;
      try {
        proj = this.projectToLocal(rawPt, tEval);
      } catch {
        syncPinVisibility(targetNode, false, isSetup, timelineArg);
        return;
      }

      const wm = this.getWorldMatrix();
      const wp = transformPoint(wm, proj.x, proj.y);
      const vpParallax = typeof this.getEffectiveParallax === 'function'
        ? this.getEffectiveParallax()
        : (this.parallax ?? 1);
      const nodeParallax = typeof targetNode.getEffectiveParallax === 'function'
        ? targetNode.getEffectiveParallax()
        : (targetNode.parallax ?? 1);

      let worldX = wp.x + offsetX;
      let worldY = wp.y + offsetY;
      const stage = this._stage || targetNode._stage || null;
      if (vpParallax !== nodeParallax && stage && stage.camera && typeof stage.camera.worldToScreen === 'function') {
        const sp = stage.camera.worldToScreen(wp.x, wp.y, stage.width, stage.height, tEval, vpParallax);
        if (nodeParallax === 0) {
          worldX = (sp.x - stage.width * 0.5) + offsetX;
          worldY = (sp.y - stage.height * 0.5) + offsetY;
        } else if (typeof stage.camera.screenToWorld === 'function') {
          const dp = stage.camera.screenToWorld(
            sp.x + offsetX,
            sp.y + offsetY,
            stage.width,
            stage.height,
            tEval,
            nodeParallax,
          );
          worldX = dp.x;
          worldY = dp.y;
        }
      }

      let localX = worldX;
      let localY = worldY;
      if (targetNode.parent && typeof targetNode.parent.getWorldMatrix === 'function') {
        const invParent = invertMatrix(targetNode.parent.getWorldMatrix());
        if (invParent) {
          const lp = transformPoint(invParent, worldX, worldY);
          localX = lp.x;
          localY = lp.y;
        }
      }

      targetNode.x = normZero(localX);
      targetNode.y = normZero(localY);
      syncPinVisibility(targetNode, Boolean(proj.visible), isSetup, timelineArg);

      if (scaleWithDepth && proj.visible) {
        const refPersp = this.camera3d.projection === 'perspective'
          ? (this.camera3d.focalLength / this.camera3d.distance)
          : 1;
        const refScale = Math.max(1e-6, refPersp * this.camera3d.zoom * this.camera3d.scalePx);
        const rel = clamp(proj.scale / refScale, 0.25, 4);
        const sx0 = baseScale !== null ? baseScale : initScaleX;
        const sy0 = baseScale !== null ? baseScale : initScaleY;
        targetNode.scaleX = normZero(sx0 * rel);
        targetNode.scaleY = normZero(sy0 * rel);
        scaledByPin = true;
      }
    };

    const viewportRef = this;
    const dispose = () => {
      node.removeUpdater(updaterId);
      if (hiddenByPin) {
        node.visible = true;
        hiddenByPin = false;
      }
      if (scaledByPin) {
        node.scaleX = initScaleX;
        node.scaleY = initScaleY;
        scaledByPin = false;
      }
      if (node._pinnedViewport === viewportRef) {
        node._pinnedViewport = null;
      }
      if (node._pinnedUpdaterDispose === dispose) {
        node._pinnedUpdaterDispose = null;
      }
    };

    node.addUpdater(applyPin, { priority, id: updaterId });
    node._pinnedViewport = viewportRef;
    node._pinnedUpdaterDispose = dispose;
    applyPin(node, this._lastTime, null, null, true);

    return {
      id: updaterId,
      dispose,
    };
  }

  _capturePropSnapshot() {
    const snap = super._capturePropSnapshot();
    delete snap.objects3d;
    delete snap.camera3d;
    if (this.camera3d) {
      snap.phi = this.phi;
      snap.theta = this.theta;
      snap.gamma = this.gamma;
      snap.zoom = this.zoom;
      snap.distance = this.distance;
      snap.focalLength = this.focalLength;
      snap.scalePx = this.scalePx;
      snap.targetX = this.targetX;
      snap.targetY = this.targetY;
      snap.targetZ = this.targetZ;
      snap.ambientRotationRate = this.ambientRotationRate;
      snap.illusionRotationRate = this.illusionRotationRate;
      snap.illusionAmplitudePhi = this.illusionAmplitudePhi;
      snap.illusionAmplitudeTheta = this.illusionAmplitudeTheta;
    }
    return snap;
  }

  _applyPropSnapshot(snap) {
    if (!snap) return;
    const filtered = { ...snap };
    delete filtered.objects3d;
    delete filtered.camera3d;
    super._applyPropSnapshot(filtered);
  }

  captureInitialState() {
    super.captureInitialState();
    this._initialCamera3d = this.camera3d.snapshotState();
    this._initialObjects3d = this.objects3d.map((obj) => ({
      ref: obj,
      snap: snapshot3DObject(obj),
    }));
    return this;
  }

  resetToInitialState() {
    super.resetToInitialState();
    if (this._initialCamera3d) {
      this.camera3d.restoreSnapshot(this._initialCamera3d);
    }
    if (Array.isArray(this._initialObjects3d)) {
      this.objects3d = this._initialObjects3d.map((entry) => {
        restore3DObject(entry.ref, entry.snap);
        return entry.ref;
      });
    }
    return this;
  }

  saveState(opts = {}) {
    super.saveState(opts);
    this._savedCamera3d = this.camera3d.snapshotState();
    this._savedObjects3d = this.objects3d.map((obj) => ({
      ref: obj,
      snap: snapshot3DObject(obj),
    }));
    return this;
  }

  restoreState(opts = {}) {
    super.restoreState(opts);
    if (this._savedCamera3d) {
      this.camera3d.restoreSnapshot(this._savedCamera3d);
    }
    if (Array.isArray(this._savedObjects3d)) {
      this.objects3d = this._savedObjects3d.map((entry) => {
        restore3DObject(entry.ref, entry.snap);
        return entry.ref;
      });
    }
    return this;
  }

  copy(opts = {}) {
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    const seen3d = new WeakMap();
    const clonedObjects = this.objects3d.map((obj) => clone3DObject(obj, seen3d));
    const cloned = new Viewport3D({
      x: this.x,
      y: this.y,
      scaleX: this.scaleX,
      scaleY: this.scaleY,
      rotation: this.rotation,
      opacity: this.opacity,
      visible: this.visible,
      parallax: this.parallax,
      zIndex: this.zIndex,
      overlay: this.overlay,
      fpsStep: this.fpsStep,
      fpsPhase: this.fpsPhase,
      glowColor: this.glowColor,
      glowBlur: this.glowBlur,
      blendMode: this.blendMode,
      clipRect: this.clipRect ? deepClone(this.clipRect) : null,
      clipShape: this.clipShape ? deepClone(this.clipShape) : null,
      meta: this.meta ? deepClone(this.meta) : {},
      isTimeDependent: this.isTimeDependent,
      width: this.width,
      height: this.height,
      clipViewport: this.clipViewport,
      backgroundColor: this.backgroundColor,
      borderColor: this.borderColor,
      borderWidth: this.borderWidth,
      lightDir: [...this.lightDir],
      ambientLight: this.ambientLight,
      specularStrength: this.specularStrength,
      camera3d: this.camera3d.copy(),
      objects3d: clonedObjects,
    });
    cloned._lastTime = this._lastTime;
    return this._finalizeCopy(cloned, safeOpts);
  }

  /**
   * Collect and deterministically Painter's-sort all atomic draw items at time `t`.
   * Exposed as a method so tests can inspect exact depth sorting without mocking Canvas2D.
   */
  collectSortedDrawItems(t = this._lastTime) {
    const tEval = Number.isFinite(t) ? t : 0;
    const basis = this.camera3d.getBasis(tEval);
    const renderCtx = {
      camera: this.camera3d,
      basis,
      t: tEval,
      lightDir: this.lightDir,
      ambientLight: this.ambientLight,
      specularStrength: this.specularStrength,
      viewport: this,
    };

    const items = [];
    for (let i = 0; i < this.objects3d.length; i++) {
      const obj = this.objects3d[i];
      if (!obj || obj.visible === false || (obj.opacity ?? 1) <= 0.001) continue;
      const beforeLen = items.length;
      obj.collectDrawItems(renderCtx, items);
      for (let k = beforeLen; k < items.length; k++) {
        items[k].itemIndex = k;
        if (items[k].layerBias === undefined) items[k].layerBias = 0;
      }
    }

    items.sort((a, b) => {
      const ka = a.depth - a.layerBias;
      const kb = b.depth - b.layerBias;
      if (kb !== ka) return kb - ka;
      return a.itemIndex - b.itemIndex;
    });

    return items;
  }

  draw(ctx, t = 0) {
    const tEval = Number.isFinite(t) ? t : 0;
    this._lastTime = tEval;
    const halfW = this.width * 0.5;
    const halfH = this.height * 0.5;
    const baseAlpha = ctx.globalAlpha ?? 1;

    ctx.save();
    try {
      if (typeof ctx.setLineDash === 'function') {
        ctx.setLineDash([]);
      }

      ctx.save();
      try {
        if (this.clipViewport) {
          ctx.beginPath();
          ctx.rect(-halfW, -halfH, this.width, this.height);
          ctx.clip();
        }

        if (this.backgroundColor) {
          ctx.fillStyle = this.backgroundColor;
          ctx.fillRect(-halfW, -halfH, this.width, this.height);
        }

        const items = this.collectSortedDrawItems(tEval);

        for (let i = 0; i < items.length; i++) {
          const item = items[i];
          const itemAlpha = item.opacity !== undefined ? clamp(item.opacity, 0, 1) : 1;
          if (itemAlpha <= 0.001) continue;
          ctx.globalAlpha = baseAlpha * itemAlpha;

          if (item.kind === 'face') {
            const pts = item.pts;
            if (!pts || pts.length < 3) continue;
            ctx.beginPath();
            ctx.moveTo(pts[0].x, pts[0].y);
            for (let j = 1; j < pts.length; j++) {
              ctx.lineTo(pts[j].x, pts[j].y);
            }
            ctx.closePath();
            if (item.fill) {
              ctx.fillStyle = item.fill;
              ctx.fill();
            }
            if (item.stroke && (item.strokeWidth ?? 0) > 0) {
              if (item.lineDash && typeof ctx.setLineDash === 'function') {
                ctx.setLineDash(item.lineDash);
              }
              ctx.strokeStyle = item.stroke;
              ctx.lineWidth = item.strokeWidth;
              ctx.lineJoin = 'round';
              ctx.stroke();
              if (item.lineDash && typeof ctx.setLineDash === 'function') {
                ctx.setLineDash([]);
              }
            }
          } else if (item.kind === 'segment') {
            if (!item.stroke || (item.strokeWidth ?? 0) <= 0) continue;
            if (item.lineDash && typeof ctx.setLineDash === 'function') {
              ctx.setLineDash(item.lineDash);
            }
            ctx.strokeStyle = item.stroke;
            ctx.lineWidth = item.strokeWidth;
            ctx.lineCap = item.lineCap ?? 'round';
            ctx.beginPath();
            ctx.moveTo(item.x1, item.y1);
            ctx.lineTo(item.x2, item.y2);
            ctx.stroke();
            if (item.lineDash && typeof ctx.setLineDash === 'function') {
              ctx.setLineDash([]);
            }
          } else if (item.kind === 'point') {
            const r = item.radius ?? 3.5;
            if (r <= 0) continue;
            ctx.beginPath();
            ctx.arc(item.x, item.y, r, 0, Math.PI * 2);
            if (item.fill) {
              ctx.fillStyle = item.fill;
              ctx.fill();
            }
            if (item.stroke && (item.strokeWidth ?? 0) > 0) {
              ctx.strokeStyle = item.stroke;
              ctx.lineWidth = item.strokeWidth;
              ctx.stroke();
            }
          } else if (item.kind === 'label') {
            const text = normalizeNfc(item.text ?? '');
            if (!text) continue;
            const fontSize = item.fontSize ?? 16;
            const fontFamily = resolveFontFamily(item.fontFamily ?? TYPOGRAPHY.sans);
            const fontWeight = item.fontWeight ?? '600';
            ctx.font = `${fontWeight} ${fontSize}px ${fontFamily}`;
            ctx.textAlign = item.align ?? 'center';
            ctx.textBaseline = item.baseline ?? 'middle';
            ctx.fillStyle = item.color ?? PALETTE.ink;
            ctx.fillText(text, item.x, item.y);
          }
        }
      } finally {
        ctx.restore();
      }

      ctx.globalAlpha = baseAlpha;
      if (this.borderColor && this.borderWidth > 0) {
        if (typeof ctx.setLineDash === 'function') {
          ctx.setLineDash([]);
        }
        ctx.strokeStyle = this.borderColor;
        ctx.lineWidth = this.borderWidth;
        ctx.lineJoin = 'miter';
        ctx.strokeRect(-halfW, -halfH, this.width, this.height);
      }
    } finally {
      ctx.restore();
    }
  }
}

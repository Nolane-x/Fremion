/**
 * Fremion — Pre-Baked Cloth XPBD, Pressure Soft Body & Convex Voronoi Fracture
 * (`W13-M7` / `ADR-073`, Pillar 6C)
 *
 * Constitutional invariants:
 * - 100% browser-safe pure JS ESM (`Node >= 22`), zero `node:*`, `render/*`, `studio/*`.
 * - Deterministic integer-frame pre-baked snapshots (zero runtime `dt` drift across seeks).
 * - Zero unseeded RNG, wall-clock timers, or locale-dependent string sorting.
 * - Watertight convex Sutherland-Hodgman Voronoi fracture + exact ear-clipping triangulation.
 * - Synced `FOLEY_PRESETS` audio cues validated via `resolveFoleyPreset()` with stereo panning
 *   via `computeSpatialPan()` and zero duplicate triggers on re-bind.
 */

import { resolveFoleyPreset } from '../audio/foley.js';
import { computeSpatialPan } from '../audio/spatial.js';
import { clamp } from '../core/easing.js';
import { createPrng, deriveSeed } from '../core/prng.js';

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_BAKED_FLOATS = 4_000_000;
const FNV1A_64_OFFSET = 0xcbf29ce484222325n;
const FNV1A_64_PRIME = 0x100000001b3n;
const MASK_64 = 0xffffffffffffffffn;
const TWO_PI = Math.PI * 2;
const BOUND_FRACTURE_CUES = new WeakMap();

const CLOTH_OPT_KEYS = new Set([
  'cols',
  'rows',
  'x',
  'y',
  'spacingX',
  'spacingY',
  'fps',
  'durationInFrames',
  'substeps',
  'solverIterations',
  'gravity',
  'damping',
  'structuralCompliance',
  'shearCompliance',
  'bendCompliance',
  'wind',
  'pinnedIndices',
  'colliders',
  'floorY',
  'restitution',
  'friction',
  'seed',
]);

const WIND_KEYS = new Set(['x', 'y', 'gustAmp', 'gustFreq', 'turbulence']);
const COLLIDER_CIRCLE_KEYS = new Set(['type', 'x', 'y', 'radius']);
const COLLIDER_CAPSULE_KEYS = new Set(['type', 'x0', 'y0', 'x1', 'y1', 'radius']);
const VEC2_KEYS = new Set(['x', 'y']);

const SOFTBODY_OPT_KEYS = new Set([
  'vertexCount',
  'cx',
  'cy',
  'radius',
  'vertices',
  'fps',
  'durationInFrames',
  'substeps',
  'solverIterations',
  'gravity',
  'damping',
  'edgeCompliance',
  'areaCompliance',
  'pressureRatio',
  'floorY',
  'restitution',
  'friction',
  'colliders',
  'initialVelocity',
  'seed',
]);

const VORONOI_OPT_KEYS = new Set([
  'polygon',
  'sites',
  'siteCount',
  'fractureFrame',
  'fps',
  'durationInFrames',
  'gravity',
  'floorY',
  'restitution',
  'friction',
  'linearDrag',
  'angularDrag',
  'impulseSpeed',
  'angularImpulse',
  'seed',
]);

const FRACTURE_CUE_OPT_KEYS = new Set([
  'fracturePreset',
  'secondaryPreset',
  'bouncePreset',
  'camera',
  'width',
  'height',
  'maxPan',
  'minBounceSpeed',
  'maxBounceCues',
  'bounceCooldownFrames',
  'volume',
]);

function normZero(n) {
  return Object.is(n, -0) || n === 0 ? 0 : n;
}

function nfc(val) {
  return String(val).normalize('NFC');
}

function isPlainObject(val) {
  if (!val || typeof val !== 'object' || Array.isArray(val) || ArrayBuffer.isView(val)) {
    return false;
  }
  const proto = Object.getPrototypeOf(val);
  return proto === Object.prototype || proto === null;
}

function assertSafeObject(raw, allowedSet, label) {
  if (!isPlainObject(raw)) {
    throw new TypeError(`${label} must be a plain object`);
  }
  if (Object.getOwnPropertySymbols(raw).length > 0) {
    throw new RangeError(`${label} must not contain Symbol keys`);
  }
  const seenNfc = new Set();
  for (const key of Object.getOwnPropertyNames(raw)) {
    if (!Object.prototype.propertyIsEnumerable.call(raw, key)) {
      throw new RangeError(`Non-enumerable key "${key}" is not allowed in ${label}`);
    }
    const normKey = nfc(key);
    if (FORBIDDEN_KEYS.has(key) || FORBIDDEN_KEYS.has(normKey)) {
      throw new RangeError(`Forbidden prototype key "${key}" in ${label}`);
    }
    if (seenNfc.has(normKey)) {
      throw new RangeError(`Duplicate NFC-normalized key "${normKey}" in ${label}`);
    }
    seenNfc.add(normKey);
    if (allowedSet && !allowedSet.has(normKey)) {
      throw new RangeError(`Unknown key "${key}" in ${label}`);
    }
  }
}

function assertFiniteRange(val, min, max, label) {
  if (typeof val !== 'number' || !Number.isFinite(val)) {
    throw new RangeError(`${label} must be a finite number, got ${val}`);
  }
  if (val < min || val > max) {
    throw new RangeError(`${label} must be in [${min}, ${max}], got ${val}`);
  }
  return normZero(val);
}

function assertIntRange(val, min, max, label) {
  if (!Number.isInteger(val)) {
    throw new RangeError(`${label} must be an integer, got ${val}`);
  }
  if (val < min || val > max) {
    throw new RangeError(`${label} must be in [${min}, ${max}], got ${val}`);
  }
  return normZero(val);
}

function assertSeedUint32(val, label) {
  if (typeof val !== 'number' || !Number.isFinite(val) || !Number.isInteger(val) || val < 0 || val > 0xffffffff) {
    throw new RangeError(`${label} must be an integer in [0, 4294967295], got ${val}`);
  }
  return normZero(val);
}

function parseGravity(raw, defaultY, label) {
  if (raw === undefined || raw === null) {
    return Object.freeze({ x: 0, y: defaultY });
  }
  if (typeof raw === 'number') {
    return Object.freeze({ x: 0, y: assertFiniteRange(raw, -5000, 5000, label) });
  }
  assertSafeObject(raw, VEC2_KEYS, label);
  return Object.freeze({
    x: assertFiniteRange(raw.x !== undefined ? raw.x : 0, -5000, 5000, `${label}.x`),
    y: assertFiniteRange(raw.y !== undefined ? raw.y : defaultY, -5000, 5000, `${label}.y`),
  });
}

function normalizeColliders(rawColliders, label) {
  if (rawColliders === undefined || rawColliders === null) {
    return Object.freeze([]);
  }
  if (!Array.isArray(rawColliders)) {
    throw new TypeError(`${label} must be an array`);
  }
  const out = [];
  for (let i = 0; i < rawColliders.length; i++) {
    const c = rawColliders[i];
    const lbl = `${label}[${i}]`;
    assertSafeObject(c, null, lbl);
    const hasType = Object.hasOwn(c, 'type') && c.type !== undefined;
    if (hasType && c.type !== 'circle' && c.type !== 'capsule') {
      throw new RangeError(`${lbl}.type must be "circle" or "capsule", got "${String(c.type)}"`);
    }
    const isCapsule = c.type === 'capsule' || (!hasType && Object.hasOwn(c, 'x0'));
    if (isCapsule) {
      assertSafeObject(c, COLLIDER_CAPSULE_KEYS, lbl);
      out.push(
        Object.freeze({
          type: 'capsule',
          x0: assertFiniteRange(c.x0, -1e6, 1e6, `${lbl}.x0`),
          y0: assertFiniteRange(c.y0, -1e6, 1e6, `${lbl}.y0`),
          x1: assertFiniteRange(c.x1, -1e6, 1e6, `${lbl}.x1`),
          y1: assertFiniteRange(c.y1, -1e6, 1e6, `${lbl}.y1`),
          radius: assertFiniteRange(c.radius, 0.01, 1e5, `${lbl}.radius`),
        }),
      );
    } else {
      assertSafeObject(c, COLLIDER_CIRCLE_KEYS, lbl);
      out.push(
        Object.freeze({
          type: 'circle',
          x: assertFiniteRange(c.x, -1e6, 1e6, `${lbl}.x`),
          y: assertFiniteRange(c.y, -1e6, 1e6, `${lbl}.y`),
          radius: assertFiniteRange(c.radius, 0.01, 1e5, `${lbl}.radius`),
        }),
      );
    }
  }
  return Object.freeze(out);
}

function projectPointOutOfCollider(px, py, collider) {
  if (collider.type === 'circle') {
    const dx = px - collider.x;
    const dy = py - collider.y;
    const d = Math.hypot(dx, dy);
    if (d < collider.radius) {
      if (d > 1e-8) {
        const s = collider.radius / d;
        return { x: collider.x + dx * s, y: collider.y + dy * s, hit: true, nx: dx / d, ny: dy / d };
      }
      return { x: collider.x, y: collider.y - collider.radius, hit: true, nx: 0, ny: -1 };
    }
    return { x: px, y: py, hit: false, nx: 0, ny: 0 };
  }

  const abx = collider.x1 - collider.x0;
  const aby = collider.y1 - collider.y0;
  const lenSq = abx * abx + aby * aby;
  const t = lenSq > 1e-12
    ? clamp(((px - collider.x0) * abx + (py - collider.y0) * aby) / lenSq, 0, 1)
    : 0;
  const cx = collider.x0 + abx * t;
  const cy = collider.y0 + aby * t;
  const dx = px - cx;
  const dy = py - cy;
  const d = Math.hypot(dx, dy);
  if (d < collider.radius) {
    if (d > 1e-8) {
      const s = collider.radius / d;
      return { x: cx + dx * s, y: cy + dy * s, hit: true, nx: dx / d, ny: dy / d };
    }
    return { x: cx, y: cy - collider.radius, hit: true, nx: 0, ny: -1 };
  }
  return { x: px, y: py, hit: false, nx: 0, ny: 0 };
}

function fnv1aByte(h, b) {
  return ((h ^ BigInt(b & 0xff)) * FNV1A_64_PRIME) & MASK_64;
}

function fnv1aUint32(h, val) {
  const u = val >>> 0;
  let hash = fnv1aByte(h, u & 0xff);
  hash = fnv1aByte(hash, (u >>> 8) & 0xff);
  hash = fnv1aByte(hash, (u >>> 16) & 0xff);
  hash = fnv1aByte(hash, (u >>> 24) & 0xff);
  return hash;
}

function hashFloat32Slice(arr, frame, extraTags = []) {
  const scratch = new DataView(new ArrayBuffer(4));
  let h = FNV1A_64_OFFSET;
  h = fnv1aUint32(h, frame);
  for (let i = 0; i < extraTags.length; i++) {
    h = fnv1aUint32(h, extraTags[i]);
  }
  h = fnv1aUint32(h, arr.length);
  for (let i = 0; i < arr.length; i++) {
    const v = arr[i] === 0 ? 0 : arr[i];
    scratch.setFloat32(0, v, true);
    h = fnv1aUint32(h, scratch.getUint32(0, true));
  }
  return h.toString(16).padStart(16, '0');
}

function hashFloat64Slice(arr, frame, extraTags = []) {
  const scratch = new DataView(new ArrayBuffer(8));
  let h = FNV1A_64_OFFSET;
  h = fnv1aUint32(h, frame);
  for (let i = 0; i < extraTags.length; i++) {
    h = fnv1aUint32(h, extraTags[i]);
  }
  h = fnv1aUint32(h, arr.length);
  for (let i = 0; i < arr.length; i++) {
    const v = arr[i] === 0 ? 0 : arr[i];
    scratch.setFloat64(0, v, true);
    h = fnv1aUint32(h, scratch.getUint32(0, true));
    h = fnv1aUint32(h, scratch.getUint32(4, true));
  }
  return h.toString(16).padStart(16, '0');
}

function computePolygonExtent(verts) {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let maxCoordAbs = 0;
  for (let i = 0; i < verts.length; i++) {
    const p = verts[i];
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
    const ax = Math.abs(p.x);
    const ay = Math.abs(p.y);
    if (ax > maxCoordAbs) maxCoordAbs = ax;
    if (ay > maxCoordAbs) maxCoordAbs = ay;
  }
  return {
    minX,
    maxX,
    minY,
    maxY,
    diag: Math.hypot(maxX - minX, maxY - minY),
    maxCoordAbs,
  };
}

function normalizeVertexList(rawVerts, label, minCount = 3, maxCount = 256) {
  if (!Array.isArray(rawVerts)) {
    throw new TypeError(`${label} must be an array of { x, y } vertices`);
  }
  if (rawVerts.length < minCount || rawVerts.length > maxCount) {
    throw new RangeError(`${label} length (${rawVerts.length}) must be in [${minCount}, ${maxCount}]`);
  }
  const verts = [];
  for (let i = 0; i < rawVerts.length; i++) {
    const p = rawVerts[i];
    assertSafeObject(p, VEC2_KEYS, `${label}[${i}]`);
    verts.push(
      Object.freeze({
        x: assertFiniteRange(p.x, -1e6, 1e6, `${label}[${i}].x`),
        y: assertFiniteRange(p.y, -1e6, 1e6, `${label}[${i}].y`),
      }),
    );
  }
  return verts;
}

// ============================================================================
// Pure Convex & Polygon Geometry Helpers
// ============================================================================

export function computePolygonSignedArea(vertices) {
  const verts = normalizeVertexList(vertices, 'computePolygonSignedArea.vertices', 3, 1024);
  const ox = verts[0].x;
  const oy = verts[0].y;
  let sum = 0;
  const n = verts.length;
  for (let i = 1; i < n - 1; i++) {
    const ax = verts[i].x - ox;
    const ay = verts[i].y - oy;
    const bx = verts[i + 1].x - ox;
    const by = verts[i + 1].y - oy;
    sum += ax * by - bx * ay;
  }
  return normZero(sum * 0.5);
}

export function computePolygonCentroid(vertices) {
  const verts = normalizeVertexList(vertices, 'computePolygonCentroid.vertices', 3, 1024);
  const ox = verts[0].x;
  const oy = verts[0].y;
  const n = verts.length;
  let twiceArea = 0;
  let cx = 0;
  let cy = 0;
  let maxDist = 0;
  for (let i = 1; i < n; i++) {
    const dx = verts[i].x - ox;
    const dy = verts[i].y - oy;
    const d = Math.hypot(dx, dy);
    if (d > maxDist) maxDist = d;
  }
  for (let i = 1; i < n - 1; i++) {
    const ax = verts[i].x - ox;
    const ay = verts[i].y - oy;
    const bx = verts[i + 1].x - ox;
    const by = verts[i + 1].y - oy;
    const cross = ax * by - bx * ay;
    twiceArea += cross;
    cx += (ax + bx) * cross;
    cy += (ay + by) * cross;
  }
  const areaEps = Math.max(1e-24, maxDist * maxDist * 1e-12);
  if (Math.abs(twiceArea) <= areaEps) {
    throw new RangeError('computePolygonCentroid requires a non-degenerate polygon with non-zero area');
  }
  const inv = 1 / (3 * twiceArea);
  return Object.freeze({ x: normZero(ox + cx * inv), y: normZero(oy + cy * inv) });
}

function pointInPolygonRay(px, py, verts) {
  let inside = false;
  const n = verts.length;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = verts[i].x;
    const yi = verts[i].y;
    const xj = verts[j].x;
    const yj = verts[j].y;
    const intersects = ((yi > py) !== (yj > py))
      && (px < ((xj - xi) * (py - yi)) / (yj - yi) + xi);
    if (intersects) inside = !inside;
  }
  return inside;
}

export function isPolygonConvex(vertices, eps = 1e-9) {
  if (!Array.isArray(vertices) || vertices.length < 3) return false;
  const tol = assertFiniteRange(eps, 0, 1e-2, 'isPolygonConvex.eps');
  const verts = normalizeVertexList(vertices, 'isPolygonConvex.vertices', 3, 1024);
  const { diag } = computePolygonExtent(verts);
  const lenTol = tol * Math.min(1, diag);
  const n = verts.length;
  let sign = 0;
  let turnSum = 0;
  for (let i = 0; i < n; i++) {
    const a = verts[i];
    const b = verts[(i + 1) % n];
    const c = verts[(i + 2) % n];
    const abx = b.x - a.x;
    const aby = b.y - a.y;
    const bcx = c.x - b.x;
    const bcy = c.y - b.y;
    const len1 = Math.hypot(abx, aby);
    const len2 = Math.hypot(bcx, bcy);
    if (len1 <= lenTol || len2 <= lenTol) return false;
    const cross = abx * bcy - aby * bcx;
    const dot = abx * bcx + aby * bcy;
    if (Math.abs(cross) <= tol * len1 * len2) {
      if (dot < 0) return false; // 180-degree reversal
      continue;
    }
    const s = cross > 0 ? 1 : -1;
    if (sign === 0) sign = s;
    else if (s !== sign) return false;
    turnSum += Math.atan2(cross, dot);
  }
  if (sign === 0) return false;
  return Math.abs(Math.abs(turnSum) - TWO_PI) < 1e-3;
}

function segmentsProperlyIntersect(a, b, c, d, eps = null) {
  const len1 = Math.hypot(b.x - a.x, b.y - a.y);
  const len2 = Math.hypot(d.x - c.x, d.y - c.y);
  const tol = eps !== null ? eps : Math.max(1e-24, len1 * len2 * 1e-9);
  const cross = (p, q, r) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  const d1 = cross(a, b, c);
  const d2 = cross(a, b, d);
  const d3 = cross(c, d, a);
  const d4 = cross(c, d, b);
  return ((d1 > tol && d2 < -tol) || (d1 < -tol && d2 > tol))
    && ((d3 > tol && d4 < -tol) || (d3 < -tol && d4 > tol));
}

function pointOnSegment(p, a, b, distTol) {
  const abx = b.x - a.x;
  const aby = b.y - a.y;
  const len = Math.hypot(abx, aby);
  if (len <= distTol) {
    return Math.hypot(p.x - a.x, p.y - a.y) <= distTol;
  }
  const cross = Math.abs((p.x - a.x) * aby - (p.y - a.y) * abx);
  if (cross > distTol * len) return false;
  const dot = (p.x - a.x) * abx + (p.y - a.y) * aby;
  return dot >= -distTol * len && dot <= len * len + distTol * len;
}

function segmentsIntersectOrOverlap(a, b, c, d, distTol) {
  const len1 = Math.hypot(b.x - a.x, b.y - a.y);
  const len2 = Math.hypot(d.x - c.x, d.y - c.y);
  const crossTol = Math.max(1e-24, len1 * len2 * 1e-9);
  if (segmentsProperlyIntersect(a, b, c, d, crossTol)) return true;
  return pointOnSegment(c, a, b, distTol)
    || pointOnSegment(d, a, b, distTol)
    || pointOnSegment(a, c, d, distTol)
    || pointOnSegment(b, c, d, distTol);
}

function hasSelfIntersection(verts) {
  const n = verts.length;
  for (let i = 0; i < n; i++) {
    const i2 = (i + 1) % n;
    for (let j = i + 2; j < n; j++) {
      const j2 = (j + 1) % n;
      if (i === 0 && j2 === 0) continue;
      if (segmentsProperlyIntersect(verts[i], verts[i2], verts[j], verts[j2])) {
        return true;
      }
    }
  }
  return false;
}

function hasPinchedOrOverlappingRing(verts) {
  const n = verts.length;
  const { diag, maxCoordAbs } = computePolygonExtent(verts);
  const distTol = Math.max(1e-12, Math.max(diag, maxCoordAbs * 1e-4) * 1e-8);
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      if (Math.hypot(verts[j].x - verts[i].x, verts[j].y - verts[i].y) <= distTol) {
        return 'duplicate or pinched vertex';
      }
    }
  }
  for (let i = 0; i < n; i++) {
    const a = verts[i];
    const b = verts[(i + 1) % n];
    const c = verts[(i + 2) % n];
    const abx = b.x - a.x;
    const aby = b.y - a.y;
    const bcx = c.x - b.x;
    const bcy = c.y - b.y;
    const len1 = Math.hypot(abx, aby);
    const len2 = Math.hypot(bcx, bcy);
    if (len1 > 0 && len2 > 0) {
      const cross = Math.abs(abx * bcy - aby * bcx);
      const dot = abx * bcx + aby * bcy;
      if (cross <= 1e-9 * len1 * len2 && dot < 0) {
        return 'collinear foldback edge';
      }
    }
  }
  for (let i = 0; i < n; i++) {
    const i2 = (i + 1) % n;
    for (let j = i + 2; j < n; j++) {
      const j2 = (j + 1) % n;
      if (i === 0 && j2 === 0) continue;
      if (segmentsIntersectOrOverlap(verts[i], verts[i2], verts[j], verts[j2], distTol)) {
        return 'self-intersecting or overlapping edges';
      }
    }
  }
  return null;
}

/**
 * Exact Sutherland-Hodgman half-plane clipper keeping `(Q - P) · n <= 0`.
 */
export function clipPolygonHalfPlane(vertices, px, py, nx, ny, eps = 1e-9) {
  assertFiniteRange(px, -1e6, 1e6, 'clipPolygonHalfPlane.px');
  assertFiniteRange(py, -1e6, 1e6, 'clipPolygonHalfPlane.py');
  assertFiniteRange(nx, -1e6, 1e6, 'clipPolygonHalfPlane.nx');
  assertFiniteRange(ny, -1e6, 1e6, 'clipPolygonHalfPlane.ny');
  if (typeof eps !== 'number' || !Number.isFinite(eps) || eps <= 0 || eps > 1e-2) {
    throw new RangeError(`clipPolygonHalfPlane.eps must be a finite number in (0, 0.01], got ${eps}`);
  }
  const nLen = Math.hypot(nx, ny);
  if (nLen <= 1e-12) {
    throw new RangeError('clipPolygonHalfPlane normal vector must be non-zero');
  }
  const ux = nx / nLen;
  const uy = ny / nLen;

  if (!Array.isArray(vertices)) {
    throw new TypeError('clipPolygonHalfPlane.vertices must be an array of { x, y } vertices');
  }
  if (vertices.length === 0) return [];
  const validVerts = normalizeVertexList(vertices, 'clipPolygonHalfPlane.vertices', 1, 1024);
  const raw = [];
  const len = validVerts.length;
  for (let i = 0; i < len; i++) {
    const a = validVerts[i];
    const b = validVerts[(i + 1) % len];
    const da = (a.x - px) * ux + (a.y - py) * uy;
    const db = (b.x - px) * ux + (b.y - py) * uy;
    const aIn = da <= eps;
    const bIn = db <= eps;

    if (aIn && bIn) {
      raw.push({ x: normZero(b.x), y: normZero(b.y) });
    } else if (aIn && !bIn) {
      const denom = da - db;
      const t = Math.abs(denom) > 1e-15 ? clamp(da / denom, 0, 1) : 0;
      raw.push({
        x: normZero(a.x + (b.x - a.x) * t),
        y: normZero(a.y + (b.y - a.y) * t),
      });
    } else if (!aIn && bIn) {
      const denom = da - db;
      const t = Math.abs(denom) > 1e-15 ? clamp(da / denom, 0, 1) : 0;
      raw.push({
        x: normZero(a.x + (b.x - a.x) * t),
        y: normZero(a.y + (b.y - a.y) * t),
      });
      raw.push({ x: normZero(b.x), y: normZero(b.y) });
    }
  }

  // Deduplicate consecutive near-identical vertices
  const cleaned = [];
  const dedupSq = eps * eps;
  for (let i = 0; i < raw.length; i++) {
    const p = raw[i];
    if (cleaned.length === 0) {
      cleaned.push(p);
    } else {
      const prev = cleaned[cleaned.length - 1];
      const dx = p.x - prev.x;
      const dy = p.y - prev.y;
      if (dx * dx + dy * dy > dedupSq) {
        cleaned.push(p);
      }
    }
  }
  if (cleaned.length >= 2) {
    const first = cleaned[0];
    const last = cleaned[cleaned.length - 1];
    const dx = first.x - last.x;
    const dy = first.y - last.y;
    if (dx * dx + dy * dy <= dedupSq) {
      cleaned.pop();
    }
  }
  return cleaned.length >= 3 ? cleaned : [];
}

function pointInTriangleInclusive(p, a, b, c, eps = 1e-10) {
  const c1 = (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
  const c2 = (c.x - b.x) * (p.y - b.y) - (c.y - b.y) * (p.x - b.x);
  const c3 = (a.x - c.x) * (p.y - c.y) - (a.y - c.y) * (p.x - c.x);
  return c1 >= -eps && c2 >= -eps && c3 >= -eps;
}

/**
 * Exact ear-clipping triangulation returning index triples `[[i0, i1, i2], ...]`.
 * Handles convex and simple concave polygons; rejects degenerate/self-intersecting input.
 */
export function triangulatePolygonEarClip(vertices) {
  const verts = normalizeVertexList(vertices, 'triangulatePolygonEarClip.vertices', 3, 512);
  const { diag } = computePolygonExtent(verts);
  const areaScale = Math.max(1e-24, diag * diag);
  const minArea = areaScale * 1e-12;
  const crossEps = areaScale * 1e-12;
  const collinEps = areaScale * 1e-11;
  const triEps = areaScale * 1e-10;
  const area = computePolygonSignedArea(verts);
  if (Math.abs(area) <= minArea) {
    throw new RangeError('triangulatePolygonEarClip requires non-zero polygon area');
  }
  if (hasSelfIntersection(verts)) {
    throw new RangeError('triangulatePolygonEarClip cannot triangulate a self-intersecting polygon');
  }

  const indices = [];
  if (area > 0) {
    for (let i = 0; i < verts.length; i++) indices.push(i);
  } else {
    for (let i = verts.length - 1; i >= 0; i--) indices.push(i);
  }

  const triangles = [];
  let guard = indices.length * indices.length + 16;

  while (indices.length > 3 && guard-- > 0) {
    const m = indices.length;
    let clipped = false;
    for (let i = 0; i < m; i++) {
      const iPrev = indices[(i + m - 1) % m];
      const iCurr = indices[i];
      const iNext = indices[(i + 1) % m];
      const a = verts[iPrev];
      const b = verts[iCurr];
      const c = verts[iNext];
      const cross = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
      if (cross <= crossEps) continue;

      let containsAny = false;
      for (let k = 0; k < m; k++) {
        const idx = indices[k];
        if (idx === iPrev || idx === iCurr || idx === iNext) continue;
        if (pointInTriangleInclusive(verts[idx], a, b, c, triEps)) {
          containsAny = true;
          break;
        }
      }
      if (containsAny) continue;

      triangles.push(Object.freeze([iPrev, iCurr, iNext]));
      indices.splice(i, 1);
      clipped = true;
      break;
    }
    if (!clipped) {
      // Remove any strictly collinear spike vertex left by half-plane precision
      let removedCollinear = false;
      for (let i = 0; i < m; i++) {
        const a = verts[indices[(i + m - 1) % m]];
        const b = verts[indices[i]];
        const c = verts[indices[(i + 1) % m]];
        const cross = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
        if (Math.abs(cross) <= collinEps) {
          indices.splice(i, 1);
          removedCollinear = true;
          break;
        }
      }
      if (!removedCollinear) {
        throw new RangeError('triangulatePolygonEarClip failed to find a valid ear');
      }
    }
  }

  if (indices.length === 3) {
    triangles.push(Object.freeze([indices[0], indices[1], indices[2]]));
  }
  return Object.freeze(triangles);
}

// ============================================================================
// 1. ClothMesh2D — Pre-Baked XPBD Mass-Spring Cloth Simulation
// ============================================================================

export class ClothMesh2D {
  constructor(opts = {}) {
    if (opts !== undefined && opts !== null) {
      assertSafeObject(opts, CLOTH_OPT_KEYS, 'ClothMesh2D.opts');
    }
    const o = opts ?? {};
    const cols = o.cols !== undefined ? assertIntRange(o.cols, 2, 32, 'cols') : 8;
    const rows = o.rows !== undefined ? assertIntRange(o.rows, 2, 32, 'rows') : 6;
    const originX = assertFiniteRange(o.x !== undefined ? o.x : 0, -1e6, 1e6, 'x');
    const originY = assertFiniteRange(o.y !== undefined ? o.y : 0, -1e6, 1e6, 'y');
    const spacingX = assertFiniteRange(o.spacingX !== undefined ? o.spacingX : 24, 1, 1000, 'spacingX');
    const spacingY = assertFiniteRange(o.spacingY !== undefined ? o.spacingY : 24, 1, 1000, 'spacingY');
    const fps = assertFiniteRange(o.fps !== undefined ? o.fps : 60, 1, 240, 'fps');
    const durationInFrames = o.durationInFrames !== undefined
      ? assertIntRange(o.durationInFrames, 1, 3600, 'durationInFrames')
      : 300;
    const substeps = o.substeps !== undefined
      ? assertIntRange(o.substeps, 1, 16, 'substeps')
      : 4;
    const solverIterations = o.solverIterations !== undefined
      ? assertIntRange(o.solverIterations, 1, 24, 'solverIterations')
      : 6;
    const gravity = parseGravity(o.gravity, 680, 'gravity');
    const damping = assertFiniteRange(o.damping !== undefined ? o.damping : 0.992, 0.01, 1, 'damping');
    const structuralCompliance = assertFiniteRange(
      o.structuralCompliance !== undefined ? o.structuralCompliance : 0.0001,
      0,
      10,
      'structuralCompliance',
    );
    const shearCompliance = assertFiniteRange(
      o.shearCompliance !== undefined ? o.shearCompliance : 0.001,
      0,
      10,
      'shearCompliance',
    );
    const bendCompliance = assertFiniteRange(
      o.bendCompliance !== undefined ? o.bendCompliance : 0.005,
      0,
      10,
      'bendCompliance',
    );
    const floorY = o.floorY === undefined
      ? null
      : (o.floorY === null ? null : assertFiniteRange(o.floorY, -1e6, 1e6, 'floorY'));
    const restitution = assertFiniteRange(o.restitution !== undefined ? o.restitution : 0.15, 0, 1, 'restitution');
    const friction = assertFiniteRange(o.friction !== undefined ? o.friction : 0.35, 0, 1, 'friction');
    const seed = o.seed !== undefined
      ? assertSeedUint32(o.seed, 'seed')
      : 1337;

    let wind = { x: 0, y: 0, gustAmp: 0, gustFreq: 1.5, turbulence: 0 };
    if (o.wind !== undefined && o.wind !== null) {
      assertSafeObject(o.wind, WIND_KEYS, 'ClothMesh2D.wind');
      wind = {
        x: assertFiniteRange(o.wind.x !== undefined ? o.wind.x : 0, -5000, 5000, 'wind.x'),
        y: assertFiniteRange(o.wind.y !== undefined ? o.wind.y : 0, -5000, 5000, 'wind.y'),
        gustAmp: assertFiniteRange(o.wind.gustAmp !== undefined ? o.wind.gustAmp : 0, 0, 5000, 'wind.gustAmp'),
        gustFreq: assertFiniteRange(o.wind.gustFreq !== undefined ? o.wind.gustFreq : 1.5, 0, 30, 'wind.gustFreq'),
        turbulence: assertFiniteRange(o.wind.turbulence !== undefined ? o.wind.turbulence : 0, 0, 2000, 'wind.turbulence'),
      };
    }

    const vertexCount = cols * rows;
    if (durationInFrames * vertexCount * 2 > MAX_BAKED_FLOATS) {
      throw new RangeError(
        `ClothMesh2D baked buffer (${durationInFrames}x${vertexCount}x2 floats) exceeds cap (${MAX_BAKED_FLOATS})`,
      );
    }

    const rawPins = o.pinnedIndices === undefined ? [0, cols - 1] : o.pinnedIndices;
    if (!Array.isArray(rawPins)) {
      throw new TypeError('ClothMesh2D.pinnedIndices must be an array');
    }
    const pinSet = new Set();
    for (let i = 0; i < rawPins.length; i++) {
      pinSet.add(assertIntRange(rawPins[i], 0, vertexCount - 1, `pinnedIndices[${i}]`));
    }
    const pinnedIndices = Object.freeze(Array.from(pinSet).sort((a, b) => a - b));
    const colliders = normalizeColliders(o.colliders, 'ClothMesh2D.colliders');

    this.cols = cols;
    this.rows = rows;
    this.vertexCount = vertexCount;
    this.fps = fps;
    this.durationInFrames = durationInFrames;
    this.substeps = substeps;
    this.solverIterations = solverIterations;
    this.gravity = gravity;
    this.damping = damping;
    this.structuralCompliance = structuralCompliance;
    this.shearCompliance = shearCompliance;
    this.bendCompliance = bendCompliance;
    this.restitution = restitution;
    this.friction = friction;
    this.wind = Object.freeze(wind);
    this.pinnedIndices = pinnedIndices;
    this.colliders = colliders;
    this.floorY = floorY;
    this.seed = seed;

    // Initial vertex positions & pinned anchors
    const px = new Float32Array(vertexCount);
    const py = new Float32Array(vertexCount);
    const prevX = new Float32Array(vertexCount);
    const prevY = new Float32Array(vertexCount);
    const vx = new Float32Array(vertexCount);
    const vy = new Float32Array(vertexCount);
    const invMass = new Float32Array(vertexCount);
    const pinX = new Float32Array(vertexCount);
    const pinY = new Float32Array(vertexCount);

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const idx = r * cols + c;
        const x = originX + c * spacingX;
        const y = originY + r * spacingY;
        px[idx] = x;
        py[idx] = y;
        prevX[idx] = x;
        prevY[idx] = y;
        pinX[idx] = x;
        pinY[idx] = y;
        invMass[idx] = pinSet.has(idx) ? 0 : 1;
      }
    }

    // Build deterministic XPBD distance constraints
    const constraints = [];
    const structuralEdges = [];
    const addConstraint = (a, b, compliance, isStructural) => {
      const restLen = Math.hypot(px[b] - px[a], py[b] - py[a]);
      constraints.push({ a, b, restLen, compliance, lambda: 0 });
      if (isStructural) structuralEdges.push(Object.freeze([a, b]));
    };

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const i = r * cols + c;
        if (c + 1 < cols) addConstraint(i, i + 1, structuralCompliance, true);
        if (r + 1 < rows) addConstraint(i, i + cols, structuralCompliance, true);
        if (c + 1 < cols && r + 1 < rows) {
          addConstraint(i, i + cols + 1, shearCompliance, false);
          addConstraint(i + 1, i + cols, shearCompliance, false);
        }
        if (c + 2 < cols) addConstraint(i, i + 2, bendCompliance, false);
        if (r + 2 < rows) addConstraint(i, i + cols * 2, bendCompliance, false);
      }
    }
    this.edges = Object.freeze(structuralEdges);

    // Pre-bake all frames into one immutable Float32Array
    const frameStride = vertexCount * 2;
    const baked = new Float32Array(durationInFrames * frameStride);
    const writeFrame = (f) => {
      const off = f * frameStride;
      for (let i = 0; i < vertexCount; i++) {
        baked[off + i * 2] = px[i];
        baked[off + i * 2 + 1] = py[i];
      }
    };

    // Frame 0 records the exact unprojected rest grid before stepping starts.
    writeFrame(0);
    const dtSub = 1 / (fps * substeps);
    const dampSub = Math.pow(damping, 1 / substeps);
    const invDtSub = 1 / dtSub;
    const cCount = constraints.length;

    for (let f = 1; f < durationInFrames; f++) {
      for (let s = 0; s < substeps; s++) {
        const tSec = (f - 1 + s / substeps) / fps;
        const gust = wind.gustAmp * Math.sin(TWO_PI * wind.gustFreq * tSec);
        const rng = wind.turbulence > 0
          ? createPrng(deriveSeed(seed, `cw:${f}:${s}`))
          : null;

        for (let i = 0; i < vertexCount; i++) {
          if (invMass[i] === 0) {
            px[i] = pinX[i];
            py[i] = pinY[i];
            vx[i] = 0;
            vy[i] = 0;
            continue;
          }
          prevX[i] = px[i];
          prevY[i] = py[i];
          const tx = rng ? rng.float(-wind.turbulence, wind.turbulence) : 0;
          const ty = rng ? rng.float(-wind.turbulence * 0.5, wind.turbulence * 0.5) : 0;
          vx[i] = (vx[i] + (gravity.x + wind.x + gust + tx) * dtSub) * dampSub;
          vy[i] = (vy[i] + (gravity.y + wind.y + ty) * dtSub) * dampSub;
          px[i] += vx[i] * dtSub;
          py[i] += vy[i] * dtSub;
        }

        for (let ci = 0; ci < cCount; ci++) {
          constraints[ci].lambda = 0;
        }

        for (let iter = 0; iter < solverIterations; iter++) {
          for (let ci = 0; ci < cCount; ci++) {
            const c = constraints[ci];
            const wa = invMass[c.a];
            const wb = invMass[c.b];
            const wSum = wa + wb;
            if (wSum === 0) continue;
            const dx = px[c.b] - px[c.a];
            const dy = py[c.b] - py[c.a];
            const dist = Math.hypot(dx, dy);
            if (dist < 1e-8) continue;
            const C = dist - c.restLen;
            const alphaTilde = c.compliance / (dtSub * dtSub);
            const dLambda = (-C - alphaTilde * c.lambda) / (wSum + alphaTilde);
            c.lambda += dLambda;
            const nx = dx / dist;
            const ny = dy / dist;
            if (wa > 0) {
              px[c.a] -= wa * dLambda * nx;
              py[c.a] -= wa * dLambda * ny;
            }
            if (wb > 0) {
              px[c.b] += wb * dLambda * nx;
              py[c.b] += wb * dLambda * ny;
            }
          }
          // Project floor first, then colliders so colliders always win on overlap
          for (let i = 0; i < vertexCount; i++) {
            if (invMass[i] === 0) {
              px[i] = pinX[i];
              py[i] = pinY[i];
              continue;
            }
            if (floorY !== null && py[i] > floorY) {
              py[i] = floorY;
            }
            for (let k = 0; k < colliders.length; k++) {
              const res = projectPointOutOfCollider(px[i], py[i], colliders[k]);
              if (res.hit) {
                px[i] = res.x;
                py[i] = res.y;
              }
            }
          }
        }

        // Update velocities from XPBD displacement & enforce strict final projection (collider wins over floor)
        for (let i = 0; i < vertexCount; i++) {
          if (invMass[i] === 0) {
            px[i] = pinX[i];
            py[i] = pinY[i];
            vx[i] = 0;
            vy[i] = 0;
            continue;
          }
          let nvx = (px[i] - prevX[i]) * invDtSub;
          let nvy = (py[i] - prevY[i]) * invDtSub;
          if (floorY !== null && py[i] >= floorY) {
            py[i] = floorY;
            if (nvy > 0) nvy = -nvy * restitution;
            nvx *= 1 - friction;
          }
          for (let pass = 0; pass < 2; pass++) {
            for (let k = 0; k < colliders.length; k++) {
              const res = projectPointOutOfCollider(px[i], py[i], colliders[k]);
              if (res.hit) {
                px[i] = res.x;
                py[i] = res.y;
                if (pass === 0) {
                  const vn = nvx * res.nx + nvy * res.ny;
                  if (vn < 0) {
                    const tx = -res.ny;
                    const ty = res.nx;
                    const vt = (nvx * tx + nvy * ty) * (1 - friction);
                    const rvn = -vn * restitution;
                    nvx = res.nx * rvn + tx * vt;
                    nvy = res.ny * rvn + ty * vt;
                  }
                }
              }
            }
          }
          vx[i] = Number.isFinite(nvx) ? nvx : 0;
          vy[i] = Number.isFinite(nvy) ? nvy : 0;
        }
      }
      writeFrame(f);
    }

    this._baked = baked;
    this._frameStride = frameStride;
    this._pinX = pinX;
    this._pinY = pinY;
  }

  evaluateAtFrame(frame) {
    const f = assertIntRange(frame, 0, this.durationInFrames - 1, 'ClothMesh2D.frame');
    const off = f * this._frameStride;
    const positions = this._baked.slice(off, off + this._frameStride);
    return Object.freeze({
      frame: f,
      cols: this.cols,
      rows: this.rows,
      vertexCount: this.vertexCount,
      positions,
      pinnedIndices: this.pinnedIndices,
      edges: this.edges,
      hash: hashFloat32Slice(positions, f, [this.cols, this.rows]),
    });
  }

  getVertex(index, frame) {
    const idx = assertIntRange(index, 0, this.vertexCount - 1, 'ClothMesh2D.vertexIndex');
    const f = assertIntRange(frame, 0, this.durationInFrames - 1, 'ClothMesh2D.frame');
    const base = f * this._frameStride + idx * 2;
    return Object.freeze({
      x: normZero(this._baked[base]),
      y: normZero(this._baked[base + 1]),
    });
  }

  getStateHash(frame) {
    const f = assertIntRange(frame, 0, this.durationInFrames - 1, 'ClothMesh2D.frame');
    const off = f * this._frameStride;
    return hashFloat32Slice(this._baked.subarray(off, off + this._frameStride), f, [this.cols, this.rows]);
  }
}

export function createClothMesh2D(opts = {}) {
  return new ClothMesh2D(opts);
}

// ============================================================================
// 2. SoftBody2D — Pressure-Preserving Closed Ring XPBD Soft Body
// ============================================================================

export class SoftBody2D {
  constructor(opts = {}) {
    if (opts !== undefined && opts !== null) {
      assertSafeObject(opts, SOFTBODY_OPT_KEYS, 'SoftBody2D.opts');
    }
    const o = opts ?? {};
    const fps = assertFiniteRange(o.fps !== undefined ? o.fps : 60, 1, 240, 'fps');
    const durationInFrames = o.durationInFrames !== undefined
      ? assertIntRange(o.durationInFrames, 1, 3600, 'durationInFrames')
      : 300;
    const substeps = o.substeps !== undefined
      ? assertIntRange(o.substeps, 1, 16, 'substeps')
      : 4;
    const solverIterations = o.solverIterations !== undefined
      ? assertIntRange(o.solverIterations, 1, 32, 'solverIterations')
      : 8;
    const gravity = parseGravity(o.gravity, 720, 'gravity');
    const damping = assertFiniteRange(o.damping !== undefined ? o.damping : 0.994, 0.01, 1, 'damping');
    const edgeCompliance = assertFiniteRange(
      o.edgeCompliance !== undefined ? o.edgeCompliance : 0.0002,
      0,
      10,
      'edgeCompliance',
    );
    const areaCompliance = assertFiniteRange(
      o.areaCompliance !== undefined ? o.areaCompliance : 0.00001,
      0,
      10,
      'areaCompliance',
    );
    const pressureRatio = assertFiniteRange(
      o.pressureRatio !== undefined ? o.pressureRatio : 1.0,
      0.1,
      3.0,
      'pressureRatio',
    );
    const floorY = o.floorY === undefined
      ? 240
      : (o.floorY === null ? null : assertFiniteRange(o.floorY, -1e6, 1e6, 'floorY'));
    const restitution = assertFiniteRange(o.restitution !== undefined ? o.restitution : 0.35, 0, 1, 'restitution');
    const friction = assertFiniteRange(o.friction !== undefined ? o.friction : 0.25, 0, 1, 'friction');
    const seed = o.seed !== undefined
      ? assertSeedUint32(o.seed, 'seed')
      : 1337;

    let initVerts;
    if (o.vertices !== undefined && o.vertices !== null) {
      initVerts = normalizeVertexList(o.vertices, 'SoftBody2D.vertices', 6, 64);
      const ringErr = hasPinchedOrOverlappingRing(initVerts);
      if (ringErr) {
        throw new RangeError(`SoftBody2D ring is invalid (${ringErr})`);
      }
    } else {
      const count = o.vertexCount !== undefined
        ? assertIntRange(o.vertexCount, 6, 64, 'vertexCount')
        : 16;
      const cx = assertFiniteRange(o.cx !== undefined ? o.cx : 0, -1e6, 1e6, 'cx');
      const cy = assertFiniteRange(o.cy !== undefined ? o.cy : 0, -1e6, 1e6, 'cy');
      const radius = assertFiniteRange(o.radius !== undefined ? o.radius : 60, 2, 1e5, 'radius');
      initVerts = [];
      for (let i = 0; i < count; i++) {
        const a = (TWO_PI * i) / count;
        initVerts.push({ x: cx + Math.cos(a) * radius, y: cy + Math.sin(a) * radius });
      }
    }

    const vertexCount = initVerts.length;
    if (durationInFrames * vertexCount * 2 > MAX_BAKED_FLOATS) {
      throw new RangeError(
        `SoftBody2D baked buffer (${durationInFrames}x${vertexCount}x2 floats) exceeds cap (${MAX_BAKED_FLOATS})`,
      );
    }

    // Origin-shifted signed area avoids catastrophic cancellation far from (0, 0).
    const ox0 = initVerts[0].x;
    const oy0 = initVerts[0].y;
    let rawSigned = 0;
    for (let i = 1; i < vertexCount - 1; i++) {
      const ax = initVerts[i].x - ox0;
      const ay = initVerts[i].y - oy0;
      const bx = initVerts[i + 1].x - ox0;
      const by = initVerts[i + 1].y - oy0;
      rawSigned += ax * by - bx * ay;
    }
    rawSigned *= 0.5;
    if (Math.abs(rawSigned) <= 1e-4) {
      throw new RangeError('SoftBody2D ring must enclose a positive non-degenerate area');
    }
    const windingSign = rawSigned >= 0 ? 1 : -1;
    const restArea = Math.abs(rawSigned);
    const targetArea = restArea * pressureRatio;

    let initVx = 0;
    let initVy = 0;
    if (o.initialVelocity !== undefined && o.initialVelocity !== null) {
      assertSafeObject(o.initialVelocity, VEC2_KEYS, 'SoftBody2D.initialVelocity');
      initVx = assertFiniteRange(o.initialVelocity.x !== undefined ? o.initialVelocity.x : 0, -5000, 5000, 'initialVelocity.x');
      initVy = assertFiniteRange(o.initialVelocity.y !== undefined ? o.initialVelocity.y : 0, -5000, 5000, 'initialVelocity.y');
    }
    const colliders = normalizeColliders(o.colliders, 'SoftBody2D.colliders');

    this.vertexCount = vertexCount;
    this.fps = fps;
    this.durationInFrames = durationInFrames;
    this.substeps = substeps;
    this.solverIterations = solverIterations;
    this.gravity = gravity;
    this.damping = damping;
    this.edgeCompliance = edgeCompliance;
    this.areaCompliance = areaCompliance;
    this.pressureRatio = pressureRatio;
    this.restitution = restitution;
    this.friction = friction;
    this.restArea = normZero(restArea);
    this.targetArea = normZero(targetArea);
    this.floorY = floorY;
    this.seed = seed;
    this.colliders = colliders;

    // Float64 working buffers prevent precision loss far from origin (e.g., (1e5, 1e5)).
    const px = new Float64Array(vertexCount);
    const py = new Float64Array(vertexCount);
    const prevX = new Float64Array(vertexCount);
    const prevY = new Float64Array(vertexCount);
    const vx = new Float64Array(vertexCount);
    const vy = new Float64Array(vertexCount);
    const gradX = new Float64Array(vertexCount);
    const gradY = new Float64Array(vertexCount);
    const restEdgeLen = new Float64Array(vertexCount);
    const edgeLambda = new Float64Array(vertexCount);
    const restLocalX = new Float64Array(vertexCount);
    const restLocalY = new Float64Array(vertexCount);
    const restAngles = new Float64Array(vertexCount);

    let initCx = 0;
    let initCy = 0;
    for (let i = 0; i < vertexCount; i++) {
      px[i] = initVerts[i].x;
      py[i] = initVerts[i].y;
      prevX[i] = px[i];
      prevY[i] = py[i];
      vx[i] = initVx;
      vy[i] = initVy;
      initCx += px[i];
      initCy += py[i];
    }
    initCx /= vertexCount;
    initCy /= vertexCount;
    for (let i = 0; i < vertexCount; i++) {
      const j = (i + 1) % vertexCount;
      restEdgeLen[i] = Math.hypot(px[j] - px[i], py[j] - py[i]);
      restLocalX[i] = px[i] - initCx;
      restLocalY[i] = py[i] - initCy;
      restAngles[i] = Math.atan2(restLocalY[i], restLocalX[i]);
    }

    const computeArea = () => {
      const ox = px[0];
      const oy = py[0];
      let s = 0;
      for (let i = 1; i < vertexCount - 1; i++) {
        const ax = px[i] - ox;
        const ay = py[i] - oy;
        const bx = px[i + 1] - ox;
        const by = py[i + 1] - oy;
        s += ax * by - bx * ay;
      }
      return s * 0.5 * windingSign;
    };

    const frameStride = vertexCount * 2;
    const baked = new Float32Array(durationInFrames * frameStride);
    const areas = new Float32Array(durationInFrames);
    const writeFrame = (f) => {
      const off = f * frameStride;
      for (let i = 0; i < vertexCount; i++) {
        baked[off + i * 2] = px[i];
        baked[off + i * 2 + 1] = py[i];
      }
      areas[f] = computeArea();
    };

    // Frame 0 records the exact unprojected rest grid before stepping starts.
    writeFrame(0);
    const dtSub = 1 / (fps * substeps);
    const invDtSub = 1 / dtSub;
    const dampSub = Math.pow(damping, 1 / substeps);
    // Strictly below targetArea even at pressureRatio === 0.1 so anti-inversion never fights pressure.
    const minSafeArea = Math.min(restArea * 0.05, targetArea * 0.5);
    const recoverArea = Math.min(targetArea, Math.max(minSafeArea * 1.25, restArea * 0.25));
    const recoverScale = Math.sqrt(recoverArea / restArea);

    for (let f = 1; f < durationInFrames; f++) {
      for (let s = 0; s < substeps; s++) {
        for (let i = 0; i < vertexCount; i++) {
          prevX[i] = px[i];
          prevY[i] = py[i];
          vx[i] = (vx[i] + gravity.x * dtSub) * dampSub;
          vy[i] = (vy[i] + gravity.y * dtSub) * dampSub;
          px[i] += vx[i] * dtSub;
          py[i] += vy[i] * dtSub;
        }

        edgeLambda.fill(0);
        let areaLambda = 0;
        const edgeAlpha = edgeCompliance / (dtSub * dtSub);
        const areaAlpha = areaCompliance / (dtSub * dtSub);

        for (let iter = 0; iter < solverIterations; iter++) {
          // 1. Closed ring perimeter edge constraints
          for (let i = 0; i < vertexCount; i++) {
            const j = (i + 1) % vertexCount;
            const dx = px[j] - px[i];
            const dy = py[j] - py[i];
            const dist = Math.hypot(dx, dy);
            if (dist < 1e-8) continue;
            const C = dist - restEdgeLen[i];
            const dLambda = (-C - edgeAlpha * edgeLambda[i]) / (2 + edgeAlpha);
            edgeLambda[i] += dLambda;
            const nx = dx / dist;
            const ny = dy / dist;
            px[i] -= dLambda * nx;
            py[i] -= dLambda * ny;
            px[j] += dLambda * nx;
            py[j] += dLambda * ny;
          }

          // 2. Exact analytical signed-area gas-pressure constraint
          const area = computeArea();
          const C = area - targetArea;
          let sumGrad2 = 0;
          for (let i = 0; i < vertexCount; i++) {
            const iPrev = (i + vertexCount - 1) % vertexCount;
            const iNext = (i + 1) % vertexCount;
            const gx = 0.5 * windingSign * (py[iNext] - py[iPrev]);
            const gy = 0.5 * windingSign * (px[iPrev] - px[iNext]);
            gradX[i] = gx;
            gradY[i] = gy;
            sumGrad2 += gx * gx + gy * gy;
          }
          if (sumGrad2 > 1e-8) {
            const dLambda = (-C - areaAlpha * areaLambda) / (sumGrad2 + areaAlpha);
            areaLambda += dLambda;
            for (let i = 0; i < vertexCount; i++) {
              px[i] += dLambda * gradX[i];
              py[i] += dLambda * gradY[i];
            }
          }

          // 3. Anti-inversion safeguard: radial scale strictly for area > 0;
          //    deterministic positive-winding centroid-anchored recovery when area <= 0.
          const curArea = computeArea();
          if (curArea <= 0 || curArea < minSafeArea) {
            let mx = 0;
            let my = 0;
            for (let i = 0; i < vertexCount; i++) {
              mx += px[i];
              my += py[i];
            }
            mx /= vertexCount;
            my /= vertexCount;
            if (curArea > 0) {
              const boost = Math.min(1.05, Math.sqrt(minSafeArea / curArea));
              for (let i = 0; i < vertexCount; i++) {
                px[i] = mx + (px[i] - mx) * boost;
                py[i] = my + (py[i] - my) * boost;
              }
            } else {
              let cosSum = 0;
              let sinSum = 0;
              for (let i = 0; i < vertexCount; i++) {
                const dx = px[i] - mx;
                const dy = py[i] - my;
                if (dx * dx + dy * dy > 1e-12) {
                  const a = Math.atan2(dy, dx) - restAngles[i];
                  cosSum += Math.cos(a);
                  sinSum += Math.sin(a);
                }
              }
              const rot = (cosSum * cosSum + sinSum * sinSum > 1e-12)
                ? Math.atan2(sinSum, cosSum)
                : 0;
              const cosR = Math.cos(rot);
              const sinR = Math.sin(rot);
              for (let i = 0; i < vertexCount; i++) {
                const lx = (restLocalX[i] * cosR - restLocalY[i] * sinR) * recoverScale;
                const ly = (restLocalX[i] * sinR + restLocalY[i] * cosR) * recoverScale;
                px[i] = mx + lx;
                py[i] = my + ly;
              }
            }
          }

          // 4. Floor clamp then collider projections so colliders win on overlap
          for (let i = 0; i < vertexCount; i++) {
            if (floorY !== null && py[i] > floorY) {
              py[i] = floorY;
            }
            for (let k = 0; k < colliders.length; k++) {
              const res = projectPointOutOfCollider(px[i], py[i], colliders[k]);
              if (res.hit) {
                px[i] = res.x;
                py[i] = res.y;
              }
            }
          }
        }

        for (let i = 0; i < vertexCount; i++) {
          let nvx = (px[i] - prevX[i]) * invDtSub;
          let nvy = (py[i] - prevY[i]) * invDtSub;
          if (floorY !== null && py[i] >= floorY) {
            py[i] = floorY;
            if (nvy > 0) nvy = -nvy * restitution;
            nvx *= 1 - friction;
          }
          for (let pass = 0; pass < 2; pass++) {
            for (let k = 0; k < colliders.length; k++) {
              const res = projectPointOutOfCollider(px[i], py[i], colliders[k]);
              if (res.hit) {
                px[i] = res.x;
                py[i] = res.y;
                if (pass === 0) {
                  const vn = nvx * res.nx + nvy * res.ny;
                  if (vn < 0) {
                    const tx = -res.ny;
                    const ty = res.nx;
                    const vt = (nvx * tx + nvy * ty) * (1 - friction);
                    const rvn = -vn * restitution;
                    nvx = res.nx * rvn + tx * vt;
                    nvy = res.ny * rvn + ty * vt;
                  }
                }
              }
            }
          }
          vx[i] = Number.isFinite(nvx) ? nvx : 0;
          vy[i] = Number.isFinite(nvy) ? nvy : 0;
        }
      }
      writeFrame(f);
    }

    this._baked = baked;
    this._areas = areas;
    this._frameStride = frameStride;
  }

  getArea(frame) {
    const f = assertIntRange(frame, 0, this.durationInFrames - 1, 'SoftBody2D.frame');
    return normZero(this._areas[f]);
  }

  evaluateAtFrame(frame) {
    const f = assertIntRange(frame, 0, this.durationInFrames - 1, 'SoftBody2D.frame');
    const off = f * this._frameStride;
    const positions = this._baked.slice(off, off + this._frameStride);
    return Object.freeze({
      frame: f,
      vertexCount: this.vertexCount,
      positions,
      area: normZero(this._areas[f]),
      restArea: this.restArea,
      hash: hashFloat32Slice(positions, f, [this.vertexCount]),
    });
  }

  getStateHash(frame) {
    const f = assertIntRange(frame, 0, this.durationInFrames - 1, 'SoftBody2D.frame');
    const off = f * this._frameStride;
    return hashFloat32Slice(this._baked.subarray(off, off + this._frameStride), f, [this.vertexCount]);
  }
}

export function createSoftBody2D(opts = {}) {
  return new SoftBody2D(opts);
}

// ============================================================================
// 3. VoronoiFracture2D — Exact Convex Sutherland-Hodgman Fracture + Ear-Clip
// ============================================================================

function generateDeterministicSites(polyCcw, siteCount, seed) {
  const { minX, maxX, minY, maxY, diag } = computePolygonExtent(polyCcw);
  const minDistSq = Math.pow((diag / Math.sqrt(siteCount)) * 0.25, 2);
  const fallbackDupDist = Math.max(1e-12, diag * 1e-5);
  const rng = createPrng(deriveSeed(seed, 'voronoi_sites'));
  const sites = [];

  for (let attempt = 0; attempt < siteCount * 200 && sites.length < siteCount; attempt++) {
    const x = rng.float(minX, maxX);
    const y = rng.float(minY, maxY);
    if (!pointInPolygonRay(x, y, polyCcw)) continue;
    let tooClose = false;
    for (let k = 0; k < sites.length; k++) {
      const dx = x - sites[k].x;
      const dy = y - sites[k].y;
      if (dx * dx + dy * dy < minDistSq) {
        tooClose = true;
        break;
      }
    }
    if (!tooClose) sites.push({ x, y });
  }

  // Fallback: place remaining distinct points deterministically inside triangle fan
  const tris = triangulatePolygonEarClip(polyCcw);
  let fallbackIdx = 0;
  while (sites.length < siteCount) {
    const tri = tris[fallbackIdx % tris.length];
    const a = polyCcw[tri[0]];
    const b = polyCcw[tri[1]];
    const c = polyCcw[tri[2]];
    let r1 = rng.next();
    let r2 = rng.next();
    if (r1 + r2 > 1) {
      r1 = 1 - r1;
      r2 = 1 - r2;
    }
    const r0 = 1 - r1 - r2;
    const x = a.x * r0 + b.x * r1 + c.x * r2;
    const y = a.y * r0 + b.y * r1 + c.y * r2;
    let dup = false;
    for (let k = 0; k < sites.length; k++) {
      if (Math.hypot(x - sites[k].x, y - sites[k].y) < fallbackDupDist) {
        dup = true;
        break;
      }
    }
    fallbackIdx += 1;
    if (!dup) sites.push({ x, y });
    if (fallbackIdx > siteCount * 500) {
      throw new RangeError('Unable to generate distinct Voronoi sites inside polygon');
    }
  }
  return sites;
}

export class VoronoiFracture2D {
  constructor(opts = {}) {
    assertSafeObject(opts, VORONOI_OPT_KEYS, 'VoronoiFracture2D.opts');
    if (!Object.hasOwn(opts, 'polygon')) {
      throw new TypeError('VoronoiFracture2D requires a convex "polygon" vertex array');
    }
    const rawPoly = normalizeVertexList(opts.polygon, 'VoronoiFracture2D.polygon', 3, 256);
    if (hasSelfIntersection(rawPoly) || !isPolygonConvex(rawPoly)) {
      throw new RangeError('VoronoiFracture2D polygon must be strictly convex and non-self-intersecting');
    }
    const signedArea = computePolygonSignedArea(rawPoly);
    if (Math.abs(signedArea) <= 1e-6) {
      throw new RangeError('VoronoiFracture2D polygon area must be > 1e-6');
    }
    const basePoly = signedArea > 0 ? rawPoly : rawPoly.slice().reverse();
    const baseArea = Math.abs(signedArea);
    const { diag: baseDiag } = computePolygonExtent(basePoly);
    // Shift clipping & site generation into local origin coordinates so huge world
    // offsets (e.g., ±9.9e5) cannot cause floating-point loss on tiny polygons.
    const originX = basePoly[0].x;
    const originY = basePoly[0].y;
    const localBasePoly = basePoly.map((v) => ({
      x: normZero(v.x - originX),
      y: normZero(v.y - originY),
    }));
    const localBaseCentroid = computePolygonCentroid(localBasePoly);
    const baseCentroid = Object.freeze({
      x: normZero(originX + localBaseCentroid.x),
      y: normZero(originY + localBaseCentroid.y),
    });
    const minCellArea = baseArea * 1e-12;
    const clipEps = Math.min(1e-2, Math.max(1e-15, baseDiag * 1e-11));
    const dupSiteEps = Math.max(1e-15, baseDiag * 1e-8);
    const coincidentEps = Math.max(1e-15, baseDiag * 1e-11);

    const seed = opts.seed !== undefined
      ? assertSeedUint32(opts.seed, 'seed')
      : 1337;
    const fps = assertFiniteRange(opts.fps !== undefined ? opts.fps : 60, 1, 240, 'fps');
    const durationInFrames = opts.durationInFrames !== undefined
      ? assertIntRange(opts.durationInFrames, 1, 3600, 'durationInFrames')
      : 300;
    const fractureFrame = opts.fractureFrame !== undefined
      ? assertIntRange(opts.fractureFrame, 0, durationInFrames - 1, 'fractureFrame')
      : 0;
    const gravity = parseGravity(opts.gravity, 620, 'gravity');
    const floorY = opts.floorY === undefined
      ? null
      : (opts.floorY === null ? null : assertFiniteRange(opts.floorY, -1e6, 1e6, 'floorY'));
    const restitution = assertFiniteRange(opts.restitution !== undefined ? opts.restitution : 0.35, 0, 1, 'restitution');
    const friction = assertFiniteRange(opts.friction !== undefined ? opts.friction : 0.25, 0, 1, 'friction');
    const linearDrag = assertFiniteRange(opts.linearDrag !== undefined ? opts.linearDrag : 0.996, 0.5, 1, 'linearDrag');
    const angularDrag = assertFiniteRange(opts.angularDrag !== undefined ? opts.angularDrag : 0.99, 0.5, 1, 'angularDrag');
    const impulseSpeed = assertFiniteRange(opts.impulseSpeed !== undefined ? opts.impulseSpeed : 260, 0, 5000, 'impulseSpeed');
    const angularImpulse = assertFiniteRange(opts.angularImpulse !== undefined ? opts.angularImpulse : 6.0, 0, 60, 'angularImpulse');

    let sites;
    let localSites;
    if (opts.sites !== undefined && opts.sites !== null) {
      sites = normalizeVertexList(opts.sites, 'VoronoiFracture2D.sites', 2, 64);
      localSites = sites.map((s) => ({ x: s.x - originX, y: s.y - originY }));
      for (let i = 0; i < localSites.length; i++) {
        for (let j = i + 1; j < localSites.length; j++) {
          if (Math.hypot(localSites[i].x - localSites[j].x, localSites[i].y - localSites[j].y) < dupSiteEps) {
            throw new RangeError(`Duplicate Voronoi site detected at indices ${i} and ${j}`);
          }
        }
      }
    } else {
      const siteCount = opts.siteCount !== undefined
        ? assertIntRange(opts.siteCount, 2, 64, 'siteCount')
        : 12;
      localSites = generateDeterministicSites(localBasePoly, siteCount, seed);
      sites = localSites.map((s) => ({
        x: normZero(originX + s.x),
        y: normZero(originY + s.y),
      }));
    }

    // Exact Sutherland-Hodgman Voronoi half-plane clipping in origin-shifted local space
    const shards = [];
    let areaSum = 0;
    for (let i = 0; i < localSites.length; i++) {
      let cell = localBasePoly.slice();
      const siLocal = localSites[i];
      const siWorld = sites[i];
      for (let j = 0; j < localSites.length; j++) {
        if (i === j) continue;
        const sjLocal = localSites[j];
        const dx = sjLocal.x - siLocal.x;
        const dy = sjLocal.y - siLocal.y;
        const len = Math.hypot(dx, dy);
        if (len < coincidentEps) {
          throw new RangeError(`Coincident Voronoi sites ${i} and ${j}`);
        }
        const mx = 0.5 * (siLocal.x + sjLocal.x);
        const my = 0.5 * (siLocal.y + sjLocal.y);
        cell = clipPolygonHalfPlane(cell, mx, my, dx / len, dy / len, clipEps);
        if (cell.length < 3) break;
      }
      if (cell.length < 3) continue;
      const cellSigned = computePolygonSignedArea(cell);
      const cellArea = Math.abs(cellSigned);
      if (cellArea <= minCellArea) continue;
      const cellCcw = cellSigned > 0 ? cell : cell.slice().reverse();
      const isConvex = isPolygonConvex(cellCcw, 1e-9);
      if (!isConvex) {
        throw new RangeError(`VoronoiFracture2D shard ${shards.length} failed convexity verification`);
      }
      const localCentroid = computePolygonCentroid(cellCcw);
      const centroid = Object.freeze({
        x: normZero(originX + localCentroid.x),
        y: normZero(originY + localCentroid.y),
      });
      const localVertices = Object.freeze(
        cellCcw.map((v) => Object.freeze({ x: normZero(v.x - localCentroid.x), y: normZero(v.y - localCentroid.y) })),
      );
      const triangles = triangulatePolygonEarClip(localVertices);
      areaSum += cellArea;
      shards.push(
        Object.freeze({
          id: shards.length,
          site: Object.freeze({ x: normZero(siWorld.x), y: normZero(siWorld.y) }),
          restCentroid: centroid,
          area: normZero(cellArea),
          localVertices,
          triangles,
          convex: isConvex,
        }),
      );
    }

    if (shards.length === 0) {
      throw new RangeError('VoronoiFracture2D produced zero valid shards');
    }
    const relErr = Math.abs(areaSum - baseArea) / baseArea;
    if (relErr >= 1e-6) {
      throw new RangeError(`VoronoiFracture2D area conservation error (${relErr}) exceeded tolerance (1e-6)`);
    }

    this.basePolygon = Object.freeze(basePoly);
    this.baseArea = normZero(baseArea);
    this.baseCentroid = baseCentroid;
    this.shardAreaSum = normZero(areaSum);
    this.shards = Object.freeze(shards);
    this.shardCount = shards.length;
    this.fps = fps;
    this.durationInFrames = durationInFrames;
    this.fractureFrame = fractureFrame;
    this.seed = seed;
    this.floorY = floorY;
    const tagFloats = new Float64Array(basePoly.length * 2 + sites.length * 2);
    let ti = 0;
    for (let i = 0; i < basePoly.length; i++) {
      tagFloats[ti++] = basePoly[i].x;
      tagFloats[ti++] = basePoly[i].y;
    }
    for (let i = 0; i < sites.length; i++) {
      tagFloats[ti++] = sites[i].x;
      tagFloats[ti++] = sites[i].y;
    }
    this._geometryTag = hashFloat64Slice(tagFloats, fractureFrame, [seed, basePoly.length, sites.length]);

    // Pre-bake rigid-body shard motion: stride 6 = [cx, cy, angle, vx, vy, omega]
    const sCount = this.shardCount;
    const stride = 6;
    const frameStride = sCount * stride;
    if (durationInFrames * frameStride > MAX_BAKED_FLOATS) {
      throw new RangeError('VoronoiFracture2D baked buffer exceeds safety cap');
    }
    const baked = new Float32Array(durationInFrames * frameStride);
    const bounceEvents = [];

    const cx = new Float64Array(sCount);
    const cy = new Float64Array(sCount);
    const ang = new Float64Array(sCount);
    const vx = new Float64Array(sCount);
    const vy = new Float64Array(sCount);
    const omega = new Float64Array(sCount);

    for (let i = 0; i < sCount; i++) {
      cx[i] = shards[i].restCentroid.x;
      cy[i] = shards[i].restCentroid.y;
    }

    const dt = 1 / fps;
    const writeFrame = (f) => {
      const off = f * frameStride;
      for (let i = 0; i < sCount; i++) {
        const b = off + i * stride;
        baked[b] = cx[i];
        baked[b + 1] = cy[i];
        baked[b + 2] = ang[i];
        baked[b + 3] = vx[i];
        baked[b + 4] = vy[i];
        baked[b + 5] = omega[i];
      }
    };

    for (let f = 0; f < durationInFrames; f++) {
      if (f === fractureFrame) {
        for (let i = 0; i < sCount; i++) {
          const rng = createPrng(deriveSeed(seed, `shard:${i}`));
          const rx = shards[i].restCentroid.x - baseCentroid.x;
          const ry = shards[i].restCentroid.y - baseCentroid.y;
          const rLen = Math.hypot(rx, ry);
          const dirX = rLen > 1e-6 ? rx / rLen : Math.cos(rng.float(0, TWO_PI));
          const dirY = rLen > 1e-6 ? ry / rLen : Math.sin(rng.float(0, TWO_PI));
          const speedScale = rng.float(0.6, 1.35);
          vx[i] = dirX * impulseSpeed * speedScale + rng.float(-impulseSpeed * 0.2, impulseSpeed * 0.2);
          vy[i] = dirY * impulseSpeed * speedScale - impulseSpeed * rng.float(0.15, 0.45);
          omega[i] = rng.float(-angularImpulse, angularImpulse);
        }
      } else if (f > fractureFrame) {
        for (let i = 0; i < sCount; i++) {
          vx[i] = (vx[i] + gravity.x * dt) * linearDrag;
          vy[i] = (vy[i] + gravity.y * dt) * linearDrag;
          omega[i] *= angularDrag;
          cx[i] += vx[i] * dt;
          cy[i] += vy[i] * dt;
          ang[i] += omega[i] * dt;

          if (floorY !== null) {
            const cosA = Math.cos(ang[i]);
            const sinA = Math.sin(ang[i]);
            const localVerts = shards[i].localVertices;
            let maxY = -Infinity;
            for (let v = 0; v < localVerts.length; v++) {
              const lv = localVerts[v];
              const wy = cy[i] + lv.x * sinA + lv.y * cosA;
              if (wy > maxY) maxY = wy;
            }
            if (maxY > floorY) {
              const impactSpeed = Math.abs(vy[i]);
              cy[i] -= maxY - floorY;
              if (vy[i] > 0) {
                if (impactSpeed > 0) {
                  bounceEvents.push(
                    Object.freeze({
                      frame: f,
                      time: normZero(f / fps),
                      shardId: i,
                      x: normZero(cx[i]),
                      y: normZero(floorY),
                      speed: normZero(impactSpeed),
                    }),
                  );
                }
                vy[i] = -vy[i] * restitution;
                if (Math.abs(vy[i]) < 8) vy[i] = 0;
              }
              vx[i] *= 1 - friction;
              omega[i] *= 1 - friction * 0.7;
            }
          }
        }
      }
      writeFrame(f);
    }

    this._baked = baked;
    this._stride = stride;
    this._frameStride = frameStride;
    this.bounceEvents = Object.freeze(bounceEvents);
  }

  evaluateAtFrame(frame) {
    const f = assertIntRange(frame, 0, this.durationInFrames - 1, 'VoronoiFracture2D.frame');
    const off = f * this._frameStride;
    const states = [];
    for (let i = 0; i < this.shardCount; i++) {
      const b = off + i * this._stride;
      const cx = normZero(this._baked[b]);
      const cy = normZero(this._baked[b + 1]);
      const angle = normZero(this._baked[b + 2]);
      const vx = normZero(this._baked[b + 3]);
      const vy = normZero(this._baked[b + 4]);
      const omega = normZero(this._baked[b + 5]);
      const cosA = Math.cos(angle);
      const sinA = Math.sin(angle);
      const lv = this.shards[i].localVertices;
      const worldVertices = new Array(lv.length);
      for (let v = 0; v < lv.length; v++) {
        worldVertices[v] = Object.freeze({
          x: normZero(cx + lv[v].x * cosA - lv[v].y * sinA),
          y: normZero(cy + lv[v].x * sinA + lv[v].y * cosA),
        });
      }
      states.push(
        Object.freeze({
          id: i,
          cx,
          cy,
          angle,
          vx,
          vy,
          omega,
          area: this.shards[i].area,
          worldVertices: Object.freeze(worldVertices),
          triangles: this.shards[i].triangles,
        }),
      );
    }
    return Object.freeze({
      frame: f,
      fractured: f >= this.fractureFrame,
      shardCount: this.shardCount,
      shards: Object.freeze(states),
      hash: hashFloat32Slice(this._baked.subarray(off, off + this._frameStride), f, [this.shardCount]),
    });
  }

  getStateHash(frame) {
    const f = assertIntRange(frame, 0, this.durationInFrames - 1, 'VoronoiFracture2D.frame');
    const off = f * this._frameStride;
    return hashFloat32Slice(this._baked.subarray(off, off + this._frameStride), f, [this.shardCount]);
  }

  buildFractureAudioCues(timelineOrGraph = null, opts = {}) {
    if (opts !== undefined && opts !== null) {
      assertSafeObject(opts, FRACTURE_CUE_OPT_KEYS, 'buildFractureAudioCues.opts');
    }
    const o = opts ?? {};
    const rawFracPreset = o.fracturePreset === undefined ? 'impact' : o.fracturePreset;
    if (typeof rawFracPreset !== 'string') {
      throw new RangeError(`fracturePreset must be a Foley preset string, got ${rawFracPreset}`);
    }
    const fracturePreset = resolveFoleyPreset(rawFracPreset);
    if (!fracturePreset) {
      throw new RangeError(`Unknown fracturePreset "${rawFracPreset}"`);
    }
    let secondaryPreset = null;
    if (o.secondaryPreset !== null) {
      const rawSec = o.secondaryPreset === undefined ? 'spark' : o.secondaryPreset;
      if (typeof rawSec !== 'string') {
        throw new RangeError(`secondaryPreset must be a Foley preset string or null, got ${rawSec}`);
      }
      secondaryPreset = resolveFoleyPreset(rawSec);
      if (!secondaryPreset) {
        throw new RangeError(`Unknown secondaryPreset "${rawSec}"`);
      }
    }
    const rawBouncePreset = o.bouncePreset === undefined ? 'pop' : o.bouncePreset;
    if (typeof rawBouncePreset !== 'string') {
      throw new RangeError(`bouncePreset must be a Foley preset string, got ${rawBouncePreset}`);
    }
    const bouncePreset = resolveFoleyPreset(rawBouncePreset);
    if (!bouncePreset) {
      throw new RangeError(`Unknown bouncePreset "${rawBouncePreset}"`);
    }

    const camera = o.camera ?? null;
    const width = o.width !== undefined ? assertFiniteRange(o.width, 1, 16384, 'width') : 1920;
    const height = o.height !== undefined ? assertFiniteRange(o.height, 1, 16384, 'height') : 1080;
    const maxPan = o.maxPan !== undefined ? assertFiniteRange(o.maxPan, 1e-6, 1, 'maxPan') : 0.85;
    const minBounceSpeed = assertFiniteRange(
      o.minBounceSpeed !== undefined ? o.minBounceSpeed : 45,
      0,
      5000,
      'minBounceSpeed',
    );
    const maxBounceCues = o.maxBounceCues !== undefined
      ? assertIntRange(o.maxBounceCues, 0, 128, 'maxBounceCues')
      : 12;
    const bounceCooldownFrames = o.bounceCooldownFrames !== undefined
      ? assertIntRange(o.bounceCooldownFrames, 0, 600, 'bounceCooldownFrames')
      : 4;
    const baseVolume = assertFiniteRange(o.volume !== undefined ? o.volume : 0.72, 0, 1, 'volume');

    const panOpts = { width, height, maxPan };
    const fracTime = normZero(this.fractureFrame / this.fps);
    const fracPan = computeSpatialPan(this.baseCentroid, camera, { ...panOpts, t: fracTime });

    const candidates = [
      {
        cueKey: `voronoi:${this.seed}:${this._geometryTag}:${this.fractureFrame}:fracture`,
        preset: fracturePreset,
        frame: this.fractureFrame,
        time: fracTime,
        volume: baseVolume,
        pitch: 1.0,
        pan: normZero(fracPan),
        x: this.baseCentroid.x,
        y: this.baseCentroid.y,
        kind: 'fracture',
      },
    ];

    if (secondaryPreset) {
      candidates.push({
        cueKey: `voronoi:${this.seed}:${this._geometryTag}:${this.fractureFrame}:secondary`,
        preset: secondaryPreset,
        frame: this.fractureFrame,
        time: fracTime,
        volume: normZero(baseVolume * 0.55),
        pitch: 1.08,
        pan: normZero(fracPan),
        x: this.baseCentroid.x,
        y: this.baseCentroid.y,
        kind: 'fracture-secondary',
      });
    }

    let lastBounceFrame = -Infinity;
    let bounceCount = 0;
    for (let i = 0; i < this.bounceEvents.length && bounceCount < maxBounceCues; i++) {
      const ev = this.bounceEvents[i];
      if (ev.speed < minBounceSpeed) continue;
      if (ev.frame - lastBounceFrame < bounceCooldownFrames) continue;
      lastBounceFrame = ev.frame;
      bounceCount += 1;
      const pan = computeSpatialPan({ x: ev.x, y: ev.y }, camera, { ...panOpts, t: ev.time });
      const speedNorm = clamp((ev.speed - minBounceSpeed) / 360, 0, 1);
      candidates.push({
        cueKey: `voronoi:${this.seed}:${this._geometryTag}:${this.fractureFrame}:bounce:${ev.shardId}:${ev.frame}`,
        preset: bouncePreset,
        frame: ev.frame,
        time: ev.time,
        volume: normZero(baseVolume * (0.2 + 0.45 * speedNorm)),
        pitch: normZero(0.88 + 0.35 * (1 - speedNorm)),
        pan: normZero(pan),
        x: ev.x,
        y: ev.y,
        kind: 'bounce',
        shardId: ev.shardId,
      });
    }

    const hasSink = timelineOrGraph !== null && timelineOrGraph !== undefined;
    const sinkMode = !hasSink
      ? 'none'
      : (typeof timelineOrGraph === 'object' && typeof timelineOrGraph.sfx === 'function'
        ? 'sfx'
        : (typeof timelineOrGraph === 'object' && typeof timelineOrGraph.addSfx === 'function'
          ? 'addSfx'
          : (typeof timelineOrGraph === 'object' && typeof timelineOrGraph.addCue === 'function'
            ? 'addCue'
            : (typeof timelineOrGraph === 'object' && Array.isArray(timelineOrGraph.sfxEvents)
              ? 'sfxEvents'
              : null))));
    if (sinkMode === null) {
      throw new TypeError(
        'buildFractureAudioCues requires null/undefined or a Timeline/audio sink implementing sfx(), addSfx(), addCue(), or sfxEvents[]',
      );
    }

    let boundMap = null;
    if (hasSink) {
      boundMap = BOUND_FRACTURE_CUES.get(timelineOrGraph);
      if (!boundMap) {
        boundMap = new Map();
        BOUND_FRACTURE_CUES.set(timelineOrGraph, boundMap);
      }
    }

    const removeById = (arr, id) => {
      if (!Array.isArray(arr)) return;
      for (let j = arr.length - 1; j >= 0; j--) {
        if (arr[j] && (arr[j].id === id || arr[j].cueKey === id)) arr.splice(j, 1);
      }
    };

    const emitted = [];
    let skipped = 0;
    for (let i = 0; i < candidates.length; i++) {
      const cue = candidates[i];
      const sig = `${cue.preset}|${cue.volume}|${cue.pitch}|${cue.pan}|${cue.time}`;
      if (boundMap && boundMap.get(cue.cueKey) === sig) {
        skipped += 1;
        continue;
      }
      if (boundMap && boundMap.has(cue.cueKey)) {
        if (sinkMode === 'sfx' || sinkMode === 'sfxEvents') {
          removeById(timelineOrGraph.sfxEvents, cue.cueKey);
        } else if (sinkMode === 'addSfx') {
          if (typeof timelineOrGraph.removeSfx === 'function') {
            timelineOrGraph.removeSfx(cue.cueKey);
          } else {
            removeById(timelineOrGraph.sfxEvents, cue.cueKey);
            removeById(timelineOrGraph.events, cue.cueKey);
          }
        } else if (sinkMode === 'addCue') {
          if (typeof timelineOrGraph.removeCue === 'function') {
            timelineOrGraph.removeCue(cue.cueKey);
          } else {
            removeById(timelineOrGraph.cues, cue.cueKey);
            removeById(timelineOrGraph.events, cue.cueKey);
          }
        }
      }
      if (boundMap) boundMap.set(cue.cueKey, sig);
      const frozenCue = Object.freeze(cue);
      emitted.push(frozenCue);

      if (sinkMode === 'sfx') {
        timelineOrGraph.sfx(frozenCue.preset, frozenCue.time, {
          id: frozenCue.cueKey,
          volume: frozenCue.volume,
          pitch: frozenCue.pitch,
          pan: frozenCue.pan,
          autoPan: false,
        });
      } else if (sinkMode === 'addSfx') {
        timelineOrGraph.addSfx({
          id: frozenCue.cueKey,
          preset: frozenCue.preset,
          time: frozenCue.time,
          volume: frozenCue.volume,
          pitch: frozenCue.pitch,
          pan: frozenCue.pan,
          autoPan: false,
        }, frozenCue.time);
      } else if (sinkMode === 'addCue') {
        timelineOrGraph.addCue(frozenCue);
      } else if (sinkMode === 'sfxEvents') {
        timelineOrGraph.sfxEvents.push({
          id: frozenCue.cueKey,
          preset: frozenCue.preset,
          time: frozenCue.time,
          volume: frozenCue.volume,
          pitch: frozenCue.pitch,
          pan: frozenCue.pan,
        });
      }
    }

    return Object.freeze({
      added: emitted.length,
      skipped,
      cues: Object.freeze(emitted),
    });
  }
}

export function createVoronoiFracture2D(opts = {}) {
  return new VoronoiFracture2D(opts);
}

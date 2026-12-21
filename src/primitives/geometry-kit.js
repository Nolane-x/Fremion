/**
 * GeometryKit: Euclidean Solvers, Geometric Primitives & Snapped Planar-Arrangement 2D Polygon Booleans (ADR-034 / W8-M4)
 * - Pure Euclidean solvers: `computeCircumcircle`, `computeIncircle`, `computePerpendicularFoot`,
 *   `computeLineIntersection`, `polygonSignedArea`, `pointInPolygon`
 * - Primitives: `Angle`, `RightAngle`, `ArcBetweenPoints`, `Sector`, `Annulus`,
 *   `RegularPolygon`, `StarPolygon`, `DashedLine`, `BraceBetweenPoints`
 * - Planar-arrangement + winding/scanline-probe 2D polygon booleans:
 *   `booleanUnion`, `booleanIntersection`, `booleanDifference`, `booleanExclusion`, `Cutout`
 */

import { Node, transformPoint, invertMatrix, deepClone } from '../core/node.js';
import { PALETTE, TYPOGRAPHY } from '../core/palette.js';
import { clamp, lerp } from '../core/easing.js';
import { VectorPath } from './vector-path.js';
import { flattenPathToPolylines } from './contour-morph.js';
import { resolveFontFamily } from './text-node.js';

const EPS = 1e-12;

function normZero(v) {
  return Object.is(v, -0) || v === 0 ? 0 : v;
}

function parsePoint(p, label = 'point') {
  let x;
  let y;
  if (Array.isArray(p)) {
    if (p.length < 2) {
      throw new TypeError(`${label} array must have at least 2 elements`);
    }
    x = p[0];
    y = p[1];
  } else if (p && typeof p === 'object') {
    x = p.x;
    y = p.y;
  } else {
    throw new TypeError(`${label} must be [x, y] or { x, y }, got ${p === null ? 'null' : typeof p}`);
  }
  if (typeof x !== 'number' || !Number.isFinite(x) || typeof y !== 'number' || !Number.isFinite(y)) {
    throw new RangeError(`${label} coordinates must be finite numbers, got (${x}, ${y})`);
  }
  return { x: normZero(x), y: normZero(y) };
}

function lineSeg(a, b) {
  return [
    { x: a.x, y: a.y },
    { x: lerp(a.x, b.x, 1 / 3), y: lerp(a.y, b.y, 1 / 3) },
    { x: lerp(a.x, b.x, 2 / 3), y: lerp(a.y, b.y, 2 / 3) },
    { x: b.x, y: b.y },
  ];
}

function ringToLinearSegments(ring, closed = true) {
  const segs = [];
  const n = ring.length;
  if (n < 2) return segs;
  const count = closed ? n : n - 1;
  for (let i = 0; i < count; i++) {
    segs.push(lineSeg(ring[i], ring[(i + 1) % n]));
  }
  return segs;
}

// ============================================================================
// 1. Pure Euclidean Solvers
// ============================================================================

/**
 * Compute exact circumcircle { cx, cy, r } through 3 non-collinear points.
 */
export function computeCircumcircle(a, b, c) {
  const p1 = parsePoint(a, 'computeCircumcircle(a)');
  const p2 = parsePoint(b, 'computeCircumcircle(b)');
  const p3 = parsePoint(c, 'computeCircumcircle(c)');

  const d12 = Math.hypot(p2.x - p1.x, p2.y - p1.y);
  const d23 = Math.hypot(p3.x - p2.x, p3.y - p2.y);
  const d31 = Math.hypot(p1.x - p3.x, p1.y - p3.y);
  const scaleSq = Math.max(1, d12 * d12, d23 * d23, d31 * d31);

  const d = 2 * (p1.x * (p2.y - p3.y) + p2.x * (p3.y - p1.y) + p3.x * (p1.y - p2.y));
  if (Math.abs(d) <= 1e-9 * scaleSq) {
    throw new RangeError('computeCircumcircle: points are collinear or degenerate');
  }

  const a2 = p1.x * p1.x + p1.y * p1.y;
  const b2 = p2.x * p2.x + p2.y * p2.y;
  const c2 = p3.x * p3.x + p3.y * p3.y;

  const cx = (a2 * (p2.y - p3.y) + b2 * (p3.y - p1.y) + c2 * (p1.y - p2.y)) / d;
  const cy = (a2 * (p3.x - p2.x) + b2 * (p1.x - p3.x) + c2 * (p2.x - p1.x)) / d;
  const r = Math.hypot(cx - p1.x, cy - p1.y);

  return { cx: normZero(cx), cy: normZero(cy), r: normZero(r) };
}

/**
 * Compute exact incircle { cx, cy, r } of triangle (a, b, c).
 */
export function computeIncircle(a, b, c) {
  const p1 = parsePoint(a, 'computeIncircle(a)');
  const p2 = parsePoint(b, 'computeIncircle(b)');
  const p3 = parsePoint(c, 'computeIncircle(c)');

  const la = Math.hypot(p3.x - p2.x, p3.y - p2.y);
  const lb = Math.hypot(p1.x - p3.x, p1.y - p3.y);
  const lc = Math.hypot(p2.x - p1.x, p2.y - p1.y);
  const perim = la + lb + lc;
  const scaleSq = Math.max(1, la * la, lb * lb, lc * lc);
  const twiceArea = Math.abs((p2.x - p1.x) * (p3.y - p1.y) - (p2.y - p1.y) * (p3.x - p1.x));

  if (perim <= 1e-9 || twiceArea <= 1e-9 * scaleSq) {
    throw new RangeError('computeIncircle: points are collinear or degenerate');
  }

  const cx = (la * p1.x + lb * p2.x + lc * p3.x) / perim;
  const cy = (la * p1.y + lb * p2.y + lc * p3.y) / perim;
  const r = twiceArea / perim;

  return { cx: normZero(cx), cy: normZero(cy), r: normZero(r) };
}

/**
 * Compute perpendicular foot of point `p` onto infinite line through `(a, b)`.
 * Returns { x, y, t, distance }.
 */
export function computePerpendicularFoot(p, a, b) {
  const pt = parsePoint(p, 'computePerpendicularFoot(p)');
  const pA = parsePoint(a, 'computePerpendicularFoot(a)');
  const pB = parsePoint(b, 'computePerpendicularFoot(b)');

  const dx = pB.x - pA.x;
  const dy = pB.y - pA.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= EPS) {
    throw new RangeError('computePerpendicularFoot: line endpoints (a, b) must be distinct');
  }

  const t = ((pt.x - pA.x) * dx + (pt.y - pA.y) * dy) / lenSq;
  const fx = pA.x + t * dx;
  const fy = pA.y + t * dy;
  const distance = Math.hypot(pt.x - fx, pt.y - fy);

  return {
    x: normZero(fx),
    y: normZero(fy),
    t: normZero(t),
    distance: normZero(distance),
  };
}

/**
 * Compute intersection of lines (a1, a2) and (b1, b2).
 * Returns { x, y, t, u } or null if parallel / outside segment bounds when `segmentOnly: true`.
 */
export function computeLineIntersection(a1, a2, b1, b2, opts = {}) {
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const p1 = parsePoint(a1, 'computeLineIntersection(a1)');
  const p2 = parsePoint(a2, 'computeLineIntersection(a2)');
  const q1 = parsePoint(b1, 'computeLineIntersection(b1)');
  const q2 = parsePoint(b2, 'computeLineIntersection(b2)');

  const rx = p2.x - p1.x;
  const ry = p2.y - p1.y;
  const sx = q2.x - q1.x;
  const sy = q2.y - q1.y;

  const lenR = Math.hypot(rx, ry);
  const lenS = Math.hypot(sx, sy);
  if (lenR <= EPS || lenS <= EPS) {
    throw new RangeError('computeLineIntersection: line segments must have non-zero length');
  }

  const denom = rx * sy - ry * sx;
  if (Math.abs(denom) <= 1e-12 * lenR * lenS) {
    return null;
  }

  const qpx = q1.x - p1.x;
  const qpy = q1.y - p1.y;
  const t = (qpx * sy - qpy * sx) / denom;
  const u = (qpx * ry - qpy * rx) / denom;

  if (safeOpts.segmentOnly) {
    const eps = safeOpts.eps ?? 1e-9;
    if (t < -eps || t > 1 + eps || u < -eps || u > 1 + eps) {
      return null;
    }
  }

  return {
    x: normZero(p1.x + t * rx),
    y: normZero(p1.y + t * ry),
    t: normZero(t),
    u: normZero(u),
  };
}

/**
 * Signed area of a 2D polygon ring (positive for CCW in Cartesian coordinates).
 */
export function polygonSignedArea(ring) {
  if (!Array.isArray(ring)) {
    throw new TypeError('polygonSignedArea requires an array of points');
  }
  const n = ring.length;
  if (n < 3) return 0;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const a = parsePoint(ring[i], `ring[${i}]`);
    const b = parsePoint(ring[(i + 1) % n], `ring[${(i + 1) % n}]`);
    sum += a.x * b.y - b.x * a.y;
  }
  return normZero(sum * 0.5);
}

function isSingleRingInput(rings) {
  if (!Array.isArray(rings) || rings.length === 0) return false;
  const first = rings[0];
  if (first instanceof VectorPath || (first && typeof first === 'object' && Array.isArray(first.segments))) {
    return false;
  }
  if (first && typeof first === 'object' && !Array.isArray(first) && typeof first.x === 'number' && typeof first.y === 'number') {
    return true;
  }
  if (Array.isArray(first) && first.length >= 2 && typeof first[0] === 'number' && typeof first[1] === 'number') {
    return true;
  }
  return false;
}

function normalizeRingsInput(rings) {
  if (!Array.isArray(rings)) {
    throw new TypeError('pointInPolygon requires a ring or array of rings');
  }
  if (rings.length === 0) return [];
  const rawList = isSingleRingInput(rings) ? [rings] : rings;
  const out = [];
  for (let r = 0; r < rawList.length; r++) {
    const raw = rawList[r];
    if (!Array.isArray(raw) || raw.length < 3) continue;
    const pts = raw.map((p, i) => parsePoint(p, `rings[${r}][${i}]`));
    out.push(pts);
  }
  return out;
}

/**
 * Point-in-polygon test supporting single ring or multi-ring (with holes).
 * Supports `opts.rule: 'evenodd' | 'nonzero'` (default `'evenodd'`).
 */
export function pointInPolygon(pt, rings, opts = {}) {
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const rule = safeOpts.rule ?? 'evenodd';
  if (rule !== 'evenodd' && rule !== 'nonzero') {
    throw new RangeError(`pointInPolygon rule must be 'evenodd' or 'nonzero', got "${rule}"`);
  }
  const p = parsePoint(pt, 'pointInPolygon(pt)');
  const normRings = normalizeRingsInput(rings);
  if (normRings.length === 0) return false;

  if (rule === 'nonzero') {
    let winding = 0;
    for (const ring of normRings) {
      const n = ring.length;
      for (let i = 0; i < n; i++) {
        const a = ring[i];
        const b = ring[(i + 1) % n];
        if (a.y <= p.y) {
          if (b.y > p.y && ((b.x - a.x) * (p.y - a.y) - (p.x - a.x) * (b.y - a.y)) > 0) {
            winding += 1;
          }
        } else if (b.y <= p.y && ((b.x - a.x) * (p.y - a.y) - (p.x - a.x) * (b.y - a.y)) < 0) {
          winding -= 1;
        }
      }
    }
    return winding !== 0;
  }

  let inside = false;
  for (const ring of normRings) {
    const n = ring.length;
    for (let i = 0, j = n - 1; i < n; j = i++) {
      const a = ring[i];
      const b = ring[j];
      if ((a.y > p.y) !== (b.y > p.y)) {
        const xInt = a.x + ((p.y - a.y) * (b.x - a.x)) / (b.y - a.y);
        if (p.x < xInt) {
          inside = !inside;
        }
      }
    }
  }
  return inside;
}

// ============================================================================
// 2. Geometry Primitives
// ============================================================================

function parseRayPair(ray1, ray2) {
  const toSeg = (r, label) => {
    if (Array.isArray(r) && r.length >= 2) {
      return [parsePoint(r[0], `${label}[0]`), parsePoint(r[1], `${label}[1]`)];
    }
    if (r && typeof r === 'object') {
      if (r.start && r.end) return [parsePoint(r.start, `${label}.start`), parsePoint(r.end, `${label}.end`)];
      if (r.origin && r.point) return [parsePoint(r.origin, `${label}.origin`), parsePoint(r.point, `${label}.point`)];
    }
    throw new TypeError(`Angle ${label} must be [p0, p1] or { start, end }`);
  };
  const [a0, a1] = toSeg(ray1, 'ray1');
  const [b0, b1] = toSeg(ray2, 'ray2');
  if (Math.hypot(a0.x - b0.x, a0.y - b0.y) <= 1e-6) {
    return { vertex: a0, p1: a1, p2: b1 };
  }
  const ix = computeLineIntersection(a0, a1, b0, b1);
  if (!ix) {
    throw new RangeError('Angle ray1 and ray2 are parallel and have no common vertex');
  }
  const vertex = { x: ix.x, y: ix.y };
  const p1 = Math.hypot(a1.x - vertex.x, a1.y - vertex.y) > 1e-6 ? a1 : a0;
  const p2 = Math.hypot(b1.x - vertex.x, b1.y - vertex.y) > 1e-6 ? b1 : b0;
  return { vertex, p1, p2 };
}

export class Angle extends Node {
  constructor(opts = {}) {
    if (opts !== null && opts !== undefined && (typeof opts !== 'object' || Array.isArray(opts))) {
      throw new TypeError('Angle options must be a plain object');
    }
    const safeOpts = opts ?? {};

    let vertex;
    let p1;
    let p2;
    if (safeOpts.ray1 !== undefined && safeOpts.ray2 !== undefined) {
      ({ vertex, p1, p2 } = parseRayPair(safeOpts.ray1, safeOpts.ray2));
    } else {
      vertex = parsePoint(safeOpts.vertex ?? [0, 0], 'Angle.vertex');
      p1 = parsePoint(safeOpts.p1 ?? [80, 0], 'Angle.p1');
      p2 = parsePoint(safeOpts.p2 ?? [0, -80], 'Angle.p2');
    }

    if (Math.hypot(p1.x - vertex.x, p1.y - vertex.y) <= EPS || Math.hypot(p2.x - vertex.x, p2.y - vertex.y) <= EPS) {
      throw new RangeError('Angle points p1 and p2 must be distinct from vertex');
    }

    const radius = safeOpts.radius ?? 42;
    if (typeof radius !== 'number' || !Number.isFinite(radius) || radius <= 0) {
      throw new RangeError(`Angle radius must be positive finite, got ${radius}`);
    }
    const strokeWidth = safeOpts.strokeWidth ?? 2;
    if (typeof strokeWidth !== 'number' || !Number.isFinite(strokeWidth) || strokeWidth < 0) {
      throw new RangeError(`Angle strokeWidth must be finite >= 0, got ${strokeWidth}`);
    }
    const samples = Math.max(8, Math.floor(safeOpts.samples ?? 36));
    const fontSize = safeOpts.fontSize ?? 18;
    if (typeof fontSize !== 'number' || !Number.isFinite(fontSize) || fontSize <= 0) {
      throw new RangeError(`Angle fontSize must be positive finite, got ${fontSize}`);
    }

    super({ idPrefix: 'angle', ...safeOpts });

    this.vertex = vertex;
    this.p1 = p1;
    this.p2 = p2;
    this.radius = radius;
    this.otherAngle = Boolean(safeOpts.otherAngle ?? false);
    this.dot = Boolean(safeOpts.dot ?? false);
    this.dotRadius = safeOpts.dotRadius ?? 3.5;
    this.label = safeOpts.label != null ? String(safeOpts.label).normalize('NFC') : null;
    this.labelRadius = safeOpts.labelRadius ?? (radius + 22);
    this.labelColor = safeOpts.labelColor ?? PALETTE.ink;
    this.fontSize = fontSize;
    this.fontFamily = resolveFontFamily(safeOpts.fontFamily, TYPOGRAPHY.sans);
    this.stroke = safeOpts.stroke !== undefined ? safeOpts.stroke : PALETTE.accentAmber;
    this.strokeWidth = strokeWidth;
    this.fill = safeOpts.fill ?? null;
    this.fillOpacity = clamp(safeOpts.fillOpacity ?? 0.2, 0, 1);
    this.samples = samples;
  }

  _computeArcAngles() {
    const a1 = Math.atan2(this.p1.y - this.vertex.y, this.p1.x - this.vertex.x);
    const a2 = Math.atan2(this.p2.y - this.vertex.y, this.p2.x - this.vertex.x);
    let diff = a2 - a1;
    while (diff <= -Math.PI) diff += Math.PI * 2;
    while (diff > Math.PI) diff -= Math.PI * 2;

    let sweep;
    if (this.otherAngle) {
      sweep = diff >= 0 ? diff - Math.PI * 2 : diff + Math.PI * 2;
    } else {
      sweep = diff;
    }
    return { startAngle: a1, sweep, midAngle: a1 + sweep * 0.5 };
  }

  getAngleRad() {
    return normZero(Math.abs(this._computeArcAngles().sweep));
  }

  getAngleDeg() {
    return normZero((this.getAngleRad() * 180) / Math.PI);
  }

  getLocalBounds() {
    const { startAngle, sweep, midAngle } = this._computeArcAngles();
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    const expand = (px, py) => {
      if (px < minX) minX = px;
      if (py < minY) minY = py;
      if (px > maxX) maxX = px;
      if (py > maxY) maxY = py;
    };

    const pad = this.strokeWidth * 0.5;
    if (this.fill) {
      expand(this.vertex.x, this.vertex.y);
    }
    for (let i = 0; i <= this.samples; i++) {
      const a = startAngle + (sweep * i) / this.samples;
      const px = this.vertex.x + Math.cos(a) * this.radius;
      const py = this.vertex.y + Math.sin(a) * this.radius;
      expand(px - pad, py - pad);
      expand(px + pad, py + pad);
    }
    if (this.dot) {
      const dx = this.vertex.x + Math.cos(midAngle) * (this.radius * 0.55);
      const dy = this.vertex.y + Math.sin(midAngle) * (this.radius * 0.55);
      expand(dx - this.dotRadius, dy - this.dotRadius);
      expand(dx + this.dotRadius, dy + this.dotRadius);
    }
    if (this.label) {
      const lx = this.vertex.x + Math.cos(midAngle) * this.labelRadius;
      const ly = this.vertex.y + Math.sin(midAngle) * this.labelRadius;
      const hw = Math.max(this.fontSize * 0.65, this.label.length * this.fontSize * 0.6) * 0.5;
      const hh = this.fontSize * 0.6;
      expand(lx - hw, ly - hh);
      expand(lx + hw, ly + hh);
    }
    return {
      x: normZero(minX),
      y: normZero(minY),
      width: normZero(Math.max(0, maxX - minX)),
      height: normZero(Math.max(0, maxY - minY)),
    };
  }

  draw(ctx) {
    if (!ctx) return;
    const { startAngle, sweep, midAngle } = this._computeArcAngles();
    const anticlockwise = sweep < 0;

    ctx.save();
    if (this.fill && this.fillOpacity > 0.001) {
      ctx.save();
      ctx.globalAlpha *= this.fillOpacity;
      ctx.fillStyle = this.fill;
      ctx.beginPath();
      ctx.moveTo(this.vertex.x, this.vertex.y);
      ctx.arc(this.vertex.x, this.vertex.y, this.radius, startAngle, startAngle + sweep, anticlockwise);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }

    if (this.stroke && this.strokeWidth > 0) {
      ctx.strokeStyle = this.stroke;
      ctx.lineWidth = this.strokeWidth;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.arc(this.vertex.x, this.vertex.y, this.radius, startAngle, startAngle + sweep, anticlockwise);
      ctx.stroke();
    }

    if (this.dot) {
      const dx = this.vertex.x + Math.cos(midAngle) * (this.radius * 0.55);
      const dy = this.vertex.y + Math.sin(midAngle) * (this.radius * 0.55);
      ctx.fillStyle = this.stroke ?? PALETTE.accentAmber;
      ctx.beginPath();
      ctx.arc(dx, dy, this.dotRadius, 0, Math.PI * 2);
      ctx.fill();
    }

    if (this.label) {
      const lx = this.vertex.x + Math.cos(midAngle) * this.labelRadius;
      const ly = this.vertex.y + Math.sin(midAngle) * this.labelRadius;
      ctx.fillStyle = this.labelColor;
      ctx.font = `500 ${this.fontSize}px ${this.fontFamily}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(this.label, lx, ly);
    }
    ctx.restore();
  }
}

export class RightAngle extends VectorPath {
  constructor(opts = {}) {
    if (opts !== null && opts !== undefined && (typeof opts !== 'object' || Array.isArray(opts))) {
      throw new TypeError('RightAngle options must be a plain object');
    }
    const safeOpts = opts ?? {};
    const vertex = parsePoint(safeOpts.vertex ?? [0, 0], 'RightAngle.vertex');
    const p1 = parsePoint(safeOpts.p1 ?? [80, 0], 'RightAngle.p1');
    const p2 = parsePoint(safeOpts.p2 ?? [0, -80], 'RightAngle.p2');
    const length = safeOpts.length ?? 22;
    if (typeof length !== 'number' || !Number.isFinite(length) || length <= 0) {
      throw new RangeError(`RightAngle length must be positive finite, got ${length}`);
    }

    const l1 = Math.hypot(p1.x - vertex.x, p1.y - vertex.y);
    const l2 = Math.hypot(p2.x - vertex.x, p2.y - vertex.y);
    if (l1 <= EPS || l2 <= EPS) {
      throw new RangeError('RightAngle p1 and p2 must be distinct from vertex');
    }
    const u1x = (p1.x - vertex.x) / l1;
    const u1y = (p1.y - vertex.y) / l1;
    const u2x = (p2.x - vertex.x) / l2;
    const u2y = (p2.y - vertex.y) / l2;
    if (Math.abs(u1x * u2y - u1y * u2x) <= 1e-6) {
      throw new RangeError('RightAngle rays must not be collinear');
    }

    const q1 = { x: vertex.x + u1x * length, y: vertex.y + u1y * length };
    const qCorner = { x: vertex.x + (u1x + u2x) * length, y: vertex.y + (u1y + u2y) * length };
    const q2 = { x: vertex.x + u2x * length, y: vertex.y + u2y * length };

    super({
      idPrefix: 'right_angle',
      ...safeOpts,
      stroke: safeOpts.stroke !== undefined ? safeOpts.stroke : PALETTE.accentAmber,
      strokeWidth: safeOpts.strokeWidth ?? 2,
      fill: safeOpts.fill ?? null,
      segments: [lineSeg(q1, qCorner), lineSeg(qCorner, q2)],
      subpathBreaks: [0],
      closedSubpaths: [false],
      meta: { vertex, p1, p2, length, ...(safeOpts.meta || {}) },
    });
  }
}

export class ArcBetweenPoints extends VectorPath {
  constructor(opts = {}) {
    if (opts !== null && opts !== undefined && (typeof opts !== 'object' || Array.isArray(opts))) {
      throw new TypeError('ArcBetweenPoints options must be a plain object');
    }
    const safeOpts = opts ?? {};
    const start = parsePoint(safeOpts.start ?? [-80, 0], 'ArcBetweenPoints.start');
    const end = parsePoint(safeOpts.end ?? [80, 0], 'ArcBetweenPoints.end');
    const samples = Math.floor(safeOpts.samples ?? 48);
    if (!Number.isFinite(samples) || samples < 2) {
      throw new RangeError(`ArcBetweenPoints samples must be >= 2, got ${safeOpts.samples}`);
    }

    const dx = end.x - start.x;
    const dy = end.y - start.y;
    const chord = Math.hypot(dx, dy);
    if (chord <= EPS) {
      throw new RangeError('ArcBetweenPoints start and end must be distinct points');
    }

    let angle;
    if (safeOpts.radius !== undefined && safeOpts.radius !== null) {
      const r = safeOpts.radius;
      if (typeof r !== 'number' || !Number.isFinite(r) || r === 0) {
        throw new RangeError(`ArcBetweenPoints radius must be finite non-zero, got ${r}`);
      }
      if (Math.abs(r) < chord * 0.5 - 1e-6) {
        throw new RangeError(`ArcBetweenPoints |radius| (${Math.abs(r)}) must be >= half chord (${chord * 0.5})`);
      }
      const baseAngle = 2 * Math.asin(clamp(chord / (2 * Math.abs(r)), 0, 1));
      const mag = safeOpts.largeArc ? Math.PI * 2 - baseAngle : baseAngle;
      angle = r >= 0 ? mag : -mag;
    } else {
      angle = safeOpts.angle !== undefined ? safeOpts.angle : Math.PI / 3;
      if (typeof angle !== 'number' || !Number.isFinite(angle) || Math.abs(angle) >= Math.PI * 2 - 1e-6) {
        throw new RangeError(`ArcBetweenPoints angle must be finite with |angle| < 2π, got ${angle}`);
      }
    }

    let pts;
    let center = null;
    let actualRadius = Infinity;

    if (Math.abs(angle) <= 1e-7) {
      pts = [start, end];
    } else {
      const halfChord = chord * 0.5;
      const mx = (start.x + end.x) * 0.5;
      const my = (start.y + end.y) * 0.5;
      const tx = dx / chord;
      const ty = dy / chord;
      const nx = -ty;
      const ny = tx;
      const distToCenter = halfChord / Math.tan(angle * 0.5);
      center = { x: mx + nx * distToCenter, y: my + ny * distToCenter };
      actualRadius = Math.hypot(start.x - center.x, start.y - center.y);
      const a0 = Math.atan2(start.y - center.y, start.x - center.x);
      pts = new Array(samples + 1);
      for (let i = 0; i <= samples; i++) {
        const a = a0 + (angle * i) / samples;
        pts[i] = {
          x: i === 0 ? start.x : i === samples ? end.x : center.x + Math.cos(a) * actualRadius,
          y: i === 0 ? start.y : i === samples ? end.y : center.y + Math.sin(a) * actualRadius,
        };
      }
    }

    const segments = ringToLinearSegments(pts, false);
    super({
      idPrefix: 'arc_between_points',
      ...safeOpts,
      stroke: safeOpts.stroke !== undefined ? safeOpts.stroke : PALETTE.inkPure,
      strokeWidth: safeOpts.strokeWidth ?? 2.2,
      fill: safeOpts.fill ?? null,
      segments,
      subpathBreaks: [0],
      closedSubpaths: [false],
      meta: { start, end, angle, radius: actualRadius, center, ...(safeOpts.meta || {}) },
    });
  }
}

export class Sector extends VectorPath {
  constructor(opts = {}) {
    if (opts !== null && opts !== undefined && (typeof opts !== 'object' || Array.isArray(opts))) {
      throw new TypeError('Sector options must be a plain object');
    }
    const safeOpts = opts ?? {};
    const outerRadius = safeOpts.outerRadius ?? 100;
    const innerRadius = safeOpts.innerRadius ?? 0;
    const startAngle = safeOpts.startAngle ?? 0;
    const angle = safeOpts.angle ?? Math.PI / 2;
    const samples = Math.floor(safeOpts.samples ?? 64);

    if (typeof outerRadius !== 'number' || !Number.isFinite(outerRadius) || outerRadius <= 0) {
      throw new RangeError(`Sector outerRadius must be positive finite, got ${outerRadius}`);
    }
    if (typeof innerRadius !== 'number' || !Number.isFinite(innerRadius) || innerRadius < 0 || innerRadius >= outerRadius) {
      throw new RangeError(`Sector innerRadius must satisfy 0 <= innerRadius < outerRadius, got ${innerRadius}`);
    }
    if (typeof startAngle !== 'number' || !Number.isFinite(startAngle)) {
      throw new RangeError(`Sector startAngle must be finite, got ${startAngle}`);
    }
    if (typeof angle !== 'number' || !Number.isFinite(angle) || Math.abs(angle) <= 1e-7 || Math.abs(angle) > Math.PI * 2 + 1e-9) {
      throw new RangeError(`Sector angle must be non-zero with |angle| <= 2π, got ${angle}`);
    }
    if (!Number.isFinite(samples) || samples < 4) {
      throw new RangeError(`Sector samples must be >= 4, got ${safeOpts.samples}`);
    }

    const isFullCircle = Math.abs(angle) >= Math.PI * 2 - 1e-6;
    let segments;
    let subpathBreaks;
    let closedSubpaths;
    let fillRuleOpt = safeOpts.fillRule;

    if (isFullCircle) {
      const dir = angle >= 0 ? 1 : -1;
      const outerPts = [];
      for (let i = 0; i < samples; i++) {
        const a = startAngle + (dir * Math.PI * 2 * i) / samples;
        outerPts.push({ x: Math.cos(a) * outerRadius, y: Math.sin(a) * outerRadius });
      }
      if (innerRadius > 0) {
        const innerPts = [];
        for (let i = 0; i < samples; i++) {
          const a = startAngle - (dir * Math.PI * 2 * i) / samples;
          innerPts.push({ x: Math.cos(a) * innerRadius, y: Math.sin(a) * innerRadius });
        }
        const outerSegs = ringToLinearSegments(outerPts, true);
        const innerSegs = ringToLinearSegments(innerPts, true);
        segments = [...outerSegs, ...innerSegs];
        subpathBreaks = [0, outerSegs.length];
        closedSubpaths = [true, true];
        fillRuleOpt = safeOpts.fillRule ?? 'evenodd';
      } else {
        segments = ringToLinearSegments(outerPts, true);
        subpathBreaks = [0];
        closedSubpaths = [true];
      }
    } else {
      const pts = [];
      for (let i = 0; i <= samples; i++) {
        const a = startAngle + (angle * i) / samples;
        pts.push({ x: Math.cos(a) * outerRadius, y: Math.sin(a) * outerRadius });
      }
      if (innerRadius > 0) {
        for (let i = samples; i >= 0; i--) {
          const a = startAngle + (angle * i) / samples;
          pts.push({ x: Math.cos(a) * innerRadius, y: Math.sin(a) * innerRadius });
        }
      } else {
        pts.push({ x: 0, y: 0 });
      }
      segments = ringToLinearSegments(pts, true);
      subpathBreaks = [0];
      closedSubpaths = [true];
    }

    super({
      idPrefix: 'sector',
      ...safeOpts,
      fill: safeOpts.fill !== undefined ? safeOpts.fill : PALETTE.accentSlateGlow,
      fillOpacity: safeOpts.fillOpacity ?? 0.55,
      ...(fillRuleOpt !== undefined ? { fillRule: fillRuleOpt } : {}),
      stroke: safeOpts.stroke !== undefined ? safeOpts.stroke : PALETTE.accentSlate,
      strokeWidth: safeOpts.strokeWidth ?? 2,
      segments,
      subpathBreaks,
      closedSubpaths,
      meta: { outerRadius, innerRadius, startAngle, angle, ...(safeOpts.meta || {}) },
    });
  }
}

export class Annulus extends VectorPath {
  constructor(opts = {}) {
    if (opts !== null && opts !== undefined && (typeof opts !== 'object' || Array.isArray(opts))) {
      throw new TypeError('Annulus options must be a plain object');
    }
    const safeOpts = opts ?? {};
    const innerRadius = safeOpts.innerRadius ?? 50;
    const outerRadius = safeOpts.outerRadius ?? 100;
    const samples = Math.floor(safeOpts.samples ?? 72);

    if (typeof outerRadius !== 'number' || !Number.isFinite(outerRadius) || outerRadius <= 0) {
      throw new RangeError(`Annulus outerRadius must be positive finite, got ${outerRadius}`);
    }
    if (typeof innerRadius !== 'number' || !Number.isFinite(innerRadius) || innerRadius <= 0 || innerRadius >= outerRadius) {
      throw new RangeError(`Annulus innerRadius must satisfy 0 < innerRadius < outerRadius, got ${innerRadius}`);
    }
    if (!Number.isFinite(samples) || samples < 8) {
      throw new RangeError(`Annulus samples must be >= 8, got ${safeOpts.samples}`);
    }

    const outerPts = [];
    for (let i = 0; i < samples; i++) {
      const a = (Math.PI * 2 * i) / samples;
      outerPts.push({ x: Math.cos(a) * outerRadius, y: Math.sin(a) * outerRadius });
    }
    // Inner circle reversed (CW) so both nonzero and evenodd fill rules punch a clean hole with zero radial seam
    const innerPts = [];
    for (let i = 0; i < samples; i++) {
      const a = -(Math.PI * 2 * i) / samples;
      innerPts.push({ x: Math.cos(a) * innerRadius, y: Math.sin(a) * innerRadius });
    }

    const outerSegs = ringToLinearSegments(outerPts, true);
    const innerSegs = ringToLinearSegments(innerPts, true);
    const segments = [...outerSegs, ...innerSegs];

    super({
      idPrefix: 'annulus',
      ...safeOpts,
      fill: safeOpts.fill !== undefined ? safeOpts.fill : PALETTE.accentSlate,
      fillOpacity: safeOpts.fillOpacity ?? 0.35,
      fillRule: safeOpts.fillRule ?? 'evenodd',
      stroke: safeOpts.stroke !== undefined ? safeOpts.stroke : PALETTE.inkPure,
      strokeWidth: safeOpts.strokeWidth ?? 2,
      segments,
      subpathBreaks: [0, outerSegs.length],
      closedSubpaths: [true, true],
      meta: { innerRadius, outerRadius, ...(safeOpts.meta || {}) },
    });
    this.innerRadius = innerRadius;
    this.outerRadius = outerRadius;
  }
}

export class RegularPolygon extends VectorPath {
  constructor(opts = {}) {
    if (opts !== null && opts !== undefined && (typeof opts !== 'object' || Array.isArray(opts))) {
      throw new TypeError('RegularPolygon options must be a plain object');
    }
    const safeOpts = opts ?? {};
    const n = safeOpts.n ?? 6;
    const radius = safeOpts.radius ?? 90;
    const startAngle = safeOpts.startAngle ?? -Math.PI / 2;

    if (!Number.isInteger(n) || n < 3) {
      throw new RangeError(`RegularPolygon n must be an integer >= 3, got ${n}`);
    }
    if (typeof radius !== 'number' || !Number.isFinite(radius) || radius <= 0) {
      throw new RangeError(`RegularPolygon radius must be positive finite, got ${radius}`);
    }
    if (typeof startAngle !== 'number' || !Number.isFinite(startAngle)) {
      throw new RangeError(`RegularPolygon startAngle must be finite, got ${startAngle}`);
    }

    const verts = [];
    for (let i = 0; i < n; i++) {
      const a = startAngle + (Math.PI * 2 * i) / n;
      verts.push({ x: normZero(Math.cos(a) * radius), y: normZero(Math.sin(a) * radius) });
    }

    super({
      idPrefix: 'regular_polygon',
      ...safeOpts,
      stroke: safeOpts.stroke !== undefined ? safeOpts.stroke : PALETTE.inkPure,
      strokeWidth: safeOpts.strokeWidth ?? 2.2,
      fill: safeOpts.fill ?? null,
      segments: ringToLinearSegments(verts, true),
      subpathBreaks: [0],
      closedSubpaths: [true],
      meta: { n, radius, startAngle, ...(safeOpts.meta || {}) },
    });
    this.n = n;
    this.radius = radius;
    this.startAngle = startAngle;
    this._vertices = verts;
  }

  getVertices() {
    return this._vertices.map((p) => ({ x: p.x, y: p.y }));
  }

  getArea() {
    return normZero(0.5 * this.n * this.radius * this.radius * Math.sin((Math.PI * 2) / this.n));
  }

  getPerimeter() {
    return normZero(2 * this.n * this.radius * Math.sin(Math.PI / this.n));
  }
}

export class StarPolygon extends VectorPath {
  constructor(opts = {}) {
    if (opts !== null && opts !== undefined && (typeof opts !== 'object' || Array.isArray(opts))) {
      throw new TypeError('StarPolygon options must be a plain object');
    }
    const safeOpts = opts ?? {};
    const n = safeOpts.n ?? 5;
    const outerRadius = safeOpts.outerRadius ?? 100;
    const innerRadius = safeOpts.innerRadius ?? 45;
    const startAngle = safeOpts.startAngle ?? -Math.PI / 2;

    if (!Number.isInteger(n) || n < 3) {
      throw new RangeError(`StarPolygon n must be an integer >= 3, got ${n}`);
    }
    if (typeof outerRadius !== 'number' || !Number.isFinite(outerRadius) || outerRadius <= 0) {
      throw new RangeError(`StarPolygon outerRadius must be positive finite, got ${outerRadius}`);
    }
    if (typeof innerRadius !== 'number' || !Number.isFinite(innerRadius) || innerRadius <= 0 || innerRadius >= outerRadius) {
      throw new RangeError(`StarPolygon innerRadius must satisfy 0 < innerRadius < outerRadius, got ${innerRadius}`);
    }
    if (typeof startAngle !== 'number' || !Number.isFinite(startAngle)) {
      throw new RangeError(`StarPolygon startAngle must be finite, got ${startAngle}`);
    }

    const total = n * 2;
    const verts = [];
    for (let i = 0; i < total; i++) {
      const a = startAngle + (Math.PI * 2 * i) / total;
      const r = i % 2 === 0 ? outerRadius : innerRadius;
      verts.push({ x: normZero(Math.cos(a) * r), y: normZero(Math.sin(a) * r) });
    }

    super({
      idPrefix: 'star_polygon',
      ...safeOpts,
      stroke: safeOpts.stroke !== undefined ? safeOpts.stroke : PALETTE.accentAmber,
      strokeWidth: safeOpts.strokeWidth ?? 2.2,
      fill: safeOpts.fill ?? null,
      segments: ringToLinearSegments(verts, true),
      subpathBreaks: [0],
      closedSubpaths: [true],
      meta: { n, outerRadius, innerRadius, startAngle, ...(safeOpts.meta || {}) },
    });
    this.n = n;
    this.outerRadius = outerRadius;
    this.innerRadius = innerRadius;
    this.startAngle = startAngle;
    this._vertices = verts;
  }

  getVertices() {
    return this._vertices.map((p) => ({ x: p.x, y: p.y }));
  }
}

export class DashedLine extends VectorPath {
  constructor(opts = {}) {
    if (opts !== null && opts !== undefined && (typeof opts !== 'object' || Array.isArray(opts))) {
      throw new TypeError('DashedLine options must be a plain object');
    }
    const safeOpts = opts ?? {};
    const start = parsePoint(safeOpts.start ?? [-80, 0], 'DashedLine.start');
    const end = parsePoint(safeOpts.end ?? [80, 0], 'DashedLine.end');
    const dashLength = safeOpts.dashLength ?? 14;
    const dashedRatio = safeOpts.dashedRatio ?? 0.5;

    if (typeof dashLength !== 'number' || !Number.isFinite(dashLength) || dashLength <= 0) {
      throw new RangeError(`DashedLine dashLength must be positive finite, got ${dashLength}`);
    }
    if (typeof dashedRatio !== 'number' || !Number.isFinite(dashedRatio) || dashedRatio <= 0 || dashedRatio > 1) {
      throw new RangeError(`DashedLine dashedRatio must be in (0, 1], got ${dashedRatio}`);
    }

    const dx = end.x - start.x;
    const dy = end.y - start.y;
    const totalLen = Math.hypot(dx, dy);
    const segments = [];
    const subpathBreaks = [];
    const closedSubpaths = [];

    if (totalLen > EPS) {
      const ux = dx / totalLen;
      const uy = dy / totalLen;
      const period = dashLength / dashedRatio;
      let cursor = 0;
      const maxDashes = 5000;
      while (cursor < totalLen - 1e-6 && segments.length < maxDashes) {
        const segEnd = Math.min(totalLen, cursor + dashLength);
        const p0 = { x: start.x + ux * cursor, y: start.y + uy * cursor };
        const p1 = { x: start.x + ux * segEnd, y: start.y + uy * segEnd };
        subpathBreaks.push(segments.length);
        closedSubpaths.push(false);
        segments.push(lineSeg(p0, p1));
        cursor += period;
      }
    }

    super({
      idPrefix: 'dashed_line',
      ...safeOpts,
      stroke: safeOpts.stroke !== undefined ? safeOpts.stroke : PALETTE.inkMuted,
      strokeWidth: safeOpts.strokeWidth ?? 2,
      fill: null,
      segments,
      subpathBreaks,
      closedSubpaths,
      meta: { start, end, dashLength, dashedRatio, ...(safeOpts.meta || {}) },
    });
  }
}

export class BraceBetweenPoints extends Node {
  constructor(opts = {}) {
    if (opts !== null && opts !== undefined && (typeof opts !== 'object' || Array.isArray(opts))) {
      throw new TypeError('BraceBetweenPoints options must be a plain object');
    }
    const safeOpts = opts ?? {};
    const p1 = parsePoint(safeOpts.p1 ?? safeOpts.start ?? [-100, 0], 'BraceBetweenPoints.p1');
    const p2 = parsePoint(safeOpts.p2 ?? safeOpts.end ?? [100, 0], 'BraceBetweenPoints.p2');

    const span = Math.hypot(p2.x - p1.x, p2.y - p1.y);
    if (span <= 1e-6) {
      throw new RangeError('BraceBetweenPoints p1 and p2 must be distinct points');
    }

    const buff = safeOpts.buff ?? 10;
    if (typeof buff !== 'number' || !Number.isFinite(buff)) {
      throw new RangeError(`BraceBetweenPoints buff must be finite, got ${buff}`);
    }
    const direction = safeOpts.direction ?? 1;
    if (direction !== 1 && direction !== -1) {
      throw new RangeError(`BraceBetweenPoints direction must be 1 or -1, got ${direction}`);
    }
    const sharpness = safeOpts.sharpness ?? 1.4;
    if (typeof sharpness !== 'number' || !Number.isFinite(sharpness) || sharpness <= 0) {
      throw new RangeError(`BraceBetweenPoints sharpness must be positive finite, got ${sharpness}`);
    }
    const depth = safeOpts.depth ?? 18;
    if (typeof depth !== 'number' || !Number.isFinite(depth) || depth <= 0) {
      throw new RangeError(`BraceBetweenPoints depth must be positive finite, got ${depth}`);
    }
    const strokeWidth = safeOpts.strokeWidth ?? 2;
    if (typeof strokeWidth !== 'number' || !Number.isFinite(strokeWidth) || strokeWidth < 0) {
      throw new RangeError(`BraceBetweenPoints strokeWidth must be finite >= 0, got ${strokeWidth}`);
    }
    const fontSize = safeOpts.fontSize ?? 20;
    if (typeof fontSize !== 'number' || !Number.isFinite(fontSize) || fontSize <= 0) {
      throw new RangeError(`BraceBetweenPoints fontSize must be positive finite, got ${fontSize}`);
    }

    super({ idPrefix: 'brace_between_points', ...safeOpts });

    this.p1 = p1;
    this.p2 = p2;
    this.buff = buff;
    this.direction = direction;
    this.sharpness = sharpness;
    this.depth = depth;
    this.label = safeOpts.label != null ? String(safeOpts.label).normalize('NFC') : null;
    this.labelBuff = safeOpts.labelBuff ?? 14;
    this.stroke = safeOpts.stroke !== undefined ? safeOpts.stroke : PALETTE.inkMuted;
    this.strokeWidth = strokeWidth;
    this.labelColor = safeOpts.labelColor ?? PALETTE.ink;
    this.fontSize = fontSize;
    this.fontFamily = resolveFontFamily(safeOpts.fontFamily, TYPOGRAPHY.sans);
  }

  _geometry() {
    const dx = this.p2.x - this.p1.x;
    const dy = this.p2.y - this.p1.y;
    const len = Math.hypot(dx, dy);
    const ux = dx / len;
    const uy = dy / len;
    const nx = -uy * this.direction;
    const ny = ux * this.direction;

    const a = { x: this.p1.x + nx * this.buff, y: this.p1.y + ny * this.buff };
    const b = { x: this.p2.x + nx * this.buff, y: this.p2.y + ny * this.buff };
    const mid = { x: (a.x + b.x) * 0.5, y: (a.y + b.y) * 0.5 };
    const tip = { x: normZero(mid.x + nx * this.depth), y: normZero(mid.y + ny * this.depth) };

    const mapLocal = (s, d) => ({
      x: mid.x + ux * s + nx * d,
      y: mid.y + uy * s + ny * d,
    });
    const half = len * 0.5;
    const shoulder = Math.min(half * 0.45, Math.max(8, this.depth * (1.2 / Math.sqrt(this.sharpness))));
    const tipCurl = Math.min(half * 0.35, Math.max(6, this.depth * (0.85 / this.sharpness)));
    const midD = this.depth * 0.52;

    const leftC1 = mapLocal(-half, midD);
    const leftC2 = mapLocal(-half + shoulder, midD);
    const leftKnee = mapLocal(-tipCurl, midD);
    const leftTipC1 = mapLocal(-tipCurl * 0.35, midD);
    const leftTipC2 = mapLocal(-tipCurl * 0.12, this.depth * 0.92);

    const rightTipC1 = mapLocal(tipCurl * 0.12, this.depth * 0.92);
    const rightTipC2 = mapLocal(tipCurl * 0.35, midD);
    const rightKnee = mapLocal(tipCurl, midD);
    const rightC1 = mapLocal(half - shoulder, midD);
    const rightC2 = mapLocal(half, midD);

    let labelBox = null;
    if (this.label) {
      const textW = Math.max(this.fontSize * 0.65, this.label.length * this.fontSize * 0.58);
      const textH = this.fontSize * 1.15;
      const projHalf = Math.abs(nx) * textW * 0.5 + Math.abs(ny) * textH * 0.5;
      const dist = this.labelBuff + projHalf;
      const lx = tip.x + nx * dist;
      const ly = tip.y + ny * dist;
      labelBox = { x: lx, y: ly, width: textW, height: textH };
    }

    return {
      a,
      b,
      tip,
      leftC1,
      leftC2,
      leftKnee,
      leftTipC1,
      leftTipC2,
      rightTipC1,
      rightTipC2,
      rightKnee,
      rightC1,
      rightC2,
      labelBox,
    };
  }

  getTip() {
    return { ...this._geometry().tip };
  }

  getLocalBounds() {
    const g = this._geometry();
    const pts = [g.a, g.b, g.tip, g.leftC1, g.leftC2, g.leftKnee, g.rightKnee, g.rightC1, g.rightC2];
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    const pad = this.strokeWidth * 0.5;
    for (const p of pts) {
      if (p.x - pad < minX) minX = p.x - pad;
      if (p.y - pad < minY) minY = p.y - pad;
      if (p.x + pad > maxX) maxX = p.x + pad;
      if (p.y + pad > maxY) maxY = p.y + pad;
    }
    if (g.labelBox) {
      const { x, y, width, height } = g.labelBox;
      if (x - width * 0.5 < minX) minX = x - width * 0.5;
      if (y - height * 0.5 < minY) minY = y - height * 0.5;
      if (x + width * 0.5 > maxX) maxX = x + width * 0.5;
      if (y + height * 0.5 > maxY) maxY = y + height * 0.5;
    }
    return {
      x: normZero(minX),
      y: normZero(minY),
      width: normZero(Math.max(0, maxX - minX)),
      height: normZero(Math.max(0, maxY - minY)),
    };
  }

  draw(ctx) {
    if (!ctx) return;
    const g = this._geometry();
    ctx.save();
    if (this.stroke && this.strokeWidth > 0) {
      ctx.strokeStyle = this.stroke;
      ctx.lineWidth = this.strokeWidth;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      ctx.moveTo(g.a.x, g.a.y);
      ctx.bezierCurveTo(g.leftC1.x, g.leftC1.y, g.leftC2.x, g.leftC2.y, g.leftKnee.x, g.leftKnee.y);
      ctx.bezierCurveTo(g.leftTipC1.x, g.leftTipC1.y, g.leftTipC2.x, g.leftTipC2.y, g.tip.x, g.tip.y);
      ctx.bezierCurveTo(g.rightTipC1.x, g.rightTipC1.y, g.rightTipC2.x, g.rightTipC2.y, g.rightKnee.x, g.rightKnee.y);
      ctx.bezierCurveTo(g.rightC1.x, g.rightC1.y, g.rightC2.x, g.rightC2.y, g.b.x, g.b.y);
      ctx.stroke();
    }
    if (this.label && g.labelBox) {
      ctx.fillStyle = this.labelColor;
      ctx.font = `500 ${this.fontSize}px ${this.fontFamily}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(this.label, g.labelBox.x, g.labelBox.y);
    }
    ctx.restore();
  }
}

// ============================================================================
// 3. Snapped Planar-Arrangement + Winding-Number 2D Polygon Booleans
// ============================================================================

function simplifyRing(rawPts, distEps = 1e-8) {
  if (!Array.isArray(rawPts) || rawPts.length < 3) return [];
  const dedup = [];
  for (const p of rawPts) {
    if (dedup.length === 0 || Math.hypot(p.x - dedup[dedup.length - 1].x, p.y - dedup[dedup.length - 1].y) > distEps) {
      dedup.push({ x: normZero(p.x), y: normZero(p.y) });
    }
  }
  if (dedup.length > 1 && Math.hypot(dedup[0].x - dedup[dedup.length - 1].x, dedup[0].y - dedup[dedup.length - 1].y) <= distEps) {
    dedup.pop();
  }
  if (dedup.length < 3) return [];

  // Remove collinear redundant vertices
  const clean = [];
  const n = dedup.length;
  for (let i = 0; i < n; i++) {
    const prev = dedup[(i - 1 + n) % n];
    const curr = dedup[i];
    const next = dedup[(i + 1) % n];
    const ax = curr.x - prev.x;
    const ay = curr.y - prev.y;
    const bx = next.x - curr.x;
    const by = next.y - curr.y;
    const la = Math.hypot(ax, ay);
    const lb = Math.hypot(bx, by);
    if (la <= distEps || lb <= distEps) continue;
    const cross = Math.abs(ax * by - ay * bx);
    const dot = ax * bx + ay * by;
    if (cross <= 1e-9 * la * lb && dot > 0) {
      continue;
    }
    clean.push(curr);
  }
  return clean.length >= 3 ? clean : dedup;
}

function extractRingsFromShape(shape, opts = {}) {
  if (shape === null || shape === undefined) return [];
  const applyTransform = opts.applyTransform !== false;
  const samplesPerSegment = opts.samplesPerSegment ?? 16;

  let rawRings = [];
  if (shape instanceof VectorPath) {
    const flat = flattenPathToPolylines(shape, { samplesPerSegment });
    const mat = applyTransform ? (shape.parent ? shape.getWorldMatrix() : shape.getLocalMatrix()) : null;
    for (let i = 0; i < flat.rings.length; i++) {
      let ring = flat.rings[i];
      if (!ring || ring.length < 3) continue;
      if (mat) {
        ring = ring.map((p) => transformPoint(mat, p.x, p.y));
      }
      rawRings.push(ring);
    }
  } else if (Array.isArray(shape)) {
    if (shape.length === 0) return [];
    if (isSingleRingInput(shape)) {
      rawRings.push(shape.map((p, i) => parsePoint(p, `shape[${i}]`)));
    } else {
      for (let r = 0; r < shape.length; r++) {
        if (!Array.isArray(shape[r]) || shape[r].length < 3) continue;
        rawRings.push(shape[r].map((p, i) => parsePoint(p, `shape[${r}][${i}]`)));
      }
    }
  } else if (typeof shape === 'object' && Array.isArray(shape.segments)) {
    const flat = flattenPathToPolylines(shape, { samplesPerSegment });
    rawRings = flat.rings;
  } else {
    throw new TypeError('Boolean shape must be a VectorPath, point ring [[x, y], ...], or array of rings');
  }

  let rMinX = Infinity;
  let rMinY = Infinity;
  let rMaxX = -Infinity;
  let rMaxY = -Infinity;
  for (const ring of rawRings) {
    for (const p of ring) {
      if (p.x < rMinX) rMinX = p.x;
      if (p.y < rMinY) rMinY = p.y;
      if (p.x > rMaxX) rMaxX = p.x;
      if (p.y > rMaxY) rMaxY = p.y;
    }
  }
  const rawDiag = Number.isFinite(rMinX) ? Math.hypot(rMaxX - rMinX, rMaxY - rMinY) : 0;
  const distEps = Math.max(1e-15, rawDiag * 1e-9);

  const out = [];
  for (const ring of rawRings) {
    const clean = simplifyRing(ring, distEps);
    if (clean.length < 3) continue;
    let bMinX = Infinity;
    let bMinY = Infinity;
    let bMaxX = -Infinity;
    let bMaxY = -Infinity;
    for (const p of clean) {
      if (p.x < bMinX) bMinX = p.x;
      if (p.y < bMinY) bMinY = p.y;
      if (p.x > bMaxX) bMaxX = p.x;
      if (p.y > bMaxY) bMaxY = p.y;
    }
    if (bMaxX - bMinX > distEps || bMaxY - bMinY > distEps) {
      out.push(clean);
    }
  }
  return out;
}

/**
 * Find a guaranteed strictly-interior probe point inside a polygon face defined by
 * `outerRing` and zero or more `holeRings` via horizontal scanline widest-interval midpoint.
 */
function computeFaceInteriorProbe(outerRing, holeRings = []) {
  const allRings = [outerRing, ...holeRings];
  const ys = [];
  let minX = Infinity;
  let maxX = -Infinity;
  for (const ring of allRings) {
    for (const p of ring) {
      ys.push(p.y);
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
    }
  }
  ys.sort((a, b) => a - b);

  const ySpan = ys.length > 0 ? ys[ys.length - 1] - ys[0] : 0;
  const xSpan = Number.isFinite(minX) ? maxX - minX : 0;
  const yEps = Math.max(1e-15, ySpan * 1e-9);
  const xEps = Math.max(1e-15, xSpan * 1e-9);

  // Deduplicate distinct y-coordinates
  const uniqueY = [];
  for (const y of ys) {
    if (uniqueY.length === 0 || y - uniqueY[uniqueY.length - 1] > yEps) {
      uniqueY.push(y);
    }
  }
  if (uniqueY.length < 2) {
    return outerRing[0];
  }

  // Test candidate horizontal slabs (prioritize largest y-gaps first for widest clearance)
  const slabs = [];
  for (let i = 0; i < uniqueY.length - 1; i++) {
    const h = uniqueY[i + 1] - uniqueY[i];
    if (h > yEps) {
      slabs.push({ yMid: (uniqueY[i] + uniqueY[i + 1]) * 0.5, h });
    }
  }
  slabs.sort((a, b) => b.h - a.h);

  let bestProbe = null;
  let bestScore = -1;

  // Evaluate top 24 slabs, and keep scanning past slab 24 if no valid interior probe found yet
  for (let s = 0; s < slabs.length; s++) {
    if (s >= 24 && bestProbe !== null) break;
    const { yMid, h } = slabs[s];
    const xs = [];
    for (const ring of allRings) {
      const n = ring.length;
      for (let i = 0; i < n; i++) {
        const a = ring[i];
        const b = ring[(i + 1) % n];
        if ((a.y <= yMid && b.y > yMid) || (b.y <= yMid && a.y > yMid)) {
          const t = (yMid - a.y) / (b.y - a.y);
          xs.push(a.x + t * (b.x - a.x));
        }
      }
    }
    if (xs.length < 2) continue;
    xs.sort((a, b) => a - b);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const span = xs[k + 1] - xs[k];
      if (span <= xEps) continue;
      const score = Math.min(span, h) * 0.5 + span * 1e-3;
      if (score > bestScore) {
        bestScore = score;
        bestProbe = { x: (xs[k] + xs[k + 1]) * 0.5, y: yMid };
      }
    }
  }

  if (bestProbe) return bestProbe;

  // Fallback: midpoint of first ear-like interior chord
  let cx = 0;
  let cy = 0;
  for (const p of outerRing) {
    cx += p.x;
    cy += p.y;
  }
  return { x: cx / outerRing.length, y: cy / outerRing.length };
}

function buildArrangementAndClassify(ringsA, ringsB, op, opts = {}) {
  const allInputRings = [...ringsA, ...ringsB];
  if (allInputRings.length === 0) {
    return { rings: [], area: 0 };
  }

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const ring of allInputRings) {
    for (const p of ring) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
  }
  const rawDiag = Math.hypot(maxX - minX, maxY - minY);
  const snapTol = opts.snapTol !== undefined
    ? opts.snapTol
    : Math.max(1e-12, rawDiag * 1e-7);
  if (typeof snapTol !== 'number' || !Number.isFinite(snapTol) || snapTol < 0) {
    throw new RangeError(`Boolean snapTol must be finite >= 0, got ${snapTol}`);
  }
  const tol = Math.max(1e-15, snapTol);
  const minFaceArea = opts.minFaceArea !== undefined
    ? opts.minFaceArea
    : Math.max(1e-18, rawDiag * rawDiag * 1e-10);

  // 1. Extract all raw segments from both shapes
  const rawSegs = [];
  for (const ring of allInputRings) {
    const n = ring.length;
    for (let i = 0; i < n; i++) {
      const a = ring[i];
      const b = ring[(i + 1) % n];
      const len = Math.hypot(b.x - a.x, b.y - a.y);
      if (len <= tol * 0.25) continue;
      rawSegs.push({
        a,
        b,
        len,
        minX: Math.min(a.x, b.x),
        minY: Math.min(a.y, b.y),
        maxX: Math.max(a.x, b.x),
        maxY: Math.max(a.y, b.y),
        splits: [0, 1],
      });
    }
  }

  if (rawSegs.length === 0) {
    return { rings: [], area: 0 };
  }

  // 2. Pairwise segment-segment intersections (proper, T-junctions, collinear overlaps)
  const segCount = rawSegs.length;
  for (let i = 0; i < segCount; i++) {
    const s1 = rawSegs[i];
    const rx = s1.b.x - s1.a.x;
    const ry = s1.b.y - s1.a.y;
    const rLenSq = rx * rx + ry * ry;

    for (let j = i + 1; j < segCount; j++) {
      const s2 = rawSegs[j];
      if (
        s1.maxX + tol < s2.minX
        || s2.maxX + tol < s1.minX
        || s1.maxY + tol < s2.minY
        || s2.maxY + tol < s1.minY
      ) {
        continue;
      }

      const sx = s2.b.x - s2.a.x;
      const sy = s2.b.y - s2.a.y;
      const sLenSq = sx * sx + sy * sy;
      const denom = rx * sy - ry * sx;

      if (Math.abs(denom) > 1e-11 * s1.len * s2.len) {
        const qpx = s2.a.x - s1.a.x;
        const qpy = s2.a.y - s1.a.y;
        const t = (qpx * sy - qpy * sx) / denom;
        const u = (qpx * ry - qpy * rx) / denom;
        const epsT = tol / s1.len;
        const epsU = tol / s2.len;
        if (t >= -epsT && t <= 1 + epsT && u >= -epsU && u <= 1 + epsU) {
          const tc = clamp(t, 0, 1);
          const uc = clamp(u, 0, 1);
          if (tc > 1e-12 && tc < 1 - 1e-12) s1.splits.push(tc);
          if (uc > 1e-12 && uc < 1 - 1e-12) s2.splits.push(uc);
        }
      } else {
        // Parallel / near-collinear check
        const perpDist = Math.abs((s2.a.x - s1.a.x) * ry - (s2.a.y - s1.a.y) * rx) / s1.len;
        if (perpDist <= tol) {
          const t1 = ((s2.a.x - s1.a.x) * rx + (s2.a.y - s1.a.y) * ry) / rLenSq;
          const t2 = ((s2.b.x - s1.a.x) * rx + (s2.b.y - s1.a.y) * ry) / rLenSq;
          if (t1 > 1e-12 && t1 < 1 - 1e-12) s1.splits.push(t1);
          if (t2 > 1e-12 && t2 < 1 - 1e-12) s1.splits.push(t2);

          const u1 = ((s1.a.x - s2.a.x) * sx + (s1.a.y - s2.a.y) * sy) / sLenSq;
          const u2 = ((s1.b.x - s2.a.x) * sx + (s1.b.y - s2.a.y) * sy) / sLenSq;
          if (u1 > 1e-12 && u1 < 1 - 1e-12) s2.splits.push(u1);
          if (u2 > 1e-12 && u2 < 1 - 1e-12) s2.splits.push(u2);
        }
      }
    }
  }

  // 3. Split segments and cluster vertices within `tol` using a deterministic spatial hash grid
  const vertices = [];
  const cellSize = Math.max(tol * 2, 1e-15);
  const grid = new Map();

  const getOrCreateVertex = (px, py) => {
    const gx = Math.floor(px / cellSize);
    const gy = Math.floor(py / cellSize);
    let bestId = -1;
    let bestDistSq = tol * tol;

    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const key = `${gx + dx},${gy + dy}`;
        const bucket = grid.get(key);
        if (!bucket) continue;
        for (const vid of bucket) {
          const v = vertices[vid];
          const dSq = (v.x - px) * (v.x - px) + (v.y - py) * (v.y - py);
          if (dSq <= bestDistSq) {
            bestDistSq = dSq;
            bestId = vid;
          }
        }
      }
    }
    if (bestId !== -1) return bestId;

    const id = vertices.length;
    vertices.push({ x: normZero(px), y: normZero(py) });
    const key = `${gx},${gy}`;
    let bucket = grid.get(key);
    if (!bucket) {
      bucket = [];
      grid.set(key, bucket);
    }
    bucket.push(id);
    return id;
  };

  let undirectedEdgeMap = new Map();
  const addUndirectedEdge = (map, u, v) => {
    if (u === v) return;
    const lo = u < v ? u : v;
    const hi = u < v ? v : u;
    const key = `${lo},${hi}`;
    if (!map.has(key)) {
      map.set(key, [lo, hi]);
    }
  };

  for (const s of rawSegs) {
    s.splits.sort((a, b) => a - b);
    const uniqueT = [s.splits[0]];
    const tEps = Math.min(1e-9, (tol * 0.25) / s.len);
    for (let k = 1; k < s.splits.length; k++) {
      if (s.splits[k] - uniqueT[uniqueT.length - 1] > tEps) {
        uniqueT.push(s.splits[k]);
      }
    }
    if (uniqueT[uniqueT.length - 1] < 1 - tEps) {
      uniqueT.push(1);
    } else {
      uniqueT[uniqueT.length - 1] = 1;
    }

    let prevVid = getOrCreateVertex(s.a.x, s.a.y);
    for (let k = 1; k < uniqueT.length; k++) {
      const t = uniqueT[k];
      const px = t === 1 ? s.b.x : s.a.x + t * (s.b.x - s.a.x);
      const py = t === 1 ? s.b.y : s.a.y + t * (s.b.y - s.a.y);
      const currVid = getOrCreateVertex(px, py);
      addUndirectedEdge(undirectedEdgeMap, prevVid, currVid);
      prevVid = currVid;
    }
  }

  // Snap-rounding vertex-on-edge split pass (handles T-junctions & snap drift)
  const snapSplitTol = tol * 0.75;
  for (let pass = 0; pass < 3; pass++) {
    let splitAny = false;
    const nextMap = new Map();
    for (const [u, v] of undirectedEdgeMap.values()) {
      const pu = vertices[u];
      const pv = vertices[v];
      const dx = pv.x - pu.x;
      const dy = pv.y - pu.y;
      const lenSq = dx * dx + dy * dy;
      const len = Math.sqrt(lenSq);
      if (len <= tol * 0.25) continue;

      const minEx = Math.min(pu.x, pv.x) - snapSplitTol;
      const maxEx = Math.max(pu.x, pv.x) + snapSplitTol;
      const minEy = Math.min(pu.y, pv.y) - snapSplitTol;
      const maxEy = Math.max(pu.y, pv.y) + snapSplitTol;

      const hits = [];
      for (let w = 0; w < vertices.length; w++) {
        if (w === u || w === v) continue;
        const pw = vertices[w];
        if (pw.x < minEx || pw.x > maxEx || pw.y < minEy || pw.y > maxEy) continue;
        const t = ((pw.x - pu.x) * dx + (pw.y - pu.y) * dy) / lenSq;
        if (t <= 1e-9 || t >= 1 - 1e-9) continue;
        const fx = pu.x + t * dx;
        const fy = pu.y + t * dy;
        const d = Math.hypot(pw.x - fx, pw.y - fy);
        if (d <= snapSplitTol) {
          hits.push({ w, t });
        }
      }

      if (hits.length === 0) {
        addUndirectedEdge(nextMap, u, v);
      } else {
        splitAny = true;
        hits.sort((a, b) => a.t - b.t);
        let prev = u;
        for (const h of hits) {
          addUndirectedEdge(nextMap, prev, h.w);
          prev = h.w;
        }
        addUndirectedEdge(nextMap, prev, v);
      }
    }
    undirectedEdgeMap = nextMap;
    if (!splitAny) break;
  }

  // Prune dangling degree-1 vertices iteratively
  let edges = [...undirectedEdgeMap.values()];
  for (;;) {
    const deg = new Int32Array(vertices.length);
    for (const [u, v] of edges) {
      deg[u]++;
      deg[v]++;
    }
    const filtered = edges.filter(([u, v]) => deg[u] >= 2 && deg[v] >= 2);
    if (filtered.length === edges.length) break;
    edges = filtered;
    if (edges.length === 0) return { rings: [], area: 0 };
  }

  // 4. Build planar half-edge arrangement
  const halfEdges = [];
  const outgoing = Array.from({ length: vertices.length }, () => []);
  for (const [u, v] of edges) {
    const idFwd = halfEdges.length;
    const idRev = idFwd + 1;
    const pu = vertices[u];
    const pv = vertices[v];
    halfEdges.push({
      id: idFwd,
      u,
      v,
      twin: idRev,
      angle: Math.atan2(pv.y - pu.y, pv.x - pu.x),
      next: -1,
      cycleId: -1,
      faceId: -1,
    });
    halfEdges.push({
      id: idRev,
      u: v,
      v: u,
      twin: idFwd,
      angle: Math.atan2(pu.y - pv.y, pu.x - pv.x),
      next: -1,
      cycleId: -1,
      faceId: -1,
    });
    outgoing[u].push(idFwd);
    outgoing[v].push(idRev);
  }

  // Sort outgoing half-edges at each vertex by ascending angle in (-PI, PI]
  const outPos = new Int32Array(halfEdges.length);
  for (let vid = 0; vid < outgoing.length; vid++) {
    const list = outgoing[vid];
    if (list.length === 0) continue;
    list.sort((a, b) => halfEdges[a].angle - halfEdges[b].angle || a - b);
    for (let k = 0; k < list.length; k++) {
      outPos[list[k]] = k;
    }
  }

  // Link next(e): sharpest-left turn at destination vertex v
  for (let i = 0; i < halfEdges.length; i++) {
    const e = halfEdges[i];
    const list = outgoing[e.v];
    const twinIdx = outPos[e.twin];
    const nextIdx = (twinIdx - 1 + list.length) % list.length;
    e.next = list[nextIdx];
  }

  // 5. Trace all half-edge cycles
  const cycles = [];
  for (let i = 0; i < halfEdges.length; i++) {
    if (halfEdges[i].cycleId !== -1) continue;
    const cid = cycles.length;
    const heIds = [];
    const pts = [];
    let curr = i;
    let guard = 0;
    while (curr !== -1 && halfEdges[curr].cycleId === -1 && guard <= halfEdges.length) {
      halfEdges[curr].cycleId = cid;
      heIds.push(curr);
      pts.push(vertices[halfEdges[curr].u]);
      curr = halfEdges[curr].next;
      guard++;
    }
    const signedArea = pts.length >= 3 ? polygonSignedArea(pts) : 0;
    cycles.push({
      id: cid,
      heIds,
      pts,
      signedArea,
      absArea: Math.abs(signedArea),
    });
  }

  // 6. Build face hierarchy: positive-area cycles are bounded face outer boundaries;
  //    negative-area cycles attach as holes to their smallest enclosing positive face (or unbounded face -1)
  const boundedFaces = [];
  const cycleToFace = new Int32Array(cycles.length).fill(-1);

  for (const cyc of cycles) {
    if (cyc.signedArea > minFaceArea) {
      const fid = boundedFaces.length;
      boundedFaces.push({
        id: fid,
        outer: cyc,
        holes: [],
        keep: false,
      });
      cycleToFace[cyc.id] = fid;
    }
  }

  // Assign negative-area cycles to smallest enclosing bounded face
  const sortedBoundedByArea = boundedFaces.slice().sort((a, b) => a.outer.absArea - b.outer.absArea);
  for (const cyc of cycles) {
    if (cyc.signedArea >= -minFaceArea) continue;
    // Compute a point strictly inside cyc to handle holes even if touching outer boundary at a vertex
    const probe = computeFaceInteriorProbe(cyc.pts, []);
    for (const face of sortedBoundedByArea) {
      if (face.outer.absArea <= cyc.absArea + Math.max(minFaceArea, cyc.absArea * 1e-7)) continue;
      if (pointInPolygon(probe, face.outer.pts, { rule: 'evenodd' })) {
        face.holes.push(cyc);
        cycleToFace[cyc.id] = face.id;
        break;
      }
    }
  }

  // Tag every half-edge with its owning faceId (-1 = unbounded exterior)
  for (const he of halfEdges) {
    he.faceId = he.cycleId >= 0 ? cycleToFace[he.cycleId] : -1;
  }

  // 7. Classify each bounded face using guaranteed interior scanline probe
  for (const face of boundedFaces) {
    const holePts = face.holes.map((h) => h.pts);
    const probe = computeFaceInteriorProbe(face.outer.pts, holePts);
    const inA = ringsA.length > 0 && pointInPolygon(probe, ringsA, { rule: 'evenodd' });
    const inB = ringsB.length > 0 && pointInPolygon(probe, ringsB, { rule: 'evenodd' });

    if (op === 'union') face.keep = inA || inB;
    else if (op === 'intersection') face.keep = inA && inB;
    else if (op === 'difference') face.keep = inA && !inB;
    else if (op === 'exclusion') face.keep = inA !== inB;
  }

  // 8. Dissolve internal edges: keep directed half-edge iff face(e) is kept AND face(twin) is NOT kept
  const keptOut = Array.from({ length: vertices.length }, () => []);
  const keptSet = new Set();
  for (const he of halfEdges) {
    const myKept = he.faceId >= 0 && boundedFaces[he.faceId].keep;
    const twinFace = halfEdges[he.twin].faceId;
    const twinKept = twinFace >= 0 && boundedFaces[twinFace].keep;
    if (myKept && !twinKept) {
      keptSet.add(he.id);
      keptOut[he.u].push(he.id);
    }
  }

  if (keptSet.size === 0) {
    return { rings: [], area: 0 };
  }

  // Sort kept outgoing half-edges at each vertex by angle for clean pinch-vertex resolution
  for (const list of keptOut) {
    if (list.length > 1) {
      list.sort((a, b) => halfEdges[a].angle - halfEdges[b].angle || a - b);
    }
  }

  // 9. Stitch kept directed half-edges into maximal simple loops
  const used = new Set();
  const outRings = [];

  for (const startId of keptSet) {
    if (used.has(startId)) continue;
    const loopPts = [];
    let currId = startId;
    let guard = 0;

    while (!used.has(currId) && guard <= keptSet.size + 2) {
      used.add(currId);
      const he = halfEdges[currId];
      loopPts.push(vertices[he.u]);

      const candidates = keptOut[he.v].filter((cid) => !used.has(cid));
      if (candidates.length === 0) break;
      if (candidates.length === 1) {
        currId = candidates[0];
      } else {
        // Pinch vertex: sweep clockwise from twin angle (sharpest left turn keeping face on left)
        const twinAng = halfEdges[he.twin].angle;
        let bestCand = candidates[0];
        let bestDelta = Infinity;
        for (const cid of candidates) {
          let delta = twinAng - halfEdges[cid].angle;
          while (delta <= 0) delta += Math.PI * 2;
          while (delta > Math.PI * 2) delta -= Math.PI * 2;
          if (delta < bestDelta) {
            bestDelta = delta;
            bestCand = cid;
          }
        }
        currId = bestCand;
      }
      guard++;
    }

    const simplified = simplifyRing(loopPts, tol * 0.25);
    if (simplified.length >= 3) {
      const area = polygonSignedArea(simplified);
      if (Math.abs(area) > minFaceArea) {
        outRings.push(simplified);
      }
    }
  }

  // Sort output rings: outer positive-area rings first (descending absArea), then hole rings
  outRings.sort((a, b) => {
    const areaA = polygonSignedArea(a);
    const areaB = polygonSignedArea(b);
    const posA = areaA > 0 ? 0 : 1;
    const posB = areaB > 0 ? 0 : 1;
    if (posA !== posB) return posA - posB;
    return Math.abs(areaB) - Math.abs(areaA);
  });

  // Compute exact total area (sum of signed areas: positive outer + negative holes)
  let totalArea = 0;
  for (const r of outRings) {
    totalArea += polygonSignedArea(r);
  }

  return {
    rings: outRings,
    area: normZero(Math.max(0, totalArea)),
  };
}

function runBooleanOp(shapeA, shapeB, op, opts = {}) {
  if (opts !== null && opts !== undefined && (typeof opts !== 'object' || Array.isArray(opts))) {
    throw new TypeError(`${op} options must be a plain object`);
  }
  const safeOpts = opts ?? {};
  const ringsA = extractRingsFromShape(shapeA, safeOpts);
  const ringsB = extractRingsFromShape(shapeB, safeOpts);
  const { rings, area } = buildArrangementAndClassify(ringsA, ringsB, op, safeOpts);

  const segments = [];
  const subpathBreaks = [];
  const closedSubpaths = [];
  for (const ring of rings) {
    subpathBreaks.push(segments.length);
    closedSubpaths.push(true);
    segments.push(...ringToLinearSegments(ring, true));
  }

  const defaultStroke = safeOpts.stroke !== undefined
    ? safeOpts.stroke
    : (shapeA instanceof VectorPath ? shapeA.stroke : PALETTE.accentAmber);
  const defaultFill = safeOpts.fill !== undefined
    ? safeOpts.fill
    : (shapeA instanceof VectorPath && shapeA.fill ? shapeA.fill : PALETTE.accentAmberGlow);

  return new VectorPath({
    idPrefix: `bool_${op}`,
    ...safeOpts,
    x: safeOpts.x ?? 0,
    y: safeOpts.y ?? 0,
    rotation: safeOpts.rotation ?? 0,
    scaleX: safeOpts.scaleX ?? 1,
    scaleY: safeOpts.scaleY ?? 1,
    stroke: defaultStroke,
    strokeWidth: safeOpts.strokeWidth ?? (shapeA instanceof VectorPath ? shapeA.strokeWidth : 2),
    fill: defaultFill,
    fillOpacity: safeOpts.fillOpacity ?? (shapeA instanceof VectorPath ? shapeA.fillOpacity : 0.45),
    fillRule: safeOpts.fillRule ?? 'evenodd',
    segments,
    subpathBreaks,
    closedSubpaths,
    meta: {
      ...(safeOpts.meta || {}),
      booleanOp: op,
      booleanRings: rings.map((r) => r.map((p) => ({ x: p.x, y: p.y }))),
      booleanArea: area,
    },
  });
}

export function booleanUnion(shapeA, shapeB, opts = {}) {
  return runBooleanOp(shapeA, shapeB, 'union', opts);
}

export function booleanIntersection(shapeA, shapeB, opts = {}) {
  return runBooleanOp(shapeA, shapeB, 'intersection', opts);
}

export function booleanDifference(shapeA, shapeB, opts = {}) {
  return runBooleanOp(shapeA, shapeB, 'difference', opts);
}

export function booleanExclusion(shapeA, shapeB, opts = {}) {
  return runBooleanOp(shapeA, shapeB, 'exclusion', opts);
}

/**
 * Subtract one or more hole shapes from `mainShape` cleanly via `booleanDifference`.
 * Returns a multi-subpath `VectorPath` (works with both `Cutout(...)` and `new Cutout(...)`).
 */
export function Cutout(mainShape, holes, opts = {}) {
  if (!mainShape) {
    throw new TypeError('Cutout requires a mainShape');
  }
  const rawHoleList = Array.isArray(holes) && !isSingleRingInput(holes)
    ? holes
    : (holes !== null && holes !== undefined ? [holes] : []);
  const holeList = rawHoleList.filter(Boolean);
  if (holeList.length === 0) {
    const res = booleanUnion(mainShape, [], opts);
    if (res.meta) {
      res.meta.booleanOp = 'cutout';
    }
    return res;
  }
  let current = mainShape;
  for (let i = 0; i < holeList.length; i++) {
    const hole = holeList[i];
    const isLast = i === holeList.length - 1;
    current = booleanDifference(current, hole, isLast ? opts : {
      snapTol: opts?.snapTol,
      minFaceArea: opts?.minFaceArea,
      samplesPerSegment: opts?.samplesPerSegment,
      applyTransform: opts?.applyTransform,
      stroke: opts?.stroke,
      fill: opts?.fill,
      fillOpacity: opts?.fillOpacity,
      strokeWidth: opts?.strokeWidth,
    });
  }
  if (current.meta) {
    current.meta.booleanOp = 'cutout';
  }
  return current;
}

// ============================================================================
// 4. Extended Pure Geometry Solvers (ADR-041 / W9-M5)
// ============================================================================

function parseCircle(circle, label = 'circle') {
  if (!circle || typeof circle !== 'object' || Array.isArray(circle)) {
    throw new TypeError(`${label} must be { cx, cy, r } or { center, radius }`);
  }
  let cx;
  let cy;
  if (circle.center !== undefined && circle.center !== null) {
    const c = parsePoint(circle.center, `${label}.center`);
    cx = c.x;
    cy = c.y;
  } else {
    cx = circle.cx ?? circle.x;
    cy = circle.cy ?? circle.y;
  }
  const r = circle.r ?? circle.radius;
  if (typeof cx !== 'number' || !Number.isFinite(cx) || typeof cy !== 'number' || !Number.isFinite(cy)) {
    throw new RangeError(`${label} center must be finite numbers, got (${cx}, ${cy})`);
  }
  if (typeof r !== 'number' || !Number.isFinite(r) || r <= 0) {
    throw new RangeError(`${label} radius must be a positive finite number, got ${r}`);
  }
  return { cx: normZero(cx), cy: normZero(cy), r: normZero(r) };
}

function circleToBezierSegments(cx, cy, r, arcCount = 8) {
  const step = (Math.PI * 2) / arcCount;
  const k = (4 / 3) * Math.tan(step * 0.25);
  const segs = [];
  for (let i = 0; i < arcCount; i++) {
    const a0 = i * step;
    const a1 = (i + 1) * step;
    const cos0 = Math.cos(a0);
    const sin0 = Math.sin(a0);
    const cos1 = Math.cos(a1);
    const sin1 = Math.sin(a1);
    const p0 = { x: normZero(cx + r * cos0), y: normZero(cy + r * sin0) };
    const p3 = { x: normZero(cx + r * cos1), y: normZero(cy + r * sin1) };
    const c1 = { x: normZero(p0.x - k * r * sin0), y: normZero(p0.y + k * r * cos0) };
    const c2 = { x: normZero(p3.x + k * r * sin1), y: normZero(p3.y - k * r * cos1) };
    segs.push([p0, c1, c2, p3]);
  }
  return segs;
}

/**
 * Andrew's monotone chain O(n log n) 2D convex hull returning CCW extreme vertices.
 * Throws RangeError if fewer than 3 non-collinear points exist.
 */
export function computeConvexHull(points) {
  if (!Array.isArray(points)) {
    throw new TypeError('computeConvexHull requires an array of points');
  }
  if (points.length < 3) {
    throw new RangeError(`computeConvexHull requires at least 3 points, got ${points.length}`);
  }

  const parsed = points.map((p, i) => parsePoint(p, `computeConvexHull[${i}]`));
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of parsed) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  const span = Math.max(maxX - minX, maxY - minY);
  if (!(span > 0)) {
    throw new RangeError('computeConvexHull: points are collinear or degenerate');
  }
  const dedupTol = 1e-12 * span;
  const crossTol = 1e-12 * span * span;
  const areaTol = 1e-12 * span * span;

  parsed.sort((a, b) => (a.x !== b.x ? a.x - b.x : a.y - b.y));

  // Scale-invariant deduplication
  const uniq = [];
  for (const p of parsed) {
    if (uniq.length === 0 || Math.hypot(p.x - uniq[uniq.length - 1].x, p.y - uniq[uniq.length - 1].y) > dedupTol) {
      uniq.push(p);
    }
  }
  if (uniq.length < 3) {
    throw new RangeError('computeConvexHull requires at least 3 distinct non-collinear points');
  }

  const cross = (o, a, b) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);

  const lower = [];
  for (const p of uniq) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= crossTol) {
      lower.pop();
    }
    lower.push(p);
  }

  const upper = [];
  for (let i = uniq.length - 1; i >= 0; i--) {
    const p = uniq[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= crossTol) {
      upper.pop();
    }
    upper.push(p);
  }

  lower.pop();
  upper.pop();
  const hull = lower.concat(upper);

  if (hull.length < 3 || Math.abs(polygonSignedArea(hull)) <= areaTol) {
    throw new RangeError('computeConvexHull: points are collinear or degenerate');
  }
  return hull.map((p) => ({ x: normZero(p.x), y: normZero(p.y) }));
}

/**
 * Exact intersection(s) between a circle and a line (or segment when `segmentOnly: true`).
 * Returns [], [pt], or [pt1, pt2] deterministically sorted along ray p1 -> p2.
 */
export function computeCircleLineIntersection(circle, p1, p2, opts = {}) {
  if (opts !== null && opts !== undefined && (typeof opts !== 'object' || Array.isArray(opts))) {
    throw new TypeError('computeCircleLineIntersection options must be a plain object');
  }
  const safeOpts = opts ?? {};
  const segmentOnly = Boolean(safeOpts.segmentOnly ?? false);

  const c = parseCircle(circle, 'computeCircleLineIntersection(circle)');
  const a = parsePoint(p1, 'computeCircleLineIntersection(p1)');
  const b = parsePoint(p2, 'computeCircleLineIntersection(p2)');

  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  if (len <= 1e-12 * Math.min(1, c.r) || len === 0) {
    throw new RangeError('computeCircleLineIntersection: p1 and p2 must be distinct points');
  }

  const ux = dx / len;
  const uy = dy / len;
  const fx = a.x - c.cx;
  const fy = a.y - c.cy;
  const sMid = -(fx * ux + fy * uy);
  const relQx = fx + sMid * ux;
  const relQy = fy + sMid * uy;
  const dist = Math.hypot(relQx, relQy);
  const linTol = 1e-9 * c.r;

  if (dist > c.r + linTol) {
    return [];
  }

  const segTol = 1e-9;
  const inRange = (t) => (!segmentOnly || (t >= -segTol && t <= 1 + segTol));
  const tMid = sMid / len;

  if (Math.abs(c.r - dist) <= linTol) {
    return inRange(tMid) ? [{ x: normZero(c.cx + relQx), y: normZero(c.cy + relQy) }] : [];
  }

  const ratio = dist / c.r;
  const ds = c.r * Math.sqrt(Math.max(0, (1 - ratio) * (1 + ratio)));
  const dt = ds / len;
  const candidates = [
    { t: tMid - dt, x: c.cx + (relQx - ds * ux), y: c.cy + (relQy - ds * uy) },
    { t: tMid + dt, x: c.cx + (relQx + ds * ux), y: c.cy + (relQy + ds * uy) },
  ]; // guaranteed sorted ascending along p1 -> p2
  const out = [];
  for (const cand of candidates) {
    if (inRange(cand.t)) {
      out.push({ x: normZero(cand.x), y: normZero(cand.y) });
    }
  }
  return out;
}

/**
 * Exact intersection(s) between two circles.
 * Returns [], [pt], or [pt1, pt2] deterministically sorted by (x, y).
 * Throws RangeError if circles are identical (infinitely many intersections).
 */
export function computeCircleCircleIntersection(c1, c2) {
  const a = parseCircle(c1, 'computeCircleCircleIntersection(c1)');
  const b = parseCircle(c2, 'computeCircleCircleIntersection(c2)');

  const dx = b.cx - a.cx;
  const dy = b.cy - a.cy;
  const d = Math.hypot(dx, dy);
  const scale = Math.max(a.r, b.r, d);
  const tol = 1e-9 * scale;

  if (d <= 1e-12 * scale) {
    if (Math.abs(a.r - b.r) <= tol) {
      throw new RangeError('computeCircleCircleIntersection: circles are identical (infinitely many intersections)');
    }
    return [];
  }

  if (d > a.r + b.r + tol || d < Math.abs(a.r - b.r) - tol) {
    return [];
  }

  const ux = dx / d;
  const uy = dy / d;
  // Anchor chord midpoint from the smaller circle to prevent catastrophic cancellation when r1 >> r2,
  // and divide by d before squaring to prevent underflow/overflow at extreme radii.
  let px;
  let py;
  if (a.r <= b.r) {
    const distA = 0.5 * ((a.r / d) * a.r + ((d - b.r) / d) * (d + b.r));
    px = a.cx + distA * ux;
    py = a.cy + distA * uy;
  } else {
    const distB = 0.5 * ((b.r / d) * b.r + ((d - a.r) / d) * (d + a.r));
    px = b.cx - distB * ux;
    py = b.cy - distB * uy;
  }

  // Scale-normalized Heron height with cancel-free parenthesization (R >= r)
  const R = Math.max(a.r, b.r);
  const r = Math.min(a.r, b.r);
  const s1 = ((R + d) + r) / scale;
  const s2 = ((R - d) + r) / scale;
  const s3 = ((d - r) + R) / scale;
  const s4 = ((d - R) + r) / scale;
  const heronProd = s1 * s2 * s3 * s4;
  const h = heronProd > 0 ? (0.5 * scale * (scale / d)) * Math.sqrt(heronProd) : 0;
  if (h <= 1e-9 * r) {
    return [{ x: normZero(px), y: normZero(py) }];
  }

  const pts = [
    { x: normZero(px - h * uy), y: normZero(py + h * ux) },
    { x: normZero(px + h * uy), y: normZero(py - h * ux) },
  ];
  const sortTol = 1e-12 * scale;
  pts.sort((p, q) => (Math.abs(p.x - q.x) > sortTol ? p.x - q.x : p.y - q.y));
  return pts;
}

/**
 * Exact 2D point reflection across a center point (if `lineEnd == null`),
 * across axis `'x'` / `'y'`, or across the infinite line through `(axisOrLineStart, lineEnd)`.
 */
export function reflectPoint(point, axisOrLineStart, lineEnd = null) {
  const p = parsePoint(point, 'reflectPoint(point)');
  if (lineEnd === null || lineEnd === undefined) {
    if (typeof axisOrLineStart === 'string') {
      const axis = axisOrLineStart.trim().toLowerCase();
      if (axis === 'x') return { x: normZero(p.x), y: normZero(-p.y) };
      if (axis === 'y') return { x: normZero(-p.x), y: normZero(p.y) };
      throw new RangeError(`reflectPoint axis must be 'x' or 'y', got "${axisOrLineStart}"`);
    }
    const c = parsePoint(axisOrLineStart, 'reflectPoint(center)');
    return { x: normZero(2 * c.x - p.x), y: normZero(2 * c.y - p.y) };
  }

  const lA = parsePoint(axisOrLineStart, 'reflectPoint(lineStart)');
  const lB = parsePoint(lineEnd, 'reflectPoint(lineEnd)');
  if (Math.hypot(lB.x - lA.x, lB.y - lA.y) <= EPS) {
    throw new RangeError('reflectPoint: lineStart and lineEnd must be distinct points');
  }
  const foot = computePerpendicularFoot(p, lA, lB);
  return {
    x: normZero(2 * foot.x - p.x),
    y: normZero(2 * foot.y - p.y),
  };
}

// ============================================================================
// 5. Polygon, ConvexHull, Circumcircle & Incircle Mobjects (ADR-041 / W9-M5)
// ============================================================================

function extractStyleOptsForCopy(vp) {
  return {
    x: vp.x,
    y: vp.y,
    scaleX: vp.scaleX,
    scaleY: vp.scaleY,
    rotation: vp.rotation,
    opacity: vp.opacity,
    visible: vp.visible,
    parallax: vp.parallax,
    zIndex: vp.zIndex,
    overlay: vp.overlay,
    fpsStep: vp.fpsStep,
    fpsPhase: vp.fpsPhase,
    clipRect: vp.clipRect ? deepClone(vp.clipRect) : null,
    clipShape: vp.clipShape ? deepClone(vp.clipShape) : null,
    meta: vp.meta ? deepClone(vp.meta) : {},
    glowColor: vp.glowColor,
    glowBlur: vp.glowBlur,
    blendMode: vp.blendMode,
    stroke: vp.stroke && typeof vp.stroke === 'object' ? deepClone(vp.stroke) : vp.stroke,
    fill: vp.fill && typeof vp.fill === 'object' ? deepClone(vp.fill) : vp.fill,
    fillRule: vp.fillRule,
    fillOpacity: vp.fillOpacity,
    strokeOpacity: vp.strokeOpacity,
    fillDuringDraw: vp.fillDuringDraw,
    strokeWidth: vp.strokeWidth,
    lineCap: vp.lineCap,
    lineJoin: vp.lineJoin,
    lineDash: [...vp.lineDash],
    lineDashOffset: vp.lineDashOffset,
    drawStart: vp.drawStart,
    drawEnd: vp.drawEnd,
    drawProgress: vp.drawProgress,
    byArcLength: vp.byArcLength,
  };
}

function extractNodeOrPoints(pointsOrNodes, refParent = null) {
  if (!Array.isArray(pointsOrNodes)) {
    throw new TypeError('ConvexHull requires an array of points or Node instances');
  }
  let invRef = null;
  if (refParent && typeof refParent.getWorldMatrix === 'function') {
    invRef = invertMatrix(refParent.getWorldMatrix());
    if (!invRef) {
      throw new RangeError('ConvexHull opts.parent has a singular world transform matrix');
    }
  }
  return pointsOrNodes.map((item, i) => {
    if (item instanceof Node) {
      if (refParent && item.parent === refParent) {
        return { x: normZero(item.x), y: normZero(item.y) };
      }
      const wp = item.getWorldPosition();
      if (invRef) {
        const lp = transformPoint(invRef, wp.x, wp.y);
        return { x: normZero(lp.x), y: normZero(lp.y) };
      }
      return { x: normZero(wp.x), y: normZero(wp.y) };
    }
    return parsePoint(item, `ConvexHull[${i}]`);
  });
}

export class Polygon extends VectorPath {
  constructor(vertices, opts = {}) {
    let rawVerts = vertices;
    let rawOpts = opts;
    if (vertices && !Array.isArray(vertices) && typeof vertices === 'object' && Array.isArray(vertices.vertices)) {
      rawVerts = vertices.vertices;
      rawOpts = vertices;
    }
    if (!Array.isArray(rawVerts) || rawVerts.length < 3) {
      throw new RangeError(`Polygon requires an array of at least 3 vertices, got ${Array.isArray(rawVerts) ? rawVerts.length : typeof rawVerts}`);
    }
    if (rawOpts !== null && rawOpts !== undefined && (typeof rawOpts !== 'object' || Array.isArray(rawOpts))) {
      throw new TypeError('Polygon options must be a plain object');
    }
    const safeOpts = rawOpts ?? {};
    const verts = rawVerts.map((v, i) => parsePoint(v, `Polygon.vertices[${i}]`));

    super({
      idPrefix: 'polygon',
      ...safeOpts,
      stroke: safeOpts.stroke !== undefined ? safeOpts.stroke : PALETTE.inkPure,
      strokeWidth: safeOpts.strokeWidth ?? 2.2,
      fill: safeOpts.fill ?? null,
      segments: ringToLinearSegments(verts, true),
      subpathBreaks: [0],
      closedSubpaths: [true],
    });
    this._vertices = verts;
  }

  getVertices() {
    return this._vertices.map((p) => ({ x: p.x, y: p.y }));
  }

  setVertices(vertices) {
    if (!Array.isArray(vertices) || vertices.length < 3) {
      throw new RangeError('Polygon.setVertices requires an array of at least 3 vertices');
    }
    const verts = vertices.map((v, i) => parsePoint(v, `Polygon.setVertices[${i}]`));
    this._vertices = verts;
    this.segments = ringToLinearSegments(verts, true);
    this.subpathBreaks = [0];
    this.closedSubpaths = [true];
    this._morphAlignedA = null;
    this._morphAlignedB = null;
    return this;
  }

  getArea() {
    return normZero(Math.abs(polygonSignedArea(this._vertices)));
  }

  getPerimeter() {
    const v = this._vertices;
    let perim = 0;
    for (let i = 0; i < v.length; i++) {
      const next = v[(i + 1) % v.length];
      perim += Math.hypot(next.x - v[i].x, next.y - v[i].y);
    }
    return normZero(perim);
  }

  getCentroid() {
    const v = this._vertices;
    const n = v.length;
    let twiceArea = 0;
    let cx = 0;
    let cy = 0;
    for (let i = 0; i < n; i++) {
      const a = v[i];
      const b = v[(i + 1) % n];
      const cross = a.x * b.y - b.x * a.y;
      twiceArea += cross;
      cx += (a.x + b.x) * cross;
      cy += (a.y + b.y) * cross;
    }
    if (Math.abs(twiceArea) <= 1e-10) {
      let sx = 0;
      let sy = 0;
      for (const p of v) {
        sx += p.x;
        sy += p.y;
      }
      return { x: normZero(sx / n), y: normZero(sy / n) };
    }
    return {
      x: normZero(cx / (3 * twiceArea)),
      y: normZero(cy / (3 * twiceArea)),
    };
  }

  isConvex() {
    const v = this._vertices;
    const n = v.length;
    if (n < 3) return false;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const p of v) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
    const span = Math.max(maxX - minX, maxY - minY);
    if (!(span > 0) || Math.abs(polygonSignedArea(v)) <= 1e-12 * span * span) return false;

    // Collapse consecutive duplicate vertices (including wrap-around) so zero-length edges never drop a corner turn
    const dupTol = 1e-12 * span;
    const pts = [];
    for (let i = 0; i < n; i++) {
      const p = v[i];
      if (pts.length === 0 || Math.hypot(p.x - pts[pts.length - 1].x, p.y - pts[pts.length - 1].y) > dupTol) {
        pts.push(p);
      }
    }
    while (pts.length > 1 && Math.hypot(pts[0].x - pts[pts.length - 1].x, pts[0].y - pts[pts.length - 1].y) <= dupTol) {
      pts.pop();
    }
    const m = pts.length;
    if (m < 3) return false;

    let sign = 0;
    let totalAngle = 0;
    for (let i = 0; i < m; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % m];
      const c = pts[(i + 2) % m];
      const e1x = b.x - a.x;
      const e1y = b.y - a.y;
      const e2x = c.x - b.x;
      const e2y = c.y - b.y;
      const l1 = Math.hypot(e1x, e1y);
      const l2 = Math.hypot(e2x, e2y);
      if (l1 <= dupTol || l2 <= dupTol) continue;
      const cross = e1x * e2y - e1y * e2x;
      const dot = e1x * e2x + e1y * e2y;
      if (Math.abs(cross) > 1e-9 * l1 * l2) {
        const s = cross > 0 ? 1 : -1;
        if (sign === 0) sign = s;
        else if (s !== sign) return false;
      } else if (dot < 0) {
        return false;
      }
      totalAngle += Math.atan2(cross, dot);
    }
    return sign !== 0 && Math.abs(Math.abs(totalAngle) - 2 * Math.PI) < 1e-4;
  }

  copy(opts = {}) {
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    const { deep, copyUpdaters, cloneSignals, id, ...ctorOverrides } = safeOpts;
    const cloned = new Polygon(this.getVertices(), {
      ...extractStyleOptsForCopy(this),
      ...ctorOverrides,
    });
    return this._finalizeCopy(cloned, { deep, copyUpdaters, cloneSignals, id });
  }
}

function resolveHullRefParent(pointsOrNodes, opts = {}, fallbackParent = null) {
  if (opts.worldSpace === true) return null;
  if (opts.parent !== undefined && opts.parent !== null) {
    if (!(opts.parent instanceof Node)) {
      throw new TypeError(`ConvexHull opts.parent must be a Node instance, got ${typeof opts.parent}`);
    }
    return opts.parent;
  }
  if (fallbackParent) return fallbackParent;
  if (Array.isArray(pointsOrNodes) && pointsOrNodes.length > 0 && pointsOrNodes[0] instanceof Node) {
    const firstParent = pointsOrNodes[0].parent;
    if (firstParent && pointsOrNodes.every((item) => item instanceof Node && item.parent === firstParent)) {
      return firstParent;
    }
  }
  return null;
}

export class ConvexHull extends Polygon {
  constructor(pointsOrNodes, opts = {}) {
    if (opts !== null && opts !== undefined && (typeof opts !== 'object' || Array.isArray(opts))) {
      throw new TypeError('ConvexHull options must be a plain object');
    }
    const safeOpts = opts ?? {};
    const { parent: _optParent, worldSpace: _optWorldSpace, ...restOpts } = safeOpts;
    const refParent = resolveHullRefParent(pointsOrNodes, safeOpts, null);
    const pts = extractNodeOrPoints(pointsOrNodes, refParent);
    const hull = computeConvexHull(pts);
    super(hull, {
      idPrefix: 'convex_hull',
      stroke: restOpts.stroke !== undefined ? restOpts.stroke : PALETTE.accentSlate,
      fill: restOpts.fill !== undefined ? restOpts.fill : PALETTE.accentSlateGlow,
      fillOpacity: restOpts.fillOpacity ?? 0.2,
      ...restOpts,
    });
  }

  updateFromPoints(pointsOrNodes, opts = {}) {
    if (opts !== null && opts !== undefined && (typeof opts !== 'object' || Array.isArray(opts))) {
      throw new TypeError('ConvexHull.updateFromPoints options must be a plain object');
    }
    const safeOpts = opts ?? {};
    const refParent = resolveHullRefParent(pointsOrNodes, safeOpts, this.parent);
    const pts = extractNodeOrPoints(pointsOrNodes, refParent);
    const hull = computeConvexHull(pts);
    return this.setVertices(hull);
  }

  copy(opts = {}) {
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    const { deep, copyUpdaters, cloneSignals, id, ...ctorOverrides } = safeOpts;
    const cloned = new ConvexHull(this.getVertices(), {
      ...extractStyleOptsForCopy(this),
      ...ctorOverrides,
    });
    return this._finalizeCopy(cloned, { deep, copyUpdaters, cloneSignals, id });
  }
}

export class Circumcircle extends VectorPath {
  constructor(p1, p2, p3, opts = {}) {
    if (opts !== null && opts !== undefined && (typeof opts !== 'object' || Array.isArray(opts))) {
      throw new TypeError('Circumcircle options must be a plain object');
    }
    const safeOpts = opts ?? {};
    const a = parsePoint(p1, 'Circumcircle(p1)');
    const b = parsePoint(p2, 'Circumcircle(p2)');
    const c = parsePoint(p3, 'Circumcircle(p3)');
    const cc = computeCircumcircle(a, b, c);
    const segments = circleToBezierSegments(cc.cx, cc.cy, cc.r);

    super({
      idPrefix: 'circumcircle',
      ...safeOpts,
      stroke: safeOpts.stroke !== undefined ? safeOpts.stroke : PALETTE.accentSlate,
      strokeWidth: safeOpts.strokeWidth ?? 2,
      fill: safeOpts.fill ?? null,
      segments,
      subpathBreaks: [0],
      closedSubpaths: [true],
    });
    this.center = { x: cc.cx, y: cc.cy };
    this.radius = cc.r;
    this._p1 = a;
    this._p2 = b;
    this._p3 = c;
  }

  getCenterPoint() {
    return { x: this.center.x, y: this.center.y };
  }

  setPoints(p1, p2, p3) {
    const a = parsePoint(p1, 'Circumcircle.setPoints(p1)');
    const b = parsePoint(p2, 'Circumcircle.setPoints(p2)');
    const c = parsePoint(p3, 'Circumcircle.setPoints(p3)');
    const cc = computeCircumcircle(a, b, c);
    this.center = { x: cc.cx, y: cc.cy };
    this.radius = cc.r;
    this._p1 = a;
    this._p2 = b;
    this._p3 = c;
    this.segments = circleToBezierSegments(cc.cx, cc.cy, cc.r);
    this.subpathBreaks = [0];
    this.closedSubpaths = [true];
    this._morphAlignedA = null;
    this._morphAlignedB = null;
    return this;
  }

  copy(opts = {}) {
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    const { deep, copyUpdaters, cloneSignals, id, ...ctorOverrides } = safeOpts;
    const cloned = new Circumcircle(this._p1, this._p2, this._p3, {
      ...extractStyleOptsForCopy(this),
      ...ctorOverrides,
    });
    return this._finalizeCopy(cloned, { deep, copyUpdaters, cloneSignals, id });
  }
}

export class Incircle extends VectorPath {
  constructor(p1, p2, p3, opts = {}) {
    if (opts !== null && opts !== undefined && (typeof opts !== 'object' || Array.isArray(opts))) {
      throw new TypeError('Incircle options must be a plain object');
    }
    const safeOpts = opts ?? {};
    const a = parsePoint(p1, 'Incircle(p1)');
    const b = parsePoint(p2, 'Incircle(p2)');
    const c = parsePoint(p3, 'Incircle(p3)');
    const ic = computeIncircle(a, b, c);
    const segments = circleToBezierSegments(ic.cx, ic.cy, ic.r);

    super({
      idPrefix: 'incircle',
      ...safeOpts,
      stroke: safeOpts.stroke !== undefined ? safeOpts.stroke : PALETTE.accentAmber,
      strokeWidth: safeOpts.strokeWidth ?? 2,
      fill: safeOpts.fill ?? null,
      segments,
      subpathBreaks: [0],
      closedSubpaths: [true],
    });
    this.center = { x: ic.cx, y: ic.cy };
    this.radius = ic.r;
    this._p1 = a;
    this._p2 = b;
    this._p3 = c;
  }

  getCenterPoint() {
    return { x: this.center.x, y: this.center.y };
  }

  setPoints(p1, p2, p3) {
    const a = parsePoint(p1, 'Incircle.setPoints(p1)');
    const b = parsePoint(p2, 'Incircle.setPoints(p2)');
    const c = parsePoint(p3, 'Incircle.setPoints(p3)');
    const ic = computeIncircle(a, b, c);
    this.center = { x: ic.cx, y: ic.cy };
    this.radius = ic.r;
    this._p1 = a;
    this._p2 = b;
    this._p3 = c;
    this.segments = circleToBezierSegments(ic.cx, ic.cy, ic.r);
    this.subpathBreaks = [0];
    this.closedSubpaths = [true];
    this._morphAlignedA = null;
    this._morphAlignedB = null;
    return this;
  }

  copy(opts = {}) {
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    const { deep, copyUpdaters, cloneSignals, id, ...ctorOverrides } = safeOpts;
    const cloned = new Incircle(this._p1, this._p2, this._p3, {
      ...extractStyleOptsForCopy(this),
      ...ctorOverrides,
    });
    return this._finalizeCopy(cloned, { deep, copyUpdaters, cloneSignals, id });
  }
}

// ============================================================================
// 6. Declarative Seek-Invariant Geometry Updaters (ADR-041 / W9-M5)
// ============================================================================

function assertNodeArg(node, fnName, argName) {
  if (!(node instanceof Node)) {
    throw new TypeError(`${fnName} "${argName}" must be a Node instance, got ${node === null ? 'null' : typeof node}`);
  }
}

function assertAnchorArg(anchor, label) {
  if (anchor instanceof Node) return;
  parsePoint(anchor, label);
}

function readAnchorInParentSpace(anchor, targetNode, label) {
  if (anchor instanceof Node) {
    if (anchor.parent === targetNode.parent) {
      return { x: normZero(anchor.x), y: normZero(anchor.y) };
    }
    const wp = anchor.getWorldPosition();
    if (targetNode.parent && typeof targetNode.parent.getWorldMatrix === 'function') {
      const inv = invertMatrix(targetNode.parent.getWorldMatrix());
      if (!inv) return null;
      const lp = transformPoint(inv, wp.x, wp.y);
      return { x: normZero(lp.x), y: normZero(lp.y) };
    }
    return { x: normZero(wp.x), y: normZero(wp.y) };
  }
  return parsePoint(anchor, label);
}

function readAnchorInWorldSpace(anchor, targetNode, label) {
  if (anchor instanceof Node) {
    const wp = anchor.getWorldPosition();
    return { x: normZero(wp.x), y: normZero(wp.y) };
  }
  const pt = parsePoint(anchor, label);
  if (targetNode.parent && typeof targetNode.parent.getWorldMatrix === 'function') {
    const wp = transformPoint(targetNode.parent.getWorldMatrix(), pt.x, pt.y);
    return { x: normZero(wp.x), y: normZero(wp.y) };
  }
  return pt;
}

function readAnchorInNodeLocalSpace(anchor, targetNode, label) {
  const parentPt = readAnchorInParentSpace(anchor, targetNode, label);
  if (!parentPt) return null;
  if (
    targetNode.x === 0
    && targetNode.y === 0
    && targetNode.rotation === 0
    && targetNode.scaleX === 1
    && targetNode.scaleY === 1
  ) {
    return parentPt;
  }
  const invLocal = invertMatrix(targetNode.getLocalMatrix());
  if (!invLocal) return null;
  const lp = transformPoint(invLocal, parentPt.x, parentPt.y);
  return { x: normZero(lp.x), y: normZero(lp.y) };
}

function isNodeResetByTimeline(node, timeline) {
  if (!timeline || !node || !node._initialState) return false;
  if (timeline._targets && timeline._targets.has(node)) return true;
  if (timeline._rootNodes) {
    let cur = node;
    while (cur) {
      if (timeline._rootNodes.has(cur)) return true;
      cur = cur.parent;
    }
  }
  return false;
}

function createDegeneracyVisibilityTracker(targetNode) {
  let hiddenByDegeneracy = false;
  return {
    hide(isInitialImmediate = false) {
      if (targetNode.visible !== false) {
        targetNode.visible = false;
        hiddenByDegeneracy = true;
        if (isInitialImmediate) {
          targetNode._degeneracyHiddenVisible = true;
        }
      }
    },
    restore(timeline) {
      if (targetNode._degeneracyHiddenVisible) {
        delete targetNode._degeneracyHiddenVisible;
      }
      if (isNodeResetByTimeline(targetNode, timeline)) {
        // Timeline already restored true initial visibility and applied any tl.set/tl.to/tl.action ops for this frame.
        hiddenByDegeneracy = false;
        return;
      }
      if (hiddenByDegeneracy) {
        targetNode.visible = true;
        hiddenByDegeneracy = false;
      }
    },
    cleanup() {
      if (targetNode._degeneracyHiddenVisible) {
        delete targetNode._degeneracyHiddenVisible;
      }
    },
  };
}

function resolveUpdaterOptions(opts, fnName) {
  if (opts !== null && opts !== undefined && (typeof opts !== 'object' || Array.isArray(opts))) {
    throw new TypeError(`${fnName} options must be a plain object`);
  }
  const safeOpts = opts ?? {};
  const priority = safeOpts.priority ?? 50;
  if (typeof priority !== 'number' || !Number.isFinite(priority)) {
    throw new RangeError(`${fnName} priority must be a finite number, got ${priority}`);
  }
  return {
    priority,
    immediate: safeOpts.immediate !== false,
    id: safeOpts.id ?? null,
    segmentOnly: Boolean(safeOpts.segmentOnly ?? false),
    t: safeOpts.t ?? 0.5,
  };
}

/**
 * Bind `targetNode` to stay at the midpoint of `(nodeA, nodeB)` on every frame evaluation.
 */
export function bindMidpoint(targetNode, nodeA, nodeB, opts = {}) {
  assertNodeArg(targetNode, 'bindMidpoint', 'targetNode');
  assertAnchorArg(nodeA, 'bindMidpoint(nodeA)');
  assertAnchorArg(nodeB, 'bindMidpoint(nodeB)');
  const cfg = resolveUpdaterOptions(opts, 'bindMidpoint');
  if (typeof cfg.t !== 'number' || !Number.isFinite(cfg.t)) {
    throw new RangeError(`bindMidpoint t must be finite, got ${cfg.t}`);
  }

  const updater = () => {
    const a = readAnchorInParentSpace(nodeA, targetNode, 'bindMidpoint(nodeA)');
    const b = readAnchorInParentSpace(nodeB, targetNode, 'bindMidpoint(nodeB)');
    if (!a || !b) return;
    targetNode.x = normZero(lerp(a.x, b.x, cfg.t));
    targetNode.y = normZero(lerp(a.y, b.y, cfg.t));
  };

  targetNode.addUpdater(updater, { priority: cfg.priority, id: cfg.id });
  if (cfg.immediate) updater();

  return {
    updater,
    stop() {
      targetNode.removeUpdater(updater);
    },
  };
}

/**
 * Bind `targetNode` to stay at the perpendicular foot of `pointNode` onto line `(lineA, lineB)`.
 * Computes perpendicularity in world space (preserving right angles under non-uniform parent scale),
 * gracefully hides `targetNode` when `lineA === lineB`, and restores visibility when non-degenerate.
 */
export function bindPerpendicularFoot(targetNode, pointNode, lineA, lineB, opts = {}) {
  assertNodeArg(targetNode, 'bindPerpendicularFoot', 'targetNode');
  assertAnchorArg(pointNode, 'bindPerpendicularFoot(pointNode)');
  assertAnchorArg(lineA, 'bindPerpendicularFoot(lineA)');
  assertAnchorArg(lineB, 'bindPerpendicularFoot(lineB)');
  const cfg = resolveUpdaterOptions(opts, 'bindPerpendicularFoot');
  const vis = createDegeneracyVisibilityTracker(targetNode);
  let runningImmediate = false;

  const updater = (_node, _t, _frame, timeline) => {
    const pW = readAnchorInWorldSpace(pointNode, targetNode, 'bindPerpendicularFoot(pointNode)');
    const aW = readAnchorInWorldSpace(lineA, targetNode, 'bindPerpendicularFoot(lineA)');
    const bW = readAnchorInWorldSpace(lineB, targetNode, 'bindPerpendicularFoot(lineB)');
    try {
      const footW = computePerpendicularFoot(pW, aW, bW);
      let footLocal = footW;
      if (targetNode.parent && typeof targetNode.parent.getWorldMatrix === 'function') {
        const invParent = invertMatrix(targetNode.parent.getWorldMatrix());
        if (!invParent) {
          vis.hide(runningImmediate);
          return;
        }
        footLocal = transformPoint(invParent, footW.x, footW.y);
      }
      vis.restore(timeline);
      targetNode.x = normZero(footLocal.x);
      targetNode.y = normZero(footLocal.y);
    } catch {
      vis.hide(runningImmediate);
    }
  };

  targetNode.addUpdater(updater, { priority: cfg.priority, id: cfg.id });
  if (cfg.immediate) {
    runningImmediate = true;
    updater(targetNode, 0, 0, null);
    runningImmediate = false;
  }

  return {
    updater,
    stop() {
      vis.cleanup();
      targetNode.removeUpdater(updater);
    },
  };
}

/**
 * Bind `circleNode` (`Circumcircle` or `VectorPath`) to track the circumcircle of `(nodeA, nodeB, nodeC)`.
 * Gracefully hides `circleNode` on collinear/degenerate points and restores visibility when valid.
 */
export function bindCircumcircle(circleNode, nodeA, nodeB, nodeC, opts = {}) {
  if (!(circleNode instanceof VectorPath)) {
    throw new TypeError(`bindCircumcircle "circleNode" must be a VectorPath (or Circumcircle) instance, got ${circleNode === null ? 'null' : typeof circleNode}`);
  }
  assertAnchorArg(nodeA, 'bindCircumcircle(nodeA)');
  assertAnchorArg(nodeB, 'bindCircumcircle(nodeB)');
  assertAnchorArg(nodeC, 'bindCircumcircle(nodeC)');
  const cfg = resolveUpdaterOptions(opts, 'bindCircumcircle');
  const vis = createDegeneracyVisibilityTracker(circleNode);
  let runningImmediate = false;

  const updater = (_node, _t, _frame, timeline) => {
    const a = readAnchorInNodeLocalSpace(nodeA, circleNode, 'bindCircumcircle(nodeA)');
    const b = readAnchorInNodeLocalSpace(nodeB, circleNode, 'bindCircumcircle(nodeB)');
    const c = readAnchorInNodeLocalSpace(nodeC, circleNode, 'bindCircumcircle(nodeC)');
    if (!a || !b || !c) {
      vis.hide(runningImmediate);
      return;
    }
    try {
      if (typeof circleNode.setPoints === 'function' && circleNode instanceof Circumcircle) {
        circleNode.setPoints(a, b, c);
      } else {
        const cc = computeCircumcircle(a, b, c);
        circleNode.center = { x: cc.cx, y: cc.cy };
        circleNode.radius = cc.r;
        circleNode.segments = circleToBezierSegments(cc.cx, cc.cy, cc.r);
        circleNode.subpathBreaks = [0];
        circleNode.closedSubpaths = [true];
        circleNode._morphAlignedA = null;
        circleNode._morphAlignedB = null;
      }
      vis.restore(timeline);
    } catch {
      vis.hide(runningImmediate);
    }
  };

  circleNode.addUpdater(updater, { priority: cfg.priority, id: cfg.id });
  if (cfg.immediate) {
    runningImmediate = true;
    updater(circleNode, 0, 0, null);
    runningImmediate = false;
  }

  return {
    updater,
    stop() {
      vis.cleanup();
      circleNode.removeUpdater(updater);
    },
  };
}

/**
 * Bind `circleNode` (`Incircle` or `VectorPath`) to track the incircle of `(nodeA, nodeB, nodeC)`.
 * Gracefully hides `circleNode` on collinear/degenerate points and restores visibility when valid.
 */
export function bindIncircle(circleNode, nodeA, nodeB, nodeC, opts = {}) {
  if (!(circleNode instanceof VectorPath)) {
    throw new TypeError(`bindIncircle "circleNode" must be a VectorPath (or Incircle) instance, got ${circleNode === null ? 'null' : typeof circleNode}`);
  }
  assertAnchorArg(nodeA, 'bindIncircle(nodeA)');
  assertAnchorArg(nodeB, 'bindIncircle(nodeB)');
  assertAnchorArg(nodeC, 'bindIncircle(nodeC)');
  const cfg = resolveUpdaterOptions(opts, 'bindIncircle');
  const vis = createDegeneracyVisibilityTracker(circleNode);
  let runningImmediate = false;

  const updater = (_node, _t, _frame, timeline) => {
    const a = readAnchorInNodeLocalSpace(nodeA, circleNode, 'bindIncircle(nodeA)');
    const b = readAnchorInNodeLocalSpace(nodeB, circleNode, 'bindIncircle(nodeB)');
    const c = readAnchorInNodeLocalSpace(nodeC, circleNode, 'bindIncircle(nodeC)');
    if (!a || !b || !c) {
      vis.hide(runningImmediate);
      return;
    }
    try {
      if (typeof circleNode.setPoints === 'function' && circleNode instanceof Incircle) {
        circleNode.setPoints(a, b, c);
      } else {
        const ic = computeIncircle(a, b, c);
        circleNode.center = { x: ic.cx, y: ic.cy };
        circleNode.radius = ic.r;
        circleNode.segments = circleToBezierSegments(ic.cx, ic.cy, ic.r);
        circleNode.subpathBreaks = [0];
        circleNode.closedSubpaths = [true];
        circleNode._morphAlignedA = null;
        circleNode._morphAlignedB = null;
      }
      vis.restore(timeline);
    } catch {
      vis.hide(runningImmediate);
    }
  };

  circleNode.addUpdater(updater, { priority: cfg.priority, id: cfg.id });
  if (cfg.immediate) {
    runningImmediate = true;
    updater(circleNode, 0, 0, null);
    runningImmediate = false;
  }

  return {
    updater,
    stop() {
      vis.cleanup();
      circleNode.removeUpdater(updater);
    },
  };
}

/**
 * Bind `targetNode` to track the intersection of lines `(a1, a2)` and `(b1, b2)`.
 * Gracefully hides `targetNode` when lines are parallel or degenerate and restores visibility when valid.
 */
export function bindLineIntersection(targetNode, a1, a2, b1, b2, opts = {}) {
  assertNodeArg(targetNode, 'bindLineIntersection', 'targetNode');
  assertAnchorArg(a1, 'bindLineIntersection(a1)');
  assertAnchorArg(a2, 'bindLineIntersection(a2)');
  assertAnchorArg(b1, 'bindLineIntersection(b1)');
  assertAnchorArg(b2, 'bindLineIntersection(b2)');
  const cfg = resolveUpdaterOptions(opts, 'bindLineIntersection');
  const vis = createDegeneracyVisibilityTracker(targetNode);
  let runningImmediate = false;

  const updater = (_node, _t, _frame, timeline) => {
    const pA1 = readAnchorInParentSpace(a1, targetNode, 'bindLineIntersection(a1)');
    const pA2 = readAnchorInParentSpace(a2, targetNode, 'bindLineIntersection(a2)');
    const pB1 = readAnchorInParentSpace(b1, targetNode, 'bindLineIntersection(b1)');
    const pB2 = readAnchorInParentSpace(b2, targetNode, 'bindLineIntersection(b2)');
    if (!pA1 || !pA2 || !pB1 || !pB2) {
      vis.hide(runningImmediate);
      return;
    }
    try {
      const ix = computeLineIntersection(pA1, pA2, pB1, pB2, { segmentOnly: cfg.segmentOnly });
      if (!ix) {
        vis.hide(runningImmediate);
        return;
      }
      vis.restore(timeline);
      targetNode.x = ix.x;
      targetNode.y = ix.y;
    } catch {
      vis.hide(runningImmediate);
    }
  };

  targetNode.addUpdater(updater, { priority: cfg.priority, id: cfg.id });
  if (cfg.immediate) {
    runningImmediate = true;
    updater(targetNode, 0, 0, null);
    runningImmediate = false;
  }

  return {
    updater,
    stop() {
      vis.cleanup();
      targetNode.removeUpdater(updater);
    },
  };
}

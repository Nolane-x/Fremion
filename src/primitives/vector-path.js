/**
 * Manim VMobject-style Cubic Bézier VectorPath Primitive
 * - Segments: [[p0, c1, c2, p1], ...] with plain { x, y } points (snapshot-safe)
 * - Analytical De Casteljau splitCubicAt & subcurve(t0, t1) with zero-NaN degenerate guards
 * - alignPaths(pathA, pathB) & morph(pathA, pathB, alpha) + morphAlpha animation support
 * - Full SVG path `d` parser (M/L/H/V/C/S/Q/T/A/Z) & serializer
 * - Exact analytical cubic extrema getLocalBounds() + M2 Node affine conformance
 */

import { Node, deepClone, transformPoint } from '../core/node.js';
import { PALETTE } from '../core/palette.js';
import { clamp, lerp } from '../core/easing.js';
import { alignContours } from './contour-morph.js';

const KAPPA = 4 * (Math.SQRT2 - 1) / 3; // ~0.5522847498307936
const EPS = 1e-12;

function pt(p) {
  if (Array.isArray(p)) {
    return { x: Number(p[0]) || 0, y: Number(p[1]) || 0 };
  }
  return { x: Number(p?.x) || 0, y: Number(p?.y) || 0 };
}

function cloneSeg(seg) {
  return [pt(seg[0]), pt(seg[1]), pt(seg[2]), pt(seg[3])];
}

function lerpPt(a, b, t) {
  return {
    x: a.x === b.x ? a.x : lerp(a.x, b.x, t),
    y: a.y === b.y ? a.y : lerp(a.y, b.y, t),
  };
}

function lineSeg(a, b) {
  const p0 = pt(a);
  const p1 = pt(b);
  return [p0, lerpPt(p0, p1, 1 / 3), lerpPt(p0, p1, 2 / 3), p1];
}

function parseCssColor(str) {
  if (typeof str !== 'string') return null;
  const s = str.trim();
  if (s.startsWith('#')) {
    const hex = s.slice(1);
    if (hex.length === 3 || hex.length === 4) {
      const r = parseInt(hex[0] + hex[0], 16);
      const g = parseInt(hex[1] + hex[1], 16);
      const b = parseInt(hex[2] + hex[2], 16);
      const a = hex.length === 4 ? parseInt(hex[3] + hex[3], 16) / 255 : 1;
      if ([r, g, b, a].some(Number.isNaN)) return null;
      return { r, g, b, a };
    }
    if (hex.length === 6 || hex.length === 8) {
      const r = parseInt(hex.slice(0, 2), 16);
      const g = parseInt(hex.slice(2, 4), 16);
      const b = parseInt(hex.slice(4, 6), 16);
      const a = hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1;
      if ([r, g, b, a].some(Number.isNaN)) return null;
      return { r, g, b, a };
    }
    return null;
  }
  const m = s.match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/i);
  if (m) {
    const r = clamp(Number(m[1]), 0, 255);
    const g = clamp(Number(m[2]), 0, 255);
    const b = clamp(Number(m[3]), 0, 255);
    const a = m[4] !== undefined ? clamp(Number(m[4]), 0, 1) : 1;
    if ([r, g, b, a].some(Number.isNaN)) return null;
    return { r, g, b, a };
  }
  return null;
}

function formatCssColor({ r, g, b, a }) {
  const ri = Math.round(clamp(r, 0, 255));
  const gi = Math.round(clamp(g, 0, 255));
  const bi = Math.round(clamp(b, 0, 255));
  if (a >= 0.9999) {
    const h = (n) => n.toString(16).padStart(2, '0');
    return `#${h(ri)}${h(gi)}${h(bi)}`;
  }
  return `rgba(${ri}, ${gi}, ${bi}, ${Number(clamp(a, 0, 1).toFixed(4))})`;
}

function interpColor(cA, cB, alpha) {
  if (cA == null && cB == null) return null;
  if (cA == null || cB == null) return alpha >= 0.5 ? cB : cA;
  if (typeof cA === 'string' && typeof cB === 'string') {
    const pA = parseCssColor(cA);
    const pB = parseCssColor(cB);
    if (pA && pB) {
      return formatCssColor({
        r: lerp(pA.r, pB.r, alpha),
        g: lerp(pA.g, pB.g, alpha),
        b: lerp(pA.b, pB.b, alpha),
        a: lerp(pA.a, pB.a, alpha),
      });
    }
  }
  return alpha >= 0.5 ? cB : cA;
}

/**
 * Evaluate cubic Bézier B(u) at parameter u in [0, 1].
 */
export function cubicPointAt(seg, u) {
  const [p0, c1, c2, p1] = seg;
  const t = clamp(Number(u) || 0, 0, 1);
  const mt = 1 - t;
  const mt2 = mt * mt;
  const t2 = t * t;
  const a = mt2 * mt;
  const b = 3 * mt2 * t;
  const c = 3 * mt * t2;
  const d = t2 * t;
  return {
    x: (p0.x === c1.x && c1.x === c2.x && c2.x === p1.x)
      ? p0.x
      : a * p0.x + b * c1.x + c * c2.x + d * p1.x,
    y: (p0.y === c1.y && c1.y === c2.y && c2.y === p1.y)
      ? p0.y
      : a * p0.y + b * c1.y + c * c2.y + d * p1.y,
  };
}

/**
 * Evaluate cubic Bézier first derivative B'(u).
 */
export function cubicTangentAt(seg, u) {
  const [p0, c1, c2, p1] = seg;
  const t = clamp(Number(u) || 0, 0, 1);
  const mt = 1 - t;
  const a = 3 * mt * mt;
  const b = 6 * mt * t;
  const c = 3 * t * t;
  return {
    x: a * (c1.x - p0.x) + b * (c2.x - c1.x) + c * (p1.x - c2.x),
    y: a * (c1.y - p0.y) + b * (c2.y - c1.y) + c * (p1.y - c2.y),
  };
}

/**
 * Analytical De Casteljau split of cubic Bézier segment at u in [0, 1].
 * Returns [leftSeg, rightSeg].
 */
export function splitCubicAt(seg, u) {
  const t = clamp(Number(u) || 0, 0, 1);
  const [p0, c1, c2, p1] = seg;
  const q0 = lerpPt(p0, c1, t);
  const q1 = lerpPt(c1, c2, t);
  const q2 = lerpPt(c2, p1, t);
  const r0 = lerpPt(q0, q1, t);
  const r1 = lerpPt(q1, q2, t);
  const s = lerpPt(r0, r1, t);
  return [
    [pt(p0), q0, r0, s],
    [{ x: s.x, y: s.y }, r1, q2, pt(p1)],
  ];
}

function axisExtrema(p0, c1, c2, p1) {
  const a = -p0 + 3 * c1 - 3 * c2 + p1;
  const b = 2 * (p0 - 2 * c1 + c2);
  const c = c1 - p0;
  const roots = [0, 1];

  if (Math.abs(a) < EPS) {
    if (Math.abs(b) > EPS) {
      const t = -c / b;
      if (t > 0 && t < 1) roots.push(t);
    }
  } else {
    const disc = b * b - 4 * a * c;
    if (disc >= 0) {
      const sqrtDisc = Math.sqrt(disc);
      const t1 = (-b + sqrtDisc) / (2 * a);
      const t2 = (-b - sqrtDisc) / (2 * a);
      if (t1 > 0 && t1 < 1) roots.push(t1);
      if (t2 > 0 && t2 < 1) roots.push(t2);
    }
  }

  let min = Infinity;
  let max = -Infinity;
  for (const t of roots) {
    const mt = 1 - t;
    const v = mt * mt * mt * p0 + 3 * mt * mt * t * c1 + 3 * mt * t * t * c2 + t * t * t * p1;
    if (v < min) min = v;
    if (v > max) max = v;
  }
  return [min, max];
}

/**
 * Exact analytical bounding box of a single cubic Bézier segment.
 */
export function cubicBounds(seg) {
  const [p0, c1, c2, p1] = seg;
  const [minX, maxX] = axisExtrema(p0.x, c1.x, c2.x, p1.x);
  const [minY, maxY] = axisExtrema(p0.y, c1.y, c2.y, p1.y);
  return { minX, minY, maxX, maxY };
}

/**
 * Approximate arc length of cubic Bézier segment using `steps` polyline samples.
 */
export function cubicLength(seg, steps = 24) {
  const n = Math.max(1, Math.floor(steps));
  let len = 0;
  let prev = pt(seg[0]);
  for (let i = 1; i <= n; i++) {
    const curr = cubicPointAt(seg, i / n);
    len += Math.hypot(curr.x - prev.x, curr.y - prev.y);
    prev = curr;
  }
  return len;
}

/**
 * Convert an SVG elliptical arc (x1, y1) -> (x2, y2) into cubic Bézier segments
 * following W3C SVG F.6.5 / F.6.6 endpoint-to-center parameterization.
 */
function svgArcToCubics(x1, y1, rxIn, ryIn, xAxisRotDeg, largeArcFlag, sweepFlag, x2, y2) {
  if (Math.hypot(x2 - x1, y2 - y1) < 1e-9) {
    return [];
  }
  let rx = Math.abs(rxIn);
  let ry = Math.abs(ryIn);
  if (rx < 1e-9 || ry < 1e-9) {
    return [lineSeg({ x: x1, y: y1 }, { x: x2, y: y2 })];
  }

  const phi = (xAxisRotDeg * Math.PI) / 180;
  const cosPhi = Math.cos(phi);
  const sinPhi = Math.sin(phi);

  const dx2 = (x1 - x2) * 0.5;
  const dy2 = (y1 - y2) * 0.5;
  const x1p = cosPhi * dx2 + sinPhi * dy2;
  const y1p = -sinPhi * dx2 + cosPhi * dy2;

  const rxSq = rx * rx;
  const rySq = ry * ry;
  const x1pSq = x1p * x1p;
  const y1pSq = y1p * y1p;

  const lambda = x1pSq / rxSq + y1pSq / rySq;
  if (lambda > 1) {
    const scale = Math.sqrt(lambda);
    rx *= scale;
    ry *= scale;
  }

  const rx2 = rx * rx;
  const ry2 = ry * ry;
  const num = Math.max(0, rx2 * ry2 - rx2 * y1pSq - ry2 * x1pSq);
  const den = rx2 * y1pSq + ry2 * x1pSq;
  const factor = den > EPS ? Math.sqrt(num / den) * (largeArcFlag === sweepFlag ? -1 : 1) : 0;

  const cxp = factor * ((rx * y1p) / ry);
  const cyp = factor * (-(ry * x1p) / rx);

  const cx = cosPhi * cxp - sinPhi * cyp + (x1 + x2) * 0.5;
  const cy = sinPhi * cxp + cosPhi * cyp + (y1 + y2) * 0.5;

  const vecAngle = (ux, uy, vx, vy) => {
    const dot = ux * vx + uy * vy;
    const len = Math.hypot(ux, uy) * Math.hypot(vx, vy);
    const cos = clamp(len > EPS ? dot / len : 1, -1, 1);
    const ang = Math.acos(cos);
    return ux * vy - uy * vx < 0 ? -ang : ang;
  };

  const ux = (x1p - cxp) / rx;
  const uy = (y1p - cyp) / ry;
  const vx = (-x1p - cxp) / rx;
  const vy = (-y1p - cyp) / ry;

  const theta1 = vecAngle(1, 0, ux, uy);
  let dTheta = vecAngle(ux, uy, vx, vy);
  if (!sweepFlag && dTheta > 0) dTheta -= 2 * Math.PI;
  if (sweepFlag && dTheta < 0) dTheta += 2 * Math.PI;

  const segCount = Math.max(1, Math.ceil(Math.abs(dTheta) / (Math.PI * 0.5)));
  const delta = dTheta / segCount;
  const k = (4 / 3) * Math.tan(delta / 4);

  const out = [];
  for (let i = 0; i < segCount; i++) {
    const a1 = theta1 + i * delta;
    const a2 = a1 + delta;
    const cos1 = Math.cos(a1);
    const sin1 = Math.sin(a1);
    const cos2 = Math.cos(a2);
    const sin2 = Math.sin(a2);

    const e1x = cos1;
    const e1y = sin1;
    const e2x = cos2;
    const e2y = sin2;

    const c1ux = e1x - k * e1y;
    const c1uy = e1y + k * e1x;
    const c2ux = e2x + k * e2y;
    const c2uy = e2y - k * e2x;

    const mapPt = (px, py) => ({
      x: cosPhi * (rx * px) - sinPhi * (ry * py) + cx,
      y: sinPhi * (rx * px) + cosPhi * (ry * py) + cy,
    });

    out.push([
      mapPt(e1x, e1y),
      mapPt(c1ux, c1uy),
      mapPt(c2ux, c2uy),
      mapPt(e2x, e2y),
    ]);
  }
  return out;
}

/**
 * Parse an SVG path `d` string into cubic Bézier segments, subpathBreaks, and closedSubpaths.
 * Supports M/m, L/l, H/h, V/v, C/c, S/s, Q/q, T/t, A/a, Z/z.
 */
export function parseSvgPath(d) {
  const src = String(d ?? '').trim();
  if (!src) {
    return { segments: [], subpathBreaks: [], closedSubpaths: [] };
  }

  // Scanner supporting compact numbers and SVG A/a 1-digit arc flags
  const segments = [];
  const subpathBreaks = [];
  const closedSubpaths = [];

  let i = 0;
  const len = src.length;
  const skipWsComma = () => {
    while (i < len && (src[i] === ',' || /\s/.test(src[i]))) i++;
  };
  const NUMBER_RE = /^[-+]?(?:\d*\.\d+|\d+\.?)(?:[eE][-+]?\d+)?/;
  const readNumber = () => {
    skipWsComma();
    if (i >= len) return null;
    const m = src.slice(i).match(NUMBER_RE);
    if (!m) return null;
    i += m[0].length;
    return Number(m[0]);
  };
  const readFlag = () => {
    skipWsComma();
    if (i >= len) return null;
    if (src[i] === '0' || src[i] === '1') {
      return Number(src[i++]);
    }
    return null;
  };
  const hasMoreNumbers = () => {
    skipWsComma();
    if (i >= len) return false;
    return NUMBER_RE.test(src.slice(i));
  };

  let cmd = '';
  let currX = 0;
  let currY = 0;
  let startX = 0;
  let startY = 0;
  let prevCtrlX = 0;
  let prevCtrlY = 0;
  let prevCmd = '';
  let activeSubpathIndex = -1;
  let needSubpathStart = true;

  const pushSeg = (seg) => {
    if (needSubpathStart) {
      activeSubpathIndex = subpathBreaks.length;
      subpathBreaks.push(segments.length);
      closedSubpaths.push(false);
      needSubpathStart = false;
    }
    segments.push(seg);
  };

  while (i < len) {
    skipWsComma();
    if (i >= len) break;

    if (/[a-zA-Z]/.test(src[i])) {
      cmd = src[i++];
    } else if (!cmd) {
      break;
    }

    const isRel = cmd === cmd.toLowerCase();
    const upper = cmd.toUpperCase();

    if (upper === 'Z') {
      if (!needSubpathStart && Math.hypot(startX - currX, startY - currY) > 1e-6) {
        pushSeg(lineSeg({ x: currX, y: currY }, { x: startX, y: startY }));
      }
      if (!needSubpathStart && activeSubpathIndex >= 0) {
        closedSubpaths[activeSubpathIndex] = true;
      }
      currX = startX;
      currY = startY;
      prevCtrlX = currX;
      prevCtrlY = currY;
      prevCmd = 'Z';
      activeSubpathIndex = -1;
      needSubpathStart = true;
      cmd = '';
      continue;
    }

    if (upper === 'M') {
      let first = true;
      let aborted = false;
      while (hasMoreNumbers()) {
        const nx = readNumber();
        const ny = readNumber();
        if (nx === null || ny === null) { cmd = ''; aborted = true; break; }
        const x = isRel ? currX + nx : nx;
        const y = isRel ? currY + ny : ny;
        if (first) {
          currX = x;
          currY = y;
          startX = x;
          startY = y;
          activeSubpathIndex = -1;
          needSubpathStart = true;
          first = false;
          prevCmd = 'M';
        } else {
          pushSeg(lineSeg({ x: currX, y: currY }, { x, y }));
          currX = x;
          currY = y;
          prevCmd = 'L';
        }
        prevCtrlX = currX;
        prevCtrlY = currY;
      }
      cmd = (first || aborted) ? '' : (isRel ? 'l' : 'L');
      continue;
    }

    if (upper === 'L') {
      if (!hasMoreNumbers()) { cmd = ''; continue; }
      while (hasMoreNumbers()) {
        const nx = readNumber();
        const ny = readNumber();
        if (nx === null || ny === null) { cmd = ''; break; }
        const x = isRel ? currX + nx : nx;
        const y = isRel ? currY + ny : ny;
        pushSeg(lineSeg({ x: currX, y: currY }, { x, y }));
        currX = x;
        currY = y;
        prevCtrlX = currX;
        prevCtrlY = currY;
        prevCmd = 'L';
      }
      continue;
    }

    if (upper === 'H') {
      if (!hasMoreNumbers()) { cmd = ''; continue; }
      while (hasMoreNumbers()) {
        const nx = readNumber();
        if (nx === null) { cmd = ''; break; }
        const x = isRel ? currX + nx : nx;
        pushSeg(lineSeg({ x: currX, y: currY }, { x, y: currY }));
        currX = x;
        prevCtrlX = currX;
        prevCtrlY = currY;
        prevCmd = 'H';
      }
      continue;
    }

    if (upper === 'V') {
      if (!hasMoreNumbers()) { cmd = ''; continue; }
      while (hasMoreNumbers()) {
        const ny = readNumber();
        if (ny === null) { cmd = ''; break; }
        const y = isRel ? currY + ny : ny;
        pushSeg(lineSeg({ x: currX, y: currY }, { x: currX, y }));
        currY = y;
        prevCtrlX = currX;
        prevCtrlY = currY;
        prevCmd = 'V';
      }
      continue;
    }

    if (upper === 'C') {
      if (!hasMoreNumbers()) { cmd = ''; continue; }
      while (hasMoreNumbers()) {
        const x1 = readNumber();
        const y1 = readNumber();
        const x2 = readNumber();
        const y2 = readNumber();
        const x = readNumber();
        const y = readNumber();
        if ([x1, y1, x2, y2, x, y].some((v) => v === null)) { cmd = ''; break; }
        const p1 = { x: isRel ? currX + x1 : x1, y: isRel ? currY + y1 : y1 };
        const p2 = { x: isRel ? currX + x2 : x2, y: isRel ? currY + y2 : y2 };
        const p3 = { x: isRel ? currX + x : x, y: isRel ? currY + y : y };
        pushSeg([{ x: currX, y: currY }, p1, p2, p3]);
        prevCtrlX = p2.x;
        prevCtrlY = p2.y;
        currX = p3.x;
        currY = p3.y;
        prevCmd = 'C';
      }
      continue;
    }

    if (upper === 'S') {
      if (!hasMoreNumbers()) { cmd = ''; continue; }
      while (hasMoreNumbers()) {
        const x2 = readNumber();
        const y2 = readNumber();
        const x = readNumber();
        const y = readNumber();
        if ([x2, y2, x, y].some((v) => v === null)) { cmd = ''; break; }
        const p1 = (prevCmd === 'C' || prevCmd === 'S')
          ? { x: 2 * currX - prevCtrlX, y: 2 * currY - prevCtrlY }
          : { x: currX, y: currY };
        const p2 = { x: isRel ? currX + x2 : x2, y: isRel ? currY + y2 : y2 };
        const p3 = { x: isRel ? currX + x : x, y: isRel ? currY + y : y };
        pushSeg([{ x: currX, y: currY }, p1, p2, p3]);
        prevCtrlX = p2.x;
        prevCtrlY = p2.y;
        currX = p3.x;
        currY = p3.y;
        prevCmd = 'S';
      }
      continue;
    }

    if (upper === 'Q') {
      if (!hasMoreNumbers()) { cmd = ''; continue; }
      while (hasMoreNumbers()) {
        const qx = readNumber();
        const qy = readNumber();
        const x = readNumber();
        const y = readNumber();
        if ([qx, qy, x, y].some((v) => v === null)) { cmd = ''; break; }
        const q = { x: isRel ? currX + qx : qx, y: isRel ? currY + qy : qy };
        const p = { x: isRel ? currX + x : x, y: isRel ? currY + y : y };
        const p0 = { x: currX, y: currY };
        const c1 = lerpPt(p0, q, 2 / 3);
        const c2 = lerpPt(p, q, 2 / 3);
        pushSeg([p0, c1, c2, p]);
        prevCtrlX = q.x;
        prevCtrlY = q.y;
        currX = p.x;
        currY = p.y;
        prevCmd = 'Q';
      }
      continue;
    }

    if (upper === 'T') {
      if (!hasMoreNumbers()) { cmd = ''; continue; }
      while (hasMoreNumbers()) {
        const x = readNumber();
        const y = readNumber();
        if (x === null || y === null) { cmd = ''; break; }
        const q = (prevCmd === 'Q' || prevCmd === 'T')
          ? { x: 2 * currX - prevCtrlX, y: 2 * currY - prevCtrlY }
          : { x: currX, y: currY };
        const p = { x: isRel ? currX + x : x, y: isRel ? currY + y : y };
        const p0 = { x: currX, y: currY };
        const c1 = lerpPt(p0, q, 2 / 3);
        const c2 = lerpPt(p, q, 2 / 3);
        pushSeg([p0, c1, c2, p]);
        prevCtrlX = q.x;
        prevCtrlY = q.y;
        currX = p.x;
        currY = p.y;
        prevCmd = 'T';
      }
      continue;
    }

    if (upper === 'A') {
      if (!hasMoreNumbers()) { cmd = ''; continue; }
      while (hasMoreNumbers()) {
        const rx = readNumber();
        const ry = readNumber();
        const rot = readNumber();
        const largeArc = readFlag();
        const sweep = readFlag();
        const x = readNumber();
        const y = readNumber();
        if ([rx, ry, rot, largeArc, sweep, x, y].some((v) => v === null)) { cmd = ''; break; }
        const ex = isRel ? currX + x : x;
        const ey = isRel ? currY + y : y;
        const arcSegs = svgArcToCubics(currX, currY, rx, ry, rot, largeArc, sweep, ex, ey);
        for (const s of arcSegs) {
          pushSeg(s);
        }
        currX = ex;
        currY = ey;
        prevCtrlX = currX;
        prevCtrlY = currY;
        prevCmd = 'A';
      }
      continue;
    }

    // Unknown token safety
    cmd = '';
  }

  return { segments, subpathBreaks, closedSubpaths };
}

/**
 * Serialize cubic Bézier segments into an SVG path `d` string.
 */
export function serializeSvgPath(segments, opts = {}) {
  if (!Array.isArray(segments) || segments.length === 0) return '';
  const precision = opts.precision ?? 4;
  const fmt = (n) => {
    const v = Number(Number(n).toFixed(precision));
    return Object.is(v, -0) ? 0 : v;
  };
  const breaks = Array.isArray(opts.subpathBreaks) && opts.subpathBreaks.length > 0
    ? opts.subpathBreaks
    : [0];
  const breakSet = new Set(breaks);
  const closedSubpaths = Array.isArray(opts.closedSubpaths) ? opts.closedSubpaths : [];

  const parts = [];
  let subIdx = -1;

  for (let i = 0; i < segments.length; i++) {
    const [p0, c1, c2, p1] = segments[i];
    const prevP1 = i > 0 ? segments[i - 1][3] : null;
    const isBreak = i === 0 || breakSet.has(i) || (prevP1 && Math.hypot(p0.x - prevP1.x, p0.y - prevP1.y) > 1e-5);

    if (isBreak) {
      if (subIdx >= 0 && closedSubpaths[subIdx]) {
        parts.push('Z');
      }
      subIdx++;
      parts.push(`M ${fmt(p0.x)} ${fmt(p0.y)}`);
    }
    parts.push(`C ${fmt(c1.x)} ${fmt(c1.y)} ${fmt(c2.x)} ${fmt(c2.y)} ${fmt(p1.x)} ${fmt(p1.y)}`);
  }

  if (subIdx >= 0 && closedSubpaths[subIdx]) {
    parts.push('Z');
  }
  return parts.join(' ');
}

function normalizeSegmentsInput(rawSegments) {
  if (!Array.isArray(rawSegments)) return [];
  return rawSegments.map(cloneSeg);
}

function normalizeSubpathMeta(segments, subpathBreaks, closedSubpaths, closedOpt) {
  if (segments.length === 0) {
    return { subpathBreaks: [], closedSubpaths: [] };
  }
  let breaks;
  if (Array.isArray(subpathBreaks) && subpathBreaks.length > 0) {
    breaks = [...new Set(subpathBreaks.filter((idx) => Number.isInteger(idx) && idx >= 0 && idx < segments.length))]
      .sort((a, b) => a - b);
    if (breaks[0] !== 0) breaks.unshift(0);
  } else {
    breaks = [0];
  }
  const closed = breaks.map((_, idx) => {
    if (Array.isArray(closedSubpaths) && closedSubpaths[idx] !== undefined) {
      return Boolean(closedSubpaths[idx]);
    }
    return Boolean(closedOpt);
  });
  return { subpathBreaks: breaks, closedSubpaths: closed };
}

function pathCentroid(segments) {
  if (!segments || segments.length === 0) return { x: 0, y: 0 };
  let sx = 0;
  let sy = 0;
  let count = 0;
  for (const [p0, , , p1] of segments) {
    sx += p0.x + p1.x;
    sy += p0.y + p1.y;
    count += 2;
  }
  return count > 0 ? { x: sx / count, y: sy / count } : { x: 0, y: 0 };
}

function subdividePathToCount(vp, targetCount) {
  const segs = vp.segments.map(cloneSeg);
  const breaks = [...vp.subpathBreaks];
  const closed = [...vp.closedSubpaths];
  const lengths = segs.map((s) => cubicLength(s, 16));

  while (segs.length < targetCount) {
    let bestIdx = 0;
    let bestLen = -1;
    for (let i = 0; i < lengths.length; i++) {
      if (lengths[i] > bestLen) {
        bestLen = lengths[i];
        bestIdx = i;
      }
    }
    const [left, right] = splitCubicAt(segs[bestIdx], 0.5);
    segs.splice(bestIdx, 1, left, right);
    lengths.splice(bestIdx, 1, cubicLength(left, 16), cubicLength(right, 16));
    for (let b = 0; b < breaks.length; b++) {
      if (breaks[b] > bestIdx) breaks[b] += 1;
    }
  }

  return new VectorPath({
    stroke: vp.stroke,
    fill: vp.fill,
    fillRule: vp.fillRule,
    fillOpacity: vp.fillOpacity,
    strokeWidth: vp.strokeWidth,
    lineCap: vp.lineCap,
    lineJoin: vp.lineJoin,
    lineDash: vp.lineDash,
    lineDashOffset: vp.lineDashOffset,
    segments: segs,
    subpathBreaks: breaks,
    closedSubpaths: closed,
  });
}

/**
 * Align two paths to have equal cubic Bézier segment count by repeatedly
 * splitting the longest segment of the shorter path at u = 0.5.
 */
export function alignPaths(pathA, pathB) {
  const vpA = pathA instanceof VectorPath ? pathA : new VectorPath({ segments: pathA || [] });
  const vpB = pathB instanceof VectorPath ? pathB : new VectorPath({ segments: pathB || [] });

  const lenA = vpA.segments.length;
  const lenB = vpB.segments.length;

  if (lenA === 0 && lenB === 0) {
    return [
      new VectorPath({ stroke: vpA.stroke, fill: vpA.fill, strokeWidth: vpA.strokeWidth, segments: [] }),
      new VectorPath({ stroke: vpB.stroke, fill: vpB.fill, strokeWidth: vpB.strokeWidth, segments: [] }),
    ];
  }

  if (lenA === 0) {
    const c = pathCentroid(vpB.segments);
    const segs = Array.from({ length: lenB }, () => [
      { x: c.x, y: c.y },
      { x: c.x, y: c.y },
      { x: c.x, y: c.y },
      { x: c.x, y: c.y },
    ]);
    return [
      new VectorPath({ stroke: vpA.stroke, fill: vpA.fill, strokeWidth: vpA.strokeWidth, segments: segs }),
      new VectorPath({
        stroke: vpB.stroke,
        fill: vpB.fill,
        strokeWidth: vpB.strokeWidth,
        segments: vpB.segments,
        subpathBreaks: vpB.subpathBreaks,
        closedSubpaths: vpB.closedSubpaths,
      }),
    ];
  }

  if (lenB === 0) {
    const c = pathCentroid(vpA.segments);
    const segs = Array.from({ length: lenA }, () => [
      { x: c.x, y: c.y },
      { x: c.x, y: c.y },
      { x: c.x, y: c.y },
      { x: c.x, y: c.y },
    ]);
    return [
      new VectorPath({
        stroke: vpA.stroke,
        fill: vpA.fill,
        strokeWidth: vpA.strokeWidth,
        segments: vpA.segments,
        subpathBreaks: vpA.subpathBreaks,
        closedSubpaths: vpA.closedSubpaths,
      }),
      new VectorPath({ stroke: vpB.stroke, fill: vpB.fill, strokeWidth: vpB.strokeWidth, segments: segs }),
    ];
  }

  const targetCount = Math.max(lenA, lenB);
  const alignedA = lenA < targetCount
    ? subdividePathToCount(vpA, targetCount)
    : new VectorPath({
        stroke: vpA.stroke,
        fill: vpA.fill,
        fillRule: vpA.fillRule,
        fillOpacity: vpA.fillOpacity,
        strokeWidth: vpA.strokeWidth,
        lineCap: vpA.lineCap,
        lineJoin: vpA.lineJoin,
        segments: vpA.segments,
        subpathBreaks: vpA.subpathBreaks,
        closedSubpaths: vpA.closedSubpaths,
      });
  const alignedB = lenB < targetCount
    ? subdividePathToCount(vpB, targetCount)
    : new VectorPath({
        stroke: vpB.stroke,
        fill: vpB.fill,
        fillRule: vpB.fillRule,
        fillOpacity: vpB.fillOpacity,
        strokeWidth: vpB.strokeWidth,
        lineCap: vpB.lineCap,
        lineJoin: vpB.lineJoin,
        segments: vpB.segments,
        subpathBreaks: vpB.subpathBreaks,
        closedSubpaths: vpB.closedSubpaths,
      });

  return [alignedA, alignedB];
}

/**
 * Morph between two VectorPaths at blend factor alpha (typically in [0, 1]).
 */
export function morph(pathA, pathB, alpha = 0.5, opts = {}) {
  const [a, b] = alignPaths(pathA, pathB);
  const t = Number.isFinite(alpha) ? alpha : 0;
  const segs = new Array(a.segments.length);
  for (let i = 0; i < a.segments.length; i++) {
    const sA = a.segments[i];
    const sB = b.segments[i];
    segs[i] = [
      lerpPt(sA[0], sB[0], t),
      lerpPt(sA[1], sB[1], t),
      lerpPt(sA[2], sB[2], t),
      lerpPt(sA[3], sB[3], t),
    ];
  }

  const useBBreaks = t >= 0.5;
  const breaks = useBBreaks ? b.subpathBreaks : a.subpathBreaks;
  const closed = useBBreaks ? b.closedSubpaths : a.closedSubpaths;

  return new VectorPath({
    stroke: opts.stroke !== undefined ? opts.stroke : interpColor(a.stroke, b.stroke, clamp(t, 0, 1)),
    fill: opts.fill !== undefined ? opts.fill : interpColor(a.fill, b.fill, clamp(t, 0, 1)),
    fillOpacity: lerp(a.fillOpacity, b.fillOpacity, clamp(t, 0, 1)),
    strokeWidth: lerp(a.strokeWidth, b.strokeWidth, t),
    lineCap: t >= 0.5 ? b.lineCap : a.lineCap,
    lineJoin: t >= 0.5 ? b.lineJoin : a.lineJoin,
    segments: segs,
    subpathBreaks: breaks,
    closedSubpaths: closed,
    ...opts,
  });
}

export class VectorPath extends Node {
  constructor(opts = {}) {
    super({ idPrefix: 'vector_path', ...opts });

    let segs = [];
    let breaks = opts.subpathBreaks;
    let closedSubs = opts.closedSubpaths;

    if (Array.isArray(opts.segments)) {
      segs = normalizeSegmentsInput(opts.segments);
    } else if (typeof opts.d === 'string') {
      const parsed = parseSvgPath(opts.d);
      segs = parsed.segments;
      if (!breaks) breaks = parsed.subpathBreaks;
      if (!closedSubs) closedSubs = parsed.closedSubpaths;
    } else if (Array.isArray(opts.points)) {
      const built = VectorPath._pointsToSegments(opts.points, Boolean(opts.closed));
      segs = built.segments;
      breaks = built.subpathBreaks;
      closedSubs = built.closedSubpaths;
    }

    const meta = normalizeSubpathMeta(segs, breaks, closedSubs, opts.closed);
    this.segments = segs;
    this.subpathBreaks = meta.subpathBreaks;
    this.closedSubpaths = meta.closedSubpaths;

    this.stroke = opts.stroke !== undefined ? opts.stroke : PALETTE.inkPure;
    this.fill = opts.fill ?? null;
    this.fillRule = opts.fillRule ?? 'nonzero';
    this.fillOpacity = opts.fillOpacity ?? 1;
    this.fillDuringDraw = Boolean(opts.fillDuringDraw ?? false);
    this.strokeWidth = opts.strokeWidth ?? 2;
    this.lineCap = opts.lineCap ?? 'round';
    this.lineJoin = opts.lineJoin ?? 'round';
    this.lineDash = Array.isArray(opts.lineDash) ? [...opts.lineDash] : [];
    this.lineDashOffset = opts.lineDashOffset ?? 0;

    this.drawStart = opts.drawStart ?? 0;
    this.drawEnd = opts.drawEnd ?? 1;
    this.drawProgress = opts.drawProgress ?? 1;
    this.byArcLength = Boolean(opts.byArcLength ?? false);
    this.morphAlpha = opts.morphAlpha ?? 0;

    this._morphAlignedA = null;
    this._morphAlignedB = null;
    if (opts.morphTarget) {
      const morphOpts = opts.morphOpts ?? (opts.morphMode !== undefined ? { mode: opts.morphMode } : undefined);
      this.setMorphTarget(opts.morphTarget, morphOpts);
    }
  }

  get closed() {
    return this.closedSubpaths.length > 0 && this.closedSubpaths.every(Boolean);
  }

  set closed(v) {
    const flag = Boolean(v);
    if (this.closedSubpaths.length === 0 && this.segments.length > 0) {
      this.subpathBreaks = [0];
      this.closedSubpaths = [flag];
    } else {
      this.closedSubpaths = this.closedSubpaths.map(() => flag);
    }
  }

  setMorphTarget(targetPath, opts = {}) {
    const mode = opts?.mode ?? 'segments';
    if (mode !== 'segments' && mode !== 'segment' && mode !== 'flubber') {
      throw new RangeError(`Unknown VectorPath morph mode "${mode}". Expected "segments" or "flubber"`);
    }
    if (!targetPath) {
      this._morphAlignedA = null;
      this._morphAlignedB = null;
      return this;
    }
    const [a, b] = mode === 'flubber'
      ? alignContours(this, targetPath, opts)
      : alignPaths(this, targetPath);
    this._morphAlignedA = {
      segments: a.segments,
      subpathBreaks: a.subpathBreaks,
      closedSubpaths: a.closedSubpaths,
    };
    this._morphAlignedB = {
      segments: b.segments,
      subpathBreaks: b.subpathBreaks,
      closedSubpaths: b.closedSubpaths,
    };
    return this;
  }

  static _pointsToSegments(points, closed = false) {
    if (!Array.isArray(points) || points.length < 2) {
      return { segments: [], subpathBreaks: [], closedSubpaths: [] };
    }
    const pts = points.map(pt);
    const segments = [];
    for (let i = 0; i < pts.length - 1; i++) {
      segments.push(lineSeg(pts[i], pts[i + 1]));
    }
    if (closed) {
      const first = pts[0];
      const last = pts[pts.length - 1];
      if (Math.hypot(last.x - first.x, last.y - first.y) > 1e-9) {
        segments.push(lineSeg(last, first));
      }
    }
    return {
      segments,
      subpathBreaks: segments.length > 0 ? [0] : [],
      closedSubpaths: segments.length > 0 ? [Boolean(closed)] : [],
    };
  }

  static fromSvgPath(d, opts = {}) {
    return new VectorPath({ ...opts, d });
  }

  static fromPoints(points, opts = {}) {
    return new VectorPath({ ...opts, points });
  }

  static line(x1, y1, x2, y2, opts = {}) {
    if (typeof x1 === 'object' && x1 !== null && typeof y1 === 'object' && y1 !== null) {
      const lineOpts = typeof x2 === 'object' && x2 !== null ? x2 : {};
      const p1 = pt(x1);
      const p2 = pt(y1);
      return new VectorPath({
        ...lineOpts,
        segments: [lineSeg(p1, p2)],
        subpathBreaks: [0],
        closedSubpaths: [false],
      });
    }
    return new VectorPath({
      ...opts,
      segments: [lineSeg({ x: x1, y: y1 }, { x: x2, y: y2 })],
      subpathBreaks: [0],
      closedSubpaths: [false],
    });
  }

  static rect(x, y, width, height, opts = {}) {
    const w = Number(width) || 0;
    const h = Number(height) || 0;
    if (w <= 0 || h <= 0) {
      return new VectorPath({ ...opts, segments: [] });
    }
    const rxRaw = opts.rx ?? opts.radius ?? 0;
    const r = clamp(Number(rxRaw) || 0, 0, Math.min(w, h) * 0.5);

    if (r <= 1e-9) {
      const p0 = { x, y };
      const p1 = { x: x + w, y };
      const p2 = { x: x + w, y: y + h };
      const p3 = { x, y: y + h };
      return new VectorPath({
        ...opts,
        segments: [lineSeg(p0, p1), lineSeg(p1, p2), lineSeg(p2, p3), lineSeg(p3, p0)],
        subpathBreaks: [0],
        closedSubpaths: [true],
      });
    }

    const k = r * KAPPA;
    const x0 = x;
    const x1 = x + r;
    const x2 = x + w - r;
    const x3 = x + w;
    const y0 = y;
    const y1 = y + r;
    const y2 = y + h - r;
    const y3 = y + h;

    const segs = [];
    if (x2 - x1 > 1e-9) segs.push(lineSeg({ x: x1, y: y0 }, { x: x2, y: y0 }));
    segs.push([{ x: x2, y: y0 }, { x: x2 + k, y: y0 }, { x: x3, y: y1 - k }, { x: x3, y: y1 }]);
    if (y2 - y1 > 1e-9) segs.push(lineSeg({ x: x3, y: y1 }, { x: x3, y: y2 }));
    segs.push([{ x: x3, y: y2 }, { x: x3, y: y2 + k }, { x: x2 + k, y: y3 }, { x: x2, y: y3 }]);
    if (x2 - x1 > 1e-9) segs.push(lineSeg({ x: x2, y: y3 }, { x: x1, y: y3 }));
    segs.push([{ x: x1, y: y3 }, { x: x1 - k, y: y3 }, { x: x0, y: y2 + k }, { x: x0, y: y2 }]);
    if (y2 - y1 > 1e-9) segs.push(lineSeg({ x: x0, y: y2 }, { x: x0, y: y1 }));
    segs.push([{ x: x0, y: y1 }, { x: x0, y: y1 - k }, { x: x1 - k, y: y0 }, { x: x1, y: y0 }]);

    return new VectorPath({
      ...opts,
      segments: segs,
      subpathBreaks: [0],
      closedSubpaths: [true],
    });
  }

  static circle(cxOrR, cyOrOpts, r, opts = {}) {
    let cx = 0;
    let cy = 0;
    let radInput;
    let resolvedOpts;

    if (
      (typeof cyOrOpts === 'object' && cyOrOpts !== null)
      || (cyOrOpts == null && r === undefined)
    ) {
      radInput = cxOrR;
      resolvedOpts = cyOrOpts ?? {};
    } else {
      cx = Number(cxOrR) || 0;
      cy = Number(cyOrOpts) || 0;
      radInput = r;
      resolvedOpts = opts ?? {};
    }

    const rad = Number(radInput) || 0;
    if (rad <= 0) {
      return new VectorPath({ ...resolvedOpts, segments: [] });
    }
    const k = rad * KAPPA;
    const segs = [
      [{ x: cx + rad, y: cy }, { x: cx + rad, y: cy + k }, { x: cx + k, y: cy + rad }, { x: cx, y: cy + rad }],
      [{ x: cx, y: cy + rad }, { x: cx - k, y: cy + rad }, { x: cx - rad, y: cy + k }, { x: cx - rad, y: cy }],
      [{ x: cx - rad, y: cy }, { x: cx - rad, y: cy - k }, { x: cx - k, y: cy - rad }, { x: cx, y: cy - rad }],
      [{ x: cx, y: cy - rad }, { x: cx + k, y: cy - rad }, { x: cx + rad, y: cy - k }, { x: cx + rad, y: cy }],
    ];
    return new VectorPath({
      ...resolvedOpts,
      segments: segs,
      subpathBreaks: [0],
      closedSubpaths: [true],
    });
  }

  static arc(cx, cy, r, startAngle, endAngle, opts = {}) {
    const rad = Number(r) || 0;
    const sweep = endAngle - startAngle;
    if (rad <= 0 || !Number.isFinite(sweep) || Math.abs(sweep) <= 1e-12) {
      return new VectorPath({ ...opts, segments: [] });
    }
    const n = Math.max(1, Math.ceil(Math.abs(sweep) / (Math.PI * 0.5)));
    const delta = sweep / n;
    const k = (4 / 3) * Math.tan(delta / 4);
    const segs = [];

    for (let i = 0; i < n; i++) {
      const a0 = startAngle + i * delta;
      const a1 = a0 + delta;
      const cos0 = Math.cos(a0);
      const sin0 = Math.sin(a0);
      const cos1 = Math.cos(a1);
      const sin1 = Math.sin(a1);
      const p0 = { x: cx + rad * cos0, y: cy + rad * sin0 };
      const p1 = { x: cx + rad * cos1, y: cy + rad * sin1 };
      const c1 = { x: p0.x - k * rad * sin0, y: p0.y + k * rad * cos0 };
      const c2 = { x: p1.x + k * rad * sin1, y: p1.y - k * rad * cos1 };
      segs.push([p0, c1, c2, p1]);
    }

    if (opts.closed) {
      const first = segs[0][0];
      const last = segs[segs.length - 1][3];
      if (Math.hypot(last.x - first.x, last.y - first.y) > 1e-6) {
        segs.push(lineSeg(last, first));
      }
    }

    return new VectorPath({
      ...opts,
      segments: segs,
      subpathBreaks: [0],
      closedSubpaths: [Boolean(opts.closed)],
    });
  }

  /**
   * Extract a subcurve over normalized [t0, t1] in [0, 1].
   * Degenerate guard: returns an empty VectorPath (zero NaNs) when t1 <= t0 + 1e-12
   * or when this path has no segments.
   */
  subcurve(t0, t1, opts = {}) {
    const baseStyle = {
      stroke: this.stroke,
      fill: this.fill,
      fillRule: this.fillRule,
      fillOpacity: this.fillOpacity,
      strokeWidth: this.strokeWidth,
      lineCap: this.lineCap,
      lineJoin: this.lineJoin,
      lineDash: this.lineDash,
      lineDashOffset: this.lineDashOffset,
    };

    if (!Number.isFinite(t0) || !Number.isFinite(t1) || this.segments.length === 0) {
      return new VectorPath({ ...baseStyle, segments: [] });
    }

    const a = clamp(t0, 0, 1);
    const b = clamp(t1, 0, 1);
    if (b <= a + EPS) {
      return new VectorPath({ ...baseStyle, segments: [] });
    }

    const n = this.segments.length;
    const byArcLength = opts.byArcLength ?? this.byArcLength;

    // Build [startParam, endParam] in [0, 1] per segment
    const ranges = new Array(n);
    let useUniform = !byArcLength;
    if (byArcLength) {
      const lens = this.segments.map((s) => cubicLength(s, 24));
      const total = lens.reduce((acc, v) => acc + v, 0);
      if (total <= EPS) {
        useUniform = true;
      } else {
        let acc = 0;
        for (let i = 0; i < n; i++) {
          const next = acc + lens[i] / total;
          ranges[i] = [acc, i === n - 1 ? 1 : next];
          acc = next;
        }
      }
    }
    if (useUniform) {
      for (let i = 0; i < n; i++) {
        ranges[i] = [i / n, (i + 1) / n];
      }
    }

    const origBreaks = this.subpathBreaks.length > 0 ? this.subpathBreaks : [0];
    const breakToSubIdx = new Map();
    for (let s = 0; s < origBreaks.length; s++) {
      breakToSubIdx.set(origBreaks[s], s);
    }

    // Track start/end segment index of each original subpath for closedSubpaths preservation
    const subSpan = new Map();
    for (let s = 0; s < origBreaks.length; s++) {
      const startIdx = origBreaks[s];
      const endIdx = s + 1 < origBreaks.length ? origBreaks[s + 1] - 1 : n - 1;
      subSpan.set(s, { startIdx, endIdx });
    }

    const outSegs = [];
    const outBreaks = [];
    const outClosed = [];
    let currentOrigSub = 0;
    let firstSegOfNewSub = -1;
    let lastOrigIdxInSub = -1;
    let allFullInSub = true;

    for (let i = 0; i < n; i++) {
      if (breakToSubIdx.has(i)) {
        currentOrigSub = breakToSubIdx.get(i);
      }
      const [s0, s1] = ranges[i];
      const span = s1 - s0;
      if (span <= EPS || s1 <= a + EPS || s0 >= b - EPS) {
        continue;
      }

      const u0 = clamp((a - s0) / span, 0, 1);
      const u1 = clamp((b - s0) / span, 0, 1);
      if (u1 <= u0 + EPS) continue;

      const seg = this.segments[i];
      let piece;
      const fullSeg = u0 <= EPS && u1 >= 1 - EPS;
      if (fullSeg) {
        piece = cloneSeg(seg);
      } else if (u0 <= EPS) {
        piece = splitCubicAt(seg, u1)[0];
      } else if (u1 >= 1 - EPS) {
        piece = splitCubicAt(seg, u0)[1];
      } else {
        const [left] = splitCubicAt(seg, u1);
        const [, mid] = splitCubicAt(left, u0 / u1);
        piece = mid;
      }

      const isNewSub = outSegs.length === 0 || breakToSubIdx.has(i) || i !== lastOrigIdxInSub + 1;
      if (isNewSub) {
        if (outBreaks.length > 0) {
          const prevSubIdx = breakToSubIdx.get(firstSegOfNewSub) ?? 0;
          const prevMeta = subSpan.get(prevSubIdx);
          const complete = Boolean(
            this.closedSubpaths[prevSubIdx]
            && allFullInSub
            && prevMeta
            && firstSegOfNewSub === prevMeta.startIdx
            && lastOrigIdxInSub === prevMeta.endIdx
          );
          outClosed.push(complete);
        }
        outBreaks.push(outSegs.length);
        firstSegOfNewSub = i;
        allFullInSub = fullSeg;
      } else {
        allFullInSub = allFullInSub && fullSeg;
      }

      lastOrigIdxInSub = i;
      outSegs.push(piece);
    }

    if (outBreaks.length > 0) {
      const subIdx = (() => {
        for (let s = origBreaks.length - 1; s >= 0; s--) {
          if (firstSegOfNewSub >= origBreaks[s]) return s;
        }
        return 0;
      })();
      const meta = subSpan.get(subIdx);
      const complete = Boolean(
        this.closedSubpaths[subIdx]
        && allFullInSub
        && meta
        && firstSegOfNewSub === meta.startIdx
        && lastOrigIdxInSub === meta.endIdx
      );
      outClosed.push(complete);
    }

    return new VectorPath({
      ...baseStyle,
      segments: outSegs,
      subpathBreaks: outBreaks,
      closedSubpaths: outClosed,
    });
  }

  /**
   * Resolve active segments/subpaths after morphAlpha and drawStart/drawEnd/drawProgress.
   */
  _getActiveGeometry() {
    let baseSegs = this.segments;
    let baseBreaks = this.subpathBreaks;
    let baseClosed = this.closedSubpaths;

    if (this._morphAlignedA && this._morphAlignedB && this.morphAlpha > EPS) {
      const m = this.morphAlpha;
      const segsA = this._morphAlignedA.segments;
      const segsB = this._morphAlignedB.segments;
      baseSegs = new Array(segsA.length);
      for (let i = 0; i < segsA.length; i++) {
        baseSegs[i] = [
          lerpPt(segsA[i][0], segsB[i][0], m),
          lerpPt(segsA[i][1], segsB[i][1], m),
          lerpPt(segsA[i][2], segsB[i][2], m),
          lerpPt(segsA[i][3], segsB[i][3], m),
        ];
      }
      const useB = m >= 0.5;
      baseBreaks = useB ? this._morphAlignedB.subpathBreaks : this._morphAlignedA.subpathBreaks;
      baseClosed = useB ? this._morphAlignedB.closedSubpaths : this._morphAlignedA.closedSubpaths;
    }

    const startVal = Number(this.drawStart ?? 0);
    const endVal = Number(this.drawEnd ?? 1);
    const progVal = Number(this.drawProgress ?? 1);
    const start = clamp(Number.isFinite(startVal) ? startVal : 0, 0, 1);
    const endRaw = clamp(Number.isFinite(endVal) ? endVal : 1, 0, 1);
    const prog = clamp(Number.isFinite(progVal) ? progVal : 1, 0, 1);
    const effEnd = start + (endRaw - start) * prog;

    if (baseSegs.length === 0 || effEnd <= start + EPS) {
      return { segments: [], subpathBreaks: [], closedSubpaths: [], isFull: false };
    }

    if (start <= EPS && effEnd >= 1 - EPS) {
      return {
        segments: baseSegs,
        subpathBreaks: baseBreaks,
        closedSubpaths: baseClosed,
        isFull: true,
      };
    }

    const temp = baseSegs === this.segments
      ? this
      : new VectorPath({
          segments: baseSegs,
          subpathBreaks: baseBreaks,
          closedSubpaths: baseClosed,
          byArcLength: this.byArcLength,
        });
    const sub = temp.subcurve(start, effEnd, { byArcLength: this.byArcLength });
    return {
      segments: sub.segments,
      subpathBreaks: sub.subpathBreaks,
      closedSubpaths: sub.closedSubpaths,
      isFull: false,
    };
  }

  toSvgPath(opts = {}) {
    return serializeSvgPath(this.segments, {
      subpathBreaks: this.subpathBreaks,
      closedSubpaths: this.closedSubpaths,
      ...opts,
    });
  }

  getLength(stepsPerSegment = 24) {
    let total = 0;
    for (const seg of this.segments) {
      total += cubicLength(seg, stepsPerSegment);
    }
    return total;
  }

  _locateParam(segs, t, byArcLength = this.byArcLength) {
    const n = segs.length;
    if (n === 0) return null;
    const u = clamp(t, 0, 1);

    if (byArcLength) {
      const lens = segs.map((s) => cubicLength(s, 24));
      const total = lens.reduce((acc, v) => acc + v, 0);
      if (total > EPS) {
        const targetDist = u * total;
        let acc = 0;
        for (let i = 0; i < n; i++) {
          const next = i === n - 1 ? total : acc + lens[i];
          if (targetDist <= next + EPS || i === n - 1) {
            const span = next - acc;
            const localU = span > EPS ? clamp((targetDist - acc) / span, 0, 1) : 0;
            return { segIdx: i, localU };
          }
          acc = next;
        }
      }
    }

    const scaled = u * n;
    const segIdx = Math.min(n - 1, Math.floor(scaled));
    const localU = u >= 1 ? 1 : clamp(scaled - segIdx, 0, 1);
    return { segIdx, localU };
  }

  /**
   * Sample point on the path at normalized parameter `t` in [0, 1].
   */
  getPointAt(t, opts = {}) {
    if (typeof t !== 'number' || !Number.isFinite(t)) {
      throw new RangeError(`VectorPath.getPointAt expects finite t, got ${t}`);
    }
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    const segs = safeOpts.active ? this._getActiveGeometry().segments : this.segments;
    if (!segs || segs.length === 0) {
      return null;
    }
    const loc = this._locateParam(segs, t, safeOpts.byArcLength ?? this.byArcLength);
    if (!loc) return null;
    const p = cubicPointAt(segs[loc.segIdx], loc.localU);
    if (safeOpts.world === true) {
      return transformPoint(this.getWorldMatrix(), p.x, p.y);
    }
    return p;
  }

  /**
   * Sample tangent vector on the path at normalized parameter `t` in [0, 1].
   * Normalized by default (`opts.normalize !== false`).
   */
  getTangentAt(t, opts = {}) {
    if (typeof t !== 'number' || !Number.isFinite(t)) {
      throw new RangeError(`VectorPath.getTangentAt expects finite t, got ${t}`);
    }
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    const segs = safeOpts.active ? this._getActiveGeometry().segments : this.segments;
    if (!segs || segs.length === 0) {
      return null;
    }
    const byArcLength = safeOpts.byArcLength ?? this.byArcLength;
    const u = clamp(t, 0, 1);
    const loc = this._locateParam(segs, u, byArcLength);
    if (!loc) return null;

    let d = cubicTangentAt(segs[loc.segIdx], loc.localU);
    if (Math.hypot(d.x, d.y) < 1e-10) {
      const h = 1e-4;
      const pA = this.getPointAt(Math.max(0, u - h), { byArcLength, active: safeOpts.active });
      const pB = this.getPointAt(Math.min(1, u + h), { byArcLength, active: safeOpts.active });
      if (pA && pB) {
        d = { x: pB.x - pA.x, y: pB.y - pA.y };
      }
    }

    if (safeOpts.world === true) {
      const m = this.getWorldMatrix();
      d = {
        x: m[0] * d.x + m[2] * d.y,
        y: m[1] * d.x + m[3] * d.y,
      };
    }

    if (safeOpts.normalize !== false) {
      const mag = Math.hypot(d.x, d.y);
      if (mag > EPS) {
        return { x: d.x / mag, y: d.y / mag };
      }
      return { x: 1, y: 0 };
    }
    return d;
  }

  /**
   * Return an independent deep clone of this VectorPath (without copying `id` unless overridden).
   */
  clone(opts = {}) {
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    return new VectorPath({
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
      clipRect: this.clipRect ? deepClone(this.clipRect) : null,
      clipShape: this.clipShape ? deepClone(this.clipShape) : null,
      meta: this.meta ? deepClone(this.meta) : {},
      glowColor: this.glowColor,
      glowBlur: this.glowBlur,
      blendMode: this.blendMode,
      stroke: this.stroke,
      fill: this.fill,
      fillRule: this.fillRule,
      fillOpacity: this.fillOpacity,
      fillDuringDraw: this.fillDuringDraw,
      strokeWidth: this.strokeWidth,
      lineCap: this.lineCap,
      lineJoin: this.lineJoin,
      lineDash: [...this.lineDash],
      lineDashOffset: this.lineDashOffset,
      drawStart: this.drawStart,
      drawEnd: this.drawEnd,
      drawProgress: this.drawProgress,
      byArcLength: this.byArcLength,
      segments: this.segments.map(cloneSeg),
      subpathBreaks: [...this.subpathBreaks],
      closedSubpaths: [...this.closedSubpaths],
      ...safeOpts,
    });
  }

  /**
   * Mutate this VectorPath's geometry (and style unless `opts.geometryOnly === true`)
   * to match `otherPath` (Manim `mobject.become(other)`).
   */
  become(otherPath, opts = {}) {
    if (!(otherPath instanceof VectorPath)) {
      throw new TypeError(`VectorPath.become requires a VectorPath instance, got ${otherPath === null ? 'null' : typeof otherPath}`);
    }
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    this.segments = otherPath.segments.map(cloneSeg);
    this.subpathBreaks = [...otherPath.subpathBreaks];
    this.closedSubpaths = [...otherPath.closedSubpaths];
    this._morphAlignedA = null;
    this._morphAlignedB = null;
    this.morphAlpha = 0;

    if (safeOpts.geometryOnly !== true) {
      this.stroke = otherPath.stroke;
      this.fill = otherPath.fill;
      this.fillRule = otherPath.fillRule;
      this.fillOpacity = otherPath.fillOpacity;
      this.fillDuringDraw = otherPath.fillDuringDraw;
      this.strokeWidth = otherPath.strokeWidth;
      this.lineCap = otherPath.lineCap;
      this.lineJoin = otherPath.lineJoin;
      this.lineDash = [...otherPath.lineDash];
      this.lineDashOffset = otherPath.lineDashOffset;
    }
    if (safeOpts.matchTransform === true) {
      this.x = otherPath.x;
      this.y = otherPath.y;
      this.scaleX = otherPath.scaleX;
      this.scaleY = otherPath.scaleY;
      this.rotation = otherPath.rotation;
    }
    return this;
  }

  /**
   * Apply a pointwise warp `fn(x, y) -> { x, y } | [x, y]` to all Bézier control points,
   * optionally subdividing each cubic segment into `subdivideSteps` pieces first.
   */
  applyFunction(fn, opts = {}) {
    if (typeof fn !== 'function') {
      throw new TypeError(`VectorPath.applyFunction requires a function fn(x, y), got ${typeof fn}`);
    }
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    const subdivideSteps = safeOpts.subdivideSteps ?? 1;
    if (typeof subdivideSteps !== 'number' || !Number.isInteger(subdivideSteps) || subdivideSteps < 1) {
      throw new RangeError(`VectorPath.applyFunction subdivideSteps must be an integer >= 1, got ${subdivideSteps}`);
    }

    let segs = this.segments.map(cloneSeg);
    let breaks = [...this.subpathBreaks];
    if (subdivideSteps > 1 && segs.length > 0) {
      const nextSegs = [];
      const breakSet = new Set(breaks);
      const nextBreaks = [];
      for (let i = 0; i < segs.length; i++) {
        if (breakSet.has(i)) nextBreaks.push(nextSegs.length);
        let remaining = segs[i];
        for (let k = 0; k < subdivideSteps; k++) {
          if (k === subdivideSteps - 1) {
            nextSegs.push(remaining);
          } else {
            const frac = 1 / (subdivideSteps - k);
            const [left, right] = splitCubicAt(remaining, frac);
            nextSegs.push(left);
            remaining = right;
          }
        }
      }
      segs = nextSegs;
      breaks = nextBreaks;
    }

    const mapPoint = (p) => {
      const res = fn(p.x, p.y);
      let nx;
      let ny;
      if (Array.isArray(res) && res.length >= 2) {
        nx = res[0];
        ny = res[1];
      } else if (res && typeof res === 'object') {
        nx = res.x;
        ny = res.y;
      } else {
        throw new TypeError('VectorPath.applyFunction callback must return { x, y } or [x, y]');
      }
      if (typeof nx !== 'number' || !Number.isFinite(nx) || typeof ny !== 'number' || !Number.isFinite(ny)) {
        throw new RangeError(`VectorPath.applyFunction produced non-finite coordinates (${nx}, ${ny})`);
      }
      return { x: nx, y: ny };
    };

    this.segments = segs.map(([p0, c1, c2, p1]) => [
      mapPoint(p0),
      mapPoint(c1),
      mapPoint(c2),
      mapPoint(p1),
    ]);
    this.subpathBreaks = breaks;
    this._morphAlignedA = null;
    this._morphAlignedB = null;
    return this;
  }

  /**
   * Apply a 2x2 linear matrix (`[a, b, c, d]` or `[[a, b], [c, d]]`) or 6-element
   * Canvas2D affine matrix (`[a, b, c, d, e, f]`) to all control points in place.
   */
  applyMatrix(m) {
    if (!Array.isArray(m)) {
      throw new TypeError('VectorPath.applyMatrix requires a 2x2, 4-element, or 6-element matrix array');
    }
    let fn;
    if (m.length === 2 && Array.isArray(m[0]) && Array.isArray(m[1])) {
      if (m[0].length !== 2 || m[1].length !== 2) {
        throw new RangeError('VectorPath.applyMatrix 2x2 matrix rows must have length 2');
      }
      const [a, b] = m[0];
      const [c, d] = m[1];
      if (![a, b, c, d].every((v) => typeof v === 'number' && Number.isFinite(v))) {
        throw new RangeError('VectorPath.applyMatrix entries must be finite numbers');
      }
      fn = (x, y) => ({ x: a * x + b * y, y: c * x + d * y });
    } else if (m.length === 4) {
      const [a, b, c, d] = m;
      if (![a, b, c, d].every((v) => typeof v === 'number' && Number.isFinite(v))) {
        throw new RangeError('VectorPath.applyMatrix entries must be finite numbers');
      }
      fn = (x, y) => ({ x: a * x + b * y, y: c * x + d * y });
    } else if (m.length === 6) {
      const [a, b, c, d, e, f] = m;
      if (![a, b, c, d, e, f].every((v) => typeof v === 'number' && Number.isFinite(v))) {
        throw new RangeError('VectorPath.applyMatrix entries must be finite numbers');
      }
      fn = (x, y) => ({ x: a * x + c * y + e, y: b * x + d * y + f });
    } else {
      throw new RangeError(`VectorPath.applyMatrix expects 2x2, 4, or 6 entries, got length ${m.length}`);
    }
    return this.applyFunction(fn, { subdivideSteps: 1 });
  }

  getLocalBounds({ includeStroke = false } = {}) {
    const { segments } = this._getActiveGeometry();
    if (!segments || segments.length === 0) {
      return { x: 0, y: 0, width: 0, height: 0 };
    }

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;

    for (const seg of segments) {
      const b = cubicBounds(seg);
      if (b.minX < minX) minX = b.minX;
      if (b.minY < minY) minY = b.minY;
      if (b.maxX > maxX) maxX = b.maxX;
      if (b.maxY > maxY) maxY = b.maxY;
    }

    const pad = includeStroke && this.stroke ? Math.max(0, this.strokeWidth * 0.5) : 0;
    return {
      x: minX - pad,
      y: minY - pad,
      width: Math.max(0, maxX - minX) + pad * 2,
      height: Math.max(0, maxY - minY) + pad * 2,
    };
  }

  draw(ctx) {
    const { segments, subpathBreaks, closedSubpaths, isFull } = this._getActiveGeometry();
    if (!segments || segments.length === 0) return;

    const breakSet = new Set(subpathBreaks && subpathBreaks.length > 0 ? subpathBreaks : [0]);

    ctx.save();
    ctx.beginPath();

    let subIdx = -1;
    for (let i = 0; i < segments.length; i++) {
      const [p0, c1, c2, p1] = segments[i];
      const prevP1 = i > 0 ? segments[i - 1][3] : null;
      const isBreak = i === 0
        || breakSet.has(i)
        || (prevP1 && Math.hypot(p0.x - prevP1.x, p0.y - prevP1.y) > 1e-5);

      if (isBreak) {
        if (subIdx >= 0 && closedSubpaths[subIdx] && typeof ctx.closePath === 'function') {
          ctx.closePath();
        }
        subIdx++;
        ctx.moveTo(p0.x, p0.y);
      }
      ctx.bezierCurveTo(c1.x, c1.y, c2.x, c2.y, p1.x, p1.y);
    }

    if (subIdx >= 0 && closedSubpaths[subIdx] && typeof ctx.closePath === 'function') {
      ctx.closePath();
    }

    const canFill = this.fill && this.fillOpacity > 0.001 && (isFull || !this.stroke || this.fillDuringDraw);
    if (canFill) {
      const prevAlpha = ctx.globalAlpha;
      ctx.globalAlpha = prevAlpha * clamp(this.fillOpacity, 0, 1);
      ctx.fillStyle = this.fill;
      ctx.fill(this.fillRule);
      ctx.globalAlpha = prevAlpha;
    }

    if (this.stroke && this.strokeWidth > 0) {
      ctx.strokeStyle = this.stroke;
      ctx.lineWidth = this.strokeWidth;
      ctx.lineCap = this.lineCap;
      ctx.lineJoin = this.lineJoin;
      if (Array.isArray(this.lineDash) && this.lineDash.length > 0 && typeof ctx.setLineDash === 'function') {
        ctx.setLineDash(this.lineDash);
        if ('lineDashOffset' in ctx) ctx.lineDashOffset = this.lineDashOffset;
      }
      ctx.stroke();
    }

    ctx.restore();
  }
}

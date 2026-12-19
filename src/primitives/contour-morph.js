/**
 * Flubber-Grade Contour Morph Primitive
 * - Uniform arc-length ring resampling (`resampleRing`)
 * - Signed-area CCW winding normalization
 * - O(N^2) minimum-cost cyclic vertex rotation alignment (`alignRingRotation`)
 * - Multi-subpath area pairing & centroid collapse/split (`alignContours`, `morphPaths`)
 * - `MorphShape` Node with Canvas2D rendering, exact `getLocalBounds()`, and `morphTo()`
 */

import { Node, deepClone } from '../core/node.js';
import { PALETTE } from '../core/palette.js';
import { clamp, lerp } from '../core/easing.js';
import { VectorPath, cubicPointAt, parseSvgPath } from './vector-path.js';

const EPS = 1e-9;

function numOr(v, fallback) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function pt(p) {
  if (Array.isArray(p)) {
    const x = Number(p[0]);
    const y = Number(p[1]);
    return { x: Number.isFinite(x) ? x : 0, y: Number.isFinite(y) ? y : 0 };
  }
  const x = Number(p?.x);
  const y = Number(p?.y);
  return { x: Number.isFinite(x) ? x : 0, y: Number.isFinite(y) ? y : 0 };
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

function isCubicSeg(item) {
  return Array.isArray(item)
    && item.length === 4
    && item[0] && typeof item[0] === 'object' && !Array.isArray(item[0]) && 'x' in item[0];
}

function isPointLike(item) {
  if (Array.isArray(item)) {
    return item.length >= 2 && typeof item[0] === 'number' && typeof item[1] === 'number';
  }
  return item && typeof item === 'object' && ('x' in item) && ('y' in item);
}

function signedArea2(ring) {
  let sum = 0;
  const n = ring.length;
  for (let i = 0; i < n; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % n];
    sum += a.x * b.y - b.x * a.y;
  }
  return sum;
}

function ringCentroid(ring) {
  if (!ring || ring.length === 0) return { x: 0, y: 0 };
  let sx = 0;
  let sy = 0;
  for (const p of ring) {
    sx += p.x;
    sy += p.y;
  }
  return { x: sx / ring.length, y: sy / ring.length };
}

function ringMetrics(ring) {
  if (!ring || ring.length === 0) {
    return { bboxArea: 0, absArea: 0, centroid: { x: 0, y: 0 } };
  }
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of ring) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  const bboxArea = Math.max(0, maxX - minX) * Math.max(0, maxY - minY);
  const absArea = Math.abs(signedArea2(ring)) * 0.5;
  return { bboxArea, absArea, centroid: ringCentroid(ring) };
}

function flattenSegmentsToPolylines(segments, subpathBreaks, closedSubpaths, samplesPerSegment) {
  if (!Array.isArray(segments) || segments.length === 0) {
    return { rings: [], closed: [] };
  }

  const n = segments.length;
  const breaks = Array.isArray(subpathBreaks) && subpathBreaks.length > 0
    ? [...new Set(subpathBreaks.filter((idx) => Number.isInteger(idx) && idx >= 0 && idx < n))].sort((a, b) => a - b)
    : [];

  if (breaks.length === 0 || breaks[0] !== 0) {
    breaks.unshift(0);
  }
  // Also split on explicit endpoint discontinuities if subpathBreaks was omitted
  const breakSet = new Set(breaks);
  for (let i = 1; i < n; i++) {
    if (!breakSet.has(i)) {
      const prevEnd = segments[i - 1]?.[3];
      const currStart = segments[i]?.[0];
      if (prevEnd && currStart && Math.hypot(currStart.x - prevEnd.x, currStart.y - prevEnd.y) > 1e-4) {
        breakSet.add(i);
      }
    }
  }
  const resolvedBreaks = [...breakSet].sort((a, b) => a - b);

  const rings = [];
  const closed = [];
  const steps = Math.max(1, Math.floor(numOr(samplesPerSegment, 12)));

  for (let s = 0; s < resolvedBreaks.length; s++) {
    const startIdx = resolvedBreaks[s];
    const endIdx = s + 1 < resolvedBreaks.length ? resolvedBreaks[s + 1] : n;
    if (endIdx <= startIdx) continue;

    const ring = [];
    const firstPt = cubicPointAt(segments[startIdx], 0);
    if (Number.isFinite(firstPt.x) && Number.isFinite(firstPt.y)) {
      ring.push({ x: firstPt.x, y: firstPt.y });
    }

    for (let i = startIdx; i < endIdx; i++) {
      const seg = segments[i];
      for (let k = 1; k <= steps; k++) {
        const p = cubicPointAt(seg, k / steps);
        if (Number.isFinite(p.x) && Number.isFinite(p.y)) {
          ring.push({ x: p.x, y: p.y });
        }
      }
    }

    let isClosed = false;
    if (Array.isArray(closedSubpaths) && closedSubpaths[s] !== undefined) {
      isClosed = Boolean(closedSubpaths[s]);
    } else if (ring.length > 2) {
      const first = ring[0];
      const last = ring[ring.length - 1];
      isClosed = Math.hypot(last.x - first.x, last.y - first.y) < 1e-4;
    }

    if (isClosed && ring.length > 2) {
      const first = ring[0];
      const last = ring[ring.length - 1];
      if (Math.hypot(last.x - first.x, last.y - first.y) < 1e-5) {
        ring.pop();
      }
    }

    if (ring.length > 0) {
      rings.push(ring);
      closed.push(isClosed);
    }
  }

  return { rings, closed };
}

/**
 * Flatten a VectorPath, SVG path `d` string, segments array, or point array(s) into polylines.
 * Returns { rings: Array<Array<{ x, y }>>, closed: boolean[] }.
 */
export function flattenPathToPolylines(input, opts = {}) {
  const samplesPerSegment = Math.max(1, Math.floor(numOr(opts.samplesPerSegment, 12)));
  if (!input) {
    return { rings: [], closed: [] };
  }

  if (typeof input === 'string') {
    const parsed = parseSvgPath(input);
    return flattenSegmentsToPolylines(
      parsed.segments,
      parsed.subpathBreaks,
      parsed.closedSubpaths,
      samplesPerSegment
    );
  }

  if (input instanceof VectorPath || (typeof input === 'object' && Array.isArray(input.segments))) {
    return flattenSegmentsToPolylines(
      input.segments,
      input.subpathBreaks,
      input.closedSubpaths,
      samplesPerSegment
    );
  }

  if (Array.isArray(input)) {
    if (input.length === 0) return { rings: [], closed: [] };
    if (isCubicSeg(input[0])) {
      return flattenSegmentsToPolylines(input, opts.subpathBreaks, opts.closedSubpaths, samplesPerSegment);
    }
    if (isPointLike(input[0])) {
      const ring = input.map(pt);
      const isClosed = opts.closed !== undefined ? Boolean(opts.closed) : true;
      if (isClosed && ring.length > 2 && Math.hypot(ring[ring.length - 1].x - ring[0].x, ring[ring.length - 1].y - ring[0].y) < 1e-5) {
        ring.pop();
      }
      return { rings: [ring], closed: [isClosed] };
    }
    if (Array.isArray(input[0])) {
      const rings = [];
      const closed = [];
      const defaultClosed = opts.closed !== undefined ? Boolean(opts.closed) : true;
      input.forEach((sub, idx) => {
        if (!Array.isArray(sub) || sub.length === 0) return;
        const ring = sub.map(pt);
        const isClosed = Array.isArray(opts.closedSubpaths) && opts.closedSubpaths[idx] !== undefined
          ? Boolean(opts.closedSubpaths[idx])
          : defaultClosed;
        if (isClosed && ring.length > 2 && Math.hypot(ring[ring.length - 1].x - ring[0].x, ring[ring.length - 1].y - ring[0].y) < 1e-5) {
          ring.pop();
        }
        rings.push(ring);
        closed.push(isClosed);
      });
      return { rings, closed };
    }
  }

  return { rings: [], closed: [] };
}

/**
 * Resample a polyline or closed ring uniformly along arc length to `count` vertices.
 * For closed rings with `normalizeWinding !== false`, normalizes signed area to CCW (`>= 0`).
 * Degenerate zero-length rings collapse safely to `count` copies of centroid without NaN.
 */
export function resampleRing(points, count = 128, closed = true, opts = {}) {
  const n = Math.max(3, Math.floor(numOr(count, 128)));
  if (!Array.isArray(points) || points.length === 0) {
    return Array.from({ length: n }, () => ({ x: 0, y: 0 }));
  }

  const pts = [];
  for (const raw of points) {
    const p = pt(raw);
    if (Number.isFinite(p.x) && Number.isFinite(p.y)) {
      pts.push(p);
    }
  }

  if (pts.length === 0) {
    return Array.from({ length: n }, () => ({ x: 0, y: 0 }));
  }

  if (closed && pts.length > 2) {
    const first = pts[0];
    const last = pts[pts.length - 1];
    if (Math.hypot(last.x - first.x, last.y - first.y) < 1e-6) {
      pts.pop();
    }
  }

  if (pts.length === 1) {
    return Array.from({ length: n }, () => ({ x: pts[0].x, y: pts[0].y }));
  }

  if (closed && opts.normalizeWinding !== false) {
    if (signedArea2(pts) < -1e-12) {
      pts.reverse();
    }
  }

  const m = pts.length;
  const edgeCount = closed ? m : m - 1;
  const cum = new Array(edgeCount + 1);
  cum[0] = 0;

  for (let i = 0; i < edgeCount; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % m];
    cum[i + 1] = cum[i] + Math.hypot(b.x - a.x, b.y - a.y);
  }

  const totalLen = cum[edgeCount];
  if (totalLen <= EPS) {
    const c = ringCentroid(pts);
    return Array.from({ length: n }, () => ({ x: c.x, y: c.y }));
  }

  const out = new Array(n);
  let edgeIdx = 0;
  for (let i = 0; i < n; i++) {
    const targetS = closed ? (i / n) * totalLen : (i / (n - 1)) * totalLen;
    while (edgeIdx < edgeCount - 1 && cum[edgeIdx + 1] < targetS - 1e-12) {
      edgeIdx++;
    }
    const s0 = cum[edgeIdx];
    const s1 = cum[edgeIdx + 1];
    const segLen = s1 - s0;
    const frac = segLen > EPS ? clamp((targetS - s0) / segLen, 0, 1) : 0;
    const a = pts[edgeIdx];
    const b = pts[(edgeIdx + 1) % m];
    out[i] = lerpPt(a, b, frac);
  }

  return out;
}

/**
 * Align vertex ordering between two resampled rings.
 * Closed rings: O(N^2) minimum-cost cyclic shift k* minimizing sum of squared vertex distances.
 * Open polylines: compares forward vs reversed orientation without cyclic wrap.
 */
export function alignRingRotation(ringA, ringB, opts = {}) {
  const closed = opts.closed !== undefined ? Boolean(opts.closed) : true;
  if (!Array.isArray(ringA) || ringA.length === 0 || !Array.isArray(ringB) || ringB.length === 0) {
    return { ringA: [], ringB: [], offset: 0, reversed: false, cost: 0 };
  }

  const targetCount = ringA.length === ringB.length
    ? ringA.length
    : Math.max(ringA.length, ringB.length, 3);
  const aPts = ringA.length === targetCount
    ? ringA.map(pt)
    : resampleRing(ringA, targetCount, closed, { normalizeWinding: false });
  const bPts = ringB.length === targetCount
    ? ringB.map(pt)
    : resampleRing(ringB, targetCount, closed, { normalizeWinding: false });

  const n = aPts.length;

  if (!closed) {
    let costFwd = 0;
    let costRev = 0;
    for (let i = 0; i < n; i++) {
      const a = aPts[i];
      const bf = bPts[i];
      const br = bPts[n - 1 - i];
      costFwd += (a.x - bf.x) ** 2 + (a.y - bf.y) ** 2;
      costRev += (a.x - br.x) ** 2 + (a.y - br.y) ** 2;
    }
    const reversed = costRev < costFwd - 1e-12;
    const outB = reversed ? bPts.slice().reverse() : bPts;
    return {
      ringA: aPts,
      ringB: outB,
      offset: 0,
      reversed,
      cost: reversed ? costRev : costFwd,
    };
  }

  let bestOffset = 0;
  let bestCost = Infinity;

  for (let k = 0; k < n; k++) {
    let cost = 0;
    for (let i = 0; i < n; i++) {
      const a = aPts[i];
      const b = bPts[(i + k) % n];
      const dx = a.x - b.x;
      const dy = a.y - b.y;
      cost += dx * dx + dy * dy;
      if (cost >= bestCost) break;
    }
    if (cost < bestCost - 1e-12) {
      bestCost = cost;
      bestOffset = k;
    }
  }

  const alignedB = new Array(n);
  for (let i = 0; i < n; i++) {
    alignedB[i] = { ...bPts[(i + bestOffset) % n] };
  }

  return {
    ringA: aPts,
    ringB: alignedB,
    offset: bestOffset,
    reversed: false,
    cost: bestCost,
  };
}

function ringToSegments(ring, closed, smooth = false) {
  const n = ring.length;
  if (n < 2) return [];
  const segs = [];

  if (!smooth) {
    const count = closed ? n : n - 1;
    for (let i = 0; i < count; i++) {
      segs.push(lineSeg(ring[i], ring[(i + 1) % n]));
    }
    return segs;
  }

  // Smooth Catmull-Rom cubic Bezier approximation
  const count = closed ? n : n - 1;
  for (let i = 0; i < count; i++) {
    const p0 = ring[i];
    const p1 = ring[(i + 1) % n];
    const pPrev = closed ? ring[(i - 1 + n) % n] : ring[Math.max(0, i - 1)];
    const pNext = closed ? ring[(i + 2) % n] : ring[Math.min(n - 1, i + 2)];
    const c1 = {
      x: p0.x + (p1.x - pPrev.x) / 6,
      y: p0.y + (p1.y - pPrev.y) / 6,
    };
    const c2 = {
      x: p1.x - (pNext.x - p0.x) / 6,
      y: p1.y - (pNext.y - p0.y) / 6,
    };
    segs.push([pt(p0), c1, c2, pt(p1)]);
  }
  return segs;
}

function buildRingPairs(pathA, pathB, opts = {}) {
  const samples = Math.max(3, Math.floor(numOr(opts.samples, 128)));
  const samplesPerSegment = Math.max(1, Math.floor(numOr(opts.samplesPerSegment, 12)));
  const normalizeWinding = opts.normalizeWinding !== false;

  const flatA = flattenPathToPolylines(pathA, { samplesPerSegment });
  const flatB = flattenPathToPolylines(pathB, { samplesPerSegment });

  const prepSubpaths = (flat) => flat.rings
    .map((ring, idx) => {
      const closed = Boolean(flat.closed[idx]);
      const resampled = resampleRing(ring, samples, closed, { normalizeWinding });
      const metrics = ringMetrics(resampled);
      return {
        ring: resampled,
        closed,
        idx,
        ...metrics,
      };
    })
    .sort((a, b) => (b.bboxArea - a.bboxArea) || (b.absArea - a.absArea) || (a.idx - b.idx));

  const subsA = prepSubpaths(flatA);
  const subsB = prepSubpaths(flatB);
  const m = subsA.length;
  const k = subsB.length;
  const pairs = [];

  const matchedCount = Math.min(m, k);
  for (let i = 0; i < matchedCount; i++) {
    const sa = subsA[i];
    const sb = subsB[i];
    const closedPair = sa.closed && sb.closed;
    const aligned = alignRingRotation(sa.ring, sb.ring, { closed: closedPair });
    pairs.push({
      ringA: aligned.ringA,
      ringB: aligned.ringB,
      closedA: sa.closed,
      closedB: sb.closed,
      kind: 'matched',
    });
  }

  const findNearestCentroid = (targetCentroid, list) => {
    if (list.length === 0) return null;
    let best = list[0];
    let bestDist = Infinity;
    for (const item of list) {
      const d = Math.hypot(targetCentroid.x - item.centroid.x, targetCentroid.y - item.centroid.y);
      if (d < bestDist) {
        bestDist = d;
        best = item;
      }
    }
    return best.centroid;
  };

  for (let i = matchedCount; i < m; i++) {
    const sa = subsA[i];
    const anchor = findNearestCentroid(sa.centroid, subsB) ?? sa.centroid;
    pairs.push({
      ringA: sa.ring,
      ringB: Array.from({ length: samples }, () => ({ x: anchor.x, y: anchor.y })),
      closedA: sa.closed,
      closedB: sa.closed,
      kind: 'fromOnly',
    });
  }

  for (let j = matchedCount; j < k; j++) {
    const sb = subsB[j];
    const anchor = findNearestCentroid(sb.centroid, subsA) ?? sb.centroid;
    pairs.push({
      ringA: Array.from({ length: samples }, () => ({ x: anchor.x, y: anchor.y })),
      ringB: sb.ring,
      closedA: sb.closed,
      closedB: sb.closed,
      kind: 'toOnly',
    });
  }

  return pairs;
}

function extractStyle(pathLike) {
  if (pathLike instanceof VectorPath) {
    return {
      stroke: pathLike.stroke,
      fill: pathLike.fill,
      fillRule: pathLike.fillRule,
      fillOpacity: pathLike.fillOpacity,
      strokeOpacity: pathLike.strokeOpacity ?? 1,
      strokeWidth: pathLike.strokeWidth,
      lineCap: pathLike.lineCap,
      lineJoin: pathLike.lineJoin,
    };
  }
  return {
    stroke: PALETTE.inkPure,
    fill: null,
    fillRule: 'nonzero',
    fillOpacity: 1,
    strokeOpacity: 1,
    strokeWidth: 2,
    lineCap: 'round',
    lineJoin: 'round',
  };
}

/**
 * Align two paths using Flubber contour alignment into equal-segment-count VectorPaths.
 * Used by `VectorPath.setMorphTarget(..., { mode: 'flubber' })`.
 */
export function alignContours(pathA, pathB, opts = {}) {
  const styleA = extractStyle(pathA);
  const styleB = extractStyle(pathB);
  const smooth = Boolean(opts.smooth ?? false);
  const pairs = buildRingPairs(pathA, pathB, opts);

  if (pairs.length === 0) {
    return [
      new VectorPath({ ...styleA, segments: [] }),
      new VectorPath({ ...styleB, segments: [] }),
    ];
  }

  const segsA = [];
  const segsB = [];
  const breaksA = [];
  const breaksB = [];
  const closedA = [];
  const closedB = [];

  for (const pair of pairs) {
    if (pair.closedA === pair.closedB) {
      const sA = ringToSegments(pair.ringA, pair.closedA, smooth);
      const sB = ringToSegments(pair.ringB, pair.closedB, smooth);
      if (sA.length === 0 || sB.length === 0) continue;
      breaksA.push(segsA.length);
      breaksB.push(segsB.length);
      closedA.push(pair.closedA);
      closedB.push(pair.closedB);
      segsA.push(...sA);
      segsB.push(...sB);
    } else {
      // One ring is open (N-1 segs) and one is closed (N segs): pad open ring with
      // a zero-length terminal segment so both subpaths match N segments without
      // adding a spurious return line to the open curve at alpha = 0.
      const sA = ringToSegments(pair.ringA, pair.closedA, smooth);
      const sB = ringToSegments(pair.ringB, pair.closedB, smooth);
      if (!pair.closedA && sA.length > 0) {
        const tail = pair.ringA[pair.ringA.length - 1];
        sA.push(lineSeg(tail, tail));
      }
      if (!pair.closedB && sB.length > 0) {
        const tail = pair.ringB[pair.ringB.length - 1];
        sB.push(lineSeg(tail, tail));
      }
      if (sA.length === 0 || sB.length === 0) continue;
      breaksA.push(segsA.length);
      breaksB.push(segsB.length);
      closedA.push(pair.closedA);
      closedB.push(pair.closedB);
      segsA.push(...sA);
      segsB.push(...sB);
    }
  }

  return [
    new VectorPath({
      ...styleA,
      segments: segsA,
      subpathBreaks: breaksA,
      closedSubpaths: closedA,
    }),
    new VectorPath({
      ...styleB,
      segments: segsB,
      subpathBreaks: breaksB,
      closedSubpaths: closedB,
    }),
  ];
}

function pairsToVectorPath(pairs, t, opts = {}) {
  const alpha = Number.isFinite(Number(t)) ? Number(t) : 0;
  const smooth = Boolean(opts.smooth ?? false);
  const pruneCollapsedEndpoints = opts.pruneCollapsedEndpoints !== false;

  const segments = [];
  const subpathBreaks = [];
  const closedSubpaths = [];

  for (const pair of pairs) {
    if (pruneCollapsedEndpoints) {
      if (pair.kind === 'fromOnly' && alpha >= 1 - EPS) continue;
      if (pair.kind === 'toOnly' && alpha <= EPS) continue;
    }

    const n = pair.ringA.length;
    const interp = new Array(n);
    for (let i = 0; i < n; i++) {
      interp[i] = lerpPt(pair.ringA[i], pair.ringB[i], alpha);
    }

    const isClosed = alpha >= 0.5 ? pair.closedB : pair.closedA;
    const segs = ringToSegments(interp, isClosed, smooth);
    if (segs.length === 0) continue;

    subpathBreaks.push(segments.length);
    closedSubpaths.push(isClosed);
    segments.push(...segs);
  }

  return { segments, subpathBreaks, closedSubpaths };
}

/**
 * Morph between two shapes/paths at blend parameter `t` in [0, 1] using Flubber-grade
 * arc-length resampling, winding normalization, cyclic rotation alignment, and
 * multi-subpath centroid collapse/split. Returns a `VectorPath`.
 */
export function morphPaths(pathA, pathB, t = 0.5, opts = {}) {
  const alpha = Number.isFinite(Number(t)) ? Number(t) : 0;
  const clampedAlpha = clamp(alpha, 0, 1);
  const styleA = extractStyle(pathA);
  const styleB = extractStyle(pathB);
  const pairs = buildRingPairs(pathA, pathB, opts);
  const geom = pairsToVectorPath(pairs, alpha, opts);

  return new VectorPath({
    stroke: opts.stroke !== undefined ? opts.stroke : interpColor(styleA.stroke, styleB.stroke, clampedAlpha),
    fill: opts.fill !== undefined ? opts.fill : interpColor(styleA.fill, styleB.fill, clampedAlpha),
    fillRule: opts.fillRule ?? (clampedAlpha >= 0.5 ? styleB.fillRule : styleA.fillRule),
    fillOpacity: opts.fillOpacity !== undefined
      ? opts.fillOpacity
      : lerp(styleA.fillOpacity, styleB.fillOpacity, clampedAlpha),
    strokeOpacity: opts.strokeOpacity !== undefined
      ? opts.strokeOpacity
      : lerp(styleA.strokeOpacity ?? 1, styleB.strokeOpacity ?? 1, clampedAlpha),
    strokeWidth: opts.strokeWidth !== undefined
      ? opts.strokeWidth
      : lerp(styleA.strokeWidth, styleB.strokeWidth, clampedAlpha),
    lineCap: opts.lineCap ?? (clampedAlpha >= 0.5 ? styleB.lineCap : styleA.lineCap),
    lineJoin: opts.lineJoin ?? (clampedAlpha >= 0.5 ? styleB.lineJoin : styleA.lineJoin),
    segments: geom.segments,
    subpathBreaks: geom.subpathBreaks,
    closedSubpaths: geom.closedSubpaths,
  });
}

export class MorphShape extends Node {
  constructor(opts = {}) {
    super({ idPrefix: 'morph_shape', ...opts });

    this.samples = Math.max(3, Math.floor(numOr(opts.samples, 128)));
    this.samplesPerSegment = Math.max(1, Math.floor(numOr(opts.samplesPerSegment, 12)));
    this.smooth = Boolean(opts.smooth ?? false);
    this.normalizeWinding = opts.normalizeWinding !== false;

    const fromInput = opts.from ?? opts.fromPath ?? opts.source ?? null;
    const toInput = opts.to ?? opts.toPath ?? opts.target ?? null;
    const fromStyle = extractStyle(fromInput);

    this.stroke = opts.stroke !== undefined ? opts.stroke : fromStyle.stroke;
    this.fill = opts.fill !== undefined ? opts.fill : fromStyle.fill;
    this.fillRule = opts.fillRule ?? fromStyle.fillRule;
    this.fillOpacity = opts.fillOpacity ?? fromStyle.fillOpacity;
    this.strokeOpacity = opts.strokeOpacity ?? fromStyle.strokeOpacity ?? 1;
    this.strokeWidth = opts.strokeWidth ?? fromStyle.strokeWidth;
    this.lineCap = opts.lineCap ?? fromStyle.lineCap;
    this.lineJoin = opts.lineJoin ?? fromStyle.lineJoin;

    this.morphProgress = clamp(numOr(opts.morphProgress ?? opts.progress, 0), 0, 1);
    this.drawProgress = clamp(numOr(opts.drawProgress, 1), 0, 1);
    this.morphStage = 0;

    this._hasExplicitTarget = toInput !== null && toInput !== undefined;
    this._morphToUsed = false;
    this._stages = [];
    this._initialFromInput = fromInput;
    this._currentToInput = this._hasExplicitTarget ? toInput : fromInput;
    this._explicitStrokeOpt = opts.stroke !== undefined;
    this._explicitFillOpt = opts.fill !== undefined;

    this._stages.push(this._compileStage(fromInput, this._currentToInput));
  }

  get progress() {
    return this.morphProgress;
  }

  set progress(v) {
    this.morphProgress = numOr(v, 0);
  }

  _compileStage(fromInput, toInput) {
    const pairs = buildRingPairs(fromInput, toInput, {
      samples: this.samples,
      samplesPerSegment: this.samplesPerSegment,
      normalizeWinding: this.normalizeWinding,
    });
    const styleA = extractStyle(fromInput);
    const styleB = extractStyle(toInput);
    return { pairs, styleA, styleB };
  }

  setTargets(fromInput, toInput) {
    const resolvedTo = toInput !== undefined && toInput !== null ? toInput : fromInput;
    this._hasExplicitTarget = toInput !== undefined && toInput !== null;
    this._initialFromInput = fromInput;
    this._currentToInput = resolvedTo;
    this._stages = [this._compileStage(fromInput, resolvedTo)];
    this.morphStage = 0;
    return this;
  }

  morphTo(timeline, nextTarget, opts = {}) {
    if (!timeline || typeof timeline.to !== 'function') {
      throw new TypeError('MorphShape.morphTo requires a Timeline instance');
    }
    if (nextTarget === null || nextTarget === undefined) {
      throw new TypeError('MorphShape.morphTo requires a valid target path');
    }

    const duration = Math.max(0.0001, opts.duration ?? 0.8);
    const ease = opts.ease ?? 'power3.inOut';
    const sfx = opts.sfx === false ? undefined : (opts.sfx ?? 'whoosh');
    const startAt = opts.at !== undefined ? opts.at : timeline.cursor;

    const hasExistingMorph = this._morphToUsed
      || this.morphProgress > 0.5
      || (Array.isArray(timeline.tweens) && timeline.tweens.some((tw) => tw.target === this));

    if (!this._hasExplicitTarget && !hasExistingMorph) {
      this.setTargets(this._initialFromInput, nextTarget);
      this.morphProgress = 0;
      this.morphStage = 0;
      this._morphToUsed = true;
      timeline.to(this, { morphProgress: 1 }, {
        ...opts,
        duration,
        ease,
        sfx,
      });
      return timeline;
    }

    const prevTo = this._currentToInput;
    const stageIdx = this._stages.length;
    this._stages.push(this._compileStage(prevTo, nextTarget));
    this._currentToInput = nextTarget;
    this._hasExplicitTarget = true;
    this._morphToUsed = true;

    timeline.set(this, { morphStage: stageIdx, morphProgress: 0 }, { at: startAt });
    timeline.to(this, { morphProgress: 1 }, {
      ...opts,
      at: opts.at !== undefined ? opts.at : startAt,
      duration,
      ease,
      sfx,
      advance: opts.advance !== undefined ? opts.advance : opts.at === undefined,
    });
    return timeline;
  }

  toVectorPath(progress = this.morphProgress) {
    const stageIdx = clamp(Math.round(numOr(this.morphStage, 0)), 0, Math.max(0, this._stages.length - 1));
    const stage = this._stages[stageIdx];
    if (!stage || stage.pairs.length === 0) {
      return new VectorPath({
        stroke: this.stroke,
        fill: this.fill,
        fillRule: this.fillRule,
        fillOpacity: this.fillOpacity,
        strokeOpacity: this.strokeOpacity ?? 1,
        strokeWidth: this.strokeWidth,
        lineCap: this.lineCap,
        lineJoin: this.lineJoin,
        drawProgress: this.drawProgress,
        segments: [],
      });
    }

    const alpha = Number.isFinite(Number(progress)) ? Number(progress) : 0;
    const clampedAlpha = clamp(alpha, 0, 1);
    const geom = pairsToVectorPath(stage.pairs, alpha, {
      smooth: this.smooth,
      pruneCollapsedEndpoints: true,
    });

    const stroke = !this._explicitStrokeOpt && this.stroke === stage.styleA.stroke && stage.styleB.stroke !== undefined
      ? interpColor(stage.styleA.stroke, stage.styleB.stroke, clampedAlpha)
      : this.stroke;
    const fill = !this._explicitFillOpt && this.fill === stage.styleA.fill && stage.styleB.fill !== undefined
      ? interpColor(stage.styleA.fill, stage.styleB.fill, clampedAlpha)
      : this.fill;

    return new VectorPath({
      stroke,
      fill,
      fillRule: this.fillRule,
      fillOpacity: this.fillOpacity,
      strokeOpacity: this.strokeOpacity ?? 1,
      strokeWidth: this.strokeWidth,
      lineCap: this.lineCap,
      lineJoin: this.lineJoin,
      drawProgress: this.drawProgress,
      segments: geom.segments,
      subpathBreaks: geom.subpathBreaks,
      closedSubpaths: geom.closedSubpaths,
    });
  }

  copy(opts = {}) {
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    const clonePaint = (v) => (v && typeof v === 'object' ? deepClone(v) : v);
    const cloneInput = (inp) => {
      if (inp instanceof VectorPath) return inp.copy();
      if (inp && typeof inp === 'object') return deepClone(inp);
      return inp;
    };
    const cloned = new MorphShape({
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
      samples: this.samples,
      samplesPerSegment: this.samplesPerSegment,
      smooth: this.smooth,
      normalizeWinding: this.normalizeWinding,
      stroke: clonePaint(this.stroke),
      fill: clonePaint(this.fill),
      fillRule: this.fillRule,
      fillOpacity: this.fillOpacity,
      strokeOpacity: this.strokeOpacity,
      strokeWidth: this.strokeWidth,
      lineCap: this.lineCap,
      lineJoin: this.lineJoin,
      morphProgress: this.morphProgress,
      drawProgress: this.drawProgress,
    });
    cloned.morphStage = this.morphStage;
    cloned._hasExplicitTarget = this._hasExplicitTarget;
    cloned._morphToUsed = this._morphToUsed;
    cloned._stages = deepClone(this._stages);
    cloned._initialFromInput = cloneInput(this._initialFromInput);
    cloned._currentToInput = cloneInput(this._currentToInput);
    cloned._explicitStrokeOpt = this._explicitStrokeOpt;
    cloned._explicitFillOpt = this._explicitFillOpt;
    return this._finalizeCopy(cloned, safeOpts);
  }

  getLocalBounds(opts = {}) {
    return this.toVectorPath(this.morphProgress).getLocalBounds(opts);
  }

  draw(ctx) {
    if (!ctx) return;
    this.toVectorPath(this.morphProgress).draw(ctx);
  }
}

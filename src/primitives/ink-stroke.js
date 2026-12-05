/**
 * Variable-Width Ink & Highlighter Stroke Primitive
 * - Pure-JS perfect-freehand-style variable-width polygon ribbon (`computeVariableWidthStroke`)
 * - Deterministic Mulberry32/pseudoNoise hand-drawn wobble (`wobble` / `wobbleAmp`, `wobbleFreq`, `seed` / `wobbleSeed`)
 * - Modes: 'ink' (tapered pressure nib) & 'highlighter' (translucent source-over chisel marker)
 * - Exact polygon getLocalBounds(), zero-NaN degenerate guards, snapshot-safe plain props
 */

import { Node } from '../core/node.js';
import { PALETTE } from '../core/palette.js';
import { clamp, lerp } from '../core/easing.js';
import { deriveSeed, pseudoNoise } from '../core/prng.js';
import { VectorPath, cubicPointAt, parseSvgPath } from './vector-path.js';

export const INK_MODES = Object.freeze(['ink', 'highlighter']);

const EPS = 1e-7;
const EMPTY_STROKE = Object.freeze({
  polygon: [],
  leftPoints: [],
  rightPoints: [],
  totalLength: 0,
  lengths: [],
});

function numOr(v, fallback) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function normalizeRawPoints(points) {
  if (!Array.isArray(points) || points.length === 0) return [];
  const out = [];
  for (const item of points) {
    let x;
    let y;
    let pressure = null;
    if (Array.isArray(item)) {
      x = Number(item[0]);
      y = Number(item[1]);
      if (item.length > 2 && item[2] !== null && item[2] !== undefined) {
        const p = Number(item[2]);
        if (Number.isFinite(p)) pressure = clamp(p, 0, 1);
      }
    } else if (item && typeof item === 'object') {
      x = Number(item.x);
      y = Number(item.y);
      if (item.pressure !== null && item.pressure !== undefined) {
        const p = Number(item.pressure);
        if (Number.isFinite(p)) pressure = clamp(p, 0, 1);
      }
    } else {
      continue;
    }
    if (Number.isFinite(x) && Number.isFinite(y)) {
      out.push(pressure !== null ? { x, y, pressure } : { x, y });
    }
  }
  return out;
}

function flattenSegmentsToPoints(segments, sampleCount = 64) {
  if (!Array.isArray(segments) || segments.length === 0) return [];
  const count = Math.max(2, Math.floor(numOr(sampleCount, 64)));
  const segCount = segments.length;
  const stepsPerSeg = Math.max(1, Math.ceil(count / segCount));
  const out = [];

  for (let i = 0; i < segCount; i++) {
    const seg = segments[i];
    if (!Array.isArray(seg) || seg.length !== 4) continue;
    if (i === 0) {
      const p0 = cubicPointAt(seg, 0);
      if (Number.isFinite(p0.x) && Number.isFinite(p0.y)) {
        out.push({ x: p0.x, y: p0.y });
      }
    } else {
      const prevEnd = segments[i - 1]?.[3];
      const currStart = seg[0];
      if (
        prevEnd && currStart
        && Math.hypot(currStart.x - prevEnd.x, currStart.y - prevEnd.y) > 1e-4
      ) {
        out.push({ x: currStart.x, y: currStart.y });
      }
    }
    for (let s = 1; s <= stepsPerSeg; s++) {
      const p = cubicPointAt(seg, s / stepsPerSeg);
      if (Number.isFinite(p.x) && Number.isFinite(p.y)) {
        out.push({ x: p.x, y: p.y });
      }
    }
  }
  return out;
}

function resolveInputPoints(opts) {
  if (Array.isArray(opts.points) && opts.points.length > 0) {
    return normalizeRawPoints(opts.points);
  }
  const sampleCount = Math.max(2, Math.floor(numOr(opts.sampleCount, 64)));
  const pathLike = opts.path ?? opts.d;
  if (pathLike instanceof VectorPath) {
    return flattenSegmentsToPoints(pathLike.segments, sampleCount);
  }
  if (typeof pathLike === 'string') {
    const parsed = parseSvgPath(pathLike);
    return flattenSegmentsToPoints(parsed.segments, sampleCount);
  }
  if (pathLike && Array.isArray(pathLike.segments)) {
    return flattenSegmentsToPoints(pathLike.segments, sampleCount);
  }
  return [];
}

function resolveTaper(val, defaultFlag, defaultPx) {
  const raw = val !== undefined ? val : defaultFlag;
  if (raw === true) return defaultPx;
  if (raw === false || raw === null) return 0;
  return Math.max(0, numOr(raw, 0));
}

function unitVec(dx, dy, fallbackX = 1, fallbackY = 0) {
  const len = Math.hypot(dx, dy);
  if (len <= EPS) return { x: fallbackX, y: fallbackY };
  return { x: dx / len, y: dy / len };
}

function computeNormals(pts) {
  const m = pts.length;
  const segTangents = new Array(m - 1);
  for (let i = 0; i < m - 1; i++) {
    segTangents[i] = unitVec(pts[i + 1].x - pts[i].x, pts[i + 1].y - pts[i].y);
  }

  const normals = new Array(m);
  const tangents = new Array(m);
  for (let i = 0; i < m; i++) {
    let tx;
    let ty;
    if (i === 0) {
      tx = segTangents[0].x;
      ty = segTangents[0].y;
    } else if (i === m - 1) {
      tx = segTangents[m - 2].x;
      ty = segTangents[m - 2].y;
    } else {
      const tPrev = segTangents[i - 1];
      const tNext = segTangents[i];
      const sumX = tPrev.x + tNext.x;
      const sumY = tPrev.y + tNext.y;
      const len = Math.hypot(sumX, sumY);
      if (len > 1e-6) {
        tx = sumX / len;
        ty = sumY / len;
      } else {
        tx = tNext.x;
        ty = tNext.y;
      }
    }
    tangents[i] = { x: tx, y: ty };
    normals[i] = { x: -ty, y: tx };
  }
  return { tangents, normals, segTangents };
}

function deduplicatePoints(pts) {
  const out = [];
  for (const p of pts) {
    if (out.length === 0) {
      out.push(p);
    } else {
      const prev = out[out.length - 1];
      if (Math.hypot(p.x - prev.x, p.y - prev.y) > EPS) {
        out.push(p);
      }
    }
  }
  return out;
}

function buildArcLengths(pts) {
  const lengths = new Array(pts.length);
  lengths[0] = 0;
  for (let i = 1; i < pts.length; i++) {
    lengths[i] = lengths[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
  }
  return lengths;
}

function buildRoundCap(center, radius, startAngle, outwardDir, steps = 6) {
  if (radius <= 1e-5) return [];
  const midAngle = Math.atan2(outwardDir.y, outwardDir.x);
  let halfDelta = midAngle - startAngle;
  while (halfDelta <= -Math.PI) halfDelta += Math.PI * 2;
  while (halfDelta > Math.PI) halfDelta -= Math.PI * 2;
  const totalDelta = halfDelta * 2;
  const cap = [];
  for (let i = 1; i < steps; i++) {
    const a = startAngle + (totalDelta * i) / steps;
    cap.push({
      x: center.x + Math.cos(a) * radius,
      y: center.y + Math.sin(a) * radius,
    });
  }
  return cap;
}

function buildChiselCap(center, tangent, normal, radius, isEnd) {
  if (radius <= 1e-5) return [];
  const dir = isEnd ? 1 : -1;
  // Subtle angled chisel bevel matching flat/rounded highlighter marker nib
  const bevel = radius * 0.22;
  const pA = isEnd
    ? { x: center.x + normal.x * radius * 0.85 + tangent.x * dir * bevel, y: center.y + normal.y * radius * 0.85 + tangent.y * dir * bevel }
    : { x: center.x - normal.x * radius * 0.85 + tangent.x * dir * bevel, y: center.y - normal.y * radius * 0.85 + tangent.y * dir * bevel };
  const pB = isEnd
    ? { x: center.x - normal.x * radius * 0.85 + tangent.x * dir * bevel * 0.35, y: center.y - normal.y * radius * 0.85 + tangent.y * dir * bevel * 0.35 }
    : { x: center.x + normal.x * radius * 0.85 + tangent.x * dir * bevel * 0.35, y: center.y + normal.y * radius * 0.85 + tangent.y * dir * bevel * 0.35 };
  return [pA, pB];
}

/**
 * Compute deterministic variable-width stroke polygon from control points.
 * Returns { polygon, leftPoints, rightPoints, totalLength, lengths }.
 */
export function computeVariableWidthStroke(points, opts = {}) {
  const mode = opts.mode ?? 'ink';
  if (!INK_MODES.includes(mode)) {
    throw new RangeError(`Unknown InkStroke mode "${mode}". Expected one of: ${INK_MODES.join(', ')}`);
  }

  const isHighlighter = mode === 'highlighter';
  const size = Math.max(0, numOr(opts.size, isHighlighter ? 28 : 10));
  const thinning = clamp(numOr(opts.thinning, isHighlighter ? 0.08 : 0.55), -1, 1);
  const smoothing = clamp(numOr(opts.smoothing, 0.5), 0, 1);
  const streamline = clamp(numOr(opts.streamline, 0.5), 0, 1);
  const drawProgress = clamp(numOr(opts.drawProgress, 1), 0, 1);
  const taperStart = resolveTaper(opts.taperStart, !isHighlighter, size * 2.2);
  const taperEnd = resolveTaper(opts.taperEnd, !isHighlighter, size * 2.5);
  const capStart = opts.capStart !== undefined ? Boolean(opts.capStart) : true;
  const capEnd = opts.capEnd !== undefined ? Boolean(opts.capEnd) : true;
  const wobble = Math.max(0, numOr(opts.wobble ?? opts.wobbleAmp, 0));
  const wobbleFreq = Math.max(0, numOr(opts.wobbleFreq, 0.08));
  const seed = numOr(opts.wobbleSeed ?? opts.seed, 1337);

  if (size <= 1e-6 || drawProgress <= 1e-9) {
    return { polygon: [], leftPoints: [], rightPoints: [], totalLength: 0, lengths: [] };
  }

  const raw = normalizeRawPoints(points);
  if (raw.length < 2) {
    return { polygon: [], leftPoints: [], rightPoints: [], totalLength: 0, lengths: [] };
  }

  // 1. Forward-pass EMA stabilization (preserve start & end anchors)
  const stabilized = new Array(raw.length);
  stabilized[0] = { ...raw[0] };
  const emaWeight = streamline * 0.85;
  for (let i = 1; i < raw.length - 1; i++) {
    const prev = stabilized[i - 1];
    const curr = raw[i];
    stabilized[i] = {
      x: lerp(curr.x, prev.x, emaWeight),
      y: lerp(curr.y, prev.y, emaWeight),
      ...(curr.pressure !== undefined ? { pressure: curr.pressure } : {}),
    };
  }
  stabilized[raw.length - 1] = { ...raw[raw.length - 1] };

  // 2. Deduplicate coincident consecutive vertices & compute cumulative arc lengths
  const clean = deduplicatePoints(stabilized);
  if (clean.length < 2) {
    return { polygon: [], leftPoints: [], rightPoints: [], totalLength: 0, lengths: [] };
  }
  const fullLengths = buildArcLengths(clean);
  const fullTotal = fullLengths[fullLengths.length - 1];
  if (fullTotal <= EPS) {
    return { polygon: [], leftPoints: [], rightPoints: [], totalLength: 0, lengths: [] };
  }

  // 3. Slice subcurve strictly to [0, fullTotal * drawProgress] with linear boundary interpolation
  const targetLen = fullTotal * drawProgress;
  if (targetLen <= EPS) {
    return { polygon: [], leftPoints: [], rightPoints: [], totalLength: 0, lengths: [] };
  }

  let visiblePts;
  let visibleLengths;
  if (drawProgress >= 1 - 1e-9) {
    visiblePts = clean.map((p) => ({ ...p }));
    visibleLengths = fullLengths.slice();
  } else {
    visiblePts = [{ ...clean[0] }];
    visibleLengths = [0];
    for (let i = 1; i < clean.length; i++) {
      const sPrev = fullLengths[i - 1];
      const sCurr = fullLengths[i];
      if (sCurr <= targetLen + EPS) {
        visiblePts.push({ ...clean[i] });
        visibleLengths.push(sCurr);
      } else {
        const segLen = sCurr - sPrev;
        const frac = segLen > EPS ? clamp((targetLen - sPrev) / segLen, 0, 1) : 0;
        if (frac > 1e-6) {
          const p0 = clean[i - 1];
          const p1 = clean[i];
          const interp = {
            x: lerp(p0.x, p1.x, frac),
            y: lerp(p0.y, p1.y, frac),
          };
          if (p0.pressure !== undefined && p1.pressure !== undefined) {
            interp.pressure = lerp(p0.pressure, p1.pressure, frac);
          } else if (p0.pressure !== undefined) {
            interp.pressure = p0.pressure;
          } else if (p1.pressure !== undefined) {
            interp.pressure = p1.pressure;
          }
          visiblePts.push(interp);
          visibleLengths.push(targetLen);
        }
        break;
      }
    }
  }

  if (visiblePts.length < 2) {
    return { polygon: [], leftPoints: [], rightPoints: [], totalLength: 0, lengths: [] };
  }

  // 4. Deterministic organic normal-direction wobble
  if (wobble > 0 && wobbleFreq > 0) {
    const { normals } = computeNormals(visiblePts);
    const wobbleSeed = deriveSeed(seed, 'ink_wobble');
    for (let i = 0; i < visiblePts.length; i++) {
      const offset = wobble * pseudoNoise(wobbleSeed, visibleLengths[i] * wobbleFreq);
      visiblePts[i] = {
        ...visiblePts[i],
        x: visiblePts[i].x + normals[i].x * offset,
        y: visiblePts[i].y + normals[i].y * offset,
      };
    }
    visibleLengths = buildArcLengths(visiblePts);
  }

  const totalLength = visibleLengths[visibleLengths.length - 1];
  if (totalLength <= EPS) {
    return { polygon: [], leftPoints: [], rightPoints: [], totalLength: 0, lengths: [] };
  }

  // 5. Pressure & variable-width radius calculation
  const m = visiblePts.length;
  const { tangents, normals, segTangents } = computeNormals(visiblePts);
  const radii = new Array(m);
  let prevPressure = null;

  for (let i = 0; i < m; i++) {
    const segSpeed = i === 0
      ? Math.hypot(visiblePts[1].x - visiblePts[0].x, visiblePts[1].y - visiblePts[0].y)
      : Math.hypot(visiblePts[i].x - visiblePts[i - 1].x, visiblePts[i].y - visiblePts[i - 1].y);

    const rawPressure = visiblePts[i].pressure !== undefined
      ? visiblePts[i].pressure
      : clamp(1 - segSpeed / (2.5 * size), 0.15, 1.0);

    const smoothPressure = prevPressure === null
      ? rawPressure
      : lerp(rawPressure, prevPressure, smoothing * 0.75);
    prevPressure = smoothPressure;

    const baseHalf = Math.max(0.05, (size * 0.5) * (1 + thinning * (smoothPressure - 0.5)));
    const s = visibleLengths[i];
    const startEnv = taperStart > 1e-6 ? Math.min(1, s / taperStart) : 1;
    const endEnv = taperEnd > 1e-6 ? Math.min(1, (totalLength - s) / taperEnd) : 1;
    radii[i] = baseHalf * Math.min(startEnv, endEnv);
  }

  // 6. Miter-clamped left & right contour points + start/end caps
  const leftPoints = new Array(m);
  const rightPoints = new Array(m);

  for (let i = 0; i < m; i++) {
    let dirX = normals[i].x;
    let dirY = normals[i].y;
    let miterScale = 1;

    if (i > 0 && i < m - 1) {
      const nPrev = { x: -segTangents[i - 1].y, y: segTangents[i - 1].x };
      const nNext = { x: -segTangents[i].y, y: segTangents[i].x };
      const bx = nPrev.x + nNext.x;
      const by = nPrev.y + nNext.y;
      const bLen = Math.hypot(bx, by);
      if (bLen > 1e-6) {
        dirX = bx / bLen;
        dirY = by / bLen;
        const dot = dirX * nNext.x + dirY * nNext.y;
        miterScale = 1 / Math.max(0.5, dot);
      } else {
        dirX = nNext.x;
        dirY = nNext.y;
      }
    }

    const r = radii[i] * miterScale;
    leftPoints[i] = {
      x: visiblePts[i].x + dirX * r,
      y: visiblePts[i].y + dirY * r,
    };
    rightPoints[i] = {
      x: visiblePts[i].x - dirX * r,
      y: visiblePts[i].y - dirY * r,
    };
  }

  const endCap = (capEnd && taperEnd <= 1e-6 && radii[m - 1] > 1e-5)
    ? (isHighlighter
      ? buildChiselCap(visiblePts[m - 1], tangents[m - 1], normals[m - 1], radii[m - 1], true)
      : buildRoundCap(
        visiblePts[m - 1],
        radii[m - 1],
        Math.atan2(normals[m - 1].y, normals[m - 1].x),
        tangents[m - 1],
        6
      ))
    : [];

  const startCap = (capStart && taperStart <= 1e-6 && radii[0] > 1e-5)
    ? (isHighlighter
      ? buildChiselCap(visiblePts[0], tangents[0], normals[0], radii[0], false)
      : buildRoundCap(
        visiblePts[0],
        radii[0],
        Math.atan2(-normals[0].y, -normals[0].x),
        { x: -tangents[0].x, y: -tangents[0].y },
        6
      ))
    : [];

  const polygon = [
    ...leftPoints,
    ...endCap,
    ...rightPoints.slice().reverse(),
    ...startCap,
  ];

  return {
    polygon,
    leftPoints,
    rightPoints,
    totalLength,
    lengths: visibleLengths,
  };
}

export class InkStroke extends Node {
  constructor(opts = {}) {
    const mode = opts.mode ?? 'ink';
    if (!INK_MODES.includes(mode)) {
      throw new RangeError(`Unknown InkStroke mode "${mode}". Expected one of: ${INK_MODES.join(', ')}`);
    }
    const isHighlighter = mode === 'highlighter';
    const meta = { ...(opts.meta || {}) };
    if (meta.allowOverlap === undefined && isHighlighter) {
      meta.allowOverlap = true;
    }

    super({
      idPrefix: 'ink_stroke',
      ...opts,
      opacity: opts.opacity ?? (isHighlighter ? 0.34 : 1),
      blendMode: opts.blendMode ?? 'source-over',
      meta,
    });

    this.mode = mode;
    this.sampleCount = Math.max(2, Math.floor(numOr(opts.sampleCount, 64)));
    this.points = resolveInputPoints({ ...opts, sampleCount: this.sampleCount });

    this.color = opts.color ?? (isHighlighter ? PALETTE.accentAmber : PALETTE.inkPure);
    this.strokeColor = opts.strokeColor ?? null;
    this.strokeWidth = Math.max(0, numOr(opts.strokeWidth, 0));
    this.fillOpacity = clamp(numOr(opts.fillOpacity, 1), 0, 1);

    this.size = Math.max(0, numOr(opts.size, isHighlighter ? 28 : 10));
    this.thinning = clamp(numOr(opts.thinning, isHighlighter ? 0.08 : 0.55), -1, 1);
    this.smoothing = clamp(numOr(opts.smoothing, 0.5), 0, 1);
    this.streamline = clamp(numOr(opts.streamline, 0.5), 0, 1);

    this.taperStart = opts.taperStart !== undefined ? opts.taperStart : !isHighlighter;
    this.taperEnd = opts.taperEnd !== undefined ? opts.taperEnd : !isHighlighter;
    this.capStart = opts.capStart !== undefined ? Boolean(opts.capStart) : true;
    this.capEnd = opts.capEnd !== undefined ? Boolean(opts.capEnd) : true;

    this.wobble = Math.max(0, numOr(opts.wobble ?? opts.wobbleAmp, 0));
    this.wobbleFreq = Math.max(0, numOr(opts.wobbleFreq, 0.08));
    this.seed = numOr(opts.seed ?? opts.wobbleSeed, 1337);
    this.drawProgress = clamp(numOr(opts.drawProgress, 1), 0, 1);
  }

  get wobbleAmp() {
    return this.wobble;
  }

  set wobbleAmp(v) {
    this.wobble = Math.max(0, numOr(v, 0));
  }

  get wobbleSeed() {
    return this.seed;
  }

  set wobbleSeed(v) {
    this.seed = numOr(v, 1337);
  }

  getStrokePolygon() {
    return computeVariableWidthStroke(this.points, {
      mode: this.mode,
      size: this.size,
      thinning: this.thinning,
      smoothing: this.smoothing,
      streamline: this.streamline,
      taperStart: this.taperStart,
      taperEnd: this.taperEnd,
      capStart: this.capStart,
      capEnd: this.capEnd,
      wobble: this.wobble,
      wobbleFreq: this.wobbleFreq,
      seed: this.seed,
      drawProgress: this.drawProgress,
    });
  }

  getLocalBounds() {
    const { polygon } = this.getStrokePolygon();
    if (!polygon || polygon.length === 0) {
      return { x: 0, y: 0, width: 0, height: 0 };
    }

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const p of polygon) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }

    if (!Number.isFinite(minX) || !Number.isFinite(minY)) {
      return { x: 0, y: 0, width: 0, height: 0 };
    }

    const pad = this.strokeColor && this.strokeWidth > 0 ? this.strokeWidth * 0.5 : 0;
    return {
      x: minX - pad,
      y: minY - pad,
      width: Math.max(0, maxX - minX) + pad * 2,
      height: Math.max(0, maxY - minY) + pad * 2,
    };
  }

  draw(ctx) {
    if (!ctx) return;
    const { polygon } = this.getStrokePolygon();
    if (!polygon || polygon.length < 3) return;

    ctx.save();
    ctx.beginPath();
    ctx.moveTo(polygon[0].x, polygon[0].y);
    for (let i = 1; i < polygon.length; i++) {
      ctx.lineTo(polygon[i].x, polygon[i].y);
    }
    if (typeof ctx.closePath === 'function') {
      ctx.closePath();
    }

    if (this.color && this.fillOpacity > 0.001) {
      if (this.fillOpacity < 1) {
        ctx.globalAlpha *= clamp(this.fillOpacity, 0, 1);
      }
      ctx.fillStyle = this.color;
      ctx.fill();
    }

    if (this.strokeColor && this.strokeWidth > 0) {
      ctx.strokeStyle = this.strokeColor;
      ctx.lineWidth = this.strokeWidth;
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.stroke();
    }

    ctx.restore();
  }
}

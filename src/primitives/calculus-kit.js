/**
 * CalculusKit: FourierEpicycles, SecantSlopeGroup & TaylorApproximation (ADR-034 / W8-M4)
 * - Exact signed-frequency complex DFT (`computeDft2D`) & seek-invariant `FourierEpicycles`
 * - `SecantSlopeGroup` (smoothly converging to central-difference derivative as `dx -> 0`, zero NaN)
 *   + `createSecantSlopeGroup(axes, fn, opts)` honoring `{ attach: true | false }`
 * - `computeTaylorCoeffs` (explicit `derivatives` OR Richardson central finite differences)
 *   & smooth fractional-order `TaylorApproximation`
 */

import { Node, deepClone, transformPoint } from '../core/node.js';
import { PALETTE, TYPOGRAPHY } from '../core/palette.js';
import { clamp, lerp } from '../core/easing.js';
import { VectorPath } from './vector-path.js';
import { flattenPathToPolylines, resampleRing } from './contour-morph.js';
import { resolveFontFamily } from './text-node.js';

const EPS = 1e-12;

function normZero(v) {
  return Object.is(v, -0) || v === 0 ? 0 : v;
}

function parsePt(p, label = 'point') {
  let x;
  let y;
  if (Array.isArray(p) && p.length >= 2) {
    x = p[0];
    y = p[1];
  } else if (p && typeof p === 'object') {
    x = p.x;
    y = p.y;
  } else {
    throw new TypeError(`${label} must be [x, y] or { x, y }`);
  }
  if (typeof x !== 'number' || !Number.isFinite(x) || typeof y !== 'number' || !Number.isFinite(y)) {
    throw new RangeError(`${label} coordinates must be finite numbers, got (${x}, ${y})`);
  }
  return { x: normZero(x), y: normZero(y) };
}

function validateAxesLike(axes, caller) {
  if (!axes || typeof axes !== 'object' || typeof axes.c2p !== 'function' || !Array.isArray(axes.xRange) || !Array.isArray(axes.yRange)) {
    throw new TypeError(`${caller} requires a valid Axes/NumberPlane instance with c2p(), xRange, and yRange`);
  }
}

// ============================================================================
// 1. Exact Complex DFT & FourierEpicycles
// ============================================================================

/**
 * Exact 2D complex Discrete Fourier Transform on signed integer frequencies
 * k in [-floor(N/2), floor((N-1)/2)], sorted descending by amplitude |c_k|.
 */
export function computeDft2D(points, maxHarmonics = null) {
  if (!Array.isArray(points)) {
    throw new TypeError('computeDft2D requires an array of 2D points');
  }
  if (points.length === 0) {
    throw new RangeError('computeDft2D requires at least 1 point');
  }
  if (maxHarmonics !== null && maxHarmonics !== undefined) {
    if (!Number.isInteger(maxHarmonics) || maxHarmonics < 1) {
      throw new RangeError(`computeDft2D maxHarmonics must be a positive integer or null, got ${maxHarmonics}`);
    }
  }

  const pts = points.map((p, i) => parsePt(p, `points[${i}]`));
  const N = pts.length;
  const kMin = -Math.floor(N / 2);
  const kMax = Math.floor((N - 1) / 2);
  const harmonics = [];

  for (let k = kMin; k <= kMax; k++) {
    let re = 0;
    let im = 0;
    const baseAngle = (Math.PI * 2 * k) / N;
    for (let n = 0; n < N; n++) {
      const theta = baseAngle * n;
      const cos = Math.cos(theta);
      const sin = Math.sin(theta);
      const x = pts[n].x;
      const y = pts[n].y;
      // (x + i y) * (cos - i sin) = (x*cos + y*sin) + i (y*cos - x*sin)
      re += x * cos + y * sin;
      im += y * cos - x * sin;
    }
    re /= N;
    im /= N;
    const amp = Math.hypot(re, im);
    const phase = Math.atan2(im, re);
    harmonics.push({
      freq: k,
      re: normZero(re),
      im: normZero(im),
      amp: normZero(amp),
      phase: normZero(phase),
    });
  }

  harmonics.sort((a, b) => (
    (b.amp - a.amp)
    || (Math.abs(a.freq) - Math.abs(b.freq))
    || (a.freq - b.freq)
  ));

  if (maxHarmonics !== null && maxHarmonics !== undefined && maxHarmonics < harmonics.length) {
    return harmonics.slice(0, maxHarmonics);
  }
  return harmonics;
}

export class FourierEpicycles extends Node {
  constructor(opts = {}) {
    if (opts !== null && opts !== undefined && (typeof opts !== 'object' || Array.isArray(opts))) {
      throw new TypeError('FourierEpicycles options must be a plain object');
    }
    const safeOpts = opts ?? {};

    let samplePoints = null;
    if (Array.isArray(safeOpts.points)) {
      if (safeOpts.points.length === 0) {
        throw new RangeError('FourierEpicycles points array must be non-empty');
      }
      samplePoints = safeOpts.points.map((p, i) => parsePt(p, `points[${i}]`));
    } else if (safeOpts.path !== undefined && safeOpts.path !== null) {
      const sampleCount = Math.floor(safeOpts.sampleCount ?? 128);
      if (!Number.isFinite(sampleCount) || sampleCount < 4) {
        throw new RangeError(`FourierEpicycles sampleCount must be >= 4, got ${safeOpts.sampleCount}`);
      }
      const flat = flattenPathToPolylines(safeOpts.path, { samplesPerSegment: safeOpts.samplesPerSegment ?? 16 });
      if (flat.rings.length === 0) {
        throw new RangeError('FourierEpicycles path produced no valid contour points');
      }
      // Pick the largest contour if multi-subpath
      let bestRing = flat.rings[0];
      let bestLen = bestRing.length;
      for (const r of flat.rings) {
        if (r.length > bestLen) {
          bestRing = r;
          bestLen = r.length;
        }
      }
      if (safeOpts.path instanceof VectorPath && safeOpts.applyTransform !== false) {
        const mat = safeOpts.path.getLocalMatrix();
        bestRing = bestRing.map((p) => transformPoint(mat, p.x, p.y));
      }
      samplePoints = resampleRing(bestRing, sampleCount, true, { normalizeWinding: false });
    } else {
      throw new TypeError('FourierEpicycles requires either `points` (array) or `path` (VectorPath/SVG string)');
    }

    const maxHarmonics = safeOpts.maxHarmonics ?? 32;
    if (!Number.isInteger(maxHarmonics) || maxHarmonics < 1) {
      throw new RangeError(`FourierEpicycles maxHarmonics must be a positive integer, got ${maxHarmonics}`);
    }

    const allHarmonics = computeDft2D(samplePoints, null);
    const dcHarmonic = allHarmonics.find((h) => h.freq === 0) ?? null;
    const nonDcHarmonics = allHarmonics.filter((h) => h.freq !== 0);
    const harmonics = dcHarmonic
      ? [dcHarmonic, ...nonDcHarmonics.slice(0, Math.max(0, maxHarmonics - 1))]
      : nonDcHarmonics.slice(0, maxHarmonics);
    const defaultNum = Math.min(maxHarmonics, harmonics.length);
    const numHarmonics = safeOpts.numHarmonics ?? defaultNum;
    if (typeof numHarmonics !== 'number' || !Number.isFinite(numHarmonics) || numHarmonics < 1) {
      throw new RangeError(`FourierEpicycles numHarmonics must be finite >= 1, got ${numHarmonics}`);
    }

    const progress = safeOpts.progress ?? 0;
    if (typeof progress !== 'number' || !Number.isFinite(progress)) {
      throw new RangeError(`FourierEpicycles progress must be finite, got ${progress}`);
    }

    const traceSamples = Math.floor(safeOpts.traceSamples ?? 240);
    if (!Number.isFinite(traceSamples) || traceSamples < 4) {
      throw new RangeError(`FourierEpicycles traceSamples must be >= 4, got ${safeOpts.traceSamples}`);
    }

    super({ idPrefix: 'fourier_epicycles', ...safeOpts });

    this._harmonics = harmonics;
    this.maxHarmonics = harmonics.length;
    this.numHarmonics = clamp(Math.round(numHarmonics), 1, harmonics.length);
    this.progress = clamp(progress, 0, 1);

    this.showCircles = Boolean(safeOpts.showCircles ?? true);
    this.showArms = Boolean(safeOpts.showArms ?? true);
    this.showTrace = Boolean(safeOpts.showTrace ?? true);
    this.traceSamples = traceSamples;

    this.circleColor = safeOpts.circleColor ?? 'rgba(96, 165, 250, 0.35)';
    this.armColor = safeOpts.armColor ?? PALETTE.inkMuted;
    this.traceColor = safeOpts.traceColor ?? PALETTE.accentAmber;
    this.tipColor = safeOpts.tipColor ?? PALETTE.accentAmber;
    this.circleWidth = safeOpts.circleWidth ?? 1.1;
    this.armWidth = safeOpts.armWidth ?? 1.5;
    this.traceWidth = safeOpts.traceWidth ?? 2.6;
    this.tipRadius = safeOpts.tipRadius ?? 4.5;
  }

  getHarmonics() {
    return this._harmonics.map((h) => ({ ...h }));
  }

  _resolvedHarmonicCount(n) {
    const raw = n !== undefined && n !== null ? n : this.numHarmonics;
    return clamp(Math.round(Number.isFinite(raw) ? raw : this.maxHarmonics), 1, this._harmonics.length);
  }

  getChain(progress = this.progress, numHarmonics = this.numHarmonics) {
    const tPhase = Number.isFinite(progress) ? progress : 0;
    const count = this._resolvedHarmonicCount(numHarmonics);
    const chain = [];
    let x = 0;
    let y = 0;
    for (let i = 0; i < count; i++) {
      const h = this._harmonics[i];
      const angle = Math.PI * 2 * h.freq * tPhase + h.phase;
      const nx = x + h.amp * Math.cos(angle);
      const ny = y + h.amp * Math.sin(angle);
      chain.push({
        cx: normZero(x),
        cy: normZero(y),
        x: normZero(nx),
        y: normZero(ny),
        radius: h.amp,
        freq: h.freq,
      });
      x = nx;
      y = ny;
    }
    return chain;
  }

  evaluatePoint(tPhase, numHarmonics = this.numHarmonics) {
    if (typeof tPhase !== 'number' || !Number.isFinite(tPhase)) {
      throw new RangeError(`FourierEpicycles.evaluatePoint requires finite tPhase, got ${tPhase}`);
    }
    const count = this._resolvedHarmonicCount(numHarmonics);
    let x = 0;
    let y = 0;
    for (let i = 0; i < count; i++) {
      const h = this._harmonics[i];
      const angle = Math.PI * 2 * h.freq * tPhase + h.phase;
      x += h.amp * Math.cos(angle);
      y += h.amp * Math.sin(angle);
    }
    return { x: normZero(x), y: normZero(y) };
  }

  getTipPosition(progress = this.progress) {
    return this.evaluatePoint(clamp(Number(progress) || 0, 0, 1), this.numHarmonics);
  }

  getLocalBounds() {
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

    const count = this._resolvedHarmonicCount(this.numHarmonics);
    const sampleSteps = 96;
    for (let i = 0; i <= sampleSteps; i++) {
      const p = this.evaluatePoint(i / sampleSteps, count);
      expand(p.x, p.y);
    }

    // Include active epicycle circles if enabled
    if (this.showCircles || this.showArms) {
      const chain = this.getChain(clamp(this.progress, 0, 1), count);
      for (const link of chain) {
        if (link.freq === 0) {
          expand(link.x, link.y);
        } else if (this.showCircles) {
          expand(link.cx - link.radius, link.cy - link.radius);
          expand(link.cx + link.radius, link.cy + link.radius);
        } else {
          expand(link.cx, link.cy);
          expand(link.x, link.y);
        }
      }
    }

    const pad = Math.max(this.traceWidth, this.tipRadius) + 2;
    if (!Number.isFinite(minX)) {
      return { x: 0, y: 0, width: 0, height: 0 };
    }
    return {
      x: normZero(minX - pad),
      y: normZero(minY - pad),
      width: normZero(Math.max(0, maxX - minX + pad * 2)),
      height: normZero(Math.max(0, maxY - minY + pad * 2)),
    };
  }

  draw(ctx) {
    if (!ctx) return;
    const p = clamp(Number.isFinite(this.progress) ? this.progress : 0, 0, 1);
    const count = this._resolvedHarmonicCount(this.numHarmonics);
    const chain = this.getChain(p, count);

    ctx.save();

    // 1. Epicycle circles
    if (this.showCircles && this.circleColor && this.circleWidth > 0) {
      ctx.strokeStyle = this.circleColor;
      ctx.lineWidth = this.circleWidth;
      for (const link of chain) {
        if (link.freq === 0 || link.radius < 0.75) continue;
        ctx.beginPath();
        ctx.arc(link.cx, link.cy, link.radius, 0, Math.PI * 2);
        ctx.stroke();
      }
    }

    // 2. Rotating arms
    if (this.showArms && this.armColor && this.armWidth > 0 && chain.length > 0) {
      ctx.strokeStyle = this.armColor;
      ctx.lineWidth = this.armWidth;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      for (let i = 0; i < chain.length; i++) {
        const link = chain[i];
        if (link.freq === 0 && i === 0) continue;
        ctx.moveTo(link.cx, link.cy);
        ctx.lineTo(link.x, link.y);
      }
      ctx.stroke();
    }

    // 3. Reconstructed trace curve from 0..progress (pure, seek-invariant)
    if (this.showTrace && p > 1e-6 && this.traceColor && this.traceWidth > 0) {
      const steps = Math.max(2, Math.ceil(this.traceSamples * p));
      ctx.strokeStyle = this.traceColor;
      ctx.lineWidth = this.traceWidth;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      for (let i = 0; i <= steps; i++) {
        const t = (p * i) / steps;
        const pt = this.evaluatePoint(t, count);
        if (i === 0) ctx.moveTo(pt.x, pt.y);
        else ctx.lineTo(pt.x, pt.y);
      }
      ctx.stroke();
    }

    // 4. Tip marker
    if (chain.length > 0 && this.tipRadius > 0 && this.tipColor) {
      const tip = chain[chain.length - 1];
      ctx.fillStyle = this.tipColor;
      ctx.beginPath();
      ctx.arc(tip.x, tip.y, this.tipRadius, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.restore();
  }

  copy(opts = {}) {
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    const cloned = new FourierEpicycles({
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
      points: [{ x: 0, y: 0 }],
      maxHarmonics: 1,
      numHarmonics: 1,
      progress: this.progress,
      showCircles: this.showCircles,
      showArms: this.showArms,
      showTrace: this.showTrace,
      traceSamples: this.traceSamples,
      circleColor: this.circleColor,
      armColor: this.armColor,
      traceColor: this.traceColor,
      tipColor: this.tipColor,
      circleWidth: this.circleWidth,
      armWidth: this.armWidth,
      traceWidth: this.traceWidth,
      tipRadius: this.tipRadius,
    });
    cloned._harmonics = this._harmonics.map((h) => ({ ...h }));
    cloned.maxHarmonics = this.maxHarmonics;
    cloned.numHarmonics = this.numHarmonics;
    return this._finalizeCopy(cloned, safeOpts);
  }
}

// ============================================================================
// 2. SecantSlopeGroup
// ============================================================================

export class SecantSlopeGroup extends Node {
  constructor(opts = {}) {
    if (opts !== null && opts !== undefined && (typeof opts !== 'object' || Array.isArray(opts))) {
      throw new TypeError('SecantSlopeGroup options must be a plain object');
    }
    const safeOpts = opts ?? {};
    validateAxesLike(safeOpts.axes, 'SecantSlopeGroup');
    if (typeof safeOpts.fn !== 'function') {
      throw new TypeError('SecantSlopeGroup requires a function `fn(x)`');
    }
    const x0 = safeOpts.x0 ?? 0;
    if (typeof x0 !== 'number' || !Number.isFinite(x0)) {
      throw new RangeError(`SecantSlopeGroup x0 must be finite, got ${x0}`);
    }
    const dx = safeOpts.dx ?? 1.5;
    if (typeof dx !== 'number' || !Number.isFinite(dx)) {
      throw new RangeError(`SecantSlopeGroup dx must be finite, got ${dx}`);
    }
    if (safeOpts.lineLength !== undefined && safeOpts.lineLength !== null) {
      if (typeof safeOpts.lineLength !== 'number' || !Number.isFinite(safeOpts.lineLength) || safeOpts.lineLength <= 0) {
        throw new RangeError(`SecantSlopeGroup lineLength must be positive finite or null, got ${safeOpts.lineLength}`);
      }
    }

    super({ idPrefix: 'secant_slope_group', ...safeOpts });

    this._axes = safeOpts.axes;
    this._fn = safeOpts.fn;
    this.x0 = x0;
    this.dx = dx;
    this.lineLength = safeOpts.lineLength ?? null;

    this.showDeltaTriangle = Boolean(safeOpts.showDeltaTriangle ?? true);
    this.showEndpoints = Boolean(safeOpts.showEndpoints ?? true);
    this.showSlopeLabel = Boolean(safeOpts.showSlopeLabel ?? false);

    this.secantColor = safeOpts.secantColor ?? PALETTE.accentAmber;
    this.deltaColor = safeOpts.deltaColor ?? PALETTE.accentSlate;
    this.strokeWidth = safeOpts.strokeWidth ?? 2.6;
    this.deltaStrokeWidth = safeOpts.deltaStrokeWidth ?? 1.8;
    this.endpointRadius = safeOpts.endpointRadius ?? 5;
    this.labelColor = safeOpts.labelColor ?? PALETTE.ink;
    this.fontSize = safeOpts.fontSize ?? 16;
    this.fontFamily = resolveFontFamily(safeOpts.fontFamily, TYPOGRAPHY.mono);
  }

  getSlope() {
    const x0 = this.x0;
    const dx = this.dx;
    if (Math.abs(dx) < 1e-6) {
      const h = 1e-5;
      const slope = (this._fn(x0 + h) - this._fn(x0 - h)) / (2 * h);
      if (!Number.isFinite(slope)) {
        throw new RangeError(`SecantSlopeGroup derivative is non-finite at x0=${x0}`);
      }
      return normZero(slope);
    }
    const y0 = this._fn(x0);
    const y1 = this._fn(x0 + dx);
    const slope = (y1 - y0) / dx;
    if (!Number.isFinite(slope)) {
      throw new RangeError(`SecantSlopeGroup slope is non-finite for x0=${x0}, dx=${dx}`);
    }
    return normZero(slope);
  }

  getEndpoints() {
    const x0 = this.x0;
    const y0 = this._fn(x0);
    const x1 = x0 + this.dx;
    const y1 = this._fn(x1);
    const slope = this.getSlope();
    const p0Px = this._axes.c2p(x0, y0);
    const p1Px = this._axes.c2p(x1, y1);
    return {
      p0: { x: normZero(x0), y: normZero(y0), px: p0Px.x, py: p0Px.y },
      p1: { x: normZero(x1), y: normZero(y1), px: p1Px.x, py: p1Px.y },
      slope,
      dx: normZero(this.dx),
    };
  }

  _getAxesPixelRect() {
    if (typeof this._axes.getLocalBounds === 'function') {
      const b = this._axes.getLocalBounds();
      if (b && Number.isFinite(b.x) && Number.isFinite(b.y) && Number.isFinite(b.width) && Number.isFinite(b.height) && b.width > 0 && b.height > 0) {
        return { minX: b.x, minY: b.y, maxX: b.x + b.width, maxY: b.y + b.height };
      }
    }
    const [xMin, xMax] = this._axes.xRange;
    const [yMin, yMax] = this._axes.yRange;
    const c0 = this._axes.c2p(xMin, yMin);
    const c1 = this._axes.c2p(xMax, yMax);
    return {
      minX: Math.min(c0.x, c1.x),
      minY: Math.min(c0.y, c1.y),
      maxX: Math.max(c0.x, c1.x),
      maxY: Math.max(c0.y, c1.y),
    };
  }

  _clipSegmentToRect(x0, y0, x1, y1, rect) {
    if (!Number.isFinite(x0) || !Number.isFinite(y0) || !Number.isFinite(x1) || !Number.isFinite(y1)) {
      return null;
    }
    const dx = x1 - x0;
    const dy = y1 - y0;
    let t0 = 0;
    let t1 = 1;
    const checks = [
      [-dx, x0 - rect.minX],
      [dx, rect.maxX - x0],
      [-dy, y0 - rect.minY],
      [dy, rect.maxY - y0],
    ];
    for (const [p, q] of checks) {
      if (Math.abs(p) < EPS) {
        if (q < 0) return null;
      } else {
        const r = q / p;
        if (p < 0) {
          if (r > t1) return null;
          if (r > t0) t0 = r;
        } else {
          if (r < t0) return null;
          if (r < t1) t1 = r;
        }
      }
    }
    if (t1 < t0) return null;
    return {
      a: { x: normZero(x0 + t0 * dx), y: normZero(y0 + t0 * dy) },
      b: { x: normZero(x0 + t1 * dx), y: normZero(y0 + t1 * dy) },
    };
  }

  _computeSlopeLabelRect(geom) {
    const label = `m = ${geom.slope.toFixed(2)}`.normalize('NFC');
    const pillW = label.length * this.fontSize * 0.65 + 12;
    const pillH = this.fontSize + 8;
    const refA = geom.p0InRect ? { x: geom.p0.px, y: geom.p0.py } : geom.a;
    const refB = geom.p1InRect ? { x: geom.p1.px, y: geom.p1.py } : geom.b;
    const rawMx = (refA.x + refB.x) * 0.5;
    const rawMy = Math.min(refA.y, refB.y) - 22;
    const minMx = geom.rect.minX + pillW * 0.5;
    const maxMx = geom.rect.maxX - pillW * 0.5;
    const minMy = geom.rect.minY + pillH * 0.5;
    const maxMy = geom.rect.maxY - pillH * 0.5;
    const mx = minMx <= maxMx ? clamp(rawMx, minMx, maxMx) : (geom.rect.minX + geom.rect.maxX) * 0.5;
    const my = minMy <= maxMy ? clamp(rawMy, minMy, maxMy) : (geom.rect.minY + geom.rect.maxY) * 0.5;
    return {
      label,
      mx: normZero(mx),
      my: normZero(my),
      pillW,
      pillH,
    };
  }

  _computeSecantLinePixels() {
    const x0 = this.x0;
    const dxVal = this.dx;
    const x1 = x0 + dxVal;
    const y0 = this._fn(x0);
    const y1 = this._fn(x1);
    if (!Number.isFinite(y0) || !Number.isFinite(y1)) return null;

    let slope;
    if (Math.abs(dxVal) < 1e-6) {
      const h = 1e-5;
      const ym = this._fn(x0 - h);
      const yp = this._fn(x0 + h);
      if (!Number.isFinite(ym) || !Number.isFinite(yp)) return null;
      slope = (yp - ym) / (2 * h);
    } else {
      slope = (y1 - y0) / dxVal;
    }
    if (!Number.isFinite(slope)) return null;
    slope = normZero(slope);

    const p0Px = this._axes.c2p(x0, y0);
    const p1Px = this._axes.c2p(x1, y1);
    if (!Number.isFinite(p0Px.x) || !Number.isFinite(p0Px.y) || !Number.isFinite(p1Px.x) || !Number.isFinite(p1Px.y)) {
      return null;
    }

    const p0 = { x: normZero(x0), y: normZero(y0), px: p0Px.x, py: p0Px.y };
    const p1 = { x: normZero(x1), y: normZero(y1), px: p1Px.x, py: p1Px.y };
    const [xMin, xMax] = this._axes.xRange;
    const [yMin, yMax] = this._axes.yRange;
    const rect = this._getAxesPixelRect();
    const isLogAxes = this._axes.xScale === 'log' || this._axes.yScale === 'log';

    let a;
    let b;

    if (isLogAxes) {
      let vx;
      let vy;
      if (Math.abs(dxVal) < 1e-6) {
        const h = Math.min(1e-5, Math.abs(x0) * 1e-4 || 1e-5);
        const ym = this._fn(x0 - h);
        const yp = this._fn(x0 + h);
        if (!Number.isFinite(ym) || !Number.isFinite(yp)) return null;
        const pm = this._axes.c2p(x0 - h, ym);
        const pp = this._axes.c2p(x0 + h, yp);
        if (!Number.isFinite(pm.x) || !Number.isFinite(pm.y) || !Number.isFinite(pp.x) || !Number.isFinite(pp.y)) {
          return null;
        }
        vx = pp.x - pm.x;
        vy = pp.y - pm.y;
      } else {
        vx = p1.px - p0.px;
        vy = p1.py - p0.py;
      }
      const vLen = Math.hypot(vx, vy);
      if (vLen <= EPS) return null;
      const ux = vx / vLen;
      const uy = vy / vLen;
      let sx0;
      let sy0;
      let sx1;
      let sy1;
      if (this.lineLength !== null) {
        const midPxX = (p0.px + p1.px) * 0.5;
        const midPxY = (p0.py + p1.py) * 0.5;
        let pxSpanX;
        if (this._axes.xScale === 'log') {
          const midX = (p0.x + p1.x) * 0.5;
          const xLo = Math.max(xMin, midX - this.lineLength * 0.5);
          const xHi = Math.min(xMax, midX + this.lineLength * 0.5);
          const pLo = this._axes.c2p(xLo, y0);
          const pHi = this._axes.c2p(xHi, y0);
          pxSpanX = (Number.isFinite(pLo.x) && Number.isFinite(pHi.x))
            ? Math.abs(pHi.x - pLo.x)
            : (this.lineLength / Math.max(EPS, xMax - xMin)) * (rect.maxX - rect.minX);
        } else {
          pxSpanX = (this.lineLength / Math.max(EPS, xMax - xMin)) * (rect.maxX - rect.minX);
        }
        const halfPx = Math.max(
          vLen * 0.5,
          (pxSpanX * 0.5) / Math.max(0.15, Math.abs(ux)),
        );
        sx0 = midPxX - ux * halfPx;
        sy0 = midPxY - uy * halfPx;
        sx1 = midPxX + ux * halfPx;
        sy1 = midPxY + uy * halfPx;
      } else {
        const diag = Math.hypot(rect.maxX - rect.minX, rect.maxY - rect.minY) * 2;
        sx0 = p0.px - ux * diag;
        sy0 = p0.py - uy * diag;
        sx1 = p0.px + ux * diag;
        sy1 = p0.py + uy * diag;
      }
      const clipped = this._clipSegmentToRect(sx0, sy0, sx1, sy1, rect);
      if (!clipped) return null;
      a = clipped.a;
      b = clipped.b;
    } else {
      let lx0;
      let lx1;
      if (this.lineLength !== null) {
        const midX = (p0.x + p1.x) * 0.5;
        lx0 = midX - this.lineLength * 0.5;
        lx1 = midX + this.lineLength * 0.5;
      } else {
        lx0 = xMin;
        lx1 = xMax;
      }

      const ly0 = p0.y + slope * (lx0 - p0.x);
      const ly1 = p0.y + slope * (lx1 - p0.x);

      // Clip line segment to axes [xMin, xMax] x [yMin, yMax]
      const segClip = this._clipSegmentToRect(lx0, ly0, lx1, ly1, {
        minX: xMin,
        minY: yMin,
        maxX: xMax,
        maxY: yMax,
      });
      if (!segClip) return null;

      a = this._axes.c2p(segClip.a.x, segClip.a.y);
      b = this._axes.c2p(segClip.b.x, segClip.b.y);
      if (!Number.isFinite(a.x) || !Number.isFinite(a.y) || !Number.isFinite(b.x) || !Number.isFinite(b.y)) {
        return null;
      }
    }

    const inRect = (px, py) => (
      px >= rect.minX - 1e-6 && px <= rect.maxX + 1e-6 && py >= rect.minY - 1e-6 && py <= rect.maxY + 1e-6
    );
    const p0InRect = inRect(p0.px, p0.py);
    const p1InRect = inRect(p1.px, p1.py);

    let deltaSeg1 = null;
    let deltaSeg2 = null;
    if (this.showDeltaTriangle && Math.abs(dxVal) > 1e-4) {
      const corner = this._axes.c2p(p1.x, p0.y);
      if (Number.isFinite(corner.x) && Number.isFinite(corner.y)) {
        deltaSeg1 = this._clipSegmentToRect(p0.px, p0.py, corner.x, corner.y, rect);
        deltaSeg2 = this._clipSegmentToRect(corner.x, corner.y, p1.px, p1.py, rect);
      }
    }

    return { a, b, p0, p1, slope, rect, p0InRect, p1InRect, deltaSeg1, deltaSeg2 };
  }

  getLocalBounds() {
    const geom = this._computeSecantLinePixels();
    if (!geom) return { x: 0, y: 0, width: 0, height: 0 };
    const { a, b, p0, p1, p0InRect, p1InRect, deltaSeg1, deltaSeg2 } = geom;

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    const expand = (px, py, r = 0) => {
      if (px - r < minX) minX = px - r;
      if (py - r < minY) minY = py - r;
      if (px + r > maxX) maxX = px + r;
      if (py + r > maxY) maxY = py + r;
    };

    const linePad = Math.max(1, this.strokeWidth * 0.5);
    expand(a.x, a.y, linePad);
    expand(b.x, b.y, linePad);

    if (this.showEndpoints && this.endpointRadius > 0) {
      const epPad = this.endpointRadius + 1.5;
      if (p0InRect) expand(p0.px, p0.py, epPad);
      if (Math.abs(this.dx) > 1e-4 && p1InRect) expand(p1.px, p1.py, epPad);
    }

    const deltaPad = Math.max(1, this.deltaStrokeWidth * 0.5);
    if (deltaSeg1) {
      expand(deltaSeg1.a.x, deltaSeg1.a.y, deltaPad);
      expand(deltaSeg1.b.x, deltaSeg1.b.y, deltaPad);
    }
    if (deltaSeg2) {
      expand(deltaSeg2.a.x, deltaSeg2.a.y, deltaPad);
      expand(deltaSeg2.b.x, deltaSeg2.b.y, deltaPad);
    }

    if (this.showSlopeLabel) {
      const pill = this._computeSlopeLabelRect(geom);
      expand(pill.mx - pill.pillW * 0.5, pill.my - pill.pillH * 0.5, 0);
      expand(pill.mx + pill.pillW * 0.5, pill.my + pill.pillH * 0.5, 0);
    }

    if (!Number.isFinite(minX)) return { x: 0, y: 0, width: 0, height: 0 };
    return {
      x: normZero(minX),
      y: normZero(minY),
      width: normZero(Math.max(0, maxX - minX)),
      height: normZero(Math.max(0, maxY - minY)),
    };
  }

  draw(ctx) {
    if (!ctx) return;
    const geom = this._computeSecantLinePixels();
    if (!geom) return;
    const { a, b, p0, p1, p0InRect, p1InRect, deltaSeg1, deltaSeg2 } = geom;

    ctx.save();

    // 1. Delta triangle (Δx horizontal, Δy vertical) clipped to axes rect
    if (this.showDeltaTriangle && Math.abs(this.dx) > 1e-4 && (deltaSeg1 || deltaSeg2)) {
      ctx.save();
      ctx.strokeStyle = this.deltaColor;
      ctx.lineWidth = this.deltaStrokeWidth;
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      if (deltaSeg1) {
        ctx.moveTo(deltaSeg1.a.x, deltaSeg1.a.y);
        ctx.lineTo(deltaSeg1.b.x, deltaSeg1.b.y);
      }
      if (deltaSeg2) {
        ctx.moveTo(deltaSeg2.a.x, deltaSeg2.a.y);
        ctx.lineTo(deltaSeg2.b.x, deltaSeg2.b.y);
      }
      ctx.stroke();
      ctx.restore();
    }

    // 2. Secant / tangent line
    ctx.strokeStyle = this.secantColor;
    ctx.lineWidth = this.strokeWidth;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();

    // 3. Endpoints (only drawn when inside axes bounds)
    if (this.showEndpoints && this.endpointRadius > 0) {
      ctx.strokeStyle = PALETTE.bg;
      ctx.lineWidth = 1.5;
      if (p0InRect) {
        ctx.fillStyle = this.secantColor;
        ctx.beginPath();
        ctx.arc(p0.px, p0.py, this.endpointRadius, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }

      if (Math.abs(this.dx) > 1e-4 && p1InRect) {
        ctx.fillStyle = this.deltaColor;
        ctx.beginPath();
        ctx.arc(p1.px, p1.py, this.endpointRadius, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
    }

    // 4. Optional slope label
    if (this.showSlopeLabel) {
      const pill = this._computeSlopeLabelRect(geom);
      ctx.font = `600 ${this.fontSize}px ${this.fontFamily}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = PALETTE.bg;
      ctx.fillRect(pill.mx - pill.pillW * 0.5, pill.my - pill.pillH * 0.5, pill.pillW, pill.pillH);
      ctx.fillStyle = this.labelColor;
      ctx.fillText(pill.label, pill.mx, pill.my);
    }

    ctx.restore();
  }

  copy(opts = {}) {
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    const cloned = new SecantSlopeGroup({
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
      axes: this._axes,
      fn: this._fn,
      x0: this.x0,
      dx: this.dx,
      lineLength: this.lineLength,
      showDeltaTriangle: this.showDeltaTriangle,
      showEndpoints: this.showEndpoints,
      showSlopeLabel: this.showSlopeLabel,
      secantColor: this.secantColor,
      deltaColor: this.deltaColor,
      strokeWidth: this.strokeWidth,
      deltaStrokeWidth: this.deltaStrokeWidth,
      endpointRadius: this.endpointRadius,
      labelColor: this.labelColor,
      fontSize: this.fontSize,
      fontFamily: this.fontFamily,
    });
    return this._finalizeCopy(cloned, safeOpts);
  }
}

/**
 * Factory helper creating a `SecantSlopeGroup` and attaching to `axes` unless `{ attach: false }`.
 */
export function createSecantSlopeGroup(axes, fn, opts = {}) {
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const node = new SecantSlopeGroup({ ...safeOpts, axes, fn });
  if (safeOpts.attach !== false) {
    axes.add(node);
  }
  return node;
}

// ============================================================================
// 3. computeTaylorCoeffs & TaylorApproximation
// ============================================================================

function factorial(n) {
  let res = 1;
  for (let i = 2; i <= n; i++) res *= i;
  return res;
}

function binomial(n, k) {
  if (k < 0 || k > n) return 0;
  let r = 1;
  for (let i = 1; i <= k; i++) {
    r = (r * (n - i + 1)) / i;
  }
  return r;
}

function centralFiniteDiff(fn, c, k, h) {
  let sum = 0;
  for (let j = 0; j <= k; j++) {
    const sign = j % 2 === 0 ? 1 : -1;
    const x = c + (k * 0.5 - j) * h;
    const val = fn(x);
    if (!Number.isFinite(val)) return NaN;
    sum += sign * binomial(k, j) * val;
  }
  return sum / Math.pow(h, k);
}

/**
 * Compute Taylor polynomial coefficients a_k = f^(k)(center) / k! for k = 0..maxOrder.
 * Uses exact `opts.derivatives` when supplied, or optimal-step Richardson central finite differences.
 */
export function computeTaylorCoeffs(fn, center = 0, maxOrder = 7, opts = {}) {
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  if (typeof center !== 'number' || !Number.isFinite(center)) {
    throw new RangeError(`computeTaylorCoeffs center must be finite, got ${center}`);
  }
  if (!Number.isInteger(maxOrder) || maxOrder < 0 || maxOrder > 20) {
    throw new RangeError(`computeTaylorCoeffs maxOrder must be an integer in [0, 20], got ${maxOrder}`);
  }

  if (Array.isArray(safeOpts.derivatives)) {
    if (safeOpts.derivatives.length < maxOrder + 1) {
      throw new RangeError(
        `computeTaylorCoeffs derivatives array must have at least ${maxOrder + 1} entries, got ${safeOpts.derivatives.length}`,
      );
    }
    const coeffs = new Array(maxOrder + 1);
    for (let k = 0; k <= maxOrder; k++) {
      const d = safeOpts.derivatives[k];
      if (typeof d !== 'number' || !Number.isFinite(d)) {
        throw new RangeError(`computeTaylorCoeffs derivatives[${k}] must be finite, got ${d}`);
      }
      coeffs[k] = normZero(d / factorial(k));
    }
    return coeffs;
  }

  if (typeof fn !== 'function') {
    throw new TypeError('computeTaylorCoeffs requires a function `fn(x)` or `opts.derivatives` array');
  }

  const f0 = fn(center);
  if (!Number.isFinite(f0)) {
    throw new RangeError(`computeTaylorCoeffs fn(${center}) is non-finite: ${f0}`);
  }

  const coeffs = new Array(maxOrder + 1);
  coeffs[0] = normZero(f0);

  // Machine epsilon optimal Richardson step for each order k >= 1
  const epsMach = 2.220446049250313e-16;
  const userStep = safeOpts.step ?? null;

  for (let k = 1; k <= maxOrder; k++) {
    let h = userStep !== null ? userStep : Math.pow(epsMach, 1 / (k + 4)) * (k >= 5 ? 1.35 : 1.0);
    let deriv = NaN;
    let bestRelErr = Infinity;
    let sawBoundary = false;
    for (let attempt = 0; attempt < 14 && h > 1e-12; attempt++) {
      const d1 = centralFiniteDiff(fn, center, k, h);
      const d2 = centralFiniteDiff(fn, center, k, h * 0.5);
      if (Number.isFinite(d1) && Number.isFinite(d2)) {
        const est = (4 * d2 - d1) / 3;
        if (!sawBoundary) {
          deriv = est;
          break;
        }
        const relErr = Math.abs(d2 - d1) / Math.max(1, Math.abs(d2));
        if (relErr < bestRelErr) {
          bestRelErr = relErr;
          deriv = est;
        } else {
          break;
        }
        if (relErr < 1e-3) {
          break;
        }
      } else {
        sawBoundary = true;
      }
      h *= 0.5;
    }
    if (!Number.isFinite(deriv)) {
      throw new RangeError(`computeTaylorCoeffs failed to evaluate finite derivative order ${k} at center=${center}`);
    }
    coeffs[k] = normZero(deriv / factorial(k));
  }

  return coeffs;
}

export class TaylorApproximation extends Node {
  constructor(opts = {}) {
    if (opts !== null && opts !== undefined && (typeof opts !== 'object' || Array.isArray(opts))) {
      throw new TypeError('TaylorApproximation options must be a plain object');
    }
    const safeOpts = opts ?? {};
    validateAxesLike(safeOpts.axes, 'TaylorApproximation');

    const center = safeOpts.center ?? 0;
    const maxOrder = safeOpts.maxOrder ?? 7;
    const coeffs = computeTaylorCoeffs(safeOpts.fn ?? null, center, maxOrder, {
      derivatives: safeOpts.derivatives,
      step: safeOpts.step,
    });

    const order = safeOpts.order !== undefined ? safeOpts.order : Math.min(3, maxOrder);
    if (typeof order !== 'number' || !Number.isFinite(order) || order < 0 || order > maxOrder) {
      throw new RangeError(`TaylorApproximation order must be in [0, ${maxOrder}], got ${order}`);
    }

    const samples = Math.floor(safeOpts.samples ?? 180);
    if (!Number.isFinite(samples) || samples < 4) {
      throw new RangeError(`TaylorApproximation samples must be >= 4, got ${safeOpts.samples}`);
    }

    super({ idPrefix: 'taylor_approx', ...safeOpts });

    this._axes = safeOpts.axes;
    this._coeffs = coeffs;
    this.center = center;
    this.maxOrder = maxOrder;
    this.order = order;
    this.samples = samples;

    this.stroke = safeOpts.stroke !== undefined ? safeOpts.stroke : PALETTE.accentAmber;
    this.strokeWidth = safeOpts.strokeWidth ?? 3;
    this.lineDash = Array.isArray(safeOpts.lineDash) ? [...safeOpts.lineDash] : [];
    this.clipToAxes = Boolean(safeOpts.clipToAxes ?? true);
  }

  getCoefficients() {
    return this._coeffs.slice();
  }

  /**
   * Evaluate smoothly blended Taylor polynomial at `x` for continuous order in [0, maxOrder].
   */
  evaluate(x, order = this.order) {
    if (typeof x !== 'number' || !Number.isFinite(x)) {
      throw new RangeError(`TaylorApproximation.evaluate x must be finite, got ${x}`);
    }
    const ord = clamp(Number.isFinite(order) ? order : this.order, 0, this.maxOrder);
    const kFloor = Math.floor(ord);
    const frac = ord - kFloor;
    const dx = x - this.center;

    let sum = 0;
    let pow = 1;
    for (let k = 0; k <= kFloor; k++) {
      sum += this._coeffs[k] * pow;
      pow *= dx;
    }
    if (frac > 1e-12 && kFloor + 1 <= this.maxOrder) {
      sum += frac * this._coeffs[kFloor + 1] * pow;
    }
    return normZero(sum);
  }

  _buildBranches() {
    const [xMin, xMax] = this._axes.xRange;
    const [yMin, yMax] = this._axes.yRange;
    const n = this.samples;

    const branches = [];
    let current = [];
    const flush = () => {
      if (current.length >= 2) branches.push(current);
      current = [];
    };

    for (let i = 0; i < n; i++) {
      const x0 = lerp(xMin, xMax, i / n);
      const x1 = lerp(xMin, xMax, (i + 1) / n);
      const y0 = this.evaluate(x0);
      const y1 = this.evaluate(x1);
      if (!Number.isFinite(y0) || !Number.isFinite(y1)) {
        flush();
        continue;
      }
      if (!this.clipToAxes) {
        const p0 = this._axes.c2p(x0, y0);
        const p1 = this._axes.c2p(x1, y1);
        if (!Number.isFinite(p0.x) || !Number.isFinite(p0.y) || !Number.isFinite(p1.x) || !Number.isFinite(p1.y)) {
          flush();
          continue;
        }
        if (current.length === 0) current.push(p0);
        current.push(p1);
        continue;
      }
      if ((y0 < yMin && y1 < yMin) || (y0 > yMax && y1 > yMax)) {
        flush();
        continue;
      }
      const dy = y1 - y0;
      let t0 = 0;
      let t1 = 1;
      if (Math.abs(dy) > EPS) {
        const tLo = (yMin - y0) / dy;
        const tHi = (yMax - y0) / dy;
        t0 = Math.max(0, Math.min(tLo, tHi));
        t1 = Math.min(1, Math.max(tLo, tHi));
      }
      if (t1 <= t0 + 1e-12) {
        flush();
        continue;
      }
      if (t0 > 1e-9) flush();
      const pa = this._axes.c2p(x0 + t0 * (x1 - x0), clamp(y0 + t0 * dy, yMin, yMax));
      const pb = this._axes.c2p(x0 + t1 * (x1 - x0), clamp(y0 + t1 * dy, yMin, yMax));
      if (!Number.isFinite(pa.x) || !Number.isFinite(pa.y) || !Number.isFinite(pb.x) || !Number.isFinite(pb.y)) {
        flush();
        continue;
      }
      if (current.length === 0) {
        current.push(pa);
      }
      current.push(pb);
      if (t1 < 1 - 1e-9) flush();
    }
    flush();
    return branches;
  }

  getLocalBounds() {
    const branches = this._buildBranches();
    if (branches.length === 0) return { x: 0, y: 0, width: 0, height: 0 };
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const br of branches) {
      for (const p of br) {
        if (p.x < minX) minX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.x > maxX) maxX = p.x;
        if (p.y > maxY) maxY = p.y;
      }
    }
    const pad = this.strokeWidth * 0.5;
    return {
      x: normZero(minX - pad),
      y: normZero(minY - pad),
      width: normZero(Math.max(0, maxX - minX + pad * 2)),
      height: normZero(Math.max(0, maxY - minY + pad * 2)),
    };
  }

  draw(ctx) {
    if (!ctx || !this.stroke || this.strokeWidth <= 0) return;
    const branches = this._buildBranches();
    if (branches.length === 0) return;

    ctx.save();
    ctx.strokeStyle = this.stroke;
    ctx.lineWidth = this.strokeWidth;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    if (this.lineDash.length > 0) {
      ctx.setLineDash(this.lineDash);
    }
    ctx.beginPath();
    for (const br of branches) {
      ctx.moveTo(br[0].x, br[0].y);
      for (let i = 1; i < br.length; i++) {
        ctx.lineTo(br[i].x, br[i].y);
      }
    }
    ctx.stroke();
    ctx.restore();
  }

  copy(opts = {}) {
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    const cloned = new TaylorApproximation({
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
      axes: this._axes,
      center: this.center,
      maxOrder: this.maxOrder,
      order: this.order,
      samples: this.samples,
      derivatives: new Array(this.maxOrder + 1).fill(0),
      stroke: this.stroke && typeof this.stroke === 'object' ? deepClone(this.stroke) : this.stroke,
      strokeWidth: this.strokeWidth,
      lineDash: [...this.lineDash],
      clipToAxes: this.clipToAxes,
    });
    cloned._coeffs = this._coeffs.slice();
    return this._finalizeCopy(cloned, safeOpts);
  }
}

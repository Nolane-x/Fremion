/**
 * Mathematical Coordinate Axes, NumberPlane & Plot2D Primitives
 * - Center-origin `getLocalBounds()` ({ x: -width/2, y: -height/2, width, height })
 * - Exact `c2p(x, y)` / `p2c(px, py)` (+ `c2pWorld`, `c2pScreen`) for linear & log axes
 * - Asymptote-safe `plot(fn, opts)` returning `VectorPath` with `subpathBreaks`
 * - Calculus helpers: `areaUnderCurve`, `tangentLine`, `riemannRects` (`RiemannGroup`)
 * - NFC-normalized Vietnamese/English labels using M2 `TYPOGRAPHY` (bundled offline fonts only)
 */

import { Node, Group, transformPoint, mulMatrix } from '../core/node.js';
import { PALETTE, TYPOGRAPHY, LAYOUT } from '../core/palette.js';
import { clamp, lerp } from '../core/easing.js';
import { VectorPath } from './vector-path.js';

const DISALLOWED_FALLBACK_RE = new RegExp(`^['"]?${String.fromCharCode(103, 101, 111, 114, 103, 105, 97)}['"]?$`, 'i');

function resolveFontFamily(fontFamily, fallback) {
  if (!fontFamily || typeof fontFamily !== 'string') return fallback;
  const trimmed = fontFamily.trim();
  if (trimmed === 'sans') return TYPOGRAPHY.sans;
  if (trimmed === 'math') return TYPOGRAPHY.math;
  if (trimmed === 'mono') return TYPOGRAPHY.mono;

  const filtered = trimmed
    .split(',')
    .map((p) => p.trim())
    .filter((p) => p.length > 0 && !DISALLOWED_FALLBACK_RE.test(p));

  return filtered.length > 0 ? filtered.join(', ') : fallback;
}

function defaultStep(min, max, scale) {
  if (scale === 'log') return 1;
  const span = max - min;
  const rough = span / 8;
  const pow10 = Math.pow(10, Math.floor(Math.log10(rough)));
  const rel = rough / pow10;
  let nice;
  if (rel <= 1.5) nice = 1;
  else if (rel <= 3.5) nice = 2;
  else if (rel <= 7.5) nice = 5;
  else nice = 10;
  return nice * pow10;
}

function generateTicks(min, max, step, scale, logBase = 10) {
  const ticks = [];
  if (scale === 'log') {
    const base = Math.max(2, logBase);
    const eMin = Math.ceil(Math.log(min) / Math.log(base) - 1e-9);
    const eMax = Math.floor(Math.log(max) / Math.log(base) + 1e-9);
    for (let e = eMin; e <= eMax; e++) {
      const val = Math.pow(base, e);
      if (val >= min * (1 - 1e-9) && val <= max * (1 + 1e-9)) {
        ticks.push(val);
      }
    }
    return ticks;
  }

  const s = step > 0 ? step : defaultStep(min, max, 'linear');
  const startIdx = Math.ceil((min - 1e-9 * s) / s);
  const endIdx = Math.floor((max + 1e-9 * s) / s);
  const maxCount = 200;
  if (endIdx - startIdx > maxCount) {
    const stride = Math.ceil((endIdx - startIdx) / maxCount);
    for (let i = startIdx; i <= endIdx; i += stride) {
      const v = Number((i * s).toFixed(10));
      ticks.push(Object.is(v, -0) ? 0 : v);
    }
    return ticks;
  }
  for (let i = startIdx; i <= endIdx; i++) {
    const v = Number((i * s).toFixed(10));
    ticks.push(Object.is(v, -0) ? 0 : v);
  }
  return ticks;
}

function formatTickValue(v) {
  if (Math.abs(v) < 1e-10) return '0';
  const rounded = Number(v.toPrecision(6));
  return String(Object.is(rounded, -0) ? 0 : rounded);
}

function lineSeg(a, b) {
  return [
    { x: a.x, y: a.y },
    { x: lerp(a.x, b.x, 1 / 3), y: lerp(a.y, b.y, 1 / 3) },
    { x: lerp(a.x, b.x, 2 / 3), y: lerp(a.y, b.y, 2 / 3) },
    { x: b.x, y: b.y },
  ];
}

export class RiemannGroup extends Group {
  constructor(opts = {}) {
    super({ idPrefix: 'riemann_rects', ...opts });
    this.totalArea = opts.totalArea ?? 0;
  }

  getLocalBounds() {
    if (!this.children || this.children.length === 0) {
      return { x: 0, y: 0, width: 0, height: 0 };
    }
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const child of this.children) {
      if (!child || typeof child.getLocalBounds !== 'function') continue;
      const b = child.getLocalBounds();
      if (b.width === 0 && b.height === 0) continue;
      const x0 = (child.x ?? 0) + b.x;
      const y0 = (child.y ?? 0) + b.y;
      const x1 = x0 + b.width;
      const y1 = y0 + b.height;
      if (x0 < minX) minX = x0;
      if (y0 < minY) minY = y0;
      if (x1 > maxX) maxX = x1;
      if (y1 > maxY) maxY = y1;
    }
    if (!Number.isFinite(minX)) {
      return { x: 0, y: 0, width: 0, height: 0 };
    }
    return {
      x: minX,
      y: minY,
      width: Math.max(0, maxX - minX),
      height: Math.max(0, maxY - minY),
    };
  }
}

export class Axes extends Node {
  constructor(opts = {}) {
    super({ idPrefix: 'axes', ...opts });

    this.width = opts.width ?? 1000;
    this.height = opts.height ?? 560;
    this.xRange = opts.xRange ? [...opts.xRange] : [-5, 5, 1];
    this.yRange = opts.yRange ? [...opts.yRange] : [-3, 3, 1];
    this.xScale = opts.xScale ?? 'linear';
    this.yScale = opts.yScale ?? 'linear';
    this.logBase = opts.logBase ?? 10;

    this._validateConfig();

    this.axisColor = opts.axisColor ?? PALETTE.inkMuted;
    this.axisWidth = opts.axisWidth ?? 1.5;
    this.tickColor = opts.tickColor ?? PALETTE.inkDim;
    this.labelColor = opts.labelColor ?? PALETTE.inkMuted;
    this.gridColor = opts.gridColor ?? PALETTE.inkFaint;
    this.minorGridColor = opts.minorGridColor ?? 'rgba(39, 39, 42, 0.45)';

    this.showGrid = Boolean(opts.showGrid ?? false);
    this.minorGridLines = opts.minorGridLines ?? 0;
    this.showTicks = Boolean(opts.showTicks ?? true);
    this.showTickLabels = Boolean(opts.showTickLabels ?? true);
    this.showArrows = Boolean(opts.showArrows ?? true);
    this.tickLength = opts.tickLength ?? 8;

    this.xLabel = opts.xLabel != null ? String(opts.xLabel).normalize('NFC') : '';
    this.yLabel = opts.yLabel != null ? String(opts.yLabel).normalize('NFC') : '';
    this.fontFamily = resolveFontFamily(opts.fontFamily, TYPOGRAPHY.mono);
    this.labelFontFamily = resolveFontFamily(opts.labelFontFamily, TYPOGRAPHY.sans);
    this.fontSize = opts.fontSize ?? 18;
    this.tickFormatter = typeof opts.tickFormatter === 'function' ? opts.tickFormatter : null;
    this.clipPlots = Boolean(opts.clipPlots ?? true);
  }

  _validateConfig() {
    if (!Number.isFinite(this.width) || this.width <= 0 || !Number.isFinite(this.height) || this.height <= 0) {
      throw new RangeError(`Axes dimensions must be positive, got ${this.width}x${this.height}`);
    }
    if (!Array.isArray(this.xRange) || this.xRange.length < 2) {
      throw new RangeError('Axes xRange must be [min, max, step?]');
    }
    if (!Array.isArray(this.yRange) || this.yRange.length < 2) {
      throw new RangeError('Axes yRange must be [min, max, step?]');
    }
    const [xMin, xMax] = this.xRange;
    const [yMin, yMax] = this.yRange;
    if (!Number.isFinite(xMin) || !Number.isFinite(xMax) || xMax <= xMin) {
      throw new RangeError(`Axes xRange invalid: [${xMin}, ${xMax}]`);
    }
    if (!Number.isFinite(yMin) || !Number.isFinite(yMax) || yMax <= yMin) {
      throw new RangeError(`Axes yRange invalid: [${yMin}, ${yMax}]`);
    }
    if (this.xScale !== 'linear' && this.xScale !== 'log') {
      throw new RangeError(`Axes xScale must be 'linear' or 'log', got ${this.xScale}`);
    }
    if (this.yScale !== 'linear' && this.yScale !== 'log') {
      throw new RangeError(`Axes yScale must be 'linear' or 'log', got ${this.yScale}`);
    }
    if (this.xScale === 'log' && xMin <= 0) {
      throw new RangeError(`Logarithmic xScale requires xMin > 0, got ${xMin}`);
    }
    if (this.yScale === 'log' && yMin <= 0) {
      throw new RangeError(`Logarithmic yScale requires yMin > 0, got ${yMin}`);
    }
  }

  getLocalBounds() {
    return {
      x: -this.width * 0.5,
      y: -this.height * 0.5,
      width: this.width,
      height: this.height,
    };
  }

  c2p(x, y) {
    const [xMin, xMax] = this.xRange;
    const [yMin, yMax] = this.yRange;

    let nx;
    if (this.xScale === 'log') {
      if (!Number.isFinite(x) || x <= 0) nx = NaN;
      else nx = (Math.log(x) - Math.log(xMin)) / (Math.log(xMax) - Math.log(xMin));
    } else {
      nx = Number.isFinite(x) ? (x - xMin) / (xMax - xMin) : NaN;
    }

    let ny;
    if (this.yScale === 'log') {
      if (!Number.isFinite(y) || y <= 0) ny = NaN;
      else ny = (Math.log(y) - Math.log(yMin)) / (Math.log(yMax) - Math.log(yMin));
    } else {
      ny = Number.isFinite(y) ? (y - yMin) / (yMax - yMin) : NaN;
    }

    return {
      x: -this.width * 0.5 + nx * this.width,
      y: this.height * 0.5 - ny * this.height,
    };
  }

  p2c(px, py) {
    const [xMin, xMax] = this.xRange;
    const [yMin, yMax] = this.yRange;
    const nx = (px + this.width * 0.5) / this.width;
    const ny = (this.height * 0.5 - py) / this.height;

    const x = this.xScale === 'log'
      ? xMin * Math.pow(xMax / xMin, nx)
      : xMin + nx * (xMax - xMin);
    const y = this.yScale === 'log'
      ? yMin * Math.pow(yMax / yMin, ny)
      : yMin + ny * (yMax - yMin);

    return { x, y };
  }

  c2pWorld(x, y) {
    const local = this.c2p(x, y);
    return transformPoint(this.getWorldMatrix(), local.x, local.y);
  }

  c2pScreen(x, y, camera = null, width = LAYOUT.width, height = LAYOUT.height, t = 0) {
    const local = this.c2p(x, y);
    const camMat = camera
      ? camera.getTransformMatrix(width, height, t, this.getEffectiveParallax())
      : [1, 0, 0, 1, width * 0.5, height * 0.5];
    const m = mulMatrix(camMat, this.getWorldMatrix());
    return transformPoint(m, local.x, local.y);
  }

  _isValidX(x) {
    return Number.isFinite(x) && (this.xScale !== 'log' || x > 0);
  }

  _isValidY(y) {
    return Number.isFinite(y) && (this.yScale !== 'log' || y > 0);
  }

  /**
   * Plot a mathematical function y = fn(x) with asymptote/discontinuity pen-lifts
   * and optional plot-range clipping.
   */
  plot(fn, opts = {}) {
    if (typeof fn !== 'function') {
      throw new TypeError('Axes.plot requires a function fn(x)');
    }
    const [xMin, xMax] = this.xRange;
    const [yMin, yMax] = this.yRange;
    const [rxMin, rxMax] = opts.xRange ?? [xMin, xMax];
    if (this.xScale === 'log' && (rxMin <= 0 || rxMax <= rxMin)) {
      throw new RangeError(`Logarithmic plot xRange invalid: [${rxMin}, ${rxMax}]`);
    }

    const samples = Math.max(2, Math.floor(opts.samples ?? 240));
    const ySpan = yMax - yMin;
    const threshold = opts.asymptoteThreshold ?? ySpan * 0.75;
    const shouldClip = opts.clip ?? this.clipPlots;

    const xs = new Array(samples + 1);
    const ys = new Array(samples + 1);
    for (let i = 0; i <= samples; i++) {
      const u = i / samples;
      const x = this.xScale === 'log'
        ? rxMin * Math.pow(rxMax / rxMin, u)
        : rxMin + u * (rxMax - rxMin);
      xs[i] = x;
      ys[i] = fn(x);
    }

    const isAsymptoteJump = (x0, y0, x1, y1) => {
      if (threshold === Infinity) return false;
      if (this.yScale === 'log') {
        const logSpan = Math.log(yMax / yMin);
        const logThreshold = opts.asymptoteThreshold ?? logSpan * 0.75;
        return Math.abs(Math.log(y1) - Math.log(y0)) > logThreshold;
      }
      if ((y0 > yMax && y1 < yMin) || (y0 < yMin && y1 > yMax)) return true;
      if (Math.abs(y1 - y0) > threshold) return true;

      if (opts.asymptoteThreshold === undefined && Math.abs(y1 - y0) > ySpan * 0.3) {
        const xMid = this.xScale === 'log' ? Math.sqrt(x0 * x1) : (x0 + x1) * 0.5;
        const yMid = fn(xMid);
        if (!this._isValidY(yMid)) return true;
        if ((y0 - yMid) * (yMid - y1) < 0 && Math.abs(yMid) > Math.max(Math.abs(y0), Math.abs(y1)) * 1.5) {
          return true;
        }
        if (Math.abs(yMid - y0) > threshold || Math.abs(y1 - yMid) > threshold) return true;
      }
      return false;
    };

    const branches = [];
    let current = [];

    const flushBranch = () => {
      if (current.length >= 2) {
        branches.push(current);
      }
      current = [];
    };

    for (let i = 0; i < samples; i++) {
      const x0 = xs[i];
      const y0 = ys[i];
      const x1 = xs[i + 1];
      const y1 = ys[i + 1];

      if (!this._isValidY(y0) || !this._isValidY(y1) || isAsymptoteJump(x0, y0, x1, y1)) {
        flushBranch();
        continue;
      }

      if (!shouldClip) {
        if (current.length === 0) current.push(this.c2p(x0, y0));
        current.push(this.c2p(x1, y1));
        continue;
      }

      // Clip segment (x0, y0) -> (x1, y1) against [yMin, yMax]
      if ((y0 < yMin && y1 < yMin) || (y0 > yMax && y1 > yMax)) {
        flushBranch();
        continue;
      }

      const dy = y1 - y0;
      let t0 = 0;
      let t1 = 1;
      if (Math.abs(dy) > 1e-12) {
        const tLow = (yMin - y0) / dy;
        const tHigh = (yMax - y0) / dy;
        t0 = Math.max(0, Math.min(tLow, tHigh));
        t1 = Math.min(1, Math.max(tLow, tHigh));
      }

      if (t1 <= t0 + 1e-12) {
        flushBranch();
        continue;
      }

      const cx0 = x0 + t0 * (x1 - x0);
      const cy0 = clamp(y0 + t0 * dy, yMin, yMax);
      const cx1 = x0 + t1 * (x1 - x0);
      const cy1 = clamp(y0 + t1 * dy, yMin, yMax);

      if (t0 > 1e-9) {
        flushBranch();
      }
      if (current.length === 0) {
        current.push(this.c2p(cx0, cy0));
      }
      current.push(this.c2p(cx1, cy1));
      if (t1 < 1 - 1e-9) {
        flushBranch();
      }
    }
    flushBranch();

    const segments = [];
    const subpathBreaks = [];
    const closedSubpaths = [];

    for (const branch of branches) {
      subpathBreaks.push(segments.length);
      closedSubpaths.push(Boolean(opts.closed));
      for (let j = 0; j < branch.length - 1; j++) {
        segments.push(lineSeg(branch[j], branch[j + 1]));
      }
    }

    const curve = new VectorPath({
      ...opts,
      stroke: opts.stroke ?? PALETTE.accentSlate,
      fill: null,
      strokeWidth: opts.strokeWidth ?? 2.5,
      lineDash: opts.lineDash ?? [],
      segments,
      subpathBreaks,
      closedSubpaths,
    });
    this.add(curve);
    return curve;
  }

  /**
   * Build a closed shaded area VectorPath under fn(x) on [a, b].
   */
  areaUnderCurve(fn, a, b, opts = {}) {
    if (typeof fn !== 'function') {
      throw new TypeError('Axes.areaUnderCurve requires a function fn(x)');
    }
    if (!Number.isFinite(a) || !Number.isFinite(b)) {
      throw new RangeError(`Axes.areaUnderCurve bounds must be finite, got [${a}, ${b}]`);
    }
    const lo = Math.min(a, b);
    const hi = Math.max(a, b);
    if (this.xScale === 'log' && (lo <= 0 || hi <= lo)) {
      throw new RangeError(`Logarithmic areaUnderCurve xRange invalid: [${lo}, ${hi}]`);
    }
    const [yMin, yMax] = this.yRange;
    const baseline = opts.baseline ?? (this.yScale === 'log' ? yMin : clamp(0, yMin, yMax));
    if (this.yScale === 'log' && (!Number.isFinite(baseline) || baseline <= 0)) {
      throw new RangeError(`Logarithmic areaUnderCurve baseline must be > 0, got ${baseline}`);
    }
    const samples = Math.max(2, Math.floor(opts.samples ?? 120));
    const shouldClip = opts.clip ?? this.clipPlots;

    const pts = [this.c2p(lo, baseline)];
    for (let i = 0; i <= samples; i++) {
      const u = i / samples;
      const x = this.xScale === 'log'
        ? lo * Math.pow(hi / lo, u)
        : lo + u * (hi - lo);
      let y = fn(x);
      if (!this._isValidY(y)) y = baseline;
      if (shouldClip) y = clamp(y, yMin, yMax);
      pts.push(this.c2p(x, y));
    }
    pts.push(this.c2p(hi, baseline));

    const areaPath = VectorPath.fromPoints(pts, {
      closed: true,
      fill: opts.fill ?? PALETTE.accentSlateGlow,
      fillOpacity: opts.fillOpacity ?? 0.35,
      stroke: opts.stroke !== undefined ? opts.stroke : null,
      strokeWidth: opts.strokeWidth ?? 0,
    });
    this.add(areaPath);
    return areaPath;
  }

  /**
   * Build a tangent line VectorPath to y = fn(x) at x using central difference.
   * Accepts numeric 3rd arg `dx` OR options object `{ dx, pixelLength, xSpan, stroke, strokeWidth, lineDash }`.
   */
  tangentLine(fn, x, dxOrOpts = {}) {
    if (typeof fn !== 'function') {
      throw new TypeError('Axes.tangentLine requires a function fn(x)');
    }
    if (!Number.isFinite(x) || (this.xScale === 'log' && x <= 0)) {
      throw new RangeError(`Axes.tangentLine invalid x=${x} for xScale='${this.xScale}'`);
    }
    const opts = typeof dxOrOpts === 'number' ? { dx: dxOrOpts } : (dxOrOpts || {});
    const y0 = fn(x);
    if (!this._isValidY(y0)) {
      throw new RangeError(`Axes.tangentLine invalid y=${y0} at x=${x} for yScale='${this.yScale}'`);
    }

    let dx = opts.dx ?? (this.xScale === 'log' ? Math.min(1e-4, x * 1e-4) : 1e-4);
    if (!Number.isFinite(dx) || dx <= 0) {
      dx = this.xScale === 'log' ? Math.min(1e-4, x * 1e-4) : 1e-4;
    }
    if (this.xScale === 'log' && x - dx <= 0) {
      dx = x * 0.25;
    }
    const slope = (fn(x + dx) - fn(x - dx)) / (2 * dx);
    if (!Number.isFinite(slope)) {
      throw new RangeError(`Axes.tangentLine non-finite slope at x=${x}: ${slope}`);
    }

    const [xMin, xMax] = this.xRange;
    const [yMin, yMax] = this.yRange;
    const center = this.c2p(x, y0);
    const dpxDx = this.xScale === 'log'
      ? this.width / (x * Math.log(xMax / xMin))
      : this.width / (xMax - xMin);
    const dpyDy = this.yScale === 'log'
      ? -this.height / (y0 * Math.log(yMax / yMin))
      : -this.height / (yMax - yMin);
    const vx = dpxDx;
    const vy = dpyDy * slope;

    let pA;
    let pB;
    if (opts.xSpan != null && Number.isFinite(opts.xSpan)) {
      const halfX = opts.xSpan * 0.5;
      pA = { x: center.x - vx * halfX, y: center.y - vy * halfX };
      pB = { x: center.x + vx * halfX, y: center.y + vy * halfX };
    } else {
      const mag = Math.hypot(vx, vy) || 1;
      const halfLen = (opts.pixelLength ?? 220) * 0.5;
      const ux = vx / mag;
      const uy = vy / mag;
      pA = { x: center.x - ux * halfLen, y: center.y - uy * halfLen };
      pB = { x: center.x + ux * halfLen, y: center.y + uy * halfLen };
    }

    const line = VectorPath.line(pA, pB, {
      stroke: opts.stroke ?? PALETTE.accentAmber,
      strokeWidth: opts.strokeWidth ?? 2,
      lineDash: opts.lineDash ?? [],
      meta: { x, y: y0, slope },
    });
    this.add(line);
    return line;
  }

  /**
   * Build a RiemannGroup of `n` rectangular approximation bars on [a, b].
   */
  riemannRects(fn, a, b, n = 10, opts = {}) {
    if (typeof fn !== 'function') {
      throw new TypeError('Axes.riemannRects requires a function fn(x)');
    }
    const count = Math.floor(n);
    if (!Number.isFinite(n) || count < 1) {
      throw new RangeError(`Axes.riemannRects requires n >= 1, got ${n}`);
    }

    if (!Number.isFinite(a) || !Number.isFinite(b)) {
      throw new RangeError(`Axes.riemannRects bounds must be finite, got [${a}, ${b}]`);
    }
    const lo = Math.min(a, b);
    const hi = Math.max(a, b);
    if (this.xScale === 'log' && (lo <= 0 || hi <= lo)) {
      throw new RangeError(`Logarithmic riemannRects xRange invalid: [${lo}, ${hi}]`);
    }
    const align = opts.align ?? 'left';
    const [yMin, yMax] = this.yRange;
    const baseline = opts.baseline ?? (this.yScale === 'log' ? yMin : 0);
    if (this.yScale === 'log' && (!Number.isFinite(baseline) || baseline <= 0)) {
      throw new RangeError(`Logarithmic riemannRects baseline must be > 0, got ${baseline}`);
    }
    const gap = Math.max(0, opts.gap ?? 0);
    const dx = (hi - lo) / count;

    const group = new RiemannGroup({ idPrefix: 'riemann_rects' });
    let totalArea = 0;

    for (let i = 0; i < count; i++) {
      const x0 = lo + i * dx;
      const x1 = x0 + dx;
      const xSample = align === 'right' ? x1 : align === 'midpoint' ? (x0 + x1) * 0.5 : x0;
      let yVal = fn(xSample);
      if (!this._isValidY(yVal)) yVal = baseline;

      totalArea += dx * (yVal - baseline);

      const pLeft = this.c2p(x0, baseline);
      const pRight = this.c2p(x1, baseline);
      const yPlot = this.clipPlots ? clamp(yVal, yMin, yMax) : yVal;
      const basePlot = this.clipPlots ? clamp(baseline, yMin, yMax) : baseline;
      const pyVal = this.c2p(xSample, yPlot).y;
      const pyBase = this.c2p(xSample, basePlot).y;

      const rx = Math.min(pLeft.x, pRight.x) + gap * 0.5;
      const rw = Math.max(0, Math.abs(pRight.x - pLeft.x) - gap);
      const ry = Math.min(pyVal, pyBase);
      const rh = Math.abs(pyBase - pyVal);

      const rect = VectorPath.rect(rx, ry, rw, rh, {
        stroke: opts.stroke ?? PALETTE.accentSlate,
        fill: opts.fill ?? PALETTE.accentSlateGlow,
        fillOpacity: opts.fillOpacity ?? 0.35,
        strokeWidth: opts.strokeWidth ?? 1,
      });
      group.add(rect);
    }

    group.totalArea = totalArea;
    this.add(group);
    return group;
  }

  /**
   * Plot a parametric curve (x(t), y(t)) for t in [tMin, tMax].
   */
  plotParametric(fn, opts = {}) {
    if (typeof fn !== 'function') {
      throw new TypeError('Axes.plotParametric requires a function fn(t)');
    }
    const tRange = opts.tRange ?? [0, 1];
    if (!Array.isArray(tRange) || tRange.length < 2) {
      throw new RangeError('Axes.plotParametric tRange must be [tMin, tMax]');
    }
    const [tMin, tMax] = tRange;
    if (!Number.isFinite(tMin) || !Number.isFinite(tMax) || tMax <= tMin) {
      throw new RangeError(`Axes.plotParametric tRange invalid: [${tMin}, ${tMax}]`);
    }
    const rawSamples = opts.samples ?? 240;
    if (typeof rawSamples !== 'number' || !Number.isFinite(rawSamples) || Math.floor(rawSamples) < 2) {
      throw new RangeError(`Axes.plotParametric samples must be >= 2, got ${rawSamples}`);
    }
    const samples = Math.floor(rawSamples);

    const [xMin, xMax] = this.xRange;
    const [yMin, yMax] = this.yRange;
    const maxStepJump = opts.maxStepJump ?? opts.asymptoteThreshold ?? Math.hypot(xMax - xMin, yMax - yMin) * 0.75;
    const shouldClip = opts.clip ?? this.clipPlots;

    const pts = new Array(samples + 1);
    for (let i = 0; i <= samples; i++) {
      const t = lerp(tMin, tMax, i / samples);
      const raw = fn(t);
      if (raw == null) {
        pts[i] = null;
        continue;
      }
      const mx = Array.isArray(raw) ? raw[0] : raw.x;
      const my = Array.isArray(raw) ? raw[1] : raw.y;
      pts[i] = this._isValidX(mx) && this._isValidY(my) ? { x: mx, y: my } : null;
    }

    const clipSegmentToBox = (a, b) => {
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      let t0 = 0;
      let t1 = 1;
      const checks = [
        [-dx, a.x - xMin],
        [dx, xMax - a.x],
        [-dy, a.y - yMin],
        [dy, yMax - a.y],
      ];
      for (const [p, q] of checks) {
        if (Math.abs(p) < 1e-12) {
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
      if (t1 <= t0 + 1e-12) return null;
      return {
        t0,
        t1,
        a: { x: clamp(a.x + t0 * dx, xMin, xMax), y: clamp(a.y + t0 * dy, yMin, yMax) },
        b: { x: clamp(a.x + t1 * dx, xMin, xMax), y: clamp(a.y + t1 * dy, yMin, yMax) },
      };
    };

    const branches = [];
    let current = [];
    const flushBranch = () => {
      if (current.length >= 2) branches.push(current);
      current = [];
    };

    for (let i = 0; i < samples; i++) {
      const p0 = pts[i];
      const p1 = pts[i + 1];
      if (!p0 || !p1) {
        flushBranch();
        continue;
      }
      if (maxStepJump !== Infinity && Math.hypot(p1.x - p0.x, p1.y - p0.y) > maxStepJump) {
        flushBranch();
        continue;
      }
      if (!shouldClip) {
        if (current.length === 0) current.push(this.c2p(p0.x, p0.y));
        current.push(this.c2p(p1.x, p1.y));
        continue;
      }
      const clipped = clipSegmentToBox(p0, p1);
      if (!clipped) {
        flushBranch();
        continue;
      }
      if (clipped.t0 > 1e-9) flushBranch();
      if (current.length === 0) current.push(this.c2p(clipped.a.x, clipped.a.y));
      current.push(this.c2p(clipped.b.x, clipped.b.y));
      if (clipped.t1 < 1 - 1e-9) flushBranch();
    }
    flushBranch();

    const segments = [];
    const subpathBreaks = [];
    const closedSubpaths = [];
    for (const branch of branches) {
      subpathBreaks.push(segments.length);
      closedSubpaths.push(Boolean(opts.closed));
      for (let j = 0; j < branch.length - 1; j++) {
        segments.push(lineSeg(branch[j], branch[j + 1]));
      }
    }

    const curve = new VectorPath({
      ...opts,
      stroke: opts.stroke ?? PALETTE.accentSlate,
      fill: null,
      strokeWidth: opts.strokeWidth ?? 2.5,
      lineDash: opts.lineDash ?? [],
      segments,
      subpathBreaks,
      closedSubpaths,
    });
    this.add(curve);
    return curve;
  }

  /**
   * Plot an implicit curve f(x, y) = level (default level = 0) via Marching Squares.
   */
  plotImplicit(fn, opts = {}) {
    if (typeof fn !== 'function') {
      throw new TypeError('Axes.plotImplicit requires a function fn(x, y)');
    }
    const [xMin, xMax] = this.xRange;
    const [yMin, yMax] = this.yRange;
    const [rxMin, rxMax] = opts.xRange ?? [xMin, xMax];
    const [ryMin, ryMax] = opts.yRange ?? [yMin, yMax];
    if (!Number.isFinite(rxMin) || !Number.isFinite(rxMax) || rxMax <= rxMin) {
      throw new RangeError(`Axes.plotImplicit xRange invalid: [${rxMin}, ${rxMax}]`);
    }
    if (!Number.isFinite(ryMin) || !Number.isFinite(ryMax) || ryMax <= ryMin) {
      throw new RangeError(`Axes.plotImplicit yRange invalid: [${ryMin}, ${ryMax}]`);
    }
    if (this.xScale === 'log' && rxMin <= 0) {
      throw new RangeError(`Logarithmic plotImplicit requires rxMin > 0, got ${rxMin}`);
    }
    if (this.yScale === 'log' && ryMin <= 0) {
      throw new RangeError(`Logarithmic plotImplicit requires ryMin > 0, got ${ryMin}`);
    }

    if (opts.samples !== undefined && (typeof opts.samples !== 'number' || !Number.isFinite(opts.samples) || Math.floor(opts.samples) < 2)) {
      throw new RangeError(`Axes.plotImplicit samples must be >= 2, got ${opts.samples}`);
    }
    const rawCols = opts.cols ?? opts.samples ?? 72;
    const rawRows = opts.rows ?? opts.samples ?? 48;
    if (typeof rawCols !== 'number' || !Number.isFinite(rawCols) || Math.floor(rawCols) < 2) {
      throw new RangeError(`Axes.plotImplicit cols must be >= 2, got ${rawCols}`);
    }
    if (typeof rawRows !== 'number' || !Number.isFinite(rawRows) || Math.floor(rawRows) < 2) {
      throw new RangeError(`Axes.plotImplicit rows must be >= 2, got ${rawRows}`);
    }
    const cols = Math.floor(rawCols);
    const rows = Math.floor(rawRows);

    const level = opts.level ?? 0;
    if (typeof level !== 'number' || !Number.isFinite(level)) {
      throw new RangeError(`Axes.plotImplicit level must be finite, got ${level}`);
    }

    const xs = new Array(cols + 1);
    for (let c = 0; c <= cols; c++) {
      const u = c / cols;
      xs[c] = this.xScale === 'log' ? rxMin * Math.pow(rxMax / rxMin, u) : lerp(rxMin, rxMax, u);
    }
    const ys = new Array(rows + 1);
    for (let r = 0; r <= rows; r++) {
      const v = r / rows;
      ys[r] = this.yScale === 'log' ? ryMin * Math.pow(ryMax / ryMin, v) : lerp(ryMin, ryMax, v);
    }

    const ZERO_EPS = 1e-24;
    const grid = new Array(rows + 1);
    for (let r = 0; r <= rows; r++) {
      const rowArr = new Float64Array(cols + 1);
      for (let c = 0; c <= cols; c++) {
        const val = fn(xs[c], ys[r]) - level;
        rowArr[c] = Number.isFinite(val) ? (val === 0 ? ZERO_EPS : val) : NaN;
      }
      grid[r] = rowArr;
    }

    const interpEdge = (ax, ay, va, bx, by, vb) => {
      const denom = vb - va;
      const t = Math.abs(denom) < ZERO_EPS ? 0.5 : clamp(-va / denom, 0, 1);
      return this.c2p(lerp(ax, bx, t), lerp(ay, by, t));
    };

    const rawSegs = [];
    for (let r = 0; r < rows; r++) {
      const y0 = ys[r];
      const y1 = ys[r + 1];
      for (let c = 0; c < cols; c++) {
        const x0 = xs[c];
        const x1 = xs[c + 1];
        const v0 = grid[r][c];       // BL
        const v1 = grid[r][c + 1];   // BR
        const v2 = grid[r + 1][c + 1]; // TR
        const v3 = grid[r + 1][c];   // TL
        if (!Number.isFinite(v0) || !Number.isFinite(v1) || !Number.isFinite(v2) || !Number.isFinite(v3)) {
          continue;
        }

        const idx = (v0 > 0 ? 1 : 0) | (v1 > 0 ? 2 : 0) | (v2 > 0 ? 4 : 0) | (v3 > 0 ? 8 : 0);
        if (idx === 0 || idx === 15) continue;

        let pairs;
        if (idx === 1 || idx === 14) pairs = [[3, 0]];
        else if (idx === 2 || idx === 13) pairs = [[0, 1]];
        else if (idx === 3 || idx === 12) pairs = [[3, 1]];
        else if (idx === 4 || idx === 11) pairs = [[1, 2]];
        else if (idx === 6 || idx === 9) pairs = [[0, 2]];
        else if (idx === 7 || idx === 8) pairs = [[2, 3]];
        else if (idx === 5) {
          const rawVc = fn((x0 + x1) * 0.5, (y0 + y1) * 0.5) - level;
          const vc = Number.isFinite(rawVc) ? (rawVc === 0 ? ZERO_EPS : rawVc) : NaN;
          pairs = (Number.isFinite(vc) && vc > 0) ? [[3, 2], [0, 1]] : [[3, 0], [1, 2]];
        } else {
          // idx === 10
          const rawVc = fn((x0 + x1) * 0.5, (y0 + y1) * 0.5) - level;
          const vc = Number.isFinite(rawVc) ? (rawVc === 0 ? ZERO_EPS : rawVc) : NaN;
          pairs = (Number.isFinite(vc) && vc > 0) ? [[0, 3], [2, 1]] : [[0, 1], [2, 3]];
        }

        const edgePoint = (e) => {
          if (e === 0) return interpEdge(x0, y0, v0, x1, y0, v1);
          if (e === 1) return interpEdge(x1, y0, v1, x1, y1, v2);
          if (e === 2) return interpEdge(x0, y1, v3, x1, y1, v2);
          return interpEdge(x0, y0, v0, x0, y1, v3);
        };

        for (const [eA, eB] of pairs) {
          const pA = edgePoint(eA);
          const pB = edgePoint(eB);
          if (Math.hypot(pB.x - pA.x, pB.y - pA.y) > 1e-7) {
            rawSegs.push([pA, pB]);
          }
        }
      }
    }

    // Stitch tiny cell segments into continuous polylines
    const ptKey = (p) => `${Math.round(p.x * 1e4)},${Math.round(p.y * 1e4)}`;
    const adj = new Map();
    const addAdj = (key, segIdx, endIdx) => {
      let list = adj.get(key);
      if (!list) {
        list = [];
        adj.set(key, list);
      }
      list.push({ segIdx, endIdx });
    };
    for (let i = 0; i < rawSegs.length; i++) {
      addAdj(ptKey(rawSegs[i][0]), i, 0);
      addAdj(ptKey(rawSegs[i][1]), i, 1);
    }

    const used = new Uint8Array(rawSegs.length);
    const polylines = [];

    for (let i = 0; i < rawSegs.length; i++) {
      if (used[i]) continue;
      used[i] = 1;
      const chain = [rawSegs[i][0], rawSegs[i][1]];

      // Extend forward from tail
      while (true) {
        const tailKey = ptKey(chain[chain.length - 1]);
        const candidates = adj.get(tailKey);
        let next = null;
        if (candidates) {
          for (const c of candidates) {
            if (!used[c.segIdx]) {
              next = c;
              break;
            }
          }
        }
        if (!next) break;
        used[next.segIdx] = 1;
        chain.push(rawSegs[next.segIdx][next.endIdx === 0 ? 1 : 0]);
      }

      // Extend backward from head
      while (true) {
        const headKey = ptKey(chain[0]);
        const candidates = adj.get(headKey);
        let prev = null;
        if (candidates) {
          for (const c of candidates) {
            if (!used[c.segIdx]) {
              prev = c;
              break;
            }
          }
        }
        if (!prev) break;
        used[prev.segIdx] = 1;
        chain.unshift(rawSegs[prev.segIdx][prev.endIdx === 0 ? 1 : 0]);
      }

      const isClosed = chain.length >= 3 && Math.hypot(
        chain[0].x - chain[chain.length - 1].x,
        chain[0].y - chain[chain.length - 1].y,
      ) < 1e-2;
      polylines.push({ points: chain, closed: isClosed });
    }

    const segments = [];
    const subpathBreaks = [];
    const closedSubpaths = [];
    for (const poly of polylines) {
      subpathBreaks.push(segments.length);
      closedSubpaths.push(poly.closed);
      for (let j = 0; j < poly.points.length - 1; j++) {
        segments.push(lineSeg(poly.points[j], poly.points[j + 1]));
      }
    }

    const contour = new VectorPath({
      ...opts,
      stroke: opts.stroke ?? PALETTE.accentTeal,
      fill: opts.fill ?? null,
      strokeWidth: opts.strokeWidth ?? 2.5,
      lineDash: opts.lineDash ?? [],
      segments,
      subpathBreaks,
      closedSubpaths,
    });
    this.add(contour);
    return contour;
  }

  draw(ctx) {
    const [xMin, xMax, xStepOpt] = this.xRange;
    const [yMin, yMax, yStepOpt] = this.yRange;
    const halfW = this.width * 0.5;
    const halfH = this.height * 0.5;

    const xTicks = generateTicks(xMin, xMax, xStepOpt, this.xScale, this.logBase);
    const yTicks = generateTicks(yMin, yMax, yStepOpt, this.yScale, this.logBase);

    const xAxisMathY = this.yScale === 'log' ? yMin : clamp(0, yMin, yMax);
    const yAxisMathX = this.xScale === 'log' ? xMin : clamp(0, xMin, xMax);
    const originPx = this.c2p(yAxisMathX, xAxisMathY);
    const xAxisPy = originPx.y;
    const yAxisPx = originPx.x;

    ctx.save();

    // 1. Optional Grid
    if (this.showGrid) {
      if (this.minorGridLines > 0 && this.xScale === 'linear' && this.yScale === 'linear') {
        const sub = this.minorGridLines + 1;
        const xStep = xStepOpt > 0 ? xStepOpt : defaultStep(xMin, xMax, 'linear');
        const yStep = yStepOpt > 0 ? yStepOpt : defaultStep(yMin, yMax, 'linear');
        ctx.strokeStyle = this.minorGridColor;
        ctx.lineWidth = 0.75;
        ctx.beginPath();
        for (const xv of generateTicks(xMin, xMax, xStep / sub, 'linear')) {
          const px = this.c2p(xv, xAxisMathY).x;
          ctx.moveTo(px, -halfH);
          ctx.lineTo(px, halfH);
        }
        for (const yv of generateTicks(yMin, yMax, yStep / sub, 'linear')) {
          const py = this.c2p(yAxisMathX, yv).y;
          ctx.moveTo(-halfW, py);
          ctx.lineTo(halfW, py);
        }
        ctx.stroke();
      }

      ctx.strokeStyle = this.gridColor;
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (const xv of xTicks) {
        const px = this.c2p(xv, xAxisMathY).x;
        ctx.moveTo(px, -halfH);
        ctx.lineTo(px, halfH);
      }
      for (const yv of yTicks) {
        const py = this.c2p(yAxisMathX, yv).y;
        ctx.moveTo(-halfW, py);
        ctx.lineTo(halfW, py);
      }
      ctx.stroke();
    }

    // 2. Main Axes Lines
    ctx.strokeStyle = this.axisColor;
    ctx.lineWidth = this.axisWidth;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(-halfW, xAxisPy);
    ctx.lineTo(halfW, xAxisPy);
    ctx.moveTo(yAxisPx, halfH);
    ctx.lineTo(yAxisPx, -halfH);
    ctx.stroke();

    // 3. Optional Arrow Tips
    if (this.showArrows) {
      const aSize = 8;
      ctx.fillStyle = this.axisColor;
      // +X arrow
      ctx.beginPath();
      ctx.moveTo(halfW + 4, xAxisPy);
      ctx.lineTo(halfW - aSize, xAxisPy - aSize * 0.55);
      ctx.lineTo(halfW - aSize, xAxisPy + aSize * 0.55);
      ctx.closePath();
      ctx.fill();
      // +Y arrow
      ctx.beginPath();
      ctx.moveTo(yAxisPx, -halfH - 4);
      ctx.lineTo(yAxisPx - aSize * 0.55, -halfH + aSize);
      ctx.lineTo(yAxisPx + aSize * 0.55, -halfH + aSize);
      ctx.closePath();
      ctx.fill();
    }

    // 4. Ticks
    if (this.showTicks) {
      const ht = this.tickLength * 0.5;
      ctx.strokeStyle = this.tickColor;
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (const xv of xTicks) {
        const px = this.c2p(xv, xAxisMathY).x;
        ctx.moveTo(px, xAxisPy - ht);
        ctx.lineTo(px, xAxisPy + ht);
      }
      for (const yv of yTicks) {
        const py = this.c2p(yAxisMathX, yv).y;
        ctx.moveTo(yAxisPx - ht, py);
        ctx.lineTo(yAxisPx + ht, py);
      }
      ctx.stroke();
    }

    // 5. Tick Labels (NFC normalized, TYPOGRAPHY.mono, bundled offline stack)
    this.fontFamily = resolveFontFamily(this.fontFamily, TYPOGRAPHY.mono);
    this.labelFontFamily = resolveFontFamily(this.labelFontFamily, TYPOGRAPHY.sans);

    if (this.showTickLabels && typeof ctx.fillText === 'function') {
      ctx.fillStyle = this.labelColor;
      ctx.font = `400 ${this.fontSize}px ${this.fontFamily}`;

      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      for (const xv of xTicks) {
        if (this.xScale === 'linear' && this.yScale === 'linear' && Math.abs(xv) < 1e-10) continue;
        const px = this.c2p(xv, xAxisMathY).x;
        const raw = this.tickFormatter ? this.tickFormatter(xv, 'x') : formatTickValue(xv);
        const label = String(raw).normalize('NFC');
        ctx.fillText(label, px, xAxisPy + this.tickLength * 0.5 + 6);
      }

      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      for (const yv of yTicks) {
        if (this.xScale === 'linear' && this.yScale === 'linear' && Math.abs(yv) < 1e-10) continue;
        const py = this.c2p(yAxisMathX, yv).y;
        const raw = this.tickFormatter ? this.tickFormatter(yv, 'y') : formatTickValue(yv);
        const label = String(raw).normalize('NFC');
        ctx.fillText(label, yAxisPx - this.tickLength * 0.5 - 8, py);
      }
    }

    // 6. Axis Titles (xLabel / yLabel)
    if (typeof ctx.fillText === 'function') {
      const titleFontSize = Math.round(this.fontSize * 1.15);
      ctx.fillStyle = PALETTE.ink;
      ctx.font = `600 ${titleFontSize}px ${this.labelFontFamily}`;

      if (this.xLabel) {
        this.xLabel = String(this.xLabel).normalize('NFC');
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(this.xLabel, halfW + 14, xAxisPy);
      }
      if (this.yLabel) {
        this.yLabel = String(this.yLabel).normalize('NFC');
        ctx.textAlign = 'center';
        ctx.textBaseline = 'bottom';
        ctx.fillText(this.yLabel, yAxisPx, -halfH - 14);
      }
    }

    ctx.restore();
  }
}

export class NumberPlane extends Axes {
  constructor(opts = {}) {
    super({
      idPrefix: 'number_plane',
      showGrid: true,
      gridColor: PALETTE.inkFaint,
      minorGridLines: 2,
      ...opts,
    });
  }
}

function formatPolarAngleLabel(deg, unit = 'rad') {
  if (unit === 'deg') {
    const rounded = Math.round(deg * 100) / 100;
    return `${rounded}°`;
  }
  const normDeg = ((deg % 360) + 360) % 360;
  if (normDeg === 0) return '0';
  if (normDeg === 180) return 'π';
  // Express normDeg / 180 as reduced fraction p/q * π
  const scale = 12;
  const numApprox = (normDeg / 180) * scale;
  if (Math.abs(numApprox - Math.round(numApprox)) < 1e-6) {
    let p = Math.round(numApprox);
    let q = scale;
    const gcd = (a, b) => (b === 0 ? a : gcd(b, a % b));
    const g = gcd(p, q);
    p /= g;
    q /= g;
    if (q === 1) return p === 1 ? 'π' : `${p}π`;
    return p === 1 ? `π/${q}` : `${p}π/${q}`;
  }
  return `${((normDeg * Math.PI) / 180).toFixed(2)}`;
}

export class PolarPlane extends Node {
  constructor(opts = {}) {
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    const radius = safeOpts.radius ?? (
      safeOpts.width != null || safeOpts.height != null
        ? Math.min(safeOpts.width ?? 520, safeOpts.height ?? 520) * 0.5
        : 260
    );
    if (typeof radius !== 'number' || !Number.isFinite(radius) || radius <= 0) {
      throw new RangeError(`PolarPlane radius must be a positive finite number, got ${radius}`);
    }

    const rMax = safeOpts.rMax ?? 5;
    if (typeof rMax !== 'number' || !Number.isFinite(rMax) || rMax <= 0) {
      throw new RangeError(`PolarPlane rMax must be a positive finite number, got ${rMax}`);
    }

    const rStep = safeOpts.rStep ?? 1;
    if (typeof rStep !== 'number' || !Number.isFinite(rStep) || rStep <= 0) {
      throw new RangeError(`PolarPlane rStep must be a positive finite number, got ${rStep}`);
    }

    const angleStepDeg = safeOpts.angleStepDeg ?? 30;
    if (typeof angleStepDeg !== 'number' || !Number.isFinite(angleStepDeg) || angleStepDeg <= 0 || angleStepDeg > 180) {
      throw new RangeError(`PolarPlane angleStepDeg must be in (0, 180], got ${angleStepDeg}`);
    }

    const angleUnit = safeOpts.angleUnit ?? 'rad';
    if (angleUnit !== 'rad' && angleUnit !== 'deg') {
      throw new RangeError(`PolarPlane angleUnit must be 'rad' or 'deg', got ${angleUnit}`);
    }

    super({ idPrefix: 'polar_plane', ...safeOpts });

    this.radius = radius;
    this.rMax = rMax;
    this.rStep = rStep;
    this.angleStepDeg = angleStepDeg;
    this.angleUnit = angleUnit;

    this.showGrid = Boolean(safeOpts.showGrid ?? true);
    this.showRadialLabels = Boolean(safeOpts.showRadialLabels ?? true);
    this.showAngleLabels = Boolean(safeOpts.showAngleLabels ?? true);
    this.gridColor = safeOpts.gridColor ?? PALETTE.inkFaint;
    this.axisColor = safeOpts.axisColor ?? PALETTE.inkMuted;
    this.labelColor = safeOpts.labelColor ?? PALETTE.inkMuted;
    this.gridWidth = safeOpts.gridWidth ?? 1;
    this.axisWidth = safeOpts.axisWidth ?? 1.5;
    this.fontFamily = resolveFontFamily(safeOpts.fontFamily, TYPOGRAPHY.mono);
    const fontSize = safeOpts.fontSize ?? 15;
    if (typeof fontSize !== 'number' || !Number.isFinite(fontSize) || fontSize <= 0) {
      throw new RangeError(`PolarPlane fontSize must be a positive finite number, got ${fontSize}`);
    }
    this.fontSize = fontSize;
    this.clipPlots = Boolean(safeOpts.clipPlots ?? true);
  }

  getLocalBounds() {
    return {
      x: -this.radius,
      y: -this.radius,
      width: this.radius * 2,
      height: this.radius * 2,
    };
  }

  polarToPixel(r, theta) {
    if (!Number.isFinite(r) || !Number.isFinite(theta)) {
      return { x: NaN, y: NaN };
    }
    const scale = this.radius / this.rMax;
    return {
      x: r * scale * Math.cos(theta),
      y: -r * scale * Math.sin(theta),
    };
  }

  pixelToPolar(px, py) {
    const scale = this.radius / this.rMax;
    const r = Math.hypot(px, py) / scale;
    let theta = Math.atan2(-py, px);
    if (theta < 0) theta += Math.PI * 2;
    return { r, theta };
  }

  plotPolar(rFn, opts = {}) {
    if (typeof rFn !== 'function') {
      throw new TypeError('PolarPlane.plotPolar requires a function rFn(theta)');
    }
    const thetaRange = opts.thetaRange ?? [0, Math.PI * 2];
    if (!Array.isArray(thetaRange) || thetaRange.length < 2) {
      throw new RangeError('PolarPlane.plotPolar thetaRange must be [thetaMin, thetaMax]');
    }
    const [tMin, tMax] = thetaRange;
    if (!Number.isFinite(tMin) || !Number.isFinite(tMax) || tMax <= tMin) {
      throw new RangeError(`PolarPlane.plotPolar thetaRange invalid: [${tMin}, ${tMax}]`);
    }
    const rawSamples = opts.samples ?? 240;
    if (typeof rawSamples !== 'number' || !Number.isFinite(rawSamples) || Math.floor(rawSamples) < 2) {
      throw new RangeError(`PolarPlane.plotPolar samples must be >= 2, got ${rawSamples}`);
    }
    const samples = Math.floor(rawSamples);
    const shouldClip = opts.clip ?? this.clipPlots;
    const maxStepJump = opts.maxStepJump ?? this.rMax * 1.5;

    const branches = [];
    let current = [];
    let prevR = null;
    const flushBranch = () => {
      if (current.length >= 2) branches.push(current);
      current = [];
    };

    for (let i = 0; i <= samples; i++) {
      const theta = lerp(tMin, tMax, i / samples);
      const r = rFn(theta);
      if (typeof r !== 'number' || !Number.isFinite(r)) {
        flushBranch();
        prevR = null;
        continue;
      }
      if (shouldClip && Math.abs(r) > this.rMax) {
        flushBranch();
        prevR = null;
        continue;
      }
      if (prevR !== null && Math.abs(r - prevR) > maxStepJump) {
        flushBranch();
      }
      current.push(this.polarToPixel(r, theta));
      prevR = r;
    }
    flushBranch();

    const segments = [];
    const subpathBreaks = [];
    const closedSubpaths = [];
    for (const branch of branches) {
      subpathBreaks.push(segments.length);
      closedSubpaths.push(Boolean(opts.closed));
      for (let j = 0; j < branch.length - 1; j++) {
        segments.push(lineSeg(branch[j], branch[j + 1]));
      }
    }

    const curve = new VectorPath({
      ...opts,
      stroke: opts.stroke ?? PALETTE.accentAmber,
      fill: null,
      strokeWidth: opts.strokeWidth ?? 2.5,
      lineDash: opts.lineDash ?? [],
      segments,
      subpathBreaks,
      closedSubpaths,
    });
    this.add(curve);
    return curve;
  }

  draw(ctx) {
    ctx.save();
    const scale = this.radius / this.rMax;

    if (this.showGrid) {
      ctx.strokeStyle = this.gridColor;
      ctx.lineWidth = this.gridWidth;

      // Concentric rings
      for (let r = this.rStep; r <= this.rMax + 1e-9; r += this.rStep) {
        const rr = Math.min(r, this.rMax) * scale;
        ctx.beginPath();
        if (typeof ctx.arc === 'function') {
          ctx.arc(0, 0, rr, 0, Math.PI * 2);
        }
        ctx.stroke();
      }

      // Angular spokes
      ctx.beginPath();
      for (let deg = 0; deg < 360 - 1e-9; deg += this.angleStepDeg) {
        const rad = (deg * Math.PI) / 180;
        ctx.moveTo(0, 0);
        ctx.lineTo(this.radius * Math.cos(rad), -this.radius * Math.sin(rad));
      }
      ctx.stroke();
    }

    // Principal polar axis (theta = 0..PI & PI/2..3PI/2) + outer circle
    ctx.strokeStyle = this.axisColor;
    ctx.lineWidth = this.axisWidth;
    ctx.beginPath();
    ctx.moveTo(-this.radius, 0);
    ctx.lineTo(this.radius, 0);
    ctx.moveTo(0, -this.radius);
    ctx.lineTo(0, this.radius);
    if (typeof ctx.arc === 'function') {
      ctx.moveTo(this.radius, 0);
      ctx.arc(0, 0, this.radius, 0, Math.PI * 2);
    }
    ctx.stroke();

    this.fontFamily = resolveFontFamily(this.fontFamily, TYPOGRAPHY.mono);
    if (typeof ctx.fillText === 'function') {
      ctx.fillStyle = this.labelColor;
      ctx.font = `400 ${this.fontSize}px ${this.fontFamily}`;

      if (this.showRadialLabels) {
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        for (let r = this.rStep; r <= this.rMax + 1e-9; r += this.rStep) {
          const val = Math.min(r, this.rMax);
          const label = formatTickValue(val).normalize('NFC');
          ctx.fillText(label, val * scale, 6);
        }
      }

      if (this.showAngleLabels) {
        const labelR = this.radius + 18;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        for (let deg = 0; deg < 360 - 1e-9; deg += this.angleStepDeg) {
          const rad = (deg * Math.PI) / 180;
          const label = formatPolarAngleLabel(deg, this.angleUnit).normalize('NFC');
          ctx.fillText(label, labelR * Math.cos(rad), -labelR * Math.sin(rad));
        }
      }
    }

    ctx.restore();
  }
}

function normalizeMatrix2x2(raw) {
  if (!Array.isArray(raw)) {
    throw new TypeError('LinearTransformGrid matrix must be a 4-element array [a, b, c, d] or 2x2 array');
  }
  let flat;
  if (raw.length === 2 && Array.isArray(raw[0]) && Array.isArray(raw[1])) {
    if (raw[0].length !== 2 || raw[1].length !== 2) {
      throw new RangeError('LinearTransformGrid 2x2 matrix rows must have length 2');
    }
    flat = [raw[0][0], raw[0][1], raw[1][0], raw[1][1]];
  } else if (raw.length === 4) {
    flat = [...raw];
  } else {
    throw new RangeError(`LinearTransformGrid matrix must have 4 elements, got ${raw.length}`);
  }
  for (let i = 0; i < 4; i++) {
    if (typeof flat[i] !== 'number' || !Number.isFinite(flat[i])) {
      throw new RangeError(`LinearTransformGrid matrix[${i}] must be finite, got ${flat[i]}`);
    }
  }
  return flat;
}

export class LinearTransformGrid extends Node {
  constructor(opts = {}) {
    const safeOpts = opts && typeof opts === 'object' ? opts : {};

    const width = safeOpts.width ?? 760;
    const height = safeOpts.height ?? 560;
    if (typeof width !== 'number' || !Number.isFinite(width) || width <= 0) {
      throw new RangeError(`LinearTransformGrid width must be positive finite, got ${width}`);
    }
    if (typeof height !== 'number' || !Number.isFinite(height) || height <= 0) {
      throw new RangeError(`LinearTransformGrid height must be positive finite, got ${height}`);
    }

    const xRange = safeOpts.xRange ? [...safeOpts.xRange] : [-4, 4, 1];
    const yRange = safeOpts.yRange ? [...safeOpts.yRange] : [-3, 3, 1];
    if (!Array.isArray(xRange) || xRange.length < 2 || !Number.isFinite(xRange[0]) || !Number.isFinite(xRange[1]) || xRange[1] <= xRange[0]) {
      throw new RangeError(`LinearTransformGrid xRange invalid: [${xRange?.[0]}, ${xRange?.[1]}]`);
    }
    if (!Array.isArray(yRange) || yRange.length < 2 || !Number.isFinite(yRange[0]) || !Number.isFinite(yRange[1]) || yRange[1] <= yRange[0]) {
      throw new RangeError(`LinearTransformGrid yRange invalid: [${yRange?.[0]}, ${yRange?.[1]}]`);
    }

    const matrix = normalizeMatrix2x2(safeOpts.matrix ?? [1, 0, 0, 1]);
    const allowSingular = Boolean(safeOpts.allowSingular ?? false);
    const det = matrix[0] * matrix[3] - matrix[1] * matrix[2];
    if (!allowSingular && Math.abs(det) < 1e-9) {
      throw new RangeError(`LinearTransformGrid matrix is singular (det=${det})`);
    }

    const progress = safeOpts.progress ?? 1;
    if (typeof progress !== 'number' || !Number.isFinite(progress)) {
      throw new RangeError(`LinearTransformGrid progress must be finite, got ${progress}`);
    }

    super({ idPrefix: 'linear_transform_grid', ...safeOpts });

    this.width = width;
    this.height = height;
    this.xRange = xRange;
    this.yRange = yRange;
    this.matrix = matrix;
    this.allowSingular = allowSingular;
    this.progress = progress;

    this.showBackgroundGrid = Boolean(safeOpts.showBackgroundGrid ?? true);
    this.showAxes = Boolean(safeOpts.showAxes ?? true);
    this.showBasisVectors = Boolean(safeOpts.showBasisVectors ?? true);
    this.showBasisLabels = Boolean(safeOpts.showBasisLabels ?? true);
    this.clipGrid = Boolean(safeOpts.clipGrid ?? true);

    this.backgroundGridColor = safeOpts.backgroundGridColor ?? 'rgba(39, 39, 42, 0.55)';
    this.transformedGridColor = safeOpts.transformedGridColor ?? 'rgba(96, 165, 250, 0.45)';
    this.axisColor = safeOpts.axisColor ?? PALETTE.inkMuted;
    this.basisIColor = safeOpts.basisIColor ?? PALETTE.accentAmber;
    this.basisJColor = safeOpts.basisJColor ?? PALETTE.accentSlate;
    this.fontFamily = resolveFontFamily(safeOpts.fontFamily, TYPOGRAPHY.sans);
    const fontSize = safeOpts.fontSize ?? 18;
    if (typeof fontSize !== 'number' || !Number.isFinite(fontSize) || fontSize <= 0) {
      throw new RangeError(`LinearTransformGrid fontSize must be a positive finite number, got ${fontSize}`);
    }
    this.fontSize = fontSize;
  }

  getLocalBounds() {
    return {
      x: -this.width * 0.5,
      y: -this.height * 0.5,
      width: this.width,
      height: this.height,
    };
  }

  getActiveMatrix(progress = this.progress) {
    const m = normalizeMatrix2x2(this.matrix);
    const p = Number.isFinite(progress) ? progress : 1;
    return [
      lerp(1, m[0], p),
      lerp(0, m[1], p),
      lerp(0, m[2], p),
      lerp(1, m[3], p),
    ];
  }

  transformMathPoint(x, y, progress = this.progress) {
    const [a, b, c, d] = this.getActiveMatrix(progress);
    return {
      x: a * x + b * y,
      y: c * x + d * y,
    };
  }

  c2p(x, y) {
    const [xMin, xMax] = this.xRange;
    const [yMin, yMax] = this.yRange;
    const nx = (x - xMin) / (xMax - xMin);
    const ny = (y - yMin) / (yMax - yMin);
    return {
      x: -this.width * 0.5 + nx * this.width,
      y: this.height * 0.5 - ny * this.height,
    };
  }

  draw(ctx) {
    const [xMin, xMax, xStepOpt] = this.xRange;
    const [yMin, yMax, yStepOpt] = this.yRange;
    const xStep = xStepOpt > 0 ? xStepOpt : 1;
    const yStep = yStepOpt > 0 ? yStepOpt : 1;
    const halfW = this.width * 0.5;
    const halfH = this.height * 0.5;

    ctx.save();
    if (this.clipGrid) {
      ctx.beginPath();
      ctx.rect(-halfW, -halfH, this.width, this.height);
      ctx.clip();
    }

    // 1. Static background reference grid
    if (this.showBackgroundGrid) {
      ctx.strokeStyle = this.backgroundGridColor;
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (const xv of generateTicks(xMin, xMax, xStep, 'linear')) {
        const px = this.c2p(xv, 0).x;
        ctx.moveTo(px, -halfH);
        ctx.lineTo(px, halfH);
      }
      for (const yv of generateTicks(yMin, yMax, yStep, 'linear')) {
        const py = this.c2p(0, yv).y;
        ctx.moveTo(-halfW, py);
        ctx.lineTo(halfW, py);
      }
      ctx.stroke();
    }

    // 2. Transformed grid lines (spanning extended domain so rotated/sheared lines fill viewport)
    const spanX = (xMax - xMin) * 2;
    const spanY = (yMax - yMin) * 2;
    const txMin = xMin - spanX;
    const txMax = xMax + spanX;
    const tyMin = yMin - spanY;
    const tyMax = yMax + spanY;

    const drawTransformedSegment = (mx0, my0, mx1, my1) => {
      const t0 = this.transformMathPoint(mx0, my0);
      const t1 = this.transformMathPoint(mx1, my1);
      const p0 = this.c2p(t0.x, t0.y);
      const p1 = this.c2p(t1.x, t1.y);
      ctx.moveTo(p0.x, p0.y);
      ctx.lineTo(p1.x, p1.y);
    };

    ctx.strokeStyle = this.transformedGridColor;
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    for (const xv of generateTicks(txMin, txMax, xStep, 'linear')) {
      if (Math.abs(xv) < 1e-9 && this.showAxes) continue;
      drawTransformedSegment(xv, tyMin, xv, tyMax);
    }
    for (const yv of generateTicks(tyMin, tyMax, yStep, 'linear')) {
      if (Math.abs(yv) < 1e-9 && this.showAxes) continue;
      drawTransformedSegment(txMin, yv, txMax, yv);
    }
    ctx.stroke();

    // 3. Transformed coordinate axes
    if (this.showAxes) {
      ctx.strokeStyle = this.axisColor;
      ctx.lineWidth = 1.75;
      ctx.beginPath();
      drawTransformedSegment(txMin, 0, txMax, 0);
      drawTransformedSegment(0, tyMin, 0, tyMax);
      ctx.stroke();
    }

    // 4. Basis vectors i-hat and j-hat
    if (this.showBasisVectors) {
      const origin = this.c2p(0, 0);
      const iMath = this.transformMathPoint(1, 0);
      const jMath = this.transformMathPoint(0, 1);
      const iPx = this.c2p(iMath.x, iMath.y);
      const jPx = this.c2p(jMath.x, jMath.y);

      const drawBasisArrow = (endPx, color, label) => {
        const dx = endPx.x - origin.x;
        const dy = endPx.y - origin.y;
        const len = Math.hypot(dx, dy);
        ctx.strokeStyle = color;
        ctx.fillStyle = color;
        ctx.lineWidth = 3;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(origin.x, origin.y);
        ctx.lineTo(endPx.x, endPx.y);
        ctx.stroke();

        if (len > 4) {
          const ux = dx / len;
          const uy = dy / len;
          const head = Math.min(12, len * 0.45);
          ctx.beginPath();
          ctx.moveTo(endPx.x, endPx.y);
          ctx.lineTo(endPx.x - ux * head - uy * head * 0.48, endPx.y - uy * head + ux * head * 0.48);
          ctx.lineTo(endPx.x - ux * head + uy * head * 0.48, endPx.y - uy * head - ux * head * 0.48);
          ctx.closePath();
          ctx.fill();
        }

        if (this.showBasisLabels && typeof ctx.fillText === 'function') {
          this.fontFamily = resolveFontFamily(this.fontFamily, TYPOGRAPHY.sans);
          ctx.font = `600 ${this.fontSize}px ${this.fontFamily}`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          const ox = len > 1e-6 ? (dx / len) * 16 : 16;
          const oy = len > 1e-6 ? (dy / len) * 16 : -16;
          ctx.fillText(label.normalize('NFC'), endPx.x + ox, endPx.y + oy);
        }
      };

      drawBasisArrow(iPx, this.basisIColor, 'î');
      drawBasisArrow(jPx, this.basisJColor, 'ĵ');
    }

    ctx.restore();
  }
}

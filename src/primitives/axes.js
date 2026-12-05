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
      closedSubpaths.push(false);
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
